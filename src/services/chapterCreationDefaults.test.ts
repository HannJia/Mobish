import { describe, expect, it } from 'vitest'
import type { ChapterPlan, Novel } from '@/types/novel'
import type { CreationDraft } from '@/types/reconstruction'
import { newChapterDefaults } from './chapterCreationDefaults'

function plan(id: string, start: number, end: number, title: string, status: ChapterPlan['status'] = 'planned') {
  return { id, title, targetChapterStart: start, targetChapterEnd: end, status } as ChapterPlan
}

function novel(chapterCount: number, plans: ChapterPlan[]) {
  return {
    chapters: Array.from({ length: chapterCount }, (_, index) => ({ id: 'c' + index, chapterIndex: index, volumeIndex: 0 })),
    chapterPlans: plans,
    volumes: [{ id: 'v1', volumeIndex: 0 }, { id: 'v2', volumeIndex: 1 }],
  } as unknown as Novel
}

const draft = { chapterPlans: [{ id: 'chapter-plan:p2', volumeId: 'volume:v2' }] } as unknown as CreationDraft

describe('newChapterDefaults', () => {
  it('取书末新章位置的单章章纲标题和所属卷', () => {
    const plans = [plan('old', 1, 1, '旧计划', 'archived'), plan('span', 1, 3, '跨章计划'), plan('p2', 1, 1, ' 渡口 ')]
    expect(newChapterDefaults(novel(1, plans), draft)).toEqual({ title: '渡口', volumeIndex: 1 })
  })

  it('没有对应章纲时不给默认值，空标题只带卷', () => {
    expect(newChapterDefaults(novel(2, [plan('p2', 1, 1, '渡口')]), draft)).toEqual({})
    expect(newChapterDefaults(novel(1, [plan('p2', 1, 1, '  ')]), draft)).toEqual({ volumeIndex: 1 })
    expect(newChapterDefaults(novel(1, [plan('p2', 1, 1, '渡口')]))).toEqual({ title: '渡口' })
  })
})
