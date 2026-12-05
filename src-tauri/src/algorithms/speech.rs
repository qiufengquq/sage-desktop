//! 面向英语学习者的语音识别纠错。
//!
//! 识别引擎本身只给"听上去是什么"，这里解决两件本地问题：
//!   1. 发音不标准（v/w、th/s、l/r、清浊辅音混淆）——用音近骨架 + 编辑距离；
//!   2. 口语化 / 前后文不全——用字符 n-gram 向量检索 + 当前界面 / 已学单词加权。
//!
//! 所有候选都来自本地词库（`speech_lexicon`），不会引入词库外的词。

use std::collections::HashMap;

/// 低于这个分数不改写，宁可保留识别原文
pub const MIN_MATCH_SCORE: f64 = 0.72;
/// 上下文命中时的加分
pub const CONTEXT_BOOST: f64 = 0.08;
/// 到期复习词的加分
pub const DUE_BOOST: f64 = 0.04;
/// 短语匹配要求更高，避免把两个普通词拼成无关短语
pub const PHRASE_SCORE: f64 = 0.82;

/// 常见口语填充词：识别结果里直接丢弃
const FILLERS: &[&str] = &["um", "uh", "er", "ah", "hmm", "mm"];

/// 不该被纠错改写的功能词
const STOPWORDS: &[&str] = &[
    "the", "a", "an", "to", "of", "in", "on", "at", "is", "are", "was", "were", "be", "been",
    "and", "or", "but", "it", "its", "i", "you", "we", "they", "he", "she", "my", "your", "this",
    "that", "these", "those", "for", "with", "as", "by", "from", "so", "do", "does", "did",
];

/// 一个本地词库候选（由服务层装配，算法层不触库）
pub struct CandidateRef<'a> {
    pub entity_id: &'a str,
    pub term: &'a str,
    /// 由 `phonetic_key(term)` 计算，服务层缓存
    pub phonetic_key: &'a str,
    /// 排序后的稀疏 n-gram 向量
    pub vector: &'a [(String, f64)],
    pub in_context: bool,
    pub due: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Match {
    pub token: String,
    pub term: String,
    pub entity_id: String,
    pub score: f64,
    pub in_context: bool,
}

#[derive(Debug, Clone, Default)]
pub struct Correction {
    pub text: String,
    pub matches: Vec<Match>,
}

/* --------------------------------- 基础工具 -------------------------------- */

/// 归一化：小写、去标点、压缩空白，只保留字母数字与空格
pub fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last_space = false;
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_space = false;
        } else if (ch.is_whitespace() || ch == '-' || ch == '\'' || ch == '’')
            && !last_space
            && !out.is_empty()
        {
            out.push(' ');
            last_space = true;
        }
    }
    out.trim().to_string()
}

/// 发音骨架：把易混辅音折叠成同一类，再压掉元音与重复字母。
///
/// 这不是严格的 Metaphone，而是针对中国英语学习者的高频混淆：
///   p/b、t/d、k/g/c/q、f/v/w、s/z/x/sh/th、r/l。
pub fn phonetic_key(word: &str) -> String {
    let chars: Vec<char> = word
        .to_lowercase()
        .chars()
        .filter(|ch| ch.is_ascii_alphabetic())
        .collect();
    if chars.is_empty() {
        return String::new();
    }

    let mut codes: Vec<char> = Vec::with_capacity(chars.len());
    let mut index = 0;
    while index < chars.len() {
        let current = chars[index];
        let next = chars.get(index + 1).copied();
        let (code, step) = match (current, next) {
            ('t', Some('h')) => ('S', 2),
            ('s', Some('h')) => ('S', 2),
            ('c', Some('h')) => ('X', 2),
            ('p', Some('h')) => ('F', 2),
            ('w', Some('h')) => ('V', 2),
            ('c', Some('k')) => ('K', 2),
            ('q', Some('u')) => ('K', 2),
            ('n', Some('g')) => ('N', 2),
            _ => (map_char(current), 1),
        };
        index += step;
        if code == '\0' {
            continue;
        }
        if codes.last() != Some(&code) {
            codes.push(code);
        }
    }

    if codes.is_empty() {
        // 全是元音（are / eye）时保留首字母，避免退化成空串
        return chars[0].to_ascii_uppercase().to_string();
    }
    codes.into_iter().collect()
}

