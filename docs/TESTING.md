# StudyNext 测试指南

> 本文取代原 `TEST_REPORT.md` 的逐 checkpoint 日志。测试结果是带日期的快照，不是永久承诺；当前状态见 [STATUS.md](STATUS.md)。

## 1. 测试分层

| 层        | 工具                          | 范围                                                         | 运行方式                                                                        |
| --------- | ----------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| 单元/集成 | Vitest                        | 纯函数、SQLite、调度、导入、解析、安全校验、IPC 校验         | `npm test`                                                                      |
| 端到端    | Playwright + Electron         | 真实启动应用、CRUD、持久化、导航、截图、部分 Portal/下载流程 | `npm run test:e2e`                                                              |
| 手动验收  | 真实 Windows + 真实学习通账号 | 安装/升级/卸载、通知、Task Scheduler、真实页面解析、作业提交 | 见 [STATUS.md](STATUS.md) 与 [CHAOXING_INTEGRATION.md](CHAOXING_INTEGRATION.md) |

单元测试不能替代真实账号/真实 Windows 验收；“代码完成 + 单测通过”不等于平台真实可用。

## 2. 命令

```powershell
npm install
npm run lint
npm run typecheck
npm test
npm run test:e2e
npm run build
npm run build:mcp
npm run build:win
npm run verify:release
npm run format:check
npm run clean:tmp
```

环境注意事项：

- 本项目环境可能设置 `ELECTRON_RUN_AS_NODE=1`，启动 GUI/E2E 前必须清除。
- 静默后台 E2E：设置 `STUDYNEXT_TEST_BACKGROUND=1`。Playwright 启动的 Electron 窗口会跳过任务栏、不抢焦点，并以 0 不透明度显示，因此在保持“完全不可见”的同时让 Chromium 正常推进渲染帧（否则 Windows 隐藏窗口不产生合成帧，`requestAnimationFrame`/平滑滚动会停滞，动画类断言假失败）。
- CI 的 `Verify (Windows, Node 22)` job 在构建后以 `STUDYNEXT_TEST_BACKGROUND=1` 运行 E2E 冒烟子集（`app.spec.ts`、`overdue-archive.spec.ts`、`checkpoint4b-fix.spec.ts`、`ux-improvements.spec.ts`）。
- Playwright 必须传 `--no-sandbox --disable-gpu --user-data-dir=<工作区内可写目录>`，并设置 `STUDYNEXT_DATA_DIR` 到同一目录，避免系统临时目录的 Chromium 锁权限问题。
- 截图类 E2E 应等待 `page-in` 动画（≥300ms）结束后再拍，否则会出现过渡帧。
- 测试数据使用临时工作区，不触碰真实 `%APPDATA%\StudyNext` / `%LOCALAPPDATA%\StudyNext`。
- 验证 Web 登录与退出流程时，先构建再运行 `npx playwright test tests/e2e/account-workspace.spec.ts tests/e2e/account-restart.spec.ts tests/e2e/chaoxing-ui.spec.ts`。

## 3. 单元测试范围（`tests/unit/`）

Vitest 配置位于 `vitest.config.mts`。覆盖的主要模块：

