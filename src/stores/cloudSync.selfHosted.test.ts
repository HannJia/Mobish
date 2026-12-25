// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useCloudSyncStore } from './cloudSync'
import { defaultWritingStyle } from '@/data/styles'
import { createNovelDraft, defaultSettings } from './novel'
import { cloudRequest, confirmOfficialSyncTarget } from '@/services/cloudSyncApi'
import { DEFAULT_SYNC_ENDPOINT, emptySyncState, hashPayload, projectDocuments, type CloudRecord, type SyncConflict, type SyncState } from '@/services/cloudSyncModel'
import { persistCloudState } from '@/services/db/cloudSync'
import { retainProjectRestorePoint } from '@/services/database'
import type { ProjectBackup } from '@/services/projectBackup'
import { createTestProjectBackup } from '@/test/projectBackupFixture'

const memory = vi.hoisted(() => ({
  official: false, selfHosted: true, state: {} as SyncState, conflicts: [] as SyncConflict[],
  project: {} as ProjectBackup,
}))
vi.mock('@/services/features', () => ({
  get CLOUD_SYNC_AVAILABLE() { return memory.official },
  get SELF_HOSTED_SYNC_AVAILABLE() { return memory.selfHosted },
}))
vi.mock('@/services/cloudSyncApi', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/cloudSyncApi')>(),
  cloudRequest: vi.fn(), confirmOfficialSyncTarget: vi.fn(),
}))
vi.mock('@/services/db/cloudSync', () => ({
  readCloudState: async () => structuredClone(memory.state),
  readCloudConflicts: async () => structuredClone(memory.conflicts),
  persistCloudState: vi.fn(async (state: SyncState, conflicts: SyncConflict[] = []) => {
    memory.state = structuredClone(state)
    for (const item of conflicts) {
      memory.conflicts = memory.conflicts.filter(old => old.id !== item.id)
      memory.conflicts.push(structuredClone(item))
    }
  }),
}))
vi.mock('@/services/projectSnapshot', () => ({
  captureProjectSnapshot: async () => structuredClone(memory.project),
  flushProjectState: async () => {},
  adoptProjectSnapshot: (project: ProjectBackup) => { memory.project = project },
}))
vi.mock('@/services/database', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/database')>(),
  retainProjectRestorePoint: vi.fn(),
}))

const input: StorageSyncInput = { kind: 'webdav', url: 'https://dav.example:8443/books/', username: 'writer', password: '' }
const verified: StorageSyncConfig = { kind: 'webdav', targetId: 'target-1', verified: true, url: input.url, username: input.username }
const binding = { endpoint: verified.targetId, userId: 'self-hosted', username: 'dav.example:8443/books/' }
const novel = createNovelDraft({ workingTitle: '本机作品', genre: '', subGenre: '', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
  settings: defaultSettings(), writingStyle: defaultWritingStyle() }, '2026-12-14T08:00:00.000Z', 'book')
const key = 'novel:' + novel.id
const emptyManifest = { protocol: 1 as const, records: [], features: ['inspiration'] }
const unavailable = '这个版本还没有开放自带存储同步。'
const otherTarget = '这个书架已经绑定到另一个存储，请先解除绑定。'

