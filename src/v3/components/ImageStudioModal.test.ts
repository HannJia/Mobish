// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ImageStudioModal from './ImageStudioModal.vue'

const mocks = vi.hoisted(() => ({
  imageModel: null as { id: string; name: string; modelName: string; kind: 'image' } | null,
  draftPrompt: vi.fn(async () => '秋夜孤舟，远山如黛，无文字无水印'),
  push: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}))

vi.mock('@/stores/config', () => ({ useConfigStore: () => ({ getModelForTask: (task: string) => task === 'image' ? mocks.imageModel : null }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('@/v3/feedback', () => ({ useMessage: () => ({ warning: mocks.warning, error: mocks.error, success: mocks.success }) }))
vi.mock('@/services/imageGenerationFlow', () => ({
  draftImagePromptWithAi: mocks.draftPrompt,
  runBookImageGeneration: vi.fn(),
  confirmCoverImage: vi.fn(),
  confirmCharacterImage: vi.fn(),
  confirmSceneImage: vi.fn(),
  confirmCustomImage: vi.fn(),
}))

const stubs = {
  V3Modal: { template: '<div><slot /><slot name="footer" /></div>', props: ['show', 'title', 'description', 'size'] },
  V3Field: { template: '<div><slot /></div>' },
  V3Input: {
    props: ['value', 'disabled'],
    emits: ['update:value'],
    template: '<textarea :value="value" :disabled="disabled" @input="$emit(\'update:value\', $event.target.value)" />',
  },
  V3Select: true,
}

describe('ImageStudioModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.imageModel = null
  })

  it('未分配图像模型时引导前往设置', () => {
    const wrapper = mount(ImageStudioModal, {
      props: { show: true, novelId: 'novel', targetKind: 'cover' },
      global: { stubs },
    })
    expect(wrapper.text()).toContain('尚未分配图像模型')
    expect(wrapper.text()).toContain('前往设置分配图像模型')
  })

  it('提示词为空时仍可直接点击「AI 整理画面描述」自动起稿', async () => {
    mocks.imageModel = { id: 'img-1', name: '绘墨', modelName: 'gpt-image-1', kind: 'image' }
    const wrapper = mount(ImageStudioModal, {
      props: { show: true, novelId: 'novel', targetKind: 'cover', draftContext: { targetKind: 'cover', novel: { title: '孤舟行' } } },
      global: { stubs },
    })
    const organizeBtn = wrapper.findAll('button').find(btn => btn.text().includes('AI 整理画面描述'))
    expect(organizeBtn).toBeTruthy()
    expect(organizeBtn?.attributes('disabled')).toBeUndefined()
    await organizeBtn!.trigger('click')
    await Promise.resolve()
    expect(mocks.draftPrompt).toHaveBeenCalledTimes(1)
  })
})
