import type { EvidenceRef, ReviewFinding, ReviewFindingType, ReviewSeverity } from '@/types/reconstruction'

export interface ContinuityFindingInput {
  id: string
  level: 'warning' | 'info'
  title: string
  detail: string
  evidence: string
}

function hash(value: string): string {
  let result = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index)
    result = Math.imul(result, 16777619)
  }
  return (result >>> 0).toString(16)
}

export interface QuoteHit { start: number; end: number; /** 没有靠去掉句首句末标点才对上。 */ exact: boolean }
export interface LocatedQuote extends QuoteHit { replacement?: string }

function normalizeQuote(text: string, offsets?: number[]) {
  let result = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (/[\s“”‘’「」『』"']/.test(char)) continue
    const index = ',.!?:;'.indexOf(char)
    result += index < 0 ? char : '，。！？：；'[index]
    offsets?.push(i)
  }
  return result
}

/** 先逐字找，只有需要放宽时才建立规范化正文到原文的偏移表。 */
export function createQuoteLocator(content: string): (quote: string) => QuoteHit[] {
  let normalized: string | undefined
  const offsets: number[] = []
  function search(text: string, quote: string, exact: boolean, positions?: number[]) {
    const hits: QuoteHit[] = []
    for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + 1)) {
      const end = i + quote.length
      if (/[\uDC00-\uDFFF]/.test(text[i]) || /[\uDC00-\uDFFF]/.test(text[end])) continue
      hits.push({ start: positions ? positions[i] : i, end: positions ? positions[end - 1] + 1 : end, exact })
    }
    return hits
  }
  return quote => {
    if (!quote.trim()) return []
    const direct = search(content, quote, true)
    if (direct.length || Array.from(quote.replace(/[\s\p{P}]/gu, '')).length < 4) return direct
    normalized ??= normalizeQuote(content, offsets)
    const clean = normalizeQuote(quote)
    const matches = search(normalized, clean, true, offsets)
    if (matches.length) return matches
    const inner = clean.replace(/^\p{P}+|\p{P}+$/gu, '')
    return inner === clean ? [] : search(normalized, inner, false, offsets)
  }
}

const detailLabel = /^(原文证据|证据|前文证据|前文依据|设定证据|设定依据|问题原因|原因|问题说明|改法类型|修改建议|建议修复|修复建议|替换正文)\s*[：:]/
const plainDetail = (line: string) => stripEmphasis(line.trim().replace(/^[-*+]\s+/, ''))
const closing: Record<string, string> = { '“': '”', '「': '」', '『': '』', '"': '"' }

function pairedQuotes(text: string, replacement = false): string[] {
  const stack: string[] = [], values: string[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === stack[stack.length - 1]) {
      stack.pop()
      if (!stack.length && (!replacement || text[start] === '「')) values.push(text.slice(start + 1, i))
    } else if (closing[char]) {
      if (!stack.length) start = i
      stack.push(closing[char])
    }
  }
  if (!values.length && !replacement) {
    for (const match of text.matchAll(/[「“”]([^」“”]{2,200})[」“”]/g)) values.push(match[1])
  }
  return values
}

/** 只有一句话的建议：开头连着写的几句引文都是原文，隔着别的字的多半是改法。 */
function leadingQuotes(text: string, quotes: string[]) {
  const run = quotes.slice(0, 1)
  let end = run.length ? text.indexOf(run[0]) + run[0].length : 0
  for (const quote of quotes.slice(1)) {
    const start = text.indexOf(quote, end)
    if (!/^[”」』"\s]*[、，,和与及]?[\s“「『"]*$/.test(text.slice(end, start))) break
    run.push(quote)
    end = start + quote.length
  }
  return run
}

