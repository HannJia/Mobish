// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useConfigStore } from '@/stores/config'
import EmbeddingSetupGuide from './EmbeddingSetupGuide.vue'

const message = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() }))
const testEmbeddingConnection = vi.hoisted(() => vi.fn())
vi.mock('@/v3/feedback', async original => ({ ...await original<object>(), useMessage: () => message }))
vi.mock('@/services/embeddings', async original => ({ ...await original<object>(), testEmbeddingConnection }))

describe('向量模型三步引导', () => {
  beforeEach(() => { vi.clearAllMocks(); setActivePinia(createPinia()) })

  it('links to sign-up and the key page, and adds nothing when the key fails', async () => {
    const wrapper = mount(EmbeddingSetupGuide)
    const links = wrapper.findAll('a').map(link => link.attributes('href'))
    expect(links).toEqual(['https://cloud.siliconflow.cn/i/KSMskNN6', 'https://cloud.siliconflow.cn/account/ak'])
    expect(wrapper.text()).toContain('这是作者的邀请链接')
    const button = wrapper.findAll('button').find(item => item.text() === '测试并添加')!
    expect(button.attributes('disabled')).toBeDefined()
    testEmbeddingConnection.mockRejectedValueOnce(new Error('API 密钥无效（401）'))
    await wrapper.get('input').setValue('  sk-wrong  ')
    await button.trigger('click')
    await flushPromises()
    expect(testEmbeddingConnection).toHaveBeenCalledWith({ enabled: true, batchSize: 1, baseUrl: 'https://api.siliconflow.cn/v1', apiKey: 'sk-wrong', modelName: 'BAAI/bge-m3' })
    expect(wrapper.get('[role="alert"]').text()).toContain('没有添加任何配置')
    expect(useConfigStore().models.filter(model => model.kind === 'embedding')).toHaveLength(0)
  })

  it('adds bge-m3, assigns it to semantic retrieval and turns retrieval on after the test passes', async () => {
    const config = useConfigStore()
    testEmbeddingConnection.mockResolvedValueOnce({ dimensions: 1024, latency: 320 })
    const wrapper = mount(EmbeddingSetupGuide)
    await wrapper.get('input').setValue('sk-good')
    await wrapper.findAll('button').find(item => item.text() === '测试并添加')!.trigger('click')
    await flushPromises()
    const model = config.getModelForTask('embedding')!
    expect(model).toMatchObject({ kind: 'embedding', name: '硅基流动 bge-m3', baseUrl: 'https://api.siliconflow.cn/v1', apiKey: 'sk-good', modelName: 'BAAI/bge-m3' })
    expect(config.embedding).toMatchObject({ enabled: true, apiKey: 'sk-good', modelName: 'BAAI/bge-m3' })
    expect(message.success).toHaveBeenCalledWith('已添加 bge-m3 并开启语义检索（1024 维，320 ms）')
    expect((wrapper.get('input').element as HTMLInputElement).value).toBe('')
  })
})
