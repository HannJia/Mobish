import { describe, expect, it } from 'vitest'
import { characterAvatars, genericAvatars, inferAvatarEra, matchBookAvatars, novelAvatarEra, type AvatarBook, type AvatarCharacter } from './characterAvatars'

const person = (id: string, name: string, extra: Partial<AvatarCharacter> = {}): AvatarCharacter => ({ id, name, identity: '', ...extra })
const book = (characters: AvatarCharacter[], extra: Partial<AvatarBook> = {}): AvatarBook => ({ characters, chapters: [], storyArcs: [], ...extra })

describe('内置水墨头像', () => {
  it('offers eighty distinct portraits on five 4×4 atlases and six 2×2 generic busts', () => {
    expect(characterAvatars).toHaveLength(80)
    expect(new Set(characterAvatars.map(avatar => avatar.id)).size).toBe(80)
    expect(new Set(characterAvatars.map(avatar => `${avatar.src}:${avatar.col}:${avatar.row}`)).size).toBe(80)
    expect(new Set(characterAvatars.map(avatar => avatar.src)).size).toBe(5)
    for (const avatar of characterAvatars) expect(avatar.col < 4 && avatar.row < 4 && !avatar.grid).toBe(true)
    expect(genericAvatars).toHaveLength(6)
    for (const avatar of genericAvatars) expect(avatar.grid === 2 && avatar.col < 2 && avatar.row < 2).toBe(true)
    for (const era of ['ancient', 'modern'] as const) expect(genericAvatars.filter(avatar => avatar.era === era).map(avatar => avatar.gender)).toEqual(['male', 'female', undefined])
  })

  it('infers the era from the book genre', () => {
    expect(inferAvatarEra('都市 商战职场')).toBe('modern')
    expect(inferAvatarEra('古代修仙')).toBe('ancient')
    expect(novelAvatarEra({ genre: 'urban', subGenre: '', genreLabel: '都市', settings: { worldBuilding: { worldType: '' } } } as never)).toBe('modern')
  })
})

