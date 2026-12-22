/* ============================================================
   RESENHA GAMES — Online unificado + ranqueada (22/12/2026)
   ------------------------------------------------------------
   Módulo compartilhado por Dominó, Uno e Sinuca (e próximos).
   Carregar igual ao resenha-ads.js:
     <script src="../resenha-online.js"></script>
   Depois: ResenhaOnline.init({ jogo, titulo, cor, adapter })

   O que mora aqui (igual nos 3 jogos):
   - Identidade: auth anônimo Firebase (identitytoolkit REST,
     mesmo padrão dos jogos), sessão COMPARTILHADA em
     localStorage `resenha_auth`. Se já existe sessão de um jogo
     (domino_fb_auth_v1 / uno_fb_auth_v1 / sinuca_fb_auth_v1),
     ela é ADOTADA (não cria segunda conta) e sincronizada pras
     outras chaves, pra sala e ranking usarem o MESMO uid.
     uid é abstrato: login futuro troca só identidade().
   - Personagem: `resenha_profile` {name, avatarId} do hub,
     16 avatares (assets/avatar-N-0.js, emoji de reserva).
   - Tela online, fila ranqueada por rating, presença global,
     ranking (Elo + pontos), revanche (protocolo seção 6).
   - Transporte: REST RTDB com ?auth=idToken, polling leve.
     Nenhum SSE novo (lição das salas: pool de conexões).

   Degradação pré-regras-v10: fila/presença/ranking recusados
   (401/403) viram "em breve" nos botões; sala privada (fluxo
   atual de cada jogo, via adapter) funciona igual.

   Sala privada = amistosa (sem rating/pontos).
   ⚡ Jogar agora = ranqueada (pareia por rating).
   ============================================================ */
(function (global) {
"use strict";

/* ---------------- constantes ---------------- */
var DB_URL = "https://resenha-games-feba2-default-rtdb.firebaseio.com";
/* apiKey web pública do projeto resenha-games-feba2 (a mesma já
   presente nos jogos; a segurança mora nas regras do RTDB). */
var API_KEY = "AIzaSyAOrAFZeaKBwUrXEKA0b_P4dloso8f7Ecc";
var AUTH_BASE = "https://identitytoolkit.googleapis.com";
var TOKEN_BASE = "https://securetoken.googleapis.com";
var AUTH_KEY = "resenha_auth";
var AUTH_KEYS_JOGOS = ["domino_fb_auth_v1", "uno_fb_auth_v1", "sinuca_fb_auth_v1"];
var PROFILE_KEY = "resenha_profile";
var AVATAR_EMOJIS = ["🍺","👵","🤵","🧓","🧺","💁‍♀️","😏","👴🏻",
                     "🧔","👩‍🍳","🎤","🎱","📣","🎣","🏍️","🥟"];
var AVA_LEGACY = { ze:0, vovo:1, garcom:2, cida:3, feirante:4, patroa:5, tiao:6, vovotremedeira:7 };
var RATING_INICIAL = 1000, ELO_K = 32;
var FILA_HEARTBEAT_MS = 10000, FILA_POLL_MS = 2000, FILA_FANTASMA_MS = 30000;
/* claim só em entrada com heartbeat fresco (≤30s) e fantasma
   (>30s sem heartbeat) é apagado por quem está na fila — o
   equivalente REST do onDisconnect (regras v11 liberam o delete
   de terceiro a partir de 30s; antes disso o claim já ignora) */
var FILA_CLAIM_FRESCA_MS = 30000;
var VS_MIN_MS = 1400; /* splash VS fica no mínimo isso antes da partida */
var PRESENCA_HEARTBEAT_MS = 20000, PRESENCA_POLL_MS = 10000, PRESENCA_FRESCA_MS = 60000;
var OFFLINE_TETO_DIA = 100;
var REVANCHE_PRAZO_MS = 30000;

/* ---------------- estado ---------------- */
var S = {
  jogo: null, titulo: "Resenha", cor: "#16a34a", adapter: {},
  assetsBase: "../assets/", onFechar: null, semTimers: false, vsMinMs: VS_MIN_MS,
  transporte: null,          /* injetável p/ testes: {req(method,path,body,opts)} */
  storage: null,             /* injetável p/ testes */
  nowFn: function () { return Date.now(); },
  uid: null, idToken: null, refreshToken: null, tokenExp: 0,
  serverOffset: 0, offsetKnown: false,
  emBreve: false,            /* true quando fila/presença/ranking dão 401/403 */
  meuRating: null, meuRankingCache: null,
  presencaTimer: null, presencaPollTimer: null, presencaAtiva: false,
  fila: null,                /* estado da fila quando procurando */
  overlay: null, telaAtual: null,
  nav: { pilha: [], ativo: false, id: 0, seq: 0, consumindo: false,
         reempurrar: false, avisoVoltar: null, personagemVoltar: null },
  avatarCarregado: {},
  ratingsOnline: {}, ratingsOnlineTs: 0, ultimaPresenca: null
};

function agora() { return S.nowFn(); }
function serverNow() { return agora() + S.serverOffset; }
function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
function storage() {
  if (S.storage) return S.storage;
  try { return global.localStorage; } catch (e) { return null; }
}
function lsGet(k) { try { var s = storage(); return s ? s.getItem(k) : null; } catch (e) { return null; } }
function lsSet(k, v) { try { var s = storage(); if (s) s.setItem(k, v); } catch (e) {} }

/* ---------------- regras puras (testáveis) ---------------- */
function normAvatarId(v) {
  if (typeof v === "string" && AVA_LEGACY[v] != null) return AVA_LEGACY[v];
  var n = Number(v);
  return (n >= 0 && n < 16 && String(n) === String(v).trim()) ? n : 0;
}
var PALAVROES = ["porra","caralho","buceta","cuzao","fdp","puta","viado","corno",
  "merda","cacete","xota","arrombado","desgraca","bosta","pqp","vsf","tnc","otario"];
function nomeValido(nome) {
  var n = String(nome || "").trim().slice(0, 14);
  if (!n) return false;
  var limpo = n.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
               .replace(/[^a-z0-9]/g, "");
  for (var i = 0; i < PALAVROES.length; i++)
    if (limpo.indexOf(PALAVROES[i]) >= 0) return false;
  return true;
}
function liga(rating) {
  var r = (typeof rating === "number" && isFinite(rating)) ? rating : RATING_INICIAL;
  if (r < 1100) return { nome: "Iniciante", icone: "🌱" };
  if (r < 1300) return { nome: "Amador", icone: "⭐" };
  if (r < 1500) return { nome: "Profissional", icone: "🔥" };
  return { nome: "Lenda", icone: "👑" };
}
/* Elo: devolve [novoA, novoB]; scoreA = 1 vitória, 0 derrota, 0.5 empate */
function elo(ratingA, ratingB, scoreA) {
  var esperadoA = 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
  var delta = Math.round(ELO_K * (scoreA - esperadoA));
  return [ratingA + delta, ratingB - delta];
}
/* Faixa de pareamento pela espera (o maior dos dois tempos):
   ≤8s ±100 · ≤16s ±250 · ≤25s ±500 · >25s qualquer (fallback).
   Dentro da faixa vale sempre o rating mais próximo. */
function faixaPermitida(esperaMs) {
  if (esperaMs <= 8000) return 100;
  if (esperaMs <= 16000) return 250;
  if (esperaMs <= 25000) return 500;
  return Infinity;
}
/* Escolhe o parceiro: esperando, fresco (heartbeat ≤30s p/ claim), outro uid,
   rating mais próximo dentro da faixa; desempate: espera há mais tempo.
   Só tenta parear quem chegou DEPOIS (ou empate de chegada: uid maior)
   — assim nunca há claim cruzado (os dois criando sala um pro outro);
   o anfitrião é quem pareou, como no contrato. A faixa alarga com a
   espera dos dois, então o que chegou depois continua tentando. */
function escolherCandidato(fila, meuUid, meuRating, meuDesde, agoraMs) {
  var melhor = null;
  Object.keys(fila || {}).forEach(function (uid) {
    if (uid === meuUid) return;
    var e = fila[uid];
    if (!e || e.estado !== "esperando") return;
    if (typeof e.ts !== "number" || agoraMs - e.ts > FILA_CLAIM_FRESCA_MS) return;
    var desde = (typeof e.desde === "number") ? e.desde : e.ts;
    var euDepois = meuDesde > desde || (meuDesde === desde && String(meuUid) > String(uid));
    if (!euDepois) return;
    var espera = Math.max(agoraMs - meuDesde, agoraMs - desde);
    var delta = Math.abs((e.rating || RATING_INICIAL) - meuRating);
    if (delta > faixaPermitida(espera)) return;
    if (!melhor || delta < melhor.delta ||
        (delta === melhor.delta && desde < melhor.desde))
      melhor = { uid: uid, entrada: e, delta: delta, desde: desde };
  });
  if (!melhor) return null;
  /* alto×baixo nunca rouba de quem está mais perto: se outro jogador
     esperando (fresco) está mais perto do candidato que eu E dentro
     da faixa dele, deixo o par mais próximo se formar no tick dele */
  var ratingCand = melhor.entrada.rating || RATING_INICIAL;
  var roubaria = false;
  Object.keys(fila || {}).forEach(function (uid) {
    if (uid === meuUid || uid === melhor.uid || roubaria) return;
    var e = fila[uid];
    if (!e || e.estado !== "esperando") return;
    if (typeof e.ts !== "number" || agoraMs - e.ts > FILA_CLAIM_FRESCA_MS) return;
    var desde = (typeof e.desde === "number") ? e.desde : e.ts;
    var deltaOutro = Math.abs((e.rating || RATING_INICIAL) - ratingCand);
    var esperaOutro = Math.max(agoraMs - desde, agoraMs - melhor.desde);
    if (deltaOutro < melhor.delta &&
        deltaOutro <= faixaPermitida(esperaOutro)) roubaria = true;
  });
  return roubaria ? null : melhor;
}
function ordenarRanking(mapa) {
  return Object.keys(mapa || {}).map(function (uid) {
    var r = mapa[uid] || {};
    return { uid: uid, nome: r.nome || "Jogador", avatarId: normAvatarId(r.avatarId),
             rating: (typeof r.rating === "number") ? r.rating : RATING_INICIAL,
             pontos: r.pontos || 0, vitorias: r.vitorias || 0, derrotas: r.derrotas || 0 };
  }).sort(function (a, b) {
    return (b.rating - a.rating) || (b.pontos - a.pontos) || (b.vitorias - a.vitorias);
  });
}
function sanitizarMatchId(id) {
  return String(id || "").replace(/[.#$\[\]\/]/g, "-").slice(0, 120);
}

/* ---------------- personagem ---------------- */
function personagem() {
  var p = null;
  try { p = JSON.parse(lsGet(PROFILE_KEY)); } catch (e) {}
  if (p && typeof p === "object" && String(p.name || "").trim()) {
    return { nome: String(p.name).trim().slice(0, 14),
             avatarId: normAvatarId(p.avatarId), criado: true };
  }
  /* migração: apelido antigo de Dominó/Sinuca vira o perfil */
  var nick = lsGet("domino_nick") || lsGet("sinuca_nick");
  if (nick && String(nick).trim()) {
    var migrado = { name: String(nick).trim().slice(0, 14), avatarId: 0 };
    lsSet(PROFILE_KEY, JSON.stringify(migrado));
    return { nome: migrado.name, avatarId: 0, criado: true, migrado: true };
  }
  return { nome: "", avatarId: 0, criado: false };
}
function salvarPersonagem(nome, avatarId) {
  nome = String(nome || "").trim().slice(0, 14);
  if (!nomeValido(nome)) return false;
  lsSet(PROFILE_KEY, JSON.stringify({ name: nome, avatarId: normAvatarId(avatarId) }));
  return true;
}

/* ---------------- identidade (auth anônimo) ---------------- */
function carregarAuth() {
  if (S.refreshToken) return;
  var chaves = [AUTH_KEY].concat(AUTH_KEYS_JOGOS);
  for (var i = 0; i < chaves.length; i++) {
    try {
      var a = JSON.parse(lsGet(chaves[i]));
      if (a && a.refreshToken) { S.refreshToken = a.refreshToken; S.uid = a.uid || null; return; }
    } catch (e) {}
  }
}
function salvarAuth() {
  var v = JSON.stringify({ refreshToken: S.refreshToken, uid: S.uid });
  lsSet(AUTH_KEY, v);
  /* sincroniza pras chaves dos jogos: sala e ranking, mesmo uid */
  AUTH_KEYS_JOGOS.forEach(function (k) { lsSet(k, v); });
}
function fetchFn() { return global.fetch.bind(global); }
async function signUp() {
  var r = await fetchFn()(AUTH_BASE + "/v1/accounts:signUp?key=" + encodeURIComponent(API_KEY), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ returnSecureToken: true }) });
  if (!r.ok) { var e = new Error("auth signUp falhou (" + r.status + ")"); e.status = r.status; throw e; }
  var j = await r.json();
  S.idToken = j.idToken; S.refreshToken = j.refreshToken; S.uid = j.localId;
  S.tokenExp = agora() + (parseInt(j.expiresIn || "3600", 10) * 1000);
  salvarAuth();
  return S.uid;
}
var refreshPromise = null, lastRefreshAt = 0;
async function refresh() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async function () {
    carregarAuth();
    if (!S.refreshToken) return signUp();
    var r = await fetchFn()(TOKEN_BASE + "/v1/token?key=" + encodeURIComponent(API_KEY), {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=refresh_token&refresh_token=" + encodeURIComponent(S.refreshToken) });
    if (!r.ok) {
      var msg = "";
      try { var ej = await r.json(); msg = (ej && ej.error && ej.error.message) || ""; } catch (e) {}
      /* só cria usuário novo se o refresh token morreu de vez; erro
         transitório não pode trocar a identidade no meio do jogo */
      if (/INVALID_REFRESH_TOKEN|TOKEN_EXPIRED|USER_NOT_FOUND|USER_DISABLED/.test(msg)) {
        S.refreshToken = null; S.idToken = null;
        return signUp();
      }
      var e2 = new Error("refresh falhou (" + r.status + " " + msg + ")"); e2.status = r.status; throw e2;
    }
    var j = await r.json();
    S.idToken = j.id_token; S.refreshToken = j.refresh_token || S.refreshToken;
    S.uid = j.user_id || S.uid;
    S.tokenExp = agora() + (parseInt(j.expires_in || "3600", 10) * 1000);
    lastRefreshAt = agora(); salvarAuth();
    return S.uid;
  })();
  try { return await refreshPromise; } finally { refreshPromise = null; }
}
async function ensureToken(force) {
  if (!S.idToken || agora() > S.tokenExp - 60000) await refresh();
  else if (force && agora() - lastRefreshAt > 8000) await refresh();
  return S.idToken;
}
async function identidade() {
  if (S.transporte && S.transporte.identidade) {
    S.uid = await S.transporte.identidade();
  } else {
    carregarAuth();
    await ensureToken(false);
  }
  var p = personagem();
  return { uid: S.uid, nome: p.nome || "Jogador", avatarId: p.avatarId };
}

/* ---------------- transporte RTDB REST ---------------- */
function notarTsServidor(body, value, t0) {
  /* escrita com {'.sv':'timestamp'} devolve o valor resolvido:
     daí sai o offset do relógio do servidor */
  if (!body || typeof body !== "object" || !value || typeof value !== "object") return;
  ["ts", "desde", "atualizadoEm"].forEach(function (k) {
    if (body[k] && body[k][".sv"] === "timestamp" && typeof value[k] === "number") {
      S.serverOffset = value[k] - ((t0 + agora()) / 2);
      S.offsetKnown = true;
    }
  });
}
async function req(method, path, body, opts) {
  opts = opts || {};
  if (S.transporte) {
    var rt = await S.transporte.req(method, path, body, opts);
    notarTsServidor(body, rt && rt.value, agora());
    return rt;
  }
  await ensureToken(false);
  var doFetch = function () {
    var headers = { "Content-Type": "application/json" };
    if (opts.wantEtag) headers["X-Firebase-ETag"] = "true";
    if (opts.etag) headers["if-match"] = opts.etag;
    return fetchFn()(DB_URL + "/" + path + ".json?auth=" + encodeURIComponent(S.idToken), {
      method: method, headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body) });
  };
  var t0 = agora();
  var r = await doFetch();
  if (r.status === 401) { await ensureToken(true); t0 = agora(); r = await doFetch(); }
  if (r.status === 412) { var ec = new Error("etag conflict"); ec.status = 412; throw ec; }
  if (!r.ok) { var e = new Error("RTDB " + method + " " + path + " -> " + r.status); e.status = r.status; throw e; }
  var value = null;
  try { value = await r.json(); } catch (e3) { value = null; }
  notarTsServidor(body, value, t0);
  return { value: value, etag: (r.headers && r.headers.get) ? r.headers.get("ETag") : null, status: r.status };
}
function ehEmBreve(e) { return e && (e.status === 401 || e.status === 403); }
function marcarEmBreve(e) { if (ehEmBreve(e)) S.emBreve = true; return S.emBreve; }

