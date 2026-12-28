import { getCurrentChapterSummary } from '@/services/derivedSources'
import type { StoryMemoryRecord } from '@/types/storyMemory'
import { formatStoryMemoryContext } from './storyMemory'
import { withCurrentStoryEntities } from './effectiveStory'
import { isCharacterFieldVisible } from './characterFields'
import { formatArcDesign } from './storyArcEditing'
import { bindStoryProposalSource } from './storyProposalSource'
import type { ModelConfig } from '@/stores/config'
import type {
  Chapter, ChapterOutline, ChapterPlan, ChapterPlanHorizon, Novel, StoryStateProposal,
  StoryArcType, StoryStateProposalField, StoryStateTargetType, Volume,
} from '@/types/novel'
import { callAI } from '@/services/ai'
import { parseAiJsonObject } from '@/utils/aiJson'
import { buildBoundKnowledgeContext } from '@/services/knowledgeContext'
import { assertStructuredOutputComplete, incompleteOutputReason, validateStructuredJson } from './aiDiagnostics'
import { volumeChapterRanges } from './volumeParsing'
import { effectiveSinglePlan, formatChapterOutline, formatWithheldRevealContext } from './chapterOutline'
import { chapterThreads } from './chapterThreads'
import { chapterLabel, chapterTitleForDisplay } from '@/v3/write/chapterNumber'

export type ChapterPlanDraft = Omit<ChapterPlan, 'id' | 'createdAt' | 'updatedAt'>
export type StoryStateProposalDraft = Omit<StoryStateProposal, 'id' | 'status' | 'createdAt' | 'updatedAt'>

interface ArcDesignText {
  goal?: string
  conflict?: string
  expectedResolution?: string
  initialState?: string
  desire?: string
  fear?: string
  falseBelief?: string
  finalState?: string
}
export interface StoryArcDraft extends ArcDesignText {
  title: string
  description: string
  type: StoryArcType
  importance: 1 | 2 | 3 | 4 | 5
  characterNames: string[]
  nodes: Array<{ title: string; description: string; targetChapter: number }>
}

interface AiPlan {
  horizon?: string
  level?: string
  tier?: string
  layer?: string
  title?: string
  objective?: string
  summary?: string
  beats?: unknown
  targetChapterStart?: unknown
  targetChapterEnd?: unknown
  relatedArcIds?: unknown
  relatedEventIds?: unknown
}

interface AiProposal {
  targetType?: string
  targetId?: string
  parentId?: string
  field?: string
  newValue?: unknown
  reason?: string
  evidence?: string
}

interface AiStoryPromise {
  title?: string
  description?: string
  evidence?: string
  characters?: unknown
  relatedArcIds?: unknown
  targetChapter?: unknown
}

interface AiStoryArc extends ArcDesignText {
  title?: string
  description?: string
  type?: string
  importance?: unknown
  characterNames?: unknown
  nodes?: Array<{ title?: string; description?: string; targetChapter?: unknown }>
}

const HORIZONS = new Set<ChapterPlanHorizon>(['next', 'near', 'far'])
const STORY_ARC_TYPES = new Set<StoryArcType>(['main', 'sub', 'character', 'relationship', 'mystery', 'world'])

function normalizeHorizon(value: unknown): ChapterPlanHorizon {
  const normalized = String(value || '').trim().toLowerCase()
  if (HORIZONS.has(normalized as ChapterPlanHorizon)) return normalized as ChapterPlanHorizon
  if (/下一章|next.?chapter|immediate|近期详细/.test(normalized)) return 'next'
  if (/近期|近程|中期|near|mid/.test(normalized)) return 'near'
  if (/远期|远程|长期|far|long/.test(normalized)) return 'far'
  return 'near'
}

function compact(value: string, limit: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, limit)
}

export function hasChapterEvidence(content: string, evidence: string): boolean {
  return evidence.trim().length >= 4 && content.includes(evidence)
    && content.indexOf(evidence) === content.lastIndexOf(evidence)
}

function stringList(value: unknown, limit = 12): string[] {
  if (!Array.isArray(value)) return []
  return value.map(item => String(item || '').trim()).filter(Boolean).slice(0, limit)
}

function nextWritableChapterIndex(novel: Novel): number {
  const unfinished = [...(novel.chapters || [])]
    .sort((a, b) => a.chapterIndex - b.chapterIndex)
    .find(chapter => !['completed', 'reviewed', 'finalized', 'locked'].includes(chapter.status))
  if (unfinished) return unfinished.chapterIndex
  return Math.max(0, ...novel.chapters.map(chapter => chapter.chapterIndex + 1))
}

export function normalizeChapterPlanDrafts(novel: Novel, plans: AiPlan[]): ChapterPlanDraft[] {
  const nextChapter = nextWritableChapterIndex(novel)
  const arcIds = new Set((novel.storyArcs || []).map(arc => arc.id))
  const eventIds = new Set((novel.eventLog || []).map(event => event.id))
  return plans.slice(0, 12).flatMap(raw => {
    const horizon = normalizeHorizon(raw.horizon || raw.level || raw.tier || raw.layer)
    const title = String(raw.title || '').trim().slice(0, 120)
    const objective = String(raw.objective || '').trim().slice(0, 600)
    const summary = String(raw.summary || '').trim().slice(0, 1200)
    if (!title || (!objective && !summary)) return []
    const requestedStart = Math.round(Number(raw.targetChapterStart) || nextChapter + 1) - 1
    const minimumStart = horizon === 'next' ? nextChapter : nextChapter + 1
    const start = horizon === 'next' ? nextChapter : Math.max(minimumStart, requestedStart)
    const requestedEnd = Math.round(Number(raw.targetChapterEnd) || start + 1) - 1
    const end = horizon === 'next' ? nextChapter : Math.max(start, requestedEnd)
    return [{
      horizon,
      title,
      objective,
      summary,
      beats: stringList(raw.beats),
      targetChapterStart: start,
      targetChapterEnd: end,
      relatedArcIds: stringList(raw.relatedArcIds).filter(id => arcIds.has(id)),
      relatedEventIds: stringList(raw.relatedEventIds).filter(id => eventIds.has(id)),
      status: 'planned' as const,
      source: 'ai' as const,
    }]
  })
}

