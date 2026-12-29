# STV-01 — Criação de polígonos

## Objetivo e aceite

Permitir que uma pessoa autenticada desenhe uma geometria de linha sobre a imagem e a reencontre no mesmo lugar ao reabrir a página.

## Comportamento implementado

O editor salva áreas, linhas, palavras e respectivas geometrias pela API de anotações da página. Os pontos são mantidos em coordenadas da imagem, não em coordenadas da janela; redimensionar o navegador não desloca o polígono. A geometria acompanha a imagem temporária/local e a identidade documental da página.

## Dados e semântica

A geometria da linha fica em `lines.polygon`; a linha também conserva `baseline`, `region_id` e ordem de leitura. A área é um polígono físico próprio. Não se deduz associação documental por contenção ou proximidade, conforme [segmentacao-semantica.md](../algorithms/segmentacao-semantica.md).

## Acesso

Qualquer usuário autenticado pode criar e salvar polígonos. Não há restrição pelo nível Vinha/Cacho/Vinho.

## Verificação e dependências

O aceite deve ser verificado desenhando um polígono, recarregando a página e comparando os pontos sobre a imagem. A API grava a anotação; o resultado depende da migration de semântica/anotações já aplicada no projeto. Cobertura automatizada complementar: `tests/test_stv.py`.
