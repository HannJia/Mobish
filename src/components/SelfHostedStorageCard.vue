<template>
  <section class="storage-card paper-panel" aria-label="同步到自己的存储">
    <div class="storage-head">
      <h3>同步到自己的存储</h3>
      <span v-if="config" class="m-tag" :class="config.verified ? 'qing' : 'jin'">{{ config.verified ? '连接正常' : '连接未通过测试' }}</span>
    </div>
    <p class="cloud-note">用你自己的 WebDAV 网盘或 S3 兼容存储，在几台电脑之间同步作品、知识库和灵感会话，不经过墨笔生花的服务器。内容按原样存进你的存储，不另外加密；模型设置和 API 密钥不会上传。</p>
    <p v-if="feedback" class="cloud-feedback" role="alert">{{ feedback }}</p>

    <template v-if="editing">
      <div class="m-seg" role="radiogroup" aria-label="存储类型">
        <button v-for="option in kinds" :key="option.value" type="button" role="radio" :class="{ on: form.kind === option.value }"
          :aria-checked="form.kind === option.value" :disabled="working" @click="form.kind = option.value">{{ option.label }}</button>
      </div>
      <form class="cloud-form" @submit.prevent="save">
        <template v-if="form.kind === 'webdav'">
          <label class="storage-wide">文件夹地址<V3Input v-model:value="form.url" aria-label="WebDAV 文件夹地址" autocomplete="off" :maxlength="2000" placeholder="https://网盘地址/dav/墨笔生花/" /></label>
          <label>用户名<V3Input v-model:value="form.username" aria-label="WebDAV 用户名" autocomplete="off" :maxlength="200" /></label>
          <label>密码<V3Input v-model:value="form.password" aria-label="WebDAV 密码" type="password" autocomplete="new-password" :maxlength="1000" :placeholder="keepsSecret ? '不修改就留空' : '有的网盘要填应用密码'" /></label>
        </template>
        <template v-else>
          <label class="storage-wide">服务地址<V3Input v-model:value="form.endpoint" aria-label="S3 服务地址" autocomplete="off" :maxlength="500" placeholder="https://s3.服务商.com" /></label>
          <label>区域<V3Input v-model:value="form.region" aria-label="S3 区域" autocomplete="off" :maxlength="64" placeholder="例如 us-east-1，R2 填 auto" /></label>
          <label>存储桶<V3Input v-model:value="form.bucket" aria-label="S3 存储桶" autocomplete="off" :maxlength="63" /></label>
          <label>目录前缀<V3Input v-model:value="form.prefix" aria-label="S3 目录前缀" autocomplete="off" :maxlength="500" placeholder="可不填，例如 mobish/" /></label>
          <label class="cloud-toggle storage-switch">路径寻址<V3Switch :value="form.pathStyle" aria-label="使用路径寻址" :disabled="working" @update:value="value => form.pathStyle = value" /></label>
          <label>Access Key ID<V3Input v-model:value="form.accessKeyId" aria-label="Access Key ID" autocomplete="off" :maxlength="200" /></label>
          <label>Secret Access Key<V3Input v-model:value="form.secretAccessKey" aria-label="Secret Access Key" type="password" autocomplete="new-password" :maxlength="500" :placeholder="keepsSecret ? '不修改就留空' : ''" /></label>
          <p class="cloud-note storage-wide">MinIO 等自己搭的服务通常要打开「路径寻址」。</p>
        </template>
        <div class="cloud-controls storage-wide">
          <button type="submit" class="m-btn pri" :aria-busy="working" :disabled="working || !formComplete">{{ working ? '正在测试…' : '保存并测试连接' }}</button>
          <button v-if="config" type="button" class="m-btn ghost" :disabled="working" @click="editing = false">取消</button>
        </div>
      </form>
      <p class="cloud-note">密码和密钥用系统安全存储加密保存在这台电脑上。测试连接会在存储里建一个「mobish」文件夹，并写入、删除一个临时文件，确认能安全地防止两台电脑互相覆盖。</p>
    </template>

    <template v-else-if="config">
      <dl class="storage-summary">
        <div><dt>类型</dt><dd>{{ config.kind === 'webdav' ? 'WebDAV' : 'S3 兼容存储' }}</dd></div>
        <div><dt>位置</dt><dd>{{ config.kind === 'webdav' ? readable(config.url) : `${config.endpoint} · ${config.bucket}${config.prefix ? '/' + config.prefix : ''}` }}</dd></div>
        <div><dt>账号</dt><dd>{{ config.kind === 'webdav' ? config.username : config.accessKeyId }}</dd></div>
      </dl>
      <div class="cloud-controls">
        <button type="button" class="m-btn" :disabled="working || sync.busy" @click="startEditing">修改设置</button>
        <button type="button" class="m-btn" :aria-busy="working" :disabled="working || sync.busy" @click="perform(() => sync.testStorage())">重新测试连接</button>
        <button v-if="!bound" type="button" class="m-btn ghost" :disabled="working || sync.busy" @click="confirmClear">清除设置</button>
      </div>

      <div v-if="!bound" class="storage-start">
        <p class="cloud-note">开始后，存储里已有的内容会下载到这台电脑；这台电脑独有的作品要你勾选后才上传。覆盖本机内容前会先自动留一份恢复点。</p>
        <button type="button" class="m-btn pri" :disabled="working || sync.busy || !config.verified" @click="perform(() => sync.enableSelfHosted())">开始同步</button>
      </div>
      <div v-else class="storage-start">
        <div class="cloud-controls storage-sync-row">
          <label class="cloud-toggle">自动同步<V3Switch :value="sync.state.enabled" :disabled="working || sync.busy" aria-label="自动同步到自己的存储" @update:value="value => perform(() => sync.setEnabled(value))" /></label>
          <button type="button" class="m-btn" :aria-busy="sync.busy" :disabled="!sync.state.enabled || working || sync.busy" @click="sync.syncNow()">
            <V3Icon name="refresh" size="s" :class="{ 'cloud-spin': sync.busy }" />{{ sync.busy ? '正在同步…' : '立即同步' }}
          </button>
        </div>
        <p class="cloud-note">上次同步：{{ sync.state.lastSync ? new Date(sync.state.lastSync).toLocaleString('zh-CN') : '尚未同步' }}</p>
        <button type="button" class="m-btn ghost sm" :disabled="working || sync.busy || sync.state.enabled" :title="sync.state.enabled ? '先关掉自动同步' : undefined" @click="confirmUnbind">解除绑定</button>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { errorText } from '@/services/userFacingError'
