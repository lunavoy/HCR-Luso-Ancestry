import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate, useOutletContext } from 'react-router-dom'
import { ArrowLeft, ArrowRight, Check, CircleHelp, Lightbulb, Maximize2, RotateCcw } from 'lucide-react'
import { useSession } from '../components/auth/AuthProvider'
import { useAccount } from '../components/auth/AccountAccess'
import { useNotifications, writeMark } from '../components/ui/Notifications'
import { readTutorialStep, tutorialProgressKey } from '../utils/tutorialProgress'
import {
  AREAS, CORRECTION, DOUBT, FAMILY, LABELS, MARGIN, PAGE, SNIPPETS,
  compareReading, normalize as normalizeWord, pointInBox, pointInPolygon, type Point,
} from '../components/tutorial/practice'
import { DialogBackdrop } from '../components/ui/DialogBackdrop'
import { CharacterLineup } from '../village/CharacterLineup'
import './tutorial.css'
import './village.css'

const STEPS = ['Boas-vindas', 'Áreas da página', 'Corrigir a leitura', 'Nomes e datas', 'Sua família em 3D'] as const

const levels = [
  { id: 'videira', name: 'Videira', description: 'Ponto de partida. Confere áreas, linhas e palavras e corrige a leitura dos livros compartilhados.' },
  { id: 'cacho', name: 'Cacho', description: 'Também investiga letras difíceis e pode importar livros por URL, dentro da cota da conta.' },
  { id: 'vinho', name: 'Vinho', description: 'Também valida os dados do registro (nomes, datas, lugares) comparando com a imagem.' },
] as const

const glossary = [
  ['Assento', 'Cada registro escrito pelo padre: um batismo, um casamento ou um óbito.'],
  ['Área', 'Um pedaço da página com contorno próprio. O registro paroquial é a área inteira de um batismo, casamento ou óbito.'],
  ['Sub-área', 'Uma parte do registro com contorno próprio: o parágrafo principal (com o nome, a data e o local), o número, o título, uma nota marginal, uma assinatura.'],
  ['Linha', 'Uma linha de escrita dentro de uma área. A IA lê linha por linha.'],
  ['Contorno', 'O desenho em volta de uma área, linha ou palavra.'],
  ['Leitura da IA', 'O texto que a inteligência artificial achou que está escrito. Muitas vezes está errado — por isso você revisa.'],
  ['Não tenho certeza', 'Botão para marcar dúvidas. Outra pessoa confere depois; isso também ajuda.'],
] as const

export function PausedTutorialPage() {
  const { tutorialRequired } = useAccount()
  if (!tutorialRequired) return <Navigate to="/tutorial" replace />

  return <main className="page-shell trainer-tutorial">
    <header className="page-heading">
      <h1>Tutorial pausado</h1>
      <p>Você pode voltar ao treino pela seção Saiba Mais, em Tutoriais.</p>
    </header>
    <div className="tutorial-nav">
      <Link className="primary-button" to="/tutorial">Retomar tutorial</Link>
      <Link className="secondary-button" to="/workspace">Voltar ao início</Link>
    </div>
  </main>
}

