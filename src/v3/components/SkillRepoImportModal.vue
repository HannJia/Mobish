<template>
  <V3Modal :show="show" title="从仓库导入写作技能" size="wide" :closable="!loading"
    description="只读取 SKILL.md 和它旁边的参考文件，脚本不会执行。导入后可以随时开关。" @update:show="emit('update:show', $event)">
    <div class="repo-src">
      <div class="m-seg" role="group" aria-label="来源">
        <button type="button" :class="{ on: source === 'url' }" :aria-pressed="source === 'url'" @click="source = 'url'">GitHub 地址</button>
        <button type="button" :class="{ on: source === 'local' }" :aria-pressed="source === 'local'" @click="source = 'local'">本机文件夹或 ZIP</button>
      </div>
      <template v-if="source === 'url'">
        <form class="repo-src-row" @submit.prevent="readUrl">
          <V3Input v-model:value="url" aria-label="GitHub 仓库地址" placeholder="https://github.com/作者/仓库" :disabled="loading" />
          <button type="submit" class="m-btn pri" :disabled="loading || !url.trim()">读取</button>
        </form>
        <p class="repo-tip">支持仓库首页、某个分支或子目录的地址。<b>国内网络打不开 GitHub 时</b>，在仓库页点「Code → Download ZIP」，再切到「本机文件夹或 ZIP」选这个文件。</p>
      </template>
      <template v-else>
        <div class="repo-src-row">
          <label class="m-btn" :class="{ disabled: loading }">选择文件夹…<input type="file" v-bind="{ webkitdirectory: '' }" hidden :disabled="loading" @change="readFolder"></label>
          <label class="m-btn" :class="{ disabled: loading }">选择 ZIP…<input type="file" accept=".zip,application/zip" hidden :disabled="loading" @change="readZip"></label>
        </div>
        <p class="repo-tip">选整个仓库的文件夹或下载的 ZIP，软件会找出里面所有的 SKILL.md。</p>
      </template>
    </div>

    <p v-if="loading" class="repo-loading" role="status">正在读取仓库…</p>
    <p v-else-if="error" class="repo-error" role="alert">{{ error }}</p>

    <div v-if="result && !loading" class="repo-found">
      <div class="repo-list">
        <h4>找到 {{ result.skills.length }} 个技能，勾选要导入的<template v-if="result.skipped">（另有 {{ result.skipped }} 个读不出正文或超过 50 个，已跳过）</template></h4>
        <div v-for="(item, index) in drafts" :key="item.repo.path" class="repo-skill" :class="{ on: index === focus }" role="button" tabindex="0"
          @click="focus = index" @keydown.enter.self="focus = index">
          <input v-model="item.picked" type="checkbox" :aria-label="`导入 ${item.name}`" @click.stop="focus = index">
          <b>{{ item.name || '未命名技能' }}
            <span v-if="item.existing" class="m-tag" :class="statusOf(item) === '已是最新' ? 'line' : 'jin'">{{ statusOf(item) }}</span>
            <span class="m-tag">{{ TASK_LABEL[item.task] }}</span></b>
          <small>{{ item.repo.path }}</small>
        </div>
      </div>

      <div v-if="current" class="repo-prev">
        <h4>预览 · <code>{{ current.repo.path }}</code></h4>
        <div class="repo-f"><span>名称</span><V3Input v-model:value="current.name" aria-label="技能名称" :maxlength="80" /></div>
        <div class="repo-f"><span>说明</span><V3Input v-model:value="current.description" aria-label="技能说明" /></div>
        <div class="repo-f"><span>用于</span><V3Select v-model:value="current.task" aria-label="适用任务" :options="TASK_OPTIONS" /></div>
        <div>
          <h4>规则正文 · {{ currentStats.chars.toLocaleString() }} 字</h4>
          <pre class="repo-body">{{ currentText }}</pre>
          <p class="repo-tip" :class="{ warn: currentText.length > SKILL_TEXT_LIMIT || currentStats.truncated }" role="status">
            <template v-if="currentText.length > SKILL_TEXT_LIMIT">合并后超过单个技能的 {{ SKILL_TEXT_LIMIT.toLocaleString() }} 字上限，请少并入一些参考文件。</template>
            <template v-else-if="currentStats.truncated">每次只发送前 {{ SKILL_SEND_LIMIT.toLocaleString() }} 字，后面的部分不会发给模型。</template>
            <template v-else>估算 {{ currentStats.tokens.toLocaleString() }} Token，每次调用都会随请求发送。</template>
          </p>
        </div>
        <div>
          <h4>附带文件</h4>
          <ul v-if="current.repo.files.length" class="repo-files">
            <li v-for="file in currentRefs" :key="file.path">
              <code>{{ file.path }}</code><small>{{ file.text.length.toLocaleString() }} 字</small><span class="sp" />
              <label class="m-check"><input type="checkbox" :checked="current.refs.has(file.path)" @change="toggleRef(current, file.path)">并入规则</label>
            </li>
            <li v-if="currentScripts.length" :title="currentScripts.join('\n')">
              <span>{{ currentScripts.length }} 个脚本文件</span><span class="sp" /><span class="m-tag">脚本 · 不读取、不执行</span>
            </li>
          </ul>
          <p class="repo-tip">{{ current.repo.files.length ? '勾上的参考文件会接在规则正文后面一起发给 AI，字数会算进提示词。' : '只有 SKILL.md，没有附带文件。' }}</p>
        </div>
      </div>
    </div>

    <template #footer>
      <span v-if="result" class="repo-foot-note">来源：{{ result.origin }}<template v-if="isGithub(result.origin)"> · 导入后可在列表里「检查更新」</template></span>
      <span v-if="overCount" class="repo-foot-note warn">技能最多 {{ MAX_SKILLS }} 个，还能再导入 {{ MAX_SKILLS - configStore.skills.length }} 个。</span>
      <button type="button" class="m-btn" :disabled="loading" @click="emit('update:show', false)">取消</button>
      <button type="button" class="m-btn pri" :disabled="!picked.length || blocked" @click="importPicked">{{ !result ? '导入' : picked.length && picked.every(draft => draft.existing) ? `更新 ${picked.length} 个技能` : `导入 ${picked.length} 个技能` }}</button>
    </template>
  </V3Modal>
