# StudyNext 架构设计

本文描述 v0.5.0 的实际实现，不是理想化规划。历史阶段的架构结论以本文和当前源码为准。

## 1. 设计目标

StudyNext 是学习通桌面客户端，目标是把课程、章节、学习点、任务、考试与 DDL 收进一个本地优先的 Windows 应用，同时保持以下边界：

1. **本地优先**：课程、任务、资料、下载记录与提醒保存在本机 SQLite；断网时仍能查看已同步数据。
2. **官方页面优先**：作业编辑、附件上传、草稿保存与提交在隔离的官方页面完成，应用只负责导航、检测与回读。
3. **Web Session 只读同步**：课程、作业、考试、章节、通知、资料与课表通过用户本人已登录的 Web Session 读取。
4. **UID 工作区隔离**。个人工作台同一时间使用一个学习通会话，每个账号的 SQLite 数据按平台数字 UID 隔离。
5. **诚实状态**：未配置、登录过期、部分成功、失败都必须如实显示，不把页面打开成功当成同步成功。
6. **不进入平台灰区**：不自动刷课、不伪造签到/学习记录、不自动答题、不绕过验证码或监考。

明确不做：AI 解题入口、学习通官方 API 的未授权调用、远程页面内的 Node.js/文件系统/通用 IPC、自动提交作业。

## 2. 进程架构

```text
┌──────────────────────────────── Main process ────────────────────────────────┐
│ app lifecycle / BrowserWindow / tray / global shortcuts                      │
│ SQLite (per-account workspace) / migrations / backups                        │
│ IPC handlers (Zod validation + sender check)                                 │
│ ReminderScheduler + retry policy + Windows Task Scheduler registration       │
│ ChaoxingSessionService → PortalService → WebContentsView (persist partition) │
└──────────────────────────────────────────────────────────────────────────────┘
        ▲ ipcRenderer.invoke / send                  │ load https only
        │                                            ▼
┌──────── Renderer (sandboxed) ────────┐   ┌──── Official website ────────────┐
│ React 19 / Vite / Studio CSS         │   │ untrusted remote content         │
│ no Node.js, no direct fetch          │   │ sandbox, contextIsolation, no    │
│ window.studynext typed API           │   │ preload, no nodeIntegration      │
└──────────────────────────────────────┘   └──────────────────────────────────┘
```

关键点：

- Renderer 只能通过 preload 暴露的 `window.studynext` 访问主进程能力；所有 IPC 输入由主进程 Zod 校验，并校验发送者是否为应用主窗口。
- Portal 使用独立持久分区 `persist:studynext-portal`，`WebContentsView` 的 `webPreferences` 为 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`nodeIntegrationInWorker: false`、`nodeIntegrationInSubFrames: false`、`webviewTag: false`、无 preload，打包版默认关闭 `devTools`（`!app.isPackaged`）。
- 主进程可直接复用 Portal Session 发起 `net.request` 下载，但不会把 Cookie 复制到默认 Session，也不向 Renderer 暴露 Cookie/Token。

## 3. 目录与模块

