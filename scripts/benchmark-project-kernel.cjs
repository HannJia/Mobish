#!/usr/bin/env node
// 项目存储内核（主进程）的耗时基准，只用合成数据和临时目录，不碰真实作品。两种用法：
//
// 1. 固定数据组（1.3.1 起，见 docs/performance-baseline.md）：
//      npm run bench:kernel                    A、B、C、D、F 五组（日常）
//      npm run bench:kernel:release            另加 E 组 1,000 万字（发版前）
//    可加 --datasets A,B（只跑这几组）、--repeats 5、--machine 名字、--save、--read-concurrency N（读章节的并发上限，默认用内核的 8）。
//    多书压力：npm run bench:kernel:stress（G、H 组：200 本、500 本，不在日常和发版的默认组里）。看重开读取和「同时打开的文件」峰值：
//    并发上限只管章节正文，每本书的 manifest、project、工作区、修订文件是同时读的。
//    每组在单独的子进程里跑（带 --expose-gc，内存数字才干净）。跑完打印表格，并和
//    docs/performance/kernel-<机器>.json 里上次 --save 的结果对比；变慢超过 20% 标出来，但不算失败
//    （耗时有波动，先复测）。毫秒数只和同一台机器比。
//
// 2. 旧用法：--chapters N --characters M，测整库提交和重开读取（scripts/live 的脚本也 require 这里的 makeBackup）。

const fs = require('node:fs')
const fsp = fs.promises
const os = require('node:os')
const path = require('node:path')
const { spawnSync, execFileSync } = require('node:child_process')
const { performance } = require('node:perf_hooks')

const { createProjectKernel } = require('../app-main/projectKernel.cjs')
const { validateBackup, createProjectKernelHandler } = require('../app-main/projectKernelRpc.cjs')

const DEFAULT_CHAPTERS = 200
const DEFAULT_CHARACTERS = 1_000_000
const REPEATS = 5
const MUTATIONS = ['甲乙丙', '丁戊己', '庚辛壬', '癸子丑', '寅卯辰']

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  if (index === -1) return fallback
  const value = Number(process.argv[index + 1])
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`--${name} 必须是正整数`)
  return value
}

function flag(name) {
  return process.argv.includes(`--${name}`)
}

function text(name) {
  const index = process.argv.indexOf(`--${name}`)
  if (index === -1) return undefined
  const value = process.argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`--${name} 后面要跟一个值`)
  return value
}

function isoDate() {
  return '2026-01-01T00:00:00.000Z'
}

function repeatedChinese(length) {
  const seed = '星河照过旧城，远山与潮声在纸上缓慢交汇。'
  return seed.repeat(Math.ceil(length / seed.length)).slice(0, length)
}

function chapterContent(length, chapterIndex) {
  const content = repeatedChinese(length)
  const marker = `章节${String(chapterIndex + 1).padStart(3, '0')}`
  return marker.length <= length ? marker + content.slice(marker.length) : content
}