</template>

<script setup lang="ts">
// 从仓库导入写作技能：GitHub 地址直接在本机读取（GitHub 允许跨域读取公开仓库），读不到时引导下载 ZIP。
// 同一来源、同一路径的技能视为同一个：再导入就是更新，开关状态不变。
import { computed, reactive, ref, watch } from 'vue'
import { useConfigStore, SKILL_SEND_LIMIT } from '@/stores/config'
import type { WritingSkill, WritingSkillTask } from '@/types/skill'
import { mergeSkillInstructions, readFolderSkills, readGithubSkills, readZipSkills, type RepoSkill, type RepoSkills } from '@/services/skillRepoImport'
import { skillTextStats } from '@/services/skillImport'
import { errorText } from '@/services/userFacingError'
import { useMessage } from '@/v3/feedback'
import V3Modal from './V3Modal.vue'
import V3Input from './form/V3Input.vue'
import V3Select from './form/V3Select.vue'

/** 与云同步的校验一致：单个技能正文 16,000 字，最多 100 个技能 */
const SKILL_TEXT_LIMIT = 16000
const MAX_SKILLS = 100
const TASK_LABEL: Record<WritingSkillTask, string> = { writing: '写作', planning: '规划', review: '审校', analysis: '分析', all: '全部任务' }
const TASK_OPTIONS = (Object.keys(TASK_LABEL) as WritingSkillTask[]).map(value => ({ label: TASK_LABEL[value], value }))

const props = defineProps<{ show: boolean; /** 「检查更新」时带上原来的仓库地址，打开即读取 */ checkUrl?: string }>()
const emit = defineEmits<{ 'update:show': [value: boolean] }>()
const configStore = useConfigStore()
const message = useMessage()

interface Draft { repo: RepoSkill; picked: boolean; name: string; description: string; task: WritingSkillTask; refs: Set<string>; existing?: WritingSkill }
const source = ref<'url' | 'local'>('url')
const url = ref('')
const loading = ref(false)
const error = ref('')
const result = ref<RepoSkills | null>(null)
const drafts = ref<Draft[]>([])
const focus = ref(0)
let controller: AbortController | null = null

const current = computed(() => drafts.value[focus.value])
const textOf = (draft: Draft) => mergeSkillInstructions(draft.repo, draft.refs)
const currentText = computed(() => current.value ? textOf(current.value) : '')
const currentStats = computed(() => skillTextStats(currentText.value))
const currentRefs = computed(() => current.value?.repo.files.filter(file => file.kind === 'ref') ?? [])
const currentScripts = computed(() => current.value?.repo.files.filter(file => file.kind === 'script').map(file => file.path) ?? [])
const picked = computed(() => drafts.value.filter(draft => draft.picked))
const overCount = computed(() => configStore.skills.length + picked.value.filter(draft => !draft.existing).length > MAX_SKILLS)
const blocked = computed(() => overCount.value || picked.value.some(draft => !draft.name.trim() || textOf(draft).length > SKILL_TEXT_LIMIT))
const isGithub = (origin: string) => origin.startsWith('https://github.com/')

function statusOf(draft: Draft) {
  const old = draft.existing!
  return old.instructions === textOf(draft) && old.name === draft.name && old.description === draft.description ? '已是最新' : '已导入过 · 将更新'
}
function toggleRef(draft: Draft, path: string) {
  if (!draft.refs.delete(path)) draft.refs.add(path)
}

watch(() => props.show, open => {
  if (!open) { controller?.abort(); return }
  error.value = ''
  result.value = null
  drafts.value = []
  source.value = 'url'
  url.value = props.checkUrl || ''
  if (props.checkUrl) void readUrl()
})