function planningTargets(novel: Novel) {
  return {
    arcs: (novel.storyArcs || []).filter(arc => arc.status === 'active').map(arc => ({
      id: arc.id,
      title: arc.title,
      description: compact(arc.description, 260),
      design: formatArcDesign(arc),
      nodes: arc.nodes.filter(node => node.status === 'pending').map(node => ({
        id: node.id,
        title: node.title,
        targetChapter: node.targetChapter + 1,
        prerequisiteNodeIds: node.prerequisiteNodeIds || [],
        consequenceEventIds: node.consequenceEventIds || [],
      })),
    })),
    events: (novel.eventLog || []).filter(event => !['resolved', 'abandoned'].includes(event.status || '')).map(event => ({
      id: event.id,
      title: event.title,
      status: event.status || 'developing',
      targetChapter: event.targetChapter === undefined ? null : event.targetChapter + 1,
      description: compact(event.description, 220),
    })),
  }
}

export function normalizeStoryArcDrafts(arcs: AiStoryArc[]): StoryArcDraft[] {
  return arcs.slice(0, 6).flatMap(raw => {
    const title = String(raw.title || '').trim().slice(0, 120)
    if (!title) return []
    const type = STORY_ARC_TYPES.has(raw.type as StoryArcType) ? raw.type as StoryArcType : 'sub'
    const importance = Math.min(5, Math.max(1, Math.round(Number(raw.importance) || 3))) as 1 | 2 | 3 | 4 | 5
    const nodes = (Array.isArray(raw.nodes) ? raw.nodes : []).slice(0, 6).flatMap(node => {
      const nodeTitle = String(node?.title || '').trim().slice(0, 120)
      if (!nodeTitle) return []
      return [{
        title: nodeTitle,
        description: String(node?.description || '').trim().slice(0, 600),
        targetChapter: Math.max(1, Math.round(Number(node?.targetChapter) || 1)),
      }]
    })
    return [{
      title,
      description: String(raw.description || '').trim().slice(0, 1200),
      type,
      importance,
      characterNames: stringList(raw.characterNames, 20),
      ...Object.fromEntries(['goal', 'conflict', 'expectedResolution', 'initialState', 'desire', 'fear', 'falseBelief', 'finalState']
        .flatMap(key => { const value = raw[key as keyof ArcDesignText]; return typeof value === 'string' && value.trim() ? [[key, value.trim().slice(0, 1200)]] : [] })),
      nodes,
    }]
  })
}

export async function generateStoryArcDrafts(novel: Novel, model: ModelConfig): Promise<StoryArcDraft[]> {
  novel = withCurrentStoryEntities(novel)
  if (!novel.outline.trim()) throw new Error('缺少总大纲，无法提取故事弧线')
  const knowledgeContext = buildBoundKnowledgeContext(novel, `${novel.title}\n${novel.outline}`, 10, 900)
  const result = await callAI({
    model,
    skillTask: 'planning', novelId: novel.id,
    maxTokens: 3000,
    messages: [{
      role: 'system',
      content: `你是小说结构编辑。请从总大纲提取跨章节叙事弧线和关键里程碑，只输出严格 JSON，不要解释。
每条弧线分别填写 goal（目标）、conflict（核心冲突）、expectedResolution（预期收束）。type 为 character 时还应填写 initialState、desire、fear、falseBelief、finalState，描述预期人物成长；这都是待作者确认的计划，不能声称已经发生。

${knowledgeContext || '当前小说没有匹配的挂载知识库内容。'}`,
    }, {
      role: 'user',
      content: `请分析《${novel.title}》的总大纲，提取 3-6 条真正跨章节发展的故事弧线。\n\n【总大纲】\n${novel.outline.slice(0, 7000)}\n\n【已有角色】\n${novel.characters.map(character => character.name).join('、') || '暂无'}\n\n只输出以下 JSON：\n{"arcs":[{"title":"弧线名","description":"目标、冲突与预期变化","type":"main|sub|character|relationship|mystery|world","importance":1,"characterNames":["角色名"],"nodes":[{"title":"里程碑","description":"发生什么以及产生的变化","targetChapter":1}]}]}\n\n规则：importance 为 1-5；targetChapter 使用从 1 开始的章节号；每条弧线 2-6 个按章节递增的节点；不要把单章事件误当成弧线。`,
    }],
  })
  const parsed = parseAiJsonObject<{ arcs?: AiStoryArc[] }>(result.content)
  const drafts = normalizeStoryArcDrafts(Array.isArray(parsed?.arcs) ? parsed!.arcs! : [])
  if (!drafts.length) throw new Error('模型没有返回可用的弧线数据')
  return drafts
}

/** 单章细纲的写法：剧情要写成能照着起草的场景段落，而不是一句概括。 */
const SCENE_OUTLINE_RULE = `【单章细纲写法】
- summary：一段 150–300 字、能照着直接起草的剧情，按顺序交代：时间地点 → 谁在场 → 依次发生什么（动作、冲突写具体）→ 一两句推动剧情或关系的关键台词（用「」）→ 章末停在什么状态或悬念。
- 不要写「冲突升级」「关系推进」「埋下伏笔」这类概括，也不要用列表符号；要埋的线索直接写成剧情里的具体细节。
- objective：一句话写本章要完成什么。beats：3–6 个按发生顺序的关键事件，每个不超过 20 字，和 summary 对得上。
- 示例（只学写法，不要沿用其中的人物和情节）：三更后，沈砚翻进盐仓旧址。烧黑的梁木还横在地上，墙角有新踩的脚印。他循着脚印走到最里面的库房，一盏风灯突然亮起，照出一个攥着短刀的女子。两人都以为对方是来灭口的，僵持到灯油快烧尽。沈砚先亮出铜钥匙的拓印，她看了一眼，收了刀：「这把钥匙开的是镇海司的旧锁，我找了它三年。」远处传来巡夜的梆子声，两人分头翻墙离开。`

function formatOutlineBlock(heading: string, lines: string[], limit: number): string {
  let block = heading
  for (const line of lines) {
    if (block.length + 1 + line.length > limit) break
    block += `\n${line}`
  }
  return block === heading ? '' : block
}

