import type { Character, Novel } from '@/types/novel'

export function findByIdOrUniqueName<T extends { id: string }>(rows: T[], id: unknown, matchesName: (row: T) => boolean): T | undefined {
  const byId = rows.filter(row => row.id === id)
  const matches = byId.length ? byId : rows.filter(matchesName)
  return matches.length === 1 ? matches[0] : undefined
}

export const normalizeCharacterText = (value: string) => value.normalize('NFKC').replace(/\s+/g, '').toLocaleLowerCase()

export function matchesCharacterName(character: Character, name: string) {
  return [character.name, ...(character.aliases || [])].some(alias => normalizeCharacterText(alias) === normalizeCharacterText(name))
}

export function findCharacterReference(novel: Novel, id: unknown, name?: unknown) {
  return findByIdOrUniqueName(novel.characters, typeof id === 'string' ? id.trim() : id,
    character => typeof name === 'string' && !!name.trim() && matchesCharacterName(character, name))
}
