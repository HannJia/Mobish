import type { Novel } from '@/types/novel'
import type { CoverTextLayout, ImageMime } from '@/types/image'
import { getImageBlob, readImageManifest } from './imageAssetStore'

export const DEFAULT_COVER_LAYOUT: CoverTextLayout = {
  font: 'serif',
  position: 'top',
  align: 'center',
  titleScale: 1,
  authorText: '',
}

const FONTS: CoverTextLayout['font'][] = ['serif', 'sans', 'kai']
const POSITIONS: CoverTextLayout['position'][] = ['top', 'center', 'bottom']
const ALIGNS: CoverTextLayout['align'][] = ['left', 'center', 'right']

export function normalizeCoverLayout(layout?: Partial<CoverTextLayout>): CoverTextLayout {
  const titleScale = Number(layout?.titleScale)
  return {
    font: FONTS.includes(layout?.font as CoverTextLayout['font']) ? layout!.font as CoverTextLayout['font'] : DEFAULT_COVER_LAYOUT.font,
    position: POSITIONS.includes(layout?.position as CoverTextLayout['position']) ? layout!.position as CoverTextLayout['position'] : DEFAULT_COVER_LAYOUT.position,
    align: ALIGNS.includes(layout?.align as CoverTextLayout['align']) ? layout!.align as CoverTextLayout['align'] : DEFAULT_COVER_LAYOUT.align,
    titleScale: Number.isFinite(titleScale) ? Math.min(1.4, Math.max(0.7, titleScale)) : DEFAULT_COVER_LAYOUT.titleScale,
    authorText: typeof layout?.authorText === 'string' ? layout.authorText : DEFAULT_COVER_LAYOUT.authorText,
  }
}

export const SAFE_EXPORT_COVER_DATA_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/
export function isSafeCoverDataUrl(url: string): boolean {
  return typeof url === 'string' && SAFE_EXPORT_COVER_DATA_URL.test(url)
}

export interface CoverTypography {
  titleFontSize: number
  authorFontSize: number
  titleLines: string[]
  lines: string[]
  lineHeight: number
  maxTextWidth: number
  textY: number
  titleY: number
  authorY: number
  scrim: { top: number; bottom: number }
  scrimTop: number
  scrimBottom: number
  align: CanvasTextAlign
  fontFamily: string
}

function fontFamily(font: CoverTextLayout['font']): string {
  if (font === 'sans') return 'sans-serif'
  if (font === 'kai') return 'KaiTi, STKaiti, serif'
  return 'serif'
}

function wrapTitle(title: string, maxChars: number): string[] {
  const chars = Array.from(title.trim() || '未命名作品')
  const size = Math.max(1, maxChars)
  const lines: string[] = []
  for (let index = 0; index < chars.length; index += size) lines.push(chars.slice(index, index + size).join(''))
  return lines.length ? lines : ['未命名作品']
}

/** 仅根据画布尺寸和排版选项计算文字几何，渲染环境之外也可以稳定测试。 */
export function computeCoverTypography(width: number, height: number, title: string, layout?: Partial<CoverTextLayout>): CoverTypography {
  const normalized = normalizeCoverLayout(layout)
  const safeWidth = Math.max(1, Number.isFinite(width) ? width : 1)
  const safeHeight = Math.max(1, Number.isFinite(height) ? height : 1)
  const titleFontSize = Math.max(28, Math.min(124, safeWidth * 0.075)) * (normalized.titleScale || 1)
  const authorFontSize = Math.max(16, titleFontSize * 0.38)
  const maxTextWidth = safeWidth * 0.78
  const maxChars = Math.max(1, Math.floor(maxTextWidth / (titleFontSize * 0.9)))
  const titleLines = wrapTitle(title, maxChars)
  const lineHeight = titleFontSize * 1.2
  const titleBlockHeight = titleLines.length * lineHeight
  const author = (normalized.authorText || '').trim()
  const authorGap = author ? titleFontSize * 0.38 : 0
  const authorHeight = author ? authorFontSize * 1.3 : 0
  const totalHeight = titleBlockHeight + authorGap + authorHeight
  const centerY = normalized.position === 'top' ? safeHeight * 0.2 : normalized.position === 'bottom' ? safeHeight * 0.78 : safeHeight * 0.5
  const textY = Math.max(titleFontSize, Math.min(safeHeight - totalHeight, centerY - totalHeight / 2))
  const titleY = textY
  const authorY = titleY + titleBlockHeight + authorGap
  const scrimPadding = Math.max(28, titleFontSize * 0.75)
  const scrim = {
    top: Math.max(0, textY - scrimPadding),
    bottom: Math.min(safeHeight, author ? authorY + authorHeight + scrimPadding : titleY + titleBlockHeight + scrimPadding),
  }
  return {
    titleFontSize, authorFontSize, titleLines, lines: titleLines, lineHeight, maxTextWidth,
    textY, titleY, authorY, scrim, scrimTop: scrim.top, scrimBottom: scrim.bottom,
    align: normalized.align, fontFamily: fontFamily(normalized.font),
  }
}

