import { CloudApiError, CloudNetworkError } from './cloudSyncApi'
import { getCachedPart, knowledgePartRefs, type KnowledgePartRef, type RestoreCatalog } from './knowledgeParts'

export type KnowledgePartStatus = 'missing' | 'queued' | 'transferring' | 'ready' | 'error'

interface QueueOptions {
  part(key: string, version: number, ref: KnowledgePartRef, signal: AbortSignal): Promise<ArrayBuffer>
  isOnline(): boolean
  onChange(target: RestoreCatalog, hash: string, status: KnowledgePartStatus): void
  onComplete?(target: RestoreCatalog): void
  onStale?(target: RestoreCatalog): void
}

interface Transfer {
  target: RestoreCatalog
  jobs: Map<string, Job>
  active: boolean
  enqueued: boolean
  remaining: number
}

interface PartRead {
  promise: Promise<ArrayBuffer>
  checking: boolean
  resolve(bytes: ArrayBuffer): void
  reject(error: unknown): void
}

interface Job {
  transfer: Transfer
  ref: KnowledgePartRef
  status: KnowledgePartStatus
  read?: PartRead
  controller?: AbortController
  timer?: ReturnType<typeof setTimeout>
  retries: number
  error?: unknown
}

const retryDelays = [2000, 5000, 15000]

function isTemporary(error: unknown) {
  return error instanceof CloudNetworkError || (error instanceof CloudApiError && error.status >= 500 && error.status < 600)
}

function transferKey({ identity, userId, knowledgeKey, version }: RestoreCatalog) {
  return JSON.stringify([identity, userId, knowledgeKey, version])
}

