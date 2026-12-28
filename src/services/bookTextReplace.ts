import type { Character, Chapter, ChapterPlan, DataPanelItem, EventLogEntry, Novel, StoryArc, StoryArcNode, Volume } from '@/types/novel'
import type { CanonMutationRecord, CreationDraft, ScenePlan, StructuredChapterPlan, VolumeOutline } from '@/types/reconstruction'
import { replaceFieldOccurrences } from './replaceOccurrences'
import { getCharacterStateSnapshot } from './reconstructionCharacterState'
import { projectEventCausality } from './eventCausality'
import { getEntityHistory } from './entityProvenance'
import { projectStoryTime } from './storyTime'
import { STORY_CLOCK_SOURCE } from './dataPanel'

export type BookTextArea = 'outline' | 'contract' | 'volume' | 'plan' | 'chapter' | 'character' | 'story' | 'data'
export interface BookTextPlace {
  key: string
  area: BookTextArea
  label: string
  before: string
  after: string
  count: number
  separable: boolean
  copies: Array<{ key: string; before: string; after: string }>
}

export interface BookTextEdit {
  key: string
  copies: ReadonlyArray<{ key: string; expected: string; next: string }>
}

type Owner = ['novel', Novel] | ['draft', CreationDraft] | ['volume', Volume] | ['draftVolume', VolumeOutline]
  | ['plan', ChapterPlan] | ['draftPlan', StructuredChapterPlan] | ['scene', ScenePlan] | ['chapter', Chapter]
  | ['character', Character] | ['event', EventLogEntry] | ['arc', StoryArc] | ['node', StoryArcNode] | ['panel', DataPanelItem]

interface Slot {
  key: string
  text: string
  write: (text: string) => void
  owner: Owner
  field: string
}
interface Group { area: BookTextArea; label: string; slots: Slot[] }
type Labels<T> = { [K in keyof T as T[K] extends string | string[] | undefined ? K : never]?: string }
type Link = string | ((text: string) => string | undefined)
const path = (kind: Owner[0], id: string) => kind + '/' + encodeURIComponent(id)