const api = {
  cloudSessionRead: vi.fn<ElectronAPI['cloudSessionRead']>(),
  cloudSessionWrite: vi.fn<ElectronAPI['cloudSessionWrite']>(),
  storageSyncGetConfig: vi.fn<NonNullable<ElectronAPI['storageSyncGetConfig']>>(),
  storageSyncConfigure: vi.fn<ElectronAPI['storageSyncConfigure']>(),
  storageSyncClearConfig: vi.fn<ElectronAPI['storageSyncClearConfig']>(),
  storageSyncTest: vi.fn<ElectronAPI['storageSyncTest']>(),
  storageSyncManifest: vi.fn<ElectronAPI['storageSyncManifest']>(),
  storageSyncPull: vi.fn<ElectronAPI['storageSyncPull']>(),
  storageSyncPush: vi.fn<ElectronAPI['storageSyncPush']>(),
  storageSyncCancel: vi.fn<ElectronAPI['storageSyncCancel']>(),
}
let sync: ReturnType<typeof useCloudSyncStore>

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  window.location.hash = '#/'
  memory.official = false
  memory.selfHosted = true
  memory.state = emptySyncState()
  memory.conflicts = []
  memory.project = createTestProjectBackup([{ ...novel }], [])
  api.cloudSessionRead.mockResolvedValue(null)
  api.storageSyncGetConfig.mockResolvedValue(verified)
  api.storageSyncTest.mockResolvedValue(verified)
  api.storageSyncManifest.mockResolvedValue(emptyManifest)
  vi.stubGlobal('electronAPI', api)
  setActivePinia(createPinia())
  sync = useCloudSyncStore()
})
afterEach(() => {
  sync.dispose()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function remoteRecord(title: string, version: number): Promise<CloudRecord> {
  const payload = projectDocuments(createTestProjectBackup([{ ...novel, title }], [])).get(key)!
  return { key, payload, version, hash: await hashPayload(payload), bytes: payload.length, updatedAt: Date.now() }
}

describe('自带存储同步', () => {
  it.each(['开关关闭', '没有桌面 IPC'])('%s 时相关操作拒绝且不调用存储 IPC', async mode => {
    if (mode === '开关关闭') memory.selfHosted = false
    else vi.stubGlobal('electronAPI', { ...api, storageSyncGetConfig: undefined })
    memory.state.binding = binding
    await sync.initialize()

    await expect(sync.refreshStorageConfig()).rejects.toThrow(unavailable)
    await expect(sync.saveStorageConfig(input)).rejects.toThrow(unavailable)
    await expect(sync.testStorage()).rejects.toThrow(unavailable)
    await expect(sync.clearStorageConfig()).rejects.toThrow(unavailable)
    await expect(sync.enableSelfHosted()).rejects.toThrow(unavailable)
    await expect(sync.unbindSelfHosted()).rejects.toThrow(unavailable)
    await expect(sync.setEnabled(true)).rejects.toThrow(unavailable)
    await expect(sync.syncNow()).rejects.toThrow(unavailable)
    for (const [name, method] of Object.entries(api)) {
      if (name.startsWith('storageSync')) expect(method).not.toHaveBeenCalled()
    }
  })

  it('测试通过后绑定，确认上传后提交，拉取更新前先保存恢复点', async () => {
    api.storageSyncGetConfig.mockResolvedValueOnce({ ...verified, verified: false })
    await sync.initialize()
    await expect(sync.enableSelfHosted()).rejects.toThrow('存储连接未通过测试')
    await sync.testStorage()
    await sync.enableSelfHosted()

    expect(sync.session).toBeNull()
    expect(memory.state.binding).toEqual(binding)
    expect(memory.state.enabled).toBe(true)
    expect(api.storageSyncManifest).toHaveBeenCalledTimes(1)
    expect(api.storageSyncPush).not.toHaveBeenCalled()
    expect(sync.pendingUploads.map(item => item.key)).toEqual([key])
    expect(sync.statusText).toBe('1 项本机内容待确认上传')

    const local = await remoteRecord(novel.title, 1)
    api.storageSyncPush.mockResolvedValueOnce({ ok: true, record: local })
    await sync.approveUploads([key])
    expect(api.storageSyncPush).toHaveBeenCalledWith(expect.any(String), { key, baseVersion: 0, payload: local.payload }, verified.targetId)
    expect(sync.state.bases[key]).toEqual({ version: 1, hash: local.hash })
    expect(sync.statusText).toBe('已同步')

    const remote = await remoteRecord('存储里的更新', 2)
    api.storageSyncManifest.mockResolvedValue({ ...emptyManifest, records: [remote] })
    api.storageSyncPull.mockImplementationOnce(async () => {
      window.location.hash = '#/write'
      return { records: [remote] }
    })
    await sync.syncNow()
    expect(sync.statusText).toBe('1 项存储里的更新待合并')
    expect(retainProjectRestorePoint).not.toHaveBeenCalled()

    window.location.hash = '#/'
    api.storageSyncPull.mockResolvedValueOnce({ records: [remote] })
    vi.mocked(persistCloudState).mockClear()
    const before = JSON.stringify(memory.project)
    await sync.syncNow()
    expect(retainProjectRestorePoint).toHaveBeenCalledWith(before)
    expect(vi.mocked(retainProjectRestorePoint).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(persistCloudState).mock.invocationCallOrder[0])
    expect(memory.project.novels[0].title).toBe('存储里的更新')
    expect(api.cloudSessionRead).not.toHaveBeenCalled()
    expect(confirmOfficialSyncTarget).not.toHaveBeenCalled()
    expect(cloudRequest).not.toHaveBeenCalled()
  })

  it('首次上传的 409 拉取冲突，解决时再次拉取同一文档', async () => {
    const remote = await remoteRecord('另一台设备的作品', 1)
    api.storageSyncPush.mockResolvedValueOnce({ ok: false, status: 409 })
    api.storageSyncPull.mockResolvedValue({ records: [remote] })
    await sync.initialize()
    await sync.enableSelfHosted()
    await sync.approveUploads([key])
    expect(sync.pendingConflicts).toHaveLength(1)
    expect(sync.statusText).toBe('1 项版本冲突')
    expect(api.storageSyncPull).toHaveBeenCalledTimes(1)

    await sync.resolveConflict(sync.pendingConflicts[0].id, 'remote')
    expect(api.storageSyncPull).toHaveBeenCalledTimes(2)
    expect(api.storageSyncPull).toHaveBeenLastCalledWith(expect.any(String), [key], verified.targetId)
    expect(sync.conflicts[0].resolution).toBe('remote')
    expect(memory.project.novels[0].title).toBe('另一台设备的作品')
    expect(cloudRequest).not.toHaveBeenCalled()
  })

  it('已绑定官方账号时拒绝启用自带存储', async () => {
    memory.official = true
    memory.state.binding = { endpoint: DEFAULT_SYNC_ENDPOINT, userId: 'owner', username: 'owner' }
    await sync.initialize()
    await expect(sync.enableSelfHosted()).rejects.toThrow('这个书架已经绑定了云同步账号，不能同时同步到自己的存储。')
    expect(api.storageSyncManifest).not.toHaveBeenCalled()
  })

  it('仅在暂停后允许解绑，换目标时由主进程在写入前校验绑定', async () => {
    memory.official = true
    memory.state = { ...emptySyncState(), binding, enabled: true, bases: { [key]: { version: 1, hash: null } },
      approvedUploads: [key], pendingUploads: [{ key, title: novel.title, kind: 'novel' }], lastSync: novel.updatedAt,
      knowledgeMergeDeletions: { 'knowledge:old': { sourceHash: 'previous', requiredHashes: {} } } }
    memory.conflicts = [{ id: 'conflict', key, title: novel.title, local: null, remote: null,
      remoteHash: null, remoteVersion: 1, createdAt: novel.createdAt }]
    const replacement = { ...verified, targetId: 'target-2', verified: false }
    const replacementInput = { ...input, url: 'https://dav.example/other/' }
    api.storageSyncConfigure.mockImplementation(async (_input, expectedTargetId) => {
      if (expectedTargetId === binding.endpoint) throw new Error(otherTarget)
      return replacement
    })
    await sync.initialize()
    await expect(sync.authenticate('login', 'owner', 'fixture-password')).rejects.toThrow('这个书架正在同步到你自己的存储，请先解除绑定。')
    await expect(sync.saveStorageConfig(replacementInput)).rejects.toThrow('请先暂停同步再修改存储设置。')
    await expect(sync.unbindSelfHosted()).rejects.toThrow('请先暂停同步再解除绑定。')
    await expect(sync.clearStorageConfig()).rejects.toThrow('请先解除这个书架的自带存储绑定。')
    await sync.setEnabled(false)
    expect(sync.statusText).toBe('同步已暂停')
    await expect(sync.saveStorageConfig(replacementInput)).rejects.toThrow(otherTarget)
    expect(api.storageSyncConfigure).toHaveBeenLastCalledWith(replacementInput, binding.endpoint)
    expect(sync.storageConfig).toEqual(verified)

    api.storageSyncGetConfig.mockResolvedValueOnce({ ...replacement, verified: true })
    await sync.refreshStorageConfig()
    expect(sync.statusText).toBe('存储连接未通过测试')
    await expect(sync.setEnabled(true)).rejects.toThrow('存储连接未通过测试')
    await expect(sync.enableSelfHosted()).rejects.toThrow(otherTarget)

    api.storageSyncGetConfig.mockResolvedValueOnce(verified)
    await sync.refreshStorageConfig()
    await sync.setEnabled(true)
    expect(sync.session).toBeNull()
    expect(api.storageSyncManifest).toHaveBeenCalledTimes(1)
    await sync.setEnabled(false)
    await sync.unbindSelfHosted()
    expect(memory.state).toEqual({ ...emptySyncState(), knowledgeMergeDeletions: {} })
    expect(memory.conflicts[0].resolution).toBe('superseded')
    expect(sync.pendingConflicts).toHaveLength(0)
    expect(memory.project.novels[0].title).toBe(novel.title)
    await sync.clearStorageConfig()
    expect(api.storageSyncClearConfig).toHaveBeenCalledTimes(1)
    expect(sync.storageConfig).toBeNull()
    await expect(sync.saveStorageConfig(replacementInput)).resolves.toEqual(replacement)
    expect(api.storageSyncConfigure).toHaveBeenLastCalledWith(replacementInput)
    expect(cloudRequest).not.toHaveBeenCalled()
  })
})
