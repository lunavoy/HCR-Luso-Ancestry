# CON-01 — Minha próxima contribuição, progresso e recuperação

Implementação: 24/11/2026. Público: colaboradores e administradores.

## Problema e resultado

A antiga visão geral chamava as quatro primeiras páginas do catálogo de
“recentes” e abria sempre a primeira. A nova entrada `/contributions` organiza
o trabalho por conta autenticada e também alimenta `/workspace`.

O usuário encontra o último livro/página/etapa/item, uma sugestão compatível com
suas permissões, seu progresso pessoal, os três indicadores compartilhados e
os rascunhos pendentes no navegador. O login sem destino explícito entra nessa
área. O menu tem uma categoria “Minhas contribuições”.

## Etapas e semântica

1. Áreas e vínculos: detecção, classificação e associação explícita são
   operações separadas. Não se infere pertencimento por proximidade ou pai.
2. Linhas e transcrição: geometria e leitura humana, incluindo pontuação.
3. Caracteres/palavras: apoio opcional para leituras difíceis, sem exigir
   anotar todos os caracteres para avançar.
4. Dados validados: nomes, datas e lugares confirmados com fonte.
5. Conclusão editorial: decisão explícita, independente do estado técnico.

Uma transcrição humana apenas digitada não é uma linha confirmada. A fila de
validação e a contagem de transcrição revisada exigem linhas verificadas com
versão humana atual também verificada. Palavras não bloqueiam esse avanço.
Uma página sem unidades documentais, como uma capa, não deve ganhar assentos
artificiais para completar indicadores. A conclusão editorial continua manual.

Os registros que atravessam páginas podem aparecer em vários vínculos no
indicador compartilhado de dados: o denominador é explicitamente “vínculos de
registros por página”, não pessoas históricas únicas.

## Identidade, persistência e autoria

- `GET /api/contributions` deriva o UUID da sessão validada, nunca do cliente.
- `PUT /api/contributions/visits` aceita somente página/livro/etapa/aba/item e
  horário. Verifica a existência da página, seu livro e o livro do registro.
- `contribution_visits` tem chave `(user_id,page_id)`, índice de recência,
  RLS e acesso exclusivamente pelo backend. O endpoint não oferece consulta
  de outra conta, nem mesmo a administradores.
- A hora é limitada ao horário atual do servidor. O trigger conserva a visita
  mais recente quando uma sincronização offline antiga chega atrasada.
- A cópia local é separada por UUID. Visitas em outro fuso são normalizadas
  para UTC. A sincronização agrupa mudanças por página e tenta enviá-las a
  cada cinco segundos, somente quando há pendências.
- Ao retornar da validação de um registro, a retomada conserva também o
  `record_id`; no editor, conserva a aba e a linha/item selecionado.

## Crédito e marcos

Linhas confirmadas vêm de `line_validation_events`, da conta autenticada,
ligados à transcrição humana **atual e verificada**, com deduplicação por
linha. Eventos de versões antigas, visitas, rascunhos e confirmações ainda
sem quórum não inflam o total. Dúvidas e confirmações aguardando outra conta
têm contadores próprios.

Marcações e palavras trabalhadas vêm das diferenças persistidas em
`workspace_changes`, também distintas por identificador. São reconhecimento
de trabalho registrado; não equivalem a dados historicamente validados.

Os marcos exibidos são 1, 10, 50 e 100 linhas; a primeira meta principal é 50.
Não há prêmio por velocidade, leaderboard ou publicação de títulos. A
reconstrução 3D permanece uma fase futura, descrita em
`docs/comunidade-3d-e-recompensas.md`. A demonstração existente foi rotulada
como protótipo local e não constitui um registro público de recompensas.

## Recuperação e concorrência

O editor protege anotações, geometrias e descrição física em IndexedDB,
separadas por conta e página. Inclui o texto ainda no campo da correção rápida,
mesmo antes de confirmar a linha. A gravação local é agrupada com atraso de
350 ms; só mostra “protegido” após a transação completar. Não envia imagens
nem faz PUT a cada tecla.

Ao reabrir, compara a base do rascunho com a versão carregada. Se corresponder,
oferece restaurar, baixar JSON ou descartar a cópia local. Restaurar não grava
automaticamente no servidor. Se houver diferença, bloqueia a restauração
integral e permite baixar a cópia para conferência, preservando o servidor.

GET/PUT de anotações usam ETag/If-Match para recusar uma versão desatualizada
com HTTP 412. A verificação usa o bloqueio de página já existente no processo
FastAPI. Não é uma transação distribuída entre vários servidores. Metadados
físicos e anotações continuam sendo requisições separadas.

Apagar um rascunho exige confirmação de salvamento compatível, descarte
explícito ou equivalência com a versão confirmada. Renderizações temporárias
sem alterações não apagam uma cópia não enviada. Erros de quota/armazenamento
são informados e não impedem o salvamento manual no servidor.

Rascunhos são locais, não um backup externo: dependem do navegador/dispositivo,
podem ser removidos pela limpeza de dados e não garantem a última alteração
feita imediatamente antes de uma queda. Esta primeira versão cobre o editor,
a correção rápida e a descrição física; formulários próprios de paleografia e
de dados estruturados mantêm suas proteções existentes e ainda não usam esse
armazenamento de rascunhos.

## Ativação e custo

Aplicar manualmente `supabase/migrations/041_contribution_visits.sql` no SQL
Editor, conforme AGENTS.md. Não houve aplicação automática ao banco remoto.
A migração depende das tabelas de auditoria e validação de 025/038.

Sem 041, visitas e retomada continuam locais e a interface informa que a
sincronização entre dispositivos não está habilitada. Totais pessoais têm
fallback sobre os eventos já existentes. Com 041, a função
`personal_contribution_totals` agrega no Postgres para não transferir grandes
JSONs de auditoria ao backend. Os índices limitam a consulta à conta.

Agregados são solicitados ao abrir o painel ou atualizar manualmente. Salvar
uma linha apenas invalida o resumo; não dispara uma varredura do acervo a cada
tecla. A recuperação local não consome processamento do servidor.

## Critérios e evidência

- Testes de API: isolamento por conta; rejeição de usuário no corpo; validação
  de livro/página; crédito por versão atual; deduplicação; paginação; fallback
  sem migração; erro não apresentado como zero; save obsoleto não escreve.
- Teste de navegador `scripts/check-contributions.mjs`: painel de colaborador,
  retomada com item, texto não confirmado, recarregamento, falha e repetição do
  save, cabeçalho If-Match, exportação em conflito, isolamento entre contas e
  distinção das etapas. Usa contas/dados sintéticos e API interceptada.
- Verificações complementares: build TypeScript/Vite, testes do fluxo STV,
  semântica documental e paleografia.
- **Pendente de aceite em ambiente remoto:** aplicar 041; abrir duas contas
  em navegadores distintos; verificar retomada entre dispositivos, preservação
  de visita mais recente e execução da função SQL com dados reais. Esses itens
  não são considerados aprovados pelos testes com API simulada.
