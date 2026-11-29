<template>
  <section class="term-pop" role="dialog" aria-label="插入专名" @keydown.esc.stop.prevent="emit('close')">
    <input ref="search" v-model="query" type="search" class="term-search" placeholder="搜人名、别称、地点、物品…" aria-label="搜索专名"
      role="combobox" aria-autocomplete="list" :aria-expanded="results.length > 0" :aria-controls="listId"
      :aria-activedescendant="results.length ? `${listId}-${active}` : undefined"
      @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)" @keydown.enter.prevent="pick(results[active])">
    <ul v-if="results.length" :id="listId" class="term-list" role="listbox" aria-label="专名">
      <li v-for="(term, index) in results" :id="`${listId}-${index}`" :key="term.text" role="option" :aria-selected="index === active"
        :class="{ on: index === active }" @mousedown.prevent="pick(term)" @mousemove="active = index">
        <span class="term-text">{{ term.text }}</span><span class="term-kind">{{ term.kind }}</span><small v-if="term.note">{{ term.note }}</small>
      </li>
    </ul>
    <p v-else class="term-empty">{{ terms.length ? '没有匹配的专名。' : '本书还没有人物、地点或物品资料，可先在人物资料或数据面板里添加。' }}</p>
    <p class="term-hint">↑↓ 选择 · Enter 插入到光标处 · Esc 关闭</p>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue'
import { searchCodexTerms, type CodexTerm } from './codexTerms'

const props = defineProps<{ terms: CodexTerm[] }>()
const emit = defineEmits<{ insert: [text: string]; close: [] }>()
const search = ref<HTMLInputElement | null>(null)
const query = ref('')
const active = ref(0)
const listId = useId()
const results = computed(() => searchCodexTerms(props.terms, query.value))
watch(query, () => { active.value = 0 })
onMounted(() => search.value?.focus())

function move(step: number) {
  if (results.value.length) active.value = (active.value + step + results.value.length) % results.value.length
}
function pick(term: CodexTerm | undefined) {
  if (term) emit('insert', term.text)
}
</script>

<style scoped>
.term-pop { position: absolute; bottom: calc(100% + 8px); left: 0; z-index: 30; width: min(340px, calc(100vw - 32px)); display: grid; gap: 8px;
  padding: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); box-shadow: var(--shadow-pop, 0 10px 30px rgba(0, 0, 0, .16)); }
.term-search { width: 100%; height: 34px; padding: 0 10px; border: 1px solid var(--line); border-radius: 7px; background: var(--paper, var(--panel)); color: var(--ink); font-size: 14px; }
.term-search:focus { outline: 2px solid var(--zhu); outline-offset: 1px; border-color: transparent; }
.term-list { list-style: none; margin: 0; padding: 0; max-height: 260px; overflow: auto; display: grid; gap: 2px; }
.term-list li { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 8px; padding: 6px 8px; border-radius: 6px; cursor: pointer; }
.term-list li.on { background: var(--panel-2); }
.term-text { color: var(--ink); font-size: 14px; overflow-wrap: anywhere; }
.term-kind { color: var(--ink-3); font-size: 12px; }
.term-list small { grid-column: 1 / -1; color: var(--ink-3); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 窄于 600px 时写作台底栏改为横向滚动，会裁掉向上弹出的面板；改为固定在底栏上方居中。 */
@media (max-width: 600px) { .term-pop { position: fixed; left: 50%; bottom: 44px; transform: translateX(-50%); } }
.term-empty, .term-hint { margin: 0; color: var(--ink-3); font-size: 12px; line-height: 1.6; }
</style>
