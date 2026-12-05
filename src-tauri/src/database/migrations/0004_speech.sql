-- 语音输入：本地发音词库 + 识别纠错记录
--
-- 词库由 vocabulary 同步而来（term / phonetic / meaning），
-- vector 存字符 n-gram 稀疏向量，用于上下文相关的相似度检索。
-- 纠错记录保存"听错 -> 纠正"的样本，供后续个性化排序使用。

CREATE TABLE speech_lexicon (
  entity_id   TEXT PRIMARY KEY REFERENCES entities(id) ON DELETE CASCADE,
  term        TEXT NOT NULL,
  phonetic    TEXT NOT NULL DEFAULT '',
  meaning     TEXT NOT NULL DEFAULT '',
  vector      TEXT NOT NULL DEFAULT '[]',
  usage_count INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_speech_lexicon_term ON speech_lexicon(term);

CREATE TABLE speech_corrections (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  raw        TEXT NOT NULL,
  corrected  TEXT NOT NULL,
  entity_id  TEXT REFERENCES entities(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_speech_corrections_entity ON speech_corrections(entity_id);
