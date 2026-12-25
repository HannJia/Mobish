/**
 * Agent 连接（MCP）的工具执行。主进程只管协议、令牌和授权快照，每次调用都转到这里，
 * 用界面里现有的作品数据和保存流程执行。工具名和参数定义见 app-main/mcpService.cjs。
 *
 * 保密规则和 AI 写作一致：伏笔真相、保密设定只在 get_chapter_plan 读到作者允许的章节起才给，其余工具一律不给。
 */
import type { Chapter, Novel } from '@/types/novel'
import type { CreationDraft } from '@/types/reconstruction'
import type { AgentGrant, AgentToolCall, AgentToolReply } from '@/types/agent'
import { buildChapterGuidance } from './context'
import { foreshadowTruthNote, formatSecretSettingsContext } from './storySecrets'
import { withCurrentStoryEntities } from './effectiveStory'
import { getCurrentChapterSummary } from './derivedSources'
import { customFieldLines, isCharacterFieldVisible } from './characterFields'
import { contractContent } from './storyContract'
import { sha256 } from './cloudSyncModel'
import { wordTargetText } from '@/utils/format'

export interface AgentCharacterProposal { name: string; gender?: '男' | '女'; identity?: string; personality?: string; description?: string; evidence?: string }
export interface AgentEventProposal { title: string; type: '主线' | '支线' | '伏笔' | '转折' | '战斗' | '其他'; description: string; characters?: string[]; evidence?: string }

export interface AgentToolDeps {
  novels(): Novel[]
  creationDraft(novelId: string): CreationDraft | undefined
  /** 作者此刻在写作台打开的章节 */
  openChapterId(): string | undefined
  writeChapter(input: { novelId: string; chapterId?: string; title?: string; content: string }): Promise<Chapter>
  addQuickNote(text: string): Promise<void>
  proposeCandidates(input: { novelId: string; chapterId: string; characters: AgentCharacterProposal[]; events: AgentEventProposal[] }): Promise<number>
}

const STATUS_LABELS: Record<Chapter['status'], string> = {
  draft: '草稿', writing: '写作中', completed: '已完成', reviewed: '已审校', finalized: '已定稿', locked: '已锁定',
}
const OUTLINE_LIMIT = 20000
const READ_LIMIT = 20000

class AgentToolError extends Error {}
const fail = (message: string): never => { throw new AgentToolError(message) }

function text(value: unknown, field: string, max = 200000, optional = false): string {
  if (value === undefined && optional) return ''
  if (typeof value !== 'string') return fail(`参数 ${field} 必须是文字。`)
  if (value.length > max) return fail(`参数 ${field} 太长。`)
  return value
}
function positiveInt(value: unknown, field: string, optional = false): number | undefined {
  if (value === undefined && optional) return undefined
  if (!Number.isSafeInteger(value) || (value as number) < 1) return fail(`参数 ${field} 必须是从 1 开始的整数。`)
  return value as number
}

function sortedChapters(novel: Novel): Chapter[] {
  return [...novel.chapters].sort((a, b) => a.chapterIndex - b.chapterIndex)
}

function grantFor(call: AgentToolCall, novelId: string): AgentGrant {
  const grant = call.grants[novelId]
  return { read: grant?.read === true || grant?.write === true, write: grant?.write === true }
}

/** 没授权的作品和不存在的作品回答一样，不让 Agent 探出作者还有哪些书。 */
function workFor(call: AgentToolCall, deps: AgentToolDeps, need: 'read' | 'write'): Novel {
  const workId = text(call.args.work_id, 'work_id', 200)
  const novel = deps.novels().find(item => item.id === workId && item.status !== 'trash')
  const grant = grantFor(call, workId)
  if (!novel || !grant.read) return fail('找不到这部作品，或作者没有授权你读取。先用 list_works 看能用哪些作品。')
  if (need === 'write' && !grant.write) return fail(`作者没有授权你写入《${novel.title}》。只能读取。`)
  return novel
}

function chapterAt(novel: Novel, number: number): Chapter {
  const chapter = sortedChapters(novel)[number - 1]
  return chapter || fail(`《${novel.title}》只有 ${novel.chapters.length} 章，没有第 ${number} 章。`)
}

function json(value: unknown): string { return JSON.stringify(value, null, 2) }

