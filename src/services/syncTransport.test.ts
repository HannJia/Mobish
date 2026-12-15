// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { CloudApiError, cloudRequest } from './cloudSyncApi'
import { sha256, type CloudRecord, type CloudSession } from './cloudSyncModel'
import { getCachedPart, putCachedPart, splitKnowledgePayload } from './knowledgeParts'
import { officialTransport, selfHostedTransport } from './syncTransport'

vi.mock('./cloudSyncApi', async importOriginal => ({
  ...await importOriginal<typeof import('./cloudSyncApi')>(),
  cloudRequest: vi.fn(),
}))

const record: CloudRecord = { key: 'novel:book', version: 1, hash: null, bytes: 0, updatedAt: 100 }
const manifest = { protocol: 1 as const, records: [record], features: ['inspiration'] }
const body = { key: record.key, baseVersion: 0, payload: null }

afterEach(() => vi.unstubAllGlobals())

describe('officialTransport', () => {
  it('forwards the existing requests and preserves API errors', async () => {
    const auth: CloudSession = { endpoint: 'https://sync.example', token: 'test-token', expiresAt: 100,
      user: { id: 'user', username: 'user', role: 'user', quotaBytes: 100, usedBytes: 0 } }
    const request = vi.mocked(cloudRequest)
    const conflict = new CloudApiError(409, '版本冲突')
    request.mockResolvedValueOnce(manifest).mockResolvedValueOnce({ records: [record] }).mockRejectedValueOnce(conflict)
    const transport = officialTransport(auth)
    const { signal } = new AbortController()

    await expect(transport.manifest(signal)).resolves.toEqual(manifest)
    await expect(transport.pull([record.key])).resolves.toEqual({ records: [record] })
    await expect(transport.push(body, signal)).rejects.toBe(conflict)
    expect(request.mock.calls).toEqual([
      [auth.endpoint, 'sync/manifest?include=inspiration', { token: auth.token, signal }],
      [auth.endpoint, 'sync/pull', { token: auth.token, body: { keys: [record.key] } }],
      [auth.endpoint, 'sync/push', { token: auth.token, signal, body }],
    ])
  })
})

