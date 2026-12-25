import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { safeAiErrorMessage } from '@/services/aiDiagnostics'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { directoryVersion, expectedStructure, expandStructure, parseStructure, sourceNames, structureMessages, summaryPlan, summaryRequest } from '@/services/deepBreakdown'
import { canReserve } from '@/services/runRecord'
import { callAI } from '@/services/ai'
import {
  accumulateBreakdownUsage, BREAKDOWN_OUTPUT_TOKENS, BreakdownFormatError, breakdownPartMessages, breakdownReportInput, breakdownRequestEstimate,
  breakdownUsage, EMPTY_BREAKDOWN_USAGE, parseBreakdownCards, parseBreakdownPart, relocateBreakdownCards, withCorrection,
  type BreakdownCard, type BreakdownJob, type BreakdownScope,
} from '@/services/bookBreakdownAnalysis'
import { deleteBreakdownJob, loadBreakdownJobs, loadBreakdownSource, saveBreakdownJob } from '@/services/bookBreakdownDb'
import { breakdownParts, knowledgeBreakdownSource, manuscriptBreakdownSource, openingSections,
  type BreakdownBlock, type BreakdownSource } from '@/services/bookBreakdownSource'
import { entrySourceVersion } from '@/services/knowledgeSources'
import { canUseKnowledgeEntry } from '@/services/knowledgeVisibility'
import { useConfigStore, type ModelConfig } from './config'
import { useKnowledgeStore } from './knowledge'
import { useNovelStore } from './novel'
import { recordRequestOverhead, requestOverhead } from '@/services/requestOverhead'

const modelSignature = (model: ModelConfig) => JSON.stringify([model.baseUrl, model.modelName, model.temperature, model.topP, model.contextWindow, model.apiProtocol])
const partLimit = (model: ModelConfig) => Math.max(1200, Math.min(3800, (model.contextWindow || 8192) - 2400))
const options = (model: ModelConfig) => ({ id: model.id, label: model.name, signature: modelSignature(model) })
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)

