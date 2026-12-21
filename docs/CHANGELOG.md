# Changelog

> 本文件记录版本级变更。历史条目中的测试数字是当时基线；当前基线与测试命令见 [TESTING.md](TESTING.md)。

## v0.8.2 — 2026-12-21

### 学习通安全验证闭环修复

- **学习通真实安全验证页捕获与防误判**：各学习通同步入口在触发 `BLOCKED` 时捕获真实安全验证地址（`challengeUrl`，经学习通官方 HTTPS 白名单校验；POST JSON 接口自动回退到可浏览的官方课程页），并收紧反爬响应识别，正常业务页面仅在脚本中被动包含 `antispiderShowVerify` 时不再误触发风控。
- **安全验证期间暂停自动同步与保留缓存**：触发学习通安全验证后自动暂停后台定时同步与自动重试，保留上次完整同步数据与 `challengeUrl`（常规 `/base` 登录态探测不再覆盖清除），直到本人手动完成验证并成功同步或重置会话后自动恢复。
- **内嵌 Portal 引导条与全应用「重试同步」闭环**：在「今天」、作业清单、设置页的「去学习通处理验证」操作直达捕获到的真实验证页（或官方课程页，不再落回 `i.chaoxing.com/base`）；内嵌 Portal 顶部新增安全验证引导条（`PortalVerificationBanner`），并配套各处「重试同步」按钮，完成人机验证后一键恢复同步。

## v0.8.1 — 2026-12-18

### 提醒引擎修复与主页展示升级

- **修复已提交 / 待批阅作业仍触发 DDL 提醒**：统一 Electron 提醒调度器（`src/main/notifications/scheduler.ts`）、SQLite 投递与重试层（`src/main/storage/domain/deliveries.ts`）、平台同步清理逻辑（`src/main/storage/domain/tasks.ts`）与 Windows Go 离线提醒伴侣（`companion/reminder-go`）的可操作任务判定，对齐界面层 `isTaskActionable`，排除 `submitted` / `pending_review` / `reviewed` / `done` 状态；同步转为已提交或待批阅时立即清理旧重试队列，页面探测发现已关闭作答时立即刷新系统级触发器；Go 伴侣自动检测 `platform_status_kind` 列以兼容旧库只读预览。
- **主页 README 与视觉展示升级**：重构项目主页 README，新增 10 秒循环高光 WebP 首屏动图、支持 GitHub 深浅模式自适应切换的 `<picture>` 画廊与 9 张 2× Retina 截屏（含全新深色 `Ctrl+K` 命令面板截屏）。

## v0.8.0 — 2026-12-16

### 多校教务系统（只读）与脱敏 DOM 骨架

- **四大教务厂商只读接入**：新增教务适配器注册表（`src/main/integrations/jwxt/registry.ts`）与统一 `JwxtModulePayload` 契约。正方新教务（ZFSoft）为真机实测稳定适配，自动只读同步课表、成绩与加权 GPA、考场座位、培养方案学分进度、教务通知与学籍概览 6 模块；强智（QZData）、青果（Kingosoft）、树维（EAMS）提供实验性只读自动读取；未命中厂商或页面魔改时降级到通用教务网页「抓取当前页」手动只读抓取。
- **只读端点与表单白名单**：教务请求受只读端点白名单、受控表单字段与 HTTP 方法约束，沿用隔离分区 `persist:studynext-jwxt`、工作区归属标记与显式信任的校园 SSO / WebVPN 域名；支持直连与统一认证入口、登录后自动关窗并触发首次只读同步。
- **官方数据合并与隐私遮罩**：官方课表与成绩按稳定 ID 与课程链接（自动 / 手动 / 未关联）并入本地工作区，不覆盖非教务来源的课表；考场信息补充校区、教室与座位号；成绩单支持加权 GPA、培养方案进度与**成绩 / 绩点隐私遮罩**（`jwxtHideGrades`），同步合并使用并集语义，不用分页抓取覆盖完整缓存。
- **脱敏 DOM 骨架导出**：新增 `src/main/integrations/jwxt/skeleton-redactor.ts`，将当前教务页面剥离为仅含表单字段名、表头、导航路径与形状占位符的骨架 JSON 及 Issue Markdown；姓名、学号、分数、学校域名、Cookie/Token 与表格数据值全部擦除，配套 `.github/ISSUE_TEMPLATE/` 下的教务适配与平台接入模板，方便外校同学零隐私泄露提交适配请求。

### 扩展学习平台与统一 6 平台设置入口

- **五大扩展平台只读连接器**：新增 `src/main/integrations/external/`，接入雨课堂（长江 / 荷塘专业版 / 标准版 / 校内私有域）、Canvas LMS（官方 REST API v1 + Personal Access Token / 隔离窗 SSO）、中国大学MOOC、智慧树与在线 `.ics` 日历订阅。所有适配器使用独立只读端点白名单与低频限流，严禁刷课、代签、代答或自动提交。
- **统一 6 平台入口**：在「设置 → 账号与同步」将学习通与学校教务确立为核心双底座，把 U校园 AI 版 5.0、雨课堂、Canvas LMS、中国大学MOOC、智慧树、在线 `.ics` 订阅统一收敛到单一第三方平台目录；支持多平台同时接入与独立隔离分区，未接入平台保持零界面打扰。
- **Token 加密与多平台同步聚合**：Canvas Token 使用 Electron `safeStorage`（OS 加密）以密文存入工作区元数据，系统加密不可用时拒绝保存；扩展平台数据按 11 种 `DataSource` 来源隔离汇总与筛选。`src/shared/platform-sync.ts` 统一多平台同步进度汇流，顶栏支持一键聚合同步与取消。

### 视觉与交互升级

- **Morning / Midnight Opal 视觉与 9B 图标**：上线 9B 钛金微孔半调图标（重绘 `resources/icon.png` 与全尺寸 `build/icon.ico` / `icon.png`），并修复 Windows 11 任务栏 AUMID 显示（打包版与开发版分别使用稳定 AppUserModelID）。
- **双栏精读通知中心**：重写通知中心为列表 + 阅读区双栏工作台，支持搜索、未读 / 类型筛选、同名教学班消歧、持久化已读状态与一键转任务 / 笔记。
- **全宽课程画廊与可折叠侧栏**：课程空间升级为全宽课程画廊、可折叠分组侧栏与课程总览 Bento；新增午夜 00:00 前夜截止提醒，在「今天」、课表、作业与任务详情中区分今晚与明晚截止。
- **冷启动实景交互剧场**：5 幕《快速开始》升级为无框悬浮交互剧场，包含连接星座、今天、课程、作业与快捷场景，并增加教务 / 第三方平台直达引导；支持键盘、焦点管理、`prefers-reduced-motion` 与嵌入 / 弹窗两种形态。
- **一键脱敏反馈中心**：新增全应用「问题反馈与提 Issue」弹窗（`FeedbackModal`），提供 4 类场景预设、零隐私环境胶囊、诊断 / 脱敏骨架导出入口与一键跳转 GitHub Issue 模板，表单内容始终留在本机。

### 架构减负与安全加固

