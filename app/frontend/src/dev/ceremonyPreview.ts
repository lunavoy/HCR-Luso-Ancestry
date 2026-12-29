// Prévia local das cenas da Vila 3D (só desenvolvimento: ceremony-preview.html).
import '../pages/village.css'
import { DemoVillageSource } from './demoVillageSource'
import type { ParishEvent } from '../village/types'
import { VillageEngine } from '../village/VillageEngine'

const host = document.getElementById('stage')!
const state = document.getElementById('state')!
const engine = new VillageEngine(host, { onSelect: () => {}, onStats: () => {}, onChunkError: () => {}, onCeremonyEnd: () => { state.textContent = 'fim' } })
const source = new DemoVillageSource(300)
source.manifest().then(manifest => engine.setVillage(source, manifest))
const base = { verified: true, book: 'Batismos de 1903', extra_dates: [], burial_place: null, people: [], date_text: null }
const events: Record<string, ParishEvent> = {
  baptism: { ...base, record_id: 'b1', type: 'baptism', type_label: 'Batismo', label: 'Batismo de José Maria', year: 1903,
    date: { year: 1903, month: 1, day: 19, hour: null, minute: null },
    cast: { priest: 'Jayme Nideia Alves', child: { name: 'José Maria', person_id: null, sex: 'M' }, father: 'Antonio Lucas Rodrigues',
      mother: "Anna Joaquina d'Almeida", godfather: 'José Maria Rodrigues', godmother: 'Archangela do Nascimento Rodrigues' } },
  marriage: { ...base, record_id: 'm1', type: 'marriage', type_label: 'Casamento', label: 'Casamento de João e Maria', year: 1895,
    date: null, cast: { priest: 'Jayme Nideia Alves', spouses: [{ name: 'João da Silva', person_id: null }, { name: 'Maria de Oliveira', person_id: null }], witnesses: ['António Pereira'] } },
  death: { ...base, record_id: 'd1', type: 'death', type_label: 'Óbito', label: 'Óbito de Manuel Gomes', year: 1899,
    date: null, cast: { priest: 'Jayme Nideia Alves', deceased: { name: 'Manuel Gomes', person_id: null }, informant: 'Francisco Gomes' } },
}
for (const key of Object.keys(events)) {
  document.getElementById(key)!.addEventListener('click', () => { state.textContent = key; engine.playCeremony(events[key]) })
}
;(window as unknown as { engine: VillageEngine }).engine = engine