function makeNovel(chapterCount, totalCharacters, options = {}) {
  const baseLength = Math.floor(totalCharacters / chapterCount)
  const remainder = totalCharacters % chapterCount
  const projectId = options.id || 'benchmark-project'
  const chapterPrefix = options.chapterPrefix || 'benchmark-chapter'
  const chapters = Array.from({ length: chapterCount }, (_, index) => {
    const length = baseLength + (index < remainder ? 1 : 0)
    const chapterId = `${chapterPrefix}-${String(index + 1).padStart(3, '0')}`
    return {
      id: chapterId,
      volumeIndex: 0,
      chapterIndex: index,
      title: `第${index + 1}章 临界线`,
      content: chapterContent(length, index),
      summary: '合成基准章节，不包含真实书稿内容。',
      wordCount: length,
      status: 'completed',
      createdAt: isoDate(),
      updatedAt: isoDate(),
    }
  })

  return {
    id: projectId,
    title: options.title || '合成持久化基准项目',
    genre: 'fantasy',
    subGenre: 'synthetic',
    genreLabel: '合成测试',
    subGenreLabel: '持久化基准',
    tags: ['benchmark'],
    targetWordCountMin: 100,
    targetWordCountMax: 200,
    currentWordCount: totalCharacters,
    writingStyle: {
      narrativePov: '第三人称',
      toneStyle: '克制',
      descriptionDensity: '中',
      dialogueStyle: '简洁',
      combatStyle: '无',
      pacingControl: '稳定',
      emotionExpression: '克制',
    },
    writingMode: 'manual',
    chatWebSearchEnabled: false,
    settings: {
      protagonist: {
        name: '基准主角',
        gender: '未设定',
        age: '未设定',
        background: '合成数据',
        personality: ['观察'],
        initialPower: '无',
        cheatDescription: '无',
        romanceTendency: '无',
      },
      supportingCharacters: [],
      worldBuilding: { worldType: '合成世界', worldScale: '单场景', socialStructure: '无', techLevel: '无', specialRules: '无' },
      powerSystem: { systemName: '无', levelHierarchy: '无', combatStyleDesc: '无', auxiliarySystems: '无' },
      coreConflict: { mainConflict: '无', mainVillain: '无', factionConflicts: '无', coreSuspense: '无' },
      romance: { romanceType: '无', developmentPace: '无', toneChanges: '无', emotionalConflict: '无' },
      payoff: { faceSlapFrequency: '无', levelUpPace: '无', patterns: [] },
      structure: { foreshadowingDensity: '低' },
      otherSettings: '仅用于存储基准。',
    },
    outline: '合成基准数据大纲。',
    synopsis: '合成基准数据简介。',
    volumes: [{
      id: options.volumeId || 'benchmark-volume-001',
      volumeIndex: 0,
      title: '第一卷',
      theme: '基准',
      summary: '合成数据',
      keyTurningPoints: '无',
      characterChanges: '无',
      estimatedChapters: chapterCount,
      estimatedWordCount: totalCharacters,
    }],
    chapters,
    characters: [],
    chatHistory: [],
    inspirationHistory: [],
    knowledgeBaseIds: [],
    eventLog: [],
    storyArcs: [],
    chapterPlans: [],
    storyStateProposals: [],
    dataPanels: [],
    dataPanelChanges: [],
    status: 'writing',
    createdAt: isoDate(),
    updatedAt: isoDate(),
    chapterLengthPolicy: { minWords: 100, targetWords: Math.max(100, Math.min(20_000, Math.floor(totalCharacters / chapterCount))), maxWords: 20_000 },
  }
}

function makeBackup(chapterCount, totalCharacters) {
  const novel = makeNovel(chapterCount, totalCharacters)
  return {
    format: 'ai-novel-writer-backup',
    version: 3,
    exportedAt: isoDate(),
    novels: [novel],
    knowledgeBases: [],
    chapterRevisions: [],
    inspirationSessions: [],
    reconstructionWorkspaces: [{ novelId: novel.id, candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }],
  }
}

async function directoryStats(root) {
  let bytes = 0
  let files = 0
  async function visit(directory) {
    for (const entry of await fsp.readdir(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) await visit(absolute)
      else if (entry.isFile()) {
        files += 1
        bytes += (await fsp.stat(absolute)).size
      }
    }
  }
  await visit(root)
  return { bytes, files }
}

function elapsed(start) {
  return Number((performance.now() - start).toFixed(3))
}

async function removeOwnedTemporaryDirectory(root, tempDirectory) {
  if (!root || root !== tempDirectory) throw new Error('拒绝删除非本次创建的临时目录')
  const absoluteRoot = path.resolve(root)
  const absoluteTemp = path.resolve(os.tmpdir())
  const relative = path.relative(absoluteTemp, absoluteRoot)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('拒绝删除临时目录之外的路径')
  await fsp.rm(absoluteRoot, { recursive: true, force: true })
}

