import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { Novel } from '@/types/novel'
import type { StyleLearningState } from '@/types/styleLearning'
import type { ModelConfig } from './config'
import * as learning from '@/services/styleLearning'
import * as profile from '@/services/styleProfile'
import { confirmedReplacements } from '@/services/styleReplacements'
import { buildPersonalStyleBlock } from '@/services/stylePersonalization'
import { loadStyleLearning, saveStyleLearning } from '@/services/styleLearningStorage'

const timestamp = () => new Date().toISOString()

export const useStyleLearningStore = defineStore('styleLearning', () => {
  const state = ref(loadStyleLearning())
  const lastError = ref('')

  function load() {
    state.value = loadStyleLearning()
    lastError.value = ''
    return state.value
  }

  function commit(next: StyleLearningState): boolean {
    if (next === state.value) return true
    if (!saveStyleLearning(next)) {
      // Publish after storage succeeds so the UI keeps the last durable version on failure.
      lastError.value = '文风学习记录未能保存：本机文风存储不可写。'
      return false
    }
    state.value = next
    lastError.value = ''
    return true
  }

  async function extractStyleProfile(model: ModelConfig, plan: profile.ProfileExtractionPlan, now: string, signal: AbortSignal) {
    const opening = state.value
    const result = await profile.extractStyleProfile(model, opening, plan, now, signal)
    return commit(profile.mergeExtractedProfile(state.value, opening, result))
  }

  function collectAuthorSamples(novelId: string, chapters: learning.ImportedChaptersEvent['chapters'], authoredBySelf: boolean) {
    if (!authoredBySelf) return false
    return commit(learning.recordImportedChapters(state.value, { novelId, chapters, sourceId: 'import:' + novelId, now: timestamp() }))
  }

  function personalStyleFor(novel: Novel, context: string) {
    return buildPersonalStyleBlock({ state: state.value, bookRules: novel.writingStyle.sampleRules,
      binding: novel.writingStyle.styleBinding, novelId: novel.id, context })
  }

  return {
    load, state, lastError, collectAuthorSamples, personalStyleFor, extractStyleProfile,
    recordAuthoredText: (event: learning.AuthoredTextEvent) => commit(learning.recordAuthoredText(state.value, event)),
    recordImportedChapters: (event: learning.ImportedChaptersEvent) => commit(learning.recordImportedChapters(state.value, event)),
    recordAcceptedEdit: (event: learning.AcceptedEditEvent) => commit(learning.recordAcceptedEdit(state.value, event)),
    recordRejected: (event: learning.RejectedStyleEvent) => commit(learning.recordRejected(state.value, event)),
    shouldRemindExtract: () => learning.shouldRemindExtract(state.value),
    confirmedReplacements: () => confirmedReplacements(state.value),
    confirmProfileEntry: (id: string, now = timestamp()) => commit(profile.confirmProfileEntry(state.value, id, now)),
    editProfileEntry: (id: string, instruction: string, now = timestamp()) => commit(profile.editProfileEntry(state.value, id, instruction, now)),
    deleteProfileEntry: (id: string) => commit(profile.deleteProfileEntry(state.value, id)),
    deleteSample: (id: string) => commit(learning.deleteSample(state.value, id)),
    setExtractMode: (mode: StyleLearningState['extractMode']) => commit(profile.setExtractMode(state.value, mode)),
    confirmReplacement: (id: string, now = timestamp()) => commit(profile.confirmReplacement(state.value, id, now)),
    disableReplacement: (id: string, now = timestamp()) => commit(profile.disableReplacement(state.value, id, now)),
    deleteReplacement: (id: string) => commit(profile.deleteReplacement(state.value, id)),
  }
})
