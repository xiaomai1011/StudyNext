const { readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')
const tag = process.argv[2] || ''
const outFile = process.argv[3] || ''
const releaseDir = resolve(root, process.argv[4] || 'release')

if (!tag || !outFile) {
  console.error('Usage: node scripts/generate-release-notes.cjs <tag> <outputFile> [releaseDir]')
  process.exit(1)
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(join(releaseDir, 'release-manifest.json'), 'utf8'))
const version = pkg.version
const sha = String(manifest?.installer?.sha256 || '').toUpperCase()

if (!sha) {
  console.error('Missing installer.sha256 in release-manifest.json')
  process.exit(1)
}

const notes = [
  `StudyNext \`${tag}\` 是面向 Windows 学生的本地优先多平台桌面学习工作台，只读聚合学习通、多校教务系统与 U校园 AI 版 5.0、雨课堂、Canvas LMS、中国大学MOOC、智慧树和在线 \`.ics\` 日历订阅的课程、课表、作业、成绩与截止提醒。`,
  '',
  '## 下载与安装',
  '',
  `**[下载 Windows 10 / 11 x64 安装包](https://github.com/xiaomai1011/StudyNext/releases/download/${tag}/StudyNext-Setup-${version}.exe)**`,
  '',
  `双击 \`StudyNext-Setup-${version}.exe\`，按向导完成安装（旧版本用户也可在应用内「设置 → 数据与关于」自动检查并升级）。`,
  '',
  `安装包尚未做商业代码签名，Windows SmartScreen 首次运行时可能提示。可先在 PowerShell 中运行 \`Get-FileHash .\\StudyNext-Setup-${version}.exe -Algorithm SHA256\`，并与下方校验值比对。`,
  '',
  '## 本版亮点',
  '',
  '- **多校教务系统（只读）接入**：原生支持正方新教务（ZFSoft 自动 6 模块），以及强智（QZData）/ 青果（Kingosoft）/ 树维（EAMS）实验性只读适配与通用手动抓页；自动合并官方课表、成绩与加权 GPA、考场座位、培养方案、教务通知与学籍概览，内置成绩隐私遮罩与脱敏 DOM 骨架一键导出。',
  '- **统一第三方学习平台入口（多平台同时接入）**：在「设置 → 账号与同步」将学习通与学校教务确立为核心双底座，并把 U校园 AI 版 5.0、雨课堂、Canvas LMS、中国大学MOOC、智慧树、在线 `.ics` 日历订阅统一收敛到单一 6 平台入口；支持多平台同时接入、独立隔离分区、OS 加密存储 Canvas Token，以及顶栏一键聚合同步/取消。',
  '- **Morning / Midnight Opal 视觉升级与新图标**：上线 9B 钛金微孔半调图标并修复 Windows 11 任务栏 AUMID 显示；重写双栏精读「通知中心」、全宽课程画廊与可折叠侧栏、午夜 00:00 前夜截止提醒；冷启动升级为无框悬浮 5 幕实景交互剧场与多平台直达引导。',
  '- **一键脱敏反馈与开源共建**：新增全应用「问题反馈与提 Issue」弹窗（4 场景预设 + 零隐私环境胶囊 + 一键跳转 GitHub Issue 模板）；配套脱敏 DOM 骨架导出工具，方便外校同学零隐私泄露提交新教务/新平台适配请求。',
  '- **工程防退化与安全加固**：落地 CSS 两层零翻转架构（`@layer legacy, redesigned`）、`npm run check:arch` 机械化架构守卫，升级 `zod` 消除高危依赖告警，MCP 新增受显式授权保护的教务学业汇总工具（共 17 工具）。',
  '',
  `[查看完整变更记录](https://github.com/xiaomai1011/StudyNext/blob/${tag}/docs/CHANGELOG.md)`,
  '',
  '## SHA256 校验',
  '',
  `\`StudyNext-Setup-${version}.exe\``,
  '',
  '```text',
  sha,
  '```',
  '',
  '发布附件另附 `release-manifest.json` 与 `.blockmap` 校验文件。安装只需下载 `.exe`。',
  ''
].join('\n')

writeFileSync(outFile, notes, 'utf8')
console.log(`Wrote release notes to ${outFile}`)
