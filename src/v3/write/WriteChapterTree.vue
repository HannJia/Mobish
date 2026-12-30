<template>
  <div v-show="visible" ref="root" class="chapter-tree">
    <p v-if="groups.some(group => group.plans.length)" class="tree-guide">全书连续编号。标有「计划」的章节尚未建正文，点击查看章纲。</p>
    <section v-for="group in groups" :key="group.key" class="tree-volume">
      <button type="button" class="volume-head" :aria-expanded="!closedGroups.has(group.key)" @click="emit('toggle', group.key)">
        <V3Icon :name="closedGroups.has(group.key) ? 'chevR' : 'chevD'" size="s" /><span>{{ group.label }}</span>
        <small v-if="group.plans.length" class="plan-count">{{ group.plans.length }} 条计划</small>
        <small v-else-if="group.chapters.length">{{ group.chapters[0].chapterIndex + 1 }}–{{ group.chapters[group.chapters.length - 1].chapterIndex + 1 }}</small>
      </button>
      <template v-if="!closedGroups.has(group.key)">
        <template v-for="item in group.chapters" :key="item.id">
          <WriteChapterTreeRow :chapter="item" :live="item.id === currentChapterId ? live : undefined" :active="item.id === activeChapterId"
            :pending="item.id === pendingChapterId" :completing="item.id === completingChapterId" :reopened="reopenedIds.has(item.id)" :delete-disabled="deleteDisabled" @open="id => emit('open', id)" @delete="id => emit('delete', id)" @menu="openMenu" />
          <div v-if="item.id === currentChapterId && scenes.length" class="tree-scenes">
            <button v-for="scene in scenes" :key="scene.id" type="button" :class="{ on: selectedSceneId === scene.id }" @click="emit('scene', scene.id)"><i class="m-dot outlined" />{{ scene.title }}</button>
          </div>
        </template>
        <button v-for="plan in group.plans" :key="plan.id" type="button" class="tree-plan"
          :title="`查看第 ${plan.targetChapterStart + 1} 章计划 · ${plan.title}`" @click="emit('plan', plan.targetChapterStart + 1)">
          <span class="m-num">{{ plan.targetChapterStart + 1 }}</span>
          <span class="plan-title">{{ chapterTitleForDisplay(plan.title, plan.targetChapterStart, '未命名') }}</span>
          <small class="m-tag dai">计划</small>
        </button>
        <p v-if="!group.chapters.length && !group.plans.length" class="tree-empty">尚无章节</p>
      </template>
    </section>
    <div v-if="menu" ref="menuEl" class="tree-menu" role="menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }">
      <button type="button" role="menuitem" @click="pick('open')"><V3Icon name="file" size="s" />打开</button>
      <button type="button" role="menuitem" class="danger" :disabled="deleteDisabled" @click="pick('delete')"><V3Icon name="trash" size="s" />删除本章…</button>
    </div>
  </div>
</template>

<script setup lang="ts">
// 写作台左栏的章节目录。正在写的那一章的实时标题、字数和状态点经 live 只交给那一行，
// 目录本身不读正文，打字时目录和其余行都不重画（1,650 章的书每打一个字原来要重画整棵目录）。
// 卷的折叠状态由写作台保管：侧栏收起、进出专注模式时目录会卸载，折叠状态不能跟着丢。
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import V3Icon from '../components/V3Icon.vue'
import WriteChapterTreeRow, { type ChapterTreeLive } from './WriteChapterTreeRow.vue'
import { chapterTitleForDisplay } from './chapterNumber'
import type { Chapter, ChapterPlan } from '@/types/novel'

