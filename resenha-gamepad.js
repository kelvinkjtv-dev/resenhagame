/* Resenha Games — controle Bluetooth (Gamepad API) — Kelvin 22/12/2026
   Escopo dele: HUB (navegar até os jogos) + CORRE + SINUCA.
   Toque continua igual e pode misturar. Nenhuma física/gameplay muda:
   o controle só gera os mesmos inputs que dedo/teclado já geram.

   v2 (22/12 noite): o controle genérico de PS4 do Kelvin não respondia —
   clones de DualShock no Chrome/Android costumam vir com mapping:''
   e layout HID próprio (✕=1 ○=2 □=0 △=3, gatilhos analógicos nos
   eixos 2/5 descansando em -1, direcional como hat nos eixos 6/7).
   Agora há uma camada de normalização (standard / clone-PS / genérico),
   escolha automática do controle com atividade mais recente, painel de
   debug (botão 🎮) e calibração guiada salva por controle.

   Posições físicas (Kelvin): ✕ = tacada/pulo/selecionar, △ = efeito,
   ○ = voltar/cancelar, □ = reserva (centro do efeito / descer). */
(function () {
  'use strict';
  if (window.ResenhaGamepad) return;
  // ponteiro sintético não tem captura ativa: sem isto o handler do efeito
  // (setPointerCapture sem try) lança e o ponto de contato nunca marca
  try {
    var _spc = Element.prototype.setPointerCapture;
    Element.prototype.setPointerCapture = function (id) {
      try { return _spc.call(this, id); } catch (e) { /* sintético: ignora */ }
    };
  } catch (e) {}
  var path = location.pathname;
  /* Kelvin 26/12: build de teste roda fora de /corre-pro-bar/ e o botão 🎮
     vazava (GAME caía em 'hub'). Detecção robusta: flag explícita da página
     > título > caminho. */
  var GAME = window.__RG_GAME
           || (/Corre pro Bar/.test(document.title) ? 'corre'
           : /Sinuca/.test(document.title) ? 'sinuca'
           : /corre-pro-bar/.test(path) ? 'corre'
           : /sinuca-do-boteco/.test(path) ? 'sinuca' : 'hub');
  var CAL_KEY = 'rgp_cal_v1';
  var DEADZONE = 0.15;

  /* ---------- toast + foco visível + debug ---------- */
  var style = document.createElement('style');
  style.textContent =
    '#rgpToast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%) translateY(80px);' +
    'background:rgba(10,23,54,.94);color:#ffe9c4;border:2px solid #ffb340;border-radius:999px;' +
    'padding:10px 18px;font:700 15px system-ui,sans-serif;z-index:99999;pointer-events:none;' +
    'transition:transform .25s;white-space:nowrap;max-width:94vw;overflow:hidden;text-overflow:ellipsis}' +
    '#rgpToast.on{transform:translateX(-50%) translateY(0)}' +
    '.rgp-focus{outline:3px solid #ffb340!important;outline-offset:2px;' +
    'box-shadow:0 0 0 5px rgba(255,179,64,.35),0 0 22px rgba(255,179,64,.8)!important}' +
    /* botão 🎮: canto inferior esquerdo, acima dos controles de toque de
       cada tela (Sinuca: acima do Efeito; Corre: acima do ◀▶; a barra de
       força da Sinuca fica na direita e o pausa no topo, sem conflito) */
    '#rgpDbgBtn{position:fixed;left:10px;z-index:99997;width:40px;height:40px;border-radius:50%;' +
    'bottom:calc(14px + env(safe-area-inset-bottom,0px));border:2px solid rgba(255,179,64,.75);' +
    'background:rgba(10,23,54,.55);color:#ffe9c4;font-size:19px;line-height:1;opacity:.85;' +
    'display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0;' +
    '-webkit-tap-highlight-color:transparent;touch-action:manipulation}' +
    '#rgpDbgBtn.rgp-sinuca{bottom:calc(72px + env(safe-area-inset-bottom,0px))}' +
    '#rgpDbgBtn.rgp-corre{bottom:calc(160px + env(safe-area-inset-bottom,0px))}' +
    '#rgpPanel{position:fixed;left:10px;z-index:99998;width:min(92vw,340px);display:none;' +
    'bottom:calc(62px + env(safe-area-inset-bottom,0px));max-height:64vh;overflow:auto;' +
    'background:rgba(8,18,42,.96);color:#ffe9c4;border:2px solid #ffb340;border-radius:16px;' +
    'padding:12px 14px;font:600 13px/1.45 system-ui,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.6)}' +
    '#rgpPanel.on{display:block}' +
    '#rgpPanel.rgp-sinuca{bottom:calc(120px + env(safe-area-inset-bottom,0px))}' +
    '#rgpPanel.rgp-corre{bottom:calc(208px + env(safe-area-inset-bottom,0px))}' +
    '@media (orientation:landscape){' +
    '#rgpDbgBtn.rgp-corre{bottom:calc(112px + env(safe-area-inset-bottom,0px))}' +
    '#rgpPanel.rgp-corre{bottom:calc(160px + env(safe-area-inset-bottom,0px))}}' +
    '#rgpPanel .rgp-head{display:flex;align-items:center;justify-content:space-between;gap:8px}' +
    '#rgpPanel .rgp-title{font-weight:800;font-size:15px;color:#ffd54f}' +
    '#rgpPanel button{border:2px solid rgba(255,179,64,.8);background:rgba(255,179,64,.14);' +
    'color:#ffe9c4;border-radius:999px;padding:7px 12px;font:700 13px system-ui,sans-serif;cursor:pointer}' +
    '#rgpCloseBtn{width:32px;height:32px;padding:0;border-radius:50%;font-size:15px}' +
    '#rgpDbgText{white-space:pre-wrap;word-break:break-word;margin:8px 0;' +
    'font:600 12.5px/1.5 ui-monospace,Menlo,Consolas,monospace}' +
    '#rgpCalPrompt{display:none;background:rgba(255,179,64,.18);border:2px dashed #ffb340;' +
    'border-radius:12px;padding:10px;margin:8px 0;font-weight:800;font-size:15px;text-align:center}' +
    '#rgpCalPrompt.on{display:block}' +
    '#rgpPanel .rgp-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}' +
    '#rgpCancelBtn{display:none}#rgpCancelBtn.on{display:inline-block}';
  (document.head || document.documentElement).appendChild(style);
  var toastEl = null, toastTimer = 0;
  function toast(msg) {
    if (!toastEl) { toastEl = document.createElement('div'); toastEl.id = 'rgpToast'; document.body.appendChild(toastEl); }
    toastEl.textContent = msg; toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('on'); }, 2600);
  }
  function shortId(id) {
    var s = String(id || '').split('(')[0].trim();
    return (s || 'Controle').slice(0, 32);
  }

  /* ---------- estado ---------- */
  var prevL = {};         // estado lógico no frame anterior (bordas)
  var axisDir = null, axisSince = 0, axisLast = 0;  // repetição de navegação
  var heldKeys = {};      // teclas sintéticas seguradas (Corre)
  var rtActive = false;   // gesto de força da Sinuca em andamento
  var connected = false;
  var padStates = {};     // por índice: baseline, atividade, botões anteriores
  var activeKey = null;   // índice+id do controle ativo
  var lastPad = null, lastLogical = null, lastLayout = null, lastStickPair = null, lastCal = false;
  var lastSwitchToast = 0;

  function key(code, down) {
    if (down && heldKeys[code]) return;
    if (!down && !heldKeys[code]) return;
    heldKeys[code] = down;
    var k = code === 'Space' ? ' ' : code;
    // um disparo só (document borbulha pra window): dois = pausa e despausa
    document.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup',
      { code: code, key: k, bubbles: true, cancelable: true }));
  }
  function tapKey(code) { key(code, true); setTimeout(function () { key(code, false); }, 60); }
  function releaseForce(cancel) {
    if (rtActive) { rtActive = false; forcePointer(cancel ? 'pointercancel' : 'pointerup', 0); }
    sinucaFrame._a0 = 0;
  }
  function releaseAll() {
    Object.keys(heldKeys).forEach(function (c) { if (heldKeys[c]) key(c, false); });
    releaseForce(true);
  }

  /* ---------- calibração salva (por id do controle) ---------- */
  var calCache = null;
  function loadCals() {
    if (calCache) return calCache;
    try { calCache = JSON.parse(localStorage.getItem(CAL_KEY) || '{}') || {}; }
    catch (e) { calCache = {}; }
    return calCache;
  }
  function calFor(id) {
    var c = loadCals()[id];
    return (c && typeof c === 'object') ? c : null;
  }
  function saveCal(id, cal) {
    var all = loadCals();
    if (cal) all[id] = cal; else delete all[id];
    try { localStorage.setItem(CAL_KEY, JSON.stringify(all)); } catch (e) {}
  }

  /* ---------- normalização: bruto -> lógico ----------
     L = {a:✕, b:○, x:□, y:△, lb, rb, lt, rt, start, select,
          dpadL/R/U/D, ax, ay (analógico esquerdo), ax2, ay2} */
  function rawBtn(gp, i) { return !!(gp.buttons[i] && gp.buttons[i].pressed); }
  function clamp1(v) { return v < -1 ? -1 : v > 1 ? 1 : v; }

  function layoutFor(gp) {
    var n = gp.buttons.length;
    if (gp.mapping === 'standard') {
      return { name: 'standard', hat: null, map: {
        a: [0], b: [1], x: [2], y: [3], lb: [4], rb: [5], lt: [6], rt: [7],
        select: [8], start: [9], dpadU: [12], dpadD: [13], dpadL: [14], dpadR: [15] } };
    }
    var psLike = /wireless|dualshock|ps4|sony|054c|playstation/i.test(gp.id || '') ||
                 (n >= 13 && n <= 18);
    if (psLike) {
      // clone DualShock HID: □0 ✕1 ○2 △3 L1 4 R1 5 L2 6 R2 7 share 8
      // options 9 L3 10 R3 11 PS 12 touchpad 13; direcional = hat eixos 6/7
      // (ou botões 12-15 nos clones que expõem assim)
      var m = { a: [1], b: [2], x: [0], y: [3], lb: [4], rb: [5], lt: [6], rt: [7],
                select: [8], start: [9] };
      if (n >= 16) { m.dpadU = [12]; m.dpadD = [13]; m.dpadL = [14]; m.dpadR = [15]; }
      return { name: 'clone-ps', hat: n >= 16 ? null : 'axes67', map: m };
    }
    // genérico desconhecido: união dos layouts comuns (calibrar resolve)
    var u = { a: [0, 1], b: [1, 2], x: [2, 0], y: [3, 4], lb: [4], rb: [5],
              lt: [6], rt: [7], select: [8], start: [9, 8] };
    if (n >= 16) { u.dpadU = [12]; u.dpadD = [13]; u.dpadL = [14]; u.dpadR = [15]; }
    return { name: 'generico', hat: n >= 16 ? null : 'union', map: u };
  }

  // deflexão de um par de eixos a partir do baseline (repouso capturado
  // na primeira vez que o controle aparece: gatilho descansando em -1
  // tem deflexão 0 e nunca finge mira)
  function pairDeflection(gp, st, pair) {
    var dx = clamp1((gp.axes[pair[0]] || 0) - (st.baseline[pair[0]] || 0));
    var dy = clamp1((gp.axes[pair[1]] || 0) - (st.baseline[pair[1]] || 0));
    return { x: dx, y: dy, mag: Math.sqrt(dx * dx + dy * dy) };
  }
  function stickEligible(st, pair) {
    // analógico descansa perto de 0; eixo descansando em -1 é gatilho
    return (st.baseline[pair[0]] || 0) > -0.5 && (st.baseline[pair[1]] || 0) > -0.5;
  }
  function deadzoned(d) {
    if (!d || d.mag <= DEADZONE) return { x: 0, y: 0 };
    var s = Math.min(1, (d.mag - DEADZONE) / (1 - DEADZONE)) / Math.min(d.mag, 1);
    return { x: clamp1(d.x * s), y: clamp1(d.y * s) };
  }
  var STICK_PAIRS = [[0, 1], [3, 4], [2, 3]];
  function pickStick(gp, st, cal) {
    var pairs = STICK_PAIRS.filter(function (p) {
      return p[0] < gp.axes.length && p[1] < gp.axes.length;
    });
    if (cal && cal.stick && cal.stick.length === 2 &&
        cal.stick[0] < gp.axes.length && cal.stick[1] < gp.axes.length) {
      return { pair: cal.stick.slice(), d: pairDeflection(gp, st, cal.stick) };
    }
    var best = null;
    pairs.forEach(function (p) {
      if (!stickEligible(st, p)) return;
      var d = pairDeflection(gp, st, p);
      if (!best || d.mag > best.d.mag) best = { pair: p, d: d };
    });
    if (best && best.d.mag > DEADZONE) st.stickPair = best.pair;
    else if (st.stickPair) {
      // em repouso mantém o último par usado (debug estável, sem trocar
      // de analógico por ruído)
      best = { pair: st.stickPair, d: pairDeflection(gp, st, st.stickPair) };
    }
    if (!best && pairs.length) best = { pair: pairs[0], d: pairDeflection(gp, st, pairs[0]) };
    return best;
  }

  function normalize(gp, st) {
    var layout = layoutFor(gp);
    var map = layout.map;
    var cal = calFor(gp.id);
    var calApplied = false;
    if (cal) {
      var used = [];
      ['a', 'b', 'y', 'start'].forEach(function (k) {
        if (typeof cal[k] === 'number') { map[k] = [cal[k]]; used.push(cal[k]); calApplied = true; }
      });
      if (cal.stick) calApplied = true;
      if (used.length) {
        // índice calibrado não pode continuar disparando outra função
        Object.keys(map).forEach(function (k) {
          if (k === 'a' || k === 'b' || k === 'y' || k === 'start') return;
          map[k] = map[k].filter(function (i) { return used.indexOf(i) < 0; });
        });
      }
    }
    function any(k) {
      return (map[k] || []).some(function (i) { return rawBtn(gp, i); });
    }
    function val(k) {
      var v = 0;
      (map[k] || []).forEach(function (i) {
        var b = gp.buttons[i];
        if (b) v = Math.max(v, b.value || (b.pressed ? 1 : 0));
      });
      return v;
    }
    var L = {
      a: any('a'), b: any('b'), x: any('x'), y: any('y'),
      lb: any('lb'), rb: any('rb'), lt: val('lt'), rt: val('rt'),
      start: any('start'), select: any('select'),
      dpadU: any('dpadU'), dpadD: any('dpadD'),
      dpadL: any('dpadL'), dpadR: any('dpadR'),
      ax: 0, ay: 0, ax2: 0, ay2: 0
    };
    // direcional como hat
    function hat67() {
      if (gp.axes.length > 6) {
        var hx = (gp.axes[6] || 0) - (st.baseline[6] || 0);
        if (hx < -0.5) L.dpadL = true; else if (hx > 0.5) L.dpadR = true;
      }
      if (gp.axes.length > 7) {
        var hy = (gp.axes[7] || 0) - (st.baseline[7] || 0);
        if (hy < -0.5) L.dpadU = true; else if (hy > 0.5) L.dpadD = true;
      }
    }
    if (layout.hat === 'axes67') hat67();
    else if (layout.hat === 'union') {
      var hatDone = false;
      if (gp.axes.length > 9) {
        var hv = gp.axes[9], hb = st.baseline[9] || 0;
        if (Math.abs(hv - hb) > 0.01 && hv <= 1.01) {
          // hat clássico de 8 direções no eixo 9
          var vals = [-1, -0.714, -0.429, -0.143, 0.143, 0.429, 0.714, 1];
          var dirs = ['U', 'UR', 'R', 'DR', 'D', 'DL', 'L', 'UL'];
          var bi = 0, bd = 1e9;
          vals.forEach(function (v, i) {
            var dd = Math.abs(hv - v);
            if (dd < bd) { bd = dd; bi = i; }
          });
          if (bd < 0.2) {
            var dir = dirs[bi];
            if (dir.indexOf('U') >= 0) L.dpadU = true;
            if (dir.indexOf('D') >= 0) L.dpadD = true;
            if (dir.indexOf('L') >= 0) L.dpadL = true;
            if (dir.indexOf('R') >= 0) L.dpadR = true;
            hatDone = true;
          }
        }
      }
      if (!hatDone) hat67();
    }
    // analógico esquerdo: par com maior deflexão (sticks deslocados
    // funcionam; calibração força o par)
    var stick = pickStick(gp, st, cal);
    var pair = null;
    if (stick) {
      pair = stick.pair;
      var dz = deadzoned(stick.d);
      L.ax = dz.x; L.ay = dz.y;
    }
    // analógico direito (informativo): primeiro par restante
    var rightCands = layout.name === 'standard' ? [[2, 3], [0, 1]]
                   : layout.name === 'clone-ps' ? [[3, 4], [0, 1]]
                   : [[3, 4], [2, 3], [0, 1]];
    for (var ri = 0; ri < rightCands.length; ri++) {
      var rp = rightCands[ri];
      if (pair && rp[0] === pair[0] && rp[1] === pair[1]) continue;
      if (rp[0] >= gp.axes.length || rp[1] >= gp.axes.length) continue;
      if (!stickEligible(st, rp)) continue;
      var rd = deadzoned(pairDeflection(gp, st, rp));
      L.ax2 = rd.x; L.ay2 = rd.y;
      break;
    }
    var pressed = [];
    for (var i = 0; i < gp.buttons.length; i++) if (rawBtn(gp, i)) pressed.push(i);
    return { L: L, layout: layout.name, stickPair: pair, pressed: pressed, cal: calApplied };
  }

  /* ---------- navegação DOM (hub + menus) ---------- */
  var focusEl = null;
  function candidates() {
    var els = document.querySelectorAll(
      'button:not([disabled]),a[href],[role="button"],input:not([type="hidden"]),select,.handCard,.tile');
    var out = [];
    els.forEach(function (el) {
      if (el.id === 'rgpToast' || el.id === 'rgpDbgBtn') return;
      if (el.closest && el.closest('#rgpPanel')) return;
      var r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) return;
      var cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return;
      if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return;
      out.push(el);
    });
    return out;
  }
  function setFocus(el) {
    if (focusEl) focusEl.classList.remove('rgp-focus');
    focusEl = el || null;
    if (focusEl) {
      focusEl.classList.add('rgp-focus');
      try { focusEl.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {}
    }
  }
  function nav(dir) {
    var list = candidates();
    if (!list.length) return;
    if (!focusEl || list.indexOf(focusEl) < 0) { setFocus(list[0]); return; }
    var r = focusEl.getBoundingClientRect();
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var best = null, bestScore = 1e18;
    list.forEach(function (el) {
      if (el === focusEl) return;
      var q = el.getBoundingClientRect();
      var dx = (q.left + q.width / 2) - cx, dy = (q.top + q.height / 2) - cy;
      var primary = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
      if (primary <= 4) return;
      var secondary = (dir === 'left' || dir === 'right') ? Math.abs(dy) : Math.abs(dx);
      var score = primary + secondary * 2.2;
      if (score < bestScore) { bestScore = score; best = el; }
    });
    if (best) setFocus(best);
  }
  function pressFocused() {
    var list = candidates();
    if (!focusEl || list.indexOf(focusEl) < 0) { if (list.length) setFocus(list[0]); return; }
    var el = focusEl, r = el.getBoundingClientRect();
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    ['pointerdown', 'pointerup'].forEach(function (t) {
      el.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true,
        pointerId: 9901, pointerType: 'mouse', clientX: x, clientY: y, button: 0, buttons: t === 'pointerdown' ? 1 : 0 }));
    });
    if (el.tagName === 'INPUT' || el.tagName === 'SELECT') { try { el.focus(); } catch (e) {} }
    el.click();
    setTimeout(function () { // tela mudou: refoca o primeiro item visível
      var l2 = candidates();
      if (focusEl && l2.indexOf(focusEl) < 0) setFocus(l2[0] || null);
    }, 120);
  }
  function back() {
    if (GAME === 'hub') {
      // no hub, ○ fecha modal aberto; nunca sai do site
      var closers = candidates().filter(function (el) {
        return /fechar|voltar|✕|×/i.test((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || ''));
      });
      var modal = document.querySelector('.pop.on,.modal.on,[class*="overlay"].on');
      if (modal && closers.length) { setFocus(closers[0]); pressFocused(); }
      return;
    }
    history.back(); // pilha própria dos jogos: uma tela por vez, hub só do menu inicial
  }

  /* ---------- CORRE: analógico move, ✕ pula, Start/○ pausa ---------- */
  function correPlaying() {
    return !!(window.CPB && CPB.S && CPB.S.screen === 'playing');
  }
  function correFrame(L, edge) {
    if (!correPlaying()) { key('ArrowLeft', false); key('ArrowRight', false); return false; }
    var door = document.getElementById('btnDoorStart');
    var doorOn = door && door.getBoundingClientRect().width > 0 &&
        getComputedStyle(door).display !== 'none';
    if (doorOn && edge('a')) door.click();       // ✕ = COMEÇAR (porta)
    var left = L.ax < -0.35 || L.dpadL, right = L.ax > 0.35 || L.dpadR;
    var down = L.ay > 0.55 || L.dpadD;
    key('ArrowLeft', !!left); key('ArrowRight', !!right);
    if ((down && edge('dpadD')) || edge('x')) tapKey('ArrowDown'); // □/baixo = descer
    if (edge('y')) tapKey('KeyX'); // △ = jogar garrafa (chefões 26/12)
    if (edge('a')) tapKey('Space');              // ✕ = pular
    if (edge('start') || (edge('b') && !doorOn)) tapKey('KeyP'); // Start/○ = pausa
    return true;                                 // jogando: controle é do jogo, não do menu
  }

  /* ---------- SINUCA: analógico mira, ✕ força, △ efeito, □ centro ---------- */
  function spinOpen() {
    var p = document.getElementById('spinPop');
    return p && p.classList.contains('on');
  }
  function forcePointer(type, frac) {
    var bar = document.getElementById('forceBar');
    if (!bar) return;
    var r = bar.getBoundingClientRect();
    var travel = (window.SIN && SIN.mira && SIN.mira.forceBar() && SIN.mira.forceBar().travel) || 120;
    var startY = r.top + 30;
    bar.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true,
      pointerId: 9902, pointerType: 'touch',
      clientX: r.left + r.width / 2, clientY: startY + frac * travel, button: 0,
      buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1 }));
  }
  function pauseSinuca() {
    var pb = document.querySelector('#btnPause,.pauseBtn,[aria-label="Pausar"]');
    if (pb && pb.getBoundingClientRect().width > 0) pb.click(); else history.back();
  }
  function sinucaFrame(L, edge, dt, now) {
    var SIN = window.SIN;
    if (spinOpen()) {
      releaseForce(true); // efeito aberto cancela gesto de força em andamento
      // analógico escolhe o ponto de contato na bola grande
      var _sp = Math.round(L.ax * 20) + ':' + Math.round(L.ay * 20);
      if ((Math.abs(L.ax) > 0.15 || Math.abs(L.ay) > 0.15) && _sp !== sinucaFrame._spinPt) {
        sinucaFrame._spinPt = _sp;
        var ball = document.getElementById('spinBall');
        if (ball) {
          var r = ball.getBoundingClientRect();
          var x = r.left + r.width / 2 + L.ax * r.width * 0.42;
          var y = r.top + r.height / 2 + L.ay * r.height * 0.42;
          ball.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true,
            pointerId: 9903, pointerType: 'touch', clientX: x, clientY: y, button: 0, buttons: 1 }));
          ball.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true,
            pointerId: 9903, pointerType: 'touch', clientX: x, clientY: y, button: 0, buttons: 0 }));
        }
      }
      if (edge('x')) { var rs = document.getElementById('spinReset'); if (rs) rs.click(); } // □ = centro
      if (edge('y') || edge('b')) { // △ fecha / ○ cancela
        var cl = document.getElementById('spinClose'); if (cl) cl.click();
        sinucaFrame._aBlock = true; // ✕ já segurado não pode virar força ao fechar
      }
      return true;
    }
    var canShoot = SIN && SIN.mira && SIN.mira.canShootInput && SIN.mira.canShootInput();
    if (!canShoot) { releaseForce(true); return false; }
    // mira fina: analógico esquerdo gira o ângulo salvo (nunca pula)
    var rot = 0;
    if (Math.abs(L.ax) > 0.12) rot = L.ax * 1.1 * dt;               // rad/s proporcional
    if (L.dpadL) rot -= 0.35 * dt;
    if (L.dpadR) rot += 0.35 * dt;
    if (rot && SIN.setAim && SIN.G) SIN.setAim(SIN.G.aimTarget + rot);
    if (edge('y')) { // △ = efeito
      releaseForce(true);
      var bs = document.getElementById('btnSpin'); if (bs) bs.click();
      sinucaFrame._aBlock = !!L.a;
      return true;
    }
    if (edge('start') || edge('b')) { // Start/○ = pausa (cancelar)
      releaseForce(true); pauseSinuca(); return true;
    }
    // ✕ segurado = força carregando, soltar ✕ = taca (Kelvin 22/12);
    // RT analógico continua como alternativa proporcional
    if (sinucaFrame._aBlock && !L.a) sinucaFrame._aBlock = false;
    var aHeld = L.a && !sinucaFrame._aBlock;
    if (aHeld && !sinucaFrame._a0) sinucaFrame._a0 = now;
    if (!aHeld) sinucaFrame._a0 = 0;
    var frac = Math.max(L.rt, aHeld ? Math.min(1, (now - sinucaFrame._a0) / 1100) : 0);
    var holding = L.rt > 0.08 || aHeld;
    if (holding && !rtActive) { rtActive = true; forcePointer('pointerdown', 0); }
    if (rtActive && holding) { sinucaFrame._lastFrac = frac; forcePointer('pointermove', frac); }
    if (rtActive && !holding) { rtActive = false; forcePointer('pointerup', sinucaFrame._lastFrac || 0); }
    return true;
  }

  /* ---------- painel de debug + calibração ---------- */
  var panelOpen = false, dbgBtn = null, panelEl = null, dbgText = null,
      calPromptEl = null, calBtn = null, resetBtn = null, cancelBtn = null;
  var CAL_STEPS = [
    { k: 'a', label: 'Aperta o ✕ (tacada/pulo)' },
    { k: 'y', label: 'Aperta o △ (efeito)' },
    { k: 'b', label: 'Aperta o ○ (voltar)' },
    { k: 'start', label: 'Aperta o Start/Options' },
    { k: 'stick', label: 'Mexe o analógico esquerdo' }
  ];
  var calState = null; // {step, data, waitingRelease, prevPressed, padId}

  function ensureUI() {
    if (dbgBtn || !document.body) return;
    dbgBtn = document.createElement('button');
    dbgBtn.id = 'rgpDbgBtn';
    dbgBtn.className = 'rgp-' + GAME;
    dbgBtn.type = 'button';
    dbgBtn.textContent = '🎮';
    dbgBtn.setAttribute('aria-label', 'Controle: diagnóstico e calibração');
    panelEl = document.createElement('div');
    panelEl.id = 'rgpPanel';
    panelEl.className = 'rgp-' + GAME;
    panelEl.innerHTML =
      '<div class="rgp-head"><span class="rgp-title">🎮 Controle</span>' +
      '<button id="rgpCloseBtn" type="button" aria-label="Fechar">✕</button></div>' +
      '<div id="rgpCalPrompt"></div>' +
      '<pre id="rgpDbgText"></pre>' +
      '<div class="rgp-row">' +
      '<button id="rgpCalBtn" type="button">Calibrar</button>' +
      '<button id="rgpResetBtn" type="button">Resetar calibração</button>' +
      '<button id="rgpCancelBtn" type="button">Cancelar</button>' +
      '</div>';
    /* Kelvin 26/12: botão 🎮 removido do Corre (pausa na parte Bluetooth);
       o controle segue funcionando silencioso, sem UI de debug/calibração */
    if (GAME !== 'corre') document.body.appendChild(dbgBtn);
    document.body.appendChild(panelEl);
    dbgText = panelEl.querySelector('#rgpDbgText');
    calPromptEl = panelEl.querySelector('#rgpCalPrompt');
    calBtn = panelEl.querySelector('#rgpCalBtn');
    resetBtn = panelEl.querySelector('#rgpResetBtn');
    cancelBtn = panelEl.querySelector('#rgpCancelBtn');
    dbgBtn.addEventListener('click', function () { panelOpen ? closePanel() : openPanel(); });
    panelEl.querySelector('#rgpCloseBtn').addEventListener('click', closePanel);
    calBtn.addEventListener('click', startCal);
    cancelBtn.addEventListener('click', function () { endCal(false); });
    resetBtn.addEventListener('click', function () {
      if (lastPad) { saveCal(lastPad.id, null); toast('🎮 Calibração resetada'); }
      else toast('🎮 Nenhum controle conectado');
    });
  }
  function openPanel() {
    ensureUI();
    panelOpen = true;
    releaseAll(); // painel aberto = jogo não recebe o controle (debug limpo)
    if (panelEl) panelEl.classList.add('on');
  }
  function closePanel() {
    panelOpen = false;
    if (calState) endCal(false);
    if (panelEl) panelEl.classList.remove('on');
  }
  function fmt(v) { return (v >= 0 ? '+' : '') + v.toFixed(2); }
  function updateOverlay(gp, norm) {
    if (!panelOpen || !dbgText) return;
    if (!gp || !norm) {
      dbgText.textContent = 'Nenhum controle conectado.\n' +
        'Conecta o controle e aperta um botão dele.';
      return;
    }
    var L = norm.L;
    var axes = [];
    for (var i = 0; i < gp.axes.length; i++) axes.push(i + ':' + fmt(gp.axes[i] || 0));
    dbgText.textContent =
      'id: ' + gp.id + '\n' +
      'mapping: ' + (gp.mapping ? '"' + gp.mapping + '"' : '"" (vazio)') +
      ' · índice: ' + gp.index + '\n' +
      'botões: ' + gp.buttons.length + ' · eixos: ' + gp.axes.length +
      ' · layout: ' + norm.layout + (norm.cal ? ' + calibração' : '') + '\n' +
      'pressionados: ' + (norm.pressed.length ? '[' + norm.pressed.join(', ') + ']' : '—') + '\n' +
      'eixos: ' + axes.join(' ') + '\n' +
      '✕ ' + (L.a ? 1 : 0) + '  ○ ' + (L.b ? 1 : 0) + '  □ ' + (L.x ? 1 : 0) +
      '  △ ' + (L.y ? 1 : 0) + '  Start ' + (L.start ? 1 : 0) +
      '  Select ' + (L.select ? 1 : 0) + '\n' +
      'direcional: ↑' + (L.dpadU ? 1 : 0) + ' ↓' + (L.dpadD ? 1 : 0) +
      ' ←' + (L.dpadL ? 1 : 0) + ' →' + (L.dpadR ? 1 : 0) +
      '  L1 ' + (L.lb ? 1 : 0) + ' R1 ' + (L.rb ? 1 : 0) + '\n' +
      'analógico: x ' + fmt(L.ax) + ' y ' + fmt(L.ay) +
      (norm.stickPair ? ' (par ' + norm.stickPair[0] + ',' + norm.stickPair[1] + ')' : '') + '\n' +
      'analógico dir.: x ' + fmt(L.ax2) + ' y ' + fmt(L.ay2) +
      '  LT ' + L.lt.toFixed(2) + ' RT ' + L.rt.toFixed(2);
  }

  function showCalPrompt() {
    if (!calPromptEl) return;
    if (calState) {
      calPromptEl.textContent = 'Calibrando (' + (calState.step + 1) + '/' +
        CAL_STEPS.length + '): ' + CAL_STEPS[calState.step].label;
      calPromptEl.classList.add('on');
      cancelBtn.classList.add('on');
    } else {
      calPromptEl.classList.remove('on');
      cancelBtn.classList.remove('on');
    }
  }
  function startCal() {
    if (!lastPad) { toast('🎮 Conecta o controle primeiro'); return; }
    releaseAll();
    var pressed = [];
    for (var i = 0; i < lastPad.buttons.length; i++) if (rawBtn(lastPad, i)) pressed.push(i);
    calState = { step: 0, data: {}, waitingRelease: pressed.length > 0,
                 prevPressed: pressed, padId: lastPad.id };
    showCalPrompt();
  }
  function endCal(saved) {
    calState = null;
    showCalPrompt();
    if (saved) toast('🎮 Calibração salva');
  }
  function calFrame(gp, st) {
    if (!calState || gp.id !== calState.padId) return;
    var pressed = [];
    for (var i = 0; i < gp.buttons.length; i++) if (rawBtn(gp, i)) pressed.push(i);
    var step = CAL_STEPS[calState.step];
    if (calState.waitingRelease) {
      if (!pressed.length) calState.waitingRelease = false;
      calState.prevPressed = pressed;
      return;
    }
    if (step.k === 'stick') {
      var best = null;
      STICK_PAIRS.forEach(function (p) {
        if (p[0] >= gp.axes.length || p[1] >= gp.axes.length) return;
        if (!stickEligible(st, p)) return;
        var d = pairDeflection(gp, st, p);
        if (!best || d.mag > best.d.mag) best = { pair: p, d: d };
      });
      if (best && best.d.mag > 0.5) {
        calState.data.stick = best.pair.slice();
        saveCal(calState.padId, calState.data);
        endCal(true);
        return;
      }
      calState.prevPressed = pressed;
      return;
    }
    var used = Object.keys(calState.data).map(function (k) { return calState.data[k]; });
    for (var j = 0; j < pressed.length; j++) {
      var idx = pressed[j];
      if (calState.prevPressed.indexOf(idx) >= 0) continue; // já estava apertado
      if (used.indexOf(idx) >= 0) continue;                 // já usado noutro passo
      calState.data[step.k] = idx;
      calState.step++;
      calState.waitingRelease = true;
      showCalPrompt();
      break;
    }
    calState.prevPressed = pressed;
  }

  /* ---------- loop: todos os controles, ativo = atividade mais recente ---------- */
  function pollPads(now) {
    var gps = navigator.getGamepads ? navigator.getGamepads() : [];
    var list = [];
    for (var i = 0; i < gps.length; i++) {
      var gp = gps[i];
      if (!gp || !gp.connected) continue;
      var key2 = gp.index + '|' + gp.id;
      var st = padStates[key2];
      if (!st) {
        st = padStates[key2] = {
          baseline: Array.prototype.slice.call(gp.axes || []),
          prevPressed: [], axisActive: false, lastActivity: now
        };
      }
      // atividade: borda de botão ou analógico saindo do repouso
      var pressedNow = [], activity = false;
      for (var b = 0; b < gp.buttons.length; b++) {
        pressedNow[b] = rawBtn(gp, b);
        if (pressedNow[b] && !st.prevPressed[b]) activity = true;
      }
      var axisActive = false;
      for (var a = 0; a < gp.axes.length; a++) {
        if (Math.abs((gp.axes[a] || 0) - (st.baseline[a] || 0)) > 0.3) { axisActive = true; break; }
      }
      if (axisActive && !st.axisActive) activity = true;
      st.axisActive = axisActive;
      st.prevPressed = pressedNow;
      if (activity) st.lastActivity = now;
      list.push({ gp: gp, st: st, key: key2 });
    }
    return list;
  }

  var lastT = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
    ensureUI();
    var pads = pollPads(now);
    if (!pads.length) {
      if (connected) { connected = false; releaseAll(); }
      activeKey = null; lastPad = null; lastLogical = null; prevL = {};
      updateOverlay(null, null);
      return;
    }
    pads.sort(function (p, q) { return q.st.lastActivity - p.st.lastActivity; });
    var active = pads[0];
    var gp = active.gp;
    if (!connected) {
      connected = true;
      toast('🎮 Controle conectado: ' + shortId(gp.id));
    } else if (active.key !== activeKey && activeKey !== null &&
               now - lastSwitchToast > 5000) {
      lastSwitchToast = now;
      toast('🎮 Controle: ' + shortId(gp.id));
    }
    if (active.key !== activeKey) { activeKey = active.key; prevL = {}; }
    var norm = normalize(gp, active.st);
    var L = norm.L;
    lastPad = gp; lastLogical = L; lastLayout = norm.layout;
    lastStickPair = norm.stickPair; lastCal = norm.cal;

    if (calState) {           // calibrando: jogo não recebe nada
      calFrame(gp, active.st);
      updateOverlay(gp, norm);
      prevL = L;
      return;
    }
    updateOverlay(gp, norm);
    if (panelOpen) { prevL = L; return; } // debug aberto: idem

    var edge = function (k) { return !!L[k] && !prevL[k]; };
    // layout genérico tem índices sobrepostos (✕/○ podem disparar juntos
    // pelo mesmo botão bruto): ✕ ganha, ○ não volta no mesmo frame
    var aEdge = edge('a'), bEdge = edge('b') && !aEdge;
    var edge2 = function (k) {
      if (k === 'a') return aEdge;
      if (k === 'b') return bEdge;
      return edge(k);
    };

    var consumed = false;
    if (GAME === 'corre') consumed = correFrame(L, edge2);
    else if (GAME === 'sinuca') consumed = sinucaFrame(L, edge2, dt, now);

    if (!consumed) {
      // navegação: direcional ou analógico (com repetição)
      var dir = L.dpadL || L.ax < -0.5 ? 'left' : L.dpadR || L.ax > 0.5 ? 'right'
              : L.dpadU || L.ay < -0.5 ? 'up' : L.dpadD || L.ay > 0.5 ? 'down' : null;
      if (dir) {
        if (dir !== axisDir) { axisDir = dir; axisSince = now; axisLast = now; nav(dir); }
        else if (now - axisSince > 380 && now - axisLast > 130) { axisLast = now; nav(dir); }
      } else axisDir = null;
      if (aEdge) pressFocused();                // ✕ = selecionar
      if (bEdge) back();                        // ○ = voltar uma tela
      if (edge('start') && GAME !== 'hub') tapKey('KeyP');
    }
    prevL = L;
  }
  window.addEventListener('gamepadconnected', function (e) {
    toast('🎮 Controle conectado: ' + shortId(e.gamepad && e.gamepad.id));
  });
  window.addEventListener('gamepaddisconnected', function () {
    var gps = navigator.getGamepads ? navigator.getGamepads() : [];
    var any = false;
    for (var i = 0; i < gps.length; i++) if (gps[i] && gps[i].connected) any = true;
    if (!any) { connected = false; releaseAll(); toast('🎮 Controle desconectado'); }
  });
  if (document.body) ensureUI();
  else document.addEventListener('DOMContentLoaded', ensureUI);
  requestAnimationFrame(frame);
  window.ResenhaGamepad = {
    version: 2,
    game: GAME,
    get connected() { return connected; },
    debug: function () {
      return {
        version: 2, game: GAME, connected: connected,
        layout: lastLayout, calibrated: lastCal,
        calibrating: !!calState, panelOpen: panelOpen,
        stickPair: lastStickPair ? lastStickPair.slice() : null,
        logical: lastLogical ? Object.assign({}, lastLogical) : null,
        pad: lastPad ? {
          id: lastPad.id, mapping: lastPad.mapping, index: lastPad.index,
          buttons: lastPad.buttons.length,
          pressed: lastPad.buttons.reduce(function (acc, b, i) {
            if (b && b.pressed) acc.push(i); return acc;
          }, []),
          axes: Array.prototype.slice.call(lastPad.axes || [])
        } : null
      };
    }
  };
})();
