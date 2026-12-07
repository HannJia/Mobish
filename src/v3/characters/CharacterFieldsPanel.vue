<template>
  <section class="fields-panel" aria-label="本书人物资料栏" :aria-busy="busy">
    <header class="fields-head">
      <b>本书人物资料栏</b><small>只影响这本书；隐藏的栏原有内容保留，不发给 AI</small>
      <button type="button" class="m-ibtn" aria-label="收起资料栏设置" @click="emit('close')"><V3Icon name="x" size="s" /></button>
    </header>
    <div class="fields-switch">
      <V3Switch :value="!settings.hideAvatars" :disabled="busy" aria-label="本书人物显示头像" @update:value="setAvatars" />
      <span>本书人物显示头像</span><small>关掉后，列表和详情不显示图，只留名字</small>
    </div>
    <ol class="fields-rows">
      <li v-for="(row, index) in builtinRows" :key="row.key" :class="{ off: row.hidden }">
        <span class="n">{{ row.label }}</span>
        <small>{{ row.key === 'status' ? '必填，不能隐藏' : row.hidden ? '已隐藏 · 内容保留' : '内置' }}</small>
        <span class="acts">
          <button type="button" class="m-ibtn" :aria-label="`上移「${row.label}」`" title="上移" :disabled="busy || index === 0" @click="move(index, -1)"><V3Icon name="chevU" size="s" /></button>
          <button type="button" class="m-ibtn" :aria-label="`下移「${row.label}」`" title="下移" :disabled="busy || index === builtinRows.length - 1" @click="move(index, 1)"><V3Icon name="chevD" size="s" /></button>
          <button v-if="row.key !== 'status'" type="button" class="m-ibtn" :aria-label="`${row.hidden ? '显示' : '隐藏'}「${row.label}」`" :title="row.hidden ? '显示' : '隐藏'"
            :disabled="busy" @click="toggleHidden(row.key as HideableCharacterFieldKey)"><V3Icon :name="row.hidden ? 'eyeOff' : 'eye'" size="s" /></button>
          <span v-else class="acts-gap" aria-hidden="true" />
        </span>
      </li>
      <li v-for="field in settings.custom" :key="field.id" class="custom">
        <input class="m-input" :value="field.label" :maxlength="CUSTOM_FIELD_LABEL_MAX" :disabled="busy" aria-label="栏名"
          @blur="rename(field, $event)" @keydown.enter="finishRename">
        <V3Select :value="field.multiline ? 1 : 0" :options="lineOptions" :disabled="busy" :aria-label="`「${field.label}」单行还是多行`" @update:value="value => save({ custom: settings.custom.map(item => item.id === field.id ? { ...item, multiline: value === 1 } : item) })" />
        <span class="acts"><button type="button" class="m-ibtn" :aria-label="`删掉「${field.label}」栏`" title="删掉这一栏（已填的内容一起删）" :disabled="busy" @click="remove(field)"><V3Icon name="trash" size="s" /></button></span>
      </li>
    </ol>
    <footer class="fields-foot">
      <button type="button" class="m-btn sm" :disabled="busy || settings.custom.length >= CUSTOM_FIELD_LIMIT" @click="add"><V3Icon name="plus" size="s" />加一栏</button>
      <small v-if="busy" role="status">正在保存，要核对全书章节的审校，稍等几秒…</small>
      <small v-else>隐藏、改名或删掉已经填了内容的栏，会改变发给 AI 的人物资料，涉及这些人物的章节要重新审校。</small>
    </footer>
  </section>
</template>

<script setup lang="ts">
// 人物资料页右上角「资料栏」：本书一份设置。内置栏可隐藏、可上下移（「状态」不能隐藏），自定义栏可改名、换单行多行、删除，还有本书头像开关。
import { computed, ref } from 'vue'
import type { CharacterFieldSettings, CustomCharacterField, HideableCharacterFieldKey, Novel } from '@/types/novel'
import { CHARACTER_FIELDS, CUSTOM_FIELD_LABEL_MAX, CUSTOM_FIELD_LIMIT, characterFieldSettings } from '@/services/characterFields'
import { useNovelStore } from '@/stores/novel'
import { errorText } from '@/services/userFacingError'
import { useDialog, useMessage } from '@/v3/feedback'
import V3Icon from '@/v3/components/V3Icon.vue'
import V3Select from '@/v3/components/form/V3Select.vue'
import V3Switch from '@/v3/components/form/V3Switch.vue'

