const dns = require('dns').promises
const net = require('net')

const MAX_IMAGE_BYTES = 15 * 1024 * 1024
const MAX_REDIRECTS = 3
const FETCH_TIMEOUT_MS = 60_000
const SAFE_ERROR = '临时图片地址不安全或无法读取，未保存图片'

function ipv4Parts(value) {
  const parts = String(value).split('.')
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part))) return null
  const numbers = parts.map(Number)
  if (numbers.some(part => part > 255)) return null
  return numbers
}

function ipv4Number(parts) {
  return (((parts[0] * 256 + parts[1]) * 256 + parts[2]) * 256 + parts[3]) >>> 0
}

function inIpv4Range(value, start, end) {
  const parts = ipv4Parts(value)
  const startParts = ipv4Parts(start)
  const endParts = ipv4Parts(end)
  if (!parts || !startParts || !endParts) return false
  const number = ipv4Number(parts)
  return number >= ipv4Number(startParts) && number <= ipv4Number(endParts)
}

function parseIpv6(value) {
  let text = String(value).toLowerCase().replace(/^\[|\]$/g, '')
  if (text.includes('%')) return null
  const mapped = text.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) {
    const parts = ipv4Parts(mapped[1])
    if (!parts) return null
    return [0, 0, 0, 0, 0, 0xffff, (parts[0] << 8) | parts[1], (parts[2] << 8) | parts[3]]
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  if (left.concat(right).some(part => !/^[0-9a-f]{1,4}$/.test(part))) return null
  const missing = 8 - left.length - right.length
  if (halves.length === 1 && missing !== 0) return null
  if (missing < 0) return null
  return left.concat(Array(missing).fill('0'), right).map(part => parseInt(part || '0', 16))
}

function ipv6Number(parts) {
  return parts.reduce((value, part) => (value << 16n) | BigInt(part), 0n)
}

function inIpv6Prefix(parts, prefix, bits) {
  const mask = ((1n << BigInt(bits)) - 1n) << BigInt(128 - bits)
  return (ipv6Number(parts) & mask) === (ipv6Number(parseIpv6(prefix)) & mask)
}

function isBlockedIp(value) {
  const text = String(value || '').replace(/^\[|\]$/g, '').toLowerCase()
  if (net.isIP(text) === 4) {
    return inIpv4Range(text, '0.0.0.0', '0.255.255.255')
      || inIpv4Range(text, '10.0.0.0', '10.255.255.255')
      || inIpv4Range(text, '100.64.0.0', '100.127.255.255')
      || inIpv4Range(text, '127.0.0.0', '127.255.255.255')
      || inIpv4Range(text, '169.254.0.0', '169.254.255.255')
      || inIpv4Range(text, '172.16.0.0', '172.31.255.255')
      || inIpv4Range(text, '192.0.0.0', '192.0.0.255')
      || inIpv4Range(text, '192.0.2.0', '192.0.2.255')
      || inIpv4Range(text, '192.88.99.0', '192.88.99.255')
      || inIpv4Range(text, '192.168.0.0', '192.168.255.255')
      || inIpv4Range(text, '198.18.0.0', '198.19.255.255')
      || inIpv4Range(text, '198.51.100.0', '198.51.100.255')
      || inIpv4Range(text, '203.0.113.0', '203.0.113.255')
      || inIpv4Range(text, '224.0.0.0', '255.255.255.255')
  }
  if (net.isIP(text) !== 6) return false
  const parts = parseIpv6(text)
  if (!parts) return true
  return parts.every(part => part === 0)
    || (parts.length === 8 && parts[0] === 0 && parts.slice(1).some(part => part !== 0) === false)
    || inIpv6Prefix(parts, '::1', 128)
    || inIpv6Prefix(parts, 'fc00::', 7)
    || inIpv6Prefix(parts, 'fe80::', 10)
    || inIpv6Prefix(parts, 'ff00::', 8)
    || inIpv6Prefix(parts, '2001:db8::', 32)
    || (parts.slice(0, 5).every(part => part === 0) && parts[5] === 0xffff)
}

