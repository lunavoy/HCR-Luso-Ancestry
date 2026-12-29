# Auditoria da primeira forma normal

Escopo do esquema `public` do Luso Ancestry. A coleta usa `pg_class`, `pg_attribute`, chaves primárias e contagens exatas por coluna. Os esquemas geridos pelo Supabase, como `auth` e `storage`, ficam fora das mudanças. As contagens representam o momento da migração 100 e podem variar com o uso.

| Indicador | Antes da 096 | Após a 100 |
|---|---:|---:|
| Tabelas físicas | 104 | 117 |
| Colunas | 992 | 995 |
| Tabelas sem chave primária | 1 | 0 |
| Tabelas vazias | 26 | 31 |
| Colunas integralmente nulas em tabelas com linhas | 92 | 78 |
| Colunas SQL de tipo array em tabelas físicas | 10 | 0 |

## Decisões e evidência

- `personal_links` recebeu uma chave própria. A unicidade dos vínculos continua protegida pela combinação anterior.
- `name_standards` reúne os dois catálogos de prenomes e sobrenomes e os padrões de títulos e conectores. `given_name_standards` e `surname_standards` passaram a ser visões. `person_name_variants` aponta para o padrão por tipo e chave. A mudança de uma variante não renomeia todas as demais.
- `record_persons.name` conserva a leitura original. `documentary_name_parts` registra palavras por menção e posição, juntando continuações de linha. `documentary_names` resolve o padrão quando há correspondência inequívoca. Das 280 partes, 156 tinham padrão resolvido e 124 ficaram sem classificação automática. Os quatro termos Luisa, Luísa, Luiza e Luíza compartilham o padrão Luísa. Nenhuma menção do grupo estava presente na coleta. O teste 100 usou uma testemunha temporária e foi revertido.
- `record_role_fields` mapeia 34 campos repetidos de batismos e casamentos. Os nomes estão em `record_persons`, os atributos em `record_role_details`. A comparação antes da remoção abrangeu cada valor preenchido. Oito menções históricas sem pessoa identificada geraram dez participações, contando os pais no nascimento e no batismo. O campo vazio `additional_people` saiu do formulário e da tabela.
- A fonte principal de cada ocorrência é marcada por `event_sources.sync_kind`. Fontes complementares não substituem automaticamente sua leitura. O perfil só cria fatos vitais sem ocorrência principal correspondente. Dados divergentes entre fontes exigem revisão humana.
- `event_chronology` oferece as datas ISO com a precisão informada. Um ano de 1905 corresponde ao intervalo de 1905-01-01 inclusive até 1906-01-01 exclusive. Antes de 1905 exclui o ano inteiro e depois de 1905 começa em 1906. Uma aproximação não recebe tolerância arbitrária. Horas históricas são locais e não recebem fuso presumido.
- As listas de pessoas, perfis, consentimentos familiares, aliases, heráldica, etiquetas e tipos de tarefa passaram a relações filhas. Visões de leitura recompõem listas para a interface. A ordem é preservada quando relevante. As fontes vitais referenciam a menção exata e são removidas na troca de identidade.
- As contagens de nulos não incluem strings vazias ou objetos vazios. Campos sem preenchimento não provam obsolescência. Por exemplo, `words.entity_type` e `words.context_label` ainda são usados pela edição, e `events.date_end` é necessário para intervalos.
- Os documentos JSONB aparecem na última coluna. Geometrias, imagens de estado, parâmetros de execução e leituras editoriais são mantidos como valores estruturados. O inventário não certifica atomicidade de cada chave interna nem verifica a verdade histórica de cada valor. Listas internas de evidência, como `workspace_changes.changes` e `record_content.sections`, permanecem no formato de origem. Novos itens pesquisáveis independentemente devem ganhar relações próprias.

## Referências

