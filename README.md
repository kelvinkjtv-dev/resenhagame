# Resenha Games

Hub de jogos do **Resenha Games**: abra o `index.html` e escolha o jogo.

## Jogos

- **Xixi Certeiro** (`xixi-certeiro/`) — mire o ângulo e a força pra acertar cada gota no alvo, em 4 planetas com gravidades diferentes.
- **Boliche do Boteco** (`boliche-do-boteco/`) — role a bola pelo balcão do bar e derrube os pinos de garrafa.
- **Corre pro Bar** (`corre-pro-bar/`) — corra, pule e chegue ao bar fugindo da esposa.
- **Sinuca do Boteco** (`sinuca-do-boteco/`) — encaçape pela tabela, desvie das garrafas e vença o Tião (24 fases + modo contra o bot).
- **Dominó do Boteco** (`domino-do-boteco/`) — bata a pedra, feche o jogo e vença o Tião contra ele ou na mesa de 4 em duplas, até 100 pontos.
- **Uno do Boteco** (`uno-do-boteco/`) — jogue Uno online em salas de 2 a 4 jogadores (empilhe +2/+4, grite UNO!, voz e avatares) ou contra os bots.

## Estrutura

- `index.html` — tela inicial (hub) com os cartões dos jogos.
- `assets/` — capas dos jogos no hub.
- `<jogo>/index.html` — cada jogo completo, com suas imagens em `<jogo>/assets/`.

## Publicar na Vercel

Importe este repositório na Vercel como projeto estático: sem comando de build, diretório raiz padrão. A página inicial é o hub, e cada jogo abre pela sua pasta.