/* ---------------- UI (overlay fullscreen, sem rolagem) ---------------- */
function temDOM() { return typeof document !== "undefined" && !!document.body; }
function carregarAvatar(id) {
  if (!temDOM() || S.avatarCarregado[id]) return;
  S.avatarCarregado[id] = true;
  var s = document.createElement("script");
  s.src = S.assetsBase + "avatar-" + id + "-0.js";
  s.onload = aplicarAvatares;
  document.head.appendChild(s);
}
function aplicarAvatares() {
  if (!temDOM()) return;
  document.querySelectorAll("img[data-ro-img]").forEach(function (im) {
    var u = global.__IMG && global.__IMG[im.getAttribute("data-ro-img")];
    if (u && im.getAttribute("src") !== u) im.src = u;
  });
}
function avatarHTML(id, classe) {
  id = normAvatarId(id);
  carregarAvatar(id);
  var chave = "assets/avatar-" + id + ".png";
  var u = (global.__IMG && global.__IMG[chave]) || "";
  return '<span class="ro-ava ' + (classe || "") + '">' + AVATAR_EMOJIS[id] +
    '<img data-ro-img="' + chave + '"' + (u ? ' src="' + u + '"' : "") +
    ' alt="" onerror="if(this.getAttribute(\'src\'))this.remove()"></span>';
}
function injetarCSS() {
  if (!temDOM() || document.getElementById("ro-css")) return;
  var st = document.createElement("style");
  st.id = "ro-css";
  st.textContent = [
    /* base (também vale p/ revanche dentro de container do jogo) */
    ".ro-btn{border:1.5px solid rgba(250,204,21,.45);border-radius:20px;cursor:pointer;color:#fff;",
    "font-weight:800;background:linear-gradient(180deg,rgba(15,66,42,.94),rgba(6,36,22,.96));",
    "padding:14px;font-size:18px;width:100%;font-family:inherit;",
    "box-shadow:0 7px 18px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.13)}",
    ".ro-btn:active{transform:scale(.98)}",
    ".ro-btn:disabled{opacity:.55;cursor:default;filter:saturate(.5)}",
    ".ro-btn.principal{background:linear-gradient(180deg,",
    "color-mix(in srgb,var(--ro-cor,#16a34a) 70%,#fff),var(--ro-cor,#16a34a) 48%,",
    "color-mix(in srgb,var(--ro-cor,#16a34a) 72%,#000));border:2px solid rgba(250,204,21,.85);",
    "font-size:22px;padding:18px 16px;text-shadow:0 1px 2px rgba(0,0,0,.35);",
    "box-shadow:0 0 26px color-mix(in srgb,var(--ro-cor,#16a34a) 55%,transparent),",
    "0 8px 0 rgba(0,0,0,.35),inset 0 2px 0 rgba(255,255,255,.45)}",
    ".ro-btn small{display:block;font-size:13px;font-weight:700;color:#86efac;margin-top:3px}",
    ".ro-btn.principal small{color:rgba(255,255,255,.94)}",
    ".ro-linha{display:flex;gap:10px}.ro-linha>*{flex:1}",
    ".ro-centro{text-align:center}",
    ".ro-contador{font-size:20px;font-weight:800}",
    ".ro-ava{position:relative;display:inline-flex;align-items:center;justify-content:center;",
    "width:44px;height:44px;border-radius:50%;font-size:24px;overflow:hidden;flex:none;",
    "background:radial-gradient(circle at 35% 30%,#2c7a4e,#0d3d26);",
    "border:2.5px solid rgba(250,204,21,.85);box-shadow:0 4px 12px rgba(0,0,0,.45)}",
    ".ro-ava img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}",
    ".ro-ava.grande{width:104px;height:104px;font-size:54px;border-width:3px}",
    ".ro-ava.pequeno{width:42px;height:42px;font-size:21px}",
    /* overlay: fundo de boteco (gradientes + luzes bokeh, sem imagem) */
    "#ro-overlay{position:fixed;inset:0;z-index:99990;display:flex;flex-direction:column;",
    "color:#fff;overflow:hidden;padding:12px;box-sizing:border-box;",
    "font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;",
    "background:",
    "radial-gradient(ellipse 120% 58% at 50% -15%,rgba(255,183,77,.30),rgba(255,183,77,0) 60%),",
    "radial-gradient(circle 48px at 8% 12%,rgba(255,176,66,.38),rgba(255,176,66,0) 70%),",
    "radial-gradient(circle 30px at 88% 7%,rgba(255,196,86,.34),rgba(255,196,86,0) 70%),",
    "radial-gradient(circle 66px at 97% 34%,rgba(255,160,60,.20),rgba(255,160,60,0) 70%),",
    "radial-gradient(circle 40px at 3% 47%,rgba(255,190,90,.18),rgba(255,190,90,0) 70%),",
    "radial-gradient(circle 92px at 86% 93%,rgba(255,170,70,.22),rgba(255,170,70,0) 70%),",
    "radial-gradient(circle 56px at 9% 89%,rgba(64,199,120,.20),rgba(64,199,120,0) 70%),",
    "radial-gradient(ellipse 130% 55% at 50% 116%,rgba(18,110,64,.55),rgba(18,110,64,0) 65%),",
    "linear-gradient(180deg,#0d3524 0%,#07271a 42%,#041a10 100%)}",
    "#ro-overlay *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}",
    /* prateleira de garrafas desfocada + balcão de madeira embaixo */
    "#ro-overlay::before{content:'';position:absolute;left:0;right:0;top:70px;height:76px;",
    "opacity:.16;pointer-events:none;filter:blur(5px);",
    "-webkit-mask-image:linear-gradient(90deg,transparent,#000 16%,#000 84%,transparent);",
    "mask-image:linear-gradient(90deg,transparent,#000 16%,#000 84%,transparent);",
    "background:repeating-linear-gradient(90deg,rgba(255,205,120,.20) 0 10px,",
    "rgba(120,200,150,.13) 10px 20px,rgba(0,0,0,0) 20px 34px),",
    "linear-gradient(180deg,rgba(0,0,0,0) 0 62px,rgba(96,58,26,.9) 62px 68px,rgba(0,0,0,.4) 68px 76px)}",
    "#ro-overlay::after{content:'';position:absolute;left:0;right:0;bottom:0;height:9%;",
    "pointer-events:none;background:linear-gradient(180deg,rgba(146,92,42,0),rgba(110,66,28,.5));",
    "box-shadow:inset 0 2px 0 rgba(250,204,21,.16)}",
    "#ro-overlay .ro-top,#ro-overlay .ro-corpo{position:relative;z-index:1}",
    "#ro-overlay .ro-top{display:flex;align-items:center;gap:10px;min-height:52px}",
    "#ro-overlay .ro-voltar{width:48px;height:48px;flex:none;border-radius:50%;padding:0;",
    "background:radial-gradient(circle at 35% 30%,#1d7a4a,#0a4a2c);",
    "border:2px solid rgba(250,204,21,.65);color:#fff;font-size:32px;line-height:1;cursor:pointer;",
    "box-shadow:0 4px 14px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.35)}",
    "#ro-overlay .ro-titulo{flex:1;min-width:0;text-align:center;line-height:1.1;",
    "font-size:clamp(23px,6.6vw,31px);font-weight:900;font-style:italic;letter-spacing:.2px}",
    "#ro-overlay .ro-titulo.menor{font-size:clamp(19px,5.4vw,25px)}",
    "#ro-overlay .ro-t-txt{background:linear-gradient(180deg,#fff7d6,#ffd34d 55%,#e79b1e);",
    "-webkit-background-clip:text;background-clip:text;color:transparent;",
    "filter:drop-shadow(0 2px 3px rgba(0,0,0,.65))}",
    "#ro-overlay .ro-t-ico{font-style:normal}",
    "#ro-overlay .ro-corpo{flex:1;display:flex;flex-direction:column;gap:10px;min-height:0;",
    "justify-content:center}",
    "#ro-overlay .ro-col{display:flex;flex-direction:column;gap:10px;min-height:0;",
    "justify-content:center}",
    "#ro-overlay .ro-lobby{justify-content:flex-start}",
    "#ro-overlay .ro-lobby .ro-col{justify-content:flex-start}",
    "#ro-overlay .ro-lobby .ro-col-quem{flex:1;min-height:0}",
    /* card do jogador */
    "#ro-overlay .ro-jogador{display:flex;align-items:center;gap:12px;width:100%;text-align:left;",
    "cursor:pointer;color:#fff;font-family:inherit;padding:10px 14px 10px 10px;border-radius:20px;",
    "background:linear-gradient(180deg,rgba(16,64,42,.93),rgba(7,38,24,.95));",
    "border:1.5px solid rgba(250,204,21,.55);",
    "box-shadow:0 8px 22px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.14)}",
    "#ro-overlay .ro-jogador .ro-ava{width:58px;height:58px;font-size:30px}",
    "#ro-overlay .ro-jogador-info{flex:1;min-width:0}",
    "#ro-overlay .ro-jogador-nome{font-size:24px;font-weight:900;line-height:1.1;",
    "white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    "#ro-overlay .ro-liga{display:inline-flex;align-items:center;gap:5px;margin-top:4px;",
    "background:rgba(34,197,94,.16);border:1px solid rgba(74,222,128,.55);color:#bbf7d0;",
    "border-radius:999px;padding:2px 10px;font-size:13px;font-weight:800;white-space:nowrap}",
    "#ro-overlay .ro-rating-chip{flex:none;display:flex;align-items:center;gap:6px;",
    "background:rgba(0,0,0,.38);border:1.5px solid rgba(250,204,21,.7);border-radius:14px;",
    "padding:8px 12px;font-size:20px;font-weight:900;color:#fde68a}",
    /* herói Jogar agora */
    "#ro-overlay .ro-hero{display:flex;align-items:center;gap:10px;text-align:left;",
    "animation:ro-brilho 2.2s ease-in-out infinite}",
    "#ro-overlay .ro-hero:disabled{animation:none}",
    "@keyframes ro-brilho{0%,100%{box-shadow:0 0 22px color-mix(in srgb,var(--ro-cor,#16a34a) 50%,transparent),0 8px 0 rgba(0,0,0,.35),inset 0 2px 0 rgba(255,255,255,.45)}",
    "50%{box-shadow:0 0 42px color-mix(in srgb,var(--ro-cor,#16a34a) 75%,transparent),0 8px 0 rgba(0,0,0,.35),inset 0 2px 0 rgba(255,255,255,.45)}}",
    "#ro-overlay .ro-hero-ico{font-size:38px;filter:drop-shadow(0 0 9px rgba(255,220,80,.95))}",
    "#ro-overlay .ro-hero-txt{flex:1;font-size:30px;font-weight:900;line-height:1.05}",
    "#ro-overlay .ro-hero-txt small{font-size:14px}",
    "#ro-overlay .ro-hero-seta{font-size:30px;font-weight:900}",
    /* cards Criar/Entrar + Ranking */
    "#ro-overlay .ro-card-ico{display:inline-flex;align-items:center;justify-content:center;",
    "width:46px;height:46px;border-radius:50%;font-size:23px;margin-bottom:6px;",
    "background:radial-gradient(circle at 35% 30%,#1e7a4b,#083d24);",
    "border:1.5px solid rgba(250,204,21,.6);box-shadow:inset 0 1px 0 rgba(255,255,255,.3)}",
    "#ro-overlay .ro-acao{padding:15px 10px;font-size:19px;line-height:1.15}",
    "#ro-overlay .ro-ranking-btn{display:flex;align-items:center;gap:12px;text-align:left;",
    "font-size:23px;font-weight:900;padding:13px 16px}",
    "#ro-overlay .ro-ranking-btn .ro-card-ico{margin:0;width:48px;height:48px;font-size:26px;flex:none}",
    "#ro-overlay .ro-rk-txt{flex:1;line-height:1.1}",
    "#ro-overlay .ro-seta-circ{flex:none;width:36px;height:36px;border-radius:50%;",
    "border:1.5px solid rgba(250,204,21,.6);display:inline-flex;align-items:center;",
    "justify-content:center;font-size:23px;background:rgba(0,0,0,.3)}",
    /* painel quem tá online / ranking */
    "#ro-overlay .ro-painel{background:linear-gradient(180deg,rgba(10,48,31,.9),rgba(5,30,19,.94));",
    "border:1.5px solid rgba(250,204,21,.4);border-radius:20px;padding:12px 14px;min-height:0;",
    "display:flex;flex-direction:column;",
    "box-shadow:0 8px 22px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.1)}",
    "#ro-overlay .ro-painel h3{margin:0 0 6px;font-size:18px;font-weight:900}",
    "#ro-overlay .ro-lista{overflow-y:auto;min-height:0;scrollbar-width:none;flex:1;",
    "display:flex;flex-direction:column}",
    "#ro-overlay .ro-lista::-webkit-scrollbar{display:none}",
    "#ro-overlay .ro-item{display:flex;align-items:center;gap:11px;padding:9px 4px;flex:1 0 auto;",
    "font-size:16px;border-bottom:1px solid rgba(255,255,255,.08)}",
    "#ro-overlay .ro-item:last-child{border-bottom:0}",
    "#ro-overlay .ro-item.eu{background:rgba(74,222,128,.13);border-radius:14px;",
    "padding-left:8px;padding-right:8px}",
    "#ro-overlay .ro-item-info{flex:1;min-width:0}",
    "#ro-overlay .ro-item .ro-nome{flex:1;font-weight:800;white-space:nowrap;",
    "overflow:hidden;text-overflow:ellipsis}",
    "#ro-overlay .ro-item-info .ro-nome{display:block}",
    "#ro-overlay .ro-item .ro-liga{margin-top:2px;font-size:12px;padding:1px 8px}",
    "#ro-overlay .ro-ava-wrap{position:relative;flex:none;display:inline-flex}",
    "#ro-overlay .ro-dot{position:absolute;right:0;bottom:1px;width:13px;height:13px;z-index:1;",
    "border-radius:50%;background:#22c55e;border:2.5px solid #06281a;",
    "box-shadow:0 0 7px rgba(34,197,94,.9)}",
    "#ro-overlay .ro-jogo-chip{flex:none;display:inline-flex;align-items:center;gap:5px;",
    "background:rgba(0,0,0,.38);border:1px solid rgba(74,222,128,.5);border-radius:999px;",
    "padding:5px 11px;font-size:14px;font-weight:800;white-space:nowrap}",
    /* personagem / código */
    "#ro-overlay .ro-grade{display:grid;grid-template-columns:repeat(8,1fr);gap:8px;",
    "justify-items:center}",
    "#ro-overlay .ro-pick{position:relative;border:3px solid transparent;",
    "background:rgba(255,255,255,.12);border-radius:50%;padding:0;cursor:pointer;",
    "width:min(52px,10.5vw);aspect-ratio:1}",
    "#ro-overlay .ro-pick .ro-ava{width:100%;height:100%}",
    "#ro-overlay .ro-pick.sel{border-color:#facc15;box-shadow:0 0 14px rgba(250,204,21,.7)}",
    "#ro-overlay .ro-input{width:100%;font-size:20px;font-weight:700;text-align:center;",
    "border:2px solid rgba(250,204,21,.5);border-radius:14px;padding:14px;font-family:inherit}",
    "#ro-overlay .ro-codigo{font-size:22px;letter-spacing:6px;text-transform:uppercase}",
    "#ro-overlay .ro-erro{color:#fca5a5;font-weight:700;text-align:center;min-height:20px;",
    "font-size:14px}",
    /* fila minimalista: avatar pulsante, VS, só o timer, Cancelar */
    "#ro-overlay .ro-fila-col{align-items:center;text-align:center;flex:1;width:100%;",
    "justify-content:flex-start;gap:8px;padding-top:15vh}",
    "#ro-overlay .ro-fila-ava{position:relative;display:inline-flex;margin-bottom:12px}",
    "#ro-overlay .ro-fila-ava::before,#ro-overlay .ro-fila-ava::after{content:'';",
    "position:absolute;inset:-13px;border-radius:50%;pointer-events:none;",
    "border:3px solid rgba(163,255,120,.85);",
    "box-shadow:0 0 22px rgba(132,255,110,.65),inset 0 0 18px rgba(132,255,110,.45);",
    "animation:ro-pulso 1.8s ease-out infinite}",
    "#ro-overlay .ro-fila-ava::after{animation-delay:.9s}",
    "@keyframes ro-pulso{0%{transform:scale(.92);opacity:1}70%{opacity:.25}",
    "100%{transform:scale(1.3);opacity:0}}",
    "#ro-overlay .ro-fila-nome{font-size:27px;font-weight:900;line-height:1.15}",
    "#ro-overlay .ro-vs{font-size:40px;font-weight:900;letter-spacing:2px;color:#ffd34d;",
    "text-shadow:0 0 16px rgba(255,190,60,.65),0 3px 4px rgba(0,0,0,.6)}",
    "#ro-overlay .ro-fila-tempo{font-size:64px;font-weight:900;line-height:1;",
    "font-variant-numeric:tabular-nums;text-shadow:0 4px 18px rgba(0,0,0,.55)}",
    "#ro-overlay .ro-fila-espaco{flex:1}",
    "#ro-overlay .ro-fila-cancelar{width:min(320px,84%);border-radius:999px;padding:16px;",
    "font-size:21px;background:linear-gradient(180deg,rgba(255,255,255,.22),rgba(255,255,255,.08));",
    "border:1.5px solid rgba(255,255,255,.45)}",
    "#ro-overlay .ro-proc-nota{font-size:16px;font-weight:800;color:#fde68a;min-height:20px}",
    /* splash VS: eu × oponente, conectando, cancelar — sem rolagem */
    "#ro-overlay .ro-vs-col{align-items:center;text-align:center;flex:1;width:100%;",
    "justify-content:flex-start;gap:10px;padding-top:13vh}",
    "#ro-overlay .ro-vs-linha{display:flex;align-items:flex-start;justify-content:center;",
    "gap:4px;width:100%}",
    "#ro-overlay .ro-vs-jogador{flex:1;min-width:0;display:flex;flex-direction:column;",
    "align-items:center;gap:6px}",
    "#ro-overlay .ro-vs-jogador .ro-fila-ava{margin-bottom:4px}",
    "#ro-overlay .ro-vs-nome{font-size:23px;font-weight:900;line-height:1.15;max-width:100%;",
    "white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    "#ro-overlay .ro-vs-meio{flex:none;padding-top:34px;font-size:34px}",
    "#ro-overlay .ro-vs-jogador .ro-liga{font-size:11px;padding:2px 7px;max-width:100%}",
    "#ro-overlay .ro-vs-conectando{font-size:16px;font-weight:700;color:#bbf7d0}",
    /* paisagem: duas colunas compostas, tudo menor */
    "@media (max-height:500px){",
    " #ro-overlay{padding:8px 12px}",
    " #ro-overlay::before{top:52px;height:56px}",
    " #ro-overlay .ro-top{min-height:44px}",
    " #ro-overlay .ro-voltar{width:42px;height:42px;font-size:27px}",
    " #ro-overlay .ro-titulo{font-size:24px}",
    " #ro-overlay .ro-corpo{flex-direction:row;align-items:stretch}",
    " #ro-overlay .ro-corpo.ro-centro-corpo{flex-direction:column;justify-content:center}",
    " #ro-overlay .ro-col{flex:1;gap:8px}",
    " #ro-overlay .ro-lobby .ro-col{justify-content:center}",
    " #ro-overlay .ro-lobby .ro-col-acoes{flex:1.12}",
    " #ro-overlay .ro-jogador{padding:7px 12px 7px 8px}",
    " #ro-overlay .ro-jogador .ro-ava{width:46px;height:46px;font-size:24px}",
    " #ro-overlay .ro-jogador-nome{font-size:20px}",
    " #ro-overlay .ro-rating-chip{font-size:17px;padding:6px 10px}",
    " #ro-overlay .ro-btn{padding:9px;font-size:16px}",
    " #ro-overlay .ro-btn.principal{font-size:19px;padding:12px 14px}",
    " #ro-overlay .ro-hero-ico{font-size:30px}",
    " #ro-overlay .ro-hero-txt{font-size:24px}",
    " #ro-overlay .ro-hero-txt small{font-size:12.5px}",
    " #ro-overlay .ro-card-ico{width:34px;height:34px;font-size:18px;margin-bottom:3px}",
    " #ro-overlay .ro-acao{padding:9px 8px;font-size:16.5px}",
    " #ro-overlay .ro-ranking-btn{font-size:19px;padding:9px 14px}",
    " #ro-overlay .ro-ranking-btn .ro-card-ico{width:38px;height:38px;font-size:21px}",
    " #ro-overlay .ro-painel{padding:9px 12px}",
    " #ro-overlay .ro-painel h3{font-size:16px}",
    " #ro-overlay .ro-item{padding:6px 4px;font-size:15px}",
    " #ro-overlay .ro-ava.pequeno{width:36px;height:36px;font-size:18px}",
    " #ro-overlay .ro-grade{grid-template-columns:repeat(8,44px);justify-content:center}",
    " #ro-overlay .ro-pick{width:44px;height:44px}",
    " #ro-overlay .ro-fila-col{padding-top:1.5vh;gap:4px}",
    " #ro-overlay .ro-ava.grande{width:72px;height:72px;font-size:38px}",
    " #ro-overlay .ro-fila-ava{margin-bottom:7px}",
    " #ro-overlay .ro-fila-nome{font-size:22px}",
    " #ro-overlay .ro-vs{font-size:30px}",
    " #ro-overlay .ro-fila-tempo{font-size:44px}",
    " #ro-overlay .ro-fila-cancelar{padding:11px;font-size:18px}",
    " #ro-overlay .ro-vs-col{padding-top:2vh;gap:5px}",
    " #ro-overlay .ro-vs-nome{font-size:19px}",
    " #ro-overlay .ro-vs-meio{padding-top:20px}",
    " #ro-overlay .ro-vs-conectando{font-size:14px}",
    "}",
    "@media (prefers-reduced-motion:reduce){",
    " #ro-overlay .ro-hero,#ro-overlay .ro-fila-ava::before,",
    " #ro-overlay .ro-fila-ava::after{animation:none}",
    "}"
  ].join("\n");
  document.head.appendChild(st);
}
function abrirOverlay(html) {
  if (!temDOM()) return null;
  injetarCSS();
  fecharOverlay(true);
  var d = document.createElement("div");
  d.id = "ro-overlay";
  d.style.setProperty("--ro-cor", S.cor);
  d.innerHTML = html;
  document.body.appendChild(d);
  S.overlay = d;
  aplicarAvatares();
  return d;
}
function fecharOverlay(silencioso) {
  if (S.overlay && S.overlay.parentNode) S.overlay.parentNode.removeChild(S.overlay);
  S.overlay = null;
  if (!silencioso) pararPresenca(true);
}
/* ---------------- navegação (voltar do celular) ----------------
   Regra do Kelvin: voltar anda UMA tela por vez; só o menu inicial
   do jogo volta pro hub. O módulo é dono de UMA entrada sentinela
   {ro:1} no histórico enquanto o overlay está aberto, e de uma
   pilha interna de telas (online/código/ranking/fila/personagem/
   aviso). Voltar do celular (ou o botão ‹, que chama history.back()
   — mecanismo único) consome a sentinela: o módulo anda um passo na
   pilha e empurra a sentinela de novo; na raiz (lobby online) fecha
   o overlay pro menu do jogo, sem reempurrar.
   Fechamento programático (criar sala, entrar com código, pareou na
   fila) NÃO consome a sentinela: o jogo empurra lobby/partida por
   cima e a sentinela enterrada é pulada de forma transparente no
   popstate (history.back() de novo), então o voltar do lobby se
   comporta como antes. Se o fluxo falha e o overlay reabre (aviso)
   com a sentinela ainda no topo, ela é adotada — nunca empilha duas.
   fecharTelaOnline() com a sentinela no topo consome ela (back
   suprimido) pra não comer o próximo voltar do menu.
   Os jogos ignoram popstate com state.ro (guard nos 3). Modal de
   anúncio/compartilhar por cima empurra a entrada dele: o voltar
   fecha o modal e pousa na sentinela (roId igual) — aqui não faz
   nada, a tela do módulo continua. */