// ---- 固定数据组 -----------------------------------------------------------------------------
// 规模定下来以后不要改，改了以前的记录就比不了了；要测别的规模就新加一组。

const DATASETS = {
  A: { label: '1 本 × 100 万字', books: 1, chapters: 200, characters: 1_000_000 },
  B: { label: '1 本 × 570 万字', books: 1, chapters: 1_650, characters: 5_700_000 },
  C: { label: '20 本 × 20 万字', books: 20, chapters: 60, characters: 200_000 },
  D: { label: '50 本 × 20 万字', books: 50, chapters: 60, characters: 200_000 },
  E: { label: '1 本 × 1,000 万字', books: 1, chapters: 2_900, characters: 10_000_000, release: true },
  F: { label: '重度用户：1 本 × 100 万字 + 历史版本、人物、修订、知识库、审校记录', books: 1, chapters: 500, characters: 1_000_000, heavy: true },
  G: { label: '多书压力：200 本 × 5 万字', books: 200, chapters: 20, characters: 50_000, stress: true },
  H: { label: '多书压力：500 本 × 5 万字', books: 500, chapters: 20, characters: 50_000, stress: true },
}
const HEAVY = { versionsPerChapter: 5, characters: 300, revisions: 1_000, knowledgeBases: 2, entriesPerBase: 150, findingsPerReview: 4 }

const pad = (value, width = 3) => String(value).padStart(width, '0')

/** 重度用户：每章 5 个历史版本、300 个人物、1,000 条正文修订、2 个知识库各 150 条、每章一份审校记录。 */
function addHeavyData(backup) {
  const novel = backup.novels[0]
  const workspace = backup.reconstructionWorkspaces.find(row => row.novelId === novel.id)
  const at = isoDate()
  for (const chapter of novel.chapters) {
    chapter.versions = Array.from({ length: HEAVY.versionsPerChapter }, (_, version) => ({
      id: `${chapter.id}-v${version + 1}`, label: '自动保存', savedAt: at,
      snapshot: JSON.stringify({ title: chapter.title, content: chapter.content.slice(version) + MUTATIONS[version], summary: chapter.summary, status: 'writing' }),
    }))
  }
  novel.characters = Array.from({ length: HEAVY.characters }, (_, index) => ({
    id: `benchmark-character-${pad(index + 1)}`, name: `人物${index + 1}`, aliases: [`阿${index + 1}`], identity: '合成人物',
    personality: '谨慎、好奇', powerLevel: '普通', faction: `势力${index % 12}`, status: '活跃', firstAppearChapter: index % novel.chapters.length,
    description: repeatedChinese(300),
    relationships: Array.from({ length: 4 }, (_, offset) => {
      const target = (index + offset + 1) % HEAVY.characters
      return { dimension: 'trust', targetId: `benchmark-character-${pad(target + 1)}`, targetName: `人物${target + 1}`, relation: '旧识' }
    }),
    events: Array.from({ length: 5 }, (_, event) => `第${event + 1}件合成事件`), avatarColor: '#7a6a58',
  }))
  backup.chapterRevisions = Array.from({ length: HEAVY.revisions }, (_, index) => {
    const chapter = novel.chapters[index % novel.chapters.length]
    return { id: `benchmark-revision-${pad(index + 1, 4)}`, novelId: novel.id, chapterId: chapter.id,
      baseContent: chapter.content, proposedContent: chapter.content.slice(0, -10) + '这是合成的修订稿。', diff: '',
      source: 'ai', reason: '合成修订', status: index % 3 ? 'rejected' : 'accepted', createdAt: at, updatedAt: at }
  })
  backup.knowledgeBases = Array.from({ length: HEAVY.knowledgeBases }, (_, base) => ({
    id: `benchmark-kb-${base + 1}`, name: `合成知识库${base + 1}`, description: '合成数据', createdAt: at,
    entries: Array.from({ length: HEAVY.entriesPerBase }, (_, entry) => ({
      id: `benchmark-kb-${base + 1}-entry-${pad(entry + 1)}`, category: '世界观', title: `条目${entry + 1}`,
      content: repeatedChinese(1_500), summary: '合成摘要', tags: ['合成'], createdAt: at, updatedAt: at,
    })),
  }))
  novel.knowledgeBaseIds = backup.knowledgeBases.map(base => base.id)
  workspace.chapterReviews = novel.chapters.map((chapter, index) => ({
    id: `${chapter.id}-review`, chapterId: chapter.id, sourceVersionId: `content:${chapter.id}:1`, startedAt: at, completedAt: at,
    deterministicChecksPassed: true, semanticChecksPassed: false, candidateChanges: [], status: 'needs_revision',
    findings: Array.from({ length: HEAVY.findingsPerReview }, (_, finding) => ({
      id: `${chapter.id}-finding-${finding + 1}`, type: 'continuity', severity: 'warning', title: '合成审校意见',
      explanation: repeatedChinese(200), chapterId: chapter.id, quotedText: chapter.content.slice(100, 140), suggestedFix: '合成建议',
      evidence: [{ id: `${chapter.id}-evidence-${finding + 1}`, sourceType: 'chapter', sourceId: novel.chapters[Math.max(0, index - 1)].id, quote: '星河照过旧城' }],
      blocksFinalization: false, status: 'open',
    })),
  }))
}

