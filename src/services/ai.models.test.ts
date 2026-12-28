import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelConfig } from '@/stores/config'
import { callAI, disableThinkingFields, listAvailableModels, openAiV1BaseUrl, testConnection } from './ai'

afterEach(() => vi.unstubAllGlobals())

describe('OpenAI 兼容模型发现', () => {
  it('规范化根地址和已带 v1 的地址', () => {
    expect(openAiV1BaseUrl('https://example.test')).toBe('https://example.test/v1')
    expect(openAiV1BaseUrl('https://example.test/v1/')).toBe('https://example.test/v1')
    expect(openAiV1BaseUrl('')).toBe('')
    expect(openAiV1BaseUrl('https://open.bigmodel.cn/api/paas/v4')).toBe('https://open.bigmodel.cn/api/paas/v4')
    expect(openAiV1BaseUrl('https://ark.cn-beijing.volces.com/api/v3/')).toBe('https://ark.cn-beijing.volces.com/api/v3')
    expect(openAiV1BaseUrl('https://generativelanguage.googleapis.com/v1beta/openai')).toBe('https://generativelanguage.googleapis.com/v1beta/openai')
    expect(openAiV1BaseUrl('https://relay.example.test/api')).toBe('https://relay.example.test/api/v1')
  })

  it('从 /models 响应提取、去重并排序模型', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      data: [
        { id: 'claude-sonnet-5', owned_by: 'anthropic' },
        { id: 'gpt-4o' },
        { id: 'claude-sonnet-5' },
        { id: '' },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const models = await listAvailableModels({ baseUrl: 'https://api.example.test/v1/', apiKey: 'sk-test' })
    expect(models.map(model => model.id)).toEqual(['claude-sonnet-5', 'gpt-4o'])
    expect(models[0].ownedBy).toBe('anthropic')
    expect(fetchMock).toHaveBeenCalledWith('https://api.example.test/v1/models', expect.objectContaining({
      method: 'GET',
      headers: { Authorization: 'Bearer sk-test' },
    }))
  })

  it('未填写地址或密钥时不发起请求', async () => {
    await expect(listAvailableModels({ baseUrl: '', apiKey: 'sk-test' })).rejects.toThrow('API Base URL')
    await expect(listAvailableModels({ baseUrl: 'https://api.example.test', apiKey: '' })).rejects.toThrow('API 密钥')
  })

  it('服务返回错误时保留状态码和简短原因', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('invalid key', { status: 401 })))
    await expect(listAvailableModels({ baseUrl: 'https://api.example.test', apiKey: 'sk-test' }))
      .rejects.toThrow('获取模型失败（401）')
  })

  it('OpenCode Go 使用 API Key 请求模型列表和聊天连接', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'GET') return new Response(JSON.stringify({ data: [{ id: 'opencode-go-model' }] }), { status: 200 })
      return new Response(JSON.stringify({ choices: [{ message: { content: '连接成功' }, finish_reason: 'stop' }] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const config = { baseUrl: 'https://opencode.ai/zen/go/v1', apiKey: 'opencode-go-key', apiProtocol: undefined, kind: 'chat' as const }

    await expect(listAvailableModels(config)).resolves.toEqual([{ id: 'opencode-go-model' }])
    await expect(testConnection({ id: 'opencode-go-test', name: 'OpenCode Go', modelName: 'opencode-go-model', maxTokens: 64,
      temperature: 0.7, topP: 0.9, ...config })).resolves.toMatchObject({ ok: true })

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://opencode.ai/inference/go/v1/models', 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    ])
    for (const [, init] of fetchMock.mock.calls) {
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer opencode-go-key')
    }
    const session = (i: number) => (fetchMock.mock.calls[i][1]?.headers as Record<string, string>)['x-opencode-session']
    expect(session(0)).toBeUndefined()
    expect(session(1)).toBeTruthy()
    for (const [conversationId, baseUrl] of [['书稿甲', 'https://opencode.ai/inference/go/openai/v1'],
      ['书稿甲', config.baseUrl], ['书稿乙', config.baseUrl], ['书稿甲', 'https://example.com/v1']]) {
      await callAI({ model: { ...config, baseUrl, id: 'a', name: 'a', modelName: 'm', maxTokens: 64, temperature: 0.7, topP: 0.9 },
        conversationId, messages: [{ role: 'user', content: '测试' }] })
    }
    expect(session(2)).toMatch(/^[a-f0-9]{64}$/)
    expect(session(2)).toBe(session(3))
    expect(session(2)).not.toBe(session(4))
    expect(session(5)).toBeUndefined()
  })

  it.each([
    { label: '留空 API Key', baseUrl: 'http://127.0.0.1:47831/v1', apiKey: '' },
    { label: '手动填写 API Key', baseUrl: 'http://127.0.0.1:47831/v1', apiKey: 'strata-key' },
    { label: '修改端口', baseUrl: 'http://127.0.0.1:47832/v1', apiKey: '' },
  ])('Strata $label 时获取模型与测试连接均使用本机 OpenAI 兼容请求', async ({ baseUrl, apiKey }) => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'GET') return new Response(JSON.stringify({ data: [{ id: 'strata-model' }] }), { status: 200 })
      return new Response(JSON.stringify({ choices: [{ message: { content: '连接成功' }, finish_reason: 'stop' }] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const config = { baseUrl, apiKey, apiProtocol: undefined, kind: 'chat' as const }
    await expect(listAvailableModels(config)).resolves.toEqual([{ id: 'strata-model' }])
    const result = await testConnection({ id: 'strata-test', name: 'Strata', modelName: 'strata-model', maxTokens: 64,
      temperature: 0.7, topP: 0.9, ...config })
    expect(result.ok).toBe(true)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${baseUrl}/models`, `${baseUrl}/chat/completions`,
    ])
    const listHeaders = fetchMock.mock.calls[0][1]?.headers as Record<string, string>
    const testHeaders = fetchMock.mock.calls[1][1]?.headers as Record<string, string>
    if (apiKey) {
      expect(listHeaders.Authorization).toBe(`Bearer ${apiKey}`)
      expect(testHeaders.Authorization).toBe(`Bearer ${apiKey}`)
    } else {
      expect(listHeaders.Authorization).toBeUndefined()
      expect(testHeaders.Authorization).toBeUndefined()
      expect(JSON.stringify(listHeaders)).not.toContain('Bearer ')
      expect(JSON.stringify(testHeaders)).not.toContain('Bearer ')
    }
  })

  it.each([
    { label: '留空 API Key', baseUrl: 'http://127.0.0.1:47831/v1', apiKey: '' },
    { label: '手动填写 API Key', baseUrl: 'http://127.0.0.1:47831/v1', apiKey: 'strata-key' },
    { label: '修改端口', baseUrl: 'http://127.0.0.1:47832/v1', apiKey: '' },
  ])('Strata $label 时 callAI 不发送畸形密钥头', async ({ baseUrl, apiKey }) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: '回答' }, finish_reason: 'stop' }],
    })))
    vi.stubGlobal('fetch', fetchMock)
    const model: ModelConfig = { id: 'strata-call', name: 'Strata', modelName: 'strata-model', baseUrl, apiKey,
      maxTokens: 64, temperature: 0.7, topP: 0.9 }
    await expect(callAI({ model, messages: [{ role: 'user', content: '测试' }], noAutomaticRetry: true })).resolves.toMatchObject({ content: '回答' })
    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>
    if (apiKey) expect(headers.Authorization).toBe(`Bearer ${apiKey}`)
    else expect(headers.Authorization).toBeUndefined()
  })

  it.each([
    { label: '留空 API Key', baseUrl: 'http://127.0.0.1:3425/v1', apiKey: '' },
    { label: '填写 Magpie 网关密钥', baseUrl: 'http://localhost:3425/v1', apiKey: 'magpie-gateway-key' },
    { label: '修改端口', baseUrl: 'http://127.0.0.1:3426/v1', apiKey: '' },
  ])('Magpie $label 时获取模型与测试连接均使用本机 OpenAI 兼容请求', async ({ baseUrl, apiKey }) => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'GET') return new Response(JSON.stringify({ data: [{ id: 'magpie-model' }] }), { status: 200 })
      return new Response(JSON.stringify({ choices: [{ message: { content: '连接成功' }, finish_reason: 'stop' }] }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const config = { baseUrl, apiKey, apiProtocol: undefined, kind: 'chat' as const }
    await expect(listAvailableModels(config)).resolves.toEqual([{ id: 'magpie-model' }])
    await expect(testConnection({ id: 'magpie-test', name: 'Magpie', modelName: 'magpie-model', maxTokens: 64,
      temperature: 0.7, topP: 0.9, ...config })).resolves.toMatchObject({ ok: true })
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${baseUrl}/models`, `${baseUrl}/chat/completions`,
    ])
    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>
    if (apiKey) expect(headers.Authorization).toBe(`Bearer ${apiKey}`)
    else expect(headers.Authorization).toBeUndefined()
  })
})

