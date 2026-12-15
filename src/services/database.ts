import initSqlJs, { Database, SqlJsStatic, SqlValue } from 'sql.js'
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import { initializeSchema, assertCurrentSchema, UnsupportedProjectSchemaError } from './databaseSchema'
import { openIndexedDatabase, writeIndexedDatabase, retainIndexedProjectBackup, type BrowserDatabaseSource } from './browserDatabaseStorage'

let SQL: SqlJsStatic | null = null
let db: Database | null = null
let saveQueue: Promise<void> = Promise.resolve()
let initialization: Promise<Database> | null = null
let browserStorageRevision: number
let browserRecoverySource: BrowserDatabaseSource | undefined
let transactionRows = 0
let lastTransactionStats = { rowsWritten: 0, sqlMs: 0, persistMs: 0, bytes: 0 }
export function getLastTransactionStats() { return { ...lastTransactionStats } }
let rowCacheEpoch = 0
export function getRowCacheEpoch() { return rowCacheEpoch }

// 检测是否在 Electron 环境中（有 IPC 可用）
function hasElectronIPC(): boolean {
  return !!window.electronAPI?.dbRead
}

// 初始化数据库
export async function initDb(): Promise<Database> {
  if (initialization) return initialization
  if (db) return db
  initialization = initializeDatabase().finally(() => { initialization = null })
  return initialization
}

export class DatabaseRecoveryError extends Error {
  constructor(public readonly backupAvailable: boolean, message = '数据库无法通过完整性检查。已停止写入，原文件未被覆盖。') {
    super(message)
    this.name = 'DatabaseRecoveryError'
  }
}

function checkedDatabase(data: Uint8Array): Database {
  const candidate = new SQL!.Database(data)
  try {
    const check = candidate.exec('PRAGMA integrity_check')
    if (check.length !== 1 || check[0].values.length !== 1 || check[0].values[0][0] !== 'ok') throw new Error('完整性检查失败')
    return candidate
  } catch (error) { candidate.close(); throw error }
}

function checkedBackup(data: Uint8Array | null): Database | null {
  if (!data) return null
  try {
    const candidate = checkedDatabase(data)
    try { assertCurrentSchema(candidate); return candidate } catch (error) { candidate.close(); throw error }
  } catch { return null }
}

async function readDesktopBackup(): Promise<Database | null> {
  try {
    const bytes = await window.electronAPI?.dbReadBackup?.()
    return bytes ? checkedBackup(new Uint8Array(bytes)) : null
  } catch { return null }
}

async function openBrowserDatabase(recovery?: 'backup' | 'empty'): Promise<Database> {
  const recoverySource = recovery ? browserRecoverySource : undefined
  if (recovery && !recoverySource) throw new Error('当前不在数据库恢复状态')

  let candidate: Database | null = null
  browserStorageRevision = await openIndexedDatabase((blobs, source) => {
    if (recovery) {
      candidate = recovery === 'backup' ? checkedBackup(blobs.backup) : new SQL!.Database()
      if (!candidate) throw new Error('没有通过完整性检查的备份')
      initializeSchema(candidate)
      return candidate.export()
    }
    try {
      if (blobs.main?.byteLength) candidate = checkedDatabase(blobs.main)
      else if (source.stored || blobs.main || blobs.backup) throw new Error('主库缺失或损坏')
      else candidate = new SQL!.Database()
      return initializeSchema(candidate) ? candidate.export() : undefined
    } catch (cause) {
      browserRecoverySource = source
      const backup = checkedBackup(blobs.backup)
      backup?.close()
      throw new DatabaseRecoveryError(!!backup, cause instanceof UnsupportedProjectSchemaError ? cause.message : undefined)
    }
  }, recoverySource).catch(error => {
    candidate?.close()
    throw error
  })
  browserRecoverySource = undefined
  db = candidate!
  rowCacheEpoch++
  return db
}

async function initializeDatabase(): Promise<Database> {
  if (!SQL) {
    SQL = await initSqlJs({
      locateFile: () => {
        const nodeProcess = (globalThis as typeof globalThis & {
          process?: { cwd?: () => string; versions?: { node?: string } }
        }).process
        if (nodeProcess?.versions?.node && sqlWasmUrl.startsWith('/')) {
          return (nodeProcess.cwd?.() || '.') + sqlWasmUrl
        }
        if (typeof document === 'undefined' && sqlWasmUrl.startsWith('/')) return '.' + sqlWasmUrl
        return sqlWasmUrl
      },
    })
  }

  if (!hasElectronIPC()) return openBrowserDatabase()

  let candidate: Database | null = null
  let schemaChanged: boolean
  try {
    const fileData = await window.electronAPI!.dbRead()
    candidate = fileData ? checkedDatabase(new Uint8Array(fileData)) : new SQL.Database()
    schemaChanged = initializeSchema(candidate)
  } catch (cause) {
    candidate?.close()
    const backup = await readDesktopBackup()
    const available = !!backup
    backup?.close()
    throw new DatabaseRecoveryError(available, cause instanceof UnsupportedProjectSchemaError ? cause.message : undefined)
  }
  db = candidate
  rowCacheEpoch++
  try {
    if (schemaChanged) await persistDatabase()
  } catch (error) {
    db = null
    candidate.close()
    throw error
  }
  return candidate
}

