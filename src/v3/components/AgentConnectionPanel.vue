<template>
  <section class="settings-section paper-panel agent-panel" aria-labelledby="agent-panel-title">
    <div class="section-header">
      <div>
        <h2 id="agent-panel-title" class="section-title">Agent 连接 <span class="m-tag jin">试用</span></h2>
        <p class="section-desc">让这台电脑上的 Claude Code、Codex、OpenCode、Qwen Code 等 Agent 读取作品、写新章节、提交人物和事件候选。只接受本机请求，必须带访问令牌；作品默认都不授权。</p>
      </div>
    </div>

    <div v-if="!state.available" class="m-empty">
      <b>只有桌面版能用</b>
      <p>Agent 连接要在电脑上安装的墨笔生花里开启。</p>
    </div>

    <template v-else>
      <div class="agent-row">
        <div>
          <strong>开启 Agent 连接</strong>
          <p class="agent-status" :class="{ error: state.error }" role="status">{{ statusText }}</p>
        </div>
        <V3Switch :value="state.enabled === true" :disabled="busy" aria-label="开启 Agent 连接" @update:value="setEnabled" />
      </div>

      <div class="agent-block">
        <h3>访问令牌</h3>
        <p class="agent-hint">Agent 每次请求都要带上它。别发给别人；担心泄露时点「换一个」，旧令牌立刻失效。</p>
        <div class="agent-token">
          <code class="m-num">{{ showToken ? state.token || '（开启后生成）' : maskedToken }}</code>
          <button type="button" class="m-btn sm ghost" :disabled="!state.token" @click="showToken = !showToken">
            <V3Icon :name="showToken ? 'eyeOff' : 'eye'" size="s" />{{ showToken ? '隐藏' : '显示' }}
          </button>
          <button type="button" class="m-btn sm" :disabled="!state.token" @click="copy(state.token || '', '已复制访问令牌')"><V3Icon name="copy" size="s" />复制</button>
          <button type="button" class="m-btn sm" :disabled="busy || !state.token" @click="confirmRegenerate"><V3Icon name="refresh" size="s" />换一个</button>
        </div>
        <div class="agent-port">
          <V3Field label="端口">
            <V3Number v-model:value="portDraft" :min="1024" :max="65535" :disabled="busy" />
          </V3Field>
          <button type="button" class="m-btn sm" :disabled="busy || !portChanged" @click="applyPort">改用这个端口</button>
        </div>
      </div>

      <div class="agent-block">
        <h3>授权哪些作品</h3>
        <p class="agent-hint">「读取」能看目录、设定、细纲和正文；「写入」还能写新章节、提交候选（候选要你确认才生效），不会改已有正文。保密设定和伏笔真相按「什么时候告诉 AI」的设置处理。</p>
        <ul v-if="works.length" class="agent-works">
          <li v-for="work in works" :key="work.id">
            <span class="agent-work-title">{{ work.title || '未命名作品' }}</span>
            <label class="agent-check"><V3Switch :value="grant(work.id).read" :disabled="busy" :aria-label="`允许读取《${work.title}》`" @update:value="value => setGrant(work.id, value, value && grant(work.id).write)" />读取</label>
            <label class="agent-check"><V3Switch :value="grant(work.id).write" :disabled="busy" :aria-label="`允许写入《${work.title}》`" @update:value="value => setGrant(work.id, value || grant(work.id).read, value)" />写入</label>
          </li>
        </ul>
        <p v-else class="agent-hint">书架上还没有作品。</p>
        <div class="agent-row compact">
          <span>允许写「灵感速记」</span>
          <V3Switch :value="state.quickNotes === true" :disabled="busy" aria-label="允许 Agent 写灵感速记" @update:value="setQuickNotes" />
        </div>
      </div>

      <div class="agent-block">
        <h3>接入配置</h3>
        <ol class="agent-steps">
          <li>打开上面的开关，勾选要给 Agent 用的作品。</li>
          <li>点「复制给 Agent 一键配置」，直接发给你在用的 Agent，让它自己改好配置（不用手动找配置文件）。</li>
          <li>配好后在 Agent 里说：「用墨笔生花列出我的作品」，能列出来就接好了。</li>
        </ol>
        <div class="agent-clients" role="tablist" aria-label="选择 Agent">
          <button v-for="item in clientConfigs" :key="item.id" type="button" role="tab" class="m-btn sm"
            :class="{ ghost: selectedClient !== item.id }" :aria-selected="selectedClient === item.id" @click="selectedClient = item.id">{{ item.label }}</button>
        </div>
        <div class="agent-config-actions">
          <button type="button" class="m-btn sm zhu" :disabled="!state.token" @click="copy(currentClient.prompt(state.token || ''), `已复制 ${currentClient.label} 的一键配置指令，直接发给它即可`)">
            <V3Icon name="copy" size="s" />复制给 Agent 一键配置
          </button>
          <button type="button" class="m-btn sm" :disabled="!state.token" @click="copy(currentClient.text(state.token || ''), `已复制 ${currentClient.label} 的手动配置`)">
            <V3Icon name="copy" size="s" />仅复制配置
          </button>
        </div>
        <p class="agent-hint">不想手动改文件时，点上面的「复制给 Agent 一键配置」直接发给它即可；手动配置可参考下方（{{ currentClient.where }}）：</p>
        <pre class="agent-code" :aria-label="currentClient.label + ' 接入配置'">{{ showToken ? currentClient.text(state.token || '访问令牌') : currentClient.text('••••••••') }}</pre>
      </div>

      <div class="agent-block">
        <div class="agent-log-head">
          <h3>最近记录</h3>
          <button type="button" class="m-btn sm ghost" :disabled="busy || !state.log?.length" @click="clearLog">清空</button>
        </div>
        <p v-if="state.clients?.length" class="agent-hint">最近连接：{{ state.clients.map(item => item.name).join('、') }}</p>
        <ul v-if="state.log?.length" class="agent-log">
          <li v-for="(row, index) in state.log" :key="row.at + index">
            <span class="m-num agent-log-time">{{ formatTime(row.at) }}</span>
            <span class="m-tag" :class="row.ok ? 'qing' : 'zhu'">{{ row.ok ? '完成' : '没做成' }}</span>
            <span>{{ row.client }} · {{ toolLabel(row.tool) }}<template v-if="row.workId"> · 《{{ workTitle(row.workId) }}》</template></span>
            <small>{{ row.summary }}</small>
          </li>
        </ul>
        <p v-else class="agent-hint">还没有 Agent 调用过。</p>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AgentConnectionPatch, AgentConnectionState, AgentGrant } from '@/types/agent'
