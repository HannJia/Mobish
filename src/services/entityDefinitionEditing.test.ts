import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { characterStateFixture, stateTestTime as now } from '@/test/characterStateFixture'
import type { Character, EventLogEntry } from '@/types/novel'
import { matchBookAvatars, novelAvatarEra } from '@/data/characterAvatars'
import { applyEntityDefinitionEdit, type EntityDefinitionEdit } from './entityDefinitionEditing'

beforeEach(() => setActivePinia(createPinia()))
function fixture() {
  const novel = JSON.parse(JSON.stringify(characterStateFixture().novel)) as ReturnType<typeof characterStateFixture>['novel']
  let sequence = 0
  const apply = (edit: EntityDefinitionEdit) => applyEntityDefinitionEdit(novel, edit, now, () => 'edit-' + ++sequence)
  const update = (target: Character | EventLogEntry, kind: 'character' | 'event', updates: Partial<Character> | Partial<EventLogEntry>) => apply({ action: 'update', kind, entityId: target.id, expectedEntity: JSON.stringify(target), updates })
  return { novel, apply, update }
}

describe('author definition editing', () => {
  it('creates explicit author definitions and invalidates only written chapters, retaining locks and reports', () => {
    const { novel, apply } = fixture()
    novel.chapters[0].status = 'finalized'; novel.chapters[0].contentReview = '旧报告'
    novel.chapters[1].status = 'locked'; novel.chapters[1].contentReviewSignature = 'old'
    novel.chapters[2].content = ''; novel.chapters[2].status = 'draft'
    const result = apply({ action: 'create', kind: 'character', data: { name: ' **白  舟** ' } })
    expect(result.entity).toMatchObject({ name: '白 舟', status: '活跃', relationships: [] })
    expect(result.entity?.provenance?.revisions[0].source).toEqual({ kind: 'author' })
    expect(result.reviewChapterIds).toEqual(novel.chapters.slice(0, 2).map(chapter => chapter.id))
    expect(novel.chapters[0]).toMatchObject({ status: 'writing', contentReview: '旧报告', contentReviewSignature: '' })
    expect(novel.chapters[1]).toMatchObject({ status: 'locked', contentReviewSignature: '' })
    expect(novel.chapters[2].status).toBe('draft')
  })

  it('keeps a foreshadowing truth as author-only data without a provenance revision or whole-book reopening', () => {
    const { novel, apply, update } = fixture()
    novel.chapters[0].status = 'finalized'
    const truth = { content: ' 古灯属于凶手 ', visibility: { mode: 'from-chapter' as const, chapter: 3 } }
    const event = apply({ action: 'create', kind: 'event', data: { chapterIndex: 0, title: '古灯', description: '古灯一直没亮', characters: [], type: '伏笔', truth } }).entity as EventLogEntry
    expect(event.truth).toEqual({ content: '古灯属于凶手', visibility: { mode: 'from-chapter', chapter: 3 } })
    novel.chapters[0].status = 'finalized'
    const revisions = event.provenance?.revisions.length
    const result = update(event, 'event', { truth: { content: '古灯属于师父', visibility: { mode: 'never' } } })
    const saved = result.entity as EventLogEntry
    expect(saved.truth).toEqual({ content: '古灯属于师父', visibility: { mode: 'never' } })
    expect(saved.provenance?.revisions.length).toBe(revisions)
    expect(result.reviewChapterIds).toEqual([])
    expect(novel.chapters[0].status).toBe('finalized')
    const cleared = update(saved, 'event', { truth: { content: '  ', visibility: { mode: 'never' } } }).entity as EventLogEntry
    expect('truth' in cleared).toBe(false)
    expect(() => update(cleared, 'event', { truth: { content: '答案', visibility: { mode: 'from-chapter', chapter: 0 } } })).toThrow('什么时候告诉 AI')
    const plain = apply({ action: 'create', kind: 'event', data: { chapterIndex: 0, title: '相遇', description: '两人相遇', characters: [], type: '主线', truth } }).entity as EventLogEntry
    expect('truth' in plain).toBe(false)
  })

  it('uses the draft ID for the character and generates a separate revision ID', () => {
    const { apply } = fixture()
    const { entity } = apply({ action: 'create', kind: 'character', entityId: 'draft-1', data: { name: '白舟' } })
    expect(entity?.id).toBe('draft-1')
    expect(entity?.provenance?.revisions[0]).toMatchObject({ id: 'author-entity:edit-1' })
  })

  it('rejects normalized duplicate names without silently merging author data', () => {
    const { novel, apply } = fixture(), before = JSON.stringify(novel)
    expect(() => apply({ action: 'create', kind: 'character', data: { name: '**林澈**', identity: '无意覆盖' } })).toThrow('同名')
    expect(JSON.stringify(novel)).toBe(before)
  })

  it.each([
    { id: 'forged' }, { provenance: { revisions: [] } }, { firstAppearChapter: -1 }, { status: 'unknown' }, { aliases: [7] },
    { gender: 'unknown' }, { important: 'yes' },
  ])('rejects invalid or internal character fields: %j', data => {
    const { novel, apply } = fixture(), before = JSON.stringify(novel)
    expect(() => apply({ action: 'create', kind: 'character', data: { name: '独立角色', ...data } as Partial<Character> })).toThrow()
    expect(JSON.stringify(novel)).toBe(before)
  })

  it('updates the supplied relationship by ID and refuses self or absent targets', () => {
    const { novel, update } = fixture(), [left, right] = novel.characters
    const result = update(left, 'character', { relationships: [{ targetId: right.id, targetName: '过时称呼', relation: '同伴', dimension: 'allegiance' }] })
    expect((result.entity as Character).relationships).toEqual([{ targetId: right.id, targetName: right.name, relation: '同伴', dimension: 'allegiance' }])
    const current = novel.characters[0], before = JSON.stringify(novel)
    for (const targetId of [left.id, 'missing']) expect(() => update(current, 'character', { relationships: [{ targetId, targetName: right.name, relation: '同伴' }] })).toThrow()
    expect(JSON.stringify(novel)).toBe(before)
  })

  it('changes only display fields for avatar edits and does not reaffirm canonical facts', () => {
    const { novel, update } = fixture(), character = novel.characters[0]
    character.relationships = [{ targetId: novel.characters[1].id, targetName: '过去的称呼', relation: '同伴', dimension: 'allegiance' }]
    novel.chapters[0].status = 'finalized'; novel.chapters[0].contentReviewSignature = 'current'
    const result = update(character, 'character', { avatarId: 'ink-scholar-f' })
    expect(result.reviewChapterIds).toEqual([])
    expect(result.entity?.provenance).toBeUndefined()
    expect((result.entity as Character).relationships[0].targetName).toBe('过去的称呼')
    expect(novel.chapters[0]).toMatchObject({ status: 'finalized', contentReviewSignature: 'current' })
  })

  it('pins existing portraits before an edit without adding revisions to the other characters', () => {
    const { novel, update } = fixture(), [edited, other] = novel.characters
    for (const character of [edited, other]) Object.assign(character, { identity: '医者', gender: 'male', important: true })
    const matches = matchBookAvatars(novel, novelAvatarEra(novel))
    const provenance = other.provenance
    const { entity } = update(edited, 'character', { identity: '剑客' })
    expect(entity).toMatchObject({ autoAvatarId: matches.get(edited.id)!.avatar!.id })
    expect(other.autoAvatarId).toBe(matches.get(other.id)!.avatar!.id)
    expect(other.provenance).toBe(provenance)
  })

  it('retains the remaining automatic portrait after deleting the first important character', () => {
    const { novel, apply } = fixture()
    novel.characters = []
    const create = (entityId: string, name: string) => apply({
      action: 'create', kind: 'character', entityId, data: { name, identity: '医者', gender: 'male', important: true },
    }).entity as Character
    const first = create('first', '白舟')
    const second = create('second', '白鹭')
    const previous = second.autoAvatarId
    expect(previous).toBeDefined()
    expect(previous).not.toBe(first.autoAvatarId)
    apply({ action: 'delete', kind: 'character', entityId: first.id, expectedEntity: JSON.stringify(first) })
    expect(novel.characters).toEqual([expect.objectContaining({ id: second.id, autoAvatarId: previous })])
  })

  it('edits gender and importance without adding author revisions or invalidating reviews', () => {
    const { apply, update } = fixture()
    const created = apply({ action: 'create', kind: 'character',
      data: { name: '白舟', gender: 'female', important: false } }).entity!
    expect(created).toMatchObject({ gender: 'female', important: false })
    const revisions = created.provenance!.revisions

    const genderEdit = update(created, 'character', { gender: 'male' })
    expect(genderEdit.reviewChapterIds).toEqual([])
    expect(genderEdit.entity).toMatchObject({ gender: 'male', important: false })
    expect(genderEdit.entity?.provenance?.revisions).toEqual(revisions)

    const importanceEdit = update(genderEdit.entity!, 'character', { important: true })
    expect(importanceEdit.reviewChapterIds).toEqual([])
    expect(importanceEdit.entity).toMatchObject({ gender: 'male', important: true })
    expect(importanceEdit.entity?.provenance?.revisions).toEqual(revisions)
  })

  it('edits custom field values and avatar choices without author revisions, and refuses values for a deleted field', () => {
    const { novel, apply, update } = fixture()
    novel.settings.characterFields = { order: ['aliases', 'identity', 'personality', 'powerLevel', 'faction', 'status', 'description'],
      hidden: [], custom: [{ id: 'job', label: '职业', multiline: false }] }
    const created = apply({ action: 'create', kind: 'character', data: { name: '白舟', customFields: { job: '书吏' } } }).entity!
    const revisions = created.provenance!.revisions
    const edit = update(created, 'character', { customFields: { job: '捕头' }, avatarImage: 'data:image/webp;base64,AAAA' })
    expect(edit.reviewChapterIds).toEqual([])
    expect(edit.entity).toMatchObject({ customFields: { job: '捕头' }, avatarImage: 'data:image/webp;base64,AAAA' })
    expect(edit.entity?.provenance?.revisions).toEqual(revisions)
    expect(() => update(edit.entity!, 'character', { customFields: { gone: '旧栏' } })).toThrow('自定义资料栏已删除')
    expect(() => update(edit.entity!, 'character', { avatarImage: 'https://example.com/a.png' })).toThrow('上传头像')
  })

  it('rejects old update/delete snapshots before changing any live definition', () => {
    const { novel, apply, update } = fixture(), character = novel.characters[0], expectedEntity = JSON.stringify(character)
    update(character, 'character', { identity: '新身份' })
    const before = JSON.stringify(novel)
    expect(() => apply({ action: 'delete', kind: 'character', entityId: character.id, expectedEntity })).toThrow('编辑期间发生变化')
    expect(() => apply({ action: 'update', kind: 'character', entityId: character.id, expectedEntity, updates: { identity: '旧表单' } })).toThrow('编辑期间发生变化')
    expect(JSON.stringify(novel)).toBe(before)
  })

  it('blocks current relation and event-role references, but does not infer references from prose', () => {
    const { novel, apply } = fixture(), [left, right] = novel.characters
    const deletion: EntityDefinitionEdit = { action: 'delete', kind: 'character', entityId: right.id, expectedEntity: JSON.stringify(right) }
    left.relationships.push({ targetId: right.id, targetName: right.name, relation: '同伴', dimension: 'allegiance' })
    expect(() => apply(deletion)).toThrow('引用')
    left.relationships = []
    const event = apply({ action: 'create', kind: 'event', data: { chapterIndex: 0, title: '相见', description: '遇见苏禾', characters: [right.name], type: '主线' } }).entity as EventLogEntry
    expect(() => apply(deletion)).toThrow('引用')
    event.characters = []
    apply(deletion)
    expect(novel.characters.some(character => character.id === right.id)).toBe(false)
    expect(novel.chapters[0].content).toContain(right.name)
  })

  it('keeps approved outline events author sourced and validates event tracking fields and duplicate definitions', () => {
    const { novel, apply, update } = fixture()
    const data: Omit<EventLogEntry, 'id' | 'timestamp'> = { title: '全书伏笔', description: '保留悬念', chapterIndex: -1, characters: [], type: '伏笔', scope: 'global', source: 'ai' }
    const event = apply({ action: 'create', kind: 'event', data }).entity as EventLogEntry
    expect(event.source).toBe('user'); expect(event.provenance?.revisions[0].source.kind).toBe('author')
    expect(() => apply({ action: 'create', kind: 'event', data })).toThrow('同名')
    for (const updates of [{ hintCount: -1 }, { hintCount: 1.5 }, { scope: 'invalid' }, { relatedArcIds: ['missing'] }, { importance: 6 }]) {
      expect(() => update(event, 'event', updates as Partial<EventLogEntry>)).toThrow()
    }
    update(event, 'event', { lastProgressChapterIndex: 0, resolvedChapterIndex: 0 })
    update(novel.eventLog[0], 'event', { resolvedChapterIndex: undefined })
    expect(novel.eventLog[0].resolvedChapterIndex).toBeUndefined()
    const deletion: EntityDefinitionEdit = { action: 'delete', kind: 'event', entityId: event.id, expectedEntity: JSON.stringify(novel.eventLog[0]) }
    novel.chapterPlans = [{ id: 'plan', horizon: 'next', title: '回收', objective: '', summary: '', beats: [], targetChapterStart: 0, targetChapterEnd: 0, relatedArcIds: [], relatedEventIds: [event.id], status: 'planned', source: 'user', createdAt: now, updatedAt: now }]
    expect(() => apply(deletion)).toThrow('章节计划')
    novel.chapterPlans[0].relatedEventIds = []
    apply(deletion); expect(novel.eventLog).toEqual([])
  })
})
