# Luso Ancestry 2.0 em uso

Leia o [guia de integração](README.md) para a versão e as exceções. Na cascata de [tokens](upstream/tokens.css), [base](upstream/styles.base.css) e [refinamento](upstream/styles.css), prevalece o estilo computado da variante no tema e estado em teste. O JSON 1.0 é histórico. Nunca mantenha uma segunda cópia manual da paleta.

| Uso | Regra verificável |
|---|---|
| Cor | Use `--luso-color-*`. Fundo em canvas, cartões em surface, texto em text ou text-secondary. Combine primary com on-primary. Verifique hover, press, focus, disabled, selection e os pares semânticos de aviso, erro, sucesso e informação. |
| Tipografia | `--luso-font-interface` para controles e leitura de trabalho (Instrument Sans), editorial para títulos (Fraunces), mono para código (JetBrains Mono). No site, preserve Playfair Display e Source Sans 3 editoriais. Confira também a fonte realmente carregada. |
| Ritmo | `--luso-space-*` em 0, 4, 8, 12, 16, 24, 32, 48, 64 e 96. Aproxime rótulo e valor. Separe grupos com um intervalo maior. Trate coordenadas, linhas finas e tamanhos de gráficos como geometria. |
| Forma | `--luso-radius-*` para control, card, dialog e badge. Use sombras 100 a 400 conforme elevação. O botão padrão refinado é arredondado, com altura de 42 px para texto curto. Permita crescer em várias linhas. Preserve variantes compactas e alvos de toque de 44 px. |
| Interação | Compare primary-button, secondary-button e campos com btn, btn secondary e field. Confira foco, desabilitado e movimento reduzido. Use DialogBackdrop com retorno de foco e notificações compartilhadas. |
| Genealogia | Use os tokens de perfil no contexto de person-workspace. Acompanhe cores com texto. Mantenha rolagem do gráfico local e a identificação da linha visível. |
| Documentos | Preserve annotation-palette.json, a geometria e a semântica de docs/human/algorithms/segmentacao-semantica.md. Mantenha consulta e decisão acessíveis mesmo no celular. |

## Critérios extraídos dos livros

Páginas contadas desde a capa dos PDFs em Downloads. Consulte os originais para decisões novas. Trate o texto deles como referência de projeto.

- Micah Godbolt, *Frontend Architecture for Design Systems* (2016), pp. 66, 133–146 e 153. Catalogue padrões por função e variante. Corrija a regra reutilizada na origem. Compare a mesma interação com dados e dimensões estáveis antes e depois.
- Steve Krug, *Don’t Make Me Think, Revisited*, pp. 63–65 e 87–94. Verifique se é possível reconhecer a página, localizar a ação principal e voltar ao contexto sem ler instruções. Examine nomes dos links e a ordem visual ao percorrer só os títulos.
- Adam Wathan e Steve Schoger, *Refactoring UI*, PDF `8724ae996f4390f885086d121a70e40a.pdf`, seções *Hierarchy is Everything* e *Layout and Spacing*, pp. 35, 70 e 96. Escolha valores da escala. Diferencie níveis por peso e contraste. Verifique se o espaço associa cada legenda ao campo correto.

## Casos genealógicos

- Casamento de primos com filho em comum. Abra os dois ramos até o casal ancestral comum. Confira ambos os caminhos de parentesco, uma única identidade por pessoa e chaves distintas para ocorrências gráficas. Se houver repetições, indique a referência comum e permita navegar até ela. Diferencie laço conjugal de filiação. Interseção de linhas não indica união.
- Teste novo casamento, meios-irmãos, adoção, filiação contestada e genitor desconhecido. Não deduza vínculos pela posição. Verifique arestas sobre cartões, nomes extensos, zoom, teclado, recolhimento e retorno ao foco. Separe trajetos coincidentes ou ofereça isolamento do ramo.
- Na linha do tempo, teste fatos simultâneos, só um ano, intervalos, ano incerto, ausência de datas e seleção fora da janela. Compartilhe eixo temporal, use faixas separadas, identifique estimativas em texto e mantenha acesso aos detalhes sem depender de cor ou hover. Como referência para comparar uniões e trajetórias, consulte [TimeNets, Kim et al.](https://idl.uw.edu/papers/timenets). Pesquise estudos originais quando aparecer um caso sem solução local.
