# IMP-01A — Validação multi-provedor de URLs e metadados (anexo de IMP-01)

> Numeração unificada em 02/12/2026: era «IMP-05» no repositório; o escopo v1.0 usa IMP-05 para os limites de importação. Fica como anexo da importação por URL (IMP-01).

**Revisão:** 19/11/2026  
**Estado:** resolução e prévia multi-provedor implementadas para DIGITARQ e Archeevo/AUC. A confirmação DIGITARQ usa a migração 030 e Archeevo usa a migração 032. Aplicação das migrações e validação ponta a ponta em produção precisam ser confirmadas no projeto Supabase.

## Objetivo

Permitir novas fontes documentais sem tratar qualquer URL pública como confiável
ou compatível. Cada provedor precisa de validação explícita da URL, do esquema
de metadados, da identidade do livro, da hierarquia de proveniência e dos
endereços de imagem antes de entrar no catálogo.

## Fontes atuais

| Fonte | URL documental | Identidade | Imagens |
|---|---|---|---|
| DIGITARQ | `digitarq.arquivos.pt` — rotas documentais e `fileViewer` conhecidas | ID hexadecimal de documento + código arquivístico | IDs de ficheiro DIGITARQ e endpoints de disseminação/miniatura |
| Archeevo/AUC | `pesquisa.auc.uc.pt/viewer/descriptions/<id>` | ID numérico de descrição + `CompleteUnitId` | IDs numéricos de ficheiro e objetos `vault://DISSEMINATION`/`vault://THUMB` convertidos para o endpoint público de armazenamento |

A aplicação não aceita links arbitrários nem permite que o backend aceda a
hosts fornecidos pelo utilizador. Uma URL de página de um novo portal só deve
ser habilitada após análise de seus endpoints públicos.

O endpoint Archeevo testado limita CORS à origem `http://192.168.8.15:80`.
Noutra origem, a imagem pode abrir como conteúdo remoto, mas cache por `fetch`
ou leitura de canvas pode falhar. A inclusão de qualquer provedor também exige
verificar CORS para as origens de produção e desenvolvimento.

## Mapeamento e equivalência de metadados

Os campos comuns para associar um livro são título, código de referência,
detentor, período, nível de descrição, hierarquia, indicação de imagens e tipo
documental. Eles existem nas duas descrições, mas os nomes e os valores dos
códigos diferem. Por exemplo, `PT/AUC/PAR/MIR01/002/0064` corresponde ao livro
de batismos de Mira em 1911; códigos de série não são globais, portanto a
classificação vem do título/curadoria da série, não só do número.

Archeevo também expõe metadados opcionais, como produtor, dimensões, idioma,
localização física, aquisição, âmbito e restrições. O resolvedor preserva a
resposta de descrição em `documents.metadata.provider_metadata`; campos
opcionais não se tornam obrigatórios só por estarem presentes numa fonte.
Os requisitos IMP-03 de título, localização, período e tipo do livro continuam
a ser a barreira uniforme de associação.

## Proteção de identidade e banco

- A identidade documental é `(provider, external_id)`; IDs de fontes diferentes
  não se substituem nem colidem.
- Os códigos arquivísticos de repositório observados (`ADVRL`, `AUC`) são
  distintos. Fundos e séries mantêm as unicidades contextualizadas por arquivo
  e fundo existentes.
- A consulta somente leitura ao banco do projeto encontrou 6 livros: 5
  DIGITARQ, 1 legado sem `provider` e nenhum Archeevo. Não há colisão atual a
  reparar. A migração 032 cria o índice documental multi-provedor usado na
  confirmação Archeevo.
- Fundos e séries ainda guardam um único `external_id` e `source_url`. Se um
  terceiro portal espelhar o mesmo repositório/código, criar associação
  multi-fonte por entidade antes de ativar esse caso; não sobrescrever a
  proveniência de outro portal.
- `images.external_page_id` pode repetir entre portais; consultas de páginas
  precisam continuar delimitadas pelo documento/provedor.

## Critérios para habilitar outro portal

Antes de criar um adaptador:

1. Definir host, esquema HTTPS, rotas e identificador de descrição permitidos.
2. Consultar publicamente uma amostra de livro e comparar metadados obrigatórios
   e opcionais com IMP-03.
3. Confirmar hierarquia pai/fundo/série/livro e estabilidade dos IDs.
4. Descobrir listagem, ordenação, MIME, thumbnail e URL de disseminação das
   imagens; testar a resposta sem guardar os bytes no servidor.
5. Verificar condições de acesso e uso antes de permitir processamento ou
   treinamento.
6. Conferir unicidade e colisões no banco, criar migração aditiva quando
   necessário e adicionar testes de resolução/identidade.
7. Documentar limitações do fornecedor e validar o fluxo no navegador.

## Aplicação pendente

As rotas de resolução e prévia Archeevo estão implementadas. A migração
`supabase/migrations/032_multi_provider_import.sql` deve ser aplicada no SQL
Editor do Supabase antes da primeira confirmação; o projeto não tem CLI/psql
configurado para aplicar migrações automaticamente. Até essa aplicação, o
backend devolve 503 na confirmação Archeevo, preservando o banco.

