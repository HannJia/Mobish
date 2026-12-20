<template>
  <Teleport defer to="#v3-crumb"><span class="crumb-b">文风</span></Teleport>
  <main class="archive">
    <header class="archive-head">
      <router-link v-if="returnTo" :to="returnTo" class="m-link">← {{ returnLabel(returnTo) }}</router-link>
      <h1>文风档案</h1>
      <button class="m-btn pri" type="button" :disabled="store.loadError || !!run" @click="start">新建档案</button>
      <button v-if="draft && !editing" class="m-btn" type="button" @click="editing = true">查看提取结果</button>
    </header>
    <p v-if="store.loadError" role="alert">读取本机文风库失败，请重启后再试。</p>
    <p v-else-if="run && !editing" role="status">正在归纳文风… <button class="m-btn" type="button" @click="editing = true">查看进度</button></p>
    <p v-else-if="failure && !editing" role="alert">{{ failure }} <button class="m-btn" type="button" @click="editing = true">返回素材</button></p>
    <div v-if="!store.profiles.length && !store.loadError" class="m-empty">
      <img class="m-art empty-art" :src="emptyArt" alt="">
      <b>还没有文风档案</b><p>选几段想学习写法的素材，提取后可用于不同作品。</p>
    </div>
    <ul v-else class="archive-list">
      <li v-for="profile in store.profiles" :key="profile.id" class="m-card archive-card">
        <h2>{{ profile.name }}</h2>
        <p>{{ profile.description }}</p>
        <p class="m-muted m-tiny">{{ sourceNames[profile.source] }} · {{ profile.sourceLabel }} · {{ new Date(profile.updatedAt).toLocaleDateString('zh-CN') }}</p>
        <p class="m-muted m-tiny">用于 {{ books.filter(book => book.writingStyle.styleBinding?.profileId === profile.id).map(book => book.title).join('、') || '暂无作品' }}</p>
        <div class="archive-actions">
          <button class="m-btn sm" type="button" :disabled="!!run" @click="edit(profile)">查看与编辑</button>
          <button class="m-btn sm danger" type="button" @click="remove(profile)">删除</button>
        </div>
      </li>
    </ul>
  </main>

  <V3Modal v-model:show="editing" :title="draft ? '编辑文风档案' : '选取文风素材'" size="wide"
    :closable="!saving" @update:show="closed">
    <div v-if="!draft" class="archive-form">
      <V3Field label="素材来源">
        <V3Select v-model:value="source" :options="sourceOptions" :disabled="!!run || importing || materials.length > 0 || materialMode === '本人作品' || materialMode === '拆书原文'" />
      </V3Field>
      <p v-if="materials.length" class="m-muted m-tiny">移除本批素材后可切换来源。</p>
      <V3Field label="素材出处"><V3Input v-model:value="label" :disabled="!!run" placeholder="例如书名、章节或样文名称" /></V3Field>
      <div class="m-seg" role="group" aria-label="添加素材方式">
        <button v-for="mode in modes" :key="mode" :class="{ on: materialMode === mode }" :disabled="!!run || importing" type="button" @click="materialMode = mode">{{ mode }}</button>
      </div>
      <template v-if="materialMode === '粘贴'">
        <V3Field label="粘贴段落"><V3Input v-model:value="pasted" type="textarea" :rows="5" :disabled="!!run" /></V3Field>
        <button type="button" class="m-btn sm" :disabled="!!run || !pasted.trim()" @click="addPaste">添加段落</button>
      </template>
      <template v-else-if="materialMode === '导入文件'">
        <label>导入 TXT / MD / DOCX / EPUB / PDF <input type="file" accept=".txt,.md,.docx,.epub,.pdf" :disabled="!!run || importing" @change="importFile"></label>
        <p v-if="importing" role="status">正在读取素材…</p>
      </template>
      <template v-else-if="materialMode === '拆书原文'">
        <p v-if="!breakdownOptions.length" class="m-muted m-tiny">还没有拆书记录。先在「拆书」里导入一本书，就能从原文里挑段落。</p>
        <template v-else>
          <V3Field label="拆书记录"><V3Select v-model:value="breakdownJob" :options="breakdownOptions" :disabled="!!run" /></V3Field>
          <p v-if="breakdownLoading" role="status">正在读取原文…</p>
          <V3Field v-if="breakdownSectionOptions.length" label="章节"><V3Select v-model:value="breakdownSection" :options="breakdownSectionOptions" :disabled="!!run" /></V3Field>
          <div v-if="breakdownParagraphs.length" class="sample-paragraphs">
            <label v-for="(paragraph, index) in breakdownParagraphs" :key="index"><input v-model="selectedParagraphs" class="m-check" type="checkbox" :value="index" :disabled="!!run"> {{ index + 1 }}. {{ paragraph }}</label>
          </div>
          <button type="button" class="m-btn sm" :disabled="!!run || !selectedParagraphs.length" @click="addBreakdown">添加选中段落</button>
          <p class="m-muted m-tiny">可以换章节继续添加；按「参考作品」处理，写作时不会发送原文。</p>
        </template>
      </template>
      <template v-else>
        <V3Field label="作品"><V3Select v-model:value="sampleBook" :options="bookOptions" :disabled="!!run" /></V3Field>
        <V3Field label="章节"><V3Select v-model:value="sampleChapter" :options="chapterOptions" :disabled="!!run" /></V3Field>
        <div v-if="chapterParagraphs.length" class="sample-paragraphs">
          <label v-for="(paragraph, index) in chapterParagraphs" :key="index"><input v-model="selectedParagraphs" class="m-check" type="checkbox" :value="index" :disabled="!!run"> {{ index + 1 }}. {{ paragraph }}</label>
        </div>
        <button type="button" class="m-btn sm" :disabled="!!run || !selectedParagraphs.length" @click="addChapter">添加选中段落</button>
      </template>
      <article v-for="(item, index) in materials" :key="item.id" class="m-card archive-card">
        <div class="archive-actions">
          <strong>{{ item.label }} · {{ styleChars(item.text) }} 字</strong>
          <button type="button" class="m-btn sm danger" :disabled="!!run" @click="materials.splice(index, 1)">移除</button>
        </div>
        <V3Field label="发给模型的段落"><V3Input v-model:value="item.text" type="textarea" :rows="3" :disabled="!!run" /></V3Field>
        <label v-if="item.fullText"><input v-model="item.countWhole" class="m-check" type="checkbox" :disabled="!!run"> 统计整份文件</label>
      </article>
      <V3Field label="提取模型"><V3Select v-model:value="modelId" :options="modelOptions" :disabled="!!run" /></V3Field>
      <p class="m-muted m-tiny">统计 {{ stats.bodyChars }} 正文字 · 发送 {{ input.sendChars }} / {{ STYLE_MATERIAL_LIMIT }} 字 · 约 {{ input.inputTokens }} 输入 Token，最多 5000 输出 Token</p>
      <p v-if="extractBlocked" class="m-tiny archive-error">{{ extractBlocked }}</p>
      <p v-if="run" role="status">正在归纳文风…</p>
    </div>

    <div v-else class="archive-form">
      <p class="m-muted m-tiny">{{ sourceNames[draft.source] }} · {{ draft.sourceLabel }}</p>
      <V3Field label="档案名称"><V3Input v-model:value="draft.name" :maxlength="30" /></V3Field>
      <V3Field label="简介"><V3Input v-model:value="draft.description" :maxlength="100" /></V3Field>
      <dl class="archive-stats" aria-label="文风统计">
        <div><dt>句数 / 段数</dt><dd>{{ draft.stats.sentenceCount }} / {{ draft.stats.paragraphCount }}</dd></div>
        <div><dt>平均句长 / 标准差</dt><dd>{{ draft.stats.meanSentenceLength }} / {{ draft.stats.sentenceLengthSD }}</dd></div>
        <div><dt>短 / 中 / 长句</dt><dd>{{ draft.stats.sentenceSharePct.short }}% / {{ draft.stats.sentenceSharePct.medium }}% / {{ draft.stats.sentenceSharePct.long }}%</dd></div>
        <div><dt>平均段长</dt><dd>{{ draft.stats.meanParagraphLength }} 字</dd></div>
        <div><dt>每百字逗号 / 句号 / 叹号 / 问号 / 引号</dt><dd>{{ Object.values(draft.stats.punctuationPer100Chars).join(' / ') }}</dd></div>
      </dl>
      <V3Field v-for="(name, key) in STYLE_SECTIONS" :key="key" :label="name">
        <V3Input v-model:value="draft.sections[key]" type="textarea" :rows="3" :maxlength="600" />
      </V3Field>
      <V3Field label="写作要点"><V3Input v-model:value="draft.writingRules" type="textarea" :rows="5" :maxlength="1500" /></V3Field>
      <p class="m-muted m-tiny">正文生成时会发送这些要点。</p>
      <section aria-label="原文锚点" class="archive-form">
        <article v-for="(anchor, index) in draft.anchors" :key="index" class="m-card archive-card">
          <b>{{ anchor.origin || `片段 ${anchor.fragment} · 第 ${anchor.paragraph} 段` }}</b>
          <p>{{ anchor.note }}</p><blockquote v-if="anchor.excerpt">{{ anchor.excerpt }}</blockquote>
          <router-link v-if="anchor.link && books.some(book => book.id === anchor.link!.novelId)" class="m-link m-tiny"
            :to="`/write/${anchor.link.novelId}/${anchor.link.chapterId}`">打开原章回看 →</router-link>
          <label v-if="draft.source === 'own' && anchor.excerpt"><input v-model="examples" class="m-check" type="checkbox"
            :value="index" :disabled="examples.length >= 2 && !examples.includes(index)"> 用作本书写作示例</label>
        </article>
      </section>
      <details>
        <summary>试写对比</summary>
        <V3Field label="试写原文"><V3Input v-model:value="trialText" type="textarea" :rows="3" :maxlength="4000" /></V3Field>
        <button type="button" class="m-btn sm" :disabled="!!trialRun || !trialText.trim() || !draft.writingRules.trim()" @click="tryWriting">{{ trialRun ? '正在试写…' : '生成对照预览' }}</button>
        <button v-if="trialRun" type="button" class="m-btn sm" @click="trialRun.abort()">停止试写</button>
        <div v-if="trialResult" class="archive-comparison">
          <section class="m-card archive-card"><b>试写原文</b><p>{{ trialResult.original }}</p></section>
          <section class="m-card archive-card"><b>按档案试写</b><p>{{ trialResult.rewrite }}</p></section>
        </div>
      </details>
      <V3Field label="用于作品"><V3Select v-model:value="bindBook" :options="bindingOptions" :disabled="saving" /></V3Field>
      <p v-if="targetBook?.writingStyle.styleBinding" class="m-muted m-tiny">《{{ targetBook.title }}》目前使用「{{ targetBook.writingStyle.styleBinding.name }}」。</p>
    </div>
    <p v-if="failure" role="alert" class="archive-error">{{ failure }}</p>
    <template #footer>
      <button v-if="run" type="button" class="m-btn" @click="editing = false">后台继续</button>
      <button v-if="run" type="button" class="m-btn danger" @click="run.abort()">停止提取</button>
      <button v-else-if="!draft" type="button" class="m-btn zhu" :disabled="!canExtract || importing" @click="extract">提取文风</button>
      <template v-else>
        <button type="button" class="m-btn" :class="{ pri: !targetBook }" :disabled="saving || !!trialRun || !canSave" @click="save(false)">存入文风库</button>
        <button v-if="targetBook" type="button" class="m-btn zhu" :disabled="saving || !!trialRun || !canSave" @click="save(true)">保存并用于本书</button>
      </template>
    </template>
  </V3Modal>
