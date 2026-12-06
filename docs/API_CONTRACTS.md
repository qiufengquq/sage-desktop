# API 契约

本文件是 React ⇄ Rust 的唯一契约清单。命令名常量定义在
`src/services/api/contracts.ts`，Rust 侧实现位于 `src-tauri/src/commands/*.rs`。

---

## 1. 传输层协议

### 返回信封

前端所有服务函数返回：

```ts
type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

interface ApiError {
  code: "unavailable" | "not_found" | "invalid_argument" | "unauthorized"
      | "rate_limited" | "timeout" | "internal";
  message: string;   // 面向用户：出了什么问题
  hint?: string;     // 面向用户：怎么修复
  detail?: string;   // 面向开发者：技术细节
  retryable: boolean;
}
```

页面与 hooks 只消费 `ApiResult`，不感知数据来源。

### 错误序列化约定

Rust 命令返回 `Result<T, AppError>`，`AppError` 通过自定义 `Serialize` 输出字符串：

```
"not_found:找不到 w_unknown"
```

`transport.normalizeError` 按第一个 `:` 切分，映射为 `ApiError`，并把 `code` 翻译成中文
用户文案（映射表见 `transport.toUserMessage`）。**Rust 不要返回嵌套对象错误**，
否则前端只能归类为 `internal`。

### 数据源切换

```
.env / .env.local
VITE_SAGE_DATA_SOURCE=mock      # 默认：本地模拟数据
VITE_SAGE_DATA_SOURCE=backend   # 通过 Tauri invoke 调用 Rust
```

判断逻辑在 `transport.serve()`：当 `dataSource === "backend"` 且运行在 Tauri 内
（`window.__TAURI_INTERNALS__` 存在）时走 `invoke`，否则回落到 mock。

### 取消与超时

`useQuery` 通过 `AbortSignal` 取消请求。Mock 层在延迟中监听 `abort` 并抛出
`DOMException("Aborted")`；前端忽略该异常，不产生错误 UI。Rust 侧当前不实现取消，
第二阶段可用请求 ID + 取消命令补齐。

---

## 2. 命令清单

参数名在前端为 camelCase，Tauri 会自动映射到 Rust 的 snake_case；下表「入参」按前端视角书写。
返回结构由 Rust 侧的 `#[serde(rename_all = "camelCase")]` 保证与 `src/types/*.ts` 完全一致。

> 复习闭环（`review_queue` / `review_submit`）已在 2.3 接入 SQLite，
> `contracts.ts` 与 Rust 侧状态一致（`ready`）。

### 应用

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `app_health` | — | `boolean` | ✅ 已实现 |
| `app_info` | — | `{ name, version, stage, dataSource }` | ✅ 已实现 |

### 用户与设置

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `settings_get` | — | `AppSettings` | ✅ **SQLite** |
| `settings_update` | `patch: Partial<AppSettings>` | `AppSettings` | ✅ **SQLite**（点分键 UPSERT，语义等同深合并） |
| `user_profile_get` | — | `UserProfile` | ✅ **SQLite** |
| `user_profile_update` | `patch: Partial<UserProfile>` | `UserProfile` | ✅ **SQLite**（局部更新；预算/等级变化时重排计划） |
| `sync_status_get` | — | `SyncStatus` | ✅ **SQLite**（如实返回"仅本机" + 真实占用） |
| `sync_trigger` | — | `SyncStatus` | ⛔ 明确不可用（云同步不在第二阶段范围） |
| `local_data_summary` | — | `LocalDataSummary` | ✅ **SQLite**（真实计数 + 文件大小） |
| `local_data_clear` | — | `{ cleared: true }` | ✅ **SQLite**（删事实数据与计划、重置学习态，保留内容/资料/设置） |

### 学习总览与数据

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `dashboard_snapshot` | — | `DashboardData` | ✅（训练/测评/复习/学习态 + 计划，全部来自 SQLite） |
| `analytics_query` | `range: 7｜14｜30` | `AnalyticsData` | ✅（每日/每周/趋势/遗忘曲线/时段，全部来自 SQLite） |

