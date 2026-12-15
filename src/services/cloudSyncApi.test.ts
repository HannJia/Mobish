import { afterEach, describe, expect, it, vi } from 'vitest'
import { cloudRequest, confirmOfficialSyncTarget } from './cloudSyncApi'
import { LEGACY_SYNC_ENDPOINT, OFFICIAL_SYNC_DOMAIN } from './cloudSyncModel'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function health(instanceId = 'shared-instance') {
  return Response.json({ ok: true, protocol: 1, instanceId })
}

async function expectRequestTarget(endpoint: string, target: string) {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }))
  vi.stubGlobal('fetch', fetchImpl)
  await cloudRequest(endpoint, 'sync/manifest', { token: 'fixture-token' })
  expect(fetchImpl).toHaveBeenCalledWith(`${target}/v1/sync/manifest`, expect.objectContaining({
    headers: { Authorization: 'Bearer fixture-token' },
  }))
}

describe('official sync routing', () => {
  it('probes the original endpoints without credentials and routes both identities to the matching domain', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => health())
    await expect(confirmOfficialSyncTarget(fetchImpl)).resolves.toBe(OFFICIAL_SYNC_DOMAIN)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    for (const endpoint of [LEGACY_SYNC_ENDPOINT, OFFICIAL_SYNC_DOMAIN]) {
      expect(fetchImpl).toHaveBeenCalledWith(`${endpoint}/v1/health`, {
        signal: expect.any(AbortSignal), credentials: 'omit', redirect: 'error', cache: 'no-store',
      })
      await expectRequestTarget(endpoint, OFFICIAL_SYNC_DOMAIN)
    }
    await expectRequestTarget('https://custom.example.test', 'https://custom.example.test')
  })

  it.each([
    ['a missing instance ID', () => Response.json({ ok: true, protocol: 1 })],
    ['different instance IDs', () => health('other-instance')],
    ['an unsuccessful HTTP response', () => new Response(null, { status: 503 })],
    ['a network failure', () => Promise.reject(new TypeError('fixture network error'))],
  ] as const)('routes to the legacy IP after %s', async (_reason, domainReply) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(health())
      .mockImplementationOnce(async () => domainReply())
    await expect(confirmOfficialSyncTarget(fetchImpl)).resolves.toBe(LEGACY_SYNC_ENDPOINT)
    await expectRequestTarget(OFFICIAL_SYNC_DOMAIN, LEGACY_SYNC_ENDPOINT)
  })

  it('uses the legacy IP while probing and when one probe times out', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(health())
      .mockImplementationOnce((_input, init) => new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new DOMException('Timed out', 'AbortError')), { once: true })
      }))
    const confirmation = confirmOfficialSyncTarget(fetchImpl)
    await expectRequestTarget(OFFICIAL_SYNC_DOMAIN, LEGACY_SYNC_ENDPOINT)
    await vi.advanceTimersByTimeAsync(8000)
    await expect(confirmation).resolves.toBe(LEGACY_SYNC_ENDPOINT)
    await expectRequestTarget(OFFICIAL_SYNC_DOMAIN, LEGACY_SYNC_ENDPOINT)
  })
})
