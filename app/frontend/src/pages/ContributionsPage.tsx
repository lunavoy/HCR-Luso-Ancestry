import { ArrowRight, Download, RefreshCw, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { AccuracyCard } from '../components/contributions/AccuracyCard'
import { Link } from 'react-router-dom'
import { useSession } from '../components/auth/AuthProvider'
import { useAccount, useAccountAccess } from '../components/auth/AccountAccess'
import { useContributions } from '../components/contributions/ContributionProvider'
import { downloadDraft, listPageDrafts, type PageDraft } from '../services/pageDrafts'
import { useAppStore } from '../stores/useAppStore'
import { contributionStages, contributionUrl } from '../types/contributions'
import { nextContribution, percent } from '../utils/contributionProgress'
import { MyCredits } from '../components/stages/MyCredits'
import { STAGES } from '../services/stageService'

export function ContributionsPage() {
  const userId = useSession()!.user.id
  const { admin, canImport, canValidate } = useAccountAccess()
  const { bookId } = useAccount()
  const { visits,summary,loading,error,syncNotice,refresh } = useContributions()
  const pages = useAppStore(s=>s.pages), documents = useAppStore(s=>s.documents)
  const [drafts,setDrafts] = useState<PageDraft[]>([])
  const [draftError,setDraftError] = useState(false)
  useEffect(()=>{ void refresh() },[refresh])
  useEffect(()=>{ let live=true; void listPageDrafts(userId).then(rows=>{if(live)setDrafts(rows)}).catch(()=>{if(live)setDraftError(true)});return()=>{live=false} },[userId])
  const recent = visits.filter(v => (
    (v.stage !== 'validation' || !v.recordId || canValidate) &&
    (v.stage !== 'characters' || canImport) &&
    pages.some(p => p.id === v.pageId)
  )).slice(0,6)
  const task = summary ? nextContribution(pages,summary.pages,recent,admin,bookId) : undefined
  const stats = summary?.stats
  const bookTitle = (id: string) => documents.find(d=>d.id===id)?.title ?? 'Livro'
  const pageNumber = (id: string) => pages.find(p=>p.id===id)?.pageNumber ?? '—'
  const stageLabel = (id: string) => contributionStages.find(s=>s.id===id)?.label
  const acervo = [
    {label:'Linhas revisadas',done:summary?.pages.reduce((n,p)=>n+p.linesConfirmed,0)??0,total:summary?.pages.reduce((n,p)=>n+p.linesTotal,0)??0,unit:'linhas confirmadas'},
    {label:'Registros validados',done:summary?.pages.reduce((n,p)=>n+p.recordsValidated,0)??0,total:summary?.pages.reduce((n,p)=>n+p.recordsTotal,0)??0,unit:''},
    {label:'Páginas concluídas',done:pages.filter(p=>p.workflowStatus==='completed').length,total:pages.length,unit:'páginas concluídas'},
  ]
  return <main className="page-shell contributions-page">
    <section className="page-heading heading-with-action"><div><h1>Minhas contribuições</h1><p>Continue de onde parou ou comece a próxima tarefa.</p></div><button className="icon-button always-visible" type="button" disabled={loading} onClick={()=>void refresh()} title="Atualizar" aria-label="Atualizar progresso"><RefreshCw size={17}/></button></section>
    <section className="contribution-card mission-callout"><p className="eyebrow"><Sparkles size={14}/> Missão</p><h2>Traga um antepassado para a vila</h2><p>Cuide de um batismo em 6 passos e veja a pessoa aparecer na igreja da Vila dos antepassados.</p><Link className="primary-button" to="/missao">Abrir a missão <ArrowRight size={16}/></Link></section>
    {error && <div className="alert error" role="alert">{error}<button className="secondary-button" type="button" onClick={()=>void refresh()}>Tentar novamente</button></div>}
    {syncNotice && <p className="contribution-notice" role="status">{syncNotice}</p>}
    {loading && !summary && <p role="status">Consultando suas contribuições confirmadas…</p>}
    <section className="contribution-start" aria-label="Retomar ou começar">
      <article className="contribution-card next-task">
        <p className="eyebrow">Próxima tarefa</p>
        {task ? <>
          <h2>{stageLabel(task.stage)}</h2>
          <p><strong>{bookTitle(task.documentId)}</strong> · Página {pageNumber(task.pageId)}</p>
          <Link className="primary-button" to={contributionUrl(task)}>Começar <ArrowRight size={16}/></Link>
        </> : <>
          <h2>{loading ? 'Preparando sua próxima tarefa' : 'Confira o acervo disponível'}</h2>
          <p>{pages.length ? 'Escolha um livro para trabalhar.' : 'Assim que houver um livro disponível, você poderá começar.'}</p>
          {canImport && !pages.length
            ? <Link className="primary-button" to="/import-url">Importar por URL</Link>
            : <Link className="primary-button" to="/documents">Explorar livros</Link>}
        </>}
      </article>
      {recent[0] && <article className="contribution-card"><p className="eyebrow">Continuar de onde parei</p><h2>{bookTitle(recent[0].documentId)}</h2><p>Página {pageNumber(recent[0].pageId)} · {stageLabel(recent[0].stage)}</p><Link className="secondary-button" to={contributionUrl(recent[0])}>Retomar</Link></article>}
    </section>
    <section className="section-block" id="meu-progresso" aria-label="Meu progresso pessoal"><div className="section-heading"><div><h2>Meu progresso</h2></div></div>
      <div className="stats-grid">{[
        ['Linhas confirmadas',stats?.confirmedLines],
        ['Páginas em que participei',stats?.pagesContributed],
        ['Aguardando outra leitura',stats?.awaitingSecondReading],
      ].map(([label,value])=><div className="stat-card" key={String(label)}><div><span className="stat-label">{label}</span><strong className="stat-value">{value??'—'}</strong></div></div>)}</div>
      <Link className="secondary-button" to="/meu-desempenho">Ver meu desempenho e conquistas <ArrowRight size={16} aria-hidden="true" /></Link>
      {admin && <AccuracyCard/>}
    </section>
    <details className="section-block how-it-works"><summary><h2>Como funciona</h2></summary><ol className="contribution-stages">{STAGES.map((stage,index)=><li key={stage.id}><span>{index+1}</span><div><h3><Link to={`/etapas/${stage.id}`}>{stage.label}</Link></h3><p>{stage.question} {contributionStages.filter(item=>item.tab===stage.label).map(item=>item.description).join(' ')}</p></div></li>)}</ol><p>A Vila dos antepassados é a recompensa: ela recebe as pessoas documentadas e mostra quem contribuiu em cada papel.</p></details>
    <MyCredits/>
    <section className="section-block" aria-label="Progresso compartilhado do acervo"><div className="section-heading"><div><h2>Progresso de todos</h2></div></div><div className="contribution-acervo">{acervo.map(p=><article className="contribution-card" key={p.label}><h3>{p.label}</h3><strong>{summary?`${percent(p.done,p.total)}%`:'—'}</strong><progress value={p.done} max={p.total||1} aria-label={p.label}/><p>{summary?`${p.done} de ${p.total}`:'—'}</p></article>)}</div></section>
    <section className="section-block"><div className="section-heading"><div><h2>Páginas recentes</h2></div></div><div className="contribution-recent">{recent.map(visit=><Link className="contribution-card" key={visit.pageId} to={contributionUrl(visit)}><strong>{bookTitle(visit.documentId)}</strong><span>Página {pageNumber(visit.pageId)} · {stageLabel(visit.stage)}</span><time dateTime={visit.openedAt}>{new Date(visit.openedAt).toLocaleDateString('pt-BR')}</time></Link>)}{!recent.length&&<p>Nenhuma página ainda.</p>}</div></section>
    {(draftError || drafts.length > 0) && <section className="section-block"><div className="section-heading"><div><h2>Trabalho não salvo</h2><p>Rascunhos guardados neste navegador.</p></div></div>{draftError?<p role="alert">Não foi possível consultar os rascunhos deste navegador.</p>:drafts.map(draft=><article className="contribution-card recovery-entry" key={draft.pageId}><div><strong>{bookTitle(draft.documentId)}</strong><p>Página {pageNumber(draft.pageId)} · {new Date(draft.savedAt).toLocaleDateString('pt-BR')}</p></div><Link className="secondary-button" to={`/viewer/${draft.pageId}`}>Abrir</Link><button type="button" className="icon-button always-visible" onClick={()=>downloadDraft(draft)} title="Baixar cópia" aria-label="Baixar cópia"><Download size={16}/></button></article>)}</section>}
  </main>
}
