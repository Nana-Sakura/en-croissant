use std::collections::{HashMap, HashSet};

use log::info;
use serde::{Deserialize, Serialize};
use shakmaty::{fen::Fen, san::San, uci::UciMove, Chess, EnPassantMode, Position, Setup};

use lazy_static::lazy_static;
use specta::Type;
use strsim::{jaro_winkler, sorensen_dice};

use crate::error::Error;

#[derive(Debug, Clone)]
struct Opening {
    _eco: String,
    name: String,
    setup: Setup,
    pgn: Option<String>,
}

#[derive(Debug, Clone, Type, Serialize)]
pub struct OutOpening {
    name: String,
    fen: String,
}

#[derive(Deserialize)]
struct OpeningRecord {
    eco: String,
    name: String,
    pgn: String,
}

const TSV_DATA: [&[u8]; 5] = [
    include_bytes!("../data/a.tsv"),
    include_bytes!("../data/b.tsv"),
    include_bytes!("../data/c.tsv"),
    include_bytes!("../data/d.tsv"),
    include_bytes!("../data/e.tsv"),
];

const FISCHER_RANDOM_DATA: &[u8] = include_bytes!("../data/frc.tsv");

#[derive(Deserialize)]
struct FischerRandomRecord {
    name: String,
    fen: String,
}

#[tauri::command]
#[specta::specta]
pub fn get_opening_from_fen(fen: &str) -> Result<String, Error> {
    let fen: Fen = fen.parse()?;
    get_opening_from_setup(fen.into_setup())
}

#[tauri::command]
#[specta::specta]
pub fn get_opening_from_name(name: &str) -> Result<String, Error> {
    OPENINGS
        .iter()
        .find(|o| o.name == name)
        .map(|o| o.pgn.clone().expect("opening without pgn"))
        .ok_or_else(|| Error::NoOpeningFound)
}

#[tauri::command]
#[specta::specta]
pub fn get_opening_from_fens(fens: Vec<String>) -> Result<String, Error> {
    for fen in fens.into_iter().rev() {
        if let Ok(opening) = get_opening_from_fen(&fen) {
            return Ok(opening);
        }
    }
    Err(Error::NoOpeningFound)
}

/// Builds the hash key of a position for the opening book.
///
/// The book matches on the piece placement, the side to move and the castling
/// rights only. Clocks and the en passant square are ignored, since the same
/// opening position can be reached with different clocks and the book must not
/// care about them.
fn opening_key(fen: &str) -> Option<String> {
    let mut parts = fen.split_whitespace();
    let board = parts.next()?;
    let turn = parts.next()?;
    let castling = parts.next()?;
    Some(format!("{board} {turn} {castling}"))
}

fn position_key(pos: &Chess) -> String {
    opening_key(&Fen::from_position(pos, EnPassantMode::Legal).to_string())
        .expect("a valid FEN has three fields")
}

/// Whether the position is part of the opening book, i.e. it is reachable by
/// one of the named opening lines shipped with the application.
pub fn position_in_book(fen: &str) -> bool {
    opening_key(fen).is_some_and(|key| OPENING_BOOK.contains(&key))
}

#[tauri::command]
#[specta::specta]
pub fn is_position_in_book(fen: &str) -> bool {
    position_in_book(fen)
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrainingOpening {
    book_plies: u32,
    pub(crate) departure_ply: Option<u32>,
    opening: Option<String>,
}

pub(crate) fn inspect_training_opening(moves: &[String]) -> Option<TrainingOpening> {
    if moves.is_empty() {
        return None;
    }
    let mut position = Chess::default();
    let mut result = TrainingOpening {
        book_plies: 0,
        departure_ply: None,
        opening: None,
    };
    // A position match also recognizes transpositions into established lines.
    for (index, played) in moves.iter().take(80).enumerate() {
        let played = played.parse::<UciMove>().ok()?.to_move(&position).ok()?;
        position.play_unchecked(played);
        let ply = index as u32 + 1;
        let key = position_key(&position);
        if !OPENING_BOOK.contains(&key) {
            result.departure_ply = Some(ply);
            break;
        }
        result.book_plies = ply;
        if let Some(opening) = NAMED_OPENING_POSITIONS.get(&key) {
            result.opening = Some((*opening).to_owned());
        }
    }
    Some(result)
}

#[tauri::command]
#[specta::specta]
pub async fn inspect_training_openings(games: Vec<Vec<String>>) -> Vec<Option<TrainingOpening>> {
    games
        .iter()
        .take(100)
        .map(|moves| inspect_training_opening(moves))
        .collect()
}

pub fn get_opening_from_setup(setup: Setup) -> Result<String, Error> {
    OPENINGS
        .iter()
        .find(|o| o.setup == setup)
        .map(|o| o.name.clone())
        .ok_or_else(|| Error::NoOpeningFound)
}

#[tauri::command]
#[specta::specta]
pub async fn search_opening_name(query: String) -> Result<Vec<OutOpening>, Error> {
    let lower_query = query.to_lowercase();
    let scores = OPENINGS
        .iter()
        .map(|opening| {
            let lower_name = opening.name.to_lowercase();
            let sorenson_score = sorensen_dice(&lower_query, &lower_name);
            let jaro_score = jaro_winkler(&lower_query, &lower_name);
            let score = sorenson_score.max(jaro_score);
            (opening.clone(), score)
        })
        .collect::<Vec<_>>();
    let mut best_matches = scores
        .into_iter()
        .filter(|(_, score)| *score > 0.8)
        .collect::<Vec<_>>();

    best_matches.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());

    let best_matches_names = best_matches
        .iter()
        .map(|(o, _)| o.clone())
        .take(15)
        .map(|o| OutOpening {
            name: o.name,
            fen: Fen::try_from_setup(o.setup.clone()).unwrap().to_string(),
        })
        .collect();
    Ok(best_matches_names)
}

