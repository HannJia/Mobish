// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useNovelStore } from '@/stores/novel'
import type { AgentConnectionPatch, AgentConnectionState } from '@/types/agent'

const message = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() }))
const dialog = vi.hoisted(() => ({ warning: vi.fn() }))
const copyText = vi.hoisted(() => vi.fn(async (_text: string) => 'system'))
vi.mock('@/v3/feedback', async original => ({ ...await original<object>(), useMessage: () => message, useDialog: () => dialog }))
vi.mock('@/utils/clipboard', () => ({ copyText }))

const TOKEN = 'tok_abcdefghijklmnopqrstuvwxyz0123456789'
let state: AgentConnectionState
const api = {
  mcpGetState: vi.fn(async () => state),
  mcpUpdate: vi.fn(async (patch: AgentConnectionPatch) => {
    if (patch.enabled !== undefined) state = { ...state, enabled: patch.enabled, running: patch.enabled, token: TOKEN }
    if (patch.grant) state = { ...state, grants: { ...state.grants, [patch.grant.novelId]: { read: patch.grant.read || patch.grant.write, write: patch.grant.write } } }
    if (patch.port) state = { ...state, port: patch.port, url: `http://127.0.0.1:${patch.port}/mcp` }
    return state
  }),
  mcpRegenerateToken: vi.fn(async () => ({ ...state, token: TOKEN.replace('tok', 'new') })),
  mcpClearLog: vi.fn(async () => ({ ...state, log: [] })),
  onMcpState: vi.fn(() => () => undefined),
}

async function mountPanel() {
  const { default: Panel } = await import('./AgentConnectionPanel.vue')
  const wrapper = mount(Panel)
  await flushPromises()
  return wrapper
}