- **CSS 两层零翻转架构**：全仓样式统一经 `src/renderer/src/ui/layers.css` 的 `@layer legacy, redesigned;` 引入，禁止组件裸 import `.css`；新重构样式表进入 `redesigned` 层，移除 `html[data-theme]` / `.app-shell.studio-shell` 等抢权重写法。
- **机械化架构守卫**：新增 `scripts/check-architecture.cjs` 与 `npm run check:arch`，校验新增 TS/TSX ≤800 行、CSS ≤1050 行、存量超限文件棘轮只减不增、CSS 分层与禁止裸 import，并接入测试与 CI 门禁。
- **拆分巨型单文件**：继续拆解 `src/main/ipc.ts` → `src/main/ipc/`、`src/main/portal/download-manager.ts`、`src/renderer/src/pages/dashboard/`、`src/renderer/src/hooks/useAppNavigation.ts` 与 `src/shared/command-search/`，降低单文件复杂度并便于并行维护。
- **依赖与登录闭环加固**：升级 `zod` 至 4.3.5 消除高危依赖告警；新增 `src/main/portal/login-session-watcher.ts` 统一登录门检测、多框架登录页识别、登录成功后自动关窗与首次同步闭环，覆盖教务与扩展平台的隔离登录窗。
- **MCP 新增显式授权学业汇总工具**：独立 stdio MCP / CLI 增至 17 个工具，新增 `studynext_get_academic_summary` 读取缓存中的教务成绩、加权 GPA 与培养方案学分进度；默认关闭，仅在「设置 → 教务系统」显式开启 `jwxtAllowAgentAcademicRead` 后可用，只读工作区与未授权状态一律拒绝。

## v0.7.1 — 2026-12-14

- **今天工作台与课程空间升级**：「今天」页新增近 7 天学习节拍卡片（`TodayRhythmCard`）、桌台问候与清零微语、未来负载预告与近期出分回声；「课程空间」新增带建筑／纸艺几何底纹的课程画廊和课程总览 Bento 面板，自动去重合并平台重复排课（`deduplicateCourseSchedule`）。精修全站排版，统一只读工作区的能力判断（`workspace-capabilities`）。
- **交互状态与草稿保护加固**：作业准备区以事务性串行写入清空草稿，关闭前将待写入的修改刷盘（`draft-writes`）；统一防止 Portal 请求竞态（`portal-request`），并补齐多项渲染层交互回归测试。
- **章节资源下载、MCP 扩展与发布校验加固**：学习通章节附件优先下载原文件（`fetchChapterResourceDownloadUrl`），防止并发和同名文件冲突。MCP 支持 `chapter_resource` 批量下载与文本读取、笔记 `expectedRevision` 乐观锁，并以 `bridge_offline` 明确报告 Bridge 离线。`isSqliteBusyError` 统一识别 SQLite 扩展忙锁码，加固个人备份、快照导入、提醒调度与文档提取。`release-manifest.json` 记录 `extraResources` 中 `studynext-mcp.cjs` 与 `studynext-reminder.exe` 的大小和 SHA-256；`verify:release` 核验这两项，并校验提醒伴侣的 MZ 头。
- **文档体系精简收口**：将分散的历史状态、功能清单、问题追踪与单点说明整合进 `AGENTS.md`、`README.md`、`docs/ARCHITECTURE.md` 与 `docs/TESTING.md`。

- **前端交互与亮点体验**：
  - **作业草稿与暂存微标签**：「今天」、作业清单与课程作业行内实时展示「已存草稿」「已存草稿 · N 附件」「已暂存待提交」微胶囊，点击直达作业提交准备区。
  - **升级版 `Ctrl+K` 命令面板与 `?` 快捷键速查**：右侧预览面板补齐课程进度条、作业草稿状态、题干/笔记摘录与关联笔记数；空查询按工作区置顶「最近访问」（前 3 项），支持 `Ctrl+Enter` 次要快捷动作；任意非输入态按 `?` 打开深浅色质感快捷键速查弹窗。
  - **智能课表细节**：新增待交作业与上课时间段冲突提醒（「上课时截止」/「下课即截止」，遵循本地放假停课与调休规则）；月视图新增顶部课程色点图例、停课/调休角标及日格悬停/聚焦预览浮卡。
  - **任务详情一键「复制提醒」**：支持一键复制 `【课程名】任务标题｜截止时间` 文本用于小组群提醒。
- **前端缺陷修复与视觉打磨**：切换课程页签不再丢失未保存/保存失败的笔记草稿并提前拦截超长内容；未改截止时间时原样保留 ISO 且不把「待确认」占位值改写为真实时间；统一学习通与 U校园平台任务删除/完成权限；修复课程侧栏来源筛选零结果消失与归档作业仍计入待交的问题；`.ics` 导出按当前所选学期过滤；修复作业准备区关联笔记菜单 `Esc` 与弹窗打开时 `Ctrl+K` 焦点冲突；调休保存失败保留表单并在只读工作区禁用写入；修复「今天」页专注写作布局、深色 `inert` 顶栏按钮灰化、待审核与考试分数胶囊字号居中比例、中文最小 11px 字体底线与 WCAG AA 对比度。
- **免提权桌面同步**：新增 `npm run sync:desktop`（`scripts/sync-desktop.cjs`），免 UAC 弹窗将 `release/win-unpacked` 镜像同步至 `D:\StudyNext` 并校验 `app.asar` SHA-256 及更新当前用户桌面/开始菜单快捷方式与 `studynext://` 协议。
- **学习通章节预览**：`studentstudy` 区分 `will-redirect` 主帧与子帧，放行官方 `*.cldisk.com` 子框架重定向；保留预览页原有 `Referer`，将官方 HTTP 子资源原地升级为 HTTPS，复用视图时忽略 `ERR_ABORTED`。
- **修复章节附件预览**：PDF、PPT、DOCX 等附件通过 `ananas/status` 打开应用内只读 PDF 预览；无法预览时提供下载或回退到所属小节，不再打开会返回 404 的 `p.ananas.chaoxing.com/star3/origin/*.pdf` 链接。
- **修复 U校园 会话误过期**：跨子域 SSO 换票成功时保留会话；内存刷新凭证失效时优先读取内嵌官方页的最新凭证，再尝试静默恢复。在内嵌页重新登录后自动复验会话。
- **U校园 5.0 双壳支持**：兼容 `/_ipublishpc_default/pc.html`（校验 `sourceCallBackUrl` 与路由参数）与旧版 `/_explorationpc_default/pc.html`。`course-v3:` 课程不再锁定旧壳；尚未采集到 5.0 路由时回退到 `uai.unipus.cn/app/cmgt/resource-detail/...`，并持久保留被动采集到的 5.0 路由。U校园分区将官方域的 HTTP 请求原地升级为 HTTPS。
- **今日首页角标去重**：「等待批阅」全部为待审核时仅显示「N 项待审核」；混合状态显示「M 项待审核」和「共 N 项」。
- **内嵌下载与全局下载管理**：学习通内嵌页的官方 CDN 下载由应用接管，从下载 URL、`Referer` 或响应的 `Content-Disposition` 还原文件名（含中文）；不开放 CDN 顶层浏览，仍拦截未知第三方域。U校园原生下载并入同一队列。「作业」页新增「下载管理」页签，顶栏常驻入口可打开全局弹窗；在内嵌页接管新下载时自动提示并展开抽屉。
- **存储与提醒可靠性**：SQLite 可写启动以 `BEGIN IMMEDIATE` 原子迁移并记录 `PRAGMA user_version`，保留未变索引，WAL 切换遇忙重试。无头提醒只读解析工作区注册表，不消费账号切换请求；历史只读库经 `VACUUM INTO` 生成临时副本，校验后原子发布。个人备份按课程区分手动任务。Electron 与 Go 在写锁内复验提醒资格，支持 60 秒租约恢复和原子失败退避；前台调度器等待系统通知结果，并隔离应用内广播失败。
- **下载所有权、同步与导入导出**：网络下载独占创建 `.part` 文件、发布不覆盖，共用两个实际传输槽位；Windows 路径预留忽略大小写并清洗保留设备名，保护活跃的原生下载，统一跟踪各 Portal 分区的上传重定向。本地资料改为按资料 ID 点查，不再遍历全表，并区分文件缺失与暂不可用。学习通课程超 60 门截断时不推进 `lastCompleteSyncAt`，课堂活动扫描遇 HTTP 429 或会话过期时停止。快照按同名课程配对并转义合并键以防碰撞；U校园课件根地址与主 API 解耦，分页按唯一条目去重。CSV/ICS 严格处理非法日期、带引号的 `TZID` 和 `VALARM` 嵌套；学期周次按日历日计算，ICS 导出使用无损的确定性 UID。
- **草稿保护、课表与预览**：笔记保存失败时按修订号保留草稿、提供行内重试，整课导出叠加实时草稿，键入时不重算列表摘要。章节预览用意图令牌防止慢请求覆盖新操作；周课表裁剪跨边界课程并单列时段外课程。PDF 弹窗经 `createPortal` 复用统一焦点陷阱，PDF/Markdown 打开外链失败时明确提示。Agent 笔记写入核验 `examId`/`materialId`，同文件提取合并且全局并发上限为 2。发布校验仅读取 2 字节 MZ 头，并以 1 MiB 分块计算文件哈希。