export function findingQuotes(finding: ReviewFinding) {
  if (!finding.id.startsWith('report:')) {
    const quotes = finding.quotedText ? [finding.quotedText] : finding.evidence.flatMap(item =>
      item.sourceType === 'chapter' && item.sourceId === finding.chapterId && item.quote ? [item.quote] : [])
    return { quotes, replacements: finding.replacementText ? [finding.replacementText] : [] }
  }
  const evidence: string[] = [], description: string[] = [], replacements: string[] = []
  let field = ''
  for (const line of finding.explanation.split('\n').map(plainDetail)) {
    const label = line.match(detailLabel)?.[1]
    if (label) field = label
    if (field === '原文证据' || field === '证据') evidence.push(line)
    else if (!field) description.push(line)
    if (label === '替换正文') replacements.push(...pairedQuotes(line, true))
  }
  const text = (evidence.length ? evidence : description).join('\n')
  const quotes = pairedQuotes(text)
    .map(quote => quote.trim()).filter(quote => Array.from(quote).length >= (evidence.length ? 2 : 4))
  return { quotes: evidence.length ? quotes : leadingQuotes(text, quotes), replacements }
}

function resolveQuotes(content: string, finding: ReviewFinding, locate: ReturnType<typeof createQuoteLocator>) {
  const { quotes, replacements } = findingQuotes(finding)
  const found: LocatedQuote[] = [], missing: Array<{ quote: string; hits: number }> = []
  function match(quote: string, replacement?: string) {
    const hits = locate(quote)
    const hit = hits.length === 1 ? hits[0] : hits.find(({ start, end }) => start === finding.startOffset
      || finding.evidence.some(item => item.sourceType === 'chapter' && item.sourceId === finding.chapterId
        && item.startOffset === start && (item.quote === quote || item.quote === content.slice(start, end))))
    if (hit) found.push(replacement ? { ...hit, replacement } : { ...hit })
    return hits.length
  }
  quotes.forEach((quote, index) => {
    const count = found.length
    const replacement = replacements.length === quotes.length ? replacements[index] : undefined
    let hits = match(quote, replacement && Array.from(replacement).length <= 500 ? replacement : undefined)
    if (!hits && /…|\.{3}/.test(quote)) {
      for (const part of quote.split(/…+|\.{3,}/).map(value => value.trim())) {
        if (Array.from(part).length >= 4) hits = Math.max(hits, match(part))
      }
    }
    if (found.length === count) missing.push({ quote, hits })
  })
  found.sort((a, b) => a.start - b.start)
  return { found, missing }
}

export function locateFindingQuotes(content: string, finding: ReviewFinding, locate = createQuoteLocator(content)):
  { found: LocatedQuote[]; missing: Array<{ quote: string; hits: number }> } {
  const { found, missing } = resolveQuotes(content, finding, locate)
  const merged: LocatedQuote[] = []
  for (const hit of found) {
    const last = merged[merged.length - 1]
    if (last && last.end > hit.start) {
      last.end = Math.max(last.end, hit.end)
      last.exact = last.exact && hit.exact
      delete last.replacement
    } else merged.push(hit)
  }
  return { found: merged, missing }
}

type FindingHeading = Pick<ReviewFinding, 'title' | 'explanation'>

function reportHeading(finding: FindingHeading) {
  return stripEmphasis(finding.explanation.split('\n', 1)[0]).trim().match(/^\[([^\]]+)\](.*)$/)
}

export function findingCategory(finding: FindingHeading): string {
  return reportHeading(finding)?.[1].trim() || ''
}

export function findingTitle(finding: FindingHeading): string {
  const heading = reportHeading(finding)
  const title = heading ? heading[2].trim() || heading[1] : finding.title
  return Array.from(plainFindingTitle(title).replace(/[：:]$/, '').trim()).slice(0, 80).join('')
}

/** 这条批注要补写情节才能解决，改引用的几句没有用。 */
export function findingNeedsNewPlot(finding: Pick<ReviewFinding, 'title' | 'explanation'>): boolean {
  let needsPlot: boolean | undefined
  for (const line of finding.explanation.split('\n').map(plainDetail)) {
    const label = line.match(detailLabel)?.[1]
    if (label === '替换正文') return false
    if (label === '改法类型') needsPlot = line.includes('补情节')
  }
  if (needsPlot !== undefined) return needsPlot
  const title = findingTitle(finding)
  return /缺|遗漏|漏写|没有写|未写|未出现|未兑现|未体现|未交代/.test(title)
    && /情节|剧情|事件|对峙|冲突|线索|过程|铺垫|场景|节拍|伏笔|悬念|承诺|必写/.test(title)
}