function makeDatasetBackup(spec) {
  const novels = Array.from({ length: spec.books }, (_, index) => spec.books === 1 ? makeNovel(spec.chapters, spec.characters)
    : makeNovel(spec.chapters, spec.characters, { id: `benchmark-project-${pad(index + 1)}`, title: `合成基准作品 ${index + 1}`, chapterPrefix: `benchmark-${pad(index + 1)}-chapter`, volumeId: `benchmark-${pad(index + 1)}-volume-001` }))
  const backup = {
    format: 'ai-novel-writer-backup', version: 3, exportedAt: isoDate(), novels, knowledgeBases: [], chapterRevisions: [], inspirationSessions: [],
    reconstructionWorkspaces: novels.map(novel => ({ novelId: novel.id, candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] })),
  }
  if (spec.heavy) addHeavyData(backup)
  return backup
}

function summary(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
  return { median: Number(median.toFixed(1)), min: Number(sorted[0].toFixed(1)), max: Number(sorted.at(-1).toFixed(1)), runs: values.length }
}

const MB = bytes => Number((bytes / 1024 / 1024).toFixed(1))

function memory() {
  if (global.gc) { global.gc(); global.gc() }
  const usage = process.memoryUsage()
  // external 已经包含 arrayBuffers（Node 文档），再加一遍会把 Buffer 占的内存算两次（2026-12-15 前的记录就是这样）。
  return { rss: usage.rss, heapUsed: usage.heapUsed, external: usage.external }
}

/**
 * 数内核同时打开着的文件（它读文件都走 fs.promises.open）。从发出打开请求算到关掉，
 * 排队等线程池的也算：这些请求各占一份缓冲和句柄。
 */
function trackOpenFiles() {
  const original = fsp.open
  let open = 0, peak = 0
  fsp.open = async function trackedOpen(...args) {
    open += 1
    peak = Math.max(peak, open)
    let handle
    try { handle = await original.apply(this, args) } catch (cause) { open -= 1; throw cause }
    const close = handle.close.bind(handle)
    handle.close = async () => { try { return await close() } finally { open -= 1 } }
    return handle
  }
  return { peak: () => peak, stop() { fsp.open = original } }
}