## v0.7.0 — 2026-12-10

### 本地 Agent Bridge、MCP 与学习资料

- 新增回环 Agent Bridge 和独立 stdio MCP / CLI 共 16 个工具。桌面端关闭时可离线查询双平台课程、任务、作业题干摘要、成绩、资料、考试与通知；桌面端在线时可刷新数据、查看下载状态与完成事件，并按资料 ID 批量限流下载课件。
- 支持 PDF、PPTX（按幻灯片实际顺序提取，含备注）、DOCX 和纯文本的分页提取、缓存与页内续读；搜索使用脱敏 FTS5 中文全文索引。提取限制页数、字符数及 ZIP 解压规模。
- Agent 学习笔记回写默认关闭，仅允许修改 Agent 来源且未手动编辑的笔记。权限不随个人备份携带；外部更新实时同步到界面，笔记页用单色 `MCP` 角标标明来源。

### 多平台工作区与 U校园 AI 版 5.0

- 学习通为主平台，U校园从设置按需接入。官方 SSO 登录后自动识别账号，重启后可通过隔离浏览分区恢复会话；凭证失效或遇到安全验证时保留已同步数据。默认手动同步，可为已验证会话开启后台自动同步。
- 支持官方教材子框架及空白弹窗跳转，仅被动读取页面已加载的教材小节和单元进度。后续同步缺少明细时保留已采集的数据；尚无明细时显示学习策略与平台汇总。
- 课程、作业、成绩与通知汇总并支持来源筛选；启动时预载两平台已缓存的成绩概览。支持 U校园作业本地摘要与受控暂存，最终提交仍由用户在官方页面确认。

### 安全、发布与架构

- 生产包启用 4 项 Electron fuse。IPC 使用权威结构化错误码；Bridge 校验回环 `Host` 和实时学习通 UID，MCP stdio 限制帧大小与并发并处理输出背压。
- Electron/MCP/Go 均核验数据库规范路径以防符号链接及 NTFS Junction 逃逸。隔离运行不注册协议、开机启动或计划任务，不自动查更，下载留在隔离数据目录。
- Windows 发布自动构建 Go 伴侣和 NSIS 安装包，发布前严格校验 Tag、运行 Go 与 JS 门禁及 MCP/Electron 冒烟测试，上传安装包和校验产物。
- 无环拆分 `src/mcp/tools/`、`src/main/integrations/chaoxing/service/` 和设置页面；清理 225 条被覆盖的 CSS 声明，并统一应用、安装器和托盘品牌资产。

## v0.6.0 — 2026-12-06

### 苹果式极简全站视觉重塑（Wave 1 – Wave 4）

- **全站材质与几何秩序重塑**：确立浅色「雪花石膏底面 + 陶瓷白卡片」与深色「深黑曜石底面 + 阳极氧化顶边微光」双主题体系；落地同心圆角阶梯、按压微压反馈、macOS 液态毛玻璃浮层与弹性展开、6px 极细半透明滚动条，以及悬停显露的静谧次级行操作。
- **Apple Calendar 级日历与课表家族统一**：周课表、日视图、月视图与时间轴全面统一为单层 16px 陶瓷/黑曜石整板，内置统一凹槽步进器、缎面课程色块 + 6px 课程色点 + `oklab` 深色协调字色、钴蓝今日徽章、1px 当前时间细针、哑光幽灵态已完成截止芯片与同课程全周悬停聚光灯；今日首页课程丝带与周课表视觉完全同源。
- **高频学习工作台精修**：顶栏与作业/课表/课程空间/笔记切换器统一为 macOS 凹槽分段滑块；新增 13px 行内 SVG 倒计时微环、双栏实时预览 `Ctrl+K` 命令面板、准考证式考试卡片、36×36 SVG 成绩环与教师批语引用卡片、Pages/Craft 风格作业暂存写作台、4px 圆弧章节进度条、Finder 风格课件类型色标及 Apple System Settings 偏好设置页。

### Go 超轻量化后台提醒伴侣引擎（`studynext-reminder.exe`）

- 新增纯 Go、零 CGO 模块 `companion/reminder-go/`（基于 `modernc.org/sqlite` + WinRT Toast），编译产物 `studynext-reminder.exe` 仅 **7.28 MiB**（实测单次 SQLite 检查耗时 **33 ms**），随 `electron-builder` 的 `extraResources` 自动打包分发。
- `SystemReminderService` 优先将 Windows 计划任务注册至 `studynext-reminder.exe`，与主应用共享 WAL 数据库、精确复刻 `taskId:ruleId:dueAt` 去重键、30 分钟补发窗及 1m/5m/15m 有界重试策略，并按当前 Windows 会话 ID 自动避让已运行主程序；伴侣缺失时无缝回退原有 `StudyNext.exe --check-reminders`，并在设置页展示引擎状态。

### 核心架构模块化拆解与全量验证

- 将 `src/main/integrations/chaoxing/parsers.ts`（1,742→49 行 + 7 模块）、`adapter.ts`（2,718→634 行 + 6 模块）及 `src/renderer/src/App.tsx`（1,862→1,226 行 + `app-shell/` 3 模块）拆分为无循环依赖的清晰子模块。
- **验证（2026-12-06）**：`go test -v ./...`（**12/12 通过**）、`npm run format:check`、`npm run lint`（`--max-warnings=0`）、`npm run typecheck`、`npm test`（**80 文件 / 1,014 项通过**）与 `npm run test:e2e`（**131/131 全部通过**）。

## v0.5.0 — 2026-12-05

### 应用内更新与学习通重新登录（2026-12-05）

- 启动后可静默检查 GitHub Releases。顶栏与设置提供下载进度、取消下载、发布页和重启安装操作。Windows 打包版支持经 SHA-256 校验的 NSIS 静默升级，安装完成后自动启动 StudyNext。
- 自动检查偏好可在「数据与关于」关闭，随个人备份导入导出。缺少该字段的旧备份默认开启。
- 学习通登录入口适用于各学校，作业暂存发现会话过期时直接在当前工作区打开登录窗口。

### 个人工作台登录与退出（2026-12-05）

- StudyNext 统一使用学习通官方网页或扫码登录，移除了本地密码存储、自动填充、自动登录和已保存账号列表。登录状态通过隔离 Chromium 分区中的会话 Cookie 跨重启保留。
- 「退出登录 / 切换账号」清除会话并在需要时重启至安全工作区。重新登录按平台 UID 加载对应 SQLite 数据库，原账号任务和设置可在下次登录时继续使用。
- 会话失效时，自动同步和作业暂存提示用户重新登录官方页面。

### 图标彻底统一、无密码 Web 登录与会话持久化、新任务附件即时获取（2026-12-05）