```text
src/main/
  index.ts                    生命周期、窗口、托盘、通知、启动参数（含 `STUDYNEXT_TEST_BACKGROUND=1` 静默后台测试模式）
  ipc.ts                      IPC 路由、校验、错误转换
  logout-workspace.ts         会话退出、安全工作区恢复与受控重启
  startup-workspace.ts        启动工作区选择/迁移
  window-state.ts             窗口位置与尺寸
  lib/                        横切工具：errors、time、user-data、update-check 与 app-updater（GitHub Releases 检查、下载、核验和安装）
  storage/
    store.ts                  AppStore 门面（432 行，统一组装各子域仓储）
    schema.ts / migrations.ts / rows.ts / mappers.ts / demo-seed.ts
    domain/                   按领域拆分的只读/写入仓储（courses/tasks/deliveries/materials-downloads/notes-notices-exams/settings/meta/backup）
    workspaces.ts             每账号工作区注册表、备份与迁移
  notifications/scheduler.ts  提醒候选、去重、启动补发
  notifications/headless.ts   --check-reminders 无头检查
  notifications/system-reminder.ts  Task Scheduler 注册/查询/删除与系统通知设置深链
  notifications/retry-policy.ts     失败退避
  integrations/import.ts      CSV/ICS 导入
  integrations/snapshot.ts    JSON 快照导入
  integrations/sync.ts        同步状态机与旧 Provider 接口
  integrations/sync-status.ts 同步状态持久化
  integrations/chaoxing/      Web Session 适配器、受控并发与全局请求限流（concurrency.ts）、逐跳重定向白名单客户端（session-client.ts）、DOM 解析器、只读课堂活动引擎（activities/）、下载
    cookie-api.ts             cookie-only 协议门面（360 行，路由到 cookie-api/ 无环子模块）
    cookie-api/               http、chapters、mobile-lists、notices-probes、stat2-score、score-weights、ananas-pdf、parse-utils、types
  materials/                  资料下载来源、批量下载并发编排（batch-download.ts）、本地文件核验与只读 PDF 预览（pdf-preview.ts：官方域白名单 + 逐跳重定向 + 40 MB 上限 + %PDF- 魔数校验）
  portal/                     URL 白名单、WebContentsView、安全、下载、上传事件
    service.ts                Portal 门面
    url-anchor.ts             登录页识别、导航目标与同作业锚点判定
    download-helpers.ts       下载发起/重试/核验辅助
    page-scrapers.ts          Portal 页面数据抓取
    session-cookies.ts        学习通会话 Cookie 持久化
    homework-staging.ts       作业一键暂存编排
    homework-dom-scripts.ts   作答页 DOM 探测与填报脚本（1,068 行）
    homework-verification.ts  暂存结果校验（660 行）
    homework-staging-types.ts 暂存类型定义（133 行）
src/preload/                  contextBridge 类型化 API
src/shared/                   领域类型、IPC 合约、Zod 校验、单双周与调休规则（schedule-rules.ts）、RFC 5545 课表导出（ics-export.ts）、固定错误码脱敏诊断（diagnostics.ts）、下载错误分类（download-error.ts）、资料文件夹纯函数（materials.ts）、个人备份 schema（backup.ts，`studynext-backup-v1`）、更新检查纯函数（update-check.ts）
src/renderer/src/
  App.tsx                     三顶层标签、全局缩放、同步协调、细粒度定位与 Portal 浮层（1,510 行，由 2,321 行拆分 4 个 Hook 与 TopbarMenus 减重）
  hooks/                      useSyncScheduler、usePortalAndDownloads、useStudyNotesWorkflow、useActivitiesAndScores、useAccountMenu
  pages/                      Dashboard、CourseWorkspace（+ course-workspace/ 子模块）、Tasks、Calendar、Records、Exams、Notices、Settings
  components/                 CommandPalette、TopbarMenus、TaskDetail、TaskEditor、DownloadQueue、CourseNotebook、CourseActivitiesPanel、TodayActivitiesCard、CourseScorePanel、LoginDialog、Modal、Toast、PdfPreviewModal（隔离只读 PDF 预览）、QuickStartGuide（5 步动画快速开始）、homework-submission/（9 个作业暂存工作台子模块）
  styles.css + ui/            13 份原生 CSS（styles + tokens/primitives/pages/redesign/settings/studio/notebook/activities/score-panel/calendar/homework-submission/quick-start），已移除未使用的 Tailwind，由 lightningcss 压缩
tests/unit/                   Vitest 单元测试
tests/e2e/                    Playwright Electron E2E（含 global-teardown.ts 自动清理 .tmp-*）
```

## 4. 数据模型

SQLite 使用 Electron 内置 `node:sqlite` 的 `DatabaseSync`，连接开启 `foreign_keys = ON`。核心表：