- 领域与任务：`domain`、`task-state`、`task-workflow`、`task-activation`、`task-protection`、`dashboard-tasks`、`dashboard-empty`、`today-schedule`、`week-timetable`、`semesters`、`schedule-rules`、`ics-export`、`diagnostics`。
- 课程与学习：`course-context`、`course-workflow`、`study-progress`、`study-search`、`markdown`、`notes`、`materials`、`materials-folder`、`materials-objectid`、`batch-download`、`material-local-files`、`material-download-source`、`attachment-download`、`download-state`、`download-error`、`download-recovery`、`pdf-preview`（`isAllowedPdfPreviewUrl` 白名单与 `hasPdfMagicHeader` 魔数校验）。
- 本地数据与发布：`personal-backup` 覆盖 `studynext-backup-v1` 合并和旧备份的自动检查默认值。`update-check` 覆盖版本比较、发布资产解析、逐跳 URL 白名单和 SHA-256 来源优先级。`app-updater` 使用临时目录及模拟下载和安装进程验证进度、取消、损坏文件拒绝、缓存复用、安装前复验与启动清理。
- 同步与快照：`sync`、`sync-service`、`sync-status`、`sync-feedback`、`sync-lifecycle`、`d005-sync-regression`、`d006-sync-operation`、`d006-transaction`、`d006-portal-guard`、`snapshot`、`import`。
- 学习通：`chaoxing`、`chaoxing-sync-perf`、`chaoxing-service-perf`、`chaoxing-cookie-api`、`chaoxing-stat2-score`、`chaoxing-activities`、`chaoxing-activity-client`、`chaoxing-activity-repository`、`chaoxing-activity-service`、`chaoxing-identity`、`chaoxing-transport-abort`、`homework-submission`、`portal-guards`、`portal-navigation`、`session-cookies`、`security`。
- U校园 AI 版 5.0。`unipus-*.test.ts` 覆盖登录页白名单、登录检测去重、不匹配账号的数据保护、HTTPS 与官方刷新凭证会话恢复、SSO/安全验证中断、有界隐藏窗口清理、会话取消、来源隔离、凭据脱敏、Portal 权限、IPC 校验和文本暂存。会话回归覆盖正常跨子域 SSO 换票、停留登录页或遇到安全验证、内嵌页重新登录、刷新凭证轮换与恢复顺序。教材路由回归覆盖 5.0 拒绝旧版入口、旧版教材回退，以及未收到目录时立即更新 SQLite 章节和小节链接且保留学习点与进度。`unipus-portal.spec.ts` 使用模拟官方页面和接口验证直达 SSO、自动登录与首次同步、教材弹窗接管与被动读取、持久分区重启恢复（有效 Cookie 和 Cookie 缺失时的官方页面续期）及会话清理。
- 提醒：`scheduler`、`notification-retry`、`stale-delivery-retry`、`headless-reminders`、`system-reminder`。
- 存储与工作区：`storage`、`storage-migration-v05`、`workspaces`、`user-data`。`score-overviews-store` 和 `homework-prompt-summary` 覆盖迁移、只读历史库及不完整刷新保留缓存。
- 本机 Agent Bridge。`agent-bridge` 使用回环 HTTP 验证鉴权、生命周期、请求限制、U校园同步、成绩缓存、作业详情不触发计时、凭据脱敏和下载事件。`legacy-readonly.spec.ts` 验证真实 Electron 主进程的只读工作区健康查询。
- Agent 审计回归覆盖 PDF 页数和跨格式字符数上限、PPTX 关系顺序、下载实时校验、备份权限隔离、脱敏索引与终态缓存、页内 `charOffset` 续读、笔记局部更新及渲染刷新重试。
- 独立 MCP / CLI。`mcp-workspace-reader` 覆盖工作区选择、旧库缺表缺列、WAL 更新、双平台会话状态和读取前后文件一致性。`mcp-tools` 使用真实 SQLite 和基于模拟平台服务的回环 Bridge 验证跨平台查询、来源筛选、同步、下载、文本索引、Agent 笔记权限及离线降级。`mcp-stdio` 覆盖 JSON-RPC 握手、通知与取消、工具列表、调用和错误分帧。
- UI/其他：`settings-scroll-spy`、`command-search`、`release-integrity`、`icon-assets`、`upload-events`、`ipc-sync-run`、`ipc-web-login`。
- v0.7.1 新增回归：`chapter-resource-preview.test.ts`（预览回退、请求合并与过时结果抑制）、`course-notebook-drafts.test.ts`（失败草稿、修订号与导出合并）、`external-link.test.ts`（外链打开失败反馈）、`portal-service.test.ts`（下载接管、文件所有权、并发与上传跟踪）、`unipus-course-routes.test.ts`（双壳校验与教材入口回退）。

新增领域函数必须配单测；修复提醒/导入/安全/快照/同步逻辑必须加回归测试；新增 IPC 必须覆盖输入校验。

- 2026-12-11 提醒回归：Vitest 和 Go 覆盖投递租约恢复及并发去重；Vitest 同时覆盖领取前任务变更、失败事务回滚、异步通知失败和应用内事件隔离。

## 4. 端到端测试范围（`tests/e2e/`）

现有主要规格：

