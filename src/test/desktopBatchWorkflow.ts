// Development-only Electron smoke fixture for the 2026-11-30 batch (import-to-continue,
// autosave while typing, style learning, style checks, SKILL.md import, export cleanup).
// It drives the real UI like an author would. All manuscripts and model replies are synthetic.
import { nextTick } from 'vue'
import router from '@/router'
import { useNovelStore } from '@/stores/novel'
import { useConfigStore } from '@/stores/config'
import { useManuscriptImportStore } from '@/stores/manuscriptImport'
import { useStyleLearningStore } from '@/stores/styleLearning'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { readProjectLibrary } from '@/services/projectKernelClient'
import { runDesktopAutoWorkflow } from './desktopAutoWorkflow'

export type DesktopBatchPhase = 'write' | 'reopen' | 'verify-stale'

const bookTitle = '批次验收·旧港来信（合成作品）'
const endpoint = 'http://127.0.0.1:1/batch-desktop-fixture'
const ZW = '​'
const truncatedMarker = '【合成截断章】'

const assert: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw new Error('Batch desktop: ' + message)
}

async function until(check: () => unknown, label: string, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(label + ': ' + document.body.innerText.slice(-1500))
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  await nextTick()
}
const buttons = (scope: ParentNode = document.body) => Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
async function click(text: string, scope: ParentNode = document.body) {
  const find = () => buttons(scope).find(item => item.textContent?.trim() === text && !item.disabled)
  await until(find, 'Missing enabled button ' + text)
  find()!.click()
  await nextTick()
}
async function clickPrefix(prefix: string, scope: ParentNode = document.body) {
  const find = () => buttons(scope).find(item => item.textContent?.trim().startsWith(prefix) && !item.disabled)
  await until(find, 'Missing enabled button starting with ' + prefix)
  find()!.click()
  await nextTick()
}
function dismissGuide() { document.querySelector<HTMLButtonElement>('.v3 .m-modal.guide [aria-label="关闭"]')?.click() }
function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}
async function chooseFile(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await nextTick()
}
async function check(label: Element) {
  const box = label.querySelector<HTMLInputElement>('input[type="checkbox"]')!
  if (!box.checked) box.click()
  await nextTick()
}
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
/** 每一步打一条警告级日志，主进程会转发到冒烟输出，便于定位卡在哪一步。 */
const stage = (label: string) => console.warn('BATCH_STAGE ' + label)

/** 30 章两卷的合成旧稿：带前言、卷首语、作者有意保留的零宽字符，以及一章会被模型截断的章节。 */
function syntheticManuscript(): string {
  const chapter = (index: number) => {
    const marker = index === 3 ? truncatedMarker : ''
    return [
      `第 ${index} 章 旧港第${index}夜`,
      `${marker}林澈沿着旧港的石阶往下走，第${index}夜的潮水已经漫到第三级台阶。他不禁停下脚步，把信封压在掌心里。`,
      '',
      `守灯人说，港口的钟今晚又慢了半刻。林澈没有接话，只把钥匙在衣袋里换了个方向。第${index}夜的雾比前一夜更低。`,
    ].join('\n')
  }
  return [
    '前言：这本书写给每一个在雾里等船的人。',
    '第一卷 雾起',
    ...Array.from({ length: 15 }, (_, i) => chapter(i + 1)),
    '第二卷 潮落',
    `卷首语：潮${ZW}水退下去的时候，旧事会浮上来。`,
    ...Array.from({ length: 15 }, (_, i) => chapter(i + 16)),
  ].join('\n')
}

interface FixtureLog { summary: number; rateLimited: number; selection: number; styleCheck: number; profile: number; other: string[] }

