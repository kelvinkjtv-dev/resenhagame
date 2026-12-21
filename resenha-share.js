/* ============================================================
   ResenhaShare — cartão de resultado + revanche + deep links
   Resenha Games · feature 4 (2026-12-20)
   ------------------------------------------------------------
   API pública:
     ResenhaShare.card({game, title, scoreText, phrase?, roomCode?, online?})
       Abre o painel com o cartão 1080×1350 renderizado em canvas e os
       botões: Mandar no WhatsApp, Revanche (sala nova, só online),
       Copiar link, Baixar imagem. Botões ≥44px; retrato e paisagem;
       o voltar do celular fecha o painel (history push por abertura).
     ResenhaShare.roomLink(game, code)  -> URL da sala (ou do jogo)
     ResenhaShare.whatsText(opts)        -> texto do WhatsApp
     ResenhaShare.sanitizeCode(raw)      -> código válido ou null
     ResenhaShare.readSalaParam()        -> {raw, code, valid} | null
     ResenhaShare.stripSalaParam()       -> limpa ?sala=/#sala= da URL
     ResenhaShare.pickPhrase()           -> frase engraçada (sem repetir)
     ResenhaShare.handlePopState(e)      -> true se consumiu o voltar
     ResenhaShare.close() / isOpen()

   Revanche: o jogo registra window.ResenhaShareHooks.createRoom(game)
   devolvendo Promise<código>. Sem hook (ou online:false) o botão some.
   Base dos links: window.RESENHA_TEST_LINKS[slug] (builds de teste) >
   window.RESENHA_SHARE_BASE + slug > produção resenhagame.vercel.app.
   ============================================================ */
