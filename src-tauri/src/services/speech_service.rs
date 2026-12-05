//! 语音识别结果的本地点评与纠正。
//!
//! 识别引擎（内置离线模型）只负责给出原始文本；这里再结合：
//!
//! - 文本规范化（分段识别拼接的断词、口吃重复、中英夹用空格）；
//! - 本地发音词库（`speech_lexicon`，来源仅 vocabulary）；
//! - 当前页面传入的上下文实体（练习草案 / 正在学习的词）；
//! - 到期复习状态；
//!
//! 做音近匹配与向量检索，把"发音不标准"的口语纠正成词库里的词。

use std::collections::HashSet;

use chrono::Local;
use rusqlite::Connection;

use crate::algorithms::speech::{self, CandidateRef};
use crate::algorithms::srs;
use crate::error::{AppError, AppResult};
use crate::models::speech::{SpeechMatchView, SpeechRecognitionView};
use crate::repositories::speech_repository;

/// 单次识别的文本上限，避免异常输入拖垮算法
pub const MAX_TRANSCRIPT_CHARS: usize = 2000;

struct Prepared {
    entity_id: String,
    term: String,
    phonetic_key: String,
    vector: Vec<(String, f64)>,
    in_context: bool,
    due: bool,
}

pub fn recognize(
    conn: &Connection,
    raw: &str,
    context_entity_ids: &[String],
    _page: Option<&str>,
) -> AppResult<SpeechRecognitionView> {
    let transcript = raw.trim();
    if transcript.is_empty() {
        return Err(AppError::invalid("语音识别结果为空"));
    }
    if transcript.chars().count() > MAX_TRANSCRIPT_CHARS {
        return Err(AppError::invalid("语音内容过长，请分段输入"));
    }

    // 1. 词库与内容库对齐；向量只算一次
    speech_repository::sync_from_vocabulary(conn)?;
    for (entity_id, term) in speech_repository::pending_vectors(conn)? {
        let key = speech::phonetic_key(&term);
        let vector = speech::ngram_vector(&format!("{term} {key}"), 2);
        let json = serde_json::to_string(&vector)
            .map_err(|err| AppError::internal(format!("向量序列化失败：{err}")))?;
        speech_repository::set_vector(conn, &entity_id, &json)?;
    }

    let rows = speech_repository::load_lexicon(conn)?;
    if rows.is_empty() {
        return Ok(SpeechRecognitionView {
            corrected_text: transcript.to_string(),
            matches: Vec::new(),
            lexicon_size: 0,
        });
    }

    // 中文等非拉丁文本不做词库纠错：词库是英文词，
    // 硬纠只会把中文句子改成不相干的英文词。
    if !transcript.chars().any(|ch| ch.is_ascii_alphabetic()) {
        return Ok(SpeechRecognitionView {
            corrected_text: transcript.to_string(),
            matches: Vec::new(),
            lexicon_size: rows.len() as i64,
        });
    }

    // 2. 装配候选：上下文 / 到期状态参与加权
    let now_at = srs::iso_from_ms(Local::now().timestamp_millis());
    let context: HashSet<&str> = context_entity_ids.iter().map(String::as_str).collect();

    let prepared: Vec<Prepared> = rows
        .into_iter()
        .map(|row| {
            let key = speech::phonetic_key(&row.term);
            let vector = serde_json::from_str::<Vec<(String, f64)>>(&row.vector_json)
                .ok()
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| speech::ngram_vector(&format!("{} {}", row.term, key), 2));
            Prepared {
                in_context: context.contains(row.entity_id.as_str()),
                due: matches!(&row.due_at, Some(due) if due.as_str() <= now_at.as_str()),
                entity_id: row.entity_id,
                term: row.term,
                phonetic_key: key,
                vector,
            }
        })
        .collect();

    let refs: Vec<CandidateRef<'_>> = prepared
        .iter()
        .map(|item| CandidateRef {
            entity_id: &item.entity_id,
            term: &item.term,
            phonetic_key: &item.phonetic_key,
            vector: &item.vector,
            in_context: item.in_context,
            due: item.due,
        })
        .collect();

    // 3. 纠错
    let correction = speech::correct(transcript, &refs);

    for item in &correction.matches {
        speech_repository::bump_usage(conn, &item.entity_id)?;
    }
    if correction.text != transcript {
        speech_repository::record_correction(
            conn,
            transcript,
            &correction.text,
            correction
                .matches
                .first()
                .map(|item| item.entity_id.as_str()),
        )?;
    }

    Ok(SpeechRecognitionView {
        corrected_text: correction.text,
        matches: correction
            .matches
            .into_iter()
            .map(|item| SpeechMatchView {
                token: item.token,
                term: item.term,
                entity_id: item.entity_id,
                score: item.score,
                in_context: item.in_context,
            })
            .collect(),
        lexicon_size: speech_repository::count(conn)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;

    fn seeded() -> Database {
        Database::open_in_memory_with_content().expect("open")
    }

    #[test]
    fn lexicon_is_synced_from_vocabulary_not_invented() {
        let db = seeded();
        let (lexicon, vocabulary): (i64, i64) = db
            .with_tx(|tx| {
                let view = recognize(tx, "hello there", &[], None)?;
                assert!(view.lexicon_size > 0);
                let vocab: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM vocabulary v JOIN entities e ON e.id = v.entity_id
                      WHERE e.deprecated_at IS NULL",
                    [],
                    |row| row.get(0),
                )?;
                Ok((view.lexicon_size, vocab))
            })
            .expect("recognize");

        assert_eq!(lexicon, vocabulary, "词库只能来自 vocabulary");
    }

    #[test]
    fn unknown_text_is_left_untouched() {
        let db = seeded();
        let result = db
            .with_tx(|tx| recognize(tx, "zzzz qqqq", &[], None))
            .expect("recognize");
        assert_eq!(result.corrected_text, "zzzz qqqq");
        assert!(result.matches.is_empty());
    }

    #[test]
    fn chinese_transcript_is_not_rewritten_by_english_lexicon() {
        let db = seeded();
        let result = db
            .with_tx(|tx| recognize(tx, "我今天想练一下口语", &[], None))
            .expect("recognize");
        assert_eq!(result.corrected_text, "我今天想练一下口语");
        assert!(result.matches.is_empty());
    }

    #[test]
    fn empty_transcript_is_rejected() {
        let db = seeded();
        let outcome = db.with_tx(|tx| recognize(tx, "   ", &[], None));
        assert!(outcome.is_err());
    }

    #[test]
    fn correction_is_persisted_for_future_personalization() {
        let db = seeded();
        db.with_tx(|tx| {
            // 取一个长单词，模拟"尾音吞掉"的口音
            let term: String = tx.query_row(
                "SELECT v.term FROM vocabulary v JOIN entities e ON e.id = v.entity_id
                      WHERE e.deprecated_at IS NULL AND length(v.term) >= 6
                        AND v.term NOT LIKE '% %'
                      ORDER BY length(v.term) DESC LIMIT 1",
                [],
                |row| row.get(0),
            )?;
            let mut chars = term.chars();
            chars.next_back();
            let heard: String = chars.collect();
            let raw = format!("the {heard} is here");
            let view = recognize(tx, &raw, &[], None)?;
            assert_ne!(view.corrected_text, raw, "吞音后应能用词库补全");
            assert!(!view.matches.is_empty());

            let count: i64 =
                tx.query_row("SELECT COUNT(*) FROM speech_corrections", [], |row| {
                    row.get(0)
                })?;
            assert!(count >= 1, "纠正样本应落库");
            Ok::<_, AppError>(())
        })
        .expect("recognize");
    }
}