/** 合成模型：按提示词特征返回固定回复。首个摘要请求返回 429，截断章返回 length，摘要每次延迟一点以便作者能点暂停。 */
function installFixture(options: { rateLimitFirst?: boolean } = {}): FixtureLog {
  const log: FixtureLog = { summary: 0, rateLimited: 0, selection: 0, styleCheck: 0, profile: 0, other: [] }
  const original = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!url.startsWith(endpoint + '/')) return original(input, init)
    const payload = JSON.parse(String(init?.body))
    const system = String(payload.messages[0]?.content || '')
    const user = String(payload.messages[payload.messages.length - 1]?.content || '')
    let content: string, finish = 'stop'
    if (system.startsWith('只整理给定资料')) {
      if (options.rateLimitFirst && log.summary === 0 && log.rateLimited === 0) {
        log.rateLimited++
        return new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '1' } })
      }
      log.summary++
      await delay(250)
      content = JSON.stringify({ summary: '林澈在雾夜的旧港等候，守灯人提醒港钟变慢，他把钥匙收好继续观察。' })
      if (user.includes(truncatedMarker)) finish = 'length'
    } else if (user.includes('"replacement"') || system.includes('"replacement"')) {
      log.selection++
      content = JSON.stringify({ replacement: `潮水${ZW}压上石阶，` })
    } else if (system.startsWith('只检查 targets')) {
      log.styleCheck++
      const target = JSON.parse(user).targets[0] as { paragraph: number; text: string }
      content = JSON.stringify({ findings: [{ paragraph: target.paragraph, category: '套话', quote: target.text.slice(0, 4), reason: '合成体检：这里的开头较常见。', suggestion: '可直接写动作。', severity: 'hint' }] })
    } else if (system.startsWith('归纳作者可复用的写法')) {
      log.profile++
      const sample = JSON.parse(user).samples[0] as { id: string }
      content = JSON.stringify({ entries: [{ scene: '动作', instruction: '动作之后少补一句解释，让读者自己看出态度。', evidenceIds: [sample.id] }], sceneLabels: [] })
    } else {
      log.other.push(system.slice(0, 40))
      throw new Error('Unrecognized batch fixture request: ' + system.slice(0, 120))
    }
    const usage = { prompt_tokens: 300, completion_tokens: 80, total_tokens: 380 }
    if (payload.stream) return new Response(
      'data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] }) + '\n\n'
      + 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }], usage }) + '\n\n' + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } })
    return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: finish }], usage }), { headers: { 'Content-Type': 'application/json' } })
  }
  const config = useConfigStore()
  const model = config.models.find(item => item.baseUrl === endpoint) || config.addModel({ name: '批次验收合成模型', baseUrl: endpoint,
    apiKey: 'synthetic-not-a-real-key', modelName: 'synthetic-batch', maxTokens: 4096, temperature: 0, topP: 1, contextWindow: 32000 })
  // 每次启动都重新指定任务模型，并存盘：重开软件后「继续」等按钮要能找到模型。
  for (const task of ['outline', 'writing', 'review'] as const) config.assignments[task] = model.id
  return log
}

function importedNovel() {
  const novel = useNovelStore().novels.find(item => item.title === bookTitle)
  assert(novel, '找不到导入的作品')
  return novel
}

async function selectEditorText(start: number, end: number) {
  const root = document.querySelector<HTMLElement>('.pte-doc')!
  root.focus({ preventScroll: true })
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let cursor = 0, startNode: Node | null = null, endNode: Node | null = null, startOffset = 0, endOffset = 0
  while (walker.nextNode()) {
    const node = walker.currentNode, length = node.textContent?.length || 0
    if (!startNode && start >= cursor && start <= cursor + length) { startNode = node; startOffset = start - cursor }
    if (!endNode && end >= cursor && end <= cursor + length) { endNode = node; endOffset = end - cursor; break }
    cursor += length
  }
  assert(startNode && endNode, '无法定位选区')
  const range = document.createRange(); range.setStart(startNode, startOffset); range.setEnd(endNode, endOffset)
  const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
  document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
}

