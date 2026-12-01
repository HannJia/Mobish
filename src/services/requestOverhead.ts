// 有的中转站每次请求会额外计入一段输入（实测 aruhub 约 5,000 Token），软件按发送内容估算时看不到。
// 每次请求结束后记下「实际输入 − 估算输入」，按模型保留最近几次，预估和预算准入时按中位数补上。
const STORAGE_KEY = 'mojian-request-overhead-v1'
const SAMPLES = 10

type OverheadState = Record<string, number[]>

function load(): OverheadState {
  const raw = localStorage.getItem(STORAGE_KEY)
  if (raw === null) return {}
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return {} }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const state: OverheadState = {}
  for (const [modelId, samples] of Object.entries(parsed)) {
    if (Array.isArray(samples) && samples.every(value => Number.isSafeInteger(value) && value >= 0)) state[modelId] = samples.slice(-SAMPLES)
  }
  return state
}

/** 记下一次请求的额外输入。估算偏高时记 0，不往下调。 */
export function recordRequestOverhead(modelId: string, estimatedInput: number, actualInput: number): void {
  const state = load()
  state[modelId] = [...(state[modelId] ?? []), Math.max(0, actualInput - estimatedInput)].slice(-SAMPLES)
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
}

/** 这个模型每次请求额外计入的输入 Token（最近几次的中位数）；还没有记录时为 0。 */
export function requestOverhead(modelId: string): number {
  const samples = [...(load()[modelId] ?? [])].sort((a, b) => a - b)
  if (!samples.length) return 0
  const middle = Math.floor(samples.length / 2)
  return samples.length % 2 ? samples[middle] : Math.round((samples[middle - 1] + samples[middle]) / 2)
}