- `app.spec.ts` 覆盖应用启动、窗口导航及更新检查贯通。使用 GitHub Release 夹具验证顶栏与设置状态联动、关闭提示、自动检查偏好和开发模式的手动下载入口。
- `navigation.spec.ts`、`responsive.spec.ts`、`views.spec.ts`：三顶层标签、各页面渲染、响应式与截图。
- `command-palette.spec.ts`：Ctrl+K 命令面板搜索与跳转。
- `features.spec.ts`：任务/课程等基础功能。
- `course-workflow.spec.ts`、`study-notes.spec.ts`、`task-workflow.spec.ts`、`materials-workflow.spec.ts`：课程空间、课程学习笔记与复习闭环、作业工作流、资料下载。
- `today-schedule.spec.ts`：今日页、日程、视图切换。
- `portal.spec.ts` 与 `chaoxing-ui.spec.ts` 覆盖 Portal 隔离、官方登录入口和设置页会话操作。
- `account-workspace.spec.ts` 使用官方页夹具覆盖账号间的 Cookie 持久化、清理与 SQLite 任务隔离，也验证作业页跳转登录时保留当前账号工作区。`account-restart.spec.ts` 验证退出触发真实进程重启，`legacy-readonly.spec.ts` 验证只读历史库。
- `task-activation.spec.ts`：`studynext://task/<id>` 深链激活。
- `download-init-failure.spec.ts`、`checkpoint4d-download-fix.spec.ts`：下载失败与修复。
- `checkpoint4a/4b/4c/4d/4e-*`：历史 checkpoint 回归（保留作回归覆盖，不新增同类过程报告）。
- `v05-enhancements.spec.ts`：v0.5 迭代回归（课程工作台第 6 个“课堂活动”只读页、考试/通知页渲染、课表 `.ics` 导出入口、Windows 系统通知设置入口、`Ctrl+K` 活动/快捷命令、设置页脱敏诊断导出与课表调休规则增删；2026-12-03 新增设置页“数据与关于”备份/更新区块渲染、preload 新 API 暴露与非白名单 PDF URL 主进程拒绝）。
- `overdue-archive.spec.ts`：已截止逾期平台作业手动归档（不伪造 `status='done'`）、刷新持久化与从「已截止归档」恢复行为。
- `homework-submission.spec.ts`、`ux-improvements.spec.ts`：作业草稿一键暂存工作台、Portal 同作业锚点安全校验、`TaskDetail` 精简交互与关键 UX 回归（含 5 步动画《快速开始》与预加载）。
- `modal-focus.spec.ts`：模态框焦点管理。

E2E 使用 `demo` 数据或临时数据库，结束后由 `tests/e2e/global-teardown.ts` 自动清理 `.tmp-*`；涉及真实学习通账号的流程必须手动执行并记录在 [STATUS.md](STATUS.md)。

## 5. 带日期的基线

### 2026-12-11（v0.7.1 最终发布候选验证）

- 格式检查、ESLint（0 错误 / 0 告警）、类型检查、普通构建和 `node scripts/verify-release-tag.cjs v0.7.1` 均通过。
- Vitest（`npm test`，默认并发）：**107 个文件，1,666/1,666 通过**，无 Vite 配置警告。
- Go 伴侣：`go test -count=1 ./...` 的 5 个含测试包全部通过，`go vet ./...` 通过。
- 后台 Electron E2E：全量 **135/135** 通过，0 失败、0 跳过、0 flaky。
- `npm run build:win` 通过，生成 `StudyNext-Setup-0.7.1.exe`（129,126,028 字节）；`npm run verify:release` **12/12** 项通过，包括安装包与 blockmap 的大小、SHA-256 和全部 6,230 个分块。
- 发行说明干跑通过：`StudyNext-Setup-0.7.1.exe` 下载链接和完整变更记录链接正确，包含恰好 5 条亮点及与实际安装包一致的 SHA-256；输出为 UTF-8 无 BOM。

### 2026-12-10（v0.7.1 本地发布验证）

- `node scripts/verify-release-tag.cjs v0.7.1`、格式、ESLint（0 错误 / 0 告警）、类型检查均通过。
- 清除 `ELECTRON_RUN_AS_NODE` 后，`npm run build:win` 与 `npm run verify:release` 通过。发行说明干跑核对了 `StudyNext-Setup-0.7.1.exe` 下载链接、3 条亮点、SHA-256 与 UTF-8 无 BOM，随后删除临时文件。
- 从临时目录运行已核对哈希的安装包，使用 `/S /currentuser /D=…` 静默覆盖 0.6.0，退出码为 0。已安装的 `StudyNext.exe` 更新为 0.7.1，`resources/app.asar` 的 SHA-256 与解包产物一致，桌面快捷方式目标不变。安装退出 3 秒后未发现 StudyNext 进程；桌面手动启动与功能验收待完成。

### 2026-12-10（课程预览与 U校园教材入口）

- U校园教材路由审计补修：格式、ESLint、类型检查及 Electron / MCP 构建通过；单测 104 个文件、1,466 项通过；后台 `portal.spec.ts` / `unipus-portal.spec.ts` 共 6 项通过。

- 格式、ESLint（0 错误 / 0 告警）、类型检查、Electron 与 MCP 构建通过；单测 104 个文件、1,460 项通过。
- 后台 Electron E2E 全量 135 项通过，其中夹具验证学习通预览子框架重定向和未授权跳转拦截，以及 U校园旧链接回退、5.0 教材入口采集和小节直达。真实账号验证未完成：隔离克隆中的开发版 Electron 在打开课程前退出。

### 2026-12-10（v0.7.0 发布门禁）

