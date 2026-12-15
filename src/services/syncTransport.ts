import { cloudRequest, CloudApiError } from './cloudSyncApi'
import { sha256, type CloudRecord, type CloudSession } from './cloudSyncModel'
import { assembleKnowledgePayload, getCachedPart, knowledgePartRefs, putCachedPart, splitKnowledgePayload,
  type KnowledgeCatalog, type KnowledgePartRef } from './knowledgeParts'

type PushBody = { key: string; baseVersion: number; payload: string | null }
type PartProgress = (done: number, total: number, title?: string) => void
type RemoteKnowledgeCatalog = KnowledgeCatalog & { key: string }

export interface SyncTransport {
  manifest(signal?: AbortSignal): Promise<{ protocol: number; records: CloudRecord[]; features?: string[] }>
  pull(keys: string[], signal?: AbortSignal): Promise<{ records: CloudRecord[] }>
  push(body: PushBody, signal?: AbortSignal): Promise<{ record: CloudRecord }>
  knowledge?: {
    catalog(key: string, version: number, signal: AbortSignal): Promise<RemoteKnowledgeCatalog | null>
    part(key: string, version: number, ref: KnowledgePartRef, signal: AbortSignal): Promise<ArrayBuffer>
    pull(key: string, version: number, onProgress: PartProgress, signal: AbortSignal): Promise<CloudRecord | null>
    push(body: PushBody & { payload: string }, onProgress: PartProgress, signal: AbortSignal): Promise<{ record: CloudRecord } | null>
  }
}

