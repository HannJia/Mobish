import { analyzeProseMetrics } from './styleCheck'
import { measureStyle } from './styleArchive'
import { directoryVersion, FUNCTIONS, sectionText, type DeepReceipt } from './deepBreakdown'
import type { BreakdownJob } from './bookBreakdownAnalysis'
import type { BreakdownSource } from './bookBreakdownSource'
import type { StyleProfile } from '@/types/styleProfile'

type StageName = typeof FUNCTIONS[number]
interface Stage { method: string; goal: string; mood: string; tension: 1 | 2 | 3 | 4 | 5; hook: string }

/** 每个阶段的通用写法。这里没有任何原书内容，作者可以逐行改写。 */
const stages: Record<StageName, Stage> = {
  铺垫: { method: '先提出一个可检验的限制，给角色留下选择。', goal: '看清眼前的限制，作出一个选择', mood: '平静里带着不安', tension: 2, hook: '疑问' },
  升级: { method: '让下一次尝试多付一种代价，提高情绪张力。', goal: '再试一次，付出更大的代价', mood: '紧张逐步加重', tension: 4, hook: '新的危机' },
  兑现: { method: '让行动带来可见的小成果，再留下新的问题。', goal: '拿到一个看得见的成果', mood: '畅快、松一口气', tension: 3, hook: '新的目标' },
  转场: { method: '用未解决的目标串起场景转换，留出情绪缓冲。', goal: '带着没做完的事换到新处境', mood: '舒缓、有余味', tension: 1, hook: '预告' },
  反转: { method: '让早先埋下的信息改变当前选择，章末留下悬念。', goal: '发现原来的判断有误，重新选择', mood: '震惊后迅速转向', tension: 5, hook: '真相露出一角' },
  收束: { method: '回应阶段目标，交代代价，给下一阶段留一个缺口。', goal: '了结这一阶段的目标，承担后果', mood: '释然中有余痛', tension: 2, hook: '留下缺口' },
  引入冲突: { method: '让两种合理诉求发生碰撞，章末以选择收尾。', goal: '在两种都有道理的诉求之间表态', mood: '对峙、绷紧', tension: 3, hook: '两难的选择' },
}
/** 不占章节位置，每章都适用。 */
const principles = {
  推动力: '用角色自身的诉求推动行动，避免用巧合解决冲突。',
  阻力: '让不同立场的角色提出条件，迫使主角调整目标。',
}
const methods: Record<string, string> = { ...Object.fromEntries(FUNCTIONS.map(name => [name, stages[name].method])), ...principles }
export const rhythmOptions = Object.keys(methods)
export const MAX_RHYTHM_SPAN = 60

const linesOf = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean)
const labelOf = (line: string) => line.split('·')[0].trim()
const defaultLine = (label: string) => label + ' · ' + methods[label]
const isStage = (label: string): label is StageName => Object.prototype.hasOwnProperty.call(stages, label)

export const rhythmLabels = (text: string) => [...new Set(linesOf(text).map(labelOf).filter(label => rhythmOptions.includes(label)))]

/** 增减方法时保留作者改过和自己加的行。 */
export function mergeRhythm(text: string, choices: string[]) {
  const kept = linesOf(text).filter(line => !rhythmOptions.includes(labelOf(line)) || choices.includes(labelOf(line)))
  const present = kept.map(labelOf)
  return [...kept, ...choices.filter(label => !present.includes(label)).map(defaultLine)].join('\n')
}

/** 按行的顺序把阶段分到一轮的各章里，写完一轮从头再来。章号从 1 开始。 */
export function rhythmCycle(text: string, span: number) {
  const lines = linesOf(text), rows = lines.filter(line => isStage(labelOf(line)))
  const size = rows.length && Math.max(rows.length, Math.min(MAX_RHYTHM_SPAN, Math.floor(span) || 0))
  const chapters = Array.from({ length: size }, (_, index) => {
    const row = Math.floor(index * rows.length / size), label = labelOf(rows[row])
    return { ...stages[label as StageName], row, label, method: rows[row].split('·').slice(1).join('·').trim() }
  })
  return { chapters, principles: lines.filter(line => !rows.includes(line)),
    at: (chapter: number) => size ? { ...chapters[(chapter - 1) % size], position: (chapter - 1) % size + 1 } : undefined }
}

function describeCycle(text: string, span: number) {
  const { chapters, principles } = rhythmCycle(text, span)
  const rows = chapters.flatMap((stage, index) => {
    if (stage.row === chapters[index - 1]?.row) return []
    const last = index + chapters.filter(item => item.row === stage.row).length
    return [`第 ${index + 1}${last > index + 1 ? '–' + last : ''} 章 · ${stage.label}：目标是${stage.goal}；情绪${stage.mood}；章末用${stage.hook}收住。${stage.method}`]
  })
  return [...(rows.length ? [`每 ${chapters.length} 章一轮，写完从头循环：`, ...rows] : []), ...principles].join('\n')
}

/** 旧记录只存了方法名，按默认写法还原。 */
export function receiptRhythm(receipt: DeepReceipt) {
  const text = receipt.text ?? receipt.choices.filter(label => rhythmOptions.includes(label)).map(defaultLine).join('\n')
  return { text, span: receipt.span ?? 0 }
}

