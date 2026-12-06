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
  `StudyNext \`${tag}\` 是面向 Windows 学生的桌面学习工作台，集中管理课程、课表、作业、资料、笔记和截止提醒。`,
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
  '- **苹果式极简全站视觉重塑（Wave 1 – Wave 4）**：全新浅色陶瓷白 / 深色黑曜石双主题、同心圆角几何秩序、macOS 凹槽分段滑块、液态毛玻璃浮层与 13px 倒计时微环。',
  '- **Apple Calendar 级四视图课表统一**：周课表、日视图、月视图、时间轴与今日课程丝带全面统一为单层 16px 陶瓷/黑曜石整板，配备缎面课程色块、6px 课程色点、钴蓝今日徽章、1px 当前时间细针与同课程悬停聚光灯。',
  '- **高频工作台全面精修**：准考证式考试卡片、36×36 作业成绩环与教师批语引用卡、Pages/Craft 风格作业暂存写作台、双栏实时预览 `Ctrl+K` 命令面板、4px 章节进度条与 Finder 课件色标。',
  '- **Go 超轻量化后台提醒伴侣（`studynext-reminder.exe`）**：纯 Go 零 CGO 单文件伴侣（~7.3 MiB / 毫秒级冷启），退出主程序后直接读取共享 WAL 数据库并投递 Windows 原生 Toast 提醒，异常或缺失时无缝回退 Electron 检查器。',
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