import { useDialog } from '@/v3/feedback'
import V3Icon from '@/v3/components/V3Icon.vue'
import V3Input from '@/v3/components/form/V3Input.vue'
import V3Switch from '@/v3/components/form/V3Switch.vue'
import { useCloudSyncStore } from '@/stores/cloudSync'

const sync = useCloudSyncStore()
const dialog = useDialog()
const kinds = [{ value: 'webdav', label: 'WebDAV 网盘' }, { value: 's3', label: 'S3 兼容存储' }] as const
const config = computed(() => sync.storageConfig)
const bound = computed(() => sync.selfHosted)
const editing = ref(!config.value)
const working = ref(false)
const feedback = ref('')
const form = reactive({
  kind: 'webdav' as 'webdav' | 's3', url: '', username: '', password: '',
  endpoint: '', region: '', bucket: '', prefix: '', pathStyle: false, accessKeyId: '', secretAccessKey: '',
})
// 已保存过同一类型的配置时，密码 / 密钥留空表示沿用。
const keepsSecret = computed(() => config.value?.kind === form.kind)
const formComplete = computed(() => form.kind === 'webdav'
  ? !!(form.url.trim() && form.username.trim() && (form.password || keepsSecret.value))
  : !!(form.endpoint.trim() && form.region.trim() && form.bucket.trim() && form.accessKeyId.trim() && (form.secretAccessKey || keepsSecret.value)))