describe('disable thinking for summary-style requests', () => {
  const baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1'

  it('adds the DeepSeek switch only on the official host and only when asked', () => {
    const model = { modelName: 'deepseek-chat', baseUrl: 'https://api.deepseek.com' }
    expect(disableThinkingFields(model, true)).toEqual({ thinking: { type: 'disabled' } })
    expect(disableThinkingFields({ ...model, baseUrl: model.baseUrl + '/v1' }, true)).toEqual({ thinking: { type: 'disabled' } })
    expect(disableThinkingFields(model, false)).toEqual({})
    expect(disableThinkingFields({ ...model, baseUrl: 'https://relay.example/v1' }, true)).toEqual({})
    expect(disableThinkingFields({ ...model, baseUrl: 'not a url' }, true)).toEqual({})
  })

  it.each([
    'qwen4-max', 'qwen3.8-max', 'Qwen3.8-Max-0902', 'qwen3.8-flash', 'qwen3.7-max', 'qwen3.7-max-2026-05-20',
    'qwen3.7-max-2026-06-08', 'qwen3.7-plus', 'qwen3.7-flash', 'qwen3.6-plus', 'qwen3.6-flash', 'qwen3.5-plus', 'qwen3.5-flash',
  ])('百炼 %s 按需关闭思考', modelName => {
    expect(disableThinkingFields({ baseUrl, modelName }, true)).toEqual({ enable_thinking: false })
    expect(disableThinkingFields({ baseUrl, modelName }, false)).toEqual({})
    expect(disableThinkingFields({ baseUrl: 'https://relay.example/v1', modelName }, true)).toEqual({})
  })

  it.each([
    'qwen3.7-max-preview', 'qwen3.7-max-2026-05-17', 'qwen3.4-plus', 'qwen-plus', 'glm-5.4', 'kimi-k2.7-code',
  ])('百炼 %s 不加思考开关', modelName => {
    expect(disableThinkingFields({ baseUrl, modelName }, true)).toEqual({})
  })

  it.each([
    'Qwen/Qwen3.8-27B', 'Pro/Qwen/Qwen3.8-27B', 'Qwen/Qwen3.6-35B-A3B',
  ])('硅基流动 %s 按需关闭思考', modelName => {
    for (const baseUrl of ['https://api.siliconflow.cn/v1', 'https://api.siliconflow.com/v1']) {
      expect(disableThinkingFields({ baseUrl, modelName }, true)).toEqual({ enable_thinking: false })
      expect(disableThinkingFields({ baseUrl, modelName }, false)).toEqual({})
    }
    expect(disableThinkingFields({ baseUrl: 'https://relay.example/v1', modelName }, true)).toEqual({})
  })

  it.each([
    'Qwen/Qwen3-32B', 'deepseek-ai/DeepSeek-V3.2', 'Qwen/Qwen3.8-27B-Preview',
  ])('硅基流动 %s 不加思考开关', modelName => {
    expect(disableThinkingFields({ baseUrl: 'https://api.siliconflow.cn/v1', modelName }, true)).toEqual({})
  })
})
