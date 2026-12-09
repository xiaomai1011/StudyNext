import { version } from '../../package.json'
import { serveStdio } from './protocol'
import { createToolRegistry, toolDefinitions } from './tools'
import { resolveDataDir } from './workspace'

function parseCommandLine(args: string[]) {
  let dataDir: string | undefined
  let listTools = false
  let stdio = false
  const positionals: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    switch (arg) {
      case '--data-dir': {
        const path = args[++index]
        if (!path?.trim() || path.startsWith('--') || dataDir !== undefined) {
          throw new Error('--data-dir requires one path.')
        }
        dataDir = path
        break
      }
      case '--list-tools':
        listTools = true
        break
      case '--stdio':
        stdio = true
        break
      default:
        if (arg?.startsWith('--')) throw new Error('Unknown command-line option.')
        if (arg !== undefined) positionals.push(arg)
    }
  }
  const [command, tool, json = '{}'] = positionals
  if (
    (listTools && (stdio || command)) ||
    (command && (stdio || command !== 'query' || !tool || positionals.length > 3))
  ) {
    throw new Error(
      'Usage: studynext-mcp [--data-dir <path>] [--stdio | --list-tools | query <toolName> [jsonArgs]]'
    )
  }
  return { dataDir, listTools, tool, json }
}

async function main(): Promise<void> {
  const args = parseCommandLine(process.argv.slice(2))
  if (args.listTools) {
    process.stdout.write(`${JSON.stringify(toolDefinitions, null, 2)}\n`)
    return
  }
  const registry = createToolRegistry({ dataDir: resolveDataDir(args.dataDir) })
  if (args.tool) {
    let input: unknown
    try {
      input = JSON.parse(args.json)
    } catch {
      throw new Error('Tool arguments must be valid JSON.')
    }
    const { result, isError } = await registry.call(args.tool, input)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    process.exitCode = isError ? 1 : 0
    return
  }
  try {
    await serveStdio(process.stdin, process.stdout, registry, version)
  } catch {
    throw new Error('StudyNext MCP stdio connection failed.')
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'StudyNext MCP failed.'
  process.stderr.write(`${message}\n`)
  process.exitCode = 1
})