export async function generateChapterOutline(
  novel: Novel, chapterNumber: number, model: ModelConfig,
  storyMemories: StoryMemoryRecord[] = [], signal?: AbortSignal,
): Promise<{ title: string; outline: ChapterOutline }> {
  novel = withCurrentStoryEntities(novel)
  const index = chapterNumber - 1
  const chapter = novel.chapters.find(chapter => chapter.chapterIndex === index)
  const plan = effectiveSinglePlan(novel, chapterNumber)
  const text = chapter?.content.trim() || ''
  const mode = text ? 'organize' : plan?.outline ? 'rewrite' : 'write'
  const verb = { organize: '整理', rewrite: '重写', write: '写' }[mode]
  const duties = {
    organize: '从本章正文提炼已经发生的剧情。',
    rewrite: '在保留作者约束的前提下，为本章设计一版不同的细纲。',
    write: '根据已有剧情和规划写出本章细纲。',
  }
  const blocks = [`为《${novel.title}》第 ${chapterNumber} 章${verb}本章细纲。`]

  const previousEnding = effectiveSinglePlan(novel, chapterNumber - 1)?.outline?.endingState
  const previousText = novel.chapters.find(chapter => chapter.chapterIndex === index - 1)?.content.trim()
  const previous = [
    previousEnding ? `【上一章章末落点】\n${compact(previousEnding, 240)}` : '',
    previousText ? `【上一章正文结尾】\n${previousText.slice(-300)}` : '',
  ]
  const characters = formatOutlineBlock('【人物表】（视角和出场人物用这里的名字）',
    novel.characters.map(character => [character.name, character.gender ? (character.gender === 'male' ? '男' : '女') : '',
      isCharacterFieldVisible(novel.settings, 'identity') ? compact(character.identity, 60) : '',
      character.status === '活跃' ? '' : character.status].filter(Boolean).join('｜')), 2000)

  if (mode === 'organize') {
    const long = text.length > 12000
    const excerpt = long ? `${text.slice(0, 7000)}\n……（中段已省略）……\n${text.slice(-5000)}` : text
    blocks.push(
      '下面是本章已经写好的正文。照正文整理细纲：剧情、关键事件、章末落点只写正文里实际发生的事，按发生顺序；不得改写、不得补编正文里没有的情节；台词只引用正文原句，正文里没有合适的台词就不写台词。'
        + (long ? '\n正文中段已省略，只整理能看到的部分，不要推断省略处的经过。' : ''),
      SCENE_OUTLINE_RULE, characters, ...previous, `【正文】\n${excerpt}`,
    )
  } else {
    const range = volumeChapterRanges(novel.volumes).find(range => range.start <= index && index < range.endExclusive)
    const volume = range && novel.volumes.find(volume => volume.id === range.volumeId)!
    const stage = volume?.stages?.find(stage => stage.targetChapterStart <= index && index <= stage.targetChapterEnd)
    const volumeContext = volume ? [
      `【本卷】第 ${volume.volumeIndex + 1} 卷《${volume.title}》（第 ${range!.start + 1}–${range!.endExclusive} 章）`,
      ...([
        ['主题', volume.theme, 160], ['剧情', volume.summary, 800],
        ['转折', volume.keyTurningPoints, 400], ['角色变化', volume.characterChanges, 300],
      ] as const).map(([label, value, limit]) => {
        const line = compact(value, limit)
        return line && `${label}：${line}`
      }),
    ].filter(Boolean).join('\n') : ''

    const recent: string[] = []
    for (let earlier = Math.max(0, index - 3); earlier < index; earlier += 1) {
      const earlierChapter = novel.chapters.find(chapter => chapter.chapterIndex === earlier)
      const earlierPlan = effectiveSinglePlan(novel, earlier + 1)
      const content = (earlierChapter && getCurrentChapterSummary(earlierChapter))
        || earlierPlan?.outline?.plot || earlierPlan?.summary || earlierChapter?.content
      if (content) recent.push(`${chapterLabel(earlier, earlierChapter?.title || earlierPlan?.title)}：${compact(content, 320)}`)
    }
    const nextText = novel.chapters.find(chapter => chapter.chapterIndex === index + 1)?.content.trim()
    const nextOutline = effectiveSinglePlan(novel, chapterNumber + 1)?.outline
    const next = nextText ? `【下一章开头】\n${nextText.slice(0, 300)}`
      : nextOutline ? `【下一章细纲】\n${compact(nextOutline.plot, 320)}` : ''
    const threads = chapterThreads(novel, chapterNumber).map(thread => {
      switch (thread.kind) {
        case 'arc': return `本章要完成的情节线节点：${thread.title} → ${thread.detail}`
        case 'arc-soon': return `第 ${thread.at} 章才到的节点（本章可以铺垫，不要提前完成）：${thread.title} → ${thread.detail}`
        case 'hint': return `本章要推进或回收的伏笔：${thread.title}（${thread.detail}）`
        case 'hint-late': return `已超期、尽快推进的伏笔：${thread.title}（原计划第 ${thread.at} 章，${thread.detail}）`
      }
    })
    blocks.push(
      [
        mode === 'rewrite'
          ? '下面附了本章现有的细纲。给出一版不同的写法（场景安排、冲突的处理或推进方式要有明显不同），但「必须发生」逐条都要在剧情里落实，「暂缓揭露」的内容在本章不得揭露。'
          : '从上一章的章末落点起笔，把本章要推进的情节线节点和伏笔写成具体行动。',
        '本章开场要接上一章的章末落点。',
        next && '本章章末要接得上下一章的开场。',
        stage?.targetChapterEnd === index && `本章是阶段「${stage.title}」的最后一章，章末要落到：${stage.endChange}`,
      ].filter(Boolean).join('\n'),
      SCENE_OUTLINE_RULE,
      novel.outline.trim() ? `【总纲】\n${novel.outline.slice(0, 2400)}` : '',
      volumeContext,
      stage ? `【本章所在阶段】「${stage.title}」第 ${stage.targetChapterStart + 1}–${stage.targetChapterEnd + 1} 章；阶段结束时：${compact(stage.endChange, 300)}` : '',
      recent.length ? `【前面几章】\n${recent.join('\n')}` : '',
      ...previous, next,
      formatOutlineBlock('【本章要推进的线索】', threads, 1200),
      characters,
      mode === 'rewrite' ? `【本章现有细纲】\n${formatChapterOutline(plan!, novel)}` : '',
      formatWithheldRevealContext(novel, chapterNumber),
      formatStoryMemoryContext(novel, storyMemories, index, 1200),
      buildBoundKnowledgeContext(novel, `${novel.title}\n${volume?.title || ''}\n${chapter?.title || plan?.title || ''}`, 6, 900),
    )
  }
  blocks.push('输出 {"title":"章节标题","summary":"150–300 字场景段落","beats":["按发生顺序的关键事件"],"endingState":"一两句：章末停在什么状态","viewpoint":"视角人物名字","cast":["出场人物名字"]}。')

  const result = await callAI({
    model, skillTask: 'planning', novelId: novel.id, maxTokens: model.maxTokens, signal,
    messages: [
      { role: 'system', content: `你是长篇小说的章节策划编辑，负责写单章细纲。只输出严格 JSON。${duties[mode]}` },
      { role: 'user', content: blocks.filter(Boolean).join('\n\n') },
    ],
  })
  assertStructuredOutputComplete(result, '本章细纲')
  validateStructuredJson(result.content, '本章细纲')
  const raw = parseAiJsonObject<Record<string, unknown>>(result.content)!
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 120) : ''
  const plot = typeof raw.summary === 'string' ? raw.summary.trim().slice(0, 1200) : ''
  const endingState = typeof raw.endingState === 'string' ? raw.endingState.trim().slice(0, 400) : ''
  const keyEvents = stringList(raw.beats, 6).map(event => event.slice(0, 60))
  const missing = !title ? '标题' : !plot ? '剧情' : !endingState ? '章末落点' : !keyEvents.length ? '关键事件' : ''
  if (missing) throw new Error(`AI 返回的本章细纲缺少${missing}，请重试。`)

  const resolveCharacterId = (value: unknown): string | undefined => {
    if (typeof value !== 'string') return undefined
    const exactId = novel.characters.find(character => character.id === value)
    if (exactId) return exactId.id
    const byName = novel.characters.filter(character => character.name === value)
    if (byName.length === 1) return byName[0].id
    const byAlias = novel.characters.filter(character => character.aliases.includes(value))
    return byAlias.length === 1 ? byAlias[0].id : undefined
  }
  const viewpointCharacterId = resolveCharacterId(raw.viewpoint)
  const castCharacterIds = [...new Set((Array.isArray(raw.cast) ? raw.cast : [])
    .map(resolveCharacterId).filter((id): id is string => id !== undefined))].slice(0, 20)
  if (viewpointCharacterId !== undefined && !castCharacterIds.includes(viewpointCharacterId)) {
    castCharacterIds.unshift(viewpointCharacterId)
    castCharacterIds.splice(20)
  }
  return {
    title,
    outline: {
      plot, keyEvents, endingState, castCharacterIds,
      ...(viewpointCharacterId === undefined ? {} : { viewpointCharacterId }),
      mustHappen: [...(plan?.outline?.mustHappen || [])],
      withheldReveals: (plan?.outline?.withheldReveals || []).map(reveal => ({ ...reveal })),
    },
  }
}

