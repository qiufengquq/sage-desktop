-- 学习引擎：学习模型 / 学习方法 / AI 人设 + 当前选择
--
-- 内置项由内容包同步（builtin = 1，is_default 标记系统默认），
-- 用户导入项 builtin = 0。两者存在同一张表里，便于统一查询与切换；
-- 内置项不可删除，只能切换。
--
-- JSON 列只存展示用的字符串数组（peak_hours / rules / steps / tags …），
-- 需要筛选的字段一律单列存储。

CREATE TABLE learning_models (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  focus_minutes   INTEGER NOT NULL DEFAULT 25,
  daily_minutes   INTEGER NOT NULL DEFAULT 40,
  new_ratio       REAL NOT NULL DEFAULT 0.3,
  fun_weight      REAL NOT NULL DEFAULT 0.5,
  bias            TEXT NOT NULL DEFAULT 'balanced',
  peak_hours_json TEXT NOT NULL DEFAULT '[]',
  rules_json      TEXT NOT NULL DEFAULT '[]',
  builtin         INTEGER NOT NULL DEFAULT 1,
  is_default      INTEGER NOT NULL DEFAULT 0,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX idx_learning_models_order ON learning_models(builtin, is_default, sort_order);

CREATE TABLE study_methods (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  category   TEXT NOT NULL DEFAULT 'memory',
  summary    TEXT NOT NULL DEFAULT '',
  best_for   TEXT NOT NULL DEFAULT '',
  steps_json TEXT NOT NULL DEFAULT '[]',
  minutes    INTEGER NOT NULL DEFAULT 10,
  intensity  INTEGER NOT NULL DEFAULT 3,
  fun        INTEGER NOT NULL DEFAULT 3,
  tags_json  TEXT NOT NULL DEFAULT '[]',
  builtin    INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_study_methods_order ON study_methods(builtin, is_default, sort_order);

CREATE TABLE personas (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  role              TEXT NOT NULL DEFAULT '',
  tone              TEXT NOT NULL DEFAULT 'custom',
  traits_json       TEXT NOT NULL DEFAULT '[]',
  speech_style_json TEXT NOT NULL DEFAULT '[]',
  avoid_json        TEXT NOT NULL DEFAULT '[]',
  opening           TEXT NOT NULL DEFAULT '',
  system_prompt     TEXT NOT NULL DEFAULT '',
  builtin           INTEGER NOT NULL DEFAULT 1,
  is_default        INTEGER NOT NULL DEFAULT 0,
  sort_order        INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX idx_personas_order ON personas(builtin, is_default, sort_order);

-- 当前选择：kind = model | method | persona，每个 kind 一行。
-- 没有行时由服务层回退到 is_default 的条目，不在读取路径上写库。
CREATE TABLE engine_selection (
  kind       TEXT PRIMARY KEY,
  id         TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