fn map_char(ch: char) -> char {
    match ch {
        'a' | 'e' | 'i' | 'o' | 'u' | 'y' => '\0',
        'b' | 'p' => 'P',
        'd' | 't' => 'T',
        'k' | 'g' | 'c' | 'q' => 'K',
        'f' | 'v' | 'w' => 'F',
        's' | 'z' | 'x' => 'S',
        'r' | 'l' => 'R',
        'm' => 'M',
        'n' => 'N',
        'j' => 'J',
        'h' => 'H',
        other => other.to_ascii_uppercase(),
    }
}

/// Levenshtein 距离（短词，O(n*m) 足够）
pub fn levenshtein(left: &str, right: &str) -> usize {
    let a: Vec<char> = left.chars().collect();
    let b: Vec<char> = right.chars().collect();
    if a.is_empty() {
        return b.len();
    }
    if b.is_empty() {
        return a.len();
    }

    let mut previous: Vec<usize> = (0..=b.len()).collect();
    let mut current = vec![0usize; b.len() + 1];
    for (i, ca) in a.iter().enumerate() {
        current[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cost = usize::from(ca != cb);
            current[j + 1] = (previous[j + 1] + 1)
                .min(current[j] + 1)
                .min(previous[j] + cost);
        }
        std::mem::swap(&mut previous, &mut current);
    }
    previous[b.len()]
}

/// 字符 n-gram 稀疏向量，按 key 排序，便于稳定存储与比较
pub fn ngram_vector(text: &str, n: usize) -> Vec<(String, f64)> {
    let normalized = normalize(text);
    let chars: Vec<char> = normalized.chars().collect();
    if chars.is_empty() {
        return Vec::new();
    }
    if chars.len() < n {
        return vec![(normalized, 1.0)];
    }

    let mut counts: HashMap<String, f64> = HashMap::new();
    for window in chars.windows(n) {
        let gram: String = window.iter().collect();
        *counts.entry(gram).or_insert(0.0) += 1.0;
    }
    let mut vector: Vec<(String, f64)> = counts.into_iter().collect();
    vector.sort_by(|left, right| left.0.cmp(&right.0));
    vector
}

/// 余弦相似度
pub fn cosine(left: &[(String, f64)], right: &[(String, f64)]) -> f64 {
    if left.is_empty() || right.is_empty() {
        return 0.0;
    }
    let lookup: HashMap<&str, f64> = right.iter().map(|(k, v)| (k.as_str(), *v)).collect();
    let mut dot = 0.0;
    let mut left_norm = 0.0;
    for (key, value) in left {
        left_norm += value * value;
        if let Some(other) = lookup.get(key.as_str()) {
            dot += value * other;
        }
    }
    let right_norm: f64 = right.iter().map(|(_, value)| value * value).sum();
    if left_norm == 0.0 || right_norm == 0.0 {
        return 0.0;
    }
    dot / (left_norm.sqrt() * right_norm.sqrt())
}

/* --------------------------------- 相似度 --------------------------------- */

/// 综合"拼写 + 音近 + 向量"的相似度（0–1）
pub fn similarity(heard: &str, term: &str) -> f64 {
    let heard_norm = normalize(heard);
    let term_norm = normalize(term);
    if heard_norm.is_empty() || term_norm.is_empty() {
        return 0.0;
    }
    if heard_norm == term_norm {
        return 1.0;
    }

    let max_len = heard_norm.chars().count().max(term_norm.chars().count());
    let orthographic = 1.0 - levenshtein(&heard_norm, &term_norm) as f64 / max_len as f64;

    let heard_key = phonetic_key(&heard_norm);
    let term_key = phonetic_key(&term_norm);
    let key_max = heard_key.chars().count().max(term_key.chars().count());
    let phonetic = if key_max == 0 {
        0.0
    } else {
        1.0 - levenshtein(&heard_key, &term_key) as f64 / key_max as f64
    };

    let heard_vector = ngram_vector(&format!("{heard_norm} {heard_key}"), 2);
    let term_vector = ngram_vector(&format!("{term_norm} {term_key}"), 2);
    let vector = cosine(&heard_vector, &term_vector);

    (0.30 * orthographic + 0.45 * phonetic + 0.25 * vector).clamp(0.0, 1.0)
}

