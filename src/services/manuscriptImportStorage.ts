import type { ImportJob, ImportUnit } from './manuscriptImportTask'

const STORAGE_KEY = 'mojian-manuscript-import-jobs-v1'
const jobStatuses = new Set(['ready', 'running', 'paused', 'budget', 'done', 'failed'])
const unitStatuses = new Set(['pending', 'running', 'done', 'skipped', 'failed'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isUnit(value: unknown): value is ImportUnit {
  if (!isRecord(value) || typeof value.chapterId !== 'string' || typeof value.baseContentVersion !== 'string'
    || !unitStatuses.has(value.status as string) || value.error !== undefined && typeof value.error !== 'string') return false
  const { usage } = value
  return usage === undefined || isRecord(usage) && isTokenCount(usage.input) && isTokenCount(usage.output)
    && typeof usage.estimated === 'boolean'
}

function isJob(value: unknown): value is ImportJob {
  if (!isRecord(value)) return false
  const { source, concurrency, effectiveConcurrency } = value
  return typeof value.id === 'string' && typeof value.novelId === 'string'
    && typeof value.createdAt === 'string' && typeof value.updatedAt === 'string'
    && jobStatuses.has(value.status as string) && (value.pauseReason === undefined || typeof value.pauseReason === 'string')
    && (concurrency === 2 || concurrency === 3) && (effectiveConcurrency === concurrency || effectiveConcurrency === 1)
    && isTokenCount(value.budgetTokens) && isTokenCount(value.usedTokens)
    && Array.isArray(value.units) && value.units.every(isUnit)
    && isRecord(source) && source.kind === 'manuscript' && typeof source.fileName === 'string'
    && typeof source.importedAt === 'string' && typeof source.authoredBySelf === 'boolean'
}

export function loadImportJobs(): ImportJob[] {
  const raw = localStorage.getItem(STORAGE_KEY)
  if (raw === null) return []
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return [] }
  return Array.isArray(parsed) ? parsed.filter(isJob) : []
}

export function saveImportJob(job: ImportJob): void {
  const jobs = loadImportJobs()
  const index = jobs.findIndex(item => item.id === job.id)
  if (index === -1) jobs.unshift(job)
  else jobs[index] = job
  localStorage.setItem(STORAGE_KEY, JSON.stringify(jobs))
}

export function deleteImportJobsForNovel(novelId: string): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(loadImportJobs().filter(job => job.novelId !== novelId)))
}