- `RELEASE_TAG=v0.7.0 node scripts/verify-release-tag.cjs`：退出码 0。发行说明生成器以临时清单运行，退出码 0；严格验证 UTF-8 无 BOM、安装包名 `StudyNext-Setup-0.7.0.exe`、下载链接、4 条亮点与 SHA-256，随后删除临时清单及输出。
- `go test -v ./...`（`companion/reminder-go/`）：5 个含测试的包通过，16 个顶层测试及 15 个子测试通过，另有 3 个包无测试。`npm run build:companion`：退出码 0，生成 7,648,256 字节的 Windows x64 伴侣。
- `npm run format:check`、`npm run lint`（0 错误 / 0 告警）、`npm run typecheck`、`npm run build`：均通过。`npm test -- --maxWorkers=2`：102 个文件、1,404 项全部通过（43.63 秒）。
- `node out/mcp/studynext-mcp.cjs --list-tools`：退出码 0，返回 16 个不同的工具。
- 清除 `ELECTRON_RUN_AS_NODE` 并设置 `STUDYNEXT_TEST_BACKGROUND=1` 后运行 `npx playwright test`：134/134 通过（2.6 分钟，退出码 0）。
- 本轮未生成或校验真实 NSIS 安装包，未使用真实平台账号，也未创建标签或发布。

### 2026-12-10（本地 Agent 资料文本与笔记）

- 格式、ESLint、类型检查、单测 1,390 项（101 个文件）、Electron 端到端 134 项、Electron 与独立 MCP 构建通过。
- 独立 MCP CLI 列出 16 个工具（退出码 0）；在无 `node_modules` 的临时目录验证 PDF 文本提取。
- 覆盖文档大小与 ZIP 解压限制、材料索引事务与级联清理、旧库只读降级，以及 Bridge 笔记写入授权与手动编辑保护。

### 2026-12-10（审计加固）

- Go 伴侣测试和构建、格式、lint、类型检查、桌面/MCP 构建及 CLI 工具列表冒烟通过。Vitest 99 个文件、1,373 项全部通过（默认与 `--maxWorkers=2`）。清除 `ELECTRON_RUN_AS_NODE` 后，以 `STUDYNEXT_TEST_BACKGROUND=1` 运行全部 Electron E2E：134/134 通过。
- 回归覆盖 Windows 联接点、未归属旧库只读、成绩实时账号校验、附件对象匹配、本地 PDF 读取上限、隔离下载与提醒、MCP 帧与流控、发布标签和 IPC 错误码。未打包、发布或使用真实账号验证。

### 2026-12-09（隔离运行与工作区路径搬迁）

- `go test -v ./...`、`npm run build:companion`、格式检查、lint、类型检查及桌面和 MCP 构建通过。Vitest 97 个文件 1,352 项通过，Electron E2E 134 项通过。
- 回归覆盖后台标记与数据目录覆盖的组合、旧绝对路径在副本内重新定位，以及拒绝相对路径越界。未运行真实 Windows 安装/卸载验收。

### 2026-12-09（工程加固与 CI 冒烟）

- `npm run format:check`、`npm run lint`、`npm run typecheck` 和 `npm run build` 通过；`npm test`：95 个测试文件、1296 项通过，包含 IPC 错误码、Agent Bridge `Host` 和打包 fuse 配置回归。
- `node out/mcp/studynext-mcp.cjs --list-tools`：退出码 0，列出 12 个工具；已加入构建后 CI 冒烟。
- 清除 `ELECTRON_RUN_AS_NODE` 后，以 `STUDYNEXT_TEST_BACKGROUND=1` 运行 `app`、`unipus-portal`、`account-workspace`、`legacy-readonly` 四个 Playwright 文件：8/8 通过。后三个文件已加入原有 CI 冒烟集；本次未运行打包版验证。

### 2026-12-09（U校园内嵌教材）

- 类型检查、ESLint（零告警）、Prettier、桌面及 MCP 构建通过；94 个单测文件共 1,273 项通过，Electron E2E 134 项通过。
- 教材夹具验证仅有学习策略的单元可展开提示，点击提示打开课程页后，课程界面自动显示被动采集的小节、完成图标和直达按钮。另覆盖子框架目录响应、空白弹窗跳转留在内嵌视图且不残留窗口，以及外站跳转拦截。
- 单测覆盖观察范围、大小限制、账号隔离，以及后续 HTTP 同步缺少明细时保留教材数据。未使用真实账号。

### 2026-12-09（U校园官方刷新凭证）

- 类型、ESLint（零警告）、Prettier 和桌面/MCP 构建通过。94 个文件中的 1,247 项单测与 133 项 Electron E2E 全部通过。
- 使用模拟官方 SSO 验证 JWT 续期、刷新凭证轮换、Cookie 缺失后的重启恢复，以及遇到登录跳转或安全验证时停止。未使用真实账号。

