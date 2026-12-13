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
  '- **修复学习通章节预览**：`studentstudy` 区分主帧与子帧重定向，放行官方 `*.cldisk.com` 子框架；保留预览页原有 `Referer`，将官方 HTTP 子资源原地升级为 HTTPS，复用视图时忽略 `ERR_ABORTED`。',
  '- **修复章节附件预览**：PDF、PPT、DOCX 等附件通过 `ananas/status` 打开应用内只读 PDF 预览；无法预览时提供下载或回退到所属小节，不再打开会返回 404 的 `p.ananas.chaoxing.com/star3/origin/*.pdf` 链接。',
  '- **修复 U校园 会话误过期**：跨子域 SSO 换票成功时保留会话；内存刷新凭证失效时优先读取内嵌官方页的最新凭证，再尝试静默恢复。在内嵌页重新登录后自动复验会话。',
  '- **兼容 U校园 5.0 与旧版教材入口**：支持 `/_ipublishpc_default/pc.html`（校验 `sourceCallBackUrl` 与路由参数）及 `/_explorationpc_default/pc.html`。`course-v3:` 课程可回退到官方 5.0 课程资源页，并持久保留被动采集到的 5.0 路由；U校园分区将官方域的 HTTP 请求原地升级为 HTTPS。',
  '- **今日首页「等待批阅」角标去重**：全部为待审核时仅显示「N 项待审核」；混合状态显示「M 项待审核」和「共 N 项」。',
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
