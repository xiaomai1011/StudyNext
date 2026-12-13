const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync
} = require('node:fs')
const { join, resolve, win32 } = require('node:path')

const DEFAULT_TARGET = 'D:\\StudyNext'
const EXE = 'StudyNext.exe'

function parseSyncArgs(args, env = process.env) {
  const options = {
    targetDir: env.STUDYNEXT_DESKTOP_DIR || DEFAULT_TARGET,
    skipBuild: false,
    noShortcuts: false
  }
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--dir': {
        const value = args[++i]
        if (!value || value.startsWith('--')) throw new Error('--dir 后必须提供目标目录。')
        options.targetDir = value
        break
      }
      case '--skip-build':
        options.skipBuild = true
        break
      case '--no-shortcuts':
        options.noShortcuts = true
        break
      default:
        throw new Error('未知参数：' + args[i])
    }
  }
  return options
}

function containsPath(first, second) {
  const relative = win32.relative(first, second)
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith('..\\') && !win32.isAbsolute(relative))
  )
}

function assertSeparate(target, protectedDir, label) {
  if (containsPath(target, protectedDir) || containsPath(protectedDir, target)) {
    throw new Error('目标目录不得与' + label + '重叠：' + protectedDir)
  }
}

function validateTargetDir(targetDir, { repoRoot, localAppData }) {
  const path = targetDir.replaceAll('/', '\\')
  const root = win32.parse(path).root
  if (!/^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+\\?)$/i.test(root)) {
    throw new Error('目标目录必须是 Windows 绝对路径。')
  }
  const components = path.replace(/^[a-z]:/i, '').split('\\')
  if (
    components.some(
      (part) =>
        /[<>:"|?*\u0000-\u001f]/.test(part) || (part !== '.' && part !== '..' && /[ .]$/.test(part))
    )
  ) {
    throw new Error('目标目录包含 Windows 不支持的路径字符。')
  }
  const normalized = win32.normalize(path)
  if (normalized === win32.parse(normalized).root) {
    throw new Error('目标目录不能是文件系统根目录。')
  }
  const target = normalized.replace(/\\$/, '')
  if (!localAppData) throw new Error('缺少 LOCALAPPDATA，无法安全定位 StudyNext 用户数据。')
  assertSeparate(target, win32.join(localAppData, 'StudyNext'), '用户数据目录')
  assertSeparate(target, win32.join(repoRoot, 'release', 'win-unpacked'), '构建产物目录')
  assertSeparate(target, repoRoot, '仓库目录')
  return target
}

// Resolve existing ancestors too, so a not-yet-created target cannot bypass
// the directory checks by pointing through a junction or a short path alias.
function physicalPath(path) {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync.native(path)
  const parent = win32.dirname(path)
  if (parent === path) throw new Error('无法访问路径：' + path)
  return win32.join(physicalPath(parent), win32.basename(path))
}

function checkPhysicalTarget(target, repoRoot, source, dataDirs) {
  const physical = physicalPath(target)
  const root = win32.parse(physical).root
  if (physical === root) throw new Error('目标目录不能指向文件系统根目录。')
  assertSeparate(physical, physicalPath(repoRoot), '仓库目录')
  assertSeparate(physical, physicalPath(source), '构建产物目录')
  for (const dir of dataDirs) {
    assertSeparate(target, dir, '用户数据目录')
    assertSeparate(physical, physicalPath(dir), '用户数据目录')
  }
  return physical
}

function requireDedicatedTarget(target) {
  const entry = lstatSync(target, { throwIfNoEntry: false })
  if (!entry) return
  if (!entry.isDirectory()) throw new Error('目标路径不是普通目录：' + target)
  // /MIR deletes extra files. Do not apply it to arbitrary populated folders.
  if (
    !lstatSync(join(target, EXE), { throwIfNoEntry: false })?.isFile() &&
    readdirSync(target).length > 0
  ) {
    throw new Error('目标目录不是空目录，也没有 StudyNext.exe；请选择专用安装目录。')
  }
  const entries = readdirSync(target, { withFileTypes: true, recursive: true })
  if (entries.some((item) => item.isSymbolicLink())) {
    throw new Error('目标目录含符号链接或联接点，无法安全镜像：' + target)
  }
}

function asarPath(dir) {
  return join(dir, 'resources', 'app.asar')
}

function sha256File(file) {
  const hash = createHash('sha256')
  const buffer = Buffer.alloc(1024 * 1024)
  const fd = openSync(file, 'r')
  try {
    for (let bytes; (bytes = readSync(fd, buffer, 0, buffer.length, null)) > 0; ) {
      hash.update(buffer.subarray(0, bytes))
    }
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

function verifyAsarMatch(sourceDir, targetDir) {
  const expected = sha256File(asarPath(sourceDir))
  if (sha256File(asarPath(targetDir)) !== expected) {
    throw new Error('app.asar 的 SHA-256 校验失败，目标文件与构建产物不一致。')
  }
  return expected
}

function run(command, args, options, label, acceptsStatus = (status) => status === 0) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) throw new Error(label + '：' + result.error.message)
  if (result.status === null || !acceptsStatus(result.status)) {
    throw new Error(label + '（退出码：' + (result.status ?? result.signal ?? '未知') + '）。')
  }
  return result.status
}

function buildUnpacked(repoRoot) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key]
  }
  run('npm run build:win:dir', [], { cwd: repoRoot, env, shell: true }, 'Windows 目录构建失败')
}