/** 跑一组：整库首次提交 → 关掉内核重开读取（重复）→ 改一章走增量提交（重复）。读写都经过主进程的请求处理器，和软件里一样先做校验。 */
async function runDataset(key, repeats, readConcurrency) {
  const spec = DATASETS[key]
  if (!spec) throw new Error(`没有 ${key} 组`)
  let backup = makeDatasetBackup(spec)
  validateBackup(backup)
  const books = backup.novels.length
  const chapterTotal = backup.novels.reduce((sum, novel) => sum + novel.chapters.length, 0)
  const characterTotal = backup.novels.reduce((sum, novel) => sum + novel.chapters.reduce((count, chapter) => count + chapter.content.length, 0), 0)
  const jsonBytes = Buffer.byteLength(JSON.stringify(backup), 'utf8')

  const tempDirectory = await fsp.mkdtemp(path.join(os.tmpdir(), 'mojian-project-kernel-benchmark-'))
  const authorize = () => {}
  const kernelOptions = readConcurrency ? { readConcurrency } : undefined
  const call = async (handler, request) => {
    const response = await handler(null, request)
    if (!response.ok) throw new Error(`${request.method} 失败：${response.error.message}`)
    return response.value
  }
  try {
    const writer = createProjectKernelHandler({ root: tempDirectory, authorize, kernelOptions })
    const commitStart = performance.now()
    await call(writer, { method: 'commit', baseRevision: null, backup, sync: { state: null, conflicts: [] } })
    const initialCommitMs = elapsed(commitStart)
    const disk = await directoryStats(tempDirectory)
    backup = null

    // 重开读取：每次新建内核（相当于重启软件），读回整个作品库。文件刚写过，属于热缓存读取。
    const beforeRead = memory()
    const readTimes = []
    let handler, library
    const openFiles = trackOpenFiles()
    for (let run = 0; run < repeats; run += 1) {
      library = null
      handler = createProjectKernelHandler({ root: tempDirectory, authorize, kernelOptions })
      const start = performance.now()
      library = await call(handler, { method: 'read' })
      readTimes.push(elapsed(start))
    }
    openFiles.stop()
    const afterRead = memory()
    if (library.backup.novels.length !== books || library.backup.novels.reduce((sum, novel) => sum + novel.chapters.length, 0) !== chapterTotal) {
      throw new Error('重开读取后的章节数不对')
    }
    // 读回的作品库要整份发给界面进程；用结构化克隆估一下这次传送的序列化开销。
    const readCloneStart = performance.now()
    structuredClone(library)
    const readCloneMs = elapsed(readCloneStart)

    // 增量提交：和写作台存一章一样，只发改动的那本书（整本）、它的工作区和修订。
    const deltaTimes = [], cloneTimes = []
    let revision = library.revision
    const novel = library.backup.novels[0]
    const workspace = library.backup.reconstructionWorkspaces.find(row => row.novelId === novel.id)
    const revisions = library.backup.chapterRevisions.filter(row => row.novelId === novel.id)
    for (let run = 0; run < repeats; run += 1) {
      const chapter = novel.chapters[Math.floor(novel.chapters.length * (run + 1) / (repeats + 1))]
      chapter.content = chapter.content.slice(0, -3) + MUTATIONS[run % MUTATIONS.length]
      chapter.updatedAt = new Date(Date.parse(isoDate()) + (run + 1) * 1000).toISOString()
      const request = { method: 'commitDelta', baseRevision: revision, exportedAt: chapter.updatedAt,
        projects: [{ id: novel.id, novel, workspace, revisions }], deletedProjectIds: [], revisionOrder: library.backup.chapterRevisions.map(row => row.id) }
      const cloneStart = performance.now()
      structuredClone(request)
      cloneTimes.push(elapsed(cloneStart))
      const start = performance.now()
      revision = (await call(handler, request)).revision
      deltaTimes.push(elapsed(start))
    }
    // 恢复草稿：写作台打字时每隔几百毫秒存一次当前章的草稿，走 commitWorkspace，只有这本书工作区里的 editorDrafts 变。
    const draftTimes = []
    const draftChapter = novel.chapters[0], openedBaseline = JSON.stringify(draftChapter), draftCreatedAt = isoDate()
    for (let run = 0; run < repeats; run += 1) {
      const updatedAt = new Date(Date.parse(draftCreatedAt) + (run + 1) * 1000).toISOString()
      const draft = { id: 'benchmark-editor-draft', novelId: novel.id, kind: 'chapter-form', scope: `${novel.id}:${draftChapter.id}`, targetId: draftChapter.id,
        openedBaseline, status: 'active', revision: run + 1, lastOperationId: `benchmark-operation-${run + 1}`, createdAt: draftCreatedAt, updatedAt,
        payload: { chapterId: draftChapter.id, title: draftChapter.title, content: draftChapter.content + MUTATIONS[run % MUTATIONS.length], sourceContent: draftChapter.content } }
      const start = performance.now()
      revision = (await call(handler, { method: 'commitWorkspace', baseRevision: revision, exportedAt: updatedAt, workspace: { ...workspace, editorDrafts: [draft] } })).revision
      draftTimes.push(elapsed(start))
    }
    const reread = await call(createProjectKernelHandler({ root: tempDirectory, authorize, kernelOptions }), { method: 'read' })
    if (reread.revision !== revision || reread.backup.novels[0].chapters.some((chapter, index) => chapter.content !== novel.chapters[index].content)) {
      throw new Error('增量提交后重开读到的正文不一致')
    }
    if (reread.backup.reconstructionWorkspaces.find(row => row.novelId === novel.id)?.editorDrafts?.[0]?.revision !== repeats) throw new Error('恢复草稿重开后不一致')

    return {
      dataset: key, label: spec.label, readConcurrency: readConcurrency || null, books, chapters: chapterTotal, characters: characterTotal, jsonMB: MB(jsonBytes),
      initialCommitMs, reopenReadMs: summary(readTimes), openFilesPeak: openFiles.peak(), readCloneMs, deltaCommitMs: summary(deltaTimes), deltaCloneMs: summary(cloneTimes), draftCommitMs: summary(draftTimes),
      memoryMB: { heldByLibrary: MB(afterRead.heapUsed + afterRead.external - beforeRead.heapUsed - beforeRead.external),
        heapAfterRead: MB(afterRead.heapUsed), rssAfterRead: MB(afterRead.rss), peakRss: MB(process.resourceUsage().maxRSS * 1024) },
      disk: { MB: MB(disk.bytes), files: disk.files },
    }
  } finally {
    await removeOwnedTemporaryDirectory(tempDirectory, tempDirectory)
  }
}

