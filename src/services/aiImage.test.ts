import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelConfig } from '@/stores/config'
import { editImages, generateImages } from './aiImage'

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const imageModel = { id: 'image', name: '图片', kind: 'image', baseUrl: 'https://images.example/v1', apiKey: 'secret-image-key', modelName: 'image-model', maxTokens: 1, temperature: 0, topP: 1 } as ModelConfig
const encoded = btoa(String.fromCharCode(...png))

beforeEach(() => vi.stubGlobal('fetch', vi.fn()))
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('aiImage', () => {
  it('posts generations and returns validated local bytes', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ data: [{ b64_json: encoded, revised_prompt: '改写后的描述' }] }), { status: 200 }))
    const result = await generateImages(imageModel, { prompt: '一座安静的城门', n: 1, size: '1024x1024' })
    expect(fetch).toHaveBeenCalledWith('https://images.example/v1/images/generations', expect.objectContaining({ method: 'POST', body: expect.any(String) }))
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
    expect(body).toMatchObject({ model: 'image-model', prompt: '一座安静的城门', n: 1, response_format: 'b64_json', size: '1024x1024' })
    expect(result.images[0]).toMatchObject({ mime: 'image/png', revisedPrompt: '改写后的描述' })
    expect([...result.images[0].bytes]).toEqual([...png])
  })

  it('retries once without response_format when the provider rejects that parameter', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'response_format is not supported' } }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ b64_json: encoded }] }), { status: 200 }))
    await generateImages(imageModel, { prompt: '一盏灯' })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(JSON.parse(vi.mocked(fetch).mock.calls[1][1]!.body as string)).not.toHaveProperty('response_format')
  })

  it('turns safety refusal into a clear message without retrying', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: { code: 'content_policy_violation' } }), { status: 400 }))
    await expect(generateImages(imageModel, { prompt: '危险画面' })).rejects.toThrow('内容安全策略拒绝了这次画面描述，未保存图片')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('never exposes the API key in request errors and rejects non-image models', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response('upstream secret-image-key failed', { status: 500 }))
    await expect(generateImages(imageModel, { prompt: '画面' })).rejects.not.toThrow('secret-image-key')
    await expect(generateImages({ ...imageModel, kind: 'chat' }, { prompt: '画面' })).rejects.toThrow('必须使用图片模型')
  })

  it('uses the desktop bridge for a temporary URL and never returns the URL', async () => {
    const imageFetch = vi.fn().mockResolvedValue({ bytes: png, mime: 'image/png' })
    vi.stubGlobal('window', { electronAPI: { imageFetch } })
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ data: [{ url: 'https://third-party.example/temp.png' }] }), { status: 200 }))
    const result = await generateImages(imageModel, { prompt: '一座桥', response_format: 'url' })
    expect(imageFetch).toHaveBeenCalledWith('https://third-party.example/temp.png')
    expect(result.images[0]).not.toHaveProperty('url')
    expect([...result.images[0].bytes]).toEqual([...png])
  })

  it('cancels a pending desktop URL fetch immediately', async () => {
    const imageFetch = vi.fn().mockReturnValue(new Promise(() => {}))
    const controller = new AbortController()
    vi.stubGlobal('window', { electronAPI: { imageFetch } })
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ data: [{ url: 'https://third-party.example/temp.png' }] }), { status: 200 }))
    const pending = generateImages(imageModel, { prompt: '桥', response_format: 'url' }, { signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('uploads a validated reference image through the edits form', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ data: [{ b64_json: encoded }] }), { status: 200 }))
    await editImages(imageModel, { image: png, prompt: '把天空改成夜色', n: 1, size: '512x512' })
    expect(fetch).toHaveBeenCalledWith('https://images.example/v1/images/edits', expect.objectContaining({ method: 'POST', body: expect.any(FormData) }))
    const form = vi.mocked(fetch).mock.calls[0][1]!.body as FormData
    expect(form.get('prompt')).toBe('把天空改成夜色')
    expect(form.get('n')).toBe('1')
    expect(form.get('size')).toBe('512x512')
    expect(form.get('image')).toBeInstanceOf(Blob)
  })

  it('does not retry an edit after a safety refusal, including the fallback request', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'response_format is not supported' } }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'safety_blocked' } }), { status: 400 }))
    await expect(editImages(imageModel, { image: png, prompt: '被拒绝的画面' })).rejects.toThrow('内容安全策略拒绝了这次画面描述，未保存图片')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('propagates cancellation without retrying', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(generateImages(imageModel, { prompt: '画面' }, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetch).not.toHaveBeenCalled()
  })
})