</template>

<script lang="ts">
import { ref } from 'vue'
import type { StyleProfile, StyleSource } from '@/types/styleProfile'
import type { StyleMaterial } from '@/services/styleArchive'

// Only the in-flight window state is shared across route visits. No sample text is stored on disk.
const run = ref<AbortController>()
const materials = ref<Array<StyleMaterial & { id: string; fullText?: string; countWhole?: boolean }>>([])
const draft = ref<StyleProfile>()
const failure = ref('')
const source = ref<StyleSource>('reference')
const label = ref('')
const modelId = ref('')
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { STYLE_SECTIONS } from '@/types/styleProfile'
import { bindStyleProfile, extractArchiveStyle, measureStyle, sampleStyleMaterial, styleChars, styleExtractionInput, styleParagraphs, STYLE_MATERIAL_LIMIT } from '@/services/styleArchive'
import { trySampleStyleRules } from '@/services/sampleStyle'
import { errorText } from '@/services/userFacingError'
import { useConfigStore } from '@/stores/config'
import { useNovelStore } from '@/stores/novel'
import { useStyleArchiveStore } from '@/stores/styleArchive'
import { useBookBreakdownStore } from '@/stores/bookBreakdown'
import { loadBreakdownSource } from '@/services/bookBreakdownDb'
import type { BreakdownSource } from '@/services/bookBreakdownSource'
import { useDialog, useMessage } from '@/v3/feedback'
import { readReturnTo, returnLabel } from '@/v3/returnTo'
import V3Field from '@/v3/components/form/V3Field.vue'
import V3Input from '@/v3/components/form/V3Input.vue'
import V3Select from '@/v3/components/form/V3Select.vue'
import V3Modal from '@/v3/components/V3Modal.vue'
import emptyArt from '@/assets/v3/empty/library.webp'

