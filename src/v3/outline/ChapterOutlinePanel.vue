<template>
  <div class="ol-panel">
    <div v-for="check in openingChecks" :key="check.fromPlanId" class="ol-impact" role="status">
      <V3Icon name="info" size="s" />
      <div><b>第 {{ chapterNumber - 1 }} 章的章末落点改了</b>{{ prevEnding ? `现在是「${prevEnding}」。` : '' }}请看看本章开场还接不接得上。本章细纲和正文都没有动。
        <div class="ol-acts"><button type="button" class="m-btn xs" @click="emit('go-chapter', chapterNumber - 1)">看第 {{ chapterNumber - 1 }} 章</button>
          <button type="button" class="m-btn xs" :disabled="busy" @click="dismissCheck(check.fromPlanId)">已核对</button></div></div>
    </div>

    <form v-if="draft" class="ol-form" @submit.prevent="save">
      <fieldset class="ol-fg"><legend>这一章写什么</legend>
        <label class="ol-f"><span class="lb">标题</span><input v-model="draft.title" class="m-input" aria-label="细纲标题"></label>
        <label class="ol-f"><span class="lb">剧情<small>150–300 字</small><span class="sp" /><small class="ol-count">{{ draft.plot.length }} 字</small></span>
          <textarea v-model="draft.plot" class="m-textarea ol-grow" aria-label="剧情"
            placeholder="例：三更后，沈砚翻进盐仓旧址……一盏风灯突然亮起，照出一个持刀的女子。" />
          <span class="ol-guide">按顺序写：时间地点 · 谁在场 · 依次发生什么 · 一两句关键台词 · 落在哪</span></label>
      </fieldset>
      <fieldset class="ol-fg"><legend>要点<small>AI 起草和审校逐条核对</small></legend>
        <div class="ol-f"><span class="lb">关键事件<small>按发生顺序，回车加下一条</small></span>
          <div class="ol-list" data-kind="keyEvents">
            <div v-for="(_, index) in draft.keyEvents" :key="'k' + index" class="ol-li beats"><span class="mk">{{ index + 1 }}</span>
              <textarea v-model="draft.keyEvents[index]" class="m-textarea" rows="1" placeholder="这一步发生什么" aria-label="关键事件"
                @keydown="onListKey($event, draft.keyEvents, index)" />
              <button type="button" class="ol-li-del" aria-label="删掉这一条" title="删掉这一条" @click="draft.keyEvents.splice(index, 1)"><V3Icon name="x" size="s" /></button></div>
          </div>
          <button type="button" class="ol-li-add" @click="addRow(draft.keyEvents, 'keyEvents')"><V3Icon name="plus" size="s" />加一个事件</button></div>
        <label class="ol-f"><span class="lb">章末落点<small>下一章从这里接</small></span>
          <textarea v-model="draft.endingState" class="m-textarea ol-grow end" aria-label="章末落点" /></label>
      </fieldset>
      <fieldset class="ol-fg"><legend>人物</legend>
        <label class="ol-f inline"><span class="lb">视角</span>
          <select v-model="draft.viewpointCharacterId" class="m-select" aria-label="视角人物"><option value="">不指定</option>
            <option v-for="person in characters" :key="person.id" :value="person.id">{{ person.name }}</option></select></label>
        <div class="ol-f"><span class="lb">出场人物<small>点选</small></span>
          <div class="ol-people">
            <button v-for="person in characters" :key="person.id" type="button" class="ol-person"
              :aria-pressed="draft.castCharacterIds.includes(person.id) || draft.viewpointCharacterId === person.id" @click="toggleCast(person.id)">
              <i>{{ person.name.slice(0, 1) }}</i>{{ person.name }}</button>
            <button v-if="!adding" type="button" class="ol-person ol-new" @click="adding = { name: '', identity: '' }"><V3Icon name="plus" size="s" />新建人物</button>
          </div>
          <div v-if="adding" class="ol-add">
            <input v-model="adding.name" class="m-input" placeholder="姓名" aria-label="新人物姓名" @keydown.enter.prevent="!$event.isComposing && addPerson()">
            <input v-model="adding.identity" class="m-input" placeholder="一句话身份（可以不填）" aria-label="新人物身份" @keydown.enter.prevent="!$event.isComposing && addPerson()">
            <button type="button" class="m-btn xs ghost" :disabled="addingBusy" @click="adding = undefined">取消</button>
            <button type="button" class="m-btn xs pri" :disabled="addingBusy || !adding.name.trim()" :aria-busy="addingBusy" @click="addPerson">{{ addingBusy ? '正在建…' : '加进本章' }}</button>
            <p class="ol-note">先写后补：只建一张有名字的人物卡，资料以后在典籍或人物卡里补。</p>
          </div></div>
      </fieldset>
      <fieldset class="ol-fg"><legend>约束<small>可以不填</small></legend>
        <div class="ol-f"><span class="lb">必须发生</span>
          <div class="ol-list" data-kind="mustHappen">
            <div v-for="(_, index) in draft.mustHappen" :key="'m' + index" class="ol-li must"><span class="mk" />
              <textarea v-model="draft.mustHappen[index]" class="m-textarea" rows="1" placeholder="写正文时一定要出现的情节或细节" aria-label="必须发生"
                @keydown="onListKey($event, draft.mustHappen, index)" />
              <button type="button" class="ol-li-del" aria-label="删掉这一条" title="删掉这一条" @click="draft.mustHappen.splice(index, 1)"><V3Icon name="x" size="s" /></button></div>
          </div>
          <button type="button" class="ol-li-add" @click="addRow(draft.mustHappen, 'mustHappen')"><V3Icon name="plus" size="s" />加一条</button></div>
        <div class="ol-f"><span class="lb">暂缓揭露<small>写出来会被审校指出</small></span>
          <div class="ol-list" data-kind="withheld">
            <div v-for="(reveal, index) in draft.withheldReveals" :key="'w' + index" class="ol-li hold"><span class="mk"><V3Icon name="shield" size="s" /></span>
              <textarea v-model="reveal.content" class="m-textarea" rows="1" placeholder="先不让读者知道的事" aria-label="暂缓揭露" />
              <button type="button" class="ol-li-del" aria-label="删掉这一条" title="删掉这一条" @click="draft.withheldReveals.splice(index, 1)"><V3Icon name="x" size="s" /></button>
              <span class="ol-until">到第<input v-model.number="reveal.untilChapterNumber" class="m-input" type="number" :min="chapterNumber + 1" aria-label="从第几章起可以写出">章才写出</span></div>
          </div>
          <button type="button" class="ol-li-add" @click="draft.withheldReveals.push({ content: '', untilChapterNumber: chapterNumber + 3 })"><V3Icon name="plus" size="s" />加一条</button></div>
      </fieldset>
      <div class="ol-form-bar"><button type="button" class="m-btn sm" :disabled="busy" @click="draft = undefined">取消</button>
        <button type="submit" class="m-btn sm zhu" :disabled="busy || !draft.plot.trim()">保存</button></div>
    </form>

    <template v-else>
      <div v-if="view" class="ol-head"><div class="t"><h3>第 {{ chapterNumber }} 章 · {{ chapterTitleForDisplay(view.title, chapterNumber - 1) }}</h3>
        <small><span class="m-tag qing">起草、续写、审校都用这一版</span></small></div>
        <div class="ol-acts"><slot name="actions" /><button type="button" class="m-btn xs" @click="startEdit"><V3Icon name="edit" size="s" />{{ view.outline ? '编辑' : '补成细纲' }}</button>
          <button type="button" class="m-btn xs" :disabled="generating" :aria-busy="generating" @click="generate"><V3Icon name="spark" size="s" />{{ aiLabel }}</button>
          <button v-if="generating" type="button" class="m-btn xs ghost" @click="stop">停止</button></div></div>
      <div v-else class="ol-empty">第 {{ chapterNumber }} 章还没有细纲。<br>{{ aiMode === '按正文整理' ? '可以手写，或让 AI 按已写的正文整理一份候选。' : '可以先写正文，以后再补；也可以现在手写，或让 AI 写一份候选。' }}
        <div class="ol-acts center"><slot name="actions" /><button type="button" class="m-btn sm" @click="startEdit"><V3Icon name="edit" size="s" />手写细纲</button>
          <button type="button" class="m-btn sm" :disabled="generating" :aria-busy="generating" @click="generate"><V3Icon name="spark" size="s" />{{ aiLabel }}</button>
          <button v-if="generating" type="button" class="m-btn sm ghost" @click="stop">停止</button></div>
      </div>
      <div v-for="candidate in candidates" :key="candidate.id" class="ol-cand">
        <div><V3Icon name="spark" size="s" />{{ candidate.source === 'breakdown' ? '拆书带来的本章细纲' : 'AI 写的本章细纲' }} · 候选，采纳后才用于起草</div>
        <b class="ol-cand-title">{{ candidate.title }}</b>
        <section class="ol-sec"><h4>剧情</h4><p class="ol-plot">{{ candidate.outline.plot }}</p></section>
        <section v-if="candidate.outline.keyEvents.length" class="ol-sec"><h4>关键事件</h4>
          <ol class="ol-steps"><li v-for="(item, index) in candidate.outline.keyEvents" :key="index">{{ item }}</li></ol></section>
        <section v-if="candidate.outline.endingState" class="ol-sec"><h4>章末落点</h4><p>{{ candidate.outline.endingState }}</p></section>
        <p v-if="candidatePeople(candidate)" class="ol-note">{{ candidatePeople(candidate) }}</p>
        <div class="ol-acts end"><button type="button" class="m-btn xs" :disabled="busy" @click="discard(candidate.id)">不用</button>
          <button type="button" class="m-btn xs zhu" :disabled="busy" @click="adopt(candidate)">{{ view?.outline ? '采纳，替换本章细纲' : '采纳' }}</button></div>
      </div>
      <template v-if="view">
        <section class="ol-sec"><h4>{{ view.fromGoal ? '章节目标' : '剧情' }}<span class="sp" /><small class="ol-count">{{ view.plot.length }} 字</small></h4><p class="ol-plot">{{ view.plot || '（还没写剧情）' }}</p></section>
        <section v-if="view.keyEvents.length" class="ol-sec"><h4>关键事件</h4><ol class="ol-steps"><li v-for="(item, index) in view.keyEvents" :key="index">{{ item }}</li></ol></section>
        <section v-if="view.endingState" class="ol-sec"><h4>章末落点</h4><p class="ol-end">{{ view.endingState }}</p></section>
        <section v-if="view.outline" class="ol-sec"><h4>视角与出场人物<span class="sp" /><small class="ol-hint">点人物看截至本章开始前知道什么</small></h4>
          <div class="ol-people">
            <button v-for="person in castPeople" :key="person.id" type="button" class="ol-person" :class="{ pov: person.id === view.outline.viewpointCharacterId }"
              @click="emit('person', person.id)"><i>{{ person.name.slice(0, 1) }}</i>{{ person.name }}<b v-if="person.id === view.outline.viewpointCharacterId">视角</b></button>
            <span v-if="!castPeople.length" class="ol-note">没有指定。</span>
          </div></section>
        <section v-if="view.outline?.mustHappen.length" class="ol-sec"><h4>必须发生</h4><div v-for="(item, index) in view.outline.mustHappen" :key="index" class="ol-must">{{ item }}</div></section>
        <section v-if="reveals.length" class="ol-sec"><h4><V3Icon name="shield" size="s" />暂缓揭露 <small class="ol-hint">写出来会被审校指出具体段落</small></h4>
          <div v-for="(item, index) in reveals" :key="index" class="ol-hold">{{ item.content }}<small>{{ item.until ? `第 ${item.until} 章前不写出` : '前面章节定下的' }}</small></div></section>
        <section v-if="prevEnding || nextOpening" class="ol-sec"><h4>前后章</h4><div class="ol-near">
          <div v-if="prevEnding"><b>上一章落点</b>{{ prevEnding }}</div>
          <div v-if="nextOpening"><b>下一章开场</b>{{ nextOpening }}</div></div></section>
        <p class="ol-note">复制、导出小说只取正文，不带细纲。</p>
      </template>
    </template>

    <section v-if="!draft" class="ol-sec ol-threads"><h4>本章的情节线与伏笔<span class="sp" /><button type="button" class="m-link" @click="emit('board')">全书看 →</button></h4>
      <div v-for="item in threads" :key="item.kind + item.id" class="ol-thread" :class="item.kind">
        <span class="k">{{ threadLabel(item) }}</span>
        <span class="t"><b>{{ item.title }}</b>{{ item.detail }}</span>
        <button v-if="item.must && view?.outline" type="button" class="m-btn xs ghost" :disabled="busy || view.outline.mustHappen.includes(item.must)"
          @click="addMust(item.must)">{{ view.outline.mustHappen.includes(item.must) ? '已写进' : '写进必须发生' }}</button>
      </div>
      <p v-if="!threads.length" class="ol-note">本章没有计划中的情节线节点或伏笔。</p>
    </section>
    <slot name="footer" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { ChapterOutline, ChapterOutlineReveal, Novel } from '@/types/novel'
