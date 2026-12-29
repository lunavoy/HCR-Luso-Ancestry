# STV-04 — Contexto de palavras

## Objetivo e aceite

Associar um rótulo controlado diretamente a cada palavra, preservando a distinção entre contexto, classificação e unidade documental.

## Vocabulário

O campo `context_label` aceita: nome de batizado, pai, mãe, padrinho, madrinha, testemunha, local, profissão, data, membro do clero, relação e outro. O campo é opcional para não impedir transcrição de palavras sem classificação segura.

## Comportamento e dados

O painel de interpretação escolhe o rótulo na palavra. A API grava em `words.context_label`; uma restrição `CHECK` no banco limita os valores permitidos. `entity_type` continua separado e indica a natureza da entidade; `record_id` é a associação documental explícita. O rótulo contextual não substitui geometria ou associação documental.

## Acesso e migração

Qualquer usuário autenticado pode atribuir e corrigir rótulos. Requer a migration `038_stv_line_review.sql`. Testar cada opção, recarregar a página e confirmar a persistência; valor fora da lista deve ser rejeitado pelo schema/API.