export function TutorialPage() {
  const { level, admin, tutorialCompleted, tutorialRequired, finishTutorial } = useAccount()
  const { requestTutorialDeferral } = useOutletContext<{ requestTutorialDeferral: () => void }>()
  const session = useSession()
  const userId = session?.user.id ?? 'anon'
  const rawName = session?.user.user_metadata.display_name
  const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : ''
  const firstVisit = !admin && !tutorialCompleted
  const storageKey = tutorialProgressKey(userId)
  const [step, setStep] = useState(() => readTutorialStep(userId, STEPS.length - 1))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [solved, setSolved] = useState<Record<number, boolean>>({})
  const navigate = useNavigate()
  const { hash } = useLocation()
  const { notify } = useNotifications()
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => { writeMark(storageKey, String(step)) }, [step, storageKey])
  useEffect(() => {
    if (hash === '#guia-leitura') document.getElementById('guia-leitura')?.scrollIntoView()
    else heading.current?.focus()
  }, [hash, step])
  const mark = (index: number) => setSolved(current => ({ ...current, [index]: true }))
  const canAdvance = tutorialCompleted || (step !== 1 && step !== 2) || solved[step]

  async function finish() {
    setBusy(true)
    setError('')
    try {
      await finishTutorial()
      writeMark(storageKey, '0')
      notify({ id: 'tutorial-done', title: 'Treino concluído!', body: 'Agora comece a sua primeira missão: traga um antepassado para a vila (menu «Minha missão»).' })
      navigate('/workspace', { replace: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar a conclusão do tutorial. Tente novamente.')
    } finally {
      setBusy(false)
    }
  }

  return <main className="page-shell trainer-tutorial">
    <header className="page-heading">
      <p className="eyebrow">{tutorialCompleted ? 'Consultar tutorial' : 'Tutorial · treino guiado'}</p>
      <h1 ref={heading} tabIndex={-1}>{STEPS[step]}</h1>
    </header>
    {tutorialRequired && <section className="contribution-card tutorial-access" aria-label="Acesso inicial ao aplicativo">
      <p><strong>Prepare-se para contribuir no acervo.</strong> Faça o treino agora ou volte a esta etapa pela seção Saiba Mais, em Tutoriais.</p>
      <button className="secondary-button" type="button" disabled={busy} onClick={requestTutorialDeferral}>Fazer o tutorial depois</button>
    </section>}
    <ol className="tutorial-steps" aria-label="Etapas do treino">
      {STEPS.map((label, index) => <li key={label} className={index === step ? 'is-current' : index < step || solved[index] ? 'is-done' : ''} aria-current={index === step ? 'step' : undefined}>
        {tutorialCompleted
          ? <button className="btn quiet small" type="button" onClick={() => setStep(index)}>{label}</button>
          : <><span>{index < step || solved[index] ? <Check size={14} aria-hidden="true" /> : index + 1}</span>{label}</>}
      </li>)}
    </ol>

    {step === 0 && <Welcome name={name} level={admin ? null : level} />}
    {step === 1 && <AreasStep onSolved={() => mark(1)} solved={Boolean(solved[1])} />}
    {step === 2 && <CorrectionStep onSolved={() => mark(2)} solved={Boolean(solved[2])} optional={tutorialCompleted} />}
    {step === 3 && <LabelsStep />}
    {step === 4 && <FamilyStep />}

    {error && <p className="form-error" role="alert">{error}</p>}
    <nav className="tutorial-nav" aria-label="Navegação do treino">
      {step > 0 && <button className="secondary-button" type="button" onClick={() => setStep(step - 1)}><ArrowLeft size={16} aria-hidden="true" /> Voltar</button>}
      {step < STEPS.length - 1
        ? <button className="primary-button" type="button" disabled={!canAdvance} onClick={() => setStep(step + 1)}>
            {step === 0 ? 'Começar o treino' : 'Continuar'} <ArrowRight size={16} aria-hidden="true" />
          </button>
        : firstVisit
          ? <button className="primary-button" type="button" disabled={busy} onClick={() => void finish()}>
              {busy ? 'Salvando…' : 'Encerrar tutorial'} <ArrowRight size={16} aria-hidden="true" />
            </button>
          : <Link className="primary-button" to="/contributions">Ir para minhas contribuições <ArrowRight size={16} aria-hidden="true" /></Link>}
      {!canAdvance && <small>Resolva o exercício para continuar.</small>}
      {!tutorialRequired && step < STEPS.length - 1 && <Link to="/contributions">Sair do tutorial</Link>}
    </nav>

    <details id="guia-leitura" className="contribution-card tutorial-glossary" open={hash === '#guia-leitura' || undefined}>
      <summary>Palavras que você vai ver no app</summary>
      <dl>{glossary.map(([term, meaning]) => <div key={term}><dt>{term}</dt><dd>{meaning}</dd></div>)}</dl>
    </details>
  </main>
}

function Welcome({ name, level }: { name: string; level: string | null }) {
  return <>
    <section className="contribution-card">
      <h2>{name ? `Olá, ${name}!` : 'Olá!'} Você vai ajudar a ler livros de batismo antigos.</h2>
      <p>Os padres de Portugal escreveram à mão, há mais de cem anos, o nascimento, o casamento e a morte de cada pessoa da freguesia. Uma inteligência artificial (IA) tenta ler essa letra, mas erra bastante.</p>
      <p><strong>Seu papel é conferir e corrigir o que a IA leu.</strong> Cada correção ensina a IA a ler melhor e transforma o livro em dados que famílias podem pesquisar.</p>
      <p>E cada pessoa encontrada nos livros ganha vida como um morador da <strong>Vila dos antepassados</strong>, em 3D.</p>
    </section>
    <section className="contribution-card">
      <h2>O que vamos treinar</h2>
      <ol>
        <li><strong>Áreas da página</strong> — reconhecer onde começa e termina cada registro.</li>
        <li><strong>Corrigir a leitura</strong> — consertar o texto que a IA leu errado, mantendo a grafia antiga.</li>
        <li><strong>Nomes e datas</strong> — ver como identificar a pessoa batizada, os pais e o padrinho.</li>
        <li><strong>Sua família em 3D</strong> — ver as pessoas desse registro como moradores da vila.</li>
      </ol>
      <p>Usamos uma página de verdade do livro de batismos de Tinhela (1903). <strong>Nada do que você fizer aqui altera o acervo.</strong></p>
    </section>
    <section aria-labelledby="tutorial-levels">
      <h2 id="tutorial-levels">Níveis de colaboração</h2>
      <p>Toda conta começa no nível Videira. A equipe libera os próximos níveis conforme a experiência.</p>
      <div className="tutorial-levels">
        {levels.map(item => <article className="contribution-card tutorial-level" key={item.id} data-level={item.id}>
          <h3><span className="workspace-level-icon large" aria-hidden="true" /> {item.name}</h3>
          {level === item.id && <p><span className="badge success">Seu nível</span></p>}
          <p>{item.description}</p>
        </article>)}
      </div>
    </section>
  </>
}

function Feedback({ tone, children }: { tone: 'ok' | 'hint' | 'error'; children: React.ReactNode }) {
  return <p className={`tutorial-feedback is-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
    {tone === 'ok' ? <Check size={16} aria-hidden="true" /> : <Lightbulb size={16} aria-hidden="true" />} <span>{children}</span>
  </p>
}

function TutorialImage({ src, label, children }: { src: string; label: string; children?: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const [zoom, setZoom] = useState(1)

  return <div className="tutorial-image">
    {children ?? <img src={src} alt={label} />}
    <button type="button" className="btn secondary" aria-label={`Ampliar imagem: ${label}`} onClick={() => { setZoom(1); setOpen(true) }}>
      <Maximize2 size={16} aria-hidden="true" /> Ampliar imagem
    </button>
    {open && <DialogBackdrop className="dialog-backdrop tutorial-image-backdrop" onDismiss={() => setOpen(false)}>
      <section className="dialog tutorial-image-dialog">
        <h2>{label}</h2>
        <div className="tutorial-nav">
          <button type="button" className="btn secondary" onClick={() => setZoom(value => Math.max(1, value - .5))} disabled={zoom === 1}>Diminuir</button>
          <output aria-label="Ampliação">{zoom * 100}%</output>
          <button type="button" className="btn secondary" onClick={() => setZoom(value => Math.min(4, value + .5))} disabled={zoom === 4}>Aumentar</button>
          <button type="button" className="btn" onClick={() => setOpen(false)}>Fechar imagem</button>
        </div>
        <div className="tutorial-image-scroll" tabIndex={0} aria-label="Imagem ampliada. Use as setas para percorrer a imagem.">
          <img src={src} alt={label} style={{ width: `${zoom * 100}%` }} />
        </div>
      </section>
    </DialogBackdrop>}
  </div>
}

function pagePoint(event: MouseEvent<SVGSVGElement>): Point {
  const box = event.currentTarget.getBoundingClientRect()
  return [(event.clientX - box.left) * PAGE.width / box.width, (event.clientY - box.top) * PAGE.height / box.height]
}

function AreasStep({ onSolved, solved }: { onSolved: () => void; solved: boolean }) {
  const [phase, setPhase] = useState<'record' | 'margin' | 'done'>(solved ? 'done' : 'record')
  const [message, setMessage] = useState<{ tone: 'ok' | 'hint' | 'error'; text: string }>()
  const [picked, setPicked] = useState<string>()
  const [marginShown, setMarginShown] = useState(solved)

  function choose(id: string) {
    setPicked(id)
    if (id === 'record1') {
      setPhase('margin')
      setMessage({ tone: 'ok', text: 'Isso! Esse é o texto principal do batismo de José Maria. Agora a segunda pergunta.' })
    } else {
      const area = AREAS.find(a => a.id === id)
      setMessage({ tone: 'error', text: `Essa é a área «${area?.label}». Procure o texto que começa com «Aos dezenove dias…».` })
    }
  }
  function click(event: MouseEvent<SVGSVGElement>) {
    const point = pagePoint(event)
    if (phase === 'record') {
      const hit = AREAS.find(a => pointInPolygon(point, a.polygon))
      if (hit) choose(hit.id)
      return
    }
    if (phase !== 'margin') return
    if (pointInBox(point, MARGIN.box)) {
      setPhase('done'); setMarginShown(true); onSolved()
      setMessage({ tone: 'ok', text: 'Exato! A anotação de margem «N.º 1 — José Maria» estava sem área. No app, ela ganha uma área própria e é ligada ao mesmo registro, mesmo ficando fora do texto principal.' })
    } else if (AREAS.some(a => pointInPolygon(point, a.polygon))) {
      setMessage({ tone: 'hint', text: 'Esse trecho já tem área (contorno colorido). Procure escrita fora dos contornos, à esquerda.' })
    } else {
      setMessage({ tone: 'hint', text: 'Aí não há texto. Olhe a margem esquerda, ao lado do início do primeiro registro.' })
    }
  }

  return <section className="contribution-card tutorial-exercise">
    <p>Cada página é dividida em <strong>áreas</strong>: blocos de texto que fazem sentido juntos. Um registro (assento) tem um texto principal e pode ter partes soltas, como o número e o nome escritos na margem.</p>
    {phase !== 'done' && <p className="tutorial-question"><CircleHelp size={18} aria-hidden="true" /> {phase === 'record'
      ? 'Pergunta 1 de 2: clique na área do batismo de José Maria (começa com «Aos dezenove dias do mez de janeiro»).'
      : 'Pergunta 2 de 2: um trecho escrito ficou sem área. Clique nele.'}</p>}
    <div className="tutorial-figure">
      <TutorialImage src={PAGE.src} label="Página do livro de batismos de Tinhela, 1903">
        <svg viewBox={`0 0 ${PAGE.width} ${PAGE.height}`} onClick={click} role="img" aria-label="Página 2 do livro de batismos de Tinhela, 1903, com as áreas marcadas">
          <image href={PAGE.src} width={PAGE.width} height={PAGE.height} />
          {AREAS.map(area => <polygon key={area.id} points={area.polygon.map(p => p.join(',')).join(' ')}
            className={`tutorial-area ${picked === area.id ? (area.id === 'record1' ? 'is-right' : 'is-wrong') : ''}`} />)}
          {marginShown && <rect className="tutorial-area is-right" x={MARGIN.box[0]} y={MARGIN.box[1]} width={MARGIN.box[2] - MARGIN.box[0]} height={MARGIN.box[3] - MARGIN.box[1]} />}
        </svg>
      </TutorialImage>
      {phase === 'record' && <div className="tutorial-choices" role="group" aria-label="Ou escolha pela lista">
        {AREAS.map(area => <button key={area.id} type="button" className="secondary-button" onClick={() => choose(area.id)}>{area.label}</button>)}
      </div>}
      {phase === 'margin' && <div className="tutorial-choices" role="group" aria-label="Ou escolha pela lista">
        <button type="button" className="secondary-button" onClick={() => { setPhase('done'); setMarginShown(true); onSolved(); setMessage({ tone: 'ok', text: 'Exato! A anotação de margem estava sem área. No app, ela ganha uma área própria ligada ao mesmo registro.' }) }}>A anotação na margem esquerda</button>
        <button type="button" className="secondary-button" onClick={() => setMessage({ tone: 'hint', text: 'O número da página já tem área (contorno no canto superior direito). Procure à esquerda.' })}>O número da página</button>
      </div>}
    </div>
    {message && <Feedback tone={message.tone}>{message.text}</Feedback>}
  </section>
}

function CorrectionStep({ onSolved, solved, optional }: { onSolved: () => void; solved: boolean; optional: boolean }) {
  const [text, setText] = useState(solved ? CORRECTION.answer : CORRECTION.prediction)
  const [result, setResult] = useState<ReturnType<typeof compareReading>>()
  const [revealed, setRevealed] = useState(false)
  const [doubt, setDoubt] = useState(solved)
  const [readingOk, setReadingOk] = useState(solved)
  const expected = useMemo(() => CORRECTION.answer.split(' '), [])
  // A etapa conclui com as duas coisas: leitura corrigida e dúvida experimentada.
  useEffect(() => { if (readingOk && doubt && !solved) onSolved() }, [readingOk, doubt, solved, onSolved])

  function check() {
    const value = compareReading(text, CORRECTION.answer)
    setResult(value)
    if (value.close) setReadingOk(true)
  }

  return <section className="contribution-card tutorial-exercise">
    <p>Abaixo está uma linha da página e, no campo de texto, o que a IA leu. <strong>Corrija o texto para ficar igual ao que está escrito.</strong></p>
    <p>Regra de ouro: <strong>copie a grafia da época</strong>. Se está escrito «mez» e «anno», escreva «mez» e «anno», não «mês» e «ano».</p>
    <figure className="tutorial-line"><TutorialImage src={CORRECTION.image} label="Linha manuscrita do assento de batismo" /><figcaption>Linha 1 do assento n.º 1</figcaption></figure>
    <label className="transcription-field">
      <span>Sua leitura</span>
      <textarea rows={2} value={text} spellCheck={false} onChange={event => { setText(event.target.value); setResult(undefined) }} />
    </label>
    <div className="tutorial-choices">
      <button type="button" className="primary-button" onClick={check}>Conferir minha leitura</button>
      <button type="button" className="secondary-button" onClick={() => { setText(CORRECTION.prediction); setResult(undefined) }}><RotateCcw size={14} aria-hidden="true" /> Voltar ao texto da IA</button>
      {result && !result.close && <button type="button" className="secondary-button" onClick={() => setRevealed(true)}>Mostrar a resposta</button>}
    </div>
    {result?.correct && <Feedback tone="ok">Perfeito! Você leu a linha exatamente como o padre escreveu.</Feedback>}
    {result && !result.correct && result.close && <Feedback tone="ok">Muito bom — faltam só detalhes em {result.errors} palavra{result.errors > 1 ? 's' : ''}: {result.missing.slice(0, 3).map(w => `«${expected.find(e => normalizeWord(e) === w) ?? w}»`).join(', ')}. No app real, outra pessoa confere as linhas, então pequenos deslizes são corrigidos.</Feedback>}
    {result && !result.close && <Feedback tone="hint">
      {result.modernized ? 'Você atualizou a grafia. O padre escreveu «mez» (com z) e «anno» (com dois n): copie exatamente assim. ' : `Ainda há ${result.errors} palavras diferentes. Dica: a linha começa com «Aos dezenove dias do mez…». `}
      Palavras para conferir: {result.missing.slice(0, 4).map(w => `«${expected.find(e => normalizeWord(e) === w) ?? w}»`).join(', ')}.
    </Feedback>}
    {revealed && <Feedback tone="hint">Resposta: «{CORRECTION.answer}». Copie-a para o campo e confira de novo.</Feedback>}

    <hr />
    <p><strong>E quando não der para ler?</strong> Não tem problema. No app, use o botão <em>Não tenho certeza</em>: sua dúvida fica registrada e outra pessoa confere depois.</p>
    <figure className="tutorial-line"><TutorialImage src={DOUBT.image} label="Linha manuscrita de leitura difícil" /><figcaption>Uma linha mais difícil</figcaption></figure>
    <button type="button" className={doubt ? 'secondary-button is-pressed' : 'secondary-button'} aria-pressed={doubt}
      onClick={() => setDoubt(true)}>
      <CircleHelp size={15} aria-hidden="true" /> Não tenho certeza
    </button>
    {doubt && <Feedback tone="ok">Dúvida marcada. Ela conta como contribuição e protege o acervo de leituras erradas. (Era: «{DOUBT.answer}».)</Feedback>}
    {!solved && !optional && <small>Para continuar: corrija a primeira linha e experimente o botão «Não tenho certeza».</small>}
  </section>
}

function LabelsStep() {
  return <section className="contribution-card tutorial-exercise">
    <p>No assento de Tinhela, <strong>José Maria é a criança batizada</strong>, filho de <strong>Antonio Lucas Rodrigues</strong> e <strong>Anna Joaquina d’Almeida</strong>. As palavras ao redor de cada nome ajudam a identificar o papel de cada pessoa.</p>
    <ul className="tutorial-snippets">
      {SNIPPETS.map(snippet => {
        const label = LABELS.find(item => item.value === snippet.answer)?.label
        return <li key={snippet.id}>
          <h3>{label}</h3>
          <TutorialImage src={snippet.image} label={`Trecho manuscrito: ${snippet.text}`} />
          <p className="tutorial-snippet-text">«{snippet.text}»</p>
          <p>{snippet.hint}</p>
        </li>
      })}
    </ul>
    <p>Leia os exemplos e avance quando quiser.</p>
  </section>
}

function FamilyStep() {
  return <section className="contribution-card tutorial-exercise">
    <p>Com as áreas, a leitura e os papéis conferidos, o registro de batismo vira <strong>pessoas</strong>. Esta é a família do batismo de José Maria, em 19 de janeiro de 1903, em Tinhela:</p>
    <CharacterLineup figures={FAMILY} label="Família do batismo de José Maria: pai, batizado, mãe, padrinho e madrinha" />
    <ul>
      <li>Nos livros reais, <strong>a cada 5 linhas que você confirmar</strong>, um novo morador aparece na Vila dos antepassados.</li>
      <li>As pessoas dos registros das páginas em que você trabalhou ganham o selo <strong>«Você ajudou»</strong> na vila.</li>
      <li>Você acompanha tudo em <strong>Próxima contribuição</strong> e na <strong>Vila dos antepassados</strong>, no menu.</li>
    </ul>
    <p>Em Livros, você pode escolher onde participar e trocar de livro quando quiser.</p>
  </section>
}