### 2026-12-09（U校园直达 SSO 与自动确认）

- 类型、ESLint（零警告）、Prettier、桌面与 MCP 构建通过。单测 1,205 项、Electron E2E 133 项全部通过。
- U校园端到端用模拟官方页面验证直达 SSO、延迟写入会话后的自动检测、首次同步和重启恢复；未使用真实账号。

### 2026-12-09（U校园手动同步与会话恢复）

- `npm run typecheck`、`npm run lint`（0 警告）、`npm run format:check` 和 `npm run build:mcp` 通过。`npm test` 通过 94 个文件中的 1,196 项用例。
- `npm run test:e2e` 完成桌面构建并通过 133 项用例。U校园的模拟平台测试覆盖默认关闭自动同步、使用 JWT `sub` 字段跨重启恢复会话及退出清理。单测覆盖已绑定账号缺少凭证或凭证过期时的会话状态，以及自动同步门控。

### 2026-12-08（U校园教材进度与成绩预载）

- `npm run typecheck`、`npm run lint`（0 警告）、`npm run format:check` 和 `npm run build:mcp` 通过。`npm test` 通过 94 个文件中的 1,186 项用例。
- `npm run test:e2e` 完成桌面构建并通过 133 项用例。U校园模拟会话覆盖重启后的课程进度、教师名称、章节入口和本地成绩显示。单测覆盖真实小节解析、教材服务鉴权失败与超时降级、历史占位数据清理。

### 2026-12-08（U校园会话恢复与双平台 Agent）

- `npm run typecheck`、`npm run lint`（0 警告）、`npm run format:check`、`npm run build` 和 `npm run build:mcp` 通过。`npm test` 通过 93 个文件中的 1,156 项用例。
- `npm run test:e2e` 通过 132 项，覆盖持久分区在重启后的 Cookie 恢复、HTTPS 验证及退出清理。平台交互使用模拟服务。
- 从空数据目录测试独立 MCP 构建。工具清单返回 12 项，stdio 可返回两平台状态，查询后目录为空。运行时仅加载 Node 内置模块。

### 2026-12-08（U校园 AI 版 5.0 后端）

- `npm run typecheck`、`npm run lint`（0 警告）、`npm run format:check` 和 `npm run build` 通过。`npm test` 通过 93 个文件中的 1,137 项用例。
- Playwright Electron 全量通过 132 项。新增夹具覆盖 U校园官方窗口登录、HTTPS 同步、浏览分区隔离及退出清理。真实 U校园账号尚待联调。

### 2026-12-07（只读 MCP / CLI）

- `npm run typecheck`、`npm run lint`（0 警告）、`npm run build` 和 `npm run format:check` 均通过。`npm test` 通过 86 个文件中的 1,075 项用例，包含 27 项新增 MCP 用例。
- `npm run test:e2e -- tests/e2e/legacy-readonly.spec.ts tests/e2e/account-restart.spec.ts` 通过 2 项，验证历史库与账号退出后重启。
- 从其他工作目录执行 `node <bundle> --list-tools` 返回 12 项。空数据目录的一次查询返回 `freshness.dbExists: false`，目录查询后仍为空。stdio 握手与工具调用返回独立的 JSON-RPC 行。
- Windows 解包构建验证 `resources/mcp/studynext-mcp.cjs` 与独立 Bundle 内容一致，并可从其他目录运行。该验证覆盖解包产物。

### 2026-12-05（应用内更新与作业重新登录）

- `npm run typecheck`、`npm run lint`（0 警告）、`npm run format:check` 和 `npm run build` 均通过。
- `npm test` 通过 79 个文件中的 1,005 项用例。下载、校验、缓存和重启前的保护使用模拟网络与安装进程验证。
- `STUDYNEXT_TEST_BACKGROUND=1 npx playwright test tests/e2e/app.spec.ts tests/e2e/account-workspace.spec.ts tests/e2e/chaoxing-ui.spec.ts` 通过全部 7 项，包括更新状态联动与作业页会话过期时的重新登录。
- `STUDYNEXT_TEST_BACKGROUND=1 npm run test:e2e` 通过全部 131 项，包含设置末节在有更新区块时的滚动定位回归。

### 2026-12-05（个人工作台登录与退出）

- `npm run typecheck`、`npm run lint`（0 警告）、`npm run format:check`、`npm run build` 均通过。
- `npm test` 通过 78 个文件中的 970 项用例，覆盖实时 UID 校验、旧 UUID 兼容、作业暂存阻止退出及会话清理失败重试。
- 静默后台 Electron E2E 全量通过 129 项。最终登录入口更新后，`account-workspace.spec.ts`、`account-restart.spec.ts` 和 `chaoxing-ui.spec.ts` 的 5 项用例复测通过。登录采用本地页面夹具，Cookie 清理、退出重启与任务隔离使用真实 Electron 进程验证。