function listWorks(call: AgentToolCall, deps: AgentToolDeps): AgentToolReply {
  const works = deps.novels()
    .filter(novel => novel.status !== 'trash' && grantFor(call, novel.id).read)
    .map(novel => {
      const grant = grantFor(call, novel.id)
      return { work_id: novel.id, title: novel.title, genre: [novel.genreLabel, novel.subGenreLabel].filter(Boolean).join(' / '),
        chapters: novel.chapters.length, words: novel.currentWordCount, can_read: grant.read, can_write: grant.write }
    })
  return {
    text: works.length ? json(works) : '作者还没有给你授权任何作品。请作者在墨笔生花「设置 → Agent 连接」里勾选作品。',
    summary: `列出 ${works.length} 部作品`,
  }
}

async function workOverview(call: AgentToolCall, deps: AgentToolDeps): Promise<AgentToolReply> {
  const novel = workFor(call, deps, 'read')
  const draft = deps.creationDraft(novel.id)
  const { characterFields: _hidden, ...settings } = novel.settings
  const outline = novel.outline || ''
  const chapters = await Promise.all(sortedChapters(novel).map(async chapter => ({
    chapter_id: chapter.id,
    number: chapter.chapterIndex + 1,
    title: chapter.title,
    status: STATUS_LABELS[chapter.status] || chapter.status,
    status_code: chapter.status,
    words: chapter.wordCount,
    has_text: Boolean(chapter.content.trim()),
    updated_at: chapter.updatedAt,
    content_hash: await sha256(new TextEncoder().encode(chapter.content)),
  })))
  const overview = {
    work_id: novel.id,
    title: novel.title,
    genre: [novel.genreLabel, novel.subGenreLabel].filter(Boolean).join(' / '),
    tags: novel.tags,
    target_words: wordTargetText(novel.targetWordCountMin, novel.targetWordCountMax, '万字') || undefined,
    synopsis: novel.synopsis,
    writing_style: novel.writingStyle,
    contract: draft?.contract ? contractContent(draft.contract) : undefined,
    settings,
    outline: outline.length > OUTLINE_LIMIT ? outline.slice(0, OUTLINE_LIMIT) + `\n（总纲共 ${outline.length} 字，后面省略）` : outline,
    volumes: [...novel.volumes].sort((a, b) => a.volumeIndex - b.volumeIndex)
      .map(volume => ({ number: volume.volumeIndex + 1, title: volume.title, summary: volume.summary, estimated_chapters: volume.estimatedChapters })),
    chapters,
  }
  return { text: json(overview), summary: `读《${novel.title}》概况` }
}

function chapterPlan(call: AgentToolCall, deps: AgentToolDeps): AgentToolReply {
  const novel = workFor(call, deps, 'read')
  const number = positiveInt(call.args.chapter_number, 'chapter_number')!
  // 规划可以写在还没建出来的章节上：章号超出现有章数一章以内也给细纲。
  if (number > novel.chapters.length + 1) chapterAt(novel, number)
  const guidance = buildChapterGuidance(novel, number - 1, deps.creationDraft(novel.id))
  const truths = (novel.eventLog || [])
    // 和写作上下文同一套筛选：全书规划里待推进的伏笔，加上前面章节埋下、还没回收的伏笔。
    .filter(event => event.type === '伏笔' && (event.chapterIndex < 0
      ? event.status === 'planted' || event.status === 'developing'
      : event.chapterIndex < number - 1 && !['resolved', 'abandoned', 'unverified'].includes(event.status || '')))
    .map(event => ({ event, note: foreshadowTruthNote(event, number) }))
    .filter(row => row.note)
    .map(row => `• ${row.event.title}${row.note}`)
  const sections = [
    `《${novel.title}》第 ${number} 章`,
    guidance ? `【细纲与规划（作者已确认；「本章不得揭露」的内容不要在本章写出）】\n${guidance}` : '【细纲与规划】这一章还没有细纲。',
    formatSecretSettingsContext(novel, number),
    truths.length ? `【伏笔真相（作者允许从本章起使用；按剧情需要自然呈现，不要一次说破）】\n${truths.join('\n')}` : '',
  ].filter(Boolean)
  return { text: sections.join('\n\n'), summary: `读《${novel.title}》第 ${number} 章细纲` }
}