export function officialTransport(auth: CloudSession): SyncTransport {
  const { endpoint, token } = auth
  let manifestRecords: CloudRecord[] = []

  async function fetchCatalog(key: string, version: number, signal: AbortSignal): Promise<RemoteKnowledgeCatalog | null> {
    try {
      return await cloudRequest(endpoint, 'knowledge/catalog', { token, signal, body: { key, version } })
    } catch (error) {
      if (error instanceof CloudApiError && error.status === 409 && error.data?.detail === 'Knowledge library is not indexed') return null
      throw error
    }
  }

  async function fetchPart(key: string, version: number, { hash, bytes }: KnowledgePartRef, signal: AbortSignal) {
    signal.throwIfAborted()
    const cached = await getCachedPart(hash)
    const data = cached ?? await cloudRequest<ArrayBuffer>(endpoint, 'knowledge/part', {
      token, signal, body: { key, version, hash }, binaryResponse: true,
    })
    if (data.byteLength !== bytes || (!cached && await sha256(new Uint8Array(data)) !== hash)) {
      throw new Error('知识库片段校验失败。')
    }
    return { bytes: data, saved: cached !== undefined || await putCachedPart(hash, data) }
  }

  return {
    async manifest(signal) {
      const result = await cloudRequest<Awaited<ReturnType<SyncTransport['manifest']>>>(
        endpoint, 'sync/manifest?include=inspiration', { token, signal },
      )
      manifestRecords = result.records
      return result
    },
    pull: (keys, signal) => cloudRequest(endpoint, 'sync/pull', { token, body: { keys }, ...(signal && { signal }) }),
    push: (body, signal) => cloudRequest(endpoint, 'sync/push', { token, signal, body }),
    knowledge: {
      async catalog(key, version, signal) {
        const catalog = await fetchCatalog(key, version, signal)
        if (!catalog) return null
        const record = manifestRecords.find(record => record.key === key && record.version === version)
        if (!record || record.hash === null || catalog.key !== key || catalog.version !== version || record.hash !== catalog.fullHash) {
          throw new Error('知识库目录与同步清单不匹配。')
        }
        return catalog
      },
      async part(key, version, ref, signal) {
        const { bytes, saved } = await fetchPart(key, version, ref, signal)
        if (!saved) throw new Error('无法保存知识库片段。')
        return bytes
      },
      async pull(key, version, onProgress, signal) {
        const catalog = await fetchCatalog(key, version, signal)
        if (!catalog) return null

        const refs = knowledgePartRefs(catalog)
        const fragments: string[] = []
        const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
        onProgress(0, refs.length, catalog.name)
        for (const ref of refs) {
          const { bytes } = await fetchPart(key, catalog.version, ref, signal)
          fragments.push(decoder.decode(bytes))
          onProgress(fragments.length, refs.length)
        }
        const payload = assembleKnowledgePayload(fragments[0], fragments.slice(1, -1), fragments[fragments.length - 1])
        const data = new TextEncoder().encode(payload)
        if (await sha256(data) !== catalog.fullHash) throw new Error('知识库整库校验失败。')
        signal.throwIfAborted()
        const { updatedAt } = manifestRecords.find(record => record.key === key && record.version === version)!
        return { key, version: catalog.version, hash: catalog.fullHash, bytes: data.byteLength, updatedAt, payload }
      },
      async push({ key, baseVersion, payload }, onProgress, signal) {
        const split = splitKnowledgePayload(payload)
        if (!split) return null
        const encoder = new TextEncoder()
        const fragments = new Map<string, Uint8Array<ArrayBuffer>>()
        const hashes: string[] = []
        for (const part of [split.head, ...split.parts, split.tail]) {
          signal.throwIfAborted()
          const bytes = encoder.encode(part)
          const hash = await sha256(bytes)
          hashes.push(hash)
          fragments.set(hash, bytes)
        }

        async function upload(missing: string[]) {
          onProgress(0, missing.length)
          let done = 0
          for (const hash of missing) {
            const query = new URLSearchParams({ key, hash })
            await cloudRequest(endpoint, `knowledge/upload-part?${query}`, { token, signal, upload: fragments.get(hash)!.buffer })
            onProgress(++done, missing.length)
          }
        }

        const missing: string[] = []
        const unique = [...fragments.keys()]
        for (let i = 0; i < unique.length; i += 5000) {
          const result = await cloudRequest<{ missing: string[] }>(endpoint, 'knowledge/missing', {
            token, signal, body: { key, baseVersion, hashes: unique.slice(i, i + 5000) },
          })
          missing.push(...result.missing)
        }
        await upload(missing)
        const body = { key, baseVersion, head: hashes[0], parts: hashes.slice(1, -1),
          tail: hashes[hashes.length - 1], fullHash: await sha256(encoder.encode(payload)) }
        const commit = () => cloudRequest<{ record: CloudRecord }>(endpoint, 'knowledge/commit', { token, signal, body })
        try {
          return await commit()
        } catch (error) {
          if (!(error instanceof CloudApiError) || error.status !== 409
            || error.data?.detail !== 'Knowledge parts are missing' || !error.data.missing) throw error
          await upload(error.data.missing)
          return commit()
        }
      },
    },
  }
}

// targetId 是书架绑定的存储；主进程核对它和当前已测试的存储一致，防止同步中途换了存储。
export function selfHostedTransport(targetId: string): SyncTransport {
  const api = window.electronAPI!

  async function request<T>(invoke: (requestId: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    const requestId = crypto.randomUUID()
    if (!signal) return invoke(requestId)
    return new Promise<T>((resolve, reject) => {
      const cancel = () => {
        reject(signal.reason)
        void api.storageSyncCancel(requestId).catch(() => undefined)
      }
      signal.addEventListener('abort', cancel, { once: true })
      void invoke(requestId).finally(() => signal.removeEventListener('abort', cancel)).then(resolve, reject)
    })
  }

  return {
    manifest: signal => request(id => api.storageSyncManifest(id, targetId), signal),
    pull: (keys, signal) => request(id => api.storageSyncPull(id, keys, targetId), signal),
    async push(body, signal) {
      const result = await request(id => api.storageSyncPush(id, body, targetId), signal)
      if (!result.ok) throw new CloudApiError(result.status, '另一台设备更新了这份内容，稍后将重新比较版本。')
      return { record: result.record }
    },
  }
}
