// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = {
  image: { id: 'image-1', name: 'Image model', modelName: 'image-model', kind: 'image', apiKey: 'key', baseUrl: 'https://example.test/v1' },
  writing: null as any,
}
const mocks = vi.hoisted(() => ({
  saved: vi.fn(async (_id: string, _bytes: Uint8Array) => ({ assetId: 'asset-1', sha256: 'hash', mime: 'image/png' as const, byteLength: 8, createdAt: new Date().toISOString() })),
  setCoverAsset: vi.fn(),
  saveNovelNow: vi.fn(async () => {}),
  updateCharacter: vi.fn(async () => {}),
  getNovel: vi.fn((): any => ({ id: 'novel', coverAssetId: 'asset-cover' })),
  readImageManifest: vi.fn(async () => ({
    novelId: 'novel',
    assets: [],
    placements: [{ targetKind: 'cover' as const, targetId: 'novel', assetId: 'asset-cover', createdAt: '', updatedAt: '' }],
    generations: [],
    updatedAt: '',
  })),
  deleteImageAsset: vi.fn(async () => {}),
}))

vi.mock('@/stores/config', () => ({ useConfigStore: () => ({ getModelForTask: (task: string) => task === 'image' ? state.image : state.writing }) }))
vi.mock('@/stores/novel', () => ({
  useNovelStore: () => ({
    setCoverAsset: mocks.setCoverAsset,
    saveNovelNow: mocks.saveNovelNow,
    updateCharacter: mocks.updateCharacter,
    getNovel: mocks.getNovel,
  }),
}))
vi.mock('./ai', () => ({ callAI: vi.fn() }))
vi.mock('./aiImage', () => ({ generateImages: vi.fn(), editImages: vi.fn() }))
vi.mock('./imageAssetStore', () => ({
  normalizeImageBytes: vi.fn(async (bytes: Uint8Array) => ({ bytes, mime: 'image/png' as const })),
  saveImageAsset: mocks.saved,
  writeImageGeneration: vi.fn(),
  bindImagePlacement: vi.fn(),
  unbindImagePlacement: vi.fn(),
  readImageManifest: mocks.readImageManifest,
  getImageBlob: vi.fn(),
  deleteImageAsset: mocks.deleteImageAsset,
}))

import { callAI } from './ai'
import { generateImages } from './aiImage'
import { buildFallbackImagePrompt, confirmCoverImage, deleteBookImageAsset, draftImagePromptWithAi, runBookImageGeneration } from './imageGenerationFlow'

describe('image generation flow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.image = { ...state.image }
    state.writing = null
  })

  it('无写作模型时生成可编辑的保底画面描述', () => {
    const prompt = buildFallbackImagePrompt({ targetKind: 'scene', novel: { title: '孤舟行', synopsis: '秋夜渡江' }, selectedText: '渡口灯火微明' })
    expect(prompt).toContain('孤舟行')
    expect(prompt).toContain('渡口灯火微明')
    expect(prompt).toContain('不要生成任何文字')
  })

  it('道具图片提示词包含名称、简述并强调无文字独立设定图', () => {
    const prompt = buildFallbackImagePrompt({ targetKind: 'item', itemName: '青锋', itemDescription: '旧城铁匠打造的短剑' })
    expect(prompt).toContain('青锋')
    expect(prompt).toContain('旧城铁匠打造的短剑')
    expect(prompt).toContain('独立物品设定图')
    expect(prompt).toContain('不要生成任何文字')
  })

  it('AI 整理画面描述时不会序列化整书章节正文', async () => {
    state.writing = { id: 'w-1', name: 'Writing', modelName: 'w-model', kind: 'text', apiKey: 'k', baseUrl: 'https://example.test/v1' }
    vi.mocked(callAI).mockResolvedValue({ content: '青衣客立于雨巷尽头，油纸伞半遮面容。' } as any)
    const prompt = await draftImagePromptWithAi({
      targetKind: 'cover',
      novel: {
        title: '雨巷刀客',
        synopsis: '长安夜雨',
        chapters: [{ id: 'ch-1', title: '第一章', content: 'SECRET_FULL_CHAPTER_BODY_SHOULD_NOT_SERIALIZE' } as any],
      },
    })
    expect(prompt).toContain('青衣客立于雨巷尽头')
    const sent = JSON.stringify(vi.mocked(callAI).mock.calls[0]?.[0])
    expect(sent).not.toContain('SECRET_FULL_CHAPTER_BODY_SHOULD_NOT_SERIALIZE')
  })

  it('生成候选并保存记录与目标信息', async () => {
    vi.mocked(generateImages).mockResolvedValue({ images: [{ bytes: new Uint8Array([1, 2]), mime: 'image/png' }] })
    const result = await runBookImageGeneration({ novelId: 'novel', targetKind: 'cover', targetId: 'novel', prompt: 'scene', count: 1 })
    expect(result.record.status).toBe('completed')
    expect(mocks.saved).toHaveBeenCalledTimes(1)
  })

  it('确认封面会立即触发作品持久化保存', async () => {
    await confirmCoverImage('novel', 'asset-1', 'rec-1')
    expect(mocks.setCoverAsset).toHaveBeenCalledWith('novel', 'asset-1')
    expect(mocks.saveNovelNow).toHaveBeenCalledWith('novel')
  })

  it('删除当前已绑定的封面图会同步清理作品封面引用', async () => {
    await deleteBookImageAsset('novel', 'asset-cover')
    expect(mocks.setCoverAsset).toHaveBeenCalledWith('novel', undefined)
    expect(mocks.saveNovelNow).toHaveBeenCalledWith('novel')
    expect(mocks.deleteImageAsset).toHaveBeenCalledWith('novel', 'asset-cover')
  })
})
