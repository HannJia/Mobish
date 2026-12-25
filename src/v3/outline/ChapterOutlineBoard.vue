<template>
  <section class="ob" aria-label="分卷与逐章细纲">
    <div class="ob-col ob-vols">
      <div class="ob-col-head"><h2>分卷</h2><span class="sp" /><span class="m-tag">{{ volumes.length }} 卷</span></div>
      <div class="ob-col-body">
        <button v-for="(row, index) in volumes" :key="row.key" type="button" class="ob-vrow" :class="{ sel: row.key === current.key }"
          :aria-pressed="row.key === current.key" @click="selectVolume(row)">
          <span class="ob-seal">{{ row.key === 'rest' ? '余' : chineseNumber(index + 1) }}</span>
          <span class="ob-vt"><b>{{ row.name }}</b><small>{{ row.end >= row.start ? `第 ${row.start}–${row.end} 章` : '章数未定' }}</small></span>
          <small class="ob-vc">细纲 {{ outlinedIn(row) }} 章<template v-if="stageCount(row)"> · {{ stageCount(row) }} 个阶段</template><b v-if="pendingChapters(row.start, row.end)"> · 待采纳 {{ pendingChapters(row.start, row.end) }}</b></small>
          <span v-if="row.start <= nextToWrite && nextToWrite <= row.end" class="m-tag zhu">正在写</span>
        </button>
      </div>
    </div>

    <div class="ob-col ob-chapters">
      <div class="ob-col-head"><h2>{{ current.title }} · 章节</h2><span class="sp" /><small class="ob-hint">单击看细纲，双击打开正文</small></div>
      <div ref="listElement" class="ob-col-body">
        <p v-if="current.end < current.start" class="ob-empty">这一卷还没定章数。可以在规划工作台的「分卷」里填预计章数。</p>
        <div v-else-if="staged?.stages.length" class="ob-stage-bar">
          <span>{{ staged.stages.length }} 个阶段<template v-if="gapChapters"> · 另有 {{ gapChapters }} 章未分阶段</template></span><span class="sp" />
          <button type="button" class="m-btn xs" :disabled="!staged.gaps.length" :title="staged.gaps.length ? undefined : '整卷都已划进阶段，先缩小某个阶段的范围再加'"
            @click="newStage()"><V3Icon name="plus" size="s" />加一个阶段</button>
        </div>
        <template v-if="current.end >= current.start">
          <section v-for="group in groups" :key="group.key" :class="group.stage ? ['ob-stage', { cur: group.writing }] : group.gap ? ['ob-gap', { suggesting: group.suggestion?.stages }] : undefined"
            :aria-labelledby="group.stage ? 'ob-stage-' + group.key : undefined" :aria-label="group.gap ? `未分阶段的第 ${group.first}–${group.last} 章` : undefined">
            <div v-if="group.stage" class="ob-stage-head">
              <h3 :id="'ob-stage-' + group.key">
                <button type="button" class="ob-stage-toggle" :aria-expanded="opened.has(group.key)" @click="toggleStage(group.key)">
                  <V3Icon name="chevD" size="s" class="chev" />
                  <span class="nm"><b>{{ group.stage.title }}</b><small>第 {{ group.first }}–{{ group.last }} 章 · 细纲 {{ group.outlined }}/{{ group.last - group.first + 1 }}</small></span>
                </button>
              </h3>
              <span class="ob-stage-acts">
                <span v-if="group.writing" class="m-tag zhu">正在写</span>
                <button type="button" class="m-btn xs" :disabled="!group.targets!.length || !!group.run || group.targets!.some(n => findOutlineRun(novel.id, n))"
                  :aria-busy="!!group.run" :title="group.targets!.length ? undefined : '本阶段每章都有细纲或候选了'" @click="arrangeStage(group)">
                  <V3Icon name="spark" size="s" />{{ group.run ? `AI 正在排第 ${group.run.done + 1}/${group.run.chapters.length} 章…` : group.outlined ? 'AI 补齐本阶段' : 'AI 排本阶段' }}</button>
                <button v-if="group.run" type="button" class="m-btn xs ghost" @click="group.run.controller.abort()">停止</button>
                <button type="button" class="m-ibtn" :aria-label="`编辑阶段「${group.stage.title}」`" title="编辑阶段" @click="editStage(group.stage)"><V3Icon name="edit" size="s" /></button>
              </span>
              <p class="end"><em>阶段结束时</em><span v-if="group.stage.endChange">{{ group.stage.endChange }}</span><span v-else class="none">还没写，可以留空</span></p>
            </div>
            <template v-else-if="group.gap">
              <div class="ob-gap-head">
                <b>{{ staged!.stages.length ? '未分阶段' : '这一卷还没划阶段' }}</b><small>第 {{ group.first }}–{{ group.last }} 章</small><span class="sp" />
                <span class="ob-gap-acts">
                  <button type="button" class="m-btn xs" @click="newStage(group)"><V3Icon name="plus" size="s" />{{ staged!.stages.length ? '划成阶段' : '划分阶段' }}</button>
                  <button type="button" class="m-btn xs" :disabled="!!suggestion && (!suggestion.stages || !!group.suggestion)" :aria-busy="group.suggestion && !group.suggestion.stages"
                    @click="askStages(group)"><V3Icon name="spark" size="s" />{{ group.suggestion && !group.suggestion.stages ? 'AI 正在建议…' : 'AI 建议阶段' }}</button>
                  <button v-if="group.suggestion && !group.suggestion.stages" type="button" class="m-btn xs ghost" @click="dropStageSuggestion()">停止</button>
                </span>
              </div>
              <p v-if="!staged!.stages.length && !group.suggestion?.stages" class="ob-gap-tip">阶段是卷里的一段情节，比如「雨夜初遇」。可以先写，以后再划；划好后，已有的细纲按章号归进去。</p>
              <div v-if="group.suggestion?.stages" class="ob-sug">
                <div class="ob-sug-bar"><V3Icon name="spark" size="s" /><span>AI 建议把第 {{ group.first }}–{{ group.last }} 章分成 {{ group.suggestion.stages.length }} 个阶段，采用后才划分</span>
                  <span class="acts"><button type="button" class="m-btn xs ghost" :disabled="deciding" @click="dropStageSuggestion()">不用</button>
                    <button type="button" class="m-btn xs zhu" :disabled="deciding || !group.suggestion.stages.length" @click="adoptSuggestion(group.suggestion.stages)">采用</button></span>
                </div>
                <div v-for="(stage, index) in group.suggestion.stages" :key="stage.targetChapterStart" class="ob-sug-stage">
                  <div class="h"><b>{{ stage.title }}</b><small>第 {{ stage.targetChapterStart + 1 }}–{{ stage.targetChapterEnd + 1 }} 章 · {{ stage.targetChapterEnd - stage.targetChapterStart + 1 }} 章</small>
                    <button type="button" class="m-ibtn" :aria-label="`不要「${stage.title}」这个阶段`" title="不要这个阶段" @click="group.suggestion.stages.splice(index, 1)"><V3Icon name="x" size="s" /></button></div>
                  <p><em>阶段结束时</em>{{ stage.endChange }}</p>
                  <p v-if="stage.reason" class="why"><em>为什么这样分</em>{{ stage.reason }}</p>
                </div>
                <p class="ob-sug-note">{{ group.suggestion.stages.length ? '采用后可以点阶段旁的编辑按钮改名称、范围和结束时的变化。去掉的阶段，那几章留在「未分阶段」。' : '建议的阶段都去掉了。点「不用」回到原来的样子。' }}</p>
              </div>
            </template>
            <div v-if="group.stage && opened.has(group.key) && group.pending!.length" class="ob-sugbar">
              <V3Icon name="spark" size="s" /><span>本阶段有 {{ group.pending!.length }} 章细纲候选，采纳后才用于起草</span>
              <span class="acts"><button type="button" class="m-btn xs ghost" :disabled="deciding" @click="discardStage(group)">全部不用</button>
                <button type="button" class="m-btn xs zhu" :disabled="deciding" @click="adoptStage(group)">全部采纳</button></span>
            </div>
            <div v-if="group.stage ? opened.has(group.key) : !group.suggestion?.stages" class="ob-group-body" role="listbox"
              :aria-label="group.stage ? `阶段「${group.stage.title}」的章节` : group.gap ? `第 ${group.first}–${group.last} 章` : current.title + '的章节'">
              <div v-for="row in rowsIn(group)" :key="row.number" class="ob-ch" :class="{ sel: row.number === chapterNumber, blank: !row.plan && !row.chapter }"
                role="option" tabindex="0" :aria-selected="row.number === chapterNumber" :data-chapter-number="row.number"
                @click="emit('select', row.number)" @dblclick="openText(row.number)" @keydown.enter.prevent="emit('select', row.number)">
                <span class="no">第 {{ row.number }} 章<small v-if="row.pov">{{ row.pov }}视角</small></span>
                <span class="c"><b>{{ row.title }}</b>
                  <p v-if="row.ending" class="end">→ {{ row.ending }}</p>
                  <p v-else class="hint">{{ row.plan ? '细纲还没写章末落点' : row.chapter ? '有正文，还没有细纲' : '写到前再排' }}</p></span>
                <span class="m">
                  <span v-if="row.chapter?.content.trim()" class="m-tag">已写 {{ row.chapter.wordCount.toLocaleString() }} 字</span>
                  <span v-else class="m-tag line">待写</span>
                  <span v-if="row.candidates" class="m-tag zhu">候选 {{ row.candidates }}</span>
                  <span v-if="row.arcs" class="m-tag qing" title="情节线节点计划在本章">线 {{ row.arcs }}</span>
                  <span v-if="row.hints" class="m-tag jin" title="伏笔计划在本章推进或回收">伏笔 {{ row.hints }}</span>
                </span>
                <span v-if="row.check" class="warn">第 {{ row.number - 1 }} 章落点改了，请核对本章开场</span>
              </div>
            </div>
          </section>
        </template>
      </div>
      <VolumeStageDialog v-if="staged" v-model:show="stageDialog" :novel-id="novel.id" :volume="staged.volume" :first="current.start" :last="current.end"
        :stage="editing.stage" :preset="editing.preset" @saved="id => opened.add(id)" />
    </div>

    <div class="ob-col ob-detail">
      <div class="ob-col-head"><h2>本章细纲</h2></div>
      <div class="ob-col-body">
        <RhythmReference :key="novel.id" :novel-id="novel.id" :chapter="chapterNumber - current.start + 1" />
        <p v-if="selectedStage" class="ob-where">阶段「<b>{{ selectedStage.title }}</b>」第 {{ selectedStage.targetChapterStart + 1 }}–{{ selectedStage.targetChapterEnd + 1 }} 章
          <span v-if="selectedStage.endChange">阶段结束时：{{ selectedStage.endChange }}</span></p>
        <p v-else-if="staged?.stages.length" class="ob-where">本章未分阶段</p>
        <OutlinePersonSheet v-if="openedPerson" :novel="novel" :person="openedPerson" :chapter-number="chapterNumber"
          @back="personId = ''" @open="id => personId = id" />
        <ChapterOutlinePanel v-show="!openedPerson" :novel="novel" :chapter-number="chapterNumber" @go-chapter="number => emit('select', number)"
          @person="openPerson" @board="emit('board')">
          <template #actions>
            <button v-if="selectedChapter" type="button" class="m-btn xs pri" @click="openText(chapterNumber)"><V3Icon name="book" size="s" />打开正文</button>
            <button v-else-if="chapterNumber === novel.chapters.length + 1" type="button" class="m-btn xs pri" :disabled="creating" @click="startChapter">
              <V3Icon name="book" size="s" />开始写这一章</button>
          </template>
        </ChapterOutlinePanel>
        <p v-if="!selectedChapter && chapterNumber > novel.chapters.length + 1" class="ob-note">正文写到第 {{ novel.chapters.length }} 章，写到这一章前再开始写正文。</p>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { Novel, VolumeStage } from '@/types/novel'