async function load(read: () => Promise<RepoSkills>) {
  loading.value = true
  error.value = ''
  result.value = null
  try {
    const found = await read()
    result.value = found
    drafts.value = found.skills.map(repo => {
      const existing = configStore.skills.find(skill => skill.source?.origin === found.origin && skill.source.path === repo.path)
      // 更新时沿用原来的用途，并认出上次并入过的参考文件
      const refs = new Set(repo.files.filter(file => file.kind === 'ref' && existing?.instructions.includes(`## 参考：${file.path}\n`)).map(file => file.path))
      return reactive({ repo, existing, refs, // 默认不全选：导入的技能默认开启，每个都会随请求发送；只有一个技能时直接勾上
        picked: props.checkUrl ? !!existing : found.skills.length === 1, task: existing?.task ?? 'writing',
        name: repo.skill.name.slice(0, 80), description: repo.skill.description.slice(0, 2000) })
    })
    focus.value = Math.max(0, drafts.value.findIndex(draft => draft.picked))
  } catch (cause) {
    if (!controller?.signal.aborted) error.value = errorText(cause, '读取失败')
  } finally {
    loading.value = false
  }
}

function readUrl() {
  controller = new AbortController()
  const signal = controller.signal
  return load(() => readGithubSkills(url.value, signal))
}
function readFolder(event: Event) {
  const input = event.target as HTMLInputElement
  const files = [...input.files ?? []]
  input.value = ''
  if (files.length) void load(() => readFolderSkills(files))
}
function readZip(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void load(() => readZipSkills(file))
}

function importPicked() {
  const origin = result.value!.origin
  for (const draft of picked.value) {
    const data = { name: draft.name.trim(), description: draft.description.trim(), task: draft.task, instructions: textOf(draft), source: { origin, path: draft.repo.path } }
    if (draft.existing) configStore.updateSkill(draft.existing.id, data)
    else configStore.addSkill(data)
  }
  const added = picked.value.filter(draft => !draft.existing).length
  const updated = picked.value.length - added
  message.success([added && `导入了 ${added} 个技能，已默认开启`, updated && `更新了 ${updated} 个技能`].filter(Boolean).join('，') + '。')
  emit('update:show', false)
}
</script>

<style scoped>
.repo-src { display: grid; gap: 10px; }
.repo-src-row { display: flex; gap: 8px; }
.repo-src-row > :first-child:not(label) { flex: 1; min-width: 0; }
.repo-src-row label.m-btn { cursor: pointer; }
.repo-src-row label.disabled { opacity: .5; pointer-events: none; }
.repo-tip { margin: 0; color: var(--ink-3); font-size: 12px; line-height: 1.7; }
.repo-tip b { color: var(--ink-2); font-weight: 500; }
.repo-tip.warn, .repo-foot-note.warn { color: var(--zhu); }
.repo-loading { margin: 12px 0 0; color: var(--ink-3); font-size: 12.5px; }
.repo-error { margin: 12px 0 0; padding: 8px 10px; border-radius: var(--r-s); background: var(--zhu-soft); color: var(--zhu); font-size: 12.5px; line-height: 1.7; }
.repo-found { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 14px; margin-top: 14px; min-height: 320px; }
.repo-list { display: grid; align-content: start; gap: 6px; max-height: 460px; overflow: auto; }
.repo-list h4, .repo-prev h4 { margin: 0 0 4px; font-size: 12.5px; color: var(--ink-3); font-weight: 500; }
.repo-skill { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 8px; align-items: start; padding: 8px 10px; border: 1px solid var(--line); border-radius: var(--r-s); background: var(--paper); cursor: pointer; text-align: left; }
.repo-skill.on { border-color: var(--zhu); box-shadow: 0 0 0 1px var(--zhu) inset; }
.repo-skill input { margin: 3px 0 0; accent-color: var(--zhu); }
.repo-skill b { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; color: var(--ink); font-size: 13px; font-weight: 600; }
.repo-skill small { grid-column: 2; color: var(--ink-4); font: 11.5px var(--f-num); word-break: break-all; }
.repo-prev { display: grid; align-content: start; gap: 10px; min-width: 0; padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--panel); }
.repo-prev code { font: 12px var(--f-num); }
.repo-f { display: grid; grid-template-columns: 48px minmax(0, 1fr); gap: 10px; align-items: center; }
.repo-f > span { color: var(--ink-3); font-size: 12.5px; }
.repo-body { max-height: 160px; overflow: auto; margin: 0 0 6px; padding: 8px 10px; border-radius: var(--r-s); background: var(--paper); color: var(--ink-2); font-size: 12.5px; line-height: 1.7; white-space: pre-wrap; }
.repo-files { display: grid; gap: 4px; margin: 0 0 6px; padding: 0; list-style: none; font-size: 12.5px; }
.repo-files li { display: flex; align-items: center; gap: 8px; }
.repo-files code { color: var(--ink-2); word-break: break-all; }
.repo-files small { flex: none; color: var(--ink-4); }
.repo-files .sp { flex: 1; }
.repo-files .m-check { flex: none; font-size: 12.5px; }
.repo-foot-note { margin-right: auto; color: var(--ink-3); font-size: 12px; word-break: break-all; }
@media (max-width: 760px) { .repo-found { grid-template-columns: minmax(0, 1fr); } }
</style>
