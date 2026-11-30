import { expect, it } from 'vitest'
import { emptyStyleLearning, type StyleSample } from '@/types/styleLearning'
import { appendPersonalStyle, buildPersonalStyleBlock } from './stylePersonalization'

const now = '2026-11-30T00:00:00.000Z'
function sample(id: string, novelId: string, text: string, scene: StyleSample['scene'] = '对白'): StyleSample {
  return { id, novelId, kind: 'authored', scene, text, sourceId: id, createdAt: now }
}
function section(block: string, heading: string): string {
  const part = block.split('\n\n').find(text => text.startsWith(heading))!
  return part.slice(part.indexOf('\n') + 1)
}

it('enforces individual limits and includes headings and separators in the overall budget', () => {
  const state = { ...emptyStyleLearning(),
    profile: Array.from({ length: 10 }, (_, i) => ({ id: String(i), instruction: i + '档'.repeat(110),
      evidenceIds: [], status: 'confirmed' as const, editedByAuthor: false, updatedAt: now })),
    replacements: Array.from({ length: 30 }, (_, i) => ({ id: String(i), from: `原词${i}`, to: `新词${i}`,
      evidenceIds: [], count: 3, status: 'confirmed' as const, sentences: [], updatedAt: now })),
    samples: [sample('a', 'book', '样'.repeat(300)), sample('b', 'book', '例'.repeat(250))] }
  const block = buildPersonalStyleBlock({ state, novelId: 'book', scene: '对白', bookRules: '书'.repeat(1700) })
  expect([...section(block, '【本书规则】')]).toHaveLength(1600)
  expect([...section(block, '【作者档案】')].length).toBeLessThanOrEqual(600)
  expect([...section(block, '【个人替换】')].length).toBeLessThanOrEqual(200)
  expect([...section(block, '【文风示例】')].length).toBeLessThanOrEqual(600)
  expect([...block].length).toBeLessThanOrEqual(3000)
})

it('deduplicates instruction lines while leaving the example text intact', () => {
  const state = { ...emptyStyleLearning(),
    profile: [{ id: 'p', instruction: '留白\n用动作承接', evidenceIds: [], status: 'confirmed' as const, editedByAuthor: false, updatedAt: now }],
    samples: [sample('a', 'book', ' 留白 ')] }
  const block = buildPersonalStyleBlock({ state, novelId: 'book', scene: '对白', bookRules: '  留白\n留白  ' })
  expect(section(block, '【本书规则】')).toBe('留白')
  expect(section(block, '【作者档案】')).toBe('用动作承接')
  expect(section(block, '【文风示例】')).toBe(' 留白 ')
})

it('returns an empty string without any applicable content', () => {
  expect(buildPersonalStyleBlock({ state: emptyStyleLearning(), novelId: 'book', bookRules: ' \n ' })).toBe('')
})

it('prefers same-book, same-scene samples and appends the block to the user prompt', () => {
  const state = { ...emptyStyleLearning(), samples: [sample('a', 'other', '他书对白'),
    sample('b', 'book', '本书动作', '动作'), sample('c', 'book', '本书对白'), { ...sample('d', 'book', '反例对白'), kind: 'rerolled' as const }] }
  const block = buildPersonalStyleBlock({ state, novelId: 'book', context: '他说：“我要在渡口等你。”' })
  expect(section(block, '【文风示例】')).toBe('本书对白\n他书对白')
  expect(appendPersonalStyle([{ role: 'user', content: '写作要求' }], block)[0].content).toContain('输出格式优先于【作者写法】')
})
