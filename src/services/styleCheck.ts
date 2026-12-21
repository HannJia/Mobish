import { STYLE_CHECK_RULES, type StyleRule, type StyleSeverity } from '@/data/styleCheckRules'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'

interface TextRange { start: number; end: number }

export interface StyleParagraph extends TextRange { index: number; text: string }

export interface StyleHit extends TextRange {
  ruleId: string
  category: string
  quote: string
  severity: StyleSeverity
  reason: string
  suggestion: string
  inDialogue: boolean
}

export interface StyleProseMetrics {
  charCount: number
  paragraphCount: number
  sentenceCount: number
  avgSentenceLength: number
  sentenceLengthStdDev: number
  avgParagraphLength: number
  dialogueRatio: number
  abstractWordCount: number
  abstractPerThousand: number
  connectorCount: number
  connectorPerThousand: number
  observations: string[]
}

export interface StyleReport {
  chapterId: string
  sourceVersionId: string
  hits: StyleHit[]
  counts: Record<string, number>
  frequentWords: { word: string; count: number; perThousand: number }[]
  metrics: StyleProseMetrics
}

export interface StyleCheckOptions {
  rules?: readonly StyleRule[]
  ignoredTerms?: readonly string[]
  replacements?: readonly { from: string; to: string }[]
}

export function splitStyleParagraphs(content: string): StyleParagraph[] {
  const paragraphs: StyleParagraph[] = []
  let start = 0
  for (const separator of content.matchAll(/\r\n?|\n|$/g)) {
    const end = separator.index!
    paragraphs.push({ index: paragraphs.length, start, end, text: content.slice(start, end) })
    start = end + separator[0].length
  }
  return paragraphs
}

function shiftRange(range: TextRange, offset: number): TextRange {
  return { start: range.start + offset, end: range.end + offset }
}

function sentences(text: string) {
  return [...text.matchAll(/[^。！？!?…]+/gu)]
}

function termRanges(text: string, terms: readonly string[]): TextRange[] {
  return terms.flatMap(term => {
    const ranges: TextRange[] = []
    for (let start = text.indexOf(term); start >= 0 && start < text.length; start = text.indexOf(term, start + 1)) {
      ranges.push({ start, end: start + term.length })
    }
    return ranges
  })
}

function dialogueRanges(text: string): TextRange[] {
  const ranges: TextRange[] = []
  const closing: string[] = []
  let start = 0
  for (const match of text.matchAll(/[“”「」]/gu)) {
    const quote = match[0]
    if (quote === '“' || quote === '「') {
      if (!closing.length) start = match.index! + 1
      closing.push(quote === '“' ? '”' : '」')
    } else if (quote === closing[closing.length - 1]) {
      closing.pop()
      if (!closing.length) ranges.push({ start, end: match.index! })
    }
  }
  if (closing.length) ranges.push({ start, end: text.length })
  return ranges
}

const ABSTRACT_WORDS = ['感觉', '情绪', '内心', '心情', '状态', '意义', '道理', '一切', '某种', '莫名', '复杂', '深深', '无比', '仿佛', '似乎']
const CONNECTOR_WORDS = ['然而', '因此', '于是', '与此同时', '此外', '总之', '首先', '其次', '最后', '显然', '实际上', '换句话说', '不难看出']

function countTerms(content: string, terms: readonly string[]): number {
  return terms.reduce((total, term) => total + [...content.matchAll(new RegExp(term, 'gu'))].length, 0)
}

function roundMetric(value: number): number {
  return Number.isFinite(value) ? Number(value.toFixed(1)) : 0
}