### AI 规划

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `plan_get` | — | `StudyPlan` | ✅（读 `study_plans` 系列；当天无计划时按规则生成并落库） |
| `plan_regenerate` | — | `StudyPlan` | ✅（依据到期量、能力画像、最近正确率重算，保留已完成项） |
| `plan_apply_difficulty` | `level: number` | `StudyPlan` | ✅（写入 `difficulty_override`） |
| `plan_toggle_item` | `itemId: string` | `PlanItem[]` | ✅（只改 `status`，读回当天计划项） |

### AI（SAGE Intelligence，1.0.1 新增）

完整契约见 [AI_INTEGRATION.md](./AI_INTEGRATION.md)。

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `ai_status` | — | `AiStatus` | ✅ **SQLite + Library** |
| `ai_version` | — | `AiVersionInfo` | ✅（版本来自 Cargo.lock，编译期注入） |
| `ai_provider_upsert` | `provider: AiProviderInput` | `AiProviderView` | ✅ **SQLite**（密钥写入独立文件） |
| `ai_provider_delete` | `providerId` | `boolean` | ✅ **SQLite + 文件** |
| `ai_provider_test` | `providerId?` | `AiProbeResult` | ✅（一次极小真实请求探测） |
| `ai_provider_models` | `providerId?, baseUrl?, protocol?, apiKey?` | `string[]` | ✅（`GET {baseUrl}/models`，只返回模型标识） |
| `ai_complete` | `prompt, providerId?, model?, system?` | `AiCompletionResult` | ✅ |
| `ai_stream_start` | 同上 | `AiStreamHandle` | ✅（事件流） |
| `ai_stream_cancel` | `requestId` | `boolean` | ✅（协作式取消） |

事件：`ai-core://started｜text-delta｜reasoning-delta｜tool-call-*｜structured-output｜usage-updated｜error｜completed`，
以及客户端终态事件 `sage-ai://stream-finished`。
非 Tauri 环境（浏览器 / mock）下这些命令统一返回 `unavailable`，不伪造结果。

### 测评

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `assessment_modules` | — | `AssessmentModule[]` | ✅ **SQLite** |
| `assessment_submit` | `moduleId, answers: ExerciseAnswer[], submissionId: string`（必填） | `AssessmentOutcome`（含 `duplicate`） | ✅ **SQLite** |
| `assessment_check` | `moduleId, exerciseId, value: Json` | `AnswerCheck` | ✅ **SQLite**（2.2 新增：逐题即时反馈） |

### 训练

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `training_options` | `track?: TrainingTrack` | `TrainingOption[]` | ✅ **SQLite**（`itemCount` 按题库容量收敛） |
| `training_start` | `kind, track, count?, title?, difficulty?` | `TrainingSession` | ✅ **SQLite**（题目快照落库） |
| `training_submit` | `sessionId, answers` | `ExerciseResult`（含 `duplicate`） | ✅ **SQLite**（服务端按快照判分，忽略客户端 `correct/partialScore`） |
| `training_check` | `sessionId, exerciseId, value: Json` | `AnswerCheck` | ✅ **SQLite**（2.2 新增：逐题即时反馈） |

> `training_submit` 已按 Q2 方案 B 实现：前端只传 `sessionId + answers`，
> 题目与正确答案以 `training_session_snapshots` 为准，判分不可被前端篡改。
>
> `AnswerCheck = { exerciseId, correct, partialScore, correctAnswer, explanation }`。
> 只允许对本会话/本模块内的题目发问（防"拿题库当答案查询器"）。
>
> **答案已从下发 DTO 中移除**（`Exercise::to_player`）：
> - `multiple-choice` / `cloze`：去掉 `options[].correct`（cloze 另去 `answer`）
> - `spelling` / `dictation` / `translate` / `rewrite` / `error-correction` / `sentence-order`：去掉 `answer`、`references`
> - `word-match`：`pairs` 拆成 `lefts` / `rights`（正确配对只在 `AnswerCheck.correctAnswer` 里出现）
> - `roleplay`：去掉 `turns[].expected`
> - 快照（`training_session_snapshots`）与仓储仍保留完整题目，判分与校验从库里读。
>
> **已知限制**：`shadowing` 的 `text` 既是朗读素材又是判分目标，无法隐藏。

