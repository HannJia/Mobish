import type { KBEntry } from '@/types/knowledge'
import { sha256, type SyncDocument } from './cloudSyncModel'

export function assembleKnowledgePayload(head: string, parts: string[], tail: string): string {
  return head + parts.join(',') + tail
}

export function splitKnowledgePayload(payload: string): { head: string; parts: string[]; tail: string } | null {
  try {
    const doc = JSON.parse(payload) as SyncDocument
    if (doc?.kind !== 'knowledge' || doc.schemaVersion !== 3 || !Array.isArray(doc.knowledge?.entries)) return null
    const withEntries = (entries: unknown[]) => JSON.stringify({ ...doc, knowledge: { ...doc.knowledge, entries } })
    const empty = withEntries([])
    const entries = doc.knowledge.entries
    const probe = entries.length ? payload : withEntries([null])
    let split = 0
    while (split < empty.length && empty[split] === probe[split]) split++
    const head = empty.slice(0, split)
    const tail = empty.slice(split)
    const parts = entries.map(entry => JSON.stringify(entry))
    if (!head.endsWith('[') || !tail.startsWith(']') || assembleKnowledgePayload(head, parts, tail) !== payload) return null
    return { head, parts, tail }
  } catch {
    return null
  }
}

export interface KnowledgePartRef { hash: string; bytes: number }

export interface KnowledgeCatalog {
  version: number
  name: string
  fullHash: string
  head: KnowledgePartRef
  entries: { entryId: string; title: string; category: string; order: number; hash: string; partBytes: number }[]
  tail: KnowledgePartRef
}

export interface RestoreCatalog extends KnowledgeCatalog {
  identity: string
  userId: string
  knowledgeKey: string
}

export function knowledgePartRefs(catalog: KnowledgeCatalog): KnowledgePartRef[] {
  return [catalog.head, ...catalog.entries.map(entry => ({ hash: entry.hash, bytes: entry.partBytes })), catalog.tail]
}

export function parseKnowledgeEntry(bytes: ArrayBuffer, entryId: string): KBEntry {
  const entry = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) as KBEntry
  if (entry?.id !== entryId) throw new Error('知识库片段与目录条目不匹配。')
  return entry
}

interface CachedPart { bytes: ArrayBuffer; savedAt: number }

async function cacheTransaction<T>(
  stores: string | string[],
  mode: IDBTransactionMode,
  action: (transaction: IDBTransaction) => IDBRequest<T> | void,
): Promise<T | undefined> {
  let db: IDBDatabase | undefined
  try {
    db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('mobish-knowledge-parts', 2)
      request.onupgradeneeded = event => {
        if (event.oldVersion === 0) request.result.createObjectStore('parts').createIndex('savedAt', 'savedAt')
        request.result.createObjectStore('catalogs', { keyPath: ['identity', 'userId', 'knowledgeKey'] })
      }
      request.onerror = () => reject(request.error)
      request.onblocked = () => {
        request.onsuccess = () => request.result.close()
        reject()
      }
      request.onsuccess = () => resolve(request.result)
    })
    const connection = db
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = connection.transaction(stores, mode)
      const request = action(transaction)
      transaction.oncomplete = () => resolve(request ? request.result : undefined)
      transaction.onabort = () => reject(transaction.error)
    })
  } catch {
    return undefined
  } finally {
    db?.close()
  }
}

export async function getCachedPart(hash: string): Promise<ArrayBuffer | undefined> {
  const part = await cacheTransaction<CachedPart>('parts', 'readonly', tx => tx.objectStore('parts').get(hash))
  if (!part) return undefined
  if (await sha256(new Uint8Array(part.bytes)) === hash) return part.bytes
  await cacheTransaction('parts', 'readwrite', tx => tx.objectStore('parts').delete(hash))
  return undefined
}

export async function putCachedPart(hash: string, bytes: ArrayBuffer): Promise<boolean> {
  const key = await cacheTransaction<IDBValidKey>('parts', 'readwrite', tx =>
    tx.objectStore('parts').put({ bytes, savedAt: Date.now() } satisfies CachedPart, hash))
  return key === hash
}

export async function saveRestoreCatalog(catalog: RestoreCatalog): Promise<boolean> {
  const key = await cacheTransaction<IDBValidKey>('catalogs', 'readwrite', tx => tx.objectStore('catalogs').put(catalog))
  return key !== undefined
}

export async function loadRestoreCatalogs(identity: string, userId: string): Promise<RestoreCatalog[]> {
  return await cacheTransaction<RestoreCatalog[]>('catalogs', 'readonly', tx => {
    const range = IDBKeyRange.bound([identity, userId], [identity, userId, []])
    return tx.objectStore('catalogs').getAll(range)
  }) ?? []
}

export async function deleteRestoreCatalog(identity: string, userId: string, knowledgeKey: string): Promise<void> {
  await cacheTransaction('catalogs', 'readwrite', tx => tx.objectStore('catalogs').delete([identity, userId, knowledgeKey]))
}

export async function pruneCachedParts(maxAgeMs = 7 * 24 * 60 * 60 * 1000): Promise<void> {
  await cacheTransaction(['parts', 'catalogs'], 'readwrite', tx => {
    const catalogs = tx.objectStore('catalogs').getAll()
    catalogs.onsuccess = () => {
      const referenced = new Set((catalogs.result as RestoreCatalog[]).flatMap(catalog =>
        knowledgePartRefs(catalog).map(ref => ref.hash)))
      const parts = tx.objectStore('parts')
      const expired = IDBKeyRange.upperBound(Date.now() - maxAgeMs, true)
      const request = parts.index('savedAt').openKeyCursor(expired)
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        if (!referenced.has(cursor.primaryKey as string)) parts.delete(cursor.primaryKey)
        cursor.continue()
      }
    }
  })
}