function readChapter(call: AgentToolCall, deps: AgentToolDeps): AgentToolReply {
  const novel = workFor(call, deps, 'read')
  const number = positiveInt(call.args.chapter_number, 'chapter_number')!
  const chapter = chapterAt(novel, number)
  const offset = call.args.offset === undefined ? 0 : Number.isSafeInteger(call.args.offset) && (call.args.offset as number) >= 0
    ? call.args.offset as number : fail('参数 offset 必须是不小于 0 的整数。')
  const max = call.args.max_chars === undefined ? READ_LIMIT : Math.min(READ_LIMIT, positiveInt(call.args.max_chars, 'max_chars')!)
  const content = chapter.content
  const part = content.slice(offset, offset + max)
  const rest = content.length - offset - part.length
  const summary = getCurrentChapterSummary(chapter)
  return {
    text: [
      `《${novel.title}》第 ${number} 章《${chapter.title || '未命名'}》 · ${STATUS_LABELS[chapter.status] || chapter.status} · 共 ${content.length} 字`,
      summary ? `【摘要】${summary}` : '',
      content.trim() ? `【正文（第 ${offset + 1}–${offset + part.length} 字）】\n${part}` : '【正文】这一章还没有正文。',
      rest > 0 ? `（后面还有 ${rest} 字，用 offset=${offset + part.length} 接着读）` : '',
    ].filter(Boolean).join('\n\n'),
    summary: `读《${novel.title}》第 ${number} 章正文`,
  }
}

function codex(call: AgentToolCall, deps: AgentToolDeps): AgentToolReply {
  const novel = workFor(call, deps, 'read')
  const section = call.args.section === undefined ? 'all' : ['all', 'characters', 'events'].includes(call.args.section as string)
    ? call.args.section as string : fail('参数 section 只能是 all、characters 或 events。')
  const asOfChapter = positiveInt(call.args.as_of_chapter, 'as_of_chapter', true)
  const current = withCurrentStoryEntities(novel, asOfChapter)
  const visible = (key: Parameters<typeof isCharacterFieldVisible>[1]) => isCharacterFieldVisible(novel.settings, key)
  const characters = current.characters
    .filter(character => asOfChapter === undefined || character.firstAppearChapter < asOfChapter)
    .map(character => ({
    character_id: character.id,
    name: character.name,
    has_avatar: character.avatarOff !== true && Boolean(character.avatarImage || character.avatarId || character.autoAvatarId),
    ...(visible('aliases') && character.aliases?.length ? { aliases: character.aliases } : {}),
    ...(character.gender ? { gender: character.gender === 'male' ? '男' : '女' } : {}),
    ...(visible('identity') && character.identity ? { identity: character.identity } : {}),
    ...(visible('personality') && character.personality ? { personality: character.personality } : {}),
    ...(visible('powerLevel') && character.powerLevel ? { power_level: character.powerLevel } : {}),
    ...(visible('faction') && character.faction ? { faction: character.faction } : {}),
    ...(visible('status') ? { status: character.status } : {}),
    ...(visible('description') && character.description ? { description: character.description } : {}),
    first_chapter: character.firstAppearChapter + 1,
    ...(customFieldLines(novel.settings, character).length ? { custom: customFieldLines(novel.settings, character) } : {}),
  }))
  const events = (current.eventLog || [])
    .filter(event => asOfChapter === undefined || event.chapterIndex < 0 || event.chapterIndex < asOfChapter)
    .map(event => ({
    event_id: event.id,
    title: event.title, type: event.type, status: event.status,
    chapter: event.chapterIndex < 0 ? '全书规划' : event.chapterIndex + 1,
    description: event.description,
    ...(event.characters?.length ? { characters: event.characters } : {}),
    }))
  const result = section === 'characters' ? { characters } : section === 'events' ? { events } : { characters, events }
  return { text: json(result), summary: `读《${novel.title}》典籍` }
}

