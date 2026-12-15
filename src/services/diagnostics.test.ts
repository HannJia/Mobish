import { describe, expect, it } from 'vitest'
import { collectDiagnostics, formatDiagnostics } from './diagnostics'
import type { ModelConfig } from '@/stores/config'

describe('diagnostics', () => {
  it('summarizes counts and models without leaking keys, addresses or text', () => {
    const models = [
      { id: 'a', name: 'a', baseUrl: 'https://api.deepseek.com', apiKey: 'sk-secret-1', modelName: 'deepseek-chat', temperature: 1, topP: 1, maxTokens: 8000 },
      { id: 'b', name: 'b', baseUrl: 'https://relay.private.example/v1?token=abc', apiKey: '', modelName: 'gpt-x', temperature: 1, topP: 1, maxTokens: 4000 },
    ] as ModelConfig[]
    const data = collectDiagnostics({
      novels: [{ chapters: [{ content: '秘密正文' }, { content: '' }] }],
      knowledgeBases: [{ entries: [1, 2, 3] }], models, assignments: { writing: 'a', chat: 'a' }, theme: 'dark',
    }, { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/39.0.0', language: 'zh-CN', now: new Date('2026-11-23T00:00:00Z') })
    const text = formatDiagnostics(data) + JSON.stringify(data)
    expect(text).toContain('作品 1 部，章节 2 章（有正文 1 章），知识库 1 个 / 条目 3 条')
    expect(text).toContain('DeepSeek')
    expect(text).toContain('自定义地址')
    expect(text).toContain('用于 writing、chat')
    expect(text).toContain('桌面版（Electron 39.0.0）')
    for (const secret of ['sk-secret-1', 'relay.private.example', 'token=abc', '秘密正文']) expect(text).not.toContain(secret)
  })

  it('adds build info and the health check, and recent errors only when given', () => {
    const base = { novels: [], knowledgeBases: [], models: [], assignments: {},
      health: { issues: [{ label: '章节所属的卷不存在', count: 2 }], scale: { totalChars: 10, largestChapterChars: 6, lockedChapters: 1, archivedChapters: 0, trashedNovels: 0 } } }
    const env = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142.0.1.2 Electron/39.0.0', build: { time: '2026-12-14T00:00:00Z', commit: 'abc1234', mode: '正式构建' } }
    const plain = formatDiagnostics(collectDiagnostics(base, env))
    expect(plain).toContain('构建：正式构建 · 2026-12-14T00:00:00Z · abc1234 · Chromium 142.0.1.2')
    expect(plain).toContain('数据体检：章节所属的卷不存在 2 处')
    expect(plain).toContain('最长一章 6 字符')
    expect(plain).not.toContain('最近的错误')
    const withErrors = collectDiagnostics({ ...base, recentErrors: [{ at: '2026-12-14T08:01:02.000Z', source: '界面', type: 'TypeError', message: '读取失败', stack: ['at load (<地址>:1:2)'] }] }, env)
    expect(formatDiagnostics(withErrors)).toContain('最近的错误（本次运行，共 1 条）：\n- 08:01:02 界面 · TypeError：读取失败\n    at load (<地址>:1:2)')
    expect(formatDiagnostics(collectDiagnostics({ ...base, health: { ...base.health, issues: [] } }, env))).toContain('数据体检：没有发现问题')
  })
})
