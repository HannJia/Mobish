// 架构守卫：不许新增模块之间的循环引用（1.3.1 起，见 docs/next-stage-backlog.md「1.3.1 开发批次」）。
// 只算运行时会执行的静态引用：`import type`、全是 type 的 `import { type A }`、动态 `import()` 都不算
// （动态引用不影响加载顺序，本来就是拆循环的办法）。测试文件和 src/test/ 不算。
// 已有的循环列在 KNOWN_CYCLES 里，暂时保留（拆它们要改保存稿件的事务路径，见方案「本版不做」）。
// 新出现的循环、或者往已有循环里多拉进一个文件，测试都会失败；已有循环拆掉以后，把它从白名单删掉。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src')

const KNOWN_CYCLES: string[][] = [
  // 作品管理把故事事务交给工作区，工作区回头调作品管理存正文；删除作品时通知导入任务。2026-12-15 时就有。
  ['src/stores/manuscriptImport.ts', 'src/stores/novel.ts', 'src/stores/reconstructionWorkspace.ts'],
]

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? walk(full) : [full]
  })
}

const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join('/')
const sources = walk(SRC).filter(file => /\.(ts|vue)$/.test(file) && !/\.d\.ts$/.test(file)
  && !/\.(test|spec)\.ts$/.test(file) && !rel(file).startsWith('src/test/'))
const known = new Set(sources)

function resolve(from: string, specifier: string): string | undefined {
  const base = specifier.startsWith('@/') ? path.join(SRC, specifier.slice(2))
    : specifier.startsWith('.') ? path.resolve(path.dirname(from), specifier) : undefined
  if (!base) return undefined
  for (const candidate of [base, base + '.ts', base + '.vue', path.join(base, 'index.ts')]) {
    if (known.has(candidate) && statSync(candidate).isFile()) return candidate
  }
  return undefined
}

/** 一个 import / export 子句是不是全是类型。 */
function typeOnly(clause: string): boolean {
  const named = clause.trim().match(/^\{([\s\S]*)\}$/)
  if (!named) return false
  const parts = named[1].split(',').map(part => part.trim()).filter(Boolean)
  return parts.length > 0 && parts.every(part => part.startsWith('type '))
}

function runtimeImports(file: string): string[] {
  const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const found: string[] = []
  for (const match of code.matchAll(/^\s*import\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gm)) {
    if (!match[1] && !typeOnly(match[2])) found.push(match[3])
  }
  for (const match of code.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) found.push(match[1])
  for (const match of code.matchAll(/^\s*export\s+(type\s+)?(\*(?:\s+as\s+\w+)?|\{[\s\S]*?\})\s+from\s+['"]([^'"]+)['"]/gm)) {
    if (!match[1] && !typeOnly(match[2])) found.push(match[3])
  }
  return found.flatMap(specifier => resolve(file, specifier) ?? [])
}

/** Tarjan 强连通分量：大于一个文件的分量、或者自己引用自己，就是循环。 */
function cycles(): string[][] {
  const edges = new Map(sources.map(file => [file, runtimeImports(file)]))
  const index = new Map<string, number>(), low = new Map<string, number>(), stack: string[] = [], onStack = new Set<string>()
  const result: string[][] = []
  let counter = 0
  function visit(file: string) {
    index.set(file, counter); low.set(file, counter); counter++
    stack.push(file); onStack.add(file)
    for (const next of edges.get(file) || []) {
      if (!index.has(next)) { visit(next); low.set(file, Math.min(low.get(file)!, low.get(next)!)) }
      else if (onStack.has(next)) low.set(file, Math.min(low.get(file)!, index.get(next)!))
    }
    if (low.get(file) === index.get(file)) {
      const group: string[] = []
      let member: string
      do { member = stack.pop()!; onStack.delete(member); group.push(member) } while (member !== file)
      if (group.length > 1 || (edges.get(file) || []).includes(file)) result.push(group.map(rel).sort())
    }
  }
  for (const file of sources) if (!index.has(file)) visit(file)
  return result.sort((a, b) => a[0].localeCompare(b[0]))
}

describe('模块循环引用', () => {
  const found = cycles()
  const key = (group: string[]) => group.join(' ↔ ')
  const allowed = new Set(KNOWN_CYCLES.map(group => key([...group].sort())))

  it('没有新增的循环引用', () => {
    const fresh = found.filter(group => !allowed.has(key(group)))
    expect(fresh, '出现了新的循环引用（或往已有循环里多拉进了文件）。改成单向依赖；确实拆不开再和作者商量。').toEqual([])
  })

  it('白名单里的循环都还在（拆掉了就从白名单删掉）', () => {
    const current = new Set(found.map(key))
    expect(KNOWN_CYCLES.map(group => key([...group].sort())).filter(group => !current.has(group))).toEqual([])
  })
})
