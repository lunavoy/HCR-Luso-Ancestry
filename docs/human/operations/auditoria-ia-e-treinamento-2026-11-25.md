# Auditoria do aprendizado e da qualidade — 25/11/2026

Escopo: caminho ativo do editor FastAPI/React, persistência Supabase,
paleografia, validação de linhas e scripts locais de exportação/treino.
O eScriptorium vendorizado é uma aplicação separada e não foi tratado como
um treino integrado a este editor. Não foram executados fine-tuning, exportação
de imagens ou alterações no banco nesta auditoria.

## Diagnóstico com dados reais

Leitura administrativa realizada em 25/11/2026; valores mudam com o uso.

| Camada | Situação observada |
|---|---|
| Áreas | 216; 174 sem classificação; 0 com `is_verified`; 42 vinculadas a registros |
| Geometria regional | 4 polígonos diferentes do original; 47 com mais de quatro vértices; 0 com menos de três |
| Linhas | 8.754; 273 com flag de verificação; 212 com linha e transcrição humana atual verificadas |
| Revisão por contas | Nenhum evento de confirmação encontrado; 212 verificadas abaixo do quórum auditável atual |
| Palavras | 43.728; 0 verificadas; 1 de origem humana |
| Caracteres | 5 glifos, todos validados pelo próprio autor; 5 identificados |
| Reconhecimento | 200 pares IA/humano verificados; CER do corpus 42,07%, WER 89,44%, exatidão de linha 2,50% |
| Dataset elegível | 0 linhas retornadas por `v_training_lines` |
| Execuções registradas | Nenhuma em `training_runs` |
| Léxico | Consulta por status indisponível: coluna `transcription_suggestions.status` ausente no banco |

As 273 flags de linha não equivalem a 273 exemplos aptos ao treino. A view
exige também texto humano atual verificado e confirmações distintas para a
mesma versão. O conjunto elegível está vazio; não é correto preencher votos
retroativamente nem inventar um revisor para tornar dados legados elegíveis.
Revisar novamente as versões legadas é o caminho auditável.

As métricas de reconhecimento descrevem somente as linhas revisadas. Há viés
de seleção e não há teste independente nessa leitura. Não é possível declarar
que a IA acerta uma porcentagem equivalente em todo o acervo. Tampouco concluir
se o pesquisador acertou só porque mudou, confirmou ou manteve uma palavra.

## Caminho completo dos dados

1. A importação cria `images`, com localização dos bytes, dimensões e hash
quando disponível. Bytes podem estar no Storage, em fonte remota ou no navegador.
O cadastro da imagem não garante disponibilidade dos bytes para treino remoto.
2. `app/backend/app/api/pages.py` usa Kraken para segmentar/reconhecer e importa
PAGE XML. `face_captures → regions → lines → words` guarda geometria e ordem.
As unidades documentais ficam em `records`; `regions.record_id` é o vínculo
explícito. Pai físico e proximidade não são vínculo documental.
3. O editor salva pelo PUT de anotações. Linhas possuem versões em
`line_transcriptions`; `ai_text` preserva a hipótese original quando disponível.
`original_polygon`, `original_baseline`, históricos de revisão e
`workspace_changes` preservam partes do rastro de correção. O PUT não treina IA.
Há controle de versão ETag; o salvamento multitab depende da instância atual,
não de uma transação distribuída única sobre todo o documento.
4. Confirmações da mesma versão ficam em `line_validation_events`. Uma conta
repetida não substitui outra. O quórum atual é 1 para comum e 2 para ambígua.
O próprio autor pode participar. Alterar texto/geometria invalida revisões
anteriores segundo o fluxo de linhas; isso deve ser preservado.
5. Glifos usam `glyphs`, `glyph_annotations`, `paleographic_labels`,
`glyph_images` e `glyph_revision_history`. Guardam leitura, categoria, Unicode,
geometria, traços auxiliares, imagem original e transformações. Traços desenhados
não substituem os pixels da fonte. A validação exige recorte original e origem
compatível, mas hoje só autor/administrador pode editar/validar: não é revisão
entre pares. Uma validação incrementa revisão sem invalidar o recorte corrente;
a auditoria respeita `is_current`, sem exigir igualdade indevida dessas revisões.
6. Marcos de áreas em `page_region_checkpoints` são editoriais. Não significam
transcrição validada, acerto geométrico medido ou dataset já treinado.

## O que o Kraken realmente recebe

`src/recognition/htr/training/export_kraken.py` lê as linhas humanas verificadas
da reserva ativa pela view de treino. Faz download das imagens, recorta o
retângulo envolvente de cada linha com margem e grava PNG + `.gt.txt`.
O comando externo `ketos train` consome esses arquivos e atualiza um modelo de
**reconhecimento de linhas**. Não consulta o Supabase a cada época e não consome
automaticamente caracteres isolados, palavras, áreas ou recompensas.

A inferência do editor escolhe `KRAKEN_OCR_MODEL`, ou o `.mlmodel` mais recente
no cache quando a variável não está definida. Essa seleção por data é frágil
para produção: deve virar implantação explícita por versão/hash, com rollback.
Não foi alterada automaticamente nesta auditoria.

Treino de segmentação/áreas é outro problema. Requer exportação geométrica
compatível, classes, baselines e conjunto de teste. O Kraken aceita PAGE XML e
ALTO para esse fim, mas o exportador de linhas atual não é um treinador de áreas.
Referência: https://kraken.re/5.2/ketos.html (confirmar flags com a versão instalada,
pois o projeto declara Kraken >=7). Nenhum comando de treino foi disparado.

