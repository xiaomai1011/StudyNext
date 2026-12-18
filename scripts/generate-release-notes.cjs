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
  '- **修复已提交 / 待批阅作业仍触发提醒**：Electron 提醒调度器、SQLite 投递重试层与 Windows Go 离线提醒伴侣统一排除 `submitted` / `pending_review` / `reviewed` / `done` 作业，并在平台同步转态或关闭作答时立即清理旧重试与刷新系统触发器。',
  '- **新版 README 与视觉展示**：升级项目主页与 2× Retina 深浅色实景截屏，补全零代码教务适配引导。',
  '- **延续 v0.8.0 全能力底座**：完整包含四大教务厂商只读适配、统一 6 平台第三方学习连接器、9B 新图标、双栏精读通知中心与 17 工具本地只读 MCP。',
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
