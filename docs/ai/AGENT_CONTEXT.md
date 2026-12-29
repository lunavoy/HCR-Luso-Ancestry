# Contexto operacional para agentes

Ler esta pasta antes de alterar o projeto. A fonte estruturada principal
e `context.json`.

## Regras obrigatorias

- Interface em portugues: usar "area", nunca "regiao".
- `record` representa o registro paroquial inteiro.
- `main_text` e uma sub-area exigida e contem nome, data e local.
- Numero, titulo, assinatura, selo e notas sao sub-areas.
- Associacao documental deve usar `record_id`; proximidade ou contenção nao
  implicam pertencimento.
- Separar deteccao, classificacao, associacao e validacao.
- Backend e Uvicorn devem ser iniciados pelos scripts do projeto.
- Usar `.venv\\Scripts\\python.exe` no Windows.
- Migracoes Supabase devem ser aplicadas pelo fluxo configurado no projeto,
  nao por orientacao manual ao usuario.

## Documentos canonicos

- Semantica documental: `../human/algorithms/segmentacao-semantica.md`
- Fluxo e niveis de contribuicao: `../human/product/etapas-e-niveis-de-contribuicao.md`
- Importacao: `../human/architecture/importacao-diretriz.md`
- Normalizacao de dados: `../human/backend/normalizacao-1fn.md`
- Territorial: `../human/backend/organizacao-territorial-org-01.md`
- Treino remoto: `../human/algorithms/plano-treino-imagens-remotas.md`
- Operacao Vercel: `../human/operations/vercel.md`