### 2026-12-05（图标统一、无密码 Web 登录与会话持久化、新任务附件即时获取及真号冷启动复测）

- `npm run format:check`：通过（全仓 Prettier 3.8.1）。
- `npm run lint`：通过（`eslint src tests --max-warnings=0`，0 errors / 0 warnings）。
- `npm run typecheck`：通过（主进程 + 渲染进程）。
- `npm test`：79 文件 / 970 项通过（Vitest 5.1.0，9.66s；新增 `icon-assets.test.ts` 6 项、`ipc-web-login.test.ts`、`session-cookies.test.ts` 及作业附件解析/优先级/单任务刷新单测）。
- `npm run test:e2e`：全部 **130/130** 一次通过（36 个 spec，Playwright Electron，2.2m，`STUDYNEXT_TEST_BACKGROUND=1` 静默后台模式；`account-workspace.spec.ts` 新增官方 Web 登录保留会话并重启加载独立工作区 E2E）。
- `npm run build`：通过；`main 939.72 kB`、`preload 15.59 kB`、`renderer 1,818.88 kB`、`CSS 319.39 kB`。
- **真实学生账号空白冷启动复测（2026-12-05，未触碰原始 `%LOCALAPPDATA%\StudyNext`、未在设置保存密码）**：空白冷启动 → 官方 Web 登录 → 自动绑定 UID 并重启切入独立工作区 → 自动核验并完成首轮全量同步（14 课 / 21 作业 / 18 章节 / 20 通知 / 230 资料，0 错误 0 警告）→ 新发布作业附件在 `TaskDetail` 下载成功（103,495 字节）→ 二次冷重开保持登录态与全部本地数据。
- 仍未覆盖：开放期真实作业最终点击提交回读、风控页人工恢复、正常中完整性环境下的完整 NSIS 安装包签名/安装/覆盖升级/卸载与 Task Scheduler 定时触发。

### 2026-12-03（v0.5.0 新功能收口 + 架构拆分/CI 卫生 + Windows NSIS 打包签收）

- `npm run format:check`：通过（全仓 Prettier 3.8.1）。
- `npm run lint`：通过（`eslint src tests --max-warnings=0`，0 errors / 0 warnings）。
- `npm run typecheck`：通过（主进程 + 渲染进程）。
- `npm test`：76 文件 / 920 项通过（Vitest 5.1.0，15.32s；新增 `pdf-preview.test.ts` 5 项、`personal-backup.test.ts` 3 项、`update-check.test.ts` 4 项）。
- `npm run test:e2e`：全部 **129/129** 一次通过（36 个 spec，Playwright Electron，2.1m，`STUDYNEXT_TEST_BACKGROUND=1` 静默后台模式）；`v05-enhancements.spec.ts` 7 项、`checkpoint4e-c1-supplement.spec.ts` 9 项（含尺寸/缩放/scroll-spy 动画类断言）、`today-schedule.spec.ts` 9 项。
- `npm run build`：通过；`main 923.58 kB`、`preload 15.32 kB`、`renderer 1,813.87 kB`、`CSS 319.39 kB`。
- `npm run build:win`、`npm run verify:release`、`node scripts/verify-packaged.cjs`：**全部通过**（`StudyNext-Setup-0.5.0.exe` `125,487,784` 字节 / `SHA256: AE63DAC25DCE70878EA3657816A9904A2A43646D911684717F789A6FC6113443`；`blockmap` `133,434` 字节 / `SHA256: E0FF09D6A984CA2D7CB067FF5947AC98544F6379B443084D34A6DE1CFBB1383D`，6,048 块校验通过；`release-manifest.json` 12/12 项全绿；打包版冷启动返回 `{"title":"快速开始 · StudyNext","version":"0.5.0","packaged":true}`）。
- 本轮修复的两个测试基础设施根因：
  1. **隐藏窗口无渲染帧**：Windows 上从未显示的隐藏窗口 500ms 仅推进 1 帧，平滑滚动与 `requestAnimationFrame` 停滞；后台测试模式改为 0 不透明度 + 鼠标穿透（`setIgnoreMouseEvents(true)`）+ `showInactive()` 后恢复 160 帧/500ms，`checkpoint4e-c1-supplement.spec.ts` 由 3 项失败转为 9/9 通过。
  2. **夹具学期开学日平票**：`today-schedule.spec.ts` 中同一学期标签下混入两个开学日，`getSemesterWindow` 的多数派启发式在平票时选到较晚日期，周次少 1；夹具统一非未来学期课程的开学日，断言未放宽。
