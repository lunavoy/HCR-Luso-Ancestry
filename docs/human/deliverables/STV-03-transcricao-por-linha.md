# STV-03 — Transcrição por linha

## Objetivo e aceite

Cada linha segmentada aceita texto independente das palavras nela contidas; após salvar e reabrir, o texto da linha continua disponível.

## Comportamento implementado

O painel de transcrição apresenta uma caixa de texto de linha além dos campos das palavras. A gravação cria ou atualiza uma versão humana corrente da transcrição; mudar texto de linha não concatena nem reescreve as palavras. A interface volta a carregar `correctedText` da anotação persistida.

## Dados e semântica

O texto de linha é persistido em `line_transcriptions`; `words.text` continua a representar palavras. Componentes e linhas mantêm geometria própria e vínculos documentais explícitos, seguindo [segmentacao-semantica.md](../algorithms/segmentacao-semantica.md).

## Acesso e verificação

Qualquer usuário autenticado pode transcrever. Testar texto em uma linha, salvar, recarregar e confirmar a permanência do texto, verificando que as palavras continuam separadas. A edição de uma transcrição já validada gera outra versão em vez de sobrescrever seu histórico.