| 表                               | 用途                                                                        |
| -------------------------------- | --------------------------------------------------------------------------- |
| `courses`                        | 课程、学期、教学班、教师、颜色、收藏                                        |
| `course_chapters`                | 章节与小节、平台 chapter id、任务点统计                                     |
| `study_points`                   | 学习点/任务点、完成状态、来源                                               |
| `tasks`                          | 作业/本地任务、平台六态、截止、成绩、批语、附件                             |
| `exams`                          | 考试安排                                                                    |
| `materials`                      | 课程资料、类型、大小、来源 URL、`object_id`、文件夹层级（`folder_path` 等） |
| `study_notes`                    | 课程 Markdown 学习笔记、复习状态、标签与上下文关联                          |
| `downloads`                      | 下载记录、状态、进度、保存路径、附件身份、持久化 `failure_reason`           |
| `material_local_files`           | 本地文件核验表                                                              |
| `app_notices`                    | 学校/课程通知                                                               |
| `course_activities`              | 只读课堂活动缓存（签到/测验/问卷/选人/讨论等状态快照）                      |
| `course_activity_scans`          | 按课程课堂活动扫描健康度与不完整告警状态                                    |
| `course_activity_ignored`        | 用户按课程设置的课堂活动忽略名单                                            |
| `task_change_log`                | 任务字段变更审计                                                            |
| `task_reminders`                 | 提醒规则与偏移量                                                            |
| `notification_deliveries`        | 通知投递 claim 与幂等去重                                                   |
| `notification_delivery_failures` | 失败重试队列与 `last_error`                                                 |
| `settings`                       | 应用设置                                                                    |
| `official_entries`               | 课程官方入口 URL                                                            |
| `app_meta`                       | schema 版本、迁移标记等                                                     |

数据不变量：

- 所有日期以 ISO 8601 字符串存储；展示时使用本机时区。
- 任务唯一键包含来源与外部 ID；快照导入任务带课程前缀，避免跨课程冲突。
- 章节/学习点唯一键为 `(course_id, source, external_id)`，不能按全局 external_id 去重。
- 平台任务状态六态：`not_submitted`、`submitted`、`pending_review`、`reviewed`、`done`、`unknown`；本地完成状态单独存储，不用逾期覆盖平台状态。
- 课程、任务、成绩、批语、附件使用“未读取 / 有效值 / 平台明确为空”三态更新，不完整详情不得清空历史值。
- 修改 `dueAt` 必须清除旧 `notification_deliveries` 与过期失败记录。
- 删除任务依赖外键级联清理提醒、投递和失败记录。
- `lastCompleteSyncAt` 仅完整成功更新；partial/failure 保留上一次完整成功时间。

## 5. 账号与工作区

- `LoginDialog` 直接打开学习通官方登录页。`chaoxing:complete-web-login` 核验实时平台 UID，将登录会话保留在 Chromium 的隔离持久分区内。打包版启用 Cookie 加密。StudyNext 不在本地保存密码。
- 每个账号按平台数字 UID 派生稳定工作区 ID。数据库位于数据目录 `workspaces/`，启动身份由 `account-workspaces.json` 中匹配的待切换记录或当前已验证工作区恢复。旧 UUID 绑定继续沿用原 UID 对应的数据库。
- `chaoxing:logout` 检查作业暂存、编辑和上传状态，取消当前学习通操作，暂停提醒调度并清空 Portal 会话。工作区发生变化时受控重启至 `local-default` 或只读历史库。在原安全工作区退出时可立即重新登录。
- 归属不明的历史数据库单独保留为只读副本。后台同步发现会话失效时等待用户通过官方页面重新登录。
- 备份使用 `VACUUM INTO` 生成事务一致的 SQLite 副本，并验证表数量与完整性。

## 6. IPC 边界

IPC 合约集中在 `src/shared/ipc.ts`，类型在 `src/shared/types.ts`，preload 只暴露白名单方法。主要分组：

