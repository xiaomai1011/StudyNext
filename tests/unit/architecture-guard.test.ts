import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const { runArchitectureCheck } = createRequire(__filename)(
  '../../scripts/check-architecture.cjs'
) as {
  runArchitectureCheck: (
    rootDir: string,
    options?: { legacyCeilings?: Record<string, number> }
  ) => {
    ok: boolean
    violations: Array<{ rule: string; file: string; message: string }>
    shrinkOpportunities: Array<{ file: string; lines: number; ceiling: number }>
    checkedFiles: number
  }
}

const repoRoot = resolve(__dirname, '..', '..')
const roots: string[] = []

function writeFile(root: string, relativePath: string, content: string): void {
  const fullPath = join(root, ...relativePath.split('/'))
  mkdirSync(dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content)
}

function lines(count: number): string {
  return (
    Array.from({ length: count }, (_, index) => `const line${index} = ${index}`).join('\n') + '\n'
  )
}

function makeFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'studynext-arch-'))
  roots.push(root)
  writeFile(root, 'src/renderer/src/main.tsx', "import './ui/layers.css'\n")
  writeFile(
    root,
    'src/renderer/src/ui/layers.css',
    [
      '@layer legacy, redesigned;',
      "@import './legacy.css' layer(legacy);",
      "@import './redesign-v2.css' layer(redesigned);",
      ''
    ].join('\n')
  )
  writeFile(root, 'src/renderer/src/ui/legacy.css', '.legacy { color: red; }\n')
  writeFile(
    root,
    'src/renderer/src/ui/redesign-v2.css',
    ['.redesign { color: blue; }', "html[data-theme='dark'] .redesign { color: white; }", ''].join(
      '\n'
    )
  )
  writeFile(root, 'src/renderer/src/components/Good.tsx', 'export const Good = () => null\n')
  writeFile(root, 'src/main/entry.ts', 'export const main = 1\n')
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('architecture guard', () => {
  it('passes on the real repository', () => {
    const result = runArchitectureCheck(repoRoot)
    expect(result.violations).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.checkedFiles).toBeGreaterThan(0)
  })

  it('passes on a compliant synthetic fixture', () => {
    const result = runArchitectureCheck(makeFixture())
    expect(result).toEqual({
      ok: true,
      violations: [],
      shrinkOpportunities: [],
      checkedFiles: 6
    })
  })

  it('rejects new files over the TS and CSS line limits', () => {
    const root = makeFixture()
    writeFile(root, 'src/renderer/src/components/Huge.tsx', lines(801))
    writeFile(root, 'src/renderer/src/ui/huge.css', lines(1051))

    const result = runArchitectureCheck(root)
    expect(result.ok).toBe(false)
    expect(result.violations).toContainEqual(
      expect.objectContaining({
        rule: 'new-file-line-limit',
        file: 'src/renderer/src/components/Huge.tsx'
      })
    )
    expect(result.violations).toContainEqual(
      expect.objectContaining({
        rule: 'new-file-line-limit',
        file: 'src/renderer/src/ui/huge.css'
      })
    )
  })

  it('ratchets legacy files and reports shrink opportunities', () => {
    const root = makeFixture()
    writeFile(root, 'src/legacy.ts', lines(50))

    const violated = runArchitectureCheck(root, {
      legacyCeilings: { 'src/legacy.ts': 40 }
    })
    expect(violated.ok).toBe(false)
    expect(violated.violations).toContainEqual(
      expect.objectContaining({ rule: 'legacy-file-ratchet', file: 'src/legacy.ts' })
    )

    const shrunk = runArchitectureCheck(root, {
      legacyCeilings: { 'src/legacy.ts': 200, 'src/deleted.ts': 100 }
    })
    expect(shrunk.ok).toBe(true)
    expect(shrunk.violations).toEqual([])
    expect(shrunk.shrinkOpportunities).toEqual([{ file: 'src/legacy.ts', lines: 50, ceiling: 200 }])
  })

  it('rejects bare CSS imports in components but ignores comments and main.tsx', () => {
    const root = makeFixture()
    writeFile(
      root,
      'src/renderer/src/components/Bad.tsx',
      [
        "import './bad.css'",
        "import styles from '../ui/bad.css'",
        'export const Bad = styles'
      ].join('\n')
    )
    writeFile(
      root,
      'src/renderer/src/components/CommentOnly.tsx',
      [
        "// import './ignored.css'",
        "/* import x from '../ui/ignored.css' */",
        'export const CommentOnly = () => null'
      ].join('\n')
    )

    const result = runArchitectureCheck(root)
    expect(result.ok).toBe(false)
    const bareImports = result.violations.filter(
      (violation) => violation.rule === 'no-bare-css-import'
    )
    expect(bareImports.length).toBeGreaterThan(0)
    expect(
      bareImports.every((violation) => violation.file === 'src/renderer/src/components/Bad.tsx')
    ).toBe(true)
  })

  it('rejects a missing layers.css entry point', () => {
    const root = makeFixture()
    rmSync(join(root, 'src', 'renderer', 'src', 'ui', 'layers.css'))

    const result = runArchitectureCheck(root)
    expect(result.ok).toBe(false)
    expect(result.violations).toContainEqual(
      expect.objectContaining({
        rule: 'css-layer-architecture',
        file: 'src/renderer/src/ui/layers.css'
      })
    )
  })

  it('rejects missing layer declaration and unlayered @import', () => {
    const root = makeFixture()
    writeFile(
      root,
      'src/renderer/src/ui/layers.css',
      ["@import './legacy.css';", "@import './redesign-v2.css' layer(redesigned);", ''].join('\n')
    )

    const result = runArchitectureCheck(root)
    expect(result.ok).toBe(false)
    const layerViolations = result.violations.filter(
      (violation) => violation.rule === 'css-layer-architecture'
    )
    expect(layerViolations).toHaveLength(2)
    expect(
      layerViolations.some((violation) => violation.message.includes('@layer legacy, redesigned'))
    ).toBe(true)
    expect(layerViolations.some((violation) => violation.message.includes('无层裸 @import'))).toBe(
      true
    )
  })

  it('rejects specificity hacks in redesigned CSS but allows comments and real theme selectors', () => {
    const root = makeFixture()
    writeFile(
      root,
      'src/renderer/src/ui/good-v2.css',
      [
        '/* html[data-theme] .app-shell.studio-shell */',
        "html[data-theme='dark'] .good { color: white; }",
        'html[data-theme="light"] .good { color: black; }',
        ''
      ].join('\n')
    )
    expect(runArchitectureCheck(root).ok).toBe(true)

    writeFile(
      root,
      'src/renderer/src/ui/bad-v2.css',
      [
        '.app-shell.studio-shell .bad { color: red; }',
        'html[data-theme] .bad { color: blue; }',
        ''
      ].join('\n')
    )
    writeFile(
      root,
      'src/renderer/src/ui/layers.css',
      [
        '@layer legacy, redesigned;',
        "@import './legacy.css' layer(legacy);",
        "@import './redesign-v2.css' layer(redesigned);",
        "@import './bad-v2.css' layer(redesigned);",
        ''
      ].join('\n')
    )

    const result = runArchitectureCheck(root)
    expect(result.ok).toBe(false)
    const specificityViolations = result.violations.filter(
      (violation) => violation.rule === 'no-specificity-hack-in-redesigned'
    )
    expect(
      specificityViolations.filter((violation) => violation.file.endsWith('bad-v2.css'))
    ).toHaveLength(2)
    expect(specificityViolations.some((violation) => violation.file.endsWith('good-v2.css'))).toBe(
      false
    )
  })
})