const props = defineProps<{ novel: Novel }>()
const emit = defineEmits<{ close: [] }>()
const novelStore = useNovelStore()
const msg = useMessage()
const dialog = useDialog()
const busy = ref(false)
const lineOptions = [{ label: '单行', value: 0 }, { label: '多行', value: 1 }]

const settings = computed(() => characterFieldSettings(props.novel.settings))
const builtinRows = computed(() => settings.value.order.map(key => ({
  key, label: CHARACTER_FIELDS.find(field => field.key === key)!.label, hidden: settings.value.hidden.includes(key as HideableCharacterFieldKey),
})))

async function save(change: Partial<CharacterFieldSettings>) {
  const next: CharacterFieldSettings = { ...settings.value, ...change }
  if (!next.hideAvatars) delete next.hideAvatars
  busy.value = true
  try { await novelStore.setCharacterFields(props.novel.id, next) }
  catch (error) { msg.error(errorText(error, '资料栏没保存上，请重试')) }
  finally { busy.value = false }
}
function setAvatars(show: boolean) { void save({ hideAvatars: show ? undefined : true }) }
function move(index: number, step: number) {
  const order = [...settings.value.order]
  order.splice(index + step, 0, ...order.splice(index, 1))
  void save({ order })
}
function toggleHidden(key: HideableCharacterFieldKey) {
  const hidden = settings.value.hidden
  void save({ hidden: hidden.includes(key) ? hidden.filter(item => item !== key) : [...hidden, key] })
}
function add() {
  void save({ custom: [...settings.value.custom, { id: 'field-' + crypto.randomUUID(), label: '新栏', multiline: false }] })
}
function finishRename(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  const input = event.currentTarget as HTMLInputElement
  input.blur()
}
function rename(field: CustomCharacterField, event: FocusEvent) {
  const input = event.target as HTMLInputElement
  const label = input.value.trim()
  if (!label) { input.value = field.label; msg.warning('栏名不能为空'); return }
  input.value = label
  if (label !== field.label) void save({ custom: settings.value.custom.map(item => item.id === field.id ? { ...item, label } : item) })
}
function remove(field: CustomCharacterField) {
  const drop = () => save({ custom: settings.value.custom.filter(item => item.id !== field.id) })
  const filled = props.novel.characters.filter(character => character.customFields?.[field.id]).length
  if (!filled) { void drop(); return }
  dialog.warning({ title: `删掉「${field.label}」这一栏`, content: `已有 ${filled} 个人物填了这一栏，删掉后这些内容一起删除，不能恢复。`,
    positiveText: '删掉', negativeText: '保留', onPositiveClick: () => { void drop() } })
}
</script>

<style scoped>
.fields-panel { display: grid; gap: 12px; max-width: 620px; margin: 0 0 16px auto; padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); box-shadow: var(--shadow-1); }
.fields-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
.fields-head b { font: 600 15px var(--f-serif); color: var(--ink); }
.fields-head small { color: var(--ink-3); font-size: 12px; }
.fields-head .m-ibtn { margin-left: auto; align-self: center; }
.fields-switch { display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 2px 10px; padding: 8px 10px; border-radius: var(--r-s); background: var(--panel); font-size: 13px; color: var(--ink); }
.fields-switch small { grid-column: 2; color: var(--ink-3); font-size: 12px; }
.fields-rows { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
.fields-rows li { display: flex; align-items: center; gap: 8px; min-height: 38px; padding: 3px 6px 3px 10px; border: 1px solid var(--line); border-radius: var(--r-s); background: var(--paper); }
.fields-rows .n { min-width: 48px; font-size: 13.5px; color: var(--ink); }
.fields-rows small { color: var(--ink-4); font-size: 12px; }
.fields-rows li.off .n { color: var(--ink-4); text-decoration: line-through; }
.fields-rows .m-input { flex: 1 1 auto; min-width: 0; height: 30px; }
.fields-rows .m-select { flex: none; width: 84px; height: 30px; }
.acts { display: flex; gap: 2px; margin-left: auto; }
.acts-gap { width: 30px; }
.fields-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.fields-foot small { flex: 1 1 240px; color: var(--ink-3); font-size: 12px; line-height: 1.6; }
</style>
