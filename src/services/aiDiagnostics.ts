import type { ChatCompletionResult } from './ai'

const FINISH_REASONS = new Set(['stop', 'length', 'content_filter', 'tool_calls', 'function_call', 'client_stop'])
const REASONING_ONLY_TRUNCATION_REASON = '思考过程用光了输出上限。请在「设置 → 模型配置」中调高该模型的「最大输出 Token 数」后重试。'
const CONTENT_TRUNCATION_REASON = '内容写到一半就到了输出上限。请在「设置 → 模型配置」中调高该模型的「最大输出 Token 数」后重试。'

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isReasoningOnlyTruncation(result: ChatCompletionResult): boolean {
  const reasoningTokens = result.usage?.completion_tokens_details?.reasoning_tokens
  return result.finishReason === 'length' && isTokenCount(reasoningTokens) && reasoningTokens > 0 && !result.content.trim()
}

/** Copy only known numeric counters; never retain provider text or unknown fields. */
export function safeAiUsage(value: unknown): ChatCompletionResult['usage'] {
  if (!isRecord(value)) return undefined
  const usage: NonNullable<ChatCompletionResult['usage']> = {}
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens'] as const) {
    const count = value[key]
    if (isTokenCount(count)) usage[key] = count
  }
  const details = value.completion_tokens_details
  if (isRecord(details)) {
    const count = details.reasoning_tokens
    if (isTokenCount(count)) usage.completion_tokens_details = { reasoning_tokens: count }
  }
  return Object.keys(usage).length ? usage : undefined
}

/** Deliberately excludes response text, prompts, URLs and credentials. */
export function structuredOutputDiagnostic(result: ChatCompletionResult): string {
  const finish = !result.finishReason ? '未提供' : FINISH_REASONS.has(result.finishReason) ? result.finishReason : '未知'
  const tokens = result.usage?.completion_tokens
  const reasoningTokens = result.usage?.completion_tokens_details?.reasoning_tokens
  const hasReasoningUsage = isTokenCount(reasoningTokens)
  const reasoningOnlyTruncation = isReasoningOnlyTruncation(result)
  return `结束原因：${finish}；正文长度：${result.content.length} 字符`
    + (isTokenCount(tokens) ? `；输出用量：${tokens} Token` : '')
    + (hasReasoningUsage ? `；推理用量：${reasoningTokens} Token` : '')
    + (reasoningOnlyTruncation ? `。${REASONING_ONLY_TRUNCATION_REASON}` : '')
}

/** 输出没写完的原因和怎么办；正常写完返回空字符串。 */
export function incompleteOutputReason(result: ChatCompletionResult): string {
  if (!result.finishReason || result.finishReason === 'stop') return ''
  if (result.finishReason === 'length') {
    return isReasoningOnlyTruncation(result)
      ? REASONING_ONLY_TRUNCATION_REASON
      : CONTENT_TRUNCATION_REASON
  }
  const finish = FINISH_REASONS.has(result.finishReason) ? result.finishReason : '未知'
  return `模型提前结束了输出（结束原因：${finish}）。请重试，或换一个模型。`
}

export function assertStructuredOutputComplete(result: ChatCompletionResult, task: string): void {
  if (result.finishReason && result.finishReason !== 'stop') {
    const extra = result.finishReason === 'length' && !isReasoningOnlyTruncation(result)
      ? incompleteOutputReason(result)
      : ''
    throw new Error(`${task}输出未正常完成，未采用部分结果（${structuredOutputDiagnostic(result)}${extra ? `。${extra}` : ''}）`)
  }
  if (!result.content.trim()) {
    throw new Error(`${task}未返回正文，未采用空结果（${structuredOutputDiagnostic(result)}）`)
  }
}

/** Validate the entire JSON object so a nested fragment cannot pass after truncation. */
export function validateStructuredJson(content: string, task: string): void {
  const trimmed = content.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  let value: unknown
  try { value = JSON.parse(fenced?.[1] ?? trimmed) } catch { /* Report a task-specific error below. */ }
  if (!isRecord(value)) throw new Error(`${task}未返回完整的 JSON 对象，未采用部分结果。`)
}

export function safeAiErrorMessage(error: unknown, secrets: string[] = []): string {
  let text = error instanceof Error ? error.message : String(error ?? '')
  for (const secret of secrets) if (secret) text = text.split(secret).join('[已隐藏]')
  return text
    .replace(/\bBearer\s+[^\s"'<>]+/gi, 'Bearer [已隐藏]')
    .replace(/\bsk-[A-Za-z0-9_-]+/g, '[已隐藏]')
    .replace(/((?:api[_-]?key|access[_-]?token|authorization)\s*["']?\s*[:=]\s*["']?)[^\s"'&,}]+/gi, '$1[已隐藏]')
    .replace(/https?:\/\/[^\s<>"']+/gi, '[接口地址已隐藏]')
    .slice(0, 1600)
}
