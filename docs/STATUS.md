# StudyNext 当前开发状态

> 本文件记录截至标注日期的开发状态、未完成项与验证基线。事实以当前源码与测试结果为准；本文件不是历史报告仓库。

## 1. 当前基线

- 日期为 2026-12-11，当前开发分支为 `v0.4.0-development`，`package.json` 版本为 `0.7.1`。
- `v0.7.1` 正在准备发布；Windows x64 安装包、SHA256 校验和及清单将在发布后提供于 [GitHub Release v0.7.1](https://github.com/xiaomai1011/StudyNext/releases/tag/v0.7.1)。
- StudyNext 以学习通为主平台，在「今天 / 课程 / 作业」汇总已接入的平台数据。其他平台从设置的「第三方学习平台接入（可选）」按需连接。

## 2. 已完成能力

- 隔离运行不改动系统的开机启动、协议处理器、计划任务或安装状态，也不在启动时检查更新。默认下载目录在隔离数据目录内，进程内提醒默认只发应用内事件。桌面、只读 MCP 和 Go 提醒伴侣拒绝指向数据目录外的数据库符号链接或 Windows 联接点；未归属的旧数据库保持只读。
- 学习通成绩刷新要求实时账号与活动工作区匹配。MCP stdio 限制输入帧和并发请求，处理输出背压。Windows 发布先检查标签与 `package.json` 版本是否严格匹配，并通过 JS 验证及 MCP/Electron 冒烟测试，再打包和发布。
- U校园默认手动同步（`unipusAutoSyncEnabled: false`）。可在设置开启「后台自动同步 U校园」，有效会话按自动刷新间隔运行。优先核验隔离分区内的 Cookie；已绑定且未主动退出的账号在凭证不可用时，优先读取内嵌官方页的最新凭证，再尝试静默恢复。正常的跨子域 SSO 换票不会中断会话；内嵌页重新登录后会核验页面账号，若直接返回教材页则复验已绑定的账号。明确的凭证拒绝或安全验证会使会话过期；网络异常、恢复超时或登录窗口占用不会误报过期。已同步数据仍可使用。
- 内嵌 U校园支持教材子框架与先开空白弹窗再跳转的学习入口。可见 Portal 可只读接收官方页面已加载的目录和单元进度，更新本地小节、直达链接和任务点。5.0 教材不接受旧版入口，常规同步保留已观察到的 5.0 入口。无需等待目录响应即可用新入口更新已有章节和小节链接，保留本地进度和任务点；尚无明细时使用学习策略和平台教材汇总。启动时通过 `BootstrapData.scoreOverviews` 预载两平台的本地成绩。
- 学习通课程页的 PPT、PDF 和视频子框架跳转不再替换主页面；拦截未授权子框架时保留主页面状态。
- U校园登录窗口直达官方 SSO。用户登录后，StudyNext 自动核验账号并触发首次同步；保留手动确认作为后备，不会将其他账号的数据同步到已绑定的工作区。
- 本机 Agent 接入。独立 stdio MCP / CLI 提供 16 个工具，可离线合并查询学习通和 U校园、按页及页内偏移读取已下载文件文本、搜索已有脱敏索引。桌面主进程通过回环 Bridge 提供实时刷新、批量下载、按需索引和默认关闭的 Agent 笔记写入。U校园的作业详情读取本地摘要，成绩按课程缓存。生产构建生成 `out/mcp/studynext-mcp.cjs`，Windows 打包配置将其放入 `resources/mcp/`。[测试与验证](TESTING.md#2026-12-10v070-发布门禁)
- 学习通 Web Session 只读流式同步与高性能并发引擎：课程（优先纯 HTTP `visit/courses/list`，支持多层下拉菜单与嵌套链接容错解析，杜绝“未命名课程”）、作业（`stucoursemiddle` 走 `net_request` 避开 Electron 45 `session.fetch` 302 中断，含待互评/已互评识别、未提交虚分自愈与安全挑战页检测）、考试（识别明确空态直返）、章节（优先纯 HTTP 小写 `courseid` `studentcourse` 复用 `t/enc/openc`）、学习点、通知（优先纯 HTTP `getNoticeList`）、资料（优先纯 HTTP `stu-datalist?dataId=0` 根列表 + 波次并发展开子文件夹、`object_id` 持久化与分页截断防覆盖保护）、课表（优先纯 HTTP 4 周分块全周拉取、按课程集合签名校验的 6h TTL、分段单双周、放假/调休规则与 `.ics` 导出）；采用无阶段栅栏的流式流水线 + 全局请求并发上限 4 + 逐片短事务落库 + 200ms 节流 `event:chaoxing-sync-data-updated` 推送 + 渲染层单飞修订号防回卷静默刷新（2026-12-02 隔离真号实测全量同步 **9.12s**、0 错误 / 0 警告）。
- 只读课堂活动与 PC `stat2-ans` 成绩/学情统计：独立只读课堂活动监测（今天页课表下方全宽双列汇总卡 + 课程空间“课堂活动”标签 + `Ctrl+K` 检索定位 + 按课程忽略 + 读取不完整告警，绝不提交签到）与官方 PC `stat2-ans.chaoxing.com` 平时分权重、总评、签到出勤率、作业均分与任务点排名面板（`CourseScorePanel`，已通过真实账号只读实测；保留 `showScore:false` 隐藏决定与 0 任务点诚实语义）。
- 作业工作流与本地草稿一键暂存工作台（Homework Submission Workbench）：支持官方页面内编辑、附件上传、草稿保存、提交检测、作业记录、成绩与教师批语读取；新增“准备提交（草稿与附件）”工作台（探测官方作答页题型/模板、本地草稿与附件准备、一键填报暂存至学习通后由用户人工点击“提交”），并兼容学习通真实 `/mooc-ans/mooc2/work/task` → `/work/dowork`（可编辑）与 `/work/view`（已截止/已提交只读）同作业重定向；`TaskDetail` 已收敛为单屏 3 层动作结构（含未截止项行内截止提醒与折叠“更多详情与记录”）。
- 资料中心与下载：按课程合并、文件夹层级与跨子目录搜索、一键按可见资料 ID 分批限流下载（`materials:download-batch`）、下载队列、进度、取消、重试、再次下载、`failure_reason` 分类脱敏持久化、本机文件核验、内嵌预览与 `object_id` 在线 PDF 预览（`ananas/status`）。
- 章节附件（2026-12-10）：通过 `ananas/status` 解析 PDF、PPT、DOCX 等文件的预览地址，复用只读 PDF 弹窗；无预览地址时提供下载或打开所属小节。
- 下载管理：「作业」页提供独立的「下载管理」页签，顶栏常驻入口在普通页面打开全局下载弹窗，在内嵌页切换下载抽屉。学习通内嵌页自动接管符合条件的官方 CDN 下载，不开放 CDN 顶层浏览；U校园内嵌页的原生下载也进入同一队列。内嵌页接管新下载时显示提示并展开抽屉。
- 应用内隔离只读 PDF 预览（2026-12-03）：`materials:fetch-pdf-preview` 由主进程以匿名只读方式拉取字节流（独立于登录 Portal 的官方域白名单，逐跳校验重定向，强制 40 MB 上限与 `%PDF-` 魔数校验），`materials:read-local-pdf` 允许预览已登记的本机 PDF；渲染层通过 blob URL 在隔离 iframe 中只读展示（CSP `frame-src blob:`），不向第三方 CDN 暴露登录 Cookie。
- 个人数据备份与迁移（2026-12-03）：`studynext-backup-v1` JSON 导出学习笔记、手动任务、逾期归档标记与可移植设置（主题、提醒偏移、调休规则、缩放等），严格不含密码、Cookie、Token、学号、学校、本机绝对路径与本机 Agent 笔记写入权限；导入采用非破坏合并（按稳定 ID 去重、跳过重复、恢复归档、合并调休规则），只读历史工作区禁止导入。
- Windows 本地副本同步：`npm run sync:desktop` 可在目标进程退出后镜像目录产物、校验 `app.asar` 并更新当前用户快捷方式和协议。真实 Windows 镜像与系统集成操作未在单元测试中执行。
- 应用内版本更新：打包版默认在启动后静默查询 GitHub Releases，可在设置关闭。顶栏和设置共用更新状态。Windows 打包版可按需下载、查看进度并取消，安装包通过 SHA-256、大小和 MZ 校验后可复用。点击「立即重启并更新」会先保护作业提交和会话，再静默运行 NSIS 安装器并自动启动 StudyNext。开发模式及其他平台提供 GitHub 下载页。
- 首启 5 步动画《快速开始》导览与已截止逾期平台作业归档（`0ee749f`）：新用户按同步、课程空间、作业暂存工作台与快捷键顺序上手；同步与探测自动识别已截止关闭（`submission_closed`），逾期未交平台作业可手动归档到「已截止归档」视图并随时恢复（保留 `status='todo'` 与 `platform_status_kind='not_submitted'`，绝不伪造完成）。
- 全局检索与精准定位（修复 I-08）：`Ctrl+K` 命令面板支持课堂活动分组、嵌套资料目录检索与“导出课表/刷新课堂活动”快捷命令；点击嵌套资料自动切换目录并滚动高亮，点击考试/通知/活动一次性滚动高亮且无陈旧重放。
- 课程学习笔记与复习闭环：课程空间双栏 Markdown 笔记与专注写作（当前工作区内切换标签保留未保存草稿，超出 100,000 字时需删减后再保存）、交互式待办清单、待复习/已掌握状态与置顶、章节/作业/考试/课件双向关联、批语一键复盘、考试一键生成章节复习清单、通知一键转为任务或笔记、今天页待复习笔记卡片、`Ctrl+K` 笔记检索与原生 `.md` 单篇/全科汇总导出。
- 学习通个人工作台通过通用官方网页或扫码登录。`chaoxing:complete-web-login` 核验实时 UID 并加载该账号的 SQLite 工作区。打包版加密存储隔离分区 `persist:studynext-portal` 中的 Cookie，白名单域名的 Session Cookie 最长持久化 14 天。StudyNext 已移除保存密码、自动填充与账号列表。作业暂存遇到会话过期时在当前工作区打开登录窗口。「退出登录 / 切换账号」通过 `chaoxing:logout` 清除会话，返回本机或只读历史工作区。
- 新发布任务附件即时获取（2026-12-05）：`parseHomeworkDetail` 兼容未提交/作答中页面结构且不丢弃已明确提取的附件，`parseTaskAttachments` 扩展支持 UEditor JSON `data`、嵌套容器与学习通文档直链；课程作业详情拉取优先未交/未知/待批阅任务（上限 50 条）；新增单任务按需刷新 `tasks:refresh-detail` 与 `TaskDetail`「刷新题目与附件」入口（打开无附件进行中任务时静默补刷，绕过 5 分钟全量同步缓存）。
- 应用图标与 Windows 安装包资产统一（2026-12-05）：从 `resources/icon.png` 统一派生 `build/icon.png` 与 7 档尺寸 `build/icon.ico`，删除冗余 `build/studynext-shortcut.ico` 与旧学士帽生成代码，`electron-builder.yml` 固定 `win.icon` 与 NSIS 图标配置，`build/installer.nsh` 安装/卸载阶段调用 `SHChangeNotify` 刷新 Windows 壳层图标缓存。
- 系统级 DDL 提醒：进程内调度、Task Scheduler 无头检查（Go 提醒伴侣优先，缺失时回退 `StudyNext.exe --check-reminders`）、失败持久化退避和到期租约恢复、`studynext://task/<id>` 激活、Windows 系统通知设置快捷入口（`ms-settings:notifications`）。
- 工程化、安全诊断与架构健康：GitHub Actions Windows CI、ESLint 9 flat config、打包版 Portal 关闭 `devTools`、设置页一键导出零自由文本固定错误码脱敏诊断包（`diagnostics:export`）、IPC 错误日志脱敏错误码、Playwright `global-teardown.ts` 与 `npm run clean:tmp`；`store.ts`（3,564→432 行）、`CourseWorkspace.tsx`（3,197→864 行）与 `App.tsx`（2,321→1,510 行，拆出 4 个 Hook 与 `TopbarMenus`）完成模块化；移除未使用的 Tailwind 并整合原生 CSS。
- 2026-12-03 架构与卫生：`cookie-api.ts` 2,938→360 行（9 个无环子模块）、`homework-staging.ts` 2,308→967 行、`portal/service.ts` 3,185→1,915 行、`HomeworkSubmissionModal.tsx` 1,893→543 行；`src/` 与 `tests/` 的 23 条 ESLint 警告全部清零，`npm run lint` 固化为 `eslint src tests --max-warnings=0`；删除可证明为死代码/空规则/被完全覆盖的 CSS 块（`styles.css` −74 行、`settings.css` −28 行、`redesign.css` −9 行）；CI 增加后台静默 Playwright E2E 冒烟job（`STUDYNEXT_TEST_BACKGROUND=1`）。
- Studio UI：三顶层标签、1440px 宽屏“今天”页（待交作业置顶、5 条通知、课表下方全宽双列课堂活动）、单屏精简 `TaskDetail`、命令面板、浅/深主题、自由缩放、单双周与防重叠时间轴/调休课表视图。
- Studio 界面细节升级覆盖课程色联动、周课表高亮与当前时间线、学期刻度、作业到期时间线、统一筛选与优先任务卡、本地任务完成动效、悬浮同步进度和宽窗口命令预览，支持系统减少动态效果设置。

## 3. 当前未完成项

U校园 AI 版 5.0 的官方 SSO 登录、刷新凭证续期、教材目录、逐项进度与官方跳转仍待真实账号端到端验收；静默恢复已用模拟官方页面验证。

按优先级记录：

1. 真实 Windows 安装体验验收：使用 `StudyNext-Setup-0.7.1.exe` 验证交互式覆盖安装/卸载、系统通知（含 `ms-settings:notifications` 跳转）与 Task Scheduler 定时触发验收。
2. 真实学习通账号写操作与异常流验收：对一项处于开放期的真实作业执行一次人工最终提交与成绩/批语回读、真实大分页资料页、会话过期/安全验证恢复。
3. 安装包代码签名，以及 Windows 应用内触发的静默升级与自动重启验收。
4. 学习通页面解析随平台改版维护；多教师合班课表展示与大分页资料持续完善。

## 4. 最近验证记录

### 2026-12-11（v0.7.1 全面审计修复、下载管理体验升级与发布验证）

- 下载管理、同步、存储与提醒加固纳入发布候选。Vitest、Go 伴侣检查、后台 Electron 全量 E2E、Windows 打包与产物校验通过；真实平台与安装交互仍按第 3 节验收。详见[最终发布候选验证](TESTING.md#2026-12-11v071-最终发布候选验证)。

### 2026-12-10（v0.7.1 本地发布验证）

- Tag、格式、零警告 lint、类型检查、Windows NSIS 打包、产物校验及发行说明干跑均通过。已静默覆盖安装并核验桌面快捷方式与资源哈希；手动启动与功能验收待完成。未创建标签或发布。[测试记录](TESTING.md#2026-12-10v071-本地发布验证)

### 2026-12-10（v0.7.0 发布门禁）

- Tag 校验退出码 0；Go 伴侣 5 个含测试的包（16 个顶层测试、15 个子测试）全过，伴侣构建成功（7,648,256 字节）。格式、lint（0 错误 / 0 告警）、类型检查、桌面与 MCP 构建均通过。
- Vitest（`--maxWorkers=2`）102 个文件、1,404/1,404 项通过（43.63 秒）；后台 Electron E2E 134/134 项通过（2.6 分钟）。MCP CLI 退出码 0，返回 16 个工具。
- 发行说明干跑退出码 0，验证了 UTF-8 无 BOM、`StudyNext-Setup-0.7.0.exe` 名称与链接、4 条亮点和校验值。未打包、打标签或发布。详见[测试记录](TESTING.md#2026-12-10v070-发布门禁)。

### 2026-12-10（审计加固）

- Go 伴侣、JS 全套验证与后台 Electron 全量 E2E 通过；未打包或发布。[测试记录](TESTING.md#2026-12-10审计加固)

### 2026-12-09（工程加固与 CI 冒烟）

- IPC 保留结构化错误码，U校园忙碌态不再匹配提示文案；本机 Agent Bridge 在校验令牌前验证 `Host`，打包配置启用四项 Electron fuse 加固。
- 格式、lint、类型、单测、构建、MCP CLI 及指定的 4 个 Electron 冒烟文件通过。未运行打包版安装或升级验收。[测试记录](TESTING.md#2026-12-09工程加固与-ci-冒烟)

### 2026-12-09（U校园官方刷新凭证）

- 类型、零警告 ESLint、Prettier、单测、构建和全量 Electron E2E 通过。[测试记录](TESTING.md#2026-12-09u校园官方刷新凭证)

### 2026-12-09（U校园直达 SSO 与自动确认）

- 模拟官方页面验证了直达 SSO、自动确认、首次同步和重启恢复。[测试记录](TESTING.md#2026-12-09u校园直达-sso-与自动确认)

### 2026-12-09（U校园手动同步与会话恢复）

- 类型、ESLint、格式、单测、桌面及 MCP 构建、Electron E2E 全部通过。U校园重启恢复使用模拟平台验证。[测试记录](TESTING.md#2026-12-09u校园手动同步与会话恢复)

### 2026-12-07（只读 MCP / CLI）

- 类型检查、零警告 lint、格式检查、1,075 项单测、2 项 Electron 工作区 E2E 和生产构建通过。独立 Bundle 和 Windows 解包产物均可启动。[测试记录](TESTING.md#2026-12-07只读-mcp--cli)

### 2026-12-05（应用内更新与作业重新登录）

- 类型检查、零警告 lint、全仓格式检查和构建通过。1,005 项单测、7 项指定后台 Electron E2E 和 131 项全量 Electron E2E 全部通过。[测试记录](TESTING.md#2026-12-05应用内更新与作业重新登录)
- 已用模拟安装器验证 NSIS 调用参数、退出顺序和启动失败恢复。真实 Windows 打包版覆盖升级及自动启动仍待验收。

### 2026-12-05（个人工作台登录与退出）

- 类型检查、零警告 lint、全仓格式检查、构建与 970 项单测通过。登录与退出相关的 5 项 Electron E2E 通过，覆盖 A → B → A 的任务隔离和生产路径退出重启。[测试记录](TESTING.md#2026-12-05个人工作台登录与退出)

### 2026-12-05（图标统一、无密码 Web 登录与会话持久化、新任务附件即时获取及真号冷启动复测）

- `npm run format:check`：通过（全仓 Prettier 3.8.1）。
- `npm run lint`：通过（`eslint src tests --max-warnings=0`，0 errors / 0 warnings）。
- `npm run typecheck`：通过（主进程 + 渲染进程）。
- `npm test`：79 文件 / 970 项通过（Vitest 5.1.0，9.66s；新增 `icon-assets.test.ts`、`ipc-web-login.test.ts`、`session-cookies.test.ts` 及解析/工作区回归用例）。
- `npm run test:e2e`：全部 **130/130** 一次通过（36 个 spec，Playwright Electron，2.2m，`STUDYNEXT_TEST_BACKGROUND=1` 静默后台模式；新增官方 Web 登录保留会话并重启加载独立工作区 E2E）。
- `npm run build`：通过；`main 939.72 kB`、`preload 15.59 kB`、`renderer 1,818.88 kB`、`CSS 319.39 kB`。
- **真实学生账号空白冷启动全流程复测（2026-12-05，100% 空白临时配置目录、未在设置保存密码）**：
  - 首轮实测定位并修复：学习通官方登录下发的 20 个认证 Cookie（`UID`/`_uid`/`_d`/`vc3`/`uf`/`cx_p_token`/`p_auth_token` 等）为无过期时间的 Session Cookie，重启即被 Chromium 清空；改为在 `persist:studynext-portal` 加密分区内有界持久化并优雅退出后，复测全链路通过。
  - 冷启动 `local-default` → 点击快速开始「登录学习通」完成官方 Web 登录 → 自动绑定真实 UID、创建专属独立工作区并自动重启 → 自动识别 `authenticated` 并完成首轮全量同步（14 门课程 / 13 门含课表 / 21 项作业 / 18 章节 / 20 条通知 / 230 份资料，`syncState: success`，0 错误 0 警告）。
  - 11 项作业解析到附件（含新发布未交作业附件），在无保存密码状态下通过 `TaskDetail` 成功下载附件（103,495 字节，`completed`）；扫描其余零附件待批阅作业原始 HTML 确认无漏解析附件标记；关闭并二次冷重开后仍直接进入专属工作区且保持 `authenticated`。
- 打包图标核查：已从打包阶段生成的 `StudyNext.exe` 与安装器提取 PE 图标确认均为新原子图标；当前工作区目录因继承历史 Codex 沙箱 `Low Mandatory Level` ACL 导致 `electron-builder` 执行 NSIS 卸载器提取桩触发 `0xC0000142`，正式发版前需在正常中完整性目录执行 `npm run build:win && npm run verify:release`。

### 2026-12-03（v0.5.0 新功能收口 + 架构拆分/CI 卫生 + Windows NSIS 打包签收）

- `npm run format:check`：通过（全仓 Prettier 3.8.1）。
- `npm run lint`：通过（`eslint src tests --max-warnings=0`，0 errors / 0 warnings）。
- `npm run typecheck`：通过（主进程 + 渲染进程）。
- `npm test`：76 文件 / 920 项通过（Vitest 5.1.0，15.32s；新增 `pdf-preview.test.ts` 5 项、`personal-backup.test.ts` 3 项、`update-check.test.ts` 4 项）。
- `npm run test:e2e`：全部 **129/129** 通过（36 个 spec，Playwright Electron，2.1m，`STUDYNEXT_TEST_BACKGROUND=1` 静默后台模式）；新增/更新 `v05-enhancements.spec.ts`（7 项，含“数据与关于”备份/更新区块、preload 新 API 暴露与非白名单 PDF URL 拒绝）和 `overdue-archive.spec.ts`（2 项）。
- `npm run build`：通过；`main 923.58 kB`、`preload 15.32 kB`、`renderer 1,813.87 kB`、`CSS 319.39 kB`。
- `npm run build:win`、`npm run verify:release` 与 `node scripts/verify-packaged.cjs`：**全部通过**。`StudyNext-Setup-0.5.0.exe` `125,487,784` 字节 / `SHA256: AE63DAC25DCE70878EA3657816A9904A2A43646D911684717F789A6FC6113443`；`blockmap` `133,434` 字节 / `SHA256: E0FF09D6A984CA2D7CB067FF5947AC98544F6379B443084D34A6DE1CFBB1383D`，6,048 块校验通过；`release-manifest.json` 12/12 项全绿；打包版 `win-unpacked/StudyNext.exe` `249,295,360` 字节、`app.asar` `54,179,783` 字节，冷启动返回 `{"title":"快速开始 · StudyNext","version":"0.5.0","packaged":true}`。
- 静默后台 E2E 根因修复：Windows 上从未显示的隐藏窗口不推进合成帧，`requestAnimationFrame`/平滑滚动会停滞（实测 500ms 仅 1 帧），导致设置页 scroll-spy 与平滑滚动类断言假失败；后台测试模式改为 0 不透明度 + 鼠标穿透（`setIgnoreMouseEvents(true)`）+ `showInactive()`（跳过任务栏、不拦截桌面点击且不抢焦点），实测 500ms 恢复 160 帧，129 项 E2E 全绿。
- 修复 `today-schedule.spec.ts` 既有夹具歧义（0ee749f 上即可复现）：同一学期标签下混入两个开学日会让 `getSemesterWindow` 的“多数派开学日”启发式在平票时选到旧日期，周次少 1 周；夹具将非未来学期课程统一到当前开学日，断言不变。
- 此前隔离真号全量只读验收基线见 2026-12-02 记录（同 14 课 / 20 作业 / 18 章节 / 47 学习点 / 32 通知 / 230 资料 / 197 活动，全量同步 9.12s，0 console/page error、0 横向溢出）。

### 2026-12-02（真号两轮全量只读验收、作业提交工作台、UX 定稿与 Windows NSIS 打包签收）

- `npm run format:check`：通过（全仓 Prettier 3.8.1）。
- `npm run lint`：通过（ESLint 9 flat config，0 errors）。
- `npm run typecheck`：通过（主进程 + 渲染进程）。
- `npm test`：72 文件 / 899 项通过（Vitest 5.1.0，15.37s；含 `homework-submission.test.ts` 41 项，覆盖同作业 `/work/task` → `/work/dowork`/`/work/view` 兼容重定向与跨作业/未知路径防漂移校验）。
- `npm run test:e2e`：全部 **125/125** 一次通过（Playwright Electron，2.0m；含 `homework-submission.spec.ts` 与 `ux-improvements.spec.ts`）。
- `npm run build`：通过；`main 878.21 kB`、`preload 14.54 kB`、`renderer 1,721.54 kB`、`CSS 281.48 kB`。
- `npm run build:win`、`npm run verify:release` 与 `node scripts/verify-packaged.cjs`：**全部通过**（`StudyNext-Setup-0.5.0.exe` `125,459,142` 字节 / `SHA256: 32251A7E...4EC8`、`blockmap` 6,044 块校验通过、`release-manifest.json` 12/12 项全绿、打包版 `StudyNext.exe` 冷启动与首次引导页截图 `test-results/packaged.png` 视觉无异常）。
- **真实学生账号隔离克隆两轮全页面验收（2026-12-02，未触碰原始 `%LOCALAPPDATA%\StudyNext`，未执行任何远端提交/签到）**：
  - 全量只读同步 **9.12s** 完成，SQLite `PRAGMA integrity_check = ok`；14 门课程（0 门未命名）、20 项作业（0 条未交虚分）、18 章节、47 学习点、32 条通知、230 份资料、197 条课堂活动（14/14 课程完整扫描）；覆盖 1440×920 浅/深色 + 1024×768 紧凑视口全部 9 大视图与核心弹窗，0 console/page errors、0 横向溢出。
  - **验收发现并修复 7 项实机缺陷（已复验闭环）**：
    1. **严重**：学习通真实作业链接 `/mooc-ans/mooc2/work/task` 会 302 重定向到 `/work/dowork`（可作答）或 `/work/view`（已截止/已提交只读），原严格路径比对误报 `HOMEWORK_NAVIGATION_INTERRUPTED`；新增同作业 ID 强绑定的 `isCompatibleHomeworkPath` 并为 `/work/view` 提供明确只读提示，真号探针复验通过。
    2. **高**：`.toast-stack` 与模态遮罩同为 `z-index: 300`，导致弹窗打开时提示被遮罩虚化遮挡；提升至 `z-index: 500`。
    3. **高**：日历时间轴视图周一 `09:09` 作业截止标签与 `08:20–10:00` 课程卡片重叠；将与课表 ±15 分钟碰撞的带时刻任务提升至顶部“截止/考试”轨道。
    4. **中高**：无章节课程的继续学习条错显 `[章节目录]` 且空章节页仍显示失效进度条与搜索框；修正为 `[待交作业]` 直达作业入口并在无章节时隐藏空工具栏。
    5. **中高**：课程空间已批阅/已完成平台作业仍显示空心圆且带矛盾的“已逾期”倒计时标签；替换为绿色完成勾 / 琥珀色待审钟并隐藏非待办项倒计时。
    6. **低**：修正设置页文案笔误（`只读读取` → `只读获取`）与快捷键说明断行孤字。
    7. **打包验证脚本**：修复 `scripts/verify-packaged.cjs` 过时的 `.sidebar-footer` 断言。
  - PC `stat2-ans` 成绩学情复验通过（实测多门课程均正常加载出勤率、平时分权重、总评分数、作业均分与任务点排名）。

### 2026-11-28（实机纯 HTTP 补齐、流式“边读边落库边刷新”与真实账号提速实测）

- `npm run format:check`：通过（全仓 Prettier 3.8.1）。
- `npm run lint`：通过（ESLint 9 flat config，0 errors）。
- `npm run typecheck`：通过（主进程 + 渲染进程）。
- `npm test`：69 文件 / 843 项通过（Vitest 5.1.0，8.81s；`chaoxing-sync-perf.test.ts` 91 项 + `chaoxing-service-perf.test.ts` 54 项）。
- `npm run test:e2e`：全部 118/118 一次通过（Playwright Electron，1.8m）。
- `npm run build`：通过；`main 749.29 kB`、`preload 13.10 kB`、`renderer 1,613.96 kB`、`CSS 247.35 kB`。
- **真实学生账号 Electron 45 端到端提速实测（2026-11-28，内存库只读无副作用）**：冷全量同步（14 课 / 20 作业 / 18 章节 / 20 通知 / 22 周课表 / 230 资料含 3 层递归）**7.97 秒**完成、133 请求、全局并发峰值 4、Portal 浏览器回退 **0/0/0/0/0/0**、0 错误 / 0 警告，**736ms** 首批课程上屏并推送 24 次渐进更新；常规增量同步请求降至 **96**（−28%）、**380ms** 首次更新、零浏览器回退。

### 2026-11-27（学习通数据同步提速与安全加固 + v0.5 全栈功能包与架构重构）

- `npm run format:check`：通过（全仓 Prettier 3.8.1）。
- `npm run lint`：通过（ESLint 9 flat config，0 errors）。
- `npm run typecheck`：通过（主进程 + 渲染进程）。
- `npm test`：69 文件 / 820 项通过（Vitest 5.1.0；新增 `chaoxing-sync-perf.test.ts` 75 项与 `chaoxing-service-perf.test.ts` 47 项，完整覆盖纯 HTTP 快路径、全局 ≤4 请求限流、单轮独立中止与 WAF 9010 止损、逐跳重定向白名单、同操作绑定鉴权、课程集合签名课表 TTL、终态作业无损跳过、资料分页截断防覆盖与 Portal 目标帧空态早停）。
- `npm run test:e2e`：118/118 通过（Playwright Electron；全量跑中 `views.spec.ts` 因焦点竞争出现 1 次瞬态缩放校验失败，单独重跑 4.4s 1/1 通过）。
- `npm run build`：通过；`main 731.21 kB`、`preload 12.95 kB`、`renderer 1,611.99 kB`、`CSS 247.35 kB`。
- **真实学生账号本地实测（2026-11-27，v0.5.0）**：
  - 既有本地 SQLite 工作区备份后无损迁移并通过 `PRAGMA integrity_check = ok`，`downloads.failure_reason`、`materials.folder_*`、`materials.object_id`、`course_activities`、`course_activity_scans`、`course_activity_ignored`、`study_notes`、`entry-pan` 全部自动生效。
  - 全量同步：`authState=authenticated`、`transport=session_fetch`、`lastOutcome=success`（0 错误、0 警告）；同步 14 门课程、20 项作业、18 个章节、47 个学习点、29 条通知、13 门课 44 节周课表；资料由 59 条递归扩展至 **230 条**（30 个文件夹、最深 3 层、147 份子目录文件、24 个子目录），课程空间文件夹面包屑交互无报错无溢出。
  - 只读课堂活动：14/14 门课程扫描成功（0 不完整），拉取 197 条真实活动（13 条进行中、184 条已结束），按课程忽略开关往返正常。
  - **PC `stat2-ans` 成绩构成与学习统计实测通过**：优先走官方 PC `/study-data/index`（提取 `pEnc`）→ `/stat2/study-data/{score,job,work,sign}`（补齐 `Content-Type: application/x-www-form-urlencoded; charset=UTF-8`），实测 3 门真实课程全部拿到 100% 权重构成、总评分数（`24.25`、`6.3`、`0`）、签到出勤率（`88.89%` 8/9、`100%` 9/9、`100%` 14/14）、作业均分与任务点排名，0 任务点课程诚实提示不适用而非伪造 0%。
  - Cookie-only 协议实测：`ananas/status/{objectId}` 通过生产 IPC 返回真实 PDF 预览链接（`https://s3.cldisk.com`，实测 2 页与 87 页课程文档）；`courseapi/msg-list` 返回 HTTP 200；移动端 `gas/clazz` 返回 403 并自动逐课回退 PC HTML 章节解析。
  - 未覆盖（仍待后续验证）：真实作业提交与成绩/批语回读、真实大分页资料页、会话过期/安全验证恢复、真实 Windows NSIS 安装/升级/卸载与 Task Scheduler 定时触发。

### 2026-11-26（N-001 课程学习笔记与复习闭环）

- `npm run format:check`：通过（全仓 Prettier 3.8.1）。
- `npm run typecheck`：通过（主进程 + 渲染进程）。
- `npm test`：53 文件 / 454 项通过（新增 `markdown.test.ts` 与 `notes.test.ts`）。
- `npm run test:e2e`：全部 112 项通过（含新增 `study-notes.spec.ts` 与 `responsive.spec.ts` 学习笔记无溢出校验）。
- `npm run build`：通过。

### 2026-11-25（仓库卫生清理）

- `npm run typecheck`：通过。
- `npm run build`：通过；`main 463.62 kB`、`preload 11.04 kB`、`renderer 1,383.46 kB`、`CSS 407.90 kB`。
- `npx playwright test tests/e2e/views.spec.ts`：1/1 通过，刷新 `docs/screenshots/v0.5` 关键截图。
- `npm test -- --run`：51 文件 / 444 项通过（Vitest 5.1.0，约 4.9 秒）。
- 全量 `npm run test:e2e`：110/110 通过（1.7 分钟）。
- `npm run format:check`：通过（全仓 Prettier 3.8.1）。

### 2026-11-22（历史基线，来自 git 历史中的 v0.5.0 测试记录）

- `npm run typecheck`：通过。
- `npm test -- --run`：37 文件 / 317 项通过。
- `npm run test:e2e`：84/84 通过（约 1.4 分钟）。
- `npm run build`：通过；`main 408.63 kB`、`preload 10.49 kB`、`renderer 1,154.29 kB`、`CSS 241.51 kB`。
- `git diff --check`：通过。
- 未覆盖：真实 Task Scheduler 定时触发、真实通知、安装器安装/升级/卸载、睡眠/权限/SQLite 锁。

### 2026-11-12（真实账号部分验收，来自 git 历史中的 v0.5.0 验收记录）

- 用户本人真实学生账号：登录态 `authenticated`；课程、作业、截止时间、`source_url`、课表落库；连续同步不重复。
- 未验证：未登录识别、会话过期、安全验证、断网降级。
- 该结果仅证明当时链路可用，不代表最新代码或所有账号环境通过。

## 5. 发布前检查清单

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run test:e2e`
- [ ] `npm run build`
- [ ] `npm run build:win`
- [ ] `npm run verify:release`
- [ ] 真实 Windows 安装/覆盖升级/卸载
- [ ] 真实学习通账号全流程验收
- [ ] 安装包签名与更新策略确认

## 6. 文档与仓库状态

- 2026-11-25 完成仓库卫生清理：删除历史过程报告与重复文档，合并学习通/提醒/测试文档，保留当前关键截图。
- 2026-11-26 将仓库整理为公开的 `xiaomai1011/StudyNext`，完善 README、仓库描述、主题标签与项目元数据。
- 文档入口见 [README.md](../README.md) 的“文档导航”一节。
- 不要把账号、密码、Cookie、Token 或真实用户数据提交到仓库；迁移或清理数据前先备份。
- 新增功能或改变架构时，同步更新 [ARCHITECTURE.md](ARCHITECTURE.md)、[FEATURE_MAP.md](FEATURE_MAP.md)、[TESTING.md](TESTING.md) 与本文件。
