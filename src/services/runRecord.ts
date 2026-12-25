import type { AiRun } from '@/types/reconstruction'
import { summaryPlan } from './deepBreakdown'
import type { BreakdownSource } from './bookBreakdownSource'
import type { BreakdownJob } from './bookBreakdownAnalysis'
import type { FullImportJob } from './manuscriptFullImport'
import type { Chapter } from '@/types/novel'

export interface RunStep {
  id: string
  label: string
  status: 'ready' | 'done' | 'failed' | 'running' | 'skipped'
  tokens?: number
}

export interface RunBudget {
  calls?: number
  callLimit?: number
  tokens?: number
  tokenLimit?: number
}

/** 从各任务已持久化的检查点投影，避免另存一份会过期的任务或正文。 */
export interface RunRecord extends RunBudget {
  id: string
  kind: '自动写作' | '完整导入' | '拆书' | '批量审校'
  steps: RunStep[]
  checkpoint?: string
  advice?: string
}

export function runAdvice(message?: string) {
  if (!message) return
  if (/输出上限|输出中断|没有写完|最大输出/.test(message)) return '模型没有写完。请在「设置 → 模型配置」调高最大输出 Token，再从中断处继续。'
  if (/余额|欠费|充值/.test(message)) return '服务商账户额度不足，请充值或更换模型后继续。'
  if (/预算|额度|上限|预留/.test(message)) return '核对剩余预算，调高上限后继续。'
  if (/401|403|密钥|权限/.test(message)) return '请在设置中检查模型权限和 API 密钥。'
  if (/429|限流|频繁/.test(message)) return '服务限流，请稍后继续。'
  if (/首次响应超时|没有新的输出|非流式请求超时|整次等待超时/.test(message)) return '可在「设置 → 模型配置 → 等待时间」中延长时限，再从中断处继续。'
  if (/超时|网络|连接/.test(message)) return '请检查网络和模型连接，再从中断处继续。'
  if (/版本|变化|已修改|已删除/.test(message)) return '原始内容有变化，请先核对受影响的章节。'
  if (/格式|证据|截断|输出/.test(message)) return '核对模型输出和原文依据，仅重试未完成的步骤。'
  return '请核对任务提示和已保存的结果，再继续。'
}

/** 默认上限比预估多留两成，模型回复格式不合格时够自动重试。 */
export const withRetryMargin = (estimate: number) => Math.ceil(estimate * 1.2)

export function canReserve(budget: RunBudget, tokens: number) {
  return [tokens, budget.calls, budget.callLimit, budget.tokens, budget.tokenLimit]
    .every(n => n === undefined || Number.isSafeInteger(n) && n >= 0)
    && (budget.callLimit === undefined || (budget.calls ?? 0) < budget.callLimit)
    && (budget.tokenLimit === undefined || (budget.tokens ?? 0) + tokens <= budget.tokenLimit)
}

export function breakdownRecord(job: BreakdownJob, source?: BreakdownSource): RunRecord {
  const names = new Map(source?.sections.map(s => [s.key, s.title]))
  const steps: RunStep[] = job.units.map((unit, i) => ({
    id: unit.part.key, label: (names.get(unit.part.sectionKey) || '') + ' · 分析单元 ' + (i + 1),
    status: unit.cards ? 'done' : 'ready', tokens: unit.usage?.charged,
  }))
  const summaries = new Map(job.deep?.summaries.map(s => [s.id, s]))
  const plans = job.deep?.phase === 'full' && source && job.units.every(u => names.has(u.part.sectionKey))
    ? summaryPlan(source, job.units) : job.deep?.summaries || []
  for (const plan of plans) {
    const saved = summaries.get(plan.id)
    steps.push({ id: plan.id, label: plan.label + ' · 目录 ' + plan.from + '–' + plan.to,
      status: saved ? 'done' : 'ready', tokens: saved?.usage.charged })
  }
  if (job.report) steps.push({ id: 'report', label: '跨章报告', status: 'done', tokens: job.report.usage.charged })
  const pending = steps.find(s => s.status === 'ready')
  if (pending && job.status === 'failed') pending.status = 'failed'
  return { kind: '拆书', id: job.id, calls: job.attempts, callLimit: job.calls, tokens: job.usage.charged,
    tokenLimit: job.tokens, steps, checkpoint: pending?.id, advice: runAdvice(job.status === 'budget' ? '预算' : job.error) }
}

export function importRecord(job: FullImportJob): RunRecord {
  const steps: RunStep[] = job.units.map((unit, index) => ({
    id: unit.id, label: ({ extract: '提取', merge: '合并', volume: '分卷', book: '全书' })[unit.step] + ' · ' + (index + 1),
    status: unit.status === 'pending' ? 'ready' : unit.status, tokens: unit.usage && unit.usage.input + unit.usage.output,
  }))
  return { id: job.id, kind: '完整导入', tokens: job.usedTokens, tokenLimit: job.options.budgetTokens, steps,
    checkpoint: steps.find(step => !['done', 'skipped'].includes(step.status))?.id,
    advice: runAdvice(job.pauseReason || job.units.find(u => u.error)?.error) }
}

export function autonomousRecord(run: AiRun): RunRecord {
  const steps: RunStep[] = (run.requests || []).map(r => ({ id: r.id, label: '第' + (r.chapterIndex + 1) + '章 · ' + ({ writing: '生成', review: '审校', analysis: '提取' })[r.phase],
    status: r.status === 'completed' ? 'done' : r.status === 'pending' ? 'running' : r.status === 'not_sent' ? 'skipped' : 'failed',
    tokens: r.inputTokens + r.outputTokens }))
  return { id: run.id, kind: '自动写作', steps, checkpoint: run.checkpoint, advice: runAdvice(run.error),
    tokens: run.usedTokens, tokenLimit: run.tokenBudget, calls: run.requests?.length, callLimit: run.requestLimit }
}

export function reviewStep(chapter: Chapter, current: boolean): RunStep {
  const progress = chapter.contentReviewCoverage
  return { id: chapter.id, label: '第' + (chapter.chapterIndex + 1) + '章'
    + (progress ? ' · ' + progress.completedChunks + '/' + progress.totalChunks + ' 段' : ''),
    status: current ? 'done' : progress?.status === 'failed' ? 'failed' : 'ready' }
}
