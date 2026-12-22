// Windows 后台验收：node scripts/live/chapter-order-benchmark.cjs F B F+ B+
// 切章和预热：node scripts/live/chapter-order-benchmark.cjs --switch F B E
// 输入后立即切章：node scripts/live/chapter-order-benchmark.cjs --edit-switch F B E
// 每组新建临时库。删除、恢复和最后重开分别用独立的隐藏 Electron 进程。
// 只从界面操作，不调用 Store。时间是单次 DOM 状态变化，不是前台真实鼠标到屏幕的延迟。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { fileURLToPath } = require('node:url')
const { isDeepStrictEqual } = require('node:util')

const ROOT = path.resolve(__dirname, '../..')
const SCRATCH = path.join(ROOT, '.local-recovery')
const GROUPS = ['F', 'B', 'F+', 'B+']
const PHASES = ['delete', 'restore', 'reopen']
const SWITCH_GROUPS = ['A', 'F', 'B', 'E', 'F+', 'B+']
const SWITCH_PHASES = ['switch', 'edit-switch']
const EDIT = '秋雨落在旧城屋檐少年推开木窗望见小船从远处归来'

// 不改固定的 F / B。加号组每章都有事件、节点和细纲，并且有跨越删除位置的延后揭露。
function makeLibrary(group) {
  const { makeDatasetBackup, DATASETS } = require('../benchmark-project-kernel.cjs')
  const backup = makeDatasetBackup(DATASETS[group[0]])
  if (!group.endsWith('+')) return backup
  const { createStoryMemoryBinding } = require('../../app-main/kernel-validation/storyMemory.js')
  const novel = backup.novels[0]
  const count = novel.chapters.length
  const now = novel.createdAt
  const times = { createdAt: now, updatedAt: now }
  const arcId = i => 'arc-' + Math.floor(i / 10)
  const eventId = i => 'event-' + i
  const cast = i => novel.characters.length ? [novel.characters[i % novel.characters.length].id] : []
  novel.eventLog = novel.chapters.map((_, i) => ({
    id: eventId(i), chapterIndex: i, title: '旧城的线索' + i, description: '纸上的暗记指向下一站。', source: 'user',
    characters: cast(i), type: '伏笔', status: 'planted', relatedArcIds: [arcId(i)],
    targetChapter: Math.min(i + 5, count - 1), timestamp: now,
  }))
  novel.storyArcs = Array.from({ length: count / 10 }, (_, j) => ({
    id: arcId(j * 10), title: '远航' + j, description: '在旧城寻找失踪的船员。', type: 'sub', importance: 2,
    status: 'active', reactivateAt: '', characterIds: cast(j * 10), ...times,
    nodes: Array.from({ length: 10 }, (_, k) => {
      const i = j * 10 + k
      return { id: 'node-' + i, title: '到港' + i, description: '与接头人会面。', targetChapter: i,
        status: 'pending', consequenceEventIds: [eventId(i)], ...times }
    }),
  }))
  novel.chapterPlans = novel.chapters.map((_, i) => ({
    id: 'plan-' + i, title: '追踪' + i, targetChapterStart: i, targetChapterEnd: i, objective: '查清暗号',
    horizon: 'near', source: 'user', status: 'planned', summary: '纸船的去向', beats: ['追踪', '验证'],
    relatedArcIds: [arcId(i)], relatedEventIds: [eventId(i)], ...times,
    outline: { plot: '发现纸船，追到码头。', keyEvents: ['验证暗号'], endingState: '抵达码头', castCharacterIds: cast(i),
      mustHappen: [], withheldReveals: [{ content: '船员的身份', untilChapterNumber: Math.min(i + 10, count) }] },
  }))
  backup.reconstructionWorkspaces[0].storyMemories = Array.from({ length: 10 }, (_, i) => {
    const scope = { kind: 'scene', chapterId: novel.chapters[i * count / 10].id, startOffset: 0, endOffset: 100 }
    const summary = '第' + i + '次出海，找到了线索。'
    return { id: 'memory-' + i, novelId: novel.id, title: '回顾' + i, scope, summary,
      source: createStoryMemoryBinding(novel, scope, summary, 'author', now), history: [] }
  })
  return backup
}

async function disk(profile, request) {
  const { createProjectKernelHandler } = require('../benchmark-project-kernel.cjs')
  // 每次都打开全新的内核，不复用写入时的缓存。
  const handle = createProjectKernelHandler({ root: path.join(profile, 'projects-v3'), authorize: () => {} })
  const reply = await handle(null, request)
  if (!reply.ok) throw new Error(reply.error.message)
  return reply.value.backup
}

