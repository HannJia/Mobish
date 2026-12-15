// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { reactive } from 'vue'

const holder = vi.hoisted(() => ({ store: null as any, warning: vi.fn() }))
vi.mock('@/stores/cloudSync', () => ({ useCloudSyncStore: () => holder.store }))
vi.mock('@/v3/feedback', async original => ({ ...await original<object>(), useDialog: () => ({ warning: holder.warning }) }))
vi.mock('@/services/features', async original => ({ ...await original<object>(), CLOUD_SYNC_AVAILABLE: true, SELF_HOSTED_SYNC_AVAILABLE: true }))

import SelfHostedStorageCard from './SelfHostedStorageCard.vue'
import CloudSyncPanel from './CloudSyncPanel.vue'

const webdav = { kind: 'webdav', targetId: 'webdav:https://dav.example.test/books/', verified: true, url: 'https://dav.example.test/books/', username: 'writer' }
const stubs = {
  V3Input: { name: 'V3Input', props: ['value', 'placeholder'], emits: ['update:value'], template: '<input :value="value" :placeholder="placeholder" @input="$emit(\'update:value\', $event.target.value)" />' },
  V3Switch: { name: 'V3Switch', props: ['value', 'disabled'], emits: ['update:value'], template: '<input type="checkbox" :checked="value" :disabled="disabled" @change="$emit(\'update:value\', $event.target.checked)" />' },
}
const mountCard = () => shallowMount(SelfHostedStorageCard, { global: { stubs } })
const button = (wrapper: ReturnType<typeof mountCard>, text: string) => wrapper.findAll('button').find(item => item.text().includes(text))

beforeEach(() => {
  holder.warning.mockReset()
  holder.store = reactive({
    storageConfig: null, selfHosted: false, targetReady: false, busy: false, error: '',
    state: { binding: null, enabled: false, lastSync: '' }, session: null,
    pendingUploads: [], conflicts: [], pendingConflicts: [], statusText: '',
    saveStorageConfig: vi.fn(async (input: any) => { holder.store.storageConfig = { ...webdav, url: input.url, username: input.username, verified: false } }),
    testStorage: vi.fn(async () => { holder.store.storageConfig = { ...holder.store.storageConfig, verified: true } }),
    clearStorageConfig: vi.fn(async () => { holder.store.storageConfig = null }),
    enableSelfHosted: vi.fn().mockResolvedValue(undefined),
    unbindSelfHosted: vi.fn().mockResolvedValue(undefined),
    setEnabled: vi.fn().mockResolvedValue(undefined),
    syncNow: vi.fn().mockResolvedValue(undefined),
  })
  window.electronAPI = { storageSyncGetConfig: vi.fn() } as any
})
afterEach(() => { delete (window as any).electronAPI })

