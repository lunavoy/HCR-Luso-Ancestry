import { useEffect, useState } from 'react'
import { AccuracyTable } from '../components/contributions/AccuracyCard'
import { Link } from 'react-router-dom'
import { apiDataService } from '../services/dataService'
import type { DashboardStats } from '../types/domain'
import { regionTypeLabels } from '../utils/format'
import { useAccountAccess } from '../components/auth/AccountAccess'
import { RefreshCw } from 'lucide-react'
const n=(v:number|null|undefined)=>v==null?'—':v.toLocaleString('pt-BR')
const pct=(v:number|null|undefined)=>v==null?'—':`${(v*100).toFixed(2)}%`
function Distribution({title,values,labels={}}:{title:string;values?:Record<string,number>|null;labels?:Record<string,string>}) {
 return <details className="ai-distribution"><summary>{title}</summary>{values?<table><thead><tr><th>Classe</th><th>Amostras</th></tr></thead><tbody>{Object.entries(values).sort((a,b)=>b[1]-a[1]).map(([key,value])=><tr key={key}><td>{labels[key]??key}</td><td>{n(value)}</td></tr>)}</tbody></table>:<p>Dados indisponíveis.</p>}</details>
}
export function StatsPage() {
 const [stats,setStats]=useState<DashboardStats|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true)
 function load(){setLoading(true);setError('');apiDataService.getDashboardStats().then(setStats).catch(e=>setError(e.message)).finally(()=>setLoading(false))}
 useEffect(load,[])
 function download(){const url=URL.createObjectURL(new Blob([JSON.stringify(stats,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='estatisticas-ia.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
 const q=stats?.accuracy,c=stats?.consensus,t=stats?.training
 const {admin}=useAccountAccess()
 return <main className="page-shell ai-stats-page">
 <section className="page-heading heading-with-action"><div><h1>Estatísticas</h1><p>O que a comunidade já revisou e como a leitura automática está indo.</p></div><div className="training-actions"><button className="icon-button always-visible" disabled={loading} onClick={load} type="button" title="Atualizar" aria-label="Atualizar"><RefreshCw size={17}/></button>{admin&&<button className="secondary-button" disabled={!stats} onClick={download} type="button">Baixar relatório</button>}</div></section>
 {error&&<p className="form-error" role="alert">{error}</p>}{loading&&!stats&&<p role="status">Carregando…</p>}
 {stats&&<>
 <div className="stats-grid simple-stats">{[
   ['Linhas lidas pela IA',n(stats.lines.total)],
   ['Linhas confirmadas por pessoas',n(stats.lines.confirmed_human)],
   ['Palavras conferidas',n(stats.words.verified)],
   ['Erro de leitura da IA (letras)',pct(q?.corpus_cer)],
 ].map(([label,value])=><article className="stat-card" key={label}><div><span className="stat-label">{label}</span><strong className="stat-value">{value}</strong></div></article>)}</div>
 <p className="stats-note">Quanto mais linhas confirmadas, melhor a IA aprende. O erro de leitura é a proporção de letras que a IA errou nas linhas já conferidas: quanto menor, melhor.</p>
 {admin&&<section className="section-block"><h2>Taxa de acerto de Videira e Cacho</h2><p>Comparação com as linhas que um Vinho ou a administração validou. Quem acerta muito recebe o selo «Leitor preciso»; quem acerta pouco recebe um aviso para ler com mais atenção.</p><AccuracyTable/></section>}
 {admin&&<details className="section-block stats-technical"><summary><h2>Detalhes técnicos (administração)</h2></summary>
 <p>Leitura: {stats.generated_at?new Date(stats.generated_at).toLocaleString('pt-BR'):'—'}. Cache de até {stats.cache_seconds??60} segundos. Indisponível: “—”.</p>
 {!!stats.unavailable_sections?.length&&<p className="form-error" role="alert">Leitura parcial. Fontes indisponíveis: {stats.unavailable_sections.join(', ')}.</p>}
 <section className="section-block ai-status"><h2>Como a IA está aprendendo?</h2><p><strong>Corrigir dados não atualiza os pesos do modelo automaticamente.</strong> O Kraken usa modelos existentes para segmentar e reconhecer. A exportação e o treino são operações separadas.</p><p>O exportador Kraken usa recortes de linhas e suas transcrições humanas. Caracteres isolados, palavras e áreas ainda não têm um ciclo integrado de treino e avaliação próprio.</p><Link to="/training">Abrir preparação e histórico de treino</Link></section>
 <section className="section-block"><h2>Dados coletados e revisão</h2><div className="ai-table-wrap"><table><thead><tr><th>Camada</th><th>Coletados</th><th>Revisão</th><th>Uso no treino</th></tr></thead><tbody>
 <tr><th>Áreas</th><td>{n(stats.regions?.total)}</td><td>{n(stats.regions?.verified)} com marca de verificação; {n(stats.regions?.unclassified)} sem classificação</td><td>Geometrias armazenadas; treino de segmentação não integrado</td></tr>
 <tr><th>Linhas</th><td>{n(stats.lines.total)}</td><td>{n(stats.lines.confirmed_human)} com linha e texto humano verificados; {n(stats.lines.awaiting_consensus)} textos humanos aguardando confirmação</td><td>{n(t?.exportable_lines)} candidatas exportáveis</td></tr>
 <tr><th>Palavras</th><td>{n(stats.words.total)}</td><td>{n(stats.words.verified)} verificadas; {n(stats.words.human_origin)} de origem humana</td><td>O texto da linha alimenta o reconhecedor; palavra isolada não dispara treino</td></tr>
 <tr><th>Caracteres / glifos</th><td>{n(stats.glyphs?.total)}</td><td>{n(stats.glyphs?.validated)} validados; {n(stats.glyphs?.identified_with_current_crop)} identificados com recorte original atual</td><td>Acervo paleográfico; exportação para treino não integrada</td></tr>
 </tbody></table></div><p>Origem humana, revisão e uso efetivo em treino são coisas diferentes.</p></section>
 <section className="section-block"><h2>Qualidade de reconhecimento medida</h2><p>Referência: texto humano verificado. Hipótese: saída original da IA. Acentos, maiúsculas e pontuação são preservados. Produção revisada não substitui um teste independente.</p><div className="ai-metric-grid">{[['Linhas comparadas',n(q?.sample_lines)],['CER do corpus',pct(q?.corpus_cer)],['WER do corpus',pct(q?.corpus_wer)],['Linhas exatamente iguais',pct(q?.exact_match_rate)],['Caracteres de referência',n(q?.reference_characters)],['Palavras de referência',n(q?.reference_words)],['Confiança média da IA',pct(stats.transcriptions.avg_confidence)]].map(([label,value])=><article className="stat-card" key={label}><div><span className="stat-label">{label}</span><strong className="stat-value">{value}</strong></div></article>)}</div><p>CER/WER são taxas de erro: menor é melhor; podem superar 100% por inserções. Confiança do modelo não é acurácia observada.</p></section>
 <section className="section-block"><h2>Revisão entre usuários</h2><p>Regra atual: {c?.ordinary_quorum??'—'} confirmação por linha comum e {c?.ambiguous_quorum??'—'} por linha ambígua. O autor pode participar. Ainda não há revisão independente obrigatória em todas as camadas.</p><p>{n(c?.current_versions_with_two_reviewers)} versões humanas atuais com ao menos duas contas confirmando; {n(c?.verified_below_quorum)} linhas verificadas abaixo do quórum atual; {n(stats.glyphs?.self_validated)} glifos validados pelo próprio autor.</p><p>Estas contagens medem participação. Em <Link to="/meu-desempenho">Meu desempenho</Link>, a precisão individual usa leituras de referência e indica o período e a quantidade de linhas comparadas.</p><div className="ai-table-wrap"><table><thead><tr><th>Conta (identificador)</th><th>Confirmações históricas por linha/versão</th><th>Versões atuais confirmadas</th><th>Dúvidas sinalizadas</th></tr></thead><tbody>{c?.users.map(u=><tr key={u.user_id}><td title={u.user_id}>{u.user_id.slice(0,8)}</td><td>{n(u.confirmed)}</td><td>{n(u.current_confirmations)}</td><td>{n(u.ambiguity_marked)}</td></tr>)}</tbody></table></div></section>
 <section className="section-block"><h2>Prontidão e integridade</h2><ul><li>{n(stats.lines.missing_baseline)} linhas sem baseline de pelo menos dois pontos.</li><li>{n(stats.lines.geometry_changed)} linhas e {n(stats.regions?.geometry_changed)} áreas com polígono diferente do original preservado.</li><li>{n(stats.regions?.invalid_polygons)} áreas com menos de três vértices; {n(stats.regions?.complex_polygons)} com mais de quatro (orientação, não erro automático).</li><li>{n(t?.eligible_lines)} linhas na view de treino; {n(t?.missing_storage_or_geometry)} sem referência de Storage, geometria ou texto suficientes para exportar.</li><li>{n(t?.pages)} páginas com candidatas exportáveis. Existência e integridade do arquivo precisam ser verificadas no download da exportação.</li></ul></section>
 <section className="section-block"><h2>Treinos efetivamente registrados</h2><p>O histórico atual é alimentado pelo fluxo TrOCR. Execuções Kraken externas ainda não têm registro integrado. Não somamos amostras de ciclos diferentes como exemplos únicos.</p>{t?.runs==null?<p>Histórico indisponível.</p>:!t.runs.length?<p>Nenhum ciclo registrado no banco.</p>:<div className="ai-table-wrap"><table><thead><tr><th>Modelo</th><th>Estado</th><th>Treino / validação / teste</th><th>CER / WER de teste</th></tr></thead><tbody>{t.runs.map(r=><tr key={r.id}><td>{r.model_version}</td><td>{r.status}</td><td>{n(r.train_lines)} / {n(r.validation_lines)} / {n(r.test_lines)}</td><td>{pct(r.test_metrics?.cer)} / {pct(r.test_metrics?.wer)}</td></tr>)}</tbody></table></div>}</section>
 <section className="section-block"><h2>Métricas ainda não medidas</h2><p>IoU e precisão/recall de áreas e palavras, acerto do reconhecedor de caracteres e acerto individual dos colaboradores ainda exigem referências adjudicadas e predições vinculadas ao modelo. Nenhum desses resultados é inferido das contagens de revisão.</p></section>
 <section className="section-block"><h2>Distribuição e cobertura</h2><Distribution title="Áreas por tipo" values={stats.regions?.by_type} labels={regionTypeLabels}/><Distribution title="Caracteres identificados com recorte atual" values={stats.glyphs?.by_character}/><Distribution title="Leitura dos glifos" values={stats.glyphs?.by_reading}/><Distribution title="Categoria dos glifos" values={stats.glyphs?.by_category}/><Distribution title="Modelos nas transcrições atuais da IA" values={stats.transcriptions.models}/><Distribution title="Sugestões do léxico" values={stats.suggestions}/></section>
 </details>}
 </>}
 </main>
}
