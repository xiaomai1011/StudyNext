import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const MAX_ATTEMPTS = 5
const RETRY_DELAY_MS = 200

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function removeStaleTempDirs(root: string): void {
  for (const name of readdirSync(root)) {
    if (!name.startsWith('.tmp-')) continue
    // E2E specs create these workspace directories in the project root. Some
    // specs already remove theirs, but a crashed worker can leave one behind.
    // recursive+force with retries tolerates Windows EBUSY/EPERM lock races.
    rmSync(join(root, name), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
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
        console.warn(`[global-teardown] 未能清理 .tmp-* 临时目录: ${String(error)}`)
        return
      }
      await sleep(RETRY_DELAY_MS)
    }
  }
}