/// 短语相似度：词数相同时逐词比较再平均，能容忍中间某个词的小偏差。
pub fn phrase_similarity(heard: &str, term: &str) -> f64 {
    let heard_words: Vec<&str> = heard.split_whitespace().collect();
    let term_words: Vec<&str> = term.split_whitespace().collect();
    if heard_words.len() == term_words.len() && heard_words.len() > 1 {
        let pairs: Vec<(&str, &str)> = heard_words
            .iter()
            .copied()
            .zip(term_words.iter().copied())
            .collect();
        let total: f64 = pairs
            .iter()
            .map(|(left, right)| similarity(left, right))
            .sum();
        let leading = pairs
            .iter()
            .take_while(|(left, right)| normalize(left) == normalize(right))
            .count();
        // 开头连续正确的词说明上下文对得上，给一点确认分
        (total / term_words.len() as f64 + 0.03 * leading as f64).clamp(0.0, 1.0)
    } else {
        similarity(heard, term)
    }
}

fn final_score(score: f64, candidate: &CandidateRef<'_>) -> f64 {
    let boost = if candidate.in_context {
        CONTEXT_BOOST
    } else if candidate.due {
        DUE_BOOST
    } else {
        0.0
    };
    (score + boost).clamp(0.0, 1.0)
}

/* --------------------------------- 文本纠正 -------------------------------- */

#[derive(Debug, Clone)]
struct Segment {
    text: String,
    /// 是否为可参与匹配的英文词
    word: bool,
}

fn split_segments(transcript: &str) -> Vec<Segment> {
    let mut segments: Vec<Segment> = Vec::new();
    let mut buffer = String::new();
    let mut buffer_is_word = false;

    for ch in transcript.chars() {
        let is_word = ch.is_ascii_alphabetic() || ch == '\'' || ch == '’';
        if is_word {
            if !buffer.is_empty() && !buffer_is_word {
                segments.push(Segment {
                    text: std::mem::take(&mut buffer),
                    word: false,
                });
            }
            buffer.push(ch);
            buffer_is_word = true;
        } else {
            if !buffer.is_empty() && buffer_is_word {
                segments.push(Segment {
                    text: std::mem::take(&mut buffer),
                    word: true,
                });
            }
            buffer.push(ch);
            buffer_is_word = false;
        }
    }

    if !buffer.is_empty() {
        segments.push(Segment {
            text: buffer,
            word: buffer_is_word,
        });
    }
    segments
}

fn is_stopword(token: &str) -> bool {
    STOPWORDS.contains(&normalize(token).as_str())
}

fn is_filler(token: &str) -> bool {
    FILLERS.contains(&normalize(token).as_str())
}

