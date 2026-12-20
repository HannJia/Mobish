// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeCoverLayout, computeCoverTypography, isSafeCoverDataUrl, resolveBookCoverForExport } from './coverCanvas'

const mocks = vi.hoisted(() => ({
  readImageManifest: vi.fn(),
  getImageBlob: vi.fn(),
}))

vi.mock('./imageAssetStore', () => ({ readImageManifest: mocks.readImageManifest, getImageBlob: mocks.getImageBlob }))

describe('cover canvas helpers', () => {
  beforeEach(() => vi.clearAllMocks())

  it('normalizes unsupported values and clamps title size', () => {
    expect(normalizeCoverLayout({ font: 'other' as never, position: 'other' as never, align: 'other' as never, titleScale: 9, authorText: '作者' })).toEqual({
      font: 'serif', position: 'top', align: 'center', titleScale: 1.4, authorText: '作者',
    })
    expect(normalizeCoverLayout({ titleScale: 0.1 })).toMatchObject({ titleScale: 0.7 })
  })

  it('calculates wrapped lines and position-specific scrim geometry', () => {
    const top = computeCoverTypography(1024, 1536, '一部很长的中文作品名称', { position: 'top', titleScale: 1.15, authorText: '作者' })
    const bottom = computeCoverTypography(1024, 1536, '一部很长的中文作品名称', { position: 'bottom' })
    expect(top.titleLines.length).toBeGreaterThan(0)
    expect(top.authorY).toBeGreaterThan(top.titleY)
    expect(top.scrim.bottom).toBeGreaterThan(top.scrim.top)
    expect(bottom.titleY).toBeGreaterThan(top.titleY)
  })

  it('accepts only safe embedded image data URLs', () => {
    expect(isSafeCoverDataUrl('data:image/png;base64,AA==')).toBe(true)
    expect(isSafeCoverDataUrl('data:image/jpeg;base64,AA==')).toBe(true)
    expect(isSafeCoverDataUrl('data:text/html;base64,AA==')).toBe(false)
    expect(isSafeCoverDataUrl('data:image/svg+xml;base64,AA==')).toBe(false)
  })

  it('returns original PNG/JPEG bytes when no composition is needed', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    mocks.readImageManifest.mockResolvedValue({ assets: [{ assetId: 'cover', sha256: 'sha', mime: 'image/jpeg', byteLength: 3, width: 600, height: 900 }] })
    mocks.getImageBlob.mockResolvedValue(bytes)
    const result = await resolveBookCoverForExport({ id: 'book', title: '作品', coverAssetId: 'cover' }, 'image/jpeg')
    expect(result).toMatchObject({ mime: 'image/jpeg', width: 600, height: 900 })
    expect(result?.bytes).toEqual(bytes)
    expect(result?.dataUrl).toMatch(/^data:image\/jpeg;base64,/) 
  })
})
