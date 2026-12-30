import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stubBrowserDatabase } from '@/test/browserDatabase'
import { readIndexedDatabase } from './browserDatabaseStorage'

// 每条用例重新载入 ./database 并开库，并行时约 3.2 秒，机器繁忙时接近 5 秒限时。
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const memory = new Map<string, string>()
beforeEach(() => {
  stubBrowserDatabase()
  vi.resetModules(); memory.clear(); vi.stubGlobal('window', {})
  vi.stubGlobal('localStorage', { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value), removeItem: (key: string) => memory.delete(key) })
})
afterEach(() => vi.unstubAllGlobals())

it('creates the complete current schema once and reopens without rewriting it', async () => {
  let db = await import('./database'); await db.initDb()
  expect(db.queryAll('PRAGMA user_version')).toEqual([{ user_version: 3 }])
  expect(db.queryAll<{ name: string }>('PRAGMA table_info(novels)').map(row => row.name)).toEqual(expect.arrayContaining(['cover_id', 'chapter_length_policy', 'inspiration_history']))
  expect(db.queryAll<{ name: string }>('PRAGMA table_info(chapters)').map(row => row.name)).toContain('content_review_coverage')
  const original = await readIndexedDatabase()
  vi.resetModules(); db = await import('./database'); await db.initDb()
  expect(await readIndexedDatabase()).toEqual(original)
})

it('rejects a database with missing required columns without altering or replacing it', async () => {
  let db = await import('./database'); await db.initDb()
  await db.runTransaction(() => {
    db.execute('ALTER TABLE novels DROP COLUMN cover_id')
    db.execute("INSERT INTO novels(id,title) VALUES('book','原始合成记录')")
  })
  const original = await readIndexedDatabase()
  vi.resetModules(); db = await import('./database')
  await expect(db.initDb()).rejects.toThrow('不支持的旧版本')
  expect(await readIndexedDatabase()).toEqual(original)
})

it('adds the optional panel binding column to existing databases and preserves old rows on reopen', async () => {
  let db = await import('./database'); await db.initDb()
  await db.runTransaction(() => {
    db.execute('ALTER TABLE data_panels DROP COLUMN character_id')
    db.execute("INSERT INTO data_panels(id,name) VALUES('legacy-panel','修炼册')")
  })
  vi.resetModules(); db = await import('./database'); await db.initDb()
  expect(db.queryAll('SELECT id, name, character_id FROM data_panels')).toEqual([{ id: 'legacy-panel', name: '修炼册', character_id: null }])
  expect(db.queryAll('PRAGMA user_version')).toEqual([{ user_version: 3 }])
})