export interface GeneratedChapterOutline { chapterNumber: number; title: string; outline: ChapterOutline }

function applyOutline(
  working: Novel, chapterNumber: number, { title, outline }: Pick<GeneratedChapterOutline, 'title' | 'outline'>,
): void {
  const details = { title, outline, summary: outline.plot, beats: [...outline.keyEvents] }
  const plan = effectiveSinglePlan(working, chapterNumber)
  if (plan) {
    Object.assign(plan, details)
    return
  }
  const plans = (working.chapterPlans ||= [])
  plans.push({
    ...details,
    id: 'draft-' + chapterNumber,
    horizon: 'near',
    objective: outline.plot.split('\n')[0],
    targetChapterStart: chapterNumber - 1,
    targetChapterEnd: chapterNumber - 1,
    relatedArcIds: [],
    relatedEventIds: [],
    status: 'planned',
    source: 'ai',
    createdAt: working.updatedAt,
    updatedAt: working.updatedAt,
  })
}

export async function* generateChapterOutlines(
  novel: Novel, chapterNumbers: readonly number[], model: ModelConfig,
  storyMemories: StoryMemoryRecord[] = [], signal?: AbortSignal,
  drafts: readonly GeneratedChapterOutline[] = [],
): AsyncGenerator<GeneratedChapterOutline> {
  const working = JSON.parse(JSON.stringify(novel)) as Novel
  for (const draft of drafts) applyOutline(working, draft.chapterNumber, draft)
  for (const chapterNumber of chapterNumbers) {
    signal?.throwIfAborted()
    const generated = await generateChapterOutline(working, chapterNumber, model, storyMemories, signal)
    applyOutline(working, chapterNumber, generated)
    yield { chapterNumber, ...generated }
  }
}