import V3Icon from '@/v3/components/V3Icon.vue'
import { useMessage } from '@/v3/feedback'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { volumeChapterRanges } from '@/services/volumeParsing'
import { isActiveSinglePlan } from '@/services/chapterOutline'
import { volumeStageGroups } from '@/services/volumeStages'
import { newChapterDefaults } from '@/services/chapterCreationDefaults'
import { errorText } from '@/services/userFacingError'
import { chapterTitleForDisplay, chineseNumber } from '@/v3/write/chapterNumber'
import RhythmReference from './RhythmReference.vue'
import ChapterOutlinePanel from './ChapterOutlinePanel.vue'
import VolumeStageDialog from './VolumeStageDialog.vue'
import OutlinePersonSheet from './OutlinePersonSheet.vue'
import { chapterThreadCounts, chapterThreads } from '@/services/chapterThreads'
import type { ChapterOutlineCandidate } from '@/types/reconstruction'
import { findOutlineRun, findStageOutlineRun, generateStageOutlineCandidates, type OutlineRun } from './outlineGeneration'
import { askStageSuggestion, dropStageSuggestion, stageSuggestion, type StageSuggestion } from './stageSuggestion'
import type { SuggestedStage } from '@/services/volumeStageSuggestion'

const props = defineProps<{ novel: Novel; chapterNumber: number }>()
const emit = defineEmits<{ select: [chapterNumber: number]; board: [] }>()
const router = useRouter()
const novels = useNovelStore()
const workspace = useReconstructionWorkspaceStore()
const message = useMessage()
const listElement = ref<HTMLElement>()
const creating = ref(false)

