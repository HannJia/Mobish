<template>
  <section class="world" aria-label="世界设定">
    <div class="world-main">
      <p class="world-intro">全书通用的背景都在这里，点进去就能改。写正文时 AI 会参考，审校和对话也会用到。只想自己知道的答案，写进<router-link class="m-link" :to="{ path: '/plan/' + novel.id, query: { view: 'outline' } }">总纲页的保密设定</router-link>。</p>

      <div v-if="changedElsewhere" class="world-notice" role="status">
        <span>这些设定刚在别处改过，你这里还有没保存的修改。先把要留的内容记下来，再载入最新内容。</span>
        <button type="button" class="m-btn xs" @click="reset">载入最新内容</button>
      </div>

      <section class="world-card m-panel" aria-labelledby="world-background">
        <h2 id="world-background">世界背景</h2>
        <div class="m-form-grid">
          <V3Field v-for="item in backgroundFields" :key="item.key" :label="item.label" :span="item.span">
            <V3Input v-model:value="form[item.key]" type="textarea" :rows="1" :placeholder="item.placeholder" :disabled="saving" />
          </V3Field>
        </div>
      </section>

      <section class="world-card m-panel" aria-labelledby="world-power">
        <h2 id="world-power">力量体系</h2>
        <div class="m-form-grid">
          <V3Field v-for="item in powerFields" :key="item.key" :label="item.label" :span="item.span">
            <V3Input v-model:value="form[item.key]" type="textarea" :rows="1" :placeholder="item.placeholder" :disabled="saving" />
          </V3Field>
        </div>
      </section>

      <section class="world-card m-panel" aria-labelledby="world-rules">
        <h2 id="world-rules">规则与禁区</h2>
        <p class="world-hint">一行写一条。写正文和审校都会逐条遵守。</p>
        <div class="world-stack">
          <V3Field label="世界规则">
            <V3Input v-model:value="form.worldRules" type="textarea" :rows="3" :disabled="saving"
              :placeholder="hasForbidden ? '例如：灵力只能白天恢复' : '例如：灵力只能白天恢复。不能写进书里的内容也可以记在这里'" />
          </V3Field>
          <div v-if="extraRules.length" class="world-extra">
            <p>下面 {{ extraRules.length }} 条以前写过，但不在作品契约里，AI 现在不会参考：</p>
            <ul><li v-for="rule in extraRules" :key="rule">{{ rule }}</li></ul>
            <div class="world-extra-act">
              <button type="button" class="m-btn xs" :disabled="saving" @click="addExtraRules">加进世界规则</button>
              <span>不加的话，下次改世界规则并保存后，这几条就不再保留。</span>
            </div>
          </div>
          <V3Field v-if="hasForbidden" label="不能出现的内容">
            <V3Input v-model:value="form.forbiddenTopics" type="textarea" :rows="2" placeholder="例如：不写真实地名" :disabled="saving" />
          </V3Field>
        </div>
      </section>

      <section class="world-card m-panel" aria-labelledby="world-other">
        <h2 id="world-other">其他设定</h2>
        <V3Input v-model:value="form.otherSettings" type="textarea" :rows="3" aria-labelledby="world-other"
          placeholder="上面放不下的都可以写在这里，例如货币、历法、称呼习惯" :disabled="saving" />
      </section>

      <p v-if="backgroundLength > 800" class="world-hint">除规则外共 {{ backgroundLength.toLocaleString() }} 字。写正文时最多带 800～1,500 字（看模型能读多长），写得长的几项会截短，最要紧的写在每项开头。</p>

      <!-- 一直占着位置：保存后收起来的话，下面的链接会移到鼠标底下，双击「保存」就点进了知识库。 -->
      <div class="world-save" :class="{ on: dirty || saveError }" role="region" aria-label="保存世界设定">
        <div class="world-save-text">
          <p v-if="saveError" role="alert" class="world-error">{{ saveError }}</p>
          <p v-else-if="!dirty">没有未保存的修改。</p>
          <p v-else>有没保存的修改。{{ reviewedCount ? '保存后，审校过的章会标成可以重审，正文和定稿不变。' : '' }}</p>
        </div>
        <button type="button" class="m-btn" :disabled="saving || !dirty" @click="reset">放弃修改</button>
        <button type="button" class="m-btn pri" :disabled="saving || !dirty" :aria-busy="saving" @click="save">{{ saving ? '保存中…' : '保存' }}</button>
      </div>
    </div>

    <aside class="world-side" aria-labelledby="world-entries">
      <header class="world-side-head">
        <h2 id="world-entries">知识库里的设定</h2>
        <router-link class="m-link" :to="knowledgePath()">去知识库</router-link>
      </header>
      <p class="world-hint">本书挂载的知识库里，分类是世界观、势力、地点的条目。写到相关内容时 AI 会自己查。</p>
      <template v-for="group in entryGroups" :key="group.category">
        <h3>{{ group.category }} <span class="m-num">{{ group.entries.length }}</span></h3>
        <ul class="world-entries">
          <li v-for="item in group.entries.slice(0, shown[group.category] || PAGE)" :key="item.entry.id">
            <button type="button" @click="opened = item">
              <b>{{ item.entry.title || '未命名条目' }}</b>
              <small>{{ entryPreview(item.entry) || '暂无内容' }}</small>
              <span v-if="item.entry.visibility" class="m-tag jin">{{ visibilityLabel(item.entry.visibility) }}</span>
            </button>
          </li>
        </ul>
        <button v-if="group.entries.length > (shown[group.category] || PAGE)" type="button" class="m-btn sm ghost world-more"
          @click="shown[group.category] = (shown[group.category] || PAGE) + PAGE">再显示 {{ Math.min(PAGE, group.entries.length - (shown[group.category] || PAGE)) }} 条</button>
      </template>
      <div v-if="!entryGroups.length" class="m-empty"><b>还没有这类条目</b><p>在知识库里把条目分类设成世界观、势力或地点，再把知识库挂到本书，就会列在这里。</p></div>
    </aside>

    <V3Modal :show="!!opened" :title="opened?.entry.title || '未命名条目'" :description="opened ? `${opened.entry.category} · 知识库「${opened.base.name}」` : ''" size="wide"
      @update:show="opened = undefined">
      <p v-if="opened?.entry.visibility" class="world-hint">{{ visibilityLabel(opened.entry.visibility) }}</p>
      <div class="world-entry-text" v-html="opened?.entry.content.trim() ? renderMd(opened.entry.content) : '暂无内容。'" />
      <template #footer>
        <router-link v-if="opened" class="m-btn" :to="knowledgePath(opened)">去知识库修改</router-link>
        <button type="button" class="m-btn pri" @click="opened = undefined">关闭</button>
      </template>
    </V3Modal>
  </section>