export type ExportCoverImage = {
  bytes: Uint8Array
  mime: 'image/png' | 'image/jpeg'
  width: number
  height: number
  dataUrl: string
}

function bytesFromBase64(value: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(value)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
    return bytes
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const output: number[] = []
  let buffer = 0, bits = 0
  for (const char of value.replace(/=+$/, '')) {
    const digit = alphabet.indexOf(char)
    if (digit < 0) continue
    buffer = (buffer << 6) | digit
    bits += 6
    if (bits >= 8) { bits -= 8; output.push((buffer >> bits) & 255) }
  }
  return new Uint8Array(output)
}

function toBlob(bytes: Uint8Array, mime: string): Blob {
  return new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: mime })
}

async function loadImage(bytes: Uint8Array, mime: ImageMime): Promise<{ image: CanvasImageSource; width: number; height: number; close?: () => void; revoke?: () => void }> {
  const blob = toBlob(bytes, mime)
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob)
      return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close?.() }
    } catch {
      // 某些 Chromium 版本对特定 WebP 编码解码失败时，交给 Image 继续尝试。
    }
  }
  if (typeof Image === 'undefined' || typeof URL?.createObjectURL !== 'function') throw new Error('当前环境不支持封面排版')
  const url = URL.createObjectURL(blob)
  const image = new Image()
  const loaded = new Promise<void>((resolve, reject) => {
    image.onload = () => resolve()
    image.onerror = () => reject(new Error('封面图片无法读取'))
  })
  image.src = url
  try { await loaded } catch (error) { URL.revokeObjectURL(url); throw error }
  return { image, width: image.naturalWidth || image.width, height: image.naturalHeight || image.height, revoke: () => URL.revokeObjectURL(url) }
}

function dataUrlBytes(dataUrl: string): Uint8Array {
  return bytesFromBase64(dataUrl.slice(dataUrl.indexOf(',') + 1))
}

