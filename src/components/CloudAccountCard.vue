<template>
  <section class="account-card paper-panel" aria-labelledby="account-card-title">
    <h3 id="account-card-title">账号与安全</h3>
    <p v-if="feedback" class="account-feedback" role="alert">{{ feedback }}</p>
    <p v-if="notice" class="account-note" role="status">{{ notice }}</p>

    <div v-if="account.status === 'deleting'" class="account-row account-deleting">
      <div>
        <b>账号正在注销</b>
        <p class="account-note">{{ deleteDate }} 起，云端的作品、配置和账号会一起删除。在此之前你可以撤销；这段时间只能查看，不能同步。本机作品不受影响。</p>
      </div>
      <button type="button" class="m-btn sm pri" :disabled="busy" @click="run(() => sync.cancelDeletion(), '已撤销注销，同步会继续。')">撤销注销</button>
    </div>

    <div class="account-row">
      <div>
        <b>邮箱</b>
        <p class="account-note">{{ emailLine }}</p>
      </div>
      <button v-if="!editing && account.status === 'active'" type="button" class="m-btn sm" @click="openEmail">
        {{ account.email ? '更换邮箱' : '绑定邮箱' }}
      </button>
    </div>
    <form v-if="editing && account.status === 'active'" class="account-form account-email" @submit.prevent="verify">
      <V3Field :label="sync.emailPurpose === 'change' ? '新邮箱' : '邮箱'">
        <V3Input v-model:value="email" inputmode="email" autocomplete="email" :maxlength="254" placeholder="name@example.com" />
      </V3Field>
      <V3Field v-if="sync.emailPurpose !== 'verify'" label="当前密码">
        <V3Input v-model:value="password" type="password" autocomplete="current-password" :maxlength="256" />
      </V3Field>
      <V3Field label="验证码">
        <div class="account-code">
          <V3Input v-model:value="code" inputmode="numeric" autocomplete="one-time-code" :maxlength="6" placeholder="6 位数字" />
          <button type="button" class="m-btn" :disabled="busy || cooldown > 0 || !email.trim() || (sync.emailPurpose !== 'verify' && !password)" @click="send">
            {{ cooldown ? `${cooldown} 秒后可重发` : sentTo ? '重新发送' : '发送验证码' }}
          </button>
        </div>
      </V3Field>
      <div class="account-actions">
        <button type="submit" class="m-btn pri" :aria-busy="busy" :disabled="busy || !/^\d{6}$/.test(code)">验证邮箱</button>
        <button v-if="sync.emailPurpose !== 'verify'" type="button" class="m-btn ghost" :disabled="busy" @click="closeEmail">取消</button>
      </div>
    </form>

    <div class="account-row">
      <div>
        <b>登录设备</b>
        <p class="account-note">看看哪些设备登录着这个账号，丢了的设备可以在这里让它退出。</p>
      </div>
      <button type="button" class="m-btn sm" :disabled="busy" @click="loadSessions">{{ sessions ? '刷新' : '查看' }}</button>
    </div>
    <ul v-if="sessions" class="account-sessions">
      <li v-for="item in sessions" :key="item.id">
        <span class="account-device">{{ item.kind === 'web' ? '官网账号页' : item.deviceName || '未命名设备' }}<span v-if="item.current" class="m-tag dai">这台设备</span></span>
        <span class="account-note">{{ day(item.createdAt) }} 登录</span>
        <button type="button" class="m-btn xs ghost" :disabled="busy" @click="revoke(item)">让它退出</button>
      </li>
    </ul>

    <details v-if="account.status === 'active'" class="account-delete">
      <summary>注销账号</summary>
      <p class="account-note">提交后有 7 天可以撤销。这 7 天里账号只能查看、不能同步；到期后云端的作品、配置和账号会一起删除，无法恢复。本机作品不受影响。</p>
      <form class="account-form" @submit.prevent="requestDeletion">
        <V3Field label="当前密码"><V3Input v-model:value="deletePassword" type="password" autocomplete="current-password" :maxlength="256" /></V3Field>
        <div class="account-actions"><button type="submit" class="m-btn danger" :disabled="busy || !deletePassword">注销账号</button></div>
      </form>
    </details>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import V3Field from '@/v3/components/form/V3Field.vue'
import V3Input from '@/v3/components/form/V3Input.vue'
import { useDialog } from '@/v3/feedback'
import { useCloudSyncStore } from '@/stores/cloudSync'
import type { CloudAccount, CloudAccountSession } from '@/services/cloudSyncModel'
import { errorText } from '@/services/userFacingError'

// 注册时验证码已经发出：面板把注册邮箱传进来，免得再填一遍。
const props = defineProps<{ registeredEmail?: string }>()
const sync = useCloudSyncStore()
const dialog = useDialog()
const account = computed(() => sync.account as CloudAccount)
const busy = ref(false)
const feedback = ref('')
const notice = ref('')
const editing = ref(false)
const email = ref('')
const password = ref('')
const code = ref('')
const sentTo = ref('')
const cooldown = ref(0)
const deletePassword = ref('')
const sessions = ref<CloudAccountSession[] | null>(null)
let timer: ReturnType<typeof setInterval> | undefined

