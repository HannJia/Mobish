// Agent 连接（MCP）一期：本机 MCP 服务。
// 只监听 127.0.0.1，请求必须带访问令牌，外来网页（Origin 不是本机）一律拒绝。
// 主进程不碰作品数据：每次工具调用都转给界面，由界面用现有的作品保存流程执行，结果原样回给 Agent。
// 协议由官方开发包（@modelcontextprotocol/server 2.x）处理，同一个地址同时接 2026-07-28 新协议和握手式旧协议的客户端。
const http = require('http')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { AsyncLocalStorage } = require('async_hooks')

const DEFAULT_PORT = 39260
const MAX_BODY_BYTES = 2 * 1024 * 1024
const CALL_TIMEOUT_MS = 60_000
const MAX_CONCURRENT_CALLS = 4
const MAX_CALLS_PER_MINUTE = 120
const LOG_LIMIT = 50
const CLIENT_LIMIT = 5

const SERVER_INSTRUCTIONS = [
  '这是作者本机的小说写作软件「墨笔生花」。先用 list_works 找到作者授权给你的作品，章节号从 1 开始。',
  '写入只能新建章节或写入还没有正文的章节，已有正文的章节不能改。',
  '人物、伏笔和情节事件用 propose_candidates 提交，作者在软件里确认后才算数。',
  '作者标为保密的答案不会给你；读到的细纲里写着「本章不得揭露」的内容，写正文时不要提前说破。',
].join('\n')

function emptySettings() {
  return { version: 1, enabled: false, port: DEFAULT_PORT, token: '', grants: {}, quickNotes: false }
}

function validPort(value) {
  return Number.isSafeInteger(value) && value >= 1024 && value <= 65535
}

function normalizeGrants(value) {
  const grants = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return grants
  for (const [novelId, grant] of Object.entries(value)) {
    if (typeof novelId !== 'string' || !novelId || novelId.length > 200 || !grant || typeof grant !== 'object') continue
    const read = grant.read === true, write = grant.write === true
    // 能写就一定能读：Agent 写之前总要先看目录和细纲。
    if (read || write) grants[novelId] = { read: read || write, write }
  }
  return grants
}

function clientLabel(info, userAgent) {
  if (info && typeof info.name === 'string' && info.name.trim()) {
    return (info.name.trim() + (typeof info.version === 'string' && info.version ? ' ' + info.version : '')).slice(0, 60)
  }
  const product = String(userAgent || '').trim().split(/\s+/)[0]
  return product ? product.slice(0, 60) : '未知客户端'
}

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text: String(text || (isError ? '执行失败。' : '完成。')) }], ...(isError ? { isError: true } : {}) }
}

