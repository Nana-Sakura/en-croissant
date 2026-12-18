use super::*;
use crate::opening::inspect_training_opening;
use serde_json::json;
use std::collections::BTreeMap;

const POLICY_PROBES: usize = 4;
const POLICY_WIDTH: usize = 5;
const POLICY_TIME: Duration = Duration::from_secs(15);
const REFERENCE_NODES: u32 = 500_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExperimentGame {
    input: TrainingGameInput,
    prefer_book_departure: bool,
    timing: BTreeMap<u32, String>,
}

#[derive(Deserialize)]
struct Experiment {
    elo: u32,
    games: Vec<ExperimentGame>,
}

fn ordinary_slot(game: &TrainingGameInput) -> Option<usize> {
    game.candidates
        .iter()
        .position(|candidate| matches!(candidate.kind, TrainingCandidateKind::Ordinary))
}

fn prepare_game(game: &mut ExperimentGame) -> Vec<TrainingCandidate> {
    let departure = inspect_training_opening(&game.input.moves).and_then(|book| book.departure_ply);
    if let Some(ply) = departure.filter(|ply| {
        game.prefer_book_departure
            && game.timing.contains_key(ply)
            && !game
                .input
                .candidates
                .iter()
                .any(|candidate| candidate.ply == *ply)
    }) {
        // Apply the same opening override as the training panel and reserve that slot.
        if let Some(index) = ordinary_slot(&game.input) {
            game.input.candidates[index].ply = ply;
        } else {
            game.input.candidates.push(TrainingCandidate {
                ply,
                kind: TrainingCandidateKind::Ordinary,
            });
        }
        return Vec::new();
    }
    let Some(index) = ordinary_slot(&game.input) else {
        return Vec::new();
    };
    let baseline = game.input.candidates[index];
    let Some(departure) = departure else {
        return Vec::new();
    };
    if baseline.ply <= departure.max(8) {
        return Vec::new();
    }
    let eligible: Vec<_> = game
        .timing
        .range((departure.max(8) + 1)..)
        .map(|(&ply, _)| ply)
        .filter(|ply| {
            !game
                .input
                .candidates
                .iter()
                .any(|candidate| candidate.ply == *ply)
        })
        .collect();
    let mut probes = vec![baseline];
    let count = eligible.len().min(POLICY_PROBES - 1);
    for i in 0..count {
        let ply = eligible[(2 * i + 1) * eligible.len() / (2 * count)];
        probes.push(TrainingCandidate {
            ply,
            kind: TrainingCandidateKind::Ordinary,
        });
    }
    probes
}

async fn policy_rank(
    engine: &mut BaseEngine,
    fen: &str,
    game: &TrainingGameInput,
    candidate: TrainingCandidate,
) -> Result<usize, Error> {
    let index = candidate.ply as usize - 1;
    let history = &game.moves[..index];
    let pos = parse_fen_and_apply_moves(fen, history)?;
    let played = game.moves[index].parse::<UciMove>()?.to_move(&pos)?;
    engine.set_position(fen, history).await?;
    engine.go(&GoMode::Nodes(1)).await?;
    let reader = engine.reader_mut().ok_or(Error::EngineDisconnected)?;
    let mut rank = POLICY_WIDTH + 1;
    let mut choices = 0;
    while let Some(line) = reader.next_line().await? {
        if line.starts_with("bestmove ") {
            if choices == 0 {
                return Err(Error::EngineDisconnected);
            }
            return Ok(rank);
        }
        let mut fields = line.split_whitespace();
        if fields.next() != Some("info") {
            continue;
        }
        let fields: Vec<_> = fields.collect();
        let number = fields
            .windows(2)
            .find(|pair| pair[0] == "multipv")
            .and_then(|pair| pair[1].parse::<usize>().ok());
        let mv = fields
            .windows(2)
            .find(|pair| pair[0] == "pv")
            .and_then(|pair| pair[1].parse::<UciMove>().ok())
            .and_then(|mv| mv.to_move(&pos).ok());
        if let (Some(number @ 1..=POLICY_WIDTH), Some(mv)) = (number, mv) {
            choices += 1;
            if mv == played {
                rank = rank.min(number);
            }
        }
    }
    Err(Error::EngineDisconnected)
}

