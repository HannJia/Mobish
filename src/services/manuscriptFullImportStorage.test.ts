import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import type { FullImportJob } from './manuscriptFullImport'
import { deleteFullImportJobsForNovel, loadFullImportJobs, saveFullImportJob } from './manuscriptFullImportStorage'

function job(id: string, novelId: string): FullImportJob {
  return {
    id, novelId, summaryJobId: `summary:${id}`, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    options: { items: ['characters'], concurrency: 2, budgetTokens: 50_000 },
    status: 'ready', effectiveConcurrency: 2, usedTokens: 0,
    chapterIds: ['c1'], units: [{
      id: 'extract:c1:0', step: 'extract', chapterIds: ['c1'], dependsOn: [], status: 'pending',
      range: { start: 0, end: 30 }, baseContentVersion: 'fingerprint',
    }],
    unverified: 0, drafts: [], publishedCandidateIds: [],
  }
}

it('round-trips valid jobs, rejects malformed units, and deletes only jobs for the selected novel', async () => {
  const one = job('one', 'first')
  const two = job('two', 'second')
  await saveFullImportJob(one)
  await saveFullImportJob(two)
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('mojian-v3-manuscript-full-import', 1)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('jobs', 'readwrite')
    tx.objectStore('jobs').put({ ...one, id: 'invalid', units: [{ ...one.units[0], output: { evidence: [] } }] })
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
  db.close()
  expect(await loadFullImportJobs()).toEqual([one, two])
  await deleteFullImportJobsForNovel(one.novelId)
  expect(await loadFullImportJobs()).toEqual([two])
})
