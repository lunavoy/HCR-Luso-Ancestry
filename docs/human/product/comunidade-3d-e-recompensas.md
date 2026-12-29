# Comunidade 3D e reconhecimento de contribuições

Proposta registrada em 24/11/2026 a partir da descrição da proprietária.
Estado: planejada; os personagens, títulos públicos e a cidade compartilhada
não estão habilitados como recompensa de produção.

## Experiência pretendida

Ao contribuir com exemplos confiáveis para o reconhecimento de escrita, a
pessoa alcança marcos. Um marco proposto de 50 linhas confirmadas permite
desenvolver características de um personagem vinculado a uma pessoa histórica
que ela pesquisou. Em etapas posteriores, personagens interagem em uma
reconstrução da localidade e do período, formando uma comunidade.

A contribuição ganha reconhecimento por local, período, tipo de registro e
fontes trabalhadas. Por exemplo, uma pesquisadora pode ser reconhecida por
ajudar a documentar pessoas de Tinhela ao longo de um intervalo histórico.
A apresentação poderá destacar essa autoria junto ao personagem e à vila.

A estimativa de fazer 50 linhas em menos de dez minutos é uma hipótese para
testes de uso, não requisito nem meta de produtividade. Linhas difíceis,
marcação de incertezas e uma segunda leitura têm valor. Não haverá incentivo
para confirmar texto sem conferir a fonte.

## O que já existe

- Protótipo local de casas, moradores e cenas 3D, com exemplos e atividades.
- Identidade de usuário no aplicativo e eventos autenticados de revisão.
- Novo painel de contribuições, com marcos apoiados em confirmações reais.

O contador local antigo da vila não é uma fonte de crédito confiável para
recompensas públicas. Foi mantido apenas como parte da demonstração. A próxima
implementação precisa ligar o protótipo a um registro de concessões no servidor.

## Decisões para especificar antes de implementar

1. **Marcos por etapa:** geometria organizada, linha confirmada, apoio de
   palavras/caracteres, validação estruturada e conclusão editorial. Não
   transformar uma ação local em uma conquista antes da confirmação apropriada.
2. **Concessão auditável:** evento, versão, autor e motivo de cada crédito;
   identificador idempotente para não premiar repetição do mesmo salvamento.
   Definir o efeito de revisão posterior, reversão, exclusão e correções legítimas.
3. **Personalização:** catálogo das características liberadas em cada marco,
   aparência acessível e alternativa sem 3D. Características inventadas devem
   permanecer claramente ilustrativas e separadas dos fatos documentados.
4. **Pessoa e personagem:** a pessoa histórica mantém identidade, evidências e
   incertezas próprias. Duas aparições em assentos não significam duas pessoas,
   e personagens criados por usuários diferentes não provam parentesco.
5. **Cidade e período:** cada reconstrução explicita localidade, intervalo,
   fontes e precisão geográfica; não mistura pessoas de séculos diferentes sem
   explicar a seleção temporal.
6. **Títulos locais:** fixar o universo documental do cálculo. “50% dos
   batismos de uma cidade” precisa dizer quais livros, arquivos e anos entram
   no denominador. Isso não equivale a metade da população histórica.
7. **Autoria coletiva:** reconhecer primeira leitura, correção, segunda
   confirmação e validação dos dados, sem apagar contribuições anteriores.
   Distinguir pessoas únicas de eventos e manter a fonte dos números.
8. **Comunidade pública:** nome de exibição escolhido pelo usuário, controle
   da publicação, moderação e critérios transparentes de destaque. O painel
   privado não publica automaticamente o nome, parentesco ou personagem.
9. **Pesquisa histórica:** a reconstrução facilita hipóteses e comparação com
   fontes; uma simulação por si só não confirma um censo, parentesco, história
   ou geografia.

## Entrega futura sugerida

Primeiro: especificar e testar a concessão de um único marco de 50 linhas e
uma característica de personagem, usando eventos reais do servidor e sem
exposição pública automática. Depois: perfil de personagem com fontes e período.
Por último: vila compartilhada, interações e títulos locais, com denominadores
versionados e regras de autoria aprovadas.

Seguir `docs/processo-produto.md` para descoberta, limites, critérios de aceite,
verificação e liberação de cada uma dessas fases.
