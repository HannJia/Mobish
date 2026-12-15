// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { version } from '../../package.json'

let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function webStore(served: unknown) {
  vi.resetModules()
  vi.stubEnv('MODE', 'web')
  const fetch = vi.fn(async () => new Response(JSON.stringify(served), { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  const { useAppUpdateStore } = await import('./appUpdate')
  setActivePinia(createPinia())
  const store = useAppUpdateStore()
  dispose = () => store.$dispose()
  await store.init()
  return { store, fetch }
}

const [major, minor, patch] = version.split('.').map(Number)

it('tells the web user to refresh when the server has a newer version, until dismissed', async () => {
  const next = `${major}.${minor}.${patch + 1}`
  const { store, fetch } = await webStore({ version: next })
  expect(fetch).toHaveBeenCalledWith('./version.json', { cache: 'no-store' })
  expect(store.webVersion).toBe(next)
  expect(store.showWebNotice).toBe(true)
  store.dismissWebNotice()
  expect(store.showWebNotice).toBe(false)
})

it.each([version, `${major}.${minor}`, `${major - 1}.99.99`, 'not-a-version', 7])('stays quiet for %s', async served => {
  const { store } = await webStore({ version: served })
  expect(store.showWebNotice).toBe(false)
})

it('checks again when the page becomes visible', async () => {
  const { store, fetch } = await webStore({ version })
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ version: `${major + 1}.0.0` })))
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.waitFor(() => expect(store.showWebNotice).toBe(true))
})
