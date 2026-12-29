begin;

alter table public.places add column if not exists parish_details jsonb;
create unique index if not exists places_parish_code_uidx
  on public.places (lower(parish_details->>'code')) where kind = 'paroquia';

-- Atualiza a paróquia existente, preservando o ID e as marcações documentais.
update public.places as parish
set name = 'Igreja Nossa Senhora da Assunção',
    aliases = array(select distinct unnest(parish.aliases || array['Nossa Senhora de Assunção', 'Nossa Senhora da Assunção'])),
    parent_id = civil.id,
    parish_details = jsonb_build_object(
      'code', 'GCATHOLIC-108348', 'category', 'Igreja paroquial',
      'jurisdiction', 'Diocese de Vila Real', 'deanery', 'Terra Quente', 'rite', 'Romano (latino)',
      'address', 'Tinhela, Vila Real, Portugal', 'latitude', 41.7255625, 'longitude', -7.3068125,
      'plus_code', '8CHJPMGV+67', 'source_url', 'https://gcatholic.org/churches/europe-south/108348')
from public.places as civil
where parish.kind = 'paroquia' and parish.freguesia_code = '171235'
  and parish.name = 'Nossa Senhora de Assunção' and parish.parish_details is null
  and civil.kind = 'freguesia' and civil.name = 'Tinhela' and civil.freguesia_code = '171235';

commit;
