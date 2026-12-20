import { describe, it, expect, vi } from 'vitest'
import imageFetchModule from './imageFetch.cjs'

const { createImageFetcher, MAX_IMAGE_BYTES, isBlockedIp } = imageFetchModule as typeof import('./imageFetch.cjs')
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }]

describe('imageFetch SSRF guard', () => {
  it('blocks private, loopback, link-local and IPv4-mapped IPv6 addresses', () => {
    for (const address of ['127.0.0.1', '10.0.0.2', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      expect(isBlockedIp(address)).toBe(true)
    }
    expect(isBlockedIp('93.184.216.34')).toBe(false)
  })

  it('revalidates every redirect and rejects a private target', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://metadata.example/image.png' } }))
    const lookup = vi.fn(async (host: string) => [{ address: host === 'metadata.example' ? '169.254.169.254' : '93.184.216.34', family: 4 }])
    await expect(createImageFetcher({ fetchImpl, lookup })('https://public.example/image.png')).rejects.toThrow('不安全')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('limits redirects to three and enforces the streaming byte limit', async () => {
    const redirect = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://public.example/image.png' } }))
    await expect(createImageFetcher({ fetchImpl: redirect, lookup: publicLookup })('https://public.example/image.png')).rejects.toThrow('不安全')
    expect(redirect).toHaveBeenCalledTimes(4)

    const tooLarge = vi.fn().mockResolvedValue(new Response(null, { status: 200, headers: { 'content-length': String(MAX_IMAGE_BYTES + 1) } }))
    await expect(createImageFetcher({ fetchImpl: tooLarge, lookup: publicLookup })('https://public.example/image.png')).rejects.toThrow('15 MiB')
  })

  it('returns only bytes whose magic is a supported image format', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(png, { status: 200, headers: { 'content-type': 'text/html' } }))
    const result = await createImageFetcher({ fetchImpl, lookup: publicLookup })('https://public.example/image.png')
    expect(result.mime).toBe('image/png')
    expect([...result.bytes]).toEqual([...png])

    const html = vi.fn().mockResolvedValue(new Response('<html>not an image</html>', { status: 200 }))
    await expect(createImageFetcher({ fetchImpl: html, lookup: publicLookup })('https://public.example/image.png')).rejects.toThrow('格式不受支持')
  })

  it('times out a stream that never produces the next chunk', async () => {
    const hanging = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: { getReader: () => ({ read: () => new Promise(() => {}), releaseLock: vi.fn() }) },
    })
    await expect(createImageFetcher({ fetchImpl: hanging, lookup: publicLookup, timeoutMs: 5 })('https://public.example/image.png'))
      .rejects.toThrow('临时图片地址不安全或无法读取')
  })
})