function machineInfo() {
  let commit = null
  try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).trim() } catch { /* 不是 git 目录也能跑 */ }
  return { node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model?.trim() || null,
    cpus: os.cpus().length, memoryGB: Number((os.totalmem() / 1024 ** 3).toFixed(1)), commit }
}

// 表格里比较的指标：取中位数。
const METRICS = [
  ['重开读取', row => row.reopenReadMs.median, 'ms'],
  ['读取后传界面', row => row.readCloneMs, 'ms'],
  ['增量保存', row => row.deltaCommitMs.median, 'ms'],
  ['恢复草稿保存', row => row.draftCommitMs?.median, 'ms'],
  ['保存请求传送', row => row.deltaCloneMs.median, 'ms'],
  ['首次整库保存', row => row.initialCommitMs, 'ms'],
  ['作品库占内存', row => row.memoryMB.heldByLibrary, 'MB'],
  ['进程内存峰值', row => row.memoryMB.peakRss, 'MB'],
]
const SLOWER = 0.2

function printReport(report, previous) {
  const before = new Map((previous?.results || []).map(row => [row.dataset, row]))
  const lines = [`内核基准 · ${report.machine} · ${report.environment.cpu || '未知 CPU'} · Node ${report.environment.node} · 提交 ${report.environment.commit || '未知'}`]
  if (previous) lines.push(`对比：${previous.createdAt.slice(0, 10)} 提交 ${previous.environment?.commit || '未知'} 的记录（变慢超过 ${SLOWER * 100}% 标 ⚠，先复测再排查）`)
  let warnings = 0
  for (const row of report.results) {
    lines.push('', `${row.dataset} 组 · ${row.label} · ${row.chapters.toLocaleString()} 章 · ${row.characters.toLocaleString()} 字 · 数据 ${row.jsonMB} MB · 磁盘 ${row.disk.MB} MB / ${row.disk.files.toLocaleString()} 个文件`
      + (row.openFilesPeak ? ` · 重开时同时打开文件峰值 ${row.openFilesPeak.toLocaleString()} 个` : ''))
    const old = before.get(row.dataset)
    for (const [name, pick, unit] of METRICS) {
      if (pick(row) === undefined) continue
      const value = Number(pick(row).toFixed(1))
      let change = ''
      // 旧记录可能还没有这一项（例如恢复草稿保存是后来加的）
      if (old && pick(old) !== undefined) {
        const was = Number(pick(old).toFixed(1))
        const ratio = was > 0 ? (value - was) / was : 0
        change = `（上次 ${was} ${unit}，${ratio >= 0 ? '+' : ''}${(ratio * 100).toFixed(0)}%${ratio > SLOWER ? ' ⚠' : ''}）`
        if (ratio > SLOWER) warnings += 1
      }
      lines.push(`  ${name.padEnd(8, '　')} ${String(value).padStart(9)} ${unit}${change}`)
    }
  }
  if (previous && warnings) lines.push('', `有 ${warnings} 项比上次慢 ${SLOWER * 100}% 以上。机器忙的时候会这样，先复测；复测还慢再查。`)
  process.stdout.write(lines.join('\n') + '\n')
}

