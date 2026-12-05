//! 学习引擎仓储：只做 SQL 与 JSON 列编解码。
//!
//! 三张内容表结构一致（内置项 + 用户导入项），排序规则也一致：
//! 内置优先、默认项在前、再按 `sort_order`，保证设置页顺序稳定。

use rusqlite::{params, Connection};

use crate::database::now_iso;
use crate::error::{AppError, AppResult};
use crate::models::engine::{LearningModel, Persona, StudyMethod};

const MODEL_COLUMNS: &str = "id, name, description, focus_minutes, daily_minutes, new_ratio, \
                              fun_weight, bias, peak_hours_json, rules_json, builtin";
const METHOD_COLUMNS: &str = "id, name, category, summary, best_for, steps_json, minutes, \
                              intensity, fun, tags_json, builtin";
const PERSONA_COLUMNS: &str = "id, name, role, tone, traits_json, speech_style_json, \
                               avoid_json, opening, system_prompt, builtin";

const ORDER: &str = "ORDER BY builtin DESC, is_default DESC, sort_order, name";

fn decode_list<T: serde::de::DeserializeOwned>(raw: &str) -> Vec<T> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn encode_list<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "[]".to_string())
}

pub fn load_models(conn: &Connection) -> AppResult<Vec<LearningModel>> {
    let sql = format!("SELECT {MODEL_COLUMNS} FROM learning_models {ORDER}");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |row| {
        Ok(LearningModel {
            id: row.get(0)?,
            name: row.get(1)?,
            description: row.get(2)?,
            focus_minutes: row.get(3)?,
            daily_minutes: row.get(4)?,
            new_ratio: row.get(5)?,
            fun_weight: row.get(6)?,
            bias: row.get(7)?,
            peak_hours: decode_list(&row.get::<_, String>(8)?),
            rules: decode_list(&row.get::<_, String>(9)?),
            built_in: row.get::<_, i64>(10)? != 0,
        })
    })?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

pub fn load_methods(conn: &Connection) -> AppResult<Vec<StudyMethod>> {
    let sql = format!("SELECT {METHOD_COLUMNS} FROM study_methods {ORDER}");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |row| {
        Ok(StudyMethod {
            id: row.get(0)?,
            name: row.get(1)?,
            category: row.get(2)?,
            summary: row.get(3)?,
            best_for: row.get(4)?,
            steps: decode_list(&row.get::<_, String>(5)?),
            minutes: row.get(6)?,
            intensity: row.get(7)?,
            fun: row.get(8)?,
            tags: decode_list(&row.get::<_, String>(9)?),
            built_in: row.get::<_, i64>(10)? != 0,
        })
    })?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

pub fn load_personas(conn: &Connection) -> AppResult<Vec<Persona>> {
    let sql = format!("SELECT {PERSONA_COLUMNS} FROM personas {ORDER}");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |row| {
        Ok(Persona {
            id: row.get(0)?,
            name: row.get(1)?,
            role: row.get(2)?,
            tone: row.get(3)?,
            traits: decode_list(&row.get::<_, String>(4)?),
            speech_style: decode_list(&row.get::<_, String>(5)?),
            avoid: decode_list(&row.get::<_, String>(6)?),
            opening: row.get(7)?,
            system_prompt: row.get(8)?,
            built_in: row.get::<_, i64>(9)? != 0,
        })
    })?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

fn table_name(kind: &str) -> AppResult<&'static str> {
    match kind {
        "model" => Ok("learning_models"),
        "method" => Ok("study_methods"),
        "persona" => Ok("personas"),
        _ => Err(AppError::invalid(format!("未知的学习引擎类型：{kind}"))),
    }
}

/// 某个 id 是否已存在（三张表共用一个查询，表名只来自白名单）
pub fn exists(conn: &Connection, kind: &str, id: &str) -> AppResult<bool> {
    let table = table_name(kind)?;
    let count: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM {table} WHERE id = ?1"),
        [id],
        |row| row.get(0),
    )?;
    Ok(count > 0)
}