import V3Icon from '@/v3/components/V3Icon.vue'
import { useMessage } from '@/v3/feedback'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { useNovelStore } from '@/stores/novel'
import { effectiveSinglePlan, effectiveWithheldReveals } from '@/services/chapterOutline'
import { errorText } from '@/services/userFacingError'
import { chapterTitleForDisplay } from '@/v3/write/chapterNumber'
import { chapterThreads, type ChapterThread } from '@/services/chapterThreads'
import type { ChapterOutlineCandidate } from '@/types/reconstruction'
import { findOutlineRun, generateOutlineCandidate } from './outlineGeneration'

const props = defineProps<{ novel: Novel; chapterNumber: number }>()
const emit = defineEmits<{ person: [characterId: string]; 'go-chapter': [chapterNumber: number]; board: [] }>()
const workspace = useReconstructionWorkspaceStore()
const novels = useNovelStore()
const message = useMessage()

interface Draft { title: string; plot: string; keyEvents: string[]; endingState: string; viewpointCharacterId: string
  castCharacterIds: string[]; mustHappen: string[]; withheldReveals: ChapterOutlineReveal[] }
const draft = ref<Draft>()
const busy = ref(false)
watch(() => props.chapterNumber, () => { draft.value = undefined })

const singlePlan = (number: number) => effectiveSinglePlan(props.novel, number)
const plan = computed(() => singlePlan(props.chapterNumber))
const chapter = computed(() => props.novel.chapters.find(item => item.chapterIndex === props.chapterNumber - 1))
const characters = computed(() => props.novel.characters)
/** 有细纲按细纲显示；旧作品只有章纲时按章纲的概要和要点显示，编辑时补成细纲。 */
const view = computed(() => {
  const current = plan.value
  if (!current) return undefined
  const outline = current.outline
  const fromGoal = !outline && !current.summary?.trim() && !!current.objective?.trim()
  return { title: current.title, outline, fromGoal, plot: fromGoal ? current.objective : outline?.plot ?? current.summary ?? '',
    keyEvents: outline?.keyEvents ?? current.beats, endingState: outline?.endingState ?? '' }
})
const castPeople = computed(() => {
  const outline = view.value?.outline
  if (!outline) return []
  const ids = [...new Set([outline.viewpointCharacterId, ...outline.castCharacterIds].filter(Boolean))]
  return ids.map(id => characters.value.find(person => person.id === id)).filter(person => !!person)
})
const reveals = computed(() => {
  const own = view.value?.outline?.withheldReveals || []
  const inherited = effectiveWithheldReveals(props.novel, props.chapterNumber).filter(text => !own.some(item => item.content === text))
  return [...own.map(item => ({ content: item.content, until: item.untilChapterNumber })), ...inherited.map(content => ({ content, until: 0 }))]
})
const firstSentence = (text: string) => text.split(/(?<=[。！？])/)[0]?.trim() || ''
const prevEnding = computed(() => singlePlan(props.chapterNumber - 1)?.outline?.endingState || '')
const nextOpening = computed(() => {
  const outline = singlePlan(props.chapterNumber + 1)?.outline
  return outline ? outline.mustHappen[0] || firstSentence(outline.plot) : ''
})
const candidates = computed(() => workspace.getChapterOutlineCandidates(props.novel.id)
  .filter(item => item.status === 'pending' && item.chapterNumber === props.chapterNumber))
