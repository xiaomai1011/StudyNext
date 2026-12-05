import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { chromium, expect, test, _electron as electron } from '@playwright/test'
import { PORTAL_PARTITION } from '../../src/shared/constants'

const ROOT = process.cwd()
const ACCOUNT_UID = '10000001'
const COOKIE_NAME = 'e2e-restart-login'
const ELECTRON_BIN = join(
  ROOT,
  'node_modules',
  'electron',
  'dist',
  process.platform === 'win32' ? 'electron.exe' : 'electron'
)

let dataDir: string
let child: ChildProcess | null = null
let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | null = null

function terminateTestApp(): void {
  if (process.platform !== 'win32') {
    child?.kill()
    return
  }
  try {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$dir = '${dataDir.replace(/'/g, "''")}'; Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.CommandLine -like "*$dir*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
      ],
      { stdio: 'ignore' }
    )
  } catch {
    child?.kill()
  }
}

function baseEnv(noRelaunch: boolean): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  )
  env.STUDYNEXT_DATA_DIR = dataDir
  env.STUDYNEXT_TEST_NO_RELAUNCH = noRelaunch ? '1' : '0'
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

async function availablePort(): Promise<number> {
  const server = createServer()
  return new Promise((resolve, reject) => {
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close((error) => {
        if (error) reject(error)
        else if (address && typeof address !== 'string') resolve(address.port)
        else reject(new Error('Could not determine a port for Electron'))
      })
    })
  })
}

async function connectPage(port: number) {
  const cdp = `http://127.0.0.1:${port}`
  await expect
    .poll(
      async () => {
        try {
          return (await fetch(`${cdp}/json/version`)).ok
        } catch {
          return false
        }
      },
      { timeout: 25_000 }
    )
    .toBe(true)
  browser = await chromium.connectOverCDP(cdp)
  const context = browser.contexts()[0]
  if (!context) throw new Error('CDP browser has no default context')
  const page = context.pages()[0] ?? (await context.waitForEvent('page'))
  await expect(page.locator('.studio-topbar')).toBeVisible({ timeout: 20_000 })
  return page
}

function waitForExit(processHandle: ChildProcess): Promise<number | null> {
  if (processHandle.exitCode !== null) return Promise.resolve(processHandle.exitCode)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Electron process did not exit')), 25_000)
    processHandle.once('exit', (code) => {
      clearTimeout(timer)
      resolve(code)
    })
  })
}

test.beforeEach(() => {
  dataDir = mkdtempSync(join(ROOT, '.tmp-account-restart-e2e-'))
})

test.afterEach(async () => {
  await browser?.close().catch(() => undefined)
  terminateTestApp()
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('生产退出路径真正重启到未登录工作区', async () => {
  test.setTimeout(90_000)
  const args = ['.', '--no-sandbox', '--disable-gpu', `--user-data-dir=${dataDir}`]
  const setup = await electron.launch({ args, cwd: ROOT, env: baseEnv(true) })
  try {
    await setup.evaluate(
      async ({ session }, { partition, name, uid }) => {
        const portal = session.fromPartition(partition)
        await portal.cookies.set({ url: 'https://i.chaoxing.com/', name, value: 'fixture' })
        portal.protocol.handle('https', (request) => {
          if (new URL(request.url).pathname !== '/base') return new Response('', { status: 404 })
          return new Response(
            `<div id="frame_content">个人空间</div><script>var uid = ${uid}</script>`,
            {
              headers: { 'content-type': 'text/html; charset=utf-8' }
            }
          )
        })
      },
      { partition: PORTAL_PARTITION, name: COOKIE_NAME, uid: ACCOUNT_UID }
    )
    const page = await setup.firstWindow()
    await expect(page.locator('.studio-topbar')).toBeVisible()
    await expect(
      page.evaluate(() => window.studynext.chaoxing.completeWebLogin())
    ).resolves.toMatchObject({
      accountBound: true,
      workspaceRestarting: true,
      platformUid: ACCOUNT_UID
    })
  } finally {
    await setup.close()
  }

  const port = await availablePort()
  child = spawn(
    ELECTRON_BIN,
    [...args, `--remote-debugging-port=${port}`, '--host-resolver-rules=MAP * ~NOTFOUND'],
    {
      cwd: ROOT,
      env: baseEnv(false),
      stdio: 'ignore'
    }
  )
  const page = await connectPage(port)
  const before = await page.evaluate(() => window.studynext.bootstrap())
  expect(before.appInfo.workspace).toMatchObject({
    mode: 'account',
    id: expect.stringMatching(/^chaoxing-/)
  })
  const task = await page.evaluate(() =>
    window.studynext.tasks.create({
      title: 'restart-A-only-task',
      description: '',
      courseId: null,
      priority: 'medium',
      kind: 'homework',
      dueAt: '2030-01-01T00:00:00.000Z',
      reminderOffsets: []
    })
  )

  await expect(page.evaluate(() => window.studynext.chaoxing.logout())).resolves.toMatchObject({
    workspaceRestarting: true,
    status: { authState: 'logged_out', userDisconnected: true }
  })
  expect(await waitForExit(child)).toBe(0)
  await browser?.close().catch(() => undefined)
  browser = null

  const reloaded = await connectPage(port)
  const after = await reloaded.evaluate(() => window.studynext.bootstrap())
  expect(after.appInfo.workspace).toEqual({ id: 'local-default', mode: 'local', accountId: null })
  expect(after.chaoxing.authState).not.toBe('authenticated')
  expect(after.tasks.some((entry) => entry.id === task.id)).toBe(false)
  expect(existsSync(join(dataDir, 'chaoxing-credentials.enc'))).toBe(false)

  // Request a graceful shutdown through the real preload surface before cleanup.
  await reloaded.evaluate(() => window.studynext.window.quit()).catch(() => undefined)
})
