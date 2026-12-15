import { describe, expect, it } from 'vitest'
import type { ChapterRevision } from '@/types/novel'
import { revisionSegments } from '@/services/styleLearning'
import { charDiff, diffParts, diffRows, editedSegment, mergeRevision, revisionDiff } from './revisionDiff'

const revision = (baseContent: string, proposedContent: string, selection?: ChapterRevision['selection']): ChapterRevision => ({
  id: 'r1', novelId: 'n', chapterId: 'c', baseContent, proposedContent, diff: '', source: 'ai', reason: '', status: 'pending',
  createdAt: '', updatedAt: '', selection,
})

/** 和 useChapterSession.acceptRevision 的改后采纳同一种拼法。 */
function accepted(row: ChapterRevision, segment: string) {
  const { start, end } = revisionSegments(row)
  return row.proposedContent.slice(0, start) + segment + row.proposedContent.slice(end)
}

describe('charDiff', () => {
  it('marks only the changed characters on each side', () => {
    expect(charDiff('他推门进来，灯还亮着。', '他推开门进来，灯已经灭了。')).toEqual({
      del: [{ kind: 'same', text: '他推' }, { kind: 'same', text: '门进来，灯' }, { kind: 'del', text: '还亮着' }, { kind: 'same', text: '。' }].reduce(merge, []),
      ins: [{ kind: 'same', text: '他推' }, { kind: 'ins', text: '开' }, { kind: 'same', text: '门进来，灯' }, { kind: 'ins', text: '已经灭了' }, { kind: 'same', text: '。' }].reduce(merge, []),
    })
  })
  it('folds a single shared character between two edits into the edit', () => {
    const { del, ins } = charDiff('甲乙丙', '丁乙戊')
    expect(del).toEqual([{ kind: 'del', text: '甲乙丙' }])
    expect(ins).toEqual([{ kind: 'ins', text: '丁乙戊' }])
  })
  it('keeps surrogate pairs whole', () => {
    const { ins } = charDiff('笑', '笑😀')
    expect(ins).toEqual([{ kind: 'same', text: '笑' }, { kind: 'ins', text: '😀' }])
  })
})

function merge(list: Array<{ kind: string; text: string }>, piece: { kind: string; text: string }) {
  const last = list[list.length - 1]
  if (last?.kind === piece.kind) last.text += piece.text
  else list.push({ ...piece })
  return list
}

describe('diffParts and diffRows', () => {
  it('groups changed paragraphs into separate blocks around unchanged ones', () => {
    const parts = diffParts('一\n二\n三', '一改\n二\n三改')
    expect(parts).toEqual([
      { kind: 'change', block: 0, before: ['一'], after: ['一改'] },
      { kind: 'same', line: '二' },
      { kind: 'change', block: 1, before: ['三'], after: ['三改'] },
    ])
  })
  it('folds long unchanged runs to their first and last paragraph', () => {
    const rows = diffRows(diffParts('甲\n1\n2\n3\n4\n乙', '甲改\n1\n2\n3\n4\n乙改'))
    expect(rows.map(row => row.kind)).toEqual(['del', 'ins', 'same', 'gap', 'same', 'del', 'ins'])
    expect(rows[3]).toEqual({ kind: 'gap', count: 2 })
  })
  it('makes each rewritten paragraph in a run of changes its own block, but keeps a split paragraph whole', () => {
    expect(diffParts('甲\n乙\n丙', '甲改\n乙改\n丙')).toEqual([
      { kind: 'change', block: 0, before: ['甲'], after: ['甲改'] },
      { kind: 'change', block: 1, before: ['乙'], after: ['乙改'] },
      { kind: 'same', line: '丙' },
    ])
    expect(diffParts('甲乙\n丙', '甲\n乙\n丙')).toEqual([
      { kind: 'change', block: 0, before: ['甲乙'], after: ['甲', '乙'] },
      { kind: 'same', line: '丙' },
    ])
  })
  it('pairs a rewritten paragraph with its original among identical paragraphs', () => {
    const parts = diffParts('甲\n同\n同\n同', '甲改\n同\n乙\n同')
    expect(parts.filter(part => part.kind === 'change')).toEqual([
      { kind: 'change', block: 0, before: ['甲'], after: ['甲改'] },
      { kind: 'change', block: 1, before: ['同'], after: ['乙'] },
    ])
  })
  it('shows deleted and added paragraphs whole', () => {
    expect(diffRows(diffParts('甲\n乙', '甲'))).toEqual([{ kind: 'same', text: '甲' }, { kind: 'del', block: 0, pieces: [{ kind: 'del', text: '乙' }] }])
  })
})

describe('revisionDiff', () => {
  it('widens the comparison to the whole paragraph around a mid-paragraph change', () => {
    const base = '前一段。\n他推门进来，灯还亮着。\n后一段。'
    const diff = revisionDiff(revision(base, base.replace('还亮着', '已经灭了')))
    expect(base.slice(diff.start, diff.end)).toBe('他推门进来，灯还亮着。')
    expect(diff.blocks).toBe(1)
  })

  it('accepts only the ticked blocks of a whole-chapter polish', () => {
    const base = '第一段原文。\n第二段不动。\n第三段原文。\n第四段原文。'
    const proposed = '第一段改过。\n第二段不动。\n第三段改过。\n第四段改过。'
    const row = revision(base, proposed)
    const diff = revisionDiff(row)
    expect(diff.blocks).toBe(3)
    expect(mergeRevision(diff, new Set())).toBe(proposed)
    expect(accepted(row, editedSegment(row, diff, new Set([1, 2])))).toBe('第一段改过。\n第二段不动。\n第三段原文。\n第四段原文。')
    expect(accepted(row, editedSegment(row, diff, new Set([1])))).toBe('第一段改过。\n第二段不动。\n第三段原文。\n第四段改过。')
    expect(accepted(row, editedSegment(row, diff, new Set([0])))).toBe('第一段原文。\n第二段不动。\n第三段改过。\n第四段改过。')
  })

  it('handles a selection rewrite that starts mid-paragraph', () => {
    const base = '开头。\n甲说：“走吧。”乙没动。他看着窗外。\n结尾。'
    const start = base.indexOf('乙没动。'), end = start + '乙没动。'.length
    const proposed = base.slice(0, start) + '乙站起身。\n又坐下了。' + base.slice(end)
    const row = revision(base, proposed, { mode: 'rewrite', startOffset: start, endOffset: end, contextVersion: 'v' })
    const diff = revisionDiff(row)
    expect(accepted(row, editedSegment(row, diff, new Set()))).toBe(proposed)
    expect(diff.rows.some(item => item.kind === 'ins')).toBe(true)
  })

  it('keeps the original when a deleted paragraph is skipped', () => {
    const row = revision('甲\n乙\n丙', '甲\n丙')
    const diff = revisionDiff(row)
    expect(diff.blocks).toBe(1)
    expect(accepted(row, editedSegment(row, diff, new Set()))).toBe('甲\n丙')
    expect(mergeRevision(diff, new Set([0]))).toBe(row.baseContent.slice(diff.start, diff.end))
  })

  it('treats a continuation into an empty chapter as one block', () => {
    const row = revision('', '第一段。\n第二段。', { mode: 'continue', startOffset: 0, endOffset: 0, contextVersion: 'v' })
    const diff = revisionDiff(row)
    expect(diff.blocks).toBe(1)
    expect(accepted(row, editedSegment(row, diff, new Set()))).toBe('第一段。\n第二段。')
  })
})
