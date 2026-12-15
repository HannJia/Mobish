const fs = require('node:fs')
const { isUtf8 } = require('node:buffer')
const { createHash, randomBytes } = require('node:crypto')
const { writeAtomicFile } = require('./durableFiles.cjs')
const { createWebdavBackend } = require('./webdav.cjs')
const { createS3Backend } = require('./s3.cjs')

const MAX_CONFIG = 16 * 1024
const MAX_DOCUMENT = 50 * 1024 * 1024
const MAX_MANIFEST = 8 * 1024 * 1024
const MAX_RESPONSE = 64 * 1024
const MAX_RECORDS = 2000
const ROOT = 'mobish/v1/'
const MANIFEST = `${ROOT}manifest.json`
const KEY = /^(novel|knowledge|inspiration):[^\x00-\x1f\x7f]{1,200}$/u
const HASH = /^[0-9a-f]{64}$/
const CHANGED = '存储设置已经改了，请重新测试连接后再同步。'
const UNSAFE = '这个存储不支持防止两台电脑互相覆盖的写入方式，不能用来同步。'
const BAD_CONFIG = '存储配置格式错误。'
const BAD_MANIFEST = '存储里的同步清单格式错误'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const fingerprint = config => sha256(JSON.stringify(config))
const success = status => status >= 200 && status < 300
const strongEtag = etag => /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(etag)
const validKey = key => typeof key === 'string' && KEY.test(key)
const validRequestId = id => typeof id === 'string' && id.length <= 100

function checkDirectory(path) {
  if (path.includes('//') || path.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('目录里不能有 . 或 .. 这样的路径段。')
  }
}

function storageUrl(value, webdav) {
  const input = typeof value === 'string' ? value.trim() : ''
  const parts = /^https?:\/\/([^/?#\\]+)(\/[^?#\\]*)?(\?[^#]*)?(#.*)?$/i.exec(input)
  if (!parts || /[\r\n\t]/.test(input) || parts[1].includes('@') || parts[3]) throw new Error(BAD_CONFIG)
  const path = parts[2] ?? ''
  if (webdav) checkDirectory(path.replace(/%2e/gi, '.'))
  else if ((path && path !== '/') || parts[4]) throw new Error(BAD_CONFIG)
  let url
  try { url = new URL(input) } catch { throw new Error(BAD_CONFIG) }
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('存储地址必须使用 HTTPS，本机回环地址可以使用 HTTP。')
  }
  url.hash = ''
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url
}

function normalizeConfig(input) {
  if (input?.kind === 'webdav') {
    const { username, password } = input
    if (typeof username !== 'string' || typeof password !== 'string') throw new Error(BAD_CONFIG)
    return { kind: 'webdav', url: storageUrl(input.url, true).href, username, password }
  }
  if (input?.kind !== 's3') throw new Error(BAD_CONFIG)
  const { region, bucket, prefix, pathStyle, accessKeyId, secretAccessKey } = input
  if (typeof region !== 'string' || !region.trim() || typeof bucket !== 'string'
    || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..')
    || /^\d{1,3}(\.\d{1,3}){3}$/.test(bucket)
    || typeof prefix !== 'string' || !prefix.isWellFormed() || typeof pathStyle !== 'boolean'
    || typeof accessKeyId !== 'string' || !accessKeyId || typeof secretAccessKey !== 'string') {
    throw new Error(BAD_CONFIG)
  }
  checkDirectory(prefix)
  const endpoint = storageUrl(input.endpoint, false)
  if (!pathStyle && (endpoint.protocol === 'http:' || endpoint.hostname.startsWith('['))) {
    throw new Error('这个 S3 地址要打开「路径寻址」。')
  }
  const directory = prefix.replace(/^\/|\/$/g, '')
  return {
    kind: 's3', endpoint: endpoint.origin, region: region.trim(), bucket,
    prefix: directory ? `${directory}/` : '', pathStyle, accessKeyId, secretAccessKey,
  }
}

function targetId(config) {
  return config.kind === 'webdav'
    ? `webdav:${config.url}`
    : `s3:${config.endpoint}/${config.bucket}/${config.prefix}`
}

function secretField(config) {
  return config.kind === 'webdav' ? 'password' : 'secretAccessKey'
}

function requireSuccess(status) {
  if (!success(status)) throw new Error(`存储返回错误（HTTP ${status}）。`)
}

async function readBytes(body, limit) {
  if (!body) return Buffer.alloc(0)
  const reader = body.getReader()
  const chunks = []
  let length = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) return Buffer.concat(chunks, length)
      length += value.byteLength
      if (length > limit) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
}