const route = useRoute(), store = useStyleArchiveStore(), novels = useNovelStore(), config = useConfigStore()
const dialog = useDialog(), message = useMessage()
const returnTo = computed(() => readReturnTo(route.query.returnTo))
const sourceNames = { own: '本人样文', reference: '参考作品' }
const sourceOptions = [{ value: 'reference', label: sourceNames.reference }, { value: 'own', label: sourceNames.own }]
const modes = ['粘贴', '导入文件', '本人作品', '拆书原文'] as const
const materialMode = ref<typeof modes[number]>('粘贴')
const editing = ref(!!run.value)
const pasted = ref(''), sampleBook = ref(''), sampleChapter = ref(''), selectedParagraphs = ref<number[]>([])
const importing = ref(false), saving = ref(false)
const bindBook = ref(typeof route.query.novelId === 'string' ? route.query.novelId : '')
const examples = ref<number[]>([])
const trialText = ref(''), trialRun = ref<AbortController>(), trialResult = ref<{ original: string; rewrite: string }>()
const books = computed(() => novels.novels.filter(book => book.status !== 'trash'))
const bookOptions = computed(() => books.value.map(book => ({ value: book.id, label: book.title })))
const bindingOptions = computed(() => [{ value: '', label: '仅保存档案' }, ...bookOptions.value])
const targetBook = computed(() => books.value.find(book => book.id === bindBook.value))
const sampleNovel = computed(() => books.value.find(book => book.id === sampleBook.value))
const chapterOptions = computed(() => (sampleNovel.value?.chapters || []).filter(chapter => chapter.content.trim())
  .map(chapter => ({ value: chapter.id, label: chapter.title || `第 ${chapter.chapterIndex + 1} 章` })))
