import { Link } from 'react-router-dom'
import type { Annotation, WordContextLabel } from '../../types/domain'
import { entityTypeLabels } from '../../utils/documentLayers'

const contextLabels: Record<WordContextLabel, string> = {
  baptized_name: 'Nome da pessoa batizada', father_name: 'Pai', mother_name: 'Mãe',
  godfather_name: 'Padrinho', godmother_name: 'Madrinha', witness_name: 'Testemunha',
  place: 'Local', occupation: 'Profissão', date: 'Data', clergy_name: 'Clérigo',
  relationship: 'Relação familiar', other: 'Outro contexto',
}

const SUPERSCRIPT: Record<string, string> = { o: 'º', a: 'ª', e: 'ᵉ', r: 'ʳ', s: 'ˢ', t: 'ᵗ' }
/** «^x» marca letra sobrescrita na transcrição (ex.: N^o → Nº). Só a exibição muda. */
export function displayReading(text: string) {
  return text.replace(/\^([a-z])/g, (_, letter: string) => SUPERSCRIPT[letter] ?? letter)
}

/** Sintaxe/interpretação: categoria informacional não altera palavra, contorno ou grafia. */
export function InterpretationPanel({ annotations, selectedId, onSelect, onEntityType, onContextLabel }: {
  annotations: Annotation[]; selectedId?: string; onSelect: (id: string) => void
  onEntityType: (id: string, value: string | null) => void
  onContextLabel: (id: string, value: WordContextLabel | null) => void
}) {
  const words = annotations.filter(a => a.type === 'word')
  const selected = words.find(a => a.id === selectedId)
  const line = selected && annotations.find(a => a.id === selected.parentId)
  const region = line && annotations.find(a => a.id === line.parentId)
  const recordId = region?.recordId ?? line?.recordId
  return <section className="transcription-panel" aria-label="Nomes, lugares e datas">
    <h3>Nomes, lugares e datas</h3>
    <p>Diga o que cada palavra representa: o nome do batizado, do pai, da mãe, uma data, um lugar… A palavra e o contorno não mudam — você só acrescenta o papel dela no registro.</p>
    <label className="transcription-field"><span>Palavra a identificar</span>
      <select value={selected?.id ?? ''} onChange={e => onSelect(e.target.value)}>
        <option value="">Selecione uma palavra na imagem ou nesta lista</option>
        {words.map(w => <option value={w.id} key={w.id}>{w.correctedText ? displayReading(w.correctedText) : w.predictedText ? `${displayReading(w.predictedText)} (leitura da IA)` : '(sem leitura)'} — palavra {w.readingOrder}</option>)}
      </select>
    </label>
    {selected && <label className="transcription-field"><span>O que esta palavra representa?</span>
      <select value={selected.entityType ?? ''} onChange={e => onEntityType(selected.id, e.target.value || null)}>
        <option value="">Ainda não identificado</option>
        {Object.entries(entityTypeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <small>Esta classificação é independente de ser palavra, número ou símbolo. Use Salvar para guardá-la.</small>
    </label>}
    {selected && <label className="transcription-field"><span>Contexto da palavra</span>
      <select value={selected.contextLabel ?? ''} onChange={e => onContextLabel(selected.id, (e.target.value || null) as WordContextLabel | null)}>
        <option value="">Sem contexto atribuído</option>
        {Object.entries(contextLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <small>O rótulo pertence a esta palavra individual, não à linha inteira.</small>
    </label>}
    {recordId && <Link className="secondary-button" to={`/contextualizar/${recordId}`}>Identificar nomes e datas completos no registro</Link>}
    <p>Nomes compostos, datas e endereços com várias palavras podem ser agrupados nos campos do registro. Não deduza a categoria somente pela posição na página.</p>
    {!words.length && <p>Esta página ainda não tem palavras delimitadas. Comece pela organização da escrita.</p>}
  </section>
}