- 仍未覆盖：开放期真实作业最终点击提交回读、会话过期/风控恢复、真实双击安装/升级/卸载与 Task Scheduler 定时触发。

### 2026-12-02（真号两轮全页面只读验收、作业提交工作台与今天页/任务详情 UX 定稿）

- `npm run format:check`：通过（全仓 Prettier 3.8.1）。
- `npm run lint`：通过（ESLint 9 flat config，0 errors）。
- `npm run typecheck`：通过（主进程 + 渲染进程）。
- `npm test`：72 文件 / 899 项通过（Vitest 5.1.0，15.37s；含 `homework-submission.test.ts` 41 项，覆盖 `/work/task` → `/work/dowork`/`/work/view` 同作业兼容重定向与防跨作业漂移校验）。
- `npm run test:e2e`：全部 125/125 一次通过（Playwright Electron，2.0m）。
- `npm run build`：通过；`main 878.21 kB`、`preload 14.54 kB`、`renderer 1,721.54 kB`、`CSS 281.48 kB`。
- `npm run build:win`、`npm run verify:release`、`node scripts/verify-packaged.cjs`：**全部通过**（`StudyNext-Setup-0.5.0.exe` `125,459,142` 字节、`blockmap` 6,044 块与 SHA256 12/12 校验全绿，打包版 `StudyNext.exe` 冷启动与截图 `test-results/packaged.png` 正常）。
- **真实账号隔离克隆两轮只读验收（2026-12-02，未触碰原始 `%LOCALAPPDATA%\StudyNext`）**：全量同步 **9.12s**，14 课（0 未命名）/ 20 作业（0 未交虚分）/ 18 章节 / 47 学习点 / 32 通知 / 230 资料 / 197 活动（14/14 完整扫描）；覆盖 1440×920 浅/深色 + 1024×768 全 9 视图、PC `stat2-ans` 成绩学情与真实作业页探测；修复 7 项实机缺陷并复验闭环（0 console/page errors、0 横向溢出）。仍未覆盖：开放期真实作业最终点击提交回读、会话过期/风控恢复、真实双击安装/升级/卸载与 Task Scheduler 定时触发。

### 2026-11-28（实机纯 HTTP 快路径修补、流式流水线“边读边落库边刷新”与真号耗时实测）

- `npm run format:check`：通过（全仓 Prettier 3.8.1）。
- `npm run lint`：通过（ESLint 9 flat config，0 errors）。
- `npm run typecheck`：通过（主进程 + 渲染进程）。
- `npm test`：69 文件 / 843 项通过（Vitest 5.1.0，8.81s；`chaoxing-sync-perf.test.ts` 91 项 + `chaoxing-service-perf.test.ts` 54 项，覆盖 Electron 45 `Redirect was cancelled` 移交、全 6 类纯 HTTP 路径、无栅栏流式切片、单飞修订号防回卷、课程未落库延后作业切片、外部取消优先于内部熔断与根资料 401/403 止损）。
- `npm run test:e2e`：全部 118/118 一次通过（Playwright Electron，1.8m，零抖动）。
- `npm run build`：通过；`main 749.29 kB`、`preload 13.10 kB`、`renderer 1,613.96 kB`、`CSS 247.35 kB`。
- **真实账号 Electron 45 只读端到端实测（2026-11-28，内存 SQLite 无副作用）**：
  - **冷全量同步（`force = true`）**：总耗时 **7.97 秒**（`7,969ms`），133 次请求，全局峰值并发严格 **4**，Portal 浏览器回退 **0/0/0/0/0/0**，0 错误 / 0 警告；完整同步 14 课 / 20 作业 / 18 章节 / 0 考试 / 20 通知 / 22 周课表 / 230 资料（3 层递归）；**736ms** 首批课程即落库推送，全程 24 次渐进 UI 更新。
  - **常规增量同步（`force = false`）**：请求数由 133 降至 **96**（−28%），**380ms** 首次更新，Portal 浏览器回退 **0/0/0/0/0/0**，0 错误 / 0 警告。
  - 仍未覆盖：真实作业提交回读、会话过期/风控恢复、真实大分页资料页、真实 NSIS 安装器与 Task Scheduler 定时触发。

### 2026-11-27（学习通数据同步全链路性能优化与安全加固 + v0.5 全栈功能包）

