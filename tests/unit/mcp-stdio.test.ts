import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough, Readable, Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_IN_FLIGHT_REQUESTS, MAX_MCP_FRAME_BYTES, serveStdio } from '../../src/mcp/protocol'
import { createToolRegistry } from '../../src/mcp/tools'

interface Reply {
  jsonrpc: string
  id: number | string | null
  result?: { content?: Array<{ type: string; text: string }>; isError?: boolean }
  error?: { code: number; message: string }
}

let dataDir: string
beforeEach(() => {
  dataDir = mkdtempSync(join(process.cwd(), '.tmp-mcp-stdio-'))
})
afterEach(() => rmSync(dataDir, { recursive: true, force: true }))

function rpc(method: string, id?: string | number, params?: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', method, id, params })
}

function capture() {
  let written = ''
  const stream = new Writable({
    write(chunk: Buffer, _encoding, next) {
      written += chunk.toString('utf8')
      next()
    }
  })
  return {
    stream,
    replies: () =>
      written
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Reply)
  }
}

async function exchange(...messages: string[]): Promise<Reply[]> {
  const payload = `${messages.join('\r\n')}\r\n`
  const input = Readable.from([payload.slice(0, 20), payload.slice(20)])
  const output = capture()
  await serveStdio(input, output.stream, createToolRegistry({ dataDir }), 'test-version')
  return output.replies()
}

function toolData(reply: Reply | undefined): unknown {
  return JSON.parse(reply?.result?.content?.[0]?.text ?? 'null')
}