async function chapterRevision(call: AgentToolCall, deps: AgentToolDeps): Promise<AgentToolReply> {
  const novel = workFor(call, deps, 'read')
  const number = positiveInt(call.args.chapter_number, 'chapter_number')!
  const chapter = chapterAt(novel, number)
  const asOfChapter = chapter.chapterIndex + 1
  const plan = (novel.chapterPlans || []).find(item => item.chapterId === chapter.id
    || (item.targetChapterStart <= chapter.chapterIndex && item.targetChapterEnd >= chapter.chapterIndex))
  const current = withCurrentStoryEntities(novel, asOfChapter)
  const visibleEvents = (current.eventLog || [])
    .filter(event => event.chapterIndex < 0 || event.chapterIndex < asOfChapter)
    .map(event => ({ id: event.id, chapterIndex: event.chapterIndex, title: event.title, type: event.type,
      status: event.status, description: event.description, characters: event.characters }))
  const visibleCharacters = current.characters
    .filter(character => character.firstAppearChapter < asOfChapter)
    .map(character => ({ id: character.id, name: character.name,
    firstAppearChapter: character.firstAppearChapter, status: character.status, identity: character.identity,
    personality: character.personality, description: character.description, relationships: character.relationships }))
  const outlineValue = plan || null
  const [contentHash, outlineHash, codexHash] = await Promise.all([
    sha256(new TextEncoder().encode(chapter.content)),
    sha256(new TextEncoder().encode(JSON.stringify(outlineValue))),
    sha256(new TextEncoder().encode(JSON.stringify({ characters: visibleCharacters, events: visibleEvents }))),
  ])
  return { text: json({
    work_id: novel.id,
    chapter_id: chapter.id,
    chapter_number: number,
    status_code: chapter.status,
    updated_at: chapter.updatedAt,
    content: { revision: chapter.updatedAt, hash: contentHash },
    outline: { revision: plan?.updatedAt || null, hash: outlineHash },
    codex: { revision: novel.updatedAt, hash: codexHash, as_of_chapter: number },
  }), summary: `读《${novel.title}》第 ${number} 章版本标记` }
}

function searchWork(call: AgentToolCall, deps: AgentToolDeps): AgentToolReply {
  const novel = workFor(call, deps, 'read')
  const query = text(call.args.query, 'query', 100)
  if (!query.trim()) fail('参数 query 不能为空。')
  const limit = call.args.max_results === undefined ? 20 : Math.min(50, positiveInt(call.args.max_results, 'max_results')!)
  const hits: Array<{ chapter: number; title: string; position: number; context: string }> = []
  let total = 0
  sortedChapters(novel).forEach((chapter, index) => {
    let from = 0
    for (;;) {
      const at = chapter.content.indexOf(query, from)
      if (at < 0) break
      total++
      if (hits.length < limit) {
        hits.push({ chapter: index + 1, title: chapter.title, position: at + 1,
          context: chapter.content.slice(Math.max(0, at - 40), at + query.length + 40).replace(/\s+/g, ' ') })
      }
      from = at + query.length
    }
  })
  return {
    text: total ? json({ query, total, shown: hits.length, hits }) : `全书正文里没有找到「${query}」。`,
    summary: `在《${novel.title}》里查找，命中 ${total} 处`,
  }
}

async function writeChapter(call: AgentToolCall, deps: AgentToolDeps): Promise<AgentToolReply> {
  const novel = workFor(call, deps, 'write')
  const content = text(call.args.content, 'content', 200000)
  if (!content.trim()) fail('正文不能为空。')
  const title = text(call.args.title, 'title', 60, true).replace(/^第\s*[0-9零一二三四五六七八九十百千]+\s*章\s*/, '').trim()
  const number = positiveInt(call.args.chapter_number, 'chapter_number', true)
  const chapters = sortedChapters(novel)
  let target: Chapter | undefined
  if (number !== undefined && number <= chapters.length) {
    target = chapters[number - 1]
    if (target.content.trim()) fail(`第 ${number} 章已经有正文，一期不能覆盖已有正文。请写到新章节（chapter_number 不填或填 ${chapters.length + 1}）。`)
    if (target.status === 'locked') fail(`第 ${number} 章已被作者锁定。`)
    if (deps.openChapterId() === target.id) fail(`作者正在写作台打开第 ${number} 章，请换一章，或请作者先切到别的章节。`)
  } else if (number !== undefined && number > chapters.length + 1) {
    fail(`《${novel.title}》现在有 ${chapters.length} 章，新章节只能是第 ${chapters.length + 1} 章。`)
  }
  const saved = await deps.writeChapter({ novelId: novel.id, chapterId: target?.id, title: title || undefined, content })
  const savedNumber = sortedChapters(deps.novels().find(item => item.id === novel.id) || novel).findIndex(item => item.id === saved.id) + 1
  return {
    text: `已写入《${novel.title}》第 ${savedNumber} 章《${saved.title || '未命名'}》，共 ${saved.wordCount} 字。作者可以在写作台查看和修改；不要的话，作者可以删掉这一章（删除的章节能在章节管理里找回）。`,
    summary: `写入第 ${savedNumber} 章（${saved.wordCount} 字）`,
  }
}

