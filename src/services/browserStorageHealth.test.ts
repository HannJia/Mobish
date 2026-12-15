import { afterEach, describe, expect, it, vi } from 'vitest'
import { backupReminder, readBrowserStorage, requestPersistentStorage } from './browserStorageHealth'

const now = Date.parse('2026-12-14T12:00:00Z')
const base = { lastBackup: '', hasWork: true, hasSavedChapter: true, snoozedUntil: 0, now, iosSafari: false }
const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString()

describe('备份提醒', () => {
  it('reminds after the first saved chapter and after seven days without a backup', () => {
    expect(backupReminder(base)).toContain('建议现在备份一份')
    expect(backupReminder({ ...base, hasSavedChapter: false })).toBe('')
    expect(backupReminder({ ...base, lastBackup: daysAgo(6) })).toBe('')
    expect(backupReminder({ ...base, lastBackup: daysAgo(9) })).toContain('已经 9 天没备份了')
  })

  it('stays quiet without works or while snoozed, and adds the Safari advice', () => {
    expect(backupReminder({ ...base, hasWork: false })).toBe('')
    expect(backupReminder({ ...base, snoozedUntil: now + 1 })).toBe('')
    expect(backupReminder({ ...base, iosSafari: true })).toContain('添加到主屏幕')
  })
})

describe('浏览器存储', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('asks for persistence only when not yet granted', async () => {
    const persist = vi.fn(async () => true)
    vi.stubGlobal('navigator', { storage: { persisted: async () => false, persist } })
    await expect(requestPersistentStorage()).resolves.toBe(true)
    vi.stubGlobal('navigator', { storage: { persisted: async () => true, persist } })
    await expect(requestPersistentStorage()).resolves.toBe(true)
    expect(persist).toHaveBeenCalledTimes(1)
    vi.stubGlobal('navigator', {})
    await expect(requestPersistentStorage()).resolves.toBeNull()
  })

  it('reads usage and reports unsupported parts as unknown', async () => {
    vi.stubGlobal('navigator', { storage: { estimate: async () => ({ usage: 2048, quota: 4096 }), persisted: async () => false } })
    await expect(readBrowserStorage()).resolves.toEqual({ usage: 2048, quota: 4096, persisted: false })
    vi.stubGlobal('navigator', {})
    await expect(readBrowserStorage()).resolves.toEqual({ usage: null, quota: null, persisted: null })
  })
})
