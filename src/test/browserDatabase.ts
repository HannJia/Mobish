import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { vi } from 'vitest'

// 每次调用换一个空的内存 IndexedDB。navigator.locks 由 src/test/setupBrowserDatabase.ts 统一提供：
// 不要替换整个 navigator，sql.js 会读 navigator.language，替换后的对象读不到。
export function stubBrowserDatabase(factory = new IDBFactory()) {
  vi.stubGlobal('indexedDB', factory)
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
}

type Saved = { formatVersion: 1; revision: number; main: Uint8Array | null; backup: Uint8Array | null }

/**
 * 内存版浏览器作品库，写入只隔一个微任务。给不测存储本身、按「flushPromises 一次就写完」写的界面测试用：
 * vi.mock('@/services/browserDatabaseStorage', async () => (await import('@/test/browserDatabase')).memoryBrowserDatabase())
 */
export function memoryBrowserDatabase() {
  let saved: Saved | undefined
  const none = { main: null, backup: null }
  return {
    BROWSER_DATABASE_KEY: 'mojian-v3-sqlite-db',
    async openIndexedDatabase(prepare: (blobs: { main: Uint8Array | null; backup: Uint8Array | null }, source: never) => Uint8Array | undefined) {
      const main = prepare(saved ?? none, { stored: saved, local: none } as never)
      if (main !== undefined || !saved) {
        saved = { formatVersion: 1, revision: (saved?.revision ?? 0) + 1, main: main ?? saved?.main ?? null, backup: saved?.main ?? null }
      }
      return saved.revision
    },
    async readIndexedDatabase() { return saved },
    async writeIndexedDatabase(main: Uint8Array, expected: number) {
      if (!saved || saved.revision !== expected) throw new Error('其他浏览器窗口已更新本地项目，已停止覆盖。')
      saved = { formatVersion: 1, revision: expected + 1, main, backup: saved.main }
      return saved.revision
    },
    async retainIndexedProjectBackup() {},
  }
}