export async function renderCoverImage(
  imageBytes: Uint8Array,
  mime: ImageMime,
  title: string,
  layout?: Partial<CoverTextLayout>,
  format: 'image/png' | 'image/jpeg' = 'image/png',
): Promise<ExportCoverImage> {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') throw new Error('当前环境不支持封面排版')
  const loaded = await loadImage(imageBytes, mime)
  try {
    const scale = Math.min(1, 1536 / Math.max(loaded.width, loaded.height))
    const width = Math.max(1, Math.round(loaded.width * scale))
    const height = Math.max(1, Math.round(loaded.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('当前环境不支持封面排版')
    context.drawImage(loaded.image, 0, 0, width, height)
    const typography = computeCoverTypography(width, height, title, layout)
    const gradient = context.createLinearGradient(0, typography.scrim.top, 0, typography.scrim.bottom)
    gradient.addColorStop(0, 'rgba(0,0,0,0)')
    gradient.addColorStop(0.28, 'rgba(0,0,0,0.28)')
    gradient.addColorStop(0.72, 'rgba(0,0,0,0.48)')
    gradient.addColorStop(1, 'rgba(0,0,0,0)')
    context.fillStyle = gradient
    context.fillRect(0, typography.scrim.top, width, typography.scrim.bottom - typography.scrim.top)
    context.textAlign = typography.align
    context.textBaseline = 'top'
    context.fillStyle = 'rgba(255,255,255,0.96)'
    context.shadowColor = 'rgba(0,0,0,0.55)'
    context.shadowBlur = Math.max(2, typography.titleFontSize * 0.08)
    context.shadowOffsetY = Math.max(1, typography.titleFontSize * 0.03)
    context.font = `${typography.titleFontSize}px ${typography.fontFamily}`
    const textX = typography.align === 'left' ? width * 0.11 : typography.align === 'right' ? width * 0.89 : width / 2
    typography.titleLines.forEach((line, index) => context.fillText(line, textX, typography.titleY + index * typography.lineHeight, typography.maxTextWidth))
    const normalized = normalizeCoverLayout(layout)
    if ((normalized.authorText || '').trim()) {
      context.font = `${typography.authorFontSize}px ${typography.fontFamily}`
      context.fillText((normalized.authorText || '').trim(), textX, typography.authorY, typography.maxTextWidth)
    }
    const dataUrl = canvas.toDataURL(format, format === 'image/jpeg' ? 0.92 : undefined)
    if (!isSafeCoverDataUrl(dataUrl)) throw new Error('封面导出格式无效')
    return { bytes: dataUrlBytes(dataUrl), mime: format, width, height, dataUrl }
  } finally {
    loaded.close?.()
    loaded.revoke?.()
  }
}

function directCover(bytes: Uint8Array, mime: 'image/png' | 'image/jpeg', width?: number, height?: number): ExportCoverImage {
  let base64 = ''
  if (typeof btoa === 'function') {
    let binary = ''
    const chunk = 0x8000
    for (let index = 0; index < bytes.length; index += chunk) binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
    base64 = btoa(binary)
  } else {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    for (let index = 0; index < bytes.length; index += 3) {
      const a = bytes[index], b = bytes[index + 1], c = bytes[index + 2]
      base64 += alphabet[a >> 2]
      base64 += alphabet[((a & 3) << 4) | ((b || 0) >> 4)]
      base64 += index + 1 < bytes.length ? alphabet[((b & 15) << 2) | ((c || 0) >> 6)] : '='
      base64 += index + 2 < bytes.length ? alphabet[c & 63] : '='
    }
  }
  return { bytes: bytes.slice(), mime, width: width || 1024, height: height || 1536, dataUrl: `data:${mime};base64,${base64}` }
}

export async function resolveBookCoverForExport(
  novel: Pick<Novel, 'id' | 'title' | 'coverAssetId' | 'coverLayout'>,
  format: 'image/png' | 'image/jpeg' = 'image/jpeg',
): Promise<ExportCoverImage | null> {
  if (!novel.coverAssetId) return null
  const manifest = await readImageManifest(novel.id)
  const asset = manifest.assets.find(item => item.assetId === novel.coverAssetId)
  if (!asset) return null
  const bytes = await getImageBlob(asset.sha256)
  if (!bytes) return null
  const needsRender = Boolean(novel.coverLayout) || asset.mime === 'image/webp' || asset.mime !== format
  if (!needsRender) return directCover(bytes, asset.mime as 'image/png' | 'image/jpeg', asset.width, asset.height)
  try {
    return await renderCoverImage(bytes, asset.mime, novel.title, novel.coverLayout, format)
  } catch (error) {
    if (asset.mime === 'image/png' || asset.mime === 'image/jpeg') {
      return directCover(bytes, asset.mime as 'image/png' | 'image/jpeg', asset.width, asset.height)
    }
    throw error
  }
}

export function downloadCoverFile(title: string, bytes: Uint8Array, mime: 'image/png' | 'image/jpeg'): void {
  const safeTitle = (title || '未命名作品').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 100) || '未命名作品'
  const extension = mime === 'image/png' ? 'png' : 'jpg'
  const url = URL.createObjectURL(toBlob(bytes, mime))
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeTitle}-封面.${extension}`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
