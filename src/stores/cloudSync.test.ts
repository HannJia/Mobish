// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { useNovelStore } from './novel'
import { useKnowledgeStore } from './knowledge'
import { useInspirationSessionsStore } from './inspirationSessions'
import { parseInspirationSession } from '@/services/inspirationSessions'
import { AUTO_SYNC_INTERVAL_MS, AUTO_SYNC_MIN_GAP_MS, useCloudSyncStore } from './cloudSync'
import { canonicalJson, emptySyncState, hashKnowledgeMergeFields, hashPayload, LEGACY_SYNC_ENDPOINT, OFFICIAL_SYNC_DOMAIN,
  projectDocuments, sha256, syncIdentity, type CloudRecord } from '@/services/cloudSyncModel'
import { loadRestoreCatalogs, putCachedPart, splitKnowledgePayload } from '@/services/knowledgeParts'
import { CloudApiError } from '@/services/cloudSyncApi'
import { captureProjectSnapshot } from '@/services/projectSnapshot'
import { cloudPreferencesBusy } from '@/services/appLifecycle'
import { emptyProjectWorkspace, plannedProjectWorkspace } from '@/test/projectBackupFixture'
import { useReconstructionWorkspaceStore } from './reconstructionWorkspace'

const memory = vi.hoisted(() => ({
  state: null as any, conflicts: [] as any[], records: new Map<string, any>(), userId: 'owner',
  onPull: null as null | (() => void | Promise<void>), onPush: null as null | (() => Promise<void>), failSave: false, expired: false,
  onManifest: null as null | ((signal: AbortSignal) => Promise<void>),
  features: ['inspiration'], selfHosted: false,
  onKnowledge: null as null | ((path: string, body: { hash?: string; version: number }, signal: AbortSignal) => unknown),
  requests: [] as { endpoint: string; path: string }[],
  workspaces: new Map<string, any>(),
}))
vi.mock('@/services/features', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/features')>(),
  get SELF_HOSTED_SYNC_AVAILABLE() { return memory.selfHosted },
}))
vi.mock('@/services/db/cloudSync', () => ({
  readCloudState: async () => structuredClone(memory.state),
  readCloudConflicts: async () => structuredClone(memory.conflicts),
  persistCloudState: async (state: any, conflicts: any[] = [], project?: any) => {
    if (memory.failSave) throw new Error('磁盘写入失败')
    memory.state = structuredClone(state)
    if (project) memory.workspaces = new Map(project.reconstructionWorkspaces.map((item: any) => [item.novelId, structuredClone(item)]))
    for (const item of conflicts) {
      memory.conflicts = memory.conflicts.filter(old => old.id !== item.id)
      memory.conflicts.push(structuredClone(item))
    }
  },
}))
vi.mock('@/services/db/novels', () => ({
  loadAllNovelsFromDb: async () => [], saveNovelToDb: async () => {}, deleteNovelFromDb: async () => {},
}))
vi.mock('@/services/db/knowledge', () => ({
  loadAllKnowledgeBasesFromDb: async () => [], saveKnowledgeBaseToDb: async () => {}, deleteKnowledgeBaseFromDb: async () => {},
}))
vi.mock('@/services/db/inspirationSessions', () => ({ loadInspirationSessions: async () => [], saveInspirationSessions: async () => {} }))
vi.mock('@/services/db/reconstruction', () => ({
  loadReconstructionWorkspace: async (id: string) => structuredClone(memory.workspaces.get(id) || { candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }),
  saveReconstructionWorkspace: async (id: string, snapshot: any) => { memory.workspaces.set(id, JSON.parse(JSON.stringify(snapshot))) },
}))
vi.mock('@/services/db/chapterRevisions', async importOriginal => ({
  ...await importOriginal<any>(), loadProjectChapterRevisions: async () => [],
}))
vi.mock('@/services/database', async importOriginal => ({
  ...await importOriginal<any>(), retainProjectRestorePoint: async () => {},
}))
vi.mock('@/services/cloudSyncApi', async importOriginal => {
  const original = await importOriginal<any>()
  return { ...original, confirmOfficialSyncTarget: async () => LEGACY_SYNC_ENDPOINT, cloudRequest: async (_endpoint: string, path: string, options: any = {}) => {
    memory.requests.push({ endpoint: _endpoint, path })
    if (path === 'health') return { features: [] }
    if (path === 'auth/login') return { token: 'test-token-not-a-secret', expiresAt: Date.now() + 86400000,
      user: { id: memory.userId, username: memory.userId, role: 'user', quotaBytes: 100000000, usedBytes: 0 } }
    if (path === 'auth/logout' || path === 'auth/password') return { ok: true }
    if (path === 'sync/manifest?include=inspiration') {
      if (memory.onManifest) await memory.onManifest(options.signal)
      if (memory.expired) throw new original.CloudApiError(401, '登录已过期，请重新登录。')
      return { protocol: 1, features: memory.features, records: [...memory.records.values()].map(({ payload, ...meta }) => meta) }
    }
    if (path === 'sync/pull') {
      await memory.onPull?.()
      return { records: options.body.keys.map((key: string) => structuredClone(memory.records.get(key))).filter(Boolean) }
    }
    if (path === 'sync/push') {
      if (memory.onPush) await memory.onPush()
      const { key, baseVersion, payload } = options.body
      const old = memory.records.get(key)
      const hash = payload === null ? null : await hashPayload(payload)
      if (old?.hash === hash) return { record: old }
      if ((old?.version || 0) !== baseVersion) throw new original.CloudApiError(409, '版本冲突')
      const record = { key, version: baseVersion + 1, hash, payload, bytes: payload?.length || 0, updatedAt: Date.now() }
      memory.records.set(key, record)
      return { record }
    }
    if (path.startsWith('knowledge/') && memory.onKnowledge) return memory.onKnowledge(path, options.body, options.signal)
    throw new Error(`Unexpected API: ${path}`)
  } }
})

let sync: ReturnType<typeof useCloudSyncStore>
beforeEach(async () => {
  vi.useFakeTimers()
  window.location.hash = '#/'
  sessionStorage.clear()
  localStorage.clear()
  memory.state = emptySyncState()
  memory.conflicts = []
  memory.records = new Map()
  memory.userId = 'owner'
  memory.onPull = null
  memory.onPush = null
  memory.onManifest = null
  memory.features = ['inspiration']
  memory.selfHosted = false
  memory.onKnowledge = null
  memory.failSave = false
  memory.expired = false
  memory.requests = []
  memory.workspaces = new Map()
  cloudPreferencesBusy.value = false
  setActivePinia(createPinia())
  await useNovelStore().initStore()
  await useKnowledgeStore().initStore()
  await useInspirationSessionsStore().initialize()
  sync = useCloudSyncStore()
  await sync.initialize()
})
afterEach(() => { sync.dispose(); cloudPreferencesBusy.value = false; vi.useRealTimers(); vi.restoreAllMocks() })