/** name 给左栏（序号已在印章里），title 给中间栏标题。 */
interface VolumeRow { key: string; name: string; title: string; start: number; end: number }

const singlePlans = computed(() => (props.novel.chapterPlans || []).filter(isActiveSinglePlan))
const planAt = (number: number) => singlePlans.value.find(plan => plan.targetChapterStart === number - 1)
const lastNumber = computed(() => Math.max(props.novel.chapters.length, ...singlePlans.value.map(plan => plan.targetChapterStart + 1)))
/** 卷的章号范围按分卷预计章数顺排；超出最后一卷的章归到「未分卷」，没有分卷时整本书是一组。 */
const volumes = computed<VolumeRow[]>(() => {
  const sorted = [...props.novel.volumes].sort((a, b) => a.volumeIndex - b.volumeIndex)
  const ranges = volumeChapterRanges(sorted)
  const rows = sorted.map((volume, index) => ({ key: volume.id, name: volume.title || '未命名', title: `第 ${index + 1} 卷 · ${volume.title || '未命名'}`,
    start: ranges[index].start + 1, end: ranges[index].endExclusive }))
  const covered = ranges.length ? ranges[ranges.length - 1].endExclusive : 0
  if (lastNumber.value > covered || !rows.length) rows.push({ key: 'rest', name: rows.length ? '未分卷' : '全书', title: rows.length ? '未分卷' : '全书', start: covered + 1, end: Math.max(covered + 1, lastNumber.value) })
  return rows
})
const current = computed(() => volumes.value.find(row => row.start <= props.chapterNumber && props.chapterNumber <= row.end) || volumes.value[0])
/** 下一章要写的：有正文的最后一章之后那一章。 */
const nextToWrite = computed(() => {
  const written = props.novel.chapters.filter(chapter => chapter.content.trim()).map(chapter => chapter.chapterIndex + 1)
  return (written.length ? Math.max(...written) : 0) + 1
})
const outlinedIn = (row: { start: number; end: number }) => singlePlans.value.filter(plan => plan.outline && plan.targetChapterStart + 1 >= row.start && plan.targetChapterStart + 1 <= row.end).length
const stageCount = (row: VolumeRow) => props.novel.volumes.find(volume => volume.id === row.key)?.stages?.length || 0

