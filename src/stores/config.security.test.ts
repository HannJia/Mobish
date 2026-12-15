import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { forgetRememberedSecrets } from '@/services/webSecretStore'
import { useConfigStore } from './config'

function storage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size },
  }
}

const local = storage()
const session = storage()

function setBrowserLocation(hostname = '') {
  Object.defineProperty(globalThis, 'window', {
    value: { electronAPI: undefined, location: { hostname } },
    configurable: true,
  })
}

beforeEach(() => {
  local.clear()
  session.clear()
  setBrowserLocation()
  Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true })
  Object.defineProperty(globalThis, 'sessionStorage', { value: session, configurable: true })
  setActivePinia(createPinia())
})

describe('写作技能', () => {
  it('adds the enabled built-in prose checklist when loading legacy settings', async () => {
    local.setItem('mojian-v3-config', JSON.stringify({ models: [], assignments: {}, skills: [] }))
    const store = useConfigStore()
    expect(await store.loadConfig()).toBe(true)
    expect(store.skills.find(skill => skill.id === 'builtin-prose-style')).toMatchObject({
      name: '文风清单（内置）', task: 'writing', enabled: true, builtIn: true,
    })
  })

  it('preserves author edits to the checklist on reload', async () => {
    const store = useConfigStore()
    store.updateSkill('builtin-prose-style', { instructions: '作者自己的文风规则。', enabled: false })
    await store.flushPendingSaves()
    setActivePinia(createPinia())
    const restored = useConfigStore()
    expect(await restored.loadConfig()).toBe(true)
    expect(restored.skills.find(skill => skill.id === 'builtin-prose-style')).toMatchObject({
      instructions: '作者自己的文风规则。', enabled: false,
    })
  })

  it('persists an imported skill and sends only the first 4000 of its 5000 characters', async () => {
    const store = useConfigStore()
    const instructions = '字'.repeat(4000) + '后'.repeat(1000)
    const skill = store.importSkill({ name: '导入规则', description: '说明', instructions }, 'writing')
    expect(skill).toMatchObject({ task: 'writing', builtIn: false, enabled: true, instructions })
    await store.flushPendingSaves()
    setActivePinia(createPinia())
    const restored = useConfigStore()
    expect(await restored.loadConfig()).toBe(true)
    expect(restored.skills.find(item => item.id === skill.id)).toEqual(skill)
    expect(restored.getSkillPrompt('writing').split('\n\n').pop()).toBe('【导入规则】\n' + '字'.repeat(4000))
  })
})

describe('模型密钥存储', () => {
  it('defaults PDF vision to off for new and legacy configurations and persists explicit choices', async () => {
    const store = useConfigStore()
    expect(store.pdfVisionEnabled).toBe(false)
    local.setItem('mojian-v3-config', JSON.stringify({ models: [], assignments: {} }))
    await store.loadConfig()
    expect(store.pdfVisionEnabled).toBe(false)
    store.setPdfVisionEnabled(true)
    await store.saveConfig()
    setActivePinia(createPinia())
    const restored = useConfigStore()
    await restored.loadConfig()
    expect(restored.pdfVisionEnabled).toBe(true)
    restored.setPdfVisionEnabled(false)
    await restored.saveConfig()
    setActivePinia(createPinia())
    const disabled = useConfigStore()
    await disabled.loadConfig()
    expect(disabled.pdfVisionEnabled).toBe(false)
  })
  it('浏览器模式持久化脱敏配置并把密钥留在会话中', async () => {
    const store = useConfigStore()
    store.addModel({
      name: '测试模型', baseUrl: 'https://example.test', apiKey: 'session-secret', modelName: 'test-model',
      maxTokens: 4096, temperature: 0.7, topP: 0.9,
    })
    await store.saveConfig()

    expect(local.getItem('mojian-v3-config')).not.toContain('session-secret')
    expect(session.getItem('mojian-v3-session-secrets')).toContain('session-secret')
    expect(store.securityStatus.storage).toBe('session-only')
  })

  it('rejects persisted plaintext browser credentials without converting historical data', async () => {
    const original = JSON.stringify({ models: [{ id: 'retired', name: '旧配置', baseUrl: 'https://example.test', apiKey: 'synthetic-retired-secret', modelName: 'test', maxTokens: 4096, temperature: 0.7, topP: 0.9 }], assignments: { writing: 'retired' } })
    local.setItem('mojian-v3-config', original)
    const store = useConfigStore(); await store.loadConfig()
    expect(store.models).toEqual([])
    expect(local.getItem('mojian-v3-config')).toBe(original)
    expect(session.getItem('mojian-v3-session-secrets')).toBeNull()
  })
})

