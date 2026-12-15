import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

it('disables the startup sync gate in a web build', async () => {
  vi.resetModules()
  vi.stubEnv('MODE', 'web')
  const { CLOUD_SYNC_AVAILABLE, IS_WEB_BUILD, syncStoreEnabled } = await import('./features')
  expect(IS_WEB_BUILD).toBe(true)
  expect(CLOUD_SYNC_AVAILABLE).toBe(false)
  expect(syncStoreEnabled()).toBe(false)
})
