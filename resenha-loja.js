/* ============================================================
   RESENHA GAMES — LOJA DO BOTECO (feature 5, 2026-12-20)
   Pacotes de vozes do Corre + Primeira Rodada + Carteirinha.
   Expõe window.ResenhaLoja. Sem framework; monta sozinha em
   #resenha-loja-mount (hub = 1 script tag + 1 div).

   REGRA DAS VOZES (Kelvin): só áudio que o Kelvin mandou vira
   padrão. Slot sem áudio dele fica marcado "em breve —
   aguardando áudio do Kelvin" e continua com a voz padrão
   atual do jogo. Nunca gera voz, nunca silencia quem não comprou.

   Compra real (Pix) ainda NÃO está ligada: o botão "Comprar no
   Pix" mostra o estado "em breve" (Mercado Pago sendo ligado) e
   NUNCA simula pagamento aprovado. O desbloqueio de teste só
   existe em modo teste (window.RESENHA_TEST_MODE === true ou
   opt-in exato ?teste=1 na URL) e grava source:'teste'.
   Ver patches/loja/PIX-REMAINDER.md.

   Storage: resenha_entitlements
     {version:1, uid:null,
      packs:{id:{ownedAt, source:'teste'|'pix'|'promo',
                 expiresAt:null|ts, ...extras}},
      updatedAt}
   Extras documentados (espelham junto no Firebase depois):
     primeira-rodada.fichasGrantedAt — garante 200 fichas 1x só
     carteirinha.lastDailyClaim      — 'YYYY-MM-DD' (Fortaleza)
   ============================================================ */