O exportador Kraken tenta separar por escriba/livro e depois página, mas com
poucos grupos cai em separação aleatória por linha. Não existe teste final
reservado nesse exportador. Linhas da mesma mão/página em treino e validação
podem inflar o resultado. Não publicar ganho de generalização com esse fallback.

O exportador acumulava arquivos antigos e o `--prune` comparava o diretório com
ele mesmo. Foi corrigido: manifestos usam somente os recortes escritos na execução;
resíduos incompatíveis exigem reconciliação explícita com `--prune`. A correção
não foi executada sobre nenhum dataset existente nesta auditoria.

## TrOCR é outro caminho

`export_supabase.py → prepare_dataset.py → train.py` prepara CSVs e treina
`VisionEncoderDecoderModel`/TrOCR, registrando `training_runs`. Não é fine-tuning
do Kraken. Esse preparo separa por página quando possível, mas cai por linha
com poucas páginas. Também não prova generalização entre livros ou escribas.
O script copia o modelo treinado para `CURRENT_MODEL`: o próximo passo de produção
é avaliação comparativa e aprovação explícita antes de promover versões.
A tela de treino foi esclarecida para evitar executar TrOCR pensando ser Kraken.

## Medições e lacunas

Implementado em Estatísticas: contagens por camada, flag vs texto humano,
consenso por versão e por conta, alterações geométricas, classificação e vínculos,
caracteres por classe/leitura, presença de recorte corrente, elegibilidade da view,
candidatos com referência de Storage, execuções e CER/WER de teste registrados.
Relatório JSON disponível no painel. Não inclui textos nem imagens documentais.

CER = distância de edição entre texto humano (referência) e hipótese original,
dividida pelos caracteres humanos. WER usa tokens de palavra. Reportamos taxas
ponderadas pelo corpus, além das médias por linha no JSON. NFC preserva acentos,
maiúsculas e pontuação. Inserções podem produzir erro acima de 100%. Foram
corrigidas a ordem referência/hipótese e a remoção de acentos do cálculo antigo;
sugestão de léxico e rascunho não são referência humana verificada.

Confiança média da IA não é acurácia. Contagem de confirmações não é precisão do
usuário. Mudança de polígono não é melhoria comprovada. Ainda não medidos:

- IoU, precisão/recall e matriz de confusão de áreas, por classe e modelo;
- erro de baseline, linhas omitidas/duplicadas e leitura fora de ordem;
- precisão/recall geométrica de palavras, leitura e pontuação;
- acerto do classificador de glifos por classe, ilegibilidade e escriba;
- correção humana contra referência adjudicada, concordância entre revisores,
  divergências resolvidas e taxa de reversão por usuário;
- custos/latência/GPU por modelo e execução (não há telemetria completa);
- integridade de todos os objetos no Storage e restauração real de backups.

Não apagamos dados para melhorar métricas. Baselines ausentes, geometrias
inválidas, fonte ilegível e vínculos sem evidência devem gerar pendências;
normalização e expansão de abreviaturas devem ser campos derivados, preservando
a transcrição diplomática e a pontuação da fonte.

## Antes da abertura pública

1. Criar revisão independente versionada para áreas, palavras e glifos, com
fila de tarefas, impedir autor de ser o único revisor, e adjudicação de conflitos.
Para linhas, decidir explicitamente o novo quórum e atualizar API/view juntos;
não mudar a regra de um lado só. Contas distintas por si só não impedem conluio.
2. Criar conjunto de referência adjudicado por especialistas, amostras cegas e
métricas por camada/usuário, com tamanho da amostra e incerteza. Mostrar resultado
insuficiente quando houver poucos casos. Não premiar só velocidade ou volume.
3. Revalidar dados legados sem eventos; reconciliar a estrutura do léxico via
migração manual, preservando sugestões existentes. Falha de leitura é mostrada
como indisponível, nunca como zero.
4. Congelar snapshots do dataset, registrar IDs/revisões/fontes, classes, hash,
versão de modelo e parâmetros. Separar treino/validação/teste por escriba/livro,
sem fallback silencioso por linha para alegações de generalização.
5. Integrar exportação de segmentação e glifos separadamente. Registrar execução
Kraken, medir contra o modelo anterior, aprovar promoção e suportar rollback.
6. Exercitar duas contas reais, perda de conexão, permissões e edição concorrente;
verificar Storage/backups e medir custos com volume semelhante ao público.

Conclusão operacional: coleta e revisão básica já funcionam. Não considero
comprovado um ciclo de aprendizado contínuo completo nem uma validação pública
entre pares em todas as camadas. O painel agora explicita esses limites.

## Carga das estatísticas

A leitura usa projeções de colunas, contagens exatas no banco para palavras,
paginação estável e consultas independentes com concorrência limitada. CER/WER
usa distância de edição otimizada. Cache de 60s evita recalcular a cada abertura.
A leitura real corrigida ficou em cerca de 13s na primeira consulta; falhas de
uma seção não derrubam as demais. Não é um snapshot transacional: edições durante
a coleta podem produzir pequenas diferenças entre contagens. Para crescer,
substituir varreduras por agregados SQL/snapshots versionados com atualização
incremental. Essa mudança de banco não foi aplicada automaticamente.