- `npm run format:check`：通过（全仓 Prettier 3.8.1）。
- `npm run lint`：通过（ESLint 9 flat config，0 errors）。
- `npm run typecheck`：通过（主进程 + 渲染进程）。
- `npm test`：69 文件 / 820 项通过（Vitest 5.1.0，8.73s；新增 `chaoxing-sync-perf.test.ts` 75 项与 `chaoxing-service-perf.test.ts` 47 项，覆盖纯 HTTP 快路径、全局 ≤4 并发限流、单轮独立中止、逐跳重定向白名单、同操作绑定鉴权、课表课程集合签名 TTL、终态作业无损跳过、资料分页截断保护与目标帧空态早停）。
- `npm run test:e2e`：118/118 通过（Playwright Electron；全量跑中 `views.spec.ts` 因焦点竞争出现 1 次 Ctrl+0 缩放瞬态抖动，独立重跑 4.4s 1/1 通过）。
- `npm run build`：通过；`main 731.21 kB`、`preload 12.95 kB`、`renderer 1,611.99 kB`、`CSS 247.35 kB`。
- 真实账号实测（2026-11-27，v0.5.0；同步优化改造前实机基线）：`authenticated` / `session_fetch` / `lastOutcome=success`；14 门课程、20 项作业、18 个章节、29 条通知、230 个资料（含 3 层递归文件夹）、197 条只读课堂活动（14/14 课程扫描 OK）、`ananas/status` PDF 预览、真实课表 `.ics` 导出与 PC `stat2-ans` 成绩学情均已实测通过。本次同步提速改造已完成全量自动化单测/E2E 覆盖，待用户在桌面上对真实账号做实际耗时对比复验；仍未覆盖：真实作业提交回读、会话过期/风控恢复、真实 NSIS 安装器与 Task Scheduler 定时触发。

### 2026-11-26（N-001 课程学习笔记与复习闭环）

- `npm run format:check`：通过（全仓 Prettier 3.8.1）。
- `npm run typecheck`：通过。
- `npm test`：53 文件 / 454 项通过（Vitest 5.1.0）。
- `npm run test:e2e`：全部 112 项通过（Playwright Electron）。
- `npm run build`：通过。

### 2026-11-25（仓库卫生清理）

- `npm run typecheck`：通过。
- `npm run build`：通过；`main 463.62 kB`、`preload 11.04 kB`、`renderer 1,383.46 kB`、`CSS 407.90 kB`。
- `npx playwright test tests/e2e/views.spec.ts`：1/1 通过，刷新 `docs/screenshots/v0.5` 关键截图。
- `npm test -- --run`：51 文件 / 444 项通过（Vitest 5.1.0，约 4.9 秒）。
- `npm run test:e2e`：全部 110 项通过（约 1.7 分钟）。
- `npm run format:check`：通过（Prettier 3.8.1）。

### 2026-11-22（历史基线，来自 git 历史中的 v0.5.0 测试记录）

- `npm run typecheck`：通过。
- `npm test -- --run`：37 文件 / 317 项通过。
- `npm run test:e2e`：84/84 通过（约 1.4 分钟）。
- `npm run build`：通过；`main 408.63 kB`、`preload 10.49 kB`、`renderer 1,154.29 kB`、`CSS 241.51 kB`。
- `git diff --check`：通过。
- 未覆盖：真实 Task Scheduler 定时触发、真实通知、安装器安装/升级/卸载、睡眠/权限/SQLite 锁。

### 2026-11-12（真实账号部分验收，来自 git 历史中的 v0.5.0 验收记录）

- 用户本人真实学生账号：登录态 `authenticated`；13 门课程、13 项作业、13 项截止时间、`source_url`、课表落库；连续同步不重复。
- 未验证：未登录识别、会话过期、安全验证、断网降级。

## 6. 已知测试缺口

- 真实 Windows 安装、覆盖升级、卸载、代码签名及通过 NSIS 静默升级后自动启动。
- Task Scheduler 真实定时触发、通知权限关闭、睡眠/唤醒、多用户/无 SID、SQLite 锁、并发无头检查。
- 真实学习通账号的提交作业、成绩/批语回读、资料分页、复杂课表、会话过期与风控页面。
- 真实 Portal 长期运行稳定性、网络切换、代理/证书异常。
- 视觉回归目前以截图人工检查为主，没有像素级 CI 门禁。

## 7. 新增测试规则

1. 新增页面必须加入 `views.spec.ts` 与 `responsive.spec.ts`，并等待动画结束后截图。
2. 新增领域函数配单测；新增 IPC 配输入校验测试；修复提醒/导入/安全/快照/同步逻辑配回归测试。
3. 测试不得写入真实账号、密码、Cookie、Token 或真实用户数据目录。
4. 失败测试先定位原因，不得用放宽断言或跳过测试掩盖；临时跳过必须写明原因与移除日期。
5. 测试基线变化时更新本文件的“带日期的基线”，README 不写易过期测试数量。
