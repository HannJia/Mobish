import { expect, it } from 'vitest'
import { decodeTextBytes } from './textBytes'

it.each([
  { encoding: 'GBK', bytes: [0xd6, 0xd0, 0xce, 0xc4], text: '中文' },
  { encoding: 'GB18030', bytes: [0x95, 0x32, 0x82, 0x36], text: '𠀀' },
  { encoding: 'UTF-8', bytes: [0xe4, 0xb8, 0xad, 0xe6, 0x96, 0x87], text: '中文' },
  { encoding: 'UTF-8 with BOM', bytes: [0xef, 0xbb, 0xbf, 0xe4, 0xb8, 0xad, 0xe6, 0x96, 0x87], text: '中文' },
  { encoding: 'UTF-16LE with BOM', bytes: [0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65], text: '中文' },
  { encoding: 'UTF-16BE with BOM', bytes: [0xfe, 0xff, 0x4e, 0x2d, 0x65, 0x87], text: '中文' },
])('decodes $encoding text bytes', ({ bytes, text }) => {
  const data = new Uint8Array(bytes)
  expect(decodeTextBytes(data)).toBe(text)
  expect(decodeTextBytes(data.buffer)).toBe(text)
})