function checkDisk(original, current, phase) {
  const { validateBackup } = require('../benchmark-project-kernel.cjs')
  validateBackup(current)
  const before = original.novels[0], after = current.novels[0]
  const workspace = current.reconstructionWorkspaces[0]
  const deleted = phase === 'delete'
  const mid = before.chapters.length / 2
  const target = before.chapters[mid]
  const expected = before.chapters.filter(row => !deleted || row.id !== target.id)
  if (phase === 'edit-switch') {
    const drafts = workspace.editorDrafts.filter(row => row.kind === 'chapter-form' && row.targetId === target.id)
    assert.equal(drafts.length, 1)
    assert.ok(drafts[0].status === 'discarded' && drafts[0].payload === null && drafts[0].revision >= 2,
      '提交正文后应保留已清理的草稿标记')
    const version = after.chapters[mid].versions.at(-1)
    assert.ok(version.id && version.savedAt && version.label === '编辑前版本')
    assert.deepEqual(JSON.parse(version.snapshot), {
      title: target.title, content: target.content, summary: target.summary, status: target.status,
    })
    expected[mid] = { ...target, content: target.content + EDIT, wordCount: target.wordCount + EDIT.length,
      versions: [...(target.versions || []), version] }
  }
  assert.equal(after.chapters.length, expected.length)
  assert.equal(after.archivedChapters?.length || 0, Number(deleted))
  function chapter(actual, source) {
    assert.equal(actual.id, source.id)
    assert.ok(actual.content === source.content && actual.title === source.title, '正文或标题不符 ' + source.id)
    assert.ok(isDeepStrictEqual(actual.versions, source.versions), '版本不符 ' + source.id)
  }
  after.chapters.forEach((row, i) => {
    chapter(row, expected[i])
    assert.equal(row.chapterIndex, i)
  })
  if (deleted) chapter(after.archivedChapters[0], target)
  assert.equal(after.currentWordCount, expected.reduce((n, row) => n + row.wordCount, 0))
  const sort = rows => [...(rows || [])].sort((a, b) => a.id.localeCompare(b.id))
  for (const field of ['chapterReviews', 'storyMemories']) {
    assert.ok(isDeepStrictEqual(sort(workspace[field]), sort(original.reconstructionWorkspaces[0][field])), field + ' 不符')
  }
  for (const field of ['knowledgeBases', 'chapterRevisions']) {
    assert.ok(isDeepStrictEqual(sort(current[field]), sort(original[field])), field + ' 不符')
  }
  if (SWITCH_PHASES.includes(phase)) return
  const affected = workspace.impactReports.at(-1).reviewChapterIds
  const suffix = before.chapters.slice(mid + Number(deleted)).map(row => row.id)
  assert.deepEqual(affected.slice(-suffix.length), suffix)
  const prefix = affected.slice(0, -suffix.length)
  // 加号组的延后揭露从前八章开始受影响，按原逐章重算结果核对具体 ID 和顺序。
  assert.deepEqual(prefix, before.eventLog.length ? before.chapters.slice(mid - 8, mid).map(row => row.id) : [])
  if (before.eventLog.length) {
    assert.equal(after.chapterPlans[mid].status, deleted ? 'archived' : 'planned')
    assert.equal(after.chapterPlans[mid + 1].targetChapterStart, mid + 1 - Number(deleted))
    assert.equal(after.eventLog[mid + 1].chapterIndex, mid + 1 - Number(deleted))
    assert.equal(after.storyArcs[Math.floor(mid / 10)].nodes[mid % 10 + 1].targetChapter, mid + 1 - Number(deleted))
  }
  console.log(phase, '磁盘重开：章节', expected.length, '重审', affected.length, '其中前文', prefix.length)
  // 无人为改动的往返，连恰好命中被删章的数字引用也必须原样恢复。
  for (const field of ['characters', 'eventLog', 'storyArcs', 'chapterPlans']) {
    assert.deepEqual(after[field].map(row => row.id), before[field].map(row => row.id))
    if (!deleted) assert.deepEqual(after[field], before[field], field + ' 恢复后不符')
  }
}

