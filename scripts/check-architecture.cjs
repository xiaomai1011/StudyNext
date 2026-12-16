const { existsSync, readdirSync, readFileSync } = require('node:fs')
const { extname, join, relative, resolve, sep } = require('node:path')

const DEFAULT_TS_MAX_LINES = 800
const DEFAULT_CSS_MAX_LINES = 1050

// 存量超限文件棘轮：只允许逐轮收缩，严禁再次膨胀。
// 上限 = Math.ceil(当前行数 / 10) * 10 + 20；重构拆分后请同步下调。
const LEGACY_LINE_CEILINGS = {
  'src/main/agent-bridge/server.ts': 930,
  'src/main/index.ts': 1240,
  'src/main/integrations/chaoxing/parsers/homework.ts': 910,
  'src/main/integrations/chaoxing/service.ts': 1340,
  'src/main/integrations/jwxt/adapters/zfsoft-parsers.ts': 1100,
  'src/main/integrations/jwxt/merge.ts': 870,
  'src/main/integrations/unipus/parsers.ts': 1010,
  'src/main/integrations/unipus/service.ts': 1220,
  'src/main/portal/download-helpers.ts': 1040,
  'src/main/portal/download-manager.ts': 1240,
  'src/main/portal/homework-dom-scripts.ts': 1090,
  'src/main/portal/homework-staging.ts': 990,
  'src/main/portal/service.ts': 1520,
  'src/main/storage/store.ts': 870,
  'src/renderer/src/App.tsx': 1470,
  'src/renderer/src/components/CommandPalette.tsx': 1460,
  'src/renderer/src/components/CourseActivitiesPanel.tsx': 830,
  'src/renderer/src/components/CourseNotebook.tsx': 1570,
  'src/renderer/src/components/TaskDetail.tsx': 960,
  'src/renderer/src/pages/Calendar.tsx': 1580,
  'src/renderer/src/pages/course-workspace/CourseMaterialsTab.tsx': 1640,
  'src/renderer/src/pages/CourseWorkspace.tsx': 1530,
  'src/renderer/src/pages/Dashboard.tsx': 850,
  'src/renderer/src/pages/Notices.tsx': 920,
  'src/renderer/src/pages/Portal.tsx': 910,
  'src/renderer/src/pages/Tasks.tsx': 1470,
  'src/renderer/src/styles.css': 3200,
  'src/renderer/src/ui/activities.css': 1290,
  'src/renderer/src/ui/course-studio.css': 2130,
  'src/renderer/src/ui/craft-delight.css': 4440,
  'src/renderer/src/ui/homework-submission.css': 1540,
  'src/renderer/src/ui/morning-opal.css': 4590,
  'src/renderer/src/ui/notebook.css': 1170,
  'src/renderer/src/ui/pages.css': 3000,
  'src/renderer/src/ui/quick-start.css': 2490,
  'src/renderer/src/ui/settings.css': 1660,
  'src/renderer/src/ui/studio.css': 5410,
  'src/shared/materials.ts': 920,
  'src/shared/today-schedule.ts': 940,
  'src/shared/types.ts': 1490
}

function countLines(content) {
  if (!content.length) return 0
  const lines = content.split(/\r?\n/)
  if (lines[lines.length - 1] === '') lines.pop()
  return lines.length
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(fullPath, out)
    else if (entry.isFile()) out.push(fullPath)
  }
  return out
}

function toPosixPath(value) {
  return value.split(sep).join('/')
}

function normalizeKey(value) {
  return toPosixPath(value).replace(/^\.\//, '')
}

function stripJsComments(source) {
  let output = ''
  let index = 0
  let quote = null
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (quote) {
      output += char
      if (char === '\\' && index + 1 < source.length) {
        output += source[index + 1]
        index += 2
        continue
      }
      if (char === quote) quote = null
      index += 1
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char
      output += char
      index += 1
      continue
    }
    if (char === '/' && next === '/') {
      index += 2
      while (index < source.length && source[index] !== '\n' && source[index] !== '\r') {
        index += 1
      }
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        if (source[index] === '\n') output += '\n'
        index += 1
      }
      index += 2
      continue
    }
    output += char
    index += 1
  }
  return output
}

function stripCssComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\r\n]/g, ' '))
}

function runArchitectureCheck(rootDir, options = {}) {
  const violations = []
  const shrinkOpportunities = []
  const ceilingSource = options.legacyCeilings ?? LEGACY_LINE_CEILINGS
  const legacyCeilings = new Map()
  for (const [key, value] of Object.entries(ceilingSource)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      legacyCeilings.set(normalizeKey(key), value)
    }
  }

  const srcDir = join(rootDir, 'src')
  const files = walkFiles(srcDir).sort()
  const relativeFiles = new Map()
  const fileContents = new Map()
  let checkedFiles = 0

  for (const file of files) {
    const extension = extname(file).toLowerCase()
    if (extension !== '.ts' && extension !== '.tsx' && extension !== '.css') continue
    const relativePath = toPosixPath(relative(rootDir, file))
    const content = readFileSync(file, 'utf8')
    relativeFiles.set(relativePath, file)
    fileContents.set(relativePath, content)
    checkedFiles += 1

    const lines = countLines(content)
    if (legacyCeilings.has(relativePath)) {
      const ceiling = legacyCeilings.get(relativePath)
      if (lines > ceiling) {
        violations.push({
          rule: 'legacy-file-ratchet',
          file: relativePath,
          message: `存量文件从上限 ${ceiling} 行反弹到 ${lines} 行；只允许逐轮收缩，请拆分模块并同步下调 scripts/check-architecture.cjs 中的 LEGACY_LINE_CEILINGS。`
        })
      } else if (ceiling - lines >= 100) {
        shrinkOpportunities.push({ file: relativePath, lines, ceiling })
      }
      continue
    }

    if (extension === '.css') {
      if (lines > DEFAULT_CSS_MAX_LINES) {
        violations.push({
          rule: 'new-file-line-limit',
          file: relativePath,
          message: `新增 CSS 文件共 ${lines} 行，超过上限 ${DEFAULT_CSS_MAX_LINES} 行；请拆分样式表并按 layers.css 的 @layer 规范引入。`
        })
      }
    } else if (lines > DEFAULT_TS_MAX_LINES) {
      violations.push({
        rule: 'new-file-line-limit',
        file: relativePath,
        message: `新增 TS/TSX 文件共 ${lines} 行，超过上限 ${DEFAULT_TS_MAX_LINES} 行；请拆分模块或提取复用逻辑。`
      })
    }
  }

  // 组件禁止裸 import .css：全仓 CSS 只能经 main.tsx -> ui/layers.css 进入 @layer。
  for (const [relativePath, content] of fileContents) {
    if (!relativePath.startsWith('src/renderer/src/')) continue
    if (!/\.(ts|tsx)$/i.test(relativePath)) continue
    if (relativePath === 'src/renderer/src/main.tsx') continue
    const stripped = stripJsComments(content)
    const importPattern = /\bimport\s+(?:[^;'"]*?\bfrom\s*)?['"]([^'"]+\.css)['"]/g
    for (const match of stripped.matchAll(importPattern)) {
      violations.push({
        rule: 'no-bare-css-import',
        file: relativePath,
        message: `禁止组件裸引入样式表 ${match[1]}；请统一经 src/renderer/src/ui/layers.css 的 @layer 引入。`
      })
    }
  }

  const layersRelative = 'src/renderer/src/ui/layers.css'
  const uiDir = join(rootDir, 'src', 'renderer', 'src', 'ui')
  const layersPath = join(rootDir, 'src', 'renderer', 'src', 'ui', 'layers.css')
  const redesignedFiles = new Set()

  if (!existsSync(layersPath)) {
    violations.push({
      rule: 'css-layer-architecture',
      file: layersRelative,
      message:
        '缺少全仓唯一样式表入口 src/renderer/src/ui/layers.css；请创建并声明 @layer legacy, redesigned; 后统一引入全部 CSS。'
    })
  } else {
    const rawLayers = fileContents.get(layersRelative) ?? readFileSync(layersPath, 'utf8')
    const layersCss = stripCssComments(rawLayers)
    if (!/@layer\s+legacy\s*,\s*redesigned\s*;/i.test(layersCss)) {
      violations.push({
        rule: 'css-layer-architecture',
        file: layersRelative,
        message: 'layers.css 缺少 `@layer legacy, redesigned;` 声明；请补齐层叠顺序声明。'
      })
    }
    const importPattern = /@import\b[^;]*(?:;|$)/g
    for (const match of layersCss.matchAll(importPattern)) {
      const statement = match[0].trim()
      if (!/layer\(\s*(?:legacy|redesigned)\s*\)/i.test(statement)) {
        violations.push({
          rule: 'css-layer-architecture',
          file: layersRelative,
          message: `禁止无层裸 @import（${statement}）；每条 @import 必须显式带 layer(legacy) 或 layer(redesigned)。`
        })
        continue
      }
      if (!/layer\(\s*redesigned\s*\)/i.test(statement)) continue
      const specifierMatch = statement.match(/['"]([^'"]+)['"]/)
      if (!specifierMatch) continue
      const importedPath = resolve(uiDir, specifierMatch[1])
      if (existsSync(importedPath)) redesignedFiles.add(importedPath)
    }
  }

  if (existsSync(uiDir)) {
    for (const entry of readdirSync(uiDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('-v2.css')) {
        redesignedFiles.add(join(uiDir, entry.name))
      }
    }
  }

  for (const file of [...redesignedFiles].sort()) {
    const relativePath = toPosixPath(relative(rootDir, file))
    const raw = fileContents.get(relativePath) ?? readFileSync(file, 'utf8')
    const css = stripCssComments(raw)
    if (/\.app-shell\.studio-shell\b/.test(css)) {
      violations.push({
        rule: 'no-specificity-hack-in-redesigned',
        file: relativePath,
        message:
          'redesigned 层禁止使用 .app-shell.studio-shell 选择器链抢权重；请移除特异度前缀，依赖 layer 层叠顺序。'
      })
    }
    if (/html\s*\[\s*data-theme\s*\]/i.test(css)) {
      violations.push({
        rule: 'no-specificity-hack-in-redesigned',
        file: relativePath,
        message:
          "redesigned 层禁止使用无值属性选择器 html[data-theme] 抢权重；真实主题规则请写 html[data-theme='dark'] 或 html[data-theme='light']。"
      })
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    shrinkOpportunities,
    checkedFiles
  }
}

function main() {
  const rootDir = resolve(__dirname, '..')
  const result = runArchitectureCheck(rootDir)
  if (result.ok) {
    console.log(`架构检查通过：已检查 ${result.checkedFiles} 个文件。`)
    for (const item of result.shrinkOpportunities) {
      console.log(
        `提示 可收缩 ${item.file}：当前 ${item.lines} 行，上限 ${item.ceiling} 行（可下调至少 100 行）。`
      )
    }
    process.exitCode = 0
    return
  }
  for (const violation of result.violations) {
    console.error(`FAIL [${violation.rule}] ${violation.file}: ${violation.message}`)
  }
  for (const item of result.shrinkOpportunities) {
    console.log(
      `提示 可收缩 ${item.file}：当前 ${item.lines} 行，上限 ${item.ceiling} 行（可下调至少 100 行）。`
    )
  }
  console.error(`架构检查失败：共 ${result.violations.length} 项违规。`)
  process.exitCode = 1
}

module.exports = {
  DEFAULT_TS_MAX_LINES,
  DEFAULT_CSS_MAX_LINES,
  LEGACY_LINE_CEILINGS,
  countLines,
  runArchitectureCheck
}

if (require.main === module) main()