export const useBookBreakdownStore = defineStore('bookBreakdown', () => {
  const jobs = shallowRef<BreakdownJob[]>([])
  const runningId = ref('')
  const busy = ref(false)
  const runnerError = ref('')
  const config = useConfigStore()
  const knowledge = useKnowledgeStore()
  const novels = useNovelStore()
  let initial: Promise<void> | undefined
  let controller: AbortController | undefined

  const model = computed(() => config.getModelForTask('outline'))
  function initialize() {
    initial ||= loadBreakdownJobs().then(items => {
      jobs.value = items.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    }).catch(error => { initial = undefined; throw error })
    return initial
  }

  async function save(job: BreakdownJob, source?: BreakdownSource) {
    const next = await saveBreakdownJob(job, source)
    jobs.value = [next, ...jobs.value.filter(item => item.id !== job.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return next
  }

  function authorize(job: BreakdownJob) {
    const origin = job.source.origin
    if (origin.kind !== 'knowledge') return
    const entry = knowledge.knowledgeBases.find(base => base.id === origin.baseId)?.entries.find(item => item.id === origin.entryId)
    if (!entry || !canUseKnowledgeEntry(entry)) throw new Error('此知识条目已删除或当前保密设置禁止用于独立拆书。')
    return entry
  }

  function currentSource(job: BreakdownJob) {
    const origin = job.source.origin
    if (origin.kind === 'knowledge') return knowledgeBreakdownSource(origin.baseId, authorize(job)!, !!job.deep)
    if (origin.kind === 'manuscript') {
      const novel = novels.getNovel(origin.novelId)
      if (!novel || novel.status === 'trash') throw new Error('找不到拆书所用的作品。')
      return manuscriptBreakdownSource(novel, !!job.deep)
    }
  }

  function assertSourceVersion(job: BreakdownJob) {
    const origin = job.source.origin
    if (origin.kind === 'knowledge' && entrySourceVersion(origin.baseId, authorize(job)!) !== job.source.version) {
      throw new Error('知识库原文已变化，请更新拆书来源。')
    }
  }

  async function create(source: BreakdownSource, scope: BreakdownScope, selected: string[], singleBlock: BreakdownBlock | null,
    topic: string, calls: number, tokens: number, deep = false) {
    if (deep && (scope !== 'selected' || singleBlock)) throw new Error('请从样本速析开始。')
    await initialize()
    const selectedModel = model.value
    if (!selectedModel) throw new Error('请先在设置中配置分析或默认对话模型。')
    const limit = partLimit(selectedModel)
    const units = breakdownParts(source, selected, singleBlock, limit).map(part => ({ part }))
    const job: BreakdownJob = {
      id: crypto.randomUUID(), revision: 0, createdAt: new Date().toISOString(),
      source: { title: source.title, version: source.version, origin: source.origin }, title: source.title,
      scope, selected: [...new Set(units.map(unit => unit.part.sectionKey))], singleBlock, topic, model: options(selectedModel), partLimit: limit,
      calls, tokens, attempts: 0, usage: { ...EMPTY_BREAKDOWN_USAGE }, status: 'ready', units, archive: [], handoffs: [],
    }
    if (deep) job.deep = { phase: 'sample', directoryVersion: directoryVersion(source), sample: job.selected, summaries: [], receipts: [] }
    if (!units.length) throw new Error('请选择包含正文的范围。')
    assertSourceVersion(job)
    // Retain the same run only when the complete source and analysis settings match.
    const existing = !deep && jobs.value.find(item => !item.deep && JSON.stringify([item.source, item.selected, item.singleBlock, item.scope, item.topic, item.model.signature, item.model.id])
      === JSON.stringify([job.source, job.selected, job.singleBlock, job.scope, job.topic, job.model.signature, job.model.id]))
    return existing || save(job, source)
  }

  async function refreshSource(job: BreakdownJob, replacement?: BreakdownSource) {
    if (runningId.value === job.id || busy.value) throw new Error('请暂停后更新原文。')
    const source = replacement || currentSource(job)
    if (!source || source.version === job.source.version) throw new Error('原文版本没有变化。')
    if (job.singleBlock) throw new Error('原文段落的位置已变化，请从新版本重新选择该段。')
    let selected = job.selected
    if (job.scope === 'volume') {
      const previous = await loadBreakdownSource(job.id, job.source.version)
      const volume = previous?.sections.find(section => section.key === job.selected[0])?.volume
      selected = source.sections.filter(section => section.volume === volume).map(section => section.key)
    }
    if (job.scope === 'book') selected = source.sections.map(section => section.key)
    if (job.scope === 'opening') selected = openingSections(source)
    const parts = breakdownParts(source, selected, null, job.partLimit)
    if (!parts.length) throw new Error('新版原文中找不到原先选定的范围。')
    selected = [...new Set(parts.map(part => part.sectionKey))]
    if (job.deep && job.deep.sample.some(key => !selected.includes(key)))
      throw new Error('新版目录缺少已选样本。请新建精拆并重新选择样本，原记录会保留。')
    const oldUnits = new Map(job.units.map(unit => [unit.part.key, unit]))
    const kept = new Set<string>()
    const units = parts.map(part => {
      const old = oldUnits.get(part.key)
      if (!old || old.part.fingerprint !== part.fingerprint || !old.cards) return { part }
      kept.add(part.key)
      return { ...old, part, cards: relocateBreakdownCards(old.cards, old.part, part) }
    })
    const linked = (card: BreakdownCard) => job.handoffs.some(handoff => handoff.sourceVersion === job.source.version
      && handoff.links.some(link => link.cardId === card.id))
    const replacedCards = job.units.flatMap(unit => (unit.cards || []).filter(card => linked(card) || (!kept.has(unit.part.key) && card.edited)))
      .concat((job.report?.cards || []).filter(card => card.edited || linked(card)))
    if (job.deep) replacedCards.push(...job.deep.summaries.flatMap(s => s.cards.filter(c => c.edited)),
      ...(job.deep.corrections || []).map(row => row.card))
    return save({ ...job, selected, units, deep: job.deep && { ...job.deep, directoryVersion: directoryVersion(source), summaries: [], corrections: [], reviewKey: undefined, reviewContext: undefined },
      status: 'ready', error: undefined, report: undefined,
      archive: [...job.archive, ...replacedCards.map(card => ({ card, version: job.source.version }))],
      source: { ...job.source, version: source.version, title: source.title }, title: source.title }, source)
  }

  async function editCard(job: BreakdownJob, card: BreakdownCard) {
    if (runningId.value === job.id || busy.value) throw new Error('请暂停后编辑。')
    authorize(job)
    const replace = (cards?: BreakdownCard[]) => cards?.map(old => old.id === card.id ? { ...card, edited: true } : old)
    const editedUnit = job.units.find(u => u.cards?.some(c => c.id === card.id))
    const editedSummary = job.deep?.summaries.find(s => s.cards.some(c => c.id === card.id))
    let deep = job.deep
    if (deep) {
      if (!editedUnit && !editedSummary) throw new Error('未找到待校订的字段。')
      const source = await loadBreakdownSource(job.id, job.source.version)
      if (!source) throw new Error('原文不可用。')
      const changed = new Set([editedUnit?.part.key || editedSummary!.id])
      for (const plan of summaryPlan(source, job.units)) if (plan.children.some(c => changed.has(c))) changed.add(plan.id)
      const expired = deep.summaries.filter(s => s !== editedSummary && changed.has(s.id))
      deep = { ...deep, summaries: deep.summaries.filter(s => !expired.includes(s)).map(s => ({ ...s, cards: replace(s.cards)! })),
        corrections: [...deep.corrections || [], ...expired.flatMap(s => s.cards.filter(c => c.edited).map(card => ({ part: s.id, card })))] }
    }
    return save({ ...job, deep, status: deep && deep.summaries.length !== job.deep?.summaries.length ? 'ready' : job.status,
      units: job.units.map(unit => ({ ...unit, cards: replace(unit.cards) })),
      report: job.report && { ...job.report, cards: replace(job.report.cards)! },
      archive: job.archive })
  }

  async function confirmStructure(job: BreakdownJob, calls: number, tokens: number, retryKey?: string) {
    if (runningId.value || busy.value) throw new Error('请先暂停分析。')
    assertSourceVersion(job)
    const source = await loadBreakdownSource(job.id, job.source.version)
    if (!source || (currentSource(job)?.version || source.version) !== source.version) throw new Error('原文已变化，请更新拆书来源。')
    if (![calls, tokens].every(n => Number.isSafeInteger(n) && n > 0) || calls <= job.attempts || tokens <= job.usage.charged)
      throw new Error('请先提高累计调用和 Token 上限，保留可用额度。')
    const next = await save(expandStructure(job, source, retryKey))
    await resume(next, calls, tokens)
  }

  async function resume(initialJob: BreakdownJob, calls: number, tokens: number, summarize = false) {
    if (runningId.value || busy.value) throw new Error('已有拆书任务正在处理。')
    let job = initialJob
    if (job.deep && summarize) throw new Error('结构精拆需单独确认全书分析。')
    if (![calls, tokens].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('请设置有效的调用及 Token 上限。')
    const selectedModel = config.models.find(item => item.id === job.model.id)
    if (!selectedModel || modelSignature(selectedModel) !== job.model.signature) throw new Error('原分析模型的配置已变化，请恢复配置或新建拆书。')
    runningId.value = job.id
    runnerError.value = ''
    controller = new AbortController()
    const { signal } = controller
    try {
      assertSourceVersion(job)
      if (job.source.origin.kind === 'manuscript' && currentSource(job)?.version !== job.source.version) throw new Error('作品原文已变化，请更新拆书来源。')
      const source = await loadBreakdownSource(job.id, job.source.version)
      if (!source) throw new Error('当前版本的原文尚不可用。')
      if (job.deep) {
        const expected = expectedStructure(source, job)
        if (directoryVersion(source) !== job.deep.directoryVersion || expected.length !== job.units.length
          || expected.some((part, i) => part.key !== job.units[i].part.key || part.fingerprint !== job.units[i].part.fingerprint))
          throw new Error('目录或分析范围有变化，请核对漏章、重章并局部补跑。')
      }
      job = await save({ ...job, calls, tokens, status: 'running', error: undefined })
      const selectedModelSnapshot = { ...selectedModel }
      const runRequest = async (messages: ReturnType<typeof breakdownPartMessages>,
        record: (job: BreakdownJob, result: Awaited<ReturnType<typeof callAI>>, usage: BreakdownJob['usage']) => BreakdownJob, badReply = ''): Promise<boolean> => {
        const sent = breakdownRequestEstimate(messages)
        if (sent.charged > (selectedModelSnapshot.contextWindow || 8192)) throw new Error('本单元超过模型上下文容量。')
        // 预留和准入补上服务商每次额外计入的输入（见 requestOverhead.ts）。
        const overhead = requestOverhead(selectedModelSnapshot.id)
        const estimate = { ...sent, input: sent.input + overhead, charged: sent.charged + overhead }
        if (!canReserve({ calls: job.attempts, callLimit: job.calls, tokens: job.usage.charged, tokenLimit: job.tokens }, estimate.charged)) {
          job = await save({ ...job, status: 'budget', error: badReply ? badReply + '额度已用完，提高上限后会重试这一步。' : undefined })
          return false
        }
        // A durable reservation covers an interrupted or unreported request.
        assertSourceVersion(job)
        signal.throwIfAborted()
        const previousUsage = job.usage
        job = await save({ ...job, attempts: job.attempts + 1, usage: accumulateBreakdownUsage(job.usage, estimate) })
        assertSourceVersion(job)
        signal.throwIfAborted()
        const result = await callAI({ model: selectedModelSnapshot, messages, signal, maxTokens: BREAKDOWN_OUTPUT_TOKENS,
          // 按「多久没有新输出」判超时，慢模型只要还在输出就不会被打断。
          stream: true, onChunk: () => {},
          conversationId: 'breakdown:' + job.id, taskName: '拆书 · ' + job.title + (badReply ? '（重试）' : ''), noAutomaticRetry: true, disableThinking: true })
        signal.throwIfAborted()
        const usage = breakdownUsage(result, estimate)
        if (!usage.estimated) recordRequestOverhead(selectedModelSnapshot.id, sent.input, usage.input)
        const settled = { ...job, usage: accumulateBreakdownUsage(previousUsage, usage) }
        try {
          job = await save(record(settled, result, usage))
        } catch (error) {
          const malformed = error instanceof BreakdownFormatError
          if (malformed && !badReply) {
            job = await save(settled)
            return runRequest(withCorrection(messages, error.message), record, error.message)
          }
          job = await save({ ...settled, status: 'failed',
            error: errorMessage(error) + (malformed ? '已自动重试一次，前面的结果都保留。可以从中断处继续，反复出现请换一个模型。' : '') })
          return false
        }
        return true
      }
      const corrected = (key: string, cards: BreakdownCard[]) => cards.map(card =>
        job.deep?.corrections?.find(c => c.part === key && c.card.title === card.title)?.card || card)
      for (let index = 0; index < job.units.length; index++) {
        signal.throwIfAborted()
        const unit = job.units[index]
        if (unit.cards) continue
        const messages = job.deep ? structureMessages(source, unit.part, job.deep.reviewKey === unit.part.sectionKey ? job.deep.reviewContext : undefined)
          : breakdownPartMessages(source, unit.part, job.topic)
        if (!await runRequest(messages, (settled, result, usage) => {
          const cards = settled.deep ? corrected(unit.part.key, parseStructure(result, source, unit.part)) : parseBreakdownPart(result, source, unit.part)
          const units = [...settled.units]
          units[index] = { ...unit, cards, usage, ...(settled.deep ? { names: sourceNames(result.content, source, unit.part) } : {}) }
          return { ...settled, units }
        })) return
      }
      if (job.deep?.phase === 'full') {
        const results = new Map(job.units.map(unit => [unit.part.key, unit.cards!]))
        for (const plan of summaryPlan(source, job.units)) {
          const input = summaryRequest(plan, results, selectedModelSnapshot.contextWindow || 8192)
          const fingerprint = buildAnalysisSourceVersionId(JSON.stringify([plan.children, input.messages]))
          const previous = job.deep!.summaries.find(s => s.id === plan.id && s.fingerprint === fingerprint)
          if (previous) { results.set(plan.id, previous.cards); continue }
          if (!await runRequest(input.messages, (settled, result, usage) => {
            const { id, label, from, to } = plan
            const cards = corrected(id, input.parse(result))
            results.set(id, cards)
            return { ...settled, deep: { ...settled.deep!, summaries: [...settled.deep!.summaries.filter(s => s.id !== id),
              { id, label, from, to, fingerprint, cards, usage }] } }
          })) return
        }
      }
      if (summarize && !job.report) {
        signal.throwIfAborted()
        const input = breakdownReportInput(job, source, selectedModelSnapshot.contextWindow || 8192)
        if (input.coveredUnits < 1) throw new Error('当前没有可核验的原文依据可用于汇总。')
        if (!await runRequest(input.messages, (settled, result, usage) => ({
          ...settled, report: { cards: parseBreakdownCards(result.content, input.resolve), usage, coveredUnits: input.coveredUnits },
        }))) return
      }
      job = await save({ ...job, status: 'complete', deep: job.deep && { ...job.deep, reviewKey: undefined, reviewContext: undefined, corrections: [] } })
    } catch (error) {
      const note = signal.aborted ? undefined : safeAiErrorMessage(error, [selectedModel.apiKey])
      runnerError.value = note || ''
      try { await save({ ...job, status: signal.aborted ? 'paused' : 'failed', error: note }) }
      catch (saveError) { runnerError.value = errorMessage(saveError) }
    } finally {
      runningId.value = ''
      controller = undefined
    }
  }

  function pause() { controller?.abort() }

  async function remove(job: BreakdownJob) {
    if (runningId.value === job.id || busy.value) throw new Error('请先暂停分析再删除。')
    await deleteBreakdownJob(job.id)
    jobs.value = jobs.value.filter(item => item.id !== job.id)
  }

  function estimateStructure(source: BreakdownSource, selected: string[], full = false, job?: BreakdownJob) {
    const parts = breakdownParts(source, selected, null, job?.partLimit || (model.value ? partLimit(model.value) : 3800))
    const saved = new Map(job?.units.map(unit => [unit.part.key, unit]))
    const todo = parts.filter(part => !saved.get(part.key)?.cards || part.fingerprint !== saved.get(part.key)?.part.fingerprint)
    const summaries = full ? summaryPlan(source, parts.map(part => ({ part }))).length - (job?.deep?.summaries.length || 0) : 0
    const overhead = requestOverhead(job?.model.id || model.value?.id || '')
    const tokens = todo.reduce((n, part) => n + breakdownRequestEstimate(structureMessages(source, part)).charged + overhead, 0)
    return { calls: todo.length + summaries, tokens: tokens + summaries * (8000 + overhead) }
  }

  function estimate(source: BreakdownSource, selected: string[], singleBlock: BreakdownBlock | null, topic: string) {
    const limit = model.value ? partLimit(model.value) : 3800
    const parts = breakdownParts(source, selected, singleBlock, limit)
    const overhead = model.value ? requestOverhead(model.value.id) : 0
    return { calls: parts.length, characters: parts.reduce((sum, part) => sum + part.blocks.reduce((total, block) => total + block.end - block.start, 0), 0),
      tokens: parts.reduce((sum, part) => sum + breakdownRequestEstimate(breakdownPartMessages(source, part, topic)).charged + overhead, 0),
      requestOverhead: overhead }
  }

  return { jobs, model, runningId, busy, runnerError, initialize, save, authorize, assertSourceVersion, currentSource, create, refreshSource,
    editCard, resume, pause, remove, estimate, estimateStructure, confirmStructure }
})
