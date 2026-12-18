import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { IDBObjectStore as FakeObjectStore } from 'fake-indexeddb'
import { stubBrowserDatabase } from '@/test/browserDatabase'
import { BROWSER_DATABASE_KEY as key, readIndexedDatabase, writeIndexedDatabase } from './browserDatabaseStorage'

const memory = new Map<string, string>()
// 数据库文件有三十多万字节，vitest 逐字节深比较一次要 0.8～1.6 秒，一条用例比几次就逼近 5 秒超时。
// 改为比较长度加 SHA-256 摘要：字节不同摘要就不同，严格程度不变。
const digest = (bytes: Uint8Array | null | undefined) => bytes == null ? bytes : `${bytes.length}:${createHash('sha256').update(bytes).digest('hex')}`
const digested = (row: object | undefined) => row && Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Uint8Array ? digest(value) : value]))
beforeEach(() => {
  vi.resetModules()
  memory.clear()
  stubBrowserDatabase()
  vi.stubGlobal('window', {})
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    removeItem: (key: string) => memory.delete(key),
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('database recovery without destructive fallback', () => {
  it('initializes a fresh binary database once and leaves its healthy backup unchanged on reopen', async () => {
    let database = await import('./database')
    const [a, b] = await Promise.all([database.initDb(), database.initDb()])
    expect(a).toBe(b)
    expect(await readIndexedDatabase()).toMatchObject({ main: expect.any(Uint8Array), backup: null, revision: 1 })
    expect(memory.size).toBe(0)
    await database.runTransaction(() => database.execute("INSERT INTO novels(id,title) VALUES ('a','已保存作品')"))
    const before = await readIndexedDatabase()
    vi.resetModules(); database = await import('./database'); await database.initDb()
    expect(digested(await readIndexedDatabase())).toEqual(digested(before))
    expect(database.queryAll('SELECT title FROM novels')).toEqual([{ title: '已保存作品' }])
  })

  it('keeps the localStorage manuscript after a failed migration and opens it on retry', async () => {
    const database = await import('./database'); await database.initDb()
    await database.runTransaction(() => database.execute("INSERT INTO novels(id,title) VALUES ('kept','手稿')"))
    const { main, backup } = (await readIndexedDatabase())!
    stubBrowserDatabase()
    const encode = (bytes: Uint8Array) => btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
    memory.set(key, encode(main!))
    memory.set(key + '.bak', encode(backup!))

    vi.resetModules()
    const reopened = await import('./database')
    vi.spyOn(FakeObjectStore.prototype, 'put').mockImplementationOnce(() => { throw new DOMException('quota', 'QuotaExceededError') })
    await expect(reopened.initDb()).rejects.toMatchObject({ name: 'QuotaExceededError' })
    expect(await readIndexedDatabase()).toBeUndefined()
    expect([...memory]).toEqual([[key, encode(main!)], [key + '.bak', encode(backup!)]])
    await reopened.initDb()
    expect(reopened.queryAll('SELECT title FROM novels')).toEqual([{ title: '手稿' }])
    expect(digested(await readIndexedDatabase())).toMatchObject({ main: digest(main), backup: digest(backup), revision: 1 })
    expect(memory.size).toBe(0)
  })

  it('recovers a damaged primary from its backup and archives both original blobs', async () => {
    let database = await import('./database'); await database.initDb()
    await database.runTransaction(() => database.execute("INSERT INTO novels(id,title) VALUES ('kept','应保留正文')"))
    const before = (await readIndexedDatabase())!
    const damaged = new TextEncoder().encode('damaged-original')
    await writeIndexedDatabase(damaged, before.revision)
    vi.resetModules(); database = await import('./database')
    await expect(database.initDb()).rejects.toMatchObject({ name: 'DatabaseRecoveryError', backupAvailable: true })
    expect(digested(await readIndexedDatabase())).toMatchObject({ main: digest(damaged), backup: digest(before.main) })
    const put = vi.spyOn(FakeObjectStore.prototype, 'put')
    await database.recoverDatabase('backup')
    const archived = put.mock.calls.filter(([, archiveKey]) => typeof archiveKey === 'string' && /^recovery:/.test(archiveKey))
    expect(archived.map(([value]) => digested(value as object))).toContainEqual(expect.objectContaining({ main: digest(damaged), backup: digest(before.main) }))
    expect(digested(await readIndexedDatabase())).toMatchObject({ backup: digest(before.main), revision: before.revision + 2 })
    vi.resetModules(); database = await import('./database'); await database.initDb()
    expect(database.queryAll('SELECT title FROM novels')).toEqual([{ title: '应保留正文' }])
  })

  it('rejects an internally corrupt SQLite file even if its header is valid', async () => {
    let database = await import('./database'); await database.initDb()
    await database.runTransaction(() => database.execute("INSERT INTO novels(id,title) VALUES ('a','重要稿件')"))
    const before = (await readIndexedDatabase())!
    const bytes = before.main!
    bytes[100] = 0xff // B-tree header, not the SQLite file magic.
    await writeIndexedDatabase(bytes, before.revision)
    vi.resetModules()
    database = await import('./database')
    await expect(database.initDb()).rejects.toMatchObject({ name: 'DatabaseRecoveryError' })
    expect(digest((await readIndexedDatabase())?.main)).toBe(digest(bytes))
  })

  it('rolls back a failed browser import write without advancing the revision', async () => {
    const database = await import('./database'); await database.initDb()
    await database.runTransaction(() => database.execute("INSERT INTO novels(id,title) VALUES ('kept','原稿')"))
    const original = await readIndexedDatabase()
    vi.spyOn(FakeObjectStore.prototype, 'put').mockImplementationOnce(() => { throw new DOMException('quota', 'QuotaExceededError') })
    await expect(database.runTransaction(() => {
      database.execute('DELETE FROM novels')
      database.execute("INSERT INTO novels(id,title) VALUES ('new','未能写入')")
    }, { restoreOnWriteFailure: true })).rejects.toMatchObject({ name: 'QuotaExceededError' })
    expect(digested(await readIndexedDatabase())).toEqual(digested(original))
    expect(database.queryAll('SELECT title FROM novels')).toEqual([{ title: '原稿' }])
    await database.runTransaction(() => database.execute("UPDATE novels SET title = '已重试'"))
    expect((await readIndexedDatabase())?.revision).toBe(original!.revision + 1)
  })

  it('does not fall back to browser storage or write anything after a desktop read failure', async () => {
    const write = vi.fn()
    vi.stubGlobal('window', { electronAPI: { dbRead: vi.fn().mockRejectedValue(new Error('磁盘读取失败')), dbWrite: write, dbReadBackup: vi.fn().mockResolvedValue(null) } })
    memory.set(key, 'stale-browser-data')
    const database = await import('./database')
    await expect(database.initDb()).rejects.toMatchObject({ name: 'DatabaseRecoveryError', backupAvailable: false })
    expect(write).not.toHaveBeenCalled()
    expect(memory.get(key)).toBe('stale-browser-data')
  })

  it('restores in-memory SQL after a failed atomic import write, and later saves can proceed', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', { electronAPI: { dbRead: vi.fn().mockResolvedValue(null), dbWrite: write } })
    const database = await import('./database')
    await database.initDb()
    await database.runTransaction(() => database.execute("INSERT INTO novels(id,title) VALUES ('a','原书')"))
    write.mockRejectedValueOnce(new Error('模拟写盘失败'))
    await expect(database.runTransaction(() => {
      database.execute('DELETE FROM novels')
      database.execute("INSERT INTO novels(id,title) VALUES ('b','不应保留的新书')")
    }, { restoreOnWriteFailure: true })).rejects.toThrow('模拟写盘失败')
    expect(database.queryAll<{ title: string }>('SELECT title FROM novels')).toEqual([{ title: '原书' }])
    await database.runTransaction(() => database.execute("UPDATE novels SET title = '重试成功'"))
    expect(database.queryAll<{ title: string }>('SELECT title FROM novels')[0].title).toBe('重试成功')
  })
})
