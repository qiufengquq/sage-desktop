# Sage

英语智能学习平台的桌面端应用。**1.0.1（Desktop）**：完整桌面端前端与设计系统、
八个页面、Rust + SQLite 本地后端，并集成 **SAGE Intelligence**（Library 模式）
提供 AI Provider 配置、一次性/流式请求与取消能力，内置 sherpa-onnx 离线语音识别。

此外提供**学习引擎**：遗忘曲线预测、可切换的学习模型、以及三套可导入的 AI 人设。
学习方法不需要手动配置——AI 会按当前需求与场景自动挑一个（并说明本次用了哪种），
人设、学习模型与选中的方法会一起注入对话的 system prompt。

AI 对话页还内置**学情分析**：从首页快照与知识库摘要生成学习画像（性格倾向、学习状态、
需要关注的知识点与建议），关注点可直接跳进知识库详情，画像本身也会作为简报注入对话。

另有**英语规范库**：按 CEFR A1–C2 分级的语法条目（结构、例句、常见错误）与核心词表，
作为知识库扩充与 AI 讲解的对照基准；可在设置里按等级浏览。

**离线语音合成**：内置 **MeloTTS 中英混合模型**（VITS，单音色同时支持中英），
中文用词级发音词典 + jieba 分词，多音字按词消歧，并带数字 / 日期 / 多音字
规范化 FST；英文例句与中文讲解使用同一音色，听感一致，可点击试听。
模型约 170MB，随构建机本地安装、**不进入 Git**；
未安装时自动回退系统语音。对话输入框旁有语音输出（朗读，默认开启）与语音输入
（麦克风）两个开关。

## 技术栈

React 19 · TypeScript 7（strict）· Vite 8 · Tailwind CSS 4 · shadcn/ui（Radix + CVA）·
Lucide React · Zustand · React Router 8 · Tauri 2 · Rust + rusqlite ·
sherpa-onnx（SenseVoice 离线语音）·
SAGE Intelligence 0.1.0（`ai-core` / `ai-core-tauri`，随仓库内 `crates/` 一起编译）

## 环境要求

| 依赖 | 版本 | 用途 |
|---|---|---|
| Node.js | ≥ 20（开发使用 24） | 前端构建 |
| Rust | stable ≥ 1.85（开发使用 1.99） | Tauri + SAGE Intelligence |
| WebView2 | Windows 10/11 自带 | 桌面渲染 |
| LLVM / libclang | 构建 `sherpa-rs` 时必需 | 工作区 `.cargo/config.toml` 默认指向 `build-tools/libclang` |
| SenseVoice 模型 | `src-tauri/resources/models/sense-voice/` | 离线语音识别资源（整段复核） |
| 流式 Zipformer 模型 | `src-tauri/resources/models/streaming-zipformer-zh-en/` | 流式语音识别资源（边说边出字） |

> 上述构建资产（`build-tools/`、语音模型）体积较大（约 760MB），未纳入 Git 跟踪。
> `npm run tauri:dev` / `npm run tauri:build` 会先执行 `scripts/fetch-assets.mjs`
> 自动下载缺失文件并校验 SHA-256；也可手动执行 `npm run assets` 预下载，
> 或用 `npm run assets:check` 校验现有文件。离线环境请按脚本输出的 URL 手动放置。

## 快速开始

```bash
# 1. 安装依赖
npm install

# 2. 浏览器内开发（最快，推荐日常迭代）
npm run dev          # http://localhost:1420

# 3. 桌面端开发（带原生窗口，第一次会编译 Rust，约 1–3 分钟）
npm run tauri:dev

# 4. 构建
npm run build        # 前端产物 → dist/
npm run tauri:build  # 桌面安装包 → src-tauri/target/release/bundle/
```

## 脚本