describe('SelfHostedStorageCard', () => {
  it('saves a WebDAV setup, tests it, and never keeps the typed password in the form', async () => {
    const wrapper = mountCard()
    expect(button(wrapper, '保存并测试连接')!.attributes('disabled')).toBeDefined()
    await wrapper.get('[aria-label="WebDAV 文件夹地址"]').setValue('  https://dav.example.test/books  ')
    await wrapper.get('[aria-label="WebDAV 用户名"]').setValue('writer')
    await wrapper.get('[aria-label="WebDAV 密码"]').setValue('app-password')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(holder.store.saveStorageConfig).toHaveBeenCalledExactlyOnceWith({ kind: 'webdav', url: 'https://dav.example.test/books', username: 'writer', password: 'app-password' })
    expect(holder.store.testStorage).toHaveBeenCalledOnce()
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.text()).toContain('连接正常')
    await button(wrapper, '修改设置')!.trigger('click')
    expect((wrapper.get('[aria-label="WebDAV 密码"]').element as HTMLInputElement).value).toBe('')
    expect(wrapper.get('[aria-label="WebDAV 密码"]').attributes('placeholder')).toBe('不修改就留空')
  })

  it('sends S3 fields and allows an empty secret only when a saved S3 setup exists', async () => {
    const wrapper = mountCard()
    await button(wrapper, 'S3 兼容存储')!.trigger('click')
    for (const [label, value] of [['S3 服务地址', 'https://s3.example.test'], ['S3 区域', 'auto'], ['S3 存储桶', 'books'], ['Access Key ID', 'id-1']]) {
      await wrapper.get(`[aria-label="${label}"]`).setValue(value)
    }
    expect(button(wrapper, '保存并测试连接')!.attributes('disabled')).toBeDefined()
    await wrapper.get('[aria-label="Secret Access Key"]').setValue('secret-1')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(holder.store.saveStorageConfig).toHaveBeenCalledWith({ kind: 's3', endpoint: 'https://s3.example.test', region: 'auto', bucket: 'books', prefix: '', pathStyle: false, accessKeyId: 'id-1', secretAccessKey: 'secret-1' })
  })

  it('shows the error and keeps the form open when the first test fails', async () => {
    holder.store.testStorage.mockRejectedValueOnce(new Error('这个存储不支持防止两台电脑互相覆盖的写入方式，不能用来同步。'))
    holder.store.saveStorageConfig.mockRejectedValueOnce(new Error('存储地址必须使用 HTTPS，本机回环地址可以使用 HTTP。'))
    const wrapper = mountCard()
    await wrapper.get('[aria-label="WebDAV 文件夹地址"]').setValue('http://dav.example.test/')
    await wrapper.get('[aria-label="WebDAV 用户名"]').setValue('writer')
    await wrapper.get('[aria-label="WebDAV 密码"]').setValue('pw')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('必须使用 HTTPS')
    expect(wrapper.find('form').exists()).toBe(true)
  })

  it('starts syncing only after a passed test, and unbinding needs sync paused first', async () => {
    holder.store.storageConfig = { ...webdav, verified: false }
    const wrapper = mountCard()
    expect(button(wrapper, '开始同步')!.attributes('disabled')).toBeDefined()
    holder.store.storageConfig = webdav
    await flushPromises()
    await button(wrapper, '开始同步')!.trigger('click')
    expect(holder.store.enableSelfHosted).toHaveBeenCalledOnce()

    Object.assign(holder.store, { selfHosted: true, targetReady: true, state: { binding: { endpoint: webdav.targetId, userId: 'self-hosted', username: 'dav.example.test/books/' }, enabled: true, lastSync: '' } })
    await flushPromises()
    expect(button(wrapper, '开始同步')).toBeUndefined()
    expect(button(wrapper, '清除设置')).toBeUndefined()
    expect(button(wrapper, '解除绑定')!.attributes('disabled')).toBeDefined()
    holder.store.state.enabled = false
    await flushPromises()
    await button(wrapper, '解除绑定')!.trigger('click')
    expect(holder.warning).toHaveBeenCalledOnce()
    await holder.warning.mock.calls[0][0].onPositiveClick()
    expect(holder.store.unbindSelfHosted).toHaveBeenCalledOnce()
  })
})

describe('CloudSyncPanel with self-hosted storage', () => {
  const mountPanel = () => shallowMount(CloudSyncPanel, { global: { renderStubDefaultSlot: true, stubs } })

  it('hides the official account area and offers the storage card when the bookshelf syncs to its own storage', () => {
    Object.assign(holder.store, { selfHosted: true, storageConfig: webdav, state: { binding: { endpoint: webdav.targetId, userId: 'self-hosted', username: 'x' }, enabled: false } })
    const wrapper = mountPanel()
    expect(wrapper.find('input[aria-label="云同步账号"]').exists()).toBe(false)
    expect(wrapper.findComponent(SelfHostedStorageCard).exists()).toBe(true)
  })

  it('does not offer the storage card on a bookshelf bound to an official account', () => {
    Object.assign(holder.store, { state: { binding: { endpoint: 'https://api.mobish.cn', userId: 'u1', username: 'author' }, enabled: false } })
    const wrapper = mountPanel()
    expect(wrapper.findComponent(SelfHostedStorageCard).exists()).toBe(false)
  })

  it('names the other side 存储里的 in conflicts', () => {
    const conflict = { id: 'c1', key: 'novel:a', title: '第一本', local: null, remote: null, createdAt: new Date(0).toISOString() }
    Object.assign(holder.store, { selfHosted: true, targetReady: true, storageConfig: webdav, pendingConflicts: [conflict], conflicts: [conflict] })
    const wrapper = mountPanel()
    expect(wrapper.text()).toContain('采用存储里的版本')
    expect(wrapper.text()).not.toContain('采用云端版本')
  })
})