function navTopo() { return S.nav.pilha[S.nav.pilha.length - 1] || null; }
function temHistorico() {
  return typeof history !== "undefined" && !!history &&
         typeof history.pushState === "function";
}
function empurrarSentinela() {
  if (!temHistorico()) return;
  try {
    var st = history.state;
    if (st && st.ro) { S.nav.id = st.roId || S.nav.id; S.nav.ativo = true; return; }
    S.nav.id = ++S.nav.seq;
    history.pushState({ ro: 1, roId: S.nav.id }, "");
    S.nav.ativo = true;
  } catch (e) {}
}
function fecharInterno() {
  pararPresenca(true);
  fecharOverlay(true);
  S.telaAtual = null;
  S.nav.pilha = [];
  if (S.onFechar) { try { S.onFechar(); } catch (e) {} }
}
/* fechamento programático rumo ao jogo (sala/partida/offline):
   sentinela fica (adotada se reabrir, pulada se enterrada) */
function fecharProgramatico() {
  fecharOverlay(true);
  S.telaAtual = null;
  S.nav.pilha = [];
}
function renderTopo() {
  var topo = navTopo();
  if (topo === "online") abrirTelaOnline();
  else if (topo === "ranking") abrirRanking();
  else if (topo === "codigo") telaCodigo();
  else if (topo === "procurando") telaProcurando();
  else if (topo === "vs" && S.fila && S.fila.entrando) telaVS();
  else abrirTelaOnline();
}
/* um passo pra trás dentro do módulo (sentinela já consumida) */
function passoVoltar() {
  var topo = navTopo();
  if (topo === "vs") {
    /* voltar no splash = cancelar o pareamento (igual ao botão) */
    cancelarPareamento(false);
    S.nav.pilha = ["online"]; abrirTelaOnline(); empurrarSentinela();
    return;
  }
  if (topo === "procurando") cancelarFila();
  if (topo === "aviso") {
    if (S.nav.avisoVoltar === "online") {
      S.nav.pilha = ["online"]; abrirTelaOnline(); empurrarSentinela();
    } else fecharInterno();
    return;
  }
  if (topo === "personagem" && S.nav.personagemVoltar) {
    var cb = S.nav.personagemVoltar;
    S.nav.personagemVoltar = null;
    cb(); /* restaura/resolve e renderiza a anterior ou fecha */
    return;
  }
  if (S.nav.pilha.length > 1) {
    S.nav.pilha.pop();
    renderTopo();
    empurrarSentinela();
    return;
  }
  if (topo === "ranking" || topo === "procurando") {
    /* ranking aberto direto do menu: voltar cai no lobby online */
    S.nav.pilha = ["online"]; abrirTelaOnline(); empurrarSentinela();
    return;
  }
  fecharInterno(); /* raiz: lobby online -> menu do jogo */
}
/* botão ‹ / Cancelar / Beleza: mesmo caminho do voltar do celular */
function voltar() {
  if (S.nav.ativo && temHistorico()) {
    try { history.back(); return; } catch (e) {}
  }
  passoVoltar();
}
function aoPopState(e) {
  var st = e && e.state;
  if (S.nav.consumindo) { S.nav.consumindo = false; return; }
  if (st && st.ro) {
    if (S.overlay && S.nav.ativo && st.roId === S.nav.id) return;
    /* sentinela enterrada (lobby/partida por cima): pula transparente */
    S.nav.ativo = false;
    if (S.overlay) S.nav.reempurrar = true;
    try { history.back(); } catch (err) {}
    return;
  }
  if (S.nav.reempurrar) {
    S.nav.reempurrar = false;
    if (S.overlay) { empurrarSentinela(); return; }
  }
  if (!S.overlay || !S.nav.ativo) { S.nav.ativo = false; return; }
  /* a sentinela era o topo e foi consumida: um passo no módulo */
  S.nav.ativo = false;
  passoVoltar();
}
if (typeof window !== "undefined" && window.addEventListener)
  window.addEventListener("popstate", aoPopState);
