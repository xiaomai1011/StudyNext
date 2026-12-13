<div align="center">

<img src="resources/icon.png" width="104" alt="StudyNext icon">

# StudyNext

**学习通深度集成的桌面学习工作台**

课程、课表、作业、笔记、资料与 DDL 提醒，在一个本地优先的桌面窗口里完成。

[![Release](https://img.shields.io/github/v/release/xiaomai1011/StudyNext?include_prereleases&color=2563eb)](https://github.com/xiaomai1011/StudyNext/releases)
[![CI](https://github.com/xiaomai1011/StudyNext/actions/workflows/ci.yml/badge.svg)](https://github.com/xiaomai1011/StudyNext/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-2563eb.svg)](LICENSE)
![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-45.3-47848F?logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?logo=sqlite&logoColor=white)

[核心亮点](#核心亮点) · [界面预览](#界面预览) · [下载与安装](#下载与安装) · [安全与数据边界](#安全与数据边界) · [本地开发](#本地开发) · [文档导航](#文档导航)

</div>

---

## 关于 StudyNext

**StudyNext `v0.7.1`**面向需要在 Windows 上高频使用学习通（Chaoxing）的学生。它把分散在课程页、作业页、资料页和通知页里的信息整理进一个本地优先的桌面工作台，让你不用在多个浏览器标签之间来回切换。

StudyNext 是**非官方的第三方客户端**，不是学习通官方应用，也不是学习通网页的简单包装器。课程与作业数据通过**你本人已登录的学习通 Web Session** 只读同步；作业编辑、附件上传、草稿保存和最终提交仍然在隔离的官方页面内由你本人完成。

- **它是什么**：本地优先的课程、课表、作业、资料、笔记与 DDL 提醒工作台。
- **它不是什么**：不替代学习通官方 App，不提供自动刷课、自动签到、自动考试、验证码绕过或监考绕过，也不包含 AI 解题功能。
- **使用学习通官方登录**。在内嵌官方页面输入账号密码或扫码，StudyNext 通过该 Web Session 只读同步课程与作业。
- **作业最终提交在哪里**：始终在隔离的官方作答页内由你本人点击「提交」；StudyNext 只做本地草稿准备与一键暂存填报。

开发版以学习通为主平台，可在设置的「第三方学习平台接入（可选）」连接 U校园 AI 版 5.0。课程、作业、成绩与通知在当前工作区按来源汇总。「登录 U校园」直达官方登录页。完成官方登录后，StudyNext 自动核验会话并开始首次同步，无需手动确认。后续默认手动同步，可在设置开启后台自动同步。应用优先复验隔离分区内的登录凭证；官方刷新凭证仍有效时，可在不保存密码的情况下续期，包括重启后的会话恢复。跨子域 SSO 正常换票不会使会话误报过期。若平台要求登录或安全验证，仍需手动完成；在内嵌官方页完成重新登录后，即使直接返回教材页，也会自动复验已绑定账号。临时网络故障不会把会话标成已过期。课程页预载已同步的成绩。在内嵌 U校园打开教材时，StudyNext 可从官方页面已加载的只读响应中更新小节、直达链接和学习进度，不会代发请求；后续同步会保留已观察到的 U校园 5.0 教材入口和已读取的内容。5.0 教材不使用旧版入口；尚未获得可用的 5.0 入口时，应用会回到该章节所属教材的官方资源页。即使页面只返回进度，捕获的新入口也会立即更新本地已有章节和小节的链接。[当前开发状态](docs/STATUS.md)

## 核心亮点

### 今天工作台与课表

- **一页聚合**：今日课程、待交作业、待审核、近期截止、待复习笔记与通知集中在「今天」工作台。点击「逾期」数量可直接查看待交的逾期作业。
- **四种课表视图**：周 / 日 / 月 / 时间轴自由切换，支持分段单双周、放假停课与调休补课规则，并可按所选学期导出 RFC 5545 `.ics` 到系统日历。
- 悬停或用键盘聚焦周课表中的课程、截止事项可突出同课条目。今日课程显示上课进度，学期刻度标记考试周。
- **首启导览**：新用户跟随 5 步实景动画《快速开始》了解同步、课程空间、作业暂存与快捷键，之后可随时从账号菜单、`Ctrl+K` 或设置页重新打开。

### 一站式课程空间

- **课程 → 章节 → 小节 → 学习点**：逐层浏览课程进度，支持章节筛选、课程内搜索与未完成任务优先排序；无任务点的课程如实标注，不虚构 100% 完成。
- **资料与下载**：多级文件夹递归读取、跨目录搜索、按当前可见资料一键批量限流下载；本地文件核验、失败原因分类留痕，并支持应用内隔离只读 PDF 预览（主进程匿名拉取 + 官方域白名单 + 逐跳重定向校验 + 40 MB 上限）。
- **下载管理**：「作业」页有独立的「下载管理」页签，其他页面也可从顶栏打开下载弹窗。学习通内嵌页的官方 CDN 下载和 U校园内嵌页的原生下载进入同一队列；接管新下载时会提示并展开下载抽屉。
- **章节附件**：点击 PDF、PPT、DOCX 等附件可打开只读 PDF 预览；无法预览时使用下载链接或打开所属小节。
- **学习笔记**：双栏 Markdown 笔记、专注写作、交互式复习清单、待复习 / 已掌握状态、章节 / 作业 / 考试双向关联，以及原生 `.md` 导出。
- **课堂活动与成绩**：只读课堂活动监测（绝不代签到），以及 PC `stat2-ans` 成绩权重与学情统计面板（平时分、总评、出勤率、作业均分与任务点排名）。

### 作业工作流与暂存工作台

- **状态严格分离**：平台六态（未提交 / 已提交 / 待审核 / 已批阅 / 已完成 / 未知）与本地完成状态互不覆盖，逾期状态也不会篡改平台真实状态。
- **作业暂存工作台**：自动探测官方作答页题型与模板，先在本机准备学习笔记草稿与附件，再一键填报暂存到官方页面；最终「提交」始终由你本人在隔离的官方页中点击。
- **诚实的截止处理**：同步与探测自动识别已截止关闭（`submission_closed`）；逾期未交的平台作业可手动归档到「已截止归档」并随时恢复，绝不伪造完成状态。
- **记录与复盘**：截止规划、提醒规则、成绩与教师批语、附件下载，以及提交后按课程自动重新同步。
- 作业清单顶部突出当前优先任务，24 小时内截止的待交任务显示剩余时间线。

### 账号工作区与 Windows DDL 提醒

- **独立工作区**。每个学习通 UID 对应独立 SQLite 数据库。选择「退出登录 / 切换账号」会清除当前会话并返回本机工作区。再次登录同一账号即可访问该账号的课程、任务与设置。
- **双重提醒调度**：应用内调度 + Windows 任务计划程序无头检查。打包版优先运行 [Go 提醒伴侣](companion/reminder-go/)，伴侣缺失时回退至 `StudyNext.exe --check-reminders`；主窗口关闭后仍可检查到期 DDL。投递进程意外退出时，下次检查可恢复租约已到期且尚未到截止时间的提醒。
- **通知直达**：点击通知通过 `studynext://task/<id>` 打开对应任务，进程退出后也可冷启动激活。
- **诚实说明**：后台提醒依赖安装时成功注册计划任务并允许系统通知，并非无条件常驻服务；设置页会显示任务注册、下一次检查与错误状态。

### 数据迁移、诊断与日常效率

- **个人数据备份**：`studynext-backup-v1` JSON 一键导出，覆盖学习笔记、手动任务、归档状态与调休偏好；导入时按稳定 ID 非破坏合并，绝不含密码、Cookie、Token 或学号。
- **脱敏诊断**：设置页导出零自由文本、固定错误码的诊断包，不包含课程名、任务标题、学号或本机路径。
- **应用内版本更新**：启动时可静默检查 GitHub Releases。顶栏与设置页显示新版本，Windows 打包版支持下载进度、SHA-256 校验与一键重启安装。
- **导入与效率**：CSV / ICS / JSON 学习快照手动导入；浅色 / 深色主题、75%–135% 自由缩放与 `Ctrl+K` 全局命令面板。宽窗口中，选中结果即可预览截止时间、课程安排或笔记清单。

## 界面预览

以下截图使用 StudyNext `v0.5.0` 的演示数据。

<p align="center">
  <img src="docs/screenshots/v0.5/today-light.png" alt="StudyNext 今天工作台（浅色）" width="100%">
</p>

| 课程空间                                                     | 作业工作台                                                   |
| ------------------------------------------------------------ | ------------------------------------------------------------ |
| ![课程空间（浅色）](docs/screenshots/v0.5/courses-light.png) | ![作业工作台（浅色）](docs/screenshots/v0.5/tasks-light.png) |

| 作业草稿与附件暂存入口                                                          | 已批阅作业与教师批语                                                         |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| ![作业草稿与附件暂存入口](docs/screenshots/v0.5/studio-task-detail-staging.png) | ![已批阅作业与教师批语](docs/screenshots/v0.5/studio-task-detail-review.png) |

| 本周课表（深色）                                          | 课程空间（深色）                                            |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| ![本周课表（深色）](docs/screenshots/v0.5/today-dark.png) | ![课程空间（深色）](docs/screenshots/v0.5/courses-dark.png) |

![数据与关于中的个人备份、脱敏诊断和版本更新检查](docs/screenshots/v0.5/settings-light.png)

- 125% 缩放 · [浅色](docs/screenshots/v0.5/v050-4ec1-zoom-125-light.png) · [深色](docs/screenshots/v0.5/v050-4ec1-zoom-125-dark.png)
- 135% 缩放 · [浅色](docs/screenshots/v0.5/settings-zoom-135-light.png) · [深色](docs/screenshots/v0.5/settings-zoom-135-dark.png)

[查看完整截图集](docs/screenshots/v0.5)，包括考试安排、作业状态和深色设置。

## 下载与安装

**Windows 10 / 11 x64** · [下载 StudyNext v0.7.1 安装包](https://github.com/xiaomai1011/StudyNext/releases/download/v0.7.1/StudyNext-Setup-0.7.1.exe)

下载后双击 `StudyNext-Setup-0.7.1.exe`，按向导安装。安装程序会创建桌面和开始菜单快捷方式。

[GitHub Releases](https://github.com/xiaomai1011/StudyNext/releases/latest) 提供最新版本、发布说明、SHA256 校验和与 `release-manifest.json`。

### 关于 Windows SmartScreen 提示

StudyNext 是开源项目自建安装包，暂未购买商业代码签名证书。首次运行若出现「Windows 已保护你的电脑」：

1. 先在 Release 页核对安装包的 `SHA256` 校验和；
2. 确认一致后，点击「更多信息」→「仍要运行」。

### 首次使用 3 步

1. **安装**：运行 `StudyNext-Setup-0.7.1.exe`，默认用户级安装，无需管理员权限。
2. **连接学习通**：打开应用，可按 5 步动画《快速开始》了解核心功能；点击「连接学习通」，在隔离的官方页面内登录你本人的账号。
3. **开始使用**：应用自动同步课程、课表与作业；可在「设置 → DDL 提醒」确认通知权限与系统提醒状态。

### 升级、卸载与数据备份

- 数据保存在本机 `%LOCALAPPDATA%\StudyNext`，每个账号使用独立 SQLite 工作区。
- 覆盖升级与卸载**不会删除**个人数据。
- 换机或重装前，在「设置 → 数据与关于 → 个人数据备份与迁移」导出 `.json`，再到新设备「导入并合并」。
- 在设置的「数据与关于」中可关闭启动检查或手动检查。下载及重启安装由你确认。

## 安全与数据边界

- **课程页预览**：学习通官方课程页里的 PPT、PDF 和视频在子框架中加载，未授权跳转不会关闭或替换课程页。
- **内嵌页面下载**：学习通仅接管符合条件的官方 CDN 下载，不开放 CDN 顶层浏览，也不放行未知第三方域。
- **隔离的官方页面**：学习通页面只运行在独立的 `WebContentsView` 中，所有 URL 进入 Portal 前后都经过官方域白名单校验；不向远程页面注入 preload，也不开启 `nodeIntegration`。
- **沙箱化渲染器**：React 渲染器不接触 Node.js、SQLite、文件系统或通用 IPC，只通过 preload 暴露的最小类型化 API 工作。
- **隔离登录会话**。账号密码仅在学习通官方页面输入。打包版通过 Chromium 的加密 Cookie 存储保留 Web Session，StudyNext 不在本地保存登录密码。
- **工作区数据边界**。桌面端、MCP 与 Go 提醒伴侣拒绝指向数据目录外的数据库链接。学习通成绩刷新核验实时账号；只读历史工作区只展示已缓存成绩。
- **本机 Agent 接入**。应用运行时在数据目录发布 `agent-bridge.json`，供受信任的本机客户端查询、刷新及下载资料，或在用户允许时写入 Agent 笔记。文件中的临时凭据仅用于该次 Bridge 监听。接口与字段约束见 [架构说明](docs/ARCHITECTURE.md#本机-agent-bridge)。
- **零敏感日志与导出**：账号、密码、Cookie、Token、完整敏感 URL 不写入日志、源码、测试快照或导出文件；个人备份与诊断包均排除这些字段。
- **严格只读同步**：课程、作业、考试、章节、通知、资料、课表与课堂活动均只读读取；不自动刷课、不伪造学习记录、不自动签到、不自动考试，也不绕过验证码、MFA 或监考。
- **最终提交留在官方页**：作业编辑、附件上传、草稿保存与最终提交都在隔离官方页由用户本人完成；暂存工作台只负责本地准备与一键填报。
- **AI 解题已移除**：产品不再提供 AI 解题入口；旧数据库中的 `questions` / `ai_config` 仅做只读迁移兼容。

## 本地 Agent 接入（MCP / CLI）

使用 Node.js 22.13+。开发目录运行 `npm run build:mcp` 会生成 `out/mcp/studynext-mcp.cjs`。安装版的同一文件位于 `resources/mcp/studynext-mcp.cjs`，可以单独运行。

开发目录的 MCP 客户端配置示例。将路径改为本机仓库的绝对路径。

```json
{
  "mcpServers": {
    "studynext": {
      "command": "node",
      "args": ["D:/git-space/StudyNext/out/mcp/studynext-mcp.cjs", "--stdio"]
    }
  }
}
```

Windows 安装版的配置示例。将路径改为本机安装目录的绝对路径。

```json
{
  "mcpServers": {
    "studynext": {
      "command": "node",
      "args": ["C:/Program Files/StudyNext/resources/mcp/studynext-mcp.cjs", "--stdio"]
    }
  }
}
```

```powershell
node out/mcp/studynext-mcp.cjs --list-tools
node out/mcp/studynext-mcp.cjs query studynext_get_briefing '{}'
```

16 个工具支持离线查询本地课表、任务、课程、成绩、考试、通知、笔记、资料与课堂活动。默认查询合并学习通、U校园、手动与导入数据，支持 `source: "chaoxing"` 或 `source: "unipus"` 的工具可按平台筛选。`freshness` 包含两平台的登录态和同步时间，可用 `studynext_refresh_data` 的 `scope: "status"` 读取详细状态。可用 `--data-dir <path>` 或 `STUDYNEXT_DATA_DIR` 指定数据目录。复制数据目录后，注册表中的旧绝对路径会在副本内重新定位，查询不会回到原目录。

MCP 进程对 SQLite 和工作区注册表只读。实时刷新、批量下载、全文索引及笔记写入由同工作区的桌面端执行。已下载的 PDF、PPTX、DOCX 和文本文件可离线分页提取；不提供 OCR。长页使用 `nextPageStart` 与 `nextCharOffset` 续读；全文搜索使用桌面端建立的脱敏索引。

笔记写入默认关闭，且不会随个人备份迁移；在设置中启用「允许本地 Agent 写入笔记」后，Agent 只能创建和修改由 Agent 管理的笔记。用户手动编辑笔记后，Agent 无法再覆盖。返回内容含个人学习数据和已下载文件的路径，请仅连接信任的 Agent 客户端。响应移除链接中的查询串、片段和凭据，账号会话仍由桌面端持有。[架构与工具列表](docs/ARCHITECTURE.md#独立-stdio-mcp-与-cli)

## 已知限制与透明说明

- 目前仅支持 **Windows 10 / 11 x64**。
- 安装包暂未购买商业代码签名证书，可能出现 SmartScreen 提示。开发模式和其他平台可通过 GitHub Releases 手动下载。
- Windows 任务计划程序提醒需要安装时成功注册任务，并允许系统通知；若权限或计划任务被禁用，提醒可能不触发，设置页会显示状态与错误。设置 `STUDYNEXT_TEST_BACKGROUND=1` 或非空白的 `STUDYNEXT_DATA_DIR` 时，桌面应用不修改开机启动、协议处理器或 Task Scheduler，也不会自动检查更新或运行应用内安装器。下载默认写入隔离数据目录，进程内提醒默认只发送应用内事件。
- 学习通页面解析依赖平台 DOM / HTML，平台改版可能导致部分字段失败；应用会展示部分成功、读取不完整或失败原因，不会把失败描述为成功。
- 真实 Windows 安装、覆盖升级、卸载与真实学习通账号的完整写操作流程仍在持续验收；当前状态与剩余项以 [docs/STATUS.md](docs/STATUS.md) 和 [docs/ISSUES.md](docs/ISSUES.md) 为准。

## 本地开发

### 环境要求

- Windows 10 / 11
- Node.js 22+
- npm 10+

### 快速开始

```powershell
git clone https://github.com/xiaomai1011/StudyNext.git
cd StudyNext
npm install
npm run dev
```

### 常用命令

| 命令                     | 说明                                     |
| ------------------------ | ---------------------------------------- |
| `npm run typecheck`      | 主进程 + 渲染进程类型检查                |
| `npm run lint`           | ESLint 9 flat config，`--max-warnings=0` |
| `npm test`               | Vitest 单元测试                          |
| `npm run test:e2e`       | 构建后运行 Playwright Electron E2E       |
| `npm run build`          | 类型检查 + 桌面端和 MCP 生产构建         |
| `npm run build:mcp`      | 构建独立 MCP / CLI                       |
| `npm run build:win`      | 构建 Windows NSIS 安装包到 `release/`    |
| `npm run verify:release` | 校验安装包、blockmap 与 release manifest |
| `npm run format:check`   | 全仓 Prettier 检查                       |

静默后台 E2E：清除 `ELECTRON_RUN_AS_NODE` 并设置 `STUDYNEXT_TEST_BACKGROUND=1`，Playwright 启动的 Electron 窗口会以 0 不透明度、鼠标穿透、跳过任务栏且不抢焦点的方式运行，既不弹窗也不拦截前台点击，同时正常推进渲染帧，便于稳定复现平滑滚动与动画断言。

当前测试基线、最新验证日期与安装包校验值分别见 [docs/TESTING.md](docs/TESTING.md)、[docs/STATUS.md](docs/STATUS.md) 和 [GitHub Releases](https://github.com/xiaomai1011/StudyNext/releases)；README 不硬编码易过期的测试数量与安装包哈希。

### 同步 Windows 本地副本

从源码更新本机桌面版时，先从系统托盘完全退出 StudyNext，再运行 `npm run sync:desktop`。命令只构建并镜像 `release/win-unpacked`，不运行 NSIS 安装器；默认目标为 `D:\StudyNext`，可用 `STUDYNEXT_DESKTOP_DIR` 或 `--dir` 覆盖。目标必须是专用安装目录：镜像会删除其中不属于新构建的文件，请勿在其中存放其他文件。个人数据目录不参与同步。

已有最新目录产物时，运行 `npm run sync:desktop -- --skip-build`。默认更新当前用户的桌面、开始菜单快捷方式及 `studynext://` 协议；不需要这些改动时，在 npm 的 `--` 后加 `--no-shortcuts`。

### 技术栈

| 层       | 技术                                                                                 |
| -------- | ------------------------------------------------------------------------------------ |
| 桌面框架 | Electron 45.3.0                                                                      |
| 构建     | electron-vite 6 / Vite 8                                                             |
| UI       | React 19 + 原生模块化 CSS + lightningcss                                             |
| 语言     | TypeScript 5.9（`strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`） |
| 数据     | Electron 内置 `node:sqlite`（`DatabaseSync`），不引入原生模块                        |
| 进程边界 | main / preload（`contextBridge`）/ sandboxed renderer / 官方网页视图                 |
| 测试     | Vitest 单元测试、Playwright Electron E2E                                             |
| 打包     | electron-builder（Windows NSIS）                                                     |

### 项目结构

```text
src/main/        主进程：窗口、托盘、SQLite、Portal、同步、下载、通知与计划任务
src/mcp/         独立只读 stdio MCP / CLI
src/preload/     contextBridge 暴露的最小类型化 IPC API
src/renderer/    React 渲染器：今天 / 课程 / 作业三个顶层工作区
src/shared/      领域类型、IPC 合约、纯函数与共享常量
companion/reminder-go/  Windows 系统级 DDL 提醒引擎
tests/unit/      Vitest 单元测试
tests/e2e/       Playwright Electron E2E
docs/            架构、集成、测试、状态与设计文档
build/           NSIS 安装脚本与图标
scripts/         发布清单与校验脚本
resources/       应用图标与托盘资源
```

## 文档导航

- [AGENTS.md](AGENTS.md)：工程约束与 Agent 工作指南
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：进程架构、数据模型、同步与提醒设计
- [docs/FEATURE_MAP.md](docs/FEATURE_MAP.md)：功能实现方式与真实程度
- [docs/CHAOXING_INTEGRATION.md](docs/CHAOXING_INTEGRATION.md)：学习通能力矩阵、协议与安全边界
- [docs/WINDOWS_REMINDERS.md](docs/WINDOWS_REMINDERS.md)：系统级 DDL 提醒实现与限制
- [docs/TESTING.md](docs/TESTING.md)：测试策略、命令与最近基线
- [docs/STATUS.md](docs/STATUS.md)：当前发布状态、验证记录与待办
- [docs/ISSUES.md](docs/ISSUES.md)：已知问题与工程教训
- [docs/ROADMAP.md](docs/ROADMAP.md)：后续路线与验收原则
- [docs/CHANGELOG.md](docs/CHANGELOG.md)：版本变更记录

## 免责声明

StudyNext 是非官方、非营利的个人技术项目，与学习通及其关联公司无关。请只使用你本人的账号，并遵守学校与平台的使用规则。项目不会绕过验证码、MFA、监考或教师权限，也不对因使用本软件产生的账号、数据或纪律风险承担责任。

## 许可证

MIT，见 [LICENSE](LICENSE)。
