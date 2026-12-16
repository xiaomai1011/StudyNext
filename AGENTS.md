# StudyNext 项目指南

## 1. 项目概述

StudyNext 是非官方 Windows 桌面学习工作台，以学习通与多校教务系统为核心底座，并在「设置 → 账号与同步」统一支持 U校园 AI 版 5.0、雨课堂、Canvas LMS、中国大学MOOC、智慧树与在线 `.ics` 日历订阅多平台同时接入。课程、课表、章节、作业、考试、通知、资料、学习笔记和 DDL 提醒聚合在本地工作区。已同步的数据可离线查看；CSV、ICS 和 JSON 快照提供手动导入入口。产品入口、安装方法和界面见 [README.md](README.md)。

## 2. 安全、隐私与进程信任边界

- **平台权限**：当前 Web Session 登录不等于 API 授权。只访问用户有权访问的数据；不绕过验证码、MFA、反爬、监考或教师权限，不伪造签到和学习记录。
- **本地渲染器与官方页面是两个信任域**：本地渲染器使用类型化 preload 白名单，主进程核验发送者与 Zod 入参。远程视图无 preload，不接触 Node.js、文件、SQLite 或通用 IPC；平台各用隔离分区。
- **凭据与 URL**：密码只在官方页输入，不保存；打包版加密 Cookie。导航、弹窗和请求重定向受白名单约束；日志、诊断、测试夹具和备份排除真实凭据、账号与完整敏感 URL。
- **文件与工作区**：实时 UID 核验与 SQLite 隔离不能只靠 UI；不认领归属未知的历史库，不跟随指向数据目录外的符号链接或联接点。预览与下载也必须验证来源和文件归属。
- **本机与系统接口**：Agent 实时写入须经同工作区 Bridge 授权，默认不启用笔记写入；Windows 计划任务只操作经路径、参数与 SID 确认的当前用户自有任务。

