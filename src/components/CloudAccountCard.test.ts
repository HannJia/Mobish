// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import CloudAccountCard from './CloudAccountCard.vue'

const holder = vi.hoisted(() => ({ store: null as any, confirm: null as null | (() => unknown) }))
vi.mock('@/stores/cloudSync', () => ({ useCloudSyncStore: () => holder.store }))
vi.mock('@/v3/feedback', async original => ({ ...await original<object>(),
  useDialog: () => ({ warning: (options: { onPositiveClick: () => unknown }) => { holder.confirm = options.onPositiveClick } }) }))

const active = { email: null, emailVerified: false, emailRequired: true, status: 'active', deleteAt: null, canSync: false }
beforeEach(() => {
  holder.confirm = null
  holder.store = reactive({
    account: { ...active }, emailPurpose: 'verify',
    sendEmailCode: vi.fn().mockResolvedValue({ accepted: true }),
    verifyEmail: vi.fn().mockImplementation(async () => {
      holder.store.account = { ...active, email: 'author@example.test', emailVerified: true, canSync: true }
      holder.store.emailPurpose = 'change'
    }),
    listSessions: vi.fn().mockResolvedValue([
      { id: 'here', kind: 'device', deviceName: '墨笔生花 桌面版（Windows）', createdAt: 0, expiresAt: 1, current: true },
      { id: 'web', kind: 'web', deviceName: null, createdAt: 0, expiresAt: 1, current: false },
    ]),
    revokeSession: vi.fn().mockResolvedValue(undefined),
    requestDeletion: vi.fn().mockImplementation(async () => {
      holder.store.account = { ...holder.store.account, status: 'deleting', deleteAt: Date.UTC(2026, 11, 21) }
    }),
    cancelDeletion: vi.fn().mockResolvedValue(undefined),
  })
})
const button = (wrapper: ReturnType<typeof mount>, text: string) => wrapper.findAll('button').find(item => item.text() === text)!

it('opens the verify form for a new account, prefilled after registration, and closes it once verified', async () => {
  const wrapper = mount(CloudAccountCard, { props: { registeredEmail: 'author@example.test' } })
  expect(wrapper.text()).toContain('验证邮箱后才能同步')
  expect(wrapper.find('.account-email input[type="password"]').exists()).toBe(false)
  expect(wrapper.text()).toContain('秒后可重发')
  await wrapper.get('input[inputmode="numeric"]').setValue('123456')
  await wrapper.get('.account-email').trigger('submit')
  await flushPromises()
  expect(holder.store.verifyEmail).toHaveBeenCalledWith('author@example.test', 'verify', '123456')
  expect(wrapper.text()).toContain('author@example.test（已验证）')
  expect(wrapper.find('input[inputmode="numeric"]').exists()).toBe(false)
  wrapper.unmount()
})

it('asks for the current password before binding an email to an old account', async () => {
  Object.assign(holder.store, { account: { ...active, emailRequired: false, canSync: true }, emailPurpose: 'bind' })
  const wrapper = mount(CloudAccountCard)
  expect(wrapper.find('.account-email').exists()).toBe(false)
  await button(wrapper, '绑定邮箱').trigger('click')
  await wrapper.get('.account-email input[inputmode="email"]').setValue('author@example.test')
  expect(button(wrapper, '发送验证码').attributes('disabled')).toBeDefined()
  await wrapper.get('.account-email input[type="password"]').setValue('current-password')
  await button(wrapper, '发送验证码').trigger('click')
  await flushPromises()
  expect(holder.store.sendEmailCode).toHaveBeenCalledWith('author@example.test', 'bind', 'current-password')
  expect(wrapper.text()).toContain('验证码已发到 author@example.test')
  wrapper.unmount()
})

it('lists sign-ins and signs one out after confirmation', async () => {
  const wrapper = mount(CloudAccountCard)
  await button(wrapper, '查看').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('墨笔生花 桌面版（Windows）这台设备')
  expect(wrapper.text()).toContain('官网账号页')
  await wrapper.findAll('.account-sessions button')[1].trigger('click')
  expect(holder.store.revokeSession).not.toHaveBeenCalled()
  await holder.confirm!()
  await flushPromises()
  expect(holder.store.revokeSession).toHaveBeenCalledWith(expect.objectContaining({ id: 'web' }))
  expect(wrapper.text()).not.toContain('官网账号页')
  wrapper.unmount()
})

it('requests deletion after confirmation and then offers to cancel it', async () => {
  const wrapper = mount(CloudAccountCard)
  await wrapper.get('.account-delete input').setValue('current-password')
  await wrapper.get('.account-delete form').trigger('submit')
  expect(holder.store.requestDeletion).not.toHaveBeenCalled()
  await holder.confirm!()
  await flushPromises()
  expect(holder.store.requestDeletion).toHaveBeenCalledWith('current-password')
  expect(wrapper.text()).toContain('账号正在注销')
  expect(wrapper.find('.account-delete').exists()).toBe(false)
  await button(wrapper, '撤销注销').trigger('click')
  await flushPromises()
  expect(holder.store.cancelDeletion).toHaveBeenCalledOnce()
  wrapper.unmount()
})