- **旧图标残留彻底清理**：从规范原子图标 `resources/icon.png` 统一派生 `build/icon.png` 与 7 档尺寸 `build/icon.ico`，删除未引用的冗余文件 `build/studynext-shortcut.ico`，移除 `scripts/generate-icons.py` 中的旧学士帽绘制代码；`electron-builder.yml` 显式固定 `win.icon` 与 NSIS 安装/卸载图标配置，`build/installer.nsh` 在安装与卸载末尾调用 `SHChangeNotify` 刷新 Windows 壳层图标缓存，并新增 `tests/unit/icon-assets.test.ts` 防回归。
- **消除快速开始 Web 登录与设置账密的设计矛盾**：解耦「已验证的学习通账号身份」与「设置页可选保存的加密密码」；新增 `chaoxing:complete-web-login` IPC 与 `resolveVerifiedStartupAccount`，用户在快速开始或登录弹窗完成官方网页/扫码登录后自动核验实时 UID、创建/切入按 UID 隔离的 SQLite 工作区、在重启后自动确认登录态并立即发起首轮同步；同步、单课重试、作业附件下载与草稿暂存均不再要求先在设置页保存密码。
- **修复学习通 Session Cookie 重启丢失**：真号首次冷启动实测发现学习通核心登录 Cookie 均为无过期时间的 Session Cookie，重启或关闭应用即失效；新增 `src/main/portal/session-cookies.ts`，仅在主进程内对学习通白名单域名的 Session Cookie 于 Chromium 加密隔离分区 `persist:studynext-portal` 赋予 14 天有界 TTL 并 `flushStore`（保留 host-only/domain 语义、不落任何明文文件、清除会话即全量销毁），打包配置启用 `electronFuses.enableCookieEncryption: true`，重启退出改为优雅 `app.quit()`（含超时兜底）。
- **新发布任务附件即时获取**：修复 `parseHomeworkDetail` 因未提交作业页缺少“作业详情”字样导致已解析附件被重置为 `unread` 丢弃的问题；增强 `parseTaskAttachments` 兼容 UEditor JSON `data`、嵌套容器（`attachNew`/`attach-item`/`attach_file`）、单引号属性与学习通文档直链；课程详情拉取按作业状态优先未交/未知/待批阅任务（上限提升至 50 条）；新增单任务按需刷新 `tasks:refresh-detail` 与 `TaskDetail`「刷新题目与附件」按钮（打开无附件的进行中作业时静默拉取最新详情与附件，绕过 5 分钟全量缓存）。
- **验证（2026-12-05）**：`npm run format:check`、`npm run lint`（`--max-warnings=0`）、`npm run typecheck`、`npm test`（**79 文件 / 970 项通过**）、`npm run test:e2e`（**130/130 全部通过**）与 `npm run build` 全部通过；真实学习通账号 100% 空白冷启动全流程（无保存密码 Web 登录 → 自动重启切入独立工作区 → 自动首轮全量同步 14 课 / 21 作业 / 230 资料 → 新任务附件下载 → 二次冷重开保持登录态）复测通过。

### 应用内 PDF 预览、个人数据备份、更新检查与工程/架构收口（2026-12-03）

- **应用内隔离只读 PDF 预览（`b5c8498`）**：新增 `materials:fetch-pdf-preview`，由主进程独立于登录 Portal、以匿名只读方式拉取字节流（官方域白名单 + 逐跳重定向校验 + 40 MB 上限 + `%PDF-` 魔数校验），渲染层通过 blob URL 在隔离 iframe 中只读展示；已登记的本机 PDF 经 `materials:read-local-pdf` 预览，不向第三方 CDN 暴露登录 Cookie。
- **个人数据备份与迁移（`b5c8498`）**：新增 `studynext-backup-v1` JSON 导出与非破坏合并导入，覆盖学习笔记、手动任务、归档状态与可移植设置（主题、提醒偏移、调休规则、缩放等），严格排除密码、Cookie、Token、学号、学校与本机绝对路径；按稳定 ID 去重、重复项跳过并汇总，只读历史工作区禁止导入。
- **手动 GitHub Release 更新检查（`b5c8498`）**：设置页经 `app:check-update` 只读查询最新公开 Release，进行语义化版本比较（正式版高于同号预发布版）并仅接受项目 Release 前缀链接；不后台下载、不自动安装。
- **首启 5 步动画《快速开始》与逾期归档（`0ee749f`）**：新用户按同步、课程空间、作业暂存工作台与快捷键顺序上手；同步与探测自动识别已截止关闭（`submission_closed`），逾期未交平台作业可手动归档到「已截止归档」并随时恢复（保留 `status='todo'` 与 `platform_status_kind='not_submitted'`，绝不伪造完成状态）。
- **静默后台 E2E 模式（`0ee749f`）**：设置 `STUDYNEXT_TEST_BACKGROUND=1` 后，Playwright 启动的 Electron 窗口以 0 不透明度、鼠标穿透、跳过任务栏且不抢焦点的方式运行，既不弹窗也不拦截前台点击，同时正常推进渲染帧，使平滑滚动与动画断言可稳定复现。
- **工程与架构收口（`b5c8498`）**：`npm run lint` 固化为 `eslint src tests --max-warnings=0` 并清空全部 23 条警告；CI 增加后台静默 Playwright E2E 冒烟 job；完成 4 个单体拆分（`cookie-api.ts` 2,938→360 行、`homework-staging.ts` 2,308→967 行、`portal/service.ts` 3,185→1,915 行、`HomeworkSubmissionModal.tsx` 1,893→543 行）并清理可证明无效的死 CSS。
- **验证（2026-12-03）**：`npm run format:check`、`npm run lint`（`--max-warnings=0`）、`npm run typecheck`、`npm test`（**76 文件 / 920 项通过**）、`npm run test:e2e`（**129/129 全部通过**）、`npm run build`、`npm run build:win`、`npm run verify:release`（12/12 校验全绿）与打包版 `StudyNext.exe` 冷启动验证全部通过。

### 作业提交工作台、今天页/任务详情 UX 改版与真号两轮验收修复（2026-12-02）

- **本地草稿与一键暂存工作台（Homework Submission Workbench）**：新增主进程作业探测与暂存引擎（`src/main/portal/homework-staging.ts`）与渲染端交互工作台，支持自动探测学习通作答页题型/输入框、关联本地学习笔记草稿与附件、一键填充并暂存至官方页，最终提交按钮始终交由用户人工确认。
- **今天页与任务详情视觉精简**：`Dashboard` 扩展至 1440px 宽屏，将“待交作业”置于“等待批阅”上方、右侧通知由 4 条增至 5 条、课堂活动卡片移至本周课表下方以全宽双列展示（≤860px 自动单列），并修复任务/通知行负边距未对齐问题；`TaskDetail` 重构为单屏 3 层动作布局，新增即将截止待办项的行内提醒提示（过期/已交自动隐藏）、隐藏占位说明与多余提示横幅，并将同步状态/变更记录收纳进可折叠抽屉。
- **真实学习通账号解析与两轮全页面验收修复**：修复嵌套下拉菜单课程解析与未交作业虚分自愈；**关键修复**学习通真实作业 URL `/mooc-ans/mooc2/work/task` 302 重定向至 `/work/dowork` 或 `/work/view` 被原路径守卫误判为导航中断（新增同作业 ID 强绑定白名单 `isCompatibleHomeworkPath` 与 `/work/view` 只读提示）；修复弹窗打开时 `.toast-stack` 被遮罩虚化遮挡（`z-index` 300→500）、日历时间轴周一作业标签与课程块重叠、无章节课程继续学习条误标 `[章节目录]` 与空章节失效工具栏、课程空间已完成/待审核平台作业图标与矛盾倒计时、设置页文案笔误，以及 `scripts/verify-packaged.cjs` 过时选择器。
- **验证（2026-12-02）**：`npm run format:check`、`npm run lint`（0 errors）、`npm run typecheck`、`npm test`（**72 文件 / 899 项通过**）、`npm run test:e2e`（**125/125 全部通过**）、`npm run build`（`main 878.21 kB`、`preload 14.54 kB`、`renderer 1,721.54 kB`、`CSS 281.48 kB`）、`npm run build:win`、`npm run verify:release`（12/12 校验全绿，`StudyNext-Setup-0.5.0.exe` `125,459,142` 字节）与 `node scripts/verify-packaged.cjs`（打包版 `StudyNext.exe` 实启截图验证）全部通过；隔离真号克隆两轮全页面只读验收（14 课 / 20 作业 / 32 通知 / 230 资料 / 197 活动 / `stat2-ans` 成绩学情 / 真实作业探测）0 控制台报错、0 横向溢出。真实双击安装/覆盖升级及开放期作业最终点击提交仍留待桌面人工复验。