export function findingDetail(finding: FindingHeading): string {
  const detail = stripEmphasis(finding.explanation)
  const [first, ...rest] = detail.split('\n')
  return findingCategory(finding) || first.trim().replace(/[：:]$/, '') === findingTitle(finding)
    ? rest.join('\n').trim() || detail : detail
}

/** 批注的理由：原句、改法和替换文字在界面上另外显示，这里去掉，也不带「问题原因：」这类标签。 */
export function findingReason(finding: FindingHeading): string {
  const kept: string[] = []
  let shown = true
  for (const line of findingDetail(finding).split('\n').map(plainDetail)) {
    const label = line.match(detailLabel)?.[1]
    if (label) shown = !/^(?:原文证据|证据|改法类型|修改建议|建议修复|修复建议|替换正文)$/.test(label)
    if (shown && line) kept.push(label && /原因|说明/.test(label) ? line.replace(detailLabel, '').trim() : line)
  }
  const reason = kept.join('\n').replace(/^\[[^\]\n]+\]\s*/, ''), title = findingTitle(finding)
  // AI 只写了一句话时，标题就是这句话：不再重复一遍，超出标题长度的部分接着显示。
  if (reason === title) return ''
  return Array.from(title).length === 80 && reason.startsWith(title) ? reason.slice(title.length) : reason
}

function findingType(text: string): ReviewFindingType {
  if (/知情|误信|错误信念|知道|记得|认知|得知/.test(text)) return 'knowledge'
  if (/时间|日期|天数|先后/.test(text)) return 'timeline'
  if (/人物|角色|称呼|性格|动机/.test(text)) return 'character'
  if (/伏笔/.test(text)) return 'foreshadowing'
  if (/悬念|剧情线|主线|事件/.test(text)) return 'plot'
  if (/视角|语气|文风|表达/.test(text)) return 'style'
  if (/节奏|拖沓|推进/.test(text)) return 'pacing'
  return 'continuity'
}

function makeFinding(input: {
  id: string
  chapterId: string
  sourceVersionId: string
  content: string
  locate: ReturnType<typeof createQuoteLocator>
  severity: ReviewSeverity
  title: string
  explanation: string
  suggestedFix?: string
  quote?: string
  type?: ReviewFindingType
}): ReviewFinding {
  const finding: ReviewFinding = {
    id: input.id,
    type: input.type || findingType(input.title + input.explanation),
    severity: input.severity,
    title: findingTitle(input),
    explanation: input.explanation,
    chapterId: input.chapterId,
    sourceVersionId: input.sourceVersionId,
    quotedText: input.quote,
    suggestedFix: input.suggestedFix,
    evidence: [],
    blocksFinalization: input.severity === 'blocker',
    status: 'open',
  }
  const { found, missing } = resolveQuotes(input.content, finding, input.locate)
  finding.evidence = found.map(({ start, end }): EvidenceRef => {
    const quote = input.content.slice(start, end)
    return {
      id: 'evidence:' + hash(input.chapterId + ':' + input.id + ':' + quote),
      sourceType: 'chapter', sourceId: input.chapterId, sourceVersionId: input.sourceVersionId,
      quote, startOffset: start, endOffset: end, label: '本章正文证据',
    }
  })
  finding.quotedText = finding.evidence[0]?.quote || missing[0]?.quote
  if (found.length === 1 && !missing.length && found[0].exact && found[0].replacement) {
    finding.replacementText = found[0].replacement
  }
  return finding
}

