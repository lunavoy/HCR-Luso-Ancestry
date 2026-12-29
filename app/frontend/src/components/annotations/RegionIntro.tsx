import { useState } from 'react'
import type { Document } from '../../types/domain'
import { DialogBackdrop } from '../ui/DialogBackdrop'

function RecordExample() {
 return <figure className="region-learning-figure"><svg viewBox="0 0 560 225" role="img" aria-label="Exemplo didático: registro de batismo com parágrafo principal, número e assinatura separados">
 <rect x="5" y="5" width="550" height="215" rx="8" fill="#FFFBF4"/>
 <rect x="18" y="18" width="524" height="188" fill="none" stroke="#E3B65C" strokeWidth="3"/>
 <text x="30" y="40" fontSize="16" fill="#13284D">Registro de Batismo</text>
 <rect x="30" y="51" width="48" height="28" fill="none" stroke="#CD7896" strokeWidth="2"/><text x="38" y="71" fontSize="14">N.º 12</text>
 <rect x="30" y="90" width="500" height="74" fill="none" stroke="#2547A8" strokeWidth="2"/>
 <text x="41" y="112" fontSize="14" fill="#13284D">Em 14 de janeiro de 1903, foi batizada Maria,</text>
 <text x="41" y="134" fontSize="14" fill="#13284D">nesta paróquia de Tinhela. [Texto fictício para explicar.]</text>
 <text x="41" y="154" fontSize="12" fill="#46526A">Parágrafo principal: pessoa + data + local</text>
 <rect x="353" y="174" width="177" height="25" fill="none" stroke="#279879" strokeWidth="2"/><text x="365" y="192" fontSize="13">Assinatura (opcional)</text>
 </svg><figcaption>Exemplo didático fictício. O contorno do registro não substitui os contornos de seus componentes.</figcaption></figure>
}
function BoundsExample(){return <figure className="region-learning-figure"><svg viewBox="0 0 560 185" role="img" aria-label="Contorno correto inclui todo o parágrafo sem pegar o registro vizinho; contorno incorreto corta linhas">
 <rect width="560" height="185" rx="8" fill="#FFFBF4"/>
 {[0,280].map((x)=><g key={x} transform={`translate(${x},0)`}><text x="20" y="24" fontSize="16" fill="#13284D">{x===0?'Correto':'Incorreto'}</text>{[55,77,99,121].map(y=><line key={y} x1="35" y1={y} x2="245" y2={y} stroke="#13284D" strokeWidth="3"/>)}<line x1="35" y1="164" x2="245" y2="164" stroke="#6A7185" strokeWidth="3"/><rect x="25" y={x===0?40:68} width="232" height={x===0?96:49} fill="none" stroke={x===0?'#279879':'#B0302A'} strokeWidth="3"/>{[[25,x===0?40:68],[257,x===0?40:68],[257,x===0?136:117],[25,x===0?136:117]].map(([cx,cy],i)=><circle key={i} cx={cx} cy={cy} r="4" fill={x===0?'#279879':'#B0302A'}/>)}</g>)}
 </svg><figcaption>Inclua o texto completo, sem cortar letras nem juntar o registro seguinte. Prefira quatro vértices; três ou mais de quatro podem ser necessários conforme a forma.</figcaption></figure>}
export function RegionIntro({book,onDone}:{book?:Document;onDone:()=>void}) {
 const [step,setStep]=useState(0)
 const headings=['Bem-vindo à segmentação da IA','Reconheça o registro e suas partes','Confira o contorno da área','Sinalize as continuações']
 return <DialogBackdrop onDismiss={onDone}><div className="dialog region-introduction">
 <div className="dialog-header"><span className="eyebrow">Antes de começar · {step+1} de 4</span><button className="btn quiet small" type="button" onClick={onDone}>Pular introdução</button></div>
 <h2>{headings[step]}</h2>
 {step===0&&<><p className="region-book-context">{book?.title??'Livro paroquial'}{book?.parish&&` · ${[book.parish,book.municipality,book.district].filter(Boolean).join(', ')}`}</p><p>Você vai corrigir, acrescentar ou excluir marcações de áreas de texto. A imagem original permanece preservada.</p><p><strong>Segmentar</strong> é delimitar áreas com polígonos e dar um tipo a elas. A IA faz uma primeira estimativa; você confere onde ela acertou e corrige o que faltou.</p><p>Separe cada registro: nesta amostra há geralmente 2 ou 3 por página, mas pode haver mais ou menos. Não faça um polígono único para a página inteira. Linhas e palavras ficam para depois.</p></>}
 {step===1&&<><p>Um <strong>Registro de Batismo</strong> descreve um acontecimento. Ele precisa de um <strong>parágrafo principal</strong> (tipo “Texto principal”), com nome do batizado, data e local a conferir.</p><RecordExample/><p>Se for mais simples, delimite apenas o parágrafo principal e use “Este contorno é só o parágrafo principal”. Ele será vinculado a um registro em rascunho, sem exigir um contorno maior para a página inteira.</p><p>Assinaturas, números e notas do registro são complementares. Número da página e termo de abertura podem ser áreas independentes: não os associe automaticamente a um batismo.</p><p>O local pode vir da paróquia cadastrada no livro, com sua confirmação e origem registrada como “metadados do livro”. Uma exceção no texto precisa ser conferida. Não adivinhe nomes ou datas ilegíveis: marque como incerto e continue. A pendência não será contada como validação.</p></>}
 {step===2&&<><p>Selecione uma área, ajuste os vértices e escolha o tipo correto. Se a IA acertou, basta conferir: não é preciso mexer no polígono para contribuir.</p><BoundsExample/><p>Use “Acrescentar Área” para marcar o que a IA não encontrou. “Acrescentar Sub-área” cria uma parte, como uma Anotação Lateral, e pede o vínculo à área maior. Uma nota ao lado de um registro não pertence a ele automaticamente. “Excluir área” remove uma marcação indevida. “Confirmar área e avançar” leva à próxima pendente; “Salvar progresso e parar” permite interromper.</p><p>Confirmar o contorno não significa que os dados do batismo já foram validados. Essa conferência vem na etapa de componentes.</p></>}
 {step===3&&<><p>Se o texto atravessa páginas ou imagens, use <strong>“Sinalizar continuação de área”</strong>. Indique a parte anterior ou seguinte e escolha a área correspondente.</p><ul><li>Tracejado embaixo: continua em outro local.</li><li>Tracejado em cima: vem de outra parte.</li><li>Tracejado nos dois lados: parte intermediária.</li></ul><p>Os rótulos permitem navegar entre as partes. Pode haver mais de duas partes, inclusive na mesma imagem. O livro inteiro é segmentado antes da revisão. Escolha a outra parte no menu de recortes. Se ela não existir, salve a pendência, abra a outra imagem, acrescente a área e depois volte para vinculá-la.</p></>}
 <div className="region-introduction-actions">{step>0&&<button className="secondary-button" type="button" onClick={()=>setStep(step-1)}>Voltar</button>}<button className="primary-button" type="button" onClick={()=>step<3?setStep(step+1):onDone()}>{step<3?'Próximo →':'Começar a revisão'}</button></div>
 </div></DialogBackdrop>
}