describe('remembering browser API keys', () => {
  beforeEach(() => setBrowserLocation('app.mobish.cn'))
  afterEach(forgetRememberedSecrets)

  const modelConfig = {
    name: 'Test model', baseUrl: 'https://example.test', apiKey: 'test-model-secret', modelName: 'test-model',
    maxTokens: 4096, temperature: 0.7, topP: 0.9,
  }

  async function reloadConfig(clearSession = true) {
    if (clearSession) session.clear()
    setActivePinia(createPinia())
    const store = useConfigStore()
    expect(await store.loadConfig()).toBe(true)
    return store
  }

  async function accessRecords<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('mobish-secrets', 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = db.transaction('secrets', mode)
        const request = action(transaction.objectStore('secrets'))
        transaction.oncomplete = () => resolve(request.result)
        transaction.onabort = () => reject(transaction.error)
      })
    } finally {
      db.close()
    }
  }

  it('does not remember keys by default', async () => {
    const store = useConfigStore()
    expect(store.rememberSecretsAvailable).toBe(true)
    store.addModel(modelConfig)
    await store.saveConfig()

    const restored = await reloadConfig()
    expect(restored.models[0].apiKey).toBe('')
    expect(restored.securityStatus.storage).toBe('session-only')
  })

  it('restores all three kinds of keys from encrypted storage and prefers session keys', async () => {
    const store = useConfigStore()
    const model = store.addModel(modelConfig)
    store.addModel({ ...modelConfig, kind: 'embedding', apiKey: 'test-embedding-secret' })
    await store.setWebSearchService({ ...store.webSearchService, apiKey: 'test-search-secret' })
    await store.setRememberSecrets(true)

    const records = await accessRecords('readonly', objectStore => objectStore.getAll())
    expect(records).toHaveLength(1)
    const [{ key, ciphertext }] = records
    expect(key.extractable).toBe(false)
    expect(key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 })
    expect(key.usages).toEqual(['encrypt', 'decrypt'])
    expect(ciphertext.iv).toHaveLength(12)
    expect(ciphertext.data).toBeInstanceOf(ArrayBuffer)
    for (const secret of [modelConfig.apiKey, 'test-embedding-secret', 'test-search-secret']) {
      expect(local.getItem('mojian-v3-config')).not.toContain(secret)
      expect(JSON.stringify(records)).not.toContain(secret)
      expect(new TextDecoder().decode(ciphertext.data)).not.toContain(secret)
    }

    const restored = await reloadConfig()
    expect(restored.models[0].apiKey).toBe(modelConfig.apiKey)
    expect(restored.embedding.apiKey).toBe('test-embedding-secret')
    expect(restored.webSearchService.apiKey).toBe('test-search-secret')
    expect(restored.securityStatus.storage).toBe('browser-remembered')

    session.setItem('mojian-v3-session-secrets', JSON.stringify({ models: { [model.id]: 'test-session-override' } }))
    const withSession = await reloadConfig(false)
    expect(withSession.models[0].apiKey).toBe('test-session-override')
    expect(withSession.embedding.apiKey).toBe('test-embedding-secret')
    expect(withSession.webSearchService.apiKey).toBe('test-search-secret')
  })

  it('updates remembered keys on save', async () => {
    const store = useConfigStore()
    store.addModel(modelConfig)
    await store.setRememberSecrets(true)
    store.models[0].apiKey = 'test-updated-secret'
    await store.saveConfig()

    const restored = await reloadConfig()
    expect(restored.models[0].apiKey).toBe('test-updated-secret')
    expect(restored.securityStatus.storage).toBe('browser-remembered')
  })

  it('deletes the remembered record while keeping keys in the current session', async () => {
    const store = useConfigStore()
    store.addModel(modelConfig)
    await store.setRememberSecrets(true)

    const remembered = await reloadConfig()
    await remembered.setRememberSecrets(false)
    expect(remembered.models[0].apiKey).toBe(modelConfig.apiKey)
    expect(remembered.securityStatus.storage).toBe('session-only')
    expect(await accessRecords('readonly', objectStore => objectStore.count())).toBe(0)

    const sameSession = await reloadConfig(false)
    expect(sameSession.models[0].apiKey).toBe(modelConfig.apiKey)
    const newSession = await reloadConfig()
    expect(newSession.models[0].apiKey).toBe('')
    expect(newSession.securityStatus.storage).toBe('session-only')
  })

  it('clears an undecryptable record and still loads the redacted configuration', async () => {
    const store = useConfigStore()
    store.addModel(modelConfig)
    await store.setRememberSecrets(true)
    const saved = await accessRecords('readonly', objectStore => objectStore.get('current'))
    await accessRecords('readwrite', objectStore => objectStore.put({
      ...saved, ciphertext: { ...saved.ciphertext, data: new ArrayBuffer(0) },
    }, 'current'))

    const restored = await reloadConfig()
    expect(restored.models[0]).toMatchObject({ modelName: 'test-model', apiKey: '' })
    expect(restored.securityStatus.storage).toBe('session-only')
    expect(await accessRecords('readonly', objectStore => objectStore.count())).toBe(0)
  })

  it.each([true, false])('rejects changing remember mode outside deployed browsers (enabled=%s)', async enabled => {
    setBrowserLocation('localhost')
    const development = useConfigStore()
    expect(development.rememberSecretsAvailable).toBe(false)
    await expect(development.setRememberSecrets(enabled)).rejects.toThrow()
    expect(development.securityStatus.storage).toBe('local-development')

    setBrowserLocation('app.mobish.cn')
    Object.assign(window, { electronAPI: { configRead: async () => null, configWrite: async () => {} } })
    setActivePinia(createPinia())
    const electron = useConfigStore()
    expect(await electron.loadConfig()).toBe(true)
    expect(electron.rememberSecretsAvailable).toBe(false)
    await expect(electron.setRememberSecrets(enabled)).rejects.toThrow()
    expect(electron.securityStatus).toMatchObject({ environment: 'electron', storage: 'session-only' })
  })
})

