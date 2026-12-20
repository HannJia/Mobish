import type { ModelConfig } from '@/stores/config'
import {
  assertImageBytes,
  bytesFromUnknown,
  decodeBase64Image,
  IMAGE_SECURITY_MESSAGES,
  type ImageMime,
} from './imageSecurity'

export interface ImageGenerationRequest {
  prompt: string
  n?: number
  size?: string
  response_format?: 'b64_json' | 'url'
}

export interface ImageEditRequest {
  image: Uint8Array | ArrayBuffer | Blob
  prompt: string
  n?: number
  size?: string
  response_format?: 'b64_json' | 'url'
  filename?: string
}

export interface GeneratedImage {
  bytes: Uint8Array
  mime: ImageMime
  revisedPrompt?: string
}

export interface ImageGenerationResponse {
  images: GeneratedImage[]
}

const BROWSER_TEMP_URL_ERROR = '当前浏览器环境无法安全拉取第三方临时图片地址，请在桌面版使用或选择支持直接返回图片数据的服务商'
const IMAGE_REQUEST_ERROR = '图片生成接口请求失败，请检查模型、密钥和接口地址'
const MAX_ERROR_TEXT = 4000

function abortError(): Error {
  try { return new DOMException('请求已取消', 'AbortError') }
  catch { const error = new Error('请求已取消'); error.name = 'AbortError'; return error }
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError()
}

function baseUrl(value: string): string {
  const normalized = String(value || '').trim().replace(/\/+$/, '')
  if (!normalized) throw new Error('请先填写图片模型接口地址')
  return /\/v\d+(?:beta|alpha)?$/i.test(normalized) || /\/openai$/i.test(normalized) ? normalized : `${normalized}/v1`
}

function requestCount(value: number | undefined): number {
  if (value === undefined) return 1
  if (!Number.isInteger(value) || value < 1 || value > 4) throw new Error('图片数量必须是 1 到 4 张')
  return value
}

function validateRequest(request: { prompt: string; n?: number; size?: string; response_format?: string }) {
  if (typeof request.prompt !== 'string' || !request.prompt.trim() || request.prompt.length > 100_000) throw new Error('请填写有效的画面描述')
  const n = requestCount(request.n)
  if (request.size !== undefined && (typeof request.size !== 'string' || request.size.length > 64)) throw new Error('图片尺寸参数无效')
  if (request.response_format !== undefined && !['b64_json', 'url'].includes(request.response_format)) throw new Error('图片返回格式无效')
  return n
}

function redact(text: string, apiKey: string): string {
  const raw = String(text || '')
  const masked = apiKey ? raw.split(apiKey).join('[已隐藏]') : raw
  return masked.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [已隐藏]').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, MAX_ERROR_TEXT)
}

function isSafetyRefusal(value: unknown): boolean {
  const text = typeof value === 'string' ? value : JSON.stringify(value || '')
  return /content[_ -]?policy|safety|moderation|sensitive|unsafe|policy violation|内容安全|敏感/i.test(text)
}

function isUnsupportedResponseFormat(value: unknown): boolean {
  const text = typeof value === 'string' ? value : JSON.stringify(value || '')
  return /response[_ -]?format|b64_json|parameter.{0,30}(unsupported|not supported)|不支持.{0,20}(格式|参数)/i.test(text)
}

async function readError(response: Response): Promise<string> {
  try { return (await response.text()).slice(0, MAX_ERROR_TEXT) }
  catch { return '' }
}

function authHeaders(apiKey: string, extra: Record<string, string> = {}): Record<string, string> {
  return apiKey ? { ...extra, Authorization: `Bearer ${apiKey}` } : { ...extra }
}