const chapterParagraphs = computed(() => styleParagraphs(sampleNovel.value?.chapters.find(chapter => chapter.id === sampleChapter.value)?.content || ''))
watch(sampleBook, () => { sampleChapter.value = ''; selectedParagraphs.value = [] })
// 拆书原文：原文存在本机拆书记录里，这里只读取，不另存。
const breakdown = useBookBreakdownStore()
const breakdownJob = ref(''), breakdownSection = ref(''), breakdownLoading = ref(false)
const breakdownSource = shallowRef<BreakdownSource>()
const breakdownOptions = computed(() => breakdown.jobs.map(job => ({ value: job.id, label: job.title || job.source.title })))
const breakdownSectionOptions = computed(() => (breakdownSource.value?.sections || []).filter(section => section.blocks.length)
  .map(section => ({ value: section.key, label: section.title || '正文' })))
const breakdownParagraphs = computed(() => {
  const section = breakdownSource.value?.sections.find(item => item.key === breakdownSection.value)
  if (!section?.blocks.length || !breakdownSource.value) return []
  return styleParagraphs(breakdownSource.value.text.slice(section.blocks[0].start, section.blocks[section.blocks.length - 1].end))
})
watch(materialMode, mode => {
  if (mode === '拆书原文') breakdown.initialize().catch(error => { failure.value = errorText(error, '读取拆书记录失败') })
})
watch(breakdownJob, async id => {
  breakdownSection.value = ''
  selectedParagraphs.value = []
  breakdownSource.value = undefined
  const job = breakdown.jobs.find(item => item.id === id)
  if (!job) return
  breakdownLoading.value = true
  try {
    const loaded = await loadBreakdownSource(job.id, job.source.version)
    if (breakdownJob.value !== id) return
    if (!loaded) failure.value = '这条拆书记录的原文已不在本机，请回到「拆书」重新导入。'
    breakdownSource.value = loaded
  } catch (error) {
    if (breakdownJob.value === id) failure.value = errorText(error, '读取拆书原文失败')
  } finally { if (breakdownJob.value === id) breakdownLoading.value = false }
})
watch(breakdownSection, () => { selectedParagraphs.value = [] })
watch(sampleChapter, () => { selectedParagraphs.value = [] })
watch([materialMode, () => materials.value.length], ([mode, count], [previous]) => {
  if (count) return
  if (mode === '本人作品') source.value = 'own'
  else if (mode === '拆书原文' || previous === '本人作品') source.value = 'reference'
})
const modelOptions = computed(() => config.models.filter(model => (model.kind || 'chat') === 'chat')
  .map(model => ({ value: model.id, label: model.name || model.modelName })))