/** 模型常把审校标题写成 Markdown（`**人物称呼不一致**`、`- 1. 标题`），显示和保存时只留文字。 */
export function plainFindingTitle(title: string): string {
  return stripEmphasis(title).replace(/^\s*(?:[-*+]\s+|#{1,6}\s+|\d+[.、)）]\s*)+/, '').trim() || '审查问题'
}

export function stripEmphasis(text: string): string {
  return text.replace(/\*\*|__/g, '')
}

export function buildContinuityFindings(input: {
  chapterId: string
  sourceVersionId: string
  content: string
  alerts: ContinuityFindingInput[]
}): ReviewFinding[] {
  const locate = createQuoteLocator(input.content)
  return input.alerts.map(alert => makeFinding({
    id: 'continuity:' + alert.id,
    chapterId: input.chapterId,
    sourceVersionId: input.sourceVersionId,
    content: input.content,
    locate,
    severity: alert.level === 'warning' ? 'blocker' : 'suggestion',
    title: alert.title,
    explanation: alert.detail,
    quote: alert.evidence,
    type: 'continuity',
  }))
}

export function parseReviewFindings(input: {
  chapterId: string
  sourceVersionId: string
  content: string
  report: string
}): ReviewFinding[] {
  const findings: ReviewFinding[] = []
  let severity: ReviewSeverity | undefined
  let itemLines: string[] = []
  let ignoreSection = false
  let itemIndent: number | undefined
  const locate = createQuoteLocator(input.content)

  const flush = () => {
    if (!severity || !itemLines.length) return
    const explanation = itemLines.join('\n').trim()
    if (!explanation) return
    const heading = explanation.match(/^\s*\[([^\]]+)\]\s*/)?.[1]
    const title = heading || explanation.split(/[：:\n]/)[0].trim().slice(0, 80) || '审查问题'
    const details = itemLines.map(plainDetail)
    const fixIndex = details.findIndex(line => /^(?:修改建议|建议修复|修复建议)\s*[：:]/.test(line))
    const fixLines: string[] = []
    if (fixIndex >= 0) {
      fixLines.push(details[fixIndex].replace(/^[^：:]+[：:]\s*/, ''))
      for (const line of details.slice(fixIndex + 1)) {
        if (detailLabel.test(line)) break
        fixLines.push(line)
      }
    }
    findings.push(makeFinding({
      id: 'report:' + hash(input.chapterId + ':' + input.sourceVersionId + ':' + explanation),
      chapterId: input.chapterId,
      sourceVersionId: input.sourceVersionId,
      locate,
      content: input.content,
      severity,
      title,
      explanation,
      suggestedFix: fixLines.join('\n').trim() || undefined,
    }))
    itemLines = []
  }

  for (const line of input.report.split(/\r?\n/)) {
    const heading = line.match(/^\s*#{1,6}\s*(.+)$/)?.[1] || ''
    if (heading) {
      flush()
      if (/必改|必须修改|阻塞|严重/.test(heading)) severity = 'blocker'
      else if (/建议|可选|优化/.test(heading)) severity = 'suggestion'
      else severity = undefined
      ignoreSection = false
      itemIndent = undefined
      continue
    }
    if (severity && !itemLines.length && /^(?:无|暂无|没有)(?:问题|发现(?:任何)?(?:严重|必改|阻塞)?问题|必改项|严重问题|阻塞问题)?(?:[。.!！]|$)/.test(plainDetail(line))) {
      ignoreSection = true
      continue
    }
    const item = line.match(/^(\s*)(?:\d+[.、)）]|[-*+])\s*(.+)$/)
    // A passing explanation after "无。" is not an issue. A later explicit
    // [type] finding still overrides that declaration and must remain visible.
    if (ignoreSection && !(item && /^\s*\[[^\]]+\]/.test(item[2]))) continue
    if (item) ignoreSection = false
    if (item) {
      const indent = item[1].replace(/\t/g, '    ').length
      // Nested list entries and labelled fields belong to the current finding.
      // Some providers omit indentation on field bullets, so also inspect labels.
      if (itemLines.length && (detailLabel.test(plainDetail(item[2]))
        || (itemIndent !== undefined && indent > itemIndent))) {
        itemLines.push(line.trim())
        continue
      }
      flush()
      if (severity) {
        itemLines = [item[2]]
        itemIndent = indent
      }
      continue
    }
    if (severity && line.trim()) itemLines.push(line)
  }
  flush()
  return findings
}

export function mergeReviewFindings(...groups: ReviewFinding[][]): ReviewFinding[] {
  const result: ReviewFinding[] = []
  const seen = new Set<string>()
  for (const group of groups) {
    for (const finding of group) {
      if (seen.has(finding.id)) continue
      seen.add(finding.id)
      result.push(finding)
    }
  }
  return result
}
