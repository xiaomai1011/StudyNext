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

StudyNext 是**非官方的第三方客户端**。应用使用你本人已登录的学习通 Web Session 只读同步；暂存工作台可以准备并填报本地草稿，最终提交由你在隔离的官方页面确认。

可在设置的「第三方学习平台接入（可选）」连接 U校园 AI 版 5.0。登录后自动开始首次同步，后续默认手动同步；课程、作业、成绩与通知按来源汇入当前工作区。内嵌教材可补充小节和进度。详见 [U校园集成](docs/ARCHITECTURE.md#u校园-ai-版-50)。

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
- **已截止作业**：同步与探测自动识别已截止关闭（`submission_closed`）；逾期未交的平台作业可手动归档到「已截止归档」并随时恢复，归档不改变完成状态。
- **记录与复盘**：截止规划、提醒规则、成绩与教师批语、附件下载，以及提交后按课程自动重新同步。
- 作业清单顶部突出当前优先任务，24 小时内截止的待交任务显示剩余时间线。

- **草稿清空**：可清空本题或整份本机草稿；单题作业与整份清空需要确认。关闭工作台前可撤销，不影响官方网页已保存内容。

### 账号工作区与 Windows DDL 提醒

- **独立工作区**。每个学习通 UID 对应独立 SQLite 数据库。选择「退出登录 / 切换账号」会清除当前会话并返回本机工作区。再次登录同一账号即可访问该账号的课程、任务与设置。
- **退出后提醒**：安装版可通过 Windows 任务计划程序发出到期提醒，前提是计划任务成功注册、当前用户已登录并允许通知。设置页显示下一次检查和错误状态。
- **通知直达**：点击通知通过 `studynext://task/<id>` 打开对应任务，进程退出后也可冷启动激活。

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

1. 用 `Get-FileHash .\StudyNext-Setup-0.7.1.exe -Algorithm SHA256` 与 Release 页公布的 SHA-256 对比。
2. 仅在来源可信且哈希一致时继续；不一致则不要运行。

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

- **账号与数据**：密码仅在官方页面输入，StudyNext 不保存密码。每个学习通账号使用独立本机工作区。备份和诊断不含密码、Cookie、Token、学号或完整敏感 URL。
- **隔离的官方页面**：平台会话与应用页面分开。官方视图不能访问本地文件、数据库或应用 IPC；导航、预览与 CDN 下载受白名单约束。
- **平台权限**：只同步用户本人有权访问的数据，保留平台设置的可见性，不绕过验证码、MFA、监考或教师权限，也不伪造签到和学习记录。

实现细节见[架构与安全边界](docs/ARCHITECTURE.md#数据模型账号隔离与安全边界)。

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

离线可查课表、任务、课程、成绩、资料和笔记，也可分页读取已下载的 PDF、PPTX、DOCX 或文本（不含 OCR）。实时刷新、下载、全文索引和笔记写入需要同工作区的桌面端运行。可用 `--data-dir <path>` 或 `STUDYNEXT_DATA_DIR` 指定数据目录。

笔记写入默认关闭，开启后仅允许修改 Agent 管理的笔记，不会覆盖你手动编辑的内容。返回结果可能含个人学习数据和本地文件路径，请仅连接信任的客户端。[Bridge 说明](docs/ARCHITECTURE.md#本机-agent-bridge) · [16 个工具与用法](docs/ARCHITECTURE.md#独立-stdio-mcp-与-cli)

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

静默后台 E2E、隔离数据目录与验证基线见[测试指南](docs/TESTING.md)。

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
| 数据     | Electron 内置 `node:sqlite`（`DatabaseSync`）                                        |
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
docs/            架构、测试指南、版本记录与界面截图
build/           NSIS 安装脚本与图标
scripts/         发布清单与校验脚本
resources/       应用图标与托盘资源
```

## 文档导航

- [AGENTS.md](AGENTS.md)：Agent 与开发者速查
- [架构设计](docs/ARCHITECTURE.md)：进程与数据边界、平台协议、功能矩阵、Agent 与提醒实现
- [研发与测试指南](docs/TESTING.md)：当前基线、测试矩阵、手工验收和工程避坑
- [变更记录](docs/CHANGELOG.md)：逐版本变化

## 免责声明

StudyNext 是非官方、非营利的个人技术项目，与学习通及其关联公司无关。请只使用你本人的账号，并遵守学校与平台的使用规则。项目不会绕过验证码、MFA、监考或教师权限，也不对因使用本软件产生的账号、数据或纪律风险承担责任。

## 许可证

MIT，见 [LICENSE](LICENSE)。