// 整个函数在渲染进程内执行，时间戳不含进程之间转发和脚本轮询的往返。
async function exercise(phase, count, edit) {
  const $ = selector => document.querySelector(selector)
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  async function wait(condition, label, timeout = 30_000) {
    const start = performance.now()
    while (!condition()) {
      await sleep(10)
      if (performance.now() - start > timeout) throw new Error('超时：' + label)
    }
  }
  const marker = i => '章节' + String(i).padStart(3, '0')
  const editor = () => $('.pte-content .ProseMirror')
  const mid = count / 2 + 1
  const book = 'benchmark-project'
  const id = i => 'benchmark-chapter-' + String(i).padStart(3, '0')
  const deleting = phase === 'delete'
  const chapterButton = i => $('.tree-del[title="删除第 ' + i + ' 章"]').closest('.tree-row').querySelector('.tree-item')
  // 不手动滚动目录，否则会掩盖写作台重挂载时错过定位的问题。
  async function visibleChapter(number) {
    await wait(() => {
      const tree = $('.chapter-tree'), active = $('.tree-item.on[aria-current="page"]')
      if (!tree || active?.querySelector('.tree-number')?.textContent !== String(number)
        || !editor()?.textContent.startsWith(marker(number))) return false
      const row = active.getBoundingClientRect(), box = tree.getBoundingClientRect()
      return row.height > 0 && row.top >= box.top - 1 && row.bottom <= box.bottom + 1
    }, '目录定位第 ' + number + ' 章')
  }
  await wait(() => window.electronAPI && $('#app')?.children.length, '启动')
  const reply = await window.electronAPI.projectRequest({ method: 'read' })
  const novels = reply.value?.backup?.novels
  if (novels?.length !== 1 || novels[0].id !== book || novels[0].chapters.length !== count - Number(phase === 'restore')) {
    throw new Error('不是预期的合成作品，终止操作')
  }
  await sleep(600)
  $('.guide [aria-label="关闭"]')?.click()
  if (phase === 'restore') {
    location.hash = '#/chapters/' + book
    await wait(() => $('.archived-chapters summary'), '已删除章节')
    $('.archived-chapters summary').click()
    $('.archived-chapter-links button').click()
    await wait(() => $('.archived-chapters pre')?.textContent.startsWith(marker(mid)), '归档正文')
  } else {
    location.hash = '#/write/' + book + '/' + id(mid)
    await visibleChapter(mid)
    if (phase === 'edit-switch') {
      const stats = window.__uiBenchReview
      window.__uiBenchSave = []
      const el = editor(), content = el.textContent
      let inputs = 0, typed = ''
      el.addEventListener('beforeinput', () => inputs++)
      el.focus()
      const selection = window.getSelection()
      selection.selectAllChildren(el)
      selection.collapseToEnd()
      for (const ch of edit) {
        typed += ch
        console.log('[chapter-order-insert]')
        await wait(() => el.textContent === content + typed, '编辑器输入第 ' + typed.length + ' 字')
        if (typed !== edit) await sleep(105)
      }
      if (inputs !== edit.length) throw new Error('编辑器输入事件数不符')
      const warmChapters = stats.chapters
      const next = chapterButton(mid + 1)
      const t = performance.now()
      next.click()
      await visibleChapter(mid + 1)
      const saveSwitchMs = Math.round(performance.now() - t)
      const timeline = window.__uiBenchSave.map(([name, at]) => [name, Math.round(at - t)])
      delete window.__uiBenchSave
      const stages = ['start', 'draft', 'update', 'save', 'request:commitDelta', 'receipt:commitDelta', 'authored', 'consume', 'consumed', 'done']
      let stage = 0
      for (const [name] of timeline) if (name === stages[stage]) stage++
      if (stage !== stages.length) throw new Error('缺少保存阶段或计时顺序错误：' + stages[stage])
      const duringSave = stats.chapters - warmChapters
      chapterButton(mid).click()
      await visibleChapter(mid)
      if (editor().textContent !== content + typed) throw new Error('切回后正文不完整')
      const previous = stats.chapters
      await wait(() => stats.chapters > previous || previous === count, '保存并切回后预热恢复')
      return { inputs, warmChapters, duringSave, saveSwitchMs, resumedAt: stats.chapters, timeline }
    }
    if (phase === 'switch') {
      // 窗口保持隐藏。用输入事件模拟静默期，不改正文，也不把它算作打字延迟。
      const stats = window.__uiBenchReview
      if (!stats) throw new Error('缺少预热计数')
      const hold = () => {
        const input = () => window.dispatchEvent(new Event('beforeinput'))
        input()
        return setInterval(input, 100)
      }
      const initial = hold()
      await sleep(2400)
      clearInterval(initial)
      const duringInput = { ...stats }
      await wait(() => stats.chapters > duringInput.chapters, '停止输入后启动预热')
      async function measure(offset) {
        const samples = []
        const start = { ...stats }
        for (let i = 0; i < 20; i++) {
          const number = i % 2 ? mid + offset + i : count - offset - i
          const item = chapterButton(number)
          const t = performance.now()
          item.click()
          await visibleChapter(number)
          // 隐藏窗口的 rAF 可能被限到每秒一次，这里只计正文就绪且目录定位成功。
          samples.push(Math.round(performance.now() - t))
          await sleep(70)
        }
        const ordered = [...samples].sort((a, b) => a - b)
        const delta = Object.fromEntries(Object.entries(stats).map(([key, value]) => [key, Math.round(value - start[key])]))
        return { p50: ordered[9], p95: ordered[18], ...delta, samples }
      }
      const normal = await measure(1)
      const forced = hold()
      const quiet = await measure(count === 200 ? 25 : 31)
      clearInterval(forced)
      const previous = stats.chapters
      await wait(() => stats.chapters > previous || stats.chapters === count, '切章结束后恢复预热')
      return { duringInput, normal, quiet, resumedAt: stats.chapters }
    }
    if (phase === 'reopen') {
      const other = count - 60
      chapterButton(other).click()
      await visibleChapter(other)
      return { reopened: marker(mid), switched: marker(other) }
    }
  }
  const action = deleting ? '删除' : '恢复'
  const button = deleting ? $('.tree-del[title="删除第 ' + mid + ' 章"]') : $('.archived-head button')
  if (!deleting) button.scrollIntoView({ block: 'center' })
  await sleep(2200)
  if (button.disabled || !button.isConnected || $('.m-overlay')) throw new Error('操作按钮不可用：' + action)
  const positive = () => $('.v3-dialog .m-modal-f .pri')

  // 后台 rAF 可能延迟，DOM 就绪和下一个 rAF 后的任务分别记录。20 ms 心跳只作响应性抽样。
  async function timed(target, ready, label) {
    let last = performance.now(), gap = 0, ticks = 0
    function beat() {
      const now = performance.now()
      gap = Math.max(gap, now - last)
      last = now
      ticks++
    }
    const timer = setInterval(beat, 20)
    try {
      const start = performance.now()
      target.click()
      await wait(ready, label, 1_100_000)
      const dom = performance.now() - start
      await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))
      beat()
      const result = { domMs: Math.round(dom), frameMs: Math.round(last - start), maxGapMs: Math.round(gap), ticks: ticks - 1 }
      console.log('[chapter-order] ' + label + ' ' + JSON.stringify(result))
      return result
    } finally { clearInterval(timer) }
  }
  const preview = await timed(button, positive, action + '预览')
  if ($('.v3-dialog h3').textContent !== action + '章节' || positive().textContent !== action) {
    throw new Error('不是预期的确认框：' + action)
  }
  await sleep(300)
  const commit = await timed(positive(), () => !$('.v3-dialog') && (deleting
    ? location.hash.endsWith(id(mid + 1)) && editor()?.isContentEditable && editor()?.textContent.startsWith(marker(mid + 1)) && $('.tree-del:enabled')
    : !$('.archived-chapters') && location.hash === '#/chapters/' + book), action + '确认')
  return { preview, commit }
}