/** 中间栏按阶段分组：阶段和未分阶段的空档按章号排；「未分卷」和没定章数的卷不分组。 */
interface RowGroup { key: string; first: number; last: number; stage?: VolumeStage; gap?: boolean; outlined?: number; writing?: boolean
  /** 阶段里 AI 要排的章（没有细纲也没有候选）、每章最新的待采纳候选、正在进行的「AI 排本阶段」 */
  targets?: number[]; pending?: ChapterOutlineCandidate[]; run?: OutlineRun
  /** 未分阶段的这一段正在让 AI 建议、或正在预览的建议 */
  suggestion?: StageSuggestion }
const staged = computed(() => {
  const volume = props.novel.volumes.find(item => item.id === current.value.key)
  return volume && current.value.end >= current.value.start ? { volume, ...volumeStageGroups(props.novel, volume.id) } : undefined
})
const groups = computed<RowGroup[]>(() => {
  if (!staged.value) return [{ key: 'all', first: current.value.start, last: current.value.end }]
  return [...staged.value.stages.map(stage => {
    const first = stage.targetChapterStart + 1, last = stage.targetChapterEnd + 1
    const numbers = Array.from({ length: last - first + 1 }, (_, offset) => first + offset)
    return { key: stage.id, first, last, stage, outlined: outlinedIn({ start: first, end: last }), writing: first <= nextToWrite.value && nextToWrite.value <= last,
      targets: numbers.filter(number => !planAt(number)?.outline && !candidates.value.some(item => item.chapterNumber === number)),
      pending: latestCandidates(first, last), run: findStageOutlineRun(props.novel.id, stage.id) }
  }), ...staged.value.gaps.map(gap => ({ key: 'gap-' + gap.start, first: gap.start + 1, last: gap.end + 1, gap: true,
    suggestion: suggestion.value?.start === gap.start && suggestion.value.end === gap.end ? suggestion.value : undefined }))].sort((a, b) => a.first - b.first)
})
/** 这一卷的「AI 建议阶段」；换了卷就丢掉。 */
const suggestion = computed(() => {
  const current = stageSuggestion.current
  return current?.novelId === props.novel.id && current.volumeId === staged.value?.volume.id ? current : undefined
})
watch(() => staged.value?.volume.id, id => { if (stageSuggestion.current && stageSuggestion.current.volumeId !== id) dropStageSuggestion() }, { immediate: true })
const askStages = (group: RowGroup) => askStageSuggestion(props.novel, staged.value!.volume.id, { start: group.first - 1, end: group.last - 1 })
const gapChapters = computed(() => staged.value?.gaps.reduce((sum, gap) => sum + gap.end - gap.start + 1, 0) || 0)
const selectedStage = computed(() => staged.value?.stages.find(stage => stage.targetChapterStart + 1 <= props.chapterNumber && props.chapterNumber <= stage.targetChapterEnd + 1))
const rowsIn = (group: RowGroup) => rows.value.filter(row => group.first <= row.number && row.number <= group.last)
/** 展开的阶段：选中的章所在的阶段自动展开，其余由你折叠或展开。 */
const opened = reactive(new Set<string>())
function toggleStage(id: string) { if (!opened.delete(id)) opened.add(id) }
const stageDialog = ref(false)
const editing = ref<{ stage?: VolumeStage; preset?: { from: number; to: number } }>({})
function newStage(group = groups.value.find(item => item.gap)!) { editing.value = { preset: { from: group.first, to: group.last } }; stageDialog.value = true }
function editStage(stage: VolumeStage) { editing.value = { stage }; stageDialog.value = true }

