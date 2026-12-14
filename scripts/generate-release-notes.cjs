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
  '- **工作台、课程空间与智能课表升级**：「今天」页新增近 7 天学习节拍、桌台微语、负载预告与出分回声；「课程空间」新增几何底纹课程画廊与总览 Bento 面板。课表支持平台重复排课去重合并、待交作业与上课时间冲突提醒、月视图课程图例与调休角标。',
  '- **作业草稿保护与效率交互**：作业行内实时显示「已存草稿」或「已暂存待提交」微标签；作业准备区以事务方式清空草稿，关闭前保存待写入的修改。`Ctrl+K` 提供更详细的预览并置顶最近访问，按 `?` 可速查快捷键，任务详情可一键「复制提醒」。',
  '- **章节原文件下载与全局下载管理**：学习通章节附件优先获取原文件直链，并防止并发和同名文件冲突；PDF、PPT、DOCX 优先在应用内只读预览。学习通 CDN 与 U校园原生下载统一入队，可从顶栏常驻入口或「作业 → 下载管理」查看。',
  '- **学习通预览与 U校园 5.0 双壳修复**：学习通 `studentstudy` 预览支持官方 `*.cldisk.com` 子框架重定向，并将官方 HTTP 资源原地升级为 HTTPS。U校园兼容 5.0 新旧双壳入口，修复跨子域 SSO 会话误过期，内嵌页重新登录后自动复验。',
  '- **MCP 章节资源能力与存储/提醒可靠性**：MCP 新增 `chapter_resource` 批量下载与全文读取，支持笔记 `expectedRevision` 乐观锁并明确报告 Bridge 离线。SQLite 支持原子迁移并统一识别扩展忙锁码以便重试；Electron 与 Go 共享提醒投递状态，支持 60 秒租约恢复。发布校验新增 MCP 与 Go 提醒伴侣的 `extraResources` 哈希核验。',
  '- **免提权桌面同步**：新增 `npm run sync:desktop`，无需 UAC 提权即可将本地构建镜像同步至桌面版目录，并校验 `app.asar` 的 SHA-256。',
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