describe('Agent 连接设置', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setActivePinia(createPinia())
    state = { available: true, enabled: false, running: false, port: 39260, url: 'http://127.0.0.1:39260/mcp', token: '', grants: {}, quickNotes: false, clients: [], log: [] }
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = api
  })
  afterEach(() => { delete (window as unknown as { electronAPI?: unknown }).electronAPI })

  it('tells web users it only works in the desktop app', async () => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('只有桌面版能用')
    expect(wrapper.findAll('[role="switch"], input[type="checkbox"]')).toHaveLength(0)
  })

  it('turns on, grants a work for writing (which also allows reading), and copies a ready-to-run setup with the real token', async () => {
    const novels = useNovelStore()
    const book = novels.addNovel({ genre: 'fantasy', subGenre: 'oriental', tags: [], targetWordCountMin: 10, targetWordCountMax: 20,
      writingStyle: novels.defaultWritingStyle(), settings: novels.defaultSettings(), workingTitle: '雾港' })
    novels.updateTitle(book.id, '雾港')
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('已关闭。打开后 Agent 才能连接。')
    await wrapper.get('[aria-label="开启 Agent 连接"]').trigger('click')
    await flushPromises()
    expect(api.mcpUpdate).toHaveBeenCalledWith({ enabled: true })
    expect(wrapper.text()).toContain('正在运行 · http://127.0.0.1:39260/mcp')
    expect(wrapper.text()).not.toContain(TOKEN)

    await wrapper.get('[aria-label="允许写入《雾港》"]').trigger('click')
    await flushPromises()
    expect(api.mcpUpdate).toHaveBeenLastCalledWith({ grant: { novelId: book.id, read: true, write: true } })
    expect(wrapper.get('[aria-label="允许读取《雾港》"]').attributes('aria-checked')).toBe('true')

    expect(wrapper.get('pre').text()).toContain('Bearer ••••••••')
    const copyPrompt = wrapper.findAll('button').find(button => button.text().includes('复制给 Agent 一键配置'))!
    const copyConfig = wrapper.findAll('button').find(button => button.text().includes('仅复制配置'))!
    const lastCopied = () => copyText.mock.calls[copyText.mock.calls.length - 1]?.[0] || ''
    await copyPrompt.trigger('click')
    await flushPromises()
    expect(lastCopied()).toContain('请帮我把「墨笔生花」本机 MCP 服务配置到 Claude Code')
    expect(lastCopied()).toContain(`Authorization: Bearer ${TOKEN}`)

    await copyConfig.trigger('click')
    await flushPromises()
    expect(copyText).toHaveBeenLastCalledWith(`claude mcp add --transport http mobish http://127.0.0.1:39260/mcp --header "Authorization: Bearer ${TOKEN}"`)

    await wrapper.findAll('[role="tab"]').find(tab => tab.text() === 'Codex')!.trigger('click')
    await copyPrompt.trigger('click')
    await flushPromises()
    expect(lastCopied()).toContain('~/.codex/config.toml')
    expect(lastCopied()).toContain(`"Authorization" = "Bearer ${TOKEN}"`)
    await copyConfig.trigger('click')
    await flushPromises()
    expect(copyText).toHaveBeenLastCalledWith(`[mcp_servers.mobish]\nurl = "http://127.0.0.1:39260/mcp"\nhttp_headers = { "Authorization" = "Bearer ${TOKEN}" }`)

    await wrapper.findAll('[role="tab"]').find(tab => tab.text() === '其他 Agent')!.trigger('click')
    await copyPrompt.trigger('click')
    await flushPromises()
    expect(lastCopied()).toContain('http://127.0.0.1:39260/mcp')
    expect(lastCopied()).toContain(`Authorization: Bearer ${TOKEN}`)
  })

  it('shows OpenCode remote MCP JSON with masked and plain token previews', async () => {
    state = { ...state, enabled: true, running: true, token: TOKEN }
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('Claude Code、Codex、OpenCode、Qwen Code')

    const openCodeTab = wrapper.findAll('[role="tab"]').find(tab => tab.text() === 'OpenCode')!
    await openCodeTab.trigger('click')
    expect(openCodeTab.attributes('aria-selected')).toBe('true')
    const pre = wrapper.get('pre')
    expect(pre.text()).toContain('"type": "remote"')
    expect(pre.text()).toContain('"oauth": false')
    expect(pre.text()).toContain('Bearer ••••••••')
    expect(pre.text()).not.toContain(TOKEN)

    await wrapper.findAll('button').find(button => button.text() === '显示')!.trigger('click')
    expect(pre.text()).toContain(`Bearer ${TOKEN}`)

    const copyPrompt = wrapper.findAll('button').find(button => button.text().includes('复制给 Agent 一键配置'))!
    const copyConfig = wrapper.findAll('button').find(button => button.text().includes('仅复制配置'))!
    const lastCopied = () => copyText.mock.calls[copyText.mock.calls.length - 1]?.[0] || ''
    await copyPrompt.trigger('click')
    await flushPromises()
    expect(lastCopied()).toContain('OpenCode')
    expect(lastCopied()).toContain('mcp.servers')
    expect(lastCopied()).toContain('opencode.json')
    expect(lastCopied()).toContain(`"Authorization": "Bearer ${TOKEN}"`)
    expect(lastCopied()).toContain('重载 OpenCode 会话')

    await copyConfig.trigger('click')
    await flushPromises()
    expect(JSON.parse(lastCopied())).toEqual({
      mcp: {
        servers: {
          mobish: {
            type: 'remote',
            url: 'http://127.0.0.1:39260/mcp',
            headers: { Authorization: `Bearer ${TOKEN}` },
            oauth: false,
          },
        },
      },
    })
  })

  it('asks before replacing the token and reports a busy port', async () => {
    state = {
      ...state,
      enabled: true,
      running: true,
      token: TOKEN,
      log: [{ at: '2026-12-20T09:00:00.000Z', client: 'Codex', tool: 'get_chapter_revision', ok: true, summary: '第 1 章' }],
    }
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('读章节版本')
    await wrapper.findAll('button').find(button => button.text().includes('换一个'))!.trigger('click')
    expect(dialog.warning).toHaveBeenCalledWith(expect.objectContaining({ title: '换一个访问令牌' }))
    expect(api.mcpRegenerateToken).not.toHaveBeenCalled()
    await dialog.warning.mock.calls[0][0].onPositiveClick()
    expect(api.mcpRegenerateToken).toHaveBeenCalled()

    api.mcpUpdate.mockImplementationOnce(async () => ({ ...state, running: false, error: '端口 40000 已被别的程序占用，请换一个端口。' }))
    await wrapper.get('input[type="number"]').setValue('40000')
    await wrapper.findAll('button').find(button => button.text().includes('改用这个端口'))!.trigger('click')
    await flushPromises()
    expect(message.warning).toHaveBeenCalledWith('端口 40000 已被别的程序占用，请换一个端口。')
    expect(wrapper.text()).toContain('端口 40000 已被别的程序占用')
  })
})
