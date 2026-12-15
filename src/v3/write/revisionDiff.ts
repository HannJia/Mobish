import type { ChapterRevision } from '@/types/novel'
import { revisionSegments } from '@/services/styleLearning'
import { revisionPreview } from './marks'

/** 一行里的一小段：没变的、删掉的、加上的。 */
export interface DiffPiece { kind: 'same' | 'del' | 'ins'; text: string }
/** 按段落比较的结果：没变的一段，或一处改动（连在一起删掉、换上的若干段）。 */
export type DiffPart = { kind: 'same'; line: string } | { kind: 'change'; block: number; before: string[]; after: string[] }
/** 展示用的一行：没变的段落、折起来的若干段，或改动里删掉 / 换上的一段（逐字标出差别）。 */
export type DiffRow =
  | { kind: 'same'; text: string }
  | { kind: 'gap'; count: number }
  | { kind: 'del' | 'ins'; block: number; pieces: DiffPiece[] }

export interface RevisionDiff {
  parts: DiffPart[]
  rows: DiffRow[]
  /** 改动处数，每处可以单独决定用不用。 */
  blocks: number
  /** 比较范围：改动涉及的整段在原文里的起止。 */
  start: number
  end: number
}

type Op<T> = { op: 'same' | 'del' | 'ins'; item: T }

/** 两段字数的乘积超过它就不逐字比较，整段标为删掉和换上。 */
const CHAR_LIMIT = 300_000
/** 段落数的乘积超过它就不逐段比较，整块算一处改动。 */
const LINE_LIMIT = 4_000_000

/** 最长公共子序列：先去掉相同的头尾，再比中间。超过上限返回 null。 */
function diffSequence<T>(a: T[], b: T[], limit: number): Op<T>[] | null {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail)
  if (x.length * y.length > limit) return null
  const width = y.length + 1
  const table = new Uint32Array((x.length + 1) * width)
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      table[i * width + j] = x[i] === y[j] ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }
  const ops: Op<T>[] = a.slice(0, head).map(item => ({ op: 'same', item }))
  let i = 0, j = 0
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { ops.push({ op: 'same', item: x[i] }); i++; j++ }
    // 原地改写（删一项紧接着加一项）不损失匹配时优先这样走，改过的段落才会和原段落对上。
    else if (table[(i + 1) * width + j + 1] === table[i * width + j]) ops.push({ op: 'del', item: x[i++] }, { op: 'ins', item: y[j++] })
    else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) ops.push({ op: 'del', item: x[i++] })
    else ops.push({ op: 'ins', item: y[j++] })
  }
  while (i < x.length) ops.push({ op: 'del', item: x[i++] })
  while (j < y.length) ops.push({ op: 'ins', item: y[j++] })
  for (const item of a.slice(a.length - tail)) ops.push({ op: 'same', item })
  return ops
}

function push(pieces: DiffPiece[], kind: DiffPiece['kind'], text: string) {
  const last = pieces[pieces.length - 1]
  if (last?.kind === kind) last.text += text
  else pieces.push({ kind, text })
}

/**
 * 一段改前、改后逐字比较，分别给出删掉侧和换上侧的小段。
 * 夹在两处改动之间、只有一个字相同的地方并进改动，免得一句话被切成零碎的字。
 */
export function charDiff(before: string, after: string): { del: DiffPiece[]; ins: DiffPiece[] } {
  const ops = diffSequence([...before], [...after], CHAR_LIMIT)
  if (!ops) return { del: before ? [{ kind: 'del', text: before }] : [], ins: after ? [{ kind: 'ins', text: after }] : [] }
  const runs: Array<{ same: boolean; ops: Op<string>[] }> = []
  for (const op of ops) {
    const same = op.op === 'same', last = runs[runs.length - 1]
    if (last?.same === same) last.ops.push(op)
    else runs.push({ same, ops: [op] })
  }
  const del: DiffPiece[] = [], ins: DiffPiece[] = []
  runs.forEach((run, index) => {
    const absorbed = run.same && run.ops.length < 2 && index > 0 && index < runs.length - 1
    for (const { op, item } of run.ops) {
      if (op === 'same' && !absorbed) { push(del, 'same', item); push(ins, 'same', item) }
      if (op === 'del' || absorbed) push(del, 'del', item)
      if (op === 'ins' || absorbed) push(ins, 'ins', item)
    }
  })
  return { del, ins }
}

