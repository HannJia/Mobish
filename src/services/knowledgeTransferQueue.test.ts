import { afterEach, expect, it, vi } from 'vitest'
import { CloudApiError, CloudNetworkError } from './cloudSyncApi'
import { getCachedPart, type RestoreCatalog } from './knowledgeParts'
import { createKnowledgeQueue } from './knowledgeTransferQueue'

vi.mock('./knowledgeParts', async importOriginal => ({
  ...await importOriginal<typeof import('./knowledgeParts')>(),
  getCachedPart: vi.fn(),
}))

const target: RestoreCatalog = {
  identity: 'https://sync.example', userId: 'user', knowledgeKey: 'knowledge:library',
  version: 1, name: '资料库', fullHash: 'full', head: { hash: 'head', bytes: 1 }, tail: { hash: 'tail', bytes: 1 },
  entries: ['first', 'last'].map((hash, order) => ({ entryId: hash, title: hash, category: '', order, hash, partBytes: 1 })),
}
const bytes = new ArrayBuffer(1)

function setup() {
  let online = true
  vi.mocked(getCachedPart).mockResolvedValue(undefined)
  const downloads: { hash: string; resolve(): void; reject(error: Error): void }[] = []
  const part = vi.fn<Parameters<typeof createKnowledgeQueue>[0]['part']>((_key, _version, ref) =>
    new Promise((resolve, reject) => downloads.push({ hash: ref.hash, resolve: () => resolve(bytes), reject })))
  const onChange = vi.fn()
  const onComplete = vi.fn()
  const onStale = vi.fn()
  const queue = createKnowledgeQueue({ part, isOnline: () => online, onChange, onComplete, onStale })
  return { queue, downloads, onChange, onComplete, onStale, setOnline: (value: boolean) => { online = value } }
}

afterEach(() => {
  vi.useRealTimers()
  vi.mocked(getCachedPart).mockReset()
})

it('prioritizes the last entry, shares queued and in-flight promises and reserves a slot for clicks', async () => {
  const { queue, downloads } = setup()
  await queue.enqueue(target)
  expect(downloads.map(job => job.hash)).toEqual(['head'])
  const first = queue.prioritize(target, 'first')
  await Promise.resolve()
  const last = queue.prioritize(target, 'last')
  expect(queue.prioritize(target, 'last')).toBe(last)
  await Promise.resolve()
  expect(downloads.map(job => job.hash)).toEqual(['head', 'first'])

  downloads[1].resolve()
  await expect(first).resolves.toBe(bytes)
  expect(queue.prioritize(target, 'last')).toBe(last)
  expect(downloads.map(job => job.hash)).toEqual(['head', 'first', 'last'])
  downloads[0].resolve()
  await Promise.resolve()
  expect(downloads.map(job => job.hash)).toEqual(['head', 'first', 'last', 'tail'])
  downloads[2].resolve()
  downloads[3].resolve()
  await expect(last).resolves.toBe(bytes)
  queue.dispose()
})

it('reads cached bytes offline and resumes missing downloads only when online and unpaused', async () => {
  const { queue, downloads, setOnline, onChange } = setup()
  vi.mocked(getCachedPart).mockImplementation(async hash => hash === 'last' ? bytes : undefined)
  setOnline(false)
  await queue.enqueue(target)
  await expect(queue.prioritize(target, 'last')).resolves.toBe(bytes)
  await expect(queue.prioritize(target, 'first')).rejects.toThrow('联网后可以读这一节。')
  expect(onChange).toHaveBeenCalledWith(target, 'last', 'ready')
  expect(downloads).toHaveLength(0)

  setOnline(true)
  queue.resume()
  expect(downloads.map(job => job.hash)).toEqual(['head'])
  setOnline(false)
  downloads[0].resolve()
  await Promise.resolve()
  expect(downloads).toHaveLength(1)

  setOnline(true)
  queue.pause()
  const read = queue.prioritize(target, 'first')
  await Promise.resolve()
  expect(downloads).toHaveLength(1)
  queue.resume()
  expect(downloads.map(job => job.hash)).toEqual(['head', 'first', 'tail'])
  downloads[1].resolve()
  downloads[2].resolve()
  await expect(read).resolves.toBe(bytes)
  queue.dispose()
})

