<template>
  <div ref="list" class="rp-list">
    <template v-for="{ row, index, gap } in view.items" :key="row.key">
      <div v-if="gap" :style="{ height: gap + 'px' }" />
      <div class="rp-slot" :data-row="index" :data-row-key="row.key">
        <section class="rp-ch">
          <h4>{{ row.label }}<small>{{ row.plan.count.toLocaleString() }} 处</small></h4>
          <p v-for="(paragraph, number) in row.plan.paragraphs.slice(0, paragraphLimit)" :key="number" class="rp-para">
            <template v-for="(piece, at) in paragraph" :key="at"><template v-if="'text' in piece">{{ piece.text }}</template><template v-else><del>{{ piece.del }}</del><ins v-if="piece.ins">{{ piece.ins }}</ins></template></template>
          </p>
          <p v-if="row.plan.paragraphs.length > paragraphLimit" class="rp-more">本章另有 {{ row.plan.paragraphs.length - paragraphLimit }} 段一起替换。</p>
        </section>
      </div>
    </template>
    <div v-if="view.tail" :style="{ height: view.tail + 'px' }" />
  </div>
</template>

<script setup lang="ts">
// 全书替换预览的章节列表（1.3.1 丙2）：高频词时差异片段有几十万个，只挂载滚到眼前的那几章（useVirtualRows），
// 滚动的是弹窗主体。内容和段落上限与整列渲染时一样，替换本身按全部结果做，和这里挂了几章无关。
import { computed, ref } from 'vue'
import type { ChapterReplacePlan } from './bookReplace'
import { useVirtualRows } from './useVirtualRows'

const props = defineProps<{ chapters: Array<{ plan: ChapterReplacePlan; label: string }>; paragraphLimit: number }>()

const rows = computed(() => props.chapters.map(item => ({ key: item.plan.chapterId, type: 'chapter', ...item })))
/** 还没挂载过的章按字数估高度（宽弹窗一行约 60 字、25px），只影响滚动条长短。 */
function estimate(row: { plan: ChapterReplacePlan }) {
  return row.plan.paragraphs.slice(0, props.paragraphLimit).reduce((height, paragraph) => {
    const length = paragraph.reduce((sum, piece) => sum + ('text' in piece ? piece.text.length : piece.del.length + piece.ins.length), 0)
    return height + Math.ceil(length / 60 || 1) * 25 + 16
  }, 46)
}
const list = ref<HTMLElement>()
const { view } = useVirtualRows(rows, list, { estimate, threshold: 20, scroller: element => element.closest<HTMLElement>('.m-modal-b') })
</script>

<style scoped>
/* 每章外面一层：量高度用，章距和标题的外边距都算在里面 */
.rp-slot { display: flow-root; padding-bottom: 14px; }
.rp-ch h4 { display: flex; align-items: baseline; gap: 8px; margin: 0 0 6px; color: var(--ink); font-size: 14px; }
.rp-ch h4 small { color: var(--ink-3); font: 400 12px var(--f-num); }
.rp-para { margin: 0 0 4px; padding: 6px 10px; border-left: 2px solid var(--line-2); background: var(--panel); color: var(--ink-2); font: 14px/1.8 var(--f-serif); white-space: pre-wrap; overflow-wrap: anywhere; }
.rp-para del { color: var(--zhu); }
.rp-para ins { padding: 0 1px; border-radius: 2px; background: var(--qing-soft); color: var(--qing); text-decoration: none; }
.rp-more { margin: 2px 0 0; color: var(--ink-3); font-size: 12px; }
</style>