function detectImageMime(bytes) {
  if (!bytes || bytes.length > MAX_IMAGE_BYTES) return null
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  return null
}

async function resolveAndValidate(url, lookup) {
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) throw new Error(SAFE_ERROR)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw new Error(SAFE_ERROR)
    return
  }
  let records
  try { records = await lookup(host, { all: true, verbatim: true }) }
  catch { throw new Error(SAFE_ERROR) }
  const addresses = Array.isArray(records) ? records.map(record => typeof record === 'string' ? record : record?.address).filter(Boolean) : [records?.address || records]
  if (!addresses.length || addresses.some(address => isBlockedIp(address))) throw new Error(SAFE_ERROR)
}

async function readLimited(response, maxBytes, signal) {
  const length = Number(response.headers?.get?.('content-length') || 0)
  if (Number.isFinite(length) && length > maxBytes) {
    try { await response.body?.cancel?.() } catch { /* The size limit already decides the result. */ }
    throw new Error('临时图片超过 15 MiB 安全上限，未保存图片')
  }
  if (!response.body?.getReader) {
    const data = Buffer.from(await response.arrayBuffer())
    if (data.length > maxBytes) throw new Error('临时图片超过 15 MiB 安全上限，未保存图片')
    return data
  }
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      if (signal?.aborted) throw new Error('临时图片读取已取消')
      const { done, value } = await readChunkWithSignal(reader, signal)
      if (done) break
      const chunk = Buffer.from(value)
      total += chunk.length
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error('临时图片超过 15 MiB 安全上限，未保存图片')
      }
      chunks.push(chunk)
    }
  } finally { reader.releaseLock() }
  return Buffer.concat(chunks, total)
}

function readChunkWithSignal(reader, signal) {
  if (!signal) return reader.read()
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error('临时图片读取已取消'))
    if (signal.aborted) { abort(); return }
    signal.addEventListener('abort', abort, { once: true })
    reader.read().then(value => {
      signal.removeEventListener('abort', abort)
      resolve(value)
    }, error => {
      signal.removeEventListener('abort', abort)
      reject(error)
    })
  })
}

function createImageFetcher(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const lookup = options.lookup || dns.lookup
  const maxBytes = options.maxBytes || MAX_IMAGE_BYTES
  const timeoutMs = options.timeoutMs || FETCH_TIMEOUT_MS
  if (typeof fetchImpl !== 'function') throw new Error('图片拉取服务不可用')
  return async function fetchImageUrl(rawUrl) {
    let current
    try { current = new URL(rawUrl) } catch { throw new Error(SAFE_ERROR) }
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      await resolveAndValidate(current, lookup)
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      let response
      try {
        response = await fetchImpl(current.href, { method: 'GET', redirect: 'manual', signal: controller.signal })
      } catch { clearTimeout(timer); throw new Error(SAFE_ERROR) }
      if (response.status >= 300 && response.status < 400) {
        clearTimeout(timer)
        const location = response.headers?.get?.('location')
        if (!location || redirects >= MAX_REDIRECTS) throw new Error(SAFE_ERROR)
        try { current = new URL(location, current.href) } catch { throw new Error(SAFE_ERROR) }
        continue
      }
      if (!response.ok) { clearTimeout(timer); throw new Error(SAFE_ERROR) }
      let bytes
      try { bytes = await readLimited(response, maxBytes, controller.signal) } catch (error) {
        throw error instanceof Error && /15 MiB/.test(error.message) ? error : new Error(SAFE_ERROR)
      } finally { clearTimeout(timer) }
      const mime = detectImageMime(bytes)
      if (!mime) throw new Error('临时图片格式不受支持，未保存图片')
      return { bytes, mime }
    }
    throw new Error(SAFE_ERROR)
  }
}

async function fetchImageUrl(rawUrl, options) {
  return createImageFetcher(options)(rawUrl)
}

module.exports = {
  MAX_IMAGE_BYTES,
  MAX_REDIRECTS,
  FETCH_TIMEOUT_MS,
  createImageFetcher,
  fetchImageUrl,
  detectImageMime,
  isBlockedIp,
  resolveAndValidate,
}