/** 按段落（换行）比较两段文字，连在一起的删改算一处改动。 */
export function diffParts(before: string, after: string): DiffPart[] {
  const a = before.split('\n'), b = after.split('\n')
  const ops = diffSequence(a, b, LINE_LIMIT)
    ?? [...a.map(item => ({ op: 'del' as const, item })), ...b.map(item => ({ op: 'ins' as const, item }))]
  const parts: DiffPart[] = []
  let blocks = 0
  for (const { op, item } of ops) {
    if (op === 'same') { parts.push({ kind: 'same', line: item }); continue }
    let last = parts[parts.length - 1]
    // 连着改的几段，每段改写（删一段、加一段）各算一处，作者可以逐段取舍；拆段、并段仍算一处。
    if (last?.kind !== 'change' || (op === 'del' && last.after.length)) { last = { kind: 'change', block: blocks++, before: [], after: [] }; parts.push(last) }
    ;(op === 'del' ? last.before : last.after).push(item)
  }
  return parts
}

/** 展示行：没改的连续三段以上只留头尾，中间折起；改动里前后对应的段落逐字标出差别。 */
export function diffRows(parts: DiffPart[]): DiffRow[] {
  const rows: DiffRow[] = []
  let same: string[] = []
  const flush = () => {
    if (same.length > 2) rows.push({ kind: 'same', text: same[0] }, { kind: 'gap', count: same.length - 2 }, { kind: 'same', text: same[same.length - 1] })
    else for (const text of same) rows.push({ kind: 'same', text })
    same = []
  }
  for (const part of parts) {
    if (part.kind === 'same') { same.push(part.line); continue }
    flush()
    for (let i = 0; i < Math.max(part.before.length, part.after.length); i++) {
      const old = part.before[i], next = part.after[i]
      if (old !== undefined && next !== undefined) {
        const { del, ins } = charDiff(old, next)
        rows.push({ kind: 'del', block: part.block, pieces: del }, { kind: 'ins', block: part.block, pieces: ins })
      } else if (old !== undefined) rows.push({ kind: 'del', block: part.block, pieces: old ? [{ kind: 'del', text: old }] : [] })
      else rows.push({ kind: 'ins', block: part.block, pieces: next ? [{ kind: 'ins', text: next }] : [] })
    }
  }
  flush()
  return rows
}

/** 一份修订候选的逐段对照：比较范围扩到改动涉及的整段，方便看清上下文。 */
export function revisionDiff(revision: ChapterRevision): RevisionDiff {
  const base = revision.baseContent, proposed = revision.proposedContent
  const changed = revisionPreview(revision, base, '')
  const start = base.lastIndexOf('\n', changed.start - 1) + 1
  const lineEnd = base.indexOf('\n', changed.end)
  const end = lineEnd < 0 ? base.length : lineEnd
  const proposedEnd = changed.start + changed.after.length + (end - changed.end)
  const parts = diffParts(base.slice(start, end), proposed.slice(start, proposedEnd))
  return { parts, rows: diffRows(parts), blocks: parts.filter(part => part.kind === 'change').length, start, end }
}

/** 按勾选合成比较范围内的文字：不用的改动保留原文。 */
export function mergeRevision(diff: RevisionDiff, skipped: ReadonlySet<number>): string {
  return diff.parts.flatMap(part => part.kind === 'same' ? [part.line] : skipped.has(part.block) ? part.before : part.after).join('\n')
}

/**
 * 换算成「改后采纳」要的那段文字：采纳时只替换候选里 AI 写的那一段，
 * 所以去掉合成全文里和候选相同的头尾。头尾都落在没改动的原文里，两边一致。
 */
export function editedSegment(revision: ChapterRevision, diff: RevisionDiff, skipped: ReadonlySet<number>): string {
  const base = revision.baseContent
  const merged = base.slice(0, diff.start) + mergeRevision(diff, skipped) + base.slice(diff.end)
  const { start, end } = revisionSegments(revision)
  return merged.slice(start, merged.length - (revision.proposedContent.length - end))
}
