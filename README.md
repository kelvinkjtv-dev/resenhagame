# Corre pro Bar

Jogo de plataforma 2D mobile do **Resenha Games**: o Zé da Lata precisa chegar ao bar antes que o happy hour acabe — fugindo da esposa, que vem atrás gritando "Passa pra casa!".

## Como jogar

- **◀ ▶** para correr e **PULAR** para pular (segurar pula mais alto).
- Pegue as latinhas douradas, desvie dos animais e das pessoas, e chegue na porta do bar antes de a barra do happy hour zerar.
- 3 corações, checkpoint no meio da fase, café acelera e cerveja dá invencibilidade breve.
- **Mundo 1 — Saindo de casa** (6 fases) e **Mundo 2 — Praia do Happy Hour** (6 fases, com a esposa de bicicleta).
- **Modo Infinito**: corrida sem fim com recorde de distância — a patroa acelera com o tempo e pega a bicicleta aos 800m.

## Tecnologia

Jogo web em um único `index.html` (HTML/CSS/JavaScript, sem build). Progresso, estrelas e recorde são salvos no aparelho do jogador (`localStorage`). Funciona em pé e deitado, com tela cheia.

## Deploy

Site estático: basta servir a raiz do repositório (ex.: importar o repositório na Vercel, sem comando de build).

## Estrutura

- `index.html` — o jogo (HTML, CSS e JavaScript).
- `assets/` — imagens do jogo em arquivos separados, carregadas pelo `index.html`.

## Publicar na Vercel

Importe este repositório na Vercel como projeto estático: sem comando de build, diretório raiz padrão. O `index.html` na raiz é a página do jogo.