export async function generateChapterPlanDrafts(novel: Novel, model: ModelConfig, storyMemories: StoryMemoryRecord[] = []): Promise<ChapterPlanDraft[]> {
  novel = withCurrentStoryEntities(novel)
  const nextChapter = nextWritableChapterIndex(novel)
  const targets = planningTargets(novel)
  const knowledgeContext = buildBoundKnowledgeContext(novel, `${novel.title}\n${novel.outline}\n${novel.volumes.map(volume => `${volume.title} ${volume.summary}`).join('\n')}`, 10, 900)
  const result = await callAI({
    model,
    skillTask: 'planning', novelId: novel.id,
    maxTokens: model.maxTokens,
    messages: [{
      role: 'system',
      content: `你是长篇小说的章节策划编辑。把总纲拆成 next、near、far 三层滚动计划。只输出严格 JSON，不解释。

${knowledgeContext || '当前小说没有匹配的挂载知识库内容。'}`,
    }, {
      role: 'user',
      content: `为《${novel.title}》从第 ${nextChapter + 1} 章开始生成滚动章节计划。

【三层要求】
- next：1 条，只覆盖下一章，summary 按【单章细纲写法】写成场景段落，并给出 3-6 个节拍。
- near：2-4 条，覆盖随后约 2-10 章，summary 写清冲突升级和信息释放，不必展开场景。
- far：1-3 条，覆盖更远章节，只保留方向、关键转折和收束条件。
- 若已确认的短篇或当前剩余篇幅不足以上层数，可以减少或省略 near、far；不得为了凑层数扩展结局后的章节。
- 章节号从 1 开始。不得重复已完成剧情，不得创造与总纲冲突的新设定。

${SCENE_OUTLINE_RULE}

【总纲】
${novel.outline.slice(0, 9000)}

【分卷规划】
${novel.volumes.length
  ? novel.volumes.map(volume => `第${volume.volumeIndex + 1}卷《${volume.title}》\n主题：${volume.theme || '未填写'}\n剧情目标：${compact(volume.summary, 800)}\n关键转折：${compact(volume.keyTurningPoints, 400)}\n角色变化：${compact(volume.characterChanges, 300)}\n预计：${volume.estimatedChapters}章 / ${volume.estimatedWordCount}万字`).join('\n\n')
  : '尚未建立分卷规划；请仅生成保守的首批计划，并避免虚构跨卷结构。'}

【最近章节】
${novel.chapters.slice(-5).map(chapter => `${chapterLabel(chapter.chapterIndex, chapter.title)}：${compact(getCurrentChapterSummary(chapter) || chapter.content, 420)}`).join('\n') || '暂无'}

${formatStoryMemoryContext(novel, storyMemories, nextChapter, 2500)}

【可关联目标，relatedArcIds / relatedEventIds 只能使用这里的 id】
${JSON.stringify(targets)}

输出：
{"plans":[{"horizon":"next|near|far","title":"计划名","objective":"阶段目标","summary":"next 写 150–300 字场景段落；near、far 写冲突、推进与预期变化","beats":["节拍1"],"targetChapterStart":1,"targetChapterEnd":1,"relatedArcIds":["id"],"relatedEventIds":["id"]}]}`,
    }],
  })
  if (result.finishReason && result.finishReason !== 'stop') {
    throw new Error('章节计划未完整返回，请提高模型最大输出或缩小规划范围后重试。')
  }
  const parsed = parseAiJsonObject<{ plans?: AiPlan[]; chapterPlans?: AiPlan[]; chapter_plans?: AiPlan[] }>(result.content)
  const rawPlans = parsed?.plans || parsed?.chapterPlans || parsed?.chapter_plans || []
  const drafts = normalizeChapterPlanDrafts(novel, Array.isArray(rawPlans) ? rawPlans : [])
  if (!drafts.some(plan => plan.horizon === 'next')) throw new Error('模型没有返回可用的下一章计划')
  return drafts
}

export function missingVolumeChapterIndexes(novel: Novel, volumeId: string): number[] {
  const range = volumeChapterRanges(novel.volumes).find(item => item.volumeId === volumeId)
  if (!range) return []
  const covered = new Set((novel.chapterPlans || [])
    .filter(plan => plan.status !== 'archived' && plan.targetChapterStart === (plan.targetChapterEnd ?? plan.targetChapterStart))
    .map(plan => plan.targetChapterStart))
  const missing: number[] = []
  for (let index = range.start; index < range.endExclusive; index += 1) {
    if (!covered.has(index)) missing.push(index)
  }
  return missing
}

