// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import BookImageGallery from './BookImageGallery.vue'

vi.mock('@/services/imageAssetStore', () => ({
  readImageManifest: vi.fn(async () => ({ novelId: 'novel', assets: [], placements: [], generations: [], updatedAt: '' })),
  getImageBlob: vi.fn(),
}))
vi.mock('@/services/imageGenerationFlow', () => ({
  deleteBookImageAsset: vi.fn(),
}))

describe('BookImageGallery', () => {
  it('空图库时展示空状态与生成记录标题', async () => {
    const wrapper = mount(BookImageGallery, {
      props: { novelId: 'novel' },
      global: { stubs: { V3Modal: { template: '<div><slot /><slot name="footer" /></div>' } } },
    })
    await Promise.resolve()
    expect(wrapper.text()).toContain('还没有保存的图片')
    expect(wrapper.text()).toContain('生成记录')
  })
})