(function () {
  'use strict';
  var root = (typeof window !== 'undefined') ? window : globalThis;

  /* ---------- relógio (injetável p/ teste) ---------- */
  function now() {
    if (typeof root.__RESENHA_DEBUG_NOW__ === 'number') return root.__RESENHA_DEBUG_NOW__;
    return Date.now();
  }
  function todayKey(ts) {
    var d = new Date(ts == null ? now() : ts);
    try {
      var parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(d);
      var y = '', m = '', dd = '';
      parts.forEach(function (p) {
        if (p.type === 'year') y = p.value;
        if (p.type === 'month') m = p.value;
        if (p.type === 'day') dd = p.value;
      });
      if (y && m && dd) return y + '-' + m + '-' + dd;
    } catch (e) {}
    /* Fortaleza é UTC-3 fixo (sem horário de verão desde 2019) */
    var f = new Date(d.getTime() - 3 * 3600 * 1000);
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return f.getUTCFullYear() + '-' + pad(f.getUTCMonth() + 1) + '-' + pad(f.getUTCDate());
  }
  function isTestMode() {
    if (root.RESENHA_TEST_MODE === true) return true;
    try {
      var s = (root.location && root.location.search) || '';
      return new URLSearchParams(s).get('teste') === '1';
    } catch (e) { return false; }
  }

  /* ---------- storage ---------- */
  var memStore = {};
  var store = {
    get: function (k) {
      try { if (root.localStorage) return root.localStorage.getItem(k); } catch (e) {}
      return (k in memStore) ? memStore[k] : null;
    },
    set: function (k, v) {
      try { if (root.localStorage) { root.localStorage.setItem(k, v); return; } } catch (e) {}
      memStore[k] = v;
    }
  };
  var ENT_KEY = 'resenha_entitlements';
  function blankEnt() { return { version: 1, uid: null, packs: {}, updatedAt: 0 }; }
  function loadEnt() {
    try {
      var raw = store.get(ENT_KEY);
      if (!raw) return blankEnt();
      var d = JSON.parse(raw);
      if (!d || typeof d !== 'object') return blankEnt();
      if (!d.packs || typeof d.packs !== 'object') d.packs = {};
      d.version = 1;
      if (!('uid' in d)) d.uid = null;
      return d;
    } catch (e) { return blankEnt(); }
  }
  function saveEnt(ent) {
    ent.updatedAt = now();
    store.set(ENT_KEY, JSON.stringify(ent));
    emitChange();
  }
  var listeners = [];
  function emitChange() {
    listeners.forEach(function (fn) { try { fn(api); } catch (e) {} });
    try {
      if (root.dispatchEvent && typeof CustomEvent !== 'undefined') {
        root.dispatchEvent(new CustomEvent('resenha-loja', { detail: { at: now() } }));
      }
    } catch (e) {}
    renderDynamic();
  }

  /* ---------- fichas (carteira única resenha_fichas) ---------- */
  function getFichas() {
    try { if (root.ResenhaAds && typeof root.ResenhaAds.getFichas === 'function') return root.ResenhaAds.getFichas(); } catch (e) {}
    try { if (root.Fichas && typeof root.Fichas.get === 'function') return root.Fichas.get(); } catch (e) {}
    try {
      var w = JSON.parse(store.get('resenha_fichas') || 'null');
      return (w && typeof w.balance === 'number') ? w.balance : 0;
    } catch (e) { return 0; }
  }
  function addFichas(n, motivo) {
    if (!n || n <= 0) return getFichas();
    try { if (root.ResenhaAds && typeof root.ResenhaAds.addFichas === 'function') return root.ResenhaAds.addFichas(n, motivo); } catch (e) {}
    try { if (root.Fichas && typeof root.Fichas.add === 'function') return root.Fichas.add(n, motivo); } catch (e) {}
    var w = { balance: 0, totalEarned: 0, totalSpent: 0 };
    try { var p = JSON.parse(store.get('resenha_fichas') || 'null'); if (p && typeof p.balance === 'number') w = p; } catch (e) {}
    w.balance += n; w.totalEarned += n;
    store.set('resenha_fichas', JSON.stringify(w));
    try {
      if (root.dispatchEvent && typeof CustomEvent !== 'undefined') {
        root.dispatchEvent(new CustomEvent('resenha-fichas', { detail: { balance: w.balance, reason: motivo || '' } }));
      }
    } catch (e) {}
    return w.balance;
  }

  /* ============================================================
     CATÁLOGO — o que cada pacote inclui HOJE (honesto).
     kelvin:true  = já tem áudio que o Kelvin mandou (é o padrão
                    que toca pra todo mundo hoje).
     kelvin:false = em breve: aguardando áudio do Kelvin; hoje
                    toca a voz padrão atual do jogo (robô/procedural).
     Chaves = slots do Corre (VOICE_CHARS / VOICE_ANIMALS).
     ============================================================ */
  var CATALOG = [
    {
      id: 'patroa-completa', nome: 'Patroa Completa', emoji: '👩🩴',
      precoCentavos: 490, precoLabel: 'R$ 4,90', tipo: 'vozes',
      falasHoje: 10, falasBreve: 0, /* 10 falas: 3 gritos + "Foge!" + peguei + tonto + bike + sinal + feira + sítio — os gritos sorteiam em TODAS as fases (Kelvin 2026-12-21) */
      tagline: 'O conjunto completo da esposa do Zé',
      incluiHoje: [
        '10 falas da Patroa com áudio do Kelvin: 3 gritos de perseguição + o "Foge!", quando pega o Zé, rindo do Zé tonto, bike, sinal, feira e sítio',
        '🔒 O "Foge!", sinal, feira e sítio entram NO JOGO com este pacote — sem ele, tu ouve as prévias nas Vozes e no jogo tocam os gritos grátis',
        'Personaliza qualquer fala dela com a tua voz'
      ],
      emBreve: [],
      nota: 'No jogo, 6 áudios dela tocam pra todo mundo (3 gritos de perseguição, peguei, tonto e bike). O "Foge!", sinal, feira e sítio tu ouve a prévia nas Vozes — no jogo, entram com este pacote ou com a Carteirinha. E inclui as falas novas dela quando o Kelvin mandar, sem pagar de novo.',
      slots: [
        { key: 'passa', label: 'Grito de perseguição', kelvin: true },
        { key: 'passa2', label: 'Grito de perseguição (variante 2)', kelvin: true },
        { key: 'passa3', label: 'Grito de perseguição (variante 3)', kelvin: true },
        { key: 'passa4', label: 'Grito de perseguição 4 — "Foge!"', kelvin: true },
        { key: 'peguei', label: 'Quando pega o Zé', kelvin: true },
        { key: 'tonto', label: 'Rindo do Zé tonto', kelvin: true },
        { key: 'bike', label: 'Perseguição de bike', kelvin: true },
        { key: 'sinal', label: 'Quando o sinal para ela', kelvin: true },
        { key: 'feira', label: 'Perseguição na feira', kelvin: true },
        { key: 'sitio', label: 'Perseguição no sítio', kelvin: true }
      ]
    },
    {
      id: 'vozes-boteco', nome: 'Vozes do Boteco', emoji: '🍺',
      precoCentavos: 990, precoLabel: 'R$ 9,90', tipo: 'vozes',
      falasHoje: 16, falasBreve: 2,
      tagline: 'Zé, garçom, feirante, carrinho, cobrador, puxador e sorveteiro',
      incluiHoje: [
        'Zé atrás da porta ("abre essa merda!"), fugindo da Patroa e a risada de bêbado chegando no bar — áudios do Kelvin',
        'Bêbado do carrinho acordando e o Motoqueiro da Ninja verde — áudios do Kelvin',
        'Cobrador da rodoviária xingando e o Puxador do trio animando a galera — áudios do Kelvin',
        'Sorveteiro falando os sabores (2 listas) — áudios do Kelvin (🔒 no jogo, entram com este pacote; a prévia tu ouve nas Vozes)',
        'Garçom chamando o Zé ("Tomar cerveja pode?") e oferecendo caipirinha — áudios do Kelvin',
        'Feirante pregando o abacaxi na feira — áudio do Kelvin',
        'Dona do Carrinho reclamando do bêbado (2 falas do meme "eu já tô é quase morto") — áudios do Kelvin',
        'Personaliza qualquer fala do pacote com a tua voz'
      ],
      emBreve: [
        'Sorveteiro chamando pra praia e oferecendo o picolé — aguardando áudio do Kelvin (hoje: voz padrão do jogo)'
      ],
      nota: 'Hoje são 16 falas com áudio do Kelvin; o resto do pacote entra conforme ele for mandando os áudios — sem pagar de novo. Quem não compra continua ouvindo a voz padrão do jogo, sem silêncio — só as falas dos sabores do sorveteiro são 🔒: a prévia fica nas Vozes e elas entram no jogo com o pacote.',
      slots: [
        { key: 'zePorta', label: 'Zé — atrás da porta', kelvin: true },
        { key: 'zeVenceu', label: 'Zé — chegando no bar (risada)', kelvin: true },
        { key: 'zeFugindo', label: 'Zé — fugindo da Patroa', kelvin: true },
        { key: 'bebado', label: 'Bêbado — acordando no carrinho', kelvin: true },
        { key: 'motoqueiro1', label: 'Motoqueiro — grito ao passar voando', kelvin: true },
        { key: 'garcomGelada', label: 'Garçom — chamando o Zé', kelvin: true },
        { key: 'garcomCaipirinha', label: 'Garçom — oferecendo caipirinha', kelvin: true },
        { key: 'feirante', label: 'Feirante — chamando pra barraca', kelvin: true },
        { key: 'carrinho1', label: 'Dona do Carrinho — reclamando 1', kelvin: true },
        { key: 'carrinho2', label: 'Dona do Carrinho — reclamando 2', kelvin: true },
        { key: 'sorvete1', label: 'Sorveteiro — chamando pra praia', kelvin: false },
        { key: 'sorvete2', label: 'Sorveteiro — oferecendo o picolé', kelvin: false },
        { key: 'sorvete3', label: 'Sorveteiro — falando os sabores 🔒', kelvin: true },
        { key: 'sorvete4', label: 'Sorveteiro — falando os sabores 2 🔒', kelvin: true },
        { key: 'cobrador1', label: 'Cobrador — chamando pra plataforma', kelvin: true },
        { key: 'cobrador2', label: 'Cobrador — avisando o horário do ônibus', kelvin: true },
        { key: 'puxador1', label: 'Puxador — chamando o bloco', kelvin: true },
        { key: 'puxador2', label: 'Puxador — animando a galera', kelvin: true }
      ]
    },
    {
      id: 'animais-resenha', nome: 'Animais da Resenha', emoji: '🐐',
      precoCentavos: 490, precoLabel: 'R$ 4,90', tipo: 'vozes',
      falasHoje: 5, falasBreve: 3,
      tagline: 'Os bichos do Corre com áudio do Kelvin',
      incluiHoje: [
        'Bode — "Falé falé!" (áudio do Kelvin)',
        'Gato brigando — miado do Kelvin',
        'Cachorro Caramelo — latido do meme (áudio do Kelvin)',
        'Pombo — dança do pombo (áudio do Kelvin)',
        'Caranguejo — "Olá! Eu gosto de dinheiro!" (áudio do Kelvin)'
      ],
      emBreve: [
        'Galinha (2 sons) e burro da carroça — aguardando áudio do Kelvin (hoje: som do jogo)'
      ],
      nota: 'Bode, gato, caramelo, pombo e caranguejo já tocam com o áudio do Kelvin pra todo mundo. O pacote marca o conjunto como teu e inclui os outros bichos quando ele mandar os áudios — sem pagar de novo.',
      slots: [
        { key: 'animal-bode-balido', label: 'Bode — balido', kelvin: true },
        { key: 'animal-gato-miado', label: 'Gato — miado', kelvin: true },
        { key: 'animal-caramelo-latido', label: 'Cachorro Caramelo — latido', kelvin: true },
        { key: 'animal-pombo-arrulho', label: 'Pombo — arrulho', kelvin: true },
        { key: 'animal-caranguejo-garra', label: 'Caranguejo — estalido da garra', kelvin: true },
        { key: 'animal-galinha-cacarejo', label: 'Galinha — cacarejo', kelvin: false },
        { key: 'animal-galinha-assustada', label: 'Galinha — cócó assustada', kelvin: false },
        { key: 'animal-burro-zurro', label: 'Burro da Carroça — zurro', kelvin: false }
      ]
    },
    {
      id: 'primeira-rodada', nome: 'Primeira Rodada', emoji: '🍻',
      precoCentavos: 490, precoLabel: 'R$ 4,90', tipo: 'boost',
      tagline: '200 fichas + 7 dias sem intersticial',
      duracaoDias: 7, fichas: 200,
      incluiHoje: [
        '200 fichas caem na tua carteira na hora',
        '7 dias sem anúncio intersticial (o premiado continua opcional, só quando tu pedir)'
      ],
      emBreve: [],
      nota: 'As 200 fichas caem uma vez só por compra. Os 7 dias contam a partir da compra.',
      slots: []
    },
    {
      id: 'carteirinha', nome: 'Carteirinha do Boteco', emoji: '🎫',
      precoCentavos: 990, precoLabel: 'R$ 9,90/mês', tipo: 'assinatura',
      tagline: 'Sem intersticial + 20 fichas por dia',
      duracaoDias: 30, fichasDia: 20,
      incluiHoje: [
        'Sem anúncio intersticial por 30 dias',
        '20 fichas por dia pra pegar aqui na loja (1x por dia)',
        'Todas as vozes: as falas 🔒 (o "Foge!", sinal, feira, sítio e os sabores do sorveteiro) tocam no jogo e tu personaliza qualquer fala, com exportar/importar',
        'Selo de sócio do boteco 🎫'
      ],
      emBreve: [],
      nota: 'Vale 30 dias por compra. Renovar soma +30 dias ao prazo que tu já tem. As fichas do dia não acumulam: pegou hoje, amanhã tem mais 20.',
      slots: []
    }
  ];
  var PACK_BY_ID = {};
  var SLOT_INDEX = {}; /* key -> {pack, slot} */
  CATALOG.forEach(function (p) {
    PACK_BY_ID[p.id] = p;
    (p.slots || []).forEach(function (s) { SLOT_INDEX[s.key] = { pack: p, slot: s }; });
    /* contagem do card sempre derivada dos slots: nunca diverge do catálogo */
    if ((p.slots || []).length) {
      p.falasHoje = p.slots.filter(function (s) { return s.kelvin; }).length;
      p.falasBreve = p.slots.filter(function (s) { return !s.kelvin; }).length;
    }
  });

  /* ---------- entitlements ---------- */
  function entryActive(entry, at) {
    if (!entry) return false;
    if (!entry.expiresAt) return true;
    return entry.expiresAt > (at == null ? now() : at);
  }
  function has(id) {
    var ent = loadEnt();
    if (id === 'sem-intersticial') {
      return entryActive(ent.packs['primeira-rodada']) || entryActive(ent.packs['carteirinha']);
    }
    return entryActive(ent.packs[id]);
  }
  function noInterstitialUntil() {
    var ent = loadEnt(), best = null;
    ['primeira-rodada', 'carteirinha'].forEach(function (id) {
      var e = ent.packs[id];
      if (entryActive(e) && e.expiresAt && (!best || e.expiresAt > best)) best = e.expiresAt;
    });
    return best;
  }
  function daysLeft(entry) {
    if (!entry || !entry.expiresAt) return null;
    var ms = entry.expiresAt - now();
    return ms <= 0 ? 0 : Math.ceil(ms / 86400000);
  }
  function grant(id, source) {
    var pack = PACK_BY_ID[id];
    if (!pack) return { ok: false, reason: 'pacote-desconhecido' };
    var ent = loadEnt();
    var t = now();
    var prev = ent.packs[id] || null;
    var entry = {
      ownedAt: (prev && prev.ownedAt) || t,
      source: source || 'promo',
      expiresAt: null
    };
    if (prev) {
      if (prev.fichasGrantedAt) entry.fichasGrantedAt = prev.fichasGrantedAt;
      if (prev.lastDailyClaim) entry.lastDailyClaim = prev.lastDailyClaim;
    }
    if (pack.duracaoDias) {
      var base = (prev && entryActive(prev, t) && prev.expiresAt) ? prev.expiresAt : t;
      entry.expiresAt = base + pack.duracaoDias * 86400000;
    }
    var fichasGranted = 0;
    if (pack.fichas && !entry.fichasGrantedAt) {
      entry.fichasGrantedAt = t;
      fichasGranted = pack.fichas;
    }
    ent.packs[id] = entry;
    saveEnt(ent);
    if (fichasGranted) addFichas(fichasGranted, 'loja:' + id);
    return { ok: true, pack: id, entry: entry, fichasGranted: fichasGranted };
  }
  function grantTest(id) {
    if (!isTestMode()) return { ok: false, reason: 'fora-do-modo-teste' };
    return grant(id, 'teste');
  }
  function claimCarteirinhaDaily() {
    var ent = loadEnt();
    var entry = ent.packs['carteirinha'];
    if (!entryActive(entry)) return { ok: false, reason: 'sem-carteirinha', fichas: 0 };
    var hoje = todayKey();
    if (entry.lastDailyClaim === hoje) return { ok: false, reason: 'ja-pegou-hoje', fichas: 0, lastClaim: hoje };
    entry.lastDailyClaim = hoje;
    ent.packs['carteirinha'] = entry;
    saveEnt(ent);
    var bal = addFichas(20, 'loja:carteirinha-diaria');
    return { ok: true, fichas: 20, balance: bal, lastClaim: hoje };
  }
  function carteirinhaState() {
    var ent = loadEnt();
    var entry = ent.packs['carteirinha'] || null;
    var active = entryActive(entry);
    return {
      active: active,
      expiresAt: entry ? entry.expiresAt : null,
      daysLeft: active ? daysLeft(entry) : 0,
      lastClaim: entry ? (entry.lastDailyClaim || null) : null,
      claimAvailable: active && (!entry || entry.lastDailyClaim !== todayKey())
    };
  }
  function packState(id) {
    var pack = PACK_BY_ID[id];
    if (!pack) return null;
    var ent = loadEnt();
    var entry = ent.packs[id] || null;
    var active = entryActive(entry);
    return {
      id: id, owned: !!entry, active: active,
      ownedAt: entry ? entry.ownedAt : null,
      source: entry ? entry.source : null,
      expiresAt: entry ? entry.expiresAt : null,
      daysLeft: entry ? daysLeft(entry) : null,
      fichasGrantedAt: entry ? (entry.fichasGrantedAt || null) : null
    };
  }
  function voicePackForSlot(slotKey) {
    var hit = SLOT_INDEX[slotKey];
    return hit ? hit.pack.id : null;
  }
  function slotInfo(slotKey) {
    var hit = SLOT_INDEX[slotKey];
    if (!hit) return null;
    return {
      key: slotKey,
      label: hit.slot.label,
      pack: hit.pack.id,
      packNome: hit.pack.nome,
      kelvin: !!hit.slot.kelvin,
      emBreve: !hit.slot.kelvin,
      owned: has(hit.pack.id)
    };
  }
  function getCatalog() {
    return CATALOG.map(function (p) {
      var st = packState(p.id);
      var kelvinCount = (p.slots || []).filter(function (s) { return s.kelvin; }).length;
      var breveCount = (p.slots || []).filter(function (s) { return !s.kelvin; }).length;
      return {
        id: p.id, nome: p.nome, emoji: p.emoji, tipo: p.tipo,
        precoCentavos: p.precoCentavos, precoLabel: p.precoLabel,
        tagline: p.tagline, incluiHoje: p.incluiHoje.slice(), emBreve: p.emBreve.slice(),
        nota: p.nota, duracaoDias: p.duracaoDias || null,
        fichas: p.fichas || 0, fichasDia: p.fichasDia || 0,
        kelvinSlots: kelvinCount, emBreveSlots: breveCount,
        falasHoje: p.falasHoje || 0, falasBreve: p.falasBreve || 0,
        slots: (p.slots || []).map(function (s) { return { key: s.key, label: s.label, kelvin: !!s.kelvin }; }),
        owned: st.owned, active: st.active, expiresAt: st.expiresAt,
        daysLeft: st.daysLeft, source: st.source
      };
    });
  }

  /* ============================================================
     UI — monta em #resenha-loja-mount. Painel em tela cheia com
     rolagem interna; voltar do celular fecha um passo por vez
     (history push por vista: grade → detalhe → Pix).
     ============================================================ */
  var ui = { mount: null, overlay: null, body: null, view: null, open: false, toastTimer: null };

  var CSS = [
    '.rl-launch{display:flex;align-items:center;gap:8px;min-height:44px;padding:8px 14px;border-radius:999px;border:1.5px solid rgba(255,217,59,.55);background:linear-gradient(180deg,rgba(255,217,59,.2),rgba(5,11,30,.55));color:#ffe082;font:700 14px Fredoka,system-ui,sans-serif;cursor:pointer;box-shadow:0 6px 14px rgba(0,0,0,.3)}',
    '.rl-launch .rl-badge{padding:2px 8px;border-radius:999px;background:linear-gradient(180deg,#fff176,#ffb300);color:#4e2a00;font-size:11px;font-weight:700}',
    '.rl-overlay{position:fixed;inset:0;z-index:60;display:flex;flex-direction:column;background:radial-gradient(120% 90% at 50% -10%,#16306b 0%,#0a1736 46%,#050b1e 100%);color:#fff;font-family:Fredoka,system-ui,sans-serif}',
    '.rl-overlay[hidden]{display:none}',
    '.rl-head{flex:none;display:flex;align-items:center;gap:10px;padding:12px 14px 8px}',
    '.rl-head h2{margin:0;font-size:22px;line-height:1.1;flex:1;text-shadow:0 2px 6px rgba(0,0,0,.5)}',
    '.rl-x{flex:none;width:44px;height:44px;border-radius:50%;border:1px solid rgba(255,255,255,.3);background:rgba(255,255,255,.1);color:#fff;font-size:22px;cursor:pointer}',
    '.rl-back{flex:none;min-width:44px;height:44px;padding:0 12px;border-radius:999px;border:1px solid rgba(255,255,255,.3);background:rgba(255,255,255,.1);color:#fff;font:700 14px Fredoka,system-ui,sans-serif;cursor:pointer}',
    '.rl-fichas{flex:none;padding:7px 12px;border-radius:999px;border:1px solid rgba(255,201,60,.55);background:rgba(5,11,30,.58);color:#ffe082;font-weight:700;font-size:13.5px;white-space:nowrap}',
    '.rl-scroll{flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:4px 14px calc(16px + env(safe-area-inset-bottom,0px))}',
    '.rl-sub{margin:0 2px 10px;color:#c9d9ff;font-size:13.5px;font-weight:500;line-height:1.35}',
    '.rl-grid{display:grid;grid-template-columns:1fr;gap:10px}',
    '@media (min-width:560px){.rl-grid{grid-template-columns:1fr 1fr}}',
    '@media (orientation:landscape) and (max-height:560px){.rl-grid{grid-template-columns:1fr 1fr 1fr}.rl-head{padding:8px 12px 4px}.rl-head h2{font-size:18px}}',
    '.rl-card{position:relative;text-align:left;border-radius:18px;border:1.5px solid rgba(255,255,255,.2);background:linear-gradient(160deg,rgba(255,179,0,.14),rgba(10,23,54,.75));padding:12px;color:#fff;font-family:inherit;cursor:pointer;min-height:44px}',
    '.rl-card.owned{border-color:rgba(255,235,59,.85)}',
    '.rl-card .rl-emoji{font-size:26px;line-height:1}',
    '.rl-card h3{margin:6px 0 2px;font-size:17px;line-height:1.12}',
    '.rl-card p{margin:0;color:rgba(255,255,255,.88);font-size:12.5px;font-weight:500;line-height:1.3}',
    '.rl-price{display:inline-block;margin-top:8px;padding:4px 10px;border-radius:999px;background:linear-gradient(180deg,#fff176,#ffb300);color:#3e2723;font-weight:700;font-size:14px}',
    '.rl-tag{display:inline-block;margin:8px 0 0 6px;padding:4px 9px;border-radius:999px;border:1px solid rgba(255,255,255,.3);color:#c9d9ff;font-size:11.5px;font-weight:700}',
    '.rl-owned-ribbon{position:absolute;top:10px;right:10px;padding:4px 10px;border-radius:999px;background:linear-gradient(180deg,#69db7c,#2b8a3e);border:1.5px solid rgba(255,255,255,.7);font-size:11.5px;font-weight:700;transform:rotate(2deg)}',
    '.rl-detail h3{margin:2px 0 4px;font-size:21px}',
    '.rl-sec{margin:14px 0 6px;font-size:13px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:#ffe082}',
    '.rl-list{margin:0;padding:0;list-style:none;display:grid;gap:6px}',
    '.rl-list li{padding:9px 11px;border-radius:12px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.13);font-size:13.5px;font-weight:500;line-height:1.35}',
    '.rl-list li.breve{opacity:.85;border-style:dashed}',
    '.rl-note{margin:12px 0 0;padding:10px 12px;border-radius:12px;background:rgba(255,179,0,.12);border:1px solid rgba(255,201,60,.4);font-size:13px;font-weight:500;line-height:1.4;color:#ffe9b0}',
    '.rl-actions{display:grid;gap:9px;margin-top:16px}',
    '.rl-btn{min-height:48px;padding:10px 16px;border-radius:15px;border:2px solid rgba(255,255,255,.62);background:linear-gradient(180deg,#fff176,#ffb300);color:#3e2723;font:700 16px Fredoka,system-ui,sans-serif;cursor:pointer;box-shadow:0 5px 0 #c77400}',
    '.rl-btn:active{transform:translateY(2px);box-shadow:0 2px 0 #c77400}',
    '.rl-btn.ghost{background:rgba(255,255,255,.08);color:#fff;border-color:rgba(255,255,255,.3);box-shadow:none}',
    '.rl-btn.test{background:linear-gradient(180deg,#b197fc,#7048e8);color:#fff}',
    '.rl-btn[disabled]{opacity:.55;cursor:not-allowed}',
    '.rl-state{margin-top:14px;padding:12px;border-radius:14px;border:1.5px solid rgba(105,219,124,.6);background:rgba(43,138,62,.18);font-size:14px;font-weight:600;line-height:1.4}',
    '.rl-pixbox{margin-top:14px;padding:14px;border-radius:14px;border:1.5px dashed rgba(255,201,60,.6);background:rgba(255,179,0,.1);font-size:14.5px;font-weight:600;line-height:1.45}',
    '.rl-toast{position:fixed;left:50%;bottom:calc(18px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:70;max-width:min(92vw,420px);padding:11px 16px;border-radius:14px;background:#10204a;border:1.5px solid rgba(255,217,59,.6);color:#fff;font:600 14px Fredoka,system-ui,sans-serif;text-align:center;box-shadow:0 12px 28px rgba(0,0,0,.5)}',
    '.rl-toast[hidden]{display:none}',
    'body.rl-lock{overflow:hidden}'
  ].join('\n');

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function toast(msg) {
    if (typeof document === 'undefined') return;
    var t = document.getElementById('rl-toast');
    if (!t) { t = el('div', 'rl-toast'); t.id = 'rl-toast'; document.body.appendChild(t); }
    t.textContent = msg; t.hidden = false;
    clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(function () { t.hidden = true; }, 3200);
  }
  function ownedLabel(st) {
    if (!st.owned) return null;
    if (!st.active) return 'VENCIDO';
    if (st.daysLeft != null) return 'ATIVO · ' + st.daysLeft + (st.daysLeft === 1 ? ' dia' : ' dias');
    return 'TEU ✓';
  }

  function renderGrid() {
    ui.view = { name: 'grid' };
    var b = ui.body; b.innerHTML = '';
    var head = el('div', 'rl-head');
    head.appendChild(el('h2', null, '🛒 Loja do Boteco'));
    var f = el('span', 'rl-fichas', '🪙 ' + getFichas() + ' fichas'); f.id = 'rl-fichas';
    head.appendChild(f);
    var x = el('button', 'rl-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Fechar a loja');
    x.addEventListener('click', closeViaHistory);
    head.appendChild(x);
    b.appendChild(head);
    var sc = el('div', 'rl-scroll');
    sc.appendChild(el('p', 'rl-sub', 'Pacotes de vozes do Corre, fichas e a carteirinha de sócio. Sem pegadinha: o card diz o que já tem hoje e o que ainda tá em breve.'));
    var grid = el('div', 'rl-grid');
    getCatalog().forEach(function (p) {
      var card = el('button', 'rl-card' + (p.active ? ' owned' : ''));
      card.type = 'button';
      card.setAttribute('data-pack', p.id);
      var ol = ownedLabel(packState(p.id));
      if (ol) card.appendChild(el('span', 'rl-owned-ribbon', ol));
      card.appendChild(el('div', 'rl-emoji', p.emoji));
      card.appendChild(el('h3', null, p.nome));
      card.appendChild(el('p', null, p.tagline));
      var row = el('div');
      row.appendChild(el('span', 'rl-price', p.precoLabel));
      if (p.tipo === 'vozes') {
        row.appendChild(el('span', 'rl-tag', '🎙️ ' + p.falasHoje + (p.falasHoje === 1 ? ' fala' : ' falas') + ' c/ áudio do Kelvin' + (p.falasBreve ? ' · ' + p.falasBreve + ' em breve' : '')));
      } else if (p.id === 'primeira-rodada') {
        row.appendChild(el('span', 'rl-tag', '🪙 200 fichas'));
      } else if (p.id === 'carteirinha') {
        var cs = carteirinhaState();
        row.appendChild(el('span', 'rl-tag', cs.active ? (cs.claimAvailable ? '🪙 20 fichas te esperando' : '🪙 fichas de hoje pegas ✓') : '🪙 20/dia'));
      }
      card.appendChild(row);
      card.addEventListener('click', function () { navTo({ name: 'detail', id: p.id }); });
      grid.appendChild(card);
    });
    sc.appendChild(grid);
    b.appendChild(sc);
  }

  function renderDetail(id) {
    var pack = null;
    getCatalog().forEach(function (p) { if (p.id === id) pack = p; });
    if (!pack) { renderGrid(); return; }
    ui.view = { name: 'detail', id: id };
    var st = packState(id);
    var b = ui.body; b.innerHTML = '';
    var head = el('div', 'rl-head');
    var back = el('button', 'rl-back', '← Loja'); back.type = 'button';
    back.addEventListener('click', closeViaHistory);
    head.appendChild(back);
    head.appendChild(el('h2', null, pack.emoji + ' ' + pack.nome));
    var f = el('span', 'rl-fichas', '🪙 ' + getFichas()); f.id = 'rl-fichas';
    head.appendChild(f);
    b.appendChild(head);
    var sc = el('div', 'rl-scroll');
    var det = el('div', 'rl-detail');
    det.appendChild(el('span', 'rl-price', pack.precoLabel));
    var ol = ownedLabel(st);
    if (ol) det.appendChild(el('span', 'rl-tag', ol + (st.source === 'teste' ? ' (teste)' : '')));
    det.appendChild(el('div', 'rl-sec', '✓ Inclui hoje'));
    var ul = el('ul', 'rl-list');
    pack.incluiHoje.forEach(function (t) { ul.appendChild(el('li', null, t)); });
    det.appendChild(ul);
    if (pack.emBreve.length) {
      det.appendChild(el('div', 'rl-sec', '🔜 Em breve (já entra no pacote)'));
      var ul2 = el('ul', 'rl-list');
      pack.emBreve.forEach(function (t) { ul2.appendChild(el('li', 'breve', t)); });
      det.appendChild(ul2);
    }
    det.appendChild(el('p', 'rl-note', pack.nota));
    var actions = el('div', 'rl-actions');
    if (st.active && id === 'carteirinha') {
      var cs = carteirinhaState();
      var claim = el('button', 'rl-btn', cs.claimAvailable ? '🪙 Pegar 20 fichas de hoje' : '✓ Fichas de hoje já pegas');
      claim.type = 'button'; claim.disabled = !cs.claimAvailable;
      claim.addEventListener('click', function () {
        var r = claimCarteirinhaDaily();
        if (r.ok) toast('🪙 +20 fichas! Saldo: ' + r.balance);
        else toast('Já pegaste hoje — volta amanhã 🍺');
        renderDetail(id);
      });
      actions.appendChild(claim);
      var renew = el('button', 'rl-btn ghost', 'Renovar por mais 30 dias — ' + pack.precoLabel);
      renew.type = 'button';
      renew.addEventListener('click', function () { navTo({ name: 'pix', id: id }); });
      actions.appendChild(renew);
    } else if (st.active) {
      det.appendChild(el('div', 'rl-state', id === 'primeira-rodada'
        ? '🍻 Tá valendo: sem intersticial por mais ' + st.daysLeft + (st.daysLeft === 1 ? ' dia' : ' dias') + ' e as 200 fichas já caíram na carteira.'
        : '✓ Esse conjunto é teu. No Corre, as falas dele aparecem agrupadas com o selo da loja.'));
    } else {
      if (st.owned && !st.active) det.appendChild(el('div', 'rl-state', '⏰ Esse pacote venceu. Compra de novo pra reativar.'));
      var buy = el('button', 'rl-btn', 'Comprar no Pix — ' + pack.precoLabel);
      buy.type = 'button';
      buy.addEventListener('click', function () { navTo({ name: 'pix', id: id }); });
      actions.appendChild(buy);
    }
    det.appendChild(actions);
    sc.appendChild(det);
    b.appendChild(sc);
  }

  function renderPix(id) {
    var pack = PACK_BY_ID[id];
    if (!pack) { renderGrid(); return; }
    ui.view = { name: 'pix', id: id };
    var b = ui.body; b.innerHTML = '';
    var head = el('div', 'rl-head');
    var back = el('button', 'rl-back', '← Voltar'); back.type = 'button';
    back.addEventListener('click', closeViaHistory);
    head.appendChild(back);
    head.appendChild(el('h2', null, '💸 Pagamento no Pix'));
    b.appendChild(head);
    var sc = el('div', 'rl-scroll');
    sc.appendChild(el('p', 'rl-sub', pack.emoji + ' ' + pack.nome + ' — ' + pack.precoLabel));
    var box = el('div', 'rl-pixbox');
    box.appendChild(el('div', null, '🔧 Pagamento Pix em breve — o Kelvin tá ligando o Mercado Pago.'));
    box.appendChild(el('div', null, 'Nenhuma cobrança agora. Assim que o Pix abrir, tu compra aqui mesmo e o pacote cai na hora.'));
    sc.appendChild(box);
    var actions = el('div', 'rl-actions');
    if (isTestMode()) {
      var tb = el('button', 'rl-btn test', 'Desbloquear p/ teste (TESTE)');
      tb.type = 'button';
      tb.addEventListener('click', function () {
        var r = grantTest(id);
        if (r.ok) {
          toast('🧪 Desbloqueado no TESTE' + (r.fichasGranted ? ' · +' + r.fichasGranted + ' fichas' : '') + ' — não é compra de verdade');
          /* consome a vista Pix: volta 1 passo pro detalhe (agora owned) */
          var hs = null;
          try { hs = history.state && history.state.resenhaLoja; } catch (e) {}
          if (hs && hs.name === 'pix') history.back();
          else renderDetail(id);
        } else toast('Não rolou o desbloqueio de teste 😕');
      });
      actions.appendChild(tb);
      actions.appendChild(el('p', 'rl-sub', 'Botão só do modo teste: libera o pacote pra conferir o fluxo, sem dinheiro de verdade.'));
    }
    var okb = el('button', 'rl-btn ghost', 'Entendi, volto depois');
    okb.type = 'button';
    okb.addEventListener('click', closeViaHistory);
    actions.appendChild(okb);
    sc.appendChild(actions);
    b.appendChild(sc);
  }

  function renderView(v) {
    if (!v || v.name === 'grid') renderGrid();
    else if (v.name === 'detail') renderDetail(v.id);
    else if (v.name === 'pix') renderPix(v.id);
    else renderGrid();
  }
  function renderDynamic() {
    if (typeof document === 'undefined' || !ui.overlay || ui.overlay.hidden) return;
    var f = document.getElementById('rl-fichas');
    if (f) f.textContent = '🪙 ' + getFichas() + (ui.view && ui.view.name === 'grid' ? ' fichas' : '');
    renderLaunchBadge();
  }
  function renderLaunchBadge() {
    var bd = document.getElementById('rl-launch-badge');
    if (!bd) return;
    var cs = carteirinhaState();
    bd.hidden = !cs.active;
    bd.textContent = cs.active ? ('🎫 ' + cs.daysLeft + 'd') : '';
  }

  /* histórico: 1 push por vista; voltar fecha um passo por vez */
  function navTo(v) {
    try { history.pushState({ resenhaLoja: v }, ''); } catch (e) {}
    renderView(v);
  }
  function navReplace(v) {
    try { history.replaceState({ resenhaLoja: v }, ''); } catch (e) {}
    renderView(v);
  }
  function closeViaHistory() {
    try {
      if (history.state && history.state.resenhaLoja) { history.back(); return; }
    } catch (e) {}
    hideOverlay();
  }
  function onPopState(e) {
    var st = e && e.state;
    if (st && st.resenhaLoja) {
      if (!ui.open) showOverlay(false);
      renderView(st.resenhaLoja);
    } else if (ui.open) {
      hideOverlay();
    }
  }
  function showOverlay(push) {
    if (!ui.overlay) buildUI();
    ui.overlay.hidden = false;
    ui.open = true;
    document.body.classList.add('rl-lock');
    if (push) navTo({ name: 'grid' }); else renderView(ui.view || { name: 'grid' });
  }
  function hideOverlay() {
    if (ui.overlay) ui.overlay.hidden = true;
    ui.open = false;
    if (typeof document !== 'undefined') document.body.classList.remove('rl-lock');
  }
  function open(packId) {
    if (typeof document === 'undefined') return;
    if (!ui.overlay) buildUI();
    ui.overlay.hidden = false;
    ui.open = true;
    document.body.classList.add('rl-lock');
    if (packId && PACK_BY_ID[packId]) navTo({ name: 'detail', id: packId });
    else navTo({ name: 'grid' });
  }
  function close() { closeViaHistory(); }

  function buildUI() {
    if (typeof document === 'undefined') return;
    if (!document.getElementById('rl-style')) {
      var st = el('style'); st.id = 'rl-style'; st.textContent = CSS;
      document.head.appendChild(st);
    }
    var mount = document.getElementById('resenha-loja-mount');
    if (mount && !mount.querySelector('.rl-launch')) {
      var btn = el('button', 'rl-launch');
      btn.type = 'button';
      btn.appendChild(el('span', null, '🛒 Loja do Boteco'));
      var bd = el('span', 'rl-badge'); bd.id = 'rl-launch-badge'; bd.hidden = true;
      btn.appendChild(bd);
      btn.addEventListener('click', function () { open(); });
      mount.appendChild(btn);
    }
    if (!ui.overlay) {
      var ov = el('div', 'rl-overlay'); ov.id = 'resenha-loja-overlay'; ov.hidden = true;
      ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-label', 'Loja do Boteco');
      var body = el('div'); body.style.display = 'contents';
      ov.appendChild(body);
      document.body.appendChild(ov);
      ui.overlay = ov; ui.body = body;
      root.addEventListener('popstate', onPopState);
    }
    renderLaunchBadge();
  }

  /* ---------- boot (navegador) ---------- */
  if (typeof document !== 'undefined') {
    try {
      if (isTestMode() && root.location && /[?&]debugdate=(\d{4}-\d{2}-\d{2})/.test(root.location.search || '')) {
        var m = /[?&]debugdate=(\d{4}-\d{2}-\d{2})/.exec(root.location.search);
        var p = m[1].split('-');
        /* meio-dia de Fortaleza = 15:00 UTC */
        root.__RESENHA_DEBUG_NOW__ = Date.UTC(+p[0], +p[1] - 1, +p[2], 15, 0, 0);
      }
    } catch (e) {}
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildUI);
    else buildUI();
  }

  var api = {
    catalog: getCatalog,
    has: has,
    hasNoInterstitial: function () { return has('sem-intersticial'); },
    noInterstitialUntil: noInterstitialUntil,
    grantTest: grantTest,
    grant: grant, /* uso interno/futuro (webhook Pix) — ver PIX-REMAINDER.md */
    packState: packState,
    claimCarteirinhaDaily: claimCarteirinhaDaily,
    carteirinhaState: carteirinhaState,
    badge: function () { return carteirinhaState().active ? 'carteirinha' : null; },
    voicePackForSlot: voicePackForSlot,
    slotInfo: slotInfo,
    getFichas: getFichas,
    todayKey: todayKey,
    isTestMode: isTestMode,
    open: open,
    close: close,
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    _entitlements: loadEnt,
    _CATALOG: CATALOG
  };
  root.ResenhaLoja = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