const candidates = computed(() => workspace.getChapterOutlineCandidates(props.novel.id).filter(item => item.status === 'pending'))
/** 范围里每章最新的一份待采纳候选（拆书和 AI 的候选可能同时在）。 */
function latestCandidates(first: number, last: number) {
  const latest = new Map<number, ChapterOutlineCandidate>()
  for (const item of candidates.value) {
    if (item.chapterNumber < first || item.chapterNumber > last) continue
    const kept = latest.get(item.chapterNumber)
    if (!kept || item.createdAt > kept.createdAt) latest.set(item.chapterNumber, item)
  }
  return [...latest.values()].sort((a, b) => a.chapterNumber - b.chapterNumber)
}
const pendingChapters = (first: number, last: number) => latestCandidates(first, last).length

function arrangeStage(group: RowGroup) {
  opened.add(group.key)
  void generateStageOutlineCandidates(props.novel.id, group.key, group.targets!)
}
const deciding = ref(false)
async function decideStage(action: () => Promise<unknown>, done: string) {
  deciding.value = true
  try { await action(); message.success(done) }
  catch (cause) { message.error(errorText(cause, String(cause))) }
  finally { deciding.value = false }
}
const adoptStage = (group: RowGroup) => decideStage(() => workspace.adoptChapterOutlineCandidates(props.novel.id, group.pending!.map(item => item.id)),
  `已采纳 ${group.pending!.length} 章细纲，起草、续写和审校将使用这一版`)