function requestError(error, signal, timeout) {
  const code = error.cause?.code ?? error.code ?? ''
  if (signal.aborted) return new Error('已取消存储同步请求。')
  if (timeout.aborted || /TIMEOUT|ETIMEDOUT/.test(code)) return new Error('连接存储超时。')
  if (/CERT|^UNABLE_TO_|^INVALID_CA$/.test(code)) return new Error('无法验证存储地址的 HTTPS 证书。')
  return new Error('无法连接存储，请检查地址和网络。')
}

function parseManifest(bytes) {
  if (!isUtf8(bytes)) throw new Error(BAD_MANIFEST)
  let data
  try { data = JSON.parse(bytes.toString('utf8')) } catch { throw new Error(BAD_MANIFEST) }
  if (data?.protocol !== 1 || !Array.isArray(data.records) || data.records.length > MAX_RECORDS) {
    throw new Error(BAD_MANIFEST)
  }
  const keys = new Set()
  for (const record of data.records) {
    if (!validKey(record?.key) || keys.has(record.key)
      || !Number.isSafeInteger(record.version) || record.version < 1
      || (record.hash !== null && (typeof record.hash !== 'string' || !HASH.test(record.hash)))) {
      throw new Error(BAD_MANIFEST)
    }
    keys.add(record.key)
  }
  return data.records
}

async function readManifest(backend) {
  const { status, etag, bytes } = await backend.get(MANIFEST, MAX_MANIFEST)
  if (status === 404) return { records: [], etag: null }
  requireSuccess(status)
  const records = parseManifest(bytes)
  if (!strongEtag(etag)) throw new Error(UNSAFE)
  return { records, etag }
}

async function readDocument(backend, hash) {
  const { status, bytes } = await backend.get(`${ROOT}docs/${hash}.json`, MAX_DOCUMENT + MAX_RESPONSE)
  requireSuccess(status)
  if (bytes.length > MAX_DOCUMENT) throw new Error('同步文档超过 50 MiB。')
  if (sha256(bytes) !== hash) throw new Error('存储里的同步文档哈希不匹配。')
  if (!isUtf8(bytes)) throw new Error('存储里的同步文档不是有效的 UTF-8。')
  return bytes
}

