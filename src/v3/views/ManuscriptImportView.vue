<template>
  <Teleport defer to="#v3-crumb"><RouterLink class="crumb-link" to="/">书架</RouterLink><span class="crumb-sep">/</span><span class="crumb-b">导入作品</span></Teleport>
  <div class="mi-page">
    <header class="mi-head">
      <h1>导入已有作品续写</h1>
      <p>把自己写了一半的小说导进来，自动分章，确认后直接打开下一章接着写。导入本身不需要模型，也不花费。</p>
      <ol class="mi-steps" aria-label="导入步骤">
        <li :class="{ on: step === 'file', done: step !== 'file' }">选择文件</li>
        <li :class="{ on: step === 'preview' }">核对分章</li>
      </ol>
    </header>

    <p v-if="error" class="mi-error" role="alert">{{ error }}</p>

    <section v-if="step === 'file'" class="mi-panel" aria-label="选择作品文件">
      <label class="mi-check"><input v-model="authorized" type="checkbox"><span>这是我本人的作品，或我已获得授权。</span></label>
      <label class="mi-check"><input v-model="authoredBySelf" type="checkbox"><span>这是我本人亲写的（以后可用于学习我的文风；勾选上一项但不是本人写的，请不要勾这一项）。</span></label>
      <label class="mi-field">作品文件
        <input type="file" accept=".txt,.md,.markdown,.html,.htm,.docx,.epub,.pdf" :disabled="reading || !authorized" @change="readFile">
        <small>支持 TXT、Markdown、HTML、DOCX、EPUB、PDF。会按「第 X 章」等标题自动分章，下一步可以合并、拆分、改标题。</small>
      </label>
      <p v-if="reading" class="mi-status" role="status">正在读取文件…</p>
      <p class="mi-note">导入的是你自己的书，原文会作为作品正文保存。想参考别人的书，请用「拆书」。</p>
    </section>

    <section v-else class="mi-preview" aria-label="核对分章">
      <div class="mi-bar">
        <label class="mi-field inline">作品名称<input v-model="title" class="m-in" maxlength="100" placeholder="作品名称"></label>
        <fieldset class="mi-mode">
          <legend>正文创作方式</legend>
          <label><input v-model="writingMode" type="radio" value="manual">作者主笔</label>
          <label><input v-model="writingMode" type="radio" value="ai">AI 模式</label>
        </fieldset>
        <span class="mi-count">{{ preview!.chapters.length }} 章 · {{ totalChars.toLocaleString() }} 字</span>
        <button type="button" class="m-btn" :disabled="committing" @click="restart">重新选择文件</button>
        <button type="button" class="m-btn zhu" :disabled="!canCommit" :aria-busy="committing" @click="commit">{{ committing ? '正在导入…' : '导入并开始写下一章' }}</button>
      </div>
      <p class="mi-note">导入后会另建一章空白的第 {{ preview!.chapters.length + 1 }} 章，打开就能接着写。</p>
      <p v-if="preview!.leading.trim()" class="mi-note">第一个章节标题之前的 {{ preview!.leading.trim().length }} 字会作为作品简介保存。</p>
      <div class="mi-grid">
        <nav class="mi-list" aria-label="章节列表">
          <button v-for="(chapter, index) in preview!.chapters" :key="chapter.id" type="button" class="mi-item"
            :class="{ on: index === selected }" :aria-current="index === selected ? 'true' : undefined" @click="select(index)">
            <span v-if="chapter.volume" class="mi-vol">{{ chapter.volume }}</span>
            <strong>{{ chapter.title || '（无标题）' }}</strong>
            <small>{{ bodyLength(chapter).toLocaleString() }} 字</small>
          </button>
        </nav>
        <article v-if="current" class="mi-chapter" aria-label="章节正文预览">
          <div class="mi-chapter-head">
            <label class="mi-field inline grow">章节标题<input v-model.trim="chapterTitle" class="m-in" maxlength="100"></label>
            <button type="button" class="m-btn sm" :disabled="selected >= preview!.chapters.length - 1" @click="mergeNext">与下一章合并</button>
          </div>
          <textarea ref="bodyBox" class="mi-body" :value="currentBody" readonly aria-label="本章正文（只读，点击定位拆分位置）"></textarea>
          <div class="mi-split">
            <label class="mi-field inline grow">新章标题<input v-model="splitTitle" class="m-in" maxlength="100" placeholder="例如：第 12 章 夜渡"></label>
            <button type="button" class="m-btn sm" :disabled="!splitTitle.trim()" @click="split">在光标处拆成两章</button>
          </div>
        </article>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { chapterBody, mergeWithNext, parseManuscriptFile, renameChapter, splitChapter, type ImportChapterDraft, type ManuscriptPreview } from '@/services/manuscriptImportSource'
