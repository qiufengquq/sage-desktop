//! 学习引擎编排：读取快照、切换、导入与移除。
//!
//! 三条不变式：
//! 1. 读取路径不写库——`engine_selection` 没有行时按 `is_default` 回退；
//! 2. 内置项不可删除、不可被导入覆盖；
//! 3. 切换不存在的 id 一律 `not_found`，不做静默兜底。

use std::collections::HashMap;

use chrono::Local;
use rusqlite::{Connection, OptionalExtension};

use crate::error::{AppError, AppResult};
use crate::models::engine::{
    EngineKit, EngineSelection, EngineSnapshot, LearningModel, Persona, StudyMethod,
};
use crate::repositories::engine_repository as repo;
use crate::services::plan_service;

/// 一次导入的条数上限，避免异常输入拖垮事务
const IMPORT_LIMIT: usize = 50;

fn valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() < 2 || bytes.len() > 64 {
        return false;
    }
    let first = bytes[0];
    if !first.is_ascii_alphanumeric() {
        return false;
    }
    bytes
        .iter()
        .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_' || *byte == b'-')
}

fn ensure_id(id: &str) -> AppResult<()> {
    if valid_id(id) {
        Ok(())
    } else {
        Err(AppError::invalid(format!(
            "id「{id}」不合法：只允许字母、数字、下划线与连字符，2–64 位"
        )))
    }
}

fn ensure_name(name: &str) -> AppResult<()> {
    if name.trim().is_empty() {
        return Err(AppError::invalid("名称不能为空"));
    }
    if name.chars().count() > 40 {
        return Err(AppError::invalid("名称最多 40 个字符"));
    }
    Ok(())
}

/// 有存量选择且指向仍然存在的条目就用它，否则回退到排序后的第一项（默认内置项）
fn pick_id<T>(
    stored: Option<&String>,
    items: &[T],
    id_of: impl Fn(&T) -> &str,
) -> AppResult<String> {
    if let Some(value) = stored {
        if items.iter().any(|item| id_of(item) == value.as_str()) {
            return Ok(value.clone());
        }
    }

    items
        .first()
        .map(|item| id_of(item).to_string())
        .ok_or_else(|| AppError::new("unavailable", "学习引擎内容为空，请重新安装应用"))
}

pub fn snapshot(conn: &Connection) -> AppResult<EngineSnapshot> {
    let models = repo::load_models(conn)?;
    let methods = repo::load_methods(conn)?;
    let personas = repo::load_personas(conn)?;

    let stored: HashMap<String, String> = repo::selection_load(conn)?.into_iter().collect();

    let selection = EngineSelection {
        model_id: pick_id(stored.get("model"), &models, |item| item.id.as_str())?,
        method_id: pick_id(stored.get("method"), &methods, |item| item.id.as_str())?,
        persona_id: pick_id(stored.get("persona"), &personas, |item| item.id.as_str())?,
    };

    Ok(EngineSnapshot {
        models,
        methods,
        personas,
        selection,
    })
}

/// 当前生效的每日学习分钟数。
///
/// 设置页不再提供独立的"学习节奏"：节奏的唯一入口是学习模型。
/// `user_profiles.daily_minutes` 只作为回退值（老库、空内容包），
/// 计划与首页目标都通过这里取值，避免两套真相。
pub fn effective_daily_minutes(conn: &Connection) -> AppResult<Option<i64>> {
    let minutes = conn
        .query_row(
            "SELECT daily_minutes
               FROM learning_models
              WHERE id = COALESCE(
                    (SELECT id FROM engine_selection WHERE kind = 'model'),
                    (SELECT id FROM learning_models
                      WHERE is_default = 1
                      ORDER BY builtin DESC, sort_order
                      LIMIT 1))",
            [],
            |row| row.get::<_, i64>(0),
        )
        .optional()?;
    Ok(minutes)
}

pub fn activate(conn: &Connection, kind: &str, id: &str) -> AppResult<EngineSnapshot> {
    if !repo::exists(conn, kind, id)? {
        return Err(AppError::not_found(format!("学习引擎条目 {id}")));
    }
    repo::selection_set(conn, kind, id)?;

    // 切模型等于换节奏：按新预算重排今天的计划，
    // 否则任务时长会与刚选的模型对不上。
    if kind == "model" {
        plan_service::regenerate(conn, Local::now(), "regenerate")?;
    }

    snapshot(conn)
}

