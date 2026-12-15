// 浏览器里的作品库存在 IndexedDB（2026-12-14 起不再用 localStorage）。Node 测试环境没有 IndexedDB 和
// navigator.locks：这里给每个测试文件一份空的内存 IndexedDB 和一个不互斥的锁。
// 需要特定行为的测试仍可以用 vi.stubGlobal 覆盖（见 src/test/browserDatabase.ts）。
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

if (!globalThis.indexedDB) {
  Object.assign(globalThis, { indexedDB: new IDBFactory(), IDBKeyRange })
}
if (globalThis.navigator && !globalThis.navigator.locks) {
  const locks = { request: async (_name: string, callback: () => unknown) => callback() }
  Object.defineProperty(globalThis.navigator, 'locks', { value: locks, configurable: true })
}