- app：bootstrap、打开数据目录、外部打开、窗口控制；
- tasks：CRUD、完成、历史、附件下载；
- courses/study：课程收藏、学习点；
- notes：课程学习笔记 CRUD 与原生 Markdown 文件导出；
- schedule：课表 RFC 5545 `.ics` 文件导出；
- activities：只读课堂活动列表、单课/全课刷新、按课程忽略切换与扫描健康度查询；
- settings：读取/更新、测试通知；
- notifications：系统提醒状态、重新注册/修复、打开 Windows 系统通知设置（`ms-settings:notifications`）；
- imports：CSV、ICS、JSON 快照；
- sync：状态、全量/手动同步、取消；
- chaoxing 支持登录检查、官方登录确认、退出登录、同步、重试、进度、头像、cookie-only 课程成绩构成与 PDF 预览解析。
- portal 支持打开、隐藏、关闭、前进后退、刷新、安全状态与下载、上传、提交事件。
- materials：单文件下载、可见/目录批量下载（`materials:download-batch`，限流并发 2、只读拦截）、本地文件核验、应用内只读 PDF 预览（`materials:fetch-pdf-preview` / `materials:read-local-pdf`，主进程匿名拉取 + 官方域白名单 + 40 MB 上限）；
- backup：个人数据备份导出与非破坏合并导入（`backup:export` / `backup:import`，`studynext-backup-v1`，只读工作区在 `READ_ONLY_BLOCKED_CHANNELS` 中禁止导入）；
- app 更新保留 `app:check-update` 的发布检查结果。`app:update-state`、`app:update-check`、`app:update-download`、`app:update-cancel` 和 `app:update-install` 操作主进程状态。`event:app-update-state` 将状态推送给顶栏和设置页。
- diagnostics：零自由文本固定错误码脱敏诊断包导出（`diagnostics:export`）；
- events：导航、提醒、聚焦任务、窗口最大化、Portal 状态。

新增 IPC 必须同时更新合约、preload、main handler 与 Zod 校验，并为输入校验补单测。

### 应用内版本更新

- 打包版在渲染器就绪约五秒后按 `autoCheckUpdates` 静默查询最新 GitHub Release。隔离数据目录使用手动检查。下载和安装均由用户发起。
- 主进程从 StudyNext 发布地址匿名获取文件，逐跳验证 HTTPS 下载地址和 GitHub CDN 域。SHA-256 优先使用有效 `release-manifest.json`，其次为 `SHA256SUMS.txt`、GitHub 资产摘要。缺少有效摘要时保留手动下载入口。
- 安装包流式写入数据目录 `updates/` 下的 `.part` 文件，限制 500 MB 并推送节流进度。通过 MZ、已知大小及 SHA-256 校验后再重命名并记录验证元数据。复用缓存时按当前发布的摘要重新核验。启动时清理残留 `.part` 和已安装版本的缓存。
- 安装前重新核验文件，并由 `PortalService.canSwitchAccount()` 保护作业编辑与附件上传。主进程持久化会话、停止提醒调度并关闭数据库，再以 `/S --updated --force-run` 启动独立 NSIS 进程。NSIS 接管覆盖安装和 StudyNext 的再次启动。

## 7. 学习通同步

```text
Renderer 触发
  → IPC sync/chaoxing
  → ChaoxingSessionService.checkWithOperation / syncWithAuthCheck
  → PortalService 导航到官方页面（登录态检测）
  → ChaoxingSessionAdapter.pull()
  → cookie-api.ts（cookie-only 结构化 JSON 优先）+ parsers.ts（DOM/HTML 自动回退）
  → Normalizer 写入领域模型
  → SyncService.recordSessionResult()
  → SQLite + Renderer 刷新
```

要点：

