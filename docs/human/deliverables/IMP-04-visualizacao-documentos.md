# IMP-04 — Visualização e manipulação de documentos importados

**Revisão:** 19/11/2026 — análise de fontes remotas do Archeevo/AUC.
**Estado:** implementado no frontend; `npx tsc --noEmit` e `npx vite build`
aprovados após a correção. Validação manual no navegador pendente.

## 1. Escopo

Permitir que imagens locais, remotas ou recuperadas da cache temporária do
navegador sejam abertas e manipuladas com zoom, pan, rotação, contraste e
brilho em tempo real. A visualização não modifica os bytes originais e não
depende de dimensões gravadas no banco quando elas podem ser lidas da imagem.

## 2. O que foi entregue

| RF | Implementação |
|---|---|
| RF01 — Carregamento | Após `imports/confirm` (URL) e `pages/import-local` (fila local) a navegação vai para `/viewer/{primeira página}`. Spinner leve (`canvas-loading`) durante a leitura; fallback amigável em `canvas-error` para ficheiro inválido/corrompido. Formatos: JPEG, PNG, WEBP (adicionado) e TIFF (pré-visualização depende do navegador). No Archeevo, usa-se a URL de disseminação pública que entrega JPEG em vez do TIFF original. |
| RF02 — Zoom e pan | `−`/`+`, roda do rato (Ctrl+scroll incluído), presets 50/100/150/200% + «Ajustar à tela/largura» no seletor de zoom, ajuste automático no primeiro render. Pan: ferramenta «Mover imagem» (H) e **arraste livre na ferramenta de seleção quando o zoom excede o ajuste inicial** (`fitScale`). |
| RF03 — Imagem | Popover «Ajustes de imagem»: sliders de Contraste e Brilho (50–200%, padrão 100%) aplicados via CSS filters nativos do canvas (`ctx.filter` acelerado por GPU) apenas ao nó da imagem — anotações não são afetadas e o ficheiro nunca é modificado. Botão «Rodar 90°» já existia; «Repor vista» restaura zoom 100%, posição centrada e filtros neutros num clique. |
| RF04 — Navegação | Barra de contexto mostra `Página X de Y` com Anterior/Seguinte (setas do teclado também navegam). |
| RF05 — Geometria sem dimensões persistidas | Usa `naturalWidth`/`naturalHeight` da imagem carregada quando `width_px`/`height_px` não estão disponíveis. A mesma geometria alimenta desenho, ajuste à tela, rotação, limites de edição e coordenadas das anotações. Não altera nem infere dimensões no banco. |
| RF06 — Cache temporária | Para páginas remotas, o visualizador mantém a cópia na IndexedDB e passa a usar a blob URL resolvida da cache; se a cache não estiver disponível, continua a usar a URL de origem. |

## 3. Decisões técnicas

- **Konva CSS filter strings** (`contrast()`, `brightness()`): o Konva aplica
  via `CanvasRenderingContext2D.filter` — hardware, sem reprocessamento de
  pixels em JS e sem biblioteca nova. O scene cache guarda a imagem original;
  o filter canvas é recomputado só quando o filtro muda.
- **Pan por seleção**: `Stage.draggable` liga quando `tool === 'select'` e
  `scale > fitScale × 1.02`. Cliques continuam a selecionar anotações; só o
  arraste move a vista.
- **Geometria da imagem**: `PageCanvas` prefere dimensões persistidas válidas;
  quando ausentes, usa as dimensões nativas do `HTMLImageElement` carregado.
  Isso permite visualizar páginas DIGITARQ cujo registro não tem `width_px` e
  `height_px`, inclusive quando o elemento vem da blob URL da IndexedDB. A
  origem visual continua sendo `page.imageUrl`, resolvida por `imageCache.ts`.
- **PDF**: não implementado — o pipeline de importação só aceita imagens
  (JPEG/PNG/WEBP/TIFF); um PDF exigiria rasterização própria (ex.: pdf.js) e
  é candidato a entrega futura.
- **Ajustes não persistem**: contraste/brilho são de sessão; o «Repor vista»
  volta ao estado inicial.

## 4. Responsividade

- Toolbar com scroll horizontal oculto (`overflow-x: auto`) em vez de
  transbordar; barra de contexto faz wrap.
- Abaixo de 900px os painéis de páginas/anotações viram overlays absolutos
  (`viewer-workspace.is-narrow`), mantendo o canvas em coluna única.
- Abaixo de 720px esconde a nota de coordenadas e compacta o seletor de zoom.

## 5. Verificação

```powershell
cd app\frontend
npx tsc -b     # typecheck aprovado
npm run lint   # apenas warnings pré-existentes
npx vite build # build aprovado
```

Pendente de validação manual no navegador: abertura de imagem DIGITARQ com
dimensões do banco nulas, reabertura pela blob URL da cache, coordenadas de
anotação após carregar, rotação, comportamento 360px–1920px e fallback com
ficheiro corrompido. Tempo de abertura < 1,5 s e fluidez dos sliders em
digitalizações grandes continuam sem medição.

## 6. Ficheiros

- `components/pages/PageCanvas.tsx` — filtros, `zoomPercent`, `resetView`,
  pan por seleção, estado de carregamento e dimensões nativas de fallback.
- `components/pages/ViewerToolbar.tsx` — seletor de presets, popover de
  ajustes, botão repor vista.
- `pages/ViewerPage.tsx` — estado dos ajustes, viewport estreito, indicador
  «Página X de Y».
- `hooks/useImageElement.ts` — estado `loading`.
- `services/imageCache.ts` — resolução da imagem local/remota em blob URL da
  cache temporária do navegador.
- `pages/ImportPage.tsx` — WEBP + navegação para o visualizador.
- `pages/UrlImportPage.tsx` — navegação para o visualizador após confirmar.
- `index.css` — spinner, popover de ajustes, responsividade.

## 7. Análise do entregável maior IMP — Importação de imagens

Os quatro escopos são complementares: IMP-01 resolve documento e proveniência;
IMP-02 mantém bytes temporários no navegador e atende o processamento;
IMP-03 bloqueia associação sem metadados obrigatórios; IMP-04 exibe e manipula
a imagem sem depender de armazenamento permanente. A correção de dimensão
nativa fecha um caso necessário do IMP-04: fontes externas podem não persistir
dimensões, então o visualizador deve obtê-las da imagem efetivamente carregada.

Recomendo acrescentar **IMP-01A — Validação multi-provedor de URLs e metadados** (antes IMP-05).
A primeira fatia (DigitArq + Archeevo/AUC) está no adaptador e na migração 032;
a confirmação depende da aplicação manual dessa migração. Para cada futuro
portal, IMP-01A exige validar host e rotas permitidas, metadados mapeáveis,
identificação documental estável, hierarquia verificável, imagens publicadas
e URL segura de leitura. Um site público não é automaticamente uma fonte
compatível.

Permanece pendente a verificação de versão da imagem remota prevista no
cenário 5: reconhecer mudanças nos bytes, sinalizar a divergência e preservar
a versão anterior e as anotações até revisão explícita.
