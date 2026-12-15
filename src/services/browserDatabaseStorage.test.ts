import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { IDBObjectStore as FakeObjectStore } from 'fake-indexeddb'
import { stubBrowserDatabase } from '@/test/browserDatabase'
import { BROWSER_DATABASE_KEY as key, openIndexedDatabase, readIndexedDatabase, writeIndexedDatabase } from './browserDatabaseStorage'
import { retainProjectRestorePoint } from './database'

const bytes = (value: string) => new TextEncoder().encode(value)
const backupKey = key + '.bak'
const archiveKey = 'legacy-local-storage'
const prepare = () => undefined
const memory = new Map<string, string>()

beforeEach(() => {
  memory.clear()
  stubBrowserDatabase()
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => memory.get(name) ?? null,
    removeItem: (name: string) => memory.delete(name),
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function record(key: string, value?: unknown): Promise<unknown> {
  const connection = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('mojian-v3-project-storage', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('database')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const transaction = connection.transaction('database', value === undefined ? 'readonly' : 'readwrite')
      const store = transaction.objectStore('database')
      const request = value === undefined ? store.get(key) : store.put(value, key)
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally { connection.close() }
}

it('migrates a localStorage-only database and clears just its two old keys', async () => {
  memory.set(key, btoa('legacy-main'))
  memory.set(backupKey, btoa('legacy-backup'))
  memory.set(key + '.recovery-fixture', 'recovery')
  memory.set('mojian-v3-before-import', 'protection')
  await record('before-import', 'indexed-protection')

  expect(await openIndexedDatabase(prepare)).toBe(1)
  expect(await readIndexedDatabase()).toMatchObject({ main: bytes('legacy-main'), backup: bytes('legacy-backup'), formatVersion: 1, revision: 1 })
  expect(await record(archiveKey)).toBeUndefined()
  expect(await record('before-import')).toBe('indexed-protection')
  expect([...memory]).toEqual([[key + '.recovery-fixture', 'recovery'], ['mojian-v3-before-import', 'protection']])
})

it('converts a string IndexedDB snapshot without rotating its backup', async () => {
  await record('current', { main: btoa('indexed-main'), backup: btoa('indexed-backup'), localBaseline: null })
  await openIndexedDatabase(prepare)
  expect(await readIndexedDatabase()).toEqual({ formatVersion: 1, revision: 1, main: bytes('indexed-main'), backup: bytes('indexed-backup') })
})

it('uses old IndexedDB even when localBaseline changed and archives both localStorage blobs once', async () => {
  memory.set(key, btoa('local-main'))
  memory.set(backupKey, btoa('local-backup'))
  await record('current', { main: btoa('indexed-main'), backup: null, localBaseline: btoa('stale-baseline') })

  await openIndexedDatabase(prepare)
  expect(await readIndexedDatabase()).toMatchObject({ main: bytes('indexed-main'), backup: null, revision: 1 })
  const archive = await record(archiveKey)
  expect(archive).toEqual({ main: bytes('local-main'), backup: bytes('local-backup'), archivedAt: expect.any(Number) })
  expect(memory.size).toBe(0)
  const put = vi.spyOn(FakeObjectStore.prototype, 'put')
  await openIndexedDatabase(prepare)
  expect(put).not.toHaveBeenCalled()
  expect(await record(archiveKey)).toEqual(archive)
})

it('leaves both old stores intact after a quota failure and migrates on the next open', async () => {
  const legacy = { main: btoa('indexed-main'), backup: null, localBaseline: null }
  memory.set(key, btoa('local-main'))
  memory.set(backupKey, btoa('local-backup'))
  await record('current', legacy)
  vi.spyOn(FakeObjectStore.prototype, 'put').mockImplementationOnce(() => { throw new DOMException('quota', 'QuotaExceededError') })

  await expect(openIndexedDatabase(prepare)).rejects.toMatchObject({ name: 'QuotaExceededError' })
  expect(await record('current')).toEqual(legacy)
  expect(await record(archiveKey)).toBeUndefined()
  expect([...memory]).toEqual([[key, btoa('local-main')], [backupKey, btoa('local-backup')]])
  await openIndexedDatabase(prepare)
  expect(await readIndexedDatabase()).toMatchObject({ main: bytes('indexed-main') })
  expect(await record(archiveKey)).toMatchObject({ main: bytes('local-main'), backup: bytes('local-backup') })
  expect(memory.size).toBe(0)
})

it('aborts a mismatched readback before committing or deleting either legacy source', async () => {
  const legacy = { main: btoa('indexed-main'), backup: null, localBaseline: null }
  await record('current', legacy)
  memory.set(key, btoa('local-main'))
  const put = FakeObjectStore.prototype.put
  vi.spyOn(FakeObjectStore.prototype, 'put').mockImplementationOnce(function (this: InstanceType<typeof FakeObjectStore>, value, key) {
    return put.call(this, { ...value, main: bytes('mismatch') }, key)
  })

  await expect(openIndexedDatabase(prepare)).rejects.toThrow('迁移回读核对失败')
  expect(await record('current')).toEqual(legacy)
  expect(await record(archiveKey)).toBeUndefined()
  expect(memory.get(key)).toBe(btoa('local-main'))
})

it('keeps legacy data and stops before migration when Web Locks are unavailable', async () => {
  memory.set(key, btoa('local-main'))
  vi.stubGlobal('navigator', {})
  await expect(openIndexedDatabase(prepare)).rejects.toThrow('这个浏览器版本太旧，无法安全保存作品。')
  expect(memory.get(key)).toBe(btoa('local-main'))
  expect(await record('current')).toBeUndefined()
})

it('serializes competing tab writes and refuses the stale revision atomically', async () => {
  const revision = await openIndexedDatabase(() => bytes('a'))
  const outcomes = await Promise.allSettled([writeIndexedDatabase(bytes('b'), revision), writeIndexedDatabase(bytes('c'), revision)])
  expect(outcomes.filter(row => row.status === 'fulfilled')).toHaveLength(1)
  expect(outcomes.find(row => row.status === 'rejected')).toMatchObject({ reason: { message: expect.stringContaining('其他浏览器窗口已更新') } })
  const saved = (await readIndexedDatabase())!
  expect([98, 99]).toContain(saved.main![0])
  expect(saved.backup).toEqual(bytes('a'))
  expect(saved.revision).toBe(revision + 1)
})

it('writes the pre-import protection snapshot directly to IndexedDB', async () => {
  vi.stubGlobal('window', {})
  memory.set('mojian-v3-before-import', 'legacy-protection')
  await retainProjectRestorePoint('synthetic-project-before-cloud-merge')
  expect(await record('before-import')).toBe('synthetic-project-before-cloud-merge')
  expect(memory.get('mojian-v3-before-import')).toBe('legacy-protection')
})