describe('official knowledge part transfers', () => {
  const auth: CloudSession = { endpoint: 'https://sync.example', token: 'test-token', expiresAt: 100,
    user: { id: 'user', username: 'user', role: 'user', quotaBytes: 100, usedBytes: 0 } }
  const transport = officialTransport(auth)
  const knowledge = transport.knowledge!
  const request = vi.mocked(cloudRequest)
  const { signal } = new AbortController()

  beforeEach(() => {
    request.mockReset()
    vi.stubGlobal('indexedDB', new IDBFactory())
  })

  async function fixture() {
    const key = 'knowledge:library'
    const payload = JSON.stringify({ kind: 'knowledge', schemaVersion: 3,
      knowledge: { id: 'library', name: '资料库', entries: [{ id: 'entry', content: '中文😀' }] } })
    const { head, parts, tail } = splitKnowledgePayload(payload)!
    const encoder = new TextEncoder()
    const fragments = [head, ...parts, tail].map(part => encoder.encode(part))
    const hashes = await Promise.all(fragments.map(fragment => sha256(fragment)))
    const data = encoder.encode(payload)
    const fullHash = await sha256(data)
    const record: CloudRecord = { key, version: 2, hash: fullHash, bytes: data.byteLength, updatedAt: 100 }
    const catalog = { key, version: record.version, name: '资料库', fullHash,
      head: { hash: hashes[0], bytes: fragments[0].byteLength },
      entries: [{ entryId: 'entry', title: '条目', category: '分类', order: 0,
        hash: hashes[1], partBytes: fragments[1].byteLength }],
      tail: { hash: hashes[2], bytes: fragments[2].byteLength },
    }
    return { record, catalog, payload, hashes, fragments }
  }

  it('reads catalog metadata and checks the catalog against the manifest', async () => {
    const { record, catalog } = await fixture()
    request.mockResolvedValueOnce({ ...manifest, records: [record] }).mockResolvedValueOnce(catalog)
    await transport.manifest(signal)

    await expect(knowledge.catalog(record.key, record.version, signal)).resolves.toEqual(catalog)
    for (const mismatch of [{ key: 'knowledge:other' }, { version: 3 }, { fullHash: '0'.repeat(64) }]) {
      request.mockResolvedValueOnce({ ...catalog, ...mismatch })
      await expect(knowledge.catalog(record.key, record.version, signal)).rejects.toThrow('知识库目录与同步清单不匹配。')
    }
  })

  it('serves a verified cached part without requesting it', async () => {
    const { record, catalog, fragments } = await fixture()
    await putCachedPart(catalog.head.hash, fragments[0].buffer)
    await expect(knowledge.part(record.key, record.version, catalog.head, signal)).resolves.toEqual(fragments[0].buffer)
    expect(request).not.toHaveBeenCalled()
  })

  it.each(['length', 'hash'])('does not cache a download with the wrong %s', async invalid => {
    const { record, catalog, fragments } = await fixture()
    const data = new Uint8Array(fragments[0].byteLength - Number(invalid === 'length'))
    request.mockResolvedValueOnce(data.buffer)
    await expect(knowledge.part(record.key, record.version, catalog.head, signal)).rejects.toThrow('知识库片段校验失败。')
    await expect(getCachedPart(catalog.head.hash)).resolves.toBeUndefined()
  })

  it('requires a committed cache write for part but keeps pull working without storage', async () => {
    const { record, catalog, payload, fragments } = await fixture()
    vi.stubGlobal('indexedDB', undefined)
    request.mockResolvedValueOnce(fragments[0].buffer)
    await expect(knowledge.part(record.key, record.version, catalog.head, signal)).rejects.toThrow('无法保存知识库片段。')
    request.mockResolvedValueOnce({ ...manifest, records: [record] }).mockResolvedValueOnce(catalog)
    for (const fragment of fragments) request.mockResolvedValueOnce(fragment.buffer)
    await transport.manifest(signal)
    await expect(knowledge.pull(record.key, record.version, vi.fn(), signal)).resolves.toEqual({ ...record, payload })
  })

  it('only fetches fragments absent from the verified cache', async () => {
    const { record, catalog, payload, hashes, fragments } = await fixture()
    request.mockResolvedValueOnce({ ...manifest, records: [record] })
    await transport.manifest(signal)
    request.mockClear()
    await putCachedPart(hashes[1], fragments[1].buffer)
    request.mockResolvedValueOnce(catalog).mockResolvedValueOnce(fragments[0].buffer).mockResolvedValueOnce(fragments[2].buffer)
    const progress = vi.fn()

    await expect(knowledge.pull(record.key, record.version, progress, signal)).resolves.toEqual({ ...record, payload })
    expect(request.mock.calls.map(([, path, options]) => [path, options?.body])).toEqual([
      ['knowledge/catalog', { key: record.key, version: 2 }],
      ['knowledge/part', { key: record.key, version: 2, hash: hashes[0] }],
      ['knowledge/part', { key: record.key, version: 2, hash: hashes[2] }],
    ])
    expect(progress.mock.calls).toEqual([[0, 3, '资料库'], [1, 3], [2, 3], [3, 3]])
  })

  it('rejects a reconstructed library whose full hash differs from the catalog', async () => {
    const { record, catalog, fragments } = await fixture()
    request.mockResolvedValueOnce({ ...catalog, fullHash: '0'.repeat(64) })
    for (const fragment of fragments) request.mockResolvedValueOnce(fragment.buffer)

    await expect(knowledge.pull(record.key, record.version, vi.fn(), signal)).rejects.toThrow('知识库整库校验失败')
  })

  it('returns null for an unindexed library', async () => {
    const { record } = await fixture()
    request.mockRejectedValueOnce(new CloudApiError(409, '未索引', { detail: 'Knowledge library is not indexed' }))

    await expect(knowledge.pull(record.key, record.version, vi.fn(), signal)).resolves.toBeNull()
    expect(request).toHaveBeenCalledOnce()
  })

  it('uploads only missing hashes and commits the full ordered list', async () => {
    const { record, payload, hashes, fragments } = await fixture()
    request.mockResolvedValueOnce({ missing: [hashes[1]] }).mockResolvedValueOnce({}).mockResolvedValueOnce({ record })
    const progress = vi.fn()

    await expect(knowledge.push({ key: record.key, baseVersion: 1, payload }, progress, signal)).resolves.toEqual({ record })
    expect(request.mock.calls.map(([, path]) => path)).toEqual([
      'knowledge/missing', `knowledge/upload-part?${new URLSearchParams({ key: record.key, hash: hashes[1] })}`, 'knowledge/commit',
    ])
    expect(request.mock.calls[0][2]?.body).toEqual({ key: record.key, baseVersion: 1, hashes })
    expect(request.mock.calls[1][2]?.upload).toEqual(fragments[1].buffer)
    expect(request.mock.calls[2][2]?.body).toEqual({
      key: record.key, baseVersion: 1, head: hashes[0], parts: [hashes[1]], tail: hashes[2], fullHash: record.hash,
    })
    expect(progress.mock.calls).toEqual([[0, 1], [1, 1]])
  })

  it('uploads parts that expired before commit and retries the same commit once', async () => {
    const { record, payload, hashes, fragments } = await fixture()
    request.mockResolvedValueOnce({ missing: [] })
      .mockRejectedValueOnce(new CloudApiError(409, '缺片', { detail: 'Knowledge parts are missing', missing: [hashes[2]] }))
      .mockResolvedValueOnce({}).mockResolvedValueOnce({ record })

    await expect(knowledge.push({ key: record.key, baseVersion: 1, payload }, vi.fn(), signal)).resolves.toEqual({ record })
    expect(request.mock.calls.map(([, path]) => path)).toEqual([
      'knowledge/missing', 'knowledge/commit',
      `knowledge/upload-part?${new URLSearchParams({ key: record.key, hash: hashes[2] })}`, 'knowledge/commit',
    ])
    expect(request.mock.calls[2][2]?.upload).toEqual(fragments[2].buffer)
    expect(request.mock.calls[3][2]?.body).toEqual(request.mock.calls[1][2]?.body)
  })

  it('propagates a commit version conflict', async () => {
    const { record, payload } = await fixture()
    const conflict = new CloudApiError(409, '版本冲突', { detail: 'Document changed on another device' })
    request.mockResolvedValueOnce({ missing: [] }).mockRejectedValueOnce(conflict)

    await expect(knowledge.push({ key: record.key, baseVersion: 1, payload }, vi.fn(), signal)).rejects.toBe(conflict)
    expect(request).toHaveBeenCalledTimes(2)
  })
})

