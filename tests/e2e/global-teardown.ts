import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const MAX_ATTEMPTS = 5
const RETRY_DELAY_MS = 200
const E2E_TEMP_PREFIXES = [
  '.tmp-e2e-',
  '.tmp-account-e2e-',
  '.tmp-account-restart-e2e-',
  '.tmp-chaoxing-ui-',
  '.tmp-features-',
  '.tmp-legacy-readonly-e2e-',
  '.tmp-navigation-',
  '.tmp-small-',
  '.tmp-views-'
]

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function removeStaleTempDirs(root: string): void {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !E2E_TEMP_PREFIXES.some((prefix) => entry.name.startsWith(prefix)))
      continue
    // E2E specs create these workspace directories in the project root. Some
    // specs already remove theirs, but a crashed worker can leave one behind.
    // recursive+force with retries tolerates Windows EBUSY/EPERM lock races.
    rmSync(join(root, entry.name), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
}

export default async function globalTeardown(): Promise<void> {
  const root = process.cwd()
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      removeStaleTempDirs(root)
      return
    } catch (error) {
      if (attempt === MAX_ATTEMPTS) {
        // Electron/Chromium may still hold a handle just after the last
        // worker exits. Leftovers are git-ignored and `npm run clean:tmp`
        // can remove them later, so teardown must not fail the run.
        console.warn(`[global-teardown] 未能清理 E2E 临时目录: ${String(error)}`)
        return
      }
      await sleep(RETRY_DELAY_MS)
    }
  }
}