const discardStage = (group: RowGroup) => decideStage(() => workspace.discardChapterOutlineCandidates(props.novel.id,
  candidates.value.filter(item => item.chapterNumber >= group.first && item.chapterNumber <= group.last).map(item => item.id)),
`本阶段的 ${group.pending!.length} 章候选不用了`)
/** 采用建议：和已有阶段一起保存；选中的章落在新阶段里就展开它。 */
function adoptSuggestion(stages: SuggestedStage[]) {
  const added = stages.map(({ title, targetChapterStart, targetChapterEnd, endChange }) => ({ id: crypto.randomUUID(), title, targetChapterStart, targetChapterEnd, endChange }))
  return decideStage(async () => {
    await novels.saveVolumeStages(props.novel.id, staged.value!.volume.id, [...staged.value!.stages, ...added])
    dropStageSuggestion()
    const here = added.find(stage => stage.targetChapterStart < props.chapterNumber && props.chapterNumber <= stage.targetChapterEnd + 1)
    if (here) opened.add(here.id)
  }, `已划分 ${added.length} 个阶段，可以逐个展开排细纲`)
}
const checks = computed(() => workspace.getOutlineOpeningChecks(props.novel.id))
const rows = computed(() => {
  const { start, end } = current.value
  return Array.from({ length: Math.max(0, end - start + 1) }, (_, offset) => {
    const number = start + offset
    const plan = planAt(number)
    const chapter = props.novel.chapters.find(item => item.chapterIndex === number - 1)
    const povId = plan?.outline?.viewpointCharacterId
    const counts = chapterThreadCounts(chapterThreads(props.novel, number))
    return { number, plan, chapter, title: chapterTitleForDisplay(plan?.title || chapter?.title || '', number - 1, plan || chapter ? '未命名' : '还没有细纲'),
      ending: plan?.outline?.endingState || '', pov: povId ? props.novel.characters.find(person => person.id === povId)?.name : undefined,
      candidates: candidates.value.filter(item => item.chapterNumber === number).length, ...counts,
      check: checks.value.some(item => item.chapterNumber === number) }
  })
})
const selectedChapter = computed(() => props.novel.chapters.find(item => item.chapterIndex === props.chapterNumber - 1))

function selectVolume(row: VolumeRow) {
  if (row.key === current.value.key) return
  emit('select', nextToWrite.value >= row.start && nextToWrite.value <= row.end ? nextToWrite.value : row.start)
}
function openText(number: number) {
  const chapter = props.novel.chapters.find(item => item.chapterIndex === number - 1)
  if (chapter) void router.push(`/write/${props.novel.id}/${chapter.id}`)
}
/** 右栏点出场人物：就地打开人物卡，换章就收起。 */
const personId = ref('')
const openedPerson = computed(() => props.novel.characters.find(person => person.id === personId.value))
watch(() => props.chapterNumber, () => { personId.value = '' })
function openPerson(id: string) { personId.value = id }
async function startChapter() {
  creating.value = true
  try {
    const chapter = novels.addChapter(props.novel.id, { volumeIndex: props.novel.chapters[props.novel.chapters.length - 1]?.volumeIndex ?? -1,
      ...newChapterDefaults(props.novel, workspace.getCreationDraft(props.novel.id)) })
    if (!chapter) throw new Error('章节创建失败。')
    await novels.saveNovelNow(props.novel.id)
    await router.push(`/write/${props.novel.id}/${chapter.id}`)
  } catch (cause) { message.error(errorText(cause, String(cause))) }
  finally { creating.value = false }
}

watch(() => props.chapterNumber, () => {
  if (selectedStage.value) opened.add(selectedStage.value.id)
  void nextTick(() => {
    const list = listElement.value, row = list?.querySelector<HTMLElement>('.ob-ch.sel'), group = row?.closest<HTMLElement>('.ob-stage, .ob-gap')
    // 选中章所在的一组放得下就整组露出来（连同阶段标题），放不下只露出这一章
    ;(group && group.offsetHeight < list!.clientHeight - 60 ? group : row)?.scrollIntoView({ block: 'nearest' })
  })
}, { immediate: true })
</script>

