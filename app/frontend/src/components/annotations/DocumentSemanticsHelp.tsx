/** Ajuda do editor em linguagem simples; regras em docs/human/algorithms/segmentacao-semantica.md. */
export function DocumentSemanticsHelp() {
  return (
    <details className="document-semantics-help">
      <summary>Como organizar os registros?</summary>
      <div className="document-semantics-help-body">
        <p><strong>Um registro é um acontecimento.</strong> Por exemplo, o batismo de uma pessoa. Ele pode começar numa página e terminar em outra.</p>
        <p><strong>Comece pelo texto principal.</strong> Todo batismo, casamento ou óbito precisa do texto que descreve o acontecimento. Marque esse trecho e escolha o tipo “Texto principal”. Nele, confira o nome da pessoa, a data e o local do evento; se faltar informação ou estiver ilegível, mantenha pendente sem inventar.</p>
        <p><strong>Prefira contornos simples.</strong> Quatro vértices costumam representar um parágrafo; três servem quando fiéis à área. Use mais apenas quando a forma do documento exigir.</p>
        <p><strong>Marque os detalhes separadamente.</strong> Número, título, assinatura, selo e notas à margem têm seus próprios contornos. Na aba Anotações, indique a qual registro cada trecho pertence. Não desenhe um único contorno para juntar tudo.</p>
        <p><strong>Quando usar cada botão?</strong> “Acrescentar Área” serve para qualquer área da página. “Acrescentar Sub-área” serve quando você já marcou uma área maior e quer destacar uma parte dentro dela, como uma assinatura.</p>
        <p><strong>Nem tudo faz parte de um registro.</strong> Número da página, título do livro e cabeçalho podem ficar sem registro associado. Termos de abertura, encerramento e índices são registros próprios do livro.</p>
        <p><strong>Na dúvida, deixe sem associação.</strong> Dois trechos próximos podem pertencer a registros diferentes. Você pode salvar e completar essa organização depois.</p>
      </div>
    </details>
  )
}
