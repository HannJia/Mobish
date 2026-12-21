// @vitest-environment node
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { createMcpService, loadMcpSdk } = require('../../app-main/mcpService.cjs')

type Call = { tool: string; args: Record<string, unknown>; grants: Record<string, { read: boolean; write: boolean }>; quickNotes: boolean; client: string }
let directory: string
let service: any
let calls: Call[]
const LEGACY = '2025-06-18'
const MODERN = '2026-07-28'

async function freePort(): Promise<number> {
  return new Promise(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => { const port = (probe.address() as any).port; probe.close(() => resolve(port)) })
  })
}

function make(reply: (call: Call) => unknown = call => ({ ok: true, text: 'done:' + call.tool, summary: 'ok' })) {
  return createMcpService({
    settingsPath: join(directory, 'mcp.json'), logPath: join(directory, 'mcp-log.json'),
    encrypt: (value: string) => 'enc:' + Buffer.from(value).toString('base64'),
    decrypt: (value: string) => Buffer.from(value.slice(4), 'base64').toString(),
    callRenderer: async (call: Call) => { calls.push(call); return reply(call) },
    version: '1.2.9', loadSdk: loadMcpSdk,
  })
}

// 每次新开连接：服务重启后不复用旧的保持连接。
function request(url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; raw: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: init.method || 'GET', headers: init.headers, agent: false }, res => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { raw += chunk })
      res.on('end', () => resolve({ status: res.statusCode || 0, raw }))
    })
    req.on('error', reject)
    req.end(init.body)
  })
}

async function post(body: unknown, headers: Record<string, string> = {}, token = service.state().token) {
  const response = await request(service.state().url, { method: 'POST', body: JSON.stringify(body), headers: {
    'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + token, ...headers } })
  const data = response.raw.split('\n').find(line => line.startsWith('data: '))
  let json: any
  try { json = JSON.parse(data ? data.slice(6) : response.raw) } catch { json = response.raw }
  return { status: response.status, json }
}
const legacyInit = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: 'claude-code', version: '9.9' } } }
const meta = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'codex', version: '1.0' } }
const modern = (method: string, name?: string) => ({ 'mcp-protocol-version': MODERN, 'mcp-method': method, ...(name ? { 'mcp-name': name } : {}) })

beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'mobish-mcp-')); calls = [] })
afterEach(async () => { await service?.stop(); service = undefined; rmSync(directory, { recursive: true, force: true }) })

