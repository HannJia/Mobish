// 设计规范守卫：把 docs/design-system.md 里能机器判断的规则变成测试。
// 违反时测试会列出「文件:行 内容」。真有理由例外（二维码必须白底、封面图上的装饰），
// 在同一条声明里加注释 `/* design-allow: 原因 */`。
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')
// 设计系统本身：这两个文件里的自定义属性声明（--x: ...）就是色值的唯一来源。
const SYSTEM_FILES = new Set(['src/v3/styles/v3.css', 'src/v3/styles/base.css'])

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? walk(full) : [full]
  })
}

const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join('/')
const allSource = walk(SRC).filter(file => /\.(vue|ts|css)$/.test(file))
const uiFiles = allSource.filter(file => {
  const name = rel(file)
  return name === 'src/App.vue' || /^src\/(v3|components)\//.test(name) && /\.(vue|css)$/.test(name)
})

type Block = { file: string; css: string; startLine: number }

// 取出要检查的样式：.css 整个文件，.vue 每个 <style> 块。
function styleBlocks(file: string): Block[] {
  const text = readFileSync(file, 'utf8')
  if (file.endsWith('.css')) return [{ file: rel(file), css: text, startLine: 1 }]
  return [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(match => ({
    file: rel(file),
    css: match[1],
    startLine: text.slice(0, match.index! + match[0].indexOf(match[1])).split('\n').length,
  }))
}

type Declaration = { file: string; line: number; prop: string; value: string; allowed: boolean }

// 注释替换成等长空白以保留行号。声明所在行写了 design-allow 注释，就算有理由的例外。
function declarations(block: Block): Declaration[] {
  const lines = block.css.split('\n')
  const css = block.css.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '))
  return [...css.matchAll(/([-\w]+)\s*:\s*([^;{}]*)/g)].map(match => {
    const offset = css.slice(0, match.index).split('\n').length - 1
    return {
      file: block.file,
      line: block.startLine + offset,
      prop: match[1],
      value: match[2].trim(),
      allowed: lines[offset].includes('design-allow:'),
    }
  })
}

const decls = uiFiles.flatMap(styleBlocks).flatMap(declarations)
const report = (list: Declaration[]) => list.map(d => `${d.file}:${d.line}  ${d.prop}: ${d.value}`)
const isToken = (d: Declaration) => SYSTEM_FILES.has(d.file) && d.prop.startsWith('--')

describe('设计规范守卫（docs/design-system.md）', () => {
  it('组件样式不写原始色值，只用 v3.css 里的颜色变量', () => {
    const colorLiteral = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(|(?<![-\w])(?:white|black)(?![-\w])/
    const bad = decls.filter(d => !d.allowed && !isToken(d) && colorLiteral.test(d.value))
    expect(report(bad)).toEqual([])
  })

  it('用到的 var(--x) 都有定义', () => {
    const defined = new Set(decls.filter(d => d.prop.startsWith('--')).map(d => d.prop))
    // 通过 :style 绑定写入的局部变量，例如 { '--w': '30%' }。
    for (const file of allSource) {
      for (const match of readFileSync(file, 'utf8').matchAll(/['"`](--[-\w]+)['"`]\s*[:\]]/g)) defined.add(match[1])
    }
    const bad = decls.flatMap(d => [...d.value.matchAll(/var\(\s*(--[-\w]+)/g)]
      .filter(match => !defined.has(match[1]) && !match[1].startsWith('--n-'))
      .map(match => ({ ...d, value: `${match[1]} 未定义  ← ${d.value}` })))
    expect(report(bad)).toEqual([])
  })

  it('字体只用 --f-ui / --f-serif / --f-kai / --f-num', () => {
    const family = /["']|\b(?:serif|sans-serif|monospace|system-ui|cursive)\b|SimSun|YaHei|PingFang/
    const bad = decls.filter(d => !d.allowed && !isToken(d) && /^font(-family)?$/.test(d.prop)
      && family.test(d.value.replace(/var\([^)]*\)/g, '')))
    expect(report(bad)).toEqual([])
  })

  it('界面代码不引入 naive-ui，统一用 V3 组件', () => {
    const bad = allSource
      .filter(file => /^src\/(v3|components)\//.test(rel(file)) && !file.endsWith('.test.ts'))
      .filter(file => /from ['"]naive-ui['"]/.test(readFileSync(file, 'utf8')))
      .map(rel)
    expect(bad).toEqual([])
  })
})
