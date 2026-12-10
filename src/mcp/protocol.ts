import { once } from 'node:events'
import type { Readable, Writable } from 'node:stream'
import type { ToolRegistry } from './tools'

export const MAX_MCP_FRAME_BYTES = 1024 * 1024
export const MAX_IN_FLIGHT_REQUESTS = 16

/** A null frame marks an oversized line; discard through its newline to resync. */
async function* readFrames(input: Readable): AsyncGenerator<string | null> {
  const frame = Buffer.allocUnsafe(MAX_MCP_FRAME_BYTES)
  let length = 0
  let oversized = false
  for await (const rawChunk of input) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as string)
    let start = 0
    while (start < chunk.length) {
      const newline = chunk.indexOf(0x0a, start)
      const end = newline === -1 ? chunk.length : newline
      const size = end - start
      if (!oversized) {
        if (length + size > frame.length) {
          oversized = true
        } else {
          chunk.copy(frame, length, start, end)
          length += size
        }
      }
      if (newline === -1) break
      yield oversized ? null : frame.toString('utf8', 0, length)
      length = 0
      oversized = false
      start = newline + 1
    }
  }
  if (oversized || length > 0) yield oversized ? null : frame.toString('utf8', 0, length)
}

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
  const pending = new Map<RequestId, AbortController>()
  const calls = new Set<Promise<void>>()
  const outputLifetime = new AbortController()
  const stopWriting = (): void => {
    outputLifetime.abort()
    input.destroy()
    for (const controller of pending.values()) controller.abort()
  }
  output.on('error', stopWriting)
  output.on('close', stopWriting)

  // The input loop awaits its own writes, and each tool occupies its slot
  // until its reply is written. At most the active tools plus one inline reply
  // can be queued behind a slow stdout consumer.
  let writes = Promise.resolve()
  const send = (id: RequestId, body: object): Promise<void> => {
    writes = writes.then(async () => {
      if (outputLifetime.signal.aborted) return
      try {
        if (!output.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...body })}\n`)) {
          await once(output, 'drain', { signal: outputLifetime.signal })
        }
      } catch {
        stopWriting()
      }
    })
    return writes
  }
  const sendError = (id: RequestId, code: number, message: string): Promise<void> =>
    send(id, { error: { code, message } })

  try {
    if (output.destroyed || output.writableEnded) return
    for await (const line of readFrames(input)) {
      if (outputLifetime.signal.aborted) break
      if (line === null) {
        await sendError(null, -32600, 'Request exceeds the maximum frame size')
        continue
      }
      if (!line.trim()) continue
      let message: Record<string, unknown> | undefined
      try {
        message = record(JSON.parse(line))
      } catch {
        await sendError(null, -32700, 'Parse error')
        continue
      }
      const id = requestId(message?.id)
      if (
        message?.jsonrpc !== '2.0' ||
        typeof message.method !== 'string' ||
        ('id' in message && id === undefined)
      ) {
        await sendError(id ?? null, -32600, 'Invalid Request')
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

      if (pending.size >= MAX_IN_FLIGHT_REQUESTS) {
        await sendError(id, -32000, 'Too many concurrent requests')
        continue
      }

      switch (message.method) {
        case 'initialize': {
          const requested = params?.protocolVersion
          const protocolVersion =
            typeof requested === 'string' && SUPPORTED_VERSIONS.has(requested)
              ? requested
              : BASE_PROTOCOL_VERSION
          await send(id, {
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
          await send(id, { result: {} })
          break
        case 'tools/list':
          await send(id, { result: { tools: registry.definitions } })
          break
        case 'tools/call': {
          if (pending.has(id)) {
            await sendError(id, -32600, 'Duplicate request id')
            break
          }
          const controller = new AbortController()
          pending.set(id, controller)
          const name = typeof params?.name === 'string' ? params.name : ''
          const call = registry
            .call(name, params?.arguments, controller.signal)
            .then(({ result, isError }) => {
              if (controller.signal.aborted) return
              return send(id, {
                result: {
                  content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
                  isError
                }
              })
            })
            .catch(() => {
              if (!controller.signal.aborted) return sendError(id, -32603, 'Internal error')
            })
            .finally(() => {
              pending.delete(id)
              calls.delete(call)
            })
          calls.add(call)
          break
        }
        default:
          await sendError(id, -32601, 'Method not found')
      }
    }
  } catch (error) {
    if (!outputLifetime.signal.aborted) {
      stopWriting()
      throw error
    }
  } finally {
    await Promise.all(calls)
    output.off('error', stopWriting)
    output.off('close', stopWriting)
  }
}
