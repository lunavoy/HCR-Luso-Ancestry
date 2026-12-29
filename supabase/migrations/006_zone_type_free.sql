-- Tipos de zona passam a ser texto livre (o usuário define classificações
-- próprias, ex.: paragraph, heading, caption, page-number). O vocabulário
-- zone_types continua existindo como sugestão, mas deixa de ser obrigatório.
-- O gatilho lines_require_text_zone tolera tipos fora do vocabulário
-- (has_text null = indefinido, permitido).

alter table public.zones
  drop constraint if exists zones_zone_type_fkey;