async fn run_diagnosis(
    path: &str,
    games: &[TrainingGameInput],
    cancelled: &AtomicBool,
    start: Instant,
    progress: impl FnMut(f32),
) -> TrainingAnalysis {
    let cache = Mutex::new(TrainingSearchCache::default());
    let mut engine = TrainingEngine::new(path, &cache, false);
    diagnose_since(&mut engine, games, cancelled, start, progress).await
}

fn count_found(
    report: &TrainingAnalysis,
    reference: &HashSet<(usize, u32)>,
    groups: &[&BTreeMap<u32, String>],
) -> serde_json::Value {
    let mut confirmed = BTreeMap::from([
        ("longThink", 0),
        ("quick", 0),
        ("ordinary", 0),
        ("untimed", 0),
    ]);
    let mut reported = 0;
    for finding in &report.findings {
        if finding.kind != TrainingFindingKind::Loss {
            continue;
        }
        reported += 1;
        let key = (finding.game_index as usize, finding.ply);
        if reference.contains(&key) {
            *confirmed.entry(groups[key.0][&key.1].as_str()).or_default() += 1;
        }
    }
    json!({"status": report.status, "screened": report.screened, "reviewed": report.reviewed,
        "reportedLosses": reported, "confirmedLosses": confirmed})
}

