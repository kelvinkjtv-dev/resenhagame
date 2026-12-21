/* ============================================================
   RESENHA GAMES — Retenção (calendário de login + missões)
   ------------------------------------------------------------
   Módulo autocontido, sem framework. Expõe window.ResenhaRetention.

   O que faz:
   - Calendário de login de 7 dias renovável (fichas 10..100),
     dia 7 também dá +1 gelo (máx. 1 guardado).
   - Streak: faltou 1 dia com gelo → gelo consome e a sequência
     continua; faltou sem gelo → ciclo volta pro dia 1 e o
     streak zera. Recompensa só com claim explícito, 1×/dia.
   - 3 missões diárias cruzando os 7 jogos, seleção determinística
     pela data (mesma data = mesmas missões em qualquer aparelho).
   - Completar as 3 missões do dia marca o dia na semana
     (seg–dom, fuso America/Fortaleza); 7 dias completos na
     mesma semana liberam o baú semanal de 150 fichas.
   - Virada de dia troca as missões; recompensa não pega expira.

   Fichas: carteira única `resenha_fichas`. Usa
   ResenhaAds.addFichas se existir; senão window.Fichas.add
   (resenha-ads.js atual); senão escreve direto em
   `resenha_fichas` no mesmo formato {balance,totalEarned,totalSpent}.

   Storage:
   - resenha_login    {lastClaim, cycleDay, streak, freezes,
                       history, weekKey, weekDays, chestClaimedFor}
   - resenha_missions {date, list:[{id, progress, claimed}]}

   Debug de data (SÓ em teste): com window.RESENHA_TEST_MODE=true,
   ?debugdate=YYYY-MM-DD (ou window.RESENHA_DEBUG_DATE) fixa o
   "hoje". Em produção o parâmetro é ignorado.

   UI: monta sozinha em #resenha-retention-mount se ele existir
   (hub). Nos jogos (sem mount) só a API fica disponível p/ track().
   Painéis empurram history state: o back do celular fecha o
   painel antes de sair da página.
   ============================================================ */