describe('本地开发环境', () => {
  it('在本机 Vite 地址持久化 API Key，重载后仍可用', async () => {
    setBrowserLocation('127.0.0.1')
    const store = useConfigStore()
    store.addModel({
      name: '本地开发模型', baseUrl: 'https://example.test', apiKey: 'local-dev-secret', modelName: 'test-model',
      maxTokens: 4096, temperature: 0.7, topP: 0.9,
    })
    await store.saveConfig()

    expect(local.getItem('mojian-v3-config')).toContain('local-dev-secret')
    expect(store.securityStatus.storage).toBe('local-development')

    setActivePinia(createPinia())
    const restored = useConfigStore()
    await restored.loadConfig()
    expect(restored.models[0].apiKey).toBe('local-dev-secret')
    expect(restored.securityStatus.storage).toBe('local-development')
  })

  it('本地开发环境可从会话密钥恢复旧版脱敏配置', async () => {
    setBrowserLocation('localhost')
    local.setItem('mojian-v3-config', JSON.stringify({
      models: [{
        id: 'redacted', name: '旧配置', baseUrl: 'https://example.test', apiKey: '', modelName: 'test-model',
        maxTokens: 4096, temperature: 0.7, topP: 0.9,
      }],
      assignments: { writing: 'redacted' },
    }))
    session.setItem('mojian-v3-session-secrets', JSON.stringify({
      models: { redacted: 'recovered-secret' },
      embedding: '',
    }))

    const store = useConfigStore()
    await store.loadConfig()

    expect(store.models[0].apiKey).toBe('recovered-secret')
    expect(store.securityStatus.storage).toBe('local-development')
  })
})

describe('对话 / 联网模型分配', () => {
  function addModels() {
    const store = useConfigStore()
    const data = { name: '测试', baseUrl: 'https://example.test', apiKey: 'session-secret',
      maxTokens: 4096, temperature: 0.7, topP: 0.9 }
    const first = store.addModel({ ...data, modelName: 'first' })
    const outline = store.addModel({ ...data, modelName: 'outline' })
    const chat = store.addModel({ ...data, modelName: 'chat' })
    return { store, first, outline, chat }
  }

  it('defaults to following the outline assignment dynamically, not the writing or first model', async () => {
    const { store, first, outline } = addModels()
    expect(store.assignments.chat).toBe('')
    store.setAssignment('outline', outline.id)
    expect(store.getModelForTask('chat')?.id).toBe(outline.id)
    expect(store.getModelForTask('writing')?.id).toBe(first.id)
    store.setAssignment('outline', first.id)
    expect(store.getModelForTask('chat')?.id).toBe(first.id)
    await store.saveConfig()
  })

  it('persists an explicit chat choice without changing outline/writing/review or persisting secrets', async () => {
    const { store, first, outline, chat } = addModels()
    store.setAssignment('outline', outline.id)
    store.setAssignment('chat', chat.id)
    await store.saveConfig()
    setActivePinia(createPinia())
    const restored = useConfigStore()
    await restored.loadConfig()
    expect(restored.getModelForTask('chat')?.id).toBe(chat.id)
    expect(restored.getModelForTask('outline')?.id).toBe(outline.id)
    expect(restored.getModelForTask('writing')?.id).toBe(first.id)
    expect(restored.getModelForTask('review')?.id).toBe(first.id)
    expect(local.getItem('mojian-v3-config')).not.toContain('session-secret')
    restored.setAssignment('chat', '')
    expect(restored.getModelForTask('chat')?.id).toBe(outline.id)
    await restored.saveConfig()
  })

  it('deleting the chosen chat model restores outline-following rather than first-model fallback', async () => {
    const { store, outline, chat } = addModels()
    store.setAssignment('outline', outline.id)
    store.setAssignment('chat', chat.id)
    store.deleteModel(chat.id)
    expect(store.assignments.chat).toBe('')
    expect(store.getModelForTask('chat')?.id).toBe(outline.id)
    await store.saveConfig()
  })

  it.each([undefined, 'deleted-model'])('loads missing or stale chat assignments safely: %s', async chat => {
    const { store, outline } = addModels()
    await store.saveConfig()
    const saved = JSON.parse(local.getItem('mojian-v3-config')!)
    saved.assignments = { ...saved.assignments, outline: outline.id, chat }
    local.setItem('mojian-v3-config', JSON.stringify(saved))
    setActivePinia(createPinia())
    const restored = useConfigStore()
    await restored.loadConfig()
    expect(restored.getModelForTask('chat')?.id).toBe(outline.id)
    expect(restored.assignments.chat).toBe('')
  })
})