async function runSuite() {
  const repeats = argument('repeats', REPEATS)
  const readConcurrency = argument('read-concurrency', 0) || undefined
  const selected = text('datasets')
  const keys = selected ? selected.split(',').map(key => key.trim().toUpperCase())
    : Object.keys(DATASETS).filter(key => !DATASETS[key].stress && (flag('release') || !DATASETS[key].release))
  for (const key of keys) if (!DATASETS[key]) throw new Error(`没有 ${key} 组，可选 ${Object.keys(DATASETS).join('、')}`)
  const machine = text('machine') || `${process.platform}-${process.arch}`
  if (!/^[\w.-]+$/.test(machine)) throw new Error('--machine 只能用字母、数字、点、横线和下划线')
  const results = []
  for (const key of keys) {
    process.stderr.write(`正在跑 ${key} 组（${DATASETS[key].label}）…\n`)
    const extra = readConcurrency ? ['--read-concurrency', String(readConcurrency)] : []
    const child = spawnSync(process.execPath, ['--expose-gc', __filename, '--dataset', key, '--repeats', String(repeats), ...extra],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    if (child.status !== 0) throw new Error(`${key} 组失败：\n${child.stderr || child.error}`)
    results.push(JSON.parse(child.stdout.trim().split('\n').at(-1)))
  }
  const report = { benchmark: 'project-kernel-suite', format: 1, machine, createdAt: new Date().toISOString(), environment: machineInfo(), repeats, results }
  const file = path.join(__dirname, '..', 'docs', 'performance', `kernel-${machine}.json`)
  let previous = null
  try { previous = JSON.parse(await fsp.readFile(file, 'utf8')) } catch (cause) { if (cause.code !== 'ENOENT') throw cause }
  printReport(report, previous)
  if (flag('save')) {
    // 只覆盖跑了的组，没跑的组保留上次的数字，表格才能一直对比完整。
    const kept = (previous?.results || []).filter(row => !keys.includes(row.dataset))
    const order = Object.keys(DATASETS)
    report.results = [...kept, ...results].sort((a, b) => order.indexOf(a.dataset) - order.indexOf(b.dataset))
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, JSON.stringify(report, null, 2) + '\n')
    process.stdout.write(`\n已保存到 ${path.relative(path.join(__dirname, '..'), file)}\n`)
  }
}

