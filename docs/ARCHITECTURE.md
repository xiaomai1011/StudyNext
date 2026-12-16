# StudyNext 架构设计

本文描述 v0.8.0 的实现与信任边界。测试覆盖和实机验收见 [测试指南](TESTING.md)。

- [系统架构与目录职责](#系统架构与目录职责)
- [数据模型、账号隔离与安全边界](#数据模型账号隔离与安全边界)
- [平台集成与功能能力](#平台集成与功能能力)
  - [学习通 Web Session](#学习通-web-session) · [学习通能力矩阵](#学习通能力矩阵) · [作业页面协议](#作业页面协议) · [资料下载与预览](#资料下载与预览) · [U校园 AI 版 5.0](#u校园-ai-版-50)
  - [学校教务系统](#学校教务系统4-厂商只读与脱敏-dom-骨架) · [扩展学习平台连接器](#扩展学习平台连接器5-平台与-os-safestorage-加密)
- [IPC 契约、本机 Agent Bridge 与独立 MCP / CLI](#ipc-契约本机-agent-bridge-与独立-mcp--cli)
- [应用内版本更新与 Windows 桌面同步](#应用内版本更新与-windows-桌面同步)
- [提醒调度与 Windows 系统级 DDL 提醒](#提醒调度与-windows-系统级-ddl-提醒)
- [UI 架构概览](#ui-架构概览)

## 系统架构与目录职责

Electron 45.3.0 + electron-vite 6 / Vite 8 构建主进程与 preload（CommonJS），React 19 + 模块化原生 CSS / lightningcss 渲染 UI。TypeScript 5.9 启用 `strict`、`noUncheckedIndexedAccess` 和 `exactOptionalPropertyTypes`。Windows x64 使用 electron-builder / NSIS 打包。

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

Renderer 只能通过 preload 的 `window.studynext` 请求主进程能力，不直接访问平台接口。各平台各有独立持久分区，远程 `WebContentsView` 无 preload、启用沙箱和上下文隔离，关闭 Node 集成（含 Worker、子框架）与 `webviewTag`；打包版关闭远程视图的 DevTools。

| 目录                                                              | 职责                                                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `src/main/`                                                       | 生命周期、窗口、托盘、IPC 路由、启动及登出时的工作区切换                           |
| `src/main/storage/`                                               | AppStore 门面、schema/迁移、领域仓储、工作区注册表                                 |
| `src/main/integrations/`                                          | CSV/ICS/JSON 导入、同步状态、学习通与 U校园适配器                                  |
| `src/main/integrations/jwxt/`                                     | 多校教务只读适配器注册表、模块合并与脱敏 DOM 骨架                                  |
| `src/main/integrations/external/`                                 | 雨课堂 / Canvas LMS / 中国大学MOOC / 智慧树 / `.ics` 订阅连接器                    |
| `src/main/portal/`                                                | 视图生命周期、导航与会话守卫、页面探测、登录闭环、作业暂存与读回校验               |
| `src/main/materials/`                                             | 下载来源、批量编排、本地文件核验与 PDF 预览                                        |
| `src/main/notifications/`                                         | 调度、退避、无头检查和 Windows 计划任务管理                                        |
| `src/main/lib/`                                                   | 数据目录、应用更新、时间和错误处理                                                 |
| `src/preload/`、`src/shared/`                                     | 类型化桥接；IPC 合约、Zod 校验、平台清单与统一同步、课表、导入导出和诊断等共享规则 |
| `src/shared/platform-connector.ts`、`src/shared/platform-sync.ts` | 平台清单、能力声明、扩展连接器契约与多平台统一同步模型                             |
| `src/renderer/src/`                                               | 应用壳、Hooks、页面、组件与 Studio CSS                                             |
| `scripts/check-architecture.cjs`                                  | 架构守卫：TS/TSX 800 行、CSS 1050 行、存量棘轮、CSS 分层与禁止裸 import            |
| `src/mcp/`                                                        | 独立 stdio MCP / CLI；共享工具注册表和工作区读模型                                 |
| `companion/reminder-go/`                                          | Windows 无头提醒伴侣                                                               |
| `tests/unit/`、`tests/e2e/`                                       | Vitest 与 Playwright Electron                                                      |

## 数据模型、账号隔离与安全边界

### SQLite 与数据合并

SQLite 使用 Electron 内置 `node:sqlite` 的 `DatabaseSync`，连接开启 `foreign_keys = ON`。核心表：

| 表                               | 用途                                                                                                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `courses`                        | 课程、学期、教学班、教师、颜色、收藏                                                                                                                                       |
| `course_score_overviews`         | 按课程持久化成绩权重、总评及学情摘要，暂不可用结果保留可用缓存                                                                                                             |
| `course_chapters`                | 章节与小节、平台 chapter id、任务点统计                                                                                                                                    |
| `study_points`                   | 学习点/任务点、完成状态、来源                                                                                                                                              |
| `tasks`                          | 作业/本地任务、平台六态、截止、成绩、批语、附件及题干摘要                                                                                                                  |
| `exams`                          | 考试安排                                                                                                                                                                   |
| `materials`                      | 课程资料、类型、大小、来源 URL、`object_id`、文件夹层级（`folder_path` 等）                                                                                                |
| `study_notes`                    | 课程 Markdown 学习笔记、复习状态、标签与上下文关联                                                                                                                         |
| `downloads`                      | 下载记录、状态、进度、保存路径、附件身份、持久化 `failure_reason`                                                                                                          |
| `material_local_files`           | 本地文件核验表                                                                                                                                                             |
| `app_notices`                    | 学校/课程通知                                                                                                                                                              |
| `course_activities`              | 只读课堂活动缓存（签到/测验/问卷/选人/讨论等状态快照）                                                                                                                     |
| `course_activity_scans`          | 按课程课堂活动扫描健康度与不完整告警状态                                                                                                                                   |
| `course_activity_ignored`        | 用户按课程设置的课堂活动忽略名单                                                                                                                                           |
| `task_change_log`                | 任务字段变更审计                                                                                                                                                           |
| `task_reminders`                 | 提醒规则与偏移量                                                                                                                                                           |
| `notification_deliveries`        | 通知投递 claim 与幂等去重                                                                                                                                                  |
| `notification_delivery_failures` | 失败重试队列与 `last_error`                                                                                                                                                |
| `settings`                       | 应用设置                                                                                                                                                                   |
| `official_entries`               | 课程官方入口 URL                                                                                                                                                           |
| `jwxt_*`                         | `jwxt_profile`、`jwxt_courses`、`jwxt_course_links`、`jwxt_grades`、`jwxt_academic_progress`、`jwxt_exams`、`jwxt_notices`、`jwxt_schedule_adjustments` 教务缓存与课程链接 |
| `app_meta`                       | schema 版本、迁移标记、会话状态与扩展平台连接器配置（`external_connector:<id>`，Token 仅密文）                                                                             |

可写 SQLite 连接在 WAL 切换遇忙时重试；启动时在 `BEGIN IMMEDIATE` 事务内修复缺失的表、列和索引，并通过 `PRAGMA user_version` 控制数据迁移，避免重复执行旧版修复或重建未变索引。`src/main/storage/sqlite-errors.ts` 的 `isSqliteBusyError` 统一识别 BUSY/LOCKED（含扩展错误码），用于提醒调度重试；启动时 WAL 切换单独重试 `SQLITE_BUSY`，迁移事务受连接的 `busy_timeout` 约束。

数据不变量：

- 所有日期以 ISO 8601 字符串存储；展示时使用本机时区。
- 任务唯一键包含来源与外部 ID；快照导入任务带课程前缀，避免跨课程冲突。
- 章节/学习点唯一键为 `(course_id, source, external_id)`，不能按全局 external_id 去重。
- 平台任务状态六态：`not_submitted`、`submitted`、`pending_review`、`reviewed`、`done`、`unknown`；本地完成状态单独存储，不用逾期覆盖平台状态。
- 课程、任务、成绩、批语、附件使用“未读取 / 有效值 / 平台明确为空”三态更新，不完整详情不得清空历史值。
- 导入缺少外部 ID 时按内容哈希去重；`manualFields`、`fieldSources`、`completionSource` 保留手动修改和完成状态，`task_change_log` / `deadlineChanges` 记录变更。快照标为 `import`，不计入实时同步；旧 `questions` / `ai_config` 表仅用于历史兼容。
- `lastCompleteSyncAt` 仅完整成功更新；partial/failure 保留上一次完整成功时间。打开官方页面不计为同步成功。
- 数据来源扩展为 11 种 `DataSource`（演示、手动、导入、学习通、U校园、教务系统、雨课堂、Canvas LMS、中国大学MOOC、智慧树、日历订阅）；各来源独立汇总与筛选，互不覆盖。
- 教务课表通过 `jwxt_course_links` 与本地课程关联，不覆盖非教务来源的课表；通用抓页与单页抓取按并集合并，不用分页或筛选结果覆盖完整缓存。

### 工作区与账号边界

- 每个账号按平台数字 UID 派生稳定工作区 ID。数据库位于数据目录 `workspaces/`，启动身份由 `account-workspaces.json` 中匹配的待切换记录或当前已验证工作区恢复。旧 UUID 绑定继续沿用原 UID 对应的数据库。桌面、MCP 和 Go 提醒伴侣按相同的路径规则读取注册表：拒绝越界的相对路径，保留目录内的绝对路径；目录外的绝对路径按文件名在当前数据目录重新定位。原父目录名为 `workspaces` 则保留该层级，其余优先查找根目录、再查找 `workspaces/` 中的同名文件；均不存在时只有 `studynext.sqlite` 默认使用根目录。选中注册表路径或默认数据库路径后，校验实际目标；文件尚不存在时校验最深的现有父目录，拒绝逃出真实数据目录的符号链接或 Windows 联接点。
- `chaoxing:logout` 检查作业暂存、编辑和上传状态，取消当前学习通操作，暂停提醒调度并清空 Portal Cookie、站点存储与缓存。工作区发生变化时受控重启至 `local-default` 或只读历史库。在原安全工作区退出时可立即重新登录。
- 归属不明的历史数据库单独保留为只读副本。后台同步发现会话失效时等待用户通过官方页面重新登录。
- 历史只读库迁移使用 `VACUUM INTO` 生成事务一致的临时副本，校验完整性、外键与所需数据表后，通过硬链接原子发布，不覆盖已有目标。无头提醒只读解析工作区注册表，不消费待处理的账号切换，也不创建缺失的数据库。

### Portal 白名单与凭据保护

- 学习通顶层页面仅允许 HTTPS 的 `chaoxing.com`、`xuexitong.com` 及其子域，以及用户显式配置的 `trustedSsoDomains`（最多 20 个，HTTPS/443、无 userinfo、精确或子域匹配）。U校园使用独立的官方 HTTPS 子域白名单。
- 学习通 PPT、PDF、视频预览在子框架中加载，额外允许官方 `cldisk.com` HTTPS CDN、空白文档和白名单来源的 `blob:`；CDN 不放行顶层浏览。两个分区各自在请求层升级官方 HTTP 资源。导航或重定向被拒不改变顶层页面状态。
- `will-navigate`、`setWindowOpenHandler` 和请求重定向守卫拦截未知域及 `javascript:`、`file:`、`data:`。不把未经校验的跳转留在应用视图中。
- 只访问用户有权访问的数据；不调用未授权接口，不绕过权限、验证码、MFA、反爬或监考，也不伪造签到、成绩或学习记录。参考外部实现需遵守相应许可证；第三方实现的可用性不代表平台许可。
- 密码仅在官方页输入、不由应用保存。平台凭据不进入 SQLite、默认 Session、Renderer、日志、测试夹具、诊断或备份。脱敏显示使用 `safeDisplayUrl()`，仅保留 origin 和 pathname，不记录 query、hash、userinfo 或表单内容。
- 教务系统使用独立分区 `persist:studynext-jwxt`；扩展平台按 manifest 使用 `persist:studynext-<id>` 分区（`.ics` 订阅无登录分区），且扩展平台分区拒绝放行 `chaoxing.com` / `unipus.cn` 域名，避免串用主平台登录态。
- Canvas Personal Access Token 使用 Electron `safeStorage`（OS 加密）以 `enc:v1:` 密文存入 `app_meta`；系统加密不可用时拒绝保存，明文不进入 SQLite、日志、诊断或备份。
- 登录窗由 `src/main/portal/login-session-watcher.ts` 统一探测多框架登录门、识别登录成功、自动关窗并触发首次只读同步，覆盖教务与扩展平台。
- `electron-builder.yml` 的 fuses 禁用 `runAsNode`、`enableNodeOptionsEnvironmentVariable`，启用 `enableCookieEncryption`、`onlyLoadAppFromAsar`。保留打包版 Playwright 校验所需的 Node 检查器参数和应用渲染器需要的 `file://` 支持。

## 平台集成与功能能力

学习通与学校教务系统是核心双底座；U校园 AI 版 5.0、雨课堂、Canvas LMS、中国大学MOOC、智慧树与在线 `.ics` 日历订阅在「设置 → 账号与同步」统一接入。平台同步结果按来源汇入本地工作区，离线时可查看最近有效的数据。

| 功能             | 实现与边界                                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 学习通、U校园    | 按用户的官方 Web Session 读取；作业暂存复用官方页面，最终提交由用户确认                                                                                                               |
| 教务系统（只读） | 正方新教务自动 6 模块；强智 / 青果 / 树维实验性只读适配与通用抓页；官方课表、成绩与加权 GPA、考场座位、培养方案、通知与学籍汇总，支持成绩隐私遮罩与脱敏 DOM 骨架                      |
| 扩展学习平台     | 雨课堂、Canvas LMS、中国大学MOOC、智慧树与 `.ics` 订阅；独立隔离分区、只读端点白名单、OS 加密 Token、多平台同时接入与顶栏统一同步/取消                                                |
| 今天与课表       | 本地聚合日程、截止与待复习；午夜 00:00 前夜截止提醒；周课表/日视图/月视图、分段单双周、停课/调休、按学期导出 RFC 5545 `.ics`；课程总览用 `deduplicateCourseSchedule` 合并平台重复排课 |
| 课程与笔记       | 汇总章节、学习点、资料、课堂活动和成绩；Markdown 笔记含待办、复习/置顶、专注模式、章节/作业/考试/课件关联及单篇或全科导出；草稿在工作区内切换标签时保留（正文上限 100,000 字符）      |
| 作业、考试与通知 | 作业列表按本地与平台状态分组；已截止未交可归档、恢复而不伪造完成；考试可生成复习清单、教师批语可复盘、通知可转本地任务或笔记                                                          |
| 资料             | 文件夹面包屑、跨子目录检索、只读预览和共用下载队列；详见[资料下载与预览](#资料下载与预览)                                                                                             |
| 检索与定位       | `Ctrl+K` 检索本地索引，支持资料目录、考试、通知、活动一次性滚动高亮，及导出课表/刷新活动快捷操作                                                                                      |
| 个人备份与导入   | `studynext-backup-v1` 导出笔记、手动任务、归档标记、可移植设置；按稳定 ID 非破坏合并，不迁移学号、学校、本机绝对路径或 Agent 写入权限；另支持 CSV/ICS/JSON 快照                       |
| 设置与诊断       | 外观、行为、课表规则、账号与同步（核心双底座 + 统一 6 平台入口）、提醒、导入、关于、问题反馈和固定错误码脱敏诊断；官方快捷入口含学习通个人云盘                                        |

### 学习通 Web Session

`authenticated` 只表示当前会话可访问受保护页面，不代表 OAuth 或机构 API 授权。2026-11-12 调研未找到面向个人开发者的课程数据授权文档。

- 账号密码或扫码登录均在 `LoginDialog` 的官方页进行；`chaoxing:complete-web-login` 通过 `GET https://i.chaoxing.com/base` 核验实时 UID，绑定工作区。白名单域的 Session Cookie 在 `persist:studynext-portal` 隔离分区最多持久化 14 天，由 Chromium 管理子域作用域，不手工拼装 Cookie。
- `PortalSessionHttpClient` 优先用 `session.fetch`（`credentials: 'include'`），遇 Electron 45 的重定向中断等情况可移交 `net.request`（`useSessionCookies: true`）。两条传输都逐跳校验白名单、返回实际最终 URL，诊断只统计 Cookie 域数量。

| 状态            | 触发条件                                                  |
| --------------- | --------------------------------------------------------- |
| `unknown`       | 尚未检查，或网络/解析异常无法判定                         |
| `logged_out`    | `/base` 被重定向到 `passport2`，或页面出现登录表单        |
| `authenticated` | `/base` 返回个人空间结构（账号 aria-label、个人资料字段） |
| `expired`       | 上次为 `authenticated`，本次检查变为登出                  |

登录状态依据受保护页面的响应。工作区绑定与同步前的身份核对必须使用本次请求返回的 UID。会话失效后，自动同步更新登录状态并等待用户重新登录，作业暂存提示登录，重认证保留当前工作区。

### 学习通同步流水线与数据合并

`IPC → ChaoxingSessionService → ChaoxingSessionAdapter → ChaoxingPullChunk → SQLite / SyncService.recordSessionResult() → Renderer`

- 主进程串行处理每轮同步，在同一操作内按操作 ID、代次和实时 UID 复用鉴权。课程列表先返回，随后课表/考试/通知与各课的作业→章节/资料无阶段栅栏并发推进；全局请求并发上限 4、课程间 120 ms 间隔，浏览器回退走单通道 `portalQueue`。
- 单轮使用独立 `AbortController`。用户取消优先于内部熔断；401/403、会话失效或安全挑战（如 9010）触发对应熔断，中止后等待兄弟分支退出再释放 Portal 守卫。会话失效或安全验证交由用户处理，不自动重试。课堂活动遇到 429 或会话过期也停止后续扫描。
- 逐片短事务落库，课程未就绪时延后作业切片，非流式适配器保留 D-006 整体回滚。主进程按 200 ms 节流发送 `event:chaoxing-sync-data-updated`；渲染器单飞且合并尾随刷新，通过数据修订号与账号/工作区检查防止旧结果覆盖本地操作。
- 课程键为 `courseId + clazzId`，`cpi` 用于请求；作业外部 ID 使用课程键与 `workId` 或标题哈希。缺失截止保留任务并用内部哨兵 `2099-12-31T15:59:59.000Z`，不进日历或提醒。题干摘要最多 2,000 字符，排除答案区和输入控件；未读到题干保留缓存。
- 同步五态：`not_configured / syncing / success / partial / failure`。课表缺周、资料分页截断、单课/详情失败及超过单轮 60 课上限均如实告警，保留已成功部分。局部重试不覆写全局状态。
- 常规同步对已缓存完整截止、成绩等有效字段的终态作业无损跳过详情，并按课程集合签名使用 6 小时课表缓存；强制同步与单课重试重读。自动刷新在启动、前台周期、后台恢复或失败退避时触发，间隔 3/5/10/15 分钟或关闭。
- `src/main/integrations/chaoxing/cookie-api.ts` 为结构化协议门面，子模块承接章节、移动列表、通知探测、成绩、PDF 和解析；`src/main/integrations/chaoxing/parsers.ts` 负责登录/安全挑战、个人资料、课程、作业状态/详情/附件、章节/小节、通知、考试、资料及 HTML 回退。

### 学习通能力矩阵

下表默认为 Web Session 只读；以 HTTP 优先，必要时回退 HTML 或隔离视图。授权范围和实机覆盖见[验收清单](TESTING.md#真机与真实账号手工验收清单)。

| 能力                 | 主要来源与失效语义                                                                                                                                                                                                                                                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 课程                 | `mooc2-ans/visit/courses/list`；失败回退 Portal 课程卡，兼容嵌套链接/菜单，封面、学期或教学班字段可能缺失                                                                                                                                                                                                                                                  |
| 作业列表、截止与记录 | `stucoursemiddle` 用 `net.request` 获取 `enc/openc/workEnc/t` 后读取 `mooc2/work/list`（含 Referer）；详情补截止、成绩、满分、批语、附件与互评状态。无年份取最近年份；未交虚分不当成绩，未完整读取为 `unread`，提交时间可为空                                                                                                                              |
| 课表                 | `kb.chaoxing.com/pc/curriculum/getMyLessons`，每 4 周一块并发拉齐 `1..maxWeek`；失败回退 Portal，多教师合班仍可改进                                                                                                                                                                                                                                        |
| 考试                 | `examlist?status=-1`；识别明确「暂无符合条件的考试」，否则校验页面结构，避免把解析失败当空列表                                                                                                                                                                                                                                                             |
| 学校通知、课程公告   | `notice.chaoxing.com/pc/notice/getNoticeList`（只读 JSON POST，最多 3 页）；`courseapi/msg-list` 解析器与官方页面入口，当前不回写已读                                                                                                                                                                                                                      |
| 章节与学习点         | `mooc2-ans/mycourse/studentcourse`（小写 `courseid`，复用 `t/enc/openc`），回退 `gas/clazz`（401/403 单轮熔断）或 Portal（目标帧两轮空态早停）；DOM、`gas/knowledge` / `job/myjobsnodesmap` 读取实际任务点，无任务点仅供浏览，不推算视频进度                                                                                                               |
| 资料与附件           | `mooc2-ans/coursedata/stu-datalist?dataId=0`，子目录波次并发，最多 3 层、单课 15 目录；检出根列表分页转 Portal，截断不覆盖完整缓存；`ananas/status/{objectId}` 查询预览                                                                                                                                                                                    |
| 课堂活动             | `src/main/integrations/chaoxing/activities/` 读取签到/测验/问卷/选人/讨论，支持按课程忽略和读取不完整告警；不提交活动                                                                                                                                                                                                                                      |
| 成绩与学情           | 优先 PC `stat2-ans.chaoxing.com` 的 `study-data/index` 与 `/stat2/study-data/{score,job,work,sign}`，回退移动 `scoreAnalysis/phone/getweights`、`phone/moocAnalysis/coursedetails-std-client`、`phone/moocanalysis/selfscoredetail`；展示权重、总评、出勤、作业均分、任务点排名，尊重 `showScore:false` 与零任务点；有效或部分可用结果仅写回未切换的工作区 |
| 官方作业操作         | 隔离视图探测、填报、上传、暂存和人工提交，见[作业页面协议](#作业页面协议)                                                                                                                                                                                                                                                                                  |
| 其他支撑读取         | `mycourse/getsemesterlist`、`api/workexam/redpoint`、`api/task-status` 与移动端 H5；结构化失败可回退 HTML                                                                                                                                                                                                                                                  |

隐藏签名 `enc/openc/workEnc/stuenc` 失效时回课程页重新取得上下文，而不是重试失效 URL。跨域 `#frame_content` 的课程卡可能无法从外层 HTML 读取，不能直接导航子框架绕过上下文。每课优先补读未交、未知或待批阅详情（最多 50 条优先项）；常规详情预算 20 条，有余量才读终态详情。作业列表分页、真实大分页资料和平台 DOM 变化仍是兼容性风险。

### 作业页面协议

以下仅用于维护官方页面兼容层，不是公开 API 文档。

- 作业详情入口：`mooc1.chaoxing.com/mooc-ans/mooc2/work/task?...`，最终跳到 `dowork` 页面。
- 富文本编辑器：UEditor，textarea id 形如 `answer406079016`，iframe `#ueditor_0`；读取 `UE.getEditor(<textarea id>).getContent()`；写入 `setContent(content, false)` 后调用 `ed.sync()`。
- 附件上传：WebUploader，`input[type=file][name=file].webuploader-element-invisible`、`#pickfiles`、`#pickfiles2`；单文件上限 500MB；上传 `POST https://mooc1.chaoxing.com/upload-ans/ueditorupload/attachment?uploadtype=work&source=1&enc2=...&t=...&uid=...`；成功后插入 `<iframe class="attach-iframe" objectid="..." filename="..." filesize="...">`。
- 暂时保存：`saveWork()` POST `addStudentWorkNewWeb`，成功响应 `{"msg":"保存成功！","status":true}`。
- 提交：先 GET `/work/validate`，再 POST `addStudentWorkNewWeb`；成功且 `data.stuStatus == 5` 可跳 `data.backUrl`，否则进入 `/mooc-ans/mooc2/work/prompt?...`；空内容可能返回 `无效的参数：code-1`。
- 应用实现：解析附件、在任务详情展示附件列表、填报草稿，以及通过 `addStudentWorkNewWeb` POST 和 `/work/prompt` 双路检测提交。用户确认后按课程重新同步，单凭 HTTP 成功不能确认作业已提交。
- 官方入口须保持同一作业身份，兼容 `/work/dowork` 与已截止/已提交的只读 `/work/view`。保存事件（`saveStatus=1`）不算提交；同步繁忙时显式报告 `CHAOXING_RETRY_BUSY`。上传状态来自 `webRequest`，不等同逐字节进度。
- 附件解析兼容 UEditor JSON `data`、嵌套容器与官方文档直链；打开无附件的进行中任务可通过 `tasks:refresh-detail` 补读题目与附件，不等待全量同步缓存。

### 资料下载与预览

- 下载地址来自 `coursedata/downloadData` 或页面提供的 `toOpen(...)` 参数。
- 主进程使用 Portal 会话（`session` + `useSessionCookies: true`）流式下载到 `Downloads\StudyNext`；支持进度、取消、失败重试、打开、定位、单条历史删除（不删除实际文件）。
- 内嵌预览页可将有明确下载特征的官方 CDN 链接交给下载队列；应用从 URL、预览页 `Referer` 或响应的 `Content-Disposition` 解析文件名，不放行 CDN 顶层浏览。网络下载共用两个传输槽位，独占创建 `.part` 文件并以不覆盖已有文件的方式发布。
- `downloads` 表记录 `id, filename, url, state, received_bytes, total_bytes, started_at, completed_at, save_path, failure_reason, material_id, attachment_task_id, attachment_object_id, attachment_file_name, attachment_index`；`material_local_files` 记录本地核验。
- 下载失败原因经 `src/shared/download-error.ts` 分类并脱敏后持久化至 `downloads.failure_reason`（重试或下载成功后自动清空），在下载队列 UI 如实展示（如登录过期、文件失效、网络中断、磁盘写入失败等）；当前不支持断点续传或一键下载全部资料。
- Portal 通过 `webRequest.onBeforeSendHeaders` 为受控下载保留跨源 Referer，避免在 `net.request` 直接设置时触发 `ERR_BLOCKED_BY_CLIENT`。隔离运行将下载限制在隔离数据目录内。
- 「作业」页提供下载管理页签；顶栏打开全局弹窗或内嵌页抽屉。U校园原生下载与学习通资料/附件共用队列，内嵌页接管时提示并展开抽屉。
- 学习通章节附件下载通过 `fetchChapterResourceDownloadUrl` 优先解析原文件地址，必要时从官方预览页提取下载链接。队列拒绝重复的在途下载，落盘时避免覆盖同名文件。章节附件通过 `ananas/status` 解析预览，无可用预览时提供下载链接或官方小节入口。
- PDF 由主进程匿名拉取（独立官方域白名单、逐跳重定向、40 MB 上限及 `%PDF-` 魔数）；本地预览仅使用已核验的文件，读取前限大小并限制读取量。两种预览均通过 blob URL 在 CSP `frame-src blob:` 隔离 iframe 中只读展示。

### U校园 AI 版 5.0

U校园登录窗口使用独立持久分区，直达官方 `/portal/sso/login`。主进程监听登录窗口导航，只在返回可读取会话的官方页面后轮询；读取到会话后复用手动登录校验、账号绑定和首次只读同步。SSO 页面可在可见登录窗口中正常使用。内嵌浏览视图仅在登录跳转停留 2.5 秒后才视为中断，主动退出、踢下线和安全验证立即中断。从 SSO 返回官方鉴权页时，先核验内嵌页自身的账号，且在确认会话前再次确认页面账号未切换；若直接落到教材页，仅复验已绑定且待检查或过期的账号。中断会立刻撤销旧验证，使迟到结果不能恢复会话。隐藏恢复仍在遇到官方 SSO 时立即停止。

`src/main/portal/unipus-portal.ts` 管理官方登录窗口、导航白名单、权限拒绝、凭证读取与会话清理。登录窗口与官方页面共用 Chromium 持久分区 `persist:studynext-unipus`。重启时优先用隔离分区内的 JWT Cookie 通过 HTTPS 复验。已绑定且未主动退出的账号在 Cookie 不可用或内存刷新凭证过时且无法续期时，优先核验内嵌官方页提供的最新凭证；如仍不能恢复，至多用一个隐藏窗口打开官方 `https://ucloud.unipus.cn/portal`，给页面最多 8 秒完成自身的续期。禁止加载 UAI 与作业页面；跳转登录、安全验证或取消时销毁窗口，不继续恢复。恢复超时、临时网络失败或窗口占用允许重试，不改变已知鉴权状态。

内存中的 JWT 临近过期或被拒绝时，主进程可将尚有效的官方刷新凭证发送到固定 SSO 刷新接口，不附带 Cookie 或跟随重定向。续期结果必须匹配工作区账号且通过 HTTPS 核验，才更新隔离分区的 JWT Cookie。直接续期返回的刷新凭证只更新内存；跨进程的刷新凭证由官方页面保存在隔离分区中。密码、JWT、刷新凭证与 Cookie 均不写入 SQLite、诊断或个人备份。

U校园后台自动同步默认关闭（`unipusAutoSyncEnabled: false`）。用户可手动同步或在设置开启「后台自动同步 U校园」。自动触发按全局刷新间隔运行，并要求当前进程已验证会话为 `authenticated`。鉴权失败、安全验证或踢下线时停止同步。

`src/main/integrations/unipus/` 通过 HTTPS 只读同步课程、学习策略与任务点、成绩、作业、考试、消息和资料元数据；课程缺少教师时按课程 ID 从作业补齐。教材目录与进度可由可选教材请求补充；教材请求失败不影响主会话的鉴权状态。在可见的 U校园 Portal 中，顶层仍只允许官方 HTTPS 子域，子框架额外允许 `about:blank`、`about:srcdoc` 和官方 HTTPS 来源的 `blob:`。教材先开空白弹窗再跳转时，由内嵌视图接管经白名单校验的目标，空白弹窗最迟 3 秒销毁。

`src/main/portal/unipus-course-observer.ts` 仅在可见的 U校园浏览视图中观察 `ucontent.unipus.cn` 的目录、课程进度和单元进度三种 GET 响应。主进程不拦截或重发请求，不读取请求凭证；响应体必须成功返回且不超过 4 MiB。视图隐藏、销毁或会话清理时停止观察。同步服务校验进度响应的账号归属，用教材资源及实例 ID 匹配课程，只保存解析得到的小节、直达链接和学习点。目录和进度 GET 可携带不含凭证的查询参数。5.0（`_ipublishpc_default`）与旧版（`_explorationpc_default`）的教材入口按资源保存，持久化前只保留经过验证的路由参数。5.0 实例仅接受 `_ipublishpc_default`；没有可靠的 5.0 入口时打开对应教材官方资源页；旧实例优先使用 5.0 入口，可回退到 `_explorationpc_default`。尚无逐项进度时展示学习策略与教材汇总。观察到新入口但没有内存目录时，在同一事务中保存入口并改写已有章节和小节链接，不变更进度、学习点或学习策略。常规同步缺少教材明细时只更新学习策略元数据，不清空已保存的教材内容或进度。

主观题页面仅在用户主动打开、探测或暂存时加载。`src/main/portal/unipus-staging.ts` 验证作业身份、编辑器可见性与草稿回读，提交由用户在官方页面确认。

工作区在 `app_meta` 存储账号标识的 SHA-256 摘要、脱敏状态和用于复验的数字学校代码。退出登录清除学校代码和浏览会话。JWT、Cookie 和个人身份明文由 Chromium 会话和主进程内存处理。`BootstrapData.scoreOverviews` 在桌面启动和刷新时按本地课程 ID 预载已缓存的成绩。资料与任务按来源和外部 ID 消除冲突。同步结果一并提交至 SQLite，主动清理数据时仅删除当前来源的缓存和账号绑定。

### 学校教务系统（4 厂商只读与脱敏 DOM 骨架）

`src/main/integrations/jwxt/` 将教务能力统一为「对外同一 `JwxtModulePayload` 契约，对内多厂商适配器注册表」：

- **适配器与成熟度**：`registry.ts` 注册 `zfsoft`（正方新教务，真机实测稳定，自动 6 模块）、`qzdata`（强智 `/jsxsd`）、`kingosoft`（青果 `/jwweb`）、`eams`（树维 `/eams`）与 `generic`（通用教务网页，手动抓取当前页）。三家实验性适配器（强智 / 青果 / 树维）与通用抓页均不虚构能力，页面不匹配时如实返回空态或不可用。
- **六模块合并**：`schedule`（官方课表与调休 / 停课调整）、`grades`（官方成绩、学分、绩点与加权 GPA）、`academicProgress`（培养方案学分进度）、`exams`（考试时间、校区、教室与座位号）、`notices`（教务通知）与 `profile`（脱敏学籍概览）分别落库到 `jwxt_*` 表；`merge.ts` 与 `jwxt_course_links` 负责课程关联，不覆盖非教务来源的课表，通用抓页按并集合并。
- **只读与登录边界**：`endpoints.ts` 为四家厂商维护严格只读端点与受控表单字段白名单，`adapter.ts` 校验响应并识别登录失效；`JwxtPortalController` 管理独立 `persist:studynext-jwxt` 分区、工作区归属标记、显式信任的校园 SSO / WebVPN 域名与直连 / 统一认证双入口，登录窗由 `LoginSessionWatcher` 识别登录门、自动关窗并触发首次只读同步。
- **成绩隐私遮罩**：设置项 `jwxtHideGrades` 在渲染层对成绩与绩点应用模糊遮罩，不改变数据库中的官方值；考场信息随考试缓存合并展示。
- **脱敏 DOM 骨架**：`skeleton-redactor.ts` 仅保留表单字段名与类型、表头列名、导航路径、查询参数名与单元格形状占位符（如 `<DATE>`、`<NUM>`、`<TEXT:short>`），擦除学号、姓名、分数、邮箱、手机号、证件号、学校域名、Cookie/Token、脚本与输入值；导出内容包含 `skeletonJson` 与 `issueMarkdown`，可直接配合 `.github/ISSUE_TEMPLATE/` 提交适配请求。
- **Agent 学业汇总授权**：`studynext_get_academic_summary`（Bridge `GET /v1/academic-summary`）仅在设置中显式开启 `jwxtAllowAgentAcademicRead` 后返回缓存中的成绩、加权 GPA 与培养方案学分进度；默认关闭，未授权或只读历史工作区返回无权限结果。

### 扩展学习平台连接器（5 平台与 OS safeStorage 加密）

`src/main/integrations/external/` 与 `src/shared/platform-connector.ts` 为雨课堂、Canvas LMS、中国大学MOOC、智慧树和在线 `.ics` 日历订阅提供统一只读连接器：

- **平台清单与能力声明**：`BUILT_IN_PLATFORM_MANIFESTS`（学习通、U校园、教务）与 `EXTERNAL_CONNECTOR_MANIFESTS`（5 个扩展平台）声明认证方式、成熟度、独立分区与能力位；雨课堂支持长江 / 荷塘专业版 / 标准版 / 校内私有域预设与微信扫码 / 网页登录，Canvas 使用官方 REST API v1（Personal Access Token 或隔离窗 SSO），MOOC / 智慧树使用官方隔离登录窗，`.ics` 订阅仅 GET 配置的订阅地址。
- **统一入口与多平台同步**：设置页「账号与同步」以学习通与教务为核心双底座，第三方区域统一收敛 U校园与 5 个扩展平台共 6 个入口；`platform-sync.ts` 将学习通、U校园、教务与扩展平台通道汇流为统一进度与取消模型，顶栏支持一键聚合同步 / 取消。
- **隔离与只读安全边界**：`ExternalPlatformPortal` 为每个平台使用 manifest 指定的独立持久分区（`cache: false`），拒绝跨分区放行学习通 / U校园域名，按适配器 origin、路径与只读请求白名单校验（全部扩展平台仅允许 GET），阻止下载与权限申请；登录窗通过 `LoginSessionWatcher` 自动探测登录态、关闭窗口并触发首次同步。适配器遇到 401/403、登录页或风控页立即中止并保留已同步数据。
- **Token 加密**：Canvas Token 在配置入口即时使用 Electron `safeStorage` 加密为 `enc:v1:<base64>` 密文，状态保存在 `app_meta` 的 `external_connector:<id>`；`isEncryptionAvailable()` 为假时以 `CONNECTOR_ENCRYPTION_UNAVAILABLE` 拒绝保存。明文 Token 不写入 SQLite、日志、诊断、备份或渲染进程持久状态。
- **来源隔离与清理**：扩展平台数据经 `external-connectors` 领域仓储按 `source` 写入课程、任务、考试、通知与资料，支持按来源筛选；退出连接器时清理当前来源缓存与账号绑定，`.ics` 订阅不保存令牌或 Cookie。

## IPC 契约、本机 Agent Bridge 与独立 MCP / CLI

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
- unipus 支持会话查询、官方登录、手动确认、同步和退出。主进程通过 `event:unipus-login-detected` 向主窗口发送核验结果，不传递凭证。
- jwxt 支持配置、打开/关闭登录窗、会话检查、同步/取消、抓取当前页、导出与保存脱敏 DOM 骨架、信任域名管理与退出。
- external 支持扩展平台列表、配置（含 Token 加密）、隔离登录窗、会话检查、同步/取消、退出与脱敏骨架导出。
- portal 支持打开、隐藏、关闭、前进后退、刷新、安全状态与下载、上传、提交事件。
- materials：单文件下载、可见/目录批量下载（`materials:download-batch`，只读拦截）、本地文件核验、PDF 预览（`materials:fetch-pdf-preview` / `materials:read-local-pdf`）；
- backup：个人数据备份导出与非破坏合并导入（`backup:export` / `backup:import`，`studynext-backup-v1`，只读工作区在 `READ_ONLY_BLOCKED_CHANNELS` 中禁止导入）；
- app 更新保留 `app:check-update` 的发布检查结果。`app:update-state`、`app:update-check`、`app:update-download`、`app:update-cancel` 和 `app:update-install` 操作主进程状态。`event:app-update-state` 将状态推送给顶栏和设置页。
- diagnostics：零自由文本固定错误码脱敏诊断包导出（`diagnostics:export`）；
- events：导航、提醒、聚焦任务、窗口最大化、Portal 状态。

IPC 合约、preload 接口和主进程 handler 一一对应；单元测试覆盖 Zod 输入校验。

`src/shared/ipc-error.ts` 定义结构化错误协议。主进程保留 `UserFacingError.code`，并在消息前加 `[SN_ERR:<CODE>] `（末尾为空格），使错误码在 Electron IPC 和 contextBridge 只传递消息时仍可恢复。U校园手动登录确认按 `UNIPUS_BUSY` 分支，不匹配用户可见文案；渲染器展示错误前去掉 Electron 包装与错误码前缀。

### 本机 Agent Bridge

主进程在 `127.0.0.1` 的临时端口启动 HTTP 服务，并原子写入数据目录的 `agent-bridge.json`。该文件记录协议版本、进程 ID、端口、随机 Bearer 凭据、工作区 ID 与启动时间。退出、切换账号或安装更新前移除属于本次监听的文件。校验 Bearer 凭据前拒绝任何 `Origin`，并要求 `Host` 与实际绑定地址 `127.0.0.1:<port>` 精确一致（忽略大小写与首尾空白）；`Host` 缺失或不匹配返回 403 `HOST_FORBIDDEN`。JSON 请求体上限为 64 KiB，仅笔记写入路由放宽到 384 KiB。响应中的链接移除查询串与片段。

- `GET /v1/health` 查询应用版本、工作区、登录态、最近同步结果和 Agent 笔记写入开关。
- `POST /v1/refresh/sync` 同步学习通全量数据或重试单课，`POST /v1/refresh/activities` 刷新单课或未忽略课程的活动；`POST /v1/unipus/sync` 执行 U校园只读同步。
- `POST /v1/courses/:courseId/score-overview` 核验当前工作区与实时 UID 后读取学习通成绩；只读历史工作区仅返回缓存。
- `POST /v1/tasks/:taskId/refresh-detail` 刷新作业详情，可选后台补读题干。
- `POST /v1/materials/:materialId/download` 和 `POST /v1/tasks/:taskId/attachments/:attachmentIndex/download` 复用 Portal 下载队列；已核验的本机文件可离线返回，否则启动下载前必须核验实时账号。
- `POST /v1/materials/download-batch` 校验实时账号后按范围启动有限批量的下载。章节附件通过 `POST /v1/courses/:courseId/resources/:objectId/download` 和 `POST /v1/courses/:courseId/resources/download-batch` 复用队列，校验实时账号与当前课程的附件归属。
- `POST /v1/materials/:materialId/extract` 只读已核验的已下载文件，按路径、大小及修改时间复用缓存；PDF 最多提取 500 页，各格式最多提取 200 万字符。主进程先脱敏，再事务更新分页文本与 FTS5 trigram 索引；短词搜索使用 `instr`，两条路径均验证脱敏后的文本仍匹配。终态失败只记录元数据，文件变动或 `force: true` 才重试。只读工作区不写索引。
- `POST /v1/notes` 和 `PATCH /v1/notes/:noteId` 要求可写工作区且显式开启 Agent 笔记写入。Agent 只能编辑标记为 Agent 管理的笔记；应用内手动编辑移除此标记；个人备份不迁移该权限。更新可携带 `expectedRevision` 检查版本冲突。

同步、成绩刷新和作业操作遵循 IPC 共用的实时账号校验。下载只接受当前工作区已知的资料或附件标识；复用任务附件时必须匹配平台对象 ID，不仅凭附件序号。只读历史工作区可查询状态、读取已缓存成绩和复用已存在的下载。

### 独立 stdio MCP 与 CLI

`src/mcp/` 在 Node.js 22.13+ 中运行。Vite 将它与 Zod、unpdf、共享领域函数、存储查询和行映射打包成 `out/mcp/studynext-mcp.cjs`。安装版从 `resources/mcp/studynext-mcp.cjs` 运行，运行时只依赖 Node 内置模块。

- `--data-dir` 优先于 `STUDYNEXT_DATA_DIR`，其后使用平台默认目录。每次工具调用只读注册表，先选择已验证的待切换工作区，再查活动账号或只读历史工作区。无匹配工作区时按本机提醒伴侣的顺序回退。待切换账号身份冲突时返回错误。
- 每次读取新建 `DatabaseSync` 只读连接，使用 `busy_timeout=5000`、`query_only=ON` 和 `trusted_schema=OFF`，并在短读事务结束后关闭。在线读取可见已提交的 WAL 更新，已正常关闭的 WAL 缓存无需重新生成日志文件。只有 WAL 且缺少共享内存文件的异常缓存由桌面端恢复。
- 实时工具从发现文件取得临时凭据，通过回环 Bridge 交给桌面端执行，只在工作区匹配时发送刷新、下载、索引或笔记写入请求。CLI 和 MCP 共用同一个工具注册表及 Zod 入参校验，stdio 使用 JSON-RPC 2.0 换行分帧，输入帧上限 1 MiB，并发请求上限 16；输出流施加背压时等待排空再继续写入。
- 查询默认合并学习通、U校园、教务系统、扩展平台、手动和导入的数据。支持 `source` 的工具可按来源精确筛选（`chaoxing`、`unipus`、`jwxt`、`yuketang`、`canvas`、`mooc`、`zhihuishu`、`ics_subscription`、`manual`、`import`）；演示数据只在 `source: "all"` 且 `includeDemo: true` 时返回。`freshness` 包含工作区、Bridge 状态和已接入平台的同步时间、登录态与警告。未确认截止时间返回 `dueAt: null`，隐藏成绩沿用平台设置，草稿只返回数量和时间。返回前移除 URL 查询串、片段和凭据，校验本地下载路径。
- `studynext_refresh_data` 默认刷新学习通和已登录或已绑定的 U校园；教务与扩展平台的刷新由桌面端连接器管理。U校园作业详情读取本地摘要，成绩从 SQLite 缓存读取。
- `studynext_get_academic_summary` 只读取本地缓存的教务成绩、加权 GPA 与培养方案学分进度，默认拒绝；需用户在「设置 → 教务系统」显式开启 `jwxtAllowAgentAcademicRead`。

| 工具                                  | 用途                                                      |
| ------------------------------------- | --------------------------------------------------------- |
| `studynext_get_briefing`              | 今日概览：日程、优先任务与提醒摘要                        |
| `studynext_get_schedule`              | 查询本地课表                                              |
| `studynext_list_tasks`                | 筛选本地任务列表                                          |
| `studynext_get_task_detail`           | 查询单项任务、附件与题干，可请求桌面端补读                |
| `studynext_list_courses`              | 列出课程，亦可查询课程概览或资料                          |
| `studynext_get_course_scores`         | 查询成绩缓存，可请求桌面端刷新学习通成绩                  |
| `studynext_list_exams_and_notices`    | 查询考试与通知                                            |
| `studynext_search`                    | 搜索本地工作区记录                                        |
| `studynext_list_notes`                | 列出课程笔记                                              |
| `studynext_get_activities`            | 查看只读活动缓存，可请求刷新                              |
| `studynext_refresh_data`              | 查询同步状态，或触发桌面端刷新                            |
| `studynext_download_file`             | 查找已核验文件或请求下载单项资料/附件                     |
| `studynext_download_course_materials` | 请求桌面端按范围批量下载课程资料                          |
| `studynext_read_material_content`     | 分页提取已下载的 PDF、PPTX、DOCX 或文本，不做 OCR         |
| `studynext_search_material_text`      | 查询脱敏全文索引，可请求桌面端补建                        |
| `studynext_upsert_study_note`         | 经用户授权，通过桌面端创建或更新 Agent 管理的笔记         |
| `studynext_get_academic_summary`      | 经显式开启授权后读取缓存中的教务成绩、加权 GPA 与学分进度 |

`studynext_download_course_materials` 用 `sourceScope: "chapter_resources"`（或 `"all"`）纳入章节附件，可按 `objectIds` 过滤；`studynext_read_material_content` 用 `kind: "chapter_resource"` 和 `objectId` 指定章节附件。`studynext_download_file` 和 `studynext_download_course_materials` 在需要 Bridge 而桌面端离线时返回 `bridge_offline`（`isError: true`）。`studynext_upsert_study_note` 更新已有笔记时支持 `expectedRevision` 乐观锁。`studynext_get_academic_summary` 在未显式授权时返回无权限错误，不泄露成绩或学籍信息。

`studynext_read_material_content` 从 `pageStart`（从 1 开始）与 `charOffset`（页内 UTF-16 偏移，从 0 开始）继续读取；若 `hasMore` 为真，将 `nextPageStart` 和 `nextCharOffset` 作为下次的游标。`studynext_search_material_text` 的 `indexMissing` 每次最多尝试 10 个未处理文件；已记录终态的未变更文件不占用下一批配额。

`studynext_list_courses` 的 `type: "overview"` 和 `type: "materials"` 可读取课程概览和资料列表，`studynext_refresh_data` 的 `scope: "status"` 可读取平台同步状态。调用也接受 `studynext_get_today_brief`、`studynext_get_course_overview`、`studynext_list_exams`、`studynext_list_notices`、`studynext_list_materials`、`studynext_get_sync_status` 与 `get_academic_summary` 等兼容别名。全部 17 个工具共享同一 Zod 入参校验与脱敏输出管道。

## 应用内版本更新与 Windows 桌面同步

- 打包版在渲染器就绪约五秒后按 `autoCheckUpdates` 静默查询最新 GitHub Release。隔离数据目录使用手动检查。下载和安装均由用户发起。
- 主进程从 StudyNext 发布地址匿名获取文件，逐跳验证 HTTPS 下载地址和 GitHub CDN 域。SHA-256 优先使用有效 `release-manifest.json`，其次为 `SHA256SUMS.txt`、GitHub 资产摘要。缺少有效摘要时保留手动下载入口。
- `release-manifest.json` 的 `extraResources` 记录打包目录中的 `resources/mcp/studynext-mcp.cjs` 和 `resources/companion/studynext-reminder.exe` 的大小与 SHA-256；`npm run verify:release` 核验这两项，并检查提醒伴侣的 MZ 头。
- 安装包流式写入数据目录 `updates/` 下的 `.part` 文件，限制 500 MB 并推送节流进度。通过 MZ、已知大小及 SHA-256 校验后再重命名并记录验证元数据。复用缓存时按当前发布的摘要重新核验。启动时清理残留 `.part` 和已安装版本的缓存。
- 安装前重新核验文件，并由 `PortalService.canSwitchAccount()` 保护作业编辑与附件上传。主进程持久化会话、停止提醒调度并关闭数据库，再以 `/S --updated --force-run` 启动独立 NSIS 进程。NSIS 接管覆盖安装和 StudyNext 的再次启动。

Windows 本地开发副本通过 `npm run sync:desktop` 镜像 `win-unpacked` 而不运行安装器，校验 `app.asar`；个人数据目录不参与同步。[命令、目标设置与目录限制](../README.md#同步-windows-本地副本)

## 提醒调度与 Windows 系统级 DDL 提醒

打包版退出后，由 Windows Task Scheduler 优先启动 Go 伴侣（`resources/companion/studynext-reminder.exe`）；伴侣缺失时回退到 `StudyNext.exe --check-reminders`。运行依赖：

- 安装版应用（开发模式不注册 Task Scheduler 任务；`STUDYNEXT_TEST_BACKGROUND=1` 或非空白的 `STUDYNEXT_DATA_DIR` 会禁用桌面应用对计划任务的查询、注册和删除，包括安装/卸载时的提醒命令）。
- 当前 Windows 用户存在可读取的 SID。
- 任务计划程序可用且当前用户有权注册/删除任务。
- 通知权限开启、系统允许通知、用户已登录桌面会话。

设置页展示是否支持、是否已注册以及最近的失败原因。

### 进程内提醒

`src/main/notifications/scheduler.ts`：

- `ReminderScheduler` 每 30 秒 tick；普通 tick 只补发最近 2 分钟内到期的提醒（`lateWindowMs = 2 * 60_000`）。
- 启动时按设置补发最近 10 分钟内错过的提醒（`catchUpWindowMs = 10 * 60_000`），补发数量写入 `BootstrapData.reminderRuntime.startupCatchUpCount`。
- 候选条件：任务 `status === 'todo'`、未归档且提交未关闭、`dueAt` 有效且未过期、提醒规则启用；`isDueAtUnknown()` 的哨兵截止时间直接跳过。
- 去重键为 `taskId:ruleId:dueAt`（`reminderCandidateKey`）；修改 `dueAt` 必须清理旧 `notification_deliveries` 与过期 `notification_delivery_failures`；删除任务由外键级联清理提醒、投递和失败记录。
- 失败按 1/5/15 分钟退避，最多 4 次（`DELIVERY_MAX_ATTEMPTS = 4`，`DELIVERY_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000]`）；重试时间不得晚于截止时间，否则标记耗尽。
- 失败记录持久化在 `notification_delivery_failures`；成功或任务/截止时间变化后清理。
- 系统不支持 `Notification` 时仍广播应用内 `event:reminder`，并通过 `reminderRuntime.systemNotificationsSupported` 暴露能力状态。

### 系统任务与无头检查

`src/main/notifications/system-reminder.ts` 的 `SystemReminderService`：

- 仅在 `platform === 'win32' && packaged === true` 时启用；开发模式 `supported=false`。
- 任务名：`StudyNext-DDL-${sanitize(hostname)}-${sha256(SID).slice(0,12)}`（`buildSystemReminderTaskName`）。旧版任务名 `StudyNext-DDL-${DOMAIN}-${user}` 仅用于迁移清理。
- 任务动作：`New-ScheduledTaskAction` 指向 Go 伴侣或安装版 `StudyNext.exe`，带 `--check-reminders`；Go 伴侣另接收数据目录、任务名称、应用 ID 与可选图标路径。
- 触发器：`New-ScheduledTaskTrigger -Once -At <runAt>`；每次只保留一个一次性任务，随“下一条提醒/重试时间”移动，而不是固定每 15 分钟轮询。
- 设置：`-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10)`。
- 主体：`New-ScheduledTaskPrincipal -UserId <当前用户 SID> -LogonType Interactive -RunLevel Limited`；不需要管理员权限，不启用 `WakeToRun`。
- 注册脚本使用 `Register-ScheduledTask -Force`，注册后回读 `Get-ScheduledTask` / `Get-ScheduledTaskInfo` 校验任务存在、可执行路径、参数、SID、下次运行时间与上次返回码。
- 注册时间取 `max(nextReminderMs + 2000, now + 2000)`，避免刚写入就过期。
- 任务所有权校验：执行路径匹配当前安装的应用或伴侣，参数包含 `--check-reminders`；当前用户身份优先按 SID 匹配，迁移时也识别旧任务的账户主体。检查到不属于本应用或当前账号的任务时拒绝覆盖或删除；注册后另核对引擎的完整命令。
- 状态保存在数据目录 `notification-system.json`（`StoredSystemReminderState`）：taskName、executablePath、scheduledFor、registered、nextRunAt、lastCheckAt、lastDeliveryAt、lastDeliveryError、lastScheduleError；写入采用临时文件 + rename。
- `initialize()` 清理旧版任务并刷新状态；`syncNextTrigger()` 在启用提醒且有下一条提醒时注册/移动任务，无下一条时删除任务；`repair()` 删除自有任务后重新注册。

`src/main/notifications/headless.ts` 的 `runHeadlessReminderCheck()`：

- 供 `StudyNext.exe --check-reminders` 调用，不创建窗口/Renderer/Portal。只读解析工作区注册表，不消费账号切换请求；仅打开已有数据库，用于更新提醒投递状态。
- 无头窗口：`HEADLESS_CATCH_UP_MS = 30 * 60_000`、`HEADLESS_LATE_WINDOW_MS = 30 * 60_000`。
- Electron 与 Go 处理普通候选、持久化重试和到期租约。领取时在 SQLite 写事务内复核任务、规则和退避；其他进程持有的 60 秒租约未到期时不重复发送。租约到期后，只要任务仍符合条件且未到截止时间，下次检查可恢复投递，即使已过普通补发窗口。
- Electron 等待系统通知的 `show` 或 `failed` 事件，最长 4 秒；应用内广播失败不触发系统通知重试。确认成功或记录失败都校验租约令牌；失败退避与释放租约在同一事务写入。系统已接收通知、但进程在数据库确认前退出时，恢复后仍可能再显示一次。
- 返回 `checkedAt/candidates/delivered/failed/retriesScheduled/retriesExhausted/errors/nextReminderAt`，主进程据此移动下一次任务。

### 设置与运行状态

设置页“DDL 提醒”分区显示：

- 提醒总开关、启动补发开关、每条任务的提醒规则（3 天/1 天/3 小时/1 小时，最小 5 分钟）。
- 系统级提醒状态：是否支持、任务名、是否已注册、下次运行时间、上次检查/投递时间、最近错误、是否需要重新注册。
- “重新注册系统提醒”按钮；注册失败时显示原因，不显示成功。

`SystemReminderStatus` 字段：`supported`、`taskName`、`registered`、`executablePath`、`nextRunAt`、`lastCheckAt`、`lastDeliveryAt`、`lastDeliveryError`、`lastScheduleError`、`lastError`、`needsReregister`。

### 失败处理

| 场景                 | 行为                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------- |
| 任务未注册           | 设置页显示“系统级提醒未启用”，不显示成功                                              |
| 无法读取用户 SID     | 阻止注册并记录“无法读取当前 Windows 用户 SID，已阻止注册系统级提醒”                   |
| 任务名被其他程序占用 | 拒绝覆盖，报错并停止                                                                  |
| 安装路径变化         | 下次 `refreshStatus()` 标记 `needsReregister`，设置页提示重新注册                     |
| 触发时应用文件缺失   | 任务失败，记录 `lastTaskResult`；下次启动提示重新注册                                 |
| 数据库被锁定         | 无头检查短暂失败并记录错误；不重复弹窗                                                |
| 通知权限关闭         | 显示权限提示，不假装已发送                                                            |
| 任务重复执行         | `notification_deliveries` 唯一约束 + claim 去重；同一任务/规则/截止组合正常只投递一次 |
| 休眠错过             | `StartWhenAvailable` 补跑；无头检查窗口 30 分钟，应用启动补发另受自身时间窗口限制     |
| 用户修改 DDL         | 重新计算下一条提醒；旧 `notification_deliveries` / 失败记录清理，旧计划不保留         |

隔离运行默认只发送应用内提醒事件；需测试系统通知时显式设置 `STUDYNEXT_TEST_ALLOW_OS_NOTIFICATIONS=1`。点击通知通过 `studynext://task/<id>` 打开任务，支持冷启动、单实例转发与 Renderer 就绪握手。NSIS 通过 `--install-reminders` / `--uninstall-reminders` 管理当前用户任务，不删除个人数据。见 [Windows 手工验收](TESTING.md#windows-安装更新与系统提醒)。

## UI 架构概览

- 顶层导航为 Studio 三标签：`今天`、`课程`、`作业`；标题栏同时提供全局搜索、缩放、通知、账号、设置与窗口控制。
- 路由映射：`dashboard`/`calendar` → Dashboard/Calendar；`courses`/`study`/`materials` → CourseWorkspace；`tasks`/`records`/`exams` → Tasks；`notices` → Notices；`settings` → Settings。
- 当前跨页状态集中在 `src/renderer/src/App.tsx`，并拆出 `hooks/useAppNavigation.ts`、`hooks/useExternalConnectors.ts`、`hooks/useUnipus.ts`、`pages/dashboard/` 与 `shared/command-search/` 等子模块；页面通过 props 传递，返回栈保留课程、子标签与内容滚动位置。
- 渲染器由 `WorkspaceCapabilities` 统一下传写权限；主进程 IPC 仍是授权边界。Portal 打开与资料异步完成以当前请求归属为准，过期结果不得改变可见页面。
- 组件：`CommandPalette`（Ctrl+K）、`TaskDetail`、`TaskEditor`、`DownloadQueue`、`LoginDialog`、`Modal`、`ToastStack`、`PdfPreviewModal`、`QuickStartGuide`（无框悬浮 5 幕实景交互剧场）、`TodayRhythmCard`（近 7 天学习节拍）、`CourseGallery`（全宽课程画廊）、`CourseOverviewBento`（课程总览）、`Notices`（双栏精读通知中心）、`FeedbackModal`（问题反馈与提 Issue）、`ThirdPartyConnectorsSection` / `ExternalConnectorsList`（统一 6 平台入口）与 `JwxtConnectorCard`（教务连接器、成绩遮罩与脱敏骨架导出）。
- **CSS 两层零翻转架构**：全仓样式只能经 `src/renderer/src/ui/layers.css` 的 `@layer legacy, redesigned;` 引入，组件禁止裸 import `.css`。16 张存量样式表保持在 `legacy` 层以维持原有裁决顺序；重构后的 `tasks-v2.css`、`notices-v2.css`、`quick-start-v2.css`、`feedback-v2.css`、`settings-v2.css` 进入 `redesigned` 层，禁止使用 `html[data-theme]` 或 `.app-shell.studio-shell` 抢权重，主题选择器应显式写 `html[data-theme='dark']` / `html[data-theme='light']`。
- **架构守卫**：`scripts/check-architecture.cjs` 与 `npm run check:arch` 机械化校验新增 TS/TSX ≤800 行、CSS ≤1050 行、存量超限文件棘轮只减不增、禁止裸 CSS import、`layers.css` 必须声明 `@layer legacy, redesigned;` 且每条 `@import` 显式带层。
- 设计 token 与 Studio 基础样式位于 `src/renderer/src/ui/tokens.css`（含 `--ds-*`、legacy 别名桥与 `--craft-*` 调色板）和 `src/renderer/src/ui/studio.css`；页面样式按模块拆分，如 `src/renderer/src/ui/course-studio.css`、`src/renderer/src/ui/pages.css` 和 `src/renderer/src/ui/morning-opal.css`。支持浅色 / 深色（Morning / Midnight Opal）、75%–135% 界面缩放与 `prefers-reduced-motion`。
- 课表提供周课表、日视图与月视图；设置每周起始日不改变教学周次；按课程关联排课与截止事项。作业筛选在本次运行中按工作区保留；到期时间线只显示未来 24 小时的待交任务。宽窗口的命令面板从已加载数据预览作业、成绩、批语、排课和笔记。