### 知识库

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `knowledge_graph` | — | `KnowledgeGraph` | ✅ **SQLite**（坐标由 `algorithms/layout` 现算） |
| `knowledge_list` | `filter: KnowledgeFilter` | `KnowledgeSummary[]` | ✅ **SQLite** |
| `knowledge_detail` | `id: string` | `KnowledgeDetail`（可辨识联合） | ✅ **SQLite** |
| `knowledge_neighbors` | `id: string` | `KnowledgeSummary[]` | ✅ **SQLite** |

> 「占位」= 命令已注册可调用，返回 `unavailable` 错误。这样前端切到 `backend`
> 时能得到明确错误而不是白屏，也让第二阶段可以逐条替换、逐个验证。

### 复习

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `review_queue` | `limit?: number`（默认 20，上限 200） | `{ dueCount, cards: ReviewCard[] }` | ✅ **SQLite**（2.3 新增：内容 + 调度预览现算） |
| `review_submit` | `entityId, rating: "again"\|"hard"\|"good"\|"easy", submissionId?` | `ReviewSubmitResult` | ✅ **SQLite**（2.3 新增） |

> `review_submit` 在**一个事务**内完成：掌握度更新 → SM-2 重新排期 → 写 `review_logs`
> → 写 `mastery_events`（`source = "review"`）→ 覆盖 `entity_states`。
> 任一步失败整体回滚，不会出现"日志记了但状态没变"的中间态。
>
> 幂等：`submissionId` 非空且已存在时直接回放既有结果，不重复排期、不重复发 XP。
> `review_logs.xp` 是 XP 的唯一来源（`training_sessions.xp + review_logs.xp` 求和得等级），
> 因此"发 XP"就是写这一列，不需要额外的计数器表。

### AI 练习草案

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `practice_draft` | — | `PracticeDraft` | ✅ **SQLite**（只编排知识库已有条目与既有题型入口） |

> 生成约束：来源条目必须存在于 `knowledge_index`，题型与入口只取自
> `training_options`；不新增题库、不落库，作答仍走 `training_start` / `review_queue`。
> 词汇段落按约 30% 新词挑选，其余从到期 / 薄弱条目补齐。
> 这个任务只做"编排"，不调用远端模型；后续的"AI 生成技能文档"模块另行接入。

### 学习引擎

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `engine_snapshot` | — | `EngineSnapshot` | ✅ **SQLite**（三张内容表 + 当前选择；没有选择行时按 `is_default` 回退） |
| `engine_activate` | `kind: "model"｜"method"｜"persona", id` | `EngineSnapshot` | ✅ **SQLite**（写 `engine_selection`，id 不存在返回 `not_found`） |
| `engine_import` | `kit: { kind, models?/methods?/personas? }` | `EngineSnapshot` | ✅ **SQLite**（内置 id 拒绝覆盖，`builtIn` 强制为 false） |
| `engine_remove` | `kind, id` | `EngineSnapshot` | ✅ **SQLite**（仅删自定义项；删当前项时自动回退默认） |

> 内置内容的事实源是 `src/services/mock/engine.ts`，经 `scripts/export-content.mjs`
> 导出进内容包后同步到 SQLite，因此 mock 与桌面端的默认项完全一致。
> 遗忘预测是展示层派生视图（`src/lib/algorithms/forgetting.ts`），不新增命令、不落库；
> 人设与学习模型通过 `src/lib/ai/persona.ts` 注入 `ai_stream_start` 的 `system` 参数。
> 学习方法不再由设置页手动切换：`src/lib/ai/method-picker.ts` 按用户当前需求与场景
> 从 `engine_snapshot` 返回的方法库中选择一个（不落库、不改 `engine_selection`），
> 再随 system prompt 注入；`engine_activate` 的 `method` 分支仅保留给兼容与内部调用。