export function createKnowledgeQueue({ part, isOnline, onChange, onComplete, onStale }: QueueOptions) {
  const transfers = new Map<string, Transfer>()
  const background = new Set<Job>()
  const foreground: Job[] = []
  let running = 0
  let backgroundRunning = 0
  let paused = false
  let disposed = false

  function getTransfer(target: RestoreCatalog) {
    const key = transferKey(target)
    const existing = transfers.get(key)
    if (existing) return existing
    const transfer: Transfer = { target, jobs: new Map(), enqueued: false, active: true, remaining: 0 }
    for (const ref of knowledgePartRefs(target)) {
      transfer.jobs.set(ref.hash, { transfer, ref, status: 'missing', retries: 0 })
    }
    transfer.remaining = transfer.jobs.size
    transfers.set(key, transfer)
    return transfer
  }

  function setStatus(job: Job, status: KnowledgePartStatus) {
    if (job.status === status) return
    if (job.status === 'ready') job.transfer.remaining++
    if (status === 'ready') job.transfer.remaining--
    job.status = status
    onChange(job.transfer.target, job.ref.hash, status)
    if (job.transfer.active && job.transfer.remaining === 0) onComplete?.(job.transfer.target)
  }

  function removeForeground(job: Job) {
    const index = foreground.indexOf(job)
    if (index !== -1) foreground.splice(index, 1)
  }

  function moveToFront(job: Job) {
    removeForeground(job)
    foreground.unshift(job)
  }

  function queue(job: Job, front: boolean) {
    if (front) {
      background.delete(job)
      moveToFront(job)
    } else {
      background.add(job)
    }
    setStatus(job, 'queued')
  }

  function ready(job: Job, bytes: ArrayBuffer) {
    background.delete(job)
    removeForeground(job)
    clearTimeout(job.timer)
    job.timer = undefined
    job.read?.resolve(bytes)
    job.read = undefined
    setStatus(job, 'ready')
  }

  function invalidate(transfer: Transfer, error: unknown) {
    transfer.active = false
    transfers.delete(transferKey(transfer.target))
    for (const job of transfer.jobs.values()) {
      background.delete(job)
      removeForeground(job)
      clearTimeout(job.timer)
      job.controller?.abort(error)
      job.read?.reject(error)
      job.read = undefined
    }
  }

  async function download(job: Job, inBackground: boolean) {
    const controller = new AbortController()
    job.controller = controller
    running++
    if (inBackground) backgroundRunning++
    setStatus(job, 'transferring')
    const { target } = job.transfer
    try {
      const bytes = await part(target.knowledgeKey, target.version, job.ref, controller.signal)
      if (job.transfer.active) ready(job, bytes)
    } catch (error) {
      if (!job.transfer.active) return
      if (error instanceof CloudApiError && error.status === 409) {
        invalidate(job.transfer, error)
        onStale?.(target)
      } else if (isTemporary(error) && job.retries < retryDelays.length) {
        job.timer = setTimeout(() => {
          job.timer = undefined
          queue(job, job.read !== undefined)
          dispatch()
        }, retryDelays[job.retries++])
        setStatus(job, 'queued')
      } else {
        job.error = error
        job.read?.reject(error)
        job.read = undefined
        setStatus(job, 'error')
      }
    } finally {
      job.controller = undefined
      running--
      if (inBackground) backgroundRunning--
      dispatch()
    }
  }

  function dispatch() {
    while (!disposed && !paused && isOnline() && running < 2) {
      const next = foreground[0]
      if (next) {
        if (next.read?.checking) return
        foreground.shift()
        background.delete(next)
        void download(next, false)
        continue
      }
      if (backgroundRunning) return
      const job = background.values().next().value
      if (!job) return
      background.delete(job)
      void download(job, true)
    }
  }

  async function enqueue(target: RestoreCatalog) {
    if (disposed) return
    const transfer = getTransfer(target)
    if (transfer.enqueued) return
    transfer.enqueued = true
    for (const job of transfer.jobs.values()) {
      if (!transfer.active) return
      if (job.status !== 'missing') continue
      const bytes = await getCachedPart(job.ref.hash)
      if (!transfer.active) return
      if (job.status !== 'missing') continue
      if (bytes?.byteLength === job.ref.bytes) ready(job, bytes)
      else queue(job, false)
      dispatch()
    }
  }

  function prioritize(target: RestoreCatalog, hash: string): Promise<ArrayBuffer> {
    if (disposed) return Promise.reject(new DOMException('知识库下载已取消。', 'AbortError'))
    const job = getTransfer(target).jobs.get(hash)!
    if (job.read) {
      if (foreground.includes(job)) moveToFront(job)
      return job.read.promise
    }
    let resolve!: PartRead['resolve']
    let reject!: PartRead['reject']
    const promise = new Promise<ArrayBuffer>((done, fail) => { resolve = done; reject = fail })
    const read = { promise, resolve, reject, checking: job.status !== 'transferring' }
    job.read = read
    if (!read.checking) return promise

    moveToFront(job)
    void getCachedPart(hash).then(bytes => {
      if (job.read !== read) return
      read.checking = false
      if (bytes?.byteLength === job.ref.bytes) {
        ready(job, bytes)
      } else if (!isOnline()) {
        removeForeground(job)
        job.read = undefined
        read.reject(new Error('联网后可以读这一节。'))
      } else if (job.timer === undefined) {
        // 上次失败的节，作者点开就再试一次。
        job.retries = 0
        background.delete(job)
        setStatus(job, 'queued')
      } else {
        removeForeground(job)
      }
      dispatch()
    })
    return promise
  }

  return {
    enqueue,
    prioritize,
    pause() { paused = true },
    resume() {
      paused = false
      for (const transfer of transfers.values()) {
        for (const job of transfer.jobs.values()) {
          if (job.status !== 'error' || !isTemporary(job.error)) continue
          job.retries = 0
          queue(job, false)
        }
      }
      dispatch()
    },
    cancel(target: RestoreCatalog) {
      const transfer = transfers.get(transferKey(target))
      if (transfer) invalidate(transfer, new DOMException('知识库下载已取消。', 'AbortError'))
      dispatch()
    },
    dispose() {
      disposed = true
      for (const transfer of transfers.values()) {
        invalidate(transfer, new DOMException('知识库下载已取消。', 'AbortError'))
      }
    },
  }
}
