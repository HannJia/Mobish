import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'

const requireLocal = createRequire(import.meta.url)
const { createLocalModelCors, DEFAULT_ALLOW_HEADERS, DEFAULT_MCP_PORT, isLoopbackModelUrl } = requireLocal('./localModelCors.cjs')

function invoke(handler, details) {
  let result
  handler(details, value => { result = value })
  return result
}

describe('local model desktop CORS compatibility', () => {
  it('only recognizes explicit IPv4 loopback HTTP ports outside Vite and MCP', () => {
    expect(isLoopbackModelUrl('http://127.0.0.1:3425/v1', new Set())).toBe(true)
    expect(isLoopbackModelUrl('http://localhost:9999/models', new Set())).toBe(true)
    expect(isLoopbackModelUrl(`http://127.0.0.1:${DEFAULT_MCP_PORT}/mcp`, new Set([DEFAULT_MCP_PORT]))).toBe(false)
    expect(isLoopbackModelUrl('http://localhost:5173/src/main.ts', new Set())).toBe(false)
    expect(isLoopbackModelUrl('https://127.0.0.1:3425/v1', new Set())).toBe(false)
    expect(isLoopbackModelUrl('http://[::1]:3425/v1', new Set())).toBe(false)
    expect(isLoopbackModelUrl('http://192.168.1.5:3425/v1', new Set())).toBe(false)
    expect(isLoopbackModelUrl('http://127.0.0.1/v1', new Set())).toBe(false)
  })

  it('scopes request header changes to the main webContents and loopback model URL', () => {
    const cors = createLocalModelCors({ webContents: { id: 7 }, getExcludedPorts: () => [39260] })
    const changed = invoke(cors.onBeforeSendHeaders, {
      id: 1, webContentsId: 7, method: 'POST', url: 'http://127.0.0.1:3425/v1/chat/completions',
      requestHeaders: { Origin: 'null', origin: 'duplicate', Authorization: 'Bearer x', 'X-Trace': 'keep' },
    })
    expect(changed.requestHeaders).toEqual({ Authorization: 'Bearer x', 'X-Trace': 'keep' })
    expect(invoke(cors.onBeforeSendHeaders, {
      id: 2, webContentsId: 8, method: 'POST', url: 'http://127.0.0.1:3425/v1/chat/completions',
      requestHeaders: { Origin: 'null', 'X-Trace': 'keep' },
    })).toEqual({})
    expect(invoke(cors.onBeforeSendHeaders, {
      id: 3, webContentsId: 7, method: 'POST', url: 'http://127.0.0.1:39260/mcp',
      requestHeaders: { Origin: 'null' },
    })).toEqual({})
  })

  it('records preflight requested headers and rewrites rejected or incomplete OPTIONS responses', () => {
    const cors = createLocalModelCors({ webContents: { id: 7 } })
    invoke(cors.onBeforeSendHeaders, {
      id: 10, webContentsId: 7, method: 'OPTIONS', url: 'http://localhost:3425/v1/models',
      requestHeaders: { Origin: 'null', 'Access-Control-Request-Headers': 'Authorization, X-Custom' },
    })
    expect(cors.getPendingPreflightCount()).toBe(1)
    const rewritten = invoke(cors.onHeadersReceived, {
      id: 10, webContentsId: 7, method: 'OPTIONS', url: 'http://localhost:3425/v1/models', statusCode: 405,
      responseHeaders: { 'Content-Type': ['text/plain'], 'X-Upstream': ['kept'] },
    })
    expect(rewritten.statusLine).toBe('HTTP/1.1 204 No Content')
    expect(rewritten.responseHeaders).toMatchObject({
      'Access-Control-Allow-Origin': ['*'],
      'Access-Control-Allow-Methods': ['GET, POST, PUT, PATCH, DELETE, OPTIONS'],
      'Access-Control-Allow-Headers': ['Authorization, X-Custom'],
      'X-Upstream': ['kept'],
    })
    expect(cors.getPendingPreflightCount()).toBe(0)
    const defaults = invoke(cors.onHeadersReceived, {
      id: 11, webContentsId: 7, method: 'OPTIONS', url: 'http://localhost:3425/v1/models', statusCode: 200,
      responseHeaders: {},
    })
    expect(defaults.statusLine).toBe('HTTP/1.1 204 No Content')
    expect(defaults.responseHeaders['Access-Control-Allow-Headers']).toEqual([DEFAULT_ALLOW_HEADERS])
  })

  it('keeps successful preflight and ordinary status codes while adding only missing CORS headers', () => {
    const cors = createLocalModelCors({ webContents: { id: 7 } })
    const preflight = invoke(cors.onHeadersReceived, {
      id: 20, webContentsId: 7, method: 'OPTIONS', url: 'http://127.0.0.1:3425/v1/models', statusCode: 204,
      responseHeaders: { 'Access-Control-Allow-Origin': ['https://allowed.example'], 'X-Keep': ['yes'] },
    })
    expect(preflight).toEqual({ responseHeaders: { 'Access-Control-Allow-Origin': ['https://allowed.example'], 'X-Keep': ['yes'] } })
    const ordinary = invoke(cors.onHeadersReceived, {
      id: 21, webContentsId: 7, method: 'POST', url: 'http://127.0.0.1:3425/v1/chat/completions', statusCode: 401,
      responseHeaders: { 'X-Keep': ['yes'] },
    })
    expect(ordinary).toEqual({ responseHeaders: { 'X-Keep': ['yes'], 'Access-Control-Allow-Origin': ['*'] } })
    const existing = invoke(cors.onHeadersReceived, {
      id: 22, webContentsId: 7, method: 'POST', url: 'http://127.0.0.1:3425/v1/chat/completions', statusCode: 500,
      responseHeaders: { 'access-control-allow-origin': ['https://kept.example'] },
    })
    expect(existing.responseHeaders['access-control-allow-origin']).toEqual(['https://kept.example'])
  })

  it('bounds pending preflight state', () => {
    const cors = createLocalModelCors({ webContents: { id: 7 }, maxPending: 2 })
    for (const id of [1, 2, 3]) invoke(cors.onBeforeSendHeaders, {
      id, webContentsId: 7, method: 'OPTIONS', url: 'http://127.0.0.1:3425/v1/models', requestHeaders: {},
    })
    expect(cors.getPendingPreflightCount()).toBe(2)
  })
})