async function phaseWrite() {
  const novels = useNovelStore()
  assert(novels.novels.length === 0, 'Refusing to modify a nonempty library')
  const log = installFixture({ rateLimitFirst: true })
  await useConfigStore().saveConfig()
  const result: Record<string, unknown> = {}

  // 1. 书架点「导入作品」→ 勾选授权与本人亲写 → 选择旧稿文件

  stage('1. 书架点「导入作品」→ 勾选授权与本人亲写 → 选择旧稿文件')
  await router.push('/'); dismissGuide()
  await until(() => [...document.querySelectorAll('a')].some(link => link.textContent?.includes('导入作品')), '书架没有导入作品入口')
  ;[...document.querySelectorAll<HTMLAnchorElement>('a')].find(link => link.textContent?.includes('导入作品'))!.click()
  await until(() => router.currentRoute.value.path === '/import' && document.querySelector('.mi-panel'), '没有打开导入页')
  const checks = [...document.querySelectorAll('.mi-check')]
  await check(checks[0]); await check(checks[1])
  await chooseFile(document.querySelector<HTMLInputElement>('.mi-panel input[type="file"]')!, new File([syntheticManuscript()], `${bookTitle}.txt`, { type: 'text/plain' }))
  await until(() => document.querySelectorAll('.mi-item').length > 0, '分章预览没有出现')
  const items = () => [...document.querySelectorAll<HTMLButtonElement>('.mi-item')]
  result.previewChapters = items().length
  assert(items().length === 31, '应识别 30 章加一个卷首语，实际 ' + items().length)
  assert(document.body.innerText.includes('作为作品简介保存'), '前言没有提示保存为简介')

  // 2. 把卷首语合并进下一章；把第 2 章在第二段拆开

  stage('2. 把卷首语合并进下一章；把第 2 章在第二段拆开')
  const volumeLead = items().findIndex(item => item.textContent?.includes('卷首'))
  items()[volumeLead].click(); await nextTick()
  await click('与下一章合并')
  assert(items().length === 30, '合并后应为 30 章')
  items()[1].click(); await nextTick()
  const body = document.querySelector<HTMLTextAreaElement>('.mi-body')!
  const cut = body.value.indexOf('守灯人')
  body.setSelectionRange(cut, cut)
  setInputValue(document.querySelector<HTMLInputElement>('.mi-split input')!, '第 2 章（下） 港钟')
  await click('在光标处拆成两章')
  assert(items().length === 31, '拆分后应为 31 章')
  setInputValue(document.querySelector<HTMLInputElement>('.mi-bar input')!, bookTitle)
  await click('导入并开始写下一章')
  await until(() => router.currentRoute.value.path.startsWith('/write/') && document.querySelector('.pte-doc'), '导入后没有进入写作台', 60_000)
  dismissGuide()
  const novel = importedNovel()
  result.importedChapters = novel.chapters.filter(item => item.status === 'completed').length
  assert(result.importedChapters === 31 && novel.chapters[novel.chapters.length - 1].status === 'draft', '导入章或下一空章数量不对')
  assert(novel.synopsis.includes('前言'), '前言没有写入简介')
  assert(useStyleLearningStore().state.samples.some(sample => sample.kind === 'imported'), '本人亲写的旧作没有进入样本库')

  // 3. 在新章里写作，并在自动保存进行中继续打字

  stage('3. 在新章里写作，并在自动保存进行中继续打字')
  const chapterId = novel.chapters[novel.chapters.length - 1].id
  const editor = document.querySelector<HTMLElement>('.pte-doc')!
  editor.focus()
  document.execCommand('insertText', false, '雾散之前，林澈又去了一趟旧港。他不禁回头，看见守灯人还站在钟楼下。')
  const store = novels as unknown as { saveNovelNow: (id: string) => Promise<void> }
  const realSave = store.saveNovelNow.bind(novels)
  let savingSeen = false
  store.saveNovelNow = async (id: string) => { savingSeen = true; await delay(1500); return realSave(id) }
  await until(() => savingSeen, '自动保存没有在停笔 5 秒后开始', 15_000)
  assert(editor.getAttribute('contenteditable') === 'true', '自动保存期间正文变成了只读')
  assert(document.activeElement === editor, '自动保存期间编辑器丢失焦点')
  document.execCommand('insertText', false, '钟声慢了半刻。')
  store.saveNovelNow = realSave
  const typed = '雾散之前，林澈又去了一趟旧港。他不禁回头，看见守灯人还站在钟楼下。钟声慢了半刻。'
  await until(() => novels.getNovel(novel.id)!.chapters.find(item => item.id === chapterId)!.content === typed, '保存期间输入的文字没有保存', 20_000)
  result.autosaveKeptTyping = true

  // 4. 选区润色（合成回复夹带零宽字符）→ 改后采纳

  stage('4. 选区润色（合成回复夹带零宽字符）→ 改后采纳')
  await selectEditorText(0, 5)
  await until(() => buttons().some(item => item.textContent?.trim() === '润色'), '选区工具条没有出现')
  await click('润色')
  await until(() => log.selection > 0 && novels.getNovel(novel.id)!.chapters.length > 0 && document.getElementById('desk-tab-candidate'), '选区候选没有生成')
  document.getElementById('desk-tab-candidate')!.click(); await nextTick()
  await click('改后采纳')
  const box = await (async () => { await until(() => document.querySelector('textarea[aria-label="修改候选文字后采纳"]'), '改后采纳编辑框没有出现'); return document.querySelector<HTMLTextAreaElement>('textarea[aria-label="修改候选文字后采纳"]')! })()
  assert(!box.value.includes(ZW), '生成片段里的零宽字符没有被清理')
  setInputValue(box, '潮水漫上石阶，')
  await click('采纳改后的文字')
  await until(() => novels.getNovel(novel.id)!.chapters.find(item => item.id === chapterId)!.content.startsWith('潮水漫上石阶，'), '改后的文字没有写入正文')
  assert(useStyleLearningStore().state.totalEditCount >= 1, '改后采纳没有记入文风学习')

  stage('5. 审校 → 文风检查：本地体检与 AI 逐段体检')
  await until(() => document.getElementById('desk-tab-review'), '写作台没有审校标签')
  document.getElementById('desk-tab-review')!.click()
  await click('文风检查')
  await until(() => document.querySelector('#desk-panel-style .style-panel'), '没有打开文风检查面板')
  await click('本地体检')
  await until(() => document.querySelector('.style-panel .style-list li'), '本地体检没有列出命中')
  await clickPrefix('AI 逐段体检')
  await until(() => document.querySelector('.style-ai-plan'), 'AI 体检没有显示费用确认')
  await click('开始 AI 体检')
  await until(() => document.querySelector('.style-ai-head'), 'AI 体检没有结果', 30_000)
  result.styleCheck = { ai: log.styleCheck }

  // 6. 导入摘要：预估 → 开始（首个请求 429）→ 处理一部分后暂停

  stage('6. 导入摘要：预估 → 开始（首个请求 429）→ 处理一部分后')
  await click('预估并开始…')
  await until(() => document.querySelector('.import-plan'), '摘要预估没有出现')
  assert(document.body.innerText.includes('价格未知'), '摘要预估没有说明价格未知')
  await click('开始生成摘要')
  const jobs = useManuscriptImportStore()
  await until(() => (jobs.jobForNovel(novel.id)?.units.filter(unit => unit.status === 'done').length || 0) >= 4, '摘要任务没有推进', 60_000)
  assert(log.rateLimited === 1, '没有经历一次限流')
  await click('暂停')
  await until(() => jobs.jobForNovel(novel.id)!.status === 'paused', '摘要任务没有暂停', 30_000)
  result.importJob = { status: 'paused', done: jobs.jobForNovel(novel.id)!.units.filter(unit => unit.status === 'done').length }
  await router.push('/'); await delay(800)
  return { phase: 'write', kind: 'batch', passed: true, ...result, fixture: log }
}

