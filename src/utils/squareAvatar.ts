import { isAvatarImage } from '@/services/characterFields'

/** 作者上传的人物头像：从中间裁成正方形、缩到 160px，转成 WebP data URL（一般 5–15 KB），随作品备份和云同步。 */
export async function squareAvatar(file: Blob, size = 160): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const side = Math.min(bitmap.width, bitmap.height)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  canvas.getContext('2d')!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size)
  bitmap.close()
  const url = canvas.toDataURL('image/webp', 0.82)
  if (!isAvatarImage(url)) throw new Error('头像图片转换失败')
  return url
}
