// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { stubBrowserDatabase } from '@/test/browserDatabase'
import type { BreakdownJob } from '@/services/bookBreakdownAnalysis'
import { makeBreakdownSource } from '@/services/bookBreakdownSource'
import { directoryVersion } from '@/services/deepBreakdown'
import { useBookBreakdownStore } from '@/stores/bookBreakdown'
import { useNovelStore } from '@/stores/novel'
import { dialogs, runDialogAction } from '@/v3/feedback'
import RhythmReference from '../outline/RhythmReference.vue'
import OriginalPanel from './OriginalPanel.vue'
import DeepResults from './DeepResults.vue'
import { followRhythm, publishStructure, rhythmFor, structureDestination } from './structureHandoff'

stubBrowserDatabase()
const source = makeBreakdownSource('原书', '第一章\n沈砚走进霜城，门在身后合上了。\n', { kind: 'file' }, undefined, true)
const text = '铺垫 · 先写限制\n升级 · 再付代价\n推动力 · 由诉求推动'

beforeEach(() => { localStorage.clear(); setActivePinia(createPinia()) })

async function savedJob() {
  const store = useBookBreakdownStore()
  await store.initialize()
  return store.save({
    id: crypto.randomUUID(), revision: 0, createdAt: '2026-12-24T00:00:00.000Z', source: { title: source.title, version: source.version, origin: source.origin }, title: source.title,
    scope: 'selected', selected: source.sections.map(s => s.key), singleBlock: null, topic: '结构精拆',
    model: { id: 'm', label: 'm', signature: 's' }, partLimit: 3800, calls: 2, tokens: 10000, attempts: 1,
    usage: { input: 1, output: 1, charged: 2, estimated: false }, status: 'complete', units: [], archive: [], handoffs: [],
    deep: { phase: 'sample', directoryVersion: directoryVersion(source), sample: source.sections.map(s => s.key), summaries: [], receipts: [] },
  } as BreakdownJob, source)
}

it('按参考节奏新建作品后，新书的逐章细纲能看到同一份节奏，重复调用不重复记录', async () => {
  const store = useBookBreakdownStore(), job = await savedJob()
  const receipt = await publishStructure(job, 'create', text, 4, '')
  expect(structureDestination(receipt)).toEqual({ path: '/create', query: { quickNote: receipt.target, rhythm: receipt.id } })
  await followRhythm(receipt.id, 'new-book')
  await followRhythm(receipt.id, 'new-book')
  expect(store.jobs.find(row => row.id === job.id)!.deep!.receipts.map(row => row.kind)).toEqual(['create', 'plan'])
  expect(rhythmFor(store.jobs, 'new-book')!.receipt).toMatchObject({ kind: 'plan', target: 'new-book', text, span: 4 })
  expect(rhythmFor(store.jobs, 'other-book')).toBeUndefined()
  await expect(followRhythm('missing', 'new-book')).rejects.toThrow('找不到这份节奏参考')
})

it('这本拆书正在分析时不写入，避免和分析进度冲突', async () => {
  const store = useBookBreakdownStore(), job = await savedJob()
  const receipt = await publishStructure(job, 'create', text, 2, '')
  store.runningId = job.id
  await expect(followRhythm(receipt.id, 'busy-book')).rejects.toThrow('正在分析')
  expect(rhythmFor(store.jobs, 'busy-book')).toBeUndefined()
})

it('逐章细纲显示本章的目标、情绪、钩子和曲线，移除后不再出现', async () => {
  const novels = useNovelStore(), store = useBookBreakdownStore()
  const novel = novels.addNovel({ genre: 'fantasy', subGenre: 'xuanhuan', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
    writingStyle: novels.defaultWritingStyle(), settings: novels.defaultSettings() })
  await publishStructure(await savedJob(), 'plan', text, 4, novel.id)
  const wrapper = mount(RhythmReference, { props: { novelId: novel.id, chapter: 7 }, global: { stubs: { RouterLink: true } } })
  await flushPromises()
  const content = wrapper.get('.rhythm').text()
  for (const part of ['升级', '本轮第 3 / 4 章', '章目标', '情绪', '章末钩子', '再付代价', '推动力 · 由诉求推动']) expect(content).toContain(part)
  expect(wrapper.findAll('.curve i')).toHaveLength(4)
  expect(wrapper.findAll('.curve i')[2].classes()).toContain('on')
  await wrapper.setProps({ chapter: 5 })
  expect(wrapper.get('.rhythm').text()).toContain('先写限制')

  await wrapper.findAll('button').find(button => button.text() === '移除参考')!.trigger('click')
  await runDialogAction(dialogs[0].id, 'positive')
  await flushPromises()
  expect(wrapper.find('.rhythm').exists()).toBe(false)
  expect(rhythmFor(store.jobs, novel.id)).toBeUndefined()
  wrapper.unmount()
})

it('带到一个去向后再回来，接着用上次改过的参考文字和每轮章数，也能恢复初稿', async () => {
  const store = useBookBreakdownStore(), job = await savedJob()
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/style', component: OriginalPanel }] })
  const open = (row: BreakdownJob) => mount(OriginalPanel, { props: { job: row, source }, global: { plugins: [router] } })
  const area = (panel: ReturnType<typeof open>) => (panel.get('textarea').element as HTMLTextAreaElement).value
  const first = open(job), draft = area(first)
  expect(first.text()).not.toContain('恢复初稿')
  first.unmount()
  await publishStructure(job, 'style', text, 6, '')
  const again = open(store.jobs.find(row => row.id === job.id)!)
  expect(area(again)).toBe(text)
  await again.findAll('button').find(item => item.text() === '恢复初稿')!.trigger('click')
  expect(area(again)).toBe(draft)
  again.unmount()
})

it('全书分析已经完成时，额度用完不再催着提高上限继续；样本阶段照旧提醒', async () => {
  const job = await savedJob()
  const view = (row: BreakdownJob) => mount(DeepResults, { props: { job: row, source, changed: false }, global: { stubs: { OriginalPanel: true, V3Modal: true } } })
  const spent = { ...job, attempts: job.calls }
  const full = view({ ...spent, deep: { ...job.deep!, phase: 'full' } })
  expect(full.text()).toContain('分析已经完成。想复核某一章时，再提高累计上限。')
  expect(full.text()).not.toContain('剩余额度不足')
  full.unmount()
  const stopped = view({ ...spent, status: 'budget', deep: { ...job.deep!, phase: 'full' } })
  expect(stopped.text()).toContain('剩余额度不足。请提高累计上限后继续。')
  stopped.unmount()
  const sample = view(spent)
  expect(sample.text()).toContain('下方可按全书估算填写')
  sample.unmount()
})