| 命令 | 说明 |
|---|---|
| `npm run dev` | Vite 开发服务器（端口 1420，固定） |
| `npm run build` | 类型检查（`tsc -b`）+ 生产构建 |
| `npm run typecheck` | 仅类型检查 |
| `npm run preview` | 预览生产构建 |
| `npm run tauri:dev` | 补齐构建资产后启动 Tauri 桌面开发模式 |
| `npm run tauri:build` | 补齐构建资产后打包桌面应用 |
| `npm run assets` | 下载缺失的模型与 libclang（已存在则跳过） |
| `npm run assets:check` | 校验构建资产的大小与 SHA-256，不下载 |

## 数据源

`src/services/api/transport.ts` 依据环境变量分发：

```bash
# 未设置时：localStorage + 本地派生（浏览器内开发、组件调试）
# VITE_SAGE_DATA_SOURCE=mock
# VITE_SAGE_DATA_SOURCE=backend # Tauri Command → Rust + SQLite
```

- **生产构建固定后端**：入库的 `.env.production` 写入 `VITE_SAGE_DATA_SOURCE=backend`，
  因此 `npm run build` / `npm run tauri:build` 不依赖开发者本机的 `.env.local`
  （该文件不入库，缺失时曾导致安装包退回模拟数据）。
- 本地联调可用 `.env.local` 覆盖（优先级高于 `.env.production`）。

命令是否走后端由 `src/services/api/contracts.ts` 的 `COMMAND_STATUS` 逐条声明：
目前 51 条前端命令中 50 条为 `ready`，仅 `sync_trigger` 仍为 `planned`（按 mock 回退）。
页面不感知数据来源；Mock 与 Rust 返回同一套 `ApiResult<T>`。

设置页的“清理本地记录”在两种数据源下语义一致：删除训练、测评、复习、掌握度事件与
学习计划，学习态重置为初值；知识库内容、个人资料与设置保留。

## 页面

| 路由 | 模块 | 核心内容 |
|---|---|---|
| `/` | 首页 | 任务时间轴、今日指标、掌握度、复习队列、AI 建议、学习数据分区 |
| `/chat` | AI 对话 | 基于知识库范围的练习对话、流式输出、语音输入，按场景自动选择学习方法，内置学习画像与回复朗读 |
| `/assessment` | 测评 | 词汇 / 语法 / 口语三个测试，15 个考察维度，含分项结果与能力分级 |
| `/planner` | AI 规划 | 能力雷达画像、今日计划（可勾选）、每周目标、三条带依据的建议、难度滑杆 |
| `/knowledge` | 知识库 | SVG 力导向图谱（拖拽/缩放/选中）、三轴筛选、详情抽屉、学习历史与**遗忘预测** |
| `/training` | 训练 | 12 种训练方式，独立输入控件 + 统一判分与结果接口 |
| `/review` | 复习 | 到期队列、四档自评、SM-2 重排与复习总结 |
| `/settings` | 设置 | 账户（显示名称/用户名/邮箱/ID）、**学习引擎（模型/人设）**、英语规范库、语音朗读、提醒、主题、同步状态、本地数据、AI 集成、关于；左侧目录按页面自上而下排列并跟随滚动高亮 |

学习数据的 7/14/30 天聚合、掌握趋势、遗忘曲线与时间分布内嵌在首页分区中。

## 目录结构

```
src/
├─ app/          应用装配：providers / router / ui-store
├─ components/   ui（shadcn）· layout · common · charts
├─ features/     dashboard / chat / assessment / planner / analytics /
│                knowledge / training / review / settings
├─ services/     api（唯一数据入口）· data（本地派生）· mock（内容与模拟）
├─ stores/       learning-store（mock 快照 + 跨页刷新版本号）
├─ types/        领域类型（可辨识联合优先）
├─ hooks/        useQuery / useThemeSync / useHotkey / useVoiceInput
├─ data/         reference（分级语法与核心词表，规范库事实源）
├─ lib/          utils / date / format / grading / speech / algorithms / ai / engine / tts
└─ styles/       globals.css（设计 token 唯一来源）

src-tauri/
├─ src/commands/ Command 层（app / user / learning / knowledge / speech / engine）
├─ src/services/ 事务编排（训练 / 测评 / 复习 / 计划 / 分析 / 语音 / 本地数据）
├─ src/repositories/ 纯 SQL 仓储
├─ src/database/ 连接、迁移、备份、内容包同步
├─ src/ai/       SAGE Intelligence 宿主适配
├─ src/error.rs  AppError → "code:message"
├─ src/state.rs  AppState { db, ai }
└─ capabilities/ 最小权限
```

