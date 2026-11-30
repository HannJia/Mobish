import { describe, expect, it } from 'vitest'
import { cleanInvisibleChars } from './invisibleChars'

const tagFlag = (code: string) => '🏴' + Array.from(code, ch => String.fromCodePoint(0xE0000 + ch.charCodeAt(0))).join('') + '\u{E007F}'

describe('cleanInvisibleChars', () => {
  it('removes singletons and the endpoints of each range, counting one per code point', () => {
    const points = [
      0x200B, 0xFEFF, 0x2060, 0x00AD, 0x200E, 0x200F, 0x202A, 0x202E,
      0x2065, 0x2066, 0x2069, 0x206A, 0x206F, 0xFFF0, 0xFFF8,
      0xE0000, 0xE007F, 0xE0080, 0xE00FF, 0xE01F0, 0xE0FFF, 0xFDD0, 0xFDEF,
      ...Array.from({ length: 17 }, (_, plane) => [plane * 0x10000 + 0xFFFE, plane * 0x10000 + 0xFFFF]).flat(),
    ]
    for (const point of points) {
      expect(cleanInvisibleChars(`甲${String.fromCodePoint(point)}乙`), `U+${point.toString(16)}`).toEqual({ text: '甲乙', removed: 1 })
    }
  })

  it('converts each specified space to one ASCII space and counts it', () => {
    const points = [0x00A0, ...Array.from({ length: 11 }, (_, i) => 0x2000 + i), 0x202F, 0x205F]
    expect(cleanInvisibleChars(String.fromCodePoint(...points))).toEqual({ text: ' '.repeat(points.length), removed: points.length })
  })

  it('preserves typography, joiners and variation selectors', () => {
    const text = '\u3000\u200C👨‍👩‍👧❤️禰\u{E0100}\u{E01EF}\u180B\u180F\n\tＡБ\uE000\u{F0000}'
    expect(cleanInvisibleChars(text)).toEqual({ text, removed: 0 })
  })

  it('keeps the England, Scotland and Wales flags and removes other tags', () => {
    const flags = ['gbeng', 'gbsct', 'gbwls'].map(tagFlag).join('')
    expect(cleanInvisibleChars(flags)).toEqual({ text: flags, removed: 0 })
    expect(cleanInvisibleChars(tagFlag('gbxyz'))).toEqual({ text: '🏴', removed: 6 })
    expect(cleanInvisibleChars('\u{E0067}\u{E007F}')).toEqual({ text: '', removed: 2 })
  })

  it('does not remove anything on a second pass', () => {
    const result = cleanInvisibleChars(`甲\u200B\u00A0${tagFlag('gbeng')}\u{10FFFF}乙`)
    expect(cleanInvisibleChars(result.text)).toEqual({ text: result.text, removed: 0 })
  })
})