async function quickNote(call: AgentToolCall, deps: AgentToolDeps): Promise<AgentToolReply> {
  if (!call.quickNotes) fail('作者没有允许你写灵感速记。')
  const note = text(call.args.text, 'text', 5000)
  if (!note.trim()) fail('速记内容不能为空。')
  await deps.addQuickNote(note)
  return { text: '已记进作者的「灵感速记」。', summary: '写一条灵感速记' }
}

function proposals<T>(value: unknown, field: string, check: (row: Record<string, unknown>) => T): T[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 20) return fail(`参数 ${field} 必须是不超过 20 项的列表。`)
  return value.map(row => row && typeof row === 'object' && !Array.isArray(row) ? check(row as Record<string, unknown>) : fail(`参数 ${field} 的每一项都必须是对象。`))
}

async function proposeCandidates(call: AgentToolCall, deps: AgentToolDeps): Promise<AgentToolReply> {
  const novel = workFor(call, deps, 'write')
  const number = positiveInt(call.args.chapter_number, 'chapter_number')!
  const chapter = chapterAt(novel, number)
  if (!chapter.content.trim()) fail(`第 ${number} 章还没有正文，候选要依据已有正文提交。`)
  if (chapter.status === 'locked') fail(`第 ${number} 章已被作者锁定。`)
  const characters = proposals(call.args.characters, 'characters', row => ({
    name: text(row.name, 'name', 40).trim() || fail('人物名字不能为空。'),
    gender: row.gender === undefined ? undefined : row.gender === '男' || row.gender === '女' ? row.gender : fail('gender 只能是「男」或「女」。'),
    identity: text(row.identity, 'identity', 200, true), personality: text(row.personality, 'personality', 200, true),
    description: text(row.description, 'description', 1000, true), evidence: text(row.evidence, 'evidence', 500, true),
  } as AgentCharacterProposal))
  const types = ['主线', '支线', '伏笔', '转折', '战斗', '其他']
  const events = proposals(call.args.events, 'events', row => ({
    title: text(row.title, 'title', 60).trim() || fail('事件标题不能为空。'),
    type: types.includes(row.type as string) ? row.type : fail('事件类型只能是 主线、支线、伏笔、转折、战斗、其他。'),
    description: text(row.description, 'description', 1000),
    characters: row.characters === undefined ? [] : Array.isArray(row.characters) && row.characters.length <= 20
      ? row.characters.map(name => text(name, 'characters', 40)) : fail('characters 必须是名字列表。'),
    evidence: text(row.evidence, 'evidence', 500, true),
  } as AgentEventProposal))
  if (!characters.length && !events.length) fail('没有要提交的候选。')
  const saved = await deps.proposeCandidates({ novelId: novel.id, chapterId: chapter.id, characters, events })
  const skipped = characters.length + events.length - saved
  return {
    text: `已提交 ${saved} 条候选到《${novel.title}》的「审校 → 待确认」，作者确认后才写进典籍。${skipped > 0 ? `另有 ${skipped} 条和已有记录重复，没有再提交。` : ''}`,
    summary: `提交第 ${number} 章 ${saved} 条候选`,
  }
}

export async function runAgentTool(call: AgentToolCall, deps: AgentToolDeps): Promise<AgentToolReply> {
  if (!call || typeof call.tool !== 'string' || !call.args || typeof call.args !== 'object' || !call.grants || typeof call.grants !== 'object') {
    fail('调用格式无效。')
  }
  switch (call.tool) {
    case 'list_works': return listWorks(call, deps)
    case 'get_work_overview': return workOverview(call, deps)
    case 'get_chapter_plan': return chapterPlan(call, deps)
    case 'read_chapter': return readChapter(call, deps)
    case 'get_codex': return codex(call, deps)
    case 'get_chapter_revision': return chapterRevision(call, deps)
    case 'search_work': return searchWork(call, deps)
    case 'write_chapter': return writeChapter(call, deps)
    case 'add_quick_note': return quickNote(call, deps)
    case 'propose_candidates': return proposeCandidates(call, deps)
    default: return fail(`没有叫 ${call.tool} 的工具。`)
  }
}