/// 用本地词库纠正整段口语化文本。
///
/// 返回纠正后的文本与命中的词条；不做句法改写，只替换"听错"的单词/短语。
pub fn correct(transcript: &str, candidates: &[CandidateRef<'_>]) -> Correction {
    if transcript.trim().is_empty() {
        return Correction::default();
    }

    let mut segments = split_segments(transcript);
    let word_indexes: Vec<usize> = segments
        .iter()
        .enumerate()
        .filter_map(|(index, segment)| segment.word.then_some(index))
        .collect();
    if word_indexes.is_empty() {
        return Correction {
            text: transcript.to_string(),
            matches: Vec::new(),
        };
    }

    let phrases: Vec<&CandidateRef<'_>> = candidates
        .iter()
        .filter(|candidate| candidate.term.contains(' '))
        .collect();
    let single_words: Vec<&CandidateRef<'_>> = candidates
        .iter()
        .filter(|candidate| !candidate.term.contains(' '))
        .collect();

    let mut matches: Vec<Match> = Vec::new();
    let mut cursor = 0;

    while cursor < word_indexes.len() {
        let start = word_indexes[cursor];

        // 1) 先尝试 3–2 词短语，命中后整体替换
        let mut phrase_hit: Option<(usize, &CandidateRef<'_>, f64)> = None;
        for length in (2..=3).rev() {
            if cursor + length > word_indexes.len() {
                continue;
            }
            let indexes = &word_indexes[cursor..cursor + length];
            // 词与词之间只能有空白，避免跨标点拼短语
            let contiguous = indexes.windows(2).all(|pair| {
                segments[pair[0] + 1..pair[1]]
                    .iter()
                    .all(|segment| !segment.word && segment.text.trim().is_empty())
            });
            if !contiguous {
                continue;
            }
            let heard = indexes
                .iter()
                .map(|index| normalize(&segments[*index].text))
                .collect::<Vec<_>>()
                .join(" ");

            for candidate in &phrases {
                if candidate.term.split_whitespace().count() != length {
                    continue;
                }
                let score = final_score(phrase_similarity(&heard, candidate.term), candidate);
                if score >= PHRASE_SCORE && phrase_hit.is_none_or(|(_, _, best)| score > best) {
                    phrase_hit = Some((length, candidate, score));
                }
            }
            if phrase_hit.is_some() {
                break;
            }
        }

        if let Some((length, candidate, score)) = phrase_hit {
            let indexes = &word_indexes[cursor..cursor + length];
            // 先记下原话，再改写，避免 token 变成纠正后的内容
            let original = indexes
                .iter()
                .map(|index| segments[*index].text.clone())
                .collect::<Vec<_>>()
                .join(" ");
            segments[start].text = candidate.term.to_string();
            for index in indexes.iter().skip(1) {
                segments[*index].text.clear();
            }
            matches.push(Match {
                token: original,
                term: candidate.term.to_string(),
                entity_id: candidate.entity_id.to_string(),
                score,
                in_context: candidate.in_context,
            });
            cursor += length;
            continue;
        }

        // 2) 单词匹配
        let token = segments[start].text.clone();
        let normalized_token = normalize(&token);
        if normalized_token.is_empty() || is_filler(&normalized_token) {
            segments[start].text.clear();
            cursor += 1;
            continue;
        }

        let mut best: Option<(&CandidateRef<'_>, f64)> = None;
        for candidate in &single_words {
            let score = final_score(similarity(&normalized_token, candidate.term), candidate);
            if best.is_none_or(|(_, current)| score > current) {
                best = Some((candidate, score));
            }
        }

        if let Some((candidate, score)) = best {
            let candidate_norm = normalize(candidate.term);
            let should_replace = score >= MIN_MATCH_SCORE
                && candidate_norm != normalized_token
                && !is_stopword(&normalized_token)
                && (normalized_token.chars().count() >= 3 || candidate_norm.chars().count() >= 3);

            if should_replace {
                segments[start].text = candidate.term.to_string();
                matches.push(Match {
                    token,
                    term: candidate.term.to_string(),
                    entity_id: candidate.entity_id.to_string(),
                    score,
                    in_context: candidate.in_context,
                });
            }
        }

        cursor += 1;
    }

    let joined: String = segments
        .iter()
        .filter(|segment| !segment.text.is_empty() || !segment.word)
        .map(|segment| segment.text.as_str())
        .collect::<String>();

    // 删除填充词后可能留下连续空格，统一压成一个
    let mut text = String::with_capacity(joined.len());
    let mut last_space = false;
    for ch in joined.trim().chars() {
        if ch == ' ' {
            if !last_space {
                text.push(ch);
            }
            last_space = true;
        } else {
            text.push(ch);
            last_space = false;
        }
    }

    Correction { text, matches }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::OnceLock;

    struct Fixture {
        entity_id: &'static str,
        term: &'static str,
        key: String,
        vector: Vec<(String, f64)>,
    }

    fn fixtures() -> &'static Vec<Fixture> {
        static CACHE: OnceLock<Vec<Fixture>> = OnceLock::new();
        CACHE.get_or_init(|| {
            [
                ("v_pacific", "pacific"),
                ("v_specific", "specific"),
                ("v_very", "very"),
                ("v_look_after", "look after"),
                ("v_review", "review"),
            ]
            .into_iter()
            .map(|(entity_id, term)| Fixture {
                entity_id,
                term,
                key: phonetic_key(term),
                vector: ngram_vector(&format!("{term} {}", phonetic_key(term)), 2),
            })
            .collect()
        })
    }

    fn refs() -> Vec<CandidateRef<'static>> {
        fixtures()
            .iter()
            .map(|fixture| CandidateRef {
                entity_id: fixture.entity_id,
                term: fixture.term,
                phonetic_key: fixture.key.as_str(),
                vector: fixture.vector.as_slice(),
                in_context: false,
                due: false,
            })
            .collect()
    }

    #[test]
    fn phonetic_key_collapses_common_confusions() {
        assert_eq!(phonetic_key("very"), phonetic_key("wery"));
        assert_eq!(phonetic_key("think"), phonetic_key("sink"));
        assert_eq!(phonetic_key("light"), phonetic_key("right"));
        assert_eq!(phonetic_key("pacific"), "PKFK");
    }

    #[test]
    fn similarity_tolerates_non_standard_pronunciation() {
        assert!(similarity("pasific", "pacific") > MIN_MATCH_SCORE);
        assert!(similarity("wery", "very") > 0.85);
        assert!(
            phrase_similarity("look afer", "look after") > 0.82,
            "phrase score = {}",
            phrase_similarity("look afer", "look after")
        );
        assert!(similarity("hello", "pacific") < 0.5);
    }

    #[test]
    fn correct_replaces_mispronounced_word() {
        let refs = refs();
        let result = correct("we crossed the pasific ocean", &refs);
        assert_eq!(result.text, "we crossed the pacific ocean");
        assert_eq!(result.matches.len(), 1);
        assert_eq!(result.matches[0].term, "pacific");
    }

    #[test]
    fn correct_matches_two_word_phrase() {
        let refs = refs();
        let result = correct("please look afer the baby", &refs);
        assert_eq!(result.text, "please look after the baby");
        assert!(result.matches.iter().any(|item| item.term == "look after"));
    }

    #[test]
    fn correct_drops_fillers_and_keeps_correct_words() {
        let refs = refs();
        let result = correct("um the review is good", &refs);
        assert_eq!(result.text, "the review is good");
        assert!(result.matches.is_empty(), "正确文本不应被改写");
    }

    #[test]
    fn context_boost_raises_same_candidate_score() {
        let base = similarity("pasific", "pacific");
        let plain = final_score(
            base,
            &CandidateRef {
                entity_id: "v_pacific",
                term: "pacific",
                phonetic_key: "PKFK",
                vector: &[],
                in_context: false,
                due: false,
            },
        );
        let boosted = final_score(
            base,
            &CandidateRef {
                entity_id: "v_pacific",
                term: "pacific",
                phonetic_key: "PKFK",
                vector: &[],
                in_context: true,
                due: false,
            },
        );
        assert!(boosted > plain);
    }

    #[test]
    fn normalization_keeps_sentence_spacing() {
        assert_eq!(normalize("  Hello,   World! "), "hello world");
    }

    #[test]
    fn vector_cosine_is_bounded() {
        let left = ngram_vector("pacific", 2);
        let right = ngram_vector("pacific", 2);
        assert!((cosine(&left, &right) - 1.0).abs() < 1e-9);
        assert!(cosine(&left, &ngram_vector("specific", 2)) < 1.0);
    }
}