export async function generateVolumeChapterPlanDrafts(
  novel: Novel, volume: Volume, model: ModelConfig, storyMemories: StoryMemoryRecord[] = [],
  onProgress?: (completed: number, total: number, drafts: ChapterPlanDraft[]) => void,
  signal?: AbortSignal,
  activityParentId?: string,
): Promise<{ drafts: ChapterPlanDraft[]; missing: number; error?: unknown }> {
  novel = withCurrentStoryEntities(novel)
  const range = volumeChapterRanges(novel.volumes).find(item => item.volumeId === volume.id)
  if (!range || range.endExclusive <= range.start) throw new Error('请先保存本卷的计划章数')
  const requested = missingVolumeChapterIndexes(novel, volume.id)
  const drafts: ChapterPlanDraft[] = []
  // 每章细纲是 150–300 字的场景段落加关键事件，按每章约 1000 token 留输出空间
  const batchSize = Math.max(1, Math.min(6, Math.floor((model.maxTokens || 4096) / 1000)))
  const nextChapter = nextWritableChapterIndex(novel)
  const targets = planningTargets(novel)
  const arcIds = new Set(targets.arcs.map(arc => arc.id))
  const eventIds = new Set(targets.events.map(event => event.id))
  const knowledgeContext = buildBoundKnowledgeContext(novel, `${novel.title}\n${volume.title}\n${volume.summary}\n${volume.keyTurningPoints}`, 10, 900)
  const existing = (novel.chapterPlans || []).filter(plan => plan.status !== 'archived'
    && plan.targetChapterStart >= range.start && plan.targetChapterStart < range.endExclusive)
  const recentChapters = novel.chapters.filter(chapter => chapter.content.trim() && chapter.chapterIndex < range.endExclusive)
    .slice(-5).map(chapter => `${chapterLabel(chapter.chapterIndex, chapter.title)}：${compact(getCurrentChapterSummary(chapter) || chapter.content, 360)}`).join('\n')
  onProgress?.(0, requested.length, [])
  for (let offset = 0; offset < requested.length; offset += batchSize) {
    const batchDrafts: ChapterPlanDraft[] = []
    const batch = requested.slice(offset, offset + batchSize)
    const requestedSet = new Set(batch)
    const context = [...existing, ...drafts].sort((a, b) => a.targetChapterStart - b.targetChapterStart)
    const preceding = context.filter(plan => plan.targetChapterStart < batch[0]).slice(-5)
    const following = context.filter(plan => plan.targetChapterStart >= batch[0]).slice(0, 3)
    const nearby = [...preceding, ...following].map(plan => `第${plan.targetChapterStart + 1}章起 ${chapterTitleForDisplay(plan.title, plan.targetChapterStart, '未命名')}：${compact(plan.summary || plan.objective, 320)}`).join('\n')
    try {
      const result = await callAI({
        model, skillTask: 'planning', novelId: novel.id, taskName: '生成本卷章纲', activityParentId, maxTokens: model.maxTokens, signal,
        messages: [{
          role: 'system',
          content: `你是长篇小说的章节策划编辑，按已保存的本卷大纲生成逐章细纲。只输出严格 JSON。\n\n${knowledgeContext}`,
        }, {
          role: 'user',
          content: `为《${novel.title}》第 ${volume.volumeIndex + 1} 卷《${volume.title}》生成本卷逐章章纲。
本卷范围：第 ${range.start + 1}–${range.endExclusive} 章（全书章号，从 1 开始）。
本批必须逐章生成：${batch.map(index => index + 1).join('、')}。每个指定章号恰好一条，不跨卷、不合并、不重排章号。依次落实本卷转折和收束，每章开场接上前一章的结尾。

${SCENE_OUTLINE_RULE}

【本卷大纲】
主题：${volume.theme}
剧情：${volume.summary}
转折：${volume.keyTurningPoints}
角色变化：${volume.characterChanges}

【总纲】（仅用作本卷的上下文）
${novel.outline.slice(0, 6000)}

【相关已写章节】${recentChapters || '暂无'}
【相邻章纲】${nearby || '暂无'}
${formatStoryMemoryContext(novel, storyMemories, batch[0], 2000)}

【可关联目标】${JSON.stringify(targets)}
输出 {"plans":[{"targetChapterStart":${batch[0] + 1},"targetChapterEnd":${batch[0] + 1},"title":"章节标题","objective":"一句话本章目标","summary":"150–300 字场景段落","beats":["关键事件"],"relatedArcIds":[],"relatedEventIds":[]}]}。`,
        }],
      })
      const incomplete = incompleteOutputReason(result)
      if (incomplete) throw new Error(incomplete)
      validateStructuredJson(result.content, '本卷章纲')
      const parsed = parseAiJsonObject<{ plans?: AiPlan[] }>(result.content)
      for (const raw of Array.isArray(parsed?.plans) ? parsed.plans : []) {
        if (!raw || typeof raw !== 'object') continue
        const index = Number(raw.targetChapterStart) - 1
        if (!requestedSet.has(index) || Number(raw.targetChapterEnd) - 1 !== index) continue
        const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 120) : ''
        const summary = typeof raw.summary === 'string' ? raw.summary.trim().slice(0, 1200) : ''
        const objective = typeof raw.objective === 'string' ? raw.objective.trim().slice(0, 600) : ''
        const beats = stringList(raw.beats)
        if (!title || !(objective || summary) || !beats.length) continue
        requestedSet.delete(index)
        const draft: ChapterPlanDraft = {
          title, objective: objective || summary.slice(0, 600), summary, beats,
          horizon: index === nextChapter ? 'next' : 'near',
          targetChapterStart: index, targetChapterEnd: index,
          relatedArcIds: stringList(raw.relatedArcIds).filter(id => arcIds.has(id)),
          relatedEventIds: stringList(raw.relatedEventIds).filter(id => eventIds.has(id)),
          status: 'planned', source: 'ai',
        }
        drafts.push(draft)
        batchDrafts.push(draft)
      }
      onProgress?.(drafts.length, requested.length, batchDrafts)
    } catch (error) {
      if (signal?.aborted || !drafts.length) throw error
      return { drafts, missing: requested.length - drafts.length, error }
    }
  }
  return { drafts, missing: requested.length - drafts.length }
}

function currentTargetValue(novel: Novel, raw: AiProposal): {
  targetType: StoryStateTargetType
  targetId: string
  parentId?: string
  title: string
  field: StoryStateProposalField
  value: string
} | null {
  const targetType = raw.targetType as StoryStateTargetType
  const field = raw.field as StoryStateProposalField
  const targetId = String(raw.targetId || '')
  if (!['status', 'targetChapter'].includes(field) || !targetId) return null
  if (targetType === 'story_arc') {
    const target = novel.storyArcs?.find(item => item.id === targetId)
    if (!target || field !== 'status') return null
    return { targetType, targetId, title: target.title, field, value: target.status }
  }
  if (targetType === 'arc_node') {
    const parent = novel.storyArcs?.find(arc => arc.id === raw.parentId || arc.nodes.some(node => node.id === targetId))
    const target = parent?.nodes.find(item => item.id === targetId)
    if (!parent || !target) return null
    return {
      targetType, targetId, parentId: parent.id, title: `${parent.title} / ${target.title}`, field,
      value: field === 'status' ? target.status : String(target.targetChapter),
    }
  }
  if (targetType === 'event') {
    const target = novel.eventLog.find(item => item.id === targetId)
    if (!target) return null
    return {
      targetType, targetId, title: target.title, field,
      value: field === 'status' ? (target.status || 'developing') : String(target.targetChapter ?? target.chapterIndex),
    }
  }
  if (targetType === 'chapter_plan') {
    const target = novel.chapterPlans?.find(item => item.id === targetId)
    if (!target || field !== 'status') return null
    return { targetType, targetId, title: target.title, field, value: target.status }
  }
  return null
}

function validStatus(targetType: StoryStateTargetType, value: string): boolean {
  const allowed: Record<StoryStateTargetType, string[]> = {
    story_arc: ['active', 'paused', 'completed', 'abandoned'],
    arc_node: ['pending', 'completed', 'abandoned'],
    event: ['planted', 'developing', 'resolved', 'abandoned'],
    chapter_plan: ['planned', 'active', 'awaiting_review', 'completed', 'archived'],
  }
  return allowed[targetType].includes(value)
}

export function normalizeStoryStateProposalDrafts(
  novel: Novel,
  chapter: Chapter,
  proposals: AiProposal[],
): StoryStateProposalDraft[] {
  const allowedTargets = stateTargets(novel, chapter)
  return proposals.slice(0, 20).flatMap(raw => {
    const target = currentTargetValue(novel, raw)
    if (!target || !targetIsAllowed(allowedTargets, target)) return []
    if (!hasChapterEvidence(chapter.content, String(raw.evidence || ''))) return []
    let newValue = String(raw.newValue ?? '').trim()
    if (target.field === 'status') {
      if (!validStatus(target.targetType, newValue)) return []
    } else {
      const chapterNumber = Math.round(Number(newValue))
      if (!Number.isFinite(chapterNumber) || chapterNumber < 1) return []
      newValue = String(chapterNumber - 1)
    }
    if (newValue === target.value) return []
    return [{
      targetType: target.targetType,
      targetId: target.targetId,
      parentId: target.parentId,
      targetTitle: target.title,
      field: target.field,
      oldValue: target.value,
      newValue,
      reason: compact(String(raw.reason || '章节正文已体现对应变化'), 500),
      evidence: String(raw.evidence || ''),
      chapterSource: bindStoryProposalSource(chapter, String(raw.evidence || '')),
      chapterIndex: chapter.chapterIndex,
      source: 'ai' as const,
    }]
  })
}

