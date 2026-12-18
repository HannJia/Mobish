import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { saveNovelToDb } from '@/services/db/novels'
import { saveReconstructionWorkspace, loadReconstructionWorkspace } from '@/services/db/reconstruction'
import * as storyAggregate from '@/services/storyAggregate'
import { stubBrowserDatabase } from '@/test/browserDatabase'
import { buildV3DenseVisualFixture } from '@/test/v3DenseVisualFixture'

// #29：密集作品打开作品契约页时，拆开「读回工作区」「初始化事务」「其中的快照保存」各花多少时间。
afterAll(() => vi.unstubAllGlobals())
beforeAll(() => {
  stubBrowserDatabase()
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { electronAPI: undefined }) })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } })
  setActivePinia(createPinia())
})

const time = async <T>(run: () => Promise<T> | T) => { const start = performance.now(); const value = await run(); return { ms: performance.now() - start, value } }

describe('密集作品契约页初始化', () => {
  it('splits hydrate, the initialize transaction and its snapshot save', async () => {
    const fixture = buildV3DenseVisualFixture('contract-perf')
    await saveNovelToDb(fixture.novel)
    const snapshot = await loadReconstructionWorkspace(fixture.novel.id)
    await saveReconstructionWorkspace(fixture.novel.id, { ...snapshot, candidates: fixture.candidates, canonMutations: fixture.records })
    const novels = useNovelStore()
    await novels.initStore()
    const workspace = useReconstructionWorkspaceStore()
    let saveMs = 0
    let reads = 0
    const originalSave = storyAggregate.saveStoryAggregate
    const originalRead = storyAggregate.readStoryAggregate
    vi.spyOn(storyAggregate, 'saveStoryAggregate').mockImplementation(async (...args) => { const r = await time(() => originalSave(...args)); saveMs += r.ms; return r.value })
    vi.spyOn(storyAggregate, 'readStoryAggregate').mockImplementation(async (...args) => { reads++; return originalRead(...args) })

    const rows: Array<[string, number]> = []
    rows.push(['hydrate', (await time(() => workspace.hydrateFromPersistence(fixture.novel.id))).ms])
    const baseline = workspace.captureCreationEditBaseline(fixture.novel.id)
    const first = await time(() => workspace.commitCreationEdit(fixture.novel.id, { action: 'initialize' }, baseline))
    rows.push(['initialize (first open)', first.ms], ['  of which snapshot save', saveMs])
    saveMs = 0
    const again = await time(() => workspace.commitCreationEdit(fixture.novel.id, { action: 'initialize' }, workspace.captureCreationEditBaseline(fixture.novel.id)))
    rows.push(['initialize (reopen)', again.ms], ['  of which snapshot save', saveMs])
    const reopenHydrate = await time(() => workspace.hydrateFromPersistence(fixture.novel.id))
    rows.push(['hydrate (reopen)', reopenHydrate.ms])
    console.log(`[contract-init] chapters=${fixture.novel.chapters.length} candidates=${fixture.candidates.length} reads=${reads}\n`
      + rows.map(([label, ms]) => `  ${label.padEnd(28)} ${ms.toFixed(0)} ms`).join('\n'))
    expect(workspace.getCreationDraft(fixture.novel.id)).toBeTruthy()
    // 第一次打开只新建一份没确认的草稿，审校依据不变，不用把全书算两遍（以前约 2.5 秒）。
    expect(first.ms).toBeLessThan(1000)
  }, 120_000)
})
