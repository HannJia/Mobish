const DATABASE_NAME = 'mojian-v3-project-storage'
const STORE_NAME = 'database'
const SNAPSHOT_KEY = 'current'
const LEGACY_ARCHIVE_KEY = 'legacy-local-storage'
export const BROWSER_DATABASE_KEY = 'mojian-v3-sqlite-db'
const BACKUP_KEY = BROWSER_DATABASE_KEY + '.bak'
const stale = () => new Error('其他浏览器窗口已更新本地项目，已停止覆盖。请保留当前编辑并重新打开项目。')
const corrupt = () => new Error('浏览器项目存储格式损坏，已停止覆盖。')

interface Blobs<T> {
  main: T | null
  backup: T | null
}

interface LegacySnapshot extends Blobs<string> {
  formatVersion?: never
  localBaseline: string | null
}

interface Snapshot extends Blobs<Uint8Array> {
  formatVersion: 1
  revision: number
  legacyCleanup?: true
}

export interface BrowserDatabaseSource {
  stored: Snapshot | LegacySnapshot | undefined
  local: Blobs<string>
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('浏览器项目存储正被其他窗口占用，请关闭旧窗口后重试。'))
  })
}

function isBinary(row: BrowserDatabaseSource['stored']): row is Snapshot {
  return row?.formatVersion === 1
}

function checked(value: unknown): BrowserDatabaseSource['stored'] {
  if (value === undefined) return undefined
  const row = value as Snapshot | LegacySnapshot
  if (isBinary(row)) {
    if (Number.isSafeInteger(row.revision) && row.revision > 0
      && (row.main === null || row.main instanceof Uint8Array)
      && (row.backup === null || row.backup instanceof Uint8Array)) return row
  } else if (row && row.formatVersion === undefined
    && (row.main === null || typeof row.main === 'string')
    && (row.backup === null || typeof row.backup === 'string')
    && (row.localBaseline === null || typeof row.localBaseline === 'string')) return row
  throw corrupt()
}

async function accessSnapshot<T>(
  mode: IDBTransactionMode,
  action: (value: unknown, store: IDBObjectStore, abort: (error: unknown) => void) => T,
  options?: IDBTransactionOptions,
): Promise<T> {
  const connection = await open()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = connection.transaction(STORE_NAME, mode, options)
      const store = transaction.objectStore(STORE_NAME)
      const request = store.get(SNAPSHOT_KEY)
      let result: T
      let failure: unknown
      const abort = (error: unknown) => {
        failure = error
        transaction.abort()
      }
      request.onsuccess = () => {
        try { result = action(request.result, store, abort) }
        catch (error) { abort(error) }
      }
      transaction.oncomplete = () => resolve(result)
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('读写浏览器项目存储失败。'))
    })
  } finally {
    connection.close()
  }
}

function decode(value: string | null): Uint8Array | null {
  return value === null ? null : Uint8Array.from(atob(value), character => character.charCodeAt(0))
}

function decodeBlobs(value: Blobs<string>): Blobs<Uint8Array> {
  return { main: decode(value.main), backup: decode(value.backup) }
}

function sameBytes(actual: unknown, expected: Uint8Array | null): boolean {
  return expected === null ? actual === null
    : actual instanceof Uint8Array && actual.length === expected.length && expected.every((byte, i) => byte === actual[i])
}

function sameSource(current: BrowserDatabaseSource, expected: BrowserDatabaseSource): boolean {
  const { stored, local } = current
  const before = expected.stored
  if (isBinary(stored) || isBinary(before)) {
    return isBinary(stored) && isBinary(before) && stored.revision === before.revision
  }
  return stored?.main === before?.main && stored?.backup === before?.backup
    && stored?.localBaseline === before?.localBaseline
    && local.main === expected.local.main && local.backup === expected.local.backup
}

function verifySnapshot(store: IDBObjectStore, snapshot: Snapshot, abort: (error: Error) => void): void {
  const request = store.get(SNAPSHOT_KEY)
  request.onsuccess = () => {
    const saved = request.result as Snapshot | undefined
    if (saved?.formatVersion !== snapshot.formatVersion || saved.revision !== snapshot.revision
      || saved.legacyCleanup !== snapshot.legacyCleanup
      || !sameBytes(saved.main, snapshot.main) || !sameBytes(saved.backup, snapshot.backup)) {
      abort(new Error('浏览器项目存储迁移回读核对失败。'))
    }
  }
}