function bookTextIndex(novel: Novel, draft: CreationDraft | undefined, keys?: string[]) {
  // 改名后可能出现同名。保存和撤销只按预览时记下的实际位置读写。
  const roots = keys && new Set(keys.map(key => key.split('/', 2).join('/')))
  const groups = new Map<string, Group>()
  const names = new Map<string, string | undefined>()
  function bind(name: string, key: string) {
    const text = name.trim()
    if (text) names.set(text, names.has(text) ? undefined : key)
  }
  const ids = new Set(novel.characters.map(person => person.id))
  for (const person of novel.characters) {
    const base = path('character', person.id)
    bind(person.name, base + '/name')
    person.aliases.forEach((name, i) => bind(name, base + '/aliases/' + i))
  }
  const byName = (name: string) => names.get(name.trim())

  // 只登记当前可替换的栏位。预览、保存、撤销共用同一份定位规则。
  function section(area: BookTextArea, owner: Owner, prefix: string) {
    const root = path(owner[0], owner[1].id)
    return function fields<T extends object>(row: T, labels: Labels<T>, sub = '', links: Record<string, Link> = {}) {
      if (roots && !roots.has(root)) return
      for (const [field, label] of Object.entries(labels) as [string, string][]) {
        const value = row[field as keyof T] as string | string[] | undefined
        if (value === undefined) continue
        const name = [sub, encodeURIComponent(field)].filter(Boolean).join('/')
        const link = links[field]
        function add(text: string, write: Slot['write'], index?: number) {
          const suffix = index === undefined ? '' : '/' + index
          const key = root + '/' + name + suffix
          const shared = typeof link === 'function' ? link(text) : link && link + suffix
          const location = roots ? key : (shared ?? key)
          const title = [prefix, label].filter(Boolean).join(' · ') + (index === undefined ? '' : ' ' + (index + 1))
          const slot = { key, text, write, owner, field: name.split('/')[0] }
          const group = groups.get(location)
          if (!group) groups.set(location, { area, label: title, slots: [slot] })
          else group.slots.push(slot)
        }
        if (Array.isArray(value)) value.forEach((text, i) => {
          if (owner[0] === 'event' && field === 'characters' && ids.has(text)) return
          add(text, next => { value[i] = next }, i)
        })
        else add(value, next => { Object.assign(row, { [field]: next }) })
      }
    }
  }

  const book = path('novel', novel.id)
  const settings = novel.settings
  const outline = section('outline', ['novel', novel], '')
  outline(novel, { title: '书名', synopsis: '作品简介', outline: '总纲', tags: '作品标签' })
  outline(settings.worldBuilding, { socialStructure: '社会结构',
    techLevel: '科技水平', specialRules: '世界规则' }, 'settings/worldBuilding')
  outline(settings.powerSystem, { systemName: '力量体系', levelHierarchy: '等级划分', combatStyleDesc: '战斗风格',
    auxiliarySystems: '辅助体系' }, 'settings/powerSystem')
  outline(settings.coreConflict, { mainVillain: '主要反派', factionConflicts: '势力冲突', coreSuspense: '核心悬念' }, 'settings/coreConflict')
  outline(settings.romance, { toneChanges: '基调变化',
    emotionalConflict: '感情冲突' }, 'settings/romance')
  outline(settings, { otherSettings: '其他设定' }, 'settings')

  if (draft) {
    const contract = section('contract', ['draft', draft], '故事契约')
    contract(draft.contract, { title: '书名', genre: '类型', subGenre: '子类型', audience: '读者', pacingDirection: '节奏',
      pointOfView: '视角', tense: '时态', styleDirection: '文风', coreTheme: '主题', readerPromise: '读者承诺',
      protagonistPremise: '主角设定', protagonistGoal: '主角目标', protagonistFear: '主角恐惧', centralConflict: '主要矛盾',
      endingDirection: '结局方向', romanceDirection: '感情线', worldRules: '世界规则', forbiddenTopics: '禁用内容',
      authorPreferences: '创作偏好' }, 'contract', { title: book + '/title',
      worldRules: () => book + '/settings/worldBuilding/specialRules' })
    if (draft.contract.storyTimeOrigin) contract(draft.contract.storyTimeOrigin, { label: '故事起点' }, 'contract/storyTimeOrigin')
    const selected = draft.skeletons.find(row => row.id === draft.selectedSkeletonId)
    if (selected) {
      const skeleton = section('contract', ['draft', draft], '故事骨架')
      const base = 'skeletons/' + encodeURIComponent(selected.id)
      skeleton(selected, { title: '标题', premise: '故事前提', logline: '一句话主线', promise: '读者承诺', ending: '结局' }, base)
      selected.beats.forEach((beat, i) => {
        const part = '节点 ' + (i + 1)
        skeleton(beat, { title: part + ' 标题', description: part + ' 内容', targetRange: part + ' 范围' }, base + '/' + encodeURIComponent(beat.id))
      })
    }
  }
  section('contract', ['novel', novel], '')(settings.coreConflict, { mainConflict: '主要矛盾' }, 'settings/coreConflict',
    { mainConflict: () => draft && path('draft', draft.id) + '/contract/centralConflict' })

  const volumes = new Map(draft?.volumes.map(row => [row.id, row]))
  function volumeCopy(row: VolumeOutline, title: string, base: string) {
    section('volume', ['draftVolume', row], title)(row, { title: '标题', objective: '概要', conflict: '关键转折',
      openingState: '开场状态', midpointChange: '中段变化', endingState: '人物变化' }, '', {
      title: base + '/title', objective: base + '/summary', conflict: base + '/keyTurningPoints',
      midpointChange: base + '/keyTurningPoints', endingState: base + '/characterChanges',
    })
  }
  for (const volume of [...novel.volumes].sort((a, b) => a.volumeIndex - b.volumeIndex)) {
    const title = '第 ' + (volume.volumeIndex + 1) + ' 卷'
    const add = section('volume', ['volume', volume], title)
    add(volume, { title: '标题', theme: '主题', summary: '概要', keyTurningPoints: '关键转折', characterChanges: '人物变化' })
    const copy = volumes.get('volume:' + volume.id)
    if (copy) {
      volumeCopy(copy, title, path('volume', volume.id))
      volumes.delete(copy.id)
    }
    volume.stages?.forEach((stage, i) => add(stage, { title: '阶段 ' + (i + 1) + ' 标题', endChange: '阶段 ' + (i + 1) + ' 结尾变化' },
      'stages/' + encodeURIComponent(stage.id)))
  }
  for (const row of volumes.values()) volumeCopy(row, '分卷 · ' + row.title, path('draftVolume', row.id))

  const plans = new Map<string, { number: number; plan?: ChapterPlan; copy?: StructuredChapterPlan }>()
  for (const plan of novel.chapterPlans || []) if (plan.status !== 'archived') {
    plans.set('chapter-plan:' + plan.id, { number: plan.targetChapterStart + 1, plan })
  }
  for (const copy of draft?.chapterPlans || []) if (copy.status !== 'archived' && copy.approval !== 'rejected') {
    const pair = plans.get(copy.id)
    if (pair) pair.copy = copy
    else plans.set(copy.id, { number: copy.number, copy })
  }
  const scenes = new Map(draft?.scenePlans.filter(row => row.approval === 'approved').map(row => [row.id, row]))
  for (const { number, plan, copy } of [...plans.values()].sort((a, b) => a.number - b.number)) {
    const title = '第 ' + number + ' 章章纲'
    const base = plan ? path('plan', plan.id) : path('draftPlan', copy!.id)
    if (plan) {
      const add = section('plan', ['plan', plan], title)
      add(plan, { title: '标题', objective: '目标', summary: '概要', beats: '要点' })
      if (plan.outline) {
        add(plan.outline, { plot: '剧情', keyEvents: '关键事件', endingState: '章末状态', mustHappen: '必须发生' },
          'outline', { plot: base + '/summary', keyEvents: base + '/beats' })
        plan.outline.withheldReveals.forEach((row, i) => add(row, { content: '暂缓揭露 ' + (i + 1) }, 'outline/withheldReveals/' + i))
      }
    }
    if (!copy) continue
    section('plan', ['draftPlan', copy], title)(copy, { title: '标题', objective: '目标', conflict: '概要', openingState: '开场状态',
      endingState: '章末悬念', requiredEvents: '要点', prohibitedReveals: '禁止揭露', characterChangeNotes: '人物变化' }, '',
    { title: base + '/title', objective: base + '/objective', conflict: base + '/summary', requiredEvents: base + '/beats' })
    for (const id of copy.scenePlanIds) {
      const scene = scenes.get(id)
      if (scene) section('plan', ['scene', scene], title + ' · 场景 ' + scene.order)(scene, {
        title: '标题', purpose: '目的', conflict: '冲突', requiredActions: '必须动作', informationChanges: '信息变化', outputState: '结束状态',
      })
    }
  }

  for (const chapter of [...novel.chapters].sort((a, b) => a.chapterIndex - b.chapterIndex)) {
    const add = section('chapter', ['chapter', chapter], '第 ' + (chapter.chapterIndex + 1) + ' 章')
    if (chapter.status === 'locked') continue
    add(chapter, { title: '标题', summary: '总结' })
    chapter.sceneNotes?.forEach((note, i) => add(note, { title: '场景笔记 ' + (i + 1) + ' 标题', content: '场景笔记 ' + (i + 1) },
      'sceneNotes/' + encodeURIComponent(note.id)))
  }

  const custom = settings.characterFields?.custom || []
  for (const person of novel.characters) {
    const add = section('character', ['character', person], '人物 · ' + person.name)
    add(person, { name: '姓名', aliases: '别名', identity: '身份', personality: '性格', powerLevel: '实力',
      faction: '势力', description: '描述', events: '关键事件' })
    if (person.customFields) add(person.customFields, Object.fromEntries(custom.map(row => [row.id, row.label])), 'customFields')
  }
  for (const person of novel.characters) {
    person.relationships.forEach((row, i) => {
      section('character', ['character', person], '人物 · ' + person.name)(row, { targetName: '关系对象 ' + (i + 1),
        relation: '与' + row.targetName + '的关系' }, 'relationships/' + i, { targetName: byName })
    })
  }
  const lead = section('character', ['novel', novel], '主角设定')
  lead(settings.protagonist, { name: '姓名', age: '年龄', background: '背景', personality: '性格', initialPower: '初始实力',
    cheatDescription: '特殊能力', romanceTendency: '感情倾向' }, 'settings/protagonist', { name: byName })
  settings.supportingCharacters.forEach((row, i) => section('character', ['novel', novel], '配角设定 · ' + row.name)(
    row, { name: '姓名', relationship: '关系', personality: '性格', role: '作用' }, 'settings/supportingCharacters/' + i, { name: byName }))
  for (const field of custom) section('character', ['novel', novel], '')(field, { label: '人物资料栏名' }, 'settings/characterFields/' + encodeURIComponent(field.id))

  for (const arc of novel.storyArcs || []) {
    const title = '剧情线 · ' + arc.title
    section('story', ['arc', arc], title)(arc, { title: '标题', description: '描述', reactivateAt: '重启条件', goal: '目标',
      conflict: '冲突', expectedResolution: '预期结局', initialState: '初始状态', desire: '渴望', fear: '恐惧',
      falseBelief: '错误信念', finalState: '最终状态' })
    for (const node of arc.nodes) section('story', ['node', node], title + ' · ' + node.title)(node, { title: '节点标题', description: '节点描述' })
  }
  for (const event of novel.eventLog) {
    const add = section('story', ['event', event], (event.type === '伏笔' ? '伏笔' : '事件') + ' · ' + event.title)
    add(event, { title: '标题', description: '描述', characters: '人物', location: '地点', storyTime: '时间' }, '', { characters: byName })
    if (event.truth) add(event.truth, { content: '真相' }, 'truth')
  }
  for (const panel of novel.dataPanels) {
    const add = section('data', ['panel', panel], '数据面板 · ' + panel.name)
    add(panel, { name: '名称', relatedKeywords: '关键词' }, '', { ...(panel.category === '角色' ? { name: byName } : {}), relatedKeywords: byName })
    for (const field of panel.fields) {
      const base = 'fields/' + encodeURIComponent(field.id)
      add(field, { name: '栏名', value: field.name, unit: field.name + '单位', note: field.name + '备注', formula: field.name + '公式' }, base)
      if (field.modifier) add(field.modifier, { attribute: '修饰属性' }, base + '/modifier')
      for (const rule of field.automationRules || []) if (rule.sourceFieldName !== STORY_CLOCK_SOURCE) {
        add(rule, { sourceFieldName: '关联栏名' }, base + '/rules/' + encodeURIComponent(rule.id))
      }
    }
  }
  const other = section('story', ['novel', novel], '')
  novel.secretSettings?.forEach((row, i) => other(row, { content: '保密设定 ' + (i + 1) }, 'secretSettings/' + encodeURIComponent(row.id)))
  other(novel.writingStyle, { sampleRules: '创作规则' }, 'writingStyle')
  if (novel.storyClock?.pendingOriginLabel !== undefined) {
    other(novel.storyClock, { pendingOriginLabel: '故事起点', label: '故事时间' }, 'storyClock', {
      pendingOriginLabel: book + '/storyClock/label',
    })
  }
  const binding = novel.writingStyle.styleBinding
  if (binding) other(binding, { name: '文风名称', writingRules: '文风规则', ownExamples: '写作示例' }, 'writingStyle/styleBinding')
  return groups
}