function createStorageSync({ filename, safeStorage, fetchImpl = fetch, now = Date.now }) {
  const requests = new Map()

  function readConfig() {
    if (!fs.existsSync(filename)) return null
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统安全存储不可用，无法读取存储配置。')
    const buffer = Buffer.alloc(MAX_CONFIG + 1)
    const fd = fs.openSync(filename, 'r')
    let length
    try { length = fs.readSync(fd, buffer) } finally { fs.closeSync(fd) }
    if (length > MAX_CONFIG) throw new Error(BAD_CONFIG)
    try {
      const saved = JSON.parse(safeStorage.decryptString(Buffer.from(buffer.toString('utf8', 0, length), 'base64')))
      const config = normalizeConfig(saved)
      if (!config[secretField(config)]) throw new Error(BAD_CONFIG)
      return { config, verified: saved.verified }
    } catch { throw new Error(BAD_CONFIG) }
  }

  function saveConfig(config, verified = null) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统安全存储不可用，无法保存存储配置。')
    const encrypted = safeStorage.encryptString(JSON.stringify({ ...config, verified })).toString('base64')
    if (encrypted.length > MAX_CONFIG) throw new Error('存储配置文件超过 16 KiB。')
    writeAtomicFile(filename, encrypted)
  }

  function getConfig() {
    const saved = readConfig()
    if (!saved) return null
    const { password, secretAccessKey, ...fields } = saved.config
    return { ...fields, targetId: targetId(saved.config), verified: saved.verified === fingerprint(saved.config) }
  }

  function configure(input, expectedTargetId) {
    const config = normalizeConfig(input)
    const id = targetId(config)
    if (expectedTargetId !== undefined && expectedTargetId !== id) {
      throw new Error('这个书架已经绑定到另一个存储，请先解除绑定。')
    }
    const field = secretField(config)
    if (config[field] === '') {
      const previous = readConfig()?.config
      if (previous?.kind !== config.kind || targetId(previous) !== id) {
        throw new Error('请填写密码或密钥。')
      }
      config[field] = previous[field]
    }
    saveConfig(config)
    return getConfig()
  }

  function backendFor(config, signal) {
    async function request(url, init, limit = MAX_RESPONSE) {
      const timeout = AbortSignal.timeout(60_000)
      let response, bytes
      try {
        response = await fetchImpl(url, { ...init, signal: AbortSignal.any([signal, timeout]), redirect: 'manual' })
        if (response.ok && init.method === 'GET') bytes = await readBytes(response.body, limit)
        else await response.body?.cancel()
      } catch (error) {
        throw requestError(error, signal, timeout)
      }
      const { status } = response
      if (status === 401 || status === 403) throw new Error('用户名或密码（密钥）不对，或没有这个目录的权限。')
      if (status >= 300 && status < 400) throw new Error('存储返回了重定向，请填写实际的存储地址。')
      if (bytes === null) throw new Error('存储返回的数据超过大小限制。')
      const etag = response.headers.get('etag')
      return init.method === 'GET' ? { status, etag, bytes } : { status, etag }
    }
    return config.kind === 'webdav' ? createWebdavBackend(config, request) : createS3Backend(config, request, now)
  }

  async function test() {
    const saved = readConfig()
    if (!saved) throw new Error('请先保存存储配置。')
    const { config } = saved
    const verified = fingerprint(config)
    if (saved.verified === verified) saveConfig(config)
    const backend = backendFor(config, new AbortController().signal)
    if (config.kind === 'webdav') {
      if ((await backend.propfind('')).status !== 207) throw new Error('请确认 WebDAV 根目录已存在且可以访问。')
      for (const path of ['mobish/', ROOT, `${ROOT}docs/`]) {
        const { status } = await backend.mkcol(path)
        if (status !== 201 && status !== 405) throw new Error(`无法创建 WebDAV 同步目录（HTTP ${status}）。`)
      }
    }
    const path = `${ROOT}.probe-${randomBytes(16).toString('hex')}.json`
    const initial = Buffer.from('{"probe":1}')
    const changed = Buffer.from('{"probe":2}')
    const create = { ifNoneMatch: '*' }
    if (!success((await backend.put(path, initial, create)).status)) throw new Error(UNSAFE)
    try {
      if ((await backend.put(path, changed, create)).status !== 412) throw new Error(UNSAFE)
      const { status, etag } = await backend.get(path)
      if (!success(status) || !strongEtag(etag)) throw new Error(UNSAFE)
      const mismatch = etag === '"mobish-probe"' ? '"mobish-probe-other"' : '"mobish-probe"'
      if ((await backend.put(path, changed, { ifMatch: mismatch })).status !== 412) throw new Error(UNSAFE)
      if (!success((await backend.put(path, changed, { ifMatch: etag })).status)) throw new Error(UNSAFE)
    } finally {
      await backend.del(path).catch(() => {})
    }
    const current = readConfig()
    if (!current || fingerprint(current.config) !== verified) throw new Error(CHANGED)
    saveConfig(config, verified)
    return getConfig()
  }

  async function run(requestId, expectedTargetId, operation) {
    if (!validRequestId(requestId)) throw new Error('存储请求编号无效。')
    if (requests.has(requestId)) throw new Error('存储请求编号重复。')
    const saved = readConfig()
    if (!saved || expectedTargetId !== targetId(saved.config) || saved.verified !== fingerprint(saved.config)) {
      throw new Error(CHANGED)
    }
    const controller = new AbortController()
    requests.set(requestId, controller)
    try { return await operation(backendFor(saved.config, controller.signal)) }
    finally { requests.delete(requestId) }
  }

  function manifest(requestId, expectedTargetId) {
    return run(requestId, expectedTargetId, async backend => {
      const { records } = await readManifest(backend)
      return { protocol: 1, records, features: ['inspiration'] }
    })
  }

  function pull(requestId, keys, expectedTargetId) {
    if (!Array.isArray(keys) || keys.length !== 1 || !validKey(keys[0])) throw new Error('同步文档编号无效。')
    return run(requestId, expectedTargetId, async backend => {
      const { records } = await readManifest(backend)
      const record = records.find(item => item.key === keys[0])
      if (!record) throw new Error('存储里没有这份文档')
      const payload = record.hash === null ? null : (await readDocument(backend, record.hash)).toString('utf8')
      return { records: [{ ...record, payload }] }
    })
  }

  function push(requestId, body, expectedTargetId) {
    if (!validKey(body?.key) || !Number.isSafeInteger(body.baseVersion) || body.baseVersion < 0) {
      throw new Error('同步文档编号或版本无效。')
    }
    const { key, baseVersion, payload } = body
    let bytes = null
    if (payload !== null) {
      if (typeof payload !== 'string' || !payload.isWellFormed()) throw new Error('同步文档内容无效。')
      if (Buffer.byteLength(payload) > MAX_DOCUMENT) throw new Error('同步文档超过 50 MiB。')
      try { JSON.parse(payload) } catch { throw new Error('同步文档内容不是有效的 JSON。') }
      bytes = Buffer.from(payload)
    }
    const hash = bytes === null ? null : sha256(bytes)
    return run(requestId, expectedTargetId, async backend => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const { records, etag } = await readManifest(backend)
        const index = records.findIndex(item => item.key === key)
        const current = records[index]
        if (current && current.hash === hash) return { ok: true, record: current }
        const version = current?.version ?? 0
        if (version !== baseVersion) return { ok: false, status: 409 }
        if (!current && records.length === MAX_RECORDS) throw new Error('存储里的同步清单已达到 2000 条记录。')
        if (version === Number.MAX_SAFE_INTEGER) throw new Error('同步文档版本已达到上限。')
        if (bytes !== null) {
          const { status } = await backend.put(`${ROOT}docs/${hash}.json`, bytes, { ifNoneMatch: '*' })
          if (status === 412) await readDocument(backend, hash)
          else requireSuccess(status)
        }
        const record = { key, version: version + 1, hash, bytes: bytes?.length ?? 0, updatedAt: now() }
        if (current) records[index] = record
        else records.push(record)
        const conditions = etag === null ? { ifNoneMatch: '*' } : { ifMatch: etag }
        const manifestBytes = Buffer.from(JSON.stringify({ protocol: 1, records }))
        if (manifestBytes.length > MAX_MANIFEST) throw new Error('存储里的同步清单超过 8 MiB。')
        const { status } = await backend.put(MANIFEST, manifestBytes, conditions)
        if (status === 412) continue
        requireSuccess(status)
        return { ok: true, record }
      }
      throw new Error('存储里的同步清单正被另一台设备更新，请稍后再试。')
    })
  }

  return {
    getConfig, configure, test, manifest, pull, push,
    clearConfig: () => fs.rmSync(filename, { force: true }),
    cancel(requestId) {
      if (validRequestId(requestId)) requests.get(requestId)?.abort()
    },
  }
}

module.exports = { createStorageSync }