it('returns cached parts even when paused before the target was enqueued', async () => {
  const { queue, downloads } = setup()
  vi.mocked(getCachedPart).mockResolvedValue(bytes)
  queue.pause()
  await expect(queue.prioritize(target, 'last')).resolves.toBe(bytes)
  expect(downloads).toHaveLength(0)
  queue.dispose()
})

it('backs off for 2, 5 and 15 seconds before waiting for resume after a temporary failure', async () => {
  vi.useFakeTimers()
  const { queue, downloads, onChange } = setup()
  const offline = new CloudNetworkError('网络中断')
  const unavailable = new CloudApiError(503, '服务不可用')
  const read = queue.prioritize(target, 'last')
  const rejected = expect(read).rejects.toBe(offline)
  await Promise.resolve()
  for (const [index, delay] of [2000, 5000, 15000].entries()) {
    downloads[index].reject(index === 0 ? unavailable : offline)
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(downloads).toHaveLength(index + 1)
    await vi.advanceTimersByTimeAsync(1)
    expect(downloads).toHaveLength(index + 2)
  }
  downloads[3].reject(offline)
  await rejected
  expect(onChange).toHaveBeenLastCalledWith(target, 'last', 'error')
  await vi.advanceTimersByTimeAsync(30000)
  expect(downloads).toHaveLength(4)
  queue.resume()
  expect(downloads).toHaveLength(5)
  downloads[4].resolve()
  await Promise.resolve()
  expect(onChange).toHaveBeenLastCalledWith(target, 'last', 'ready')
  queue.dispose()
})

it('ignores a late result after cancellation even when a newer version is queued', async () => {
  const { queue, downloads, onChange, onComplete } = setup()
  const oldRead = queue.prioritize(target, 'last')
  await Promise.resolve()
  const rejected = expect(oldRead).rejects.toMatchObject({ name: 'AbortError' })
  queue.cancel(target)
  await rejected

  const updated = { ...target, version: 2 }
  const newRead = queue.prioritize(updated, 'last')
  await Promise.resolve()
  onChange.mockClear()
  downloads[0].resolve()
  await Promise.resolve()
  expect(onChange).not.toHaveBeenCalled()
  expect(onComplete).not.toHaveBeenCalled()
  downloads[1].resolve()
  await expect(newRead).resolves.toBe(bytes)
  expect(onChange).toHaveBeenCalledExactlyOnceWith(updated, 'last', 'ready')
  queue.dispose()
})

it('invalidates remaining jobs and notifies the caller on a version conflict', async () => {
  const { queue, downloads, onStale } = setup()
  await queue.enqueue(target)
  const conflict = new CloudApiError(409, '版本冲突')
  const read = queue.prioritize(target, 'last')
  await Promise.resolve()
  downloads[1].reject(conflict)
  await expect(read).rejects.toBe(conflict)
  expect(onStale).toHaveBeenCalledExactlyOnceWith(target)
  downloads[0].resolve()
  await Promise.resolve()
  expect(downloads.map(job => job.hash)).toEqual(['head', 'last'])
  queue.dispose()
})

it('reports completion once after the cached entries and both envelope fragments are ready', async () => {
  const { queue, downloads, onComplete } = setup()
  vi.mocked(getCachedPart).mockImplementation(async hash => ['first', 'last'].includes(hash) ? bytes : undefined)
  await queue.enqueue(target)
  downloads[0].resolve()
  await Promise.resolve()
  expect(downloads.map(job => job.hash)).toEqual(['head', 'tail'])
  expect(onComplete).not.toHaveBeenCalled()
  downloads[1].resolve()
  await Promise.resolve()
  await queue.enqueue(target)
  expect(onComplete).toHaveBeenCalledExactlyOnceWith(target)
  queue.dispose()
})

it('tries a failed entry again when the author opens it', async () => {
  const { queue, downloads, onChange } = setup()
  const first = queue.prioritize(target, 'last')
  const rejected = expect(first).rejects.toThrow('知识库片段校验失败。')
  await Promise.resolve()
  downloads[0].reject(new Error('知识库片段校验失败。'))
  await rejected
  expect(onChange).toHaveBeenLastCalledWith(target, 'last', 'error')
  const again = queue.prioritize(target, 'last')
  await Promise.resolve()
  expect(downloads.map(job => job.hash)).toEqual(['last', 'last'])
  downloads[1].resolve()
  await expect(again).resolves.toBe(bytes)
  queue.dispose()
})