function fecharTelaOnline() {
  var estavaAberto = !!S.overlay;
  pararPresenca(true);
  fecharOverlay(true);
  S.telaAtual = null;
  S.nav.pilha = [];
  /* sentinela no topo: consome pra não comer o próximo voltar.
     Enterrada (jogo já empurrou lobby/partida): não mexe — o pulo
     transparente no popstate cuida dela. */
  if ((estavaAberto || S.nav.ativo) && !S.nav.consumindo && temHistorico()) {
    try {
      var st = history.state;
      if (st && st.ro) {
        S.nav.ativo = false;
        S.nav.consumindo = true;
        history.back();
      }
    } catch (e) {}
  }
  if (S.onFechar) { try { S.onFechar(); } catch (e) {} }
}
function aviso(texto, voltarPara) {
  S.nav.avisoVoltar = voltarPara || null;
  if (!S.overlay) S.nav.pilha = ["aviso"];
  else if (navTopo() === "procurando" || navTopo() === "vs")
    S.nav.pilha[S.nav.pilha.length - 1] = "aviso";
  else if (navTopo() !== "aviso") S.nav.pilha.push("aviso");
  S.telaAtual = "aviso";
  var d = abrirOverlay(
    '<div class="ro-corpo ro-centro-corpo"><div class="ro-centro" style="font-size:19px;font-weight:700">' +
    esc(texto) + '</div><button class="ro-btn principal" id="ro-ok">Beleza</button></div>');
  if (!d) return;
  empurrarSentinela();
  d.querySelector("#ro-ok").addEventListener("click", voltar);
}

/* ---------------- personagem (tela) ---------------- */
function telaPersonagem(p, aoSalvar, aoVoltar) {
  if (!temDOM()) { aoSalvar(); return; }
  if (!S.overlay) S.nav.pilha = ["personagem"];
  else if (navTopo() !== "personagem") S.nav.pilha.push("personagem");
  S.telaAtual = "personagem";
  S.nav.personagemVoltar = aoVoltar;
  var escolhido = p.avatarId || 0;
  var grade = "";
  for (var i = 0; i < 16; i++)
    grade += '<button type="button" class="ro-pick' + (i === escolhido ? " sel" : "") +
             '" data-ava="' + i + '" aria-label="Avatar ' + (i + 1) + '">' +
             avatarHTML(i) + "</button>";
  for (var j = 0; j < 16; j++) carregarAvatar(j);
  var d = abrirOverlay(
    '<div class="ro-top"><button class="ro-voltar" id="ro-voltar" aria-label="Voltar">‹</button>' +
    '<span class="ro-titulo"><span class="ro-t-txt">Teu personagem</span></span></div>' +
    '<div class="ro-corpo"><div class="ro-col">' +
    '<div class="ro-grade">' + grade + "</div>" +
    '<input class="ro-input" id="ro-nome" maxlength="14" placeholder="Teu nome" value="' +
      esc(p.nome || "") + '" autocomplete="off">' +
    '<div class="ro-erro" id="ro-erro"></div>' +
    '<button class="ro-btn principal" id="ro-salvar">Salvar e jogar</button>' +
    "</div></div>");
  empurrarSentinela();
  d.querySelector("#ro-voltar").addEventListener("click", voltar);
  d.querySelectorAll(".ro-pick").forEach(function (b) {
    b.addEventListener("click", function () {
      escolhido = Number(b.dataset.ava);
      d.querySelectorAll(".ro-pick").forEach(function (x) {
        x.classList.toggle("sel", Number(x.dataset.ava) === escolhido);
      });
    });
  });
  d.querySelector("#ro-salvar").addEventListener("click", function () {
    var nome = d.querySelector("#ro-nome").value;
    if (!salvarPersonagem(nome, escolhido)) {
      d.querySelector("#ro-erro").textContent =
        nome.trim() ? "Esse nome não pode 😅 tenta outro" : "Escreve teu nome aí";
      return;
    }
    S.nav.personagemVoltar = null;
    if (S.nav.pilha.length > 1 && navTopo() === "personagem") S.nav.pilha.pop();
    fecharOverlay(true);
    aoSalvar(personagem());
  });
}
function garantirPersonagem() {
  var p = personagem();
  if (p.criado && nomeValido(p.nome)) return Promise.resolve(p);
  return new Promise(function (resolve) {
    if (!temDOM()) { resolve(p); return; }
    var tinhaAnterior = S.nav.pilha.length > 0 && !!S.overlay;
    telaPersonagem(p,
      function () { resolve(personagem()); },
      function () {
        /* voltou sem salvar: resolve incompleto, quem chamou aborta */
        if (tinhaAnterior) {
          S.nav.pilha.pop();
          renderTopo();
          empurrarSentinela();
        } else fecharInterno();
        resolve(personagem());
      });
  });
}
function editarPersonagem(voltarParaOnline) {
  var antes = personagem();
  return new Promise(function (resolve) {
    telaPersonagem(antes,
      function (novo) {
        if (voltarParaOnline) abrirTelaOnline();
        resolve(novo);
      },
      function () {
        /* cancelou a edição: personagem anterior continua valendo */
        if (antes.criado && nomeValido(antes.nome))
          salvarPersonagem(antes.nome, antes.avatarId);
        if (voltarParaOnline) {
          S.nav.pilha = ["online"];
          abrirTelaOnline();
          empurrarSentinela();
        } else fecharInterno();
        resolve(personagem());
      });
  });
}

/* ---------------- presença global ---------------- */
async function baterPresenca(estado) {
  var p = personagem();
  await req("PUT", "presenca/" + S.uid, {
    nome: p.nome || "Jogador", avatarId: p.avatarId, jogo: S.jogo,
    estado: estado || "online", ts: { ".sv": "timestamp" } });
}
async function listarPresenca() {
  var r = await req("GET", "presenca");
  var agoraMs = serverNow(), lista = [];
  Object.keys(r.value || {}).forEach(function (uid) {
    var e = r.value[uid];
    if (e && typeof e.ts === "number" && agoraMs - e.ts < PRESENCA_FRESCA_MS)
      lista.push({ uid: uid, nome: e.nome || "Jogador", avatarId: normAvatarId(e.avatarId),
                   jogo: e.jogo || "", estado: e.estado || "online", ts: e.ts });
  });
  lista.sort(function (a, b) { return a.nome.localeCompare(b.nome); });
  return lista;
}
/* contagem pro botão online do menu: null = indisponível (pré-v10) */
async function contagemOnline() {
  try {
    await identidade();
    var lista = await listarPresenca();
    return lista.filter(function (e) { return e.jogo === S.jogo; }).length;
  } catch (e) { marcarEmBreve(e); return null; }
}
function iniciarPresenca() {
  if (S.presencaAtiva || S.semTimers) { S.presencaAtiva = true; return; }
  S.presencaAtiva = true;
  baterPresenca("online").catch(function (e) { marcarEmBreve(e); pintarTelaOnline(); });
  S.presencaTimer = setInterval(function () {
    baterPresenca("online").catch(function (e) { marcarEmBreve(e); });
  }, PRESENCA_HEARTBEAT_MS);
  S.presencaPollTimer = setInterval(function () {
    if (S.telaAtual === "online") pintarQuemOnline();
  }, PRESENCA_POLL_MS);
}
function pararPresenca(apagar) {
  if (S.presencaTimer) clearInterval(S.presencaTimer);
  if (S.presencaPollTimer) clearInterval(S.presencaPollTimer);
  S.presencaTimer = S.presencaPollTimer = null;
  var estava = S.presencaAtiva;
  S.presencaAtiva = false;
  if (apagar && estava && S.uid && !S.emBreve)
    req("DELETE", "presenca/" + S.uid).catch(function () {});
}
var NOMES_JOGOS = { domino: "Dominó", uno: "Uno", sinuca: "Sinuca", hub: "no hub" };
var ICONES_JOGOS = { domino: "🎲", uno: "🃏", sinuca: "🎱", hub: "🍺" };
/* Selo de liga da lista: a presença não carrega rating (regras v10
   recusam campo extra), então busca o ranking dos jogos presentes,
   no máximo 1x/min, e guarda em cache. Quem nunca pontuou está no
   rating inicial = 🌱 Iniciante. Falha aqui nunca vira "em breve". */
