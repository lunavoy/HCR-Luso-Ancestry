import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiDataService } from '../../services/dataService'
import { useAppStore } from '../../stores/useAppStore'
import { useAccountAccess } from '../auth/AccountAccess'
import type { DocumentRecord, RecordType } from '../../types/domain'
import { recordTypeLabels } from '../../utils/format'

const months = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
const eventDate = (value?: string | null): Date | null => {
  if (!value) return null
  const normalized = value.trim()
  const dmy = normalized.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/)
  if (dmy) return new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]))
  const yearOnly = normalized.match(/^(\d{4})$/)
  if (yearOnly) return new Date(Number(yearOnly[1]), 0, 1)
  const yearMonth = normalized.match(/^(\d{4})-(\d{1,2})$/)
  if (yearMonth) return new Date(Number(yearMonth[1]), Number(yearMonth[2]) - 1, 1)
  const parsed = new Date(normalized.length === 4 ? `${normalized}-01-01` : normalized)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

export function DocumentHierarchyBrowser({ initialDistrict = '', initialMunicipality = '', initialParish = '' }: { initialDistrict?: string; initialMunicipality?: string; initialParish?: string }) {
  // ORG-01 vale para qualquer nível: a ficha completa do registro é do Vinho; os demais abrem a página.
  const { admin, canValidate } = useAccountAccess()
  const recordLinks = admin || canValidate
  const collections = useAppStore(state => state.collections)
  const documents = useAppStore(state => state.documents)
  const pages = useAppStore(state => state.pages)
  const [district, setDistrict] = useState(initialDistrict)
  const [municipality, setMunicipality] = useState(initialMunicipality)
  const [parish, setParish] = useState(initialParish)
  const [type, setType] = useState<RecordType | ''>('')
  const [bookId, setBookId] = useState('')
  const [year, setYear] = useState('')
  const [month, setMonth] = useState('')
  const [records, setRecords] = useState<DocumentRecord[]>([])
  const [loading, setLoading] = useState(false)

  const collectionForBook = useMemo(() => new Map(collections.map(item => [item.id, item])), [collections])
  const archiveBooks = useMemo(() => documents.map(book => ({ book, collection: collectionForBook.get(book.collectionId) }))
    .filter((item): item is { book: typeof documents[number]; collection: NonNullable<typeof item.collection> } => Boolean(item.collection)),
  [documents, collectionForBook])
  const districts = [...new Set(archiveBooks.map(({ collection }) => collection.district).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt'))
  const municipalities = [...new Set(archiveBooks.filter(({ collection }) => collection.district === district).map(({ collection }) => collection.municipality).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt'))
  const parishes = [...new Set(archiveBooks.filter(({ collection }) => collection.district === district && collection.municipality === municipality).map(({ collection }) => collection.parish).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt'))
  const types = [...new Set(archiveBooks.filter(({ collection }) => collection.district === district && collection.municipality === municipality && collection.parish === parish).map(({ book }) => book.recordType))]
  const books = archiveBooks.filter(({ collection, book }) => collection.district === district && collection.municipality === municipality && collection.parish === parish && book.recordType === type)

  useEffect(() => {
    if (!bookId) { setRecords([]); return }
    let cancelled = false
    setLoading(true)
    apiDataService.listDocumentRecords(bookId).then(value => { if (!cancelled) setRecords(value) })
      .catch(() => { if (!cancelled) setRecords([]) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [bookId])

  const dated = records.map(record => ({ record, date: eventDate(record.eventDate) }))
  const years = [...new Set(dated.flatMap(({ date }) => date ? [String(date.getFullYear())] : []))].sort((a, b) => Number(a) - Number(b))
  const yearRows = dated.filter(item => item.date && String(item.date.getFullYear()) === year)
  const availableMonths = [...new Set(yearRows.map(({ date }) => date!.getMonth()))].sort((a, b) => a - b)
  const selectedRows = month ? yearRows.filter(({ date }) => date!.getMonth() === Number(month)) : []
  const undated = dated.filter(item => !item.date).map(item => item.record)
  const resetFrom = (level: 'district' | 'municipality' | 'parish' | 'type') => {
    setBookId(''); setYear(''); setMonth('')
    if (level === 'district') { setMunicipality(''); setParish(''); setType('') }
    if (level === 'municipality') { setParish(''); setType('') }
    if (level === 'parish') setType('')
  }
  const book = documents.find(item => item.id === bookId)
  return <section className="section-block archive-navigation">
    <div className="section-heading"><div><p className="eyebrow">ORG-01 · Navegação do acervo</p><h2>Explorar livros e registros</h2><p>Cada opção vem de coleções e livros cadastrados; anos e meses vêm das datas estruturadas dos registros.</p></div></div>
    {!archiveBooks.length ? <div className="empty-state"><p>Cadastre coleções e livros para navegar no acervo.</p></div> : <div className="archive-select-grid">
      <label><span>1. Distrito</span><select value={district} onChange={e => { setDistrict(e.target.value); resetFrom('district') }}><option value="">Escolha…</option>{districts.map(value => <option key={value}>{value}</option>)}</select></label>
      <label><span>2. Concelho</span><select disabled={!district} value={municipality} onChange={e => { setMunicipality(e.target.value); resetFrom('municipality') }}><option value="">Escolha…</option>{municipalities.map(value => <option key={value}>{value}</option>)}</select></label>
      <label><span>3. Freguesia</span><select disabled={!municipality} value={parish} onChange={e => { setParish(e.target.value); resetFrom('parish') }}><option value="">Escolha…</option>{parishes.map(value => <option key={value}>{value}</option>)}</select></label>
      <label><span>4. Tipo de registro</span><select disabled={!parish} value={type} onChange={e => { setType(e.target.value as RecordType); resetFrom('type') }}><option value="">Escolha…</option>{types.map(value => <option key={value} value={value}>{recordTypeLabels[value] ?? value}</option>)}</select></label>
      <label><span>5. Livro</span><select disabled={!type} value={bookId} onChange={e => { setBookId(e.target.value); setYear(''); setMonth('') }}><option value="">Escolha…</option>{books.map(({ book: item }) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      {bookId && <>
        <label><span>6. Ano do registro</span><select value={year} onChange={e => { setYear(e.target.value); setMonth('') }}><option value="">Escolha…</option>{years.map(value => <option key={value}>{value}</option>)}</select></label>
        <label><span>7. Mês</span><select disabled={!year} value={month} onChange={e => setMonth(e.target.value)}><option value="">Escolha…</option>{availableMonths.map(value => <option key={value} value={value}>{months[value]}</option>)}</select></label>
      </>}
    </div>}
    {bookId && <div className="archive-results">
      <p>{loading ? 'Carregando registros…' : book ? `${book.title} · ${pages.filter(page => page.documentId === book.id).length} páginas` : ''}</p>
      {month && <ul>{selectedRows.map(({ record }) => <li key={record.id}>{recordLinks ? <Link to={`/contextualizar/${record.id}`}>{record.displayLabel || record.recordLabel || `Registro ${record.seq ?? ''}`}</Link> : <span>{record.displayLabel || record.recordLabel || `Registro ${record.seq ?? ''}`}</span>}{record.preview && <Link className="archive-page-link" to={`/viewer/${record.preview.pageId}`}>Abrir página {record.preview.pageNumber ?? ''}</Link>}</li>)}</ul>}
      {year && month && selectedRows.length === 0 && !loading && <small>Não há registros com data estruturada neste mês.</small>}
      {undated.length > 0 && <details><summary>{undated.length} registro(s) sem data estruturada</summary><ul>{undated.map(record => <li key={record.id}>{recordLinks ? <Link to={`/contextualizar/${record.id}`}>{record.displayLabel || record.recordLabel || `Registro ${record.seq ?? ''}`}</Link> : <span>{record.displayLabel || record.recordLabel || `Registro ${record.seq ?? ''}`}</span>}{record.preview && <Link className="archive-page-link" to={`/viewer/${record.preview.pageId}`}>Abrir página {record.preview.pageNumber ?? ''}</Link>}</li>)}</ul></details>}
    </div>}
  </section>
}