describe('selfHostedTransport', () => {
  it('uses a new request ID for each IPC and translates a push conflict', async () => {
    const api = {
      storageSyncManifest: vi.fn<ElectronAPI['storageSyncManifest']>().mockResolvedValue(manifest),
      storageSyncPull: vi.fn<ElectronAPI['storageSyncPull']>().mockResolvedValue({ records: [record] }),
      storageSyncPush: vi.fn<ElectronAPI['storageSyncPush']>()
        .mockResolvedValueOnce({ ok: true, record }).mockResolvedValueOnce({ ok: false, status: 409 }),
    }
    vi.stubGlobal('electronAPI', api)
    const transport = selfHostedTransport('webdav:https://dav.example.test/books/')

    await expect(transport.manifest()).resolves.toEqual(manifest)
    await expect(transport.pull([record.key])).resolves.toEqual({ records: [record] })
    await expect(transport.push(body)).resolves.toEqual({ record })
    const error = await transport.push(body).catch(cause => cause)
    expect(error).toBeInstanceOf(CloudApiError)
    expect(error.status).toBe(409)
    expect(api.storageSyncPull).toHaveBeenCalledWith(expect.any(String), [record.key], 'webdav:https://dav.example.test/books/')
    expect(api.storageSyncPush).toHaveBeenCalledWith(expect.any(String), body, 'webdav:https://dav.example.test/books/')
    expect(new Set([
      api.storageSyncManifest.mock.calls[0][0], api.storageSyncPull.mock.calls[0][0],
      ...api.storageSyncPush.mock.calls.map(([id]) => id),
    ]).size).toBe(4)
  })

  it('cancels an in-flight request and rejects with the abort reason', async () => {
    const api = {
      storageSyncManifest: vi.fn<ElectronAPI['storageSyncManifest']>(() => new Promise(() => {})),
      storageSyncCancel: vi.fn<ElectronAPI['storageSyncCancel']>().mockResolvedValue(undefined),
    }
    vi.stubGlobal('electronAPI', api)
    const controller = new AbortController()
    const reason = new Error('已取消')
    const transport = selfHostedTransport('webdav:https://dav.example.test/books/')
    const pending = transport.manifest(controller.signal)
    controller.abort(reason)

    await expect(pending).rejects.toBe(reason)
    expect(api.storageSyncCancel).toHaveBeenCalledWith(api.storageSyncManifest.mock.calls[0][0])
    await expect(transport.manifest(controller.signal)).rejects.toBe(reason)
    expect(api.storageSyncManifest).toHaveBeenCalledTimes(1)
  })
})