async function atualizarRatingsOnline(lista) {
  if (agora() - S.ratingsOnlineTs < 60000) return;
  S.ratingsOnlineTs = agora();
  var jogos = {};
  lista.forEach(function (e) {
    if (e.jogo === "domino" || e.jogo === "uno" || e.jogo === "sinuca") jogos[e.jogo] = 1;
  });
  for (var jogo in jogos) {
    try {
      var r = await req("GET", "ranking/" + jogo);
      Object.keys(r.value || {}).forEach(function (uid) {
        var reg = r.value[uid];
        if (reg && typeof reg.rating === "number") S.ratingsOnline[uid] = reg.rating;
      });
    } catch (e) { /* sem selo preciso por enquanto: fica o padrão */ }
  }
  if (S.telaAtual === "online" && S.ultimaPresenca) desenharQuem(S.ultimaPresenca);
}
function desenharQuem(lista) {
  var el = S.overlay && S.overlay.querySelector("#ro-quem");
  if (!el) return;
  var cab = S.overlay.querySelector("#ro-quem-cab");
  if (cab) cab.textContent = "👥 Quem tá online (" + lista.length + ")";
  el.innerHTML = lista.length ? lista.slice(0, 8).map(function (e) {
    var rating = (e.uid === S.uid && typeof S.meuRating === "number")
      ? S.meuRating
      : (typeof S.ratingsOnline[e.uid] === "number" ? S.ratingsOnline[e.uid] : RATING_INICIAL);
    var lg = liga(rating);
    return '<div class="ro-item' + (e.uid === S.uid ? " eu" : "") + '">' +
      '<span class="ro-ava-wrap">' + avatarHTML(e.avatarId, "pequeno") +
      '<i class="ro-dot"></i></span>' +
      '<span class="ro-item-info"><span class="ro-nome">' + esc(e.nome) +
      (e.uid === S.uid ? " (tu)" : "") + '</span>' +
      '<span class="ro-liga">' + lg.icone + " " + lg.nome + "</span></span>" +
      '<span class="ro-jogo-chip">' + (ICONES_JOGOS[e.jogo] || "🎮") + " " +
      esc(NOMES_JOGOS[e.jogo] || e.jogo) + (e.estado === "jogando" ? " 🎮" : "") +
      "</span></div>";
  }).join("") : '<div class="ro-item">Ninguém por aqui ainda… chama um amigo! 📲</div>';
}
async function pintarQuemOnline() {
  var el = S.overlay && S.overlay.querySelector("#ro-quem");
  if (!el) return;
  try {
    var lista = await listarPresenca();
    S.ultimaPresenca = lista;
    desenharQuem(lista);
    atualizarRatingsOnline(lista);
  } catch (e) {
    marcarEmBreve(e);
    el.innerHTML = '<div class="ro-item">👥 Quem tá online — em breve</div>';
    pintarTelaOnline();
  }
}

/* ---------------- ranking ---------------- */
async function lerRankingJogo() {
  var r = await req("GET", "ranking/" + S.jogo);
  return r.value || {};
}
async function meuRanking() {
  try {
    await identidade();
    var mapa = await lerRankingJogo();
    var lista = ordenarRanking(mapa);
    var meu = null, posicao = null;
    lista.forEach(function (r, i) { if (r.uid === S.uid) { meu = r; posicao = i + 1; } });
    if (!meu) { S.meuRating = RATING_INICIAL; return null; }
    S.meuRating = meu.rating;
    S.meuRankingCache = { rating: meu.rating, pontos: meu.pontos,
      vitorias: meu.vitorias, derrotas: meu.derrotas, posicao: posicao };
    return clone(S.meuRankingCache);
  } catch (e) { marcarEmBreve(e); return null; }
}
async function ratingAtual() {
  if (typeof S.meuRating === "number") return S.meuRating;
  var m = await meuRanking();
  return m ? m.rating : RATING_INICIAL;
}
/* Trava anti-duplicado: rankingPartidas/{matchId} create-only.
   Devolve true se a trava foi criada agora. */
async function criarTrava(matchId, dados) {
  var atual = await req("GET", "rankingPartidas/" + matchId, undefined, { wantEtag: true });
  if (atual.value) return false;
  try {
    await req("PUT", "rankingPartidas/" + matchId, dados, { etag: atual.etag, wantEtag: true });
    return true;
  } catch (e) {
    if (e.status === 412) return false; /* outro registrou primeiro */
    throw e;
  }
}
function registroBase(mapa, uid, nome, avatarId) {
  var r = (mapa && mapa[uid]) || {};
  return { nome: nome || r.nome || "Jogador",
           avatarId: normAvatarId(avatarId != null ? avatarId : r.avatarId),
           rating: (typeof r.rating === "number") ? r.rating : RATING_INICIAL,
           pontos: r.pontos || 0, vitorias: r.vitorias || 0, derrotas: r.derrotas || 0 };
}
async function gravarRegistro(uid, reg, matchId) {
  await req("PUT", "ranking/" + S.jogo + "/" + uid, {
    nome: reg.nome, avatarId: reg.avatarId, rating: reg.rating, pontos: reg.pontos,
    vitorias: reg.vitorias, derrotas: reg.derrotas, ultimoMatchId: matchId,
    atualizadoEm: { ".sv": "timestamp" } });
}
/* Só o ANFITRIÃO chama, só partida ranqueada (fila).
   Pontos +30/+5 (WO +15/0, empate +10/+10); Elo K=32 (empate score 0.5;
   WO também mexe no rating). Nomes/avatares opcionais: sem eles, mantém
   os do registro existente (o meu vem do personagem). */
async function registrarResultado(opts) {
  opts = opts || {};
  var matchId = sanitizarMatchId(opts.matchId);
  if (!matchId || !opts.vencedorUid || !opts.perdedorUid)
    return { registrado: false, motivo: "dados" };
  try {
    await identidade();
    var p = personagem();
    var nomeV = opts.vencedorNome || (opts.vencedorUid === S.uid ? p.nome : null);
    var nomeP = opts.perdedorNome || (opts.perdedorUid === S.uid ? p.nome : null);
    var trava = { jogo: S.jogo, vencedor: opts.vencedorUid, perdedor: opts.perdedorUid,
                  ts: { ".sv": "timestamp" } };
    if (opts.wo) trava.wo = 1;
    if (opts.empate) trava.empate = 1;
    if (!(await criarTrava(matchId, trava)))
      return { registrado: false, motivo: "duplicado" };
    var mapa = await lerRankingJogo();
    var v = registroBase(mapa, opts.vencedorUid, nomeV, opts.vencedorAvatarId);
    var d = registroBase(mapa, opts.perdedorUid, nomeP, opts.perdedorAvatarId);
    var antes = { vencedor: v.rating, perdedor: d.rating };
    var novos = elo(v.rating, d.rating, opts.empate ? 0.5 : 1);
    v.rating = novos[0]; d.rating = novos[1];
    if (opts.empate) { v.pontos += 10; d.pontos += 10; }
    else if (opts.wo) { v.pontos += 15; v.vitorias += 1; d.derrotas += 1; }
    else { v.pontos += 30; d.pontos += 5; v.vitorias += 1; d.derrotas += 1; }
    await gravarRegistro(opts.vencedorUid, v, matchId);
    await gravarRegistro(opts.perdedorUid, d, matchId);
    if (opts.vencedorUid === S.uid) S.meuRating = v.rating;
    if (opts.perdedorUid === S.uid) S.meuRating = d.rating;
    return { registrado: true,
             vencedor: { ratingAntes: antes.vencedor, ratingDepois: v.rating, pontos: v.pontos },
             perdedor: { ratingAntes: antes.perdedor, ratingDepois: d.rating, pontos: d.pontos } };
  } catch (e) {
    marcarEmBreve(e);
    return { registrado: false, motivo: S.emBreve ? "em-breve" : "erro", erro: String(e && e.message || e) };
  }
}
/* Offline: +10/+2 pontos, teto 100/dia, SEM mexer rating nem V/D.
   matchId opcional (recomendado: um por partida, evita duplicar). */
async function registrarOffline(opts) {
  opts = opts || {};
  var hoje = new Date(agora());
  var dia = hoje.getFullYear() + "-" + (hoje.getMonth() + 1) + "-" + hoje.getDate();
  var chave = "resenha_offline_pts_" + S.jogo;
  var cont = { dia: dia, pts: 0 };
  try { var c = JSON.parse(lsGet(chave)); if (c && c.dia === dia) cont = c; } catch (e) {}
  var quer = opts.vitoria ? 10 : 2;
  var ganha = Math.min(quer, Math.max(0, OFFLINE_TETO_DIA - cont.pts));
  if (ganha <= 0) return { pontos: 0, teto: true, hoje: cont.pts };
  try {
    await identidade();
    var matchId = sanitizarMatchId(opts.matchId ||
      ("off-" + S.uid + "-" + agora() + "-" + Math.floor(Math.random() * 1e6)));
    var trava = { jogo: S.jogo, vencedor: opts.vitoria ? S.uid : "bot",
                  perdedor: opts.vitoria ? "bot" : S.uid, offline: 1,
                  ts: { ".sv": "timestamp" } };
    if (!(await criarTrava(matchId, trava)))
      return { pontos: 0, motivo: "duplicado", hoje: cont.pts };
    var mapa = await lerRankingJogo();
    var p = personagem();
    var meu = registroBase(mapa, S.uid, p.nome, p.avatarId);
    meu.pontos += ganha;
    await gravarRegistro(S.uid, meu, matchId);
    cont.pts += ganha;
    lsSet(chave, JSON.stringify(cont));
    return { pontos: ganha, hoje: cont.pts, teto: cont.pts >= OFFLINE_TETO_DIA };
  } catch (e) {
    marcarEmBreve(e);
    return { pontos: 0, motivo: S.emBreve ? "em-breve" : "erro", hoje: cont.pts };
  }
}
async function abrirRanking() {
  if (!S.overlay) S.nav.pilha = ["ranking"];
  else if (navTopo() !== "ranking") S.nav.pilha.push("ranking");
  S.telaAtual = "ranking";
  var d = abrirOverlay(
    '<div class="ro-top"><button class="ro-voltar" id="ro-voltar" aria-label="Voltar">‹</button>' +
    '<span class="ro-titulo menor"><span class="ro-t-ico">🏆</span> ' +
    '<span class="ro-t-txt">Ranking — ' + esc(S.titulo) + "</span></span></div>" +
    '<div class="ro-corpo"><div class="ro-painel" style="flex:1">' +
    '<div class="ro-lista" id="ro-ranking-lista">Carregando…</div></div>' +
    '<div class="ro-centro" id="ro-ranking-eu"></div></div>');
  if (!d) return;
  empurrarSentinela();
  d.querySelector("#ro-voltar").addEventListener("click", voltar);
  try {
    await identidade();
    var lista = ordenarRanking(await lerRankingJogo());
    var el = d.querySelector("#ro-ranking-lista");
    if (!lista.length) {
      el.innerHTML = '<div class="ro-item">Ainda ninguém pontuou. Joga uma ranqueada! ⚡</div>';
      return;
    }
    el.innerHTML = lista.slice(0, 50).map(function (r, i) {
      var lg = liga(r.rating);
      return '<div class="ro-item' + (r.uid === S.uid ? " eu" : "") + '"><b>' + (i + 1) + "º</b>" +
        avatarHTML(r.avatarId, "pequeno") + '<span class="ro-nome">' + esc(r.nome) + "</span>" +
        "<span>" + lg.icone + " " + r.rating + "</span><span>" + r.pontos + " pts</span>" +
        "<span>" + r.vitorias + "V/" + r.derrotas + "D</span></div>";
    }).join("");
    var pos = -1;
    lista.forEach(function (r, i) { if (r.uid === S.uid) pos = i; });
    d.querySelector("#ro-ranking-eu").textContent = pos >= 0
      ? "Tu: " + (pos + 1) + "º · " + lista[pos].rating + " de rating · " + lista[pos].pontos + " pts"
      : "Tu ainda não pontuou — ⚡ Jogar agora!";
  } catch (e) {
    marcarEmBreve(e);
    var el2 = d.querySelector("#ro-ranking-lista");
    if (el2) el2.innerHTML = '<div class="ro-item">🏆 Ranking em breve…</div>';
  }
}

