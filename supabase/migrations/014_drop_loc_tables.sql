-- Remove as tabelas LOC_* legadas: todo o conteúdo útil já foi migrado
-- para `places` (distritos/concelhos/freguesias continentais vieram do seed
-- CAOP2025; ilhas Açores/Madeira vieram de LOC_* via scripts/import-islands.mjs).
-- LOC_Locais estava vazia.

DROP TABLE IF EXISTS public."LOC_Locais";
DROP TABLE IF EXISTS public."LOC_Freguesias";
DROP TABLE IF EXISTS public."LOC_Concelhos";
DROP TABLE IF EXISTS public."LOC_Distritos";
