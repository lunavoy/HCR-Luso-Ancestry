import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ArrowUpRight, BookOpen, ChevronRight, Images, Link2, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { useAccount } from '../components/auth/AccountAccess'
import { useSession } from '../components/auth/AuthProvider'
import { readTutorialStep } from '../utils/tutorialProgress'
import { requestApi } from '../services/dataService'
import './help.css'

type Resource = { kind: 'source' | 'image', title: string, url: string }
type Article = {
  id?: string
  updated_at?: string
  category: string
  title: string
  body: string
  published: boolean
  resources: Resource[]
}
const empty: Article = { category: '', title: '', body: '', published: false, resources: [] }
const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const imagesOf = (a: Article) => a.resources.filter(r => r.kind === 'image')

export default function HelpPage() {
  const { admin, tutorialCompleted } = useAccount()
  const userId = useSession()!.user.id
  const started = readTutorialStep(userId, Number.MAX_SAFE_INTEGER) > 0
  const tutorialTitle = admin || tutorialCompleted ? 'Consultar tutorial' : started ? 'Retomar tutorial' : 'Começar tutorial'
  const guides = [
    { title: tutorialTitle, body: 'Pratique a leitura de manuscritos, marque áreas e identifique nomes e datas.', to: '/tutorial' },
    { title: 'Guia de leitura', body: 'Consulte os termos e comandos usados na transcrição.', to: '/tutorial#guia-leitura' },
    { title: 'Dúvidas sobre o aplicativo', body: 'Procure respostas ou faça uma pergunta à comunidade.', to: '/comunidade?categoria=plataforma' },
  ]
  const [params, navigate] = useSearchParams()
  const [articles, setArticles] = useState<Article[]>([])
  const [status, setStatus] = useState('Carregando artigos…')
  const [revision, reload] = useState(0)
  const [query, search] = useState('')
  const [category, filter] = useState('')
  const tab = params.get('aba') || 'Todos'
  const id = params.get('artigo')
  useEffect(() => {
    let active = true
    requestApi('/help-articles').then(data => {
      if (active) { setArticles(data); setStatus('') }
    }).catch(() => { if (active) setStatus('Não foi possível carregar os artigos.') })
    return () => { active = false }
  }, [revision, admin])

  const categories = [...new Set(articles.map(a => a.category))]
  const current = articles.find(a => a.id === id)
  const back = <Link className="help-back" to={tab === 'Todos' ? '/saiba-mais' : '?aba=' + tab}><ArrowLeft size={17}/> Voltar ao índice</Link>
  const message = status && <p role="status">{status} {status.startsWith('Não') &&
    <button className="secondary-button" onClick={() => reload(revision + 1)}>Tentar novamente</button>}</p>
  if (admin && params.has('editar') && (!id || current)) return <main className="page-shell help">
    {back}
    <Editor key={id} article={current || empty} categories={categories} saved={next => {
      setStatus('Carregando artigos…')
      setArticles([])
      reload(revision + 1)
      navigate({ artigo: next }, { replace: true })
    }}/>
  </main>
  if (id) return <main className="page-shell help">
    <div className="help-row">{back}
      {admin && current && <Link className="secondary-button" to={'?artigo=' + id + '&editar=1'}><Pencil size={16}/> Editar artigo</Link>}
    </div>
    {current ? <Reader key={id} article={current} initial={Number(params.get('imagem')) || 0}/> :
      message || <p role="alert">Artigo indisponível.</p>}
  </main>

  const matches = (s: string) => normalize(s).includes(normalize(query.trim()))
  const filtered = articles.filter(a => (!category || a.category === category) &&
    matches([a.category,a.title,a.body,...a.resources.map(r => r.title)].join(' ')))
  const tutorials = tab === 'Imagens' || category ? [] : guides.filter(g => matches('Tutorial ' + g.title + ' ' + g.body))
  const results = tab === 'Tutoriais' ? [] : filtered
  const photos = results.flatMap(a => imagesOf(a).map((photo, index) => ({ a, photo, index })))
  return <main className="page-shell help">
    <header className="help-row page-heading">
      <div><h1>Saiba Mais</h1><p>Explore a história dos registros paroquiais e aprenda a usar o acervo.</p></div>
      {admin && <Link className="primary-button" to="?editar=1"><Plus size={18}/> Novo artigo</Link>}
    </header>
    <div className="help-tools">
      <label><Search size={19}/><input type="search" aria-label="Pesquisar" placeholder="Pesquisar por assunto ou pergunta" value={query} onChange={e => search(e.target.value)}/></label>
      {tab !== 'Tutoriais' && <select aria-label="Categoria" value={category} onChange={e => filter(e.target.value)}>
        <option value="">Todas as categorias</option>
        {categories.map(c => <option key={c}>{c}</option>)}
      </select>}
    </div>
    <nav className="help-tabs" aria-label="Conteúdo">
      {['Todos','Tutoriais','Imagens'].map(name => <button key={name} aria-pressed={tab === name}
        onClick={() => { filter(''); navigate({ aba: name }) }}>{name === 'Imagens' && <Images size={16}/>}{name}</button>)}
    </nav>
    {message}
    {tab === 'Imagens' ? <div className="help-grid">
      {photos.map(({ a, photo, index }) => <Link className="help-card" key={a.id + '-' + index} to={'?aba=Imagens&artigo=' + a.id + '&imagem=' + index}>
        <Photo item={photo}/><div><small>{!a.published && 'Rascunho · '}{a.category}</small><h2>{a.title}</h2></div>
      </Link>)}
      {!photos.length && !status && <p>Nenhuma imagem encontrada.</p>}
    </div> : <>
      {!!results.length && <div className="help-grid">{results.map(a =>
        <Link className="help-card" key={a.id} to={'?artigo=' + a.id}>
          {imagesOf(a)[0] && <Photo item={imagesOf(a)[0]}/>}
          <div><small>{!a.published && 'Rascunho · '}{a.category}</small>
          <h2>{a.title}</h2><p>{a.body.split('\n')[0]}</p></div>
          <strong>Ler artigo <ChevronRight size={16}/></strong>
        </Link>)}</div>}
      {!!tutorials.length && <section className="help-guides"><h2>Tutoriais e ajuda</h2>
        {tutorials.map(g => <Link to={g.to} key={g.to}><BookOpen size={21}/><div><strong>{g.title}</strong><p>{g.body}</p></div><ChevronRight size={18}/></Link>)}
      </section>}
      {!status && !results.length && !tutorials.length && <p>Nenhum resultado. Tente outro termo ou categoria.</p>}
      {tab === 'Tutoriais' && <Link className="secondary-button" to="/documents"><BookOpen size={17}/> Voltar ao acervo</Link>}
    </>}
  </main>
}

