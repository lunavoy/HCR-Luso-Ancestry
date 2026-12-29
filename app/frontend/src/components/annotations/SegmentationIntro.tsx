import { useState } from 'react'
import { DialogBackdrop } from '../ui/DialogBackdrop'
import type { SegmentationStage } from '../../types/segmentation'
import { stageLabels } from '../../utils/segmentation'

const content = {
  regions: [
    {title:'Bem-vindo à etapa Áreas',paragraphs:['Uma área é um bloco de palavras que fazem sentido em conjunto. A IA sugere os contornos; você confere, ajusta, acrescenta ou exclui.','Mapeie os blocos de texto, sem dividir em sub-áreas nem definir o que cada um significa. Isso fica para a etapa de classificação. Linhas e palavras serão conferidas depois.']},
    {title:'Como conferir cada área',paragraphs:['Use o painel à direita. Ele mostra a área que você está vendo agora.'],bullets:['O contorno envolve o trecho inteiro, sem cortar texto e sem pegar o que é de outra área? Clique em Confirmar.','O contorno está errado? Clique em Ajustar contorno e arraste os pontos até ele ficar certo. Depois, Confirmar.','Faltou uma área? Clique em Adicionar área e desenhe o contorno.','A IA marcou algo que não existe? Clique em Excluir.','Já conferiu todas as áreas da imagem? Use Confirmar todas da imagem e confirme o aviso.']},
    {title:'Palavras soltas e fim da página',paragraphs:['Não deixe palavras soltas sem uma área. Agrupe-as com o bloco a que pertencem; quando formarem um trecho separado com sentido próprio, desenhe uma área para ele. Evite juntar textos sem relação ou envolver a página inteira.','Se não souber como agrupar, use Não tenho certeza. Não é preciso adivinhar o significado.','Confirmar salva as alterações e seleciona a próxima área desta imagem. Você permanece nela, mesmo se excluir todas as áreas.','Ao terminar a conferência, clique em Concluir página para ir à próxima imagem. Se algo ficou para trás, Ir para a próxima pendência abre diretamente o item que falta, inclusive em páginas anteriores. Depois de concluir todas as páginas, use Concluir etapa.']},
  ],
  lines: [
    {title:'Bem-vindo à etapa Linhas',paragraphs:['Agora vamos conferir as linhas de texto. Cada linha é uma faixa que acompanha uma fileira de palavras, de uma ponta à outra.','Nesta etapa você verá só as linhas. As áreas ficam escondidas e as palavras aparecem depois.']},
    {title:'Como deve ser o contorno de uma linha',paragraphs:['Imagine uma faixa horizontal em volta da linha inteira.'],bullets:['Ela deve cobrir a linha do começo ao fim.','Ela deve incluir as partes das letras que descem ou sobem, como o rabinho do p, do g e do q, ou o alto do l, do b e do d. Se o rabinho do p ficar de fora, a letra vai parecer da linha de baixo.','Ela não pode vazar para a margem nem invadir a linha vizinha.']},
    {title:'Como corrigir',paragraphs:['Confirmar seleciona a próxima linha desta imagem. Só Concluir página leva à próxima imagem. Use Concluir etapa depois de concluir todas as páginas.'],bullets:['Contorno certo? Clique em Confirmar.','Contorno errado? Clique em Ajustar contorno e arraste os pontos. Depois, Confirmar.','Faltou uma linha? Clique em Adicionar linha e depois no início e no fim da base do texto. O contorno é criado automaticamente. Linha que não existe? Excluir.','Não conseguiu corrigir ou ficou na dúvida? Clique em Não tenho certeza e siga em frente.','Já conferiu todas as linhas da imagem? Use Confirmar todas da imagem e confirme o aviso.']},
  ],
  words: [
    {title:'Bem-vindo à etapa Palavras',paragraphs:['Esta é a etapa mais detalhada. Cada palavra precisa ter o seu próprio contorno, e a IA pode ter errado em vários.','Você verá só as palavras. A pontuação (vírgula, ponto, dois-pontos etc.) também conta: cada sinal tem o seu contorno, separado da palavra.']},
    {title:'O que você pode corrigir',paragraphs:[],bullets:['Palavra sem contorno: clique em Adicionar palavra e desenhe em volta dela.','Contorno que pega só um pedaço da palavra: clique em Ajustar contorno até cobrir a palavra inteira.','Dois contornos na mesma palavra: ajuste um deles para cobrir tudo e Exclua o outro.','Contorno que não tem palavra: clique em Excluir.','Sinal de pontuação sem contorno: use Adicionar palavra e marque só o sinal.']},
    {title:'Dicas para ir mais rápido',paragraphs:['Confirmar seleciona a próxima palavra desta imagem. Os atalhos de teclado aparecem ao lado dos botões.','Já conferiu todas as palavras e sinais desta imagem? Use Confirmar todas da imagem e confirme o aviso.','Na dúvida, use Não tenho certeza e continue; não precisa resolver tudo de uma vez.','Ao terminar a imagem, clique em Concluir página para seguir. Depois de concluir todas as páginas, clique em Concluir etapa. A segmentação do livro estará completa.']},
  ],
}
/** Videira na camada Áreas: só dizer se cada área é ou não um registro paroquial. */
const recordCheckContent=[
  {title:'Bem-vindo à etapa Áreas',paragraphs:['A IA já marcou áreas nesta página. Algumas são registros paroquiais: o assento inteiro de um batismo, de um casamento ou de um óbito. Outras são outra coisa, como o número da página, o título do livro ou uma anotação solta.','A sua tarefa é dizer, para cada área, se ela é ou não um registro paroquial.']},
  {title:'Como responder',paragraphs:['Use os botões do painel à direita.'],bullets:['É o assento inteiro de um batismo, casamento ou óbito? Clique em É registro paroquial (ou Enter).','É outra coisa? Clique em Não é registro. Quem tem o nível Cacho vai dizer o que ela é.','Não sabe dizer? Clique em Tenho dúvida e siga em frente.','O contorno corta o assento ou pega o vizinho? Clique em Ajustar contorno, ou dê um duplo clique na imagem, antes de responder.','Um registro ficou sem área? Clique em Registro sem área e desenhe o contorno.']},
  {title:'Fim da página',paragraphs:['Cada resposta leva à próxima área desta imagem.','Quando todas tiverem resposta, clique em Página pronta. Próxima pendência abre a área que falta, inclusive em outras páginas.']},
]
export function SegmentationIntro({stage,recordCheck=false,onDone,onNever}:{stage:SegmentationStage;recordCheck?:boolean;onDone:()=>void;onNever:()=>void}) {
  const [step,setStep]=useState(0),[never,setNever]=useState(false)
  const page=(recordCheck&&stage==='regions'?recordCheckContent:content[stage])[step]
  const finish=()=>{if(never)onNever();onDone()}
  return <DialogBackdrop onDismiss={finish}><div className="dialog region-introduction segmentation-intro">
    <span className="eyebrow">{stageLabels[stage]} · {step+1} de 3</span><h2>{page.title}</h2>
    {!(stage==='lines'&&step===2)&&page.paragraphs.map(p=><p key={p}>{p}</p>)}
    {'bullets' in page&&page.bullets&&<ul>{page.bullets.map(p=><li key={p}>{p}</li>)}</ul>}
    {stage==='lines'&&step===2&&page.paragraphs.map(p=><p key={p}>{p}</p>)}
    <div className="segmentation-intro-footer"><button className="btn quiet small" aria-pressed={never} type="button" onClick={()=>setNever(!never)}>{never?'✓ ':''}Não mostrar novamente</button><div className="region-introduction-actions">{step>0&&<button className="secondary-button" type="button" onClick={()=>setStep(step-1)}>Voltar</button>}<button className="primary-button" type="button" onClick={()=>step<2?setStep(step+1):finish()}>{step<2?'Próximo':'Começar'}</button></div></div>
  </div></DialogBackdrop>
}