export function normalizeStoryPromiseDrafts(
  novel: Novel,
  chapter: Chapter,
  promises: AiStoryPromise[],
): StoryStateProposalDraft[] {
  const arcIds = new Set((novel.storyArcs || []).map(arc => arc.id))
  const seen = new Set<string>()
  return promises.slice(0, 5).flatMap(raw => {
    const title = compact(String(raw.title || ''), 120)
    const description = compact(String(raw.description || ''), 600)
    const evidence = String(raw.evidence || '')
    if (!title || !description || !hasChapterEvidence(chapter.content, evidence)) return []
    const key = title.toLocaleLowerCase()
    if (seen.has(key) || novel.eventLog.some(event => event.type === '伏笔'
      && event.status !== 'abandoned' && event.title.trim().toLocaleLowerCase() === key)
      || novel.storyStateProposals?.some(proposal => proposal.field === 'create' && proposal.status === 'pending'
        && proposal.eventDraft?.title.trim().toLocaleLowerCase() === key)) return []
    seen.add(key)
    const requestedChapter = Number(raw.targetChapter)
    const targetChapter = Number.isInteger(requestedChapter) && requestedChapter > chapter.chapterIndex + 1
      ? requestedChapter - 1 : undefined
    return [{
      targetType: 'event' as const,
      targetId: `draft:${chapter.id}:${title}`.slice(0, 200),
      targetTitle: title,
      field: 'create' as const,
      oldValue: '',
      newValue: 'planted',
      reason: description,
      evidence,
      chapterSource: bindStoryProposalSource(chapter, evidence),
      eventDraft: {
        title, description, evidence, targetChapter,
        characters: stringList(raw.characters, 12),
        relatedArcIds: stringList(raw.relatedArcIds, 8).filter(id => arcIds.has(id)),
      },
      chapterIndex: chapter.chapterIndex,
      source: 'ai' as const,
    }]
  })
}

function stateTargets(novel: Novel, chapter: Chapter) {
  const relevance = (title: string, targetChapter?: number, importance = 3) => (
    (title && chapter.content.includes(title) ? 1000 : 0)
    + (targetChapter === undefined ? 0 : Math.max(0, 80 - Math.abs(targetChapter - chapter.chapterIndex) * 8))
    + importance * 3
  )
  return {
    storyArcs: (novel.storyArcs || []).filter(arc => !['completed', 'abandoned'].includes(arc.status))
      .sort((a, b) => (relevance(b.title, b.nodes.find(node => node.status === 'pending')?.targetChapter, b.importance)
        + (b.nodes.some(node => chapter.content.includes(node.title)) ? 500 : 0))
        - (relevance(a.title, a.nodes.find(node => node.status === 'pending')?.targetChapter, a.importance)
        + (a.nodes.some(node => chapter.content.includes(node.title)) ? 500 : 0)))
      .slice(0, 25).map(arc => ({
      id: arc.id, title: arc.title, status: arc.status, description: compact(arc.description, 140),
      design: formatArcDesign(arc),
      nodes: arc.nodes.filter(node => node.status === 'pending')
        .sort((a, b) => relevance(b.title, b.targetChapter) - relevance(a.title, a.targetChapter))
        .slice(0, 8).map(node => ({
        id: node.id, title: node.title, description: compact(node.description, 100),
        status: node.status, targetChapter: node.targetChapter + 1,
      })),
    })),
    events: (novel.eventLog || []).filter(event => !['resolved', 'abandoned'].includes(event.status || ''))
      .sort((a, b) => relevance(b.title, b.targetChapter, b.importance) - relevance(a.title, a.targetChapter, a.importance)
        || (b.lastProgressChapterIndex ?? b.chapterIndex) - (a.lastProgressChapterIndex ?? a.chapterIndex))
      .slice(0, 50).map(event => ({
      id: event.id, title: event.title, description: compact(event.description, 140),
      status: event.status || 'developing',
      targetChapter: event.targetChapter === undefined ? null : event.targetChapter + 1,
    })),
    chapterPlans: (novel.chapterPlans || []).filter(plan => !['completed', 'archived'].includes(plan.status))
      .sort((a, b) => (relevance(b.title, b.targetChapterStart, b.status === 'awaiting_review' ? 5 : 3)
        + (b.targetChapterStart <= chapter.chapterIndex && b.targetChapterEnd >= chapter.chapterIndex ? 500 : 0))
        - (relevance(a.title, a.targetChapterStart, a.status === 'awaiting_review' ? 5 : 3)
        + (a.targetChapterStart <= chapter.chapterIndex && a.targetChapterEnd >= chapter.chapterIndex ? 500 : 0)))
      .slice(0, 20).map(plan => ({
      id: plan.id, title: plan.title, objective: compact(plan.objective, 180),
      summary: compact(plan.summary, 140), status: plan.status,
      chapters: [plan.targetChapterStart + 1, plan.targetChapterEnd + 1],
    })),
  }
}

function targetIsAllowed(targets: ReturnType<typeof stateTargets>, proposal: Pick<StoryStateProposal, 'targetType' | 'targetId' | 'parentId' | 'field'>): boolean {
  if (proposal.field === 'create') return proposal.targetType === 'event'
  if (proposal.targetType === 'story_arc') return targets.storyArcs.some(item => item.id === proposal.targetId)
  if (proposal.targetType === 'arc_node') return targets.storyArcs.some(arc => (!proposal.parentId || arc.id === proposal.parentId)
    && arc.nodes.some(node => node.id === proposal.targetId))
  if (proposal.targetType === 'event') return targets.events.some(item => item.id === proposal.targetId)
  return targets.chapterPlans.some(item => item.id === proposal.targetId)
}