function runPowerShell(script, extraEnv, label, acceptsStatus) {
  const encoded = Buffer.from("$ErrorActionPreference = 'Stop'\n" + script, 'utf16le').toString(
    'base64'
  )
  return run(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { env: { ...process.env, ...extraEnv } },
    label,
    acceptsStatus
  )
}

function assertAppClosed(target, physicalTarget) {
  const status = runPowerShell(
    String.raw`
$running = Get-CimInstance Win32_Process -Filter "Name='StudyNext.exe'" | Where-Object {
  $_.ExecutablePath -ieq $env:STUDYNEXT_SYNC_EXE -or
  $_.ExecutablePath -ieq $env:STUDYNEXT_SYNC_PHYSICAL_EXE
}
if ($running) { exit 42 }
`,
    {
      STUDYNEXT_SYNC_EXE: join(target, EXE),
      STUDYNEXT_SYNC_PHYSICAL_EXE: join(physicalTarget, EXE)
    },
    '无法检查 StudyNext 进程',
    (code) => code === 0 || code === 42
  )
  if (status === 42) throw new Error('目标目录中的 StudyNext 正在运行，请完全退出后再同步。')
}

function updateUserIntegration(target) {
  runPowerShell(
    String.raw`
$target = $env:STUDYNEXT_SYNC_TARGET
$exe = Join-Path $target 'StudyNext.exe'
$icon = "$exe,0"
$desktop = [Environment]::GetFolderPath('Desktop')
if (-not $desktop -or -not $env:APPDATA) { throw 'Cannot locate user shortcut directories.' }
$programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$shell = New-Object -ComObject WScript.Shell
foreach ($directory in @($desktop, $programs)) {
  [IO.Directory]::CreateDirectory($directory) | Out-Null
  $shortcut = $shell.CreateShortcut((Join-Path $directory 'StudyNext.lnk'))
  $shortcut.TargetPath = $exe
  $shortcut.WorkingDirectory = $target
  $shortcut.IconLocation = $icon
  $shortcut.Arguments = ''
  $shortcut.Save()
}

$protocol = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\Classes\studynext')
try {
  $protocol.SetValue('', 'URL:StudyNext task activation')
  $protocol.SetValue('URL Protocol', '')
  $defaultIcon = $protocol.CreateSubKey('DefaultIcon')
  try { $defaultIcon.SetValue('', $icon) } finally { $defaultIcon.Dispose() }
  $command = $protocol.CreateSubKey('shell\open\command')
  try { $command.SetValue('', ('"{0}" "%1"' -f $exe)) } finally { $command.Dispose() }
} finally {
  $protocol.Dispose()
}
`,
    { STUDYNEXT_SYNC_TARGET: target },
    '更新当前用户的快捷方式或协议处理器失败'
  )
}

function main() {
  try {
    const options = parseSyncArgs(process.argv.slice(2))
    if (process.platform !== 'win32') throw new Error('桌面同步仅支持 Windows。')
    const repoRoot = resolve(__dirname, '..')
    const source = join(repoRoot, 'release', 'win-unpacked')
    const localAppData = process.env.LOCALAPPDATA
    const target = validateTargetDir(options.targetDir, { repoRoot, localAppData })
    const dataDirs = [join(localAppData, 'StudyNext')]
    if (process.env.APPDATA) dataDirs.push(join(process.env.APPDATA, 'StudyNext'))
    const override = process.env.STUDYNEXT_DATA_DIR?.trim()
    if (override) dataDirs.push(resolve(override), resolve(target, override))

    checkPhysicalTarget(target, repoRoot, source, dataDirs)
    if (!options.skipBuild) buildUnpacked(repoRoot)
    if (
      ![join(source, EXE), asarPath(source)].every((file) =>
        statSync(file, { throwIfNoEntry: false })?.isFile()
      )
    ) {
      throw new Error('release/win-unpacked 缺少 StudyNext.exe 或 app.asar；请重新构建后再同步。')
    }

    const physicalTarget = checkPhysicalTarget(target, repoRoot, source, dataDirs)
    requireDedicatedTarget(target)
    assertAppClosed(target, physicalTarget)
    mkdirSync(target, { recursive: true })
    run(
      'robocopy.exe',
      [source, target, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:1', '/XJ'],
      {},
      '镜像复制失败',
      (status) => status >= 0 && status <= 7
    )

    const sha256 = verifyAsarMatch(source, target)
    console.log('已同步至 ' + target + '；app.asar SHA-256：' + sha256.slice(0, 16))
    if (options.noShortcuts) {
      console.log('已跳过快捷方式和 studynext:// 协议注册。')
    } else {
      updateUserIntegration(target)
      console.log('已更新当前用户的桌面、开始菜单快捷方式及 studynext:// 协议。')
    }
    const legacyInstall = 'C:\\Program Files\\StudyNext'
    if (win32.relative(target, legacyInstall) && existsSync(join(legacyInstall, EXE))) {
      console.log(
        '提示：可卸载旧的 C:\\Program Files\\StudyNext 副本，再同步一次以恢复快捷方式和协议。'
      )
    }
  } catch (error) {
    console.error('桌面同步失败：' + error.message)
    process.exitCode = 1
  }
}

module.exports = { parseSyncArgs, validateTargetDir, verifyAsarMatch }

if (require.main === module) main()