/* ---------------- tela online ---------------- */
function heroHTML(breve) {
  return '<span class="ro-hero-ico">⚡</span>' +
    '<span class="ro-hero-txt">Jogar agora<small>' +
    (breve ? "ranqueada — em breve" : "ranqueada · pareia pelo teu nível") +
    '</small></span><span class="ro-hero-seta">»</span>';
}
function rankingBtnHTML(breve) {
  return '<span class="ro-card-ico">🏆</span>' +
    '<span class="ro-rk-txt">Ranking' + (breve ? "<small>em breve</small>" : "") + "</span>" +
    '<span class="ro-seta-circ">›</span>';
}
function pintarTelaOnline() {
  if (S.telaAtual !== "online" || !S.overlay) return;
  var breve = S.emBreve;
  var bj = S.overlay.querySelector("#ro-jogar");
  if (bj) { bj.disabled = breve; bj.innerHTML = heroHTML(breve); }
  var br = S.overlay.querySelector("#ro-ranking");
  if (br) br.innerHTML = rankingBtnHTML(breve);
}
async function abrirTelaOnline() {
  await garantirPersonagem();
  var pc = personagem();
  if (!pc.criado || !nomeValido(pc.nome)) return; /* voltou na criação */
  S.nav.pilha = ["online"];
  S.telaAtual = "online";
  var p = personagem();
  var d = abrirOverlay(
    '<div class="ro-top"><button class="ro-voltar" id="ro-voltar" aria-label="Voltar">‹</button>' +
    '<span class="ro-titulo"><span class="ro-t-ico">' + (ICONES_JOGOS[S.jogo] || "🍺") +
    '</span> <span class="ro-t-txt">' + esc(S.titulo) + "</span></span></div>" +
    '<div class="ro-corpo ro-lobby"><div class="ro-col ro-col-acoes">' +
    '<button class="ro-jogador" id="ro-chip">' + avatarHTML(p.avatarId) +
    '<span class="ro-jogador-info"><span class="ro-jogador-nome">' + esc(p.nome) + "</span><br>" +
    '<span class="ro-liga" id="ro-chip-liga">🌱 Iniciante</span></span>' +
    '<span class="ro-rating-chip">🏆 <span id="ro-chip-rating">' + RATING_INICIAL + "</span></span></button>" +
    '<button class="ro-btn principal ro-hero" id="ro-jogar">' + heroHTML(S.emBreve) + "</button>" +
    '<div class="ro-linha">' +
    '<button class="ro-btn ro-acao" id="ro-criar"><span class="ro-card-ico">🔒</span><br>' +
    "Criar sala<small>privada · amistosa</small></button>" +
    '<button class="ro-btn ro-acao" id="ro-entrar"><span class="ro-card-ico">🔑</span><br>' +
    "Entrar<br>com código</button></div>" +
    '<button class="ro-btn ro-ranking-btn" id="ro-ranking">' + rankingBtnHTML(S.emBreve) + "</button>" +
    '</div><div class="ro-col ro-col-quem"><div class="ro-painel" style="flex:1">' +
    '<h3 id="ro-quem-cab">👥 Quem tá online</h3>' +
    '<div class="ro-lista" id="ro-quem">Carregando…</div></div></div></div>');
  if (!d) return;
  empurrarSentinela();
  d.querySelector("#ro-voltar").addEventListener("click", voltar);
  d.querySelector("#ro-chip").addEventListener("click", function () { editarPersonagem(true); });
  d.querySelector("#ro-jogar").addEventListener("click", function () { jogarAgora(); });
  d.querySelector("#ro-ranking").addEventListener("click", function () { abrirRanking(); });
  d.querySelector("#ro-criar").addEventListener("click", async function () {
    pararPresenca(true); fecharProgramatico();
    try { await S.adapter.criarSalaPrivada(); }
    catch (e) { aviso("Não consegui criar a sala 😅 tenta de novo", "online"); }
  });
  d.querySelector("#ro-entrar").addEventListener("click", telaCodigo);
  pintarTelaOnline();
  try {
    await identidade();
    iniciarPresenca();
    pintarQuemOnline();
    var m = await meuRanking();
    var rating = m ? m.rating : RATING_INICIAL;
    if (S.uid) S.ratingsOnline[S.uid] = rating;
    var chip = d.querySelector("#ro-chip-liga");
    if (chip) {
      var lg = liga(rating);
      chip.textContent = lg.icone + " " + lg.nome + (m && m.posicao ? " · " + m.posicao + "º" : "");
    }
    var chipRating = d.querySelector("#ro-chip-rating");
    if (chipRating) chipRating.textContent = rating;
    pintarTelaOnline();
    if (S.ultimaPresenca) desenharQuem(S.ultimaPresenca);
  } catch (e) { /* sem rede/auth: privada continua no adapter */ }
}
function telaCodigo() {
  if (navTopo() !== "codigo") S.nav.pilha.push("codigo");
  S.telaAtual = "codigo";
  var d = abrirOverlay(
    '<div class="ro-top"><button class="ro-voltar" id="ro-voltar" aria-label="Voltar">‹</button>' +
    '<span class="ro-titulo menor"><span class="ro-t-ico">🔑</span> ' +
    '<span class="ro-t-txt">Entrar com código</span></span></div>' +
    '<div class="ro-corpo"><div class="ro-col">' +
    '<input class="ro-input ro-codigo" id="ro-codigo" maxlength="8" placeholder="CÓDIGO" autocomplete="off">' +
    '<div class="ro-erro" id="ro-erro"></div>' +
    '<button class="ro-btn principal" id="ro-ir">Entrar na sala</button>' +
    "</div></div>");
  if (!d) return;
  empurrarSentinela();
  d.querySelector("#ro-voltar").addEventListener("click", voltar);
  d.querySelector("#ro-ir").addEventListener("click", async function () {
    var codigo = d.querySelector("#ro-codigo").value.trim().toUpperCase();
    if (!codigo) { d.querySelector("#ro-erro").textContent = "Digita o código da sala"; return; }
    pararPresenca(true); fecharProgramatico();
    try { await S.adapter.entrarComCodigo(codigo); }
    catch (e) { aviso("Não achei essa sala 😅 confere o código", "online"); }
  });
}

/* ---------------- fila ranqueada ----------------
   Entrada fila/{jogo}/{uid}: {nome, avatarId, rating, ts (heartbeat,
   servidor), desde (entrada, servidor), estado, sala, anfitriao?}
   sala '' = ainda sem sala (RTDB apaga campo null). Claim do parceiro
   via ETag/if-match: só vale se a entrada não mudou desde a leitura. */
function esperaMs(ms) {
  return ms > 0 ? new Promise(function (res) { setTimeout(res, ms); })
                : Promise.resolve();
}
function novaFila(rating, desdeServidor, opts) {
  opts = opts || {};
  return { desdeLocal: agora(), desdeServidor: desdeServidor,
           rating: rating, encerrada: false, entrando: false, naFila: 1,
           fantasmasLimpos: {}, timers: [], pareadoDesde: null,
           nota: opts.nota || null, notaDesde: agora(),
           requeues: opts.requeues || 0,
           tickEmCurso: false, claimEmCurso: false,
           codigo: null, souAnfitriao: false, oponente: null,
           vsCancelado: false };
}
/* Limpeza ao fechar/sair da tela esperando: REST não tem
   onDisconnect, então pagehide dispara DELETE com keepalive (o
   navegador entrega mesmo fechando a aba) e o heartbeat+fantasma
   de 30s cobre o resto. visibilitychange NÃO apaga (trocar de app
   não pode te tirar da fila): ao voltar, heartbeat+tick na hora. */
var filaSaidaRegistrada = false;
function registrarSaidaFila() {
  if (filaSaidaRegistrada || typeof window === "undefined" ||
      !window.addEventListener) return;
  filaSaidaRegistrada = true;
  window.addEventListener("pagehide", function () {
    if (!S.fila || S.fila.encerrada || S.fila.entrando || !S.uid) return;
    var path = "fila/" + S.jogo + "/" + S.uid;
    if (S.transporte) { req("DELETE", path).catch(function () {}); return; }
    try {
      fetchFn()(DB_URL + "/" + path + ".json?auth=" +
                encodeURIComponent(S.idToken || ""),
                { method: "DELETE", keepalive: true }).catch(function () {});
    } catch (e) {}
  });
  if (typeof document !== "undefined" && document.addEventListener)
    document.addEventListener("visibilitychange", function () {
      if (!S.fila || S.fila.encerrada) return;
      if (document.visibilityState === "visible") {
        heartbeatFila(); tickFila();
      } else heartbeatFila();
    });
}
function iniciarTimersFila() {
  registrarSaidaFila();
  if (S.semTimers || !S.fila) return;
  S.fila.timers.push(setInterval(function () { tickFila(); }, FILA_POLL_MS));
  S.fila.timers.push(setInterval(function () { heartbeatFila(); }, FILA_HEARTBEAT_MS));
  S.fila.timers.push(setInterval(pintarProcurando, 1000));
}
/* ⚡ Jogar agora: auto-conecta. Antes de gravar, olha minha entrada:
   pareado+sala de uma sessão anterior é ADOTADO (não sobrescreve);
   pareado sem sala fresco espera o tick resolver; o resto entra novo.
   opts internos: {nota, ignorarAdocao, requeues} (re-fila automática). */
async function jogarAgora(opts) {
  opts = opts || {};
  if (S.fila && !S.fila.encerrada) return; /* já procurando / no splash */
  await garantirPersonagem();
  var pc = personagem();
  if (!pc.criado || !nomeValido(pc.nome)) return; /* voltou na criação */
  if (S.fila && !S.fila.encerrada) return;
  try {
    await identidade();
    var rating = await ratingAtual();
    var p = personagem();
    if (!opts.ignorarAdocao) {
      var atual = await req("GET", "fila/" + S.jogo + "/" + S.uid);
      var minha = atual.value;
      if (minha && minha.estado === "pareado" && minha.sala) {
        S.emBreve = false;
        S.fila = novaFila(rating,
          (typeof minha.desde === "number") ? minha.desde : serverNow(), opts);
        iniciarTimersFila();
        entrarNaPartida(minha.sala, false, minha.anfitriao || {});
        return;
      }
      if (minha && minha.estado === "pareado" && !minha.sala &&
          typeof minha.ts === "number" &&
          serverNow() - minha.ts < FILA_CLAIM_FRESCA_MS) {
        /* anfitrião reivindicou e ainda cria a sala: não sobrescreve;
           o tick espera a sala (timeout de 20s re-entra na fila) */
        S.emBreve = false;
        S.fila = novaFila(rating,
          (typeof minha.desde === "number") ? minha.desde : serverNow(), opts);
        telaProcurando();
        iniciarTimersFila();
        tickFila();
        return;
      }
    }
    var entrada = { nome: p.nome || "Jogador", avatarId: p.avatarId, rating: rating,
      ts: { ".sv": "timestamp" }, desde: { ".sv": "timestamp" },
      estado: "esperando", sala: "" };
    var r = await req("PUT", "fila/" + S.jogo + "/" + S.uid, entrada, { wantEtag: true });
    S.emBreve = false;
    S.fila = novaFila(rating, (r.value && r.value.desde) || serverNow(), opts);
    telaProcurando();
    iniciarTimersFila();
    tickFila();
  } catch (e) {
    if (marcarEmBreve(e)) { pintarTelaOnline(); aviso("⚡ Jogar agora em breve…\nPor enquanto, cria uma sala privada e chama um amigo! 🔒", "online"); }
    else aviso("Não consegui entrar na fila 😅 confere a internet e tenta de novo", "online");
  }
}
function telaProcurando() {
  if (navTopo() === "vs") S.nav.pilha[S.nav.pilha.length - 1] = "procurando";
  else if (navTopo() !== "procurando") S.nav.pilha.push("procurando");
  S.telaAtual = "procurando";
  var p = personagem();
  var lg = liga(S.fila ? S.fila.rating : RATING_INICIAL);
  var d = abrirOverlay(
    '<div class="ro-corpo"><div class="ro-col ro-fila-col">' +
    '<span class="ro-fila-ava">' + avatarHTML(p.avatarId, "grande") + "</span>" +
    '<div class="ro-fila-nome">' + esc(p.nome) + " · " + lg.icone + " " + lg.nome + "</div>" +
    '<div class="ro-vs">⚡ VS ⚡</div>' +
    '<div class="ro-proc-nota" id="ro-proc-nota"></div>' +
    '<div class="ro-fila-tempo" id="ro-proc-tempo">0:00</div>' +
    '<div class="ro-fila-espaco"></div>' +
    '<div id="ro-proc-oferta" style="display:none">' +
    '<div style="margin-bottom:8px">Tá demorando? Tu continua na fila se ficar 😉</div>' +
    '<div class="ro-linha"><button class="ro-btn" id="ro-proc-privada">🔒 Sala privada</button>' +
    (S.adapter.jogarOffline ? '<button class="ro-btn" id="ro-proc-offline">🤖 Jogar offline</button>' : "") +
    "</div></div>" +
    '<button class="ro-btn ro-fila-cancelar" id="ro-proc-cancelar">Cancelar</button>' +
    "</div></div>");
  if (!d) return;
  empurrarSentinela();
  /* Cancelar = voltar do celular: passoVoltar cancela a fila e
     cai no lobby online (mecanismo único, sem pop duplo) */
  d.querySelector("#ro-proc-cancelar").addEventListener("click", voltar);
  var bp = d.querySelector("#ro-proc-privada");
  if (bp) bp.addEventListener("click", async function () {
    cancelarFila(); pararPresenca(true); fecharProgramatico();
    try { await S.adapter.criarSalaPrivada(); } catch (e) { aviso("Não consegui criar a sala 😅", "online"); }
  });
  var bo = d.querySelector("#ro-proc-offline");
  if (bo) bo.addEventListener("click", function () {
    cancelarFila(); pararPresenca(true); fecharProgramatico();
    S.adapter.jogarOffline();
  });
  pintarProcurando();
}
function pintarProcurando() {
  if (!S.fila || S.telaAtual !== "procurando" || !S.overlay) return;
  var seg = Math.floor((agora() - S.fila.desdeLocal) / 1000);
  var el = S.overlay.querySelector("#ro-proc-tempo");
  if (el) el.textContent = Math.floor(seg / 60) + ":" + String(seg % 60).padStart(2, "0");
  var en = S.overlay.querySelector("#ro-proc-nota");
  if (en) en.textContent =
    (S.fila.nota && agora() - S.fila.notaDesde < 8000) ? S.fila.nota : "";
  var eo = S.overlay.querySelector("#ro-proc-oferta");
  if (eo && seg >= 60) eo.style.display = "block";
}
async function heartbeatFila() {
  if (!S.fila || S.fila.encerrada) return;
  try {
    if (S.fila.entrando) {
      /* no splash: se minha entrada sumiu (anfitrião cancelou), um
         PATCH cego recriaria um zumbi {ts} — confere antes */
      var atual = await req("GET", "fila/" + S.jogo + "/" + S.uid);
      if (!atual.value || !atual.value.estado) return;
    }
    await req("PATCH", "fila/" + S.jogo + "/" + S.uid, { ts: { ".sv": "timestamp" } });
  } catch (e) { /* próximo heartbeat tenta de novo */ }
}
function pararTimersFila() {
  if (S.fila) S.fila.timers.forEach(clearInterval);
}
async function cancelarFila() {
  if (!S.fila) return;
  if (S.fila.entrando) { await cancelarPareamento(false); return; }
  S.fila.encerrada = true;
  pararTimersFila();
  S.fila = null;
  try { await req("DELETE", "fila/" + S.jogo + "/" + S.uid); } catch (e) {}
}
/* Splash VS: eu × oponente enquanto o adapter conecta os dois.
   Sem lobby de código, sem botão de começar: resolveu, entra. */
