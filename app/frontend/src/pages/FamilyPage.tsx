import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { LockKeyhole, TreePine, FileUp, Search, Settings, X } from 'lucide-react'
import { useSession, useWorkspaceRole } from '../components/auth/AuthProvider'
import { apiDataService, requestApi } from '../services/dataService'
import { genealogyService, type GenealogyPerson } from '../services/genealogyService'
import { allPeople, loadPersonal, type PersonalData, type PersonalLink } from '../services/personalLinks'
import {
  fullName,
  parseGedcom,
  readBatch,
  storeBatch,
  gedcomLinks,
  identifyGedcom,
  orderGedcomAncestors,
  type Batch,
  type Draft,
} from '../utils/gedcom'
import { PersonTreeWorkspace } from './PersonTreePage'
import { compactYear, formatLifeYears } from '../utils/lifeYears'
import './family.css'
const fold = (v: string) => v.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
const write = (path: string, body: unknown, method = 'POST') =>
  requestApi('/family' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
function PlaceField({ title, raw, required = false }: { title: string; raw: string; required?: boolean }) {
  const [q, setQ] = useState(raw.split(',')[0])
  const [options, setOptions] = useState<{ id: string; label: string }[]>([])
  const [chosen, choose] = useState('')
  const [failed, fail] = useState(false)
  useEffect(() => {
    let active = true
    const timer = setTimeout(async () => {
      if (!q.trim()) return
      try {
        const rows = await apiDataService.listPlaces(q, '', 25)
        if (active)
          setOptions(
            rows.map((p) => ({
              id: p.id,
              label: [p.name, p.parent_name, p.concelho_name, p.kind].filter(Boolean).join(' · '),
            })),
          )
      } catch {
        if (active) fail(true)
      }
    }, 300)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [q])
  return (
    <label>
      Local de {title}
      {raw && <small>GEDCOM · {raw}</small>}
      {required && !chosen && <small>Selecione um local do catálogo de Portugal ou marque a informação como indisponível.</small>}
      <input
        value={q}
        placeholder="Buscar no catálogo"
        required={!!raw}
        onChange={(e) => {
          setQ(e.target.value)
          choose('')
          setOptions([])
          fail(false)
        }}
      />
      <select
        name={title === 'nascimento' ? 'birthplace' : 'deathplace'}
        value={chosen}
        required={required || !!raw || !!q}
        onChange={(e) => choose(e.target.value)}
      >
        <option value="">
          {failed
            ? 'Falha na consulta'
            : q && !options.length
              ? 'Nenhum resultado disponível'
              : 'Selecione o local'}
        </option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

type ReviewedPerson = {
  key: string
  name_title: string | null
  given_names: string | null
  surnames: string | null
  name_suffix: string | null
  born: string | null
  died: string | null
  birthplace: string | null
  deathplace: string | null
  sex: string
  deceased: boolean
}

function ReviewField({ title, children }: { title: string; children: ReactNode }) {
  const [unknown, setUnknown] = useState(false)
  return (
    <fieldset className="kin-review-field">
      <legend>{title}</legend>
      <fieldset disabled={unknown} hidden={unknown} className="kin-review-input">
        {children}
      </fieldset>
      <label>
        <input type="checkbox" checked={unknown} onChange={(event) => setUnknown(event.target.checked)} />
        {' '}Sem informação ou não foi possível verificar
      </label>
    </fieldset>
  )
}

function dateIssue(value: string) {
  if (!/^\d{4}(-\d{2}-\d{2})?$/.test(value) || value.startsWith('0000'))
    return 'Use AAAA ou AAAA-MM-DD.'
  const iso = value.length === 4 ? value + '-01-01' : value
  const parsed = new Date(iso + 'T00:00:00Z')
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== iso)
    return 'Esta data não existe no calendário.'
  const now = new Date()
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('-')
  return iso > today ? 'A data está no futuro.' : ''
}

function GedcomDateField({ name, raw }: { name: 'born' | 'died'; raw: string }) {
  const [value, setValue] = useState(raw)
  return (
    <label>
      Data {name === 'born' ? 'de nascimento' : 'de óbito'}
      {raw && <small>GEDCOM · {raw}</small>}
      <input name={name} required value={value} placeholder="AAAA ou AAAA-MM-DD"
        onChange={(event) => setValue(event.target.value)} aria-invalid={Boolean(value && dateIssue(value))} />
      <small>{value ? dateIssue(value) : 'Confirme a data ou marque a informação como indisponível.'}</small>
    </label>
  )
}

function GedcomReview({ draft, count, onClose, onSave }: {
  draft: Draft
  count: number
  onClose: () => void
  onSave: (person: ReviewedPerson) => Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const deceased = Boolean(draft.deceased || draft.died || draft.death)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  const names = [
    { key: 'name_title', label: 'Títulos', value: draft.title },
    { key: 'given_names', label: 'Nomes próprios', value: draft.name },
    { key: 'surnames', label: 'Sobrenomes', value: draft.surname.trim() || draft.family },
    { key: 'name_suffix', label: 'Sufixo do nome', value: draft.suffix },
  ]
  return (
    <dialog ref={dialog} className="kin kin-dialog kin-review" aria-labelledby="kin-review-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}>
      <header>
        <h2 id="kin-review-title">Revisar pessoa do GEDCOM</h2>
        <button type="button" aria-label="Fechar revisão" disabled={busy} onClick={onClose}><X size={18} /></button>
      </header>
      <p>{fullName(draft) || 'Nome indisponível'} · {draft.key} · {count} na fila</p>
      <form onSubmit={async (event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const value = (key: string) => String(form.get(key) ?? '').trim() || null
        const born = value('born')
        const died = value('died')
        const issue = (born && dateIssue(born)) || (died && dateIssue(died)) ||
          (born && died && born > (died.length === 4 ? died + '-12-31' : died) &&
            'A data de óbito é anterior ao nascimento.')
        if (issue) {
          setError(issue)
          return
        }
        if (names.some(({ key }) => form.has(key) && !value(key))) {
          setError('Preencha os elementos do nome ou marque a informação como indisponível.')
          return
        }
        setError('')
        setBusy(true)
        try {
          await onSave({
            key: draft.key,
            name_title: value('name_title'),
            given_names: value('given_names'),
            surnames: value('surnames'),
            name_suffix: value('name_suffix'),
            born, died,
            birthplace: value('birthplace'),
            deathplace: value('deathplace'),
            sex: draft.sex,
            deceased,
          })
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : 'Não foi possível salvar esta ficha.')
        } finally {
          setBusy(false)
        }
      }}>
        <fieldset disabled={busy} className="kin-review-input">
          <div className="kin-fields">
            {names.map(({ key, label, value }) => (
              <ReviewField key={key} title={label}>
                <input name={key} aria-label={label} defaultValue={value} required maxLength={240} />
              </ReviewField>
            ))}
            <ReviewField title="Nascimento">
              <GedcomDateField name="born" raw={draft.born} />
            </ReviewField>
            <ReviewField title="Local de nascimento">
              <PlaceField title="nascimento" raw={draft.birth} required />
            </ReviewField>
            {deceased && (
              <>
                <ReviewField title="Óbito">
                  <GedcomDateField name="died" raw={draft.died} />
                </ReviewField>
                <ReviewField title="Local de óbito">
                  <PlaceField title="óbito" raw={draft.death} required />
                </ReviewField>
              </>
            )}
          </div>
          {deceased && (
            <label>
              <input type="checkbox" required /> Confirmo que este perfil pode aparecer na árvore pública.
            </label>
          )}
          {error && <p role="alert">{error}</p>}
          <button type="submit" className="kin-primary">
            {busy ? 'Salvando…' : count > 1 ? 'Salvar e revisar próxima pessoa' : 'Salvar pessoa na árvore'}
          </button>
          <button type="button" onClick={onClose}>Voltar à lista</button>
        </fieldset>
      </form>
    </dialog>
  )
}

export default function FamilyPage({ guest = false }: { guest?: boolean }) {
  const id = useSession()?.user.id
  return guest || id ? <Family key={guest ? 'public' : id} user={guest ? '' : id!} /> : null
}
function Family({ user }: { user: string }) {
  const admin = useWorkspaceRole() === 'admin'
  const [data, change] = useState<PersonalData>()
  const [generation, refresh] = useState(0)
  const [focus, select] = useState(new URLSearchParams(location.search).get('id') || '')
  const [panel, show] = useState<'search' | 'link' | 'gedcom' | 'settings' | null>(null)
  const [subject, chooseSubject] = useState<GenealogyPerson>()
  const [role, chooseRole] = useState<PersonalLink['role'] | 'childMother' | 'childFather'>('mother')
  const [query, search] = useState('')
  const [results, setResults] = useState<GenealogyPerson[]>([])
  const [filter, filterDraft] = useState('')
  const [draft, edit] = useState<Draft | null>(null)
  const [selectedDrafts, selectDrafts] = useState<string[]>([])
  const [reviewQueue, setReviewQueue] = useState<string[]>([])
  const [notice, tell] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [editingSelf, setEditingSelf] = useState(false)
  const [batch, setBatch] = useState<Batch | null>(() => (user ? readBatch(user) : null))
  const raw = batch?.raw
  const drafts = useMemo(() => (raw ? parseGedcom(raw) : []), [raw])
  const root = data?.people.find((p) => p.root)
  const people = data ? allPeople(data) : []
  const names = new Map(people.map((p) => [p.id, p.name]))
  const pending = drafts.filter((d) => !batch?.saved[d.key])
  const orderedPending = admin ? orderGedcomAncestors(drafts, batch?.saved ?? {}) : pending
  const visibleDrafts = orderedPending.filter((d) => fold(fullName(d) + ' ' + d.key).includes(fold(filter)))
  const selectedPeople = orderedPending.filter((d) => selectedDrafts.includes(d.key))
  const reviewDraft = drafts.find((d) => d.key === reviewQueue[0])
  const candidates = gedcomLinks(drafts, batch?.saved || {})
  const imported = useMemo(()=>gedcomLinks(drafts,Object.fromEntries(drafts.map(d=>[d.key,d.key]))),[drafts])
  const draftNames = new Map(drafts.map(d=>[d.key,fullName(d)]))
  const labels = {mother:'Mãe',father:'Pai',marriage:'Casamento'}
  function report(e: unknown) {
    tell(e instanceof Error ? e.message : 'Não foi possível abrir a árvore.')
  }
  const load = useCallback(async () => {
    const result = await loadPersonal(user)
    change(result)
    refresh((g) => g + 1)
  }, [user])
  useEffect(() => {
    void load()
      .catch(report)
      .finally(() => setLoading(false))
  }, [load])
  useEffect(() => {
    if (!user || panel === 'settings' || query.trim().length < 2) return
    let active = true
    const timer = setTimeout(
      () =>
        genealogyService
          .search(query.trim())
          .then((rows) => {
            if (active) setResults(rows)
          })
          .catch((e) => {
            if (active) report(e)
          }),
      300,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query, user, panel])
  function lookup(value: string) {
    search(value)
    setResults([])
  }
  function open(next: typeof panel) {
    show(next)
    tell('')
    lookup('')
    edit(null)
  }
  const matches = [
    ...new Map(
      [
        ...people.filter((p) => fold(p.name || '').includes(fold(query)) || p.public_id === query.trim().toUpperCase()),
        ...results,
      ].map((p) => [p.id, p]),
    ).values(),
  ]
  useEffect(() => {
    if (!batch) return
    const expire = () => {
      if (Date.now() >= batch.expires) {
        storeBatch(user, null)
        setBatch(null)
        edit(null)
        setReviewQueue([])
        tell('Importação expirada. Os dados ainda não salvos foram removidos.')
      }
    }
    const timer = setTimeout(expire, Math.max(0, batch.expires - Date.now()))
    window.addEventListener('focus', expire)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', expire)
    }
  }, [batch, user])
  function update(b: Batch | null) {
    try {
      storeBatch(user, b)
    } catch {
      throw Error('Não há espaço local disponível para esta importação.')
    }
    setBatch(b)
  }
  async function upload(file: File) {
    try {
      if (!/\.ged(com)?$/i.test(file.name)) throw Error('Escolha um arquivo .ged ou .gedcom.')
      const raw = await file.text()
      const rows = parseGedcom(raw)
      const saved = identifyGedcom(rows, people)
      const links = gedcomLinks(rows, saved)
      selectDrafts([])
      update({ raw, expires: Date.now() + 3 * 86400000, saved, importId: crypto.randomUUID() })
      if (links.length) await save(links)
      else tell(admin ? 'Selecione as fichas que deseja criar ou associar.' : 'Selecione cada ficha pendente para associá-la ao perfil correspondente.')
    } catch (e) {
      report(e)
    }
  }
  async function permit(codes: string[]) {
    try {
      await write('/consent', codes, 'PUT')
      await load()
      tell('Permissões atualizadas.')
    } catch (e) {
      report(e)
    }
  }
  async function calculate(code: string) {
    try {
      tell(
        code +
          ' · ' +
          (await requestApi('/family/relationship/' + encodeURIComponent(code), {
            headers: { 'Cache-Control': 'no-cache' },
          })),
      )
    } catch (e) {
      report(e)
    }
  }
  if (!loading && (!data || (user && !root)))
    return (
      <main className="kin">
        <h1>Minha Árvore</h1>
        <p role="alert">{notice || 'Não foi possível abrir sua árvore.'}</p>
        <button onClick={() => load().catch(report)}>Tentar novamente</button>
      </main>
    )
  if (root && (!root.name || editingSelf))
    return (
      <main className="kin">
        <header>
          <h1>
            <TreePine /> Minha Árvore
          </h1>
          <Link to="/perfil">Conta</Link>
        </header>
        <section>
          <header>
            <h2>{root.name ? 'Editar meu perfil' : 'Crie seu perfil na árvore'}</h2>
            <span>
              ID público <code>{root.code}</code>
            </span>
          </header>
          <p>
            <LockKeyhole size={15} /> Só você vê seu perfil. O ID é público e não revela seu nome, nascimento
            ou familiares vivos.
          </p>
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              setBusy(true)
              try {
                await write(
                  '/me',
                  {
                    name: String(f.get('name')).trim(),
                    sex: f.get('sex'),
                    born: f.get('born') || null,
                    ...(f.get('birthplace')
                      ? { birthplace: f.get('birthplace') }
                      : f.has('clear')
                        ? { birthplace: null }
                        : {}),
                  },
                  'PUT',
                )
                await load()
                select(root.code)
                setEditingSelf(false)
                tell('Seu perfil privado foi salvo.')
              } catch (error) {
                report(error)
              } finally {
                setBusy(false)
              }
            }}
          >
            <label>
              Nome completo
              <input required name="name" maxLength={240} defaultValue={root.name} autoComplete="name" />
            </label>
            <div className="kin-fields">
              <label>
                Sexo
                <select name="sex" defaultValue={root.sex || ''}>
                  <option value="">Prefiro não informar</option>
                  <option value="feminino">Feminino</option>
                  <option value="masculino">Masculino</option>
                </select>
              </label>
              <label>
                Nascimento
                <input
                  name="born"
                  defaultValue={root.born || ''}
                  pattern="[0-9]{4}(-[0-9]{2}-[0-9]{2})?"
                  placeholder="AAAA ou AAAA-MM-DD"
                />
              </label>
              <PlaceField title="nascimento" raw="" />
            </div>
            {root.birth && (
              <label>
                <input type="checkbox" name="clear" /> Remover local atual · {root.birth}
              </label>
            )}
            {notice && <p role="status">{notice}</p>}
            <button className="kin-primary" disabled={busy}>
              {root.name ? 'Salvar alterações' : 'Criar meu perfil privado'}
            </button>
            {root.name && (
              <button type="button" onClick={() => setEditingSelf(false)}>
                Cancelar
              </button>
            )}
          </form>
        </section>
      </main>
    )

  if (loading || !data) return <p role="status">Carregando árvore…</p>
  async function save(links: PersonalLink[], remove = false) {
    setBusy(true)
    try {
      const result = await loadPersonal(user, remove ? 'remove' : 'save', links)
      change(result)
      refresh((g) => g + 1)
      tell(
        remove
          ? 'Vínculo removido.'
          : result.synced
            ? 'Vínculos pessoais salvos.'
            : 'Vínculos salvos neste navegador. Sincronização com a conta pendente.',
      )
      return true
    } catch (e) {
      report(e)
      return false
    } finally {
      setBusy(false)
    }
  }
  async function reconcile() {
    if(!batch)return
    setBusy(true)
    try {
      const terms = [...new Set(pending.filter(d=>d.deceased && (d.born.length===10 || d.died.length===10)).map(fullName).filter(n=>n.length>=2&&n.length<=240))]
      const pool = new Map(people.map(p=>[p.id,p]))
      for(let i=0;i<terms.length;i+=50){
        const rows:GenealogyPerson[]=await write('/matches',terms.slice(i,i+50))
        for(const p of rows)pool.set(p.id,p)
      }
      if (readBatch(user)?.raw!==batch.raw) throw Error('Importação expirada ou alterada.')
      const matched=identifyGedcom(pending,[...pool.values()].filter(p=>!Object.values(batch.saved).includes(p.id)))
      const saved={...batch.saved,...matched}
      const links=gedcomLinks(drafts,saved)
      update({...batch,saved})
      if(links.length)await save(links)
      else tell(Object.keys(matched).length+' novas correspondências. Revise as fichas restantes.')
    }catch(e){report(e)}finally{setBusy(false)}
  }
  async function saveReviewedPerson(person: ReviewedPerson) {
    if (!admin || !batch || busy) return
    setBusy(true)
    try {
      const current = readBatch(user)
      if (!current || current.raw !== batch.raw || current.expires !== batch.expires)
        throw Error('Importação expirada ou alterada.')
      const importId = current.importId ?? crypto.randomUUID()
      if (!current.importId) update({ ...current, importId })
      const result: { saved: Record<string, string>; rejected: { message: string }[] } =
        await write('/gedcom/people', { batch: importId, people: [person] })
      const code = result.saved[person.key]
      if (!code) throw Error(result.rejected[0]?.message || 'Não foi possível salvar esta ficha.')
      const saved = { ...current.saved, [person.key]: code }
      update({ ...current, importId, saved })
      selectDrafts((keys) => keys.filter((key) => key !== person.key))
      if (draft?.key === person.key) {
        edit(null)
        lookup('')
      }
      try {
        await applyGedcomLinks(gedcomLinks(drafts, saved).filter((edge) =>
          edge.subject === code || edge.relative === code))
        tell('Perfil salvo na árvore.')
      } catch (error) {
        await load().catch(() => undefined)
        tell('Perfil salvo. ' + (error instanceof Error ? error.message : 'Não foi possível aplicar os vínculos.'))
      }
      setReviewQueue((keys) => keys.filter((key) => !saved[key]))
    } finally {
      setBusy(false)
    }
  }
  async function applyGedcomLinks(links: PersonalLink[]) {
    if (!links.length) await load()
    for (let index = 0; index < links.length; index += 1000) {
      const result = await loadPersonal(user, 'save', links.slice(index, index + 1000))
      change(result)
      refresh((g) => g + 1)
      if (!result.synced) throw Error('Vínculos salvos no navegador. A sincronização com a conta está pendente.')
    }
  }
  async function pick(person: GenealogyPerson) {
    if (panel === 'search') {
      select(person.id)
      open(null)
      return
    }
    if (panel === 'gedcom' && draft && batch) {
      if (batch.expires <= Date.now() || readBatch(user)?.raw !== batch.raw)
        return tell('Importação expirada ou alterada.')
      if (Object.values(batch.saved).includes(person.id))
        return tell('Este perfil já está associado a outra ficha do arquivo.')
      const saved = { ...batch.saved, [draft.key]: person.id }
      const edges = gedcomLinks(drafts, saved).filter((e) => [e.subject, e.relative].includes(person.id))
      if (edges.length && !(await save(edges))) return
      update({ ...batch, saved })
      edit(null)
      lookup('')
      return
    }
    if (!subject) return
    const edge: PersonalLink =
      role === 'childMother' || role === 'childFather'
        ? { subject: person.id, relative: subject.id, role: role === 'childMother' ? 'mother' : 'father' }
        : { subject: subject.id, relative: person.id, role }
    if (await save([edge])) {
      if (role === 'identity') select(person.id)
      lookup('')
    }
  }
  const picker = (
    <>
      <label>
        Localizar perfil existente
        <input
          type="search"
          placeholder="Nome ou ID"
          value={query}
          onChange={(e) => lookup(e.target.value)}
        />
      </label>
      <div className="kin-results">
        {matches
          .filter(
            (p) => panel !== 'link' || (p.id !== subject?.id && (role !== 'identity' || p.id.length === 36)),
          )
          .slice(0, 50)
          .map((p) => (
            <button key={p.id} disabled={busy} onClick={() => void pick(p).catch(report)}>
              {[p.name, formatLifeYears(compactYear(p.birth_date_detail, p.birth_date), compactYear(p.death_date_detail, p.death_date), p.deceased !== false), p.public_id].filter(Boolean).join(' · ')}
            </button>
          ))}
      </div>
      {query && !matches.length && <p>Nenhum perfil encontrado. Confira a grafia ou busque pelo prenome.</p>}
    </>
  )
  const focusId =
    data.links.find((l) => l.role === 'identity' && l.subject === focus)?.relative ||
    focus ||
    root?.code ||
    people[0]?.id
  const actions = (
    <>
      <button className="secondary-button" onClick={() => open('search')}>
        <Search size={15} /> Pessoas
      </button>
      {root && (
        <>
          <button className="secondary-button" onClick={() => select(root.code)}>
            Eu
          </button>
          <button className="secondary-button" onClick={() => open('gedcom')}>
            <FileUp size={15} /> GEDCOM
          </button>
          <button
            className="secondary-button"
            aria-label="Configurações da árvore"
            onClick={() => open('settings')}
          >
            <Settings size={16} />
          </button>
        </>
      )}
      {panel === 'gedcom' && admin && reviewDraft && (
        <GedcomReview key={reviewDraft.key} draft={reviewDraft} count={reviewQueue.length}
          onClose={() => setReviewQueue([])} onSave={saveReviewedPerson} />
      )}
    </>
  )
  return (
    <>
      {focusId ? (
        <PersonTreeWorkspace
          key={focusId + ':' + generation}
          personId={focusId}
          personal={data}
          actions={actions}
          onLink={
            root
              ? (p) => {
                  chooseSubject(p)
                  chooseRole('mother')
                  open('link')
                }
              : undefined
          }
        />
      ) : (
        <p>Nenhuma pessoa pública disponível.</p>
      )}
      {panel && (
        <div
          className="dialog-backdrop"
          onKeyDown={(e) => {
            if (e.key === 'Escape') open(null)
          }}
        >
          <section className="kin kin-dialog" role="dialog" aria-modal="true" aria-label="Minha Árvore">
            <header>
              <h2>
                {
                  {
                    link: 'Vincular a ' + subject?.name,
                    gedcom: 'Importar GEDCOM',
                    settings: 'Minha Árvore',
                    search: 'Localizar na árvore',
                  }[panel]
                }
              </h2>
              <button aria-label="Fechar" onClick={() => open(null)}>
                <X size={18} />
              </button>
            </header>
            {notice && <p role="status">{notice}</p>}
            {panel === 'search' && (
              <>
                {picker}
                {/^[a-zA-Z0-9]{8}$/.test(query.trim()) && (
                  <button
                    onClick={async () => {
                      const code = query.trim().toUpperCase()
                      try {
                        const result = await fetch('/api/family/public/' + code)
                        tell(
                          result.ok ? 'Conta encontrada · ' + code + ' · Perfil privado' : 'ID indisponível.',
                        )
                      } catch (e) {
                        report(e)
                      }
                    }}
                  >
                    Consultar ID público
                  </button>
                )}
              </>
            )}
            {panel === 'link' && subject && (
              <>
                <p>Selecione a relação e depois o perfil. Vínculos pessoais não alteram os assentos.</p>
                <label>
                  Relação
                  <select value={role} onChange={(e) => chooseRole(e.target.value as typeof role)}>
                    <option value="mother">Mãe</option>
                    <option value="father">Pai</option>
                    <option value="marriage">Casamento</option>
                    {data.people.some((p) => p.code === subject.id && p.mine && p.deceased) && (
                      <option value="identity">Mesma pessoa no acervo</option>
                    )}
                    <option value="childMother">Filho ou filha · esta pessoa é a mãe</option>
                    <option value="childFather">Filho ou filha · esta pessoa é o pai</option>
                  </select>
                </label>
                {picker}
                <Link to={'/pessoas/' + subject.id}>Ver perfil completo</Link>
              </>
            )}
            {panel === 'gedcom' && (
              <>
                {!batch ? (
                  <>
                    <p>
                      O arquivo fica neste navegador por três dias. Ao identificar as pessoas, as filiações e
                      os casamentos indicados no arquivo são ligados automaticamente. Nenhum dado do arquivo
                      substitui os dados do acervo.
                    </p>
                    <input
                      type="file"
                      accept=".ged,.gedcom"
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        if (file) upload(file)
                      }}
                    />
                  </>
                ) : (
                  <>
                    <p>
                      {pending.length} de {drafts.length} fichas por identificar · {candidates.length} de {imported.length} vínculos com ambos os perfis identificados · Expira em {new Date(batch.expires).toLocaleString()}
                    </p>
                    {draft ? (
                      <>
                        <h3>
                          {fullName(draft)} · {draft.key}
                        </h3>
                        {imported.filter(e=>e.subject===draft.key||e.relative===draft.key).map(e=>
                          <p key={JSON.stringify(e)}>{draftNames.get(e.subject)} · {labels[e.role]} · {draftNames.get(e.relative)}</p>)}
                        <p>
                          {[draft.born, draft.birth, draft.died, draft.death].filter(Boolean).join(' · ')}
                        </p>
                        <button
                          onClick={() => {
                            edit(null)
                            lookup('')
                          }}
                        >
                          Voltar às fichas
                        </button>
                        {admin && (
                          <button disabled={busy} onClick={() => setReviewQueue([draft.key])}>
                            Revisar e criar perfil
                          </button>
                        )}
                        {picker}
                      </>
                    ) : (
                      <>
                        <details>
                          <summary>Vínculos lidos do GEDCOM ({imported.length})</summary>
                          {imported.map(e=><p key={JSON.stringify(e)}>{draftNames.get(e.subject)} · {labels[e.role]} · {draftNames.get(e.relative)}</p>)}
                        </details>
                        <p>A busca automática consulta os nomes dos falecidos com data completa. As datas são comparadas neste navegador.</p>
                        <button disabled={busy} onClick={reconcile}>{busy?'Processando…':'Identificar perfis e aplicar vínculos'}</button>
                        <details>
                          <summary>Perfis associados ({Object.keys(batch.saved).length})</summary>
                          {drafts
                            .filter((d) => batch.saved[d.key])
                            .map((d) => (
                              <p key={d.key}>
                                {fullName(d)} ·{' '}
                                <Link to={'/pessoas/' + batch.saved[d.key]}>
                                  {names.get(batch.saved[d.key]) || batch.saved[d.key]}
                                </Link>
                              </p>
                            ))}
                        </details>
                        <input
                          aria-label="Filtrar fichas"
                          placeholder="Filtrar fichas"
                          value={filter}
                          onChange={(e) => filterDraft(e.target.value)}
                        />
                        {admin && pending.length > 0 && (
                          <>
                            <p>Os antepassados dos perfis associados aparecem primeiro, dos mais próximos aos mais distantes.</p>
                            <button disabled={busy || !visibleDrafts.length} onClick={() =>
                              selectDrafts((keys) => [...new Set([...keys, ...visibleDrafts.map((d) => d.key)])])
                            }>
                              {filter ? 'Selecionar resultados do filtro' : 'Selecionar todas as fichas pendentes'}
                            </button>
                            <button disabled={busy || !selectedPeople.length} onClick={() => selectDrafts([])}>
                              Limpar seleção
                            </button>
                          </>
                        )}
                        <div className="kin-results">
                          {visibleDrafts.map((d) => (
                            <div key={d.key} className="kin-gedcom-row">
                              {admin && (
                                <input
                                  type="checkbox"
                                  aria-label={`Criar perfil para ${fullName(d)} (${d.key})`}
                                  checked={selectedDrafts.includes(d.key)}
                                  disabled={busy}
                                  onChange={(event) => {
                                    const checked = event.target.checked
                                    selectDrafts((keys) => checked ? [...keys, d.key] : keys.filter((key) => key !== d.key))
                                  }}
                                />
                              )}
                              <button
                                disabled={busy}
                                onClick={() => {
                                  edit(d)
                                  lookup(fullName(d))
                                }}
                              >
                                {fullName(d) || d.key}{d.born && ` · ${d.born}`}
                              </button>
                            </div>
                            ))}
                        </div>
                        {admin && selectedPeople.length > 0 && (
                          <button className="kin-primary" disabled={busy}
                            onClick={() => setReviewQueue(selectedPeople.map((d) => d.key))}>
                            Revisar perfis selecionados ({selectedPeople.length})
                          </button>
                        )}
                        {candidates.length > 0 && (
                          <button disabled={busy} onClick={async () => {
                            setBusy(true)
                            try {
                              await applyGedcomLinks(candidates)
                              tell('Vínculos identificados aplicados.')
                            } catch (error) {
                              report(error)
                            } finally {
                              setBusy(false)
                            }
                          }}>
                            Aplicar vínculos identificados
                          </button>
                        )}
                        <button disabled={busy} onClick={() => update(null)}>
                          Encerrar e apagar arquivo local
                        </button>
                      </>
                    )}
                  </>
                )}
              </>
            )}
            {panel === 'settings' && root && (
              <>
                <p>ID público · {root.code}</p>
                <button
                  onClick={() => {
                    open(null)
                    setEditingSelf(true)
                  }}
                >
                  Editar meu perfil privado
                </button>{' '}
                <Link to="/arvore-publica">Árvore pública</Link>
                <h3>Vínculos pessoais</h3>
                {!data.synced && (
                  <p>Sincronização indisponível. Novos vínculos ficam neste navegador até a sincronização.</p>
                )}
                {data.links.map((l) => (
                  <p key={JSON.stringify(l)}>
                    {names.get(l.subject)} ·{' '}
                    {
                      {
                        mother: 'Mãe',
                        father: 'Pai',
                        marriage: 'Casamento',
                        identity: 'Mesmo perfil no acervo',
                      }[l.role]
                    }{' '}
                    · {names.get(l.relative)}{' '}
                    <button disabled={busy} onClick={() => save([l], true)}>
                      Remover
                    </button>
                  </p>
                ))}
                <h3>Permissões de parentesco</h3>
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    permit([...(root.consent || []), query.toUpperCase()])
                  }}
                >
                  <input
                    required
                    pattern="[A-Za-z0-9]{8}"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                    placeholder="ID público"
                  />
                  <button>Autorizar</button>
                  <button type="button" onClick={() => calculate(query.toUpperCase())}>
                    Calcular por ID
                  </button>
                </form>
                {root.consent?.map((id) => (
                  <button key={id} onClick={() => permit(root.consent!.filter((x) => x !== id))}>
                    Revogar · {id}
                  </button>
                ))}
                {root.authorized?.map((id) => (
                  <button key={id} onClick={() => calculate(id)}>
                    Calcular · {id}
                  </button>
                ))}
              </>
            )}
          </section>
        </div>
      )}
    </>
  )
}