<style scoped>
.ob { height: 100%; min-height: 0; display: grid; grid-template-columns: 236px minmax(0, 1fr) minmax(340px, 400px); }
/* 窗口窄时先收窄两侧，中间的章节列表至少留出能读的宽度 */
@media (max-width: 1240px) { .ob { grid-template-columns: 196px minmax(0, 1fr) 320px; } }
.ob-col { min-width: 0; min-height: 0; display: flex; flex-direction: column; border-right: 1px solid var(--line); }
.ob-col:last-child { border-right: 0; }
.ob-vols { background: var(--panel); }
.ob-chapters { background: var(--desk); container-type: inline-size; }
.ob-detail { background: var(--panel); }
.ob-col-head { display: flex; align-items: center; gap: 8px; min-height: 46px; padding: 0 16px; border-bottom: 1px solid var(--line); }
.ob-col-head h2 { margin: 0; font: 600 14px var(--f-serif); color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ob-col-head .sp { flex: 1; }
.ob-hint, .ob-note { color: var(--ink-3); font-size: 12px; }
.ob-note { margin: 12px 0 0; }
.ob-col-body { flex: 1; min-height: 0; overflow: auto; padding: 10px; }
.ob-detail .ob-col-body { padding: 16px 18px 28px; }
.ob-empty { margin: 16px 6px; color: var(--ink-3); font-size: 13px; line-height: 1.7; }

.ob-vrow { width: 100%; display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; gap: 2px 10px; align-items: center; padding: 9px 10px; border-radius: 7px; text-align: left; color: var(--ink-2); }
.ob-vrow:hover { background: var(--hover); }
.ob-vrow.sel { background: var(--paper); box-shadow: var(--shadow-1); color: var(--ink); }
.ob-seal { grid-row: 1 / span 2; width: 28px; height: 28px; display: grid; place-items: center; border: 1px solid var(--zhu-mid); border-radius: 6px; color: var(--zhu); font: 600 13px var(--f-serif); }
.ob-vt { min-width: 0; display: flex; flex-direction: column; }
.ob-vt b { font-size: 13px; font-weight: 600; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.ob-vt small, .ob-vc { color: var(--ink-3); font-size: 11px; }
.ob-vc { grid-column: 2; }
.ob-vrow .m-tag { grid-column: 3; grid-row: 1; }
.ob-vc b { font-weight: 400; color: var(--zhu); }

/* 阶段分组 */
.ob-stage-bar { position: sticky; top: -10px; z-index: 1; display: flex; align-items: center; gap: 8px; margin: -10px -10px 10px; padding: 8px 12px; background: var(--desk); border-bottom: 1px solid var(--line); color: var(--ink-3); font-size: 12px; }
.ob-stage-bar .sp, .ob-gap-head .sp { flex: 1; }
.ob-stage, .ob-gap { margin-bottom: 10px; border-radius: var(--r-m); scroll-margin-top: 48px; }
.ob-stage { border: 1px solid var(--line); background: var(--panel); overflow: hidden; }
.ob-stage.cur { border-color: var(--zhu-mid); }
.ob-stage-head { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 8px; align-items: center; padding: 8px 8px 8px 10px; }
.ob-stage-acts { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; }
.ob-stage-head h3 { margin: 0; min-width: 0; font: inherit; }
.ob-stage-toggle { width: 100%; display: flex; align-items: center; gap: 6px; padding: 2px 0; text-align: left; color: var(--ink-3); }
.ob-stage-toggle .chev { transition: rotate var(--motion-fast); }
.ob-stage-toggle[aria-expanded="false"] .chev { rotate: -90deg; }
.ob-stage-toggle .nm { min-width: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 8px; }
.ob-stage-toggle b { min-width: 0; max-width: 100%; font: 600 14px/1.4 var(--f-serif); color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ob-stage-toggle small { color: var(--ink-3); font: 12px var(--f-num); }
.ob-stage-head .end { grid-column: 1 / -1; margin: 0 0 0 21px; font-size: 12.5px; line-height: 1.65; color: var(--ink-2); }
.ob-stage-head .end em { margin-right: 6px; font-style: normal; color: var(--ink-3); }
.ob-stage-head .end .none { color: var(--ink-3); }
.ob-stage .ob-group-body { padding: 8px 8px 2px; border-top: 1px solid var(--line); background: var(--desk); }
.ob-sugbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 7px 10px; border-top: 1px dashed var(--zhu-mid); background: var(--zhu-soft); color: var(--zhu); font-size: 12.5px; }
/* 换行时按钮仍靠右 */
.ob-sugbar .acts { display: flex; gap: 6px; margin-left: auto; }
.ob-gap { border: 1px dashed var(--line-2); }
.ob-gap.suggesting { border-color: var(--zhu-mid); }
.ob-gap-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 8px; padding: 9px 10px 4px; }
.ob-gap-head b { font: 600 13px var(--f-serif); color: var(--ink-2); white-space: nowrap; }
.ob-gap-head small { color: var(--ink-3); font: 12px var(--f-num); white-space: nowrap; }
.ob-gap-acts { display: flex; flex-wrap: wrap; gap: 6px; }
/* AI 建议的阶段：在这一组里预览，虚线卡片表示还没划分 */
.ob-sug { display: grid; gap: 8px; padding: 4px 8px 10px; }
.ob-sug-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 7px 10px; border: 1px dashed var(--zhu-mid); border-radius: var(--r-s); background: var(--zhu-soft); color: var(--zhu); font-size: 12.5px; }
.ob-sug-bar .acts { display: flex; gap: 6px; margin-left: auto; }
.ob-sug-stage { display: grid; gap: 4px; padding: 9px 10px 10px 12px; border: 1px dashed var(--line-2); border-left: 3px solid var(--zhu-mid); border-radius: var(--r-s); background: var(--paper); }
.ob-sug-stage .h { display: flex; align-items: baseline; gap: 8px; }
.ob-sug-stage .h b { min-width: 0; font: 600 14px/1.4 var(--f-serif); color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ob-sug-stage .h small { color: var(--ink-3); font: 12px var(--f-num); white-space: nowrap; }
.ob-sug-stage .h .m-ibtn { margin-left: auto; align-self: center; }
.ob-sug-stage p { margin: 0; font-size: 12.5px; line-height: 1.65; color: var(--ink-2); }
.ob-sug-stage p em { margin-right: 6px; font-style: normal; color: var(--ink-3); }
.ob-sug-stage p.why { color: var(--ink-3); font-size: 12px; }
.ob-sug-note { margin: 0 2px; color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.ob-gap-tip { margin: 0 10px 6px; color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.ob-gap .ob-group-body { padding: 4px 8px 2px; }
.ob-where { margin: 0 0 12px; padding: 7px 10px; border-left: 3px solid var(--zhu-mid); border-radius: 0 var(--r-s) var(--r-s) 0; background: var(--paper); color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.ob-where b { color: var(--ink); font-weight: 600; }
.ob-where span { display: block; color: var(--ink-2); }

.ob-ch { scroll-margin-top: 48px; display: grid; grid-template-columns: 76px minmax(0, 1fr) auto; gap: 4px 12px; align-items: start; margin-bottom: 6px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); cursor: pointer; }
.ob-ch:hover { border-color: var(--line-2); }
.ob-ch:focus-visible { outline: 2px solid var(--zhu-mid); outline-offset: 1px; }
.ob-ch.sel { border-color: var(--zhu); box-shadow: 0 0 0 1px var(--zhu-mid); }
.ob-ch.blank { background: transparent; border-style: dashed; }
.ob-ch .no { display: flex; flex-direction: column; color: var(--ink-2); font: 600 13px var(--f-serif); }
.ob-ch .no small { margin-top: 2px; color: var(--ink-3); font: 400 11px var(--f-ui); }
.ob-ch .c { min-width: 0; }
.ob-ch .c b { display: block; color: var(--ink); font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ob-ch .c p { margin: 3px 0 0; font-size: 12px; line-height: 1.6; color: var(--ink-3); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.ob-ch .c p.end { color: var(--ink-2); }
.ob-ch.blank .c b { color: var(--ink-3); font-weight: 400; }
.ob-ch .m { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; max-width: 170px; }
.ob-ch .warn { grid-column: 2 / -1; color: var(--zhu); font-size: 12px; }
/* 中间栏窄时：标签放到标题下面，不再占一列；顶上的操作提示收起 */
@container (max-width: 460px) {
  .ob-hint { display: none; }
  .ob-ch { grid-template-columns: 52px minmax(0, 1fr); }
  .ob-ch .m { grid-column: 2; justify-content: flex-start; max-width: none; }
  .ob-stage-acts { grid-column: 1 / -1; justify-content: flex-start; margin-left: 21px; }
  /* 两个按钮放不下：标题和章号一行，按钮换到下一行 */
  .ob-gap-head .sp { display: none; }
  .ob-gap-acts { flex-basis: 100%; }
}
/* 再窄就放不下三栏：分卷改成顶上一排横向滚动，下面左边章节、右边细纲。放在最后，盖过前面同权重的规则 */
@media (max-width: 900px) {
  .ob { grid-template-columns: minmax(0, 1fr) 300px; grid-template-rows: auto minmax(0, 1fr); }
  .ob-vols { grid-column: 1 / -1; border-right: 0; border-bottom: 1px solid var(--line); }
  .ob-vols .ob-col-head { display: none; }
  .ob-vols .ob-col-body { flex: none; display: flex; gap: 6px; overflow: auto hidden; padding: 8px 10px; }
  .ob-vrow { width: auto; min-width: 168px; flex: none; }
}
</style>
