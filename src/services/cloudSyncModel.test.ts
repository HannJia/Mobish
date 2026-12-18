import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useNovelStore } from '@/stores/novel'
import { createTestProjectBackup as createProjectBackup, plannedProjectWorkspace } from '@/test/projectBackupFixture'
import { canonicalJson, decideSync, hashPayload, mergeCloudDocuments, normalizeSyncEndpoint, parseCloudDocument, projectDocuments,
  DEFAULT_SYNC_ENDPOINT, OFFICIAL_SYNC_DOMAIN, LEGACY_SYNC_ENDPOINT, isOfficialSyncEndpoint, syncIdentity } from './cloudSyncModel'
import { parseInspirationSession } from './inspirationSessions'
import { contractCards, parseContractExploration, toggleContractCard } from './storyContract'
import { characterStateFixture } from '@/test/characterStateFixture'
import { recordDataPanelReference } from './dataPanelReference'
import { captureChapterDeletionBaseline, captureChapterRestoreBaseline, deleteChaptersWithImpact, restoreArchivedChapterWithImpact } from './chapterDeletionTransactions'

function book() {
  const store = useNovelStore()
  return store.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
    settings: store.defaultSettings(), writingStyle: store.defaultWritingStyle() })
}
beforeEach(() => setActivePinia(createPinia()))