const model = computed(() => config.models.find(model => model.id === modelId.value) || config.getModelForTask('outline'))
const stats = computed(() => measureStyle(materials.value.map(item => ({ ...item, text: item.countWhole ? (item.fullText ?? item.text) : item.text }))))
const input = computed(() => styleExtractionInput(source.value, stats.value, materials.value))
const canExtract = computed(() => !!model.value && input.value.sendChars <= STYLE_MATERIAL_LIMIT
  && input.value.fragments.reduce((count, fragment) => count + fragment.paragraphs.length, 0) >= 3)
// 「提取文风」不能点时说明原因；还没加素材时不提示。
const extractBlocked = computed(() => {
  if (!model.value) return '还没有可用的模型，请先在设置里添加。'
  if (!materials.value.length) return ''
  const over = input.value.sendChars - STYLE_MATERIAL_LIMIT
  if (over > 0) return `发给模型的段落多了 ${over} 字，请移除一些段落，或在上面的框里删减。`
  if (input.value.fragments.reduce((count, fragment) => count + fragment.paragraphs.length, 0) < 3) return '至少要有 3 段素材才能提取。'
  return ''
})
const canSave = computed(() => !!draft.value?.name.trim() && !!draft.value.writingRules.trim())
watch([trialText, () => draft.value?.writingRules], () => { trialResult.value = undefined })