A [ISO 8601-1](https://www.iso.org/standard/70907.html) orienta a representação de datas para intercâmbio. A [especificação EDTF](https://www.loc.gov/standards/datetime/) descreve precisão reduzida e qualificadores de datas históricas. Os qualificadores internos do projeto não implementam um exportador EDTF completo. A [ISO/IEC 9075-2](https://www.iso.org/standard/76584.html) trata da linguagem SQL. O critério para separar grupos repetidos segue a [introdução à normalização relacional](https://learn.microsoft.com/en-us/office/troubleshoot/access/database-normalization-description).

## Inventário físico

O traço indica ausência de valores na categoria ou tabela ainda sem linhas. A coluna de nulos considera apenas tabelas com ao menos uma linha. As colunas de contagem são anteriores e posteriores às migrações 096 a 100.

| Tabela | Linhas antes | Linhas depois | Colunas | Integralmente nulas | JSONB |
|---|---:|---:|---:|---|---|
| `account_tutorial_completions` | 4 | 4 | 2 | — | — |
| `admin_line_reviews` | 0 | 0 | 8 | — | — |
| `ai_jobs` | 112 | 112 | 17 | — | `params`, `result` |
| `ai_workers` | 8 | 8 | 3 | — | — |
| `archival_funds` | 4 | 4 | 12 | `parent_id` | `metadata` |
| `archival_series` | 12 | 12 | 13 | `date_final`, `date_initial` | `metadata` |
| `archives` | 2 | 2 | 10 | `notes` | — |
| `baptism_details` | 9 | 9 | 3 | — | — |
| `baptism_record_content` | 9 | 9 | 12 | `additional_information` | `birth_date_detail` |
| `calibration_attempts` | 0 | 0 | 16 | — | `error_kinds`, `ops` |
| `collections` | 4 | 4 | 19 | `concelho_code`, `distrito_code`, `end_date`, `freguesia_code`, `repository_name`, `start_date` | — |
| `community_categories` | 13 | 13 | 3 | — | — |
| `community_discussions` | 0 | 0 | 18 | — | — |
| `community_follows` | 0 | 0 | 3 | — | — |
| `community_moderation_events` | 0 | 0 | 9 | — | — |
| `community_notifications` | 0 | 0 | 6 | — | — |
| `community_replies` | 0 | 0 | 10 | — | — |
| `community_reports` | 0 | 0 | 8 | — | — |
| `community_solution_events` | 0 | 0 | 5 | — | — |
| `condition_types` | 6 | 6 | 3 | — | — |
| `contribution_visits` | 78 | 78 | 8 | — | — |
| `death_details` | 0 | 0 | 5 | — | — |
| `death_record_content` | 0 | 0 | 16 | — | `birth_date_detail`, `burial_date_detail` |
| `discussion_tags` | — | 0 | 3 | — | — |
| `document_import_owners` | 46 | 46 | 3 | — | — |
| `document_scribes` | 0 | 0 | 4 | — | — |
| `documentary_name_parts` | — | 280 | 3 | — | — |
| `documents` | 47 | 47 | 14 | `numbering_scheme`, `scribe_id` | `metadata` |
| `event_participants` | 102 | 112 | 8 | — | — |
| `event_roles` | 21 | 21 | 2 | — | — |
| `event_sources` | 22 | 22 | 3 | — | — |
| `event_type_roles` | 29 | 29 | 3 | — | — |
| `event_types` | 4 | 4 | 2 | — | — |
| `events` | 23 | 23 | 17 | `date_end`, `day_part`, `end_precision`, `period_description`, `time_end` | — |
| `face_captures` | 556 | 556 | 9 | `area_polygon` | `area_polygon` |
| `faces` | 556 | 556 | 15 | `notes`, `reference_label`, `reference_source`, `written_number_region_id`, `written_number_text` | — |
| `family_consents` | — | 0 | 3 | — | — |
| `family_people` | 4 | 4 | 12 | — | — |
| `genealogy_parent_sets` | 0 | 0 | 5 | — | — |
| `glyph_annotations` | 5 | 5 | 5 | — | `points`, `strokes` |
| `glyph_images` | 35 | 35 | 12 | — | `pixel_bounds` |
| `glyph_revision_history` | 21 | 21 | 7 | — | `snapshot` |
| `glyphs` | 5 | 5 | 17 | `deleted_at` | `source_snapshot` |
| `heraldry_predecessors` | — | 4 | 3 | — | — |
| `historical_evidence` | 0 | 0 | 23 | — | `geometry` |
| `historical_evidence_decisions` | 0 | 0 | 5 | — | — |
| `image_workflow_history` | 0 | 0 | 6 | — | — |
| `images` | 556 | 556 | 21 | `workflow_updated_at`, `workflow_updated_by` | — |
| `irregularity_types` | 5 | 5 | 3 | — | — |
| `leaf_kinds` | 7 | 7 | 3 | — | — |
| `leaves` | 556 | 556 | 9 | `inserted_after_leaf_id`, `notes` | — |
| `lexicon_terms` | 3139 | 3139 | 8 | `notes`, `source_id` | — |
| `line_revision_history` | 66 | 66 | 9 | — | `baseline`, `polygon`, `transcription_snapshot` |
| `line_transcriptions` | 6526 | 6526 | 14 | — | — |
| `line_types` | 5 | 5 | 4 | — | — |
| `line_validation_events` | 492 | 492 | 9 | — | — |
| `lines` | 6249 | 6249 | 18 | — | `baseline`, `original_baseline`, `original_polygon`, `polygon` |
| `marriage_details` | 1 | 1 | 4 | `dispensations`, `regime` | — |
| `marriage_record_content` | 1 | 1 | 7 | `additional_information`, `dispensations`, `regime` | — |
| `mention_classes` | 5 | 5 | 2 | — | — |
| `mention_roles` | 19 | 19 | 6 | — | — |
| `missions` | 1 | 1 | 14 | — | `counts` |
| `name_standards` | — | 55 | 3 | — | — |
| `occupations` | 9 | 9 | 4 | — | — |
| `page_examination_history` | 9 | 9 | 8 | — | `snapshot` |
| `page_examination_marks` | 3 | 3 | 14 | `created_by`, `deleted_at`, `updated_by` | `polygon` |
| `page_examinations` | 4 | 4 | 21 | `validated_at`, `validated_by` | `faces` |
| `page_region_checkpoints` | 0 | 0 | 6 | — | `annotation_signature`, `event_facts` |
| `paleographic_labels` | 5 | 5 | 9 | — | `unicode` |
| `parish_patronage_criteria` | 0 | 0 | 4 | — | `criteria` |
| `parish_patronages` | 0 | 0 | 6 | — | `contributions`, `criteria` |
| `person_alternative_names` | — | 0 | 3 | — | — |
| `person_name_fragment_archive` | 10 | 10 | 3 | — | `snapshot` |
| `person_name_parts` | 49 | 49 | 5 | — | — |
| `person_name_variants` | 75 | 76 | 4 | — | — |
| `person_profile_events` | — | 0 | 6 | — | `date_detail` |
| `person_relationships` | 0 | 0 | 12 | — | — |
| `person_vital_sources` | — | 2 | 1 | — | — |
| `personal_links` | 1 | 1 | 7 | `relative_code`, `subject_id` | — |
| `persons` | 87 | 87 | 18 | `birth_place`, `birth_place_id`, `death_place`, `married_name`, `notes` | `birth_date_detail`, `death_date_detail` |
| `place_aliases` | — | 8 | 3 | — | — |
| `place_boundaries` | 0 | 0 | 8 | — | `geojson` |
| `place_heraldry` | 10 | 10 | 21 | — | — |
| `place_name_variants` | 4 | 4 | 10 | `valid_to` | — |
| `place_references` | 10 | 10 | 11 | — | — |
| `place_relationships` | 5337 | 5337 | 10 | — | — |
| `places` | 5360 | 5360 | 25 | `altitude_max_m`, `altitude_min_m`, `area_km2`, `latitude`, `longitude`, `perimeter_km`, `population`, `valid_from_precision`, `valid_to_precision` | `cemetery_details`, `geojson`, `parish_details` |
| `record_content` | 14 | 14 | 15 | — | `event_date_detail`, `sections` |
| `record_field_mentions` | 409 | 409 | 18 | — | — |
| `record_persons` | 87 | 95 | 9 | — | — |
| `record_role_details` | — | 6 | 7 | `birth_text` | — |
| `record_role_fields` | — | 34 | 5 | — | — |
| `record_types` | 9 | 9 | 3 | — | — |
| `records` | 278 | 278 | 12 | `notes`, `record_label` | — |
| `region_continuations` | 3 | 3 | 4 | — | — |
| `region_review_history` | 12 | 12 | 6 | — | `payload` |
| `region_review_steps` | 7 | 7 | 8 | — | `snapshot` |
| `region_types` | 37 | 37 | 8 | — | — |
| `regions` | 625 | 625 | 21 | `parent_id`, `verified_by` | `original_polygon`, `polygon` |
| `relationship_assertions` | 0 | 0 | 12 | — | — |
| `researcher_featured_achievements` | — | 1 | 3 | — | — |
| `researcher_follows` | 0 | 0 | 3 | — | — |
| `researcher_interests` | — | 0 | 3 | — | — |
| `researcher_milestone_rules` | 60 | 60 | 10 | — | — |
| `scribe_aliases` | — | 2 | 3 | — | — |
| `scribes` | 2 | 2 | 8 | `active_from`, `active_to`, `notes` | — |
| `training_book_reservations` | 2 | 2 | 7 | — | — |
| `training_interest` | 4 | 4 | 5 | — | — |
| `training_runs` | 0 | 0 | 16 | — | `parameters`, `test_metrics` |
| `transcription_suggestions` | 36 | 36 | 7 | `suggested_text` | `tokens` |
| `word_conditions` | 0 | 0 | 2 | — | — |
| `word_irregularities` | 0 | 0 | 3 | — | — |
| `words` | 37319 | 37319 | 19 | `char_end`, `char_start`, `context_label`, `entity_type`, `expansion`, `legibility`, `normalized_text`, `verified_at`, `verified_by` | `polygon` |
| `worker_job_kinds` | — | 22 | 3 | — | — |
| `workspace_changes` | 1735 | 1735 | 5 | — | `changes` |
| `workspace_invites` | 4 | 4 | 9 | `revoked_at` | — |
| `workspace_profiles` | 4 | 4 | 15 | `researcher_primary_specialty` | — |