### 实机纯 HTTP 零回退与流式“边读边落库边刷新”（2026-11-28）

- **实机探针修补 5 项纯 HTTP 漏命中**：修复 Electron 45 `session.fetch({ redirect: 'manual' })` 遇 302 抛 `Redirect was cancelled` 问题（自动移交 `net.request` 逐跳白名单校验，且对 `stucoursemiddle` 直走 `net_request`）；课程列表优先纯 HTTP `mooc2-ans/visit/courses/list`（实测 175ms 返回 14 课）；根资料切至真实接口 `mooc2-ans/coursedata/stu-datalist?dataId=0`（消除死页面 `/mooc2-ans/coursedata` 导致的 14 课全回退，并对根资料 401/403 统一止损）；章节 HTTP 改为小写 `courseid` 并复用课程页 `t/enc/openc`；考试 HTTP 识别明确“暂无符合条件的考试”空态直返（Portal 回退未识别页面如实告警）。
- **无阶段栅栏流式同步与渐进界面刷新**：移除 `adapter.pull()` 内部 4 道串行阶段栅栏，课程出齐后并行推进课表/考试/通知与单课 `homework → chapters & materials` 流水线（共享全局并发上限 4，外部取消始终优先于内部熔断）；`ChaoxingSessionService` 逐片短事务落库（课程未落库时延后作业切片防 `courseId=null`，并完整保留 D-006 非流式回滚语义）并经 200ms 节流推送 `event:chaoxing-sync-data-updated`；`App.tsx` 以单飞合并 + 数据修订号与账号/工作区身份校验执行静默增量刷新，杜绝陈旧中间快照覆盖本地操作或切号状态。
- **验证与实号耗时对比（2026-11-28）**：`npm run format:check`、`npm run lint`（0 errors）、`npm run typecheck`、`npm test`（**69 文件 / 843 项通过**）、`npm run test:e2e`（**118/118 一次通过**）、`npm run build`（`main 749.29 kB`、`preload 13.10 kB`、`renderer 1,613.96 kB`、`CSS 247.35 kB`）全部通过；真实账号 Electron 45 只读端到端实测冷全量同步 **7.97 秒**（14 课 / 20 作业 / 18 章节 / 20 通知 / 22 周课表 / 230 资料）、**0 次浏览器回退**、**736ms** 首批数据入库推送（24 次渐进更新），常规增量同步请求再降 28%（133→96，**380ms** 首次更新）。

### 学习通数据同步全链路提速、受控并发与安全加固（2026-11-27）

- **纯 HTTP 优先快路径与跨阶段复用**：课表（`getMyLessons` 4 周分块全周拉取）、通知（`getNoticeList` JSON 3 页翻页）、章节（`mooc2-ans/mycourse/studentcourse`，直接复用课程页 `enc` 并对 `gas/clazz` 401/403 实施单轮熔断）与根资料（`mooc2-ans/coursedata?type=1`）全部改为纯 HTTP 优先，跳过绝大部分 `WebContentsView` 全页加载；仅在 HTTP 失败或检出根资料分页时经单通道 `portalQueue` 串行回退至 Portal 视图。
- **请求级全局并发限流与单轮独立止损**：新增 `src/main/integrations/chaoxing/concurrency.ts`（`abortableDelay`、`createSerialQueue`、`mapWithConcurrency`、`createConcurrencyLimiter`）；全轮同步（课表/考试/通知并行、课程作业与详情并发、章节与子文件夹波次并发、Cookie 接口）共享**请求级全局并发上限 4**；每轮独立 `AbortController` 在遇到取消、WAF 9010 `BLOCKED`、`NOT_LOGGED_IN` 或会话失效时立即中止同轮全部兄弟分支并等待结算后才释放 Portal 守卫。
- **Portal 兜底加速与安全/诚实语义加固**：`PortalService` 同步守卫持有期间跳过逐课重复 `restoreSyncPage`（改为 `guard.end()` 统一恢复一次，并在保有所有权时支持 1 次有界重试），章节/资料目标帧连续 2 帧明确空态即早停（6–8s → ~0.4–0.8s，且排除外层含 `iframe` 壳页误判），课表页面脚本按 4 周分块拉全周并上报 `failedWeeks`；`PortalSessionHttpClient` 在 `session.fetch` 与 `net.request` 双传输上均实现逐跳重定向白名单校验与真实 `finalUrl` 返回；`ChaoxingSessionService` 实现同操作绑定鉴权复用（绑定 `opId`、代次与 `verifiedUid`，杜绝换号窗）、按课程集合签名校验的 6 小时课表 TTL（仅全周无告警时写入）、基于 DATA-012 三态合并的无损终态作业详情跳过（含保留空描述 `''`；强制同步与单课重试全量重读）以及资料分页截断/不完整目录不覆盖本地完整列表保护。
- **验证（2026-11-27）**：`npm run format:check`、`npm run lint`（0 errors）、`npm run typecheck`、`npm test`（**69 文件 / 820 项通过**，新增 `chaoxing-sync-perf.test.ts` 75 项与 `chaoxing-service-perf.test.ts` 47 项）、`npm run test:e2e`（118/118 通过）、`npm run build`（`main 731.21 kB`、`preload 12.95 kB`、`renderer 1,611.99 kB`、`CSS 247.35 kB`）全部通过。

### 四大功能包深化：批量下载与在线 PDF、精准定位、PC `stat2-ans` 成绩学情、复杂课表与零自由文本诊断（2026-11-27）

- **资料批量下载与 `objectId` 在线 PDF 预览**：`parseMaterialList` 提取并校验 `objectId` 持久化至 `materials.object_id`（`COALESCE` 保留）；新增 `src/main/materials/batch-download.ts` 与 `materials:download-batch` IPC（只读拦截、并发 2、重复/已下载/外部链接跳过分类），课程资料页新增一键按当前可见未下载资料 ID 分批提交下载与未下载文件「在线预览」（复用 `ananas/status`）。
- **全局活动检索与细粒度定位（修复 I-08）**：`Ctrl+K` 命令面板新增课堂活动分组、嵌套资料目录检索及「导出课表（.ics）」「刷新课堂活动」快捷命令；点击嵌套资料自动切换 `folderPath` 并滚动高亮，点击考试/通知/活动一次性滚动高亮且在卸载时清理定时器。
- **PC `stat2-ans` 只读成绩构成与学习数据统计**：`ChaoxingCookieApiClient` 新增 `stat2-ans.chaoxing.com`（`study-data/index` 取 `pEnc` → `score/job/work/sign`），修复 `PortalSessionHttpClient` 表单 POST 缺失 `Content-Type` 问题，实号只读实测 3 门课程全部拿到 100% 权重、总评、签到出勤率、作业均分与任务点排名；跨回退保留 `showScore:false` 隐藏决定、`weightList` 保留 0 分且以 `null` 表示未知权重、全程传播取消信号并在 `CourseScorePanel` 渲染「学习数据统计」紧凑指标条。
- **复杂课表（单双周与放假/调休）、零自由文本脱敏诊断与 `App.tsx` 模块化**：新增 `src/shared/schedule-rules.ts`（支持分段单双周如 `1-4(单),5-8(双)`、放假停课/调休补课规则与同日最后一条优先），统一接入今日课程、日历周/日/月视图与 `.ics` 导出（跨学期安全过滤）并在设置页提供规则管理；新增 `src/shared/diagnostics.ts` 与 `diagnostics:export`（严格字段白名单 + 封闭固定错误码，绝不输出任何自由文本、课程名、任务标题或路径），同时收敛 IPC 异常日志仅记录通道与错误码；`App.tsx` 拆出 4 个独立 Hook 与 `TopbarMenus`（2,321→1,510 行，−34.9%）。
- **验证（2026-11-27）**：`npm run format:check`、`npm run lint`（0 errors）、`npm run typecheck`、`npm test`（67 文件 / 698 项通过）、`npm run test:e2e`（118/118 通过）、`npm run build`（`main 682.48 kB`、`preload 12.95 kB`、`renderer 1,611.99 kB`、`CSS 247.35 kB`）全部通过。

