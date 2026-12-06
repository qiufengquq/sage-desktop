-- 英语规范库：分级语法与核心词表
--
-- 数据源头是 `src/data/reference/*`，经 export-content 生成进内容包后同步；
-- 这里只保存结构化的规范条目，不作为学习记录使用。
-- level 固定为 CEFR 六级，便于按等级筛选与对照。

CREATE TABLE reference_grammar (
  id            TEXT PRIMARY KEY,
  level         TEXT NOT NULL CHECK (level IN ('A1','A2','B1','B2','C1','C2')),
  category      TEXT NOT NULL,
  title         TEXT NOT NULL,
  title_en      TEXT NOT NULL,
  structure     TEXT NOT NULL,
  summary       TEXT NOT NULL,
  examples_json TEXT NOT NULL DEFAULT '[]',
  pitfalls_json TEXT NOT NULL DEFAULT '[]',
  sort_order    INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_reference_grammar_level ON reference_grammar(level, sort_order);

CREATE TABLE reference_words (
  id         TEXT PRIMARY KEY,
  level      TEXT NOT NULL CHECK (level IN ('A1','A2','B1','B2','C1','C2')),
  term       TEXT NOT NULL,
  phonetic   TEXT NOT NULL DEFAULT '',
  pos        TEXT NOT NULL DEFAULT '',
  meaning    TEXT NOT NULL,
  example    TEXT NOT NULL DEFAULT '',
  example_zh TEXT NOT NULL DEFAULT '',
  roots_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_reference_words_level ON reference_words(level, sort_order);
