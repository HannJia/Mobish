import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const requireLocal = createRequire(path.resolve('app-main/main.js'))
const { macMenuTemplate } = requireLocal('./macMenu.cjs')

type Item = { role?: string, label?: string, submenu?: Item[] }
const roles = (items: Item[]): string[] => items.flatMap(item => [item.role ?? '', ...roles(item.submenu ?? [])]).filter(Boolean)

describe('macOS 菜单', () => {
  const menu: Item[] = macMenuTemplate('墨笔生花')

  it('保留编辑快捷键所需的系统动作', () => {
    expect(roles(menu)).toEqual(expect.arrayContaining(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'quit', 'close']))
  })

  it('不提供刷新和开发者工具', () => {
    for (const role of ['reload', 'forceReload', 'toggleDevTools']) expect(roles(menu)).not.toContain(role)
  })

  it('菜单标题都是中文', () => {
    expect(menu.map(item => item.label)).toEqual(['墨笔生花', '编辑', '视图', '窗口'])
    for (const item of menu.flatMap(entry => entry.submenu ?? [])) {
      if (item.role) expect(item.label).toMatch(/[一-鿿]/)
    }
  })
})
