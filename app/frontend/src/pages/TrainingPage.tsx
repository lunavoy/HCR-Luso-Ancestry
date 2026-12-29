import { useCallback, useEffect, useState } from 'react'
import { BookOpen, Cpu, Loader2, LockKeyhole, RefreshCw } from 'lucide-react'
import { Link } from 'react-router-dom'
import { AiWorkerStatus, useAiStatus } from '../components/ai/AiControl'
import { useAppStore } from '../stores/useAppStore'
import {
  getTrainingReservation, getTrainingRuns, listTrainingJobs, previewTrainingSet, queueTraining, releaseTrainingReservation,
  reserveTrainingBook, type AiJob, type TrainingPreview, type TrainingReservation, type TrainingRun,
} from '../services/dataService'

export function TrainingPage() {
  const documents = useAppStore(state => state.documents)
  const [selectedId, setSelectedId] = useState('')
  const [reservation, setReservation] = useState<TrainingReservation | null>(null)
  const [preview, setPreview] = useState<TrainingPreview | null>(null)
  const [runs, setRuns] = useState<TrainingRun[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [jobs, setJobs] = useState<AiJob[]>([])
  const [epochs, setEpochs] = useState(20)
  const aiStatus = useAiStatus()
  const activeJob = jobs.find(job => job.status === 'queued' || job.status === 'running')
  // Enquanto há treino na fila ou rodando, acompanha o andamento a cada 10 s.
  useEffect(() => {
    let cancelled = false
    let timer: number
    const poll = () => listTrainingJobs().then(list => { if (!cancelled) setJobs(list) }).catch(() => undefined)
      .finally(() => { if (!cancelled) timer = window.setTimeout(poll, 10000) })
    void poll()
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [])
  async function startTraining() {
    setBusy(true); setError('')
    try { const job = await queueTraining(epochs, 8); setJobs(list => [job, ...list]) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível pedir o treino.') }
    finally { setBusy(false) }
  }
  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const [active, history] = await Promise.all([getTrainingReservation(), getTrainingRuns()])
      setReservation(active); setRuns(history)
      if (active) setPreview(await previewTrainingSet())
      else setPreview(null)
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível carregar o treino.') }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  async function reserve() {
    if (!selectedId) return
    setBusy(true); setError('')
    try { setReservation(await reserveTrainingBook(selectedId)); setPreview(await previewTrainingSet()) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível reservar o livro.') }
    finally { setBusy(false) }
  }
  async function release() {
    setBusy(true); setError('')
    try { await releaseTrainingReservation(); setReservation(null); setPreview(null); await load() }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível liberar a reserva.') }
    finally { setBusy(false) }
  }

  return <main className="page-shell training-page">
    <section className="page-heading"><h1>Treino da IA</h1><p>1. Reserve um livro. 2. Confira quantas linhas validadas ele tem. 3. Clique em «Treinar no meu PC». O treino roda na GPU do seu computador; esta página mostra o andamento.</p><AiWorkerStatus status={aiStatus} /></section>
    {error && <p className="form-error" role="alert">{error}</p>}
    {loading ? <p role="status"><Loader2 className="spin" size={16} /> Carregando reserva e ciclos…</p> : reservation ? <section className="training-reservation">
      <div><p className="eyebrow"><LockKeyhole size={14} /> Livro reservado</p><h2>{reservation.document_title}</h2><p>Reserva válida até {new Date(reservation.expires_at).toLocaleString('pt-PT')}.</p></div>
      <div className="training-actions"><button className="secondary-button" onClick={() => void load()} disabled={busy} type="button"><RefreshCw size={14} /> Atualizar contagem</button><button className="secondary-button" onClick={() => void release()} disabled={busy} type="button">Liberar livro</button></div>
      {preview && <div className="training-preview" aria-live="polite"><div><strong>{preview.line_count}</strong><span>linhas válidas para treino</span></div><div><strong>{preview.page_count}</strong><span>páginas incluídas</span></div>{preview.warning && <p className="form-error">{preview.warning}</p>}
        {preview.rule && <p className="training-rule">{preview.rule}</p>}
        {preview.pending && preview.pending.length > 0 && <ul className="training-pending" aria-label="Linhas fora do conjunto">
          {preview.pending.map(item => <li key={item.reason}><strong>{item.lines}</strong> {item.label}</li>)}
        </ul>}
        <Link className="secondary-button" to={`/curadoria?book=${reservation.document_id}`}>Conferir linha por linha na curadoria</Link></div>}
      <div className="training-start">
        <label className="transcription-field"><span>Épocas (voltas pelo conjunto)</span><input type="number" min={1} max={200} value={epochs} onChange={e => setEpochs(Math.max(1, Math.min(200, Number(e.target.value) || 1)))} /></label>
        <button className="primary-button" type="button" disabled={busy || Boolean(activeJob) || !preview || preview.line_count < 3} onClick={() => void startTraining()}><Cpu size={15} /> Treinar no meu PC</button>
        <p className="filter-hint">Treina o reconhecedor de texto (TrOCR) só com as linhas validadas por pessoas. As imagens do arquivo são baixadas durante o treino e apagadas no fim.</p>
      </div>
    </section> : <section className="training-reservation">
      <label className="transcription-field"><span>Livro para reservar</span><select value={selectedId} onChange={e => setSelectedId(e.target.value)}><option value="">Selecione um livro…</option>{documents.map(book => <option key={book.id} value={book.id}>{book.title} · {book.startYear}–{book.endYear}</option>)}</select></label>
      <button className="primary-button" onClick={() => void reserve()} disabled={!selectedId || busy} type="button"><BookOpen size={15} /> {busy ? 'Reservando…' : 'Reservar livro por 8 horas'}</button>
      <p>O conjunto inclui somente linhas humanas validadas do livro reservado, com polígono válido e imagem acessível no Storage.</p>
    </section>}
    {jobs.length > 0 && <section className="section-block"><div className="section-heading"><div><h2>Pedidos de treino</h2></div></div>
      <ul className="ai-job-list">{jobs.map(job => <li key={job.id}>
        <div><strong>{{ queued: 'Na fila', running: 'Treinando', done: 'Concluído', failed: 'Falhou', cancelled: 'Cancelado' }[job.status]}</strong><small>{new Date(job.created_at).toLocaleString('pt-PT')} · {String(job.params?.line_count ?? '?')} linhas · {String(job.params?.epochs ?? '?')} épocas</small></div>
        {job.status === 'running' && <progress value={job.percent ?? undefined} max={100} />}
        {job.detail && job.status !== 'done' && <small>{job.detail}</small>}
        {job.error && <p className="ai-job-error">{job.error}</p>}
      </li>)}</ul>
    </section>}
    <section className="section-block"><div className="section-heading"><div><h2>Ciclos de fine-tuning</h2><p>Versão do modelo, conjunto e métricas do teste ficam registrados após cada execução.</p></div></div>
      <div className="training-run-list">{runs.map(run => <article key={run.id}><div><strong>{run.model_version}</strong><small>{new Date(run.started_at).toLocaleString('pt-PT')} · {run.status}</small></div><div><span>{run.train_lines} treino · {run.validation_lines} validação · {run.test_lines} teste</span><small>{run.dataset_sha256.slice(0, 12)}… · {run.page_count} páginas</small></div>{run.test_metrics && <span>CER {Number(run.test_metrics.cer ?? 0).toFixed(3)} · WER {Number(run.test_metrics.wer ?? 0).toFixed(3)}</span>}</article>)}{!runs.length && <p className="empty-state">Ainda não há ciclos registrados.</p>}</div>
    </section>
  </main>
}