### 英语规范库

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `reference_overview` | — | `ReferenceOverview`（六级条目数 + 语法分类统计） | ✅ **SQLite** |
| `reference_query` | `level?: "A1"…"C2", kind?: "grammar"｜"word", keyword?, limit?`（默认 50，上限 200） | `{ grammar: ReferenceGrammar[], words: ReferenceWord[] }` | ✅ **SQLite** |

> 数据事实源是 `src/data/reference/*`，经 `scripts/export-content.mjs` 导出进内容包后同步到
> `reference_grammar` / `reference_words`；只读，不参与学习记录。
> 等级顺序按 CEFR 排列，不按字母序。

### 离线语音合成

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `tts_status` | — | `TtsStatus`（音色清单、模型是否就位、不可用原因） | ✅ **本地模型** |
| `tts_speak` | `text`（≤240 字）, `voiceId?`, `speed?`（0.5–1.5） | `TtsAudio`（WAV base64、采样率、时长、是否命中缓存） | ✅ **本地模型** |

> 固定一个 **Kokoro 双语模型**：中英各一个实例（`lang` 是模型配置），
> 音色通过 `speakerId` 切换；音色清单在 `resources/models/tts/manifest.json`，
> 模型本体不入 Git（`npm run tts:assets` 在构建机本地安装）。
> 路径含中文时由 Rust 侧转 8.3 短路径或复制到 ASCII 暂存目录后再加载。
> 未安装时返回 `unavailable`，前端回退系统语音。
> 切句、中英分段、队列与打断全部在前端（`src/lib/tts`），Rust 只负责单句合成与缓存。

### 语音输入

| 命令 | 入参 | 返回 | 状态 |
|---|---|---|---|
| `speech_recognize` | `text`, `contextEntityIds?`, `page?` | `SpeechRecognition` | ✅ **SQLite**（本地发音词库 + 上下文纠错） |
| `speech_local_status` | — | `SpeechLocalStatus` | ✅ 内置模型是否存在 / 支持语言 / 设备 |
| `speech_local_listen` | `audioBase64` | `SpeechLocalResult` | ✅ **本地推理**（sherpa-onnx + SenseVoice，整段复核） |
| `speech_stream_start` | — | — | ✅ **本地推理**（流式双语 Zipformer，开始一次会话） |
| `speech_stream_feed` | `pcmBase64`, `sampleRate` | `String`（当前累计文本） | ✅ **本地推理**（增量送音频，边说边出字） |
| `speech_stream_stop` | — | `String`（最后文本） | ✅ 结束流式会话并释放音频流 |

> 识别策略：
> - **双引擎**：说话过程中由流式 Zipformer 每 ~400ms 增量识别，草稿先以浅色显示；
>   每说完一句（停顿约 600ms）就把这一句的音频交给 SenseVoice 复核，通过后立即以正常颜色定稿；
>   松手时最后一句同样送检，再对整段做词库 + 上下文纠错，避免长段落中途停止时丢失大量文本；
> - 流式识别会把词库中常用/较长的英文词作为**热词**送进解码器（`modified_beam_search`，
>   上限 200 条、权重 1.5），在解码阶段就减少生词/长词的错识；热词变化时识别器会自动重建；
> - 流式模型缺失时自动退回能量检测分段 + SenseVoice 的原有链路，输入不受影响；
> - 声学转写由内置模型完成，音频只在 Rust 侧处理，不上传；
> - 词库 `speech_lexicon` 只从 `vocabulary` 同步，不生成词库外的词；
> - 音近匹配（v/w、th/s、l/r、清浊辅音）+ 字符 n-gram 向量检索 + 上下文加权；
> - 上下文来自当前练习草案的 `entityId`，到期复习词额外加权；
> - 每次纠正写 `speech_corrections`，供后续个性化排序。
>
> 单次录音上限 60 秒；模型缺失时 `speech_local_status` 会返回不可用，
> 输入框自动隐藏语音入口，文本输入不受影响。
>
> 麦克风权限：Tauri 已在 `on_permission_request` 中放行 `Microphone`；
> 若仍提示被拒绝，需要 Windows「隐私和安全性 → 麦克风」允许桌面应用访问。

---

## 3. 数据结构约定

