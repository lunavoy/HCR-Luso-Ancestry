-- Selos podem conter inscrições, inclusive na classificação legada SealZone.
begin;

update public.region_types
set has_text = true,
    transcribe = true
where code in ('seal', 'SealZone')
  and (has_text is distinct from true or transcribe is distinct from true);

commit;

select code, label_pt, has_text, transcribe
from public.region_types
where code in ('seal', 'SealZone')
order by code;