// 地址里的中文文件夹名按原样显示，不显示 %E5… 这样的编码。
function readable(url: string) {
  try { return decodeURI(url) } catch { return url }
}
function startEditing() {
  const current = config.value
  if (current) {
    form.kind = current.kind
    if (current.kind === 'webdav') Object.assign(form, { url: current.url, username: current.username })
    else Object.assign(form, { endpoint: current.endpoint, region: current.region, bucket: current.bucket, prefix: current.prefix, pathStyle: current.pathStyle, accessKeyId: current.accessKeyId })
  }
  form.password = ''
  form.secretAccessKey = ''
  feedback.value = ''
  editing.value = true
}
async function perform(action: () => Promise<unknown>) {
  if (working.value) return false
  working.value = true
  feedback.value = ''
  try { await action(); return true }
  catch (cause) { feedback.value = errorText(cause, '操作未完成，请重试。'); return false }
  finally { working.value = false }
}
async function save() {
  const input = form.kind === 'webdav'
    ? { kind: 'webdav' as const, url: form.url.trim(), username: form.username.trim(), password: form.password }
    : { kind: 's3' as const, endpoint: form.endpoint.trim(), region: form.region.trim(), bucket: form.bucket.trim(), prefix: form.prefix.trim(), pathStyle: form.pathStyle, accessKeyId: form.accessKeyId.trim(), secretAccessKey: form.secretAccessKey }
  const saved = await perform(async () => {
    await sync.saveStorageConfig(input)
    form.password = ''
    form.secretAccessKey = ''
    editing.value = false
    await sync.testStorage()
  })
  if (!saved && config.value) editing.value = false
}
function confirmClear() {
  dialog.warning({ title: '清除存储设置？', content: '会删除这台电脑上保存的地址和密码，存储里的内容不受影响。',
    positiveText: '清除', negativeText: '取消',
    onPositiveClick: () => perform(async () => { await sync.clearStorageConfig(); editing.value = true }) })
}
function confirmUnbind() {
  dialog.warning({ title: '解除和这个存储的绑定？', content: '这台电脑上的作品和存储里的内容都保留。解除后可以换一个存储，重新开始时会再比对一次两边的内容；还没处理的版本冲突会作废，未选的版本仍能在「历史版本备份」里导出。',
    positiveText: '解除绑定', negativeText: '取消',
    onPositiveClick: () => perform(() => sync.unbindSelfHosted()) })
}
</script>

<style scoped>
.storage-card { padding: 24px; display: grid; gap: 4px; min-width: 0; }
.storage-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.storage-head h3 { font-size: 21px; margin: 0; }
.cloud-note { margin: 10px 0; font-size: 12px; line-height: 1.6; color: var(--ink-2); overflow-wrap: anywhere; }
.cloud-feedback { font-size: 13px; color: var(--zhu); overflow-wrap: anywhere; }
.cloud-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; margin-top: 14px; }
.cloud-form label { display: grid; gap: 6px; font-size: 13px; min-width: 0; }
.storage-wide { grid-column: 1 / -1; }
.cloud-controls, .cloud-toggle { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.cloud-toggle { font-size: 13px; }
.cloud-form .storage-switch { display: flex; align-self: end; min-height: 32px; }
.storage-summary { display: grid; gap: 6px; margin: 12px 0 14px; font-size: 13px; }
.storage-summary > div { display: grid; grid-template-columns: 56px minmax(0, 1fr); gap: 8px; }
.storage-summary dt { color: var(--ink-3); }
.storage-summary dd { margin: 0; overflow-wrap: anywhere; }
.storage-start { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--line); }
.storage-sync-row { justify-content: space-between; }
.cloud-spin { animation: storage-spin 1s linear infinite; }
@keyframes storage-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .cloud-spin { animation: none; } }
@media (max-width: 600px) { .storage-card { padding: 18px; } .cloud-form { grid-template-columns: minmax(0, 1fr); } }
</style>
