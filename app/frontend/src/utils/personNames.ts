export type NameDisplay = 'historical' | 'standard'

export function visiblePersonName(person: {
  name?: string | null
  historical_name?: string | null
  standard_name?: string | null
}, preference: NameDisplay) {
  if (preference === 'standard' && person.standard_name) return person.standard_name
  return person.historical_name || person.name || 'Pessoa sem nome registrado'
}
