// Desktop-only CORS compatibility for loopback model gateways.
// This module deliberately leaves Electron webSecurity enabled and never handles
// remote, HTTPS, IPv6-loopback, Vite, or the application's own MCP requests.

const DEFAULT_MCP_PORT = 39260
const DEFAULT_ALLOW_HEADERS = 'Authorization, Content-Type, X-Api-Key, Anthropic-Version, Anthropic-Beta'
const MAX_PENDING_PREFLIGHTS = 256
const PENDING_PREFLIGHT_TTL_MS = 60_000

function headerKey(headers, name) {
  const wanted = name.toLowerCase()
  return Object.keys(headers || {}).find(key => key.toLowerCase() === wanted) || null
}

function headerValue(headers, name) {
  const key = headerKey(headers, name)
  if (!key) return ''
  const value = headers[key]
  return Array.isArray(value) ? value.map(String).join(', ') : String(value ?? '')
}

function setResponseHeader(headers, name, value) {
  const key = headerKey(headers, name) || name
  headers[key] = [value]
}

function explicitPort(rawUrl, parsed) {
  if (parsed.port) return Number(parsed.port)
  const match = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)(?:[/?#]|$)/i.exec(String(rawUrl))
  return match ? Number(match[1]) : 0
}

function isLoopbackModelUrl(rawUrl, excludedPorts) {
  let parsed
  try { parsed = new URL(String(rawUrl)) } catch { return false }
  if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname.toLowerCase())) return false
  const port = explicitPort(rawUrl, parsed)
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 5173 || excludedPorts.has(port)) return false
  return true
}

function createLocalModelCors({ webContents, session, getExcludedPorts = () => [DEFAULT_MCP_PORT], maxPending = MAX_PENDING_PREFLIGHTS,
  pendingTtlMs = PENDING_PREFLIGHT_TTL_MS } = {}) {
  const targetWebContentsId = webContents?.id
  const pendingLimit = Number.isFinite(Number(maxPending)) ? Math.max(1, Math.floor(Number(maxPending))) : MAX_PENDING_PREFLIGHTS
  const pendingTtl = Number.isFinite(Number(pendingTtlMs)) ? Math.max(1, Number(pendingTtlMs)) : PENDING_PREFLIGHT_TTL_MS
  const pending = new Map()

  function excludedPorts() {
    const result = new Set([5173])
    try {
      for (const value of getExcludedPorts?.() || [DEFAULT_MCP_PORT]) {
        const port = Number(value)
        if (Number.isInteger(port) && port > 0 && port <= 65535) result.add(port)
      }
    } catch {
      result.add(DEFAULT_MCP_PORT)
    }
    return result
  }

  function matches(details) {
    return details?.webContentsId === targetWebContentsId
      && isLoopbackModelUrl(details.url, excludedPorts())
  }

  function prune(now = Date.now()) {
    for (const [id, entry] of pending) {
      if (now - entry.at > pendingTtl) pending.delete(id)
    }
    while (pending.size > pendingLimit) pending.delete(pending.keys().next().value)
  }

  function onBeforeSendHeaders(details, callback) {
    if (!matches(details)) return callback({})
    const requestHeaders = { ...(details.requestHeaders || {}) }
    for (const key of Object.keys(requestHeaders)) {
      if (key.toLowerCase() === 'origin') delete requestHeaders[key]
    }
    if (String(details.method || '').toUpperCase() === 'OPTIONS' && details.id !== undefined) {
      prune()
      pending.set(String(details.id), {
        value: headerValue(details.requestHeaders, 'Access-Control-Request-Headers').trim(),
        at: Date.now(),
      })
      prune()
    }
    callback({ requestHeaders })
  }

  function onHeadersReceived(details, callback) {
    if (!matches(details)) return callback({})
    prune()
    const method = String(details.method || '').toUpperCase()
    const responseHeaders = { ...(details.responseHeaders || {}) }
    const allowOriginKey = headerKey(responseHeaders, 'Access-Control-Allow-Origin')
    const statusCode = Number(details.statusCode)
    if (method === 'OPTIONS') {
      const pendingHeaders = details.id === undefined ? '' : pending.get(String(details.id))?.value || ''
      if (details.id !== undefined) pending.delete(String(details.id))
      const needsRewrite = !(statusCode >= 200 && statusCode < 300) || !allowOriginKey
      if (needsRewrite) {
        setResponseHeader(responseHeaders, 'Access-Control-Allow-Origin', '*')
        setResponseHeader(responseHeaders, 'Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
        setResponseHeader(responseHeaders, 'Access-Control-Allow-Headers', pendingHeaders || DEFAULT_ALLOW_HEADERS)
        return callback({ responseHeaders, statusLine: 'HTTP/1.1 204 No Content' })
      }
      return callback({ responseHeaders })
    }
    if (!allowOriginKey) setResponseHeader(responseHeaders, 'Access-Control-Allow-Origin', '*')
    callback({ responseHeaders })
  }

  function install() {
    const webRequest = session?.webRequest || webContents?.session?.webRequest
    if (!webRequest || typeof webRequest.onBeforeSendHeaders !== 'function' || typeof webRequest.onHeadersReceived !== 'function') {
      throw new Error('localModelCors requires an Electron session webRequest')
    }
    const filter = { urls: ['http://127.0.0.1:*/*', 'http://localhost:*/*'] }
    webRequest.onBeforeSendHeaders(filter, onBeforeSendHeaders)
    webRequest.onHeadersReceived(filter, onHeadersReceived)
    return { filter }
  }

  return {
    install,
    onBeforeSendHeaders,
    onHeadersReceived,
    getPendingPreflightCount: () => pending.size,
    isEligible: details => matches(details),
  }
}

module.exports = {
  createLocalModelCors,
  isLoopbackModelUrl,
  DEFAULT_MCP_PORT,
  DEFAULT_ALLOW_HEADERS,
}