function telaVS() {
  if (navTopo() === "procurando") S.nav.pilha[S.nav.pilha.length - 1] = "vs";
  else if (navTopo() !== "vs") S.nav.pilha.push("vs");
  S.telaAtual = "vs";
  var p = personagem();
  var op = (S.fila && S.fila.oponente) || {};
  var meuRating = S.fila ? S.fila.rating : RATING_INICIAL;
  var opRating = (typeof op.rating === "number") ? op.rating : RATING_INICIAL;
  var lgEu = liga(meuRating), lgOp = liga(opRating);
  function jogador(nome, avatarId, lg, rating) {
    return '<div class="ro-vs-jogador">' +
      '<span class="ro-fila-ava">' + avatarHTML(avatarId, "grande") + "</span>" +
      '<div class="ro-vs-nome">' + esc(nome || "Jogador") + "</div>" +
      '<span class="ro-liga">' + lg.icone + " " + lg.nome + " · " + rating + "</span></div>";
  }
  var d = abrirOverlay(
    '<div class="ro-corpo"><div class="ro-col ro-vs-col">' +
    '<div class="ro-vs-linha">' +
    jogador(p.nome, p.avatarId, lgEu, meuRating) +
    '<div class="ro-vs ro-vs-meio">⚡VS⚡</div>' +
    jogador(op.nome, op.avatarId, lgOp, opRating) +
    "</div>" +
    '<div class="ro-vs-conectando">Conectando…</div>' +
    '<div class="ro-fila-espaco"></div>' +
    '<button class="ro-btn ro-fila-cancelar" id="ro-vs-cancelar">Cancelar</button>' +
    "</div></div>");
  if (!d) return; /* headless: estado/nav já valem, sem DOM p/ pintar */
  empurrarSentinela();
  /* Cancelar = voltar do celular (passoVoltar cancela o pareamento) */
  d.querySelector("#ro-vs-cancelar").addEventListener("click", voltar);
}
/* Cancela o pareamento no splash: sai da sala, apaga minha entrada
   (e a do oponente se eu for anfitrião, pra ele se curar e voltar
   pra fila) e — se pedido — volta pro lobby online. */
async function cancelarPareamento(voltarLobby) {
  var fila = S.fila;
  if (!fila || !fila.entrando || fila.vsCancelado) return false;
  fila.vsCancelado = true;
  fila.encerrada = true;
  pararTimersFila();
  var codigo = fila.codigo, souAnfitriao = fila.souAnfitriao, op = fila.oponente;
  S.fila = null;
  try {
    if (S.adapter.sairSalaFila) await S.adapter.sairSalaFila(codigo, souAnfitriao);
  } catch (e) {}
  req("DELETE", "fila/" + S.jogo + "/" + S.uid).catch(function () {});
  if (souAnfitriao && op && op.uid)
    req("DELETE", "fila/" + S.jogo + "/" + op.uid).catch(function () {});
  if (voltarLobby) {
    S.nav.pilha = ["online"]; abrirTelaOnline(); empurrarSentinela();
  }
  return true;
}
/* Pareou: splash VS até o adapter resolver (partida começou pros
   dois) — só aí fecha o overlay. Rejeitou (oponente não chegou):
   sai da sala e volta pra fila sozinho, com aviso na tela. */
async function entrarNaPartida(codigo, souAnfitriao, oponente) {
  if (!S.fila || S.fila.entrando || S.fila.encerrada) return;
  var fila = S.fila;
  fila.entrando = true;
  fila.codigo = codigo;
  fila.souAnfitriao = !!souAnfitriao;
  fila.oponente = oponente || {};
  telaVS();
  var inicio = agora();
  try {
    await S.adapter.entrarPartidaFila(codigo, souAnfitriao, oponente);
    await esperaMs(Math.max(0, S.vsMinMs - (agora() - inicio)));
  } catch (e) {
    if (fila.vsCancelado || S.fila !== fila) return; /* eu cancelei */
    try {
      if (S.adapter.sairSalaFila) await S.adapter.sairSalaFila(codigo, souAnfitriao);
    } catch (e2) {}
    if (fila.vsCancelado || S.fila !== fila) return;
    fila.encerrada = true;
    pararTimersFila();
    S.fila = null;
    req("DELETE", "fila/" + S.jogo + "/" + S.uid).catch(function () {});
    if (souAnfitriao && oponente && oponente.uid)
      req("DELETE", "fila/" + S.jogo + "/" + oponente.uid).catch(function () {});
    if (fila.requeues >= 5) {
      aviso("O oponente caiu 😅 tenta de novo", "online");
      return;
    }
    jogarAgora({ nota: "Oponente caiu — procurando outro…",
                 ignorarAdocao: true, requeues: fila.requeues + 1 });
    return;
  }
  if (fila.vsCancelado || S.fila !== fila) return; /* cancelei no splash */
  fila.encerrada = true;
  pararTimersFila();
  S.fila = null;
  /* limpa minha entrada e marca presença como jogando (expira sozinha) */
  req("DELETE", "fila/" + S.jogo + "/" + S.uid).catch(function () {});
  if (S.presencaAtiva) baterPresenca("jogando").catch(function () {});
  pararPresenca(false);
  fecharProgramatico();
}
/* Um ciclo da fila: lê a fila, limpa fantasmas, vê se já pareei,
   senão tenta parear com o candidato escolhido. Exportado p/ testes. */
async function tickFila() {
  if (!S.fila || S.fila.encerrada || S.fila.entrando ||
      S.fila.tickEmCurso || S.fila.claimEmCurso) return;
  var fila = S.fila;
  fila.tickEmCurso = true;
  try {
    var filaMapa;
    try {
      var r = await req("GET", "fila/" + S.jogo);
      filaMapa = r.value || {};
    } catch (e) { return; }
    if (!S.fila || S.fila !== fila || fila.encerrada || fila.entrando) return;
    var agoraMs = serverNow();
    var minha = filaMapa[S.uid];
    if (minha && minha.estado === "pareado" && minha.sala) {
      var anf = minha.anfitriao || {};
      fila.tickEmCurso = false;
      await entrarNaPartida(minha.sala, false,
        { uid: anf.uid, nome: anf.nome, avatarId: anf.avatarId, rating: anf.rating });
      return;
    }
    if (minha && minha.estado === "pareado" && !minha.sala) {
      /* anfitrião reivindicou mas ainda não criou a sala: espera;
         se passar de 20s, ele sumiu — saio e reentro na fila */
      if (!fila.pareadoDesde) fila.pareadoDesde = agora();
      if (agora() - fila.pareadoDesde > 20000) {
        var rating = fila.rating, requeues = fila.requeues;
        fila.tickEmCurso = false;
        await cancelarFila();
        S.meuRating = rating;
        jogarAgora({ nota: "Oponente caiu — procurando outro…",
                     ignorarAdocao: true, requeues: requeues });
      }
      return;
    }
    fila.pareadoDesde = null;
    if (!minha || !minha.estado) {
      /* minha entrada sumiu (anfitrião cancelou e apagou, limpeza de
         fantasma) ou virou zumbi sem estado: re-grava esperando,
         preservando o desde pra não perder a vez */
      var p = personagem();
      var entrada = { nome: p.nome || "Jogador", avatarId: p.avatarId,
        rating: fila.rating, ts: { ".sv": "timestamp" },
        desde: fila.desdeServidor, estado: "esperando", sala: "" };
      try {
        var rp = await req("PUT", "fila/" + S.jogo + "/" + S.uid, entrada,
                           { wantEtag: true });
        filaMapa[S.uid] = (rp && rp.value) || entrada;
      } catch (e) { return; }
      if (!S.fila || S.fila !== fila || fila.encerrada || fila.entrando) return;
    }
    /* fantasmas: >30s sem heartbeat — ignora e limpa (onDisconnect REST) */
    var frescos = 0;
    Object.keys(filaMapa).forEach(function (uid) {
      var e = filaMapa[uid];
      if (!e || typeof e.ts !== "number") return;
      if (agoraMs - e.ts > FILA_FANTASMA_MS) {
        if (uid !== S.uid && !fila.fantasmasLimpos[uid]) {
          fila.fantasmasLimpos[uid] = true;
          req("DELETE", "fila/" + S.jogo + "/" + uid).catch(function () {});
        }
      } else if (e.estado === "esperando") frescos++;
    });
    fila.naFila = Math.max(1, frescos);
    pintarProcurando();
    var cand = escolherCandidato(filaMapa, S.uid, fila.rating,
                                 fila.desdeServidor, agoraMs);
    if (!cand) return;
    fila.tickEmCurso = false;
    await tentarClaim(cand);
  } finally {
    fila.tickEmCurso = false;
  }
}
async function tentarClaim(cand) {
  if (!S.fila || S.fila.encerrada || S.fila.entrando || S.fila.claimEmCurso) return;
  var fila = S.fila;
  fila.claimEmCurso = true;
  try {
    var p = personagem();
    var eu = { uid: S.uid, nome: p.nome || "Jogador", avatarId: p.avatarId, rating: fila.rating };
    var oponente = { uid: cand.uid, nome: cand.entrada.nome,
                     avatarId: cand.entrada.avatarId, rating: cand.entrada.rating };
    /* 0) marco MINHA entrada pareado antes (também atômico): sem
       isso, com 3 clicando juntos, B reivindica A enquanto C
       reivindica B — claim cruzado, duas salas. Quem já está
       pareado não é candidato de ninguém; se alguém me reivindicou
       primeiro, o if-match falha e o tick adota esse pareamento. */
    var euMarcado = false;
    for (var tentEu = 0; tentEu < 3 && !euMarcado; tentEu++) {
      var minhaAtual;
      try {
        minhaAtual = await req("GET", "fila/" + S.jogo + "/" + S.uid,
                               undefined, { wantEtag: true });
      } catch (e) { return; }
      if (!minhaAtual.value || minhaAtual.value.estado !== "esperando") return;
      var minhaNova = clone(minhaAtual.value);
      minhaNova.estado = "pareado"; minhaNova.sala = "";
      minhaNova.anfitriao = eu;
      try {
        await req("PUT", "fila/" + S.jogo + "/" + S.uid, minhaNova,
                  { etag: minhaAtual.etag, wantEtag: true });
        euMarcado = true;
      } catch (e) {
        if (!e || e.status !== 412) return;
      }
    }
    if (!euMarcado) return;
    function desmarcarEu() {
      if (S.fila !== fila || fila.encerrada) return; /* cancelamento apaga */
      req("GET", "fila/" + S.jogo + "/" + S.uid, undefined, { wantEtag: true })
        .then(function (a) {
          if (!a.value || a.value.estado !== "pareado" || a.value.sala ||
              !a.value.anfitriao || a.value.anfitriao.uid !== S.uid) return;
          var volta = clone(a.value);
          volta.estado = "esperando"; delete volta.anfitriao; volta.sala = "";
          return req("PUT", "fila/" + S.jogo + "/" + S.uid, volta,
                     { etag: a.etag });
        }).catch(function () {});
    }
    /* 1) claim atômico na entrada do parceiro: ETag/if-match é a
       transação do RTDB REST — só grava player2 (anfitriao) se a
       entrada continua 'esperando' sem ninguém, exatamente como
       lida. 412 = alguém mexeu no meio (heartbeat ou outro claim):
       relê, revalida e tenta de novo; se já pareou com outro,
       desiste — um 3º nunca entra em sala cheia. */
    var reivindicada = null;
    for (var tentClaim = 0; tentClaim < 3 && !reivindicada; tentClaim++) {
      var atual;
      try {
        atual = await req("GET", "fila/" + S.jogo + "/" + cand.uid,
                          undefined, { wantEtag: true });
      } catch (e) { desmarcarEu(); return; }
      if (!atual.value || atual.value.estado !== "esperando") {
        desmarcarEu(); return;
      }
      if (typeof atual.value.ts !== "number" ||
          serverNow() - atual.value.ts > FILA_CLAIM_FRESCA_MS) {
        desmarcarEu(); return;
      }
      var tentativa = clone(atual.value);
      tentativa.estado = "pareado";
      tentativa.sala = "";
      tentativa.anfitriao = eu;
      try {
        await req("PUT", "fila/" + S.jogo + "/" + cand.uid, tentativa,
                  { etag: atual.etag, wantEtag: true });
        reivindicada = tentativa;
      } catch (e) {
        if (!e || e.status !== 412) { desmarcarEu(); return; }
        /* conflito: volta pro GET e revalida (pode ser só heartbeat) */
      }
    }
    if (!reivindicada) { desmarcarEu(); return; }
    function devolverParceiro() {
      /* devolve só se a entrada ainda é o meu pareamento sem sala —
         PUT cego poderia atropelar um pareamento novo do parceiro */
      req("GET", "fila/" + S.jogo + "/" + cand.uid, undefined, { wantEtag: true })
        .then(function (a) {
          if (!a.value || a.value.estado !== "pareado" || a.value.sala ||
              !a.value.anfitriao || a.value.anfitriao.uid !== S.uid) return;
          var volta = clone(a.value);
          volta.estado = "esperando"; delete volta.anfitriao; volta.sala = "";
          return req("PUT", "fila/" + S.jogo + "/" + cand.uid, volta,
                     { etag: a.etag });
        }).catch(function () {});
    }
    /* 2) anfitrião cria a sala do jogo (adapter grava meta.ranqueada=1) */
    var codigo;
    try {
      codigo = await S.adapter.criarSalaFila(oponente);
    } catch (e) {
      /* devolve o parceiro pra fila e sai com aviso */
      devolverParceiro();
      fila.claimEmCurso = false;
      await cancelarFila();
      aviso("Não consegui criar a partida 😅 tenta de novo", "online");
      return;
    }
    if (S.fila !== fila || fila.encerrada) {
      /* cancelei a fila no meio do claim: desfaz e devolve o parceiro */
      try {
        if (S.adapter.sairSalaFila) await S.adapter.sairSalaFila(codigo, true);
      } catch (e) {}
      devolverParceiro();
      return;
    }
    /* 3) marca a sala na entrada do parceiro (retry + confere) e na
       minha. Se o PATCH falhar de vez, o parceiro não vê a sala e
       meu adapter rejeita por espera — aí re-entra na fila sozinho. */
    var entregou = false;
    for (var tentativa = 0; tentativa < 3 && !entregou; tentativa++) {
      try {
        await req("PATCH", "fila/" + S.jogo + "/" + cand.uid, { sala: codigo });
        var confere = await req("GET", "fila/" + S.jogo + "/" + cand.uid);
        entregou = !!(confere.value && confere.value.sala === codigo);
      } catch (e) { entregou = false; }
      if (!entregou && tentativa < 2) await esperaMs(S.semTimers ? 0 : 300);
    }
    try {
      await req("PATCH", "fila/" + S.jogo + "/" + S.uid,
        { estado: "pareado", sala: codigo, anfitriao: eu });
    } catch (e) { /* minha entrada é só p/ adoção; segue pro splash */ }
    fila.claimEmCurso = false;
    await entrarNaPartida(codigo, true, oponente);
  } finally {
    fila.claimEmCurso = false;
  }
}