describe('整本书配头像', () => {
  it('recognises the protagonist from the book settings and uses its gender and age', () => {
    const lead = person('lead', '沈砚')
    const match = matchBookAvatars(book([lead], { settings: { protagonist: { name: '沈砚', gender: '男', age: '二十二', background: '镇海司旧吏' } } }), 'ancient').get('lead')!
    expect(match.important).toBe(true)
    expect(match.manual).toBe(false)
    const avatar = characterAvatars.find(item => item.id === match.avatar!.id)!
    expect(avatar.gender).toBe('male')
    expect(avatar.category).not.toBe('villain')
    expect(['ink-mentor-m', 'ink-support-05']).not.toContain(avatar.id)
    expect(match.why).toContain('作品设定的主角')
  })

  it('gives ordinary supporting characters the shared generic bust, split only by gender', () => {
    const guards = ['甲', '乙', '丙', '丁'].map((name, index) => person('g' + index, '护卫' + name, { identity: '镇海司男护卫' }))
    const matches = matchBookAvatars(book([...guards, person('maid', '春桃', { identity: '丫鬟，少女' })]), 'ancient')
    expect(new Set(guards.map(guard => matches.get(guard.id)!.avatar!.id))).toEqual(new Set(['generic-ancient-male']))
    expect(matches.get('maid')!.avatar!.id).toBe('generic-ancient-female')
    expect(matches.get('g0')!.why).toContain('普通配角')
  })

  it('uses the neutral bust when gender is unknown and asks for it', () => {
    const match = matchBookAvatars(book([person('spy', '顾听澜', { identity: '镇海司密探' })]), 'modern').get('spy')!
    expect(match.avatar!.id).toBe('generic-modern')
    expect(match.why).toContain('看不出性别')
    expect(match.hint).toContain('性别')
  })

  it('treats story-arc members and frequent characters as important and avoids repeating their portraits', () => {
    const doctors = [person('d1', '苏晚', { identity: '回春堂女医' }), person('d2', '林芷', { identity: '药铺女大夫' })]
    const frequent = person('f', '老周', { identity: '男掌柜' })
    const chapters = ['老周开门', '老周记账', '老周收铺', '无人'].map((content, index) => ({ id: 'c' + index, content }))
    const matches = matchBookAvatars(book([...doctors, frequent], { chapters, storyArcs: [{ title: '医馆旧案', characterIds: ['d1', 'd2'] }] }), 'ancient')
    expect(matches.get('d1')!.important && matches.get('d2')!.important).toBe(true)
    expect(matches.get('d1')!.avatar!.id).not.toBe(matches.get('d2')!.avatar!.id)
    expect(matches.get('d1')!.why).toContain('医馆旧案')
    expect(matches.get('f')!.important).toBe(true)
    expect(matches.get('f')!.why).toContain('出场 3 章')
  })

  it('follows the gender and importance the author set, and keeps manual portraits out of the pool', () => {
    const manual = person('m', '白鹭', { avatarId: 'ancient-heroine-03' })
    const healer = person('h', '柳昭', { identity: '医女', gender: 'female', important: true })
    const minor = person('n', '顾行舟', { identity: '主角', gender: 'male', important: false })
    const matches = matchBookAvatars(book([manual, healer, minor]), 'ancient')
    expect(matches.get('m')).toMatchObject({ manual: true, avatar: { id: 'ancient-heroine-03' } })
    expect(matches.get('h')!.avatar!.id).not.toBe('ancient-heroine-03')
    expect(characterAvatars.find(item => item.id === matches.get('h')!.avatar!.id)!.gender).toBe('female')
    expect(matches.get('h')!.why).toContain('你标为重要人物')
    expect(matches.get('n')).toMatchObject({ important: false, avatar: { id: 'generic-ancient-male' } })
  })

  it('uses the uploaded picture as one whole tile and leaves no picture when the author turns it off', () => {
    const uploaded = person('u', '白鹭', { avatarImage: 'data:image/webp;base64,AAAA', gender: 'female', important: true })
    const off = person('o', '顾行舟', { avatarOff: true, gender: 'male', important: true })
    const matches = matchBookAvatars(book([uploaded, off, person('h', '柳昭', { identity: '医女', gender: 'female', important: true })]), 'ancient')
    expect(matches.get('u')).toMatchObject({ manual: true, avatar: { src: 'data:image/webp;base64,AAAA', grid: 1, col: 0, row: 0 } })
    expect(matches.get('o')).toMatchObject({ manual: true, important: true })
    expect(matches.get('o')!.avatar).toBeUndefined()
    expect(characterAvatars.some(item => item.id === matches.get('h')!.avatar!.id)).toBe(true)
  })

  it('previews the form draft against the rest of the book without saving', () => {
    const saved = person('a', '柳昭')
    expect(matchBookAvatars(book([saved]), 'ancient').get('a')!.avatar!.id).toBe('generic-ancient')
    const draft = { ...saved, identity: '回春堂女医，年方十八', important: true }
    const match = matchBookAvatars(book([saved]), 'ancient', draft).get('a')!
    expect(characterAvatars.find(item => item.id === match.avatar!.id)).toMatchObject({ gender: 'female' })
    expect(matchBookAvatars(book([saved]), 'ancient', person('preview', '新人', { gender: 'male' })).get('preview')!.avatar!.id).toBe('generic-ancient-male')
  })

  it('is stable for the same book', () => {
    const people = [person('a', '甲', { identity: '女主' }), person('b', '乙', { identity: '反派，宗门女长老' }), person('c', '丙', { identity: '男主，少年剑客' })]
    const ids = (map: ReturnType<typeof matchBookAvatars>) => [...map.values()].map(item => item.avatar!.id)
    expect(ids(matchBookAvatars(book(people), 'ancient'))).toEqual(ids(matchBookAvatars(book(people.map(item => ({ ...item }))), 'ancient')))
    expect(characterAvatars.find(item => item.id === matchBookAvatars(book(people), 'ancient').get('b')!.avatar!.id)!.category).toBe('villain')
  })
})
