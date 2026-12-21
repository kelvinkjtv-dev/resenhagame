/* ============================================================
   RESENHA GAMES — Anúncios + Fichas (Fase 1 da monetização,
   evolução 2026-12-20: caps rígidos + escalonamento)
   ------------------------------------------------------------
   O ID REAL DO ADSENSE DO KELVIN JÁ ESTÁ LIGADO (pubId abaixo).
   O testMode continua true de propósito: o site ainda está
   em revisão no AdSense. Enquanto testMode estiver true, o
   Google mostra anúncios DE TESTE (não pagam nada) e, se nem
   o teste carregar, aparece uma telinha "ANÚNCIO DE TESTE"
   de 3 segundos só pra testar o fluxo de recompensa.
   testMode SÓ vira false depois que:
   1) o AdSense aprovar o site resenhagame.vercel.app; e
   2) o H5 Games Ads estiver ativo na conta.
   Aí a Joia troca testMode pra false num PR rapidinho.
   O overlay de teste é ESTRITAMENTE gated: fakeTestAd() só
   roda com CONFIG.testMode === true (checagem dentro dela).

   ============================================================
   CAPS (tetos) — contrato da SPEC 2026-12-20, documentados:
   ------------------------------------------------------------
   REWARDED (premiado, sempre opt-in do jogador):
   - máx. 6 por SESSÃO (sessão = aba aberta; contador em
     sessionStorage, sobrevive à navegação hub<->jogo na aba)
   - máx. 20 por DIA (dia em America/Fortaleza)
   - contador só sobe quando a recompensa é entregue
     (adViewed / overlay de teste concluído); anúncio
     fechado, falhado ou sem fill NÃO consome o teto.
   - recompensa SÓ em adViewed. Fechou antes = sem prêmio.

   INTERSTICIAL (nunca opt-in, por isso o teto é duro):
   - máx. 2 por sessão
   - só em QUEBRA NATURAL: fim de fase/partida (tela de
     resultado, voltando ao menu/hub). Exige 2 quebras
     naturais registradas (levelCompleted/noteResult) desde
     o último intersticial daquele jogo — nunca no meio
     da ação.
   - nunca nos primeiros 60s da sessão (sessão = aba;
     o relógio da sessão fica em sessionStorage, então
     trocar de página dentro da aba não zera os 60s)
   - nunca 2 seguidos: mínimo de 120s entre um e outro
     (antes eram 90s; a SPEC subiu pra 120s)
   - nunca dentro de partida ONLINE (setOnlineMatch(true)
     ou opts.online === true bloqueiam)
   - nunca após a 1ª derrota seguida: só após vitória ou
     após a 2ª derrota seguida (noteResult alimenta a
     sequência; levelCompleted conta como vitória)
   - pagante NÃO vê intersticial: entitlement ativo
     "sem-intersticial" (Carteirinha do Boteco ativa ou
     Primeira Rodada dentro da validade) zera o formato.
     Leitura defensiva de localStorage resenha_entitlements.

   ESCALONAMENTO (valor sobe, teto desce):
   - hubFichasOffer(): 15 -> 25 -> 40 fichas no dia,
     máx. 3 usos/dia (substitui o +15 fixo 5x/dia do hub)
   - doubleLevelReward(stars): +stars*2 fichas via
     rewarded "double-reward", 1x por fase concluída
   - revive: 1º revive da tentativa = fichas OU anúncio
     (jogador escolhe); 2º revive = SÓ anúncio. Teto de
     2 revives por tentativa (limite atual dos jogos).

   COMPATIBILIDADE: toda a API antiga continua igual
   (ResenhaAds.rewarded/interstitial/levelCompleted/
   offerReward/fichasButton/toast/isTestMode/config e
   window.Fichas.get/add/spend/dailyCount/bumpDaily/
   awardStars). rewarded() agora TAMBÉM devolve Promise
   {ok, reason} além dos callbacks antigos. Placements
   antigos dos jogos (boliche-dourada, sinuca-retry,
   defende-vida, xixi-cerveja, corre-revive, *-fichas)
   continuam aceitos e mapeados pros canônicos da SPEC.
   ============================================================ */
