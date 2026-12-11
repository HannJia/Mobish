<template>
  <section class="embed-guide" aria-labelledby="embed-guide-title">
    <div>
      <h3 id="embed-guide-title">三步配好向量模型</h3>
      <p class="embed-guide-desc">推荐硅基流动的 bge-m3：支持中文，目前免费（价格以硅基流动页面为准）。想用别家，点右上角「前往任务分配」自己添加。</p>
    </div>
    <ol class="embed-guide-steps">
      <li>
        <strong>1 · 注册硅基流动</strong>
        <p>已有账号可以跳过。</p>
        <a class="m-btn sm" :href="preset.signupUrl" target="_blank" rel="noopener noreferrer">注册硅基流动<V3Icon name="external" size="s" /></a>
        <small>{{ preset.signupNote }}</small>
      </li>
      <li>
        <strong>2 · 复制 API 密钥</strong>
        <p>登录后在「API 密钥」页新建一个密钥，复制下来。</p>
        <a class="m-btn sm" :href="preset.consoleUrl" target="_blank" rel="noopener noreferrer">打开 API 密钥页<V3Icon name="external" size="s" /></a>
      </li>
      <li>
        <strong>3 · 粘贴并添加</strong>
        <p>先测一次连接，通过了再添加 bge-m3，并开启语义检索。</p>
        <V3Input v-model:value="apiKey" type="password" aria-label="硅基流动的 API 密钥" placeholder="粘贴硅基流动的 API 密钥" :disabled="busy" @keydown.enter="add" />
        <button type="button" class="m-btn pri" :aria-busy="busy" :disabled="busy || !apiKey.trim()" @click="add">{{ busy ? '正在测试连接…' : '测试并添加' }}</button>
        <p v-if="failure" class="embed-guide-error" role="alert">{{ failure }}</p>
      </li>
    </ol>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useConfigStore } from '@/stores/config'
import { EMBEDDING_PROVIDER_PRESETS } from '@/services/modelProviders'
import { testEmbeddingConnection } from '@/services/embeddings'
import { errorText } from '@/services/userFacingError'
import { useMessage } from '@/v3/feedback'
import V3Icon from '@/v3/components/V3Icon.vue'
import V3Input from '@/v3/components/form/V3Input.vue'

const configStore = useConfigStore()
const message = useMessage()
const preset = EMBEDDING_PROVIDER_PRESETS.find(item => item.id === 'siliconflow')!
const apiKey = ref('')
const busy = ref(false)
const failure = ref('')

async function add() {
  const key = apiKey.value.trim()
  if (!key || busy.value) return
  busy.value = true
  failure.value = ''
  const connection = { baseUrl: preset.baseUrl, apiKey: key, modelName: preset.defaultModel! }
  try {
    const result = await testEmbeddingConnection({ enabled: true, batchSize: 1, ...connection })
    const existing = configStore.models.find(model => model.kind === 'embedding' && model.baseUrl === connection.baseUrl && model.modelName === connection.modelName)
    const model = existing
      ? (configStore.updateModel(existing.id, { apiKey: key }), existing)
      : configStore.addModel({ kind: 'embedding', name: '硅基流动 bge-m3', ...connection, temperature: 0.7, topP: 0.9, maxTokens: 4096 })
    configStore.setAssignment('embedding', model.id)
    configStore.updateEmbeddingConfig({ enabled: true })
    apiKey.value = ''
    message.success(`已添加 bge-m3 并开启语义检索（${result.dimensions} 维，${result.latency} ms）`)
  } catch (error) {
    failure.value = errorText(error, '连接没有通过。') + ' 请确认密钥完整复制、账号已完成实名认证；没有添加任何配置。'
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.embed-guide { display: grid; gap: 14px; padding: 18px 20px; margin-bottom: 8px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--desk); }
.embed-guide h3 { margin: 0; font-size: 17px; color: var(--ink); }
.embed-guide-desc { margin: 4px 0 0; font-size: 13px; line-height: 1.7; color: var(--ink-3); }
.embed-guide-steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 18px; margin: 0; padding: 0; list-style: none; }
.embed-guide-steps li { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; min-width: 0; }
.embed-guide-steps strong { font-size: 15px; color: var(--ink); }
.embed-guide-steps p { margin: 0; font-size: 13px; line-height: 1.6; color: var(--ink-2); }
.embed-guide-steps small { font-size: 12px; line-height: 1.6; color: var(--ink-4); }
.embed-guide-steps :deep(.m-input-wrap) { width: 100%; }
.embed-guide-steps .embed-guide-error { color: var(--zhu); }
@media (max-width: 900px) { .embed-guide-steps { grid-template-columns: minmax(0, 1fr); } }
</style>
