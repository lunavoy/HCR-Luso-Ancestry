# IMP-05 — Limites e regras gerais de importação

> Numeração unificada com o escopo v1.0 em 02/12/2026: este entregável era «IMP-06» no repositório.

**Estado:** quota implementada; migração 039 confirmada no banco. Validação funcional e deploy pendentes.
**Escopo:** importações de livros para o catálogo comunitário.

## Objetivo

Controlar a quantidade de livros que cada usuário comum pode importar sem
fragmentar o acervo. Os livros importados ficam disponíveis globalmente para a
comunidade, que pode consultar, corrigir polígonos, transcrever linhas e validar
o conteúdo.

## Decisões funcionais

### 1. Visibilidade e colaboração

As importações são globais. Quando uma pessoa importa um livro, ele passa a
integrar o catálogo compartilhado e fica visível aos demais usuários. A
comunidade pode abrir o livro e contribuir com sua revisão, correção de
polígonos, transcrição de linhas e validação.

### 2. Limite por usuário

Cada usuário comum pode manter até um livro importado ainda sem atingir o
progresso mínimo de verificação. Depois que pelo menos 60% das linhas desse
livro estiverem verificadas, o usuário pode importar outro.

O livro liberado continua pertencendo ao catálogo compartilhado. A liberação
autoriza uma nova importação e não remove nem arquiva o livro anterior.

### 3. Unidade e exceção administrativa

O limite é contado por quantidade de livros associados à conta que realizou a
importação. Não há janela diária ou mensal.

Administradores podem importar livros sem limite. A exceção depende do papel
administrativo da conta, não do nível comunitário Videira, Cacho ou Vinho.

### 4. Continuidade das importações

Ao atingir o mínimo de 60% de linhas verificadas no livro importado, o usuário
pode importar o próximo. A política incentiva novas importações conforme o
trabalho de transcrição e validação avança.

## Regra de cálculo dos 60%

```
linhas verificadas no livro ÷ total de linhas do livro ≥ 0,60
```

O cálculo considera todas as páginas do livro. Linhas sem verificação não entram
no numerador. A liberação ocorre quando o livro possui linhas e o limiar é
atingido. Um livro sem linhas identificadas ainda não libera outra importação.

## Critérios de aceite

- Usuários comuns enxergam o mesmo catálogo global de livros.
- Um usuário comum sem livro importado pode importar um.
- Antes de alcançar 60% de linhas verificadas no livro associado à conta, uma
  nova importação é bloqueada.
- Ao atingir 60%, a próxima importação é permitida.
- A regra não depende de dias corridos, calendário ou intervalo entre ações.
- Administradores podem importar sem limite.
- Usuários podem continuar importando livros à medida que cada livro associado
  atinge o limiar de verificação.
- A restrição é aplicada pelo backend e persiste corretamente no banco, além da
  indicação correspondente na interface.

## Implementação

A migração `039_import_quota.sql` cria `document_import_owners`, a RPC
`import_quota_status` e atualiza as RPCs de confirmação para serializar a quota
por usuário, registrar o importador e rejeitar uma nova importação enquanto
houver livro associado abaixo de 60%. Administradores recebem a exceção pelo
papel administrativo validado no backend.

O backend expõe `GET /api/imports/quota`, inclui o estado na prévia e transmite
o UUID autenticado e o papel administrativo às RPCs de confirmação. A tela
`/import-url` mostra o progresso e desabilita a confirmação quando o limite não
foi atingido.

O cálculo conta linhas verificadas por `lines.is_verified` nas páginas do livro.
Livros sem linhas permanecem ativos e não liberam a próxima importação. Livros
anteriores à tabela de autoria não são atribuídos retroativamente.

## Validação pendente

Confirmar com contas reais de usuário comum e administrador, uma importação
simultânea, progresso abaixo/acima de 60% e os dois provedores. O build atual do
frontend é bloqueado por um erro TypeScript preexistente em
`CollectionDetailPage.tsx` (import de `RecordType` não usado).
