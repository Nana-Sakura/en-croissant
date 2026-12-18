use super::{parse_uci_attrs, BestMoves, Error, Fen, UciInfoAttribute};
use crate::engine::EngineLog;
use vampirc_uci::{parse_one, UciMessage, UciOptionConfig};

/// A UCI engine without a MultiPV option only promises one line.
pub(super) fn multipv_limit(handshake: &[EngineLog]) -> u16 {
    for entry in handshake {
        let EngineLog::Engine(line) = entry else {
            continue;
        };
        if let UciMessage::Option(UciOptionConfig::Spin { name, max, .. }) = parse_one(line) {
            if name.eq_ignore_ascii_case("MultiPV") {
                return max.unwrap_or(u16::MAX as i64).clamp(1, u16::MAX as i64) as u16;
            }
        }
    }
    1
}

/// Collect one complete MultiPV iteration at a time for both live analysis and reports.
#[derive(Default)]
pub(super) struct Variations {
    count: u16,
    pending: Vec<BestMoves>,
    pub(super) complete: Vec<BestMoves>,
}

impl Variations {
    pub(super) fn new(count: u16) -> Self {
        Self {
            count,
            ..Self::default()
        }
    }

    pub(super) fn update(
        &mut self,
        attrs: Vec<UciInfoAttribute>,
        fen: &Fen,
        moves: &[String],
    ) -> Result<bool, Error> {
        // Statistics and status messages can appear between any two PVs.
        if !attrs
            .iter()
            .any(|attr| matches!(attr, UciInfoAttribute::Pv(_)))
        {
            return Ok(false);
        }
        let line = match parse_uci_attrs(attrs, fen, moves) {
            Ok(line) => line,
            Err(e) => {
                self.pending.clear();
                return match e {
                    Error::NoMovesFound => Ok(false),
                    _ => Err(e),
                };
            }
        };
        if line.multipv == 1 {
            self.pending.clear();
        }
        if line.multipv as usize != self.pending.len() + 1
            || self
                .pending
                .iter()
                .any(|other| other.depth != line.depth || other.uci_moves[0] == line.uci_moves[0])
            || self
                .complete
                .first()
                .is_some_and(|best| line.depth < best.depth)
        {
            self.pending.clear();
            return Ok(false);
        }
        self.pending.push(line);
        if self.pending.len() != self.count as usize {
            return Ok(false);
        }

        // A repeated depth replaces its old value. Never carry evidence across
        // a different leader, skipped depth, new position or single-PV search.
        if let [best, second, ..] = self.complete.as_slice() {
            let current = &mut self.pending[0];
            if current.uci_moves[0] == best.uci_moves[0] {
                if current.depth == best.depth {
                    current.recent_scores.clone_from(&best.recent_scores);
                } else if current.depth == best.depth + 1 {
                    let mut recent = vec![(best.score.value.clone(), second.score.value.clone())];
                    if let Some(older) = &best.recent_scores {
                        recent.extend(older.iter().take(3).cloned());
                    }
                    current.recent_scores = Some(recent);
                }
            }
        }
        std::mem::swap(&mut self.complete, &mut self.pending);
        self.pending.clear();
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vampirc_uci::uci::ScoreValue;

    #[test]
    fn requested_lines_cannot_exceed_the_engine_capability() {
        let hash = EngineLog::Engine("option name Hash type spin default 16 min 1 max 4096".into());
        assert_eq!(multipv_limit(&[hash]), 1);
        let lines = EngineLog::Engine("option name MultiPV type spin default 1 min 1 max 2".into());
        assert_eq!(multipv_limit(&[lines]), 2);
    }

    fn feed(lines: &mut Variations, line: &str) -> bool {
        let UciMessage::Info(attrs) = parse_one(&format!("info {line}")) else {
            panic!("invalid test message")
        };
        lines.update(attrs, &Fen::default(), &[]).unwrap()
    }

    #[test]
    fn only_distinct_scored_lines_of_one_iteration_are_published() {
        let mut v = Variations::new(2);
        for bad in [
            "depth 15 multipv 2 pv d2d4",
            "depth 15 multipv 2 score cp 0 lowerbound pv d2d4",
            "depth 15 multipv 2 score cp 20 upperbound pv d2d4",
            "depth 15 multipv 2 score mate 0 pv d2d4",
            "depth 15 multipv 2 score cp 20 pv e2e4",
            "depth 14 multipv 2 score cp 20 pv d2d4",
            "depth 15 multipv 3 score cp 20 pv d2d4",
        ] {
            assert!(!feed(&mut v, "depth 15 multipv 1 score cp 30 pv e2e4"));
            assert!(!feed(&mut v, bad));
            assert!(v.complete.is_empty());
        }
        assert!(!feed(&mut v, "depth 15 multipv 1 score cp 30 pv e2e4"));
        assert!(!feed(&mut v, "depth 16 multipv 1 score cp 25 pv d2d4"));
        assert!(!feed(&mut v, "depth 16 nodes 1000 nps 2000"));
        assert!(feed(&mut v, "depth 16 multipv 2 score cp 23 pv g1f3"));
        assert!(!feed(&mut v, "depth 17 multipv 1 score cp 50 pv e2e4"));
        assert!(!feed(
            &mut v,
            "depth 17 multipv 2 score cp 15 lowerbound pv d2d4"
        ));
        assert_eq!(v.complete[0].depth, 16);
        assert_eq!(v.complete[0].uci_moves[0], "d2d4");
    }

    #[test]
    fn history_requires_consecutive_depths_and_the_same_leader() {
        let mut v = Variations::new(2);
        let pair = |v: &mut Variations, depth, first, second| {
            assert!(!feed(
                v,
                &format!("depth {depth} multipv 1 score cp {depth} pv {first}")
            ));
            assert!(feed(
                v,
                &format!("depth {depth} multipv 2 score cp 5 pv {second}")
            ));
        };
        for d in 10..=16 {
            pair(&mut v, d, "e2e4", "d2d4");
        }
        pair(&mut v, 16, "e2e4", "g1f3");
        let scores = v.complete[0].recent_scores.as_ref().unwrap();
        assert_eq!(scores.len(), 4);
        assert_eq!(scores[0], (ScoreValue::Cp(15), ScoreValue::Cp(5)));
        assert_eq!(scores[3].0, ScoreValue::Cp(12));
        assert!(v.complete[1].recent_scores.is_none());
        pair(&mut v, 17, "d2d4", "e2e4");
        assert!(v.complete[0].recent_scores.is_none());
        pair(&mut v, 19, "d2d4", "e2e4");
        assert!(v.complete[0].recent_scores.is_none());
    }

    #[test]
    fn single_pv_never_implies_a_runner_up() {
        let mut v = Variations::new(1);
        assert!(feed(&mut v, "depth 18 score cp 12 pv e2e4"));
        assert!(feed(&mut v, "depth 19 score cp 10 pv e2e4"));
        assert!(!feed(&mut v, "depth 18 score cp 40 pv d2d4"));
        assert_eq!(v.complete[0].depth, 19);
        assert!(v.complete[0].recent_scores.is_none());
    }
}