/// 用户导入项统一追加到末尾
fn next_sort_order(conn: &Connection, kind: &str) -> AppResult<i64> {
    let table = table_name(kind)?;
    let value: i64 = conn.query_row(
        &format!("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM {table}"),
        [],
        |row| row.get(0),
    )?;
    Ok(value)
}

pub fn insert_model(conn: &Connection, model: &LearningModel) -> AppResult<i64> {
    let now = now_iso();
    let sort_order = next_sort_order(conn, "model")?;
    conn.execute(
        "INSERT INTO learning_models
           (id, name, description, focus_minutes, daily_minutes, new_ratio, fun_weight,
            bias, peak_hours_json, rules_json, builtin, is_default, sort_order,
            created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, 0, ?11, ?12, ?12)",
        params![
            model.id,
            model.name,
            model.description,
            model.focus_minutes,
            model.daily_minutes,
            model.new_ratio,
            model.fun_weight,
            model.bias,
            encode_list(&model.peak_hours),
            encode_list(&model.rules),
            sort_order,
            now,
        ],
    )?;
    Ok(sort_order)
}

pub fn insert_method(conn: &Connection, method: &StudyMethod) -> AppResult<i64> {
    let now = now_iso();
    let sort_order = next_sort_order(conn, "method")?;
    conn.execute(
        "INSERT INTO study_methods
           (id, name, category, summary, best_for, steps_json, minutes, intensity, fun,
            tags_json, builtin, is_default, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, 0, ?11, ?12, ?12)",
        params![
            method.id,
            method.name,
            method.category,
            method.summary,
            method.best_for,
            encode_list(&method.steps),
            method.minutes,
            method.intensity,
            method.fun,
            encode_list(&method.tags),
            sort_order,
            now,
        ],
    )?;
    Ok(sort_order)
}

pub fn insert_persona(conn: &Connection, persona: &Persona) -> AppResult<i64> {
    let now = now_iso();
    let sort_order = next_sort_order(conn, "persona")?;
    conn.execute(
        "INSERT INTO personas
           (id, name, role, tone, traits_json, speech_style_json, avoid_json,
            opening, system_prompt, builtin, is_default, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, 0, ?10, ?11, ?11)",
        params![
            persona.id,
            persona.name,
            persona.role,
            persona.tone,
            encode_list(&persona.traits),
            encode_list(&persona.speech_style),
            encode_list(&persona.avoid),
            persona.opening,
            persona.system_prompt,
            sort_order,
            now,
        ],
    )?;
    Ok(sort_order)
}

/// 只删用户导入项；内置项返回 0，由服务层转成可读错误
pub fn delete_user_entry(conn: &Connection, kind: &str, id: &str) -> AppResult<usize> {
    let table = table_name(kind)?;
    Ok(conn.execute(
        &format!("DELETE FROM {table} WHERE id = ?1 AND builtin = 0"),
        [id],
    )?)
}

pub fn selection_load(conn: &Connection) -> AppResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare("SELECT kind, id FROM engine_selection")?;
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

pub fn selection_set(conn: &Connection, kind: &str, id: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO engine_selection(kind, id, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(kind) DO UPDATE SET id = excluded.id, updated_at = excluded.updated_at",
        params![kind, id, now_iso()],
    )?;
    Ok(())
}

pub fn selection_clear(conn: &Connection, kind: &str) -> AppResult<()> {
    conn.execute("DELETE FROM engine_selection WHERE kind = ?1", [kind])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;

    #[test]
    fn built_in_content_is_ordered_with_defaults_first() {
        let db = Database::open_in_memory_with_content().expect("open");
        db.with_conn(|conn| {
            let models = load_models(conn)?;
            assert!(!models.is_empty(), "内容包应包含学习模型");
            assert!(models[0].built_in);

            let methods = load_methods(conn)?;
            assert!(methods.iter().any(|item| item.id == "method_spaced"));

            let personas = load_personas(conn)?;
            assert_eq!(personas.len(), 3, "系统默认人设应为 3 个");
            Ok(())
        })
        .expect("load");
    }
}