(function () {
  'use strict';

  var TZ = 'America/Fortaleza';
  var LOGIN_REWARDS = [10, 15, 20, 25, 35, 50, 100];
  var WEEKLY_CHEST = 150;
  var KEY_LOGIN = 'resenha_login';
  var KEY_MISSIONS = 'resenha_missions';
  var KEY_FICHAS = 'resenha_fichas';

  var GAME_NAMES = {
    xixi: 'Xixi Certeiro',
    boliche: 'Boliche do Boteco',
    corre: 'Corre pro Bar',
    sinuca: 'Sinuca do Boteco',
    domino: 'Dominó do Boteco',
    uno: 'Uno do Boteco',
    defende: 'Defende o Boteco'
  };
  var GAME_SLUGS = {
    xixi: 'xixi-certeiro/',
    boliche: 'boliche-do-boteco/',
    corre: 'corre-pro-bar/',
    sinuca: 'sinuca-do-boteco/',
    domino: 'domino-do-boteco/',
    uno: 'uno-do-boteco/',
    defende: 'defende-o-boteco/'
  };

  /* Pool de missões (≥14, cruzando os 7 jogos; recompensa 15–30).
     Eventos canônicos da SPEC — os jogos chamam track(game, event, amount). */
  var POOL = [
    { id: 'xixi-hit-5',        game: 'xixi',    event: 'hit',         target: 5,  reward: 15, label: 'Acerta 5 alvos' },
    { id: 'xixi-win-2',        game: 'xixi',    event: 'level_win',   target: 2,  reward: 20, label: 'Vence 2 fases' },
    { id: 'xixi-stars-6',      game: 'xixi',    event: 'stars',       target: 6,  reward: 25, label: 'Ganha 6 estrelas' },
    { id: 'boliche-strike-2',  game: 'boliche', event: 'strike',      target: 2,  reward: 25, label: 'Faz 2 strikes' },
    { id: 'boliche-win-2',     game: 'boliche', event: 'level_win',   target: 2,  reward: 20, label: 'Vence 2 fases' },
    { id: 'boliche-stars-6',   game: 'boliche', event: 'stars',       target: 6,  reward: 25, label: 'Ganha 6 estrelas' },
    { id: 'corre-cans-15',     game: 'corre',   event: 'cans',        target: 15, reward: 20, label: 'Pega 15 latinhas' },
    { id: 'corre-win-3',       game: 'corre',   event: 'level_win',   target: 3,  reward: 25, label: 'Vence 3 fases' },
    { id: 'corre-stars-6',     game: 'corre',   event: 'stars',       target: 6,  reward: 25, label: 'Ganha 6 estrelas' },
    { id: 'corre-played-1',    game: 'corre',   event: 'played',      target: 1,  reward: 15, label: 'Entra numa fase' },
    { id: 'sinuca-pot-8',      game: 'sinuca',  event: 'pot',         target: 8,  reward: 20, label: 'Encaçapa 8 bolas' },
    { id: 'sinuca-match-1',    game: 'sinuca',  event: 'match_win',   target: 1,  reward: 30, label: 'Vence 1 partida' },
    { id: 'sinuca-win-1',      game: 'sinuca',  event: 'level_win',   target: 1,  reward: 20, label: 'Vence 1 fase' },
    { id: 'sinuca-stars-6',    game: 'sinuca',  event: 'stars',       target: 6,  reward: 25, label: 'Ganha 6 estrelas' },
    { id: 'domino-match-1',    game: 'domino',  event: 'match_win',   target: 1,  reward: 30, label: 'Vence 1 partida' },
    { id: 'domino-played-2',   game: 'domino',  event: 'match_played',target: 2,  reward: 15, label: 'Joga 2 partidas' },
    { id: 'uno-plus4-2',       game: 'uno',     event: 'plus4',       target: 2,  reward: 25, label: 'Joga 2 cartas +4' },
    { id: 'uno-match-1',       game: 'uno',     event: 'match_win',   target: 1,  reward: 30, label: 'Vence 1 partida' },
    { id: 'uno-played-2',      game: 'uno',     event: 'match_played',target: 2,  reward: 15, label: 'Joga 2 partidas' },
    { id: 'defende-wave-3',    game: 'defende', event: 'wave_clear',  target: 3,  reward: 20, label: 'Segura 3 ondas' },
    { id: 'defende-win-2',     game: 'defende', event: 'level_win',   target: 2,  reward: 25, label: 'Vence 2 fases' },
    { id: 'defende-stars-6',   game: 'defende', event: 'stars',       target: 6,  reward: 25, label: 'Ganha 6 estrelas' }
  ];
  var POOL_BY_ID = {};
  POOL.forEach(function (m) { POOL_BY_ID[m.id] = m; });

  /* ---------- armazenamento ---------- */
  function lsGet(key, fallback) {
    try {
      var v = window.localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) { return fallback; }
  }
  function lsSet(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  /* ---------- datas (America/Fortaleza) ---------- */
  var dtf = null;
  try {
    dtf = new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit'
    });
  } catch (e) { dtf = null; }

  function isValidKey(k) {
    return typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k);
  }
  function debugDate() {
    if (!window.RESENHA_TEST_MODE) return null;
    if (isValidKey(window.RESENHA_DEBUG_DATE)) return window.RESENHA_DEBUG_DATE;
    try {
      var s = (window.location && window.location.search) || '';
      var m = /[?&]debugdate=(\d{4}-\d{2}-\d{2})/.exec(s);
      if (m) return m[1];
    } catch (e) {}
    return null;
  }
  function todayKey() {
    var dbg = debugDate();
    if (dbg) return dbg;
    var now = new Date();
    if (dtf) {
      var parts = dtf.formatToParts(now);
      var y = '', mo = '', d = '';
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].type === 'year') y = parts[i].value;
        else if (parts[i].type === 'month') mo = parts[i].value;
        else if (parts[i].type === 'day') d = parts[i].value;
      }
      if (y && mo && d) return y + '-' + mo + '-' + d;
    }
    /* fallback sem Intl: relógio local do aparelho */
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return now.getFullYear() + '-' + p(now.getMonth() + 1) + '-' + p(now.getDate());
  }
  function utcMs(key) {
    var p = key.split('-');
    return Date.UTC(+p[0], +p[1] - 1, +p[2]);
  }
  function daysBetween(a, b) {
    return Math.round((utcMs(b) - utcMs(a)) / 86400000);
  }
  function addDays(key, n) {
    var d = new Date(utcMs(key) + n * 86400000);
    function p(x) { return (x < 10 ? '0' : '') + x; }
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
  }
  /* semana ISO seg–dom: 'YYYY-Www' */
  function isoWeekKey(key) {
    var d = new Date(utcMs(key));
    var dayNum = (d.getUTCDay() + 6) % 7; /* seg=0 .. dom=6 */
    d.setUTCDate(d.getUTCDate() - dayNum + 3); /* quinta da semana */
    var isoYear = d.getUTCFullYear();
    var firstThu = new Date(Date.UTC(isoYear, 0, 4));
    var fDayNum = (firstThu.getUTCDay() + 6) % 7;
    firstThu.setUTCDate(firstThu.getUTCDate() - fDayNum + 3);
    var week = 1 + Math.round((d - firstThu) / 604800000);
    return isoYear + '-W' + (week < 10 ? '0' : '') + week;
  }
  function mondayOf(key) {
    var dow = (new Date(utcMs(key)).getUTCDay() + 6) % 7;
    return addDays(key, -dow);
  }

  /* ---------- seleção diária determinística ---------- */
  function seedFromDate(key) {
    var h = 2166136261; /* FNV-1a */
    for (var i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function selectMissions(dateKey) {
    var rng = mulberry32(seedFromDate(dateKey));
    var arr = POOL.slice();
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    var picked = [], usedGames = {};
    for (var k = 0; k < arr.length && picked.length < 3; k++) {
      if (!usedGames[arr[k].game]) {
        usedGames[arr[k].game] = true;
        picked.push(arr[k]);
      }
    }
    return picked;
  }

  /* ---------- fichas (carteira única resenha_fichas) ---------- */
  function fichasFallbackRead() {
    var w = lsGet(KEY_FICHAS, { balance: 0, totalEarned: 0, totalSpent: 0 });
    if (typeof w.balance !== 'number') w.balance = 0;
    if (typeof w.totalEarned !== 'number') w.totalEarned = 0;
    if (typeof w.totalSpent !== 'number') w.totalSpent = 0;
    return w;
  }
  function addFichas(n, reason) {
    if (!n || n <= 0) return getFichas();
    if (window.ResenhaAds && typeof window.ResenhaAds.addFichas === 'function') {
      return window.ResenhaAds.addFichas(n, reason);
    }
    if (window.Fichas && typeof window.Fichas.add === 'function') {
      return window.Fichas.add(n, reason);
    }
    var w = fichasFallbackRead();
    w.balance += n; w.totalEarned += n;
    lsSet(KEY_FICHAS, w);
    try {
      if (typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
        window.dispatchEvent(new CustomEvent('resenha-fichas', {
          detail: { balance: w.balance, reason: reason || '' }
        }));
      }
    } catch (e) {}
    return w.balance;
  }
  function getFichas() {
    if (window.ResenhaAds && typeof window.ResenhaAds.getFichas === 'function') {
      return window.ResenhaAds.getFichas();
    }
    if (window.Fichas && typeof window.Fichas.get === 'function') {
      return window.Fichas.get();
    }
    return fichasFallbackRead().balance;
  }
  function adsRewardedAvailable() {
    return !!(window.ResenhaAds && typeof window.ResenhaAds.rewarded === 'function');
  }

  /* ---------- estado: login ---------- */
  function defaultLogin() {
    return {
      lastClaim: null, cycleDay: 1, streak: 0, freezes: 0,
      history: [], weekKey: isoWeekKey(todayKey()), weekDays: [],
      chestClaimedFor: null
    };
  }
  function loadLogin() {
    var raw = lsGet(KEY_LOGIN, null);
    var l = defaultLogin();
    if (raw && typeof raw === 'object') {
      if (isValidKey(raw.lastClaim)) l.lastClaim = raw.lastClaim;
      var cd = parseInt(raw.cycleDay, 10);
      if (cd >= 1 && cd <= 7) l.cycleDay = cd;
      var st = parseInt(raw.streak, 10);
      if (st >= 0) l.streak = st;
      var fz = parseInt(raw.freezes, 10);
      if (fz >= 0) l.freezes = Math.min(1, fz);
      if (Array.isArray(raw.history)) {
        l.history = raw.history.filter(isValidKey).slice(-90);
      }
      if (typeof raw.weekKey === 'string') l.weekKey = raw.weekKey;
      if (Array.isArray(raw.weekDays)) {
        l.weekDays = raw.weekDays.filter(isValidKey);
      }
      if (typeof raw.chestClaimedFor === 'string') l.chestClaimedFor = raw.chestClaimedFor;
    }
    /* virada de semana: zera os dias marcados da semana nova */
    var wk = isoWeekKey(todayKey());
    if (l.weekKey !== wk) {
      l.weekKey = wk;
      l.weekDays = [];
      saveLogin(l);
    }
    return l;
  }
  function saveLogin(l) { lsSet(KEY_LOGIN, l); }

  /* Avalia o claim de hoje sem alterar nada. */
  function evaluateLogin(l) {
    var today = todayKey();
    if (l.lastClaim === today) {
      return {
        canClaim: false, claimedToday: true, day: l.cycleDay,
        reward: LOGIN_REWARDS[l.cycleDay - 1], streakAfter: l.streak,
        freezeUsed: false, broken: false
      };
    }
    if (!l.lastClaim) {
      return {
        canClaim: true, claimedToday: false, day: 1,
        reward: LOGIN_REWARDS[0], streakAfter: 1,
        freezeUsed: false, broken: false
      };
    }
    var gap = daysBetween(l.lastClaim, today);
    if (gap === 1) {
      return {
        canClaim: true, claimedToday: false, day: l.cycleDay,
        reward: LOGIN_REWARDS[l.cycleDay - 1], streakAfter: l.streak + 1,
        freezeUsed: false, broken: false
      };
    }
    if (gap === 2 && l.freezes >= 1) {
      return {
        canClaim: true, claimedToday: false, day: l.cycleDay,
        reward: LOGIN_REWARDS[l.cycleDay - 1], streakAfter: l.streak + 1,
        freezeUsed: true, broken: false
      };
    }
    return {
      canClaim: true, claimedToday: false, day: 1,
      reward: LOGIN_REWARDS[0], streakAfter: 1,
      freezeUsed: false, broken: true
    };
  }

  function applyClaim(multiplier) {
    var l = loadLogin();
    var ev = evaluateLogin(l);
    if (!ev.canClaim) {
      return { ok: false, fichas: 0, day: ev.day, doubled: false, reason: 'already-claimed' };
    }
    if (ev.freezeUsed) l.freezes -= 1;
    if (ev.day === 7) l.freezes = Math.min(1, l.freezes + 1);
    l.streak = ev.streakAfter;
    l.lastClaim = todayKey();
    l.cycleDay = ev.day === 7 ? 1 : ev.day + 1;
    l.history.push(l.lastClaim);
    if (l.history.length > 90) l.history = l.history.slice(-90);
    saveLogin(l);
    var fichas = ev.reward * multiplier;
    addFichas(fichas, 'login-dia-' + ev.day + (multiplier === 2 ? '-dobrado' : ''));
    emit();
    return {
      ok: true, fichas: fichas, day: ev.day, doubled: multiplier === 2,
      streak: l.streak, freezeUsed: ev.freezeUsed, freezes: l.freezes
    };
  }

  var doubleInFlight = false;

  /* Reserva do claim de login ENTRE ABAS: doubleInFlight e local a
     pagina; sem reserva compartilhada, outra aba do hub pegava o
     premio normal durante o anuncio de dobrar e o dobrado caia em
     already-claimed. Uma chave por aba no localStorage + varredura
     apos escrever (vencedora = menor ts/id), igual a reserva do
     rewarded em resenha-ads.js. TTL cobre o anuncio; heartbeat
     renova enquanto o dobrado roda. */
  var loginReservationId = 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  var loginReservationTs = 0;
  var loginReservationKind = 'claim';
  var LOGIN_RESERVATION_PREFIX = 'resenha_retention_login_reservation:';
  var LOGIN_RESERVATION_TTL_MS = 180000;
  function lsRemove(key) {
    try { localStorage.removeItem(key); } catch (e) {}
  }
  function listLoginReservations() {
    var out = [];
    var now = Date.now();
    var today = todayKey();
    try {
      var keys = [];
      if (typeof localStorage.key === 'function' && typeof localStorage.length === 'number') {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (k && k.indexOf(LOGIN_RESERVATION_PREFIX) === 0) keys.push(k);
        }
      } else {
        /* ambiente sem enumeracao (harness): le a propria chave */
        keys.push(LOGIN_RESERVATION_PREFIX + loginReservationId);
      }
      keys.forEach(function (k) {
        var r = lsGet(k, null);
        if (r && typeof r.expiresAt === 'number' && r.expiresAt > now && r.date === today) {
          out.push({ id: r.id, ts: typeof r.ts === 'number' ? r.ts : 0, state: r.state === 'active' ? 'active' : 'pending', kind: r.kind || 'claim', expiresAt: r.expiresAt });
        } else {
          lsRemove(k);
        }
      });
    } catch (e) {}
    return out;
  }
  function foreignLoginReservations() {
    return listLoginReservations().filter(function (r) { return r.id !== loginReservationId; });
  }
  function foreignLoginReservation() {
    var list = foreignLoginReservations();
    return list.length ? list[0] : null;
  }
  function foreignDoubleLoginReservation() {
    var list = foreignLoginReservations();
    for (var i = 0; i < list.length; i++) {
      if (list[i].kind === 'double') return list[i];
    }
    return null;
  }
  function locksApi() {
    try {
      if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') return navigator.locks;
    } catch (e) {}
    return null;
  }
  function hasStorageEnumeration() {
    try { return typeof localStorage.key === 'function' && typeof localStorage.length === 'number'; } catch (e) { return false; }
  }
  function delayMs(ms) {
    return new Promise(function (res) { setTimeout(res, ms); });
  }
  function busyWaitMs(ms) {
    var nowFn = (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
      ? function () { return performance.now(); }
      : function () { return Date.now(); };
    var t0 = nowFn();
    var guard = 0;
    while (nowFn() - t0 < ms && guard++ < 20000000) {}
  }
  /* Arbitragem em 2 fases (pending -> active -> varre de novo),
     igual a do rewarded: reserva 'active' com ts <= o meu sempre
     me derrota; entre 'pending', vence o menor (ts, id). Nenhuma
     aba destrona outra que ja passou da arbitragem, nem no mesmo
     milissegundo. */
  function writeLoginPending(kind) {
    loginReservationTs = Date.now();
    loginReservationKind = kind || 'claim';
    var ttl = loginReservationKind === 'double' ? LOGIN_RESERVATION_TTL_MS : 30000;
    lsSet(LOGIN_RESERVATION_PREFIX + loginReservationId, {
      id: loginReservationId, ts: loginReservationTs, state: 'pending', kind: loginReservationKind, date: todayKey(),
      expiresAt: loginReservationTs + ttl
    });
  }
  function arbitrateLoginReservation() {
    var myKey = LOGIN_RESERVATION_PREFIX + loginReservationId;
    var myTs = loginReservationTs;
    var myId = String(loginReservationId);
    var ttl = loginReservationKind === 'double' ? LOGIN_RESERVATION_TTL_MS : 30000;
    var list = foreignLoginReservations();
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (r.state === 'active' && r.ts <= myTs) { lsRemove(myKey); return false; }
      if (r.state !== 'active' && (r.ts < myTs || (r.ts === myTs && String(r.id) < myId))) { lsRemove(myKey); return false; }
    }
    lsSet(myKey, {
      id: loginReservationId, ts: myTs, state: 'active', kind: loginReservationKind, date: todayKey(),
      expiresAt: myTs + ttl
    });
    list = foreignLoginReservations();
    for (var j = 0; j < list.length; j++) {
      var r2 = list[j];
      if (r2.state === 'active' && (r2.ts < myTs || (r2.ts === myTs && String(r2.id) < myId))) { lsRemove(myKey); return false; }
    }
    return true;
  }
  function acquireLoginReservation(kind) {
    writeLoginPending(kind);
    return arbitrateLoginReservation();
  }
  function releaseLoginReservation() {
    lsRemove(LOGIN_RESERVATION_PREFIX + loginReservationId);
  }

  function busyLoginResult() {
    var ev = evaluateLogin(loadLogin());
    return { ok: false, fichas: 0, day: ev.day, doubled: false, reason: 'busy' };
  }
  function claimLoginLocked() {
    if (doubleInFlight || foreignDoubleLoginReservation()) return busyLoginResult();
    if (!acquireLoginReservation('claim')) return busyLoginResult();
    var r = applyClaim(1);
    releaseLoginReservation();
    return r;
  }
  function claimLoginAsync() {
    var deadline = Date.now() + 1500;
    function attempt() {
      if (doubleInFlight || foreignDoubleLoginReservation()) return busyLoginResult();
      writeLoginPending('claim');
      /* settle assincrono: libera a thread pra notificacao de
         storage da outra aba atualizar o cache de localStorage
         antes da varredura (busy-wait bloquearia essa atualizacao). */
      return delayMs(80).then(function () {
        if (arbitrateLoginReservation()) {
          var r = applyClaim(1);
          releaseLoginReservation();
          return r;
        }
        if (!foreignLoginReservation() || foreignDoubleLoginReservation() || Date.now() >= deadline) {
          return busyLoginResult();
        }
        return delayMs(30).then(attempt);
      });
    }
    return attempt();
  }
  function claimLogin() {
    /* Com o anuncio de dobrar rodando (nesta aba ou em outra), o
       claim normal retorna busy: senao ele marcava lastClaim e o
       dobrado chegava em already-claimed (jogador assistia ao
       anuncio e nao ganhava o dobro). Web Locks serializa entre
       abas; sem locks, settle assincrono + arbitragem 2 fases;
       sem enumeracao de storage (harness), caminho sincrono. */
    if (doubleInFlight) return busyLoginResult();
    var locks = locksApi();
    if (locks) {
      try {
        return locks.request('resenha-retention-login', { ifAvailable: true }, function (lock) {
          if (!lock) return busyLoginResult();
          return claimLoginLocked();
        }).catch(function () {
          return hasStorageEnumeration() ? claimLoginAsync() : claimLoginLocked();
        });
      } catch (e) {
        return hasStorageEnumeration() ? claimLoginAsync() : claimLoginLocked();
      }
    }
    if (hasStorageEnumeration()) return claimLoginAsync();
    var deadline = Date.now() + 800;
    while (!acquireLoginReservation('claim')) {
      if (!foreignLoginReservation() || foreignDoubleLoginReservation() || Date.now() >= deadline) {
        return busyLoginResult();
      }
      busyWaitMs(10);
    }
    var r = applyClaim(1);
    releaseLoginReservation();
    return r;
  }

  /* ---------- reservas de claim (missoes/bau) entre abas ----------
     claimMission/claimWeeklyChest sao read-then-write: duas abas
     podiam ler claimed=false e pagar 2x. A reserva serializa: quem
     perde espera a vencedora aplicar e liberar, e ai roda com o
     estado fresco (already-claimed natural, sem pagar de novo). */
  var CLAIM_RESERVATION_PREFIX = 'resenha_retention_claim_reservation:';
  function listClaimReservations(scope) {
    var out = [];
    var now = Date.now();
    var prefix = CLAIM_RESERVATION_PREFIX + scope + ':';
    try {
      var keys = [];
      if (typeof localStorage.key === 'function' && typeof localStorage.length === 'number') {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (k && k.indexOf(prefix) === 0) keys.push(k);
        }
      } else {
        keys.push(prefix + loginReservationId);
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
  function writeClaimPending(scope) {
    var myTs = Date.now();
    lsSet(CLAIM_RESERVATION_PREFIX + scope + ':' + loginReservationId, {
      id: loginReservationId, ts: myTs, state: 'pending', expiresAt: myTs + 30000
    });
    return myTs;
  }
  function arbitrateClaimReservation(scope, myTs) {
    var myKey = CLAIM_RESERVATION_PREFIX + scope + ':' + loginReservationId;
    var myId = String(loginReservationId);
    var list = listClaimReservations(scope).filter(function (r) { return r.id !== loginReservationId; });
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (r.state === 'active' && r.ts <= myTs) { lsRemove(myKey); return false; }
      if (r.state !== 'active' && (r.ts < myTs || (r.ts === myTs && String(r.id) < myId))) { lsRemove(myKey); return false; }
    }
    lsSet(myKey, { id: loginReservationId, ts: myTs, state: 'active', expiresAt: myTs + 30000 });
    list = listClaimReservations(scope).filter(function (r) { return r.id !== loginReservationId; });
    for (var j = 0; j < list.length; j++) {
      var r2 = list[j];
      if (r2.state === 'active' && (r2.ts < myTs || (r2.ts === myTs && String(r2.id) < myId))) { lsRemove(myKey); return false; }
    }
    return true;
  }
  function acquireClaimReservation(scope) {
    return arbitrateClaimReservation(scope, writeClaimPending(scope));
  }
  function releaseClaimReservation(scope) {
    lsRemove(CLAIM_RESERVATION_PREFIX + scope + ':' + loginReservationId);
  }
  function foreignClaimReservations(scope) {
    return listClaimReservations(scope).filter(function (r) { return r.id !== loginReservationId; });
  }
  function withClaimReservationSync(scope, fn) {
    var deadline = Date.now() + 800;
    while (!acquireClaimReservation(scope)) {
      if (!foreignClaimReservations(scope).length || Date.now() >= deadline) return null;
      busyWaitMs(10);
    }
    try {
      return fn();
    } finally {
      releaseClaimReservation(scope);
    }
  }
  function withClaimReservationAsync(scope, fn) {
    var deadline = Date.now() + 1500;
    function attempt() {
      var myTs = writeClaimPending(scope);
      /* settle assincrono: ver claimLoginAsync */
      return delayMs(80).then(function () {
        if (arbitrateClaimReservation(scope, myTs)) {
          try {
            return fn();
          } finally {
            releaseClaimReservation(scope);
          }
        }
        if (!foreignClaimReservations(scope).length || Date.now() >= deadline) return null;
        return delayMs(30).then(attempt);
      });
    }
    return attempt();
  }
  function withClaimReservation(scope, fn) {
    var locks = locksApi();
    if (locks) {
      try {
        return locks.request('resenha-retention-claim-' + scope, function () {
          if (!acquireClaimReservation(scope)) return null;
          try {
            return fn();
          } finally {
            releaseClaimReservation(scope);
          }
        }).catch(function () {
          return hasStorageEnumeration() ? withClaimReservationAsync(scope, fn) : withClaimReservationSync(scope, fn);
        });
      } catch (e) {
        return hasStorageEnumeration() ? withClaimReservationAsync(scope, fn) : withClaimReservationSync(scope, fn);
      }
    }
    if (hasStorageEnumeration()) return withClaimReservationAsync(scope, fn);
    return withClaimReservationSync(scope, fn);
  }
  function claimLoginDouble() {
    return new Promise(function (resolve) {
      var l = loadLogin();
      var ev = evaluateLogin(l);
      if (!ev.canClaim) {
        resolve({ ok: false, fichas: 0, day: ev.day, doubled: false, reason: 'already-claimed' });
        return;
      }
      if (!adsRewardedAvailable()) {
        resolve({ ok: false, fichas: 0, day: ev.day, doubled: false, reason: 'ads-unavailable' });
        return;
      }
      if (doubleInFlight) {
        resolve({ ok: false, fichas: 0, day: ev.day, doubled: false, reason: 'busy' });
        return;
      }
      doubleInFlight = true;
      var settled = false;
      var heartbeat = null;
      var adStarted = false;
      var lockSettleResolve = null;
      function finish() {
        doubleInFlight = false;
        if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
        releaseLoginReservation();
        if (lockSettleResolve) {
          var res = lockSettleResolve;
          lockSettleResolve = null;
          res();
        }
      }
      function failBusy() {
        if (settled) return; settled = true;
        finish();
        resolve({ ok: false, fichas: 0, day: ev.day, doubled: false, reason: 'busy' });
      }
      function onOk() {
        if (settled) return; settled = true;
        var r = applyClaim(2);
        finish();
        resolve(r);
      }
      function onFail(reason) {
        if (settled) return; settled = true;
        finish();
        resolve({
          ok: false, fichas: 0, day: ev.day, doubled: false,
          reason: reason || 'ad-failed'
        });
      }
      function startAd() {
        adStarted = true;
        try {
          heartbeat = setInterval(function () {
            lsSet(LOGIN_RESERVATION_PREFIX + loginReservationId, {
              id: loginReservationId, ts: loginReservationTs, state: 'active', kind: 'double', date: todayKey(),
              expiresAt: Date.now() + LOGIN_RESERVATION_TTL_MS
            });
          }, 30000);
        } catch (e) {}
        try {
          /* aceita as duas assinaturas: callback (atual) e Promise (SPEC nova) */
          var ret = window.ResenhaAds.rewarded('double-login', onOk, onFail);
          if (ret && typeof ret.then === 'function') {
            ret.then(function (r) {
              if (r && r.ok) onOk(); else onFail(r && r.reason);
            }, function () { onFail('ad-failed'); });
          }
        } catch (e) { onFail('ad-failed'); }
      }
      function beginDoubleAd() {
        /* outra aba pode ter pegado o premio entre o check inicial
           e a aquisicao da trava: re-checa antes de rodar o anuncio */
        var ev2 = evaluateLogin(loadLogin());
        if (!ev2.canClaim) {
          if (settled) return; settled = true;
          finish();
          resolve({ ok: false, fichas: 0, day: ev2.day, doubled: false, reason: 'already-claimed' });
          return;
        }
        startAd();
      }
      function fallbackAcquire() {
        if (hasStorageEnumeration()) {
          writeLoginPending('double');
          delayMs(80).then(function () {
            if (settled) return;
            if (arbitrateLoginReservation()) beginDoubleAd();
            else failBusy();
          });
        } else if (acquireLoginReservation('double')) {
          beginDoubleAd();
        } else {
          failBusy();
        }
      }
      var locks = locksApi();
      if (locks) {
        try {
          locks.request('resenha-retention-login', { ifAvailable: true }, function (lock) {
            if (!lock) { failBusy(); return null; }
            if (!acquireLoginReservation('double')) { failBusy(); return null; }
            beginDoubleAd();
            return new Promise(function (res) { lockSettleResolve = res; });
          }).catch(function () {
            if (!settled && !adStarted) fallbackAcquire();
          });
        } catch (e) {
          fallbackAcquire();
        }
      } else {
        fallbackAcquire();
      }
    });
  }

  /* ---------- estado: missões ---------- */
  var lastExpiredCount = 0;

  function loadMissions() {
    var today = todayKey();
    var raw = lsGet(KEY_MISSIONS, null);
    if (raw && raw.date === today && Array.isArray(raw.list) && raw.list.length === 3) {
      var valid = raw.list.every(function (it) {
        return it && POOL_BY_ID[it.id] && typeof it.progress === 'number';
      });
      if (valid) return raw;
    }
    /* virada de dia (ou 1ª vez): conta o que expirou sem claim */
    lastExpiredCount = 0;
    if (raw && Array.isArray(raw.list) && raw.date && raw.date !== today) {
      raw.list.forEach(function (it) {
        var m = it && POOL_BY_ID[it.id];
        if (m && it.progress >= m.target && !it.claimed) lastExpiredCount++;
      });
    }
    var fresh = {
      date: today,
      list: selectMissions(today).map(function (m) {
        return { id: m.id, progress: 0, claimed: false };
      })
    };
    lsSet(KEY_MISSIONS, fresh);
    return fresh;
  }
  function saveMissions(ms) { lsSet(KEY_MISSIONS, ms); }

  function missionsView(ms) {
    return ms.list.map(function (it) {
      var m = POOL_BY_ID[it.id];
      return {
        id: m.id, game: m.game, gameName: GAME_NAMES[m.game], event: m.event,
        target: m.target, progress: Math.min(it.progress, m.target),
        done: it.progress >= m.target, claimed: !!it.claimed,
        reward: m.reward, label: m.label
      };
    });
  }

  function markWeekDayIfComplete(ms) {
    var allDone = ms.list.every(function (it) {
      return it.progress >= POOL_BY_ID[it.id].target;
    });
    if (!allDone) return;
    var l = loadLogin();
    var today = todayKey();
    if (l.weekDays.indexOf(today) === -1) {
      l.weekDays.push(today);
      l.weekDays.sort();
      saveLogin(l);
    }
  }

  function track(game, event, amount, meta) {
    if (typeof game !== 'string' || typeof event !== 'string') {
      return { ok: false, changed: false, reason: 'bad-args' };
    }
    var amt = (amount === undefined || amount === null) ? 1 : Math.floor(+amount);
    if (!isFinite(amt) || amt <= 0) return { ok: true, changed: false };
    var ms = loadMissions();
    var changed = false;
    ms.list.forEach(function (it) {
      var m = POOL_BY_ID[it.id];
      if (m.game === game && m.event === event && !it.claimed && it.progress < m.target) {
        it.progress = Math.min(m.target, it.progress + amt);
        changed = true;
      }
    });
    if (changed) {
      saveMissions(ms);
      markWeekDayIfComplete(ms);
      emit();
    }
    return { ok: true, changed: changed };
  }

  function claimMission(id) {
    var r = withClaimReservation('mission-' + id, function () {
      var ms = loadMissions();
      var it = null;
      ms.list.forEach(function (x) { if (x.id === id) it = x; });
      if (!it) return { ok: false, fichas: 0, reason: 'not-found' };
      var m = POOL_BY_ID[it.id];
      if (it.claimed) return { ok: false, fichas: 0, reason: 'already-claimed' };
      if (it.progress < m.target) return { ok: false, fichas: 0, reason: 'incomplete' };
      it.claimed = true;
      saveMissions(ms);
      addFichas(m.reward, 'missao-' + m.id);
      emit();
      return { ok: true, fichas: m.reward, id: m.id };
    });
    if (r && typeof r.then === 'function') {
      return r.then(function (v) {
        return v || { ok: false, fichas: 0, reason: 'busy' };
      }, function () {
        return { ok: false, fichas: 0, reason: 'busy' };
      });
    }
    return r || { ok: false, fichas: 0, reason: 'busy' };
  }

  function claimWeeklyChest() {
    var r = withClaimReservation('chest', function () {
      var l = loadLogin();
      if (l.chestClaimedFor === l.weekKey) {
        return { ok: false, fichas: 0, reason: 'already-claimed', days: l.weekDays.length };
      }
      if (l.weekDays.length < 7) {
        return { ok: false, fichas: 0, reason: 'incomplete', days: l.weekDays.length };
      }
      l.chestClaimedFor = l.weekKey;
      saveLogin(l);
      addFichas(WEEKLY_CHEST, 'bau-semanal');
      emit();
      return { ok: true, fichas: WEEKLY_CHEST };
    });
    if (r && typeof r.then === 'function') {
      return r.then(function (v) {
        return v || { ok: false, fichas: 0, reason: 'busy' };
      }, function () {
        return { ok: false, fichas: 0, reason: 'busy' };
      });
    }
    return r || { ok: false, fichas: 0, reason: 'busy' };
  }

  function getState() {
    var l = loadLogin();
    var ev = evaluateLogin(l);
    var ms = loadMissions();
    return {
      today: todayKey(),
      fichas: getFichas(),
      login: {
        lastClaim: l.lastClaim,
        cycleDay: l.cycleDay,
        streak: l.streak,
        freezes: l.freezes,
        history: l.history.slice(),
        canClaim: ev.canClaim,
        claimedToday: ev.claimedToday,
        nextDay: ev.day,
        nextReward: ev.reward,
        freezeWillSave: ev.freezeUsed,
        streakBroken: ev.broken,
        rewards: LOGIN_REWARDS.slice()
      },
      missions: missionsView(ms),
      missionsExpired: lastExpiredCount,
      week: {
        weekKey: l.weekKey,
        days: l.weekDays.length,
        weekDays: l.weekDays.slice(),
        monday: mondayOf(todayKey()),
        chestReward: WEEKLY_CHEST,
        chestReady: l.weekDays.length >= 7 && l.chestClaimedFor !== l.weekKey,
        chestClaimed: l.chestClaimedFor === l.weekKey
      }
    };
  }

  /* ---------- eventos ---------- */
  function emit() {
    try {
      if (typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
        window.dispatchEvent(new CustomEvent('resenha-retention', { detail: getState() }));
      }
    } catch (e) {}
    if (ui.mounted) renderAll();
  }

  /* ============================================================
     UI — barra no mount + painéis (login / missões)
     ============================================================ */
  var ui = {
    mounted: false, mount: null, bar: null, overlay: null,
    cardTitle: null, cardBody: null, open: null, lastDay: null,
    feedback: ''
  };

  var CSS = [
    '.rr-bar{display:flex;gap:8px;align-items:stretch;flex-wrap:wrap}',
    '.rr-chip{display:inline-flex;align-items:center;gap:6px;min-height:44px;padding:8px 14px;border-radius:999px;border:1.5px solid rgba(255,217,59,.5);background:rgba(5,11,30,.6);color:#ffe082;font:700 14px "Fredoka",system-ui,sans-serif}',
    '.rr-openbtn{position:relative;flex:1 1 auto;min-height:48px;padding:10px 14px;border-radius:16px;border:2px solid #ffc93c;cursor:pointer;color:#fff8e1;font:700 15px "Fredoka",system-ui,sans-serif;background:repeating-linear-gradient(90deg,#6b4423 0 46px,#5d3a1d 46px 48px),linear-gradient(180deg,#7a4e28,#4e2f16);box-shadow:inset 0 1px 0 rgba(255,255,255,.25),0 6px 16px rgba(0,0,0,.4);text-shadow:0 1px 2px rgba(0,0,0,.6)}',
    '.rr-openbtn:active{transform:translateY(1px)}',
    '.rr-badge{position:absolute;top:-7px;right:-5px;min-width:22px;height:22px;padding:0 5px;border-radius:999px;background:#e53935;color:#fff;font:800 12px system-ui,sans-serif;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 3px 8px rgba(0,0,0,.4)}',
    '.rr-overlay{position:fixed;inset:0;z-index:99990;background:rgba(3,6,20,.72);display:flex;align-items:center;justify-content:center;padding:12px}',
    '.rr-overlay[hidden]{display:none}',
    '.rr-card{width:min(430px,96vw);max-height:min(94dvh,660px);display:flex;flex-direction:column;border-radius:22px;border:3px solid #ffc93c;color:#fff8e1;font-family:"Fredoka",system-ui,sans-serif;background:repeating-linear-gradient(0deg,rgba(0,0,0,.16) 0 2px,transparent 2px 64px),repeating-linear-gradient(90deg,#6b4423 0 64px,#5d3a1d 64px 66px),linear-gradient(180deg,#7a4e28,#4a2c14);box-shadow:inset 0 2px 0 rgba(255,255,255,.2),0 18px 48px rgba(0,0,0,.65)}',
    '.rr-head{flex:none;display:flex;align-items:center;gap:10px;padding:10px 14px 6px}',
    '.rr-title{flex:1;font-size:20px;font-weight:700;text-shadow:0 2px 0 rgba(60,30,0,.7)}',
    '.rr-close{flex:none;width:44px;height:44px;border-radius:50%;border:2px solid rgba(255,255,255,.5);background:rgba(0,0,0,.3);color:#fff;font-size:18px;font-weight:800;cursor:pointer}',
    '.rr-body{overflow-y:auto;-webkit-overflow-scrolling:touch;padding:2px 14px 12px}',
    '.rr-status{display:flex;gap:8px;flex-wrap:wrap;margin:2px 0 10px}',
    '.rr-stat{display:inline-flex;align-items:center;gap:6px;padding:7px 12px;border-radius:999px;background:rgba(0,0,0,.35);border:1px solid rgba(255,217,59,.45);font-size:14px;font-weight:700}',
    '.rr-note{font-size:13px;font-weight:500;color:#ffe9b0;background:rgba(0,0,0,.28);border-radius:12px;padding:7px 10px;margin:0 0 8px;line-height:1.3}',
    '.rr-days{display:grid;grid-template-columns:repeat(7,1fr);gap:6px;margin-bottom:10px}',
    '.rr-day{min-height:66px;border-radius:12px;border:2px solid rgba(255,255,255,.25);background:rgba(0,0,0,.3);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;padding:4px 2px;text-align:center}',
    '.rr-day .d{font-size:11px;font-weight:700;opacity:.85;text-transform:uppercase;letter-spacing:.4px}',
    '.rr-day .v{font-size:15px;font-weight:700;color:#ffd93b;line-height:1.05}',
    '.rr-day .f{font-size:10.5px;font-weight:600;opacity:.9}',
    '.rr-day.done{border-color:#37c978;background:rgba(55,201,120,.22)}',
    '.rr-day.done .v{color:#b9f6ca}',
    '.rr-day.today{border-color:#ffc93c;background:rgba(255,201,60,.22);box-shadow:0 0 0 2px rgba(255,201,60,.35),0 4px 12px rgba(0,0,0,.35)}',
    '.rr-day.locked{opacity:.55}',
    '.rr-btn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:50px;margin:8px 0 0;padding:12px 14px;border-radius:16px;border:none;cursor:pointer;font:700 16px "Fredoka",system-ui,sans-serif}',
    '.rr-btn.primary{background:linear-gradient(180deg,#ffe082,#ffb300);color:#4e2a00;box-shadow:0 5px 14px rgba(0,0,0,.4)}',
    '.rr-btn.ad{background:linear-gradient(180deg,#7ee2a8,#37c978);color:#07331a;box-shadow:0 5px 14px rgba(0,0,0,.4)}',
    '.rr-btn:disabled{opacity:.5;cursor:default}',
    '.rr-feedback{min-height:20px;text-align:center;font-size:14px;font-weight:700;color:#b9f6ca;margin-top:8px}',
    '.rr-mission{border-radius:16px;border:2px solid rgba(255,255,255,.22);background:rgba(0,0,0,.3);padding:9px 11px;margin-bottom:8px}',
    '.rr-mtop{display:flex;align-items:baseline;gap:8px}',
    '.rr-mgame{flex:1;font-size:15px;font-weight:700;line-height:1.2}',
    '.rr-mreward{flex:none;font-size:14px;font-weight:700;color:#ffd93b}',
    '.rr-mlabel{font-size:13px;font-weight:500;opacity:.92}',
    '.rr-bar-track{height:10px;border-radius:999px;background:rgba(0,0,0,.45);border:1px solid rgba(255,255,255,.25);overflow:hidden;margin:6px 0 5px}',
    '.rr-bar-fill{height:100%;border-radius:inherit;background:linear-gradient(90deg,#ff8f00,#ffd93b);transition:width .4s ease}',
    '.rr-mrow{display:flex;gap:8px;align-items:center}',
    '.rr-mprog{font-size:13px;font-weight:700;min-width:44px}',
    '.rr-claim{flex:1;min-height:44px;padding:10px 12px;border-radius:13px;border:none;cursor:pointer;font:700 15px "Fredoka",system-ui,sans-serif;background:linear-gradient(180deg,#ffe082,#ffb300);color:#4e2a00}',
    '.rr-claim:disabled{background:rgba(255,255,255,.14);color:#e8e0c8;cursor:default}',
    '.rr-play{flex:none;display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:10px 12px;border-radius:13px;border:2px solid rgba(255,217,59,.6);color:#ffe082;text-decoration:none;font:700 14px "Fredoka",system-ui,sans-serif;background:rgba(0,0,0,.25)}',
    '.rr-week{border-radius:16px;border:2px solid rgba(255,201,60,.55);background:rgba(0,0,0,.3);padding:9px 11px}',
    '.rr-weekdots{display:flex;gap:6px;margin:6px 0}',
    '.rr-dot{flex:1;min-height:44px;border-radius:10px;border:2px solid rgba(255,255,255,.25);background:rgba(0,0,0,.3);display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:12px;font-weight:700;gap:1px}',
    '.rr-dot.on{border-color:#37c978;background:rgba(55,201,120,.25)}',
    '.rr-small{font-size:12.5px;font-weight:500;opacity:.9;line-height:1.3;margin-top:8px;text-align:center}',
    '@media (min-width:640px){',
    '.rr-card{width:min(720px,96vw)}',
    '.rr-body-missions{display:grid;grid-template-columns:1fr 1fr;gap:8px 10px;align-content:start}',
    '.rr-body-missions .rr-note,.rr-body-missions .rr-week,.rr-body-missions .rr-feedback,.rr-body-missions .rr-small{grid-column:1/-1}',
    '.rr-body-missions .rr-mission{margin-bottom:0}',
    '}',
    '@media (max-height:500px){',
    '.rr-card{max-height:96dvh}',
    '.rr-head{padding:8px 12px 4px}.rr-title{font-size:17px}',
    '.rr-body{padding:2px 12px 10px}',
    '.rr-day{min-height:52px}.rr-day .v{font-size:13px}',
    '.rr-btn{min-height:46px;padding:9px 12px;font-size:15px}',
    '.rr-mission{padding:8px 10px;margin-bottom:8px}',
    '.rr-note{padding:6px 9px;margin-bottom:8px}',
    '.rr-status{margin-bottom:7px}',
    '}'
  ].join('\n');

  function gameUrl(game) {
    if (window.RESENHA_TEST_LINKS && window.RESENHA_TEST_LINKS[game]) {
      return window.RESENHA_TEST_LINKS[game];
    }
    return GAME_SLUGS[game] || '#';
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(msg) {
    if (window.ResenhaAds && typeof window.ResenhaAds.toast === 'function') {
      window.ResenhaAds.toast(msg);
    }
  }

  function loginHtml(st) {
    var l = st.login;
    var claimedDay = l.claimedToday ? (l.cycleDay === 1 ? 7 : l.cycleDay - 1) : 0;
    var cells = '';
    for (var d = 1; d <= 7; d++) {
      var cls = 'rr-day';
      var mark = '';
      if (l.claimedToday && d <= claimedDay) { cls += ' done'; mark = '✓'; }
      else if (!l.claimedToday && d < l.nextDay) { cls += ' done'; mark = '✓'; }
      else if (!l.claimedToday && d === l.nextDay) { cls += ' today'; }
      else { cls += ' locked'; }
      cells += '<div class="' + cls + '">' +
        '<span class="d">Dia ' + d + '</span>' +
        '<span class="v">' + (mark ? mark + ' ' : '') + l.rewards[d - 1] + '</span>' +
        '<span class="f">fichas' + (d === 7 ? ' + 🧊' : '') + '</span></div>';
    }
    var note = '';
    if (l.freezeWillSave) {
      note = '<p class="rr-note">🧊 Faltou ontem, mas teu gelo salva a sequência! Pega hoje pra não quebrar.</p>';
    } else if (l.streakBroken) {
      note = '<p class="rr-note">😢 A sequência quebrou. Sem problema: começa de novo no dia 1, bora!</p>';
    } else if (!l.claimedToday && l.streak > 0) {
      note = '<p class="rr-note">Volta todo dia pra manter o fogo aceso. Dia 7 paga 100 fichas + 1 gelo 🧊</p>';
    } else if (!l.claimedToday && l.streak === 0) {
      note = '<p class="rr-note">Pega teu primeiro prêmio e começa a sequência! Volta todo dia: dia 7 paga 100 fichas + 1 gelo 🧊</p>';
    }
    var actions = '';
    if (l.claimedToday) {
      actions = '<button class="rr-btn primary" disabled>✓ Prêmio de hoje pego — volta amanhã!</button>';
    } else if (doubleInFlight || foreignLoginReservation()) {
      actions = '<button class="rr-btn primary" disabled>🎬 Anúncio rodando…</button>' +
        '<button class="rr-btn ad" disabled>Dobrando +' + (l.nextReward * 2) + '…</button>';
    } else {
      actions = '<button class="rr-btn primary" id="rr-claim-login">Pegar +' + l.nextReward + ' fichas</button>';
      if (adsRewardedAvailable()) {
        actions += '<button class="rr-btn ad" id="rr-double-login">🎬 Dobrar com anúncio (+' + (l.nextReward * 2) + ')</button>';
      }
    }
    return '' +
      '<div class="rr-status">' +
        '<span class="rr-stat">🔥 ' + l.streak + (l.streak === 1 ? ' dia' : ' dias') + ' seguidos</span>' +
        '<span class="rr-stat">🧊 Gelo: ' + l.freezes + '/1</span>' +
        '<span class="rr-stat">🪙 ' + st.fichas + ' fichas</span>' +
      '</div>' + note +
      '<div class="rr-days">' + cells + '</div>' + actions +
      '<div class="rr-feedback" id="rr-feedback">' + esc(ui.feedback) + '</div>';
  }

  function missionsHtml(st) {
    var rows = '';
    st.missions.forEach(function (m) {
      var pct = Math.round((m.progress / m.target) * 100);
      var btn;
      if (m.claimed) btn = '<button class="rr-claim" disabled>✓ Pegou</button>';
      else if (m.done) btn = '<button class="rr-claim" data-claim="' + m.id + '">Pegar +' + m.reward + ' 🪙</button>';
      else btn = '<button class="rr-claim" disabled>Falta pouco…</button>';
      rows += '<div class="rr-mission">' +
        '<div class="rr-mtop"><span class="rr-mgame">' + esc(m.gameName) +
        ' <span class="rr-mlabel">· ' + esc(m.label) + '</span></span>' +
        '<span class="rr-mreward">+' + m.reward + ' 🪙</span></div>' +
        '<div class="rr-bar-track"><div class="rr-bar-fill" style="width:' + pct + '%"></div></div>' +
        '<div class="rr-mrow"><span class="rr-mprog">' + m.progress + '/' + m.target + '</span>' + btn +
        '<a class="rr-play" href="' + esc(gameUrl(m.game)) + '">Jogar ▶</a></div></div>';
    });
    var labels = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
    var dots = '';
    for (var i = 0; i < 7; i++) {
      var dayKey = addDays(st.week.monday, i);
      var on = st.week.weekDays.indexOf(dayKey) !== -1;
      dots += '<div class="rr-dot' + (on ? ' on' : '') + '"><span>' + labels[i] + '</span><span>' + (on ? '✓' : '·') + '</span></div>';
    }
    var chestBtn;
    if (st.week.chestClaimed) chestBtn = '<button class="rr-btn primary" disabled>✓ Baú da semana aberto</button>';
    else if (st.week.chestReady) chestBtn = '<button class="rr-btn primary" id="rr-chest">🎁 Abrir baú (+150 fichas)</button>';
    else chestBtn = '<button class="rr-btn primary" disabled>🎁 Baú: completa os 7 dias (' + st.week.days + '/7)</button>';
    var expired = st.missionsExpired > 0
      ? '<p class="rr-note">⏰ ' + st.missionsExpired + ' recompensa(s) de ontem expiraram sem pegar. Hoje tem missões novas!</p>'
      : '';
    return expired + rows +
      '<div class="rr-week"><div class="rr-mtop"><span class="rr-mgame">Semana completa</span>' +
      '<span class="rr-mreward">' + st.week.days + '/7 dias</span></div>' +
      '<div class="rr-weekdots">' + dots + '</div>' + chestBtn + '</div>' +
      '<div class="rr-feedback" id="rr-feedback">' + esc(ui.feedback) + '</div>' +
      '<p class="rr-small">Completa as 3 missões do dia pra marcar o dia. Missão não pega expira na virada do dia (meia-noite de Fortaleza).</p>';
  }

  function renderBar(st) {
    if (!ui.bar) return;
    var claimable = st.missions.filter(function (m) { return m.done && !m.claimed; }).length;
    var loginBadge = st.login.canClaim ? '<span class="rr-badge">!</span>' : '';
    var missionBadge = claimable > 0 ? '<span class="rr-badge">' + claimable + '</span>' : '';
    ui.bar.innerHTML =
      '<span class="rr-chip">🪙 ' + st.fichas + '</span>' +
      '<button class="rr-openbtn" id="rr-open-login">📅 Prêmio do dia' + loginBadge + '</button>' +
      '<button class="rr-openbtn" id="rr-open-missions">🎯 Missões' + missionBadge + '</button>';
    ui.bar.querySelector('#rr-open-login').addEventListener('click', function () { openPanel('login'); });
    ui.bar.querySelector('#rr-open-missions').addEventListener('click', function () { openPanel('missions'); });
  }

  function renderPanel() {
    if (!ui.open) return;
    var st = getState();
    ui.cardTitle.textContent = ui.open === 'login' ? '📅 Prêmio de login' : '🎯 Missões de hoje';
    ui.cardBody.className = 'rr-body rr-body-' + ui.open;
    ui.cardBody.innerHTML = ui.open === 'login' ? loginHtml(st) : missionsHtml(st);
    bindPanel(st);
  }

  function setFeedback(msg) {
    ui.feedback = msg || '';
    var el = ui.cardBody && ui.cardBody.querySelector('#rr-feedback');
    if (el) el.textContent = ui.feedback;
  }

  function bindPanel(st) {
    var claimBtn = ui.cardBody.querySelector('#rr-claim-login');
    if (claimBtn) claimBtn.addEventListener('click', function () {
      claimBtn.disabled = true;
      Promise.resolve(claimLogin()).then(function (r) {
        if (r.ok) {
          ui.feedback = '🪙 +' + r.fichas + ' fichas! ' + (r.freezeUsed ? 'O gelo salvou tua sequência 🧊' : 'Sequência: ' + r.streak + ' dias 🔥');
          toast('🪙 +' + r.fichas + ' fichas do prêmio de login!');
        } else if (r.reason === 'busy') {
          ui.feedback = '🎬 Anúncio rodando — espera ele terminar pra pegar o prêmio.';
        } else {
          ui.feedback = 'Já pegou hoje. Volta amanhã!';
        }
        renderAll();
      }, function () {
        ui.feedback = '⏳ Espera um segundinho e tenta de novo.';
        renderAll();
      });
    });
    var doubleBtn = ui.cardBody.querySelector('#rr-double-login');
    if (doubleBtn) doubleBtn.addEventListener('click', function () {
      doubleBtn.disabled = true;
      doubleBtn.textContent = '🎬 Carregando anúncio…';
      if (claimBtn) claimBtn.disabled = true;
      var dblPromise = claimLoginDouble();
      renderAll();
      dblPromise.then(function (r) {
        if (r.ok) {
          ui.feedback = '🪙 +' + r.fichas + ' fichas (dobrado)! 🔥 ' + r.streak + ' dias seguidos';
          toast('🪙 +' + r.fichas + ' fichas — prêmio dobrado!');
        } else if (r.reason === 'already-claimed') {
          ui.feedback = 'Já pegou hoje. Volta amanhã!';
        } else {
          ui.feedback = 'Anúncio indisponível agora 😕 Pega o prêmio normal ou tenta já já.';
        }
        renderAll();
      });
    });
    var claimBtns = ui.cardBody.querySelectorAll('[data-claim]');
    Array.prototype.forEach.call(claimBtns, function (b) {
      b.addEventListener('click', function () {
        b.disabled = true;
        Promise.resolve(claimMission(b.getAttribute('data-claim'))).then(function (r) {
          ui.feedback = r.ok ? '🪙 +' + r.fichas + ' fichas da missão!'
            : (r.reason === 'busy' ? '⏳ Espera um segundinho e tenta de novo.' : 'Essa missão ainda não tá pronta.');
          if (r.ok) toast('🪙 +' + r.fichas + ' fichas da missão!');
          renderAll();
        }, function () {
          ui.feedback = '⏳ Espera um segundinho e tenta de novo.';
          renderAll();
        });
      });
    });
    var chestBtn = ui.cardBody.querySelector('#rr-chest');
    if (chestBtn) chestBtn.addEventListener('click', function () {
      chestBtn.disabled = true;
      Promise.resolve(claimWeeklyChest()).then(function (r) {
        ui.feedback = r.ok ? '🎁 Baú aberto: +150 fichas! Semana perfeita!'
          : (r.reason === 'busy' ? '⏳ Espera um segundinho e tenta de novo.' : 'Baú ainda não tá pronto.');
        if (r.ok) toast('🎁 Baú da semana: +150 fichas!');
        renderAll();
      }, function () {
        ui.feedback = '⏳ Espera um segundinho e tenta de novo.';
        renderAll();
      });
    });
  }

  function renderAll() {
    if (!ui.mounted) return;
    var st = getState();
    ui.lastDay = st.today;
    renderBar(st);
    renderPanel();
  }

  function openPanel(name) {
    if (name !== 'login' && name !== 'missions') name = 'login';
    if (!ui.mounted) { ui.pendingPanel = name; return; }
    var wasOpen = !!ui.open;
    ui.open = name;
    ui.feedback = '';
    ui.overlay.hidden = false;
    renderBar(getState());
    renderPanel();
    try {
      if (window.history && window.history.pushState) {
        if (wasOpen) window.history.replaceState({ rrPanel: name }, '');
        else window.history.pushState({ rrPanel: name }, '');
      }
    } catch (e) {}
  }
  function hidePanel() {
    ui.open = null;
    ui.feedback = '';
    if (ui.overlay) ui.overlay.hidden = true;
  }
  function closePanel() {
    if (!ui.open) return;
    /* volta um passo no history: o popstate esconde o painel.
       Se não houver state nosso, esconde direto. */
    var hasState = false;
    try { hasState = !!(window.history && window.history.state && window.history.state.rrPanel); } catch (e) {}
    if (hasState) window.history.back();
    else hidePanel();
  }

  function mountUi() {
    if (typeof document === 'undefined' || !document.getElementById) return;
    var mount = document.getElementById('resenha-retention-mount');
    if (!mount) return;
    if (!document.getElementById('rr-style')) {
      var style = document.createElement('style');
      style.id = 'rr-style';
      style.textContent = CSS;
      document.head.appendChild(style);
    }
    ui.mount = mount;
    ui.bar = document.createElement('div');
    ui.bar.className = 'rr-bar';
    mount.appendChild(ui.bar);

    ui.overlay = document.createElement('div');
    ui.overlay.className = 'rr-overlay';
    ui.overlay.hidden = true;
    ui.overlay.innerHTML =
      '<div class="rr-card" role="dialog" aria-modal="true" aria-label="Retenção do Resenha">' +
        '<div class="rr-head"><div class="rr-title"></div>' +
        '<button class="rr-close" aria-label="Fechar">✕</button></div>' +
        '<div class="rr-body"></div></div>';
    document.body.appendChild(ui.overlay);
    ui.cardTitle = ui.overlay.querySelector('.rr-title');
    ui.cardBody = ui.overlay.querySelector('.rr-body');
    ui.overlay.querySelector('.rr-close').addEventListener('click', closePanel);
    ui.overlay.addEventListener('click', function (e) {
      if (e.target === ui.overlay) closePanel();
    });

    window.addEventListener('popstate', function () {
      if (ui.open) hidePanel();
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && todayKey() !== ui.lastDay) renderAll();
    });
    window.setInterval(function () {
      if (todayKey() !== ui.lastDay) renderAll();
    }, 30000);
    window.addEventListener('resenha-fichas', function () { renderBar(getState()); });

    ui.mounted = true;
    renderAll();
    if (ui.pendingPanel) {
      var p = ui.pendingPanel;
      ui.pendingPanel = null;
      openPanel(p);
    }
  }

  /* ---------- API pública ---------- */
  window.ResenhaRetention = {
    track: track,
    todayKey: todayKey,
    getState: getState,
    claimLogin: claimLogin,
    claimLoginDouble: claimLoginDouble,
    claimMission: claimMission,
    claimWeeklyChest: claimWeeklyChest,
    openPanel: openPanel,
    closePanel: closePanel,
    LOGIN_REWARDS: LOGIN_REWARDS.slice(),
    WEEKLY_CHEST: WEEKLY_CHEST,
    POOL: POOL.map(function (m) {
      return { id: m.id, game: m.game, event: m.event, target: m.target, reward: m.reward, label: m.label };
    })
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', mountUi);
    } else {
      mountUi();
    }
  }
})();
