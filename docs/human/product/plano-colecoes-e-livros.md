# Coleções e livros

Estado: **implementado** (2026-12-01) — migração `053_collection_naming.sql`.

## Regra

**Coleção = tipo + local.** Conjunto de livros de um tipo de registro
(Batismos, Casamentos, Óbitos), sempre ligado a uma freguesia/paróquia.
Sem datas no nome. Uma coleção por (tipo, freguesia); todos os livros daquela
freguesia e tipo entram nela, ordenados por data.

- Título: `Coleção de Batismos - Tinhela, Valpaços, Vila Real`
- Subtítulo: a paróquia como aparece no arquivo (ex.: `Paróquia de Tinhela`,
  ou `Paróquia de Nossa Senhora da Assunção` se o admin ajustar).

**Livro = período.** Conjunto de imagens de um ano ou intervalo, como no
Tombo/DigitArq. O título mostra só tipo e datas, sem repetir "registos de":

- `Batismos de 1903`, `Batismos de 1899–1910`

## Quem calcula os nomes

O **backend** (`app/backend/app/core/collection_naming.py`) calcula tudo a
partir dos metadados do livro: tipo (série arquivística), freguesia/concelho/
distrito (fundo → `places`), anos (datas da unidade). A importação não pede
coleção nem título: encontra a coleção do tipo + freguesia ou cria uma nova.

- Se faltarem metadados, a importação pede o que falta (freguesia, período,
  tipo) — nunca um nome livre.
- **Só administradores** alteram o nome ou o subtítulo de uma coleção. Um nome
  editado fica travado (`title_locked`) e não é recalculado; o admin pode
  voltar ao nome automático.

## Administração da coleção (somente admin)

- Renomear / ajustar subtítulo / restaurar nome automático.
- **Privar**: coleção privada some da lista, dos livros e das páginas para quem
  não é admin (`is_private`).
- **Excluir**: apaga a coleção e todos os livros, páginas e anotações dela
  (cascata) e as imagens guardadas no Storage. Bloqueada se houver recortes
  paleográficos ou reserva de treino ligados — esses precisam ser tratados antes.

## Telas

1. **Coleções** (`CollectionsPage`): filtro de **Tipo** (chips Batismos /
   Casamentos / Óbitos / Todos), **Local** (distrito → concelho → freguesia) e
   busca. Lista agrupada por tipo; cada coleção mostra título, subtítulo,
   período coberto pelos livros, nº de livros e páginas; admin vê o selo
   "Privada". Criar coleção (admin): só tipo + freguesia, com prévia do nome.
2. **Coleção** (`CollectionDetailPage`): título, subtítulo e local; livros
   ordenados por data com título curto ("Batismos de 1903") e referência
   arquivística; ações de admin (editar, privar, excluir). Cadastro manual de
   livro: só anos e referência — o título é calculado.
3. **Importação por URL** (`UrlImportPage`): sem escolha de coleção nem campo de
   título; mostra a prévia "Coleção" e "Livro" com os nomes calculados e um
   link para o **Tombo** (https://tombo.pt/) para orientar a escolha dos livros
   da freguesia.

## Testes

- `tests/test_collection_naming.py`: títulos de coleção e livro, período de um
  ano e intervalo, local incompleto, tipos em inglês/português.
- Importação: resolve/cria coleção por tipo + freguesia, reutiliza existente,
  respeita `title_locked`.
- Privacidade: não-admin não vê coleção privada em `/api/workspace` nem as
  páginas dos livros dela; admin vê.
- Exclusão: só admin; remove livros e arquivos do Storage.