function Photo({ item }: { item: Resource }) {
  const [failed, fail] = useState(false)
  return failed ? <p>Imagem indisponível · {item.title}</p> :
    <img src={item.url} alt={item.title} loading="lazy" referrerPolicy="no-referrer" onError={() => fail(true)}/>
}

function Reader({ article, initial }: { article: Article, initial: number }) {
  const images = imagesOf(article)
  const sources = article.resources.filter(r => r.kind === 'source')
  const [index, select] = useState(images[initial] ? initial : 0)
  const [feedback, setFeedback] = useState('')
  const image = images[index]
  return <article className={'help-reader' + (image ? ' illustrated' : '')}>
    {image && <figure>
      <a href={image.url} target="_blank" rel="noreferrer"><Photo key={image.url} item={image}/></a>
      <figcaption>{image.title}</figcaption>
      {images.length > 1 && <div className="help-tabs">{images.map((r,i) =>
        <button key={i} aria-label={r.title} aria-pressed={i === index} onClick={() => select(i)}>{i+1}</button>)}</div>}
    </figure>}
    <section>
      <small>{!article.published && 'Rascunho · '}{article.category}</small>
      <h1>{article.title}</h1>
      <div className="help-body">{article.body.split(/\n(?=## )|\n\n+/).map((block,i) => {
        const [heading,...lines] = block.split('\n')
        return heading.startsWith('## ') ? <section key={i}><h2>{heading.slice(3)}</h2>{lines.join('\n')}</section> : <p key={i}>{block}</p>
      })}</div>
      {!!sources.length && <><h2>Fontes</h2><ol>{sources.map((r,i) => <li key={i}>
        <a href={r.url} target="_blank" rel="noreferrer">{r.title} <ArrowUpRight size={14}/><span>{r.url}</span></a>
      </li>)}</ol></>}
      {article.published && <button className="secondary-button" onClick={async () => {
        try { await navigator.clipboard.writeText(location.href); setFeedback('Link copiado') }
        catch { setFeedback('Copie o endereço do navegador') }
      }}><Link2 size={16}/>{feedback || 'Copiar link'}</button>}
    </section>
  </article>
}

