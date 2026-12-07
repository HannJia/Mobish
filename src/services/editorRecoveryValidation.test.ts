import { describe, expect, it } from 'vitest'
import { assertEditorDraft } from './editorRecoveryValidation'

const now = '2026-10-26T00:00:00.000Z'
function characterDraft() {
  return {
    id: 'draft-1', novelId: 'novel-1', kind: 'character-form', scope: 'new', openedBaseline: '',
    status: 'active',
    payload: {
      name: '林澈', aliasesText: '', identity: '', personality: '', powerLevel: '', faction: '', status: '活跃',
      description: '', avatarId: '', relationships: [],
    },
    revision: 1, lastOperationId: 'save-1', createdAt: now, updatedAt: now,
  }
}

describe('character form recovery validation', () => {
  it('accepts drafts without gender or importance', () => {
    const draft = characterDraft()
    expect(() => assertEditorDraft(draft, draft.novelId)).not.toThrow()
  })

  it('accepts avatar mode, an unfinished upload and custom field input as typed', () => {
    const draft = characterDraft()
    for (const fields of [{ avatarMode: 'upload', avatarImage: '' }, { avatarMode: 'upload', avatarImage: 'data:image/webp;base64,AAAA' }, { avatarMode: 'none', customFields: { job: '' } }]) {
      expect(() => assertEditorDraft({ ...draft, payload: { ...draft.payload, ...fields } }, draft.novelId)).not.toThrow()
    }
  })

  it.each([{ gender: 'x' }, { important: 'maybe' }, { avatarMode: 'random' }, { avatarImage: 'https://example.com/a.png' }, { customFields: { job: 3 } }, { customFields: ['书吏'] }])('rejects invalid display fields: %j', fields => {
    const draft = characterDraft()
    expect(() => assertEditorDraft({ ...draft, payload: { ...draft.payload, ...fields } }, draft.novelId)).toThrow('编辑草稿无效')
  })
})