function addBook() {
  const store = useNovelStore()
  return store.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
    settings: store.defaultSettings(), writingStyle: store.defaultWritingStyle() })
}
async function loginAndEnable() {
  await sync.authenticate('login', 'owner', 'not-a-real-password')
  await sync.setEnabled(true)
  if (sync.pendingUploads.length) await sync.approveUploads(sync.pendingUploads.map(item => item.key))
}
async function remoteEdit(key: string, title: string | null) {
  const old = memory.records.get(key)!
  const doc = old.payload === null ? null : JSON.parse(old.payload)
  if (doc) doc.novel.title = title
  const payload = title === null ? null : canonicalJson(doc)
  const record: CloudRecord = { ...old, version: old.version + 1, payload, hash: await hashPayload(payload) }
  memory.records.set(key, record)
}

describe('首次下载与本机内容确认', () => {
  it('keeps the cloud duplicate through an interrupted migration and deletes it after all references arrive', async () => {
    const novel = addBook()
    const entry = { id: 'local-entry', title: '同一条', category: '其他', content: '完整正文', summary: '',
      tags: [], createdAt: novel.createdAt, updatedAt: novel.updatedAt }
    const target = { id: 'target', name: '资料', description: '', createdAt: novel.createdAt, entries: [entry] }
    const duplicate = { ...target, id: 'duplicate', entries: [{ ...entry, id: 'remote-entry' }] }
    const knowledge = useKnowledgeStore()
    knowledge.adoptImportedKnowledgeBases([target, duplicate])
    novel.knowledgeBaseIds = [duplicate.id]
    const inspiration = useInspirationSessionsStore()
    const idea = parseInspirationSession({ id: 'idea', title: '灵感', updatedAt: novel.updatedAt,
      messages: [], knowledgeIds: [duplicate.id] })
    inspiration.adopt([idea])
    await loginAndEnable()
    const novelKey = `novel:${novel.id}`
    const ideaKey = `inspiration:${idea.id}`
    const duplicateKey = `knowledge:${duplicate.id}`
    const targetKey = `knowledge:${target.id}`
    const unique = { ...entry, id: 'added-entry', title: '另一条', content: '合并来的资料' }
    knowledge.adoptImportedKnowledgeBases([{ ...target, entries: [entry, unique] }])
    novel.knowledgeBaseIds = [target.id]
    inspiration.adopt([{ ...idea, knowledgeIds: [target.id] }])
    // Simulate restarting after a durable local merge, with both devices previously in sync.
    sync.dispose()
    setActivePinia(createPinia())
    await useNovelStore().initStore()
    useNovelStore().adoptImportedNovels([novel])
    await useKnowledgeStore().initStore()
    useKnowledgeStore().adoptImportedKnowledgeBases([{ ...target, entries: [entry, unique] }])
    await useInspirationSessionsStore().initialize()
    useInspirationSessionsStore().adopt([{ ...idea, knowledgeIds: [target.id] }])
    useReconstructionWorkspaceStore().adoptProjectWorkspaces([emptyProjectWorkspace(novel.id)])
    const migrated = projectDocuments(await captureProjectSnapshot())
    const requiredHashes = Object.fromEntries(await Promise.all([targetKey, novelKey, ideaKey]
      .map(async key => [key, await hashKnowledgeMergeFields(key, migrated.get(key)!)])))
    memory.state.knowledgeMergeDeletions = {
      [duplicateKey]: { sourceHash: memory.records.get(duplicateKey).hash, requiredHashes },
    }
    sync = useCloudSyncStore()
    await sync.initialize()
    let pushes = 0
    memory.onPush = async () => {
      if (++pushes === 2) throw new Error('连接中断')
    }
    await sync.syncNow()
    expect(sync.error).toBe('连接中断')
    expect(JSON.parse(memory.records.get(targetKey).payload).knowledge.entries).toHaveLength(2)
    expect(memory.records.get(duplicateKey).payload).not.toBeNull()
    expect(memory.state.knowledgeMergeDeletions[duplicateKey]).toBeDefined()

    memory.onPush = null
    await sync.syncNow()
    expect(JSON.parse(memory.records.get(novelKey).payload).novel.knowledgeBaseIds).toEqual([target.id])
    expect(JSON.parse(memory.records.get(ideaKey).payload).inspiration.knowledgeIds).toEqual([target.id])
    expect(memory.records.get(duplicateKey).payload).toBeNull()
    expect(memory.state.knowledgeMergeDeletions).toEqual({})
  })

  it('applies V3 planning to the live workspace only after durable cloud commit and retains it on failure', async () => {
    const novel = addBook()
    const localState = plannedProjectWorkspace(novel)
    memory.workspaces.set(novel.id, localState)
    const workspace = useReconstructionWorkspaceStore()
    await workspace.hydrateFromPersistence(novel.id)
    await loginAndEnable()
    const key = 'novel:' + novel.id
    const old = memory.records.get(key)
    const doc = JSON.parse(old.payload)
    expect(doc.reconstructionWorkspace.creationDraft).toEqual(localState.creationDraft)
    doc.reconstructionWorkspace.creationDraft.contract.title = '云端契约修改'
    const payload = canonicalJson(doc)
    memory.records.set(key, { ...old, payload, version: old.version + 1, hash: await hashPayload(payload) })
    memory.failSave = true
    await sync.syncNow()
    expect(sync.error).toContain('磁盘写入失败')
    expect(workspace.getCreationDraft(novel.id)?.contract.title).toBe('作者确认的作品契约')
    memory.failSave = false
    await sync.syncNow()
    expect(sync.error).toBe('')
    expect(workspace.getCreationDraft(novel.id)?.contract.title).toBe('云端契约修改')
    expect(workspace.getAiRuns(novel.id)[0].checkpoint).toBe('chapter-1:review-needs-author')
    await remoteEdit(key, null)
    await sync.syncNow()
    expect(workspace.getCreationDraft(novel.id)).toBeUndefined()
    expect(workspace.getAiRuns(novel.id)).toEqual([])
  })

  async function seedRemote() {
    const book = addBook()
    book.title = '云端作品'
    const key = 'novel:' + book.id
    const payload = canonicalJson({ kind: 'novel', schemaVersion: 3, novel: book, chapterRevisions: [], reconstructionWorkspace: emptyProjectWorkspace(book.id) })
    memory.records.set(key, { key, payload, hash: await hashPayload(payload), version: 1, bytes: payload.length, updatedAt: Date.now() })
    useNovelStore().adoptImportedNovels([])
    return book.id
  }
  it('empty new machines download cloud works without issuing a write', async () => {
    const id = await seedRemote()
    await sync.authenticate('login', 'owner', 'fixture-password')
    await sync.setEnabled(true)
    expect(useNovelStore().getNovel(id)?.title).toBe('云端作品')
    expect(memory.requests.filter(item => item.path === 'sync/push')).toHaveLength(0)
    expect(sync.pendingUploads).toHaveLength(0)
    expect(sync.error).toBe('')
  })
  it('downloads first and uploads only the selected local works', async () => {
    const remoteId = await seedRemote()
    const first = addBook(), second = addBook()
    await sync.authenticate('login', 'owner', 'fixture-password')
    await sync.setEnabled(true)
    expect(useNovelStore().getNovel(remoteId)).toBeDefined()
    expect(sync.pendingUploads).toHaveLength(2)
    expect(memory.records.size).toBe(1)
    await sync.approveUploads(['novel:' + first.id])
    expect(memory.records.has('novel:' + first.id)).toBe(true)
    expect(memory.records.has('novel:' + second.id)).toBe(false)
    expect(sync.pendingUploads.map(item => item.key)).toEqual(['novel:' + second.id])
    const calls = memory.requests.map(item => item.path)
    expect(calls.indexOf('sync/pull')).toBeLessThan(calls.indexOf('sync/push'))
  })
  it('keeps unapproved content local through repeated sync, toggle and restart', async () => {
    const book = addBook()
    await sync.authenticate('login', 'owner', 'fixture-password')
    await sync.setEnabled(true)
    await sync.syncNow()
    await sync.setEnabled(false); await sync.setEnabled(true)
    sync.dispose()
    setActivePinia(createPinia())
    await useNovelStore().initStore(); await useKnowledgeStore().initStore(); await useInspirationSessionsStore().initialize()
    useNovelStore().adoptImportedNovels([JSON.parse(JSON.stringify(book))])
    sync = useCloudSyncStore(); await sync.initialize(); await sync.syncNow()
    expect(memory.records.size).toBe(0)
    expect(sync.pendingUploads.map(item => item.key)).toEqual(['novel:' + book.id])
  })
  it('retains both versions of same-ID works on first comparison', async () => {
    const id = await seedRemote()
    const doc = JSON.parse(memory.records.get('novel:' + id).payload)
    doc.novel.title = '本机离线版本'
    useNovelStore().adoptImportedNovels([doc.novel])
    await sync.authenticate('login', 'owner', 'fixture-password'); await sync.setEnabled(true)
    expect(sync.pendingConflicts).toHaveLength(1)
    expect(sync.pendingConflicts[0].local).toContain('本机离线版本')
    expect(sync.pendingConflicts[0].remote).toContain('云端作品')
    expect(memory.requests.some(item => item.path === 'sync/push')).toBe(false)
  })
  it('requires explicit knowledge-library approval before uploading a linked novel', async () => {
    const kb = useKnowledgeStore().createKB('本机资料')
    const novel = addBook(); novel.knowledgeBaseIds = [kb.id]
    await sync.authenticate('login', 'owner', 'fixture-password'); await sync.setEnabled(true)
    await expect(sync.approveUploads(['novel:' + novel.id])).rejects.toThrow('知识库')
    expect(memory.records.size).toBe(0)
    await sync.approveUploads(['novel:' + novel.id, 'knowledge:' + kb.id])
    expect(sync.error).toBe('')
    expect(memory.records.has('knowledge:' + kb.id)).toBe(true)
    expect(memory.records.get('novel:' + novel.id).payload).toContain(kb.id)
  })
  it('failed initial pulls leave local-only works unapproved and preserve local content', async () => {
    await seedRemote(); const local = addBook()
    memory.onPull = () => { throw Error('下载失败') }
    await sync.authenticate('login', 'owner', 'fixture-password'); await sync.setEnabled(true)
    expect(sync.error).toContain('下载失败')
    expect(useNovelStore().getNovel(local.id)).toBeDefined()
    expect(memory.records.has('novel:' + local.id)).toBe(false)
    expect(sync.state.approvedUploads).toEqual([])
  })
  it('requires knowledge approval for inspiration before remembering any upload consent', async () => {
    const kb = useKnowledgeStore().createKB('本机资料')
    useInspirationSessionsStore().upsert(parseInspirationSession({ id: 'linked-idea', title: '参考资料的灵感',
      updatedAt: '2026-10-18T00:00:00Z', messages: [{ role: 'user', content: '合成测试' }], knowledgeIds: [kb.id] }))
    await sync.authenticate('login', 'owner', 'fixture-password')
    await sync.setEnabled(true)
    await expect(sync.approveUploads(['inspiration:linked-idea'])).rejects.toThrow('知识库')
    expect(sync.state.approvedUploads).toEqual([])
    expect(memory.records.size).toBe(0)
    await sync.approveUploads(['inspiration:linked-idea', 'knowledge:' + kb.id])
    expect(sync.error).toBe('')
    expect(memory.records.has('knowledge:' + kb.id)).toBe(true)
    expect(memory.records.has('inspiration:linked-idea')).toBe(true)
  })
  it('does not treat a knowledge tombstone as approval of a restored local library', async () => {
    const kb = useKnowledgeStore().createKB('本机恢复的资料')
    const key = 'knowledge:' + kb.id
    // An acknowledged deletion exists, but this local copy has never been approved.
    sync.state.bases[key] = { version: 1, hash: null }
    memory.records.set(key, { key, version: 1, hash: null, payload: null, bytes: 0, updatedAt: Date.now() })
    const novel = addBook(); novel.knowledgeBaseIds = [kb.id]
    await sync.authenticate('login', 'owner', 'fixture-password')
    await expect(sync.approveUploads(['novel:' + novel.id])).rejects.toThrow('启用云同步')
    // Check preflight without allowing an intervening sync to recreate the library.
    sync.state.enabled = true
    sync.state.pendingUploads = [{ key: 'novel:' + novel.id, title: novel.title, kind: 'novel' }]
    await expect(sync.approveUploads(['novel:' + novel.id])).rejects.toThrow('知识库')
    expect(sync.state.approvedUploads).toEqual([])
    expect(memory.requests.some(item => item.path === 'sync/push')).toBe(false)
  })
})

