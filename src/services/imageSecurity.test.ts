import { describe, expect, it } from 'vitest'
import { assertImageBytes, decodeBase64Image, detectImageMime, MAX_IMAGE_BYTES } from './imageSecurity'

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00])
const webp = Uint8Array.from([...new TextEncoder().encode('RIFF'), 0, 0, 0, 0, ...new TextEncoder().encode('WEBP')])

describe('imageSecurity', () => {
  it.each([
    [png, 'image/png'],
    [jpeg, 'image/jpeg'],
    [webp, 'image/webp'],
  ])('only accepts the supported binary magic %s', (bytes, mime) => {
    expect(detectImageMime(bytes)).toBe(mime)
    expect(assertImageBytes(bytes)).toMatchObject({ mime })
  })

  it.each([
    new TextEncoder().encode('<svg><script>alert(1)</script></svg>'),
    new TextEncoder().encode('<!doctype html><img src=x>'),
    Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a, 0x1a, 0x0a]),
  ])('rejects disguised or unsupported formats', bytes => {
    expect(detectImageMime(bytes)).toBeNull()
    expect(() => assertImageBytes(bytes)).toThrow('未保存图片')
  })

  it('enforces the raw byte limit before accepting a valid header', () => {
    const bytes = new Uint8Array(MAX_IMAGE_BYTES + 1)
    bytes.set(png)
    expect(() => assertImageBytes(bytes)).toThrow('15 MiB')
  })

  it('decodes base64 only after the bounded alphabet check and validates magic', () => {
    const value = btoa(String.fromCharCode(...png))
    expect(decodeBase64Image(value)).toMatchObject({ mime: 'image/png' })
    expect(() => decodeBase64Image('not base64;')).toThrow('数据无效')
    expect(() => decodeBase64Image(btoa('<html>'))).toThrow('未保存图片')
  })
})
