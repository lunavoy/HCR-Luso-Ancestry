create table public.help_articles (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) > 0),
  category text not null,
  body text not null,
  published boolean not null default false,
  updated_at timestamptz not null default now()
);
create table public.help_resources (
  article_id uuid references public.help_articles on delete cascade,
  position integer not null,
  kind text not null check (kind in ('source','image')),
  title text not null,
  url text not null check (url ~ '^https?://'),
  primary key (article_id, position)
);
alter table public.help_articles enable row level security;
alter table public.help_resources enable row level security;
revoke all on public.help_articles, public.help_resources from public, anon, authenticated;
grant select,insert,update,delete on public.help_articles, public.help_resources to service_role;

create function public.save_help_article(article jsonb) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  target uuid := (article->>'id')::uuid;
  visible boolean := (article->>'published')::boolean;
begin
  if visible and not exists (
    select from jsonb_array_elements(article->'resources') r where r->>'kind'='source'
  ) then raise exception 'Fonte obrigatória'; end if;
  if target is null then
    insert into public.help_articles(title,category,body,published)
    values(article->>'title',article->>'category',article->>'body',visible)
    returning id into target;
  else
    update public.help_articles set title=article->>'title', category=article->>'category',
      body=article->>'body', published=visible, updated_at=now()
    where id=target and updated_at=(article->>'updated_at')::timestamptz;
    if not found then raise sqlstate 'PT409' using message='Artigo alterado'; end if;
    delete from public.help_resources where article_id=target;
  end if;
  insert into public.help_resources(article_id,position,kind,title,url)
    select target,n,r->>'kind',r->>'title',r->>'url'
    from jsonb_array_elements(article->'resources') with ordinality as items(r,n);
  return target;
end $$;
revoke all on function public.save_help_article(jsonb) from public, anon, authenticated;
grant execute on function public.save_help_article(jsonb) to service_role;
select public.save_help_article($article${
  "title": "Qual é a diferença entre paróquia, igreja paroquial e igreja matriz?",
  "category": "Religião e igrejas",
  "published": false,
  "body": "Ao ler um registro, repare se o texto identifica a comunidade ou o edifício onde ocorreu a cerimônia.\n\n## Paróquia eclesiástica\nNo contexto católico, paróquia é uma comunidade de fiéis confiada a um pároco. Em geral, ela abrange um território. O adjetivo eclesiástica explicita o sentido religioso.\n\n## Igreja paroquial\nÉ o templo que serve de sede à paróquia. É ali que a comunidade costuma se reunir para as celebrações.\n\n## Igreja matriz\nMatriz é o nome dado à igreja principal de uma localidade. O mesmo edifício pode ser a matriz e a igreja paroquial.",
  "resources": [
    {
      "kind": "source",
      "title": "Santa Sé · Código de Direito Canônico, cânones 515, 518 e 535",
      "url": "https://press.vatican.va/archive/cod-iuris-canonici/eng/documents/cic_lib2-cann460-572_en.html"
    },
    {
      "kind": "source",
      "title": "Dicionário Priberam · Matriz",
      "url": "https://dicionario.priberam.org/matriz"
    },
    {
      "kind": "source",
      "title": "Fotografia de Inês Almendra · Wikimedia Commons · CC BY-SA 4.0",
      "url": "https://commons.wikimedia.org/wiki/File:Fachada_Principal_da_Igreja_Matriz.jpg"
    },
    {
      "kind": "image",
      "title": "Igreja Matriz de Barcelos · Inês Almendra, CC BY-SA 4.0",
      "url": "https://upload.wikimedia.org/wikipedia/commons/thumb/e/eb/Fachada_Principal_da_Igreja_Matriz.jpg/960px-Fachada_Principal_da_Igreja_Matriz.jpg"
    }
  ]
}$article$);
select public.save_help_article($article${
  "title": "Por que algumas freguesias se uniram em 2013?",
  "category": "História e território",
  "published": false,
  "body": "Em Portugal, a reforma administrativa de 2013 reuniu várias freguesias em novas unidades. A lei aplicou critérios definidos em 2012 e também previu ajustes de limites territoriais.\n\nPara pesquisar um antepassado, procure primeiro o nome que aparece no documento. Depois, consulte o anexo I da lei para identificar a freguesia resultante da reorganização naquela data.",
  "resources": [
    {
      "kind": "source",
      "title": "Diário da República · Lei n.º 11-A/2013, artigos 1.º a 3.º e anexo I",
      "url": "https://files.diariodarepublica.pt/1s/2013/01/01901/0000200147.pdf"
    }
  ]
}$article$);
notify pgrst, 'reload schema';