/* ---------------- revanche (seção 6 do plano) ----------------
   Estado em meta/revanche da sala de cada jogo:
   { estado:'aguardando'|'pedido'|'aceita'|'fechada', pedidoPor,
     aceites:{uid:1}, ts (servidor, início da janela/pedido),
     motivo:'recusou'|'saiu'|'timeout', por }
   Prazo 30s pelo relógio do servidor: pra PEDIR (desde o fim) e
   pra ACEITAR (desde o pedido). Ninguém é expulso sem escolher:
   recusa/saída/timeout avisa o outro e fecha. Mesa de 4: todos
   aceitam; quem recusar/sair fecha pra todos, com aviso.
   Adapter: ler()->Promise<estado|null>, escrever(estadoCompleto),
   jogadores:[{uid,nome}] (ou [uid]), meuUid opcional.
   UI própria por padrão; opts.container desenha dentro dele;
   opts.semUI = só lógica (jogo usa a tela de fim dele). */
function iniciarRevanche(opts) {
  opts = opts || {};
  var jogadores = (opts.jogadores || []).map(function (j) {
    return (typeof j === "string") ? { uid: j, nome: "Jogador" } : j;
  });
  var meuUid = opts.meuUid || S.uid;
  var mesa4 = jogadores.length > 2;
  var estadoLocal = null;      /* último estado lido/escrito */
  var euAceitei = false, encerrado = false, aceitaDisparada = false;
  var timer = null, inicioLocal = agora();

  function nomeDe(uid) {
    var j = jogadores.filter(function (x) { return x.uid === uid; })[0];
    return j ? (j.nome || "Oponente") : "Oponente";
  }
  function todosAceitaram(st) {
    return jogadores.length > 0 && jogadores.every(function (j) {
      return st && st.aceites && st.aceites[j.uid];
    });
  }
  async function escrever(st) {
    estadoLocal = clone(st);
    try { await opts.escrever(clone(st)); } catch (e) {}
    pintar();
  }
  function base() {
    return clone(estadoLocal) || { estado: "aguardando", aceites: {}, ts: serverNow() };
  }
  async function reler() {
    try { var st = await opts.ler(); if (st) estadoLocal = st; } catch (e) {}
  }
  async function pedir() { /* pedir = aceitar da minha parte */
    if (encerrado) return;
    euAceitei = true;
    await reler(); /* merge: não apaga aceite que chegou sem poll */
    var st = base();
    st.aceites = st.aceites || {};
    st.aceites[meuUid] = 1;
    if (st.estado !== "pedido") {
      st.estado = "pedido";
      st.pedidoPor = meuUid;
      st.ts = { ".sv": "timestamp" }; /* prazo conta do pedido */
    }
    if (todosAceitaram(st)) st.estado = "aceita";
    await escrever(st);
    conferir();
  }
  async function fechar(motivo) {
    if (encerrado) return;
    await reler();
    if (estadoLocal && estadoLocal.estado === "fechada") { conferir(); return; }
    var st = base();
    st.estado = "fechada"; st.motivo = motivo; st.por = meuUid;
    await escrever(st);
    conferir();
  }
  function encerrar() {
    encerrado = true;
    if (timer) clearInterval(timer);
  }
  function conferir() {
    var st = estadoLocal;
    if (!st || encerrado) { pintar(); return; }
    if (st.estado === "aceita" || todosAceitaram(st)) {
      if (!aceitaDisparada) {
        aceitaDisparada = true; encerrar();
        if (opts.onAceita) opts.onAceita();
      }
      return;
    }
    if (st.estado === "fechada") {
      encerrar();
      var souEu = st.por === meuUid;
      var msg = st.motivo === "timeout" ? "Não respondeu a tempo 😅"
        : st.motivo === "saiu" ? (souEu ? "Tu saiu da sala" : nomeDe(st.por) + " saiu da sala")
        : (souEu ? "Tu recusou a revanche" : nomeDe(st.por) + " não aceitou a revanche 😅");
      pintar(msg);
      if (opts.onFecha) opts.onFecha({ motivo: st.motivo, por: st.por, mensagem: msg });
      return;
    }
    /* timeouts pelo relógio do servidor */
    var ts = (typeof st.ts === "number") ? st.ts : null;
    if (ts && serverNow() - ts > REVANCHE_PRAZO_MS) { fechar("timeout"); return; }
    /* meu aceite sumiu numa escrita concorrente: reafirma */
    if (euAceitei && !(st.aceites && st.aceites[meuUid])) { pedir(); return; }
    pintar();
  }
  async function ciclo() {
    if (encerrado) return;
    try {
      var st = await opts.ler();
      if (st) estadoLocal = st;
      else if (!estadoLocal) {
        /* ninguém escreveu ainda: o primeiro a chegar abre a janela */
        await escrever({ estado: "aguardando", aceites: {}, ts: { ".sv": "timestamp" } });
        return;
      }
    } catch (e) {}
    conferir();
  }
  function pintar(mensagemFinal) {
    if (opts.semUI || !temDOM()) return;
    var st = estadoLocal || { estado: "aguardando", aceites: {} };
    var pedidoDeOutro = st.estado === "pedido" && st.pedidoPor !== meuUid && !euAceitei;
    var possoPedir = mesa4 || opts.empate || !opts.souVencedor || pedidoDeOutro;
    var faltam = jogadores.filter(function (j) {
      return !(st.aceites && st.aceites[j.uid]);
    }).length;
    var titulo = mensagemFinal ? esc(mensagemFinal)
      : pedidoDeOutro ? "🔁 " + esc(nomeDe(st.pedidoPor)) + " pediu revanche!"
      : euAceitei ? "Aguardando " + (mesa4 ? "a mesa aceitar (" + faltam + " faltando)…" : "o oponente…")
      : possoPedir ? "🔁 Revanche?" : "Aguardando o oponente…";
    var ts = (typeof st.ts === "number") ? st.ts : inicioLocal;
    var resta = Math.max(0, Math.ceil((ts + REVANCHE_PRAZO_MS - serverNow()) / 1000));
    var html = '<div class="ro-centro"><div style="font-size:21px;font-weight:800">' + titulo + "</div>" +
      (mensagemFinal ? "" : '<div class="ro-contador">⏱ 0:' + String(resta).padStart(2, "0") + "</div>") +
      '<div class="ro-linha" style="margin-top:12px">' +
      (!mensagemFinal && possoPedir && !euAceitei
        ? '<button class="ro-btn principal" id="ro-rev-sim">' +
          (pedidoDeOutro ? "✅ Aceitar" : "🔁 Revanche") + "</button>" : "") +
      (!mensagemFinal && pedidoDeOutro
        ? '<button class="ro-btn" id="ro-rev-nao">❌ Recusar</button>' : "") +
      '<button class="ro-btn" id="ro-rev-sair">' + (mensagemFinal ? "Voltar" : "🚪 Sair") + "</button>" +
      "</div></div>";
    var alvo = opts.container || null;
    if (alvo) { alvo.innerHTML = html; }
    else {
      if (!S.overlay || S.telaAtual !== "revanche") {
        S.telaAtual = "revanche";
        abrirOverlay('<div class="ro-corpo"><div class="ro-col" id="ro-rev-box"></div></div>');
      }
      var box = S.overlay && S.overlay.querySelector("#ro-rev-box");
      if (box) box.innerHTML = html; else return;
      alvo = box;
    }
    var sim = alvo.querySelector("#ro-rev-sim");
    if (sim) sim.addEventListener("click", pedir);
    var nao = alvo.querySelector("#ro-rev-nao");
    if (nao) nao.addEventListener("click", function () { fechar("recusou"); });
    var sair = alvo.querySelector("#ro-rev-sair");
    if (sair) sair.addEventListener("click", function () {
      if (mensagemFinal || encerrado) {
        if (!opts.container) fecharOverlay(true);
        if (opts.onSair) opts.onSair();
      } else {
        fechar("saiu").then(function () { if (opts.onSair) opts.onSair(); });
      }
    });
  }
  ciclo();
  if (!S.semTimers) timer = setInterval(ciclo, 1500);
  pintar();
  return {
    pedir: pedir, aceitar: pedir,
    recusar: function () { return fechar("recusou"); },
    sair: function () { return fechar("saiu"); },
    fechar: function () { encerrar(); if (!opts.container && !opts.semUI) fecharOverlay(true); },
    estado: function () { return clone(estadoLocal); },
    _ciclo: ciclo /* testes */
  };
}

/* ---------------- init / API pública ---------------- */
function init(opts) {
  opts = opts || {};
  S.jogo = opts.jogo || S.jogo;
  S.titulo = opts.titulo || S.titulo;
  S.cor = opts.cor || S.cor;
  S.adapter = opts.adapter || {};
  if (opts.assetsBase) S.assetsBase = opts.assetsBase;
  if (opts.onFechar) S.onFechar = opts.onFechar;
  if (opts.transporte) S.transporte = opts.transporte;
  if (opts.storage) S.storage = opts.storage;
  if (opts.nowFn) S.nowFn = opts.nowFn;
  if (opts.semTimers) S.semTimers = true;
  if (typeof opts.vsMinMs === "number") S.vsMinMs = opts.vsMinMs;
  carregarAuth();
  return api;
}
var api = {
  init: init,
  identidade: identidade,
  personagem: personagem,
  garantirPersonagem: garantirPersonagem,
  editarPersonagem: editarPersonagem,
  salvarPersonagem: salvarPersonagem,
  abrirTelaOnline: abrirTelaOnline,
  fecharTelaOnline: fecharTelaOnline,
  abrirRanking: abrirRanking,
  jogarAgora: jogarAgora,
  cancelarFila: cancelarFila,
  contagemOnline: contagemOnline,
  meuRanking: meuRanking,
  registrarResultado: registrarResultado,
  registrarOffline: registrarOffline,
  liga: liga,
  avatarHTML: avatarHTML,
  revanche: { iniciar: iniciarRevanche },
  iniciarRevanche: iniciarRevanche,
  /* internos p/ harness (não usar nos jogos) */
  _internals: {
    elo: elo, faixaPermitida: faixaPermitida, escolherCandidato: escolherCandidato,
    ordenarRanking: ordenarRanking, nomeValido: nomeValido, normAvatarId: normAvatarId,
    sanitizarMatchId: sanitizarMatchId, tickFila: tickFila, heartbeatFila: heartbeatFila,
    entrarNaPartida: entrarNaPartida, telaVS: telaVS, passoVoltar: passoVoltar,
    cancelarVS: function () { return cancelarPareamento(true); },
    FILA_CLAIM_FRESCA_MS: FILA_CLAIM_FRESCA_MS, VS_MIN_MS: VS_MIN_MS,
    FILA_FANTASMA_MS: FILA_FANTASMA_MS, registrarSaidaFila: registrarSaidaFila,
    estado: function () { return S; },
    serverNow: serverNow
  }
};
global.ResenhaOnline = api;
if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
