import { defineStore } from 'pinia'
import { shallowRef } from 'vue'
import type { StyleProfile } from '@/types/styleProfile'

const storageKey = 'mobish.styleArchive.v1'

export const useStyleArchiveStore = defineStore('styleArchive', () => {
  const profiles = shallowRef<StyleProfile[]>([])
  const loadError = shallowRef(false)
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) || '[]')
    if (!Array.isArray(value) || value.some(row => !row?.id || !row.sections || !row.stats || !Array.isArray(row.anchors))) {
      throw new Error('文风库格式有误。')
    }
    // 早先从结构精拆存来的档案，来源里带着内部编号。
    profiles.value = value.map(row => ({ ...row, sourceLabel: String(row.sourceLabel || '').replace(/^(结构精拆) · [0-9a-f-]{36}$/, '$1') }))
  } catch { loadError.value = true }

  function commit(next: StyleProfile[]) {
    if (loadError.value) throw new Error('读取本机文风库失败，请重启后再试。')
    localStorage.setItem(storageKey, JSON.stringify(next))
    profiles.value = next
  }

  function save(profile: StyleProfile) {
    const saved = { ...profile, updatedAt: new Date().toISOString() }
    commit([saved, ...profiles.value.filter(item => item.id !== saved.id)])
    return saved
  }

  function remove(id: string) { commit(profiles.value.filter(item => item.id !== id)) }
  return { profiles, loadError, save, remove }
})