/** 工具说明和参数。执行逻辑在界面（src/services/agentTools.ts），名字两边必须一致。 */
function toolDefinitions(z) {
  const workId = z.string().min(1).max(200).describe('作品编号，来自 list_works')
  const chapterNumber = z.number().int().min(1).max(100000).describe('章节号，从 1 开始')
  const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
  const additive = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  return [
    { name: 'list_works', title: '列出作品', annotations: readOnly,
      description: '列出作者授权给你的作品：编号、书名、类型、章节数、字数，以及你能不能读、能不能写。',
      inputSchema: z.object({}) },
    { name: 'get_work_overview', title: '读作品概况', annotations: readOnly,
      description: '读一部作品的简介、作品设定（主角、世界观等）、全书总纲、分卷和章节目录。不含作者的保密设定。',
      inputSchema: z.object({ work_id: workId }) },
    { name: 'get_chapter_plan', title: '读本章细纲', annotations: readOnly,
      description: '读某一章的细纲、已确认的章节规划和「本章不得揭露」的限制；作者允许从这一章起告诉 AI 的保密设定和伏笔真相也一起给出。写某一章之前先读它。',
      inputSchema: z.object({ work_id: workId, chapter_number: chapterNumber }) },
    { name: 'read_chapter', title: '读章节正文', annotations: readOnly,
      description: '读某一章的标题、状态、摘要和正文。正文很长时用 offset 和 max_chars 分段读。',
      inputSchema: z.object({ work_id: workId, chapter_number: chapterNumber,
        offset: z.number().int().min(0).optional().describe('从正文第几个字开始读，默认 0'),
        max_chars: z.number().int().min(1).max(20000).optional().describe('最多读多少字，默认 20000') }) },
    { name: 'get_codex', title: '读典籍', annotations: readOnly,
      description: '读作品典籍：人物资料（作者隐藏的栏目不给）和时间线上的事件、伏笔（不含保密的真相）。可用 as_of_chapter 只读截至某章已经可见的资料，避免把未来信息带进改编。',
      inputSchema: z.object({ work_id: workId,
        section: z.enum(['all', 'characters', 'events']).optional().describe('只读人物、只读事件，或全部（默认）'),
        as_of_chapter: chapterNumber.optional().describe('只返回截至第几章已经可见的人物和事件，默认读取全书') }) },
    { name: 'get_chapter_revision', title: '读章节版本标记', annotations: readOnly,
      description: '读取某章正文、细纲和截至该章典籍的 revision 与 hash。下游改编工具可用它判断是否需要重新同步，不返回正文内容。',
      inputSchema: z.object({ work_id: workId, chapter_number: chapterNumber }) },
    { name: 'search_work', title: '全书查找', annotations: readOnly,
      description: '在全书正文里查找一段文字，按章列出命中位置和前后文。区分大小写，按原文精确匹配。',
      inputSchema: z.object({ work_id: workId, query: z.string().min(1).max(100),
        max_results: z.number().int().min(1).max(50).optional().describe('最多列出多少处，默认 20') }) },
    { name: 'write_chapter', title: '写入新章节', annotations: additive,
      description: '把正文写进一个新章节（不给 chapter_number，或给「现有章数 + 1」），或写进一个还没有正文的已有章节。已有正文的章节不能写；作者正在写作台打开的那一章也不能写。需要作者给这部作品开了「写入」。',
      inputSchema: z.object({ work_id: workId, content: z.string().min(1).max(200000).describe('章节正文，纯文本'),
        title: z.string().max(60).optional().describe('章节标题，不含「第几章」；已有标题的章节不改标题'),
        chapter_number: chapterNumber.optional() }) },
    { name: 'add_quick_note', title: '写灵感速记', annotations: additive,
      description: '往作者的「灵感速记」里记一条想法（不属于某一部作品）。需要作者在设置里开了「允许写灵感速记」。',
      inputSchema: z.object({ text: z.string().min(1).max(5000) }) },
    { name: 'propose_candidates', title: '提交人物和事件候选', annotations: additive,
      description: '根据某一章已有的正文，提交新人物、伏笔或情节事件的候选。候选进作者的「审校 → 待确认」，作者确认后才写进典籍。evidence 请给这一章正文里一字不差、只出现一次的原句，否则候选会标为「待核实」。需要作者给这部作品开了「写入」。',
      inputSchema: z.object({ work_id: workId, chapter_number: chapterNumber,
        characters: z.array(z.object({ name: z.string().min(1).max(40), gender: z.enum(['男', '女']).optional(),
          identity: z.string().max(200).optional(), personality: z.string().max(200).optional(),
          description: z.string().max(1000).optional(), evidence: z.string().max(500).optional() })).max(20).optional(),
        events: z.array(z.object({ title: z.string().min(1).max(60), type: z.enum(['主线', '支线', '伏笔', '转折', '战斗', '其他']),
          description: z.string().max(1000), characters: z.array(z.string().max(40)).max(20).optional(),
          evidence: z.string().max(500).optional() })).max(20).optional() }) },
  ]
}