const threads = computed(() => chapterThreads(props.novel, props.chapterNumber))
function threadLabel(item: ChapterThread) {
  return ({ arc: '情节线 · 本章', 'arc-soon': `情节线 · 第 ${item.at} 章`, hint: '伏笔 · 计划本章', 'hint-late': `伏笔 · 超期（原计划第 ${item.at} 章）` })[item.kind]
}
/** 有正文就按正文整理，有细纲就重写一版，都没有就新写；和生成时的判断一致。 */
const aiMode = computed(() => chapter.value?.content.trim() ? '按正文整理' : plan.value?.outline ? '重写' : '写')
/** 本章正在生成：单章时写「AI 正在重写…」，整阶段排时写进度。 */
const aiRun = computed(() => findOutlineRun(props.novel.id, props.chapterNumber))
const generating = computed(() => !!aiRun.value)
const aiLabel = computed(() => {
  const run = aiRun.value
  if (run?.stageId) return `AI 正在排本阶段（${run.done + 1}/${run.chapters.length}）…`
  return run ? `AI 正在${aiMode.value}…` : aiMode.value === '写' ? 'AI 写本章细纲' : `AI ${aiMode.value}`
})
const generate = () => generateOutlineCandidate(props.novel.id, props.chapterNumber)
const stop = () => aiRun.value!.controller.abort()
function candidatePeople(candidate: ChapterOutlineCandidate) {
  const name = (id: string) => characters.value.find(person => person.id === id)?.name
  const pov = candidate.outline.viewpointCharacterId && name(candidate.outline.viewpointCharacterId)
  const cast = candidate.outline.castCharacterIds.map(name).filter(Boolean)
  return [pov ? `视角：${pov}` : '', cast.length ? `出场：${cast.join('、')}` : ''].filter(Boolean).join(' · ')
}
const openingChecks = computed(() => workspace.getOutlineOpeningChecks(props.novel.id).filter(item => item.chapterNumber === props.chapterNumber))