function release() {
  draft.value = undefined
  materials.value = []
  failure.value = ''
  pasted.value = ''
  examples.value = []
  trialText.value = ''
  trialResult.value = undefined
  trialRun.value?.abort()
}
function closed(value: boolean) { if (!value && !run.value) release() }
onBeforeUnmount(() => { if (!run.value && editing.value) release(); trialRun.value?.abort() })

function start() {
  release()
  source.value = 'reference'
  label.value = ''
  materialMode.value = '粘贴'
  modelId.value = config.getModelForTask('outline')?.id || ''
  editing.value = true
}
function edit(profile: StyleProfile) {
  release()
  draft.value = JSON.parse(JSON.stringify(profile))
  modelId.value = config.getModelForTask('outline')?.id || ''
  editing.value = true
}
function addMaterial(title: string, text: string, fullText?: string, extra: Pick<StyleMaterial, 'origins' | 'link' | 'place'> = {}) {
  materials.value.push({ id: crypto.randomUUID(), label: title, text, fullText, countWhole: !!fullText, ...extra })
}
function addPaste() {
  addMaterial(label.value.trim() || '粘贴段落', pasted.value.trim())
  pasted.value = ''
}
function addChapter() {
  if (!sampleNovel.value) return
  if (materials.value.length && source.value !== 'own') {
    failure.value = '请先移除其他来源的素材，再添加本人作品段落。'
    return
  }
  const selected = selectedParagraphs.value.slice().sort((a, b) => a - b)
  source.value = 'own'
  const chapterLabel = chapterOptions.value.find(chapter => chapter.value === sampleChapter.value)?.label || ''
  const place = `《${sampleNovel.value.title}》${chapterLabel}`
  addMaterial(`${place} · 段 ${selected.map(index => index + 1).join('、')}`,
    selected.map(index => chapterParagraphs.value[index]).join('\n'), undefined,
    { origins: selected.map(index => `第 ${index + 1} 段`), place, link: { novelId: sampleNovel.value.id, chapterId: sampleChapter.value } })
  selectedParagraphs.value = []
  failure.value = ''
}
function addBreakdown() {
  const job = breakdown.jobs.find(item => item.id === breakdownJob.value)
  const section = breakdownSectionOptions.value.find(item => item.value === breakdownSection.value)
  if (!job || !section) return
  if (materials.value.length && source.value !== 'reference') {
    failure.value = '请先移除本人作品的素材，再添加拆书原文。'
    return
  }
  const selected = selectedParagraphs.value.slice().sort((a, b) => a - b)
  source.value = 'reference'
  // 拆书记录多用文件名当标题，书名号里不带扩展名。
  const title = (job.source.title || job.title).replace(/\.(txt|md|markdown|html?|docx|epub|pdf)$/i, '')
  const place = `《${title}》${section.label}`
  addMaterial(`${place} · 段 ${selected.map(index => index + 1).join('、')}`,
    selected.map(index => breakdownParagraphs.value[index]).join('\n'), undefined, { origins: selected.map(index => `第 ${index + 1} 段`), place })
  if (!label.value.trim()) label.value = `《${title}》`
  selectedParagraphs.value = []
  failure.value = ''
}
async function importFile(event: Event) {
  const field = event.target as HTMLInputElement
  const file = field.files?.[0]
  field.value = ''
  if (!file) return
  importing.value = true
  const opening = materials.value
  try {
    const { readKnowledgeFile } = await import('@/services/knowledgeImport')
    const entire = await readKnowledgeFile(file)
    if (!editing.value || materials.value !== opening) return
    const excerpt = sampleStyleMaterial(entire)
    addMaterial(file.name, excerpt, excerpt !== entire.trim() ? entire : undefined)
  } catch (error) {
    if (editing.value && materials.value === opening) failure.value = errorText(error, '读取文件失败')
  } finally { importing.value = false }
}
async function extract() {
  if (!model.value || !canExtract.value || run.value) return
  const controller = new AbortController()
  run.value = controller
  failure.value = ''
  try {
    draft.value = await extractArchiveStyle(model.value, source.value,
      (label.value.trim() || materials.value.map(item => item.label).join('、')).slice(0, 400), stats.value, input.value, controller.signal,
      materials.value.map(({ label, text, origins, place, link }) => ({ label, text, origins, place, link })))
    materials.value = []
    pasted.value = ''
  } catch (error) {
    failure.value = controller.signal.aborted ? '已停止提取，可调整素材后重试。' : errorText(error, '提取失败，请重试')
  } finally { run.value = undefined }
}
async function tryWriting() {
  if (!draft.value || trialRun.value) return
  const writingModel = config.getModelForTask('writing') ?? model.value
  if (!writingModel) { failure.value = '请先在设置页配置写作模型。'; return }
  const controller = new AbortController()
  const original = trialText.value.trim(), rules = draft.value.writingRules.trim()
  trialRun.value = controller
  failure.value = ''
  try {
    const rewrite = await trySampleStyleRules(writingModel, original, rules, controller.signal)
    if (trialText.value.trim() === original && draft.value?.writingRules.trim() === rules) trialResult.value = { original, rewrite }
  } catch (error) {
    if (!controller.signal.aborted) failure.value = errorText(error, '试写失败')
  } finally { trialRun.value = undefined }
}
async function save(bind: boolean) {
  if (!draft.value || !canSave.value || saving.value) return
  const book = bind ? targetBook.value : undefined
  if (bind && !book) return
  saving.value = true
  failure.value = ''
  try {
    const saved = store.save({ ...draft.value, name: draft.value.name.trim(), writingRules: draft.value.writingRules.trim() })
    if (book) await novels.updateStyleBinding(book.id, bindStyleProfile(saved, examples.value))
    message.success(book ? `已用于《${book.title}》` : '已存入文风库')
    editing.value = false
    release()
  } catch (error) { failure.value = errorText(error, '保存失败，请重试') }
  finally { saving.value = false }
}
function remove(profile: StyleProfile) {
  dialog.warning({ title: '删除文风档案？', content: `将从文风库删除「${profile.name}」。已绑定的作品会保留当前写法。`,
    positiveText: '删除', negativeText: '取消', onPositiveClick: () => {
      try { store.remove(profile.id) }
      catch (error) { message.error(errorText(error, '删除失败')); return false }
    } })
}
</script>

