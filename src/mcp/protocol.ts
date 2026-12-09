import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type { ToolRegistry } from './tools'

const BASE_PROTOCOL_VERSION = '2024-11-05'
const SUPPORTED_VERSIONS = new Set([BASE_PROTOCOL_VERSION, '2025-03-26', '2025-06-18'])

type RequestId = string | number | null

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function requestId(value: unknown): RequestId | undefined {
  return value === null ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
    ? value
    : undefined
}

/** Serve newline-delimited MCP messages. Only JSON-RPC replies go to the output stream. */
export async function serveStdio(
  input: Readable,
  output: Writable,
  registry: ToolRegistry,
  version: string
): Promise<void> {
  const lines = createInterface({ input, terminal: false, crlfDelay: Infinity })
  const pending = new Map<RequestId, AbortController>()
  const calls = new Set<Promise<void>>()
  let outputClosed = false
  const stopWriting = (): void => {
    outputClosed = true
    lines.close()
    for (const controller of pending.values()) controller.abort()
  }
  output.on('error', stopWriting)
  output.on('close', stopWriting)

  const send = (id: RequestId, body: object): void => {
    if (!outputClosed) output.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...body })}\n`)
  }
  const sendError = (id: RequestId, code: number, message: string): void => {
    send(id, { error: { code, message } })
  }

  try {
    for await (const line of lines) {
      if (!line.trim()) continue
      let message: Record<string, unknown> | undefined
      try {
        message = record(JSON.parse(line))
      } catch {
        sendError(null, -32700, 'Parse error')
        continue
      }
      const id = requestId(message?.id)
      if (
        message?.jsonrpc !== '2.0' ||
        typeof message.method !== 'string' ||
        ('id' in message && id === undefined)
      ) {
        sendError(id ?? null, -32600, 'Invalid Request')
        continue
      }
      const params = record(message.params)
      if (id === undefined) {
        if (message.method === 'notifications/cancelled') {
          const cancelled = requestId(params?.requestId)
          if (cancelled !== undefined) pending.get(cancelled)?.abort()
        }
        continue
      }

      switch (message.method) {
        case 'initialize': {
          const requested = params?.protocolVersion
          const protocolVersion =
            typeof requested === 'string' && SUPPORTED_VERSIONS.has(requested)
              ? requested
              : BASE_PROTOCOL_VERSION
          send(id, {
            result: {
              protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: 'studynext', version }
            }
          })
          break
        }
        case 'ping':
        case 'notifications/initialized':
        case 'notifications/cancelled':
          send(id, { result: {} })
          break
        case 'tools/list':
          send(id, { result: { tools: registry.definitions } })
          break
        case 'tools/call': {
          if (pending.has(id)) {
            sendError(id, -32600, 'Duplicate request id')
            break
          }
          const controller = new AbortController()
          pending.set(id, controller)
          const name = typeof params?.name === 'string' ? params.name : ''
          const call = registry
            .call(name, params?.arguments, controller.signal)
            .then(({ result, isError }) => {
              if (controller.signal.aborted) return
              send(id, {
                result: {
                  content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
                  isError
                }
              })
            })
            .catch(() => {
              if (!controller.signal.aborted) sendError(id, -32603, 'Internal error')
            })
            .finally(() => {
              pending.delete(id)
              calls.delete(call)
            })
          calls.add(call)
          break
        }
        default:
          sendError(id, -32601, 'Method not found')
      }
    }
  } finally {
    await Promise.all(calls)
    lines.close()
    output.off('error', stopWriting)
    output.off('close', stopWriting)
  }
}