async function phaseReopen() {
  stage('reopen start')
  await readProjectLibrary(true)
  const log = installFixture()
  await useConfigStore().saveConfig()
  const novels = useNovelStore()
  const novel = importedNovel()
  const draft = novel.chapters[novel.chapters.length - 1]
  assert(draft.content.startsWith('潮水漫上石阶，') && draft.content.endsWith('钟声慢了半刻。'), '重开后正文与关闭前不一致')
  const jobs = useManuscriptImportStore(); jobs.load()
  const job = jobs.jobForNovel(novel.id)
  assert(job && job.status === 'paused', '重开后摘要任务应停在暂停')

  // 1. 写作台点「继续」，直到完成；截断章记为失败

  stage('1. 写作台点「继续」，直到完成；截断章记为失败')
  await router.push(`/write/${novel.id}/${draft.id}`); dismissGuide()
  await click('继续')
  stage('1a resumed')
  await until(() => jobs.jobForNovel(novel.id)!.status === 'done', '摘要任务没有完成', 120_000)
  stage('1b job done')
  const units = jobs.jobForNovel(novel.id)!.units
  const failed = units.filter(unit => unit.status === 'failed').length
  const done = units.filter(unit => unit.status === 'done')
  assert(failed === 1, '截断章应记为失败 1 章，实际 ' + failed)
  assert(done.every(unit => novels.getNovel(novel.id)!.chapters.find(item => item.id === unit.chapterId)!.summary), '完成的章节没有写入摘要')
  assert(document.body.innerText.includes('去「记忆」生成全书前文记忆'), '完成后没有指向记忆面板')

  // 2. 设置页：导入 SKILL.md、查看内置清单、提炼文风档案并确认

  stage('2. 设置页：导入 SKILL.md、查看内置清单、提炼文风档案并')
  await router.push({ path: '/settings', query: { section: 'skills' } })
  await until(() => document.querySelector('.skill-head-actions'), '设置页写作技能没有打开')
  const skill = '---\nname: 合成去套话\ndescription: "批次验收: 合成 Skill"\n---\n\n少用“不禁”“不由得”。\n动作之后少补解释。\n'
  await chooseFile(document.querySelector<HTMLInputElement>('.skill-head-actions input[type="file"]')!, new File([skill], 'synthetic-skill.md', { type: 'text/markdown' }))
  await until(() => (document.querySelector<HTMLInputElement>('input[aria-label="技能名称"]')?.value) === '合成去套话', 'SKILL.md 没有读入编辑器')
  stage('2a skill read')
  await click('保存', document.querySelector('.skill-editor')!)
  await until(() => useConfigStore().skills.some(item => item.name === '合成去套话'), 'SKILL.md 没有保存为技能')
  await until(() => !document.querySelector('.skill-editor') && !document.querySelector('.draft-badge'), '技能保存后编辑框没有关闭或仍显示未保存', 15_000)
  assert(useConfigStore().skills.find(item => item.id === 'builtin-prose-style')?.enabled, '内置文风清单没有默认开启')
  stage('2b skill saved')
  await click('提炼文风档案…')
  await click('提炼一次')
  await until(() => useStyleLearningStore().state.profile.some(entry => entry.status === 'pending'), '提炼后没有待确认条目', 30_000)
  assert(log.profile === 1, '提炼应只发一次请求')
  stage('2c extracted')
  stage('2c-diag ' + JSON.stringify({ editor: !!document.querySelector('.skill-editor'), badges: document.querySelectorAll('.draft-badge').length }))
  await click('确认', document.querySelector('.style-learning')!)
  await until(() => useStyleLearningStore().state.profile.some(entry => entry.status === 'confirmed'), '档案条目没有确认')

  // 3. 导出 TXT：只清理导出副本里的零宽字符

  stage('3. 导出 TXT：只清理导出副本里的零宽字符')
  const blobs: Blob[] = []
  const realCreate = URL.createObjectURL.bind(URL)
  URL.createObjectURL = (blob: Blob | MediaSource) => { blobs.push(blob as Blob); return realCreate(blob) }
  const realClick = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function () { /* 不真正下载 */ }
  try {
    stage('3-diag ' + JSON.stringify({
      badges: [...document.querySelectorAll('.draft-badge')].map(item => (item.closest('.skill-row, .model-row, .model-card, section')?.textContent || '').slice(0, 40) + ' | ' + item.textContent),
      editors: [...document.querySelectorAll('.skill-editor, .model-form')].map(item => (item as HTMLElement).offsetParent ? 'visible' : 'hidden'),
      nav: [...document.querySelectorAll('.settings-nav-item')].map(item => item.textContent?.trim()),
    }))
    void router.push(`/chapters/${novel.id}`)
    await until(() => router.currentRoute.value.path === `/chapters/${novel.id}`, '离开设置页被拦住（可能有未保存提示）', 15_000)
    await until(() => document.querySelector('.book-export'), '导出区域没有出现')
    stage('3a export page')
    await click('导出作品', document.querySelector('.book-export')!)
    await until(() => blobs.length > 0, '没有生成导出文件')
  } finally { URL.createObjectURL = realCreate; HTMLAnchorElement.prototype.click = realClick }
  const exported = await blobs[0].text()
  assert(!exported.includes(ZW) && exported.includes('潮水退下去的时候'), '导出副本没有清理零宽字符或丢了正文')
  // 「卷首语：……」只取「卷首语」作标题，冒号后的句子（含零宽字符）留在正文；作者原文（标题与正文）都不应被改动。
  assert(novels.getNovel(novel.id)!.chapters.some(item => (item.title + item.content).includes(ZW)), '作者原文里的零宽字符不应被改动')
  return { phase: 'reopen', kind: 'batch', passed: true, failedChapters: failed, doneChapters: done.length, fixture: log }
}