export async function recoverDatabase(mode: 'backup' | 'empty'): Promise<void> {
  if (!SQL || db || initialization) throw new Error('当前不在数据库恢复状态')
  if (!hasElectronIPC()) {
    await openBrowserDatabase(mode)
    return
  }
  const candidate = mode === 'backup' ? await readDesktopBackup() : new SQL.Database()
  if (!candidate) throw new Error('没有通过完整性检查的备份')
  try {
    if (!window.electronAPI?.dbPrepareRecovery) throw new Error('当前桌面版本不支持安全恢复，请更新后重试')
    await window.electronAPI.dbPrepareRecovery()
    initializeSchema(candidate)
    db = candidate
    rowCacheEpoch++
    await persistDatabase()
  } catch (error) {
    db = null
    candidate.close()
    throw error
  }
}

async function persistDatabase(): Promise<void> {
  if (!db) return
  const data = db.export()
  lastTransactionStats.bytes = data.byteLength
  if (hasElectronIPC()) {
    await window.electronAPI!.dbWrite(data.buffer as ArrayBuffer)
  } else {
    browserStorageRevision = await writeIndexedDatabase(data, browserStorageRevision)
  }
}

function enqueueWrite(write: () => Promise<void>): Promise<void> {
  const next = saveQueue.then(write)
  saveQueue = next.catch(() => undefined)
  return next
}

export async function retainProjectRestorePoint(serialized: string): Promise<void> {
  if (hasElectronIPC()) {
    if (!window.electronAPI?.dbRetainProjectBackup) throw new Error('请更新桌面程序后再使用安全导入')
    await window.electronAPI.dbRetainProjectBackup(serialized)
  } else {
    await retainIndexedProjectBackup(serialized)
  }
}


// 辅助函数：执行查询并返回 JSON 数组
export function queryAll<T>(sql: string, params?: SqlValue[]): T[] {
  if (!db) throw new Error('Database not initialized')
  
  const stmt = db.prepare(sql)
  if (params) {
    stmt.bind(params)
  }
  
  const results: T[] = []
  while (stmt.step()) {
    results.push(stmt.getAsObject() as unknown as T)
  }
  
  stmt.free()
  return results
}

// 辅助函数：执行写操作（注意：不再自动保存，需要调用者手动调用 saveDb() 或者使用 runTransaction）
export function execute(sql: string, params?: SqlValue[]): void {
  if (!db) throw new Error('Database not initialized')
  const safeParams = params ? params.map(p => p === undefined ? null : p) : undefined
  if (/^\s*(?:DELETE|UPDATE|REPLACE|INSERT\s+OR\s+REPLACE|DROP|ALTER)\b/i.test(sql)) rowCacheEpoch++
  db.run(sql, safeParams)
  transactionRows += db.getRowsModified()
}

// 事务包装器
export async function runTransaction(callback: () => void, options: { restoreOnWriteFailure?: boolean } = {}): Promise<void> {
  if (!db) throw new Error('Database not initialized')
  await enqueueWrite(async () => {
    transactionRows = 0
    const sqlStarted = performance.now()
    const before = options.restoreOnWriteFailure ? db!.export() : null
    try {
      db!.run('BEGIN TRANSACTION;')
      callback()
      db!.run('COMMIT;')
    } catch (error) {
      rowCacheEpoch++
      try { db!.run('ROLLBACK;') } catch { /* A failed COMMIT can close the transaction. */ }
      throw error
    }
    const persistStarted = performance.now()
    lastTransactionStats = { rowsWritten: transactionRows, sqlMs: persistStarted - sqlStarted, persistMs: 0, bytes: 0 }
    try { await persistDatabase(); lastTransactionStats.persistMs = performance.now() - persistStarted }
    catch (error) {
      rowCacheEpoch++
      if (before) {
        db!.close()
        db = new SQL!.Database(before)
      }
      throw error
    }
  })
}