function Editor({ article, categories, saved }: { article: Article, categories: string[], saved: (id: string) => void }) {
  const [draft, set] = useState(article)
  const [busy, saving] = useState(false)
  const [error, report] = useState('')
  const change = (index: number, patch?: Partial<Resource>) => {
    const resources = [...draft.resources]
    if (patch) resources[index] = { ...resources[index], ...patch }
    else resources.splice(index, 1)
    set({ ...draft, resources })
  }
  return <form className="help-editor" onSubmit={async e => {
    e.preventDefault()
    if (busy) return
    if (draft.published && (!draft.body.trim() || !draft.resources.some(r => r.kind === 'source'))) {
      report('Para publicar, inclua o texto e pelo menos uma fonte.')
      return
    }
    saving(true)
    report('')
    try {
      const result = await requestApi('/help-articles', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft),
      })
      saved(result.id)
    } catch (err) {
      report(err instanceof Error ? err.message : 'Não foi possível salvar.')
      saving(false)
    }
  }}>
    <h1>{article.id ? 'Editar artigo' : 'Novo artigo'}</h1>
    <label>Pergunta ou título<input required maxLength={240} value={draft.title} onChange={e => set({...draft,title:e.target.value})}/></label>
    <label>Categoria<input required maxLength={240} list="help-categories" value={draft.category} onChange={e => set({...draft,category:e.target.value})}/></label>
    <datalist id="help-categories">{[...new Set([...categories,'Uso do aplicativo'])].map(c => <option key={c}>{c}</option>)}</datalist>
    <label>Texto <span>Use ## no início de uma linha para criar um subtítulo.</span>
      <textarea rows={10} maxLength={50000} value={draft.body} onChange={e => set({...draft,body:e.target.value})}/>
    </label>
    {(['source','image'] as const).map(kind => {
      const source = kind === 'source'
      return <section key={kind}>
        <h2>{source ? 'Fontes' : 'Imagens'}</h2>
        <p>{source ? 'Inclua pelo menos uma fonte para publicar.' : 'Use um link direto. A primeira imagem será a capa.'}</p>
        {draft.resources.map((r,index) => ({ r,index })).filter(x => x.r.kind === kind).map(({r,index},i) =>
          <fieldset key={index}>
            <legend>{source ? 'Fonte' : 'Imagem'} {i+1}</legend>
            <label>{source ? 'Título da fonte' : 'Legenda e crédito'}<input required maxLength={240} value={r.title} onChange={e => change(index,{ title:e.target.value })}/></label>
            <label>URL<input type="url" required pattern="https?://.+" placeholder="https://" maxLength={2083} value={r.url} onChange={e => change(index,{ url:e.target.value })}/></label>
            <button type="button" className="secondary-button" onClick={() => change(index)}><Trash2 size={15}/> Remover</button>
          </fieldset>)}
        <button type="button" className="secondary-button" onClick={() => change(draft.resources.length,{kind,title:'',url:''})}>
          <Plus size={16}/> Adicionar {source ? 'fonte' : 'imagem'}
        </button>
      </section>
    })}
    {error && <p role="alert">{error}</p>}
    <div className="help-row">
      <label><input type="checkbox" checked={draft.published} onChange={e => set({...draft,published:e.target.checked})}/> Visível para todos os usuários</label>
      <button disabled={busy} className="primary-button">{busy ? 'Salvando…' : draft.published ? 'Publicar artigo' : 'Salvar rascunho'}</button>
    </div>
  </form>
}
