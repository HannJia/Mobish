// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import CoverLayoutModal from './CoverLayoutModal.vue'

const mocks = vi.hoisted(() => ({
  readImageManifest: vi.fn(),
  getImageBlob: vi.fn(),
  renderCoverImage: vi.fn(),
  downloadCoverFile: vi.fn(),
  setCoverLayout: vi.fn(),
  saveNovelNow: vi.fn(async () => undefined),
  success: vi.fn(),
  error: vi.fn(),
}))

vi.mock('@/services/imageAssetStore', () => ({ readImageManifest: mocks.readImageManifest, getImageBlob: mocks.getImageBlob }))
vi.mock('@/services/coverCanvas', () => ({
  DEFAULT_COVER_LAYOUT: { font: 'serif', position: 'top', align: 'center', titleScale: 1, authorText: '' },
  normalizeCoverLayout: (value: any) => ({ font: 'serif', position: 'top', align: 'center', titleScale: 1, authorText: '', ...(value || {}) }),
  renderCoverImage: mocks.renderCoverImage,
  downloadCoverFile: mocks.downloadCoverFile,
}))
vi.mock('@/stores/novel', () => ({ useNovelStore: () => ({ setCoverLayout: mocks.setCoverLayout, saveNovelNow: mocks.saveNovelNow }) }))
vi.mock('@/v3/feedback', () => ({ useMessage: () => ({ success: mocks.success, error: mocks.error }) }))

const stubs = {
  V3Modal: { template: '<div><slot /><slot name="footer" /></div>', props: ['show', 'title', 'description', 'size'] },
  V3Field: { props: ['label'], template: '<label>{{ label }}<slot /></label>' },
  V3Input: { props: ['value', 'disabled'], emits: ['update:value'], template: '<input :value="value" @input="$emit(\'update:value\', $event.target.value)" />' },
  V3Select: { props: ['value', 'options', 'disabled'], emits: ['update:value'], template: '<select :value="value" />' },
}

const novel = { id: 'book', title: '封面书', coverAssetId: 'cover', coverLayout: undefined } as any

describe('CoverLayoutModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.readImageManifest.mockResolvedValue({ assets: [{ assetId: 'cover', sha256: 'sha', mime: 'image/png' }] })
    mocks.getImageBlob.mockResolvedValue(new Uint8Array([1, 2, 3]))
    mocks.renderCoverImage.mockResolvedValue({ bytes: new Uint8Array([4]), mime: 'image/png', width: 1, height: 1, dataUrl: 'data:image/png;base64,AA==' })
  })

  it('loads a cover preview and exposes all layout controls', async () => {
    const wrapper = mount(CoverLayoutModal, { props: { show: true, novel }, global: { stubs } })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(wrapper.text()).toContain('作者署名')
    expect(wrapper.text()).toContain('字体风格')
    expect(wrapper.text()).toContain('导出 PNG')
    expect(wrapper.text()).toContain('导出 JPG')
    expect(wrapper.find('img.preview-image').exists()).toBe(true)
  })

  it('saves normalized layout through the novel store', async () => {
    const wrapper = mount(CoverLayoutModal, { props: { show: true, novel }, global: { stubs } })
    await new Promise(resolve => setTimeout(resolve, 0))
    const save = wrapper.findAll('button').find(button => button.text() === '保存排版')
    await save?.trigger('click')
    expect(mocks.setCoverLayout).toHaveBeenCalledWith('book', expect.objectContaining({ font: 'serif', position: 'top' }))
    expect(mocks.saveNovelNow).toHaveBeenCalledWith('book')
  })

  it('clears saved text overlay back to the plain cover image', async () => {
    const withLayout = { ...novel, coverLayout: { font: 'kai', position: 'bottom', align: 'left', titleScale: 1.15, authorText: '作者' } }
    const wrapper = mount(CoverLayoutModal, { props: { show: true, novel: withLayout }, global: { stubs } })
    await new Promise(resolve => setTimeout(resolve, 0))
    const clear = wrapper.findAll('button').find(button => button.text() === '清除文字叠加')
    expect(clear).toBeTruthy()
    await clear?.trigger('click')
    expect(mocks.setCoverLayout).toHaveBeenCalledWith('book', undefined)
    expect(mocks.saveNovelNow).toHaveBeenCalledWith('book')
  })

  it('keeps a cleared cover plain after reopening, ticking, and exporting', async () => {
    const savedNovel = {
      ...novel,
      coverLayout: { font: 'kai', position: 'bottom', align: 'left', titleScale: 1.15, authorText: '作者' },
    }
    const wrapper = mount(CoverLayoutModal, { props: { show: true, novel: savedNovel }, global: { stubs } })
    await new Promise(resolve => setTimeout(resolve, 0))

    const save = wrapper.findAll('button').find(button => button.text() === '保存排版')
    await save?.trigger('click')
    await wrapper.setProps({ show: false })
    await wrapper.setProps({ show: true })
    await new Promise(resolve => setTimeout(resolve, 0))
    mocks.renderCoverImage.mockClear()

    const clear = wrapper.findAll('button').find(button => button.text() === '清除文字叠加')
    await clear?.trigger('click')
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(wrapper.find('img.preview-image').attributes('src')).toBe('data:image/png;base64,AQID')
    const saveAfterClear = wrapper.findAll('button').find(button => button.text() === '保存排版')
    expect(saveAfterClear?.attributes('disabled')).toBeDefined()

    const exportPng = wrapper.findAll('button').find(button => button.text() === '导出 PNG')
    await exportPng?.trigger('click')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(mocks.renderCoverImage).not.toHaveBeenCalled()
    expect(mocks.downloadCoverFile).toHaveBeenCalledWith('封面书', new Uint8Array([1, 2, 3]), 'image/png')

    await wrapper.find('input').setValue('新的作者名')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(mocks.renderCoverImage).toHaveBeenCalled()
    expect(wrapper.findAll('button').find(button => button.text() === '保存排版')?.attributes('disabled')).toBeUndefined()
  })

})