<style scoped>
.archive { position: absolute; inset: 0; overflow: auto; padding: var(--space-lg) var(--space-xl) var(--space-2xl); }
.archive-head { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-sm); margin-bottom: var(--space-md); }
.archive-head h1 { margin: 0 auto 0 0; font-size: 22px; }
.archive-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: var(--space-md); list-style: none; margin: 0; padding: 0; }
.archive-card { min-width: 0; padding: var(--space-md); overflow-wrap: anywhere; }
.archive-card h2 { margin: 0; font-size: 17px; }
.archive-card p { margin: var(--space-xs) 0; }
.archive-card blockquote { margin: var(--space-sm) 0; color: var(--ink-3); }
.archive-actions, .archive-stats { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-sm) var(--space-md); }
.archive-form { display: grid; gap: var(--space-sm); min-width: 0; }
.archive-stats { margin: 0; padding: var(--space-md); background: var(--panel); border-radius: var(--r-s); }
.archive-stats dd { margin-left: 0; font-family: var(--f-num); }
.archive-comparison { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: var(--space-sm); margin-top: var(--space-sm); }
.archive-comparison p { white-space: pre-wrap; }
.sample-paragraphs { max-height: 220px; overflow: auto; display: grid; gap: var(--space-sm); padding: var(--space-sm); border: 1px solid var(--line); }
.archive-error { color: var(--zhu); }
.empty-art { width: min(240px, 70%); }
</style>