// 只有新建临时目录里的脚本副本才可作为 Electron 入口，拒绝安装版和其他数据目录。
function desktop() {
  const { app } = require('electron')
  const { BENCH_GROUP: group, BENCH_PHASE: phase } = process.env
  assert(SWITCH_PHASES.includes(phase) ? SWITCH_GROUPS.includes(group) : GROUPS.includes(group) && PHASES.includes(phase))
  assert.equal(path.dirname(__dirname), SCRATCH)
  assert.match(path.basename(__dirname), /^chapter-bg-[a-zA-Z0-9]{6}$/)
  assert.equal(app.isPackaged, false)
  const profile = path.join(__dirname, group)
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  const { DATASETS } = require('../../scripts/benchmark-project-kernel.cjs')
  const count = DATASETS[group[0]].chapters
  const timer = setInterval(() => console.log(new Date().toISOString(), group, phase, '仍在运行'), 30_000)
  app.once('browser-window-created', (_, win) => {
    const wc = win.webContents
    let shows = 0, focuses = 0
    win.on('show', () => shows++)
    win.on('focus', () => focuses++)
    wc.setBackgroundThrottling(false)
    let inserted = 0
    wc.on('console-message', e => {
      if (e.message.startsWith('[chapter-order]')) console.log(group, e.message)
      if (phase === 'edit-switch' && e.message === '[chapter-order-insert]' && inserted < EDIT.length) {
        void wc.insertText(EDIT[inserted++])
      }
    })
    wc.on('render-process-gone', (_, details) => { console.error(details); app.exit(1) })
    wc.once('did-finish-load', async () => {
      try {
        assert.equal(app.getPath('userData'), profile)
        assert.equal(fileURLToPath(wc.getURL()), path.join(__dirname, 'dist', 'index.html'))
        const result = await wc.executeJavaScript('(' + exercise.toString() + ')(...' + JSON.stringify([phase, count, EDIT]) + ')')
        assert(!win.isVisible() && !win.isFocused() && !shows && !focuses, '窗口显示或获得了焦点')
        const record = { group, phase, electron: process.versions.electron, shows, focuses, ...result }
        fs.writeFileSync(path.join(__dirname, group + '-' + phase + '.json'), JSON.stringify(record), { flag: 'wx' })
        clearInterval(timer)
        app.exit(0)
      } catch (error) { console.error(error); app.exit(1) }
    })
  })
  require('./app-main/main.js')
}