export function findBookTextPlaces(novel: Novel, creationDraft: CreationDraft | undefined, query: string, replacement: string,
  skip?: (placeKey: string, nth: number) => boolean): BookTextPlace[] {
  if (!query || query === replacement) return []
  const places: BookTextPlace[] = []
  for (const { area, label, slots } of bookTextIndex(novel, creationDraft).values()) {
    if (!slots.some(slot => slot.text.includes(query))) continue
    let preview: { before: string; after: string; count: number } | undefined
    const copies: BookTextPlace['copies'] = []
    for (const { key, text: before } of slots) {
      const { text: after, count } = replaceFieldOccurrences(before, query, replacement)
      if (count && !preview) preview = { before, after, count }
      copies.push({ key, before, after })
    }
    if (!preview) continue
    const key = copies.map(copy => copy.key).join('|')
    const { before } = preview
    // 原文相同的副本才能共用同一组序号。
    const separable = preview.count > 1 && copies.every(copy => copy.before === before || !copy.before.includes(query))
    if (separable && skip) {
      const { text: after, count } = replaceFieldOccurrences(before, query, replacement, nth => skip(key, nth))
      if (!count) continue
      preview = { before, after, count }
      for (const copy of copies) if (copy.before === before) copy.after = after
    }
    places.push({ key, area, label, ...preview, separable, copies })
  }
  return places
}

