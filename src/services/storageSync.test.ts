import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

const requireLocal = createRequire(path.resolve('app-main/main.js'))
const { createStorageSync } = requireLocal('./storageSync.cjs')

const secret = 'saved-test-credential'
const manifestName = 'mobish/v1/manifest.json'
const conflict = { ok: false, status: 409 }
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(Buffer.from(value).toString('base64')),
  decryptString: (value: Buffer) => Buffer.from(value.toString(), 'base64').toString(),
}
const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

function localStorage() {
  const directory = mkdtempSync(path.join(tmpdir(), 'mobish-storage-sync-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const filename = path.join(directory, 'storage-sync.json')
  return { store: createStorageSync({ filename, safeStorage }), filename }
}

type Kind = 'webdav' | 's3'
type Behavior = 'normal' | 'ignore-conditions' | 'weak-etag' | 'unauthorized' | 'redirect'

async function remoteStorage(kind: Kind, behavior: Behavior = 'normal') {
  const mount = kind === 'webdav' ? '/dav/' : '/sync-bucket/chapters%20%21/'
  const objects = new Map<string, { bytes: Buffer; etag: string }>()
  const directories = new Set([mount])
  let revision = 0
  let pair: { left: number; ready: Promise<void>; release: () => void } | undefined
  let onHeldRead: (() => void) | undefined
  const server = createServer(async (req, res) => {
    const url = req.url!
    const end = (status: number) => { res.writeHead(status).end() }
    if (behavior === 'unauthorized') return end(401)
    if (behavior === 'redirect') { res.writeHead(302, { location: '/other' }).end(); return }
    if (!url.startsWith(mount)) return end(404)

    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const bytes = Buffer.concat(chunks)
    if (kind === 's3') {
      const auth = req.headers.authorization ?? ''
      const signed = auth.match(/SignedHeaders=([^,]+)/)?.[1].split(';') ?? []
      if (!auth.startsWith('AWS4-HMAC-SHA256 ') || req.headers['x-amz-content-sha256'] !== sha256(bytes)
        || !['host', 'x-amz-content-sha256', 'x-amz-date', 'if-match', 'if-none-match']
          .every(name => !req.headers[name] || signed.includes(name))) return end(403)
    } else if (!req.headers.authorization?.startsWith('Basic ')) return end(403)

    if (req.method === 'PROPFIND') return end(url === mount && req.headers.depth === '0' ? 207 : 404)
    if (req.method === 'MKCOL') {
      if (directories.has(url)) return end(405)
      directories.add(url)
      return end(201)
    }
    const current = objects.get(url)
    if (req.method === 'GET') {
      if (url === mount + manifestName && onHeldRead) { onHeldRead(); return }
      if (url === mount + manifestName && pair) {
        const waiting = pair
        if (--waiting.left === 0) {
          pair = undefined
          waiting.release()
        }
        await waiting.ready
      }
      if (!current) return end(404)
      const etag = behavior === 'weak-etag' ? `W/${current.etag}` : current.etag
      res.writeHead(200, { etag }).end(current.bytes)
      return
    }
    if (req.method === 'PUT') {
      if (behavior !== 'ignore-conditions' && ((req.headers['if-none-match'] === '*' && current)
        || (req.headers['if-match'] !== undefined && req.headers['if-match'] !== current?.etag))) return end(412)
      objects.set(url, { bytes, etag: `"${++revision}"` })
      return end(current ? 200 : 201)
    }
    if (req.method === 'DELETE') { objects.delete(url); return end(204) }
    return end(405)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanup.push(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const config = kind === 'webdav'
    ? { kind: 'webdav' as const, url: `${origin}/dav#fragment`, username: 'writer', password: secret }
    : { kind: 's3' as const, endpoint: origin, region: 'auto', bucket: 'sync-bucket', prefix: '/chapters !',
      pathStyle: true, accessKeyId: 'test-key', secretAccessKey: secret }
  return {
    config, origin, objects, mount,
    raceManifestReads() {
      let release!: () => void
      const ready = new Promise<void>(resolve => { release = resolve })
      pair = { left: 2, ready, release }
    },
    holdManifestRead: () => new Promise<void>(resolve => { onHeldRead = resolve }),
  }
}

describe.each(['webdav', 's3'] as const)('%s storage sync', kind => {
  it('encrypts credentials, keeps a secret for the same target and clears verification on configure', async () => {
    const { config, origin, objects } = await remoteStorage(kind)
    const { store, filename } = localStorage()
    expect(store.getConfig()).toBeNull()
    const initial = store.configure(config)
    const id = initial.targetId
    expect(id).toBe(kind === 'webdav' ? `webdav:${origin}/dav/` : `s3:${origin}/sync-bucket/chapters !/`)
    expect(initial).toMatchObject({ kind, verified: false })
    expect(initial).not.toHaveProperty('password')
    expect(initial).not.toHaveProperty('secretAccessKey')
    expect(readFileSync(filename, 'utf8')).not.toContain(secret)
    await expect(store.manifest('unverified', id)).rejects.toThrow('请重新测试连接后再同步')
    await expect(store.test()).resolves.toMatchObject({ targetId: id, verified: true })
    expect(objects.size).toBe(0)
    await expect(store.manifest('wrong-target', `${id}other/`)).rejects.toThrow('请重新测试连接后再同步')

    const changed = config.kind === 'webdav' ? { ...config, url: `${origin}/other` } : { ...config, prefix: 'other' }
    const field = config.kind === 'webdav' ? 'password' : 'secretAccessKey'
    expect(() => store.configure(changed, id)).toThrow('这个书架已经绑定到另一个存储')
    expect(() => store.configure({ ...changed, [field]: '' })).toThrow('请填写密码或密钥')
    expect(store.configure({ ...config, [field]: '' }, id)).toEqual(initial)
    const saved = JSON.parse(safeStorage.decryptString(Buffer.from(readFileSync(filename, 'utf8'), 'base64')))
    expect(saved[field]).toBe(secret)
    store.clearConfig()
    store.clearConfig()
    expect(store.getConfig()).toBeNull()
  })

  it.each([
    ['ignore-conditions', '不支持防止两台电脑互相覆盖'],
    ['weak-etag', '不支持防止两台电脑互相覆盖'],
    ['unauthorized', '用户名或密码（密钥）不对'],
    ['redirect', '重定向'],
  ] as const)('rejects %s during the capability test', async (behavior, message) => {
    const { config } = await remoteStorage(kind, behavior)
    const { store } = localStorage()
    store.configure(config)
    await expect(store.test()).rejects.toThrow(message)
    expect(store.getConfig().verified).toBe(false)
  })

  it('arbitrates concurrent manifest writes and keeps tombstones and idempotent acknowledgements', async () => {
    const remote = await remoteStorage(kind)
    const first = localStorage().store
    const second = localStorage().store
    const { targetId } = first.configure(remote.config)
    second.configure(remote.config)
    await first.test()
    await second.test()
    const key = 'novel:a'
    async function race(baseVersion: number, otherKey: string, a: string, b: string) {
      remote.raceManifestReads()
      return Promise.all([
        first.push('a', { key, baseVersion, payload: a }, targetId),
        second.push('b', { key: otherKey, baseVersion: otherKey === key ? baseVersion : 0, payload: b }, targetId),
      ])
    }

    const created = await race(0, key, '{"a":1}', '{"a":2}')
    expect(created).toContainEqual(conflict)
    const initial = created.find(result => result.ok).record
    expect(initial.version).toBe(1)
    expect((await first.manifest('created', targetId)).records).toEqual([initial])

    const edited = await race(1, key, '{"a":3}', '{"a":4}')
    expect(edited).toContainEqual(conflict)
    expect(edited.find(result => result.ok).record.version).toBe(2)

    const merged = await race(2, 'knowledge:b', '{"a":5}', '{"b":1}')
    expect(merged.map(result => result.ok)).toEqual([true, true])
    expect((await first.manifest('merged', targetId)).records).toEqual([merged[0].record, merged[1].record])
    const published = await first.push('repeat', { key, baseVersion: 2, payload: '{"a":5}' }, targetId)
    expect(published).toEqual(merged[0])
    const deleted = await second.push('delete', { key, baseVersion: 3, payload: null }, targetId)
    expect(deleted).toMatchObject({ ok: true, record: { key, version: 4, hash: null, bytes: 0 } })
    await expect(first.pull('tombstone', [key], targetId)).resolves.toEqual({
      records: [{ ...deleted.record, payload: null }],
    })
    expect(remote.objects.has(`${remote.mount}mobish/v1/docs/${published.record.hash}.json`)).toBe(true)
  })

  it('checks the body hash when pulling a document or reusing an existing object', async () => {
    const { config, mount, objects } = await remoteStorage(kind)
    const { store } = localStorage()
    const { targetId } = store.configure(config)
    await store.test()
    const key = 'novel:a'
    const payload = '{"text":"正文"}'
    const { record } = await store.push('push', { key, baseVersion: 0, payload }, targetId)
    await expect(store.pull('pull', [key], targetId)).resolves.toEqual({ records: [{ ...record, payload }] })
    objects.get(`${mount}mobish/v1/docs/${record.hash}.json`)!.bytes = Buffer.from('{}')
    await expect(store.pull('tampered', [key], targetId)).rejects.toThrow('哈希不匹配')
    await expect(store.push('reuse', { key: 'novel:b', baseVersion: 0, payload }, targetId)).rejects.toThrow('哈希不匹配')
  })

  it('cancels an in-flight request', async () => {
    const remote = await remoteStorage(kind)
    const { store } = localStorage()
    const { targetId } = store.configure(remote.config)
    await store.test()
    const requested = remote.holdManifestRead()
    const result = store.manifest('cancel', targetId)
    await requested
    store.cancel('cancel')
    await expect(result).rejects.toThrow('已取消存储同步请求')
  })
})

describe('S3 SigV4 signing', () => {
  // AWS S3 文档「Signature Calculations for the Authorization Header」里的 GET Object 示例（公开的示例凭据）。
  it('matches the published GET Object example', () => {
    const { signS3Request } = requireLocal('./s3.cjs')
    const headers = signS3Request({
      method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' },
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1', amzDate: '20130524T000000Z',
    })
    expect(headers.authorization).toContain('SignedHeaders=host;range;x-amz-content-sha256;x-amz-date')
    expect(headers.authorization).toContain('Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
  })
})