#[tokio::test]
#[ignore = "requires local PGN inputs, Stockfish and a Maia UCI executable"]
async fn run_maia_experiment() {
    let path = std::env::var("TRAINING_TEST_ENGINE").unwrap();
    let maia = std::env::var("TRAINING_MAIA_ENGINE").unwrap();
    let input = std::env::var("TRAINING_MAIA_INPUT").unwrap();
    let mut experiment: Experiment =
        serde_json::from_reader(BufReader::new(fs::File::open(input).unwrap())).unwrap();
    experiment.games.truncate(MAX_GAMES);
    for game in &mut experiment.games {
        game.input.candidates.truncate(PRIMARY_SAMPLES_PER_GAME);
    }
    let pools: Vec<_> = experiment.games.iter_mut().map(prepare_game).collect();
    let groups: Vec<_> = experiment.games.iter().map(|game| &game.timing).collect();
    let mut games: Vec<_> = experiment
        .games
        .iter()
        .map(|game| TrainingGameInput {
            moves: game.input.moves.clone(),
            candidates: game.input.candidates.clone(),
        })
        .collect();
    let cancelled = AtomicBool::new(false);
    let fen = Fen::from_position(&Chess::default(), EnPassantMode::Legal).to_string();
    let baseline_start = Instant::now();
    let mut baseline_screen_time = None;
    let baseline = run_diagnosis(&path, &games, &cancelled, baseline_start, |progress| {
        if progress >= 0.6 && baseline_screen_time.is_none() {
            baseline_screen_time = Some(baseline_start.elapsed());
        }
    })
    .await;
    let baseline_seconds = baseline_start.elapsed().as_secs_f64();
    let mut expanded_targets = targets(&games);
    // Keep the baseline picks first, then screen the same additional positions that Maia saw.
    for slot in 1..POLICY_PROBES {
        expanded_targets.extend(pools.iter().enumerate().filter_map(|(game, pool)| {
            pool.get(slot).map(|&candidate| Target { game, candidate })
        }));
    }
    let reference_targets: Vec<_> = games
        .iter()
        .zip(&pools)
        .map(|(game, pool)| {
            let mut targets = game.candidates.clone();
            targets.extend_from_slice(pool.get(1..).unwrap_or_default());
            targets
        })
        .collect();

    let assisted_start = Instant::now();
    let policy_deadline = assisted_start + POLICY_TIME;
    let mut queries = 0;
    let mut replacements = 0;
    let mut model_load_seconds = 0.0;
    let mut policy_complete = true;
    if pools.iter().any(|pool| pool.len() > 1) {
        let setup = run_until(policy_deadline, &cancelled, async {
            let mut engine = BaseEngine::spawn(PathBuf::from(maia)).await?;
            engine.init_uci().await?;
            engine.set_option("Elo", experiment.elo).await?;
            engine.set_option("Temperature", 0).await?;
            engine.set_option("MultiPV", POLICY_WIDTH).await?;
            engine.send("isready").await?;
            engine.wait_for("readyok").await?;
            Ok(engine)
        })
        .await;
        model_load_seconds = assisted_start.elapsed().as_secs_f64();
        match setup {
            Ok(mut engine) => {
                'games: for (game, pool) in games.iter_mut().zip(&pools) {
                    if pool.len() < 2 {
                        continue;
                    }
                    let mut selection = pool[0];
                    let mut worst_rank = 0;
                    for &candidate in pool {
                        let result = run_until(
                            policy_deadline,
                            &cancelled,
                            policy_rank(&mut engine, &fen, game, candidate),
                        )
                        .await;
                        let rank = match result {
                            Ok(rank) => rank,
                            Err(TrainingStatus::TimeLimit) => {
                                policy_complete = false;
                                break 'games;
                            }
                            Err(status) => panic!("Maia query failed with {status:?}"),
                        };
                        queries += 1;
                        // Prefer surprising played moves. Keep the baseline on ties.
                        if rank > worst_rank {
                            selection = candidate;
                            worst_rank = rank;
                        }
                    }
                    if selection.ply != pool[0].ply {
                        let index = ordinary_slot(game).unwrap();
                        game.candidates[index] = selection;
                        replacements += 1;
                    }
                }
            }
            Err(TrainingStatus::TimeLimit) => policy_complete = false,
            Err(status) => panic!("Maia startup failed with {status:?}"),
        }
    }
    let policy_elapsed = assisted_start.elapsed();
    let assisted = run_diagnosis(&path, &games, &cancelled, assisted_start, |_| {}).await;
    let assisted_elapsed = assisted_start.elapsed();

    let expanded_cache = Mutex::new(TrainingSearchCache::default());
    let mut expanded_engine = TrainingEngine::new(&path, &expanded_cache, false);
    let expanded_start = Instant::now();
    let expanded_budget = assisted_elapsed.min(TOTAL_TIME);
    let screen_budget = (baseline_screen_time.unwrap_or_default() + policy_elapsed)
        .min(SCREEN_TIME)
        .min(expanded_budget);
    let expanded = diagnose_targets(
        &mut expanded_engine,
        &games,
        expanded_targets,
        &cancelled,
        (
            expanded_start + screen_budget,
            expanded_start + expanded_budget,
        ),
        ReviewPass::Single,
        |_| {},
    )
    .await;
    let expanded_seconds = expanded_start.elapsed().as_secs_f64();
    drop(expanded_engine);

    // Use the same independent deeper search for the complete shared pool.
    // This reference search is outside the diagnosis budgets.
    let mut reference_engine = init_engine(&path).await.unwrap();
    let mut compared = 0;
    let mut unscored = 0;
    let mut reference = HashSet::new();
    let mut totals = BTreeMap::from([
        ("longThink", 0),
        ("quick", 0),
        ("ordinary", 0),
        ("untimed", 0),
    ]);
    for (index, (game, targets)) in games.iter().zip(reference_targets).enumerate() {
        for candidate in targets {
            reference_engine.send("ucinewgame").await.unwrap();
            let comparison = run_until(
                Instant::now() + Duration::from_secs(30),
                &cancelled,
                compare(
                    &mut reference_engine,
                    &fen,
                    game,
                    candidate.ply,
                    REFERENCE_NODES,
                ),
            )
            .await
            .unwrap();
            let Some(result) = comparison.map(SearchResult::from) else {
                unscored += 1;
                continue;
            };
            compared += 1;
            if finding_kind(candidate, &result, false) == Some(TrainingFindingKind::Loss) {
                reference.insert((index, candidate.ply));
                *totals
                    .entry(groups[index][&candidate.ply].as_str())
                    .or_default() += 1;
            }
        }
    }
    println!("{}", serde_json::to_string_pretty(&json!({
        "games": games.len(), "elo": experiment.elo,
        "reference": {"nodes": REFERENCE_NODES, "compared": compared, "unscored": unscored, "losses": totals},
        "baseline": {"seconds": baseline_seconds, "report": count_found(&baseline, &reference, &groups)},
        "expandedStockfish": {"seconds": expanded_seconds, "budgetSeconds": expanded_budget.as_secs_f64(),
            "report": count_found(&expanded, &reference, &groups)},
        "maia": {"seconds": assisted_elapsed.as_secs_f64(), "modelLoadSeconds": model_load_seconds,
            "policySeconds": policy_elapsed.as_secs_f64(), "policyQueries": queries, "policyComplete": policy_complete,
            "replacements": replacements, "report": count_found(&assisted, &reference, &groups)},
    })).unwrap());
}
