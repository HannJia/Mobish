<template>
  <div class="ps-sheet">
    <button type="button" class="m-link ps-back" @click="emit('back')"><V3Icon name="chevL" size="s" />第 {{ chapterNumber }} 章细纲</button>
    <div class="ps-who">
      <CharacterAvatar v-if="avatar" :character="person" :avatar="avatar" :size="44" />
      <div>
        <h3>{{ person.name }}<span v-if="pov" class="m-tag zhu">视角</span><span v-else-if="inCast" class="m-tag dai">本章出场</span></h3>
        <small>截至第 {{ chapterNumber }} 章开始前 · 和典籍是同一张人物卡</small>
      </div>
    </div>

    <section class="ps-sec">
      <h4>资料<span class="sp" />
        <template v-if="edit">
          <button type="button" class="m-btn xs ghost" :disabled="busy" @click="edit = undefined">取消</button>
          <button type="button" class="m-btn xs pri" :disabled="busy" :aria-busy="busy" @click="saveProfile">{{ busy ? '正在保存…' : '保存到典籍' }}</button>
        </template>
        <button v-else type="button" class="m-btn xs ghost" @click="startEdit">改资料</button>
      </h4>
      <template v-if="edit">
        <label class="ps-f"><span>身份</span><input v-model="edit.identity" class="m-input" placeholder="一句话，例如：镇海司旧吏"></label>
        <label class="ps-f"><span>性格</span><input v-model="edit.personality" class="m-input" placeholder="例如：话少，记仇"></label>
        <label class="ps-f"><span>状态</span><select v-model="edit.status" class="m-select"><option v-for="value in STATUSES" :key="value">{{ value }}</option></select></label>
      </template>
      <template v-else>
        <div class="ps-f"><span>身份</span><b :class="{ empty: !person.identity }">{{ person.identity || '还没写' }}</b></div>
        <div class="ps-f"><span>性格</span><b :class="{ empty: !person.personality }">{{ person.personality || '还没写' }}</b></div>
        <div class="ps-f"><span>状态</span><b>{{ person.status }}</b></div>
      </template>
    </section>

    <section class="ps-sec">
      <h4>关系<small>截至本章开始前</small></h4>
      <ul v-if="relations.length" class="ps-rel">
        <li v-for="item in relations" :key="item.key"><button type="button" class="m-link" @click="emit('open', item.otherId)">{{ item.otherName }}</button><span>{{ item.relation }}</span></li>
      </ul>
      <p v-else class="ps-note">还没有记录的关系。写完正文后，审校提取的关系会出现在这里。</p>
    </section>

    <section class="ps-sec">
      <h4>知情<small>写这一章时 TA 知道什么</small></h4>
      <ul v-if="knowledge.length" class="ps-know">
        <li v-for="item in knowledge" :key="item.id"><em :class="item.state">{{ STATE_WORD[item.state] }}</em>{{ item.text }}<small>第 {{ item.since }} 章起</small></li>
      </ul>
      <p v-else class="ps-note">还没有知情记录。</p>
      <p class="ps-note">写正文时，「还不知道」的事 TA 不能直接说出来；审校会按这一栏核对。</p>
    </section>

    <div class="ps-foot">
      <button v-if="outline" type="button" class="m-btn xs ghost" :disabled="pov || busy" :title="pov ? '视角人物一定出场' : undefined" @click="toggleCast">
        {{ inCast ? '本章不出场' : '加进本章出场' }}</button>
      <router-link class="m-link" :to="{ path: `/codex/${novel.id}`, query: { character: person.id, atChapter: chapterNumber > 1 ? String(chapterNumber - 1) : undefined } }">
        在典籍看完整资料 →</router-link>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Character, Novel } from '@/types/novel'
import V3Icon from '@/v3/components/V3Icon.vue'
import CharacterAvatar from '@/components/CharacterAvatar.vue'
import { useMessage } from '@/v3/feedback'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { getCharacterStateSnapshot } from '@/services/reconstructionCharacterState'
import { getRelationshipProjection } from '@/services/relationshipProjection'
import { matchBookAvatars, novelAvatarEra } from '@/data/characterAvatars'
import { characterFieldSettings } from '@/services/characterFields'
import { errorText } from '@/services/userFacingError'

const props = defineProps<{ novel: Novel; person: Character; chapterNumber: number }>()
const emit = defineEmits<{ back: []; open: [characterId: string] }>()
const novels = useNovelStore()
const workspace = useReconstructionWorkspaceStore()
const message = useMessage()

const STATUSES: Character['status'][] = ['活跃', '退场', '死亡', '失踪', '待核对']
const STATE_WORD = { knows: '知道', false_belief: '误以为', suspects: '怀疑', does_not_know: '还不知道' } as const
const busy = ref(false)
const edit = ref<{ identity: string; personality: string; status: Character['status'] }>()
watch(() => props.person.id, () => { edit.value = undefined })

