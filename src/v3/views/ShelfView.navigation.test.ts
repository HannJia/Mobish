// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import ShelfView from './ShelfView.vue'

const imageMocks = vi.hoisted(() => ({ readImageManifest: vi.fn(), getImageBlob: vi.fn() }))
vi.mock('@/services/imageAssetStore', () => imageMocks)

describe('书架继续写作导航', () => {
  let pinia: ReturnType<typeof createPinia>
  let router: ReturnType<typeof createRouter>
  let wrapper: ReturnType<typeof mount>

  beforeEach(async () => {
    pinia = createPinia()
    setActivePinia(pinia)
    vi.spyOn(useReconstructionWorkspaceStore(), 'hydrateFromPersistence').mockResolvedValue({
      candidates: [], reviewFindings: [], canonMutations: [], chapterReviews: [], aiRuns: [],
    })

    const novels = useNovelStore()
    const novel = novels.addNovel({
      workingTitle: '书架导航合成作品',
      genre: 'fantasy',
      subGenre: 'xuanhuan',
      tags: [],
      targetWordCountMin: 1,
      targetWordCountMax: 2,
      writingStyle: novels.defaultWritingStyle(),
      settings: novels.defaultSettings(),
    })
    const chapter = novels.addChapter(novel.id, { title: '渡口', content: '雨停后，沈砚收起账册。' })!
    novels.setStatus(novel.id, 'writing')
    chapter.updatedAt = '2026-11-13T00:00:00.000Z'
    novel.updatedAt = chapter.updatedAt
    imageMocks.readImageManifest.mockResolvedValue({ assets: [] })
    imageMocks.getImageBlob.mockResolvedValue(new Uint8Array([1, 2, 3]))
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:ai-cover'), revokeObjectURL: vi.fn() })

    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: ShelfView },
        { path: '/write/:novelId/:chapterId?', component: { template: '<p data-test="writing-destination">写作台</p>' } },
        { path: '/generate/:novelId', component: { template: '<p data-test="generate-destination">contract</p>' } },
      ],
    })
    await router.push('/')
    await router.isReady()
    wrapper = mount(RouterView, {
      global: {
        plugins: [pinia, router],
        stubs: { Teleport: true, V3Icon: true, WritingHeatmap: true },
      },
    })
    await flushPromises()
  })

  afterEach(() => {
    wrapper?.unmount()
    disposePinia(pinia)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('opens the most recently updated chapter from the shelf action', async () => {
    const button = wrapper.get('.hero-acts button.pri.lg')
    expect(button.text()).toContain('回到第1章')

    await button.trigger('click')
    await flushPromises()

    const novel = useNovelStore().activeNovels[0]
    const chapter = novel.chapters[0]
    expect(router.currentRoute.value.fullPath).toBe(`/write/${novel.id}/${chapter.id}`)
    expect(wrapper.get('[data-test="writing-destination"]').text()).toBe('写作台')
  })

  it('shows continue-thinking copy and opens the contract for a work without chapters', async () => {
    const novel = useNovelStore().activeNovels[0]
    novel.chapters.splice(0)
    novel.status = 'writing'
    await flushPromises()

    const button = wrapper.get('.hero-acts button.pri.lg')
    expect(button.text()).toContain('继续构思')
    await button.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(`/generate/${novel.id}`)
  })

  it('uses the AI cover asset in the continue-writing card', async () => {
    const novel = useNovelStore().activeNovels[0]
    novel.coverAssetId = 'ai-cover'
    imageMocks.readImageManifest.mockResolvedValue({ assets: [{ assetId: 'ai-cover', sha256: 'sha', mime: 'image/png' }] })
    await flushPromises()

    expect(wrapper.get('.hero-cover').attributes('style')).toContain('blob:ai-cover')
  })

  it('closes the move-to-trash confirmation at once while the save is still running (#69)', async () => {
    const novels = useNovelStore()
    const deleteNovel = vi.spyOn(novels, 'deleteNovel').mockReturnValue(new Promise<void>(() => {}))
    await wrapper.get('.book .more').trigger('click')
    await wrapper.findAll('.menu button').find(button => button.text() === '移入回收站')!.trigger('click')
    const confirm = wrapper.get('[role="alertdialog"]')
    await confirm.findAll('button').find(button => button.text() === '移入回收站')!.trigger('click')

    expect(deleteNovel).toHaveBeenCalledWith(novels.activeNovels[0].id)
    expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false)
  })
})