function startEdit() {
  const current = view.value
  const outline = current?.outline
  draft.value = { title: current?.title || chapter.value?.title || '', plot: current?.plot || '', keyEvents: [...(current?.keyEvents || [])],
    endingState: current?.endingState || '', viewpointCharacterId: outline?.viewpointCharacterId || '',
    castCharacterIds: [...(outline?.castCharacterIds || [])], mustHappen: [...(outline?.mustHappen || [])],
    withheldReveals: (outline?.withheldReveals || []).map(item => ({ ...item })) }
}
function toggleCast(id: string) {
  const list = draft.value!.castCharacterIds
  const at = list.indexOf(id)
  if (at >= 0) list.splice(at, 1)
  else list.push(id)
}
/** 手写细纲时新建人物：只要名字就建卡，建好直接加进本章出场。 */
const adding = ref<{ name: string; identity: string }>()
const addingBusy = ref(false)
watch(draft, value => { if (!value) adding.value = undefined })
async function addPerson() {
  const value = adding.value!
  if (!value.name.trim() || addingBusy.value) return
  addingBusy.value = true
  try {
    const person = await novels.addCharacter(props.novel.id, { name: value.name.trim(), identity: value.identity.trim(), firstAppearChapter: props.chapterNumber - 1 })
    draft.value?.castCharacterIds.push(person.id)
    adding.value = undefined
    message.success(`已建人物卡「${person.name}」，加进了本章出场`)
  } catch (cause) { message.error(errorText(cause, String(cause))) }
  finally { addingBusy.value = false }
}
function focusRow(kind: string, index: number) {
  void nextTick(() => document.querySelectorAll<HTMLTextAreaElement>(`.ol-list[data-kind="${kind}"] textarea`)[index]?.focus())
}
function addRow(list: string[], kind: string) { list.push(''); focusRow(kind, list.length - 1) }
/** 回车在下面加一条，空行上退格删掉这一条；输入法组字时不处理。 */
function onListKey(event: KeyboardEvent, list: string[], index: number) {
  if (event.isComposing) return
  const kind = (event.target as HTMLElement).closest<HTMLElement>('.ol-list')!.dataset.kind!
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault(); list.splice(index + 1, 0, ''); focusRow(kind, index + 1)
  } else if (event.key === 'Backspace' && !list[index]) {
    event.preventDefault(); list.splice(index, 1); focusRow(kind, Math.max(0, index - 1))
  }
}
async function run(action: () => Promise<unknown>, done: string) {
  busy.value = true
  try { await action(); message.success(done); return true }
  catch (cause) { message.error(errorText(cause, String(cause))); return false }
  finally { busy.value = false }
}
async function save() {
  const value = draft.value!
  const clean = (list: string[]) => list.map(item => item.trim()).filter(Boolean)
  const outline: ChapterOutline = { plot: value.plot.trim(), keyEvents: clean(value.keyEvents), endingState: value.endingState.trim(),
    viewpointCharacterId: value.viewpointCharacterId || undefined,
    castCharacterIds: [...new Set([value.viewpointCharacterId, ...value.castCharacterIds].filter(Boolean))],
    mustHappen: clean(value.mustHappen),
    withheldReveals: value.withheldReveals.map(item => ({ content: item.content.trim(), untilChapterNumber: item.untilChapterNumber }))
      .filter(item => item.content) }
  const before = plan.value
  const endingChanged = !!before?.outline && before.outline.endingState !== outline.endingState
  const ok = await run(() => workspace.saveChapterOutline(props.novel.id, { planId: before?.id, chapterNumber: props.chapterNumber,
    title: value.title.trim() || chapter.value?.title || `第 ${props.chapterNumber} 章`, outline, expectedUpdatedAt: before?.updatedAt }),
  endingChanged && singlePlan(props.chapterNumber + 1)
    ? `已保存。第 ${props.chapterNumber + 1} 章的开场依赖本章落点，已提示核对`
    : '已保存，起草、续写和审校将使用这一版')
  if (ok) draft.value = undefined
}
function addMust(text: string) {
  const current = plan.value!, outline = current.outline!
  return run(() => workspace.saveChapterOutline(props.novel.id, { planId: current.id, chapterNumber: props.chapterNumber, title: current.title,
    outline: { ...outline, mustHappen: [...outline.mustHappen, text] }, expectedUpdatedAt: current.updatedAt }), '已写进本章「必须发生」')
}
function adopt(candidate: ChapterOutlineCandidate) {
  const before = plan.value?.outline
  return run(() => workspace.adoptChapterOutlineCandidates(props.novel.id, [candidate.id]),
    before && before.endingState !== candidate.outline.endingState && singlePlan(props.chapterNumber + 1)
      ? `已采纳。第 ${props.chapterNumber + 1} 章的开场依赖本章落点，已提示核对`
      : '已采纳，起草、续写和审校将使用这一版')
}
const discard = (id: string) => run(() => workspace.discardChapterOutlineCandidates(props.novel.id, [id]), '这份候选不用了')
const dismissCheck = (fromPlanId: string) => run(() => workspace.dismissOutlineOpeningCheck(props.novel.id, props.chapterNumber, fromPlanId), '已核对')
</script>