### 功能增强、Cookie-only 只读协议、工程化与架构/CSS 重构（2026-11-27）

- **课表与资料增强**：新增零依赖 RFC 5545 课表 `.ics` 导出（`src/shared/ics-export.ts` 与今天页/日历页入口）；资料同步支持子文件夹递归读取（限深 3 层、单课上限 15 目录、环路与截断告警）及 `materials.folder_path`/`parent_external_id`/`folder_data_id` 持久化，资料标签页新增文件夹面包屑导航与跨子目录搜索；下载失败原因经 `src/shared/download-error.ts` 分类脱敏持久化到 `downloads.failure_reason` 并在下载队列如实展示（修复 I-06 持久化缺口）。
- **只读课堂活动监测**：接通 `src/main/integrations/chaoxing/activities/` 到 IPC 与 UI（今天页 `TodayActivitiesCard` + 课程空间第 6 标签 `CourseActivitiesPanel`），新增 `course_activity_ignored` 按课程忽略与 `getScanHealth` 读取不完整告警；严格保持只读，绝不实现签到提交或位置/二维码伪造。
- **Cookie-only 只读学习通协议（参考 `flutter_chaoxing` 净室实现）**：新增 `src/main/integrations/chaoxing/cookie-api.ts`，在章节同步中优先尝试 `gas/clazz` + `job/myjobsnodesmap` 结构化接口（失败自动回退原 HTML DOM 解析）；新增 `ananas/status/{objectId}` PDF 预览解析、课程平时分权重与成绩构成面板（`CourseScorePanel`）、课程公告与学期列表只读解析器；解析层补充作业待互评/已互评识别与只读安全验证页检测（`detectSecurityChallenge`）；严格排除任何私有签名逆向、验证码绕过与自动刷课上报。
- **工程化与安全加固**：新增 `.github/workflows/ci.yml`（Windows Node 22 CI）、ESLint 9 flat config（`eslint.config.mjs` + `npm run lint`）；打包构建下 Portal `WebContentsView` 默认关闭 `devTools`（`!app.isPackaged`）；设置页补充 Windows 系统通知设置深链（`ms-settings:notifications`）与官方个人云盘入口（`pan-yz.chaoxing.com`）；新增 `tests/e2e/global-teardown.ts` 与 `npm run clean:tmp` 自动清理 `.tmp-*`，移除废弃 `scripts/notification-poc/`。
- **架构模块化与样式减重**：`src/main/storage/store.ts` 由 3,564 行重构为 432 行门面 + `schema/migrations/rows/mappers/demo-seed/domain/*` 单向模块；`src/renderer/src/pages/CourseWorkspace.tsx` 由 3,197 行拆分为 812 行容器 + `course-workspace/*` 子模块；移除未使用的 `tailwindcss` 与 `@tailwindcss/vite` 并合并 4 份历史冗余样式表至 `pages.css`，CSS 源码由 22,907 行缩减至 15,184 行（−33.7%），生产 CSS 体积由 458.3 kB 缩减至 239.52 kB（−47.7%）。
- **验证与真实账号实测（2026-11-27）**：`npm run format:check`、`npm run lint`（0 errors）、`npm run typecheck`、`npm test`（62 文件 / 608 项通过）、`npm run test:e2e`（116/116 通过）、`npm run build` 全部通过。同步完成本地真实学习通账号只读验收并顺带修复 5 项实机问题（`PortalSessionHttpClient` 跨源 Referer 拦截、`buildMaterialFolderUrl` 参数补齐、`PortalService` 同步后台视图懒初始化与并发/取消保护、`ananas/status` 同源 Referer 与 `*.cldisk.com` HTTPS 白名单、渲染进程 CSP `img-src` 补齐 `p.cldisk.com`/`p.ananas.chaoxing.com`）；实测全量同步 `success`（14 课 / 20 作业 / 18 章节 / 29 通知 / 230 资料含 3 层递归文件夹 / 197 条只读课堂活动 / `s3.cldisk.com` PDF 预览与真实课表 `.ics` 导出均通过）。真实作业提交回读与真实 Windows NSIS 安装器仍待后续验收。

### 课程学习笔记与复习闭环（N-001，2026-11-26）

- 新增课程空间双栏 Markdown 学习笔记、交互式待办清单、待复习/已掌握状态与置顶、章节/作业/考试/课件双向关联、批语复盘、考试章节复习清单生成、通知转任务/笔记、今天页待复习卡片、`Ctrl+K` 笔记检索与原生 `.md` 导出。

### Windows 系统级 DDL 提醒（NEXT-01，2026-11-21）

- 新增 `StudyNext.exe --check-reminders` 无界面模式：不创建窗口/Renderer/Portal/同步，只读取当前工作区 SQLite、检查到期提醒、发送 Windows 通知并更新投递记录。
- 新增当前用户级 Windows Task Scheduler 一次性动态任务：`StudyNext-DDL-<机器名>-<SID 摘要>`，`--check-reminders` 动作，`StartWhenAvailable`，不启用 WakeToRun，不要求管理员。
- 与进程内 `ReminderScheduler` 共用 `notification_deliveries` 幂等键；通知失败释放 claim，避免伪造成功。
- 通知点击通过 `studynext://task/<taskId>` 打开 StudyNext 对应任务；设置页显示系统任务注册/下一次检查/最近检查/错误，并提供重新注册。
- NSIS 安装/卸载通过 `build/installer.nsh` 调用 `--install-reminders` / `--uninstall-reminders`；只操作当前用户任务，不删除用户数据。
- 验证：Unit 293/293、E2E 83/83、typecheck、build、build:win 通过；Windows 唯一测试任务注册/删除、dev headless 实际通知已验证。打包版计划任务注册在当前 DSH 环境受权限限制，需正常 Windows 环境复验。

### 系统级提醒可靠性修复（NEXT-01-R，2026-11-21）

- R01：新增 `notification_delivery_failures` 持久化失败队列；通知失败按 1/5/15 分钟有界退避，最多 4 次；下一次 Windows 触发取正常提醒与有效重试的最早时间，失败记录保留到真正发送成功；投递错误与计划任务错误分开保存。
- R02：通知改为 `studynext://task/<id>` 协议激活，支持进程退出后冷启动、单实例转发、Renderer 就绪握手和缺失任务降级；NSIS 安装/卸载同步注册/清理协议。
- R03：计划任务名改用当前用户 SID 的稳定摘要，principal 使用 SID 并在查询时翻译回 SID 做归属校验；旧用户名任务仅在动作、参数和 principal 归属都匹配时迁移删除。
- 验证：typecheck、Unit 309/309、E2E 84/84、build、build:win 通过；真实 Windows SID 任务注册/清理、旧任务迁移、headless 通知、headless 退出后 Action Center 实际点击激活、两个独立进程间的失败重试持久化均已验证。安装器实际安装/卸载、Task Scheduler 按重试时间真实执行、多用户环境仍未验证。

