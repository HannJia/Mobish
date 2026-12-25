import type { ChapterPlan, Novel } from '@/types/novel'
import { chapterTitleForDisplay } from '@/v3/write/chapterNumber'
import { volumeChapterRanges, volumeForChapterPlan } from './volumeParsing'

export function isActiveSinglePlan(plan: ChapterPlan) {
  return plan.status !== 'archived' && plan.targetChapterStart === plan.targetChapterEnd
}

export function effectiveSinglePlan(novel: Novel, chapterNumber: number): ChapterPlan | undefined {
  return novel.chapterPlans?.find(plan => isActiveSinglePlan(plan) && plan.targetChapterStart === chapterNumber - 1)
}

/** 与逐章细纲按相同的全书章号分卷。已建章节（包括空白章）优先，同一章只取第一条有效计划。 */
export function unwrittenPlansByVolume(novel: Novel) {
  const groups = new Map<string | undefined, ChapterPlan[]>()
  if (!novel.chapterPlans?.length) return groups
  const occupied = new Set(novel.chapters.map(chapter => chapter.chapterIndex))
  const ranges = volumeChapterRanges(novel.volumes)
  for (const plan of novel.chapterPlans) {
    if (!isActiveSinglePlan(plan) || occupied.has(plan.targetChapterStart)) continue
    occupied.add(plan.targetChapterStart)
    const volumeId = volumeForChapterPlan(ranges, plan)
    const group = groups.get(volumeId)
    if (group) group.push(plan)
    else groups.set(volumeId, [plan])
  }
  for (const plans of groups.values()) plans.sort((a, b) => a.targetChapterStart - b.targetChapterStart)
  return groups
}

/** rawTitle：审校的输入签名存在作者数据里，审校要原样写标题；写作时去掉标题里重复的章号。 */
export function formatChapterOutline(plan: ChapterPlan, novel: Novel, rawTitle = false): string {
  const outline = plan.outline!
  const viewpoint = novel.characters.find(character => character.id === outline.viewpointCharacterId)
  const cast = novel.characters.filter(character => outline.castCharacterIds.includes(character.id))
  return [
    `• [第${plan.targetChapterStart + 1}章] ${rawTitle ? plan.title : chapterTitleForDisplay(plan.title, plan.targetChapterStart, '未命名')}`,
    `剧情：${outline.plot}`,
    '关键事件：',
    ...outline.keyEvents.map((event, index) => `${index + 1}. ${event}`),
    `章末状态：${outline.endingState}`,
    viewpoint ? `视角：${viewpoint.name}` : '',
    cast.length ? `出场角色：${cast.map(character => character.name).join('、')}` : '',
    outline.mustHappen.length ? `必须发生：${outline.mustHappen.join('；')}` : '',
    ...outline.withheldReveals.map(reveal => `延后揭露（第${reveal.untilChapterNumber}章起允许）：${reveal.content}`),
  ].filter(Boolean).join('\n')
}

export function effectiveWithheldReveals(novel: Novel, chapterNumber: number): string[] {
  return [...new Set((novel.chapterPlans || [])
    .filter(plan => plan.status !== 'archived' && plan.targetChapterStart < chapterNumber)
    .flatMap(plan => (plan.outline?.withheldReveals || [])
      .filter(reveal => reveal.untilChapterNumber > chapterNumber)
      .map(reveal => reveal.content)))]
}

export function formatWithheldRevealContext(novel: Novel, chapterNumber: number): string {
  const reveals = effectiveWithheldReveals(novel, chapterNumber)
  return reveals.length ? `本章不得揭露：${reveals.join('；')}` : ''
}

export function getChapterOutlineView(novel: Novel, chapterIndex: number) {
  const plans = (novel.chapterPlans || []).filter(plan => plan.status !== 'archived'
    && plan.targetChapterStart <= chapterIndex && plan.targetChapterEnd >= chapterIndex)
    .sort((a, b) => a.targetChapterStart - b.targetChapterStart || a.targetChapterEnd - b.targetChapterEnd)
  return { plans, outline: plans.find(plan => plan.outline)?.outline,
    withheldReveals: effectiveWithheldReveals(novel, chapterIndex + 1) }
}