async function run() {
  const switching = SWITCH_PHASES.find(phase => process.argv[2] === '--' + phase)
  const allowed = switching ? SWITCH_GROUPS : GROUPS
  const args = process.argv.slice(switching ? 3 : 2)
  const groups = args.length ? args : ['F', 'B']
  assert(groups.every(key => allowed.includes(key)) && new Set(groups).size === groups.length, '请指定不重复的 ' + allowed.join(' '))
  fs.mkdirSync(SCRATCH, { recursive: true })
  assert(!fs.lstatSync(SCRATCH).isSymbolicLink())
  const dir = fs.mkdtempSync(path.join(SCRATCH, 'chapter-bg-'))
  const options = { cwd: ROOT, stdio: 'inherit', windowsHide: true }
  try {
    execFileSync(process.execPath, ['scripts/prepare-project-kernel.cjs'], options)
    const build = ['scripts/live/ui-benchmark-build.mjs', path.join(dir, 'dist')]
    if (switching) build.push('--switch')
    if (switching === 'edit-switch') build.push('--edit-switch')
    execFileSync(process.execPath, build, options)
    // 仅在副本中改可见性和入口：走本地 dist 文件及相应 IPC 来源校验，不开开发服务器或调试端口。
    fs.cpSync(path.join(ROOT, 'app-main'), path.join(dir, 'app-main'), { recursive: true })
    const main = path.join(dir, 'app-main/main.js')
    const source = fs.readFileSync(main, 'utf8')
    assert(source.includes('show: !isSmokeTest,') && source.includes('const isDev = !app.isPackaged'), '需复核窗口启动方式')
    fs.writeFileSync(main, source.replace('show: !isSmokeTest,', 'show: false,').replace('const isDev = !app.isPackaged', 'const isDev = false'))
    const entry = path.join(dir, 'entry.cjs')
    fs.copyFileSync(__filename, entry)
    for (const group of groups) {
      const profile = path.join(dir, group)
      fs.mkdirSync(profile)
      const backup = makeLibrary(group)
      await disk(profile, { method: 'commit', baseRevision: null, backup, sync: { state: null, conflicts: [] } })
      for (const phase of switching ? [switching] : PHASES) {
        const env = { ...process.env, BENCH_GROUP: group, BENCH_PHASE: phase }
        delete env.ELECTRON_RUN_AS_NODE
        delete env.AI_NOVEL_WRITER_SMOKE_TEST
        console.log(group, phase, '启动隐藏窗口')
        execFileSync(require('electron'), [entry, '--user-data-dir=' + profile, '--disable-background-timer-throttling',
          '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'], { ...options, env, timeout: 1_200_000 })
        const record = JSON.parse(fs.readFileSync(path.join(dir, group + '-' + phase + '.json'), 'utf8'))
        console.log(JSON.stringify(record))
        checkDisk(backup, await disk(profile, { method: 'read' }), phase)
      }
    }
  } finally {
    assert.equal(path.dirname(dir), SCRATCH)
    assert.match(path.basename(dir), /^chapter-bg-[a-zA-Z0-9]{6}$/)
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

if (process.versions.electron) {
  try { desktop() } catch (error) { console.error(error); require('electron').app.exit(1) }
} else if (require.main === module) {
  run().catch(error => { console.error(error); process.exitCode = 1 })
}
module.exports = { makeLibrary }