import { buildImportedNovel } from '@/services/manuscriptImportCommit'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { useManuscriptImportStore } from '@/stores/manuscriptImport'
import { useStyleLearningStore } from '@/stores/styleLearning'
import { useMessage } from '@/v3/feedback'
import { errorText } from '@/services/userFacingError'

const route = useRoute(), router = useRouter()
const novels = useNovelStore(), workspace = useReconstructionWorkspaceStore()
const importJobs = useManuscriptImportStore(), styleLearning = useStyleLearningStore()
const message = useMessage()

const step = ref<'file' | 'preview'>('file')
const preview = ref<ManuscriptPreview>()
const title = ref('')
const writingMode = ref<'manual' | 'ai'>(route.query.mode === 'ai' ? 'ai' : 'manual')
const authorized = ref(false)
const authoredBySelf = ref(false)
const reading = ref(false)
const committing = ref(false)
const error = ref('')
const selected = ref(0)
const splitTitle = ref('')
const bodyBox = ref<HTMLTextAreaElement>()

const current = computed(() => preview.value?.chapters[selected.value])
const chapterTitle = computed({
  get: () => current.value?.title ?? '',
  set: (value: string) => { preview.value = renameChapter(preview.value!, selected.value, value) },
})
const currentBody = computed(() => preview.value && current.value ? chapterBody(preview.value, current.value) : '')
const totalChars = computed(() => preview.value?.chapters.reduce((sum, chapter) => sum + bodyLength(chapter), 0) || 0)
const canCommit = computed(() => !!preview.value?.chapters.length && authorized.value && !!title.value.trim() && !committing.value)

function bodyLength(chapter: ImportChapterDraft) { return chapterBody(preview.value!, chapter).replace(/\s/g, '').length }

async function readFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  if (!authorized.value) { error.value = '请先确认这是你本人的作品，或已获得授权。'; input.value = ''; return }
  reading.value = true; error.value = ''
  try {
    preview.value = await parseManuscriptFile(file)
    title.value = file.name.replace(/\.[^.]+$/, '').slice(0, 100)
    selected.value = 0
    step.value = 'preview'
  } catch (cause) {
    error.value = errorText(cause, '文件读取失败')
  } finally { reading.value = false; input.value = '' }
}

function restart() { step.value = 'file'; preview.value = undefined; error.value = '' }
function select(index: number) { selected.value = index; splitTitle.value = '' }
function mergeNext() { preview.value = mergeWithNext(preview.value!, selected.value) }

function split() {
  const box = bodyBox.value!, chapter = current.value!
  const raw = preview.value!.text.slice(chapter.start, chapter.end)
  const offset = chapter.start + raw.indexOf(currentBody.value) + box.selectionStart
  if (offset <= chapter.start || offset >= chapter.end) { error.value = '请先在正文里点一下要拆开的位置（不能在开头或结尾）。'; return }
  error.value = ''
  preview.value = splitChapter(preview.value!, selected.value, offset, splitTitle.value.trim())
  splitTitle.value = ''
  selected.value++
}

