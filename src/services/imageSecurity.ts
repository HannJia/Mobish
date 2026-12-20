/** 图片响应的安全边界。图片暂时只在内存中流转，后续批次再负责持久化。 */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp'

export const IMAGE_SECURITY_MESSAGES = {
  invalid: '图片数据无效或格式不受支持，未保存图片',
  tooLarge: '图片超过 15 MiB 安全上限，未保存图片',
  base64: '图片数据无效或超过安全大小限制，未保存图片',
} as const

function asBytes(value: Uint8Array | ArrayBuffer | ArrayBufferView): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
}

/** 只信任二进制魔数，不信任文件后缀或 Content-Type。 */
export function detectImageMime(value: Uint8Array | ArrayBuffer | ArrayBufferView): ImageMime | null {
  const bytes = asBytes(value)
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  return null
}

export function assertImageBytes(value: Uint8Array | ArrayBuffer | ArrayBufferView): { bytes: Uint8Array; mime: ImageMime } {
  const bytes = asBytes(value)
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error(IMAGE_SECURITY_MESSAGES.tooLarge)
  const mime = detectImageMime(bytes)
  if (!mime) throw new Error(IMAGE_SECURITY_MESSAGES.invalid)
  return { bytes: new Uint8Array(bytes), mime }
}

function invalidBase64() {
  throw new Error(IMAGE_SECURITY_MESSAGES.base64)
}

/** 解码前先校验字符和长度，避免不受控的 atob / Buffer 分配。 */
export function decodeBase64Image(value: string): { bytes: Uint8Array; mime: ImageMime } {
  if (typeof value !== 'string' || !value || value.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4
    || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 === 1) invalidBase64()
  const padded = value.padEnd(Math.ceil(value.length / 4) * 4, '=')
  let decoded: string
  try { decoded = atob(padded) } catch { invalidBase64(); throw new Error(IMAGE_SECURITY_MESSAGES.base64) }
  if (decoded.length > MAX_IMAGE_BYTES) throw new Error(IMAGE_SECURITY_MESSAGES.tooLarge)
  const bytes = new Uint8Array(decoded.length)
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
  try { return assertImageBytes(bytes) }
  catch (error) { throw error instanceof Error ? error : new Error(IMAGE_SECURITY_MESSAGES.invalid) }
}

export function bytesFromUnknown(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  throw new Error(IMAGE_SECURITY_MESSAGES.invalid)
}
