const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const MAX_BYTES = 4 * 1024 * 1024
const HEX = /^[0-9a-f]{64}$/
const NOVEL = /^[A-Za-z0-9_-]{1,200}$/

function detectImageMime(bytes) {
  if (!bytes || bytes.length > MAX_BYTES) return null
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  return null
}

function safeNovelId(id) { if (typeof id !== 'string' || !NOVEL.test(id)) throw new Error('作品编号无效'); return id }
function safeSha(sha) { if (typeof sha !== 'string' || !HEX.test(sha)) throw new Error('图片校验值无效'); return sha }
function bytesOf(value) { if (Buffer.isBuffer(value)) return value; if (value instanceof ArrayBuffer) return Buffer.from(value); if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength); throw new Error('图片数据无效') }

function createImageAssets({ root, authorize = () => {} } = {}) {
  const blobs = path.join(root, 'blobs')
  const manifests = path.join(root, 'manifests')
  const ensure = () => { fs.mkdirSync(blobs, { recursive: true }); fs.mkdirSync(manifests, { recursive: true }) }
  const readManifest = (novelId) => { authorize(); safeNovelId(novelId); const file = path.join(manifests, novelId + '.json'); if (!fs.existsSync(file)) return null; return JSON.parse(fs.readFileSync(file, 'utf8')) }
  const writeManifest = (novelId, manifest) => { authorize(); safeNovelId(novelId); if (!manifest || manifest.novelId !== novelId) throw new Error('图片清单归属不匹配'); ensure(); const file = path.join(manifests, novelId + '.json'); const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp'; fs.writeFileSync(temp, JSON.stringify(manifest)); fs.renameSync(temp, file); return manifest }
  const deleteManifest = (novelId) => { authorize(); safeNovelId(novelId); const file = path.join(manifests, novelId + '.json'); try { fs.unlinkSync(file) } catch (error) { if (error.code !== 'ENOENT') throw error } }
  const listManifestNovelIds = () => { authorize(); ensure(); return fs.readdirSync(manifests).filter(name => name.endsWith('.json') && NOVEL.test(name.slice(0, -5))).map(name => name.slice(0, -5)) }
  const putBlob = (value) => { authorize(); const bytes = bytesOf(value); const mime = detectImageMime(bytes); if (!mime) throw new Error('图片格式不受支持'); if (bytes.length > MAX_BYTES) throw new Error('图片超过 4 MiB 上限'); ensure(); const sha256 = crypto.createHash('sha256').update(bytes).digest('hex'); const file = path.join(blobs, sha256); if (!fs.existsSync(file)) { const temp = file + '.' + process.pid + '.tmp'; fs.writeFileSync(temp, bytes); fs.renameSync(temp, file) } return { sha256, mime, byteLength: bytes.length } }
  const getBlob = (sha) => { authorize(); safeSha(sha); const file = path.join(blobs, sha); if (!fs.existsSync(file)) return null; const bytes = fs.readFileSync(file); if (crypto.createHash('sha256').update(bytes).digest('hex') !== sha || !detectImageMime(bytes)) throw new Error('图片资源校验失败'); return bytes }
  const pruneOrphans = () => { authorize(); ensure(); const used = new Set(); for (const id of listManifestNovelIds()) { const manifest = readManifest(id); for (const ref of manifest?.assets || []) if (typeof ref.sha256 === 'string' && HEX.test(ref.sha256)) used.add(ref.sha256) } let removed = 0; for (const name of fs.readdirSync(blobs)) if (HEX.test(name) && !used.has(name)) { fs.unlinkSync(path.join(blobs, name)); removed++ } return removed }
  return { readManifest, writeManifest, deleteManifest, listManifestNovelIds, putBlob, getBlob, pruneOrphans }
}

module.exports = { createImageAssets, detectImageMime, MAX_BYTES }