(function (global) {
  'use strict';

  /* ---------- constantes ---------- */
  var CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; /* mesmo charset dos jogos */
  var CODE_LEN = 4;
  var PROD_BASE = 'https://resenhagame.vercel.app/';
  var GAME_NAMES = {
    'domino-do-boteco': 'Dominó do Boteco',
    'uno-do-boteco': 'Uno do Boteco',
    'sinuca-do-boteco': 'Sinuca do Boteco',
    'xixi-certeiro': 'Xixi Certeiro',
    'boliche-do-boteco': 'Boliche do Boteco',
    'corre-pro-bar': 'Corre pro Bar',
    'defende-o-boteco': 'Defende o Boteco'
  };
  var GAME_SLUGS = {
    domino: 'domino-do-boteco', uno: 'uno-do-boteco', sinuca: 'sinuca-do-boteco',
    xixi: 'xixi-certeiro', boliche: 'boliche-do-boteco', corre: 'corre-pro-bar',
    defende: 'defende-o-boteco'
  };
  var GAME_ACCENT = {
    'domino-do-boteco': '#ffb020', 'uno-do-boteco': '#ff5a4e', 'sinuca-do-boteco': '#35d07f',
    'xixi-certeiro': '#ffd94d', 'boliche-do-boteco': '#ff8a3d', 'corre-pro-bar': '#4ecdc4',
    'defende-o-boteco': '#b388ff'
  };
  /* frases de boteco, sem palavrão pesado (cartão roda em família) */
  var PHRASES = [
    'Respeita o rei do boteco!',
    'Hoje o bar inteiro ouviu meu nome.',
    'Chora no balcão, parceiro.',
    'A saideira é por conta de quem perdeu.',
    'Nem o garçom acreditou nessa.',
    'Foi de virada, igual mesa de bar.',
    'Quem ri por último pede a conta.',
    'O boteco inteiro parou pra ver.',
    'Sorte? Isso aqui é talento de mesa.',
    'A revanche já tá gelando.',
    'Perdeu, mas perdeu com estilo.',
    'O troféu é um copo bem cheio.',
    'Anota aí: hoje eu mando no boteco.',
    'Foi tão bonito que o Zé aplaudiu.',
    'A resenha venceu de novo.',
    'Nem com a mesa a favor escapou.'
  ];
  var STAR_FIELDS = ['xixiStars', 'bolicheStars', 'correStars', 'sinucaStars', 'dominoStars', 'unoStars', 'defendeStars'];
  var STAR_MAX = 447;

  /* ---------- helpers puros (testáveis em Node) ---------- */
  function normalizeGame(game) {
    var g = String(game || '').trim().toLowerCase();
    var slug = GAME_SLUGS[g] || g || 'domino-do-boteco';
    return { slug: slug, name: GAME_NAMES[slug] || (game ? String(game) : 'Resenha Games') };
  }
  function sanitizeCode(raw) {
    if (raw == null) return null;
    var s = String(raw).toUpperCase();
    var out = '';
    for (var i = 0; i < s.length; i++) {
      if (CODE_CHARS.indexOf(s[i]) >= 0) out += s[i];
    }
    return out.length === CODE_LEN ? out : null;
  }
  function roomLink(game, code) {
    var slug = normalizeGame(game).slug;
    var c = code ? sanitizeCode(code) : null;
    var testLinks = global.RESENHA_TEST_LINKS;
    if (testLinks && typeof testLinks[slug] === 'string' && testLinks[slug]) {
      var t = testLinks[slug];
      if (!c) return t;
      return t + (t.indexOf('?') >= 0 ? '&' : '?') + 'sala=' + c;
    }
    var base = (typeof global.RESENHA_SHARE_BASE === 'string' && global.RESENHA_SHARE_BASE)
      ? global.RESENHA_SHARE_BASE : PROD_BASE;
    if (base.slice(-1) !== '/') base += '/';
    return base + slug + '/' + (c ? '?sala=' + c : '');
  }
  var lastPhraseIdx = -1;
  try {
    var savedIdx = parseInt(global.localStorage && global.localStorage.getItem('resenha_share_phrase_idx'), 10);
    if (isFinite(savedIdx)) lastPhraseIdx = savedIdx;
  } catch (e) { /* sem storage: rotação só em memória */ }
  function pickPhrase(rng) {
    rng = typeof rng === 'function' ? rng : Math.random;
    var idx = Math.floor(rng() * PHRASES.length) % PHRASES.length;
    if (idx < 0) idx = 0;
    if (idx === lastPhraseIdx && PHRASES.length > 1) idx = (idx + 1) % PHRASES.length;
    lastPhraseIdx = idx;
    try { if (global.localStorage) global.localStorage.setItem('resenha_share_phrase_idx', String(idx)); } catch (e) {}
    return PHRASES[idx];
  }
  function whatsText(opts) {
    opts = opts || {};
    var info = normalizeGame(opts.game);
    var code = opts.roomCode ? sanitizeCode(opts.roomCode) : null;
    var link = opts.link || roomLink(opts.game, code);
    var lines = [];
    lines.push((opts.title ? String(opts.title) : 'Resultado no ' + info.name) + ' — ' + info.name + '!');
    if (opts.scoreText) lines.push('Placar: ' + String(opts.scoreText));
    if (opts.phrase) lines.push('"' + String(opts.phrase) + '"');
    if (code) lines.push('Bora a revanche? Entra na minha sala ' + code + ': ' + link);
    else lines.push('Joga também: ' + link);
    return lines.join('\n');
  }
  function whatsHref(opts) {
    return 'https://wa.me/?text=' + encodeURIComponent(whatsText(opts));
  }
  function readTotalStars() {
    try {
      var raw = global.localStorage && global.localStorage.getItem('resenha_games_stats');
      if (!raw) return null;
      var st = JSON.parse(raw);
      if (!st || typeof st !== 'object') return null;
      var total = 0, any = false;
      for (var i = 0; i < STAR_FIELDS.length; i++) {
        var n = Number(st[STAR_FIELDS[i]]);
        if (isFinite(n) && n > 0) { total += Math.floor(n); any = true; }
      }
      if (total === 0) return null; /* sem estrelas ainda: cartão não exibe */
      return Math.min(total, STAR_MAX);
    } catch (e) { return null; }
  }

  /* ---------- deep link (?sala= / #sala=) ---------- */
  function readSalaParam() {
    try {
      var loc = global.location;
      if (!loc) return null;
      var raw = null;
      try { raw = new URLSearchParams(loc.search || '').get('sala'); } catch (e) {}
      if (raw == null && loc.hash) {
        var m = /sala=([^&#]+)/.exec(loc.hash);
        if (m) { try { raw = decodeURIComponent(m[1]); } catch (e2) { raw = m[1]; } }
      }
      if (raw == null || raw === '') return null;
      var code = sanitizeCode(raw);
      return { raw: raw, code: code, valid: !!code };
    } catch (e) { return null; }
  }
  function stripSalaParam() {
    try {
      var loc = global.location, hist = global.history;
      if (!loc || !hist || !hist.replaceState) return;
      var url = new URL(loc.href);
      url.searchParams.delete('sala');
      if (url.hash) {
        var h = url.hash.replace(/([#&?])sala=[^&#]*/g, '$1').replace(/[#&?]$/, '');
        url.hash = (h === '#' || h === '') ? '' : h;
      }
      hist.replaceState(hist.state, '', url.toString());
    } catch (e) { /* file:// ou URL estranha: segue sem limpar */ }
  }

  /* ---------- desenho do cartão (1080×1350) ---------- */
  function drawStar(ctx, cx, cy, r, fill) {
    ctx.beginPath();
    for (var i = 0; i < 10; i++) {
      var rad = i % 2 === 0 ? r : r * 0.45;
      var a = -Math.PI / 2 + i * Math.PI / 5;
      var x = cx + Math.cos(a) * rad, y = cy + Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function wrapLines(ctx, text, maxWidth, maxLines) {
    var words = String(text || '').split(/\s+/).filter(Boolean);
    var lines = [], cur = '';
    for (var i = 0; i < words.length; i++) {
      var test = cur ? cur + ' ' + words[i] : words[i];
      if (ctx.measureText(test).width <= maxWidth || !cur) cur = test;
      else { lines.push(cur); cur = words[i]; if (lines.length >= maxLines) break; }
    }
    if (cur && lines.length < maxLines) lines.push(cur);
    if (lines.length === maxLines && words.join(' ') !== lines.join(' ')) {
      var last = lines[maxLines - 1];
      while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
      lines[maxLines - 1] = last + '…';
    }
    return lines;
  }
  function fitFont(ctx, text, weight, maxWidth, startPx, family) {
    var px = startPx;
    while (px > 28) {
      ctx.font = weight + ' ' + px + 'px ' + family;
      if (ctx.measureText(text).width <= maxWidth) break;
      px -= 6;
    }
    return px;
  }
  var FONT = '"Arial Black","Segoe UI",Arial,sans-serif';
  var FONT_BODY = '"Segoe UI",Arial,sans-serif';

  function drawCard(canvas, opts) {
    opts = opts || {};
    var info = normalizeGame(opts.game);
    var accent = GAME_ACCENT[info.slug] || '#ffb020';
    var code = opts.roomCode ? sanitizeCode(opts.roomCode) : null;
    var W = 1080, H = 1350;
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d');
    if (!ctx) return false;

    /* fundo: lousa verde de boteco */
    var grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#175434');
    grad.addColorStop(0.55, '#0f3d26');
    grad.addColorStop(1, '#082416');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    /* faixa xadrez de toalha de boteco (topo e rodapé) */
    function checker(y, h) {
      var s = 54;
      for (var x = 0; x < W; x += s) {
        for (var yy = y; yy < y + h; yy += s) {
          ctx.fillStyle = (((x / s) + ((yy - y) / s)) % 2 === 0) ? '#c62828' : '#f5efe0';
          ctx.fillRect(x, yy, s, Math.min(s, y + h - yy));
        }
      }
    }
    checker(0, 108);
    checker(H - 108, 108);

    /* moldura interna */
    ctx.strokeStyle = 'rgba(255,217,77,0.55)';
    ctx.lineWidth = 6;
    roundRect(ctx, 42, 140, W - 84, H - 280, 36);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    /* selo Resenha Games */
    ctx.fillStyle = '#ffd94d';
    ctx.font = '700 42px ' + FONT_BODY;
    ctx.fillText('R E S E N H A   G A M E S', W / 2, 202);

    /* nome do jogo */
    ctx.fillStyle = '#ffffff';
    var gpx = fitFont(ctx, info.name.toUpperCase(), '900', W - 220, 88, FONT);
    ctx.font = '900 ' + gpx + 'px ' + FONT;
    ctx.fillText(info.name.toUpperCase(), W / 2, 282);

    /* estrelas do jogador no hub (logo abaixo do nome do jogo) */
    var stars = (opts.stars != null) ? opts.stars : readTotalStars();
    if (stars != null) {
      var sTxt = stars + '/' + STAR_MAX + ' estrelas no Resenha Games';
      ctx.font = '700 38px ' + FONT_BODY;
      var sW = ctx.measureText(sTxt).width;
      drawStar(ctx, W / 2 - sW / 2 - 34, 348, 22, '#ffd94d');
      ctx.fillStyle = '#ffffff';
      ctx.fillText(sTxt, W / 2 + 14, 350);
    }

    /* estrela central */
    var starCy = 458;
    ctx.beginPath();
    ctx.arc(W / 2, starCy, 72, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = accent;
    ctx.stroke();
    drawStar(ctx, W / 2, starCy, 48, '#ffd94d');

    /* título (resultado) */
    var title = String(opts.title || 'Resultado da resenha');
    ctx.fillStyle = '#ffffff';
    var tpx = fitFont(ctx, title.toUpperCase(), '900', W - 200, 74, FONT);
    ctx.font = '900 ' + tpx + 'px ' + FONT;
    var tLines = wrapLines(ctx, title.toUpperCase(), W - 200, 2);
    if (tLines.length > 1 && tpx > 60) { tpx = 60; ctx.font = '900 ' + tpx + 'px ' + FONT; tLines = wrapLines(ctx, title.toUpperCase(), W - 200, 2); }
    var y = 552;
    tLines.forEach(function (ln, i) { ctx.fillText(ln, W / 2, y + tpx / 2 + i * (tpx + 8)); });
    y += tLines.length * (tpx + 8);

    /* placar */
    if (opts.scoreText) {
      ctx.font = '800 54px ' + FONT_BODY;
      var sLines = wrapLines(ctx, String(opts.scoreText), W - 300, 2);
      var boxY = y + 14, boxH = sLines.length > 1 ? 198 : 168;
      roundRect(ctx, 110, boxY, W - 220, boxH, 28);
      ctx.fillStyle = 'rgba(0,0,0,0.34)';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.stroke();
      ctx.fillStyle = '#ffe9a8';
      ctx.font = '700 32px ' + FONT_BODY;
      ctx.fillText('PLACAR', W / 2, boxY + 36);
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 54px ' + FONT_BODY;
      var sTop = boxY + (sLines.length > 1 ? 94 : 106);
      sLines.forEach(function (ln, i) {
        ctx.fillText(ln, W / 2, sTop + i * 58);
      });
      y = boxY + boxH;
    }

    /* frase engraçada (encolhe pra 1 linha se o cartão apertar) */
    if (opts.phrase) {
      ctx.fillStyle = accent;
      ctx.font = 'italic 700 46px ' + FONT_BODY;
      var pLines = wrapLines(ctx, '"' + String(opts.phrase) + '"', W - 240, 2);
      if (code && y + 40 + pLines.length * 56 > 1000) pLines = wrapLines(ctx, '"' + String(opts.phrase) + '"', W - 240, 1);
      var py = y + 40;
      pLines.forEach(function (ln, i) { ctx.fillText(ln, W / 2, py + 23 + i * 56); });
      y = py + pLines.length * 56;
    }

    /* código da sala (revanche) */
    if (code) {
      var cy = H - 272;
      roundRect(ctx, 190, cy - 70, W - 380, 140, 26);
      ctx.fillStyle = '#ffd94d';
      ctx.fill();
      ctx.fillStyle = '#3a2a00';
      ctx.font = '700 30px ' + FONT_BODY;
      ctx.fillText('SALA DA REVANCHE', W / 2, cy - 34);
      ctx.font = '900 72px ' + FONT;
      ctx.fillText(code.split('').join(' '), W / 2, cy + 28);
    }

    /* rodapé */
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = '600 34px ' + FONT_BODY;
    ctx.fillText('resenhagame.vercel.app', W / 2, H - 152);
    return true;
  }

  /* ---------- painel (DOM) ---------- */
  var panel = null, panelEls = null, curOpts = null, isOpen = false;
  var shareSeq = 0, openId = 0;
  var closeWaiters = [];

  function ensurePanel() {
    if (panel) return panel;
    var doc = global.document;
    if (!doc || !doc.body) return null;

    var style = doc.createElement('style');
    style.textContent =
      '#rsShareOverlay{position:fixed;inset:0;z-index:99999;display:none;align-items:center;justify-content:center;' +
      'background:rgba(4,12,8,.78);padding:10px;box-sizing:border-box}' +
      '#rsShareOverlay.on{display:flex}' +
      '#rsSharePanel{position:relative;background:#0f3d26;color:#fff;border:2px solid rgba(255,217,77,.6);border-radius:18px;' +
      'max-width:480px;width:100%;max-height:96dvh;overflow-y:auto;padding:14px 14px 16px;box-sizing:border-box;' +
      'font-family:"Segoe UI",Arial,sans-serif;box-shadow:0 18px 50px rgba(0,0,0,.55)}' +
      '#rsSharePanel h3{margin:2px 44px 10px 2px;font-size:19px;text-align:left}' +
      '#rsShareClose{position:absolute;top:8px;right:8px;width:44px;height:44px;min-width:44px;min-height:44px;border-radius:12px;' +
      'border:1px solid rgba(255,255,255,.4);background:rgba(0,0,0,.35);color:#fff;font-size:19px;cursor:pointer}' +
      '#rsShareMain{display:flex;flex-direction:column;gap:12px;align-items:center}' +
      '#rsShareCanvas{width:min(88vw,360px);height:auto;border-radius:12px;display:block;background:#0f3d26}' +
      '#rsShareActions{display:flex;flex-direction:column;gap:9px;width:100%}' +
      '.rsBtn{display:flex;align-items:center;justify-content:center;min-height:48px;width:100%;padding:10px 14px;box-sizing:border-box;' +
      'border-radius:13px;border:1px solid rgba(255,255,255,.35);background:#175434;color:#fff;font-size:16px;font-weight:700;' +
      'text-decoration:none;cursor:pointer;text-align:center}' +
      '.rsBtn:disabled{opacity:.55;cursor:wait}' +
      '.rsBtnWa{background:#1faa55;border-color:#1faa55}' +
      '.rsBtnRev{background:#ffb020;border-color:#ffb020;color:#3a2a00}' +
      '#rsShareStatus{min-height:20px;margin:2px 0 0;font-size:14px;color:#ffe9a8;text-align:center}' +
      '#rsShareLink{margin:0;font-size:12.5px;color:rgba(255,255,255,.75);text-align:center;word-break:break-all;user-select:all}' +
      '@media (max-height:500px){#rsSharePanel{max-width:760px}#rsShareMain{flex-direction:row;align-items:flex-start}' +
      '#rsShareCanvas{width:auto;height:min(72dvh,320px)}#rsShareActions{flex:1}}';
    doc.head.appendChild(style);

    var overlay = doc.createElement('div');
    overlay.id = 'rsShareOverlay';
    overlay.innerHTML =
      '<div id="rsSharePanel" role="dialog" aria-modal="true" aria-label="Compartilhar resultado">' +
      '<button id="rsShareClose" type="button" aria-label="Fechar">✕</button>' +
      '<h3>Compartilhar resultado 📲</h3>' +
      '<div id="rsShareMain">' +
      '<canvas id="rsShareCanvas" width="1080" height="1350"></canvas>' +
      '<div id="rsShareActions">' +
      '<a id="rsShareWhats" class="rsBtn rsBtnWa" target="_blank" rel="noopener">Mandar no WhatsApp</a>' +
      '<button id="rsShareRevenge" class="rsBtn rsBtnRev" type="button">🔁 Revanche — sala nova</button>' +
      '<button id="rsShareCopy" class="rsBtn" type="button">Copiar link</button>' +
      '<button id="rsShareDownload" class="rsBtn" type="button">Baixar imagem</button>' +
      '<p id="rsShareStatus" aria-live="polite"></p>' +
      '<p id="rsShareLink"></p>' +
      '</div></div></div>';
    doc.body.appendChild(overlay);
    panel = overlay;
    panelEls = {
      canvas: overlay.querySelector('#rsShareCanvas'),
      whats: overlay.querySelector('#rsShareWhats'),
      revenge: overlay.querySelector('#rsShareRevenge'),
      copy: overlay.querySelector('#rsShareCopy'),
      download: overlay.querySelector('#rsShareDownload'),
      status: overlay.querySelector('#rsShareStatus'),
      link: overlay.querySelector('#rsShareLink'),
      closeBtn: overlay.querySelector('#rsShareClose')
    };
    panelEls.closeBtn.addEventListener('click', function () { close(); });
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    doc.addEventListener('keydown', function (e) { if (isOpen && e.key === 'Escape') close(); });
    panelEls.copy.addEventListener('click', copyLink);
    panelEls.download.addEventListener('click', downloadPng);
    panelEls.revenge.addEventListener('click', doRevenge);
    return panel;
  }

  function setStatus(msg) { if (panelEls) panelEls.status.textContent = msg || ''; }

  function refreshPanel() {
    if (!panelEls || !curOpts) return;
    var code = curOpts.roomCode ? sanitizeCode(curOpts.roomCode) : null;
    curOpts.roomCode = code;
    if (!curOpts.phrase) curOpts.phrase = pickPhrase();
    curOpts.link = roomLink(curOpts.game, code);
    drawCard(panelEls.canvas, curOpts);
    panelEls.whats.href = whatsHref(curOpts);
    panelEls.link.textContent = curOpts.link;
    var hook = global.ResenhaShareHooks && global.ResenhaShareHooks.createRoom;
    var showRev = !!hook && (curOpts.online === true || (curOpts.online == null && !!code));
    panelEls.revenge.style.display = showRev ? '' : 'none';
    panelEls.revenge.disabled = false;
    panelEls.revenge.textContent = '🔁 Revanche — sala nova';
  }

  function openPanel(push) {
    if (!ensurePanel()) return false;
    refreshPanel();
    panel.classList.add('on');
    isOpen = true;
    if (push) {
      openId = ++shareSeq;
      try {
        var st = {};
        try { if (global.history.state && typeof global.history.state === 'object') st = Object.assign({}, global.history.state); } catch (e) {}
        st.resenhaShare = 1;
        st.rsId = openId;
        global.history.pushState(st, '');
      } catch (e) { /* sem history (file://): painel fecha pelo X */ }
    }
    return true;
  }
  function hidePanel() {
    if (panel) panel.classList.remove('on');
    isOpen = false;
    var w = closeWaiters; closeWaiters = [];
    w.forEach(function (fn) { try { fn(); } catch (e) {} });
  }
  function close() {
    if (!isOpen) return;
    var st = null;
    try { st = global.history.state; } catch (e) {}
    if (st && st.resenhaShare && st.rsId === openId) {
      try { global.history.back(); return; } catch (e) {}
    }
    hidePanel();
  }
  function closeAndWait() {
    return new Promise(function (resolve) {
      if (!isOpen) { resolve(); return; }
      var done = false;
      closeWaiters.push(function () { if (!done) { done = true; resolve(); } });
      close();
      setTimeout(function () { if (!done) { done = true; hidePanel(); resolve(); } }, 450);
    });
  }

  /* voltar do celular: consome o voltar quando o painel está aberto.
     Registrado na carga do módulo (antes dos handlers dos jogos, que
     também ganham uma guarda de 1 linha chamando handlePopState). */
  function handlePopState(e) {
    var st = e && e.state;
    var isShareState = !!(st && st.resenhaShare);
    if (isOpen && !isShareState) {
      hidePanel();
      if (e) {
        try { e.stopImmediatePropagation(); } catch (err) {}
        try { e.stopPropagation(); } catch (err) {}
      }
      return true;
    }
    if (!isOpen && isShareState && curOpts) {
      /* avançar (forward) de volta pra entrada do painel: reabre */
      openId = st.rsId || openId;
      openPanel(false);
      if (e) {
        try { e.stopImmediatePropagation(); } catch (err) {}
        try { e.stopPropagation(); } catch (err) {}
      }
      return true;
    }
    return false;
  }
  if (typeof global.addEventListener === 'function' && global.document) {
    global.addEventListener('popstate', handlePopState);
  }

  function copyLink() {
    if (!curOpts) return;
    var link = curOpts.link || roomLink(curOpts.game, curOpts.roomCode);
    var done = function () { setStatus('Link copiado! 🔗'); };
    var fail = function () { setStatus('Copia o link aqui embaixo 👇'); };
    try {
      if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
        global.navigator.clipboard.writeText(link).then(done, function () { fallbackCopy(link, done, fail); });
        return;
      }
    } catch (e) {}
    fallbackCopy(link, done, fail);
  }
  function fallbackCopy(text, done, fail) {
    try {
      var ta = global.document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      global.document.body.appendChild(ta);
      ta.focus(); ta.select();
      var ok = global.document.execCommand && global.document.execCommand('copy');
      ta.remove();
      if (ok) done(); else fail();
    } catch (e) { fail(); }
  }
  function downloadPng() {
    if (!panelEls) return;
    var info = normalizeGame(curOpts && curOpts.game);
    var name = 'resenha-' + info.slug + '.png';
    var save = function (url) {
      var a = global.document.createElement('a');
      a.href = url; a.download = name;
      global.document.body.appendChild(a);
      a.click(); a.remove();
      setStatus('Imagem baixada! 🖼️');
    };
    try {
      if (panelEls.canvas.toBlob) {
        panelEls.canvas.toBlob(function (blob) {
          if (!blob) { save(panelEls.canvas.toDataURL('image/png')); return; }
          var url = URL.createObjectURL(blob);
          save(url);
          setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 4000);
        }, 'image/png');
      } else save(panelEls.canvas.toDataURL('image/png'));
    } catch (e) { setStatus('Não consegui baixar 😕 Tira um print do cartão!'); }
  }
  function doRevenge() {
    if (!curOpts) return;
    var hook = global.ResenhaShareHooks && global.ResenhaShareHooks.createRoom;
    if (!hook) { setStatus('Revanche indisponível neste jogo 😕'); return; }
    var btn = panelEls.revenge;
    btn.disabled = true;
    btn.textContent = 'Criando sala… ⏳';
    setStatus('Criando a sala da revanche…');
    var opts = curOpts;
    /* fecha o painel consumindo a entrada dele no histórico ANTES do jogo
       navegar (online → lobby); depois reabre já com o código novo. Assim
       o voltar nunca sai da sala nova por engano. */
    closeAndWait().then(function () {
      return hook(opts.game);
    }).then(function (res) {
      var code = sanitizeCode(typeof res === 'string' ? res : (res && res.code));
      if (!code) throw new Error('sem-codigo');
      opts.roomCode = code;
      opts.online = true;
      curOpts = opts;
      openPanel(true);
      setStatus('Sala nova criada: ' + code + ' — manda o link pra galera! 🎉');
    }).catch(function (err) {
      curOpts = opts;
      openPanel(true);
      setStatus('Não consegui criar a sala 😕 ' + ((err && err.message) || 'Tenta de novo!'));
    });
  }

  function card(opts) {
    opts = opts || {};
    curOpts = {
      game: opts.game || 'domino-do-boteco',
      title: opts.title || '',
      scoreText: opts.scoreText || '',
      phrase: opts.phrase || pickPhrase(),
      roomCode: opts.roomCode ? sanitizeCode(opts.roomCode) : null,
      online: opts.online,
      stars: opts.stars
    };
    if (isOpen) { refreshPanel(); return true; }
    return openPanel(true);
  }

  var api = {
    card: card,
    close: close,
    isOpen: function () { return isOpen; },
    roomLink: roomLink,
    whatsText: whatsText,
    whatsHref: whatsHref,
    sanitizeCode: sanitizeCode,
    readSalaParam: readSalaParam,
    stripSalaParam: stripSalaParam,
    pickPhrase: pickPhrase,
    handlePopState: handlePopState,
    PHRASES: PHRASES,
    CODE_CHARS: CODE_CHARS,
    _drawCard: drawCard,
    _readTotalStars: readTotalStars,
    version: '1.0.0'
  };

  global.ResenhaShare = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