defineProps<{
  /** 显隐用属性传进来、在根元素上 v-show：写在组件标签上的指令会让写作台每次重画都强制重画目录。 */
  visible: boolean
  groups: { key: string; label: string; chapters: Chapter[]; plans: ChapterPlan[] }[]
  closedGroups: Set<string>
  /** 路由上的章：它那一行用实时数据、下面挂场景计划。 */
  currentChapterId: string
  /** 已经打开的章：高亮。换章时比路由晚一步。 */
  activeChapterId: string
  live: ChapterTreeLive
  pendingChapterId: string
  completingChapterId: string
  /** 因为别处的改动退回「写作中」、正文没变的章。 */
  reopenedIds: Set<string>
  deleteDisabled: boolean
  scenes: { id: string; title: string }[]
  selectedSceneId: string
}>()
const emit = defineEmits<{ open: [id: string]; plan: [chapterNumber: number]; delete: [id: string]; scene: [id: string]; toggle: [key: string] }>()
const root = ref<HTMLElement>()

/** 把当前章滚到目录可见处（写作台在界面更新后调用）。 */
function reveal() {
  root.value?.querySelector<HTMLElement>('.tree-item.on')?.scrollIntoView?.({ block: 'center' })
}
defineExpose({ reveal })

/** 右键菜单：打开或删除这一章。点菜单外面或按 Esc 关掉。 */
const menu = ref<{ id: string; x: number; y: number }>()
const menuEl = ref<HTMLElement>()
function openMenu(event: MouseEvent, id: string) {
  menu.value = { id, x: event.clientX, y: event.clientY }
  void nextTick(() => menuEl.value?.querySelector('button')?.focus())
}
function pick(action: 'open' | 'delete') {
  const id = menu.value!.id
  menu.value = undefined
  if (action === 'open') emit('open', id); else emit('delete', id)
}
function closeMenu(event: Event) {
  if (event instanceof KeyboardEvent ? event.key === 'Escape' : !menuEl.value?.contains(event.target as Node)) menu.value = undefined
}
function listen(open: boolean) {
  for (const type of ['pointerdown', 'keydown'] as const) {
    if (open) document.addEventListener(type, closeMenu, true)
    else document.removeEventListener(type, closeMenu, true)
  }
}
watch(() => !!menu.value, listen)
onBeforeUnmount(() => listen(false))
</script>

<style scoped>
.tree-guide { margin: var(--space-sm); color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.volume-head small.plan-count { flex: none; color: var(--dai); font: 12px var(--f-ui); }
.tree-plan { display: flex; align-items: center; width: 100%; gap: var(--space-sm); padding: 5px 8px 5px 12px; font-size: 13px; color: var(--ink-2); border-radius: var(--r-s); text-align: left; content-visibility: auto; contain-intrinsic-block-size: auto 32px; }
.tree-plan:hover { background: var(--hover); }
.tree-plan .m-num { flex: 0 0 37px; font-size: 11px; color: var(--ink-3); }
.plan-title { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.chapter-tree { flex: 1; overflow: auto; padding: 0 8px 12px; }.tree-volume { margin-top: 8px; }
.volume-head { display: flex; gap: 6px; align-items: center; width: 100%; padding: 6px 8px; color: var(--ink-3); font-size: 12px; text-align: left; border-radius: 6px; }
.volume-head span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }.volume-head small { margin-left: auto; font: 11px var(--f-num); color: var(--ink-3); }.volume-head:hover { background: var(--hover); }
.tree-menu { position: fixed; z-index: 30; min-width: 132px; padding: 4px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); box-shadow: var(--shadow-2); display: grid; }
.tree-menu button { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-radius: 5px; font-size: 13px; color: var(--ink-2); text-align: left; }.tree-menu button:hover, .tree-menu button:focus-visible { background: var(--hover); }.tree-menu .danger { color: var(--zhu); }
.tree-scenes { margin: 2px 0 6px 38px; padding-left: 10px; border-left: 1px solid var(--line-2); }.tree-scenes button { display: flex; align-items: center; gap: 6px; padding: 3px 0; font-size: 12px; color: var(--ink-3); text-align: left; }.tree-scenes button.on { color: var(--zhu); }.tree-empty { padding: 0 20px; color: var(--ink-4); font-size: 12px; }
</style>