export function analyzeProseMetrics(content: string): StyleProseMetrics {
  const charCount = [...content.replace(/\s/gu, '')].length
  const paragraphs = splitStyleParagraphs(content).filter(item => item.text.trim())
  const paragraphLengths = paragraphs.map(item => [...item.text.replace(/\s/gu, '')].length)
  const sentenceMatches = content.split(/[。！？!?…]+/gu)
    .map(segment => [...segment.replace(/[“”「」\s]/gu, '')].length)
    .filter(length => length > 0)
  const sentenceCount = sentenceMatches.length
  const avgSentenceLength = sentenceCount ? sentenceMatches.reduce((sum, length) => sum + length, 0) / sentenceCount : 0
  const variance = sentenceCount ? sentenceMatches.reduce((sum, length) => sum + (length - avgSentenceLength) ** 2, 0) / sentenceCount : 0
  const dialogueLength = paragraphs.reduce((sum, paragraph) => sum + dialogueRanges(paragraph.text)
    .reduce((inner, range) => {
      const inside = [...paragraph.text.slice(range.start, range.end).replace(/\s/gu, '')].length
      const opening = ['“', '「'].includes(paragraph.text[range.start - 1]) ? 1 : 0
      const closing = ['”', '」'].includes(paragraph.text[range.end]) ? 1 : 0
      return inner + inside + opening + closing
    }, 0), 0)
  const abstractWordCount = countTerms(content, ABSTRACT_WORDS)
  const connectorCount = countTerms(content, CONNECTOR_WORDS)
  const perThousand = (count: number) => charCount ? roundMetric(count * 1000 / charCount) : 0
  const dialogueRatio = charCount ? Math.min(100, roundMetric(dialogueLength * 100 / charCount)) : 0
  const abstractPerThousand = perThousand(abstractWordCount)
  const connectorPerThousand = perThousand(connectorCount)
  const observations: string[] = []
  if (charCount >= 200 && roundMetric(Math.sqrt(variance)) < 5) observations.push('句长波动较小，阅读节奏比较均匀；可在关键动作或转折处穿插短句。')
  if (abstractPerThousand >= 12) observations.push('抽象总结词密度偏高，可以把部分判断换成当下可见的动作、物件或感官细节。')
  if (connectorPerThousand >= 10) observations.push('连接词出现较密，可以检查段落之间是否能用事件承接，减少提示性的转折词。')
  if (dialogueRatio >= 45) observations.push('对白占比偏高，可留意每轮对话之间的人物动作和现场反应是否足够。')
  if (dialogueRatio > 0 && dialogueRatio < 8 && charCount >= 300) observations.push('对白占比偏低，可以确认叙述段落里是否仍有必要的回应或交流。')
  return {
    charCount,
    paragraphCount: paragraphs.length,
    sentenceCount,
    avgSentenceLength: roundMetric(avgSentenceLength),
    sentenceLengthStdDev: roundMetric(Math.sqrt(variance)),
    avgParagraphLength: paragraphLengths.length ? roundMetric(paragraphLengths.reduce((sum, length) => sum + length, 0) / paragraphLengths.length) : 0,
    dialogueRatio,
    abstractWordCount,
    abstractPerThousand,
    connectorCount,
    connectorPerThousand,
    observations: observations.slice(0, 3),
  }
}

function paragraphRuleRanges(rule: StyleRule, text: string): TextRange[] {
  if (rule.matcher === 'terms') return termRanges(text, rule.terms!)
  if (rule.matcher === 'paragraphEnd') {
    const parts = sentences(text).filter(part => /[^\s”」]/u.test(part[0]))
    const last = parts[parts.length - 1]
    if (!last) return []
    const lead = /^[\s“「]*/u.exec(last[0])![0].length
    return rule.terms!.filter(term => last[0].startsWith(term, lead))
      .map(term => ({ start: last.index! + lead, end: last.index! + lead + term.length }))
  }
  const groups = rule.category === '修饰堆叠'
    ? sentences(text).map(match => ({ text: match[0], start: match.index! }))
    : [{ text, start: 0 }]
  return groups.flatMap(group => {
    const ranges = termRanges(group.text, rule.terms!)
    return ranges.length >= rule.threshold! ? ranges.map(range => shiftRange(range, group.start)) : []
  })
}