import { useNovelStore } from '@/stores/novel'
import { copyText } from '@/utils/clipboard'
import { errorText } from '@/services/userFacingError'
import { useDialog, useMessage } from '@/v3/feedback'
import V3Icon from '@/v3/components/V3Icon.vue'
import V3Field from '@/v3/components/form/V3Field.vue'
import V3Number from '@/v3/components/form/V3Number.vue'
import V3Switch from '@/v3/components/form/V3Switch.vue'

const novelStore = useNovelStore()
const message = useMessage()
const dialog = useDialog()
const api = window.electronAPI
const state = ref<AgentConnectionState>({ available: Boolean(api?.mcpGetState) })
const busy = ref(false)
const showToken = ref(false)
const portDraft = ref<number | null>(null)
const selectedClient = ref<'claude' | 'codex' | 'opencode' | 'qwen' | 'other'>('claude')

const works = computed(() => novelStore.novels.filter(novel => novel.status !== 'trash'))
const portChanged = computed(() => portDraft.value !== null && portDraft.value !== state.value.port)
const maskedToken = computed(() => state.value.token ? state.value.token.slice(0, 4) + '••••••••' + state.value.token.slice(-4) : '（开启后生成）')
const url = computed(() => state.value.url || `http://127.0.0.1:${state.value.port || 39260}/mcp`)
const statusText = computed(() => {
  if (state.value.error) return state.value.error
  if (!state.value.enabled) return '已关闭。打开后 Agent 才能连接。'
  return state.value.running ? `正在运行 · ${url.value}` : '正在启动…'
})