describe('StudyNext stdio JSON-RPC', () => {
  it('negotiates supported versions, lists 17 schemas, and ignores notifications', async () => {
    const replies = await exchange(
      rpc('initialize', 1, { protocolVersion: '2025-06-18' }),
      rpc('notifications/initialized'),
      rpc('initialize', 2, { protocolVersion: '2025-03-26' }),
      rpc('initialize', 3, { protocolVersion: '2099-01-01' }),
      rpc('notifications/cancelled', undefined, { requestId: 'unknown' }),
      rpc('ping', 'ping'),
      rpc('tools/list', 5)
    )
    expect(replies.map(({ id }) => id)).toEqual([1, 2, 3, 'ping', 5])
    expect(replies[0]).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'studynext', version: 'test-version' }
      }
    })
    expect(replies[1]?.result).toMatchObject({ protocolVersion: '2025-03-26' })
    expect(replies[2]?.result).toMatchObject({ protocolVersion: '2024-11-05' })
    expect(replies[3]?.result).toEqual({})
    const registry = createToolRegistry({ dataDir })
    expect(replies[4]?.result).toEqual({ tools: registry.definitions })
    const names = new Set(registry.definitions.map(({ name }) => name))
    expect(names.size).toBe(17)
    expect(names.has('studynext_get_academic_summary')).toBe(true)
    for (const definition of registry.definitions) {
      expect(definition.inputSchema).toMatchObject({ type: 'object' })
      expect(definition.inputSchema).not.toHaveProperty('$schema')
    }
  })

  it('returns a single text result with freshness for successful calls and tool errors', async () => {
    const replies = await exchange(
      rpc('tools/call', 1, { name: 'studynext_get_briefing', arguments: { date: '2026-12-07' } }),
      rpc('tools/call', 2, { name: 'unknown', arguments: {} }),
      rpc('tools/call', 3, { name: 'studynext_get_schedule', arguments: { days: 32 } }),
      rpc('tools/call', 4, { name: 'studynext_get_task_detail', arguments: {} }),
      rpc('tools/call', 5, { name: 'studynext_search', arguments: null })
    )
    const byId = new Map(replies.map((reply) => [reply.id, reply]))
    expect(byId.get(1)?.result).toMatchObject({ content: [{ type: 'text' }], isError: false })
    expect(toolData(byId.get(1))).toMatchObject({
      date: '2026-12-07',
      todayClasses: [],
      freshness: { bridgeConnected: false, dbExists: false, warnings: expect.any(Array) }
    })
    for (const id of [2, 3, 4, 5]) {
      expect(byId.get(id)?.result).toMatchObject({ content: [{ type: 'text' }], isError: true })
      expect(toolData(byId.get(id))).toMatchObject({
        error: { code: id === 2 ? 'UNKNOWN_TOOL' : 'INVALID_ARGUMENTS' },
        freshness: { dbExists: false }
      })
    }
    expect(readdirSync(dataDir)).toEqual([])
  })

  it('returns an offline download as an MCP tool error without dropping the JSON body', async () => {
    const [reply] = await exchange(
      rpc('tools/call', 1, { name: 'studynext_download_course_materials', arguments: {} })
    )
    expect(reply?.result).toMatchObject({ content: [{ type: 'text' }], isError: true })
    expect(reply).not.toHaveProperty('error')
    expect(toolData(reply)).toMatchObject({
      status: 'bridge_offline',
      needsBridge: true,
      errorCode: 'BRIDGE_OFFLINE',
      alreadyLocal: [],
      message: expect.any(String),
      freshness: { bridgeConnected: false }
    })
  })

  it('distinguishes parse, request, and missing-method errors and keeps serving subsequent requests', async () => {
    expect(await exchange('{broken json', '42', rpc('no/such/method', 7), rpc('ping', 8))).toEqual([
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
      { jsonrpc: '2.0', id: 7, error: { code: -32601, message: 'Method not found' } },
      { jsonrpc: '2.0', id: 8, result: {} }
    ])
  })

  it('discards overlong byte frames across chunks and resynchronizes at the next newline', async () => {
    const input = Readable.from([
      '{"jsonrpc":"2.0","id":1,"method":"ping","padding":"',
      Buffer.from('界'.repeat(Math.floor(MAX_MCP_FRAME_BYTES / 3))),
      '"}\n',
      rpc('ping', 2)
    ])
    const output = capture()
    await serveStdio(input, output.stream, createToolRegistry({ dataDir }), 'test-version')
    expect(output.replies()).toEqual([
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: expect.any(String) } },
      { jsonrpc: '2.0', id: 2, result: {} }
    ])
  })

  it('rejects requests above the in-flight cap and accepts new work once a slot frees', async () => {
    const input = new PassThrough()
    const output = capture()
    const registry = createToolRegistry({ dataDir })
    let finish!: () => void
    const gate = new Promise<void>((resolve) => {
      finish = resolve
    })
    const call = vi.spyOn(registry, 'call').mockImplementation(async () => {
      await gate
      return { result: {}, isError: false }
    })
    const serving = serveStdio(input, output.stream, registry, 'test-version')
    input.write(
      Array.from({ length: MAX_IN_FLIGHT_REQUESTS + 1 }, (_, id) => rpc('tools/call', id)).join(
        '\n'
      ) + '\n'
    )
    try {
      await vi.waitFor(() =>
        expect(output.replies()).toContainEqual({
          jsonrpc: '2.0',
          id: MAX_IN_FLIGHT_REQUESTS,
          error: { code: -32000, message: expect.any(String) }
        })
      )
      expect(call).toHaveBeenCalledTimes(MAX_IN_FLIGHT_REQUESTS)
      finish()
      await vi.waitFor(() => expect(output.replies()).toHaveLength(MAX_IN_FLIGHT_REQUESTS + 1))
      input.end(rpc('tools/call', 'after-drain') + '\n')
    } finally {
      finish()
      input.end()
      await serving
    }
    expect(call).toHaveBeenCalledTimes(MAX_IN_FLIGHT_REQUESTS + 1)
    expect(output.replies().at(-1)).toMatchObject({ id: 'after-drain', result: { isError: false } })
  })

  it('waits for stdout drain before issuing further writes, including tool responses', async () => {
    let release!: () => void
    let count = 0
    const stream = new Writable({
      highWaterMark: 1,
      write(_chunk, _encoding, callback) {
        if (count++ === 0) release = callback
        else callback()
      }
    })
    const write = vi.spyOn(stream, 'write')
    const registry = createToolRegistry({ dataDir })
    vi.spyOn(registry, 'call').mockResolvedValue({ result: {}, isError: false })
    const input = Readable.from([
      [rpc('tools/call', 1), rpc('tools/call', 2), rpc('ping', 3)].join('\n')
    ])
    const serving = serveStdio(input, stream, registry, 'test-version')
    try {
      await vi.waitFor(() => expect(write).toHaveBeenCalled())
      expect(write).toHaveBeenCalledOnce()
      expect(write.mock.results[0]?.value).toBe(false)
    } finally {
      release?.()
      await serving
    }
    expect(write).toHaveBeenCalledTimes(3)
  })

  it('passes cancellation to an in-flight tool without replying to the notification', async () => {
    const input = new PassThrough()
    const output = capture()
    const registry = createToolRegistry({ dataDir })
    const call = vi.spyOn(registry, 'call').mockImplementation(async (_name, _input, signal) => {
      await new Promise<void>((resolve) =>
        signal?.addEventListener('abort', () => resolve(), { once: true })
      )
      return { result: {}, isError: false }
    })
    const serving = serveStdio(input, output.stream, registry, 'test-version')
    input.end(
      `${rpc('tools/call', 1, { name: 'x' })}\n${rpc('notifications/cancelled', undefined, { requestId: 1 })}\n${rpc('ping', 2)}\n`
    )
    await serving
    expect(call.mock.calls[0]?.[2]?.aborted).toBe(true)
    expect(output.replies()).toEqual([{ jsonrpc: '2.0', id: 2, result: {} }])
  })
})