<style scoped>
.ol-panel { display: grid; gap: 14px; }
/* 右栏窄时按钮换到标题下一行，标题不被挤成一两个字宽 */
.ol-head { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; }
.ol-head .t { flex: 1 1 220px; min-width: 0; }
.ol-head h3 { margin: 0; font: 600 16px/1.4 var(--f-serif); color: var(--ink); }
.ol-head small { display: block; margin-top: 4px; }
.ol-acts { display: flex; flex-wrap: wrap; gap: 6px; }
.ol-acts.end { justify-content: flex-end; }
.ol-acts.center { justify-content: center; margin-top: 10px; }
.ol-thread { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 8px; align-items: center; padding: 7px 10px; border: 1px solid var(--line); border-left: 3px solid var(--qing); border-radius: 6px; background: var(--paper); }
.ol-thread.arc-soon { border-left-color: var(--line-2); }
.ol-thread.hint { border-left-color: var(--jin); }
.ol-thread.hint-late { border-left-color: var(--zhu); }
.ol-thread .k { grid-column: 1; color: var(--ink-3); font-size: 11px; }
.ol-thread.hint-late .k { color: var(--zhu); }
.ol-thread .t { grid-column: 1; min-width: 0; color: var(--ink-2); font-size: 13px; line-height: 1.5; }
.ol-thread .t b { margin-right: 6px; color: var(--ink); font-weight: 600; }
.ol-thread .m-btn { grid-column: 2; grid-row: 1 / span 2; }
.ol-threads h4 .m-link { font-size: 12px; font-weight: 400; letter-spacing: 0; }
.ol-sec { display: grid; gap: 6px; }
.ol-sec > h4 { display: flex; align-items: center; gap: 6px; margin: 0; font: 600 12px/1.4 var(--f-ui); color: var(--ink-3); letter-spacing: .06em; }
.ol-sec > h4 .sp { flex: 1; }
.ol-sec p, .ol-sec li { margin: 0; font: 13.5px/1.8 var(--f-serif); color: var(--ink); }
.ol-sec p.ol-plot, .ol-cand .ol-plot { white-space: pre-line; text-align: justify; line-height: 1.9; }
.ol-hint { font: 400 12px var(--f-ui); color: var(--ink-3); letter-spacing: 0; }
.ol-count { font: 400 11px var(--f-num); color: var(--ink-4); letter-spacing: 0; }
.ol-steps { list-style: none; margin: 0; padding: 0; counter-reset: step; }
.ol-steps li { position: relative; padding: 0 0 8px 30px; counter-increment: step; }
.ol-steps li::before { content: counter(step); position: absolute; left: 0; top: 2px; width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; background: var(--dai-solid); color: var(--on-solid); font: 600 11px/1 var(--f-num); }
.ol-steps li:not(:last-child)::after { content: ''; position: absolute; left: 9.5px; top: 24px; bottom: 2px; width: 1px; background: var(--line-2); }
.ol-steps li:last-child { padding-bottom: 0; }
.ol-end { padding: 8px 10px; border-left: 3px solid var(--zhu); border-radius: 0 6px 6px 0; background: var(--zhu-soft); }
.ol-must { display: flex; gap: 6px; align-items: baseline; font-size: 13px; color: var(--ink); }
.ol-must::before { content: '✓'; color: var(--qing); font-weight: 700; }
.ol-hold { display: flex; gap: 6px; align-items: baseline; padding: 6px 9px; border: 1px dashed var(--zi); border-radius: 6px; background: var(--zi-soft); color: var(--ink); font-size: 13px; }
.ol-hold small { margin-left: auto; color: var(--zi); white-space: nowrap; }
.ol-people { display: flex; flex-wrap: wrap; gap: 6px; }
.ol-person { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 9px 0 4px; border: 1px solid var(--line-2); border-radius: 13px; background: var(--panel); font-size: 12.5px; color: var(--ink-2); }
.ol-person:hover { border-color: var(--ink-3); color: var(--ink); }
.ol-person i { width: 19px; height: 19px; border-radius: 50%; display: grid; place-items: center; background: var(--dai-soft); color: var(--dai); font: 600 11px/1 var(--f-kai); font-style: normal; }
.ol-person.pov, .ol-person[aria-pressed="true"] { border-color: var(--zhu); color: var(--zhu); }
.ol-person.pov i, .ol-person[aria-pressed="true"] i { background: var(--zhu-solid); color: var(--on-solid); }
.ol-person.ol-new { border-style: dashed; color: var(--ink-3); padding-left: 8px; }
.ol-add { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; padding: 10px; border: 1px dashed var(--line-2); border-radius: var(--r-s); background: var(--panel); }
.ol-add .m-input { flex: 1 1 140px; min-width: 0; }
.ol-add .ol-note { flex-basis: 100%; }
.ol-person b { font-weight: 600; font-size: 10.5px; color: var(--zhu); }
.ol-near { display: grid; gap: 6px; }
.ol-near div { padding: 7px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); font-size: 12.5px; color: var(--ink-2); line-height: 1.7; }
.ol-near b { color: var(--ink); font-weight: 600; margin-right: 4px; }
.ol-impact { display: flex; gap: 8px; align-items: flex-start; padding: 9px 11px; border: 1px solid var(--jin); border-radius: 8px; background: var(--jin-soft); color: var(--ink); font-size: 12.5px; line-height: 1.7; }
.ol-impact > :first-child { color: var(--jin); margin-top: 3px; flex: none; }
.ol-impact b { display: block; }
.ol-impact .ol-acts { margin-top: 6px; }
.ol-cand { padding: 10px 12px; border: 1px dashed var(--zhu); border-radius: 10px; background: var(--zhu-soft); display: grid; gap: 8px; text-align: left; }
.ol-cand > div:first-child { display: flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--zhu); font-weight: 600; }
.ol-cand-title { font: 600 14px/1.5 var(--f-serif); color: var(--ink); }
.ol-empty { display: grid; gap: 10px; padding: 18px 14px; border: 1px dashed var(--line-2); border-radius: 10px; text-align: center; color: var(--ink-3); font-size: 13px; line-height: 1.8; }
.ol-note { margin: 0; font-size: 12px; color: var(--ink-3); line-height: 1.7; }
.ol-form { display: grid; gap: 14px; }
.ol-form textarea { width: 100%; field-sizing: content; resize: none; }
.ol-form textarea.ol-grow { min-block-size: calc(3lh + 14px); max-block-size: calc(16lh + 14px); }
.ol-form textarea.ol-grow.end { min-block-size: calc(2lh + 14px); border-left: 3px solid var(--zhu); background: var(--zhu-soft); }
.ol-fg { display: grid; gap: 10px; margin: 0; padding: 12px 0 0; border: 0; border-top: 1px solid var(--line); min-width: 0; }
.ol-fg legend { float: left; width: 100%; padding: 0; margin-bottom: 2px; font: 600 12px/1.4 var(--f-ui); color: var(--ink-2); letter-spacing: .06em; }
.ol-fg legend small, .ol-f .lb small { margin-left: 6px; font: 400 11.5px var(--f-ui); color: var(--ink-4); letter-spacing: 0; }
.ol-f { display: grid; gap: 5px; min-width: 0; }
.ol-f .lb { display: flex; align-items: baseline; font: 600 12px/1.4 var(--f-ui); color: var(--ink-3); }
.ol-f .lb .sp { flex: 1; }
.ol-f.inline { grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 10px; }
.ol-f.inline select { width: auto; min-width: 8em; justify-self: start; }
.ol-guide { font-size: 11.5px; color: var(--ink-4); }
.ol-list { display: grid; gap: 6px; }
.ol-li { display: grid; grid-template-columns: 22px minmax(0, 1fr) 24px; gap: 4px 6px; align-items: start; }
.ol-li .mk { display: grid; place-items: center; width: 22px; height: 22px; margin-top: 5px; border-radius: 50%; font: 600 11.5px/1 var(--f-num); }
.ol-li.beats .mk { background: var(--dai-solid); color: var(--on-solid); }
.ol-li.must .mk { background: var(--qing-soft); color: var(--qing); }
.ol-li.must .mk::before { content: '✓'; font-weight: 700; }
.ol-li.hold .mk { background: var(--zi-soft); color: var(--zi); }
.ol-li.hold textarea { border-style: dashed; border-color: var(--zi); }
.ol-li-del { display: grid; place-items: center; width: 24px; height: 24px; margin-top: 4px; border-radius: 6px; color: var(--ink-4); opacity: 0; }
.ol-li:hover .ol-li-del, .ol-li:focus-within .ol-li-del, .ol-li-del:focus-visible { opacity: 1; }
.ol-li-del:hover { background: var(--panel-2); color: var(--zhu); }
.ol-until { grid-column: 2; display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--zi); }
.ol-until input { width: 4.5em; height: 24px; padding: 2px 6px; font: 12px var(--f-num); }
.ol-li-add { justify-self: start; display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 9px; border: 1px dashed var(--line-2); border-radius: 13px; color: var(--ink-3); font-size: 12px; }
.ol-li-add:hover { border-color: var(--ink-3); color: var(--ink); }
.ol-form-bar { position: sticky; bottom: 0; z-index: 1; display: flex; justify-content: flex-end; gap: 6px; padding: 10px 0 4px; border-top: 1px solid var(--line); background: var(--paper); }
</style>
