# ORG-01 — Hierarquia territorial

## Objetivo e escopo

A navegação administrativa segue **Distrito ou Região Autónoma → Concelho → Freguesia**. A tela permite consultar a estrutura atual e, quando há relações com vigência registrada, reconstruir essa hierarquia para um ano escolhido. Aldeias e lugares podem ter um vínculo administrativo com uma freguesia. A organização territorial não inclui limites ou parcelas de terreno; isso pertence ao trabalho futuro de mapa.

## Identidade, situação e relações

- `places` guarda a identidade do topónimo/unidade, seu tipo, código de referência, aliases e datas próprias de existência. `administrative_status` distingue `active`, `extinct`, `historical` e `unknown`.
- `parent_id` é mantido para compatibilidade com os cadastros e consultas atuais. Para unidades históricas, é uma referência cadastral/CAOP e **não comprova** pertença administrativa num período passado.
- `place_relationships` guarda relações com vigência independente: `administrative_parent`, `ecclesiastical_parish` e `administrative_successor`. `valid_from_year` e `valid_to_year` são inclusivos; `NULL` significa limite desconhecido ou não apurado, nunca continuidade presumida.
- Paróquia eclesiástica é uma entidade distinta da freguesia. A mesma paróquia pode relacionar-se com mais de uma freguesia, inclusive extintas, em períodos próprios.
- Aldeias e lugares podem relacionar-se a uma freguesia. A interface de organização permite localizar essas unidades pela pesquisa e registar o período, fonte e notas do vínculo.
- Sobreposição de vínculos administrativos/paróquias para a mesma unidade é rejeitada quando os períodos têm datas conhecidas. Os dados sem datas não são usados para afirmar que um vínculo é contínuo nem para resolver conflitos históricos.

## Referências conhecidas

O cadastro consultado continha 3.590 unidades: 18 distritos atuais, 308 concelhos atuais, 3.259 freguesias atuais, duas freguesias históricas, uma aldeia e duas regiões autónomas. A árvore atual dos concelhos e freguesias já existia via `parent_id`; relações administrativas históricas praticamente não estavam modeladas.

O caso de Tinhela mantém unidades distintas para a freguesia histórica **Tinhela**, para **Alvarelhos** e para a freguesia atual **Tinhela e Alvarelhos**. A migração regista a sucessão associada à reorganização de 2013 (Lei n.º 11-A/2013) e completa a extinção de Alvarelhos em 2013. Não altera o homónimo Alvarelhos do concelho da Trofa.

### Correção histórica: Valpaços e Tinhela

A página de Leonel Salvado, no Clube de História de Valpaços, informa que o concelho de Valpaços foi criado em **6 de novembro de 1836**, inicialmente com a freguesia de Santa Maria de Valpaços e as localidades anexas Lagoas, Valverde e Vale de Casas. Em 1837, recebeu freguesias de Chaves, Carrazedo de Montenegro e Monforte. Em 1758, as freguesias que hoje compõem o concelho estavam distribuídas por Chaves, Monforte do Rio Livre e Água Revés. Tinhela é indicada entre as freguesias transferidas de Monforte do Rio Livre para Valpaços pelo decreto de **31 de dezembro de 1853**. O texto situa a área no contexto do distrito de Vila Real; não sustenta o vínculo anterior a Bragança sugerido inicialmente.

A migration `033` gravou incorretamente duas fotografias de 1850 (Tinhela → Valpaços e Valpaços → Bragança). A migration corretiva `034_correct_valpacos_history.sql` remove apenas esses dois vínculos e registra Tinhela → Monforte do Rio Livre e Valpaços → Vila Real em 1850. Também guarda Monforte do Rio Livre como concelho histórico extinto em 31-12-1853 e uma fotografia de Tinhela → Valpaços em 1854, primeiro ano civil completo depois do decreto. O modelo atual seleciona anos inteiros; a data precisa do ato fica documentada na fonte/notas, sem ser convertida em 01-01-1854.

Fonte: [Leonel Salvado, “As freguesias do actual concelho de Valpaços nos meados do século XVIII”](https://clubehistoriaesvalp.blogspot.com/2012/05/as-freguesias-do-actual-concelho-de.html), secção 1.1. As fotografias são registos de referência, não prova de limites contínuos em todos os anos vizinhos. A navegação histórica só mostra vínculos documentados para o ano selecionado; faltas de dados não equivalem a ausência de uma unidade nem a prova de outra pertença.

## Nomes e identidade da unidade

`Monforte do Rio Livre` é o nome do antigo **concelho** na fonte histórica sobre Valpaços. `Santo António de Monforte` é outra entidade: a freguesia de Chaves, código CAOP `170330`. O Decreto-Lei n.º 43 447, de 29-12-1960, criou essa freguesia com sede na povoação de Curral das Vacas; a DGAL continua a listá-la entre as freguesias de Chaves. Portanto, o nome da freguesia não é alias nem nome oficial alternativo do antigo concelho, e não se deve marcar a freguesia atual como extinta.

No inventário DGLAB/Tombo, `Santo António` aparece como **orago** (padroeiro/título paroquial), e a nota “Alteração proposta pelo ADVRL em Junho 2005” acompanha informações de integração com Curral de Vacas. As entradas de Santo António de Monforte e Curral de Vacas descrevem essa relação em sentidos incompatíveis; até validar a sucessão com uma fonte administrativa/arquivística conclusiva, manter a nota como proveniência e não criar um vínculo ou data de extinção por inferência.

A migration `035_place_name_variants.sql` cria nomes documentados para qualquer unidade, tipados como nome oficial, histórico, alternativo, forma de arquivo ou orago, com datas e fonte. O nome principal continua em `places.name`; aliases existentes continuam compatíveis. A migration semeia a designação oficial de Santo António de Monforte a partir do decreto de 1960 e o orago a partir do inventário.

## Aplicação e operação

A migration `supabase/migrations/033_organization_hierarchy.sql` adiciona a situação legal, a tabela de relações e validações de níveis/períodos. A migration `034_correct_valpacos_history.sql` corrige as duas fotografias de 1850 sem reescrever a migration já aplicada. A migration `035_place_name_variants.sql` acrescenta formas de nomes com tipo, datas e fonte. O agente que editar esta funcionalidade aplica automaticamente as migrations necessárias e confirma o estado via API, conforme `AGENTS.md`. Enquanto a 035 não estiver aplicada, a tela sinaliza que a gestão estruturada de nomes está pendente.

A rota `/organization` é administrativa. Relações devem ser registradas com fonte e período quando conhecidos; use notas para explicar fotografias pontuais, incertezas e limites por apurar. Quando novas fontes históricas forem levantadas, atualizar somente os períodos que elas sustentam.

## Expansão futura

Por enquanto, a origem da hierarquia atual é o cadastro CAOP e as unidades históricas são curadas no sistema. A integração de novos catálogos, regiões ou sites exigirá validação própria dos URLs, metadados, identificadores, equivalência dos campos e referências de proveniência. Alterações de terrenos atuais e históricos ficam fora deste ORG-01 e devem ser desenhadas no entregável de mapa.