async function phaseVerify() {
  stage('verify start')
  await readProjectLibrary(true)
  const novels = useNovelStore()
  const novel = importedNovel()
  // 用模拟 AI 接着自动写两章：沿用自动写作的完整链路（写作、批审、分析），并带上作者写法。
  const draft = novel.chapters[novel.chapters.length - 1]
  // 合成续写每章约 600 字，按现有集成测试的做法把篇幅设为 100–600 字，避免被判篇幅不足。
  novels.setChapterLengthPolicy(novel.id, { minWords: 100, targetWords: 250, maxWords: 600 })
  const nextChapters = [novels.addChapter(novel.id, { title: '自动续写·其一', content: '' })!, novels.addChapter(novel.id, { title: '自动续写·其二', content: '' })!]
  await novels.saveNovelNow(novel.id)
  let automatic: Awaited<ReturnType<typeof runDesktopAutoWorkflow>>
  try {
    automatic = await runDesktopAutoWorkflow('write', { novelId: novel.id, chapterIds: nextChapters.map(item => item.id), personalStyle: true })
  } catch (error) {
    const run = useReconstructionWorkspaceStore().getAiRun(novel.id, `desktop-auto-checkpoint:${novel.id}`)
    throw new Error(String(error) + ' ' + JSON.stringify({ status: run?.status, checkpoint: run?.checkpoint, error: run?.error,
      drafts: run?.chapterDrafts?.map(draft => [draft.stage, draft.status, draft.content.length]),
      requests: run?.requests?.map(request => [request.phase, request.status]) }))
  }
  assert(automatic.status === 'needs_author' && automatic.draftCount >= 1, '自动写作没有生成候选稿并停在作者检查点')
  assert((automatic.personalStyleRequests || 0) >= 1, '自动写作请求没有带上作者写法')
  assert(draft.content.startsWith('潮水漫上石阶，'), '自动写作改动了已有章节')
  return { phase: 'verify-stale', kind: 'batch', passed: true, automatic }
}

export async function runDesktopBatchWorkflow(phase: DesktopBatchPhase) {
  assert(import.meta.env.DEV && window.electronAPI?.projectRequest, 'Requires the development desktop and real project IPC')
  await readProjectLibrary(true)
  if (phase === 'write') return phaseWrite()
  if (phase === 'reopen') return phaseReopen()
  return phaseVerify()
}