const day = (time: number) => new Date(time).toLocaleDateString('zh-CN')
const deleteDate = computed(() => account.value.deleteAt ? day(account.value.deleteAt) : '7 天后')
const emailLine = computed(() => {
  const value = account.value
  if (value.email) return `${value.email}（已验证）`
  if (value.emailRequired) return '验证邮箱后才能同步。忘记密码时也用它找回。'
  return '还没绑定。绑定后，忘记密码时可以用邮箱找回。'
})

// 需要验证的新账号直接展开表单。
watch(() => sync.emailPurpose, purpose => { if (purpose === 'verify') editing.value = true }, { immediate: true })
watch(() => props.registeredEmail, value => {
  if (!value) return
  email.value = value
  sentTo.value = value
  startCooldown()
}, { immediate: true })
onBeforeUnmount(() => clearInterval(timer))

function startCooldown() {
  clearInterval(timer)
  cooldown.value = 60
  timer = setInterval(() => { if (--cooldown.value <= 0) clearInterval(timer) }, 1000)
}
async function run(action: () => Promise<unknown>, done?: string) {
  if (busy.value) return false
  busy.value = true
  feedback.value = ''
  notice.value = ''
  try {
    await action()
    if (done) notice.value = done
    return true
  } catch (cause) {
    feedback.value = errorText(cause, '操作未完成，请重试。')
    return false
  } finally { busy.value = false }
}
function openEmail() {
  editing.value = true
  email.value = ''
  password.value = ''
  code.value = ''
  sentTo.value = ''
}
function closeEmail() {
  editing.value = false
  password.value = ''
  code.value = ''
}
async function send() {
  const target = email.value.trim()
  const purpose = sync.emailPurpose
  if (await run(() => sync.sendEmailCode(target, purpose, purpose === 'verify' ? undefined : password.value),
    `验证码已发到 ${target}，10 分钟内有效。没收到的话看看垃圾邮件。`)) {
    sentTo.value = target
    startCooldown()
  }
}
async function verify() {
  const target = sentTo.value || email.value.trim()
  if (await run(() => sync.verifyEmail(target, sync.emailPurpose, code.value), '邮箱已验证。')) closeEmail()
}
async function loadSessions() {
  await run(async () => { sessions.value = await sync.listSessions() })
}
function revoke(item: CloudAccountSession) {
  dialog.warning({
    title: item.current ? '让这台设备退出登录？' : '让那台设备退出登录？',
    content: item.current ? '这台设备会马上退出，本机作品不受影响，之后可以重新登录。' : '那台设备下次同步时会被要求重新登录。',
    positiveText: '退出', negativeText: '取消',
    onPositiveClick: () => run(async () => {
      await sync.revokeSession(item)
      sessions.value = item.current ? null : sessions.value!.filter(other => other.id !== item.id)
    }),
  })
}
function requestDeletion() {
  dialog.warning({
    title: '注销账号？',
    content: '7 天后云端的作品、配置和账号会一起删除。在那之前随时可以撤销。',
    positiveText: '注销', negativeText: '取消',
    onPositiveClick: () => run(async () => {
      await sync.requestDeletion(deletePassword.value)
      deletePassword.value = ''
    }),
  })
}
</script>

<style scoped>
.account-card { padding: 24px; display: grid; gap: 16px; }
.account-card > h3 { font-size: 21px; margin: 0 0 4px; }
.account-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding-top: 14px; border-top: 1px solid var(--line); }
.account-card > h3 + .account-row, .account-card > p + .account-row { border-top: 0; padding-top: 0; }
.account-row b { font-size: 14px; }
.account-note { margin: 4px 0 0; font-size: 12px; line-height: 1.6; color: var(--ink-2); overflow-wrap: anywhere; }
.account-feedback { margin: 0; font-size: 13px; color: var(--zhu); overflow-wrap: anywhere; }
.account-deleting { padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--zhu-soft); }
.account-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 14px; }
.account-code { display: flex; gap: 8px; }
.account-code > :first-child { flex: 1; min-width: 0; }
.account-actions { grid-column: 1 / -1; display: flex; gap: 8px; }
.account-sessions { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.account-sessions li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 12px; padding: 6px 0; font-size: 13px; }
.account-sessions .account-note { margin: 0; }
.account-device { display: inline-flex; align-items: center; gap: 8px; min-width: 0; overflow-wrap: anywhere; }
.account-delete summary { cursor: pointer; font-size: 13px; color: var(--ink-2); padding: 4px 0; }
.account-delete .account-form { margin-top: 8px; }
@media (max-width: 600px) {
  .account-card { padding: 18px; }
  .account-form { grid-template-columns: minmax(0, 1fr); }
  .account-row { align-items: flex-start; }
}
</style>