- 认证状态四态：`unknown`、`logged_out`、`authenticated`、`expired`。401/403/安全验证页（`detectSecurityChallenge`）立即停止同步并保留失败原因。
- 同步状态五态：`not_configured`、`syncing`、`success`、`partial`、`failure`。
- 全量同步由主进程串行执行，单轮拉取采用**无阶段栅栏的流式流水线 + 请求级全局并发上限 4**（`concurrency.ts`：课程列表先出，随后课表/考试/通知与各门课程的作业→章节&资料共享同一配额并发推进）及单轮独立 `AbortController`，任一分支遇到用户取消（始终优先于内部熔断）、安全验证 9010 或登录失效即立刻中止同轮全部兄弟分支并等待退出后再释放 Portal 守卫。
- **边读边落库、边落库边刷新界面**：`ChaoxingSessionAdapter` 按 `ChaoxingPullChunk` 实时产出课程/课表/考试/通知与单课作业/章节/资料切片，`ChaoxingSessionService` 逐片在独立短事务中落库（课程未落库时延后作业切片防 `courseId=null`，并保留非流式适配器的 D-006 完整回滚语义），经 200ms 节流发送 `event:chaoxing-sync-data-updated`；`App.tsx` 使用单飞尾随合并 + 数据修订号与账号/工作区身份校验做静默增量刷新，既实时呈现新数据又绝不回卷用户本地操作或切号状态。
- 课程列表（`mooc2-ans/visit/courses/list`）、课表（`kb.chaoxing.com`）、考试（识别明确“暂无符合条件的考试”空态）、通知（`notice.chaoxing.com`）、章节（`mooc2-ans/mycourse/studentcourse` 小写 `courseid` 复用 `t/enc/openc`）与根资料（`mooc2-ans/coursedata/stu-datalist?dataId=0`）全部优先走同源纯 HTTP 快路径，仅在纯 HTTP 失败或检出根资料分页时经串行 `portalQueue` 回退至 `PortalService`；`PortalSessionHttpClient` 在 `session.fetch` 与 `net.request` 双传输上逐跳校验重定向白名单并返回真实最终 URL（并在 Electron 45 `session.fetch` 抛出 `Redirect was cancelled` 时无缝移交 `net.request`）。
- `ChaoxingSessionService` 仅对同一操作内的实时鉴权跳过重复 `/base` 探测（绑定操作 ID、代次与平台 UID），并在常规（`!force`）同步中启用按课程集合签名校验的 6 小时课表 TTL 与基于 DATA-012 三态合并的无损终态作业详情跳过；强制同步与单课程重试始终全量重读。
- `useSyncScheduler` 在启动、前台周期、后台恢复、失败退避时触发，间隔可配置 3/5/10/15 分钟或关闭；单课程重试是局部操作，不覆盖全局同步状态；partial、课表缺周或资料分页截断均如实告警且不更新 `lastCompleteSyncAt`。
- 章节目录与任务点优先纯 HTTP `mooc2-ans/mycourse/studentcourse`（复用课程 `enc`），必要时回退 `gas/clazz`（401/403 单轮熔断）或 Portal 视图；课堂活动引擎（`activities/`）与成绩权重接口同样严格保持只读，不做任何签到提交、签名逆向或学习进度上报。
- 页面解析依赖平台 DOM/HTML，解析器必须保持可观测、可回退；任何页面打开成功都不等于同步成功。

详细能力矩阵与授权边界见 [CHAOXING_INTEGRATION.md](CHAOXING_INTEGRATION.md)。

## 8. Portal 安全

- 仅允许 `chaoxing.com` 与 `xuexitong.com` 及其子域；SSO 跳转需在可信域名列表内。
- 禁止 `javascript:`、`file:`、`data:` 与未知 host。
- `will-navigate` 与 `setWindowOpenHandler` 双重校验；新窗口一律拒绝或转由系统浏览器打开。
- 远程页面不注入 preload，不开启 Node.js，不暴露通用 IPC。
- 所有 URL 在日志与 UI 中使用脱敏显示，不记录查询参数中的敏感 token。
- 下载在 Portal Session 内发起；跨源 Referer 由 `webRequest.onBeforeSendHeaders` 注入，避免 `net.request` 直接设置跨源 Referer 触发 `ERR_BLOCKED_BY_CLIENT`。

## 9. 提醒调度

### 9.1 进程内

- `ReminderScheduler` 默认每 30 秒 tick；普通 tick 只投递 2 分钟内到期的提醒。
- 启动时如开启补发，检查最近 10 分钟内错过的提醒，数量写入 `reminderRuntime.startupCatchUpCount`。
- 去重键：`taskId:ruleId:dueAt`；投递前 claim，失败释放 claim 并记录 `notification_delivery_failures`。
- 失败按 1/5/15 分钟退避，最多 4 次；任务完成、删除或截止时间变化后清理旧失败记录。

### 9.2 Windows 系统提醒

