import { describe, expect, it } from 'vitest'
import type { ChapterOutline, ChapterPlan, Novel } from '@/types/novel'
import type { CreationDraft } from '@/types/reconstruction'
import { buildV3DenseVisualFixture } from '@/test/v3DenseVisualFixture'
import { effectiveWithheldReveals, formatChapterOutline, getChapterOutlineView, unwrittenPlansByVolume } from './chapterOutline'
import { formatChapterPlanContext } from './storyPlanning'
import { buildWritingContext } from './context'
import { buildPlotSkeletonFromOutline, createCreationDraftFromNovel, syncCreationDraftPlanning } from './reconstructionCreation'
import { confirmChapterPlan, formatApprovedPlanning } from './reconstructionPlanning'

const now = '2026-12-06T00:00:00.000Z'
const outline: ChapterOutline = {
  plot: '雨夜相遇', keyEvents: ['雨夜递伞', '分道而行'],
  endingState: '失语', castCharacterIds: [], mustHappen: ['归还旧信'],
  withheldReveals: [{ content: '匿名主页', untilChapterNumber: 5 }],
}

function plan(index: number): ChapterPlan {
  return {
    id: `plan-${index}`, horizon: 'next', title: `计划${index + 1}`,
    objective: '目标', summary: '概要', beats: ['节拍一', '节拍二'],
    targetChapterStart: index, targetChapterEnd: index,
    relatedArcIds: [], relatedEventIds: [], status: 'planned', source: 'user',
    createdAt: now, updatedAt: now,
  }
}

function fixture(): Novel {
  const { novel } = buildV3DenseVisualFixture()
  novel.chapters = novel.chapters.slice(0, 5)
  novel.chapterPlans = []
  return novel
}

function confirmedDraft(novel: Novel, planId: string): CreationDraft {
  const draft = createCreationDraftFromNovel(novel, now)
  const skeleton = buildPlotSkeletonFromOutline(novel, novel.outline, now)
  draft.contract.approval = 'approved'
  draft.skeletons = [{ ...skeleton, approval: 'approved' }]
  draft.selectedSkeletonId = skeleton.id
  draft.approval = { contract: 'approved', skeleton: 'approved' }
  return confirmChapterPlan(syncCreationDraftPlanning(draft, novel, now), 'chapter-plan:' + planId, now)
}

function guidance(novel: Novel, index: number, draft: CreationDraft): string {
  return buildWritingContext(novel, novel.chapters[index], undefined, draft, [], [], []).chapterGuidance
}

describe('chapter outline reading', () => {
  it('空白正文优先，跳过归档、区间和重复计划，未分卷计划按全书章号排序', () => {
    const novel = fixture()
    novel.chapters = [{ ...novel.chapters[0], chapterIndex: 0, content: '' }]
    novel.volumes = []
    novel.chapterPlans = [plan(0), plan(4), { ...plan(1), status: 'archived' }, { ...plan(2), targetChapterEnd: 5 },
      plan(3), { ...plan(3), id: 'duplicate' }]
    expect(unwrittenPlansByVolume(novel).get(undefined)?.map(item => item.id)).toEqual(['plan-3', 'plan-4'])
  })
  it('keeps legacy plan text byte-identical', () => {
    const novel = fixture()
    novel.chapterPlans = [plan(0)]
    expect(formatChapterPlanContext(novel, 0)).toBe('• [下一章 / 第1章] 计划1\n目标：目标\n概要\n节拍：节拍一；节拍二')
  })

  it('renders the complete new outline and includes legacy plans in the reading view', () => {
    const novel = fixture()
    const chapterPlan = plan(0)
    const hero = novel.characters[0]
    chapterPlan.outline = { ...outline, viewpointCharacterId: hero.id, castCharacterIds: [hero.id] }
    novel.chapterPlans = [chapterPlan, { ...plan(0), id: 'legacy' }]
    const formatted = formatChapterPlanContext(novel, 0)
    expect(formatted).toContain(formatChapterOutline(chapterPlan, novel))
    expect(formatted).toContain('剧情：雨夜相遇\n关键事件：\n1. 雨夜递伞\n2. 分道而行')
    expect(formatted).toContain('章末状态：失语')
    expect(formatted).toContain(`视角：${hero.name}\n出场角色：${hero.name}`)
    expect(formatted).toContain('必须发生：归还旧信')
    expect(formatted).toContain('延后揭露（第5章起允许）：匿名主页')
    expect(getChapterOutlineView(novel, 0).plans).toHaveLength(2)
    expect(getChapterOutlineView(novel, 0).outline).toEqual(chapterPlan.outline)
  })

  it('keeps a reveal withheld through the chapter before its allowed chapter', () => {
    const novel = fixture()
    novel.chapterPlans = [{ ...plan(0), outline }]
    expect(effectiveWithheldReveals(novel, 4)).toEqual(['匿名主页'])
    expect(formatChapterPlanContext(novel, 3)).toContain('本章不得揭露：匿名主页')
    expect(effectiveWithheldReveals(novel, 5)).toEqual([])
    expect(formatChapterPlanContext(novel, 4)).not.toContain('本章不得揭露')
    novel.chapterPlans.push({ ...plan(4), outline: { ...outline, withheldReveals: [{ content: '旧地图', untilChapterNumber: 9 }] } })
    expect(effectiveWithheldReveals(novel, 4)).toEqual(['匿名主页'])
    novel.chapterPlans[0].status = 'archived'
    expect(effectiveWithheldReveals(novel, 4)).toEqual([])
  })
})

describe('writing context with a creation draft', () => {
  it('reads workbench plans outside the approved structured chapter coverage', () => {
    const novel = fixture()
    const first = plan(0)
    novel.chapterPlans = [first]
    const draft = confirmedDraft(novel, first.id)
    const later = plan(1)
    novel.chapterPlans.push(later)
    expect(guidance(novel, 1, draft))
      .toBe(formatApprovedPlanning(draft, 1, novel) + '\n\n' + formatChapterPlanContext(novel, 1))
  })

  it('keeps the old guidance exactly when the legacy plan is already approved', () => {
    const novel = fixture()
    novel.chapterPlans = [plan(0)]
    const draft = confirmedDraft(novel, novel.chapterPlans[0].id)
    const expected = formatApprovedPlanning(draft, 0, novel)
    expect(expected).toContain('计划1')
    expect(guidance(novel, 0, draft)).toBe(expected)
  })

  it('reads workbench plans before the contract is confirmed', () => {
    const novel = fixture()
    novel.chapterPlans = [plan(0)]
    expect(guidance(novel, 0, createCreationDraftFromNovel(novel, now))).toBe(formatChapterPlanContext(novel, 0))
  })

  it('renders an approved plan carrying an outline only in the new format', () => {
    const novel = fixture()
    novel.chapterPlans = [{ ...plan(0), outline }]
    const draft = confirmedDraft(novel, novel.chapterPlans[0].id)
    const actual = guidance(novel, 0, draft)
    expect(actual).toContain('"chapters":[]')
    expect(actual).toContain(formatChapterOutline(novel.chapterPlans[0], novel))
    expect(actual.match(/计划1/g)).toHaveLength(1)
  })
})
