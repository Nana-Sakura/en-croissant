use std::{
    collections::{HashSet, VecDeque},
    fs,
    io::{self, BufReader, BufWriter, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime},
};

use log::warn;
use serde::{Deserialize, Serialize};
use shakmaty::{fen::Fen, uci::UciMove, CastlingMode, Chess, Color, EnPassantMode, Position};
use specta::Type;
use tauri::Manager;
use tokio::time::{sleep, sleep_until, Instant};
use vampirc_uci::{parse_one, uci::ScoreValue, UciInfoAttribute, UciMessage};

use super::{parse_uci_attrs, BestMoves};
use crate::{
    engine::{parse_fen_and_apply_moves, BaseEngine, GoMode},
    error::Error,
    progress::update_progress,
    AppState,
};

const SCREEN_NODES: u32 = 30_000;
const REVIEW_NODES: u32 = 120_000;
const PRIMARY_REVIEW_SLOTS: usize = 36;
const SUPPLEMENTAL_REVIEW_SLOTS: usize = 6;
const NEAR_BEST_TOLERANCE: f32 = 3.0;
const MAX_GAMES: usize = 100;
const PRIMARY_SAMPLES_PER_GAME: usize = 3;
const SCREEN_TIME: Duration = Duration::from_secs(55);
const TOTAL_TIME: Duration = Duration::from_secs(90);
const SEARCH_CACHE_LIMIT: usize = 1_500;
// Bump the filename whenever the stored scores or engine search policy change.
const SEARCH_CACHE_FILE: &str = "training-searches-v1.json";

#[derive(Clone, Copy, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TrainingCandidateKind {
    LongThink,
    Quick,
    Ordinary,
}

#[derive(Clone, Copy, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrainingCandidate {
    ply: u32,
    kind: TrainingCandidateKind,
}

