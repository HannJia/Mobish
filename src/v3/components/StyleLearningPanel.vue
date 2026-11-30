<template>
  <section class="style-learning" aria-label="学习作者文风">
    <div class="sl-head">
      <div>
        <h3>学习作者文风 · 越写越像</h3>
        <p>参考你亲写的段落和改稿习惯，尽量让生成文字更接近你的写法。不微调模型，只在写作请求里附上你确认过的写法和少量同类样本。数据只存在这台电脑上。</p>
      </div>
    </div>
    <p class="sl-stats" role="status">已学习 <b>{{ usableSamples }}</b> 段样本、<b>{{ state.totalEditCount }}</b> 次修改<template v-if="state.profileUpdatedAt">。档案更新于 {{ formatDate(state.profileUpdatedAt) }}</template>。自上次提炼累计 {{ state.effectiveChars.toLocaleString() }} 有效字。</p>
    <p v-if="store.lastError" class="sl-error" role="alert">{{ store.lastError }}</p>

    <div class="sl-row">
      <label class="sl-mode"><input type="checkbox" :checked="state.extractMode === 'reminder'" @change="store.setExtractMode(($event.target as HTMLInputElement).checked ? 'reminder' : 'manual')">每新增 1 万字提醒我提炼一次（每次一次请求费）</label>
      <button type="button" class="m-btn sm" :disabled="!model || extracting || !plan.samples.length" @click="confirmOpen = true">提炼文风档案…</button>
    </div>
    <p v-if="!plan.samples.length" class="m-muted m-tiny">还没有可用的样本：在主笔模式下写作、改后采纳 AI 候选，或导入自己写的旧作后会自动积累。</p>
    <div v-if="confirmOpen" class="sl-confirm" role="group" aria-label="确认提炼">
      <p>将发送 {{ plan.samples.length }} 个片段、约 {{ plan.sendChars.toLocaleString() }} 字，预计输入约 {{ plan.inputTokens.toLocaleString() }} Token、输出最多 {{ plan.outputTokens.toLocaleString() }} Token，只发一次请求。模型：{{ model?.name }}；价格未知。</p>
      <div class="sl-actions">
        <button type="button" class="m-btn sm pri" :disabled="extracting" @click="extract">{{ extracting ? '提炼中…' : '提炼一次' }}</button>
        <button type="button" class="m-btn sm" :disabled="extracting" @click="confirmOpen = false">取消</button>
      </div>
    </div>
    <p v-if="extractError" class="sl-error" role="alert">{{ extractError }}</p>

    <h4>文风档案 <small>{{ confirmedEntries.length }} 条已确认<template v-if="pendingEntries.length">，{{ pendingEntries.length }} 条待确认</template></small></h4>
    <ul class="sl-list">
      <li v-for="entry in [...pendingEntries, ...confirmedEntries]" :key="entry.id" :class="{ pending: entry.status === 'pending' }">
        <template v-if="editing?.id === entry.id">
          <input v-model="editing.text" class="m-in" maxlength="120" aria-label="修改档案条目">
          <div class="sl-actions"><button type="button" class="m-btn xs pri" :disabled="!editing.text.trim()" @click="saveEdit">保存并确认</button><button type="button" class="m-btn xs" @click="editing = undefined">取消</button></div>
        </template>
        <template v-else>
          <span><span v-if="entry.scene" class="m-tag">{{ entry.scene }}</span>{{ entry.instruction }}<small v-if="entry.status === 'pending'"> · 待确认</small></span>
          <div class="sl-actions">
            <button v-if="entry.status === 'pending'" type="button" class="m-btn xs pri" @click="store.confirmProfileEntry(entry.id)">确认</button>
            <button type="button" class="m-btn xs" @click="editing = { id: entry.id, text: entry.instruction }">修改</button>
            <button type="button" class="m-btn xs ghost" @click="store.deleteProfileEntry(entry.id)">删除</button>
          </div>
        </template>
      </li>
      <li v-if="!state.profile.length" class="sl-empty">还没有档案条目。</li>
    </ul>

    <h4>个人替换清单 <small>你反复做的同一种改动（同一改法出现 3 次、至少 2 个不同句子才会列出）</small></h4>
    <ul class="sl-list">
      <li v-for="item in visibleReplacements" :key="item.id" :class="{ pending: item.status === 'pending', off: item.status === 'disabled' }">
        <span>「{{ item.from }}」→「{{ item.to }}」<small> · {{ item.count }} 次<template v-if="item.status === 'pending'"> · 待确认</template><template v-else-if="item.status === 'disabled'"> · 已停用</template></small></span>
        <div class="sl-actions">
          <button v-if="item.status !== 'confirmed'" type="button" class="m-btn xs pri" @click="store.confirmReplacement(item.id)">确认</button>
          <button v-if="item.status !== 'disabled'" type="button" class="m-btn xs" @click="store.disableReplacement(item.id)">停用</button>
          <button type="button" class="m-btn xs ghost" @click="store.deleteReplacement(item.id)">删除</button>
        </div>
      </li>
      <li v-if="!visibleReplacements.length" class="sl-empty">还没有积累到替换习惯。</li>
    </ul>

    <details class="sl-samples">
      <summary>查看样本原文（{{ state.samples.length }} 段，含反例）</summary>
      <ul class="sl-list">
        <li v-for="sample in shownSamples" :key="sample.id">
          <span><span class="m-tag">{{ kindLabel[sample.kind] }}</span><span v-if="sample.scene" class="m-tag">{{ sample.scene }}</span>{{ sample.text }}<small v-if="sample.aiText" class="sl-ai">AI 原稿：{{ sample.aiText }}</small></span>
          <div class="sl-actions"><button type="button" class="m-btn xs ghost" @click="store.deleteSample(sample.id)">删除</button></div>
        </li>
      </ul>
      <button v-if="shownSamples.length < state.samples.length" type="button" class="m-link" @click="sampleLimit += 50">再显示 50 段</button>
    </details>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useStyleLearningStore } from '@/stores/styleLearning'