async function commit() {
  if (!canCommit.value) return
  committing.value = true; error.value = ''
  try {
    const built = buildImportedNovel({ title: title.value.trim(), preview: preview.value!, authorized: true,
      authoredBySelf: authoredBySelf.value, writingMode: writingMode.value }, new Date().toISOString())
    await workspace.persistInitialCreation(built.novel, built.workspace)
    novels.publishCreatedNovel(built.novel)
    workspace.publishCreatedWorkspace(built.novel.id, built.workspace)
    const imported = built.novel.chapters.filter(chapter => chapter.status === 'completed')
    // 摘要任务只建好、不发请求：作者在写作台看到预估后点「开始」才花费。预算默认留空（0），开始前由作者确认。
    importJobs.createJob(built.novel.id, { concurrency: 2, budgetTokens: 0, source: built.source, chapterIds: imported.map(chapter => chapter.id) })
    styleLearning.collectAuthorSamples(built.novel.id, imported.map(chapter => ({ id: chapter.id, content: chapter.content })), built.source.authoredBySelf)
    message.success(`已导入 ${imported.length} 章，并新建了空白的第 ${imported.length + 1} 章，接着写吧`)
    await router.push(`/write/${built.novel.id}/${built.nextChapterId}`)
  } catch (cause) {
    error.value = errorText(cause, '导入失败')
  } finally { committing.value = false }
}
</script>

<style scoped>
.mi-page { display: flex; flex-direction: column; gap: 16px; width: min(1200px, 100%); height: 100%; min-height: 0; margin: 0 auto; padding: 24px 28px; box-sizing: border-box; }
.mi-head h1 { margin: 0 0 6px; font: 600 22px var(--f-serif); color: var(--ink); }
.mi-head p { margin: 0; color: var(--ink-3); font-size: 13px; line-height: 1.7; }
.mi-steps { display: flex; gap: 18px; margin: 12px 0 0; padding: 0; list-style: none; font-size: 12px; color: var(--ink-3); }
.mi-steps li::before { content: counter(list-item) '. '; }
.mi-steps li.on { color: var(--zhu); font-weight: 600; }
.mi-steps li.done { color: var(--qing); }
.mi-error { margin: 0; padding: 8px 12px; border: 1px solid var(--zhu); border-radius: 8px; background: var(--zhu-soft); color: var(--zhu); font-size: 13px; }
.mi-panel { display: grid; gap: 14px; max-width: 640px; padding: 20px 22px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); }
.mi-field { display: grid; gap: 6px; font-size: 13px; color: var(--ink-2); }
.mi-field small { color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.mi-field.inline { grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 8px; }
.mi-field.grow { flex: 1; }
.mi-check { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; color: var(--ink-2); line-height: 1.6; cursor: pointer; }
.mi-check input { margin-top: 4px; accent-color: var(--zhu); }
.mi-note { margin: 0; color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.mi-status { margin: 0; color: var(--ink-3); font-size: 13px; }
.mi-preview { display: flex; flex-direction: column; gap: 10px; flex: 1; min-height: 0; }
.mi-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; }
.mi-bar .mi-field.inline { min-width: 260px; }
.mi-mode { display: flex; gap: 12px; margin: 0; padding: 0; border: 0; font-size: 13px; color: var(--ink-2); }
.mi-mode legend { float: left; margin-right: 8px; color: var(--ink-3); font-size: 12px; }
.mi-mode label { display: inline-flex; gap: 4px; align-items: center; cursor: pointer; }
.mi-mode input { accent-color: var(--zhu); }
.mi-count { margin-left: auto; color: var(--ink-3); font-size: 12px; }
.mi-grid { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 14px; flex: 1; min-height: 0; }
.mi-list { overflow-y: auto; min-height: 0; padding: 6px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); }
.mi-item { display: grid; gap: 2px; width: 100%; padding: 8px 10px; border: 1px solid transparent; border-radius: 6px; text-align: left; color: var(--ink-2); content-visibility: auto; contain-intrinsic-size: auto 52px; }
.mi-item:hover { background: var(--panel); }
.mi-item.on { border-color: var(--zhu); background: var(--zhu-soft); color: var(--ink); }
.mi-item strong { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mi-item small, .mi-vol { color: var(--ink-3); font-size: 11px; }
.mi-chapter { display: flex; flex-direction: column; gap: 10px; min-height: 0; padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); }
.mi-chapter-head, .mi-split { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.mi-body { flex: 1; min-height: 200px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 6px; background: var(--panel); color: var(--ink); font: 15px/1.9 var(--f-serif); resize: none; }
@media (max-width: 900px) {
  .mi-page { padding: 16px; }
  .mi-grid { grid-template-columns: minmax(0, 1fr); grid-template-rows: 180px minmax(0, 1fr); }
  .mi-count { margin-left: 0; }
}
</style>