</template>

<script setup lang="ts">
// 典籍「世界设定」：建书时写的背景、力量体系和规则放在一页，随时能看能改；旁边列出知识库里的同类条目。
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute } from 'vue-router'
import type { Novel } from '@/types/novel'
import type { CreationDraft } from '@/types/reconstruction'
import type { KBEntry, KnowledgeBase, KnowledgeVisibility } from '@/types/knowledge'
import { readWorldSettings, type WorldSettingsForm } from '@/services/worldSettings'
import { registerWindowCloseGuard } from '@/services/windowClose'
import { errorText } from '@/services/userFacingError'
import { renderMd } from '@/utils/markdown'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useNovelStore } from '@/stores/novel'
import { useDialog, useMessage } from '@/v3/feedback'
import { entryPreview } from '@/v3/knowledge/entryPreview'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Field from '@/v3/components/form/V3Field.vue'
import V3Input from '@/v3/components/form/V3Input.vue'

const props = defineProps<{ novel: Novel; draft?: CreationDraft }>()
const novels = useNovelStore(), knowledge = useKnowledgeStore(), route = useRoute()
const message = useMessage(), dialog = useDialog()

interface FieldView { key: Exclude<keyof WorldSettingsForm, 'forbiddenTopics'>; label: string; placeholder: string; span?: boolean }
const backgroundFields: FieldView[] = [
  { key: 'worldType', label: '世界类型', placeholder: '例如：架空古代港城' },
  { key: 'worldScale', label: '世界规模', placeholder: '例如：一城三岛' },
  { key: 'techLevel', label: '科技水平', placeholder: '例如：有火药，没有蒸汽机' },
  { key: 'socialStructure', label: '社会结构', placeholder: '例如：州府管城，船帮管港' },
  { key: 'factionConflicts', label: '势力对立', placeholder: '例如：船帮和盐商争码头，官府两头收钱', span: true },
]
const powerFields: FieldView[] = [
  { key: 'systemName', label: '体系名称', placeholder: '例如：潮汐引灵' },
  { key: 'combatStyleDesc', label: '战斗风格', placeholder: '例如：借水势，讲时机' },
  { key: 'levelHierarchy', label: '等级划分', placeholder: '例如：听潮、引潮、镇潮三境', span: true },
  { key: 'auxiliarySystems', label: '辅助体系', placeholder: '例如：炼器、阵法', span: true },
]