lazy_static! {
    static ref NAMED_OPENING_POSITIONS: HashMap<String, &'static str> = {
        let mut positions = HashMap::new();
        for opening in OPENINGS.iter().filter(|opening| opening.pgn.is_some()) {
            if let Ok(fen) = Fen::try_from_setup(opening.setup.clone()) {
                if let Some(key) = opening_key(&fen.to_string()) {
                    positions.entry(key).or_insert(opening.name.as_str());
                }
            }
        }
        positions
    };
    static ref OPENINGS: Vec<Opening> = {
        info!("Initializing openings table...");

        let mut positions = vec![
            Opening {
                _eco: "Extra".to_string(),
                name: "Starting Position".to_string(),
                setup: Setup::default(),
                pgn: None,
            },
            Opening {
                _eco: "Extra".to_string(),
                name: "Empty Board".to_string(),
                setup: Setup::empty(),
                pgn: None,
            },
        ];

        for tsv in TSV_DATA {
            let mut rdr = csv::ReaderBuilder::new().delimiter(b'\t').from_reader(tsv);
            for result in rdr.deserialize() {
                let record: OpeningRecord = result.expect("Failed to deserialize opening");
                let mut pos = Chess::default();
                for token in record.pgn.split_whitespace() {
                    if let Ok(san) = token.parse::<San>() {
                        pos.play_unchecked(san.to_move(&pos).expect("legal move"));
                    }
                }
                positions.push(Opening {
                    _eco: record.eco,
                    name: record.name,
                    setup: pos.to_setup(EnPassantMode::Legal),
                    pgn: Some(record.pgn),
                });
            }
        }
        let mut rdr = csv::ReaderBuilder::new()
            .delimiter(b'\t')
            .from_reader(FISCHER_RANDOM_DATA);
        for result in rdr.deserialize() {
            let record: FischerRandomRecord = result.expect("Failed to deserialize opening");
            let fen: Fen = record.fen.parse().expect("Failed to parse fen");
            positions.push(Opening {
                _eco: "FRC".to_string(),
                name: record.name,
                setup: fen.into_setup(),
                pgn: None,
            });
        }
        positions
    };
}

lazy_static! {
    /// Every position that appears in a named opening line, including the
    /// intermediate positions of the line. This is what makes "book move"
    /// detection possible: a move is a book move when the resulting position is
    /// still part of known opening theory.
    static ref OPENING_BOOK: HashSet<String> = {
        info!("Initializing opening book positions...");

        let mut book: HashSet<String> = HashSet::new();
        for opening in OPENINGS.iter() {
            if let Some(pgn) = &opening.pgn {
                let mut pos = Chess::default();
                book.insert(position_key(&pos));
                for token in pgn.split_whitespace() {
                    if let Ok(san) = token.parse::<San>() {
                        if let Ok(mv) = san.to_move(&pos) {
                            pos.play_unchecked(mv);
                            book.insert(position_key(&pos));
                        }
                    }
                }
            } else if let Ok(fen) = Fen::try_from_setup(opening.setup.clone()) {
                if let Some(key) = opening_key(&fen.to_string()) {
                    book.insert(key);
                }
            }
        }
        info!("Opening book contains {} positions", book.len());
        book
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_get_opening() {
        let opening =
            get_opening_from_fen("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPPKPPP/RNBQ1BNR b kq - 1 2")
                .unwrap();
        assert_eq!(opening, "Bongcloud Attack");
    }

    #[test]
    fn test_position_in_book() {
        // The starting position is theory.
        assert!(position_in_book(
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        ));
        // 1. e4 e5 is theory, regardless of the clocks.
        assert!(position_in_book(
            "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 5 9"
        ));
        // A random endgame is not.
        assert!(!position_in_book("8/8/8/8/8/8/8/K6k w - - 0 1"));
    }

    #[test]
    fn training_opening_stops_at_the_first_departure() {
        let moves = ["e2e4", "e7e5", "e1e2", "a7a6", "e2e1"].map(str::to_owned);
        let report = inspect_training_opening(&moves).unwrap();
        assert_eq!(report.book_plies, 3);
        assert_eq!(report.departure_ply, Some(4));
        assert_eq!(report.opening.as_deref(), Some("Bongcloud Attack"));
        assert_eq!(
            inspect_training_opening(&moves[..3]).unwrap().departure_ply,
            None
        );
        assert!(inspect_training_opening(&["e2e5".into()]).is_none());
    }
}