describe('Agent 连接（MCP）本机服务', () => {
  it('is off by default, stores only an encrypted token, and serves both protocol eras once enabled', async () => {
    service = make()
    expect(service.state()).toMatchObject({ enabled: false, running: false, token: '' })
    const port = await freePort()
    await service.update({ port })
    await service.update({ enabled: true, grant: { novelId: 'book', read: false, write: true } })
    const state = service.state()
    expect(state).toMatchObject({ enabled: true, running: true, port, url: `http://127.0.0.1:${port}/mcp`, grants: { book: { read: true, write: true } } })
    expect(state.token).toMatch(/^[A-Za-z0-9_-]{40,}$/)
    expect(readFileSync(join(directory, 'mcp.json'), 'utf8')).not.toContain(state.token)

    const init = await post(legacyInit)
    expect(init.json.result).toMatchObject({ protocolVersion: LEGACY, serverInfo: { name: 'mobish', version: '1.2.9' } })
    expect(init.json.result.instructions).toContain('list_works')
    const list = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, { 'mcp-protocol-version': LEGACY })
    expect(list.json.result.tools.map((tool: any) => tool.name)).toEqual(['list_works', 'get_work_overview', 'get_chapter_plan', 'read_chapter',
      'get_codex', 'get_chapter_revision', 'search_work', 'write_chapter', 'add_quick_note', 'propose_candidates'])
    const legacyCall = await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_chapter', arguments: { work_id: 'book', chapter_number: 2 } } },
      { 'mcp-protocol-version': LEGACY, 'user-agent': 'claude-code/9.9' })
    expect(legacyCall.json.result.content[0].text).toBe('done:read_chapter')
    expect(calls[0]).toMatchObject({ tool: 'read_chapter', args: { work_id: 'book', chapter_number: 2 }, grants: { book: { read: true, write: true } }, quickNotes: false })

    const discover = await post({ jsonrpc: '2.0', id: 4, method: 'server/discover', params: { _meta: meta } }, modern('server/discover'))
    expect(discover.json.result.supportedVersions).toContain(MODERN)
    const modernCall = await post({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'list_works', arguments: {}, _meta: meta } }, modern('tools/call', 'list_works'))
    expect(modernCall.json.result.content[0].text).toBe('done:list_works')
    expect(calls[1].client).toBe('codex 1.0')
    expect(service.state().log.map((row: any) => row.tool)).toEqual(['list_works', 'read_chapter'])

    // 重开软件：令牌从加密存储读回，同一个令牌仍然能用。
    const token = state.token
    await service.stop()
    service = make()
    await service.start()
    expect(service.state()).toMatchObject({ enabled: true, running: true, token })
    expect((await post(legacyInit)).status).toBe(200)

    // 系统安全存储变了、令牌解不开：不启动，告诉作者换一个。
    await service.stop()
    service = createMcpService({
      settingsPath: join(directory, 'mcp.json'), logPath: join(directory, 'mcp-log.json'),
      encrypt: (value: string) => 'enc:' + value, decrypt: () => '', callRenderer: async () => ({ ok: true, text: '', summary: '' }),
      version: '1.2.9', loadSdk: loadMcpSdk,
    })
    expect(await service.start()).toMatchObject({ enabled: true, running: false, error: expect.stringContaining('请点「换一个」') })
    expect(await service.regenerateToken()).toMatchObject({ running: true, error: '' })
  })

  it('rejects a wrong token, a foreign web page, an unknown path, bad tool arguments and a switched-off service', async () => {
    service = make()
    await service.update({ port: await freePort() })
    await service.update({ enabled: true })
    expect((await post(legacyInit, {}, 'wrong-token')).status).toBe(401)
    expect((await post(legacyInit, { origin: 'https://evil.example' })).status).toBe(403)
    const other = await request(service.state().url.replace('/mcp', '/other'), { headers: { authorization: 'Bearer ' + service.state().token } })
    expect(other.status).toBe(404)
    const bad = await post({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'read_chapter', arguments: { work_id: 'book', chapter_number: 0 } } },
      { 'mcp-protocol-version': LEGACY })
    expect(JSON.stringify(bad.json)).toMatch(/error|isError/)
    expect(calls).toHaveLength(0)

    const old = service.state().token
    await service.regenerateToken()
    expect(service.state().token).not.toBe(old)
    expect((await post(legacyInit, {}, old)).status).toBe(401)
    expect((await post(legacyInit)).status).toBe(200)

    const url = service.state().url
    await service.update({ enabled: false })
    expect(service.state().running).toBe(false)
    await expect(request(url, { method: 'POST' })).rejects.toThrow()
  })

  it('reports a renderer failure to the agent as a tool error and logs it, and explains a busy port', async () => {
    service = make(() => ({ ok: false, error: '作者没有授权你写入《雾港》。只能读取。' }))
    const port = await freePort()
    await service.update({ port })
    await service.update({ enabled: true })
    const reply = await post({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'write_chapter', arguments: { work_id: 'book', content: '正文' } } },
      { 'mcp-protocol-version': LEGACY })
    expect(reply.json.result).toMatchObject({ isError: true, content: [{ type: 'text', text: '作者没有授权你写入《雾港》。只能读取。' }] })
    expect(service.state().log[0]).toMatchObject({ tool: 'write_chapter', workId: 'book', ok: false })

    const blocker = make()
    await expect(blocker.update({ port })).resolves.toBeTruthy()
    const busy = await blocker.update({ enabled: true })
    expect(busy).toMatchObject({ running: false, error: `端口 ${port} 已被别的程序占用，请换一个端口。` })
    await blocker.stop()
  })

  it('limits concurrent calls to four and calls per minute to 120', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    service = make(async call => { await gate; return { ok: true, text: 'done:' + call.tool, summary: 'ok' } })
    await service.update({ port: await freePort() })
    await service.update({ enabled: true })
    const call = (id: number) => post({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'list_works', arguments: {} } }, { 'mcp-protocol-version': LEGACY })
    const waiting = [1, 2, 3, 4].map(call)
    while (calls.length < 4) await new Promise(resolve => setTimeout(resolve, 10))
    const fifth = await call(5)
    expect(fifth.json.result).toMatchObject({ isError: true, content: [{ text: '同时进行的调用太多，请等前面的完成后再试。' }] })
    release()
    for (const reply of await Promise.all(waiting)) expect(reply.json.result.content[0].text).toBe('done:list_works')

    for (let id = 6; id < 6 + 116; id++) expect((await call(id)).json.result.isError).toBeFalsy()
    const limited = await call(200)
    expect(limited.json.result).toMatchObject({ isError: true, content: [{ text: '调用太频繁，请一分钟后再试。' }] })
    expect(calls).toHaveLength(120)
  })
})