const clientConfigs = computed(() => [
  {
    id: 'claude' as const,
    label: 'Claude Code',
    where: '在终端里运行这一行命令',
    text: (token: string) => `claude mcp add --transport http mobish ${url.value} --header "Authorization: Bearer ${token}"`,
    prompt: (token: string) => [
      '请帮我把「墨笔生花」本机 MCP 服务配置到 Claude Code 中（名称固定为 mobish；如果之前已经配置过 mobish，请更新为下面的最新地址和访问令牌，不要改动其他配置）：',
      '',
      `- 传输方式：Streamable HTTP`,
      `- 服务地址：${url.value}`,
      `- 请求头：Authorization: Bearer ${token}`,
      `- 参考命令：claude mcp add --transport http mobish ${url.value} --header "Authorization: Bearer ${token}"`,
      '',
      '配置完成后请告诉我是否需要重启会话，并试着调用墨笔生花列出我已授权的作品。',
    ].join('\n'),
  },
  {
    id: 'codex' as const,
    label: 'Codex',
    where: '添加到 ~/.codex/config.toml 末尾',
    text: (token: string) => `[mcp_servers.mobish]\nurl = "${url.value}"\nhttp_headers = { "Authorization" = "Bearer ${token}" }`,
    prompt: (token: string) => [
      '请帮我把「墨笔生花」本机 MCP 服务写入 ~/.codex/config.toml（如果已有 [mcp_servers.mobish] 段请直接更新，保留文件中其他配置不要改动）：',
      '',
      '```toml',
      '[mcp_servers.mobish]',
      `url = "${url.value}"`,
      `http_headers = { "Authorization" = "Bearer ${token}" }`,
      '```',
      '',
      '改好后请告诉我是否需要重启 Codex 会话，并试着调用墨笔生花列出我已授权的作品。',
    ].join('\n'),
  },
  {
    id: 'opencode' as const,
    label: 'OpenCode',
    where: '写入 ~/.config/opencode/opencode.json（或项目根目录 opencode.json）的 mcp 字段',
    text: (token: string) => JSON.stringify({
      mcp: {
        servers: {
          mobish: {
            type: 'remote',
            url: url.value,
            headers: { Authorization: `Bearer ${token}` },
            oauth: false,
          },
        },
      },
    }, null, 2),
    prompt: (token: string) => [
      '请帮我把「墨笔生花」本机 MCP 服务合并到 OpenCode 的 ~/.config/opencode/opencode.json（也可以使用项目根目录的 opencode.json）中的 mcp.servers，服务名称固定为 mobish；如果已有 mobish 请更新下面的配置，保留文件中的其他配置不动：',
      '',
      '```json',
      JSON.stringify({
        mcp: {
          servers: {
            mobish: {
              type: 'remote',
              url: url.value,
              headers: { Authorization: `Bearer ${token}` },
              oauth: false,
            },
          },
        },
      }, null, 2),
      '```',
      '',
      '请确认是否需要重载 OpenCode 会话，并试着列出我已授权的作品。',
    ].join('\n'),
  },
  {
    id: 'qwen' as const,
    label: 'Qwen Code',
    where: '在终端里运行这一行命令',
    text: (token: string) => `qwen mcp add --transport http mobish ${url.value} --header "Authorization: Bearer ${token}"`,
    prompt: (token: string) => [
      '请帮我把「墨笔生花」本机 MCP 服务配置到 Qwen Code 中（名称固定为 mobish；如果之前已经配置过 mobish，请更新为下面的最新地址和访问令牌，不要改动其他配置）：',
      '',
      `- 传输方式：Streamable HTTP`,
      `- 服务地址：${url.value}`,
      `- 请求头：Authorization: Bearer ${token}`,
      `- 参考命令：qwen mcp add --transport http mobish ${url.value} --header "Authorization: Bearer ${token}"`,
      '',
      '配置完成后请告诉我是否需要重启会话，并试着调用墨笔生花列出我已授权的作品。',
    ].join('\n'),
  },
  {
    id: 'other' as const,
    label: '其他 Agent',
    where: '通用 HTTP MCP JSON 配置',
    text: (token: string) => JSON.stringify({
      mcpServers: {
        mobish: {
          url: url.value,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    }, null, 2),
    prompt: (token: string) => [
      '请帮我把「墨笔生花」本机 MCP 服务配置到当前 Agent 的 MCP 配置里（名称固定为 mobish；如果已存在 mobish 请更新，保留其他 MCP 配置不变）：',
      '',
      `- 传输方式：HTTP（Streamable HTTP）`,
      `- 服务地址：${url.value}`,
      `- 请求头：Authorization: Bearer ${token}`,
      '',
      '配好后请告诉我是否需要重启或重新加载 MCP，并试着调用墨笔生花列出我已授权的作品。',
    ].join('\n'),
  },
])
const currentClient = computed(() => clientConfigs.value.find(item => item.id === selectedClient.value)!)

const TOOL_LABELS: Record<string, string> = {
  list_works: '列出作品', get_work_overview: '读作品概况', get_chapter_plan: '读细纲', read_chapter: '读正文', get_codex: '读典籍',
  get_chapter_revision: '读章节版本', search_work: '全书查找', write_chapter: '写入章节', add_quick_note: '写灵感速记', propose_candidates: '提交候选',
}
const toolLabel = (tool: string) => TOOL_LABELS[tool] || tool
const workTitle = (id: string) => novelStore.getNovel(id)?.title || '已删除的作品'
const grant = (id: string): AgentGrant => state.value.grants?.[id] || { read: false, write: false }
const formatTime = (at: string) => {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? at : `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

let stopListening: (() => void) | undefined
onMounted(async () => {
  if (!api?.mcpGetState) return
  stopListening = api.onMcpState?.(next => { state.value = next })
  try { state.value = await api.mcpGetState() } catch (error) { message.error(errorText(error, 'Agent 连接状态读取失败。')) }
})
onBeforeUnmount(() => stopListening?.())
watch(() => state.value.port, port => { portDraft.value = port ?? null }, { immediate: true })

async function run(action: () => Promise<AgentConnectionState> | undefined, fallback: string) {
  if (busy.value) return
  busy.value = true
  try {
    const next = await action()
    if (next) state.value = next
    return true
  } catch (error) {
    message.error(errorText(error, fallback))
    return false
  } finally {
    busy.value = false
  }
}
const patch = (value: AgentConnectionPatch, fallback: string) => run(() => api?.mcpUpdate?.(value), fallback)

async function setEnabled(enabled: boolean) {
  if (await patch({ enabled }, enabled ? 'Agent 连接没能开启。' : 'Agent 连接没能关闭。')) {
    if (enabled && state.value.error) message.warning(state.value.error)
  }
}
const setGrant = (novelId: string, read: boolean, write: boolean) => patch({ grant: { novelId, read, write } }, '授权没有保存上。')
const setQuickNotes = (quickNotes: boolean) => patch({ quickNotes }, '设置没有保存上。')
async function applyPort() {
  if (portDraft.value === null) return
  if (await patch({ port: portDraft.value }, '端口没有改成。')) {
    if (state.value.error) message.warning(state.value.error)
    else message.success('已改用新端口。Agent 里的接入配置也要换成新的。')
  }
}
function confirmRegenerate() {
  dialog.warning({
    title: '换一个访问令牌', content: '换了以后，已经接好的 Agent 会连不上，要重新复制接入配置。确定要换吗？',
    positiveText: '换一个', negativeText: '取消',
    onPositiveClick: async () => {
      if (await run(() => api?.mcpRegenerateToken?.(), '访问令牌没换成。')) message.success('已换成新的访问令牌，请重新复制接入配置。')
    },
  })
}
const clearLog = () => run(() => api?.mcpClearLog?.(), '记录没清掉。')

async function copy(value: string, done: string) {
  if (!value) return
  try { await copyText(value); message.success(done) } catch (error) { message.error(errorText(error, '复制失败，请手动选中复制。')) }
}
</script>

<style scoped>
.agent-panel { display: grid; gap: 18px; }
.agent-panel .section-title .m-tag { margin-left: 6px; vertical-align: middle; }
.agent-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--desk); }
.agent-row.compact { padding: 10px 14px; font-size: 13px; color: var(--ink-2); }
.agent-row strong { font-size: 14px; color: var(--ink); }
.agent-status { margin: 4px 0 0; font-size: 12px; color: var(--ink-3); word-break: break-all; }
.agent-status.error { color: var(--zhu); }
.agent-block { display: grid; gap: 10px; }
.agent-block h3 { margin: 0; font-size: 15px; color: var(--ink); }
.agent-hint { margin: 0; font-size: 12px; line-height: 1.7; color: var(--ink-3); }
.agent-token { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.agent-token code { flex: 1 1 220px; min-width: 0; padding: 7px 10px; border: 1px solid var(--line); border-radius: var(--r-s); background: var(--desk); color: var(--ink-2); font-size: 12px; word-break: break-all; }
.agent-port { display: flex; align-items: flex-end; gap: 8px; max-width: 360px; }
.agent-port :deep(.m-field) { flex: 1; }
.agent-works { display: grid; gap: 6px; list-style: none; margin: 0; padding: 0; }
.agent-works li { display: flex; align-items: center; gap: 14px; padding: 8px 12px; border: 1px solid var(--line); border-radius: var(--r-m); }
.agent-work-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--f-serif); color: var(--ink); }
.agent-check { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ink-3); }
.agent-steps { margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.8; color: var(--ink-2); }
.agent-clients { display: flex; flex-wrap: wrap; gap: 6px; }
.agent-config-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.agent-code { margin: 0; padding: 12px 14px; overflow-x: auto; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--desk); color: var(--ink-2); font-family: var(--f-num); font-size: 12px; line-height: 1.7; white-space: pre-wrap; word-break: break-all; }
.agent-block > .m-btn { justify-self: start; }
.agent-log-head { display: flex; align-items: center; justify-content: space-between; }
.agent-log { display: grid; gap: 6px; list-style: none; margin: 0; padding: 0; max-height: 320px; overflow: auto; }
.agent-log li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--line); font-size: 12px; color: var(--ink-2); }
.agent-log small { flex-basis: 100%; color: var(--ink-3); }
.agent-log-time { color: var(--ink-4); }
</style>
