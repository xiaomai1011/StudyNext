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
  '- **面向外部 Agent 的 16 工具本地 MCP / Agent Bridge 接口**：支持离线查询双平台学习数据。桌面端在线时支持批量限流下载课件、PDF/PPTX（按幻灯片实际顺序提取，含备注）/DOCX/纯文本分页提取与缓存、脱敏 FTS5 中文全文检索，以及默认关闭、保护手写内容的受控学习笔记回写与实时同步。',
  '- **U校园 AI 版 5.0 可选接入**：官方 SSO 登录与自动识别，隔离分区内恢复会话、过期时保留缓存，被动只读采集教材目录与进度；支持双平台数据汇总与来源筛选。',
  '- **全链路安全与强隔离加固**：启用 4 项 Electron 生产熔断器，采用结构化 IPC 错误码，校验 Agent Bridge `Host` 与实时 UID；Electron/MCP/Go 三端均以规范路径防止 NTFS Junction 逃逸，隔离运行不修改宿主系统集成，Release 工作流强制校验 Tag，并在打包前运行全量单测和 MCP/Electron 冒烟测试。',
  '- **核心架构模块化与体验打磨**：`src/mcp/tools/`、`src/main/integrations/chaoxing/service/` 与 `Settings` 页面完成无环模块化拆分，清理 225 条死 CSS 声明，笔记页新增单色 `MCP` 来源角标。',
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
