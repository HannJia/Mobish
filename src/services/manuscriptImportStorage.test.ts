import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteImportJobsForNovel, loadImportJobs, saveImportJob } from './manuscriptImportStorage'
import type { ImportJob } from './manuscriptImportTask'

const key = 'mojian-manuscript-import-jobs-v1'
const now = '2026-01-01T00:00:00.000Z'
function job(id: string, novelId = 'novel'): ImportJob {
  return {
    id, novelId, createdAt: now, updatedAt: now, status: 'ready', concurrency: 2, effectiveConcurrency: 2,
    budgetTokens: 5_000, usedTokens: 0,
    source: { kind: 'manuscript', fileName: '小说.txt', importedAt: now, authoredBySelf: false },
    units: [{ chapterId: 'chapter', status: 'pending', baseContentVersion: 'fingerprint' }],
  }
}

describe('manuscript import storage', () => {
  beforeEach(() => {
    const data = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('reads saved jobs and overwrites by id', () => {
    const saved = job('a')
    saveImportJob(saved)
    expect(loadImportJobs()).toEqual([saved])
    saveImportJob({ ...saved, status: 'paused' })
    expect(loadImportJobs()).toEqual([{ ...saved, status: 'paused' }])
  })

  it('skips malformed rows and handles malformed JSON', () => {
    const good = job('a')
    localStorage.setItem(key, JSON.stringify([null, { ...good, source: undefined }, { ...good, units: [{ status: 'other' }] }, good]))
    expect(loadImportJobs()).toEqual([good])
    localStorage.setItem(key, '[')
    expect(loadImportJobs()).toEqual([])
  })

  it('deletes all jobs for the specified novel', () => {
    const other = job('b', 'other')
    saveImportJob(job('a'))
    saveImportJob(other)
    saveImportJob(job('c'))
    deleteImportJobsForNovel('novel')
    expect(loadImportJobs()).toEqual([other])
  })
})
