// 字符范围参考 guillaumemeyer/watermarks-remover（MIT，service/scripts/text_unicode.py，2026-11-23 版本）核对。
// 未采用其全角或形近字替换。
import type { Novel } from '@/types/novel'

export interface InvisibleCleanResult { text: string; removed: number }

const subdivisionFlags = ['gbeng', 'gbsct', 'gbwls']
  .map(code => '🏴' + Array.from(code, letter => String.fromCodePoint(0xE0000 + letter.charCodeAt(0))).join('') + '\u{E007F}')

function shouldRemove(point: number): boolean {
  return point === 0x200B || point === 0xFEFF || point === 0x2060 || point === 0x00AD
    || (point >= 0x200E && point <= 0x200F)
    || (point >= 0x202A && point <= 0x202E)
    || (point >= 0x2065 && point <= 0x206F)
    || (point >= 0xFFF0 && point <= 0xFFF8)
    || (point >= 0xE0000 && point <= 0xE00FF)
    || (point >= 0xE01F0 && point <= 0xE0FFF)
    || (point >= 0xFDD0 && point <= 0xFDEF)
    || (point & 0xFFFF) >= 0xFFFE
}

export function cleanInvisibleChars(text: string): InvisibleCleanResult {
  let cleaned = '', removed = 0
  for (let offset = 0; offset < text.length;) {
    const point = text.codePointAt(offset)!
    if (point === 0x1F3F4) {
      const flag = subdivisionFlags.find(sequence => text.startsWith(sequence, offset))
      if (flag) {
        cleaned += flag
        offset += flag.length
        continue
      }
    }
    const width = point > 0xFFFF ? 2 : 1
    if (point === 0x00A0 || (point >= 0x2000 && point <= 0x200A) || point === 0x202F || point === 0x205F) {
      cleaned += ' '
      removed++
    } else if (shouldRemove(point)) {
      removed++
    } else {
      cleaned += text.slice(offset, offset + width)
    }
    offset += width
  }
  return { text: cleaned, removed }
}

export function cleanNovelForExport(novel: Novel): { novel: Novel; removed: number } {
  let removed = 0
  const clean = (value: string) => {
    const result = cleanInvisibleChars(value)
    removed += result.removed
    return result.text
  }
  const copy = {
    ...novel,
    title: clean(novel.title),
    synopsis: clean(novel.synopsis),
    outline: clean(novel.outline),
    chapters: novel.chapters.map(chapter => ({ ...chapter, title: clean(chapter.title), content: clean(chapter.content) })),
  }
  return { novel: copy, removed }
}