function createMcpService(options) {
  const { settingsPath, logPath, encrypt, decrypt, callRenderer, version = '0.0.0', loadSdk,
    host = '127.0.0.1', now = () => new Date() } = options
  const requestContext = new AsyncLocalStorage()
  const listeners = new Set()
  let settings = emptySettings()
  let token = ''
  let server = null
  let listeningPort = 0
  let starting = null
  let error = ''
  let sdk = null
  let handler = null
  let nodeHandler = null
  let log = []
  const clients = new Map()
  const namesByAgent = new Map()
  let inFlight = 0
  let recentCalls = []

  function readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
  }
  function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const temp = file + '.' + crypto.randomUUID() + '.tmp'
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(temp, file)
  }

  function load() {
    const stored = readJson(settingsPath, {})
    settings = {
      ...emptySettings(),
      enabled: stored.enabled === true,
      port: validPort(stored.port) ? stored.port : DEFAULT_PORT,
      token: typeof stored.token === 'string' ? stored.token : '',
      grants: normalizeGrants(stored.grants),
      quickNotes: stored.quickNotes === true,
    }
    token = ''
    if (settings.token) {
      try { token = decrypt(settings.token) } catch { token = '' }
      if (!/^[A-Za-z0-9_-]{32,}$/.test(token)) { token = ''; settings.token = '' }
    }
    const storedLog = readJson(logPath, [])
    log = Array.isArray(storedLog) ? storedLog.filter(row => row && typeof row.tool === 'string').slice(0, LOG_LIMIT) : []
  }

  function persist() { writeJson(settingsPath, settings) }
  function persistLog() { try { writeJson(logPath, log) } catch { /* 记录写不进不影响工具调用 */ } }

  function ensureToken() {
    if (token) return
    token = crypto.randomBytes(32).toString('base64url')
    settings.token = encrypt(token)
  }

  function state() {
    return {
      available: true,
      enabled: settings.enabled,
      running: Boolean(server) && listeningPort === settings.port,
      port: settings.port,
      url: `http://127.0.0.1:${settings.port}/mcp`,
      error,
      token,
      grants: JSON.parse(JSON.stringify(settings.grants)),
      quickNotes: settings.quickNotes,
      clients: [...clients.values()].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)),
      log: log.slice(),
    }
  }
  function emit() { const snapshot = state(); for (const listener of listeners) listener(snapshot) }

  function loadProtocol() {
    if (!sdk) sdk = loadSdk()
    if (!handler) {
      const { McpServer, createMcpHandler, toNodeHandler, z } = sdk
      const tools = toolDefinitions(z)
      handler = createMcpHandler(() => {
        const mcp = new McpServer({ name: 'mobish', title: '墨笔生花', version }, { instructions: SERVER_INSTRUCTIONS })
        for (const tool of tools) {
          mcp.registerTool(tool.name, { title: tool.title, description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations },
            args => invokeTool(tool.name, args || {}))
        }
        return mcp
      }, { onerror: () => { /* 协议层错误已按 JSON-RPC 回给客户端，这里不写日志，免得记下请求内容 */ }, logger: quietLogger })
      nodeHandler = toNodeHandler(handler)
    }
  }

  function rememberClient(label) {
    const at = now().toISOString()
    clients.set(label, { name: label, lastSeen: at })
    if (clients.size > CLIENT_LIMIT) {
      const oldest = [...clients.values()].sort((a, b) => a.lastSeen.localeCompare(b.lastSeen))[0]
      clients.delete(oldest.name)
    }
  }

  function appendLog(entry) {
    log = [{ at: now().toISOString(), ...entry }, ...log].slice(0, LOG_LIMIT)
    persistLog()
    emit()
  }

  async function invokeTool(tool, args) {
    const client = requestContext.getStore()?.client || '未知客户端'
    const minuteAgo = Date.now() - 60_000
    recentCalls = recentCalls.filter(time => time > minuteAgo)
    if (recentCalls.length >= MAX_CALLS_PER_MINUTE) return textResult('调用太频繁，请一分钟后再试。', true)
    if (inFlight >= MAX_CONCURRENT_CALLS) return textResult('同时进行的调用太多，请等前面的完成后再试。', true)
    recentCalls.push(Date.now())
    inFlight++
    const workId = typeof args.work_id === 'string' ? args.work_id : undefined
    try {
      if (!settings.enabled) return textResult('作者已关闭 Agent 连接。', true)
      const reply = await withTimeout(callRenderer({ tool, args, grants: JSON.parse(JSON.stringify(settings.grants)), quickNotes: settings.quickNotes, client }),
        CALL_TIMEOUT_MS, '软件界面没有及时响应，请确认墨笔生花窗口没有卡住后再试。')
      if (!reply || reply.ok !== true) {
        const message = String(reply?.error || '执行失败。').slice(0, 500)
        appendLog({ client, tool, workId, ok: false, summary: message.slice(0, 120) })
        return textResult(message, true)
      }
      const text = String(reply.text || '')
      appendLog({ client, tool, workId, ok: true, summary: String(reply.summary || '').slice(0, 120) })
      return textResult(text)
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught)
      appendLog({ client, tool, workId, ok: false, summary: message.slice(0, 120) })
      return textResult(message.slice(0, 500), true)
    } finally {
      inFlight--
    }
  }

  function withTimeout(promise, ms, message) {
    let timer
    return Promise.race([
      Promise.resolve(promise).finally(() => clearTimeout(timer)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms) }),
    ])
  }

  function sendJson(res, status, body, headers = {}) {
    if (res.headersSent) { res.end(); return }
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(body))
  }

  function authorized(req) {
    const header = String(req.headers.authorization || '')
    const match = /^Bearer\s+(.+)$/i.exec(header)
    if (!match || !token) return false
    const given = Buffer.from(match[1].trim()), expected = Buffer.from(token)
    return given.length === expected.length && crypto.timingSafeEqual(given, expected)
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []
      let size = 0
      req.on('data', chunk => {
        size += chunk.length
        if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })
  }

  async function handleRequest(req, res) {
    const pathname = (req.url || '').split('?')[0]
    if (pathname !== '/mcp') return sendJson(res, 404, { error: 'not found' })
    // DNS 重绑定防护：Host 必须是本机，带 Origin 的（网页发起的）也必须是本机。
    if (!sdk.hostGuard(req, res) || !sdk.originGuard(req, res)) return
    if (!authorized(req)) {
      return sendJson(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: '访问令牌不对。请在墨笔生花「设置 → Agent 连接」里复制最新的接入配置。' } },
        { 'www-authenticate': 'Bearer' })
    }
    if (!settings.enabled) return sendJson(res, 503, { jsonrpc: '2.0', id: null, error: { code: -32001, message: '作者已关闭 Agent 连接。' } })
    let parsed
    if (req.method === 'POST') {
      let raw
      try { raw = await readBody(req) } catch (caught) {
        return sendJson(res, caught.status || 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: '请求太大或读取失败。' } })
      }
      try { parsed = JSON.parse(raw) } catch {
        return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      }
    }
    const message = Array.isArray(parsed) ? parsed[0] : parsed
    const agent = String(req.headers['user-agent'] || '')
    const modernInfo = message?.params?._meta?.['io.modelcontextprotocol/clientInfo']
    if (message?.method === 'initialize' && message.params?.clientInfo) namesByAgent.set(agent, clientLabel(message.params.clientInfo, agent))
    const client = modernInfo ? clientLabel(modernInfo, agent) : namesByAgent.get(agent) || clientLabel(undefined, agent)
    if (message?.method === 'initialize' || message?.method === 'server/discover' || message?.method === 'tools/call') {
      rememberClient(client)
      emit()
    }
    await requestContext.run({ client }, () => nodeHandler(req, res, parsed))
  }

  async function startServer() {
    loadProtocol()
    if (!sdk.hostGuard) {
      sdk.hostGuard = sdk.localhostHostValidation()
      sdk.originGuard = sdk.localhostOriginValidation()
    }
    const port = settings.port
    const next = http.createServer((req, res) => {
      handleRequest(req, res).catch(() => sendJson(res, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } }))
    })
    await new Promise((resolve, reject) => {
      next.once('error', reject)
      next.listen(port, host, () => { next.off('error', reject); resolve() })
    })
    server = next
    listeningPort = port
  }

  async function stopServer() {
    const current = server
    server = null
    listeningPort = 0
    // 先停止接新连接，再断开已有的保持连接，否则 close 要等客户端自己断开。
    if (current) await new Promise(resolve => { current.close(() => resolve()); current.closeAllConnections?.() })
  }

  async function apply() {
    if (starting) await starting.catch(() => undefined)
    starting = (async () => {
      const wanted = settings.enabled && Boolean(token)
      if (server && (!wanted || listeningPort !== settings.port)) await stopServer()
      error = settings.enabled && !token ? '访问令牌读不出来了（系统安全存储可能变了），请点「换一个」生成新的。' : ''
      if (wanted && !server) {
        try { await startServer() } catch (caught) {
          error = caught && caught.code === 'EADDRINUSE'
            ? `端口 ${settings.port} 已被别的程序占用，请换一个端口。`
            : `Agent 连接没能启动：${caught instanceof Error ? caught.message : String(caught)}`
        }
      }
    })()
    try { await starting } finally { starting = null; emit() }
    return state()
  }

  async function update(patch) {
    if (!patch || typeof patch !== 'object') throw new TypeError('mcp:update expects an object')
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') throw new TypeError('enabled must be boolean')
      if (patch.enabled) ensureToken()
      settings.enabled = patch.enabled
    }
    if (patch.port !== undefined) {
      if (!validPort(patch.port)) throw new Error('端口要在 1024 到 65535 之间。')
      settings.port = patch.port
    }
    if (patch.grant !== undefined) {
      const { novelId, read, write } = patch.grant || {}
      if (typeof novelId !== 'string' || !novelId || typeof read !== 'boolean' || typeof write !== 'boolean') throw new TypeError('invalid grant')
      settings.grants = normalizeGrants({ ...settings.grants, [novelId]: { read, write } })
    }
    if (patch.quickNotes !== undefined) {
      if (typeof patch.quickNotes !== 'boolean') throw new TypeError('quickNotes must be boolean')
      settings.quickNotes = patch.quickNotes
    }
    persist()
    return apply()
  }

  async function regenerateToken() {
    token = ''
    ensureToken()
    persist()
    // 旧令牌立刻失效：已连着的客户端下一次请求就会被拒，要复制新的接入配置。
    clients.clear()
    namesByAgent.clear()
    return apply()
  }

  async function clearLog() {
    log = []
    persistLog()
    emit()
    return state()
  }

  load()

  return {
    state,
    start: apply,
    update,
    regenerateToken,
    clearLog,
    stop: stopServer,
    onState(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  }
}

const quietLogger = { debug() {}, info() {}, warn() {}, error() {} }

/** 真实环境下的开发包加载；测试里可以换成别的。 */
function loadMcpSdk() {
  const { McpServer, createMcpHandler } = require('@modelcontextprotocol/server')
  const { toNodeHandler, localhostHostValidation, localhostOriginValidation } = require('@modelcontextprotocol/node')
  const { z } = require('zod')
  return { McpServer, createMcpHandler, toNodeHandler, localhostHostValidation, localhostOriginValidation, z }
}

module.exports = { createMcpService, loadMcpSdk, toolDefinitions, DEFAULT_PORT, SERVER_INSTRUCTIONS }