(function () {
  'use strict';

  var CONFIG = {
    pubId: 'ca-pub-4462851348640156', // ID de editor do Kelvin (AdSense)
    testMode: true                    // vira false só após aprovação do site + H5 Games Ads
  };

  /* Tetos da SPEC — uma fonte só, exportada em ResenhaAds.CAPS */
  var CAPS = {
    rewardedSession: 6,          // rewarded máx. por sessão (aba)
    rewardedDaily: 20,           // rewarded máx. por dia (Fortaleza)
    interstitialSession: 2,      // intersticial máx. por sessão
    interstitialMinSessionMs: 60000,   // nada nos primeiros 60s
    interstitialMinGapMs: 120000,      // mínimo de 120s entre intersticiais
    interstitialMinBreaks: 2,    // 2 quebras naturais desde o último
    hubFichasAmounts: [15, 25, 40],    // escalonamento do hub (3/dia)
    reviveMaxPerAttempt: 2       // teto atual dos jogos
  };

  /* Placements canônicos da SPEC */
  var PLACEMENTS = ['revive', 'double-reward', 'extra-ball', 'extra-shot',
    'extra-life', 'beer', 'hub-fichas', 'double-login', 'mission-boost'];
  /* Placements legados dos jogos -> canônico (stats guardam o nome
     original pra não quebrar o painel do hub, que soma tudo) */
  var PLACEMENT_ALIAS = {
    'corre-revive': 'revive',
    'boliche-dourada': 'extra-ball',
    'sinuca-retry': 'extra-shot',
    'defende-vida': 'extra-life',
    'xixi-cerveja': 'beer',
    'domino-fichas': 'hub-fichas',
    'uno-fichas': 'hub-fichas',
    'sinuca-fichas': 'hub-fichas'
  };
  function canonicalPlacement(p) { return PLACEMENT_ALIAS[p] || p; }

  var adReady = false;
  var scriptFailed = false;

  /* ---------- carregamento do SDK H5 Games Ads ---------- */
  window.adsbygoogle = window.adsbygoogle || [];
  function adBreak(o) { window.adsbygoogle.push(o); }
  function adConfig(o) { window.adsbygoogle.push(o); }

  (function loadSdk() {
    try {
      var s = document.createElement('script');
      s.async = true;
      s.crossOrigin = 'anonymous';
      if (CONFIG.testMode) s.setAttribute('data-adbreak-test', 'on');
      s.setAttribute('data-ad-frequency-hint', '30s');
      s.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + CONFIG.pubId;
      s.onerror = function () { scriptFailed = true; };
      document.head.appendChild(s);
      adConfig({
        preloadAdBreaks: 'on',
        sound: 'on',
        onReady: function () { adReady = true; }
      });
    } catch (e) { scriptFailed = true; }
  })();

  /* ---------- utilidades de armazenamento ---------- */
  function lsGet(key, fallback) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
    catch (e) { return fallback; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function ssGet(key, fallback) {
    try { var v = sessionStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
    catch (e) { return fallback; }
  }
  function ssSet(key, value) {
    try { sessionStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  /* Dia em America/Fortaleza (mesmo relógio do ResenhaRetention),
     com fallback pro relógio do aparelho se Intl falhar. */
  function todayStr() {
    var d = new Date();
    try {
      var parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(d);
      var y = '', m = '', dd = '';
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].type === 'year') y = parts[i].value;
        if (parts[i].type === 'month') m = parts[i].value;
        if (parts[i].type === 'day') dd = parts[i].value;
      }
      if (y && m && dd) return y + '-' + m + '-' + dd;
    } catch (e) {}
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  }

  /* Promise com fallback simples (webview antiga sem Promise nativa) */
  function deferred() {
    if (typeof Promise !== 'undefined') {
      var res;
      var p = new Promise(function (r) { res = r; });
      return { promise: p, resolve: res };
    }
    var cbs = [], val, done = false;
    var shim = {
      then: function (fn) {
        if (done) { try { fn(val); } catch (e) {} } else cbs.push(fn);
        return shim;
      },
      catch: function () { return shim; }
    };
    return {
      promise: shim,
      resolve: function (v) {
        if (done) return; done = true; val = v;
        for (var i = 0; i < cbs.length; i++) { try { cbs[i](v); } catch (e) {} }
      }
    };
  }

  /* ============================================================
     SESSÃO (aba aberta) — sessionStorage resenha_ads_session:
     {startedAt, rewarded, interstitials, onlineMatch}
     Navegar hub->jogo na mesma aba mantém a sessão (e os
     tetos). Fechar a aba zera. É o que a SPEC chama de sessão.
     ============================================================ */
  function sessionState() {
    var s = ssGet('resenha_ads_session', null);
    if (!s || typeof s.startedAt !== 'number') {
      s = { startedAt: Date.now(), rewarded: 0, interstitials: 0, onlineMatch: false };
      ssSet('resenha_ads_session', s);
    }
    if (typeof s.rewarded !== 'number') s.rewarded = 0;
    if (typeof s.interstitials !== 'number') s.interstitials = 0;
    return s;
  }
  function sessionSave(s) { ssSet('resenha_ads_session', s); }
  var sessionStart = sessionState().startedAt;
  /* Nova página = nenhuma partida online em andamento NESTA página:
     limpa um onlineMatch velho (jogador saiu da sala por reload/
     navegação do navegador, sem o fluxo de sair). Sem isso o flag
     sobrevivia na aba e suprimia intersticial em jogo solo depois.
     Quem entra numa sala chama setOnlineMatch(true) de novo no
     lobby (inclusive no rejoin), então o reset de boot é seguro. */
  (function () {
    var s0 = sessionState();
    if (s0.onlineMatch) { s0.onlineMatch = false; sessionSave(s0); }
  })();

  /* ---------- estatísticas locais (só neste aparelho) ---------- */
  /* Formato antigo mantido + campos novos da SPEC:
     sessionRewarded, dailyRewarded (+ dailyRewardedDate,
     sessionInterstitials). O painel do hub lê rewarded{} e
     interstitials, que continuam existindo do mesmo jeito. */
  function stats() {
    var st = lsGet('resenha_ads_stats', null) || {};
    if (!st.rewarded || typeof st.rewarded !== 'object') st.rewarded = {};
    if (typeof st.interstitials !== 'number') st.interstitials = 0;
    var s = sessionState();
    st.sessionRewarded = s.rewarded;
    st.sessionInterstitials = s.interstitials;
    if (st.dailyRewardedDate !== todayStr()) { st.dailyRewarded = 0; st.dailyRewardedDate = todayStr(); }
    if (typeof st.dailyRewarded !== 'number') st.dailyRewarded = 0;
    return st;
  }
  function bumpStat(fn) {
    var st = stats();
    fn(st);
    lsSet('resenha_ads_stats', st);
  }

  /* ============================================================
     FICHAS — moeda do jogo (ganha jogando/anúncio, nunca compra
     nesta fase). Carteira ÚNICA resenha_fichas, compartilhada
     entre hub e jogos. Retention e Loja usam addFichas/getFichas
     daqui — ninguém duplica carteira.
     ============================================================ */
  var Fichas = {
    get: function () {
      return lsGet('resenha_fichas', { balance: 0, totalEarned: 0, totalSpent: 0 }).balance;
    },
    add: function (n, reason) {
      if (!n || n <= 0) return Fichas.get();
      var w = lsGet('resenha_fichas', { balance: 0, totalEarned: 0, totalSpent: 0 });
      w.balance += n; w.totalEarned += n;
      lsSet('resenha_fichas', w);
      Fichas._emit(reason);
      return w.balance;
    },
    spend: function (n, reason) {
      var w = lsGet('resenha_fichas', { balance: 0, totalEarned: 0, totalSpent: 0 });
      if (w.balance < n) return false;
      w.balance -= n; w.totalSpent += n;
      lsSet('resenha_fichas', w);
      Fichas._emit(reason);
      return true;
    },
    _emit: function (reason) {
      try {
        window.dispatchEvent(new CustomEvent('resenha-fichas', {
          detail: { balance: Fichas.get(), reason: reason || '' }
        }));
      } catch (e) {}
    },
    /* contador diário (ex.: limite de anúncios premiados por dia) */
    dailyCount: function (key) {
      var d = lsGet('resenha_fichas_daily', { date: '', counts: {} });
      if (d.date !== todayStr()) return 0;
      return d.counts[key] || 0;
    },
    bumpDaily: function (key) {
      var d = lsGet('resenha_fichas_daily', { date: '', counts: {} });
      if (d.date !== todayStr()) d = { date: todayStr(), counts: {} };
      d.counts[key] = (d.counts[key] || 0) + 1;
      lsSet('resenha_fichas_daily', d);
      return d.counts[key];
    },
    /* 2 fichas por estrela NOVA conquistada numa fase (só o delta) */
    awardStars: function (game, levelKey, stars) {
      var all = lsGet('resenha_fichas_stars', {});
      var k = game + ':' + levelKey;
      var prev = all[k] || 0;
      if (stars > prev) {
        all[k] = stars;
        lsSet('resenha_fichas_stars', all);
        return Fichas.add((stars - prev) * 2, 'estrelas');
      }
      return 0;
    }
  };

  /* ---------- toast simples ---------- */
  function toast(msg) {
    try {
      var t = document.createElement('div');
      t.textContent = msg;
      t.style.cssText = 'position:fixed;left:50%;bottom:84px;transform:translateX(-50%);' +
        'background:#141021;color:#fff;border:2px solid #ffc93c;border-radius:14px;' +
        'padding:10px 16px;font:700 15px system-ui,sans-serif;z-index:99999;max-width:88vw;' +
        'text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.5)';
      document.body.appendChild(t);
      setTimeout(function () { t.remove(); }, 3400);
    } catch (e) {}
  }

  /* ---------- anúncio falso SÓ em testMode (sem SDK) ---------- */
  function fakeTestAd(onReward, onFail) {
    /* Gate estrito: fora de testMode isto NUNCA roda. */
    if (!CONFIG.testMode) { onFail('indisponivel'); return; }
    var ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;background:#0a1736;color:#fff;z-index:100000;' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;' +
      'font:700 18px system-ui,sans-serif;text-align:center;padding:20px';
    ov.innerHTML = '<div style="font-size:44px">🎬</div>' +
      '<div>ANÚNCIO DE TESTE</div>' +
      '<div style="font-weight:400;font-size:14px;opacity:.85">O site está em revisão no AdSense.<br>Isso aqui é só pra testar a recompensa.</div>' +
      '<div id="ra-count" style="font-size:30px;color:#ffc93c">3</div>';
    document.body.appendChild(ov);
    var n = 3;
    var iv = setInterval(function () {
      n--;
      var c = ov.querySelector('#ra-count');
      if (c) c.textContent = n;
      if (n <= 0) {
        clearInterval(iv);
        ov.remove();
        onReward();
      }
    }, 1000);
  }

  /* ============================================================
     CAPS DO REWARDED — checagem ANTES de pedir o anúncio.
     canRewarded() -> {ok, reason, sessionLeft, dailyLeft}
     reason: 'limite-sessao' | 'limite-dia' | 'ok'
     ============================================================ */
  /* Rewarded em andamento reserva capacidade: sem isso, toques
     repetidos antes da 1a recompensa cair passavam todos no teto
     (contador so sobe na entrega) e creditavam varias vezes.
     A reserva do teto DIARIO e compartilhada entre abas via
     localStorage (dailyRewarded vive la): com 1 vaga no dia e 2
     abas abertas, so uma reserva a vaga; a outra espera. A reserva
     tem TTL + heartbeat pra nao travar o dia se uma aba morrer. */
  var rewardedInFlight = 0;
  var rewardedLockHeld = false;
  var rewardedReservationId = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  var rewardedReservationTs = 0;
  /* Uma chave POR ABA (prefixo + id): chave unica era sobrescrita na
     corrida entre abas e as duas se viam donas. Com chave por aba,
     cada uma escreve a sua e depois varre as chaves: a vencedora e
     a de menor (ts, id) — deterministico mesmo sem Web Locks,
     porque a escrita no localStorage e visivel na hora pras outras
     abas: quem escreve depois ve a chave anterior na varredura, e
     quem escreveu antes ve a posterior e compara o ts. */
  var REWARDED_RESERVATION_PREFIX = 'resenha_ads_rewarded_reservation:';
  var REWARDED_RESERVATION_LEGACY_KEY = 'resenha_ads_rewarded_reservation';
  var REWARDED_RESERVATION_TTL_MS = 180000;
  function lsRemove(key) {
    try { localStorage.removeItem(key); } catch (e) {}
  }
  function listRewardedReservations() {
    var out = [];
    var now = Date.now();
    try {
      var legacy = lsGet(REWARDED_RESERVATION_LEGACY_KEY, null);
      if (legacy && typeof legacy.expiresAt === 'number' && legacy.expiresAt > now) {
        out.push({ id: legacy.id || 'legacy', ts: 0, state: 'active', expiresAt: legacy.expiresAt });
      }
      var keys = [];
      if (typeof localStorage.key === 'function' && typeof localStorage.length === 'number') {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (k && k.indexOf(REWARDED_RESERVATION_PREFIX) === 0) keys.push(k);
        }
      } else {
        /* ambiente sem enumeracao (harness): le a propria chave */
        keys.push(REWARDED_RESERVATION_PREFIX + rewardedReservationId);
      }
      keys.forEach(function (k) {
        var r = lsGet(k, null);
        if (r && typeof r.expiresAt === 'number' && r.expiresAt > now) {
          out.push({ id: r.id, ts: typeof r.ts === 'number' ? r.ts : 0, state: r.state === 'active' ? 'active' : 'pending', expiresAt: r.expiresAt });
        } else {
          lsRemove(k);
        }
      });
    } catch (e) {}
    return out;
  }
  function foreignRewardedReservations() {
    return listRewardedReservations().filter(function (r) { return r.id !== rewardedReservationId; });
  }
  /* Arbitragem em 2 fases (sem timer, vale com ou sem Web Locks):
     escreve 'pending', varre, marca 'active', varre de novo. Uma
     reserva 'active' com ts <= o meu sempre me derrota; entre
     'pending', vence o menor (ts, id). Assim nenhuma aba destrona
     outra que ja passou da arbitragem, nem no mesmo milissegundo:
     quem marcou 'active' so perde pra outro 'active' mais antigo,
     e quem chega depois encontra o 'active' na 1a varredura. */
  function writeRewardedPending() {
    rewardedReservationTs = Date.now();
    lsSet(REWARDED_RESERVATION_PREFIX + rewardedReservationId, {
      id: rewardedReservationId, ts: rewardedReservationTs, state: 'pending',
      expiresAt: rewardedReservationTs + REWARDED_RESERVATION_TTL_MS
    });
  }
  function arbitrateRewardedReservation() {
    var myKey = REWARDED_RESERVATION_PREFIX + rewardedReservationId;
    var myTs = rewardedReservationTs;
    var myId = String(rewardedReservationId);
    var list = foreignRewardedReservations();
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (r.state === 'active' && r.ts <= myTs) { lsRemove(myKey); return false; }
      if (r.state !== 'active' && (r.ts < myTs || (r.ts === myTs && String(r.id) < myId))) { lsRemove(myKey); return false; }
    }
    lsSet(myKey, { id: rewardedReservationId, ts: myTs, state: 'active', expiresAt: myTs + REWARDED_RESERVATION_TTL_MS });
    list = foreignRewardedReservations();
    for (var j = 0; j < list.length; j++) {
      var r2 = list[j];
      if (r2.state === 'active' && (r2.ts < myTs || (r2.ts === myTs && String(r2.id) < myId))) { lsRemove(myKey); return false; }
    }
    return true;
  }
  function releaseRewardedReservation() {
    lsRemove(REWARDED_RESERVATION_PREFIX + rewardedReservationId);
  }
  function canRewarded() {
    var s = sessionState();
    var st = stats();
    var sessionLeft = Math.max(0, CAPS.rewardedSession - s.rewarded - rewardedInFlight);
    /* cada reserva ativa de outra aba consome 1 vaga do teto diario */
    var dailyReserved = foreignRewardedReservations().length;
    var dailyLeft = Math.max(0, CAPS.rewardedDaily - st.dailyRewarded - dailyReserved);
    if (sessionLeft <= 0) return { ok: false, reason: 'limite-sessao', sessionLeft: 0, dailyLeft: dailyLeft };
    if (dailyLeft <= 0) return { ok: false, reason: 'limite-dia', sessionLeft: sessionLeft, dailyLeft: 0 };
    return { ok: true, reason: 'ok', sessionLeft: sessionLeft, dailyLeft: dailyLeft };
  }
  function countRewardedDone(placement) {
    var s = sessionState();
    s.rewarded++;
    sessionSave(s);
    bumpStat(function (st) {
      st.rewarded[placement] = st.rewarded[placement] || { req: 0, done: 0 };
      st.rewarded[placement].done++;
      st.dailyRewarded = (st.dailyRewarded || 0) + 1;
      st.sessionRewarded = s.rewarded;
    });
  }

  /* ============================================================
     ANÚNCIO PREMIADO — recompensa SÓ quando o anúncio termina
     (adViewed). Fechou antes ou falhou = sem recompensa.
     API nova: rewarded(placement) -> Promise<{ok, reason, placement}>
     API antiga (callbacks) continua funcionando junto.
     reasons de falha: 'limite-sessao', 'limite-dia', 'fechado',
     'indisponivel', 'timeout', 'erro', ou o breakStatus do H5.
     ============================================================ */
  function rewarded(placement, onReward, onFail) {
    onReward = onReward || function () {};
    onFail = onFail || function () {};
    var d = deferred();
    var settled = false;
    var reserved = false;
    var heartbeat = null;
    function release() {
      if (!reserved) return;
      reserved = false; rewardedInFlight--;
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
      releaseRewardedReservation();
    }
    function reward() {
      if (settled) return; settled = true;
      release();
      countRewardedDone(placement);
      try { onReward(); } catch (e) {}
      d.resolve({ ok: true, reason: 'ok', placement: placement });
    }
    function fail(reason) {
      if (settled) return; settled = true;
      release();
      reason = reason || 'indisponivel';
      try { onFail(reason); } catch (e) {}
      d.resolve({ ok: false, reason: reason, placement: placement });
    }

    /* Um rewarded por vez: pedido concorrente (toque repetido no
       botao enquanto o anuncio roda) nao empilha nem fura o teto. */
    if (rewardedInFlight > 0) { fail('em-andamento'); return d.promise; }
    rewardedLockHeld = false;

    function startRewarded() {
    /* Teto antes de qualquer pedido: nem chama o SDK. */
    var gate = canRewarded();
    if (!gate.ok) { fail(gate.reason); return; }
    /* Reserva a vaga diaria entre abas; outra aba com anuncio
       rodando segura a reserva e esta espera (em-andamento).
       Com Web Locks a trava ja exclui as outras abas; sem locks,
       espera um settle assincrono pra escrita alheia ficar visivel
       (o cache de localStorage por renderer atrasa a visibilidade,
       e busy-wait bloquearia justamente a atualizacao do cache). */
    writeRewardedPending();
    reserved = true; rewardedInFlight++;
    function proceedRewarded() {
      if (settled) return;
      if (!arbitrateRewardedReservation()) { fail('em-andamento'); return; }
      try {
        heartbeat = setInterval(function () {
          if (reserved) lsSet(REWARDED_RESERVATION_PREFIX + rewardedReservationId, { id: rewardedReservationId, ts: rewardedReservationTs, state: 'active', expiresAt: Date.now() + REWARDED_RESERVATION_TTL_MS });
        }, 30000);
      } catch (e) {}
      startRewardedAd();
    }
    var hasEnum = false;
    try { hasEnum = typeof localStorage.key === 'function' && typeof localStorage.length === 'number'; } catch (e) {}
    if (!rewardedLockHeld && hasEnum) {
      setTimeout(proceedRewarded, 80);
      return;
    }
    proceedRewarded();
  }
  function startRewardedAd() {

    bumpStat(function (st) {
      st.rewarded[placement] = st.rewarded[placement] || { req: 0, done: 0 };
      st.rewarded[placement].req++;
    });

    if (scriptFailed || (!adReady && CONFIG.testMode && CONFIG.pubId.indexOf('XXXX') >= 0)) {
      if (CONFIG.testMode) { fakeTestAd(reward, fail); return d.promise; }
      fail('indisponivel'); return d.promise;
    }

    var timer = setTimeout(function () {
      if (CONFIG.testMode) { fakeTestAd(reward, fail); }
      else fail('timeout');
    }, 12000);

    try {
      adBreak({
        type: 'reward',
        name: placement,
        beforeReward: function (showAdFn) { clearTimeout(timer); showAdFn(); },
        adViewed: function () { clearTimeout(timer); reward(); },
        adDismissed: function () { clearTimeout(timer); fail('fechado'); },
        adBreakDone: function (info) {
          clearTimeout(timer);
          if (!settled) {
            var st = info && info.breakStatus;
            if (st === 'viewed') reward();
            else if (CONFIG.testMode && (st === 'notReady' || st === 'noAdPreloaded' || st === 'error')) fakeTestAd(reward, fail);
            else fail(st || 'indisponivel');
          }
        }
      });
    } catch (e) {
      clearTimeout(timer);
      if (CONFIG.testMode) fakeTestAd(reward, fail); else fail('erro');
    }
    } /* fim startRewardedAd */

    /* Trava entre abas (Web Locks) quando disponivel: so uma aba
       roda rewarded por vez, sem janela de corrida na reserva do
       localStorage. Sem Web Locks, a reserva com TTL acima segura. */
    var locksApi = null;
    try {
      if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') locksApi = navigator.locks;
    } catch (e) {}
    if (locksApi) {
      try {
        locksApi.request('resenha-ads-rewarded', { ifAvailable: true }, function (lock) {
          if (!lock) { fail('em-andamento'); return null; }
          rewardedLockHeld = true;
          startRewarded();
          return new Promise(function (res) { d.promise.then(res); });
        }).catch(function () { if (!settled && !reserved) startRewarded(); });
      } catch (e) { startRewarded(); }
    } else {
      startRewarded();
    }
    return d.promise;
  }

  /* ============================================================
     ENTITLEMENT "sem intersticial" — leitura defensiva de
     resenha_entitlements (formato da Loja: {packs:{id:
     {ownedAt, source, expiresAt}}}). Carteirinha ativa e
     Primeira Rodada dentro da validade derivam
     "sem-intersticial". Qualquer formato estranho = sem
     entitlement (nunca quebra, nunca libera por acidente
     de parse: só libera com pack presente e não expirado).
     ============================================================ */
  function packActive(pack) {
    if (!pack) return false;
    if (pack === true) return true;
    if (typeof pack !== 'object') return false;
    if (pack.expiresAt == null) return true;
    var exp = typeof pack.expiresAt === 'number' ? pack.expiresAt : Date.parse(pack.expiresAt);
    return isFinite(exp) && exp > Date.now();
  }
  function hasEntitlement(id) {
    try {
      if (window.ResenhaLoja && typeof window.ResenhaLoja.has === 'function') {
        if (window.ResenhaLoja.has(id)) return true;
      }
    } catch (e) {}
    try {
      var ent = lsGet('resenha_entitlements', null);
      if (!ent || typeof ent !== 'object') return false;
      var packs = ent.packs && typeof ent.packs === 'object' ? ent.packs : ent;
      return packActive(packs[id]);
    } catch (e) { return false; }
  }
  function hasNoInterstitial() {
    return hasEntitlement('sem-intersticial') ||
      hasEntitlement('carteirinha') ||
      hasEntitlement('primeira-rodada');
  }

  /* ============================================================
     INTERSTICIAL — tetos rígidos (ver cabeçalho):
     - máx. 2/sessão · só em quebra natural (2 quebras desde
       o último) · nada nos primeiros 60s da sessão ·
       mínimo de 120s entre um e outro · nunca em partida
       online · nunca após a 1ª derrota seguida · zero pra
       quem tem entitlement sem-intersticial.
     Estado em resenha_ads_caps (formato antigo + campos
     novos): {lastShown, levels:{jogo:quebras},
     lossStreak:{jogo:n}, lastResult:{jogo:'win'|'loss'},
     completions:{jogo:nivel:contagem}}
     ============================================================ */
  function caps() {
    var c = lsGet('resenha_ads_caps', null) || {};
    if (typeof c.lastShown !== 'number') c.lastShown = 0;
    if (!c.levels || typeof c.levels !== 'object') c.levels = {};
    if (!c.lossStreak || typeof c.lossStreak !== 'object') c.lossStreak = {};
    if (!c.lastResult || typeof c.lastResult !== 'object') c.lastResult = {};
    if (!c.completions || typeof c.completions !== 'object') c.completions = {};
    return c;
  }
  function capsSave(c) { lsSet('resenha_ads_caps', c); }

  /* Vitória em fase/partida. Assinatura antiga: levelCompleted(game).
     Nova: levelCompleted(game, levelKey) também numera a conclusão
     (token do doubleLevelReward). Conta como quebra natural e
     zera a sequência de derrotas. */
  function levelCompleted(game, levelKey) {
    var c = caps();
    c.levels[game] = (c.levels[game] || 0) + 1;
    c.lossStreak[game] = 0;
    c.lastResult[game] = 'win';
    if (levelKey != null) {
      var k = game + ':' + levelKey;
      c.completions[k] = (c.completions[k] || 0) + 1;
    }
    capsSave(c);
  }

  /* Resultado qualquer (vitória ou derrota) — alimenta a regra
     "nunca após a 1ª derrota seguida". Jogos chamam na tela de
     derrota: noteResult(game, false). Vitória = levelCompleted. */
  function noteResult(game, won, levelKey) {
    if (won) { levelCompleted(game, levelKey); return; }
    var c = caps();
    c.levels[game] = (c.levels[game] || 0) + 1; // derrota também é quebra natural
    c.lossStreak[game] = (c.lossStreak[game] || 0) + 1;
    c.lastResult[game] = 'loss';
    capsSave(c);
  }

  /* Partida online em andamento: intersticial proibido. Os jogos
     online chamam setOnlineMatch(true) ao entrar na sala/partida
     e setOnlineMatch(false) ao sair pro menu. */
  function setOnlineMatch(on) {
    var s = sessionState();
    s.onlineMatch = !!on;
    sessionSave(s);
  }
  /* Saindo da página (navegação/reload/fechar), a partida online
     desta página acabou: limpa o flag pra próxima página da aba
     não herdar um "online" velho. O boot acima reforça o reset. */
  try {
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('pagehide', function () { setOnlineMatch(false); });
    }
  } catch (e) {}
  function inOnlineMatch(opts) {
    if (opts && opts.online === true) return true;
    if (opts && opts.online === false) return false;
    return !!sessionState().onlineMatch;
  }

  /* canInterstitial(game, opts?) -> {ok, reason}
     opts: {online:boolean, naturalBreak:boolean}
     reasons: 'sem-intersticial' (entitlement), 'online',
     'limite-sessao', 'sessao-curta', 'intervalo',
     'primeira-derrota', 'sem-quebra-natural', 'ok' */
  function canInterstitial(game, opts) {
    opts = opts || {};
    var now = Date.now();
    var s = sessionState();
    var c = caps();
    if (hasNoInterstitial()) return { ok: false, reason: 'sem-intersticial' };
    if (inOnlineMatch(opts)) return { ok: false, reason: 'online' };
    if (s.interstitials >= CAPS.interstitialSession) return { ok: false, reason: 'limite-sessao' };
    if (now - s.startedAt < CAPS.interstitialMinSessionMs) return { ok: false, reason: 'sessao-curta' };
    if (now - (c.lastShown || 0) < CAPS.interstitialMinGapMs) return { ok: false, reason: 'intervalo' };
    if ((c.lossStreak[game] || 0) === 1) return { ok: false, reason: 'primeira-derrota' };
    if (opts.naturalBreak === false) return { ok: false, reason: 'sem-quebra-natural' };
    if ((c.levels[game] || 0) < CAPS.interstitialMinBreaks) return { ok: false, reason: 'sem-quebra-natural' };
    return { ok: true, reason: 'ok' };
  }

  /* interstitial(game, placement?, opts?) -> true se tentou mostrar.
     Assinaturas antigas (game) e (game, placement) intactas. */
  function interstitial(game, placement, opts) {
    var gate = canInterstitial(game, opts);
    if (!gate.ok) return false;
    var c = caps();
    c.levels[game] = 0;
    c.lastShown = Date.now();
    capsSave(c);
    var s = sessionState();
    s.interstitials++;
    sessionSave(s);
    bumpStat(function (st) { st.sessionInterstitials = s.interstitials; });
    try {
      adBreak({
        type: 'next',
        name: placement || (game + '-entre-fases'),
        adBreakDone: function (info) {
          if (info && info.breakStatus === 'viewed') {
            bumpStat(function (st) { st.interstitials++; });
          }
        }
      });
    } catch (e) {}
    return true;
  }

  /* ============================================================
     HUB — oferta escalonada de fichas: 15 -> 25 -> 40,
     máx. 3 usos/dia. hubFichasOffer() -> {amount, remaining,
     used, amounts}. amount=0 quando esgotou no dia.
     O contador usa a MESMA chave diária antiga ('hub-fichas'
     em resenha_fichas_daily): quem já usou o botão +15 hoje
     entra na escala na posição correspondente (4 usos
     antigos = esgotado no teto novo de 3).
     ============================================================ */
  function hubFichasOffer() {
    var used = Fichas.dailyCount('hub-fichas');
    var amounts = CAPS.hubFichasAmounts;
    var remaining = Math.max(0, amounts.length - used);
    return {
      amount: remaining > 0 ? amounts[used] : 0,
      remaining: remaining,
      used: used,
      amounts: amounts.slice()
    };
  }
  /* claimHubFichas() -> Promise<{ok, amount, balance, reason}>
     Roda o rewarded 'hub-fichas' e credita o valor da escala. */
  function claimHubFichas() {
    var offer = hubFichasOffer();
    if (offer.remaining <= 0) {
      var d0 = deferred();
      d0.resolve({ ok: false, amount: 0, balance: Fichas.get(), reason: 'limite-dia' });
      return d0.promise;
    }
    return rewarded('hub-fichas').then(function (r) {
      if (!r.ok) return { ok: false, amount: 0, balance: Fichas.get(), reason: r.reason };
      Fichas.bumpDaily('hub-fichas');
      var bal = Fichas.add(offer.amount, 'hub-fichas');
      return { ok: true, amount: offer.amount, balance: bal, reason: 'ok' };
    });
  }

  /* ============================================================
     DOBRAR RECOMPENSA DA FASE — doubleLevelReward(stars, opts)
     -> Promise<{ok, fichas, balance, reason}>
     fichas extras = stars*2 (mesma taxa do +2/estrela), via
     rewarded 'double-reward', 1x por fase concluída.
     O "1x por conclusão" usa um token de conclusão:
     opts.completionId, ou game+levelKey+contagem de
     conclusões (levelCompleted(game, levelKey) numera).
     Rejogar e vencer de novo = conclusão nova = pode dobrar
     de novo (o teto de 6 rewarded/sessão segura o farm).
     reasons: 'sem-estrelas', 'ja-dobrado', ou o reason do
     rewarded ('fechado', 'limite-sessao', ...).
     ============================================================ */
  function doubleToken(game, levelKey, completionId) {
    if (completionId != null) return String(completionId);
    var c = caps();
    var n = c.completions[game + ':' + levelKey] || 0;
    return game + ':' + levelKey + '#' + n;
  }
  function doubleLevelReward(stars, opts) {
    opts = opts || {};
    var d = deferred();
    stars = Math.max(0, Math.floor(stars || 0));
    if (stars <= 0) {
      d.resolve({ ok: false, fichas: 0, balance: Fichas.get(), reason: 'sem-estrelas' });
      return d.promise;
    }
    var game = opts.game || 'hub';
    var levelKey = opts.levelKey != null ? opts.levelKey : '';
    var token = doubleToken(game, levelKey, opts.completionId);
    var doubled = ssGet('resenha_ads_doubled', {});
    if (doubled[token]) {
      d.resolve({ ok: false, fichas: 0, balance: Fichas.get(), reason: 'ja-dobrado' });
      return d.promise;
    }
    return rewarded('double-reward').then(function (r) {
      if (!r.ok) return { ok: false, fichas: 0, balance: Fichas.get(), reason: r.reason };
      var dd = ssGet('resenha_ads_doubled', {});
      dd[token] = 1;
      ssSet('resenha_ads_doubled', dd);
      var fichas = stars * 2;
      var bal = Fichas.add(fichas, 'double-reward');
      return { ok: true, fichas: fichas, balance: bal, reason: 'ok' };
    });
  }
  /* Botão pronto pra tela de fase completa (>=44px, some após
     dobrar ou quando não há estrela). Devolve o botão ou null. */
  function doubleRewardPrompt(opts) {
    opts = opts || {};
    var stars = Math.max(0, Math.floor(opts.stars || 0));
    if (stars <= 0 || !opts.container) return null;
    var b = document.createElement('button');
    b.type = 'button';
    b.style.cssText = 'display:block;width:100%;min-height:48px;margin:8px 0;padding:13px 16px;' +
      'border:none;border-radius:14px;cursor:pointer;font:800 16px system-ui,sans-serif;' +
      'background:#ffc93c;color:#1b1233';
    function render() {
      var gate = canRewarded();
      b.textContent = '🎬 Dobrar: +' + (stars * 2) + ' fichas';
      b.disabled = !gate.ok;
      b.style.opacity = gate.ok ? '1' : '.55';
      if (!gate.ok) b.textContent = '🎬 Anúncios de hoje acabaram';
    }
    b.onclick = function () {
      b.disabled = true;
      doubleLevelReward(stars, opts).then(function (r) {
        if (r.ok) {
          toast('🪙 +' + r.fichas + ' fichas! Saldo: ' + r.balance);
          b.textContent = '✅ Recompensa dobrada!';
          b.disabled = true; b.style.opacity = '.7';
        } else if (r.reason === 'ja-dobrado') {
          b.textContent = '✅ Recompensa dobrada!';
          b.disabled = true; b.style.opacity = '.7';
        } else {
          toast('Anúncio indisponível agora 😕 Tenta de novo já já.');
          render();
        }
        if (opts.onDone) opts.onDone(r);
      });
    };
    render();
    opts.container.appendChild(b);
    return b;
  }

  /* ============================================================
     MODAL "anúncio ou fichas" (base do offerReward e do
     reviveOffer). Botões >=44px; botão de voltar do celular
     fecha o modal um passo por vez (history push).
     opts: {placement, fichasCost, allowFichas, title,
     rewardLabel, onReward(via), onFail(reason)}
     ============================================================ */
  function choiceModal(opts) {
    var cost = opts.fichasCost || 0;
    var bal = Fichas.get();
    var ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(6,4,18,.78);z-index:99998;' +
      'display:flex;align-items:center;justify-content:center;padding:16px';
    var card = document.createElement('div');
    card.style.cssText = 'background:#1b1233;color:#fff;border:3px solid #ffc93c;border-radius:20px;' +
      'padding:20px;max-width:340px;width:100%;text-align:center;font:600 15px system-ui,sans-serif;' +
      'box-shadow:0 12px 40px rgba(0,0,0,.6)';
    function btn(label, bg, color) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'display:block;width:100%;min-height:48px;margin:8px 0;padding:13px;border:none;border-radius:14px;' +
        'font:800 16px system-ui,sans-serif;cursor:pointer;background:' + bg + ';color:' + color;
      return b;
    }
    var title = document.createElement('div');
    title.style.cssText = 'font-size:19px;font-weight:900;margin-bottom:6px';
    title.textContent = opts.title || 'Quer continuar?';
    card.appendChild(title);
    var sub = document.createElement('div');
    sub.style.cssText = 'opacity:.9;margin-bottom:12px';
    sub.textContent = opts.rewardLabel || '';
    card.appendChild(sub);

    var closed = false;
    function close() {
      if (closed) return; closed = true;
      try { window.removeEventListener('popstate', onPop); } catch (e) {}
      ov.remove();
    }
    function onPop() { close(); if (opts.onFail) opts.onFail('voltou'); }
    try {
      if (window.history && window.history.pushState) {
        window.history.pushState({ resenhaAdsModal: 1 }, '');
        window.addEventListener('popstate', onPop);
      }
    } catch (e) {}
    function dismiss(result) {
      /* Fecha sem deixar o passo de histórico pendurado. */
      try {
        if (window.history && window.history.state && window.history.state.resenhaAdsModal) {
          window.removeEventListener('popstate', onPop);
          window.history.back();
        }
      } catch (e) {}
      close();
      return result;
    }

    var gate = canRewarded();
    var bAd = btn(gate.ok ? '🎬 Assistir anúncio' : '🎬 Anúncios de hoje acabaram', '#ffc93c', '#1b1233');
    bAd.disabled = !gate.ok;
    if (!gate.ok) bAd.style.opacity = '.55';
    bAd.onclick = function () {
      dismiss();
      rewarded(opts.placement, function () { opts.onReward('anuncio'); }, function (reason) {
        toast('Anúncio indisponível agora 😕 Usa tuas fichas ou tenta de novo já já.');
        if (opts.onFail) opts.onFail(reason);
      });
    };
    card.appendChild(bAd);

    if (opts.allowFichas !== false && cost > 0) {
      var bF = btn('🪙 Usar ' + cost + ' fichas (saldo: ' + bal + ')', bal >= cost ? '#37c978' : '#5a5470', '#fff');
      bF.disabled = bal < cost;
      if (bal < cost) bF.style.opacity = '.55';
      bF.onclick = function () {
        if (Fichas.spend(cost, opts.placement)) { dismiss(); opts.onReward('fichas'); }
      };
      card.appendChild(bF);
    } else if (opts.allowFichas === false && cost > 0) {
      var note = document.createElement('div');
      note.style.cssText = 'opacity:.75;font-size:13px;margin:6px 0';
      note.textContent = '2º revive: só no anúncio 🎬';
      card.appendChild(note);
    }

    var bNo = btn('Agora não', 'transparent', '#cfc8ee');
    bNo.style.border = '2px solid #5a5470';
    bNo.onclick = function () { dismiss(); if (opts.onFail) opts.onFail('recusado'); };
    card.appendChild(bNo);

    ov.appendChild(card);
    document.body.appendChild(ov);
    return ov;
  }

  /* ============================================================
     OFERTA PADRÃO — modal "anúncio ou fichas" usado pelos jogos.
     offerReward({placement, fichasCost, title, rewardLabel, onReward})
     Assinatura antiga intacta. Pra REVIVE, os jogos devem migrar
     pra reviveOffer() (1º fichas-ou-ad, 2º só ad); offerReward
     continua fichas-ou-ad sempre (bola dourada, latinha etc.).
     ============================================================ */
  function offerReward(opts) {
    return choiceModal({
      placement: opts.placement,
      fichasCost: opts.fichasCost || 0,
      allowFichas: true,
      title: opts.title,
      rewardLabel: opts.rewardLabel,
      onReward: function (via) { opts.onReward(via); },
      onFail: function (reason) { if (opts.onFail) opts.onFail(reason); }
    });
  }

  /* ============================================================
     REVIVE — reviveOffer(game, levelKey, fichasCost, opts?)
     -> Promise<{ok, via:'fichas'|'anuncio'|null, reviveNumber,
     reason}>
     Regra da SPEC: 1º revive da tentativa = fichas OU anúncio
     (jogador escolhe); 2º revive = SÓ anúncio. Teto de 2
     revives por tentativa (limite atual dos jogos).
     O contador é por game:levelKey (+ opts.attemptId quando o
     jogo quer separar tentativas; sem attemptId, o jogo chama
     resetRevives(game, levelKey) ao começar a fase).
     opts: {title, rewardLabel, placement (legado, ex.:
     'corre-revive'), attemptId, onReward(via), onFail(reason)}
     reasons: 'limite-revive', 'recusado', 'voltou', ou o
     reason do rewarded.
     ============================================================ */
  function reviveKey(game, levelKey, attemptId) {
    return game + ':' + levelKey + (attemptId != null ? '@' + attemptId : '');
  }
  function reviveState(game, levelKey, opts) {
    opts = opts || {};
    var all = ssGet('resenha_ads_revives', {});
    var used = all[reviveKey(game, levelKey, opts.attemptId)] || 0;
    return {
      used: used,
      next: used < CAPS.reviveMaxPerAttempt ? used + 1 : null,
      adOnly: used >= 1,
      max: CAPS.reviveMaxPerAttempt
    };
  }
  function resetRevives(game, levelKey, opts) {
    opts = opts || {};
    var all = ssGet('resenha_ads_revives', {});
    delete all[reviveKey(game, levelKey, opts.attemptId)];
    ssSet('resenha_ads_revives', all);
  }
  function reviveOffer(game, levelKey, fichasCost, opts) {
    opts = opts || {};
    var d = deferred();
    var st = reviveState(game, levelKey, opts);
    if (st.next === null) {
      var r0 = { ok: false, via: null, reviveNumber: st.used, reason: 'limite-revive' };
      if (opts.onFail) opts.onFail(r0.reason);
      d.resolve(r0);
      return d.promise;
    }
    var reviveNumber = st.next;
    choiceModal({
      placement: opts.placement || 'revive',
      fichasCost: fichasCost || 0,
      allowFichas: reviveNumber === 1,
      title: opts.title || 'Quer continuar?',
      rewardLabel: opts.rewardLabel || 'Volta pra fase de onde parou!',
      onReward: function (via) {
        var all = ssGet('resenha_ads_revives', {});
        all[reviveKey(game, levelKey, opts.attemptId)] = reviveNumber;
        ssSet('resenha_ads_revives', all);
        var r = { ok: true, via: via, reviveNumber: reviveNumber, reason: 'ok' };
        if (opts.onReward) opts.onReward(via);
        d.resolve(r);
      },
      onFail: function (reason) {
        if (opts.onFail) opts.onFail(reason);
        d.resolve({ ok: false, via: null, reviveNumber: reviveNumber, reason: reason || 'recusado' });
      }
    });
    return d.promise;
  }

  /* botão "ganhar fichas" com limite diário (hub + menus online).
     key 'hub-fichas' usa a escala 15->25->40 (3/dia) — o hub
     antigo, sem patch, já ganha o comportamento novo. Outras
     chaves (domino-fichas, uno-fichas, sinuca-fichas) mantêm
     amount/cap recebidos (compatibilidade), sempre sob os
     tetos globais de rewarded. */
  function fichasButton(container, opts) {
    var key = opts.key;              // ex.: 'hub-fichas'
    var isHub = key === 'hub-fichas';
    var amount = opts.amount || 15;
    var cap = opts.cap || 5;
    var b = document.createElement('button');
    b.type = 'button';
    b.style.cssText = 'padding:11px 16px;min-height:48px;border:none;border-radius:14px;cursor:pointer;' +
      'font:800 15px system-ui,sans-serif;background:#ffc93c;color:#1b1233';
    function render() {
      var gate = canRewarded();
      if (isHub) {
        var offer = hubFichasOffer();
        b.textContent = offer.remaining <= 0
          ? '🎬 Fichas de hoje acabaram (volta amanhã)'
          : '🎬 +' + offer.amount + ' fichas (' + offer.remaining + ' hoje)';
        b.disabled = offer.remaining <= 0 || !gate.ok;
        b.style.opacity = b.disabled ? '.55' : '1';
        return;
      }
      var used = Fichas.dailyCount(key);
      b.textContent = used >= cap
        ? '🎬 Fichas de hoje acabaram (volta amanhã)'
        : '🎬 +' + amount + ' fichas (' + (cap - used) + ' hoje)';
      b.disabled = used >= cap || !gate.ok;
      b.style.opacity = b.disabled ? '.55' : '1';
    }
    b.onclick = function () {
      if (isHub) {
        claimHubFichas().then(function (r) {
          if (r.ok) toast('🪙 +' + r.amount + ' fichas! Saldo: ' + r.balance);
          else toast('Anúncio indisponível agora 😕 Tenta de novo já já.');
          render();
        });
        return;
      }
      if (Fichas.dailyCount(key) >= cap) return;
      rewarded(key, function () {
        Fichas.bumpDaily(key);
        Fichas.add(amount, key);
        toast('🪙 +' + amount + ' fichas! Saldo: ' + Fichas.get());
        render();
      }, function () {
        toast('Anúncio indisponível agora 😕 Tenta de novo já já.');
        render();
      });
    };
    render();
    container.appendChild(b);
    return b;
  }

  window.Fichas = Fichas;
  window.ResenhaAds = {
    /* --- API antiga (compatibilidade total) --- */
    config: CONFIG,
    rewarded: rewarded,
    interstitial: interstitial,
    levelCompleted: levelCompleted,
    offerReward: offerReward,
    fichasButton: fichasButton,
    toast: toast,
    isTestMode: function () { return CONFIG.testMode; },
    /* --- API nova (SPEC 2026-12-20) --- */
    CAPS: CAPS,
    PLACEMENTS: PLACEMENTS,
    canonicalPlacement: canonicalPlacement,
    canRewarded: canRewarded,
    canInterstitial: canInterstitial,
    noteResult: noteResult,
    setOnlineMatch: setOnlineMatch,
    hasEntitlement: hasEntitlement,
    hasNoInterstitial: hasNoInterstitial,
    hubFichasOffer: hubFichasOffer,
    claimHubFichas: claimHubFichas,
    doubleLevelReward: doubleLevelReward,
    doubleRewardPrompt: doubleRewardPrompt,
    reviveOffer: reviveOffer,
    reviveState: reviveState,
    resetRevives: resetRevives,
    addFichas: function (n, motivo) { return Fichas.add(n, motivo); },
    getFichas: function () { return Fichas.get(); },
    spendFichas: function (n, motivo) { return Fichas.spend(n, motivo); },
    getStats: function () { return stats(); },
    sessionStartedAt: function () { return sessionState().startedAt; }
  };
})();