import { useConfigStore } from '@/stores/config'
import { planProfileExtraction } from '@/services/styleProfile'
import { errorText } from '@/services/userFacingError'
import type { StyleSampleKind } from '@/types/styleLearning'

const store = useStyleLearningStore()
const config = useConfigStore()
const state = computed(() => store.state)
const model = computed(() => config.getModelForTask('review') || config.getModelForTask('writing'))
const plan = computed(() => planProfileExtraction(state.value))
const usableSamples = computed(() => state.value.samples.filter(item => item.kind !== 'rejected' && item.kind !== 'rerolled').length)
const pendingEntries = computed(() => state.value.profile.filter(entry => entry.status === 'pending'))
const confirmedEntries = computed(() => state.value.profile.filter(entry => entry.status === 'confirmed'))
const visibleReplacements = computed(() => state.value.replacements.filter(item => item.status !== 'collecting'))
const sampleLimit = ref(50)
const shownSamples = computed(() => [...state.value.samples].reverse().slice(0, sampleLimit.value))
const kindLabel: Record<StyleSampleKind, string> = { authored: '亲写', imported: '旧作', acceptedEdit: '改稿', rejected: '拒绝', rerolled: '换版' }
const confirmOpen = ref(false)
const extracting = ref(false)
const extractError = ref('')
const editing = ref<{ id: string; text: string }>()

function formatDate(iso: string) { const date = new Date(iso); return `${date.getMonth() + 1} 月 ${date.getDate()} 日` }
function saveEdit() { store.editProfileEntry(editing.value!.id, editing.value!.text.trim()); editing.value = undefined }
async function extract() {
  extracting.value = true; extractError.value = ''
  try {
    await store.extractStyleProfile(model.value!, plan.value, new Date().toISOString(), new AbortController().signal)
    confirmOpen.value = false
  } catch (cause) { extractError.value = errorText(cause, '提炼失败') }
  finally { extracting.value = false }
}
</script>

<style scoped>
.style-learning { display: grid; gap: 10px; margin-top: 22px; padding-top: 18px; border-top: 1px solid var(--line); }
.sl-head h3 { margin: 0 0 4px; font: 600 16px var(--f-serif); color: var(--ink); }
.sl-head p, .sl-stats { margin: 0; color: var(--ink-3); font-size: 12px; line-height: 1.7; }
.sl-stats b { color: var(--ink); }
.sl-error { margin: 0; color: var(--zhu); font-size: 12px; }
.sl-row, .sl-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.sl-row { justify-content: space-between; }
.sl-mode { display: inline-flex; gap: 6px; align-items: center; font-size: 12.5px; color: var(--ink-2); cursor: pointer; }
.sl-mode input { accent-color: var(--zhu); }
.sl-confirm { display: grid; gap: 8px; padding: 10px 12px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--panel); font-size: 12.5px; color: var(--ink-2); line-height: 1.7; }
.sl-confirm p { margin: 0; }
h4 { margin: 8px 0 0; font-size: 13px; color: var(--ink); }
h4 small { margin-left: 6px; color: var(--ink-3); font-weight: 400; font-size: 11.5px; }
.sl-list { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.sl-list li { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; justify-content: space-between; padding: 7px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); font-size: 12.5px; line-height: 1.6; color: var(--ink-2); }
.sl-list li > span { flex: 1; min-width: 200px; }
.sl-list li.pending { border-color: var(--jin); }
.sl-list li.off { opacity: .6; }
.sl-list li .m-tag { margin-right: 6px; }
.sl-list li .m-in { flex: 1; min-width: 200px; }
.sl-list small { color: var(--ink-3); }
.sl-ai { display: block; }
.sl-empty { color: var(--ink-3); justify-content: flex-start; }
.sl-samples summary { cursor: pointer; font-size: 12.5px; color: var(--ink-2); }
.sl-samples .sl-list { margin: 8px 0; }
</style>
