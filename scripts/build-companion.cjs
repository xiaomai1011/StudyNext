const { spawnSync } = require('node:child_process')
const { mkdirSync, statSync } = require('node:fs')
const { join } = require('node:path')

const root = join(__dirname, '..', 'companion', 'reminder-go')
const output = join(root, 'dist', 'studynext-reminder.exe')
const env = { ...process.env, CGO_ENABLED: '0', GOOS: 'windows', GOARCH: 'amd64' }
const args = [
  'build',
  '-trimpath',
  '-ldflags=-s -w -H=windowsgui',
  '-o',
  output,
  './cmd/studynext-reminder'
]

mkdirSync(join(root, 'dist'), { recursive: true })
let build = spawnSync('go', args, { cwd: root, env, stdio: 'inherit' })
if (build.error?.code === 'ENOENT' && process.platform === 'win32') {
  const go = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Go', 'bin', 'go.exe')
  build = spawnSync(go, args, { cwd: root, env, stdio: 'inherit' })
}
if (build.error) {
  console.error(`Could not run Go to build the reminder companion. ${build.error.message}`)
  process.exit(1)
}
if (build.status !== 0) process.exit(build.status ?? 1)
const bytes = statSync(output).size
console.log(`Built ${output} (${bytes} bytes, ${(bytes / 1_000_000).toFixed(6)} MB)`)