#[derive(Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrainingGameInput {
    moves: Vec<String>,
    candidates: Vec<TrainingCandidate>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TrainingFindingKind {
    Loss,
    NearBest,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrainingFinding {
    game_index: u32,
    ply: u32,
    kind: TrainingFindingKind,
    loss: f32,
    depth: u32,
    best_line: Vec<String>,
    played_line: Vec<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TrainingStatus {
    #[default]
    Complete,
    Cancelled,
    TimeLimit,
    EngineError,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TrainingScreenedQuality {
    Best,
    NearBest,
    Other,
}

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrainingScreenedMove {
    game_index: u32,
    ply: u32,
    quality: TrainingScreenedQuality,
}

#[derive(Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrainingAnalysis {
    status: TrainingStatus,
    screened: u32,
    screened_games: u32,
    screened_best: u32,
    screened_near_best: u32,
    screened_moves: Vec<TrainingScreenedMove>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    reused_searches: Option<u32>,
    shortlisted: u32,
    reviewed: u32,
    findings: Vec<TrainingFinding>,
}

#[derive(Clone, Copy)]
struct Target {
    game: usize,
    candidate: TrainingCandidate,
}

struct Comparison {
    best: BestMoves,
    played: BestMoves,
    color: Color,
}

#[derive(Clone, Serialize, Deserialize)]
struct SearchResult {
    best_points: f32,
    played_points: f32,
    first_choice: bool,
    depth: u32,
    best_line: Vec<String>,
    played_line: Vec<String>,
}

impl From<Comparison> for SearchResult {
    fn from(comparison: Comparison) -> Self {
        Self {
            best_points: points(&comparison.best.score.value, comparison.color),
            played_points: points(&comparison.played.score.value, comparison.color),
            first_choice: comparison.best.uci_moves.first() == comparison.played.uci_moves.first(),
            depth: comparison.best.depth.min(comparison.played.depth),
            best_line: comparison.best.san_moves.into_iter().take(5).collect(),
            played_line: comparison.played.san_moves.into_iter().take(5).collect(),
        }
    }
}

impl SearchResult {
    fn loss(&self) -> f32 {
        self.best_points - self.played_points
    }

    fn comparable(&self) -> bool {
        // As in compareScores, a much better result in the restricted search
        // means the unrestricted search did not establish a usable baseline.
        self.loss() >= -NEAR_BEST_TOLERANCE
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
struct EngineIdentity {
    path: PathBuf,
    modified: SystemTime,
    size: u64,
}

impl EngineIdentity {
    fn read(path: &str) -> Option<Self> {
        let path = fs::canonicalize(path).ok()?;
        let metadata = fs::metadata(&path).ok()?;
        Some(Self {
            path,
            modified: metadata.modified().ok()?,
            size: metadata.len(),
        })
    }
}

#[derive(Serialize, Deserialize)]
struct CachedSearch {
    engine: EngineIdentity,
    history: Vec<String>,
    nodes: u32,
    result: SearchResult,
}

#[derive(Default)]
pub(crate) struct TrainingSearchCache {
    entries: VecDeque<CachedSearch>,
    loaded: bool,
    dirty: bool,
}

impl TrainingSearchCache {
    fn load(&mut self, path: &Path) {
        if self.loaded {
            return;
        }
        self.loaded = true;
        if let Ok(file) = fs::File::open(path) {
            if let Ok(entries) = serde_json::from_reader(BufReader::new(file)) {
                self.entries = entries;
                self.entries.truncate(SEARCH_CACHE_LIMIT);
            }
        }
    }

    fn save(&mut self, path: &Path) -> io::Result<()> {
        if !self.dirty {
            return Ok(());
        }
        let Some(parent) = path.parent() else {
            return Ok(());
        };
        fs::create_dir_all(parent)?;
        let mut file = tempfile::NamedTempFile::new_in(parent)?;
        {
            let mut writer = BufWriter::new(file.as_file_mut());
            serde_json::to_writer(&mut writer, &self.entries)?;
            writer.flush()?;
        }
        file.persist(path)?;
        self.dirty = false;
        Ok(())
    }

    fn index(&self, engine: &EngineIdentity, history: &[String], nodes: u32) -> Option<usize> {
        self.entries.iter().position(|entry| {
            entry.nodes == nodes && entry.engine == *engine && entry.history == history
        })
    }

    fn find(
        &mut self,
        engine: &EngineIdentity,
        history: &[String],
        nodes: u32,
    ) -> Option<SearchResult> {
        let index = self.index(engine, history, nodes)?;
        let entry = self.entries.remove(index)?;
        let result = entry.result.clone();
        self.entries.push_front(entry);
        self.dirty |= index != 0;
        Some(result)
    }

    fn insert(
        &mut self,
        engine: &EngineIdentity,
        history: &[String],
        nodes: u32,
        result: SearchResult,
    ) {
        if let Some(index) = self.index(engine, history, nodes) {
            self.entries.remove(index);
        }
        self.entries.push_front(CachedSearch {
            engine: engine.clone(),
            history: history.to_vec(),
            nodes,
            result,
        });
        self.entries.truncate(SEARCH_CACHE_LIMIT);
        self.dirty = true;
    }
}

struct TrainingEngine<'a> {
    path: &'a str,
    identity: Option<EngineIdentity>,
    process: Option<BaseEngine>,
    cache: &'a Mutex<TrainingSearchCache>,
    reuse: bool,
    reused_searches: u32,
}

impl<'a> TrainingEngine<'a> {
    fn new(path: &'a str, cache: &'a Mutex<TrainingSearchCache>, reuse: bool) -> Self {
        Self {
            path,
            identity: EngineIdentity::read(path),
            process: None,
            cache,
            reuse,
            reused_searches: 0,
        }
    }

    async fn compare_before(
        &mut self,
        deadline: Instant,
        cancelled: &AtomicBool,
        fen: &str,
        game: &TrainingGameInput,
        ply: u32,
        nodes: u32,
    ) -> Result<Option<SearchResult>, TrainingStatus> {
        if cancelled.load(Ordering::Relaxed) {
            return Err(TrainingStatus::Cancelled);
        }
        // The played move and the full history preserve repetition and the halfmove clock.
        let history = game
            .moves
            .get(..ply as usize)
            .filter(|moves| !moves.is_empty() && moves.len() <= 1024);
        if let (true, Some(identity), Some(history)) = (self.reuse, &self.identity, history) {
            let cached = self.cache.lock().unwrap().find(identity, history, nodes);
            if let Some(result) = cached.filter(SearchResult::comparable) {
                self.reused_searches += 1;
                return Ok(Some(result));
            }
        }
        if Instant::now() >= deadline {
            return Err(TrainingStatus::TimeLimit);
        }
        let search = async {
            let process = match &mut self.process {
                Some(process) => process,
                slot => slot.insert(init_engine(self.path).await?),
            };
            Ok(compare(process, fen, game, ply, nodes)
                .await?
                .map(SearchResult::from)
                .filter(SearchResult::comparable))
        };
        let result = match run_until(deadline, cancelled, search).await {
            Ok(result) => result,
            Err(status) => {
                // An interrupted UCI search cannot be reused by a later search.
                self.process = None;
                return Err(status);
            }
        };
        if let (Some(identity), Some(history), Some(result)) = (&self.identity, history, &result) {
            self.cache
                .lock()
                .unwrap()
                .insert(identity, history, nodes, result.clone());
        }
        Ok(result)
    }
}

impl TrainingAnalysis {
    fn record_screened(&mut self, target: Target, result: &SearchResult) {
        self.screened += 1;
        let quality = if result.first_choice {
            self.screened_best += 1;
            TrainingScreenedQuality::Best
        } else if result.loss().abs() <= NEAR_BEST_TOLERANCE {
            TrainingScreenedQuality::NearBest
        } else {
            TrainingScreenedQuality::Other
        };
        self.screened_near_best += u32::from(quality != TrainingScreenedQuality::Other);
        self.screened_moves.push(TrainingScreenedMove {
            game_index: target.game as u32,
            ply: target.candidate.ply,
            quality,
        });
    }
}

fn points(score: &ScoreValue, color: Color) -> f32 {
    let sign = if color == Color::White { 1.0 } else { -1.0 };
    match score {
        // Same centipawn curve as getWinChance, with a fixed 1600 baseline.
        ScoreValue::Cp(cp) => 100.0 / (1.0 + (-0.00368208 * *cp as f32 * sign).exp()),
        ScoreValue::Mate(0) => 50.0,
        ScoreValue::Mate(mate) => 50.0 + 50.0 * (*mate as f32 * sign).signum(),
    }
}

fn loss_threshold(kind: TrainingCandidateKind, screening: bool) -> f32 {
    match (kind, screening) {
        (TrainingCandidateKind::LongThink, true) => 8.0,
        (TrainingCandidateKind::LongThink, false) => 12.0,
        (_, true) => 14.0,
        (_, false) => 20.0,
    }
}

fn finding_kind(
    candidate: TrainingCandidate,
    result: &SearchResult,
    screening: bool,
) -> Option<TrainingFindingKind> {
    let loss = result.loss();
    if loss >= loss_threshold(candidate.kind, screening) {
        return Some(TrainingFindingKind::Loss);
    }
    let tolerance = if screening { 5.0 } else { NEAR_BEST_TOLERANCE };
    (matches!(candidate.kind, TrainingCandidateKind::LongThink)
        && candidate.ply > 8
        && (40.0..=95.0).contains(&result.best_points)
        && loss.abs() <= tolerance)
        .then_some(TrainingFindingKind::NearBest)
}

fn exact_line(attrs: Vec<UciInfoAttribute>, fen: &Fen) -> Option<BestMoves> {
    let line = parse_uci_attrs(attrs, fen, &[]).ok()?;
    (line.multipv == 1 && line.depth > 0).then_some(line)
}

async fn search(
    engine: &mut BaseEngine,
    root: &Fen,
    nodes: u32,
    restricted: Option<&str>,
) -> Result<Option<BestMoves>, Error> {
    if let Some(played) = restricted {
        engine
            .send(&format!("go nodes {nodes} searchmoves {played}"))
            .await?;
    } else {
        engine.go(&GoMode::Nodes(nodes)).await?;
    }

    let reader = engine.reader_mut().ok_or(Error::EngineDisconnected)?;
    let mut latest = None;
    while let Some(raw) = reader.next_line().await? {
        match parse_one(&raw) {
            UciMessage::Info(attrs) => {
                if let Some(line) = exact_line(attrs, root) {
                    latest = Some(line);
                }
            }
            UciMessage::BestMove { best_move, .. } => {
                let chosen = best_move.to_string();
                return Ok(latest.filter(|line| {
                    line.uci_moves.first() == Some(&chosen)
                        && restricted.is_none_or(|played| played == chosen)
                }));
            }
            _ if raw.starts_with("bestmove ") => return Ok(None),
            _ => (),
        }
    }
    Err(Error::EngineDisconnected)
}

async fn compare(
    engine: &mut BaseEngine,
    fen: &str,
    game: &TrainingGameInput,
    ply: u32,
    nodes: u32,
) -> Result<Option<Comparison>, Error> {
    let Some(index) = ply.checked_sub(1).map(|i| i as usize) else {
        return Ok(None);
    };
    let Some(played) = game.moves.get(index) else {
        return Ok(None);
    };
    let history = &game.moves[..index];
    let pos = parse_fen_and_apply_moves(fen, history)?;
    if pos.legal_moves().len() < 2 || pos.is_game_over() {
        return Ok(None);
    }
    let mv = played.parse::<UciMove>()?.to_move(&pos)?;
    let played = UciMove::from_move(mv, CastlingMode::Standard).to_string();
    let root = Fen::from_position(&pos, EnPassantMode::Legal);

    // Send the full history so repetition and the halfmove clock remain available to the engine.
    engine.set_position(fen, history).await?;
    let Some(best) = search(engine, &root, nodes, None).await? else {
        return Ok(None);
    };
    let played = if best.uci_moves.first() == Some(&played) {
        best.clone()
    } else {
        let Some(played) = search(engine, &root, nodes, Some(&played)).await? else {
            return Ok(None);
        };
        played
    };
    Ok(Some(Comparison {
        best,
        played,
        color: pos.turn(),
    }))
}

async fn init_engine(path: &str) -> Result<BaseEngine, Error> {
    let mut engine = BaseEngine::spawn(PathBuf::from(path)).await?;
    engine.init_uci().await?;
    engine.set_option("Threads", 1).await?;
    engine.set_option("Hash", 32).await?;
    engine.set_option("MultiPV", 1).await?;
    engine.set_option("UCI_Chess960", "false").await?;
    engine.send("isready").await?;
    engine.wait_for("readyok").await?;
    Ok(engine)
}

async fn run_until<T>(
    deadline: Instant,
    cancelled: &AtomicBool,
    task: impl std::future::Future<Output = Result<T, Error>>,
) -> Result<T, TrainingStatus> {
    tokio::select! {
        biased;
        _ = async {
            while !cancelled.load(Ordering::Relaxed) {
                sleep(Duration::from_millis(75)).await;
            }
        } => Err(TrainingStatus::Cancelled),
        _ = sleep_until(deadline) => Err(TrainingStatus::TimeLimit),
        result = task => result.map_err(|err| {
            warn!("Training analysis failed: {err}");
            TrainingStatus::EngineError
        }),
    }
}

fn targets(games: &[TrainingGameInput]) -> Vec<Target> {
    // Give each game one slot before spending more time on a smaller set of games.
    (0..PRIMARY_SAMPLES_PER_GAME)
        .flat_map(|slot| {
            games.iter().enumerate().filter_map(move |(game, input)| {
                let len = input.candidates.len().min(PRIMARY_SAMPLES_PER_GAME);
                (slot < len).then(|| Target {
                    game,
                    candidate: input.candidates[(slot + game) % len],
                })
            })
        })
        .collect()
}

fn supplemental_targets(games: &[TrainingGameInput]) -> Vec<Target> {
    games
        .iter()
        .enumerate()
        .filter_map(|(game, input)| {
            let &candidate = input.candidates.get(PRIMARY_SAMPLES_PER_GAME)?;
            (!input.candidates[..PRIMARY_SAMPLES_PER_GAME]
                .iter()
                .any(|primary| primary.ply == candidate.ply))
            .then_some(Target { game, candidate })
        })
        .collect()
}

// Protect the normal mix of errors and good long thinks in each pass. When
// both passes are scheduled, leave any additional reviews until both have
// screened their positions and filled their reserved review slots.
enum ReviewPass<'a> {
    Single,
    Primary(&'a mut Vec<(Target, f32)>),
    Supplemental(Vec<(Target, f32)>),
}

fn review_order(
    mut losses: Vec<(Target, f32)>,
    good: Vec<Target>,
    pass: ReviewPass<'_>,
) -> Vec<Target> {
    let slots = match pass {
        ReviewPass::Supplemental(_) => SUPPLEMENTAL_REVIEW_SLOTS,
        _ => PRIMARY_REVIEW_SLOTS,
    };
    losses.sort_by(|(_, a), (_, b)| b.total_cmp(a));
    let mut losses = losses.into_iter();
    let mut good = good.into_iter();
    let mut order: Vec<_> = (0..slots)
        .map_while(|index| {
            if index % 3 == 2 {
                good.next()
                    .or_else(|| losses.next().map(|(target, _)| target))
            } else {
                losses
                    .next()
                    .map(|(target, _)| target)
                    .or_else(|| good.next())
            }
        })
        .collect();

    // Only spend spare time on moves that already meet the stricter review
    // threshold. These still need an independent review before producing a card.
    let remaining =
        losses.filter(|(target, loss)| *loss >= loss_threshold(target.candidate.kind, false));
    match pass {
        ReviewPass::Primary(deferred) => deferred.extend(remaining),
        ReviewPass::Supplemental(mut deferred) => {
            deferred.extend(remaining);
            deferred.sort_by(|(_, a), (_, b)| b.total_cmp(a));
            order.extend(deferred.into_iter().map(|(target, _)| target));
        }
        ReviewPass::Single => order.extend(remaining.map(|(target, _)| target)),
    }
    order
}

// Primary review can finish after the original screening window. Give the
// supplement two thirds of what is left to screen and reserve the rest for review.
fn supplemental_deadlines(now: Instant, end: Instant) -> (Instant, Instant) {
    (end - end.saturating_duration_since(now) / 3, end)
}

async fn diagnose(
    engine: &mut TrainingEngine<'_>,
    games: &[TrainingGameInput],
    cancelled: &AtomicBool,
    progress: impl FnMut(f32),
) -> TrainingAnalysis {
    diagnose_since(engine, games, cancelled, Instant::now(), progress).await
}

async fn diagnose_since(
    engine: &mut TrainingEngine<'_>,
    games: &[TrainingGameInput],
    cancelled: &AtomicBool,
    start: Instant,
    mut progress: impl FnMut(f32),
) -> TrainingAnalysis {
    let deadlines = (start + SCREEN_TIME, start + TOTAL_TIME);
    let supplemental = supplemental_targets(games);
    let mut deferred = Vec::new();
    let (primary_progress, pass) = if supplemental.is_empty() {
        (1.0, ReviewPass::Single)
    } else {
        (0.8, ReviewPass::Primary(&mut deferred))
    };
    let mut report = diagnose_targets(
        engine,
        games,
        targets(games),
        cancelled,
        deadlines,
        pass,
        |fraction| progress(fraction * primary_progress),
    )
    .await;
    if supplemental.is_empty() || report.status != TrainingStatus::Complete {
        return report;
    }

    // Finish primary screening and review before spending time on the extra positions.
    progress(primary_progress);
    let extra = diagnose_targets(
        engine,
        games,
        supplemental,
        cancelled,
        supplemental_deadlines(Instant::now(), deadlines.1),
        ReviewPass::Supplemental(deferred),
        |fraction| progress(primary_progress + fraction * (1.0 - primary_progress)),
    )
    .await;
    report.status = extra.status;
    report.screened += extra.screened;
    report.screened_best += extra.screened_best;
    report.screened_near_best += extra.screened_near_best;
    report.screened_moves.extend(extra.screened_moves);
    report.screened_games = report
        .screened_moves
        .iter()
        .map(|entry| entry.game_index)
        .collect::<HashSet<_>>()
        .len() as u32;
    report.shortlisted += extra.shortlisted;
    report.reviewed += extra.reviewed;
    report.findings.extend(extra.findings);
    report
}

async fn diagnose_targets(
    engine: &mut TrainingEngine<'_>,
    games: &[TrainingGameInput],
    targets: Vec<Target>,
    cancelled: &AtomicBool,
    (screening_deadline, deadline): (Instant, Instant),
    pass: ReviewPass<'_>,
    mut progress: impl FnMut(f32),
) -> TrainingAnalysis {
    let mut report = TrainingAnalysis::default();
    if targets.is_empty() {
        return report;
    }
    let fen = Fen::from_position(&Chess::default(), EnPassantMode::Legal).to_string();
    let mut screened_games = HashSet::new();
    let mut losses = Vec::new();
    let mut good = Vec::new();
    for (index, &target) in targets.iter().enumerate() {
        match engine
            .compare_before(
                screening_deadline,
                cancelled,
                &fen,
                &games[target.game],
                target.candidate.ply,
                SCREEN_NODES,
            )
            .await
        {
            Ok(Some(comparison)) => {
                report.record_screened(target, &comparison);
                screened_games.insert(target.game);
                match finding_kind(target.candidate, &comparison, true) {
                    Some(TrainingFindingKind::Loss) => losses.push((target, comparison.loss())),
                    Some(TrainingFindingKind::NearBest) => good.push(target),
                    None => (),
                }
            }
            Ok(None) => (),
            Err(TrainingStatus::TimeLimit) => report.status = TrainingStatus::TimeLimit,
            Err(status) => {
                report.status = status;
                break;
            }
        }
        progress(0.6 * (index + 1) as f32 / targets.len() as f32);
    }
    report.screened_games = screened_games.len() as u32;
    let shortlist = review_order(losses, good, pass);
    report.shortlisted = shortlist.len() as u32;
    if shortlist.is_empty()
        || matches!(
            report.status,
            TrainingStatus::Cancelled | TrainingStatus::EngineError
        )
    {
        return report;
    }
    progress(0.6);
    for (index, target) in shortlist.iter().enumerate() {
        let ply = target.candidate.ply;
        match engine
            .compare_before(
                deadline,
                cancelled,
                &fen,
                &games[target.game],
                ply,
                REVIEW_NODES,
            )
            .await
        {
            Ok(Some(comparison)) => {
                report.reviewed += 1;
                if let Some(kind) = finding_kind(target.candidate, &comparison, false) {
                    report.findings.push(TrainingFinding {
                        game_index: target.game as u32,
                        ply,
                        kind,
                        loss: comparison.loss().max(0.0),
                        depth: comparison.depth,
                        best_line: comparison.best_line,
                        played_line: comparison.played_line,
                    });
                }
            }
            Ok(None) => (),
            Err(TrainingStatus::TimeLimit) => report.status = TrainingStatus::TimeLimit,
            Err(status) => {
                report.status = status;
                break;
            }
        }
        progress(0.6 + 0.4 * (index + 1) as f32 / shortlist.len() as f32);
    }
    report
}

#[cfg(test)]
mod maia_experiment;

#[tauri::command]
#[specta::specta]
pub async fn analyze_training_positions(
    id: String,
    engine: String,
    games: Vec<TrainingGameInput>,
    reuse_searches: Option<bool>,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<TrainingAnalysis, Error> {
    let cancelled = Arc::new(AtomicBool::new(false));
    state
        .analysis_cancel_flags
        .insert(id.clone(), cancelled.clone());
    let cache = &state.training_search_cache;
    let cache_path = app
        .path()
        .app_cache_dir()
        .ok()
        .map(|dir| dir.join(SEARCH_CACHE_FILE));
    if let Some(path) = &cache_path {
        cache.lock().unwrap().load(path);
    }
    let mut engine = TrainingEngine::new(&engine, cache, reuse_searches.unwrap_or(true));
    let mut last_tick = None;
    let mut report = diagnose(
        &mut engine,
        &games[..games.len().min(MAX_GAMES)],
        &cancelled,
        |progress| {
            let now = Instant::now();
            if last_tick.is_none_or(|last| now - last >= Duration::from_millis(100)) {
                last_tick = Some(now);
                let _ = update_progress(&state.progress_state, &app, id.clone(), progress, false);
            }
        },
    )
    .await;
    report.reused_searches = Some(engine.reused_searches);
    if let Some(path) = cache_path {
        if let Err(error) = cache.lock().unwrap().save(&path) {
            warn!("Could not save training search cache: {error}");
        }
    }
    state.analysis_cancel_flags.remove(&id);
    let _ = update_progress(&state.progress_state, &app, id, 1.0, true);
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(raw: &str) -> Option<BestMoves> {
        let UciMessage::Info(attrs) = parse_one(raw) else {
            panic!("expected a UCI info line");
        };
        exact_line(
            attrs,
            &"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
                .parse()
                .unwrap(),
        )
    }

    #[test]
    fn only_usable_exact_lines_count_as_comparisons() {
        assert!(line("info depth 9 score cp 42 pv e2e4 e7e5").is_some());
        assert!(line("info depth 9 score cp 42 lowerbound pv e2e4").is_none());
        assert!(line("info depth 9 score cp 42 upperbound pv e2e4").is_none());
        assert!(line("info depth 9 pv e2e4").is_none());
        assert!(line("info depth 9 score cp 42 pv e2e5").is_none());
    }

    #[test]
    fn supplemental_screening_uses_remaining_time_without_extending_the_budget() {
        let start = Instant::now();
        let end = start + TOTAL_TIME;
        let late = start + Duration::from_secs(60);
        assert!(late > start + SCREEN_TIME);
        let (screen, review) = supplemental_deadlines(late, end);
        assert_eq!(screen, late + Duration::from_secs(20));
        assert_eq!(review, end);
        assert_eq!(supplemental_deadlines(end, end), (end, end));
        assert_eq!(
            supplemental_deadlines(end + Duration::from_secs(1), end),
            (end, end)
        );
    }

    #[test]
    fn spare_reviews_follow_reserved_slots_and_require_the_final_loss_threshold() {
        let target = |game: usize, kind| Target {
            game,
            candidate: TrainingCandidate { ply: 11, kind },
        };
        let ordinary = |game| target(game, TrainingCandidateKind::Ordinary);
        let long = |game| target(game, TrainingCandidateKind::LongThink);
        let mut losses: Vec<_> = (0..PRIMARY_REVIEW_SLOTS)
            .map(|index| (ordinary(index), 40.0))
            .collect();
        losses.extend([
            (ordinary(100), 20.0),
            (ordinary(101), 19.9),
            (long(102), 12.0),
            (long(103), 11.9),
        ]);
        let mut deferred = Vec::new();
        let primary = review_order(
            losses.clone(),
            Vec::new(),
            ReviewPass::Primary(&mut deferred),
        );
        assert_eq!(primary.len(), PRIMARY_REVIEW_SLOTS);
        assert_eq!(deferred.len(), 2);
        let extra = (200..=200 + SUPPLEMENTAL_REVIEW_SLOTS)
            .map(|index| (ordinary(index), 25.0))
            .collect();
        let supplemental = review_order(extra, Vec::new(), ReviewPass::Supplemental(deferred));
        let games = |list: &[Target]| list.iter().map(|t| t.game).collect::<Vec<_>>();
        assert_eq!(
            games(&supplemental),
            [200, 201, 202, 203, 204, 205, 206, 100, 102]
        );
        let single = review_order(losses, Vec::new(), ReviewPass::Single);
        assert_eq!(games(&single[PRIMARY_REVIEW_SLOTS..]), [100, 102]);
    }

    #[test]
    fn supplemental_positions_run_after_all_primary_positions() {
        let game = |plies: &[u32]| TrainingGameInput {
            moves: Vec::new(),
            candidates: plies
                .iter()
                .map(|&ply| TrainingCandidate {
                    ply,
                    kind: TrainingCandidateKind::Ordinary,
                })
                .collect(),
        };
        let primary = [game(&[1, 3, 5]), game(&[2, 4]), game(&[1])];
        let expanded = [game(&[1, 3, 5, 7, 9]), game(&[2, 4]), game(&[1])];
        let order = |games: &[TrainingGameInput]| {
            targets(games)
                .into_iter()
                .map(|target| (target.game, target.candidate.ply))
                .collect::<Vec<_>>()
        };
        assert_eq!(order(&expanded), order(&primary));
        let extra = supplemental_targets(&expanded);
        assert_eq!(extra.len(), 1);
        assert_eq!((extra[0].game, extra[0].candidate.ply), (0, 7));
        assert!(supplemental_targets(&[game(&[1, 3, 5, 3])]).is_empty());
    }

    #[test]
    fn contradictory_restricted_searches_are_not_evidence_of_poor_play() {
        let result = |score| {
            SearchResult::from(Comparison {
                best: line("info depth 14 score cp 0 pv e2e4").unwrap(),
                played: line(&format!("info depth 14 score cp {score} pv d2d4")).unwrap(),
                color: Color::White,
            })
        };
        assert!(result(20).comparable());
        assert!(!result(100).comparable());
        assert!(result(-100).comparable());
    }

    #[test]
    fn screening_counts_comparable_moves_that_never_become_review_cards() {
        let best = line("info depth 9 score cp 42 pv e2e4 e7e5").unwrap();
        let candidate = TrainingCandidate {
            ply: 1,
            kind: TrainingCandidateKind::Ordinary,
        };
        let mut report = TrainingAnalysis::default();
        for (played, quality) in [
            (best.clone(), TrainingScreenedQuality::Best),
            (
                line("info depth 9 score cp 35 pv d2d4").unwrap(),
                TrainingScreenedQuality::NearBest,
            ),
            (
                line("info depth 9 score cp -35 pv h2h4").unwrap(),
                TrainingScreenedQuality::Other,
            ),
        ] {
            let comparison = SearchResult::from(Comparison {
                best: best.clone(),
                played,
                color: Color::White,
            });
            assert!(finding_kind(candidate, &comparison, true).is_none());
            report.record_screened(Target { game: 2, candidate }, &comparison);
            let screened = report.screened_moves.last().unwrap();
            assert_eq!(
                (screened.game_index, screened.ply, screened.quality),
                (2, 1, quality)
            );
        }
        assert_eq!(report.screened, 3);
        assert_eq!(report.screened_best, 1);
        assert_eq!(report.screened_near_best, 2);
        assert!(report.findings.is_empty());
    }

    #[tokio::test]
    async fn cancellation_interrupts_a_pending_search() {
        let cancelled = AtomicBool::new(false);
        let deadline = Instant::now() + Duration::from_secs(5);
        let result = run_until(deadline, &cancelled, async {
            cancelled.store(true, Ordering::Relaxed);
            std::future::pending::<Result<(), Error>>().await
        })
        .await;
        assert_eq!(result, Err(TrainingStatus::Cancelled));
        assert!(Instant::now() < deadline);
    }

    #[tokio::test]
    #[ignore = "requires a compatible UCI engine in TRAINING_TEST_ENGINE"]
    async fn local_engine_verifies_the_played_move_and_its_reply() {
        let path = std::env::var("TRAINING_TEST_ENGINE").unwrap();
        let game = TrainingGameInput {
            moves: ["e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6", "h5f7"]
                .into_iter()
                .map(str::to_owned)
                .collect(),
            candidates: vec![TrainingCandidate {
                ply: 6,
                kind: TrainingCandidateKind::Quick,
            }],
        };
        let start = Instant::now();
        let cache = Mutex::new(TrainingSearchCache::default());
        let mut engine = TrainingEngine::new(&path, &cache, true);
        let report = diagnose(
            &mut engine,
            std::slice::from_ref(&game),
            &AtomicBool::new(false),
            |_| {},
        )
        .await;
        assert_eq!(report.status, TrainingStatus::Complete);
        assert_eq!(
            (report.screened, report.screened_games, report.reviewed),
            (1, 1, 1)
        );
        let finding = &report.findings[0];
        assert_eq!(finding.kind, TrainingFindingKind::Loss);
        assert_ne!(finding.best_line[0], "Nf6");
        assert_eq!(&finding.played_line[..2], ["Nf6", "Qxf7#"]);
        println!("Stockfish verification took {:?}", start.elapsed());
        assert_eq!(engine.reused_searches, 0);

        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join(SEARCH_CACHE_FILE);
        cache.lock().unwrap().save(&file).unwrap();
        let mut reloaded = TrainingSearchCache::default();
        reloaded.load(&file);
        let reloaded = Mutex::new(reloaded);
        let mut incremental = TrainingEngine::new(&path, &reloaded, true);
        let cancelled = AtomicBool::new(false);
        let start = Instant::now();
        let reused = diagnose(
            &mut incremental,
            std::slice::from_ref(&game),
            &cancelled,
            |_| {},
        )
        .await;
        assert_eq!((reused.screened, reused.reviewed), (1, 1));
        assert_eq!(reused.findings[0].played_line, finding.played_line);
        assert_eq!(incremental.reused_searches, 2);
        assert!(incremental.process.is_none());
        println!("Cached verification took {:?}", start.elapsed());

        let fen = Fen::from_position(&Chess::default(), EnPassantMode::Legal).to_string();
        let mut fresh = TrainingEngine::new(&path, &reloaded, true);
        assert!(matches!(
            fresh
                .compare_before(Instant::now(), &cancelled, &fen, &game, 6, REVIEW_NODES + 1)
                .await,
            Err(TrainingStatus::TimeLimit)
        ));
        assert!(fresh
            .compare_before(Instant::now(), &cancelled, &fen, &game, 6, REVIEW_NODES)
            .await
            .unwrap()
            .is_some());
        assert!(fresh.process.is_none());

        // Only the new comparison starts the engine in an incremental run.
        assert!(incremental
            .compare_before(
                Instant::now() + SCREEN_TIME,
                &cancelled,
                &fen,
                &game,
                5,
                SCREEN_NODES
            )
            .await
            .unwrap()
            .is_some());
        assert_eq!(incremental.reused_searches, 2);
        assert!(incremental.process.is_some());

        let mut forced = TrainingEngine::new(&path, &reloaded, false);
        let rerun = diagnose(&mut forced, &[game], &cancelled, |_| {}).await;
        assert_eq!((rerun.screened, rerun.reviewed), (1, 1));
        assert_eq!(forced.reused_searches, 0);
        assert!(forced.process.is_some());
    }
}