| 类型 | 说明 | 关键约束 |
|---|---|---|
| `Vocabulary` | 词条 | `id` 稳定；`mastery 0–100`；`dueAt` 用于复习队列 |
| `GrammarPoint` | 语法点 | 含 `structure` 公式与 `mistakes` 常见错误 |
| `Sentence` | 句子 | `chunks` 用于跟读分块 |
| `KnowledgeNode/Edge` | 图谱 | 节点 `id` 与实体 `id` 相同，坐标归一化 0–1 |
| `Exercise` | 题目 | 按 `kind` 区分的联合类型，每种题型字段不共用 |
| `ExerciseAnswer` | 作答 | `value` 可为 string / string[] / Record |
| `ExerciseResult` | 结果 | `accuracy`、`perKind`、`weakEntityIds` |
| `ReviewCard` | 复习卡片 | `preview` 给出四种自评各自的下次间隔；`answer/detail` 只在揭晓后展示 |
| `ReviewSubmitResult` | 复习结果 | `intervalDays=0` 表示 10 分钟后重学；`xp` 落 `review_logs.xp` |
| `StudyPlan` | 计划 | 每条建议带 `evidence[]` 以便解释 |
| `LearningRecord` / `DailyStat` | 学习事实表 | 所有统计都由它派生 |

所有实体 ID 前缀约定：`w_` 词、`g_` 语法、`s_` 句子、`u_` 用户、`lr_` 记录、
`ex_` 题目、`sess_` 训练会话、`pd_` 计划日、`pi_` 计划项、`rv_` 复习项。

---

## 4. Rust 侧实现示例

```rust
use serde_json::{json, Value};
use tauri::State;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

#[tauri::command]
pub fn knowledge_detail(state: State<'_, AppState>, id: String) -> AppResult<Value> {
    let repo = state.repo();                      // 第二阶段的 SQLite 仓储
    repo.find_entity(&id)
        .ok_or_else(|| AppError::not_found(&id))  // → "not_found:找不到 xxx"
}
```

注册位置：`src-tauri/src/lib.rs` 的 `tauri::generate_handler![]`。
新增命令后必须同步：`contracts.ts` → `*.service.ts` → 本文件表格。

---

## 5. AI Core 接口（第二阶段）

```rust
// 建议的调用边界：AI 只返回结构化数据，绝不返回代码
#[derive(serde::Deserialize)]
pub struct AiPlanPayload {
    pub focus: String,
    pub items: Vec<PlanItemDto>,
    pub advice: Vec<AdviceDto>,
    pub model: String,
    pub generated_at: String,
}

#[tauri::command]
pub async fn plan_regenerate() -> AppResult<Value> {
    let raw = ai_core::complete(GENERATE_PLAN_PROMPT, user_profile()).await?;
    let payload: AiPlanPayload = serde_json::from_str(&raw)
        .map_err(|e| AppError::internal(format!("AI 返回结构不合法：{e}")))?;
    validate_plan(&payload)?;      // 业务校验：时长上限、知识点是否存在
    Ok(serde_json::to_value(payload)?)
}
```

前端拿到数据后：

1. 用 TS 类型做一次运行时校验（建议第二阶段引入 `zod`，只在服务层使用）。
2. 校验失败 → `ApiError { code: "internal" }`，页面显示 `ErrorState`，绝不把半成品
   数据渲染成 UI。
3. 永远不执行 AI 返回的字符串代码，也不动态生成组件。

---

## 6. 本地数据（第二阶段）

| 数据 | 建议存储 |
|---|---|
| 用户、设置 | `settings` 表（key-value）+ `profile` 表 |
| 词条 / 语法 / 句子 | 独立表 + `entity_relation` 关联表（图谱来源） |
| 学习记录 | `learning_record` 事实表，按日期索引 |
| 复习队列 | 由 `due_at` + `strength` 计算（SM-2 变体），不单独存 |
| 训练结果 | `exercise_result` + `exercise_answer` |

迁移与备份通过 `local_data_summary` / `local_data_clear` 暴露给设置页，路径由 Rust 管理，
前端不接触文件系统。