- `--check-reminders` 无头模式：不创建窗口/Renderer/Portal/同步，只读取当前工作区 SQLite、检查到期提醒、发送通知并更新投递记录。
- 注册当前用户级一次性 Task Scheduler 任务：任务名 `StudyNext-DDL-<host>-<SID 摘要>`，动作 `StudyNext.exe --check-reminders`，`StartWhenAvailable`，不启用 WakeToRun，不要求管理员。
- 通知点击通过 `studynext://task/<id>` 激活，支持冷启动、单实例转发与 Renderer 就绪握手。
- NSIS 安装/卸载调用 `--install-reminders` / `--uninstall-reminders`，只操作当前用户任务，不删除用户数据。
- 真实限制：系统任务未注册、系统通知被关闭、睡眠、SQLite 锁、多用户无 SID 等场景仍可能失败，必须在 UI 中如实显示。

详见 [WINDOWS_REMINDERS.md](WINDOWS_REMINDERS.md)。

## 10. UI 架构

- 顶层导航为 Studio 三标签：`今天`、`课程`、`作业`；标题栏同时提供全局搜索、缩放、通知、账号、设置与窗口控制。
- 路由映射：`dashboard`/`calendar` → Dashboard/Calendar；`courses`/`study`/`materials` → CourseWorkspace；`tasks`/`records`/`exams` → Tasks；`notices` → Notices；`settings` → Settings。
- 跨页状态集中在 `App.tsx`，页面通过 props 传递；不引入大型状态管理库。
- 组件：`CommandPalette`（Ctrl+K）、`TaskDetail`、`TaskEditor`、`DownloadQueue`、`LoginDialog`、`Modal`、`ToastStack`、`PdfPreviewModal`（blob URL + CSP `frame-src blob:` 隔离只读预览）、`QuickStartGuide`（5 步动画引导）。
- 设计 token 在 `src/renderer/src/ui/studio.css`；支持浅色/深色、75%–135% 界面缩放与 `prefers-reduced-motion`。
- 日期展示统一使用本机时区；渲染路径不做隐式日期解析。

## 11. 测试策略

- **单元测试**：Vitest，覆盖纯函数、SQLite schema/迁移、提醒调度与重试、导入、安全、同步状态、IPC 校验。
- **E2E**：Playwright 启动真实 Electron，覆盖导航、视图渲染、任务 CRUD、资料工作流、Portal 安全、账号切换、提醒与响应式。
- **截图**：`views.spec.ts` 截取浅色与深色主题的主要视图，缩放回归截图写入 Playwright 测试输出目录。截图前等待 `page-in` 动画（≥300ms）。
- **测试隔离**：E2E 使用工作区内临时 `STUDYNEXT_DATA_DIR`，不触碰真实 `%LOCALAPPDATA%`；测试结束清理进程与目录。
- **真实账号验收**：由用户本人在真实环境执行；Mock/单测通过不等于真实平台通过。

详细命令与最近基线见 [TESTING.md](TESTING.md)。

## 12. 关键决策

1. **Web Session 而非官方 API**：官方 OAuth/机构 API 未获证实与授权；当前以用户本人 Web Session 只读同步为准，不把第三方项目当授权证明。
2. **官方页面写操作**：作业编辑、附件上传、草稿保存与提交留在官方页面，避免协议漂移与平台行为不一致；应用只做提交检测与回读。
3. **本地优先**：SQLite 保存已同步数据，断网仍可查看；同步失败不覆盖最后有效数据。
4. **按 UID 隔离本地数据库**。退出后切回安全工作区，重新登录原账号时加载该 UID 的 SQLite 数据库。
5. **系统提醒双通道**：进程内调度保证运行时可提醒；Task Scheduler 无头检查覆盖应用退出后的场景，二者共用幂等键。
6. **移除 AI 解题**：产品方向已明确 AI 解题下线，避免未经授权的自动答题与隐私风险；仅保留旧库只读兼容。

## 13. 后续演进

- 官方 API/机构授权接入：必须先获得书面授权、接口文档、scope 与测试账号。
- 资料多页分页真实账号回归、复杂课表与单双周建模、`App.tsx` 顶层状态进一步拆分。
- 更细粒度的同步进度与错误分类。
- 多 Provider 抽象：保留学习通深度集成，同时支持其他教育平台适配器。
- 安装包代码签名、打包版静默覆盖升级验收与正式品牌视觉。