const saved = computed(() => readWorldSettings(props.novel, props.draft))
const form = reactive<WorldSettingsForm>({ ...saved.value.form })
/** 开始编辑时读到的内容：保存时用它核对，别处改过就不覆盖。 */
const baseline = ref<WorldSettingsForm>({ ...saved.value.form })
const saving = ref(false), saveError = ref('')
const text = (value: WorldSettingsForm) => JSON.stringify(value)
const dirty = computed(() => text(form) !== text(baseline.value))
const changedElsewhere = computed(() => !saving.value && dirty.value && text(saved.value.form) !== text(baseline.value))
const hasForbidden = computed(() => form.forbiddenTopics !== undefined)
const extraRules = computed(() => {
  const written = new Set(form.worldRules.split('\n').map(line => line.trim()))
  return saved.value.extraRules.filter(rule => !written.has(rule))
})
const backgroundLength = computed(() => [...backgroundFields, ...powerFields].reduce((sum, item) => sum + form[item.key].trim().length, form.otherSettings.trim().length))
const reviewedCount = computed(() => props.novel.chapters.filter(chapter => chapter.contentReviewSignature).length)

function reset() {
  baseline.value = { ...saved.value.form }
  Object.assign(form, saved.value.form)
  saveError.value = ''
}
watch(() => text(saved.value.form), () => { if (!dirty.value && !saving.value) reset() })

function addExtraRules() {
  form.worldRules = [form.worldRules.trimEnd(), ...extraRules.value].filter(Boolean).join('\n')
}

async function save() {
  if (saving.value || !dirty.value) return
  saving.value = true
  saveError.value = ''
  try {
    await novels.saveWorldSettings(props.novel.id, { ...form }, { ...baseline.value })
    reset()
    message.success('世界设定已保存。')
  } catch (cause) {
    saveError.value = errorText(cause, '没有保存成功，请再试一次。')
  } finally { saving.value = false }
}

const CATEGORIES = ['世界观', '势力', '地点'], PAGE = 30
interface EntryView { base: KnowledgeBase; entry: KBEntry }
const opened = ref<EntryView>()
const shown = reactive<Record<string, number>>({})
const entryGroups = computed(() => {
  const mounted = new Set(props.novel.knowledgeBaseIds || [])
  const entries = knowledge.knowledgeBases.filter(base => mounted.has(base.id)).flatMap(base => base.entries.map(entry => ({ base, entry })))
  return CATEGORIES.map(category => ({ category, entries: entries.filter(item => item.entry.category === category) })).filter(group => group.entries.length)
})
function visibilityLabel(visibility: KnowledgeVisibility) {
  return visibility.mode === 'never' ? '只给你看，不发给 AI' : `第 ${visibility.chapter} 章起给 AI 参考`
}
function knowledgePath(item?: EntryView) {
  return { path: '/knowledge/' + props.novel.id, query: { ...(item ? { base: item.base.id, entry: item.entry.id } : {}), returnTo: route.fullPath } }
}

