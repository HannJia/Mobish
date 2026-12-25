import { describe, expect, it } from 'vitest'
import type { Novel } from '@/types/novel'
import type { ImageProjectManifest } from '@/types/image'
import { characterCarriedItems, ensureCharacterDataPanel, ensureEquipmentItemPanel, transferEquipmentOwner } from './characterEquipmentImages'

function novel(): Novel {
  return {
    id: 'book', title: '测试作品', genre: '', subGenre: '', genreLabel: '', subGenreLabel: '', tags: [],
    targetWordCountMin: 1, targetWordCountMax: 2, currentWordCount: 0, writingStyle: {} as Novel['writingStyle'],
    writingMode: 'manual', settings: {} as Novel['settings'], outline: '', synopsis: '', volumes: [], chapters: [],
    characters: [
      { id: 'a', name: '甲', aliases: [], identity: '', personality: '', powerLevel: '', faction: '', status: '活跃', firstAppearChapter: 0, description: '', relationships: [], events: [], avatarColor: '' },
      { id: 'b', name: '乙', aliases: [], identity: '', personality: '', powerLevel: '', faction: '', status: '活跃', firstAppearChapter: 0, description: '', relationships: [], events: [], avatarColor: '' },
    ], chatHistory: [], knowledgeBaseIds: [], eventLog: [], storyArcs: [], chapterPlans: [], storyStateProposals: [],
    dataPanels: [], dataPanelChanges: [], chapterLengthPolicy: { minWords: 1, targetWords: 1, maxWords: 2 }, status: 'writing', createdAt: '', updatedAt: '',
  }
}

const manifest: ImageProjectManifest = { novelId: 'book', assets: [], placements: [{ targetKind: 'item', targetId: 'sword', assetId: 'asset', createdAt: '', updatedAt: '' }], generations: [], updatedAt: '' }

describe('character equipment image bindings', () => {
  it('creates one stable character panel and an item owned by it', () => {
    const book = novel()
    const owner = ensureCharacterDataPanel(book, book.characters[0])
    expect(ensureCharacterDataPanel(book, book.characters[0]).id).toBe(owner.id)
    const sword = ensureEquipmentItemPanel(book, { name: '青锋', description: '短剑', category: '装备', ownerCharacterId: 'a' })
    expect(sword.ownerItemId).toBe(owner.id)
    expect(sword.equipmentState).toBe('stored')
  })

  it('transfers the same item and image binding to the next character', () => {
    const book = novel()
    const sword = ensureEquipmentItemPanel(book, { name: '青锋', category: '装备', ownerCharacterId: 'a' })
    sword.id = 'sword'
    const first = characterCarriedItems(book, book.characters[0], manifest)
    expect(first[0].image?.targetId).toBe('sword')
    transferEquipmentOwner(book, sword.id, 'b')
    expect(characterCarriedItems(book, book.characters[0], manifest)).toHaveLength(0)
    expect(characterCarriedItems(book, book.characters[1], manifest)[0].image?.assetId).toBe('asset')
  })

  it('交接从该章末生效，改名保留持有人，失效的证据不会推断归属', () => {
    const book = novel()
    book.chapters = [{ id: 'ch2', chapterIndex: 1, content: '甲将青锋交给乙。' } as Novel['chapters'][number]]
    const item = ensureEquipmentItemPanel(book, { name: '青锋', category: '装备', ownerCharacterId: 'a' })
    const carried = (who: number, atChapterIndex: number) =>
      characterCarriedItems(book, book.characters[who], manifest, { atChapterIndex }).map(row => row.name)
    expect(() => transferEquipmentOwner(book, item.id, 'b', { name: '剑', chapterId: 'ch2', quote: '无效' })).toThrow()
    expect(carried(0, 1)).toEqual(['青锋'])
    transferEquipmentOwner(book, item.id, 'b', { name: '青锋', chapterId: 'ch2', quote: '青锋交给乙' })
    transferEquipmentOwner(book, item.id, undefined, { name: '剑' })
    expect(carried(0, 0)).toEqual(['剑'])
    expect(carried(1, 0)).toEqual([])
    expect(carried(0, 1)).toEqual([])
    expect(carried(1, 1)).toEqual(['剑'])
    book.chapters[0].content = '没有交接'
    expect(carried(1, 1)).toEqual([])
    expect(carried(0, 1)).toEqual([])
  })

  it('filters consumed and lost items while respecting a projected snapshot', () => {
    const book = novel()
    const panel = ensureCharacterDataPanel(book, book.characters[0])
    const kept = ensureEquipmentItemPanel(book, { name: '药瓶', category: '道具', ownerCharacterId: 'a' })
    const lost = ensureEquipmentItemPanel(book, { name: '旧剑', category: '装备', ownerCharacterId: 'a' })
    lost.equipmentState = 'lost'
    expect(characterCarriedItems(book, book.characters[0], manifest, { snapshots: [{ ...kept, ownerItemId: panel.id }] })).toHaveLength(1)
  })
})