export function currentBookText(novel: Novel, creationDraft: CreationDraft | undefined, key: string) {
  const keys = key.split('|')
  const index = bookTextIndex(novel, creationDraft, keys)
  if (keys.some(id => !index.has(id))) return undefined
  return keys.map(key => ({ key, text: index.get(key)!.slots[0].text }))
}

export const previewChanged = '有内容在预览后变过，请重新预览。'

export function prepareBookText(novel: Novel, draft: CreationDraft | undefined, edits: ReadonlyArray<BookTextEdit>) {
  const changes = new Map<object, { owner: Owner; fields: Set<string>; writes: Array<() => void> }>()
  const placeKeys: string[] = []
  if (!edits.length) return { changes, placeKeys }
  const index = bookTextIndex(novel, draft, edits.flatMap(edit => edit.key.split('|')))
  for (const edit of edits) {
    const copies = new Map(edit.copies.map(row => [row.key, row]))
    let changed = false
    for (const key of edit.key.split('|')) {
      const slot = index.get(key)?.slots[0], copy = copies.get(key)
      if (!slot || !copy || slot.text !== copy.expected) throw new Error(previewChanged)
      if (copy.next === copy.expected) continue
      changed = true
      const { owner } = slot
      let change = changes.get(owner[1])
      if (!change) {
        change = { owner, fields: new Set(), writes: [] }
        changes.set(owner[1], change)
      }
      change.fields.add(slot.field)
      change.writes.push(() => slot.write(copy.next))
    }
    if (changed) placeKeys.push(edit.key)
  }
  return { changes, placeKeys }
}