function confirmLeave() {
  if (!dirty.value) return true
  return new Promise<boolean>(resolve => dialog.warning({
    title: '世界设定还没保存', content: '离开后，这次的修改会丢掉。',
    positiveText: '不保存，离开', negativeText: '继续编辑',
    onPositiveClick: () => resolve(true), onNegativeClick: () => resolve(false), onClose: () => resolve(false), onMaskClick: () => resolve(false),
  }))
}
onBeforeRouteLeave(confirmLeave)
// 换页签只改网址参数，内容还在；换作品才会丢。
onBeforeRouteUpdate((to, from) => to.path === from.path || confirmLeave())
function protectDraft(event: BeforeUnloadEvent) {
  if (!dirty.value) return
  event.preventDefault()
  event.returnValue = ''
}
let unregisterClose: (() => void) | undefined
onMounted(() => {
  window.addEventListener('beforeunload', protectDraft)
  unregisterClose = registerWindowCloseGuard(() => ({ dirty: dirty.value }))
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', protectDraft)
  unregisterClose?.()
})
</script>

<style scoped>
.world { display: grid; grid-template-columns: minmax(0, 1fr) 320px; align-items: start; gap: 18px; }
.world-main { display: grid; gap: 14px; min-width: 0; }
.world-intro, .world-hint { margin: 0; color: var(--ink-3); font-size: 13px; line-height: 1.7; }
.world-intro .m-link { display: inline; font-size: inherit; }
.world h2 { margin: 0; font: 600 16px var(--f-serif); }
.world-card { display: grid; gap: 12px; padding: 16px 18px 18px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); }
.world-stack { display: grid; gap: 12px; }.world-stack :deep(.m-field) { margin-bottom: 0; }
/* 设定常有好几行，跟着内容长高，看的时候不用在小框里滚。 */
.world :deep(.m-textarea) { field-sizing: content; min-height: 36px; max-height: 420px; resize: none; line-height: 1.7; }
.world-notice, .world-extra { display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-radius: var(--r-m); background: var(--jin-soft); color: var(--ink-2); font-size: 13px; line-height: 1.7; }
.world-notice .m-btn { flex: none; }
.world-extra { display: grid; gap: 6px; }.world-extra p { margin: 0; }.world-extra ul { margin: 0; padding-left: 18px; overflow-wrap: anywhere; }
.world-extra-act { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.world-save { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); }
.world-save.on { position: sticky; bottom: 0; z-index: 2; border-color: var(--line-2); box-shadow: var(--shadow-2); }.world-save:not(.on) p { color: var(--ink-3); }
.world-save-text { flex: 1; min-width: 0; font-size: 13px; line-height: 1.6; color: var(--ink-2); }.world-save-text p { margin: 0; }.world-save .world-error { color: var(--zhu); }.world-save .m-btn { flex: none; }
.world-side { display: grid; gap: 10px; min-width: 0; padding: 16px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--panel); }
.world-side-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.world-side h3 { margin: 6px 0 0; color: var(--ink-3); font: 600 13px var(--f-ui); }.world-side h3 span { font-weight: 400; }
.world-entries { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.world-entries button { display: grid; justify-items: start; gap: 3px; width: 100%; padding: 9px 11px; border: 1px solid var(--line); border-radius: var(--r-s); background: var(--paper); text-align: left; }
.world-entries button:hover { border-color: var(--line-2); background: var(--hover); }
.world-entries b { font: 600 14px var(--f-serif); color: var(--ink); overflow-wrap: anywhere; }
.world-entries small { display: -webkit-box; overflow: hidden; color: var(--ink-3); font-size: 12px; line-height: 1.6; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow-wrap: anywhere; }
.world-more { justify-self: start; }
.world-entry-text { font: 15px/1.9 var(--f-serif); color: var(--ink); overflow-wrap: anywhere; }.world-entry-text :deep(:is(h1, h2, h3, h4, h5)) { margin: 14px 0 6px; font: 600 16px var(--f-serif); }.world-entry-text :deep(:is(p, ul, ol)) { margin: 0 0 8px; }
/* renderMd 的列表项不套 ul，项与项之间留着换行。 */
.world-entry-text :deep(li) { margin-left: 1.4em; }.world-entry-text :deep(li + br) { display: none; }
@media (max-width: 1040px) { .world { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 560px) { .world-save { flex-wrap: wrap; }.world-save-text { flex-basis: 100%; } }
</style>
