// 读作品库时章节并发读取（1.3.1 第 1.1 项）：并发上限加在读文件那一层，书和书一起读也不会互相等。
// 这里确认三件事：读回的内容和顺序与逐章读取完全一致；某一章损坏时照样报错、不再开始新的读取；
// 报错时已经打开的文件都已关好。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { ProjectBackup } from './projectBackup'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })
const require = createRequire(import.meta.url)
type Snapshot = { revision: string | null; backup: ProjectBackup }
type Kernel = { read(): Promise<Snapshot>; commit(input: { baseRevision: null; backup: ProjectBackup }): Promise<Snapshot> }
const { createProjectKernel } = require('../../app-main/projectKernel.cjs') as {
  createProjectKernel(options: { root: string; validateBackup: (value: unknown) => void; readConcurrency?: number }): Promise<Kernel>
}
const { validateBackup } = require('../../app-main/projectKernelRpc.cjs') as { validateBackup: (value: unknown) => void }
const { makeDatasetBackup } = require('../../scripts/benchmark-project-kernel.cjs') as {
  makeDatasetBackup(spec: { books: number; chapters: number; characters: number }): ProjectBackup
}
const sha = (value: string) => createHash('sha256').update(Buffer.from(value, 'utf8')).digest('hex')

let root: string
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'mojian-concurrent-read-')) })
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

async function saved(books: number) {
  const backup = makeDatasetBackup({ books, chapters: 10, characters: 5_000 })
  const kernel = await createProjectKernel({ root, validateBackup })
  const committed = await kernel.commit({ baseRevision: null, backup })
  return { backup, committed }
}

/** 把某本书某一章的正文文件改坏（文件名是正文的 SHA-256）。 */
async function corrupt(backup: ProjectBackup, book: number, chapter: number) {
  const novel = backup.novels[book]
  await writeFile(path.join(root, 'projects', sha(novel.id), 'chapters', sha(novel.chapters[chapter].content) + '.md'), 'corrupt')
}

/** 数内核打开了几个章节文件、还有几个没关。 */
function trackFiles() {
  const realOpen = fs.promises.open
  const stats = { chapterOpens: 0, stillOpen: 0 }
  vi.spyOn(fs.promises, 'open').mockImplementation(async (...args: Parameters<typeof realOpen>) => {
    const handle = await realOpen.apply(fs.promises, args)
    if (String(args[0]).includes(path.sep + 'chapters' + path.sep)) stats.chapterOpens++
    stats.stillOpen++
    const close = handle.close.bind(handle)
    handle.close = async () => { stats.stillOpen--; return close() }
    return handle
  })
  return stats
}

const readWith = async (readConcurrency: number) => (await createProjectKernel({ root, validateBackup, readConcurrency })).read()

describe('作品库并发读取', () => {
  it('多本书一起读：内容、顺序和版本号与逐章读取完全一致', async () => {
    const { backup, committed } = await saved(3)
    const serial = await readWith(1)
    const parallel = await readWith(8)
    expect(parallel).toEqual(serial)
    expect(parallel.revision).toBe(committed.revision)
    expect(parallel.backup.novels.map(novel => novel.chapters.map(chapter => chapter.content)))
      .toEqual(backup.novels.map(novel => novel.chapters.map(chapter => chapter.content)))
  })

  it('一章损坏时照样报错，后面的章不再开始读，打开的文件都关好', async () => {
    const { backup } = await saved(1)
    await corrupt(backup, 0, 0)
    const files = trackFiles()
    await expect(readWith(1)).rejects.toMatchObject({ code: 'PROJECT_CORRUPT' })
    expect(files.chapterOpens).toBe(1)
    expect(files.stillOpen).toBe(0)
  })

  it('多本书一起读时其中一本损坏：报错，打开的文件都关好', async () => {
    const { backup } = await saved(3)
    await corrupt(backup, 1, 4)
    const files = trackFiles()
    await expect(readWith(2)).rejects.toMatchObject({ code: 'PROJECT_CORRUPT' })
    expect(files.chapterOpens).toBeGreaterThan(0)
    expect(files.stillOpen).toBe(0)
  })

  it('并发上限只接受 1～64 的整数', async () => {
    for (const readConcurrency of [0, 65, 1.5]) {
      await expect(createProjectKernel({ root, validateBackup, readConcurrency })).rejects.toMatchObject({ code: 'PROJECT_INVALID' })
    }
  })
})