describe('知识库按节下载', () => {
  const key = 'knowledge:library'
  const title = '资料库'
  const date = '2026-12-15T00:00:00.000Z'

  beforeEach(() => {
    vi.useRealTimers()
    vi.stubGlobal('indexedDB', new IDBFactory())
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  })
  afterEach(() => vi.unstubAllGlobals())

  async function addRemoteLibrary(version = 1) {
    const entries = ['第一节', version === 1 ? '第二节' : '新版第二节'].map((title, index) => ({
      id: String(index), category: '设定', title, content: title + '的正文', summary: '', tags: [], createdAt: date, updatedAt: date,
    }))
    const library = { id: 'library', name: title, description: '', createdAt: date, entries }
    const payload = canonicalJson({ kind: 'knowledge', schemaVersion: 3, knowledge: library })
    const { head, parts, tail } = splitKnowledgePayload(payload)!
    const encoder = new TextEncoder()
    const fragments = [head, ...parts, tail].map(part => encoder.encode(part))
    const hashes = await Promise.all(fragments.map(part => sha256(part)))
    const hash = await hashPayload(payload)
    memory.records.set(key, { key, version, hash, bytes: encoder.encode(payload).byteLength, updatedAt: 100, payload })
    const catalog = {
      key, version, name: title, fullHash: hash,
      head: { hash: hashes[0], bytes: fragments[0].byteLength },
      entries: entries.map(({ id, title, category }, i) => ({
        entryId: id, title, category, order: i, hash: hashes[i + 1], partBytes: fragments[i + 1].byteLength,
      })),
      tail: { hash: hashes[3], bytes: fragments[3].byteLength },
    }
    return { library, catalog, fragments, hashes }
  }

  it('leaves the library unapplied on interruption and resumes with only the missing parts', async () => {
    const { library, catalog, fragments, hashes } = await addRemoteLibrary()
    memory.features.push('knowledge-parts-v1')
    const requests: string[] = []
    const progress: Array<typeof sync.knowledgeTransfer> = []
    let interrupted = false
    let scan = true
    memory.onKnowledge = (path, body) => {
      if (path === 'knowledge/catalog') {
        // The index becomes available between discovery and the original whole-library pull.
        scan = !scan
        if (!scan) throw new CloudApiError(409, '尚未建立索引', { detail: 'Knowledge library is not indexed' })
        return catalog
      }
      expect(path).toBe('knowledge/part')
      const hash = body.hash!
      requests.push(hash)
      progress.push(sync.knowledgeTransfer)
      if (hash === hashes[1] && !interrupted) expect(sync.statusText).toBe(`正在下载知识库「${title}」1/4`)
      if (hash === hashes[2] && !interrupted) {
        interrupted = true
        throw new Error('下载中断')
      }
      return fragments[hashes.indexOf(hash)].buffer
    }

    await loginAndEnable()
    expect(sync.error).toContain('下载中断')
    expect(useKnowledgeStore().getKB('library')).toBeUndefined()
    expect(sync.state.bases[key]).toBeUndefined()
    expect(sync.knowledgeTransfer).toBeNull()
    expect(requests).toEqual(hashes.slice(0, 3))
    expect(progress).toEqual([0, 1, 2].map(done => ({ key, title, direction: 'download', done, total: 4 })))

    requests.length = 0
    await sync.syncNow()
    expect(requests).toEqual(hashes.slice(2))
    expect(useKnowledgeStore().getKB('library')).toEqual(library)
    expect(sync.state.bases[key]).toEqual({ version: 1, hash: catalog.fullHash })
    expect(sync.knowledgeTransfer).toBeNull()
    expect(sync.error).toBe('')
    expect(memory.requests.some(({ path }) => path === 'sync/pull')).toBe(false)
  })

  function savedCatalogs() {
    return loadRestoreCatalogs(syncIdentity(OFFICIAL_SYNC_DOMAIN), 'owner')
  }

  it('restores unrelated books first, prioritizes an entry, then applies the library and its dependents', async () => {
    const { library, catalog, fragments, hashes } = await addRemoteLibrary()
    const libraryRecord = memory.records.get(key)
    memory.records.delete(key)
    const independent = addBook()
    const linked = addBook()
    linked.knowledgeBaseIds = [library.id]
    const idea = parseInspirationSession({ id: 'idea', title: '灵感', updatedAt: date, messages: [], knowledgeIds: [library.id] })
    const ideaKey = `inspiration:${idea.id}`
    for (const book of [independent, linked]) {
      const key = `novel:${book.id}`
      const payload = canonicalJson({ kind: 'novel', schemaVersion: 3, novel: book, chapterRevisions: [], reconstructionWorkspace: emptyProjectWorkspace(book.id) })
      memory.records.set(key, { key, payload, hash: await hashPayload(payload), version: 1, bytes: payload.length, updatedAt: 100 })
    }
    const ideaPayload = canonicalJson({ kind: 'inspiration', schemaVersion: 3, inspiration: idea })
    memory.records.set(ideaKey, { key: ideaKey, payload: ideaPayload, hash: await hashPayload(ideaPayload), version: 1, bytes: ideaPayload.length, updatedAt: 100 })
    memory.records.set(key, libraryRecord)
    useNovelStore().adoptImportedNovels([])
    memory.features.push('knowledge-parts-v1')
    const requested: string[] = []
    let release!: () => void
    const head = new Promise<void>(resolve => { release = resolve })
    memory.onKnowledge = async (path, { hash }) => {
      if (path === 'knowledge/catalog') return catalog
      requested.push(hash!)
      if (hash === hashes[0]) await head
      return fragments[hashes.indexOf(hash!)].buffer
    }

    await loginAndEnable()
    expect(useNovelStore().getNovel(independent.id)).toBeDefined()
    expect(useNovelStore().getNovel(linked.id)).toBeUndefined()
    expect(useKnowledgeStore().getKB(library.id)).toBeUndefined()
    expect(sync.state.bases).not.toHaveProperty(`novel:${linked.id}`)
    expect(sync.state.bases[ideaKey]).toBeUndefined()
    expect(sync.state.bases[key]).toBeUndefined()
    expect(sync.pendingDownloads).toBe(0)
    expect(sync.state.lastSync).toBe(emptySyncState().lastSync)
    expect(sync.statusText).toBe('正在恢复知识库 0/2 节')
    expect(sync.restoringKnowledgeIds.has(library.id)).toBe(true)

    await expect(sync.openRestoringEntry(library.id, '1')).resolves.toEqual(library.entries[1])
    await expect(sync.openRestoringEntry(library.id, '1')).resolves.toEqual(library.entries[1])
    expect(requested).toEqual([hashes[0], hashes[2]])
    release()
    await vi.waitFor(() => expect(sync.restoringLibraries).toEqual([]))
    expect(useKnowledgeStore().getKB(library.id)).toEqual(library)
    expect(useNovelStore().getNovel(linked.id)?.knowledgeBaseIds).toEqual([library.id])
    expect(sync.state.bases[ideaKey]).toBeDefined()
    expect(sync.state.bases[key]).toEqual({ version: 1, hash: catalog.fullHash })
    expect(await savedCatalogs()).toEqual([])
    expect(requested).toEqual([hashes[0], hashes[2], hashes[1], hashes[3]])
  })

  it.each(['本机完整库', '本机删除'])('保留%s的原有同步流程', async mode => {
    const { library, catalog, fragments, hashes } = await addRemoteLibrary()
    memory.features.push('knowledge-parts-v1')
    memory.onKnowledge = (path, { hash }) => path === 'knowledge/catalog' ? catalog : fragments[hashes.indexOf(hash!)].buffer
    if (mode === '本机完整库') useKnowledgeStore().adoptImportedKnowledgeBases([{ ...library, name: '本机版本' }])
    else sync.state.bases[key] = { version: 1, hash: catalog.fullHash }
    await loginAndEnable()
    expect(sync.restoringLibraries).toEqual([])
    expect(await savedCatalogs()).toEqual([])
    if (mode === '本机完整库') {
      expect(sync.pendingConflicts).toHaveLength(1)
      expect(useKnowledgeStore().getKB(library.id)?.name).toBe('本机版本')
    } else {
      expect(memory.records.get(key).hash).toBeNull()
      expect(memory.requests.some(({ path }) => path.startsWith('knowledge/'))).toBe(false)
    }
  })

  it('cancels the old version, reuses unchanged entries and removes a deleted directory', async () => {
    const first = await addRemoteLibrary()
    memory.features.push('knowledge-parts-v1')
    await putCachedPart(first.hashes[1], first.fragments[1].buffer)
    const signals = new Map<number, AbortSignal>()
    memory.onKnowledge = (path, { version }, signal) => {
      if (path === 'knowledge/catalog') return first.catalog
      signals.set(version, signal)
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    }
    await loginAndEnable()
    await vi.waitFor(() => expect(signals.has(1)).toBe(true))

    const second = await addRemoteLibrary(2)
    const hold = memory.onKnowledge!
    memory.onKnowledge = (path, body, signal) => path === 'knowledge/catalog' ? second.catalog : hold(path, body, signal)
    await sync.syncNow()
    expect(signals.get(1)?.aborted).toBe(true)
    expect(sync.restoringLibraries[0]).toMatchObject({ version: 2, done: 1 })
    expect((await savedCatalogs())[0].version).toBe(2)
    await vi.waitFor(() => expect(signals.has(2)).toBe(true))

    memory.records.set(key, { ...memory.records.get(key), version: 3, hash: null, payload: null, bytes: 0 })
    await sync.syncNow()
    expect(signals.get(2)?.aborted).toBe(true)
    expect(sync.restoringLibraries).toEqual([])
    expect(await savedCatalogs()).toEqual([])
  })

  it('stops dispatch on logout and reloads verified entries from the bound account while offline', async () => {
    const { library, catalog, fragments, hashes } = await addRemoteLibrary()
    memory.features.push('knowledge-parts-v1')
    await putCachedPart(hashes[0], fragments[0].buffer)
    await putCachedPart(hashes[2], fragments[2].buffer)
    let release!: () => void
    const entry = new Promise<void>(resolve => { release = resolve })
    const requested: string[] = []
    memory.onKnowledge = async (path, { hash }) => {
      if (path === 'knowledge/catalog') return catalog
      requested.push(hash!)
      await entry
      return fragments[hashes.indexOf(hash!)].buffer
    }
    await loginAndEnable()
    await vi.waitFor(() => expect(requested).toEqual([hashes[1]]))
    await sync.logout()
    release()
    await vi.waitFor(() => expect(sync.restoringLibraries[0].done).toBe(2))
    expect(requested).toEqual([hashes[1]])

    sync.dispose()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    setActivePinia(createPinia())
    sync = useCloudSyncStore()
    await sync.initialize()
    expect(sync.session).toBeNull()
    expect(sync.offline).toBe(true)
    await expect(sync.openRestoringEntry(library.id, '1')).resolves.toEqual(library.entries[1])
    expect(requested).toEqual([hashes[1]])
  })

  it('rejects an uncached entry offline', async () => {
    const { library, catalog } = await addRemoteLibrary()
    memory.features.push('knowledge-parts-v1')
    memory.onKnowledge = () => catalog
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    window.dispatchEvent(new Event('offline'))
    await loginAndEnable()
    await expect(sync.openRestoringEntry(library.id, '1')).rejects.toThrow('联网后可以读这一节。')
    expect(memory.requests.some(({ path }) => path === 'knowledge/part')).toBe(false)
  })

  it('keeps self-hosted storage on its original pull even when the manifest advertises parts', async () => {
    const { library } = await addRemoteLibrary()
    const record = memory.records.get(key)
    sync.dispose()
    memory.selfHosted = true
    memory.state = { ...emptySyncState(), enabled: true, binding: { endpoint: 'storage', userId: 'self-hosted', username: 'storage' } }
    const storageSyncPull = vi.fn().mockResolvedValue({ records: [record] })
    vi.stubGlobal('electronAPI', {
      storageSyncGetConfig: async () => ({ verified: true, targetId: 'storage' }),
      storageSyncManifest: async () => ({ protocol: 1, features: ['inspiration', 'knowledge-parts-v1'], records: [record] }),
      storageSyncPull,
    })
    setActivePinia(createPinia())
    sync = useCloudSyncStore()
    await sync.initialize()
    await sync.syncNow()
    expect(storageSyncPull).toHaveBeenCalledTimes(1)
    expect(useKnowledgeStore().getKB(library.id)).toEqual(library)
    expect(sync.restoringLibraries).toEqual([])
    expect(memory.requests).toEqual([])
  })

  it('uses the original pull when the manifest has no parts feature', async () => {
    const { library } = await addRemoteLibrary()
    memory.onPull = () => { expect(sync.knowledgeTransfer).toBeNull() }
    await loginAndEnable()

    expect(useKnowledgeStore().getKB('library')).toEqual(library)
    expect(memory.requests.filter(({ path }) => /^(knowledge\/|sync\/pull)/.test(path)).map(({ path }) => path)).toEqual(['sync/pull'])
  })
})