function archiveLegacyLocalStorage(store: IDBObjectStore, local: Blobs<string>, abort: (error: Error) => void): void {
  const blobs = decodeBlobs(local)
  const request = store.get(LEGACY_ARCHIVE_KEY)
  request.onsuccess = () => {
    const saved = request.result as (Blobs<Uint8Array> & { archivedAt: number }) | undefined
    const mismatch = () => abort(new Error('浏览器旧库归档回读核对失败。'))
    if (saved !== undefined) {
      if (!saved || typeof saved.archivedAt !== 'number'
        || (local.main !== null && !sameBytes(saved.main, blobs.main))
        || (local.backup !== null && !sameBytes(saved.backup, blobs.backup))) mismatch()
      return
    }
    const archivedAt = Date.now()
    store.put({ ...blobs, archivedAt }, LEGACY_ARCHIVE_KEY)
    const readback = store.get(LEGACY_ARCHIVE_KEY)
    readback.onsuccess = () => {
      const copy = readback.result as (Blobs<Uint8Array> & { archivedAt: number }) | undefined
      if (copy?.archivedAt !== archivedAt || !sameBytes(copy.main, blobs.main) || !sameBytes(copy.backup, blobs.backup)) mismatch()
    }
  }
}

/** Keep the old writer's lock through migration and removal of the old keys. */
export async function openIndexedDatabase(
  prepare: (blobs: Blobs<Uint8Array>, source: BrowserDatabaseSource) => Uint8Array | undefined,
  recovery?: BrowserDatabaseSource,
): Promise<number> {
  if (!globalThis.navigator?.locks) {
    throw new Error('这个浏览器版本太旧，无法安全保存作品。请用新版 Chrome、Edge、Firefox 或 Safari 打开。')
  }
  return navigator.locks.request('mojian-local-database-write', async () => {
    const { revision, local } = await accessSnapshot('readwrite', (value, store, abort) => {
      const stored = checked(value)
      const binary = isBinary(stored)
      const local = !binary || stored.legacyCleanup
        ? { main: localStorage.getItem(BROWSER_DATABASE_KEY), backup: localStorage.getItem(BACKUP_KEY) }
        : { main: null, backup: null }
      const source = { stored, local }
      if (recovery && !sameSource(source, recovery)) throw stale()

      const hasLocal = local.main !== null || local.backup !== null
      // An old IndexedDB snapshot is authoritative even when localBaseline differs.
      const blobs = binary ? stored : decodeBlobs(stored ?? local)
      const main = prepare(blobs, source)
      if (main === undefined && binary) return { revision: stored.revision, local }
      if (!binary && stored && hasLocal) archiveLegacyLocalStorage(store, local, abort)
      if (recovery) store.put(blobs, 'recovery:' + crypto.randomUUID())

      const snapshot: Snapshot = {
        formatVersion: 1,
        revision: binary ? stored.revision + 1 : 1,
        main: main ?? blobs.main,
        backup: binary && !recovery ? (stored.main ?? stored.backup) : blobs.backup,
      }
      // If cleanup is interrupted after commit, the next open can remove the copied keys.
      if (hasLocal) snapshot.legacyCleanup = true
      store.put(snapshot, SNAPSHOT_KEY)
      if (!binary) verifySnapshot(store, snapshot, abort)
      return { revision: snapshot.revision, local }
    }, { durability: 'strict' })
    if (local.main !== null && localStorage.getItem(BROWSER_DATABASE_KEY) === local.main) localStorage.removeItem(BROWSER_DATABASE_KEY)
    if (local.backup !== null && localStorage.getItem(BACKUP_KEY) === local.backup) localStorage.removeItem(BACKUP_KEY)
    return revision
  })
}

export async function readIndexedDatabase(): Promise<Snapshot | undefined> {
  return accessSnapshot('readonly', value => {
    const saved = checked(value)
    if (saved && !isBinary(saved)) throw corrupt()
    return saved
  })
}

/** Compare the revision and rotate the backup in the same transaction. */
export async function writeIndexedDatabase(main: Uint8Array, expected: number): Promise<number> {
  return accessSnapshot('readwrite', (value, store) => {
    const saved = checked(value)
    if (!isBinary(saved) || saved.revision !== expected) throw stale()
    const revision = saved.revision + 1
    store.put({ formatVersion: 1, revision, main, backup: saved.main ?? saved.backup } satisfies Snapshot, SNAPSHOT_KEY)
    return revision
  })
}

/** Save the pre-import project before cloud merge or project replacement. */
export async function retainIndexedProjectBackup(serialized: string): Promise<void> {
  const connection = await open()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = connection.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).put(serialized, 'before-import')
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error || new Error('保存合并前保护备份失败。'))
    })
  } finally {
    connection.close()
  }
}
