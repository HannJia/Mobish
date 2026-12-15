import { afterEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb'
import { sha256 } from './cloudSyncModel'
import { assembleKnowledgePayload, deleteRestoreCatalog, getCachedPart, loadRestoreCatalogs, pruneCachedParts,
  putCachedPart, saveRestoreCatalog, splitKnowledgePayload, type RestoreCatalog } from './knowledgeParts'

const head = '{"kind":"knowledge","schemaVersion":3,"knowledge":{"id":"library","name":"资料库","entries":['
const tail = '],"description":"说明]"}}'
const first = { id: 'first', content: '中文😀 "引用"\n正文里的 ]' }
const second = { id: 'second', content: '' }

function library(entries: typeof first[]) {
  return JSON.stringify({ kind: 'knowledge', schemaVersion: 3, knowledge: {
    id: 'library', name: '资料库', entries, description: '说明]',
  } })
}

it.each([[], [first], [second], [first, second]].map(entries => ({ entries })))('round-trips the original V3 bytes ($entries)', ({ entries }) => {
  const payload = library(entries)
  const split = splitKnowledgePayload(payload)!
  expect(split).toEqual({ head, parts: entries.map(entry => JSON.stringify(entry)), tail })
  const encoder = new TextEncoder()
  expect(encoder.encode(assembleKnowledgePayload(split.head, split.parts, split.tail))).toEqual(encoder.encode(payload))
})

it('matches the server slices with fixed UTF-8 text, escapes and brackets', () => {
  expect(splitKnowledgePayload(library([first, second]))).toEqual({
    head,
    parts: ['{"id":"first","content":"中文😀 \\"引用\\"\\n正文里的 ]"}', '{"id":"second","content":""}'],
    tail,
  })
})

it.each(['{', '{}', '{"kind":"knowledge","schemaVersion":3,"knowledge":{"entries":null}}',
  library([first, second]).replace('},{"id"', '}, {"id"'), library([]) + '\n'])('declines a payload it cannot reproduce: %s', payload => {
  expect(splitKnowledgePayload(payload)).toBeNull()
})

describe('knowledge part cache', () => {
  const bytes = new TextEncoder().encode('第一节😀')
  const more = new TextEncoder().encode('第二节')
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('persists bytes and discards a fragment with the wrong hash', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    const hash = await sha256(bytes)
    await putCachedPart(hash, bytes.buffer)
    expect(await getCachedPart(hash)).toEqual(bytes.buffer)
    await putCachedPart(hash, more.buffer)
    expect(await getCachedPart(hash)).toBeUndefined()
    const request = indexedDB.open('mobish-knowledge-parts', 2)
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const count = db.transaction('parts').objectStore('parts').count()
      await expect(new Promise<number>(resolve => { count.onsuccess = () => resolve(count.result) })).resolves.toBe(0)
    } finally { db.close() }
  })

  it('prunes expired fragments and keeps recent ones', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const hash = await sha256(bytes)
    const recent = await sha256(more)
    const now = vi.spyOn(Date, 'now').mockReturnValue(100)
    await putCachedPart(hash, bytes.buffer)
    now.mockReturnValue(201)
    await putCachedPart(recent, more.buffer)
    await pruneCachedParts(100)
    expect(await getCachedPart(hash)).toBeUndefined()
    expect(await getCachedPart(recent)).toEqual(more.buffer)
  })

  it('keeps version 1 parts during the upgrade', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    const hash = await sha256(bytes)
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('mobish-knowledge-parts', 1)
      request.onupgradeneeded = () => {
        const parts = request.result.createObjectStore('parts')
        parts.createIndex('savedAt', 'savedAt')
        parts.put({ bytes: bytes.buffer, savedAt: 100 }, hash)
      }
      request.onsuccess = () => { request.result.close(); resolve() }
      request.onerror = () => reject(request.error)
    })
    await expect(getCachedPart(hash)).resolves.toEqual(bytes.buffer)
  })

  const catalog: RestoreCatalog = {
    identity: 'https://sync.example', userId: 'user', knowledgeKey: 'knowledge:library',
    version: 1, name: '资料库', fullHash: 'full',
    head: { hash: 'head', bytes: 1 }, tail: { hash: 'tail', bytes: 1 },
    entries: [{ entryId: 'entry', title: '条目', category: '分类', order: 0, hash: 'entry', partBytes: 1 }],
  }

  it('stores and deletes catalogs by identity, user and knowledge key', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const otherUser = { ...catalog, userId: 'user2' }
    const otherIdentity = { ...catalog, identity: 'https://other.example' }
    for (const item of [catalog, otherUser, otherIdentity]) {
      await expect(saveRestoreCatalog(item)).resolves.toBe(true)
    }
    const updated = { ...catalog, version: 2 }
    await saveRestoreCatalog(updated)
    await expect(loadRestoreCatalogs(catalog.identity, catalog.userId)).resolves.toEqual([updated])
    await expect(loadRestoreCatalogs(otherUser.identity, otherUser.userId)).resolves.toEqual([otherUser])
    await deleteRestoreCatalog(catalog.identity, catalog.userId, catalog.knowledgeKey)
    await expect(loadRestoreCatalogs(catalog.identity, catalog.userId)).resolves.toEqual([])
    await expect(loadRestoreCatalogs(otherIdentity.identity, otherIdentity.userId)).resolves.toEqual([otherIdentity])
  })

  it('protects expired entry and envelope fragments while any catalog references them', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const fragments = [bytes, more, new TextEncoder().encode('尾')]
    const hashes = await Promise.all(fragments.map(fragment => sha256(fragment)))
    const now = vi.spyOn(Date, 'now').mockReturnValue(100)
    for (const [i, fragment] of fragments.entries()) await putCachedPart(hashes[i], fragment.buffer)
    await saveRestoreCatalog({
      ...catalog, userId: 'other',
      head: { hash: hashes[0], bytes: fragments[0].byteLength },
      entries: [{ ...catalog.entries[0], hash: hashes[1], partBytes: fragments[1].byteLength }],
      tail: { hash: hashes[2], bytes: fragments[2].byteLength },
    })
    now.mockReturnValue(201)
    await pruneCachedParts(100)
    for (const [i, fragment] of fragments.entries()) await expect(getCachedPart(hashes[i])).resolves.toEqual(fragment.buffer)
    await deleteRestoreCatalog(catalog.identity, 'other', catalog.knowledgeKey)
    await pruneCachedParts(100)
    for (const hash of hashes) await expect(getCachedPart(hash)).resolves.toBeUndefined()
  })

  it('reports a failed write when the transaction aborts after the put request succeeds', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    const put = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key)
      request.addEventListener('success', () => this.transaction.abort())
      return request
    })
    const hash = await sha256(bytes)
    await expect(putCachedPart(hash, bytes.buffer)).resolves.toBe(false)
    await expect(getCachedPart(hash)).resolves.toBeUndefined()
  })

  it('works without IndexedDB', async () => {
    vi.stubGlobal('indexedDB', undefined)
    const hash = await sha256(bytes)
    await putCachedPart(hash, bytes.buffer)
    await expect(getCachedPart(hash)).resolves.toBeUndefined()
    await expect(pruneCachedParts()).resolves.toBeUndefined()
  })
})