async function requestJson(url: string, apiKey: string, body: Record<string, unknown>, signal: AbortSignal | undefined, allowFormatRetry: boolean): Promise<unknown> {
  throwIfAborted(signal)
  const response = await fetch(url, {
    method: 'POST',
    headers: authHeaders(apiKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
    signal,
  }).catch(error => {
    if (signal?.aborted || (error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError')) throw abortError()
    throw new Error(IMAGE_REQUEST_ERROR)
  })
  if (!response.ok) {
    const detail = await readError(response)
    if (isSafetyRefusal(detail)) throw new Error('服务商因内容安全策略拒绝了这次画面描述，未保存图片')
    if (response.status === 400 && allowFormatRetry && isUnsupportedResponseFormat(detail)) {
      const retryBody = { ...body }
      delete retryBody.response_format
      return requestJson(url, apiKey, retryBody, signal, false)
    }
    const safeDetail = redact(detail, apiKey)
    throw new Error(`${IMAGE_REQUEST_ERROR}${response.status ? `（${response.status}）` : ''}${safeDetail ? `：${safeDetail}` : ''}`)
  }
  try { return await response.json() }
  catch { throw new Error('图片生成接口返回的数据无效，未保存图片') }
}

function payloadData(payload: unknown): Array<Record<string, unknown>> {
  if (payload && typeof payload === 'object' && 'error' in payload && isSafetyRefusal((payload as { error?: unknown }).error)) {
    throw new Error('服务商因内容安全策略拒绝了这次画面描述，未保存图片')
  }
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { data?: unknown }).data)) throw new Error('图片生成接口返回的数据无效，未保存图片')
  return (payload as { data: unknown[] }).data.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
}