const avatar = computed(() => characterFieldSettings(props.novel.settings).hideAvatars ? undefined
  : matchBookAvatars(props.novel, novelAvatarEra(props.novel)).get(props.person.id)?.avatar)
const plan = computed(() => props.novel.chapterPlans?.find(item => item.status !== 'archived'
  && item.targetChapterStart === props.chapterNumber - 1 && item.targetChapterEnd === props.chapterNumber - 1))
const outline = computed(() => plan.value?.outline)
const pov = computed(() => outline.value?.viewpointCharacterId === props.person.id)
const inCast = computed(() => pov.value || !!outline.value?.castCharacterIds.includes(props.person.id))

const records = computed(() => workspace.getCanonMutations(props.novel.id))
/** 截至本章开始前：知道的在前，还不知道、怀疑的在后。 */
const knowledge = computed(() => {
  const rows = getCharacterStateSnapshot(props.novel, records.value, props.chapterNumber - 1).knowledge
    .filter(item => item.characterId === props.person.id)
  const order = (state: string) => state === 'knows' || state === 'false_belief' ? 0 : 1
  return rows.sort((a, b) => order(a.state) - order(b.state)).map(item => ({ id: item.id, state: item.state,
    text: item.state === 'false_belief' && item.belief ? item.belief : item.fact, since: item.knownSinceChapter + 1 }))
})
const relations = computed(() => getRelationshipProjection(props.novel, records.value, props.chapterNumber - 1, 'before').edges
  .filter(edge => edge.source.id === props.person.id || edge.target.id === props.person.id)
  .map((edge, index) => {
    const other = edge.source.id === props.person.id ? edge.target : edge.source
    return { key: `${other.id}:${index}`, otherId: other.id, otherName: other.name, relation: edge.relation }
  }))

function startEdit() {
  edit.value = { identity: props.person.identity, personality: props.person.personality, status: props.person.status }
}
async function run(action: () => Promise<unknown>, done: string) {
  busy.value = true
  try { await action(); message.success(done); return true }
  catch (cause) { message.error(errorText(cause, String(cause))); return false }
  finally { busy.value = false }
}
async function saveProfile() {
  const value = edit.value!
  if (await run(() => novels.updateCharacter(props.novel.id, props.person.id, { ...value }), '已保存到典籍')) edit.value = undefined
}
function toggleCast() {
  const current = plan.value!, id = props.person.id
  const cast = current.outline!.castCharacterIds
  const next = inCast.value ? cast.filter(item => item !== id) : [...cast, id]
  return run(() => workspace.saveChapterOutline(props.novel.id, { planId: current.id, chapterNumber: props.chapterNumber, title: current.title,
    outline: { ...current.outline!, castCharacterIds: next }, expectedUpdatedAt: current.updatedAt }),
  inCast.value ? `${props.person.name}不在本章出场了` : `${props.person.name}加进了本章出场`)
}
</script>

<style scoped>
.ps-sheet { display: grid; gap: 14px; }
.ps-back { justify-self: start; display: inline-flex; align-items: center; gap: 2px; font-size: 12.5px; }
.ps-who { display: flex; align-items: center; gap: 12px; }
.ps-who h3 { margin: 0; display: flex; align-items: center; gap: 8px; font: 600 18px/1.4 var(--f-serif); color: var(--ink); }
.ps-who small { color: var(--ink-3); font-size: 12px; }
.ps-sec { display: grid; gap: 8px; padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); }
.ps-sec h4 { margin: 0; display: flex; align-items: center; gap: 6px; font: 600 13.5px/1.4 var(--f-serif); color: var(--ink); }
.ps-sec h4 small { color: var(--ink-3); font: 400 12px var(--f-ui); }
.ps-sec h4 .sp { flex: 1; }
.ps-f { display: grid; grid-template-columns: 40px minmax(0, 1fr); align-items: center; gap: 10px; font-size: 13px; }
.ps-f > span { color: var(--ink-3); font-size: 12.5px; }
.ps-f b { font-weight: 400; color: var(--ink); }
.ps-f b.empty { color: var(--ink-4); }
.ps-rel, .ps-know { margin: 0; padding: 0; list-style: none; display: grid; gap: 6px; font-size: 13px; line-height: 1.6; }
.ps-rel li { display: flex; gap: 10px; }
.ps-rel li .m-link { flex: none; }
.ps-rel li span { color: var(--ink-2); }
.ps-know li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; color: var(--ink); }
.ps-know li em { flex: none; font-style: normal; font-size: 12px; padding: 0 6px; border-radius: 9px; background: var(--qing-soft); color: var(--qing); }
.ps-know li em.does_not_know { background: var(--zhu-soft); color: var(--zhu); }
.ps-know li em.suspects { background: var(--jin-soft); color: var(--jin); }
.ps-know li em.false_belief { background: var(--zi-soft); color: var(--zi); }
.ps-know li small { color: var(--ink-4); font: 12px var(--f-num); }
.ps-note { margin: 0; color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.ps-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; justify-content: space-between; }
.ps-foot .m-link { font-size: 12.5px; text-decoration: none; }
</style>