describe('云同步文档与冲突判断', () => {
  it('keeps the original referent when another client restores a synced deletion', () => {
    const { novel } = characterStateFixture()
    const target = novel.chapters[1].id
    novel.characters[0].firstAppearChapter = 1
    novel.characters[1].firstAppearChapter = 2
    const source = createProjectBackup([novel], [])
    const aggregate = { novel: source.novels[0], workspace: source.reconstructionWorkspaces[0] }
    deleteChaptersWithImpact(aggregate, target, captureChapterDeletionBaseline(aggregate.novel, target), novel.updatedAt, () => 'delete')
    const merged = mergeCloudDocuments(createProjectBackup([], []), projectDocuments(source))
    const remote = { novel: merged.novels[0], workspace: merged.reconstructionWorkspaces[0] }
    expect(remote.novel.characters.map(row => row.firstAppearChapter)).toEqual([1, 1])
    restoreArchivedChapterWithImpact(remote, target, captureChapterRestoreBaseline(remote.novel, target), novel.updatedAt, () => 'restore')
    expect(remote.novel.characters.map(row => row.firstAppearChapter)).toEqual([1, 2])
  })

  it('preserves panel bindings and their revisions when serializing and merging cloud projects', () => {
    const { novel } = characterStateFixture()
    const { createdAt } = novel
    const panel = { id: 'bound-panel', category: '角色' as const, name: '修炼册', characterId: novel.characters[0].id,
      fields: [], relatedKeywords: [], createdAt, updatedAt: createdAt }
    recordDataPanelReference(panel, undefined, { kind: 'author' }, createdAt, 'bound-panel-revision')
    novel.dataPanels = [panel]
    const key = 'novel:' + novel.id
    const payload = projectDocuments(createProjectBackup([novel], [])).get(key)!
    const decoded = parseCloudDocument(key, payload)
    expect(decoded).toMatchObject({ novel: { dataPanels: [panel] } })
    const merged = mergeCloudDocuments(createProjectBackup([], []), new Map([[key, payload]]))
    expect(merged.novels[0].dataPanels).toEqual([panel])
  })
  it('keeps the 1.1.0 confirmation and suggestion collections readable while round-tripping ninth-card data', () => {
    const novel = book()
    const workspace = plannedProjectWorkspace(novel)
    const draft = workspace.creationDraft!
    const now = '2026-11-26T00:00:00.000Z'
    const contract = contractCards.reduce((value, card) => toggleContractCard(value, card.id, now), {
      ...draft.contract, cardConfirmations: undefined,
    } as typeof draft.contract)
    draft.contract = contract
    draft.lastSurface = 'outline'
    const { reply, suggestions } = parseContractExploration(JSON.stringify({ reply: '可选方向', suggestions: [
      { cardId: 'romance', values: { romanceDirection: '慢热' } },
      { cardId: 'romance', values: { romanceDirection: '无感情线' } },
      { cardId: 'ending', values: { endingDirection: '归乡' } },
    ] }), contract)
    draft.editorDrafts = [{ id: 'editor', baseline: 'baseline', surface: 'contract', contract, manualOutline: '', outlineText: '',
      updatedAt: now, exploration: { input: '', messages: [{ id: 'assistant', role: 'assistant', content: reply, reply, suggestions, status: 'completed' }] } }]
    const key = 'novel:' + novel.id
    const payload = projectDocuments(createProjectBackup([novel], [], [], [], [workspace])).get(key)!
    const wireWorkspace = JSON.parse(payload).reconstructionWorkspace
    const wire = wireWorkspace.creationDraft
    expect(wire.contract.cardConfirmations).toHaveLength(8)
    expect(wire.contract.cardConfirmations.map((item: { cardId: string }) => item.cardId)).not.toContain('ending')
    expect(wire.contract).not.toHaveProperty('cardHistory')
    expect(wire).not.toHaveProperty('lastSurface')
    expect(wire.editorDrafts[0].exploration.messages[0].suggestions.map((item: { cardId: string }) => item.cardId)).toEqual(['romance'])
    const restored = parseCloudDocument(key, payload)
    expect(restored).toMatchObject({ reconstructionWorkspace: { creationDraft: { lastSurface: 'outline',
      contract: { cardHistory: contract.cardHistory, cardConfirmations: expect.arrayContaining(contract.cardConfirmations!) },
      editorDrafts: [{ exploration: { messages: [{ reply, suggestions }] } }] } } })
  })
  it('keeps cloud hashes stable when reopened storage materializes default false flags', async () => {
    const novel = book()
    delete novel.chapterPlanConfirmed
    delete novel.chatWebSearchEnabled
    const project = createProjectBackup([novel], [])
    const key = 'novel:' + novel.id
    const original = projectDocuments(project).get(key)!
    const reopened = JSON.parse(JSON.stringify(project)) as typeof project
    reopened.novels[0].chapterPlanConfirmed = false
    reopened.novels[0].chatWebSearchEnabled = false
    expect(projectDocuments(reopened).get(key)).toBe(original)
    const hash = await hashPayload(original)
    expect(decideSync(await hashPayload(projectDocuments(reopened).get(key)!), { version: 3, hash }, { version: 3, hash })).toBe('same')
    reopened.novels[0].chapterPlanConfirmed = true
    reopened.novels[0].chatWebSearchEnabled = true
    const enabled = parseCloudDocument(key, projectDocuments(reopened).get(key)!)
    expect(enabled).toMatchObject({ novel: { chapterPlanConfirmed: true, chatWebSearchEnabled: true } })
    expect(novel.chapterPlanConfirmed).toBeUndefined()
    expect(novel.chatWebSearchEnabled).toBeUndefined()
  })
  it('round trips complete V3 planning and run checkpoints, preserves other workspaces and deletes them with their novel', () => {
    const a = book(), b = book()
    const workspaces = [plannedProjectWorkspace(a), plannedProjectWorkspace(b)]
    const project = createProjectBackup([a, b], [], [], [], workspaces)
    const doc = JSON.parse(projectDocuments(project).get('novel:' + a.id)!)
    expect(doc.reconstructionWorkspace).toEqual(workspaces[0])
    doc.reconstructionWorkspace.creationDraft.contract.title = '另一台电脑修改的契约'
    const merged = mergeCloudDocuments(project, new Map([['novel:' + a.id, canonicalJson(doc)]]))
    expect(merged.reconstructionWorkspaces.find(item => item.novelId === a.id)?.creationDraft?.contract.title).toBe('另一台电脑修改的契约')
    expect(merged.reconstructionWorkspaces.find(item => item.novelId === b.id)).toEqual(workspaces[1])
    expect(mergeCloudDocuments(merged, new Map([['novel:' + a.id, null]])).reconstructionWorkspaces).toEqual([workspaces[1]])
    expect(project.reconstructionWorkspaces[0].creationDraft?.contract.title).toBe('作者确认的作品契约')
  })

  it('rejects retired cloud formats and V3 workspace ownership mismatches', () => {
    const a = book(), b = book()
    const legacy = { kind: 'novel', novel: a, chapterRevisions: [] }
    expect(() => parseCloudDocument('novel:' + a.id, canonicalJson(legacy))).toThrow('不支持的旧版本')
    expect(() => parseCloudDocument('novel:' + a.id, canonicalJson({ ...legacy, schemaVersion: 2, reconstructionWorkspace: plannedProjectWorkspace(a) }))).toThrow('不支持的旧版本')
    const mismatched = { ...legacy, schemaVersion: 3, reconstructionWorkspace: plannedProjectWorkspace(b) }
    expect(() => parseCloudDocument('novel:' + a.id, canonicalJson(mismatched))).toThrow()
    const project = createProjectBackup([a], [])
    delete (project as Partial<typeof project>).reconstructionWorkspaces
    expect(() => projectDocuments(project)).toThrow()
  })

  it('merges conversations by session ID without implicitly deleting older sessions', () => {
    const sessions = Array.from({ length: 5 }, (_, index) => parseInspirationSession({ id: `idea-${index}`, title: `${index}`,
      updatedAt: `2026-09-1${index + 1}T00:00:00Z`, messages: [], draft: 'draft' }))
    const project = createProjectBackup([], [], [], sessions)
    const incoming = parseInspirationSession({ id: 'newest', title: '新会话', updatedAt: '2026-09-18T00:00:00Z', messages: [], draft: '继续聊' })
    const merged = mergeCloudDocuments(project, new Map([['inspiration:newest', canonicalJson({ kind: 'inspiration', schemaVersion: 3, inspiration: incoming })]]))
    expect(merged.inspirationSessions).toHaveLength(6)
    expect(merged.inspirationSessions![0].id).toBe('newest')
    expect(merged.inspirationSessions!.some(item => item.id === 'idea-0')).toBe(true)
    expect(project.inspirationSessions).toHaveLength(5)
    expect(() => parseCloudDocument('inspiration:newest', canonicalJson({ kind: 'inspiration', schemaVersion: 3, inspiration: { ...incoming, messages: 'invalid' } }))).toThrow()
  })
  it('requires HTTPS and an origin without embedded credentials', () => {
    expect(normalizeSyncEndpoint('https://154.94.227.164/')).toBe('https://154.94.227.164')
    for (const value of ['', '不是地址', 'http://example.org', 'https://user:pass@example.org', 'https://example.org/path', 'https://example.org/?key=secret']) {
      expect(() => normalizeSyncEndpoint(value)).toThrow()
    }
  })
  it('defaults to the official domain and uses the legacy IP as the shared official identity', () => {
    expect(OFFICIAL_SYNC_DOMAIN).toBe('https://api.mobish.cn')
    expect(LEGACY_SYNC_ENDPOINT).toBe('https://154.94.227.164')
    expect(DEFAULT_SYNC_ENDPOINT).toBe(OFFICIAL_SYNC_DOMAIN)
    for (const endpoint of [`${OFFICIAL_SYNC_DOMAIN}/`, `${LEGACY_SYNC_ENDPOINT}:443`]) {
      expect(isOfficialSyncEndpoint(endpoint)).toBe(true)
      expect(syncIdentity(endpoint)).toBe(LEGACY_SYNC_ENDPOINT)
    }
    expect(isOfficialSyncEndpoint('https://custom.example.test/')).toBe(false)
    expect(syncIdentity('https://custom.example.test/')).toBe('https://custom.example.test')
  })
  it('has stable serialization and hashes', async () => {
    expect(canonicalJson({ z: [2, 1], a: { y: 2, x: 1 } })).toBe(canonicalJson({ a: { x: 1, y: 2 }, z: [2, 1] }))
    expect(await hashPayload('hello')).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')
    expect(await hashPayload(null)).toBeNull()
  })
  it.each([
    ['a', undefined, undefined, 'push'],
    [null, { version: 1, hash: 'a' }, undefined, 'pull'],
    ['a', { version: 1, hash: 'a' }, undefined, 'same'],
    ['a', { version: 1, hash: 'b' }, undefined, 'conflict'],
    ['b', { version: 1, hash: 'a' }, { version: 1, hash: 'a' }, 'push'],
    ['a', { version: 2, hash: 'b' }, { version: 1, hash: 'a' }, 'pull'],
    ['b', { version: 2, hash: 'c' }, { version: 1, hash: 'a' }, 'conflict'],
    [null, { version: 2, hash: 'b' }, { version: 1, hash: 'a' }, 'conflict'],
    ['b', { version: 2, hash: null }, { version: 1, hash: 'a' }, 'conflict'],
    [null, { version: 1, hash: 'a' }, { version: 1, hash: 'a' }, 'push'],
    ['a', { version: 2, hash: null }, { version: 1, hash: 'a' }, 'pull'],
  ] as const)('decides %s %j %j as %s', (local, remote, base, expected) => {
    expect(decideSync(local, remote, base)).toBe(expected)
  })
  it('refuses server rollback or a vanished previously acknowledged document', () => {
    expect(() => decideSync('a', { version: 1, hash: 'a' }, { version: 2, hash: 'a' })).toThrow('云端版本低于')
    expect(() => decideSync('a', undefined, { version: 1, hash: 'a' })).toThrow()
  })
  it('exports only project data and preserves planning and knowledge summaries', () => {
    const novel = book()
    const library = { id: 'kb', name: '历史', description: '', createdAt: novel.createdAt, entries: [], summary: '时间线', summaryLevel: 'detailed' as const }
    novel.knowledgeBaseIds = ['kb']
    const docs = projectDocuments(createProjectBackup([novel], [library]))
    expect(docs.size).toBe(2)
    expect(parseCloudDocument(`novel:${novel.id}`, docs.get(`novel:${novel.id}`)!)).toMatchObject({ kind: 'novel', novel: { settings: novel.settings } })
    expect(parseCloudDocument('knowledge:kb', docs.get('knowledge:kb')!)).toMatchObject({ knowledge: { summary: '时间线' } })
    expect([...docs.keys()].some(key => /config|apiKey|embedding/.test(key))).toBe(false)
  })
  it('rejects corrupt or mismatched remote documents', () => {
    const novel = book()
    const docs = projectDocuments(createProjectBackup([novel], []))
    expect(() => parseCloudDocument('novel:wrong', docs.get(`novel:${novel.id}`)!)).toThrow()
    expect(() => parseCloudDocument(`novel:${novel.id}`, JSON.stringify({ kind: 'novel', novel: { id: novel.id }, chapterRevisions: [] }))).toThrow()
  })
  it('merges a remote book without changing unrelated books and preserves deletion semantics', () => {
    const a = book()
    const b = book()
    const project = createProjectBackup([a, b], [])
    const doc = JSON.parse(projectDocuments(project).get(`novel:${a.id}`)!)
    doc.novel.title = '云端标题'
    const merged = mergeCloudDocuments(project, new Map([[`novel:${a.id}`, canonicalJson(doc)]]))
    expect(merged.novels.find(item => item.id === a.id)?.title).toBe('云端标题')
    expect(merged.novels.find(item => item.id === b.id)).toEqual(project.novels[1])
    expect(project.novels[0].title).not.toBe('云端标题')
    expect(mergeCloudDocuments(project, new Map([[`novel:${a.id}`, null]])).novels).toEqual([project.novels[1]])
  })
})