完整配置见[架构中的安全边界](docs/ARCHITECTURE.md#数据模型账号隔离与安全边界)。

## 3. 技术栈与目录

Electron 45.3.0、electron-vite 6、Vite 8、React 19、TypeScript 5.9、模块化 CSS 和 lightningcss。主进程与 preload 输出 CommonJS；SQLite 使用 Electron 内置 `node:sqlite` 的 `DatabaseSync`。TypeScript 开启 `strict`、`noUncheckedIndexedAccess` 和 `exactOptionalPropertyTypes`，`@shared` 与 `@renderer` 分别指向 `src/shared` 和 `src/renderer/src`。Windows 安装包由 electron-builder 以 NSIS 构建，产物位于 `release/`。

| 路径                                        | 职责                                                             |
| ------------------------------------------- | ---------------------------------------------------------------- |
| `src/main/index.ts`                         | 生命周期、窗口、托盘、原生通知、启动参数                         |
| `src/main/ipc.ts`                           | IPC 路由、输入校验、错误转换                                     |
| `src/main/logout-workspace.ts`              | 退出学习通会话、恢复安全工作区与受控重启                         |
| `src/main/startup-workspace.ts`             | 启动时选择/迁移工作区                                            |
| `src/main/storage/store.ts`                 | schema、迁移、DAO、演示数据、通知投递 claim                      |
| `src/main/storage/workspaces.ts`            | 每账号独立 SQLite 工作区注册表与备份                             |
| `src/main/notifications/scheduler.ts`       | 提醒候选计算、去重投递、启动补发                                 |
| `src/main/notifications/headless.ts`        | `--check-reminders` 无头提醒检查                                 |
| `src/main/notifications/system-reminder.ts` | Windows Task Scheduler 注册/查询/删除                            |
| `src/main/notifications/retry-policy.ts`    | 通知失败退避策略                                                 |
| `src/main/integrations/import.ts`           | CSV/ICS 解析与导入                                               |
| `src/main/integrations/snapshot.ts`         | JSON 学习快照解析、去重、课程/章节/任务导入                      |
| `src/main/integrations/sync.ts`             | 同步状态机、快照状态、旧 Provider 接口                           |
| `src/main/integrations/sync-status.ts`      | 同步状态持久化与文案映射                                         |
| `src/main/integrations/chaoxing/`           | Web Session 适配器、解析器、下载                                 |
| `src/main/materials/`                       | 资料下载来源解析与本地文件核验                                   |
| `src/main/portal/`                          | URL 白名单、WebContentsView 生命周期、安全状态、下载与上传事件   |
| `src/shared/`                               | 领域类型、常量、纯函数、IPC 合约                                 |
| `src/renderer/src/pages/`                   | 页面级 UI：今天/课程/作业/通知/设置                              |
| `src/renderer/src/components/`              | 可复用 UI、任务详情、命令面板、下载队列                          |
| `src/renderer/src/ui/`                      | 设计 token、Studio 基础样式与页面级模块化 CSS                    |
| `tests/unit/`                               | 纯逻辑、SQLite、调度、导入、安全单测                             |
| `tests/e2e/`                                | 真实 Electron 启动、CRUD、持久化与视图截图                       |
| `src/main/integrations/unipus/`             | U校园会话验证、只读同步与平台数据解析                            |
| `src/main/integrations/jwxt/`               | 正方/强智/青果/树维四大家族教务只读适配器、注册表与脱敏 DOM 骨架 |
| `src/main/integrations/external/`           | 5 大扩展学习平台只读适配器、隔离门户与自动登录闭环               |
| `scripts/check-architecture.cjs`            | 架构行数棘轮与 CSS 层叠守卫                                      |
| `src/mcp/`                                  | 独立 stdio MCP / CLI 与工具注册表                                |
| `companion/reminder-go/`                    | Windows 无头 DDL 提醒伴侣                                        |

## 4. 核心功能与数据模型

- **同步**：`ChaoxingSessionService` 核验实时 UID，适配器优先用隔离会话的结构化只读请求，按需回退 DOM/HTML；打开页面不等于同步成功。旧 `ChaoxingAuthorizedAdapter.isConfigured()` 返回 `false`，与 Web Session 独立。
- **数据合并**：唯一区分来源及外部 ID，章节和学习点还区分课程。未知值不覆盖有效缓存，导入数据不冒充实时同步，只有完整成功推进 `lastCompleteSyncAt`。
- **课程与作业**：课程空间汇总章节、学习点、资料、成绩、课堂活动和笔记。作业的平台状态与本地状态分开；官方页由用户确认提交，应用检测结果并补读。
- **提醒**：桌面 `ReminderScheduler` 与安装版的 Windows 无头调度共享投递状态；Go 伴侣优先。改期需撤销旧投递，勿因多引擎检查而重复发送。
- **多平台**：多校教务、U校园与 5 大扩展平台（雨课堂、Canvas LMS、中国大学MOOC、智慧树、在线 `.ics` 订阅）按来源隔离接入与核验，Canvas Token 经 `safeStorage` 加密存储，数据按来源汇总。17 工具只读 MCP（含显式授权的教务学业摘要）离线只读，实时操作经工作区匹配的 Bridge。桌面开发副本见 [sync:desktop 用法](README.md#同步-windows-本地副本)。

深入维护见[平台同步与功能矩阵](docs/ARCHITECTURE.md#平台集成与功能能力)、[IPC / Bridge / MCP](docs/ARCHITECTURE.md#ipc-契约本机-agent-bridge-与独立-mcp--cli)及[提醒调度](docs/ARCHITECTURE.md#提醒调度与-windows-系统级-ddl-提醒)。

## 5. 开发与测试

```powershell
npm install
npm run dev
npm run format:check
npm run lint
npm run typecheck
npm run check:arch
npm test
npm run test:e2e
npm run build
npm run build:mcp
npm run build:win
npm run sync:desktop
npm run verify:release
```

- **本地验收交付习惯（主动同步桌面快捷方式）**：在 Windows 上完成功能改造、UI 重构或缺陷修复并通过门禁校验后，应**主动运行 `npm run sync:desktop`** 将最新构建同步到本地桌面安装目录（默认 `D:\StudyNext`）并更新当前用户的桌面快捷方式（`StudyNext.lnk`），无需等待用户再次提醒，方便用户直接双击桌面图标实机验收。同步前先检查目标目录的 `StudyNext.exe` 是否正在运行：若未运行则直接执行同步；若正在运行则先提醒用户从系统托盘退出后再同步，严禁强杀用户正在使用的实例，且全程不触碰个人数据目录。
- 启动 GUI 或 E2E 前清除 `ELECTRON_RUN_AS_NODE`。Playwright 测试启动使用 `--no-sandbox --disable-gpu --user-data-dir=<可写测试目录>`，`STUDYNEXT_DATA_DIR` 指向同一隔离目录；这些是测试启动参数，不是生产安全配置。
- 中文文件使用 UTF-8 无 BOM。避免依赖 Windows PowerShell 默认编码，见[工程避坑](docs/TESTING.md#已知问题与工程避坑参考)。
- [TESTING.md](docs/TESTING.md) 记录测试矩阵、环境配置与验证基线。打包校验检查版本、大小、哈希与 blockmap；Windows 安装包当前未签名。
- **架构与 CSS 纪律**：新增 `.ts/.tsx` 文件不得超过 800 行，新增 `.css` 文件不得超过 1050 行；存量超限文件登记在 `scripts/check-architecture.cjs` 的 `LEGACY_LINE_CEILINGS` 中，受棘轮约束只减不增。全仓 CSS 必须经 `main.tsx` → `src/renderer/src/ui/layers.css` 的 `@layer legacy, redesigned;` 统一引入，组件禁止裸 import `.css`；新重构页面样式放 `layer(redesigned)`，禁止使用 `html[data-theme]` / `.app-shell.studio-shell` 抢权重。