async function main() {
  const chapterCount = argument('chapters', DEFAULT_CHAPTERS)
  const totalCharacters = argument('characters', DEFAULT_CHARACTERS)
  if (chapterCount > totalCharacters) throw new Error('--chapters 不能大于 --characters')

  const backup = makeBackup(chapterCount, totalCharacters)
  validateBackup(backup)

  const tempDirectory = await fsp.mkdtemp(path.join(os.tmpdir(), 'mojian-project-kernel-benchmark-'))
  let ownedDirectory = tempDirectory
  try {
    const records = []
    let baseRevision = null
    let currentBackup = backup
    let previousStats = await directoryStats(tempDirectory)

    for (let iteration = 0; iteration <= REPEATS; iteration += 1) {
      if (iteration > 0) {
        const chapterIndex = (iteration - 1) % chapterCount
        const mutationIndex = Math.floor((iteration - 1) / chapterCount)
        const chapter = currentBackup.novels[0].chapters[chapterIndex]
        chapter.content = chapter.content.slice(0, -3) + MUTATIONS[mutationIndex]
        chapter.updatedAt = isoDate()
        currentBackup.novels[0].updatedAt = isoDate()
        validateBackup(currentBackup)
      }

      const kernel = await createProjectKernel({ root: tempDirectory, validateBackup })
      const commitStart = performance.now()
      const committed = await kernel.commit({ baseRevision, backup: currentBackup })
      const commitMs = elapsed(commitStart)
      baseRevision = committed.revision
      const stats = await directoryStats(tempDirectory)

      const restartStart = performance.now()
      const reopened = await createProjectKernel({ root: tempDirectory, validateBackup })
      const restored = await reopened.read()
      const restartReadMs = elapsed(restartStart)
      if (restored.revision !== baseRevision || restored.backup.novels[0].chapters.length !== chapterCount) {
        throw new Error('重启读取后的基准数据校验失败')
      }

      records.push({
        commit: iteration,
        commitMs,
        restartReadMs,
        directoryBytes: stats.bytes,
        directoryFiles: stats.files,
        bytesGrowth: stats.bytes - previousStats.bytes,
        filesGrowth: stats.files - previousStats.files,
        bytesGrowthFromFirstCommit: iteration === 0 ? 0 : stats.bytes - records[0].directoryBytes,
        filesGrowthFromFirstCommit: iteration === 0 ? 0 : stats.files - records[0].directoryFiles,
      })
      previousStats = stats
    }

    const actualCharacters = currentBackup.novels[0].chapters.reduce((sum, chapter) => sum + chapter.content.length, 0)
    process.stdout.write(JSON.stringify({
      benchmark: 'project-kernel-full-snapshot',
      chapters: chapterCount,
      totalCharacters: actualCharacters,
      requestedCharacters: totalCharacters,
      repeats: REPEATS,
      commits: records,
    }) + '\n')
  } finally {
    await removeOwnedTemporaryDirectory(ownedDirectory, tempDirectory)
    ownedDirectory = null
  }
}

// 被其他实测脚本 require 时只导出构造函数，不跑基准（scripts/live/length-review/*.cjs）。
if (require.main === module) {
  const dataset = text('dataset')
  const run = dataset ? () => runDataset(dataset.toUpperCase(), argument('repeats', REPEATS), argument('read-concurrency', 0) || undefined).then(result => process.stdout.write(JSON.stringify(result) + '\n'))
    : flag('suite') ? runSuite : main
  run().catch(error => {
    process.stderr.write(`${error.stack || error}\n`)
    process.exitCode = 1
  })
}
module.exports = { makeBackup, makeDatasetBackup, DATASETS, createProjectKernel, createProjectKernelHandler, validateBackup }