export function sampleMetrics(source: BreakdownSource, sample: string[]) {
  const keys = new Set(sample)
  const material = source.sections.filter(s => keys.has(s.key)).map(s => ({ label: '', text: sectionText(source, s) }))
  return { stats: measureStyle(material), prose: analyzeProseMetrics(material.map(m => m.text).join('\n')) }
}

function usableCard(source: BreakdownSource, unit: BreakdownJob['units'][number], card: NonNullable<typeof unit.cards>[number]) {
  return (card.edited || !card.pendingEvidence.length && card.evidence.length > 0)
    && card.evidence.every(e => e.sectionKey === unit.part.sectionKey && source.text.slice(e.start, e.end) === e.quote
      && unit.part.blocks.some(b => b.paragraph === e.paragraph && b.start <= e.start && b.end >= e.end))
}

/** 按样本里最常见的功能给出初稿。 */
export function suggestedRhythm(job: BreakdownJob, source: BreakdownSource): string {
  const counts = new Map<string, number>()
  for (const unit of job.units) for (const c of unit.cards || []) {
    if (c.title !== '功能' || !usableCard(source, unit, c)) continue
    for (const tag of c.observation.split(/[、,，]/)) counts.set(tag.trim(), (counts.get(tag.trim()) || 0) + 1)
  }
  const top = FUNCTIONS.filter(tag => counts.has(tag)).sort((a, b) => counts.get(b)! - counts.get(a)!).slice(0, 3)
  return mergeRhythm('', [...FUNCTIONS.filter(tag => top.includes(tag)), '推动力'])
}

const plainText = (text: string) => text.replace(/[\s\p{P}]/gu, '')

/** 作者可以自由改写参考文字，带走前逐行查书名、专名和原句。同一行只查一次，长书里打字也不卡。 */
function sourceRisks(source: BreakdownSource, names: string[]) {
  const title = plainText(source.title.replace(/\.[a-z]+$/i, '')), original = plainText(source.text)
  const checked = new Map<string, string>()
  const check = (line: string) => {
    const plain = plainText(line)
    if (title.length > 1 && plain.includes(title)) return '含有原书书名'
    const name = names.find(item => line.includes(item))
    if (name) return '含有原书专名「' + name + '」'
    for (let i = 0; i <= plain.length - 10; i++) if (original.includes(plain.slice(i, i + 10))) return '有一段文字和原文相同'
    return ''
  }
  return (text: string) => linesOf(text).flatMap((line, index) => {
    if (!checked.has(line)) checked.set(line, check(line))
    const risk = checked.get(line)
    return risk ? ['第 ' + (index + 1) + ' 行' + risk + '，请改写。'] : []
  })
}

/** 能越过拆书边界的只有统计量和作者核对过的文字；书名、专名、引文和逐章情节都留在拆书记录里。 */
export function originalReference(job: BreakdownJob, source: BreakdownSource) {
  if (!job.deep || source.version !== job.source.version || directoryVersion(source) !== job.deep.directoryVersion || job.units.some(unit => !unit.cards)) throw new Error('请先完成各章分析并核对当前版本。')
  const { stats, prose } = sampleMetrics(source, job.deep.sample)
  if (!stats.bodyChars) throw new Error('样本已变化，请重新选择样本。')
  const votes = job.units.flatMap(u => (u.cards || []).filter(c => c.title === '视角' && usableCard(source, u, c)))
  const view = ['第一人称', '第三人称', '多视角'].filter(v => votes.some(c => c.observation === v))
  const distance = view.length === 1 ? view[0] : '按新作需要选定视角'
  const syntax = '句长均值约 ' + stats.meanSentenceLength + ' 字，短句约 ' + stats.sentenceSharePct.short + '%，段长均值约 ' + stats.meanParagraphLength + ' 字。'
  const tone = '对白约占 ' + prose.dialogueRatio + '%，结合情绪变化调节句段疏密。'
  const names = [...new Set(job.units.flatMap(unit => unit.names || []))]
  const risksIn = sourceRisks(source, names)
  return { names, preview(rhythm: string, span: number) {
    if (!rhythm.trim()) throw new Error('请至少选择或写下一种方法。')
    const risks = risksIn(rhythm)
    if (risks.length) throw new Error(risks.join('\n'))
    const text = [distance, syntax, tone, rhythm.trim()].join('\n'), plan = describeCycle(rhythm, span)
    const profile = (id: string, now: string): StyleProfile => ({ id, createdAt: now, updatedAt: now, name: '节奏与句式参考',
      description: '来自已确认的结构精拆样本', source: 'reference', sourceLabel: '结构精拆',
      anchors: [], stats, writingRules: text, sections: { syntax, distance, rhythm: rhythm.trim(), tone, overview: '原创节奏参考', diction: '', rhetoric: '' } })
    return { text, profile, plan,
      skill: '适用于需要调整冲突与节奏的场景。\n' + text + '\n自检：行动是否符合本书人物的目标？变化是否有铺垫？',
      idea: '我想创作一个全新的故事。请先询问我的题材、人物、世界规则和核心冲突，逐步确认故事契约、总纲与分卷草稿。下面只是节奏参考，每轮章数和各阶段的位置都可以调整。\n'
        + [distance, syntax, tone, plan].join('\n') }
  } }
}