## 文档

| 文档 | 内容 |
|---|---|
| [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md) | 色彩、字体、间距、圆角、阴影、按钮、图表、动效与反模式 |
| [docs/FRONTEND_ARCHITECTURE.md](docs/FRONTEND_ARCHITECTURE.md) | 分层、数据流、状态管理、路由、错误策略、与 Rust 的边界 |
| [docs/COMPONENT_GUIDE.md](docs/COMPONENT_GUIDE.md) | 每个公共组件的 API 与用法，新增题型的完整步骤 |
| [docs/API_CONTRACTS.md](docs/API_CONTRACTS.md) | 命令契约、错误序列化、AI 结构化数据约定 |

## 设计语言速览

- 名称：**Instrument**（把软件做成一台学习仪器）
- 主色：墨绿 `#1F5E4A`；强调：铜 `#A8622B`（限量）；底：纸白 `#F7F7F4` / 墨黑 `#0F1211`
- 字体：Newsreader（标题）· Instrument Sans（UI）· JetBrains Mono（数据）
- 容器：发丝线为主，阴影只给浮层；数据带替代并排卡片

## 已知限制

- 语音：内置 SenseVoice 模型负责逐句复核，流式 Zipformer 负责边说边出字；
  示范朗读仍使用浏览器 TTS；单次录音上限 60 秒，识别全部在本机完成。
- 同步：云同步尚未提供，`sync_trigger` 明确返回 `unavailable`，界面只展示本机状态。
- AI：Agent / Workflow / Conversation / Memory、工具调用与用量看板均未接入；
  未配置 Provider 时 AI 入口显示不可用，学习功能不受影响。
- 学习引擎：每日学习时长由当前学习模型决定（设置页不再单独提供"学习节奏"），
  切换模型会按新预算重排当天计划；既有训练/测评记录不会被重算。
  学习方法由 AI 按关键词与当前节奏自动选择，设置页不再提供手动切换；
  选择结果只影响本次对话，不改动全局配置。
  遗忘预测是基于 SM-2 状态的近似曲线（可解释优先），不是实验室拟合值。
- 学情分析：画像由首页快照与知识库摘要实时计算，不单独存储历史版本；
  性格标签是启发式判断，只用于调整对话语气与建议，不作为测评结论。
- 账户信息：邮箱只存本机、不上传；当前水平与学习目标不再由设置页编辑，
  计划与讲解按测评记录与学习模型调整。
- 英语规范库：第一版覆盖 A1–C2 的核心语法与高频词（语法 49 条 / 核心词 48 个），
  是可持续扩充的骨架，不是完整语法全书或完整词表；扩充时按同一字段格式追加即可。
- 离线语音：MeloTTS 模型约 170MB，仓库只提交 `resources/models/tts/manifest.json`
  与说明，模型本体不入 Git；干净 clone 后需执行 `npm run tts:assets`
  （或手动解压 `vits-melo-tts-zh_en` 到 `resources/models/tts/melo-zh-en`）再打包。
  音色名与描述按 `manifest.json` 维护；`packages[].kind` 支持 `vits`（默认）与
  `kokoro`（旧的 4 对音色，模型文件保留但不参与默认清单）。
  未安装或合成失败时自动回退系统语音；当前只适配桌面，移动端未做本地合成集成。
- 打包：已生成图标与配置，未做代码签名与自动更新；离线语音模型会显著增大安装包。