fn ensure_no_conflict<'a>(
    conn: &Connection,
    kind: &str,
    ids: impl Iterator<Item = &'a str>,
) -> AppResult<()> {
    for id in ids {
        if repo::exists(conn, kind, id)? {
            return Err(AppError::invalid(format!(
                "id「{id}」已存在（内置项不可覆盖），请改名后再导入"
            )));
        }
    }
    Ok(())
}

fn validate_models(models: &[LearningModel]) -> AppResult<()> {
    if models.is_empty() {
        return Err(AppError::invalid("导入内容里没有学习模型"));
    }
    if models.len() > IMPORT_LIMIT {
        return Err(AppError::invalid(format!(
            "一次最多导入 {IMPORT_LIMIT} 个学习模型"
        )));
    }
    for model in models {
        ensure_id(&model.id)?;
        ensure_name(&model.name)?;
    }
    Ok(())
}

fn validate_methods(methods: &[StudyMethod]) -> AppResult<()> {
    if methods.is_empty() {
        return Err(AppError::invalid("导入内容里没有学习方法"));
    }
    if methods.len() > IMPORT_LIMIT {
        return Err(AppError::invalid(format!(
            "一次最多导入 {IMPORT_LIMIT} 个学习方法"
        )));
    }
    for method in methods {
        ensure_id(&method.id)?;
        ensure_name(&method.name)?;
        if method.steps.is_empty() {
            return Err(AppError::invalid(format!("{} 缺少可执行步骤", method.name)));
        }
    }
    Ok(())
}

fn validate_personas(personas: &[Persona]) -> AppResult<()> {
    if personas.is_empty() {
        return Err(AppError::invalid("导入内容里没有人设"));
    }
    if personas.len() > IMPORT_LIMIT {
        return Err(AppError::invalid(format!(
            "一次最多导入 {IMPORT_LIMIT} 个人设"
        )));
    }
    for persona in personas {
        ensure_id(&persona.id)?;
        ensure_name(&persona.name)?;
    }
    Ok(())
}

pub fn import(conn: &Connection, kit: EngineKit) -> AppResult<EngineSnapshot> {
    match kit {
        EngineKit::Model { models } => {
            validate_models(&models)?;
            ensure_no_conflict(conn, "model", models.iter().map(|model| model.id.as_str()))?;
            for mut model in models {
                model.built_in = false;
                repo::insert_model(conn, &model)?;
            }
        }
        EngineKit::Method { methods } => {
            validate_methods(&methods)?;
            ensure_no_conflict(
                conn,
                "method",
                methods.iter().map(|method| method.id.as_str()),
            )?;
            for mut method in methods {
                method.built_in = false;
                repo::insert_method(conn, &method)?;
            }
        }
        EngineKit::Persona { personas } => {
            validate_personas(&personas)?;
            ensure_no_conflict(
                conn,
                "persona",
                personas.iter().map(|persona| persona.id.as_str()),
            )?;
            for mut persona in personas {
                persona.built_in = false;
                repo::insert_persona(conn, &persona)?;
            }
        }
    }

    snapshot(conn)
}

