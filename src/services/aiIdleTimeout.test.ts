import { afterEach, describe, expect, it, vi } from 'vitest'
import { callAI } from './ai'

const options = {
  model: { id: 'model', name: 'Model', baseUrl: 'https://example.test/v1', apiKey: 'test', modelName: 'model',
    timeouts: { first: 60, idle: 60, total: 600 }, maxTokens: 100, temperature: 0.5, topP: 1, apiProtocol: 'chat-completions' as const },
  messages: [{ role: 'user' as const, content: '摘要' }],
  stream: true, onChunk: () => {}, noAutomaticRetry: true,
}

function mockStream() {
  let emit: (data: string) => void
  const encoder = new TextEncoder()
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const signal = init.signal!
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        emit = data => controller.enqueue(encoder.encode(`data: ${data}\n\n`))
        signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
      },
    })
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
  }))
  return (data: string) => emit(data)
}

describe('AI idle timeout', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('receives output after the normal 300 second deadline', async () => {
    vi.useFakeTimers()
    const emit = mockStream()
    const pending = callAI(options)
    for (let index = 0; index < 6; index++) {
      await vi.advanceTimersByTimeAsync(55_000)
      emit('{"choices":[{"delta":{"content":"字"}}]}')
    }
    emit('{"choices":[{"delta":{},"finish_reason":"stop"}]}')
    emit('[DONE]')
    await expect(pending).resolves.toMatchObject({ content: '字'.repeat(6), finishReason: 'stop' })
  })

  it('times out with no new text despite receiving a stream event', async () => {
    vi.useFakeTimers()
    const emit = mockStream()
    const stopped = expect(callAI(options)).rejects.toThrow('首次响应超时，模型 60 秒')
    await vi.advanceTimersByTimeAsync(59_000)
    emit('{"choices":[{"delta":{"role":"assistant"}}]}')
    await vi.advanceTimersByTimeAsync(1_000)
    await stopped
  })

  it('keeps a reasoning model alive while it streams reasoning text before the reply', async () => {
    vi.useFakeTimers()
    const emit = mockStream()
    const onThinking = vi.fn()
    const pending = callAI({ ...options, onThinking })
    for (let index = 0; index < 4; index++) {
      await vi.advanceTimersByTimeAsync(50_000)
      emit('{"choices":[{"delta":{"reasoning_content":"想"}}]}')
    }
    await vi.advanceTimersByTimeAsync(50_000)
    emit('{"choices":[{"delta":{"content":"正文"}}]}')
    emit('{"choices":[{"delta":{},"finish_reason":"stop"}]}')
    emit('[DONE]')
    await expect(pending).resolves.toMatchObject({ content: '正文', finishReason: 'stop' })
    expect(onThinking).toHaveBeenCalledTimes(4)
  })

  it('still times out when reasoning events carry no text', async () => {
    vi.useFakeTimers()
    const emit = mockStream()
    const stopped = expect(callAI(options)).rejects.toThrow('首次响应超时，模型 60 秒')
    await vi.advanceTimersByTimeAsync(59_000)
    emit('{"choices":[{"delta":{"reasoning_content":""}}]}')
    await vi.advanceTimersByTimeAsync(1_000)
    await stopped
  })

  it('switches to a distinct idle deadline after reasoning and renews it for text only', async () => {
    vi.useFakeTimers()
    const emit = mockStream()
    const pending = callAI({ ...options, model: { ...options.model, timeouts: { first: 500, idle: 25, total: 60 } } })
    const stopped = expect(pending).rejects.toThrow(/模型 25 秒没有新的输出.*模型配置 → 等待时间」中调高「输出间隔」/)
    await vi.advanceTimersByTimeAsync(490_000)
    emit('{"choices":[{"delta":{"reasoning_content":"思考"}}]}')
    await vi.advanceTimersByTimeAsync(24_000)
    emit('{"choices":[{"delta":{"content":"字"}}]}')
    await vi.advanceTimersByTimeAsync(24_000)
    emit('{"choices":[{"delta":{}}]}')
    await vi.advanceTimersByTimeAsync(1_000)
    await stopped
    expect(vi.getTimerCount()).toBe(0)
  })

  it('honors user cancellation without waiting for the idle deadline', async () => {
    vi.useFakeTimers()
    mockStream()
    const controller = new AbortController()
    const stopped = expect(callAI({ ...options, signal: controller.signal })).rejects.toThrow('用户暂停')
    await vi.advanceTimersByTimeAsync(0)
    controller.abort(new Error('用户暂停'))
    await stopped
  })

  it('keeps the HTTP status and Retry-After on the public error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('rate limit', {
      status: 429, headers: { 'Retry-After': '23' },
    })))
    await expect(callAI(options)).rejects.toMatchObject({ status: 429, retryAfterSeconds: 23 })
  })
})