export function countKeptMentions(novel: Novel, canonMutations: CanonMutationRecord[], query: string): number {
  if (!query || !canonMutations.length) return 0
  const state = getCharacterStateSnapshot(novel, canonMutations, Infinity)
  const active = new Set([...state.knowledge, ...state.relationships].map(row => row.id))
  const edges = new Set(projectEventCausality(novel, canonMutations).edges.map(row => row.recordId))
  const chapters = new Map(novel.chapters.map(row => [row.id, row]))
  const mentions = (text?: string) => text?.includes(query)
  return canonMutations.filter(record => {
    if (record.novelId !== novel.id || record.chapterId && !chapters.has(record.chapterId)) return false
    const { characterState: change, eventCausality: edge, entityChanges, summary } = record
    if (change) {
      const text = change.kind === 'knowledge'
        ? [change.after.fact, change.after.belief, change.after.learnedFrom, change.after.proposition?.text, change.after.proposition?.scope]
        : [change.after.relation, change.after.description]
      return active.has(change.after.id) && [summary, ...text, ...change.after.evidence.map(row => row.quote)].some(mentions)
    }
    if (edge) return edges.has(record.id) && [summary, edge.explanation, edge.evidence.quote].some(mentions)
    if (entityChanges) return entityChanges.some(row => {
      const entity = row.entityType === 'character' ? novel.characters.find(item => item.id === row.entityId)
        : row.entityType === 'event' ? novel.eventLog.find(item => item.id === row.entityId)
          : row.entityType === 'arc' ? novel.storyArcs?.find(item => item.id === row.entityId)
            : novel.storyArcs?.flatMap(arc => arc.nodes).find(item => item.id === row.entityId)
      if (!entity || !getEntityHistory(novel, row.entityType, entity).some(item => item.revision.id === row.id && !item.issue)) return false
      return mentions(summary) || row.source.kind === 'chapter' && row.source.evidence.some(item => mentions(item.quote))
        || row.changes.some(({ field, after }) => !field.endsWith('Ids') && (typeof after === 'string' ? mentions(after)
          : Array.isArray(after) && after.some(value => typeof value === 'string' ? mentions(value) : mentions(value.targetName) || mentions(value.relation))))
    })
    if (record.type === 'timeline') {
      const time = projectStoryTime(novel, chapters.get(record.chapterId!)!)
      return time.known && time.recordId === 'canon-time:' + record.candidateId && [summary, time.label].some(mentions)
    }
    return mentions(summary)
  }).length
}