async function fetchTemporaryImage(rawUrl: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; mime: ImageMime }> {
  throwIfAborted(signal)
  if (typeof window !== 'undefined' && window.electronAPI?.imageFetch) {
    try {
      const pending = window.electronAPI.imageFetch(rawUrl)
      const result = signal ? await new Promise<{ bytes: unknown; mime?: string }>((resolve, reject) => {
        const cancel = () => reject(abortError())
        if (signal.aborted) { cancel(); return }
        signal.addEventListener('abort', cancel, { once: true })
        pending.then(value => {
          signal.removeEventListener('abort', cancel)
          resolve(value)
        }, error => {
          signal.removeEventListener('abort', cancel)
          reject(error)
        })
      }) : await pending
      throwIfAborted(signal)
      return assertImageBytes(bytesFromUnknown(result.bytes))
    } catch (error) {
      if (signal?.aborted) throw abortError()
      throw error instanceof Error ? error : new Error(IMAGE_SECURITY_MESSAGES.invalid)
    }
  }
  let target: URL
  try { target = new URL(rawUrl, typeof window !== 'undefined' ? window.location.href : undefined) }
  catch { throw new Error(BROWSER_TEMP_URL_ERROR) }
  const current = typeof window !== 'undefined' ? window.location : null
  if (!current || current.protocol !== 'https:' || target.protocol !== 'https:' || target.origin !== current.origin) throw new Error(BROWSER_TEMP_URL_ERROR)
  let response: Response
  try { response = await fetch(target.href, { signal }) }
  catch (error) {
    if (signal?.aborted || (error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError')) throw abortError()
    throw new Error('临时图片地址拉取失败，未保存图片')
  }
  if (!response.ok) throw new Error('临时图片地址拉取失败，未保存图片')
  let bytes: Uint8Array
  try { bytes = new Uint8Array(await response.arrayBuffer()) }
  catch { throw new Error(IMAGE_SECURITY_MESSAGES.invalid) }
  return assertImageBytes(bytes)
}

async function parseImages(payload: unknown, signal?: AbortSignal): Promise<ImageGenerationResponse> {
  const rows = payloadData(payload)
  const images: GeneratedImage[] = []
  for (const row of rows) {
    throwIfAborted(signal)
    let image: { bytes: Uint8Array; mime: ImageMime }
    if (typeof row.b64_json === 'string') image = decodeBase64Image(row.b64_json)
    else if (typeof row.url === 'string') image = await fetchTemporaryImage(row.url, signal)
    else throw new Error('图片生成接口没有返回可用图片，未保存图片')
    images.push({ bytes: image.bytes, mime: image.mime, revisedPrompt: typeof row.revised_prompt === 'string' ? row.revised_prompt : undefined })
  }
  if (!images.length) throw new Error('图片生成接口没有返回可用图片，未保存图片')
  return { images }
}

function assertImageModel(model: ModelConfig) {
  if (model.kind !== 'image') throw new Error('图片请求必须使用图片模型')
  if (!model.apiKey.trim() && !/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(model.baseUrl.trim())) throw new Error('请先填写图片模型 API 密钥')
}

export async function generateImages(model: ModelConfig, request: ImageGenerationRequest, options: { signal?: AbortSignal } = {}): Promise<ImageGenerationResponse> {
  assertImageModel(model)
  const n = validateRequest(request)
  const body: Record<string, unknown> = { model: model.modelName, prompt: request.prompt, n, response_format: request.response_format || 'b64_json' }
  if (request.size) body.size = request.size
  const payload = await requestJson(`${baseUrl(model.baseUrl)}/images/generations`, model.apiKey.trim(), body, options.signal, true)
  return parseImages(payload, options.signal)
}

async function editBody(modelName: string, request: ImageEditRequest): Promise<{ form: FormData; n: number }> {
  const n = validateRequest(request)
  const source = request.image instanceof Blob ? new Uint8Array(await request.image.arrayBuffer()) : bytesFromUnknown(request.image)
  const checked = assertImageBytes(source)
  const copy = checked.bytes.slice()
  const form = new FormData()
  if (modelName) form.append('model', modelName)
  form.append('image', new Blob([copy.buffer], { type: checked.mime }), request.filename || `reference.${checked.mime.slice(6)}`)
  form.append('prompt', request.prompt)
  form.append('n', String(n))
  if (request.size) form.append('size', request.size)
  form.append('response_format', request.response_format || 'b64_json')
  return { form, n }
}

async function requestEdit(url: string, apiKey: string, modelName: string, request: ImageEditRequest, signal: AbortSignal | undefined, allowFormatRetry: boolean): Promise<unknown> {
  throwIfAborted(signal)
  const { form } = await editBody(modelName, request)
  const response = await fetch(url, { method: 'POST', headers: authHeaders(apiKey), body: form, signal }).catch(error => {
    if (signal?.aborted || (error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError')) throw abortError()
    throw new Error(IMAGE_REQUEST_ERROR)
  })
  if (!response.ok) {
    const detail = await readError(response)
    if (isSafetyRefusal(detail)) throw new Error('服务商因内容安全策略拒绝了这次画面描述，未保存图片')
    if (response.status === 400 && allowFormatRetry && isUnsupportedResponseFormat(detail)) {
      const retry = await editBody(modelName, request)
      retry.form.delete('response_format')
      const retryResponse = await fetch(url, { method: 'POST', headers: authHeaders(apiKey), body: retry.form, signal }).catch(error => {
        if (signal?.aborted || (error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError')) throw abortError()
        throw new Error(IMAGE_REQUEST_ERROR)
      })
      if (!retryResponse.ok) {
        const retryDetailRaw = await readError(retryResponse)
        if (isSafetyRefusal(retryDetailRaw)) throw new Error('服务商因内容安全策略拒绝了这次画面描述，未保存图片')
        const retryDetail = redact(retryDetailRaw, apiKey)
        throw new Error(`${IMAGE_REQUEST_ERROR}${retryResponse.status ? `（${retryResponse.status}）` : ''}${retryDetail ? `：${retryDetail}` : ''}`)
      }
      try { return await retryResponse.json() } catch { throw new Error('图片生成接口返回的数据无效，未保存图片') }
    }
    const safeDetail = redact(detail, apiKey)
    throw new Error(`${IMAGE_REQUEST_ERROR}${response.status ? `（${response.status}）` : ''}${safeDetail ? `：${safeDetail}` : ''}`)
  }
  try { return await response.json() } catch { throw new Error('图片生成接口返回的数据无效，未保存图片') }
}

export async function editImages(model: ModelConfig, request: ImageEditRequest, options: { signal?: AbortSignal } = {}): Promise<ImageGenerationResponse> {
  assertImageModel(model)
  validateRequest(request)
  const payload = await requestEdit(`${baseUrl(model.baseUrl)}/images/edits`, model.apiKey.trim(), model.modelName.trim(), request, options.signal, true)
  return parseImages(payload, options.signal)
}
