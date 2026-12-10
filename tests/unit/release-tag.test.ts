import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { version } from '../../package.json'

describe('release tag gate', () => {
  it.each([
    { tag: `v${version}`, status: 0 },
    { tag: version, status: 1 },
    { tag: `V${version}`, status: 1 },
    { tag: `v${version}-mismatch`, status: 1 }
  ])('exits with $status for $tag', ({ tag, status }) => {
    const result = spawnSync(
      process.execPath,
      [join(process.cwd(), 'scripts/verify-release-tag.cjs')],
      {
        env: { ...process.env, RELEASE_TAG: tag },
        encoding: 'utf8'
      }
    )
    expect(result.status).toBe(status)
    if (status !== 0) expect(result.stderr).toContain(`Release tag must be v${version}`)
  })
})