### 过期提醒重试失效（NEXT-01-R01，2026-11-22）

- 任务截止时间或提醒规则实际变化时，在 `updateTask` / `upsertImportedTask` 事务内删除该任务的过期 `notification_delivery_failures`；只改标题等无关字段时保留有效重试。
- 任务完成、删除、demo 清理同步删除失败记录；`deleteStaleDeliveryFailures` 只处理当前任务，不触碰其他任务。
- `reminderCandidateFromFailure` 在 headless 与进程内 Scheduler 中共用，投递前重新校验任务当前 `dueAt`、当前规则、重新计算的 `scheduledFor` 和 dedupe key；任何不一致都判定失效，不再使用旧记录字段。
- `notificationsRepairSystemTask` 重排时合并正常提醒与最早有效 retry。
- 验证：Unit 317/317（37 文件）、定向 39/39、E2E 84/84、typecheck 与 build 通过；未真实触发 Windows Task Scheduler 重排，安装器与真实用户提醒未操作。

### 数据安全与核心逻辑

- Checkpoint 1：DATA-003 不完整章节结果不物理删除学习点；SEC-002 保存凭据不改变当前身份，登录后校验平台 UID。
- Checkpoint 2：每账号独立 SQLite 工作区、稳定平台 UID 映射、VACUUM INTO 事务备份、实际恢复验证、A/B 数据隔离。
- Checkpoint 2-Fix：主进程真实账号切换与重启、只读历史库无副作用、迁移目标 EEXIST 拒绝覆盖、嵌套作业页切换保护；补齐旧同步/旧重试在成功、异常与 finally 各分支的代次失效，以及真实自动重启 E2E。
- Checkpoint 3：快照导入不再改写同名平台课程；无平台 ID 的同班同名作业按稳定参数区分或明确报告冲突，不再静默覆盖；成绩、批语、附件按“未读取 / 有效值 / 平台明确为空”三态更新。
- Checkpoint 3-Fix / CP3-F2：作业身份不依赖状态、成绩、列表顺序或临时签名；每次同步读取历史身份映射，落库前校验 externalId 唯一；单条候选不无依据复用旧 ID；不完整详情不凭空清空成绩、批语或附件；加载中、空占位、附件区缺失均保持 `unread`；身份异常警告优先展示。
- Checkpoint 3-Fix / CP3-F2-03-R：附件状态使用独立扫描完成证据，不再复用整页 `complete`；`aria-busy=true`、加载占位、空附件容器、附件区缺失、无完成标记一律 `unread` 并保留历史附件；只有可靠的完成证据且明确为空才 `confirmed_absent`。
- Checkpoint 4B-Fix / CP4B-01：平台任务的完成、删除和通用更新在主进程层受保护；Renderer 禁用不再是唯一防线。平台同步会清洗历史 `status` 手动保护、恢复平台状态与 `completionSource=platform`。

### 账号与登录

- 支持保存多个学习通账号；账号卡、账号菜单与应用内登录弹窗。
- 保存账号通过 DPAPI 安全存储并自动登录；首次绑定使用平台 UID 校验。
- 每账号独立 SQLite 工作区；历史归属不明时保留只读历史库，不自动认领或覆盖。
- 账号切换走主进程受控重启：检查作业编辑与上传，停止同步与调度器，写入 pending switch 后重新装载目标工作区。

### 章节、资料与界面