pub fn remove(conn: &Connection, kind: &str, id: &str) -> AppResult<EngineSnapshot> {
    let removed = repo::delete_user_entry(conn, kind, id)?;
    if removed == 0 {
        return Err(AppError::invalid(
            "系统默认项不能删除；如果这是自定义项，它可能已经被移除",
        ));
    }

    // 删掉的正是当前选择：清掉选择行，读取时自动回退到默认内置项
    let stored: HashMap<String, String> = repo::selection_load(conn)?.into_iter().collect();
    if stored.get(kind).map(String::as_str) == Some(id) {
        repo::selection_clear(conn, kind)?;
    }

    snapshot(conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;

    fn seeded() -> Database {
        use crate::repositories::{state_repository, user_repository};

        let db = Database::open_in_memory_with_content().expect("open");
        // 与 AppState::init 一致：资料与学习态行必须在，计划生成依赖它们
        db.with_tx(|tx| {
            user_repository::ensure_seeded(tx)?;
            state_repository::ensure_rows_for_all_entities(tx)?;
            Ok(())
        })
        .expect("seed");
        db
    }

    #[test]
    fn snapshot_falls_back_to_default_when_selection_is_empty() {
        let db = seeded();
        db.with_conn(|conn| {
            let snapshot = snapshot(conn)?;
            assert_eq!(snapshot.selection.model_id, "model_balanced");
            assert_eq!(snapshot.selection.method_id, "method_spaced");
            assert_eq!(snapshot.selection.persona_id, "persona_buddy");
            Ok(())
        })
        .expect("snapshot");
    }

    #[test]
    fn activate_switches_and_persists() {
        let db = seeded();
        db.with_tx(|tx| {
            let next = activate(tx, "persona", "persona_coach")?;
            assert_eq!(next.selection.persona_id, "persona_coach");
            Ok(())
        })
        .expect("activate");

        db.with_conn(|conn| {
            assert_eq!(snapshot(conn)?.selection.persona_id, "persona_coach");
            Ok(())
        })
        .expect("verify");
    }

    #[test]
    fn activating_model_changes_effective_budget() {
        let db = seeded();
        db.with_conn(|conn| {
            assert_eq!(effective_daily_minutes(conn)?, Some(40));
            Ok(())
        })
        .expect("default budget");

        db.with_tx(|tx| activate(tx, "model", "model_sprint"))
            .expect("activate model");

        db.with_conn(|conn| {
            assert_eq!(
                effective_daily_minutes(conn)?,
                Some(30),
                "切换学习模型后每日预算应跟着变"
            );
            Ok(())
        })
        .expect("updated budget");
    }

    #[test]
    fn activate_unknown_id_is_not_found() {
        let db = seeded();
        let outcome = db.with_tx(|tx| activate(tx, "persona", "persona_missing"));
        assert!(outcome.is_err(), "未知人设应报错");
    }

    #[test]
    fn import_adds_custom_entries_and_rejects_conflicts() {
        let db = seeded();
        let kit = EngineKit::Persona {
            personas: vec![Persona {
                id: "persona_test".into(),
                name: "测试人设".into(),
                role: "陪练".into(),
                tone: "calm".into(),
                traits: vec!["耐心".into()],
                speech_style: vec!["短句".into()],
                avoid: vec![],
                opening: "开始吧".into(),
                system_prompt: "保持克制".into(),
                built_in: false,
            }],
        };

        db.with_tx(|tx| import(tx, kit)).expect("import");
        db.with_conn(|conn| {
            let snapshot = snapshot(conn)?;
            let custom = snapshot
                .personas
                .iter()
                .find(|item| item.id == "persona_test")
                .expect("导入项应存在");
            assert!(!custom.built_in, "导入项不能标记为内置");
            Ok(())
        })
        .expect("verify");

        let conflict = db.with_tx(|tx| {
            import(
                tx,
                EngineKit::Persona {
                    personas: vec![Persona {
                        id: "persona_coach".into(),
                        name: "覆盖内置".into(),
                        role: String::new(),
                        tone: "custom".into(),
                        traits: vec![],
                        speech_style: vec![],
                        avoid: vec![],
                        opening: String::new(),
                        system_prompt: String::new(),
                        built_in: false,
                    }],
                },
            )
        });
        assert!(conflict.is_err(), "内置 id 不能被覆盖");
    }

    #[test]
    fn remove_rejects_built_in_and_clears_stale_selection() {
        let db = seeded();
        let built_in = db.with_tx(|tx| remove(tx, "persona", "persona_buddy"));
        assert!(built_in.is_err(), "内置项不可删除");

        let kit = EngineKit::Persona {
            personas: vec![Persona {
                id: "persona_temp".into(),
                name: "临时".into(),
                role: "陪练".into(),
                tone: "calm".into(),
                traits: vec![],
                speech_style: vec![],
                avoid: vec![],
                opening: String::new(),
                system_prompt: String::new(),
                built_in: false,
            }],
        };
        db.with_tx(|tx| import(tx, kit)).expect("import");
        db.with_tx(|tx| activate(tx, "persona", "persona_temp"))
            .expect("activate");

        db.with_tx(|tx| remove(tx, "persona", "persona_temp"))
            .expect("remove");
        db.with_conn(|conn| {
            assert_eq!(
                snapshot(conn)?.selection.persona_id,
                "persona_buddy",
                "删除当前项后应回退默认"
            );
            Ok(())
        })
        .expect("verify");
    }
}
