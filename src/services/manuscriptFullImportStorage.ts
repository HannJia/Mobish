import type { FullImportJob, FullImportUnit } from './manuscriptFullImport'
import { isSettingPath } from './manuscriptFullImportAnalysis'

let database: Promise<IDBDatabase> | undefined

function openFullImportDb() {
  if (!database) {
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('mojian-v3-manuscript-full-import', 1)
      request.onupgradeneeded = () => {
        request.result.createObjectStore('jobs', { keyPath: 'id' }).createIndex('novelId', 'novelId')
      }
      request.onsuccess = () => {
        request.result.onversionchange = () => { request.result.close(); database = undefined }
        resolve(request.result)
      }
      request.onerror = () => reject(request.error)
    }).catch(error => { database = undefined; throw error })
  }
  return database
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
const isString = (value: unknown): value is string => typeof value === 'string'
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString)
const isInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isUsage = (value: unknown) => isObject(value) && isInteger(value.input) && isInteger(value.output)
  && typeof value.estimated === 'boolean'

function isEvidence(value: unknown): boolean {
  return isObject(value) && isString(value.id) && isString(value.chapterId)
    && isInteger(value.chapterNumber) && value.chapterNumber > 0 && isString(value.sourceVersionId)
    && isString(value.quote) && isInteger(value.start) && isInteger(value.end) && value.end === value.start + value.quote.length
}

function isFacts(value: unknown): boolean {
  return isObject(value)
    && Array.isArray(value.evidence) && value.evidence.every(isEvidence)
    && Array.isArray(value.characters) && value.characters.every(row => isObject(row)
      && ['name', 'identity', 'personality', 'description', 'status'].every(key => isString(row[key])) && isStrings(row.aliases) && isStrings(row.evidenceIds))
    && Array.isArray(value.settings) && value.settings.every(row => isObject(row)
      && isString(row.path) && isSettingPath(row.path) && isString(row.value) && isStrings(row.evidenceIds))
    && Array.isArray(value.threads) && value.threads.every(row => isObject(row)
      && isString(row.label) && isString(row.note) && isStrings(row.setup) && isStrings(row.advance) && isStrings(row.payoff))
}

function isUnit(value: unknown): value is FullImportUnit {
  if (!isObject(value) || !isString(value.id)
    || !isString(value.step) || !['extract', 'merge', 'volume', 'book'].includes(value.step)
    || !isStrings(value.chapterIds) || !isStrings(value.dependsOn)
    || !isString(value.status) || !['pending', 'running', 'done', 'skipped', 'failed'].includes(value.status)
    || (value.error !== undefined && !isString(value.error))
    || (value.usage !== undefined && !isUsage(value.usage))) return false
  if (value.step === 'extract') {
    const range = value.range
    if (!isString(value.baseContentVersion) || !isObject(range) || !isInteger(range.start) || !isInteger(range.end) || range.end < range.start) return false
  }
  if (value.output === undefined) return value.status !== 'done'
  if (value.step === 'extract' || value.step === 'merge') return isFacts(value.output)
  const output = value.output
  if (!isObject(output)) return false
  return value.step === 'book' ? isString(output.outline)
    : ['summary', 'keyTurningPoints', 'characterChanges'].every(key => isString(output[key]))
}

function isDraft(value: unknown): boolean {
  if (!isObject(value) || !isString(value.id) || !isString(value.baseValue) || !isString(value.proposedValue)
    || !isStrings(value.chapterIds) || !Array.isArray(value.evidence) || !value.evidence.every(isEvidence)
    || !isString(value.status) || !['pending', 'applied', 'discarded'].includes(value.status)
    || !isObject(value.target)) return false
  const target = value.target
  return target.kind === 'outline'
    || target.kind === 'setting' && isString(target.path) && isSettingPath(target.path)
    || target.kind === 'volume' && isString(target.volumeId)
      && isString(target.field) && ['summary', 'keyTurningPoints', 'characterChanges'].includes(target.field)
}

function isJob(value: unknown): value is FullImportJob {
  if (!isObject(value) || !['id', 'novelId', 'summaryJobId', 'createdAt', 'updatedAt'].every(key => isString(value[key]))
    || !isString(value.status) || !['ready', 'running', 'paused', 'budget', 'done', 'failed'].includes(value.status)
    || (value.pauseReason !== undefined && !isString(value.pauseReason))
    || !isStrings(value.chapterIds) || !isStrings(value.publishedCandidateIds)
    || !isInteger(value.usedTokens) || !isInteger(value.unverified)
    || !isInteger(value.effectiveConcurrency) || value.effectiveConcurrency < 1 || value.effectiveConcurrency > 3
    || !Array.isArray(value.units) || !value.units.every(isUnit)
    || !Array.isArray(value.drafts) || !value.drafts.every(isDraft)) return false
  const { options } = value
  if (!isObject(options) || !Array.isArray(options.items) || !options.items.length
    || !options.items.every(item => ['characters', 'settings', 'outline', 'foreshadowing'].includes(item))
    || (options.recentCount !== undefined && !isInteger(options.recentCount))
    || (options.concurrency !== 2 && options.concurrency !== 3) || !isInteger(options.budgetTokens)) return false
  const seen = new Set<string>()
  for (const unit of value.units) {
    if (seen.has(unit.id) || unit.dependsOn.some(id => !seen.has(id))) return false
    seen.add(unit.id)
  }
  return true
}

export async function loadFullImportJobs(): Promise<FullImportJob[]> {
  const db = await openFullImportDb()
  const rows = await new Promise<unknown[]>((resolve, reject) => {
    const request = db.transaction('jobs').objectStore('jobs').getAll()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return rows.filter(isJob)
}

function writeJobs(db: IDBDatabase, write: (store: IDBObjectStore) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('jobs', 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error || new Error('保存完整导入进度失败'))
    write(tx.objectStore('jobs'))
  })
}

export async function saveFullImportJob(job: FullImportJob, replacedId?: string): Promise<void> {
  const snapshot = JSON.parse(JSON.stringify(job))
  const db = await openFullImportDb()
  await writeJobs(db, store => {
    if (replacedId !== undefined) store.delete(replacedId)
    store.put(snapshot)
  })
}

export async function deleteFullImportJobsForNovel(novelId: string): Promise<void> {
  const db = await openFullImportDb()
  await writeJobs(db, store => {
    const request = store.index('novelId').openKeyCursor(novelId)
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      store.delete(cursor.primaryKey)
      cursor.continue()
    }
  })
}
