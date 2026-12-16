# StudyNext 研发与测试指南

- [当前版本基线与演进方向](#当前版本基线与演进方向)
- [测试策略、命令与隔离环境](#测试策略命令与隔离环境)
- [当前验证基线与近期记录](#当前验证基线与近期记录)
- [真机与真实账号手工验收清单](#真机与真实账号手工验收清单)
- [已知问题与工程避坑参考](#已知问题与工程避坑参考)

## 当前版本基线与演进方向

`package.json` 的版本为 **0.8.0**。实现范围见[架构与功能](ARCHITECTURE.md)，实际通过的批次见[验证记录](#当前验证基线与近期记录)。历史打包、自动化及部分真号验证不等于完整发布验收。

优先补齐[手工验收清单](#真机与真实账号手工验收清单)：干净 Windows 安装与卸载、应用内覆盖升级和通知/计划任务；学习通真实提交回读与异常恢复；U校园官方登录、续期和教材端到端；正方新教务真机 6 模块与扩展平台（雨课堂 / Canvas / MOOC / 智慧树 / `.ics`）实号只读验收。记录代码签名状态，不把未签名包或静默安装结果当作已验证 SmartScreen/交互安装体验。

后续方向按需求与实测调整，不承诺固定顺序或发布日期：

- **同步与反馈**：探索增量拉取和恢复，提高提交检测→单课回读→持久化→界面链路的可观测性；区分网络、授权、部分成功，减少同步改变当前页面的干扰。
- **课程与作业**：完善大分页资料、复杂题型（填空、连线、附件）、提交前校验、成绩/批语回读、多教师与合班课表。
- **界面与工程**：改进搜索定位、下载队列、课程进度与历史任务联动；按复杂度拆分路由与状态，兼顾不同屏幕、主题和键盘访问。
- **平台与发布**：扩展适配器，探索明确授权下的跨设备迁移、云同步或诊断上报；完善 Windows 签名、品牌与更新体验。

## 测试策略、命令与隔离环境

| 层           | 验证目标                                                | 入口                                                                                  |
| ------------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 单元/集成    | 纯函数、SQLite、平台解析、错误/权限契约、调度           | `npm test`                                                                            |
| Electron E2E | 真实应用进程、导航、CRUD、持久化、Portal、安全与截图    | `npm run test:e2e`，或构建后运行 `npx playwright test`                                |
| 架构守卫     | TS/TSX 与 CSS 行数上限、存量棘轮、CSS 分层与禁裸 import | `npm run check:arch`                                                                  |
| Go 伴侣      | 无头候选、工作区、投递租约和重试                        | 在 `companion/reminder-go/` 执行 `go test -count=1 ./...`、`go vet ./...`             |
| Agent        | 独立打包产物、CLI、SQLite/WAL、stdio 与回环 Bridge      | `npm run build:mcp` 后执行 `node out/mcp/studynext-mcp.cjs --list-tools`（17 个工具） |
| 发布         | 标签、构建与安装包、manifest、blockmap、发行说明        | 见[发布前检查](#发布前检查)                                                           |
| 手工         | 模拟夹具不可替代的官方平台和真实 Windows 行为           | 见[手工验收清单](#真机与真实账号手工验收清单)                                         |

### 环境与命令

```powershell
npm install
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
npm run format:check
npm run lint
npm run typecheck
npm run check:arch
npm test
$env:STUDYNEXT_TEST_BACKGROUND = '1'
npm run test:e2e
Remove-Item Env:STUDYNEXT_TEST_BACKGROUND
```

- 启动 GUI/E2E 前清理 `ELECTRON_RUN_AS_NODE`，否则 Electron 以 Node 模式运行。后台 E2E 通过 0 不透明度、鼠标穿透、跳过任务栏、`showInactive()` 保持不抢焦点；从未显示的隐藏窗口无法稳定推进合成帧，会造成 `requestAnimationFrame` / 平滑滚动断言假失败。
- E2E 使用 `--no-sandbox --disable-gpu --user-data-dir=<工作区内可写目录>`，`STUDYNEXT_DATA_DIR` 指向同一隔离目录。这些参数仅用于测试，不能作为生产配置。每个实例使用独立 profile；不接触真实 `%APPDATA%\StudyNext` / `%LOCALAPPDATA%\StudyNext`。
- 设置了后台标记或非空白数据目录覆盖时，桌面进程不改开机启动、协议、计划任务或安装状态，也不自动检查更新；下载限制在隔离数据目录。进程内提醒默认保留应用内事件而不发系统通知。
- E2E 使用演示数据、脱敏响应和模拟官方页面；不写入真实账号、密码、Cookie、Token 或其他个人数据。`tests/e2e/global-teardown.ts` 负责清理临时 profile；异常中断后可用 `npm run clean:tmp` 清理残留。
- 登录/退出定向回归：先构建，再运行 `npx playwright test tests/e2e/account-workspace.spec.ts tests/e2e/account-restart.spec.ts tests/e2e/chaoxing-ui.spec.ts`。Windows CI 在构建后运行 MCP 和 Electron 冒烟子集，而非全量 E2E。

### 单元测试矩阵（`tests/unit/`）

Vitest 配置位于 `vitest.config.mts`。覆盖的主要模块：

- 领域与任务：`domain`、`task-state`、`task-workflow`、`task-activation`、`task-protection`、`dashboard-tasks`、`dashboard-empty`、`today-schedule`、`week-timetable`、`semesters`、`schedule-rules`、`ics-export`、`diagnostics`。
- 课程与学习：`course-context`、`course-workflow`、`study-progress`、`study-search`、`markdown`、`notes`、`materials`、`materials-folder`、`materials-objectid`、`batch-download`、`material-local-files`、`material-download-source`、`attachment-download`、`download-state`、`download-error`、`download-recovery`、`pdf-preview`（`isAllowedPdfPreviewUrl` 白名单与 `hasPdfMagicHeader` 魔数校验）。
- 本地数据与发布：`personal-backup` 覆盖 `studynext-backup-v1` 合并和旧备份的自动检查默认值。`update-check` 覆盖版本比较、发布资产解析、逐跳 URL 白名单和 SHA-256 来源优先级。`app-updater` 使用临时目录及模拟下载和安装进程验证进度、取消、损坏文件拒绝、缓存复用、安装前复验与启动清理。
- 同步与快照：`sync`、`sync-service`、`sync-status`、`sync-feedback`、`sync-lifecycle`、`d005-sync-regression`、`d006-sync-operation`、`d006-transaction`、`d006-portal-guard`、`snapshot`、`import`。
- 学习通：`chaoxing`、`chaoxing-sync-perf`、`chaoxing-service-perf`、`chaoxing-cookie-api`、`chaoxing-stat2-score`、`chaoxing-activities`、`chaoxing-activity-client`、`chaoxing-activity-repository`、`chaoxing-activity-service`、`chaoxing-identity`、`chaoxing-transport-abort`、`homework-submission`、`portal-guards`、`portal-navigation`、`session-cookies`、`security`。
- U校园 AI 版 5.0。`unipus-*.test.ts` 覆盖登录页白名单、登录检测去重、不匹配账号的数据保护、HTTPS 与官方刷新凭证会话恢复、SSO/安全验证中断、有界隐藏窗口清理、会话取消、来源隔离、凭据脱敏、Portal 权限、IPC 校验和文本暂存。会话回归覆盖正常跨子域 SSO 换票、停留登录页或遇到安全验证、内嵌页重新登录、刷新凭证轮换与恢复顺序。教材路由回归覆盖 5.0 拒绝旧版入口、旧版教材回退，以及未收到目录时立即更新 SQLite 章节和小节链接且保留学习点与进度。
- 提醒：`scheduler`、`notification-retry`、`stale-delivery-retry`、`headless-reminders`、`system-reminder`。
- 存储与工作区：`storage`、`storage-migration-v05`、`workspaces`、`user-data`。`score-overviews-store` 和 `homework-prompt-summary` 覆盖迁移、只读历史库及不完整刷新保留缓存。
- 本机 Agent Bridge。`agent-bridge` 使用回环 HTTP 验证鉴权、生命周期、请求限制、U校园同步、成绩缓存、作业详情不触发计时、凭据脱敏和下载事件。
- Agent 审计回归覆盖 PDF 页数和跨格式字符数上限、PPTX 关系顺序、下载实时校验、备份权限隔离、脱敏索引与终态缓存、页内 `charOffset` 续读、笔记局部更新及渲染刷新重试。
- 独立 MCP / CLI。`mcp-workspace-reader` 覆盖工作区选择、旧库缺表缺列、WAL 更新、双平台会话状态和读取前后文件一致性。`mcp-tools` 使用真实 SQLite 和基于模拟平台服务的回环 Bridge 验证跨平台查询、来源筛选、同步、下载、文本索引、Agent 笔记权限及离线降级。`mcp-stdio` 覆盖 JSON-RPC 握手、通知与取消、工具列表、调用和错误分帧。
- UI/其他：`settings-scroll-spy`、`command-search`、`release-integrity`、`icon-assets`、`upload-events`、`ipc-sync-run`、`ipc-web-login`。
- v0.7.1 新增回归：`chapter-resource-preview.test.ts`（预览回退、请求合并与过时结果抑制）、`course-notebook-drafts.test.ts`（失败草稿、修订号与导出合并）、`external-link.test.ts`（外链打开失败反馈）、`portal-service.test.ts`（下载接管、文件所有权、并发与上传跟踪）、`unipus-course-routes.test.ts`（双壳校验与教材入口回退）。

- 跨引擎提醒回归：Vitest 与 Go 覆盖投递租约恢复和并发去重；Vitest 同时覆盖领取前任务变更、失败事务回滚、异步通知失败和应用内事件隔离。
- v0.8.0 新增回归：`jwxt-family-adapters.test.ts`、`jwxt-adapters-service.test.ts`、`jwxt-login-autosync.test.ts`、`jwxt-portal.test.ts`、`jwxt-storage-merge.test.ts` 覆盖四家教务适配器、只读端点、课程链接合并、登录自动同步与脱敏骨架；`external-adapters.test.ts`、`external-connector-service.test.ts`、`platform-connector.test.ts`、`platform-sync.test.ts` 覆盖 5 个扩展平台适配器、隔离分区、Token 加密、来源筛选与多平台同步聚合；`login-session-watcher.test.ts`、`feedback.test.ts`、`notice-format.test.ts` 与 `architecture-guard.test.ts` 覆盖登录闭环、反馈脱敏、通知格式与架构守卫。

### Electron E2E 矩阵（`tests/e2e/`）

现有主要规格：

- `app.spec.ts` 覆盖应用启动、窗口导航及更新检查贯通。使用 GitHub Release 夹具验证顶栏与设置状态联动、关闭提示、自动检查偏好和开发模式的手动下载入口。
- `navigation.spec.ts`、`responsive.spec.ts`、`views.spec.ts`：三顶层标签、各页面渲染、响应式与截图。
- `command-palette.spec.ts`：Ctrl+K 命令面板搜索与跳转。
- `features.spec.ts`：任务/课程等基础功能。
- `course-workflow.spec.ts`、`study-notes.spec.ts`、`task-workflow.spec.ts`、`materials-workflow.spec.ts`：课程空间、课程学习笔记与复习闭环、作业工作流、资料下载。
- `today-schedule.spec.ts`：今日页、日程、视图切换。
- `portal.spec.ts` 与 `chaoxing-ui.spec.ts` 覆盖 Portal 隔离、官方登录入口和设置页会话操作。
- `account-workspace.spec.ts` 使用官方页夹具覆盖账号间的 Cookie 持久化、清理与 SQLite 任务隔离，也验证作业页跳转登录时保留当前账号工作区。`account-restart.spec.ts` 验证退出触发真实进程重启，`legacy-readonly.spec.ts` 验证只读历史库与 Bridge 健康查询。
- `unipus-portal.spec.ts`：模拟直达 SSO、自动登录与首轮同步、教材弹窗及被动观察、有效 Cookie 与缺失 Cookie 的重启恢复、会话清理。
- `jwxt-readonly.spec.ts`：教务系统只读适配（正方 6 模块与强智 / 青果 / 树维实验性适配）、通用抓页、课程链接合并、成绩隐私遮罩、登录自动关窗与脱敏 DOM 骨架导出。
- `external-connectors.spec.ts`：统一 6 平台设置入口、雨课堂 / Canvas LMS / 中国大学MOOC / 智慧树 / `.ics` 订阅接入、隔离登录窗、Token 加密存储、来源筛选与多平台同步/取消。
- `task-activation.spec.ts`：`studynext://task/<id>` 深链激活。
- `download-init-failure.spec.ts`、`checkpoint4d-download-fix.spec.ts`：下载失败与修复。
- `checkpoint4a/4b/4c/4d/4e-*`：历史 checkpoint 回归。
- `v05-enhancements.spec.ts`：v0.5 迭代回归（课程工作台第 6 个“课堂活动”只读页、考试/通知页渲染、课表 `.ics` 导出入口、Windows 系统通知设置入口、`Ctrl+K` 活动/快捷命令、设置页脱敏诊断导出与课表调休规则增删；2026-12-03 新增设置页“数据与关于”备份/更新区块渲染、preload 新 API 暴露与非白名单 PDF URL 主进程拒绝）。
- `overdue-archive.spec.ts`：已截止逾期平台作业手动归档（不伪造 `status='done'`）、刷新持久化与从「已截止归档」恢复行为。
- `homework-submission.spec.ts`、`ux-improvements.spec.ts`：作业草稿一键暂存工作台、Portal 同作业锚点安全校验、`TaskDetail` 精简交互与关键 UX 回归（含 5 步动画《快速开始》与预加载）。
- `modal-focus.spec.ts`：模态框焦点管理。

## 当前验证基线与近期记录

以下为已有验证记录，不是对本次文档改动重跑的结果。更早版本变更见 [CHANGELOG.md](CHANGELOG.md)；旧测试流水见 Git 历史。哈希和计数仅对应当时的批次及产物。

### v0.8.0 当前基线与门禁（2026-12-16）

- 架构守卫：`npm run check:arch` 已纳入本地与 CI 门禁，检查新增 TS/TSX ≤800 行、CSS ≤1050 行、存量超限文件棘轮、CSS `@layer legacy, redesigned` 分层、禁止裸 CSS import 与禁止特异度前缀。
- 单测基线：Vitest 共 **131 个文件 / 2,228+ 项**（以实际运行 `npm test` 结果为准）。
- Electron E2E 矩阵包含新增的 `jwxt-readonly.spec.ts` 与 `external-connectors.spec.ts`，以及既有的账号、课程、作业、资料、通知、提醒、Portal 与多平台回归规格。
- 独立 MCP / CLI 工具数为 **17 个**，新增默认关闭、需显式授权的 `studynext_get_academic_summary`。

### 2026-12-14（v0.7.1 发版前全量验证）

- 格式检查（`npm run format:check`）、ESLint（`npm run lint`，0 错误 / 0 告警）、类型检查（`npm run typecheck`）和 `node scripts/verify-release-tag.cjs v0.7.1` 全部通过。
- Go 伴侣：`go test -count=1 ./...` 的 5 个含测试包与 `go vet ./...` 全部通过，编译产出 `studynext-reminder.exe`（7,667,712 字节）。
- Vitest（`npm test -- --maxWorkers=2`）：**116 个文件，1,883/1,883 通过**。
- 生产构建（`npm run build`）通过：`main` 1,252.19 kB、`preload` 16.47 kB、`renderer` JS 2,142.67 kB / CSS 495.51 kB、`studynext-mcp.cjs` 2,210.90 kB；独立 MCP CLI `--list-tools` 正常输出 16 个工具。
- 后台 Electron E2E（`STUDYNEXT_TEST_BACKGROUND=1`）：全量 **135/135** 通过（3.3 分钟，0 失败 / 0 跳过）。
- `release/win-unpacked/StudyNext.exe`（0.7.1）通过 `node scripts/verify-packaged.cjs` 启动验收，发行说明干跑通过（UTF-8 无 BOM，含 6 条本版亮点、`StudyNext-Setup-0.7.1.exe` 下载链接、变更记录链接与 SHA-256 块）；本机 NSIS 卸载器桩进程被本地环境中止，正式安装包构建、`verify:release` 与发布交由 `Release Windows` 工作流（`windows-latest`）执行。

### 2026-12-13（前端交互与状态回归）

- 按顺序通过类型检查、零警告 lint、格式检查、114 个 Vitest 文件共 1,772 项测试和生产构建。
- 23 项定向 Electron E2E 全通过，覆盖作业草稿清空和撤销、自定义提醒、只读工作区、Portal 与弹窗、导航、课表和下载。尚未运行该轮全量 E2E。

### 2026-12-11（v0.7.1 最终发布候选验证）

- 格式检查、ESLint（0 错误 / 0 告警）、类型检查、普通构建和 `node scripts/verify-release-tag.cjs v0.7.1` 均通过。
- Vitest（`npm test`，默认并发）：**107 个文件，1,666/1,666 通过**，无 Vite 配置警告。
- Go 伴侣：`go test -count=1 ./...` 的 5 个含测试包全部通过，`go vet ./...` 通过。
- 后台 Electron E2E：全量 **135/135** 通过，0 失败、0 跳过、0 flaky。
- `npm run build:win` 通过，生成 `StudyNext-Setup-0.7.1.exe`（129,126,028 字节）；`npm run verify:release` **12/12** 项通过，包括安装包与 blockmap 的大小、SHA-256 和全部 6,230 个分块。
- 发行说明干跑通过：`StudyNext-Setup-0.7.1.exe` 下载链接和完整变更记录链接正确，包含恰好 5 条亮点及与实际安装包一致的 SHA-256；输出为 UTF-8 无 BOM。

### 2026-12-10（v0.7.1 静默覆盖安装样本）

- 从临时目录运行已核对哈希的安装包，使用 `/S /currentuser /D=…` 静默覆盖 0.6.0，退出码为 0。已安装的 `StudyNext.exe` 更新为 0.7.1，`resources/app.asar` 的 SHA-256 与解包产物一致，桌面快捷方式目标不变。安装退出 3 秒后未发现 StudyNext 进程；桌面手动启动与功能验收待完成。

### 其他关键样本

- **2026-12-10 v0.7.0 门禁**：102 个 Vitest 文件 / 1,404 项通过，后台 E2E 134/134（2.6 分钟）；Go 的 5 个含测试包与伴侣构建通过，独立 CLI 列出 16 个工具。标签与模拟清单的发行说明干跑通过；不包含真实 NSIS 产物。PDF 文本提取另在无 `node_modules` 的临时目录验证。
- **2026-12-05 学习通真实账号冷启动**：隔离 profile 下官方登录、UID 绑定和首次全量同步成功（14 课 / 21 作业 / 18 章节 / 20 通知 / 230 资料）；新作业附件下载成功，第二次冷启动保留登录与缓存。
- **2026-12-02 学习通真号只读复测**：全量 9.12 s，0 错误 / 警告；14 课、20 作业、18 章节、47 学习点、230 资料、197 活动（14/14 完整扫描）；覆盖 PC 成绩学情和真实作业页探测，不含真实提交。
- **2026-11-28 HTTP 性能样本**：真号冷全量 7.97 s，133 请求、并发峰值 4、0 浏览器回退，736 ms 首次落库；常规同步 96 请求、380 ms 首次更新。结果仅代表当时账号与网络。
- **2026-11-22 前后提醒历史验证**：真实 SID 注册/查询/删除、无头系统通知及操作中心点击冷启动有成功记录；不等同于已安装当前版本的定时触发验收。

## 真机与真实账号手工验收清单

记录日期、应用版本、系统/安装方式、可复现步骤和脱敏错误；账号验收仅由本人操作，不记录密码、Cookie、Token 或完整敏感 URL。

### Windows 安装、更新与系统提醒

- [ ] 在干净 Windows 10/11 x64 验证安装、交互覆盖升级、卸载及重装；检查快捷方式与协议指向当前程序，个人数据保留。用系统通知设置入口检查 `ms-settings:notifications`。
- [ ] 打包版从应用内下载更新，验证取消、下载损坏拒绝、正在暂存/上传时的安装保护与用户确认后静默升级、自动重启；核对覆盖后的 `app.asar`。本地镜像另检查目标路径与个人数据隔离。
- [ ] 在设置「DDL 提醒」确认支持状态与当前用户任务名。建一条 7 分钟后截止任务、设提前 5 分钟，确认 Task Scheduler 一次性动作指向安装版 Go 伴侣（或无头回退）。
- [ ] 完全退出应用，等定时触发（不是手动启动任务）；核对只通知一次，点击通过深链冷启动到正确任务。改期后旧任务移动或删除；卸载仅清理当前用户自有任务。
- [ ] 覆盖无 SID/多用户、通知权限关闭、勿扰、休眠/唤醒、时钟/时区变化、SQLite 锁及多无头进程并发，核对恢复、状态与错误提示，不伪报发送成功。

### 学习通

- [ ] 核对官方密码/扫码登录、取消/失败、关闭并重开 Portal、冷启动复验、退出及切号隔离；校园 SSO 域须经用户显式信任。检查导航日志脱敏与会话清理。
- [ ] 对照官方课程、班级、作业、课表（含复杂排课）、考试、通知和资料，记录课程/作业数、时间、传输方式与 `partial` 摘要；检查官方链接导航和未知截止不参与提醒/日历。
- [ ] 真实大分页与深目录资料：验证列表完整性、预览、下载进度、取消、重试、再次下载和本地文件核验；切网、手动删除文件、清空队列后检查恢复。
- [ ] 在可提交的真实作业由本人验证题干探测、草稿回读、附件上传、暂存以及最终提交；核对待审核/互评、提交状态、成绩和批语，覆盖编辑/只读页面的同作业跳转。
- [ ] 验证断网、DNS/证书错误、会话过期与风控页不会被误报成功；由用户完成官方验证后再同步。

### U校园 AI 版 5.0

- [ ] 官方 SSO 自动/手动确认、首次同步和账号不匹配保护；核对课程、作业、成绩、考试、消息及资料，本地缓存按来源显示。
- [ ] 验证重启后有效 Cookie、官方刷新凭证轮换及失效、官方页面续期、正常跨子域换票、踢下线/退出/安全验证、临时网络失败和内嵌页重新登录；核对不接受其他账号且不清空缓存。
- [ ] 打开 5.0 与旧版教材，核对小节、单元进度、官方直达链接、仅观察到进度时的入口更新以及后续同步保留；验证弹窗与子框架，核对官方资源页回退、主观题草稿和下载接管。

### 学校教务系统（只读）

- [ ] 正方新教务：配置校内地址与登录入口，验证直连 / 统一认证登录自动关窗、6 模块同步、课表与调休合并、成绩与加权 GPA、考场座位、培养方案、通知与学籍概览。
- [ ] 强智 / 青果 / 树维：验证标准路径自动读取、登录失效识别与失败中止；未适配或魔改页面使用「抓取当前页」，确认不覆盖已有完整数据。
- [ ] 验证成绩隐私遮罩切换、导出脱敏 DOM 骨架（确认不含姓名、学号、分数、域名、Cookie/Token 与真实表格值）、以及默认关闭的 MCP 学业汇总授权开关。

### 扩展学习平台（只读）

- [ ] 统一 6 平台入口：验证 U校园 + 5 个扩展平台可同时接入、独立分区隔离、顶栏一键聚合同步 / 取消与按来源筛选。
- [ ] 雨课堂（长江 / 荷塘 / 标准版 / 私有域）：微信扫码或网页登录自动关窗、课程 / 作业 / 考试 / 通知 / 课件只读同步；Canvas：REST API v1 Token 与 SSO 登录、Token 经 OS 加密存储且加密不可用时拒绝保存；MOOC / 智慧树：官方登录窗与低频只读同步；`.ics` 订阅：仅 GET 订阅地址并解析 DDL。
- [ ] 核对扩展平台不触发学习通 / U校园域名请求、不自动下载、不提交作业、不播放视频或刷课；退出连接器后仅清理该来源缓存。

### 发布前检查

- [ ] 格式、零警告 lint、类型检查、`npm run check:arch`、单测、全量 Electron E2E、Go 检查、生产构建及 MCP 17 工具冒烟均有记录。
- [ ] `node scripts/verify-release-tag.cjs v0.8.0` 校验待发布标签；`npm run build:win` 后运行 `npm run verify:release` 核对大小、SHA-256、清单和 blockmap；`node scripts/verify-packaged.cjs` 验证打包启动。
- [ ] 发行说明干跑核对安装包名/链接、变更记录链接、亮点、产物 SHA-256 与 UTF-8 无 BOM；记录签名和更新策略及本节各项真机/真号结果，不用模拟结果代替。

## 已知问题与工程避坑参考

仍待验证的兼容性问题已列入[手工验收](#真机与真实账号手工验收清单)。平台结构改变可能导致只读解析部分失败；强智 / 青果 / 树维、雨课堂、中国大学MOOC、智慧树与 Canvas 等实验性适配依赖学校或平台页面结构，遇到改版可通过内置脱敏 DOM 骨架反馈。部分作业没有可回读的精确提交时间，需以官方页为准。工程记录中的旧编号用于检索，不是新增规则或待办列表。

### 环境、编码与发布

- **Electron 45 默认 profile 崩溃（P2/P5/P37）**：`0xc0000005` 可在 `app.whenReady()` 前由不可写 profile 引发；Chromium profile 锁错误 5 也先检查可写性和实例隔离，见[环境与命令](#环境与命令)。
- **系统代理与夹具证书（P6/P7）**：系统 HTTP 代理可能绕开 `--host-resolver-rules`，仅在 E2E 使用 `--no-proxy-server`；本地测试证书可用测试专属 `setCertificateVerifyProc(callback(0))`，不修改生产校验。
- **Electron 二进制缺失（P1）**：npm postinstall 被拦截时，可用 `node node_modules/electron/install.js` 补装。
- **AppData `EPERM`（P3/P32）**：只使用显式 `STUDYNEXT_DATA_DIR`、LOCALAPPDATA 或应用数据目录；不可用时报错，不静默回退系统临时目录导致用户看似丢失数据。
- **CP936 事故（P29）**：Windows PowerShell 默认编码曾让 `store.ts` 与 `snapshot.ts` 中文和引号损坏。读写及替换统一显式 UTF-8 无 BOM，并检查 diff；不要依赖默认编码。
- **测试、安装包与文件统计（P28/P30/P31）**：重建后大小及哈希可能变化；报告声明批次和统计范围，排除依赖、构建、测试输出与编译缓存，不沿用旧数字。

### 类型、数据与导入

- **P8 `exactOptionalPropertyTypes` 报错**：用条件展开/默认值/`toTaskUpsertInput`/`toSettingsPatch` 构造对象，不要用 `undefined` 强塞可选字段。
- **P9 课程筛选 `courseId: null`**：`null` 表示“未关联课程”，字段省略表示“全部”；用条件展开构造查询，不要混淆。
- **P10 收藏 schema 用错 ID 字段**：固定为 `favoriteSchema = z.object({ id: z.string().uuid(), favorite: z.boolean() }).strict()`。
- **P11 `shell.openPath` 失败静默**：包装 `UserFacingError('OPEN_DIRECTORY_FAILED', message)`，让用户看到可理解错误。
- **P12/P16/P33 快照隔离**：跨课程外部 ID、快照冒充实时同步和手动字段被覆盖的修复不变量见 [SQLite 与数据合并](ARCHITECTURE.md#sqlite-与数据合并)。
- **P13 快照重复导入**：顶层与嵌套 homework 会重复，用 `taskKeys`/`addParsedTask` 去重。
- **P14 `Boolean('false') === true`**：解析完成状态必须显式匹配 `true/1/yes/done/complete/completed/已完成`，不能直接 `Boolean()`。
- **P15 进度 `1` 与 `"1%"` 歧义**：数值 0–1 视为比例，显式百分号字符串按百分比；两者不可混用。
- **P16 快照导入冒充实时同步**：快照来源标记为 `import`，不计入学习通实时同步结果。
- **P17 章节进度被旧快照覆盖**：有学习点时按学习点计算，`Math.max()` 不能直接覆盖旧值。
- **P33 增量导入覆盖手动修改**：保留 `manualFields`/`fieldSources`/`completionSource`/`task_change_log`；`upsertImportedTask` 合并字段，平台完成状态不得覆盖本地手动完成。
- **P38 提交/批阅回读陈旧**：仅监听跳转会漏判；测试同时覆盖 POST 与跳转、忙碌重试、排除草稿保存，以及已提交/待审不等于本地完成。行为详见[作业页面协议](ARCHITECTURE.md#作业页面协议)。

### UI、截图与可访问性

- **P20 托盘关闭后进程残留**：`closeToTray=false` 时 `mainWindow.on('closed')` 要在非主动退出时 `app.quit()`。
- **P21 `will-download` 重复注册**：Portal 每次打开都注册会叠加监听；在 `configureSession()` 注册一次。
- **P22 CSP 允许内联脚本**：必须 `script-src 'self'`；Portal 探针确认 `require`/`process`/`module`/`window.studynext`/`window.electron`/`window.ipcRenderer` 均为 `undefined`。
- **P23 Portal 导航回归**：真实 `WebContentsView` 可验证导航拦截与原 URL 保留，单独的 mock 不覆盖 Electron 生命周期。
- **P24 单测假设 `listChapters()` 按课程过滤**：实际 API 不按课程过滤；测试查询时按实际 API 范围做断言。
- **P25 Playwright 选择器与 DOM 不匹配**：用 `.metric-value`、`.study-point:not(.done)`，先点课程再断言。
- **P26 截图被 220ms `page-in` 动画洗白**：等待 ≥300ms 再截图。
- **学期夹具**：同一学期混入两个开学日可令 `getSemesterWindow` 的多数派启发式平票；统一非未来学期的夹具开学日，不放宽周次断言。
- **会话与导航（P34–P36）**：不要以页面能加载判定登录；检查受保护页面结构与 UID。导航脱敏和 SSO 域策略见 [Portal 白名单与凭据保护](ARCHITECTURE.md#portal-白名单与凭据保护)。