export function storyStateProposalTargetAllowed(novel: Novel, chapter: Chapter, proposal: StoryStateProposal): boolean {
  return targetIsAllowed(stateTargets(withCurrentStoryEntities(novel, chapter.chapterIndex + 1), chapter), proposal)
}

export function captureStoryStateScanBaseline(novel: Novel, chapter: Chapter): string {
  const current = withCurrentStoryEntities(novel, chapter.chapterIndex + 1)
  return JSON.stringify([novel.id, chapter.id, chapter.chapterIndex, chapter.title, chapter.content,
    getCurrentChapterSummary(chapter), stateTargets(current, chapter), current.storyArcs, current.eventLog, current.chapterPlans])
}

export async function generateStoryStateProposalDrafts(
  novel: Novel,
  chapter: Chapter,
  model: ModelConfig,
  activityParentId?: string,
  signal?: AbortSignal,
): Promise<StoryStateProposalDraft[]> {
  chapter = JSON.parse(JSON.stringify(chapter)) as Chapter
  novel = JSON.parse(JSON.stringify(withCurrentStoryEntities(novel, chapter.chapterIndex + 1))) as Novel
  const chapterText = chapter.content.length > 12000
    ? `${chapter.content.slice(0, 7000)}\n\n【中段省略，仅根据展示的正文原句提出提案】\n\n${chapter.content.slice(-5000)}`
    : chapter.content
  const result = await callAI({
    model,
    skillTask: 'analysis', novelId: novel.id,
    activityParentId,
    signal,
    noAutomaticRetry: true,
    maxTokens: 2200,
    messages: [{
      role: 'system',
      content: '你是小说连续性维护编辑。只根据正文明确证据提出变更，不直接修改数据。只输出严格 JSON。',
    }, {
      role: 'user',
      content: `检查第 ${chapter.chapterIndex + 1} 章是否完成或推进了已登记目标，并找出首次埋下、需要跨章节兑现的期待。提出最少量的变更。

【正文】
${chapterText}

【章节总结】
${getCurrentChapterSummary(chapter) || '暂无有效摘要，以正文为准'}

【允许修改的目标；targetId 必须来自这里】
${JSON.stringify(stateTargets(novel, chapter))}

规则：
1. field 只允许 status 或 targetChapter。
2. targetChapter 输出从 1 开始的新章节号；只有原预计章节明显失效时才调整。
3. arc_node 完成必须有正文已发生的直接证据；event resolved 必须真正解决；chapter_plan completed 必须覆盖目标已完成。awaiting_review 表示对应章节写完但目标尚未核对，不能仅因章节写完就判定完成。
4. 不确定就不输出。现有目标只允许状态或预计章节变更。
5. 每条 evidence 必须是正文连续出现的原句（至少 4 字），不能概括或引用章节总结。没有原句就不要提议。
6. newPromises 仅记录尚未登记的新长线悬念或承诺，不记录流水事件。relatedArcIds 只能来自已有弧线；无法确定预计章节就省略 targetChapter。

输出：
{"proposals":[{"targetType":"story_arc|arc_node|event|chapter_plan","targetId":"id","parentId":"弧线id，仅arc_node需要","field":"status|targetChapter","newValue":"新状态或章节号","reason":"为什么要改","evidence":"正文原句"}],"newPromises":[{"title":"期待名称","description":"读者期待什么、以后如何兑现","evidence":"正文原句","characters":["角色名"],"relatedArcIds":["弧线id"],"targetChapter":20}]}`,
    }],
  })
  assertStructuredOutputComplete(result, '故事状态扫描')
  signal?.throwIfAborted()
  const parsed = parseAiJsonObject<{ proposals?: AiProposal[]; newPromises?: AiStoryPromise[] }>(result.content)
  if (!parsed || !Array.isArray(parsed.proposals) || !Array.isArray(parsed.newPromises)) throw new Error('故事状态扫描结果不完整，请重试。')
  return [
    ...normalizeStoryStateProposalDrafts(novel, chapter, Array.isArray(parsed?.proposals) ? parsed!.proposals! : []),
    ...normalizeStoryPromiseDrafts(novel, chapter, Array.isArray(parsed?.newPromises) ? parsed!.newPromises! : []),
  ]
}

export function formatChapterPlan(plan: ChapterPlan, novel: Novel, rawTitle = false): string {
  if (plan.outline) return formatChapterOutline(plan, novel, rawTitle)
  const labels: Record<ChapterPlanHorizon, string> = { next: '下一章', near: '近期', far: '远期' }
  const range = plan.targetChapterStart === plan.targetChapterEnd
    ? `第${plan.targetChapterStart + 1}章`
    : `第${plan.targetChapterStart + 1}-${plan.targetChapterEnd + 1}章`
  const beats = plan.beats.length ? `\n节拍：${plan.beats.join('；')}` : ''
  return `• [${labels[plan.horizon]} / ${range}] ${rawTitle ? plan.title : chapterTitleForDisplay(plan.title, plan.targetChapterStart, '未命名')}\n目标：${plan.objective}\n${plan.summary}${beats}`
}

export function formatChapterPlanContext(novel: Novel, chapterIndex: number, rawTitle = false): string {
  const available = (novel.chapterPlans || [])
    .filter(plan => !['completed', 'archived', 'awaiting_review'].includes(plan.status))
    .sort((a, b) => a.targetChapterStart - b.targetChapterStart || a.targetChapterEnd - b.targetChapterEnd)
  const selected: ChapterPlan[] = []
  const add = (plan?: ChapterPlan) => {
    if (plan && !selected.some(item => item.id === plan.id)) selected.push(plan)
  }
  available.filter(plan => plan.targetChapterStart <= chapterIndex && plan.targetChapterEnd >= chapterIndex).forEach(add)
  for (const horizon of ['next', 'near', 'far'] as ChapterPlanHorizon[]) {
    add(available.find(plan => plan.horizon === horizon && plan.targetChapterEnd >= chapterIndex
      && (horizon !== 'next' || plan.targetChapterStart <= chapterIndex)))
  }
  return [...selected.slice(0, 6).map(plan => formatChapterPlan(plan, novel, rawTitle)),
    formatWithheldRevealContext(novel, chapterIndex + 1)].filter(Boolean).join('\n')
}
