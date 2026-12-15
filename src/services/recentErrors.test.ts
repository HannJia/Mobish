import { beforeEach, describe, expect, it } from 'vitest'
import { recentErrors, recordError, redactErrorText } from './recentErrors'

describe('recentErrors', () => {
  beforeEach(() => { recentErrors.value = [] })

  it('strips addresses, local paths, emails and keys', () => {
    const text = redactErrorText('fetch https://relay.example.com/v1?token=abc failed at C:\\Users\\Jia\\AppData\\mobish\\db.sqlite and /home/jia/novels/a.json for me@example.com with sk-abcdef123456 Bearer eyJhbGciOi '
      + 'x'.repeat(40))
    for (const secret of ['relay.example.com', 'token=abc', 'Users\\Jia', '/home/jia', 'me@example.com', 'sk-abcdef', 'eyJhbGciOi', 'x'.repeat(40)]) expect(text).not.toContain(secret)
    expect(text).toContain('<地址>')
    expect(text).toContain('<路径>')
    expect(redactErrorText('读不到 D:\\写作\\张三的书\\data.json，请稍后再试')).toBe('读不到 <路径>，请稍后再试')
  })

  it('keeps the type, first line and three call sites, at most twenty entries', () => {
    const error = new TypeError('读取失败\n第二行包含正文')
    error.stack = 'TypeError: 读取失败\n    at load (file:///C:/app/assets/index.js:1:20)\n    at run (app.js:2:3)\n    at a (x.js:1:1)\n    at b (y.js:1:1)'
    recordError('界面', error, new Date('2026-12-14T08:00:00Z'))
    expect(recentErrors.value).toEqual([{ at: '2026-12-14T08:00:00.000Z', source: '界面', type: 'TypeError', message: '读取失败',
      stack: ['at load (<地址>:1:20)', 'at run (app.js:2:3)', 'at a (x.js:1:1)'] }])
    for (let i = 0; i < 25; i++) recordError('提示', `第 ${i} 条`)
    expect(recentErrors.value).toHaveLength(20)
    expect(recentErrors.value[19].message).toBe('第 24 条')
  })
})
