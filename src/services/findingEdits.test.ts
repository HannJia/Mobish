import { describe, expect, it } from 'vitest'
import { applyFindingEdits } from './findingEdits'

const edit = (start: number, end: number, text: string) => ({ findingIds: ['a'], start, end, text })

describe('一次套用多处批注修改', () => {
  it('按原文位置替换和删除，保留范围外的空白、标点和换行', () => {
    const edits = [edit(7, 8, ''), edit(2, 3, '细雨')]
    expect(applyFindingEdits('　“雨”\n\n又又下了。 ', edits)).toBe('　“细雨”\n\n又下了。 ')
    expect(edits[0].start).toBe(7)
  })

  it('相接可以套用，重叠必须先取舍', () => {
    expect(applyFindingEdits('甲乙', [edit(0, 1, '丙'), edit(1, 2, '丁')])).toBe('丙丁')
    expect(() => applyFindingEdits('甲乙', [edit(0, 2, '丙'), edit(1, 2, '丁')]))
      .toThrow('有两处改动碰到同一段文字，请只保留其中一处。')
  })

  it.each([[-1, 1], [0, 4], [0.5, 2], [1, 1.5], [1, 1], [2, 1]])('拒绝无效范围 %i 到 %i', (start, end) => {
    expect(() => applyFindingEdits('甲乙丙', [edit(start, end, '')])).toThrow('范围')
  })

  it('起止都不能切开代理对', () => {
    expect(() => applyFindingEdits('甲🌧乙', [edit(2, 3, '')])).toThrow('字符')
    expect(() => applyFindingEdits('甲🌧乙', [edit(1, 2, '')])).toThrow('字符')
    expect(applyFindingEdits('甲🌧乙', [edit(1, 3, '')])).toBe('甲乙')
  })

  it('拒绝空清单和拼接后没有变化的正文', () => {
    expect(() => applyFindingEdits('甲乙', [])).toThrow('没有可以采纳的改动')
    expect(() => applyFindingEdits('甲乙', [edit(0, 1, ''), edit(1, 2, '甲乙')])).toThrow('正文没有变化。')
  })
})
