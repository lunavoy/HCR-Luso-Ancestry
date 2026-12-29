# Luso Ancestry — integração do design system

Referência: https://github.com/lunavoy/refined-design-system

Versão fixada: `6ae98fe7fbdb8828e7c223cf817a38e0e841b7ea` (main, 23/11/2026).

## Fonte visual

`upstream/` conserva os arquivos originais do guia. A ordem normativa é
`tokens.css`, `styles.base.css`, `styles.css`: o último arquivo é a camada
de refinamento **2.0**. O JSON e o documento de especificação ainda contêm
metadados 1.0 no repositório de origem; não devem substituir os valores
efetivamente usados pelo guia 2.0.

`brand/logo.svg` é o SVG oficial enviado pela proprietária. Os caminhos,
proporções e viewBox são preservados. A aplicação e o website usam o mesmo
arquivo; em fundos escuros, a marca monocromática recebe inversão por CSS.
O favicon inclui uma regra de contraste para a preferência escura do navegador.

## Integração

Execute na raiz:

```powershell
node scripts/sync-design-system.mjs
```

O script copia os tokens sem alterações e extrai as regras originais dos
componentes, mantendo as declarações e sua ordem. Somente os seletores são
adaptados às classes semânticas já existentes (por exemplo, `.primary-button`
recebe a variante `.btn`). As duas saídas são idênticas:

- `app/frontend/src/styles/design-system/`
- `site/design-system/`

O comando também sincroniza a logo e os favicons. `npm run dev` e
`npm run build` no frontend executam essa sincronização automaticamente.

`app/frontend/src/styles/application.css` é a entrada CSS do aplicativo.
O CSS anterior permanece na camada `legacy`, que preserva a composição dos
editores e o posicionamento de dados. O padrão compartilhado tem precedência
sobre essa camada. O mesmo mecanismo é usado por `site/site.css`.

`luso-application.css` e `site/luso-site.css` adaptam a composição das telas:
navegação, tabelas, painéis, grades responsivas e contexto documental. As
dimensões físicas e geometrias de imagens, regiões, linhas e palavras não são
alteradas pela mudança de apresentação. Cores científicas das camadas de
anotação continuam distintas dos estados semânticos da interface.

Os dois produtos compartilham cores, sombras, raios, botões, campos e
movimento. O aplicativo usa Fraunces, Instrument Sans e JetBrains Mono,
conforme o guia. O website mantém Playfair Display e Source Sans 3 para o
conteúdo editorial e usa a tipografia do guia nos controles.

A preferência de tema é compartilhada pela chave `luso-theme`; a chave
anterior `htr-theme` continua sendo lida para compatibilidade. O tema é
aplicado antes da renderização inicial para evitar um flash do tema oposto.

Modais usam `DialogBackdrop`: portal, foco contido, Escape quando permitido,
bloqueio de rolagem e retorno do foco ao acionador. Diálogos que protegem
salvamentos em andamento não são dispensados automaticamente.

## Referência para etapas de trabalho

Use Lapidar como referência para telas de revisão. Mantenha o material de
consulta à esquerda e as ações à direita, em painéis com rolagem interna.
Em telas estreitas, ofereça acesso direto às duas partes sem exigir rolagem
horizontal. Em Contextualizar, o texto usa linhas compactas com seleção
visível, e a ficha agrupa as ações em seções recolhíveis.

Use Instrument Sans nos controles, rótulos e texto de trabalho. Reutilize
os tokens de superfície, borda, seleção, espaçamento e raio do guia.
Mantenha as instruções secundárias em ajuda contextual e use o componente
compartilhado de notificações para resultados de ações.

## Verificação

### Comandos

```powershell
cd app/frontend
npm run build
cd ../..
node scripts/check-design-system.mjs
node scripts/check-paleography-ui.mjs
```

Os testes de navegador usam o Playwright já instalado em
`.tmp/paleography-qa/node_modules/`. Em uma instalação nova:

```powershell
npm install --prefix .tmp/paleography-qa --save-exact playwright@1.65.1
```

`check-design-system.mjs` compara estilos computados contra os arquivos
originais em ambos os temas e visita as telas com API simulada. Também verifica
foco de modais, menu recolhido, perfil colaborador, login, website móvel e troca
de tema. Capturas ficam em `.tmp/design-system-qa/`. Nenhum teste grava dados
no banco remoto.

Para atualizar o padrão, substitua os arquivos em `upstream/` por uma versão
revisada do mesmo repositório, registre o commit aqui, sincronize e execute
as verificações. Não edite as duas saídas geradas separadamente.


## Extensão: cores da visualização documental

A paleta complementar aprovada para marcações dos livros fica em
`annotation-palette.json`. O sincronizador gera `annotations.css` idêntico para
aplicativo e website e `annotationPalette.ts` para o canvas. O upstream permanece
preservado. Estas cores são constantes sobre a imagem nos temas claro e escuro;
não alteram botões, identidade ou estados globais do design system.

| Uso | Família |
| --- | --- |
| Registros, texto principal | Amarelo dourado |
| Títulos e numeração | Ocre, mel e dourado claro |
| Linhas | Azul vivo |
| Palavras | Verde neon, com interior quase transparente |
| Assinaturas | Verde sálvia |
| Notas e anotações | Rosa antigo e rosa claro |
| Datas | Azul complementar |
| Selos, carimbos e danos físicos | Vermelho argila e terracota |
| Seleção e edição | Magenta neon |

Tipos personalizados recebem uma cor estável da paleta, sem depender da ordem
das marcações. A cor não indica validação nem pertencimento a um registro: tipos,
rótulos, associações e estados continuam explícitos. Os textos sobre as etiquetas
escolhem claro ou escuro por contraste. Tons podem ser compartilhados por tipos
relacionados; não são identificadores únicos.


### Contornos neon para documentos em preto e branco

A paleta documental usa cores neon para destacar os contornos sobre a imagem:
amarelo para registros e texto principal, azul vivo para linhas, verde neon
para palavras e variações de lima, ciano, rosa e coral para os demais tipos.
A seleção usa magenta e contorno mais espesso; a exclusão usa vermelho vivo.
O interior permanece quase transparente (cerca de 2% normalmente e 6% na
seleção), para não encobrir a escrita nem acumular preenchimentos intensos.
Essa extensão afeta apenas as marcações documentais, preservando as cores e
estados dos componentes globais do design system.

## Painéis de trabalho e usabilidade

Inspirado por Steve Krug, *Don't Make Me Think*. O usuário deve conseguir
identificar onde está, o que pode fazer e qual será o alcance da ação.

- Separe a navegação entre etapas da escolha de camada. Mantenha a camada
  ativa visível quando o painel de detalhes estiver fechado.
- Coloque as ferramentas de manipulação junto ao objeto editado. No painel,
  siga a ordem progresso, seleção, decisão e lista. Deixe detalhes opcionais
  recolhidos sem esconder o estado atual.
- Dê a cada ação um verbo ou contexto visível e um ícone familiar. Ações
  compactas têm nome acessível, dica e foco de teclado. Nenhuma ação
  essencial depende de passar o mouse.
- Diferencie o estado por símbolo, texto acessível e cor. Mostre a base de
  cada percentual. Uma métrica sem itens usa um travessão.
- Antes de aplicar uma decisão em lote, mostre o alcance e a quantidade.
  Preserve a seleção e ofereça desfazer quando possível.
- Em telas estreitas, permita a quebra de grupos e mantenha alvos de toque
  de 44 px. Verifique o caminho completo usando teclado e toque.

O padrão compartilhado de cartões e controles está em usability.css.
