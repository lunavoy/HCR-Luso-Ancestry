-- ORG-02: o tipo documental é definido pela coleção e é único em cada livro.
create or replace function public.canonical_book_type(input_value text)
returns text language sql immutable as $$
  select case lower(trim(coalesce(input_value, '')))
    when 'batismo' then 'batismo' when 'baptism' then 'batismo'
    when 'casamento' then 'casamento' when 'marriage' then 'casamento'
    when 'obito' then 'obito' when 'óbito' then 'obito' when 'death' then 'obito'
    else null end;
$$;

update public.collections
set book_type = public.canonical_book_type(book_type)
where public.canonical_book_type(book_type) is not null
  and book_type is distinct from public.canonical_book_type(book_type);

alter table public.collections drop constraint if exists collections_book_type_check;
alter table public.collections add constraint collections_book_type_check
  check (book_type in ('batismo', 'casamento', 'obito'));

-- Não mascara conflito semântico real. A migration para antes de escrever e
-- exige corrigir explicitamente livros cuja categoria diverge da coleção.
do $$
begin
  if exists (
    select 1 from public.documents d
    join public.collections c on c.id = d.collection_id
    where nullif(trim(d.metadata->>'record_type'), '') is not null
      and public.canonical_book_type(d.metadata->>'record_type') is distinct from c.book_type
  ) then
    raise exception 'Há livros com tipo semanticamente diferente da coleção. Corrija essas associações antes de aplicar ORG-02.';
  end if;
end;
$$;

-- Normaliza aliases e preenche tipos ausentes usando a coleção como fonte.
update public.documents d
set metadata = jsonb_set(coalesce(d.metadata, '{}'::jsonb), '{record_type}',
                         to_jsonb(c.book_type), true)
from public.collections c
where c.id = d.collection_id
  and d.metadata->>'record_type' is distinct from c.book_type;

create or replace function public.enforce_document_collection_type()
returns trigger language plpgsql as $$
declare collection_type text;
begin
  select book_type into collection_type from public.collections where id = new.collection_id;
  if collection_type is null then
    raise exception 'A coleção do livro não existe ou não tem tipo documental válido.';
  end if;
  if new.metadata ? 'record_type'
     and public.canonical_book_type(new.metadata->>'record_type') is distinct from collection_type then
    raise exception 'O tipo documental do livro deve corresponder ao tipo da coleção.';
  end if;
  new.metadata := jsonb_set(coalesce(new.metadata, '{}'::jsonb), '{record_type}',
                            to_jsonb(collection_type), true);
  return new;
end;
$$;

drop trigger if exists documents_collection_type_invariant on public.documents;
create trigger documents_collection_type_invariant
  before insert or update of collection_id, metadata on public.documents
  for each row execute function public.enforce_document_collection_type();

create or replace function public.prevent_collection_type_change_with_books()
returns trigger language plpgsql as $$
begin
  if new.book_type is distinct from old.book_type
     and exists (select 1 from public.documents where collection_id = old.id) then
    raise exception 'Não é possível alterar o tipo de uma coleção que já contém livros.';
  end if;
  return new;
end;
$$;

drop trigger if exists collections_type_immutable_with_books on public.collections;
create trigger collections_type_immutable_with_books
  before update of book_type on public.collections
  for each row execute function public.prevent_collection_type_change_with_books();