- 章节小节内容独立展示；无任务点课程保留章节、小节与资料，不伪造 100% 完成；任务总数只使用真实任务点。
- 章节资源解析 `knowledge/cards` 附件，支持名称、大小与内嵌打开。
- 资料中心按课程合并、去重、课程颜色；任务中心整行点击打开详情；首页周课表按五时段布局。
- 统一低饱和桌面视觉与浅色/深色主题；全局搜索 Ctrl+K 与命令面板；通知中心与课程上下文入口。
- Checkpoint 4A：课程资料筛选与返回详情恢复；课程官方页面使用当前课程 URL；命令面板章节定位；通知/考试唯一课程匹配；日历周视图课程块可点击/键盘进入；移除 portal 死路由与重复官方入口。
- Checkpoint 4A-01：章节定位请求接收后立即消费，滚动/高亮计时本地化；提前离开 Study 或连续搜索不同课程章节时不会重放旧请求或覆盖新课程。
- Checkpoint 4B：任务状态统一为平台状态、本地完成、逾期、评分四轴；逾期不再覆盖平台六态；平台任务不能被 Dashboard checkbox 本地完成；缺少 `sourceUrl` 时打开入口禁用并解释；0 分正确显示；任务中心与记录增加已提交/已批阅筛选；平台任务禁止本地删除；任务编辑器增加未保存确认。
- Checkpoint 4C：课程与全局进度只使用真实任务点；无任务点课程保留章节/小节/资料，不显示虚构 100%；章节数不再替代任务点数；多学期课表增加学期选择，周次/最大周次不再取 `courses[0]`；周课表补充非固定时段并支持同一时段多课堆叠；课程中心增加学期筛选。
- Checkpoint 4C-Fix：全部学期模式下每门课程按自己的 `semesterStart/maxWeek` 计算当前周，已结束学期不再混入当前课表；动态时间行改为按完整开始/结束时间唯一归属，重叠时段不再重复展示；Dashboard/Calendar 统一课程级学期判断。
- Checkpoint 4D：资料按 `courseId` 分组并保留教学班来源；同名但 URL 不同的资料不再合并；无平台 ID 时使用稳定 URL 哈希；`downloads.material_id` 安全迁移并关联资料；资料中心内嵌下载队列、进度/取消/重试/再次下载/打开文件/文件夹/删除记录；PDF/图片/文本应用内预览，Office/压缩包/链接明确外部打开；重启后中断下载恢复为可重试状态。
- Checkpoint 4D-Fix：再次下载与重启后重试统一从当前工作区资料重新解析下载来源，不再依赖进程内临时 URL；URL 型文件与无数字平台 ID 的资料可正常进入下载 IPC；下载入口预热改为非阻塞，离线/慢网时仍会立即创建下载记录；资料中心移除未下载条目的多余状态文本。
- Checkpoint 4E-B1：课程中心与课程详情表现层升级；课程卡移除嵌套交互，收藏与详情入口独立；课程/教学班来源、课表与五个课程上下文入口保留；官方入口缺失时继续禁用。
- Checkpoint 4E-B2：Tasks 的 reviewed/done 拆分计数、分组和筛选；任务行 5 列语义与截止 caption 重构；Records 保留 9 列并在 1024/900 使用带提示的容器内滚动；TaskDetail 改为属性面板，补无入口可见降级、history 四态和双状态卡；状态筛选增加 group/aria-pressed；新增 B2 作用域样式与 6 项 E2E。
- Checkpoint 4E-B3：Study 改为课程工作台；摘要条、课程分组/教学班身份、跨课程搜索、全部课程视图、章节手风琴、独立 toggle/open、900 课程选择器；章节进度条修复 0/50/100 实际填充；保留 4A focus/滚动/高亮与 4C 零任务点语义。
- Checkpoint 4E-B4：Dashboard 待办/逾期集合统一使用 `now` 与 `[tasks, now]` 依赖，跨截止时间后列表和计数同步更新；通知预览改为原生 button，支持 Tab/Enter/Space、aria-label 与 focus-visible；新增同步成功/失败/部分/未连接/导入/未同步/未知的空态语义，替换紧凑 EmptyState；仅有演示通知时明确标注来源；1024 下通知卡跨两列，消除孤立布局。
- Checkpoint 4E-B4-R01：共享 `success` 不再被解释为全量平台同步完成；待办、待审核/已提交、近期截止、通知四类空态只陈述本地已加载数据，并提示平台数据可能尚未全部同步；单课程重试成功不会宣称其他课程、通知或考试已更新。通知 E2E 增加 Tab 相邻顺序、focus ring 与数据状态不变断言。
- Checkpoint 4E-B5：完成全量验收，Unit 248/248、E2E 59/59、typecheck/build 通过；采集核心 8 页 1280/1024/900 × Light/Dark 共 66 张截图，使用真实 `setZoomFactor(1.25/1.5)` 采集 28 张缩放截图；未修改生产源码、测试源码或数据库。
- Checkpoint 4E-C1：Settings 改为分组导航 + 单一内容面；7 个 section 保持常驻，新增 `.main-scroll` 内 scroll-spy、统一容器坐标、顶部/底部边界、平滑滚动抑制与用户打断、ResizeObserver 动态重算；导航增加 aria-controls/aria-current、键盘焦点与 900px 横向 active 自动可见；section 标题升级为 h2；危险操作独立视觉区；不修改保存、认证、同步、危险操作、Portal 或数据库逻辑。
- Checkpoint 4E-C1-R01：修复 1280→900 布局切换后 active 导航未滚入可视区；新增 `ensureActiveNavVisible()` 并在 activeId 与 nav 尺寸变化时校正；150% zoom 的 900.2667px CSS 视口使用 901px Settings 断点；补充真实 125%/150% Light/Dark、导入结果/同步 Mock、生命周期、动态高度和 900px active 可见测试。
- 作业附件：TaskDetail 为学习通作业附件提供应用内下载；通过官方 `ueditorupload/read` 页面解析 `cldisk.com` 签名链接，在 Portal Session 内完成预览页鉴权；跨源 Referer 改由 `webRequest.onBeforeSendHeaders` 注入，避免 Electron `net.request` 直接设置跨源 Referer 触发 `ERR_BLOCKED_BY_CLIENT`。任务列表显示附件数；下载仍走现有下载队列与工作区记录。
- Checkpoint 4E-C2：公共 Modal 增加初始焦点、Tab/Shift+Tab 循环、顶层 Escape、嵌套层级、`#root`/底层 backdrop inert 隔离和触发元素焦点恢复；附件下载记录持久化 `attachmentTaskId/attachmentObjectId/attachmentFileName/attachmentIndex`，重试与再次下载从当前任务按稳定 objectId 重新解析 objectId/fileName/referer，不再复用过期签名 URL；下载目录初始化失败直接传播到 IPC，传输阶段保持异步队列更新。
- ATT-03：历史附件下载身份从 `taskId + index` 改为 `taskId + objectId`；附件重排/删除/同名不同 ID 时仍指向原附件，删除后安全失败；旧记录缺少 objectId 时明确提示重新从任务详情下载，不回退 index；downloads 表安全新增 objectId/fileName 列，旧库和历史文件保留。
- Checkpoint 4E-C3：应用 Shell、Dashboard、Settings 与 Modal 的视觉/动效升级；侧边栏导航采用分组 rail 与 active 标记，Dashboard 统一状态带/面板/周课表/下方面板层级，Settings 保留 C1 七 section 常驻与 scroll-spy 并统一导航/内容面/表单/危险区，Modal 增加遮罩/入场动画并保留 C2 焦点管理；新增 Motion/elevation/overlay tokens 与 `prefers-reduced-motion` 降级；900px Settings 横向导航 7 项完整可见。未修改业务、C1/C2 逻辑、Portal、下载、Store/IPC/DB。
- 同步状态加固（开源研究）：持久化 `lastOutcome/lastOutcomeMessage/lastOutcomeDetail/lastOutcomeAt/lastCompleteSyncAt`；重启后按真实同步结果恢复，不再用 `authenticated + lastSyncAt` 合成 `success`；partial 不再更新 `lastSuccessAt` 或冒充完整成功；单课程重试不再覆盖全局同步状态。研究 `study_assistant`、`course_helper`、`flutter_chaoxing`、`chaoxing_ft`，未复制 GPL/高风险代码，未新增依赖。
- SYNC-R01：修复完整成功跨重启后被 partial/failure 用空值或快照导入时间覆盖；`recordSessionResult` 统一采用会话服务提供的 `lastCompleteSyncAt`，失败回调不再使用 `lastSyncAt` 冒充成功时间；新增真实临时 SQLite + 服务重建的 partial/failure/快照隔离/新成功覆盖回归。补充修复未认证 `IPC.syncRun` 仍传 `lastSyncAt` 的残留路径，统一传 `lastCompleteSyncAt ?? null`，并用实际 IPC handler 覆盖 T1/空历史两种场景。

### 测试

- B5 自动化结果：`npm test -- --run` **248/248**（27 文件）；`npm run test:e2e` **59/59**（20 文件）；`npm run build` 通过（main 355.84 kB、renderer 1,130.51 kB、CSS 212.55 kB）。
- Checkpoint 4E-C1-R02：修复已对齐导航目标重复点击后仍无条件进入滚动抑制的问题；目标滚动位置按最大可滚动范围裁剪，已到达目标时直接清理 suppression 并重新测量；新增末节裁剪、首次平滑滚动、连续导航、动态高度等回归测试。
- C1 自动化结果：C1 主 spec **5/5**、补充 spec **9/9**、关键 Scroll-spy 回归重复 **8/8**；`npm run typecheck` 通过；`npm run build` 通过（main 355.84 kB、renderer 1,140.94 kB、CSS 222.49 kB）。历史全量（C1-R02 前）：Unit **256/256**（28 文件）、E2E **69/69**（1.1m）。
- 作业附件下载：Unit **262/262**（29 文件）、E2E **74/74**（1.2m）、typecheck/build 通过（main 360.75 kB、preload 10.06 kB、renderer 1,143.84 kB、CSS 223.28 kB）。真实账号已完成两份附件下载（17,851 / 43,379 字节），文件实际存在。
- C2/ATT：Unit **267/267**（29 文件）、E2E **78/78**（1.2m）、typecheck/build 通过（main 364.48 kB、preload 10.06 kB、renderer 1,150.31 kB、CSS 223.32 kB）。真实附件首次下载、成功后再次下载、应用重启后再次下载均完成，单文件 1,062,418 字节。ATT-03 后新记录按 objectId 重试成功，旧记录安全失败。
- C3：Unit **267/267**（29 文件）、C3 专项 **5/5**、C1/C2 定向回归 **21/21**、全量 E2E **83/83**（1.3m）、typecheck/build 通过（main 364.48 kB、preload 10.06 kB、renderer 1,150.45 kB、CSS 240.96 kB）；关键界面截图保留在 `docs/screenshots/v0.5/`。
- 同步状态加固：Unit **283/283**（32 文件）、SYNC-R01 定向 **90/90**、全量 E2E **83/83**（1.2m，SYNC-R01 前）、typecheck/build 通过（main 366.53 kB、preload 10.06 kB、renderer 1,150.45 kB、CSS 240.96 kB）；新增同步状态/服务/IPC 单测 16 项。
- 当时尚未执行 `build:win`。

## v0.4.0 — 2026-11-14

- 学习通 Web Session 接入、课程/作业/考试/章节/通知/资料同步。
- 下载管理器、附件上传、草稿保存、提交检测、作业记录中心。
- Portal 隔离 WebContentsView 与持久会话。
