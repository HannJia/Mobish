import { describe, expect, it } from 'vitest'
import type { Chapter, Novel } from '@/types/novel'
import { estimateFullImport, planFullImport, runnableUnits, type FullImportItem, type FullImportJob, type FullImportOptions } from './manuscriptFullImport'

const model = { id: 'model', modelName: 'model', baseUrl: 'https://example.test/v1', apiKey: 'test',
  name: 'Model', maxTokens: 1024, temperature: 0.5, topP: 1, contextWindow: 32_000 }

function chapter(index: number, volumeIndex = -1, summary = '抵达城镇'): Chapter {
  return { id: `c${index}`, volumeIndex, chapterIndex: index, title: `章名${index}`, content: '主角走进城镇。', summary } as Chapter
}

function options(...items: FullImportItem[]): FullImportOptions {
  return { items, concurrency: 2, budgetTokens: 50_000 }
}

function novelWith(...chapters: Chapter[]): Novel {
  return { chapters, volumes: [{ id: 'v0', volumeIndex: 0, title: '第一卷' }] } as Novel
}

function plan(novel: Novel, opts: FullImportOptions, config = model) {
  return planFullImport(novel, novel.chapters.map(chapter => chapter.id), opts, config)
}

describe('complete manuscript import planning', () => {
  it('plans only outline work, including unassigned chapters and excluding missing summaries', () => {
    const novel = novelWith(chapter(0), chapter(1, 0), chapter(2, 0, ''))
    const units = plan(novel, options('outline'))
    expect(units.map(unit => unit.id)).toEqual([
      'volume:-1:0', 'volume:0:0', 'book',
    ])
    expect(units[0].chapterIds).toEqual(['c0'])
    expect(units[2].dependsOn).toEqual(['volume:-1:0', 'volume:0:0'])
    expect(estimateFullImport(novel, units, model, 2, ['outline'])).toMatchObject({ requests: 3, originalChapters: 0, summaryChapters: 2, minutes: [1, 2] })
  })

  it('limits original text reads to the most recent chapters without limiting outlines', () => {
    const novel = novelWith(chapter(2), chapter(0), chapter(1))
    const units = plan(novel, { ...options('characters', 'outline'), recentCount: 2 })
    expect(units.filter(unit => unit.step === 'extract').map(unit => unit.chapterIds)).toEqual([['c1'], ['c2']])
    expect(units.find(unit => unit.step === 'book')!.chapterIds).toEqual(['c0', 'c1', 'c2'])
  })

  it('does not add a merge request for a single extract', () => {
    const novel = novelWith(chapter(0))
    const opts = options('settings')
    const units = plan(novel, opts)
    expect(units.map(unit => unit.id)).toEqual(['extract:c0:0'])
  })

  it('splits text by context and builds a merge tree with one root', () => {
    const content = ['甲'.repeat(1900), '乙'.repeat(1900), '丙'.repeat(1900)].join('\n')
    const novel = novelWith({ ...chapter(0), content }, ...Array.from({ length: 5 }, (_, i) => chapter(i + 1)))
    const small = { ...model, contextWindow: 4000 }
    const opts = options('foreshadowing')
    const units = plan(novel, opts, small)
    const extracts = units.filter(unit => unit.step === 'extract' && unit.chapterIds[0] === 'c0')
    expect(extracts.length).toBeGreaterThan(1)
    expect(extracts.map(unit => content.slice(unit.range!.start, unit.range!.end)).join('')).toBe(content)
    const merges = units.filter(unit => unit.step === 'merge')
    expect(merges.length).toBeGreaterThan(1)
    expect(merges.every(unit => unit.dependsOn.length >= 2)).toBe(true)
    const dependencies = new Set(units.flatMap(unit => unit.dependsOn))
    expect(merges.filter(unit => !dependencies.has(unit.id)).map(unit => unit.chapterIds)).toEqual([novel.chapters.map(item => item.id)])
    expect(estimateFullImport(novel, units, small, 2, opts.items).requests).toBe(units.length)
  })

  it('reduces volume batches before synthesizing the book', () => {
    const summary = '甲'.repeat(1700)
    const novel = novelWith(chapter(0, 0, summary), chapter(1, 0, summary))
    const small = { ...model, contextWindow: 4000 }
    const units = plan(novel, options('outline'), small)
    expect(units.map(unit => unit.id)).toEqual(['volume:0:0', 'volume:0:1', 'volume:0:2', 'book'])
    expect(units[2].dependsOn).toEqual(['volume:0:0', 'volume:0:1'])
    expect(units[3].dependsOn).toEqual(['volume:0:2'])
  })

  it('waits for dependencies and accepts a mix of completed and unavailable results', () => {
    const novel = novelWith(chapter(0), chapter(1), chapter(2))
    const units = plan(novel, options('characters'))
    const job = { units } as FullImportJob
    const [one, two, three, merge] = units
    expect(runnableUnits(job)).toEqual([one, two, three])
    one.status = 'done'; two.status = 'failed'; three.status = 'running'
    expect(runnableUnits(job)).toEqual([])
    three.status = 'skipped'
    expect(runnableUnits(job)).toEqual([merge])
    one.status = 'failed'
    expect(runnableUnits(job)).toEqual([])
    expect(merge.status).toBe('skipped')
  })

  it('skips the book when all volume results are unavailable', () => {
    const novel = novelWith(chapter(0))
    const units = plan(novel, options('outline'))
    const job = { units } as FullImportJob
    units[0].status = 'failed'
    expect(runnableUnits(job)).toEqual([])
    expect(units[1].status).toBe('skipped')
  })
})
