# Resenha Games

Hub de jogos do **Resenha Games**: abra o `index.html` e escolha o jogo.

## Jogos

- **Xixi Certeiro** (`xixi-certeiro/`) — mire o ângulo e a força pra acertar cada gota no alvo, em 4 planetas com gravidades diferentes.
- **Boliche do Boteco** (`boliche-do-boteco/`) — role a bola pelo balcão do bar e derrube os pinos de garrafa.
- **Corre pro Bar** (`corre-pro-bar/`) — corra, pule e chegue ao bar fugindo da esposa.

## Estrutura

- `index.html` — tela inicial (hub) com os cartões dos jogos.
- `assets/` — capas dos jogos no hub.
- `<jogo>/index.html` — cada jogo completo, com suas imagens em `<jogo>/assets/`.

## Publicar na Vercel

Importe este repositório na Vercel como projeto estático: sem comando de build, diretório raiz padrão. A página inicial é o hub, e cada jogo abre pela sua pasta.