function repeatedPatternRanges(rule: StyleRule, paragraphs: StyleParagraph[]): TextRange[] {
  const pattern = rule.pattern!
  const globalPattern = pattern.global ? pattern : new RegExp(pattern.source, pattern.flags + 'g')
  const byParagraph = paragraphs.map(paragraph => sentences(paragraph.text).flatMap(sentence =>
    Array.from(sentence[0].matchAll(globalPattern), match => {
      const start = paragraph.start + sentence.index! + match.index!
      return { start, end: start + match[0].length }
    })))
  const repeated = new Set<TextRange>()
  for (let index = 0; index < byParagraph.length; index++) {
    const window = byParagraph.slice(index, index + 3).flat()
    if (window.length >= rule.threshold!) for (const range of window) repeated.add(range)
  }
  return [...repeated]
}

const STOP_WORDS = new Set(('我们 他们 她们 自己 这个 那个 什么 没有 一个 已经 还是 因为 所以 但是 然后 如果'
  + ' 这样 那样 不是 就是 可以 知道 时候 现在 起来 出来 过来 下来 一下 一样').split(' '))
// 项目的 TS lib 尚未包含 Intl.Segmenter 的类型；Electron 运行时已支持。
type WordSegmenter = { segment(text: string): Iterable<{ segment: string; isWordLike?: boolean }> }
const WORD_SEGMENTER = new (Intl as typeof Intl & { Segmenter: new (locale: string, options: { granularity: 'word' }) => WordSegmenter })
  .Segmenter('zh', { granularity: 'word' })

function frequentWords(content: string): StyleReport['frequentWords'] {
  const counts = new Map<string, number>()
  for (const { segment: word, isWordLike } of WORD_SEGMENTER.segment(content)) {
    if (!isWordLike || [...word].length < 2 || /^[\p{P}\p{N}]+$/u.test(word) || STOP_WORDS.has(word)) continue
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  const characters = [...content.replace(/\s/gu, '')].length
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([word, count]) => ({
    word, count, perThousand: Number((count * 1000 / characters).toFixed(2)),
  }))
}

export function checkChapterStyle(chapterId: string, content: string, options: StyleCheckOptions = {}): StyleReport {
  const paragraphs = splitStyleParagraphs(content)
  const dialogue = paragraphs.flatMap(paragraph => dialogueRanges(paragraph.text).map(range => shiftRange(range, paragraph.start)))
  const ignored = new Set(options.ignoredTerms)
  const hits: StyleHit[] = []
  const counts: Record<string, number> = {}

  function addHit(range: TextRange, detail: Pick<StyleHit, 'ruleId' | 'category' | 'severity' | 'reason' | 'suggestion'>) {
    const quote = content.slice(range.start, range.end)
    if (ignored.has(quote)) return
    hits.push({ ...range, ...detail, quote, inDialogue: dialogue.some(span => span.start <= range.start && span.end >= range.end) })
    counts[detail.category] = (counts[detail.category] ?? 0) + 1
  }

  for (const rule of options.rules ?? STYLE_CHECK_RULES) {
    const ranges = rule.matcher === 'sentencePattern'
      ? repeatedPatternRanges(rule, paragraphs)
      : paragraphs.flatMap(paragraph => paragraphRuleRanges(rule, paragraph.text).map(range => shiftRange(range, paragraph.start)))
    for (const range of ranges) addHit(range, {
      ruleId: rule.id, category: rule.category, severity: rule.severity, reason: rule.explanation, suggestion: rule.suggestion,
    })
  }
  for (const { from, to } of options.replacements ?? []) {
    for (const range of termRanges(content, [from])) addHit(range, {
      ruleId: 'personal-replacement', category: '个人替换', severity: 'hint',
      reason: `你通常把「${from}」改成「${to}」`, suggestion: `可考虑改成「${to}」。`,
    })
  }
  hits.sort((a, b) => a.start - b.start || a.end - b.end)
  return { chapterId, sourceVersionId: buildAnalysisSourceVersionId(content), hits, counts, frequentWords: frequentWords(content), metrics: analyzeProseMetrics(content) }
}
