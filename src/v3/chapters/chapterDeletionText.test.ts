import { describe, expect, it } from 'vitest'
import type { ChapterDeletionPreview, ChapterRestorePreview } from '@/services/chapterDeletionTransactions'
import { chapterDeletionContent, chapterRestoreContent } from './chapterDeletionText'

const base: ChapterDeletionPreview = { kind: 'tail', deleted: [{ id: 'c40', number: 40, title: '城门', wordCount: 3200, hasOutline: true }],
  movedOutlineChapterCount: 0, outlineMoves: [], changedRangePlans: [], reviewItems: [] }

describe('删除确认框文案', () => {
  it('删最后一章：细纲保留给以后重写的同号章节，不说归档', () => {
    const text = chapterDeletionContent(base, '第 40 章 城门')
    expect(text).toContain('删除「第 40 章 城门」（3,200 字）')
    expect(text).toContain('这一章的细纲保留，之后新写的第 40 章仍按它来写。')
    expect(text).toContain('这是最后一章')
    expect(text).not.toContain('归档')
  })
  it('删中间一章：归档本章细纲，分段列出前移范围、跨章规划和待核对项', () => {
    const text = chapterDeletionContent({ ...base, kind: 'middle', movedOutlineChapterCount: 4,
      outlineMoves: [{ before: [11, 12], after: [10, 11] }, { before: [15, 15], after: [14, 14] }],
      changedRangePlans: [{ title: '旧火', before: [8, 12], after: [8, 11] }, { title: '夜访', before: [10, 10], after: null }],
      reviewItems: ['事件「来信」原计划在被删的第 10 章，现在落在新的第 10 章，请核对'] }, '第 10 章 夜访')
    expect(text.split('\n')).toEqual([
      '删除「第 10 章 夜访」（3,200 字）？正文会移到「已删除章节」保留。',
      '这一章的细纲会一起归档。',
      '后面 4 章的细纲跟着正文前移：第 11–12 章 → 第 10–11 章；第 15 章 → 第 14 章。',
      '跨章规划「旧火」：第 8–12 章 → 第 8–11 章。',
      '跨章规划「夜访」：第 10 章 → 只剩被删的章节，一起归档。',
      '删除后请核对：',
      '· 事件「来信」原计划在被删的第 10 章，现在落在新的第 10 章，请核对',
    ])
  })
  it('清空全部：说明规划保持原章号', () => {
    expect(chapterDeletionContent({ ...base, kind: 'all', deleted: [base.deleted[0], { ...base.deleted[0], id: 'c41', number: 41 }] }, ''))
      .toBe('清空全部 2 个章节（共 6,400 字）？正文会移到「已删除章节」保留。已写好的细纲和规划保持原来的章号，留作后续章节的计划。')
  })
})

describe('恢复确认框文案', () => {
  const restore: ChapterRestorePreview = {
    kind: 'middle', chapter: { id: 'c12', number: 12, title: '第12章 雨夜', wordCount: 3200 }, outline: 'restored',
    movedOutlineChapterCount: 3, outlineMoves: [{ before: [12, 14], after: [13, 15] }],
    changedRangePlans: [{ title: '港城篇', before: [10, 14], after: [10, 15] }], reviewItems: [],
  }

  it('插回中间：章节顺延，细纲后移，原细纲一起恢复，标题不重复章号', () => {
    expect(chapterRestoreContent(restore)).toBe([
      '把「雨夜」（3,200 字）恢复为第 12 章？',
      '原来的第 12 章及后面的章节顺延一章。',
      '后面 3 章的细纲跟着正文后移：第 12–14 章 → 第 13–15 章。',
      '跨章规划「港城篇」：第 10–14 章 → 第 10–15 章。',
      '这一章的细纲会一起恢复。',
      '恢复后这一章要重新审校。',
    ].join('\n'))
  })

  it('放到最后且位置上已有细纲：不说后移，列出核对项', () => {
    expect(chapterRestoreContent({ ...restore, kind: 'tail', outline: 'occupied', movedOutlineChapterCount: 0, outlineMoves: [],
      changedRangePlans: [], reviewItems: ['第 12 章已有细纲，原来的细纲保留在归档里，请在结构页核对'] })).toBe([
      '把「雨夜」（3,200 字）恢复为第 12 章？',
      '放在最后，其他章节和细纲的章号都不变。',
      '恢复后这一章要重新审校。',
      '恢复后请核对：\n· 第 12 章已有细纲，原来的细纲保留在归档里，请在结构页核对',
    ].join('\n'))
  })
})
