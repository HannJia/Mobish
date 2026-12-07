import type { ModelConfig } from '@/stores/config'
import type { Novel } from '@/types/novel'
import { callAI } from '@/services/ai'
import { parseAiJsonObject } from '@/utils/aiJson'
import { assertStructuredOutputComplete, validateStructuredJson } from './aiDiagnostics'
import { effectiveSinglePlan } from './chapterOutline'
import { chapterThreads } from './chapterThreads'
import { getCurrentChapterSummary } from './derivedSources'
import { withCurrentStoryEntities } from './effectiveStory'
import { volumeChapterRanges } from './volumeParsing'
import { chapterLabel } from '@/v3/write/chapterNumber'

/** AI 建议的一个阶段：章号从 0 开始、闭区间；reason 只用于预览，不保存。 */
export interface SuggestedStage {
  title: string
  targetChapterStart: number
  targetChapterEnd: number
  endChange: string
  reason: string
}

function compact(value: string, limit: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, limit)
}

/** 给卷里一段还没划阶段的章（gap，从 0 开始、闭区间）建议阶段划分。 */
export async function suggestVolumeStages(
  novel: Novel, volumeId: string, gap: { start: number; end: number }, model: ModelConfig, signal?: AbortSignal,
): Promise<SuggestedStage[]> {
  novel = withCurrentStoryEntities(novel)
  const volume = novel.volumes.find(volume => volume.id === volumeId)!
  const range = volumeChapterRanges(novel.volumes).find(range => range.volumeId === volumeId)!
  const from = gap.start + 1
  const to = gap.end + 1
  const volumeNumber = volume.volumeIndex + 1
  const volumeContext = [
    `【本卷】第 ${volumeNumber} 卷《${volume.title}》（第 ${range.start + 1}–${range.endExclusive} 章）`,
    ...([
      ['主题', volume.theme, 160], ['剧情', volume.summary, 800],
      ['转折', volume.keyTurningPoints, 400], ['角色变化', volume.characterChanges, 300],
    ] as const).map(([label, value, limit]) => {
      const line = compact(value, limit)
      return line && `${label}：${line}`
    }),
  ].filter(Boolean).join('\n')
  const stages = volume.stages?.map(stage =>
    `「${stage.title}」第 ${stage.targetChapterStart + 1}–${stage.targetChapterEnd + 1} 章；阶段结束时：${compact(stage.endChange, 160)}`)
  const previous = novel.chapters.find(chapter => chapter.chapterIndex === gap.start - 1)?.content.trim()
  const next = novel.chapters.find(chapter => chapter.chapterIndex === gap.end + 1)?.content.trim()

  const chapters: string[] = []
  const threads: string[] = []
  const limit = Math.max(80, Math.min(240, Math.floor(12000 / (gap.end - gap.start + 1))))
  for (let index = gap.start; index <= gap.end; index += 1) {
    const chapterNumber = index + 1
    const chapter = novel.chapters.find(chapter => chapter.chapterIndex === index)
    const plan = effectiveSinglePlan(novel, chapterNumber)
    const title = chapter?.title || plan?.title
    const sources = [
      ['摘要', chapter && getCurrentChapterSummary(chapter)],
      ['细纲', plan?.outline?.plot],
      ['计划', plan?.summary],
      ['正文', chapter?.content],
    ] as const
    const source = sources.find(([, content]) => content?.trim())
    const content = source ? `（${source[0]}）${compact(source[1]!, limit)}` : '还没写'
    chapters.push(`${chapterLabel(index, title)}：${content}`)
    for (const thread of chapterThreads(novel, chapterNumber)) {
      if (thread.kind === 'arc') threads.push(`第${chapterNumber}章：${thread.title} → ${thread.detail}`)
    }
  }

  const blocks = [
    `为《${novel.title}》第 ${volumeNumber} 卷《${volume.title}》的第 ${from}–${to} 章划分阶段。`
      + '\n阶段是卷里的一段情节，比如「雨夜初遇」。按情节的起落分段：一段写完一件事或一轮关系变化，在局面明显改变的那一章收尾。',
    volumeContext,
    novel.outline.trim() ? `【总纲】\n${novel.outline.slice(0, 2400)}` : '',
    stages?.length ? `【本卷已有的阶段】\n${stages.join('\n')}\n新阶段不要和这些重名，前后要接得上。` : '',
    previous ? `【范围前一章结尾】\n${previous.slice(-300)}` : '',
    `【要划分的各章】\n${chapters.join('\n')}`,
    threads.length ? `【这些章计划要完成的情节线节点】\n${threads.join('\n')}` : '',
    next ? `【范围后一章开头】\n${next.slice(0, 300)}` : '',
    `按章号从小到大，首尾相接覆盖第 ${from}–${to} 章；每段一般 3–12 章，范围短时可以只有一段。阶段名 2–8 个字，写这段的具体情节；endChange 一两句写阶段结束时局面怎么变了；reason 一句写为什么在这一章分界。`
      + '\n输出 {"stages":[{"title":"阶段名","from":起始章号,"to":结束章号,"endChange":"阶段结束时的变化","reason":"为什么这样分"}]}，章号用全书章号。',
  ]
  const result = await callAI({
    model, skillTask: 'planning', maxTokens: model.maxTokens, signal,
    messages: [
      { role: 'system', content: '你是长篇小说的章节策划编辑，负责把一卷里的章节划分成阶段。只输出严格 JSON。' },
      { role: 'user', content: blocks.filter(Boolean).join('\n\n') },
    ],
  })
  assertStructuredOutputComplete(result, '阶段划分')
  validateStructuredJson(result.content, '阶段划分')
  const parsed = parseAiJsonObject<{ stages?: unknown }>(result.content)
  const kept: SuggestedStage[] = []
  for (const item of Array.isArray(parsed?.stages) ? parsed.stages : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const raw = item as Record<string, unknown>
    const start = Number(raw.from) - 1
    const end = Number(raw.to) - 1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || start < gap.start || start > end || end > gap.end) continue
    const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 30) : ''
    const endChange = typeof raw.endChange === 'string' ? raw.endChange.trim().slice(0, 300) : ''
    const reason = typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 160) : ''
    if (!title || !endChange
      || kept.some(stage => start <= stage.targetChapterEnd && stage.targetChapterStart <= end)) continue
    kept.push({ title, targetChapterStart: start, targetChapterEnd: end, endChange, reason })
  }
  if (!kept.length) throw new Error('AI 没给出可用的阶段划分，请重试。')
  return kept.sort((a, b) => a.targetChapterStart - b.targetChapterStart)
}