describe('云同步状态机', () => {
  it('defaults a new library to the official domain', () => {
    expect(sync.endpoint).toBe(OFFICIAL_SYNC_DOMAIN)
  })
  it('keeps browser login in the current tab session and restores it after a reload', async () => {
    await sync.authenticate('login', 'owner', 'not-a-real-password')
    expect(sessionStorage.getItem('mojian-v3-cloud-session')).toContain('test-token-not-a-secret')
    expect(localStorage.getItem('mojian-v3-cloud-session')).toBeNull()

    sync.dispose()
    setActivePinia(createPinia())
    await useNovelStore().initStore(); await useKnowledgeStore().initStore(); await useInspirationSessionsStore().initialize()
    sync = useCloudSyncStore()
    await sync.initialize()
    expect(sync.session?.token).toBe('test-token-not-a-secret')

    await sync.logout()
    expect(sessionStorage.getItem('mojian-v3-cloud-session')).toBeNull()
  })

  it('serializes project operations against silent preference network synchronization', async () => {
    addBook()
    await loginAndEnable()
    memory.requests = []
    cloudPreferencesBusy.value = true
    await sync.syncNow()
    await expect(sync.logout()).rejects.toThrow('等待')
    expect(memory.requests).toHaveLength(0)
    expect(sync.session).not.toBeNull()
    cloudPreferencesBusy.value = false
    await sync.syncNow()
    expect(memory.requests.some(item => item.path.startsWith('sync/manifest'))).toBe(true)
  })
  it('uploads a whole unfinished conversation and restores remote drafts without any model credentials', async () => {
    const store = useInspirationSessionsStore()
    store.upsert(parseInspirationSession({ id: 'idea', title: '未成书', updatedAt: '2026-09-18T00:00:00Z',
      messages: [{ role: 'user', content: '种田的故事' }], draft: '明天继续', knowledgeIds: [], webSearch: true }))
    await loginAndEnable()
    const remote = memory.records.get('inspiration:idea')
    expect(remote.payload).toContain('明天继续')
    const doc = JSON.parse(remote.payload)
    doc.inspiration.messages.push({ role: 'assistant', content: '公司的回复' })
    doc.inspiration.draft = '家里继续'
    const payload = canonicalJson(doc)
    memory.records.set('inspiration:idea', { ...remote, payload, hash: await hashPayload(payload), version: 2 })
    await sync.syncNow()
    expect(store.sessions[0].messages).toHaveLength(2)
    expect(store.sessions[0].draft).toBe('家里继续')
    expect(store.sessions[0].webSearch).toBe(true)
    expect(sync.error).toBe('')
  })
  it('logs out after password changes while preserving bound novels', async () => {
    const book = addBook()
    await loginAndEnable()
    await sync.changePassword('old-password', '123456')
    expect(sync.session).toBeNull()
    expect(sync.state.binding?.userId).toBe('owner')
    expect(useNovelStore().getNovel(book.id)).toBeDefined()
    expect(memory.requests.some(item => item.path === 'auth/password')).toBe(true)
  })
  it('does not upload merely by signing in; enabling binds the local shelf', async () => {
    const novel = addBook()
    await sync.authenticate('login', 'owner', 'not-a-real-password')
    expect(memory.records.size).toBe(0)
    expect(sync.state.binding).toBeNull()
    await sync.setEnabled(true)
    expect(memory.records.size).toBe(0)
    expect(sync.pendingUploads).toHaveLength(1)
    await sync.approveUploads(sync.pendingUploads.map(item => item.key))
    expect(memory.records.has(`novel:${novel.id}`)).toBe(true)
    expect(sync.state.binding?.userId).toBe('owner')
    expect(sync.error).toBe('')
  })
  it('does not reupload unchanged documents', async () => {
    const novel = addBook()
    await loginAndEnable()
    await sync.syncNow()
    expect(memory.records.get(`novel:${novel.id}`).version).toBe(1)
  })
  it('does no network work on close for an unchanged shelf with no scheduled sync', async () => {
    const novel = addBook()
    await loginAndEnable()
    memory.requests = []
    await remoteEdit(`novel:${novel.id}`, '只有远端变化')
    await sync.flushBeforeClose()
    expect(memory.requests).toEqual([])
    expect(useNovelStore().getNovel(novel.id)?.title).toBe(novel.title)
  })
  it('uploads an unscheduled local edit before closing even if the previous sync succeeded', async () => {
    const novel = addBook()
    await loginAndEnable()
    memory.requests = []
    useNovelStore().getNovel(novel.id)!.title = '关窗前本机改动'
    await sync.flushBeforeClose()
    expect(memory.requests.map(item => item.path)).toEqual(['sync/manifest?include=inspiration', 'sync/push'])
    expect(memory.records.get(`novel:${novel.id}`).payload).toContain('关窗前本机改动')
  })
  it('drains a scheduled sync on close without leaving another timer to fire', async () => {
    await loginAndEnable()
    memory.requests = []
    vi.setSystemTime(Date.now() + AUTO_SYNC_MIN_GAP_MS)
    sync.schedule()
    await sync.flushBeforeClose()
    await vi.advanceTimersByTimeAsync(1000)
    expect(memory.requests.map(item => item.path)).toEqual(['sync/manifest?include=inspiration'])
  })
  it('does not start another automatic sync within a minute of the last one, but a manual sync still runs', async () => {
    await loginAndEnable()
    memory.requests = []
    sync.schedule()
    await vi.advanceTimersByTimeAsync(1000)
    expect(memory.requests).toEqual([])
    await sync.syncNow()
    expect(memory.requests.map(item => item.path)).toEqual(['sync/manifest?include=inspiration'])
    memory.requests = []
    await vi.advanceTimersByTimeAsync(AUTO_SYNC_INTERVAL_MS + 1000)
    expect(memory.requests.map(item => item.path)).toEqual(['sync/manifest?include=inspiration'])
  })
  it('records the sync time while local works the author has not opted in stay pending', async () => {
    const book = addBook()
    await sync.authenticate('login', 'owner', 'fixture-password')
    await sync.setEnabled(true)
    expect(sync.pendingUploads.map(item => item.key)).toEqual(['novel:' + book.id])
    expect(sync.state.lastSync).toBeTruthy()
    expect(sync.statusText).toBe('1 项本机内容待确认上传')
    expect(memory.records.has('novel:' + book.id)).toBe(false)
  })
  it('waits for an in-flight account operation before checking whether sync is enabled', async () => {
    await loginAndEnable()
    memory.requests = []
    const loggingOut = sync.logout()
    await sync.flushBeforeClose()
    await loggingOut
    expect(sync.session).toBeNull()
    expect(memory.requests.map(item => item.path)).toEqual(['auth/logout'])
  })
  it('allows close after aborting a slow outgoing sync and leaves the local edit available', async () => {
    const novel = addBook()
    await loginAndEnable()
    useNovelStore().getNovel(novel.id)!.title = '网络超时后保留'
    let signal: AbortSignal | undefined
    memory.onManifest = requestSignal => new Promise((_resolve, reject) => {
      signal = requestSignal
      signal.addEventListener('abort', () => reject(new Error('请求超时')), { once: true })
    })
    const closing = sync.flushBeforeClose()
    await vi.waitFor(() => expect(signal).toBeDefined())
    expect(signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1500)
    await closing
    expect(signal?.aborted).toBe(true)
    expect(useNovelStore().getNovel(novel.id)?.title).toBe('网络超时后保留')
  })
  it('cancels a sync already waiting on the network and runs the final local save', async () => {
    const novel = addBook()
    await loginAndEnable()
    let signal: AbortSignal | undefined
    let finish!: () => void
    memory.onManifest = requestSignal => new Promise(resolve => {
      signal = requestSignal
      finish = resolve
    })
    const syncing = sync.syncNow()
    await vi.waitFor(() => expect(signal).toBeDefined())
    window.location.hash = `/write/${novel.id}`
    memory.requests = []
    const save = vi.fn(async () => { expect(signal?.aborted).toBe(true) })
    await sync.flushBeforeClose(save)
    expect(save).toHaveBeenCalledOnce()
    expect(memory.requests).toEqual([])
    finish()
    await syncing
    expect(memory.requests).toEqual([])
  })
  it('reports a genuine final save failure and allows sync again after close is cancelled', async () => {
    await loginAndEnable()
    memory.requests = []
    await expect(sync.flushBeforeClose(async () => { throw new Error('磁盘写入失败') })).rejects.toThrow('磁盘写入失败')
    await sync.syncNow()
    expect(memory.requests.map(item => item.path)).toEqual(['sync/manifest?include=inspiration'])
  })
  it('does not start a scheduled full-library sync after the author enters the editor', async () => {
    const novel = addBook()
    await loginAndEnable()
    memory.requests = []
    vi.setSystemTime(Date.now() + AUTO_SYNC_MIN_GAP_MS)
    sync.schedule()
    window.location.hash = `/write/${novel.id}`
    await vi.advanceTimersByTimeAsync(1000)
    expect(memory.requests).toEqual([])
    window.location.hash = '#/'
    sync.schedule()
    await vi.advanceTimersByTimeAsync(1000)
    await vi.waitFor(() => expect(memory.requests.map(item => item.path)).toEqual(['sync/manifest?include=inspiration']))
  })
  it('pulls an updated book on the shelf', async () => {
    const novel = addBook()
    await loginAndEnable()
    await remoteEdit(`novel:${novel.id}`, '在公司修改的标题')
    await sync.syncNow()
    expect(useNovelStore().getNovel(novel.id)?.title).toBe('在公司修改的标题')
    expect(sync.error).toBe('')
  })
  it('defers remote replacement while an editor is open', async () => {
    const novel = addBook()
    await loginAndEnable()
    window.location.hash = `#/workspace/${novel.id}/editor/chapter`
    await remoteEdit(`novel:${novel.id}`, '远端')
    await sync.syncNow()
    expect(sync.pendingDownloads).toBe(1)
    expect(useNovelStore().getNovel(novel.id)?.title).not.toBe('远端')
    window.location.hash = '#/settings'
    await sync.syncNow()
    expect(useNovelStore().getNovel(novel.id)?.title).toBe('远端')
  })
  it('does not report synced or advance lastSync while an acknowledged upload is deferred', async () => {
    const novel = addBook()
    await loginAndEnable()
    const lastSync = sync.state.lastSync
    const remoteVersion = memory.records.get('novel:' + novel.id).version
    memory.requests = []
    vi.setSystemTime(Date.now() + 60000)
    useNovelStore().getNovel(novel.id)!.title = '编辑器中的未上传修改'
    window.location.hash = `#/workspace/${novel.id}/editor/chapter`
    await sync.syncNow()
    expect(sync.phase).toBe('waiting')
    expect(sync.state.lastSync).toBe(lastSync)
    expect(memory.requests.some(item => item.path === 'sync/push')).toBe(false)
    expect(memory.records.get('novel:' + novel.id).version).toBe(remoteVersion)
    window.location.hash = '#/'
    await sync.syncNow()
    expect(memory.records.get('novel:' + novel.id).payload).toContain('编辑器中的未上传修改')
    expect(sync.error).toBe('')
  })
  it('preserves both versions of simultaneous edits without overwriting either', async () => {
    const novel = addBook()
    await loginAndEnable()
    useNovelStore().getNovel(novel.id)!.title = '家里'
    await remoteEdit(`novel:${novel.id}`, '公司')
    await sync.syncNow()
    expect(sync.pendingConflicts).toHaveLength(1)
    expect(sync.pendingConflicts[0].local).toContain('家里')
    expect(sync.pendingConflicts[0].remote).toContain('公司')
    expect(useNovelStore().getNovel(novel.id)?.title).toBe('家里')
    expect(memory.records.get(`novel:${novel.id}`).payload).toContain('公司')
  })
  it('detects an edit made while a download is in progress', async () => {
    const novel = addBook()
    await loginAndEnable()
    await remoteEdit(`novel:${novel.id}`, '公司')
    expect(sync.transferring).toBe(false)
    const observedTransfers: boolean[] = []
    memory.onPull = () => {
      observedTransfers.push(sync.transferring)
      useNovelStore().getNovel(novel.id)!.title = '下载时的新编辑'
    }
    await sync.syncNow()
    expect(observedTransfers).toEqual([true])
    expect(sync.transferring).toBe(false)
    expect(useNovelStore().getNovel(novel.id)?.title).toBe('下载时的新编辑')
    expect(sync.pendingConflicts[0].local).toContain('下载时的新编辑')
  })
  it('clears the document transfer indicator after an upload fails and after retry succeeds', async () => {
    const novel = addBook()
    await loginAndEnable()
    useNovelStore().getNovel(novel.id)!.title = '待同步的新稿'
    const observedTransfers: boolean[] = []
    memory.onPush = async () => {
      observedTransfers.push(sync.transferring)
      throw new Error('上传连接中断')
    }
    await sync.syncNow()
    expect(observedTransfers).toEqual([true])
    expect(sync.transferring).toBe(false)
    expect(sync.error).toContain('上传连接中断')

    memory.onPush = async () => { observedTransfers.push(sync.transferring) }
    await sync.syncNow()
    expect(observedTransfers).toEqual([true, true])
    expect(sync.transferring).toBe(false)
    expect(sync.error).toBe('')
    expect(memory.records.get(`novel:${novel.id}`).payload).toContain('待同步的新稿')
  })
  it('keeps a locally edited novel when another device deletes it', async () => {
    const novel = addBook()
    await loginAndEnable()
    useNovelStore().getNovel(novel.id)!.title = '离线新稿'
    await remoteEdit(`novel:${novel.id}`, null)
    await sync.syncNow()
    expect(useNovelStore().getNovel(novel.id)).toBeDefined()
    expect(sync.pendingConflicts[0].remote).toBeNull()
  })
  it('resolves a conflict but retains its alternate copy', async () => {
    const novel = addBook()
    await loginAndEnable()
    useNovelStore().getNovel(novel.id)!.title = '家里'
    await remoteEdit(`novel:${novel.id}`, '公司')
    await sync.syncNow()
    await sync.resolveConflict(sync.pendingConflicts[0].id, 'remote')
    expect(useNovelStore().getNovel(novel.id)?.title).toBe('公司')
    expect(sync.pendingConflicts).toHaveLength(0)
    expect(sync.conflicts[0].local).toContain('家里')
    expect(sync.conflicts[0].resolution).toBe('remote')
  })
  it('refreshes a stale conflict without recording an unapplied local choice', async () => {
    const novel = addBook()
    await loginAndEnable()
    useNovelStore().getNovel(novel.id)!.title = '家里'
    const key = `novel:${novel.id}`
    await remoteEdit(key, '公司')
    await sync.syncNow()
    const original = sync.pendingConflicts[0]

    await remoteEdit(key, '公司又改了')
    await expect(sync.resolveConflict(original.id, 'remote')).rejects.toThrow('已刷新冲突记录')

    expect(useNovelStore().getNovel(novel.id)?.title).toBe('家里')
    expect(sync.pendingConflicts).toHaveLength(1)
    expect(sync.pendingConflicts[0]).toMatchObject({ local: expect.stringContaining('家里'), remote: expect.stringContaining('公司又改了'), remoteVersion: 3 })
    expect(sync.conflicts.find(item => item.id === original.id)?.resolution).toBe('superseded')

    await sync.resolveConflict(sync.pendingConflicts[0].id, 'remote')
    expect(useNovelStore().getNovel(novel.id)?.title).toBe('公司又改了')
  })
  it('refuses to upload a bound local shelf to another account', async () => {
    addBook()
    await loginAndEnable()
    await sync.logout()
    memory.userId = 'different-account'
    await expect(sync.authenticate('login', 'different-account', 'password')).rejects.toThrow('已绑定账号')
    expect(sync.session).toBeNull()
  })
  it('keeps the previous baseline on local disk failure and retries safely', async () => {
    const novel = addBook()
    await loginAndEnable()
    useNovelStore().getNovel(novel.id)!.title = '新内容'
    const version = sync.state.bases[`novel:${novel.id}`].version
    memory.failSave = true
    await sync.syncNow()
    expect(sync.error).toContain('磁盘写入失败')
    expect(sync.state.bases[`novel:${novel.id}`].version).toBe(version)
    memory.failSave = false
    await sync.syncNow()
    expect(sync.pendingConflicts).toHaveLength(0)
    expect(sync.error).toBe('')
    expect(sync.state.bases[`novel:${novel.id}`].version).toBe(version + 1)
  })
  it('still works locally after logout and does not upload new edits', async () => {
    const novel = addBook()
    await loginAndEnable()
    await sync.logout()
    useNovelStore().getNovel(novel.id)!.title = '本地继续写'
    await sync.syncNow()
    expect(memory.records.get(`novel:${novel.id}`).payload).not.toContain('本地继续写')
    expect(useNovelStore().getNovel(novel.id)?.title).toBe('本地继续写')
  })
  it('serializes conflict resolution against automatic sync and account changes', async () => {
    const novel = addBook()
    await loginAndEnable()
    useNovelStore().getNovel(novel.id)!.title = '家里'
    await remoteEdit(`novel:${novel.id}`, '公司')
    await sync.syncNow()
    let resume!: () => void
    memory.onPull = () => new Promise<void>(resolve => { resume = resolve })
    const resolving = sync.resolveConflict(sync.pendingConflicts[0].id, 'remote')
    await Promise.resolve()
    expect(sync.busy).toBe(true)
    await sync.syncNow()
    await expect(sync.logout()).rejects.toThrow('等待')
    await expect(sync.setEnabled(false)).rejects.toThrow('等待')
    await expect(sync.authenticate('login', 'owner', 'password')).rejects.toThrow('等待')
    resume()
    await resolving
    expect(sync.busy).toBe(false)
    expect(sync.pendingConflicts).toHaveLength(0)
    expect(useNovelStore().getNovel(novel.id)?.title).toBe('公司')
  })
  it('requires login again on expired tokens without losing local data or binding', async () => {
    const novel = addBook()
    await loginAndEnable()
    memory.expired = true
    await sync.syncNow()
    expect(sync.session).toBeNull()
    expect(sync.error).toContain('登录已过期')
    expect(sync.state.binding?.userId).toBe('owner')
    expect(useNovelStore().getNovel(novel.id)).toBeDefined()
    expect(sessionStorage.getItem('mojian-v3-cloud-session')).toBeNull()
  })
  it('restores the bound server without a token and rejects changed destinations before sending credentials', async () => {
    sync.dispose()
    memory.state = { ...emptySyncState(), binding: { endpoint: LEGACY_SYNC_ENDPOINT, userId: 'owner', username: 'owner' } }
    setActivePinia(createPinia())
    sync = useCloudSyncStore()
    await sync.initialize()
    expect(sync.endpoint).toBe(LEGACY_SYNC_ENDPOINT)
    sync.endpoint = OFFICIAL_SYNC_DOMAIN
    await expect(sync.authenticate('login', 'owner', 'private-password')).rejects.toThrow('原服务器地址')
    await expect(sync.recover('owner', 'private-recovery', 'new-password')).rejects.toThrow('原服务器地址')
    expect(memory.requests).toHaveLength(0)
    sync.endpoint = LEGACY_SYNC_ENDPOINT
    await expect(sync.authenticate('register', 'new-account', 'private-password', 'invite')).rejects.toThrow('已绑定账号')
    expect(memory.requests).toHaveLength(0)
  })
})
