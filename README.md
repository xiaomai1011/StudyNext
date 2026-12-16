<div align="center">

<img src="resources/icon.png" width="104" alt="StudyNext icon">

# StudyNext

**多平台聚合的本地优先桌面学习工作台**

学习通 + 多校教务系统 + 6 大第三方学习平台：课程、课表、作业、成绩、笔记、资料与 DDL 提醒，在一个本地优先的桌面窗口里完成。

[![Release](https://img.shields.io/github/v/release/xiaomai1011/StudyNext?include_prereleases&color=2563eb)](https://github.com/xiaomai1011/StudyNext/releases)
[![CI](https://github.com/xiaomai1011/StudyNext/actions/workflows/ci.yml/badge.svg)](https://github.com/xiaomai1011/StudyNext/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-2563eb.svg)](LICENSE)
![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-45.3-47848F?logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?logo=sqlite&logoColor=white)

[核心亮点](#核心亮点) · [平台矩阵](#平台接入与成熟度矩阵) · [界面预览](#界面预览) · [下载与安装](#下载与安装) · [安全与数据边界](#安全与数据边界) · [本地开发](#本地开发) · [文档导航](#文档导航)

</div>

---

## 关于 StudyNext

**StudyNext `v0.8.0`** 是面向需要在 Windows 上跨平台学习的学生的**多平台聚合本地优先桌面学习工作台**。它以**学习通**与**学校教务系统**为核心双底座，并把 **U校园 AI 版 5.0、雨课堂、Canvas LMS、中国大学MOOC、智慧树、在线 `.ics` 日历订阅**统一收敛到「设置 → 账号与同步」的单一第三方入口。分散在课程页、作业页、教务页和通知页里的信息被整理进同一个本地工作区，不用在多个浏览器标签之间来回切换。

StudyNext 是**非官方的第三方客户端**。所有平台均使用你本人已登录的官方 Web Session 或官方只读 API Token 只读同步；作业暂存工作台可以准备并填报本地草稿，最终提交始终由你在隔离的官方页面确认。

**安全底线**：**严格只读同步、绝不刷课、绝不代签、绝不选课/评教/退课、不保存任何平台密码。**

## 平台接入与成熟度矩阵

StudyNext 坚持「本人官方会话 / 官方 Token + 严格只读 + 低频礼貌同步」。下表如实区分真机实测稳定与实验性只读适配，降低预期偏差；实验性平台若遇到学校魔改页面，欢迎使用内置「导出脱敏 DOM 骨架」配合 Issue 模板反馈共建。

| 平台                  | 接入方式                                                   | 成熟度                 | 只读能力与边界                                                                |
| --------------------- | ---------------------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------- |
| 学习通                | 官方 Web Session / 扫码登录                                | **真机实测稳定**       | 课程、章节与学习点、作业、考试、通知、资料、课堂活动、课表与成绩学情          |
| 正方新教务（ZFSoft）  | 校内教务 URL + 官方登录（直连 / 统一认证 SSO）             | **真机实测稳定**       | 自动 6 模块：官方课表、成绩与加权 GPA、考场座位、培养方案、教务通知、学籍概览 |
| U校园 AI 版 5.0       | 官方 SSO 登录 + 隔离持久分区                               | **真机实测稳定**       | 课程、教材章节与进度、作业、考试、成绩、通知与资料                            |
| 强智教务（QZData）    | 标准 `/jsxsd` 只读页面自动读取                             | 实验性只读适配         | 课表、成绩、考试、培养方案、通知与学籍；学校魔改时可手动抓页或导出脱敏骨架    |
| 青果教务（Kingosoft） | 标准 `/jwweb` 只读报表页自动读取                           | 实验性只读适配         | 课表、成绩、考试与学籍；学校魔改时可手动抓页或导出脱敏骨架                    |
| 树维教务（EAMS）      | 标准 `/eams` 只读课表与成绩页自动读取                      | 实验性只读适配         | 课表、成绩、考试、培养方案与学籍；学校魔改时可手动抓页或导出脱敏骨架          |
| 通用教务网页          | 打开教务页面后「抓取当前页」识别表格                       | 实验性只读适配（兜底） | 手动只读抓取并合并课表 / 成绩 / 考试 / 培养方案，可一键导出脱敏 DOM 骨架      |
| 雨课堂                | 微信扫码 / 网页登录（长江 / 荷塘专业版 / 标准版 / 私有域） | 实验性只读适配         | 课程、作业、考试、通知与课件；不自动播放视频或刷课                            |
| Canvas LMS            | 官方 REST API v1 + Personal Access Token / 隔离窗 SSO      | 实验性只读适配         | 课程、作业、测验与公告；Token 经 OS `safeStorage` 加密保存，不落明文          |
| 中国大学MOOC          | 官方隔离登录窗                                             | 实验性只读适配         | 课程、作业、考试与公告；绝不代替作答或提交                                    |
| 智慧树                | 官方隔离登录窗                                             | 实验性只读适配         | 低频只读课程、作业、考试与通知；绝不触碰视频与刷课接口                        |
| 在线 `.ics` 日历订阅  | 托管 `.ics` 订阅地址（HTTPS 或校内 HTTP）                  | 实验性只读适配         | 只读同步作业与考试 DDL 到本地工作区，不保存令牌与 Cookie                      |

> 内置脱敏 DOM 骨架会剥离姓名、学号、分数、域名、Cookie/Token 与所有表格数据值，只保留页面结构与列名占位符；配套的 GitHub Issue 模板位于 `.github/ISSUE_TEMPLATE/`。

## 核心亮点

### 今天工作台与课表

- **一页聚合**：今日课程、待交作业、待审核、近期截止、待复习笔记与通知集中在「今天」工作台。点击「逾期」数量可直接查看待交的逾期作业。
- **近 7 天学习节拍**：在「今天」工作台回顾近一周的学习活动，配合桌台问候、负载预告与近期出分回声。
- **午夜 00:00 前夜提醒**：截止时间落在次日零点前后的任务会显示「00:00 前夜截止」提示，避免把今晚与明晚的 DDL 混淆。
- **三种课表视图**：周课表 / 日视图 / 月视图自由切换，支持分段单双周、放假停课与调休补课规则，并可按所选学期导出 RFC 5545 `.ics` 到系统日历。课程总览会合并平台重复下发的排课条目。
- 悬停或用键盘聚焦周课表中的课程、截止事项可突出同课条目。今日课程显示上课进度，学期刻度标记考试周。
- **冷启动《快速开始》**：升级为无框悬浮 5 幕实景交互剧场，按「连接 → 今天 → 课程 → 作业 → 快捷」演示多平台接入、双栏通知、成绩遮罩与午夜提醒，并提供教务 / 第三方平台直达引导；之后可随时从账号菜单、`Ctrl+K` 或设置页重新打开。

### 一站式课程空间

- **全宽课程画廊与可折叠侧栏**：从全宽课程画廊进入课程，侧栏支持分组与折叠；Bento 总览中一览进度、排课和待办。
- **课程 → 章节 → 小节 → 学习点**：逐层浏览课程进度，支持章节筛选、课程内搜索与未完成任务优先排序；无任务点的课程如实标注，不虚构 100% 完成。
- **资料与下载**：多级文件夹递归读取、跨目录搜索、按当前可见资料一键批量限流下载；本地文件核验、失败原因分类留痕，并支持应用内隔离只读 PDF 预览（主进程匿名拉取 + 官方域白名单 + 逐跳重定向校验 + 40 MB 上限）。
- **下载管理**：「作业」页有独立的「下载管理」页签，其他页面也可从顶栏打开下载弹窗。学习通内嵌页的官方 CDN 下载、U校园内嵌页的原生下载与章节附件进入同一队列；接管新下载时会提示并展开下载抽屉。
- **章节附件**：支持只读 PDF 预览，无法预览时可打开下载链接或所属小节；本地 Agent 可通过桌面端优先下载原文件。
- **学习笔记**：双栏 Markdown 笔记、专注写作、交互式复习清单、待复习 / 已掌握状态、章节 / 作业 / 考试双向关联，以及原生 `.md` 导出。
- **课堂活动与成绩**：只读课堂活动监测（绝不代签到），以及 PC `stat2-ans` 成绩权重与学情统计面板（平时分、总评、出勤率、作业均分与任务点排名）。

### 通知中心、作业与成绩

- **双栏精读通知中心**：通知列表与阅读区并排呈现，支持搜索、未读 / 类型筛选、同名教学班消歧、标记已读，以及一键转为本地任务或学习笔记。
- **状态严格分离**：平台六态（未提交 / 已提交 / 待审核 / 已批阅 / 已完成 / 未知）与本地完成状态互不覆盖，逾期状态也不会篡改平台真实状态。
- **作业暂存工作台**：自动探测官方作答页题型与模板，先在本机准备学习笔记草稿与附件，再一键填报暂存到官方页面；最终「提交」始终由你本人在隔离的官方页中点击。草稿清空可撤销，关闭前会保存待写入的修改。
- **已截止作业**：同步与探测自动识别已截止关闭（`submission_closed`）；逾期未交的平台作业可手动归档到「已截止归档」并随时恢复，归档不改变完成状态。
- **官方成绩单与考场座位**：教务系统同步官方成绩、加权 GPA、培养方案学分进度、考场校区 / 教室 / 座位号与考试安排；支持**成绩与绩点隐私遮罩**一键模糊，适合录屏与分享。
- **记录与复盘**：截止规划、提醒规则、成绩与教师批语、附件下载，以及提交后按课程自动重新同步。作业清单顶部突出当前优先任务，24 小时内截止的待交任务显示剩余时间线。

### 多平台账号工作区与 Windows DDL 提醒

- **核心双底座 + 多平台同时接入**：学习通与学校教务系统作为核心双底座，U校园 AI 版 5.0、雨课堂、Canvas LMS、中国大学MOOC、智慧树、在线 `.ics` 订阅统一在「设置 → 账号与同步」接入；支持多平台同时登录与独立隔离分区，未接入的平台不打扰主界面。
- **顶栏一键聚合同步 / 取消**：多平台同步进度统一汇流到顶栏与右下角进度胶囊，可一键取消所有进行中的同步；数据按来源（学习通 / 教务 / U校园 / 雨课堂 / Canvas / MOOC / 智慧树 / 日历订阅）隔离汇总与筛选。
- **独立工作区**：每个学习通 UID 对应独立 SQLite 数据库。选择「退出登录 / 切换账号」会清除当前会话并返回本机工作区。再次登录同一账号即可访问该账号的课程、任务与设置。
- **退出后提醒**：安装版可通过 Windows 任务计划程序与 Go 提醒伴侣发出到期提醒，前提是计划任务成功注册、当前用户已登录并允许通知。设置页显示下一次检查和错误状态。
- **通知直达**：点击通知通过 `studynext://task/<id>` 打开对应任务，进程退出后也可冷启动激活。

### 一键脱敏反馈与开源共建

- **问题反馈与提 Issue**：全应用新增「问题反馈与提 Issue」弹窗，内置功能异常、教务系统适配、学习平台接入建议、使用疑问 4 类预设；自动附带版本、系统、主题、缩放、工作区模式与平台连接状态的零隐私环境胶囊，一键跳转预填好的 GitHub Issue 模板。
- **脱敏 DOM 骨架导出**：教务与扩展平台连接器可将当前页面剥离为仅含结构、表头与占位符的骨架 JSON 与 Issue Markdown，不包含姓名、学号、分数、课程名、学校域名或 Cookie/Token，方便外校同学零隐私泄露提交新教务 / 新平台适配请求。
- **脱敏诊断**：设置页导出零自由文本、固定错误码的诊断包，不包含课程名、任务标题、学号或本机路径。

### 本地备份、诊断与 17 工具只读 MCP

- **个人数据备份**：`studynext-backup-v1` JSON 一键导出，覆盖学习笔记、手动任务、归档状态与调休偏好；导入时按稳定 ID 非破坏合并，绝不含密码、Cookie、Token、学号或 Agent 写入权限。
- **应用内版本更新**：启动时可静默检查 GitHub Releases。顶栏与设置页显示新版本，Windows 打包版支持下载进度、SHA-256 校验与一键重启安装。
- **导入与效率**：CSV / ICS / JSON 学习快照手动导入；浅色 / 深色 Morning / Midnight Opal 主题、75%–135% 自由缩放与 `Ctrl+K` 全局命令面板。宽窗口中，选中结果即可预览截止时间、课程安排或笔记清单。
- **独立只读 MCP / CLI（17 个工具）**：桌面端关闭时也可离线查询课表、任务、课程、成绩、资料、考试、通知与笔记，支持分页提取已下载 PDF / PPTX / DOCX / 文本；实时刷新、下载、全文索引和笔记写入需要同工作区的桌面端 Bridge。新增 `studynext_get_academic_summary` 可读取教务成绩、加权 GPA 与培养方案学分进度，但**默认关闭**，必须在「设置 → 教务系统」显式开启 Agent 学业读取授权。

## 界面预览

以下截图使用 StudyNext v0.8.0 的脱敏演示数据。

<p align="center">
  <img src="docs/screenshots/v0.8/today-light.png" alt="StudyNext 今天工作台 · 浅色" width="100%">
</p>

| 今天工作台 · 深色                                          | 双栏精读通知中心 · 浅色                                             |
| ---------------------------------------------------------- | ------------------------------------------------------------------- |
| ![今天工作台 · 深色](docs/screenshots/v0.8/today-dark.png) | ![双栏精读通知中心 · 浅色](docs/screenshots/v0.8/notices-light.png) |

| 全宽课程画廊 · 浅色                                             | 多平台统一接入设置 · 浅色                                              |
| --------------------------------------------------------------- | ---------------------------------------------------------------------- |
| ![全宽课程画廊 · 浅色](docs/screenshots/v0.8/courses-light.png) | ![多平台统一接入设置 · 浅色](docs/screenshots/v0.8/settings-light.png) |

<p align="center">
  <img src="docs/screenshots/v0.8/onboarding-light.png" alt="冷启动多平台实景剧场 · 浅色" width="100%">
</p>

更多预览：[多平台统一接入设置 · 深色](docs/screenshots/v0.8/settings-dark.png) · [双栏精读通知中心 · 深色](docs/screenshots/v0.8/notices-dark.png)。

[查看完整截图集](docs/screenshots/v0.8)

## 下载与安装

**Windows 10 / 11 x64** · [下载 StudyNext v0.8.0 安装包](https://github.com/xiaomai1011/StudyNext/releases/download/v0.8.0/StudyNext-Setup-0.8.0.exe)

下载后双击 `StudyNext-Setup-0.8.0.exe`，按向导安装。安装程序会创建桌面和开始菜单快捷方式。

[GitHub Releases](https://github.com/xiaomai1011/StudyNext/releases/latest) 提供最新版本、发布说明、SHA256 校验和与 `release-manifest.json`。

### 关于 Windows SmartScreen 提示

StudyNext 是开源项目自建安装包，暂未购买商业代码签名证书。首次运行若出现「Windows 已保护你的电脑」：

1. 用 `Get-FileHash .\StudyNext-Setup-0.8.0.exe -Algorithm SHA256` 与 Release 页公布的 SHA-256 对比。
2. 仅在来源可信且哈希一致时继续；不一致则不要运行。

### 首次使用 3 步

1. **安装**：运行 `StudyNext-Setup-0.8.0.exe`，默认用户级安装，无需管理员权限。
2. **多平台接入**：打开应用，可按 5 幕实景交互《快速开始》了解核心功能；点击「连接学习通」，或前往「设置 → 账号与同步」连接学校教务系统与第三方学习平台（U校园 AI 版 5.0、雨课堂、Canvas LMS、中国大学MOOC、智慧树、在线 `.ics` 日历订阅）。所有登录均在隔离的官方窗口内由你本人完成。
3. **开始使用**：应用自动只读同步已接入平台；顶栏可一键聚合同步或取消。可在「设置 → DDL 提醒」确认通知权限与系统提醒状态，在「设置 → 教务系统」按需开启成绩隐私遮罩。

### 升级、卸载与数据备份

- 数据保存在本机 `%LOCALAPPDATA%\StudyNext`，每个账号使用独立 SQLite 工作区。
- 覆盖升级与卸载**不会删除**个人数据。
- 换机或重装前，在「设置 → 数据与关于 → 个人数据备份与迁移」导出 `.json`，再到新设备「导入并合并」。
- 在设置的「数据与关于」中可关闭启动检查或手动检查。下载及重启安装由你确认。

## 安全与数据边界

- **严格只读**：StudyNext 只同步你有权访问的数据，绝不刷课、绝不代签、绝不选课/评教/退课，不绕过验证码、MFA、监考或教师权限，也不伪造签到和学习记录。作业暂存仅准备本地草稿，最终提交由你在隔离的官方页面确认。
- **账号与数据**：密码仅在官方页面输入，StudyNext 不保存密码。每个学习通账号使用独立本机工作区。备份和诊断不含密码、Cookie、Token、学号或完整敏感 URL；Canvas Personal Access Token 使用操作系统 `safeStorage` 加密后存储，系统加密不可用时拒绝保存。
- **隔离的官方页面**：学习通、U校园、教务系统与扩展平台各用独立的 Chromium 持久分区。官方视图不能访问本地文件、数据库或应用 IPC；导航、预览与 CDN 下载受白名单约束，扩展平台严格限制为只读端点。
- **教务只读与脱敏**：教务适配器只允许白名单内的只读查询端点与受控表单字段；脱敏 DOM 骨架与反馈环境胶囊只包含结构与枚举，不含真实个人数据。

实现细节见[架构与安全边界](docs/ARCHITECTURE.md#数据模型账号隔离与安全边界)。

## 本地 Agent 接入（MCP / CLI）

使用 Node.js 22.13+。开发目录运行 `npm run build:mcp` 会生成 `out/mcp/studynext-mcp.cjs`。安装版的同一文件位于 `resources/mcp/studynext-mcp.cjs`，可以单独运行。

开发目录的 MCP 客户端配置示例。将路径改为本机仓库的绝对路径。

```json
{
  "mcpServers": {
    "studynext": {
      "command": "node",
      "args": ["C:/path/to/StudyNext/out/mcp/studynext-mcp.cjs", "--stdio"]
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

离线可查课表、任务、课程、成绩、资料、考试、通知与笔记，也可分页读取已下载的 PDF、PPTX、DOCX 或文本（不含 OCR）。实时刷新、下载、全文索引和笔记写入需要同工作区的桌面端运行。可用 `--data-dir <path>` 或 `STUDYNEXT_DATA_DIR` 指定数据目录。共 17 个工具；`studynext_get_academic_summary` 读取教务成绩、加权 GPA 与学分进度前，必须在设置中显式开启 Agent 学业读取授权。

笔记写入默认关闭，开启后仅允许修改 Agent 管理的笔记，不会覆盖你手动编辑的内容。返回结果可能含个人学习数据和本地文件路径，请仅连接信任的客户端。[Bridge 说明](docs/ARCHITECTURE.md#本机-agent-bridge) · [17 个工具与用法](docs/ARCHITECTURE.md#独立-stdio-mcp-与-cli)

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

| 命令                     | 说明                                                      |
| ------------------------ | --------------------------------------------------------- |
| `npm run typecheck`      | 主进程 + 渲染进程类型检查                                 |
| `npm run lint`           | ESLint 9 flat config，`--max-warnings=0`                  |
| `npm run check:arch`     | 架构守卫：文件行数上限、存量棘轮、CSS 分层与禁止裸 import |
| `npm test`               | Vitest 单元测试                                           |
| `npm run test:e2e`       | 构建后运行 Playwright Electron E2E                        |
| `npm run build`          | 类型检查 + 桌面端和 MCP 生产构建                          |
| `npm run build:mcp`      | 构建独立 MCP / CLI                                        |
| `npm run build:win`      | 构建 Windows NSIS 安装包到 `release/`                     |
| `npm run verify:release` | 校验安装包、blockmap 与 release manifest                  |
| `npm run format:check`   | 全仓 Prettier 检查                                        |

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
src/main/        主进程：窗口、托盘、SQLite、Portal、同步、下载、通知、计划任务与多平台连接器
src/main/integrations/jwxt/    多校教务只读适配器、合并与脱敏 DOM 骨架
src/main/integrations/external/ 雨课堂 / Canvas / MOOC / 智慧树 / .ics 只读连接器
src/mcp/         独立只读 stdio MCP / CLI（17 个工具）
src/preload/     contextBridge 暴露的最小类型化 IPC API
src/renderer/    React 渲染器：今天 / 课程 / 作业三个顶层工作区、通知中心与设置
src/shared/      领域类型、IPC 合约、平台清单、纯函数与共享常量
companion/reminder-go/  Windows 系统级 DDL 提醒引擎
tests/unit/      Vitest 单元测试
tests/e2e/       Playwright Electron E2E
docs/            架构、测试指南、版本记录与界面截图
build/           NSIS 安装脚本与图标
scripts/         发布清单、架构守卫与校验脚本
resources/       应用图标与托盘资源
```

## 文档导航

- [AGENTS.md](AGENTS.md)：Agent 与开发者速查
- [架构设计](docs/ARCHITECTURE.md)：进程与数据边界、平台协议、功能矩阵、Agent 与提醒实现
- [研发与测试指南](docs/TESTING.md)：当前基线、测试矩阵、手工验收和工程避坑
- [变更记录](docs/CHANGELOG.md)：逐版本变化

## 免责声明

StudyNext 是非官方、非营利的个人技术项目，与学习通、U校园、雨课堂、Canvas LMS、中国大学MOOC、智慧树及各高校教务系统及其关联公司无关。请只使用你本人的账号，并遵守学校与平台的使用规则。项目不会绕过验证码、MFA、监考或教师权限，也不对因使用本软件产生的账号、数据或纪律风险承担责任。

## 许可证

MIT，见 [LICENSE](LICENSE)。
