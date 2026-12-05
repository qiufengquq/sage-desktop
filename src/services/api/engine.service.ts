import type {
  ApiResult,
  EngineKind,
  EngineKit,
  EngineSnapshot,
  RequestOptions,
} from "@/types";
import { defaultEngineSelection } from "@/services/mock/engine";
import { latency } from "@/services/mock/base";
import { rebuildPlan } from "@/services/data/learning-db";
import { commitDb, getDb } from "@/stores/learning-store";
import { COMMANDS } from "./contracts";
import { serve } from "./transport";

/**
 * 学习引擎：学习模型 / 学习方法 / AI 人设的选择与导入。
 *
 * 与项目的其他服务一样，页面只看到 `ApiResult<EngineSnapshot>`：
 * - mock：直接读写本地快照（`LearningDb.engine`）；
 * - backend：Rust 侧三张表 + `engine_selection`。
 * 两种数据源返回同一形状，设置页不需要分支。
 */

const SELECTION_KEY = {
  model: "modelId",
  method: "methodId",
  persona: "personaId",
} as const;

function itemsOf(snapshot: EngineSnapshot, kind: EngineKind) {
  if (kind === "model") return snapshot.models;
  if (kind === "method") return snapshot.methods;
  return snapshot.personas;
}

function fail(code: "not_found" | "invalid_argument", message: string): never {
  throw { code, message, detail: message, retryable: false };
}

function snapshot(): EngineSnapshot {
  return getDb().engine;
}

function withKit(engine: EngineSnapshot, kit: EngineKit): EngineSnapshot {
  switch (kit.kind) {
    case "model":
      return { ...engine, models: [...engine.models, ...kit.models] };
    case "method":
      return { ...engine, methods: [...engine.methods, ...kit.methods] };
    case "persona":
      return { ...engine, personas: [...engine.personas, ...kit.personas] };
  }
}

function kitItems(kit: EngineKit) {
  switch (kit.kind) {
    case "model":
      return kit.models;
    case "method":
      return kit.methods;
    case "persona":
      return kit.personas;
  }
}

/** 读取当前引擎快照 */
export function getSnapshot(options: RequestOptions = {}): Promise<ApiResult<EngineSnapshot>> {
  return serve(
    COMMANDS.engineSnapshot,
    async () => {
      await latency(options.signal);
      return snapshot();
    },
    { request: options },
  );
}

/** 切换当前学习模型 / 学习方法 / 人设 */
export function activate(
  kind: EngineKind,
  id: string,
  options: RequestOptions = {},
): Promise<ApiResult<EngineSnapshot>> {
  return serve(
    COMMANDS.engineActivate,
    async () => {
      await latency(options.signal);
      const engine = snapshot();
      if (!itemsOf(engine, kind).some((item) => item.id === id)) {
        fail("not_found", `找不到要启用的条目：${id}`);
      }
      const next = commitDb((db) => {
        const withSelection = {
          ...db,
          engine: {
            ...db.engine,
            selection: { ...db.engine.selection, [SELECTION_KEY[kind]]: id },
          },
        };
        // 学习模型就是"节奏"：切换后按新预算重排今天的计划，
        // 否则任务时长会与用户刚选的模型对不上。
        return kind === "model"
          ? rebuildPlan(withSelection, { reason: "regenerate", now: new Date() })
          : withSelection;
      });
      return next.engine;
    },
    { args: { kind, id }, request: options, invalidate: true },
  );
}

/**
 * 导入一个统一格式的配置包。
 *
 * 内置项不可覆盖：id 与任何已有条目冲突时整体拒绝，
 * 让用户明确改 id，而不是悄悄替换掉系统默认。
 */
export function importKit(
  kit: EngineKit,
  options: RequestOptions = {},
): Promise<ApiResult<EngineSnapshot>> {
  return serve(
    COMMANDS.engineImport,
    async () => {
      await latency(options.signal);
      const engine = snapshot();
      const existing = new Set(
        [...engine.models, ...engine.methods, ...engine.personas].map((item) => item.id),
      );
      const conflicts = kitItems(kit)
        .map((item) => item.id)
        .filter((id) => existing.has(id));
      if (conflicts.length > 0) {
        fail("invalid_argument", `以下 id 已存在，请改名后再导入：${conflicts.join("、")}`);
      }

      const next = commitDb((db) => ({ ...db, engine: withKit(db.engine, kit) }));
      return next.engine;
    },
    { args: { kit }, request: options, invalidate: true },
  );
}

/** 删除导入项；内置项不可删。删除当前选中项时回退到系统默认。 */
export function removeEntry(
  kind: EngineKind,
  id: string,
  options: RequestOptions = {},
): Promise<ApiResult<EngineSnapshot>> {
  return serve(
    COMMANDS.engineRemove,
    async () => {
      await latency(options.signal);
      const engine = snapshot();
      const target = itemsOf(engine, kind).find((item) => item.id === id);
      if (!target) fail("not_found", `找不到要删除的条目：${id}`);
      if (target!.builtIn) fail("invalid_argument", "系统默认项不能删除，可以切换成别的");

      const remaining = itemsOf(engine, kind).filter((item) => item.id !== id);
      const fallback = defaultEngineSelection()[SELECTION_KEY[kind]];
      const stillSelected = engine.selection[SELECTION_KEY[kind]] === id;
      const selection = stillSelected
        ? { ...engine.selection, [SELECTION_KEY[kind]]: fallback }
        : engine.selection;

      const next = commitDb((db) => ({
        ...db,
        engine: {
          ...db.engine,
          ...(kind === "model"
            ? { models: remaining as EngineSnapshot["models"] }
            : kind === "method"
              ? { methods: remaining as EngineSnapshot["methods"] }
              : { personas: remaining as EngineSnapshot["personas"] }),
          selection,
        },
      }));
      return next.engine;
    },
    { args: { kind, id }, request: options, invalidate: true },
  );
}

export type { EngineSnapshot };
