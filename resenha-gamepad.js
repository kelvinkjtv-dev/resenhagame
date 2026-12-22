/* Resenha Games — controle Bluetooth (Gamepad API) — Kelvin 22/12/2026
   Escopo dele: HUB (navegar até os jogos) + CORRE + SINUCA.
   Mapeamento padrão (Xbox/PS/genérico), deadzone, botões por borda.
   Toque continua igual e pode misturar. Nenhuma física/gameplay muda:
   o controle só gera os mesmos inputs que dedo/teclado já geram. */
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
  var GAME = /corre-pro-bar/.test(path) ? 'corre'
           : /sinuca-do-boteco/.test(path) ? 'sinuca' : 'hub';

  /* ---------- toast + foco visível ---------- */
  var style = document.createElement('style');
  style.textContent =
    '#rgpToast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%) translateY(80px);' +
    'background:rgba(10,23,54,.94);color:#ffe9c4;border:2px solid #ffb340;border-radius:999px;' +
    'padding:10px 18px;font:700 15px system-ui,sans-serif;z-index:99999;pointer-events:none;' +
    'transition:transform .25s;white-space:nowrap}' +
    '#rgpToast.on{transform:translateX(-50%) translateY(0)}' +
    '.rgp-focus{outline:3px solid #ffb340!important;outline-offset:2px;' +
    'box-shadow:0 0 0 5px rgba(255,179,64,.35),0 0 22px rgba(255,179,64,.8)!important}';
  (document.head || document.documentElement).appendChild(style);
  var toastEl = null, toastTimer = 0;
  function toast(msg) {
    if (!toastEl) { toastEl = document.createElement('div'); toastEl.id = 'rgpToast'; document.body.appendChild(toastEl); }
    toastEl.textContent = msg; toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('on'); }, 2600);
  }

  /* ---------- estado ---------- */
  var prev = {};          // botões no frame anterior
  var axisDir = null, axisSince = 0, axisLast = 0;  // repetição de navegação
  var heldKeys = {};      // teclas sintéticas seguradas (Corre)
  var rtActive = false;   // gesto de força da Sinuca em andamento
  var connected = false;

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
  function releaseAll() {
    Object.keys(heldKeys).forEach(function (c) { if (heldKeys[c]) key(c, false); });
    if (rtActive) { rtActive = false; forcePointer('pointercancel', 0); }
  }

  /* ---------- navegação DOM (hub + menus) ---------- */
  var focusEl = null;
  function candidates() {
    var els = document.querySelectorAll(
      'button:not([disabled]),a[href],[role="button"],input:not([type="hidden"]),select,.handCard,.tile');
    var out = [];
    els.forEach(function (el) {
      if (el.id === 'rgpToast') return;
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
      // no hub, B fecha modal aberto; nunca sai do site
      var closers = candidates().filter(function (el) {
        return /fechar|voltar|✕|×/i.test((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || ''));
      });
      var modal = document.querySelector('.pop.on,.modal.on,[class*="overlay"].on');
      if (modal && closers.length) { setFocus(closers[0]); pressFocused(); }
      return;
    }
    history.back(); // pilha própria dos jogos: uma tela por vez, hub só do menu inicial
  }

  /* ---------- CORRE: analógico/direcional move, A pula, Start pausa ---------- */
  function correPlaying() {
    return !!(window.CPB && CPB.S && CPB.S.screen === 'playing');
  }
  function correFrame(gp, edge, ax, ay, now) {
    if (!correPlaying()) { key('ArrowLeft', false); key('ArrowRight', false); return false; }
    var door = document.getElementById('btnDoorStart');
    if (door && door.getBoundingClientRect().width > 0 &&
        getComputedStyle(door).display !== 'none' && (edge(0) || edge(1))) door.click(); // A/B = COMEÇAR
    var left = ax < -0.35 || btn(gp, 14), right = ax > 0.35 || btn(gp, 15);
    var down = ay > 0.55 || btn(gp, 13);
    key('ArrowLeft', !!left); key('ArrowRight', !!right);
    if ((down && edge(13)) || edge(0)) tapKey('ArrowDown'); // A/baixo = descer
    if (edge(1)) tapKey('Space');              // B = pular (troca A/B do Kelvin)
    if (edge(9)) tapKey('KeyP');               // Start = pausa
    return true;                               // jogando: controle é do jogo, não do menu
  }

  /* ---------- SINUCA: analógico mira, RT força, Y efeito ---------- */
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
  function sinucaFrame(gp, edge, ax, ay, dt, now) {
    var SIN = window.SIN;
    if (spinOpen()) {
      // analógico escolhe o ponto de contato na bola grande
      var _sp = Math.round(ax * 20) + ':' + Math.round(ay * 20);
      if ((Math.abs(ax) > 0.15 || Math.abs(ay) > 0.15) && _sp !== sinucaFrame._spinPt) {
        sinucaFrame._spinPt = _sp;
        var ball = document.getElementById('spinBall');
        if (ball) {
          var r = ball.getBoundingClientRect();
          var x = r.left + r.width / 2 + ax * r.width * 0.42;
          var y = r.top + r.height / 2 + ay * r.height * 0.42;
          ball.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true,
            pointerId: 9903, pointerType: 'touch', clientX: x, clientY: y, button: 0, buttons: 1 }));
          ball.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true,
            pointerId: 9903, pointerType: 'touch', clientX: x, clientY: y, button: 0, buttons: 0 }));
        }
      }
      if (edge(2)) { var rs = document.getElementById('spinReset'); if (rs) rs.click(); } // X = centro
      if (edge(0) || edge(1) || edge(3)) { var cl = document.getElementById('spinClose'); if (cl) cl.click();
        sinucaFrame._bBlock = true; } // o B que fecha nao pode ja carregar forca
      return true;
    }
    var canShoot = SIN && SIN.mira && SIN.mira.canShootInput && SIN.mira.canShootInput();
    if (!canShoot) { if (rtActive) { rtActive = false; forcePointer('pointercancel', 0); } return false; }
    // mira fina: analógico esquerdo gira o ângulo salvo (nunca pula)
    var rot = 0;
    if (Math.abs(ax) > 0.12) rot = ax * 1.1 * dt;                    // rad/s proporcional
    if (btn(gp, 14)) rot -= 0.35 * dt;
    if (btn(gp, 15)) rot += 0.35 * dt;
    if (rot && SIN.setAim && SIN.G) SIN.setAim(SIN.G.aimTarget + rot);
    if (edge(3)) { var bs = document.getElementById('btnSpin'); if (bs) bs.click(); return true; } // Y = efeito
    if (edge(9)) { var pb = document.querySelector('#btnPause,.pauseBtn,[aria-label="Pausar"]');
      if (pb && pb.getBoundingClientRect().width > 0) pb.click(); else history.back(); return true; }
    // B segurado = força carregando, soltar B = taca (Kelvin 12:50);
    // RT analógico continua como alternativa proporcional
    var rt = gp.buttons[7] ? gp.buttons[7].value : 0;
    if (sinucaFrame._bBlock && !btn(gp, 1)) sinucaFrame._bBlock = false;
    var bHeld = btn(gp, 1) && !sinucaFrame._bBlock;
    if (bHeld && !sinucaFrame._b0) sinucaFrame._b0 = now;
    if (!bHeld) sinucaFrame._b0 = 0;
    var frac = Math.max(rt, bHeld ? Math.min(1, (now - sinucaFrame._b0) / 1100) : 0);
    var holding = rt > 0.08 || bHeld;
    if (holding && !rtActive) { rtActive = true; forcePointer('pointerdown', 0); }
    if (rtActive && holding) { sinucaFrame._lastFrac = frac; forcePointer('pointermove', frac); }
    if (rtActive && !holding) { rtActive = false; forcePointer('pointerup', sinucaFrame._lastFrac || 0); }
    return true;
  }

  /* ---------- loop ---------- */
  function btn(gp, i) { return !!(gp.buttons[i] && gp.buttons[i].pressed); }
  var lastT = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
    var gps = navigator.getGamepads ? navigator.getGamepads() : [];
    var gp = null;
    for (var i = 0; i < gps.length; i++) if (gps[i] && gps[i].connected) { gp = gps[i]; break; }
    if (!gp) { if (connected) { connected = false; releaseAll(); } return; }
    if (!connected) { connected = true; toast('🎮 Controle conectado'); }
    var edge = function (i) { return btn(gp, i) && !prev[i]; };
    var ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
    if (Math.abs(ax) < 0.18) ax = 0;
    if (Math.abs(ay) < 0.18) ay = 0;

    var consumed = false;
    if (GAME === 'corre') consumed = correFrame(gp, edge, ax, ay, now);
    else if (GAME === 'sinuca') consumed = sinucaFrame(gp, edge, ax, ay, dt, now);

    if (!consumed) {
      // navegação: direcional ou analógico (com repetição)
      var dir = btn(gp, 14) || ax < -0.5 ? 'left' : btn(gp, 15) || ax > 0.5 ? 'right'
              : btn(gp, 12) || ay < -0.5 ? 'up' : btn(gp, 13) || ay > 0.5 ? 'down' : null;
      if (dir) {
        if (dir !== axisDir) { axisDir = dir; axisSince = now; axisLast = now; nav(dir); }
        else if (now - axisSince > 380 && now - axisLast > 130) { axisLast = now; nav(dir); }
      } else axisDir = null;
      if (edge(0)) pressFocused();              // A = selecionar
      if (edge(1)) back();                      // B = voltar uma tela
      if (edge(9) && GAME !== 'hub') tapKey('KeyP');
    } else if (edge(1) && GAME === 'corre') {
      /* B jogando já é pulo (correFrame); voltar é no menu/pausa */
    }
    for (var b = 0; b < gp.buttons.length; b++) prev[b] = btn(gp, b);
  }
  window.addEventListener('gamepadconnected', function () { toast('🎮 Controle conectado'); });
  window.addEventListener('gamepaddisconnected', function () {
    connected = false; releaseAll(); toast('🎮 Controle desconectado');
  });
  requestAnimationFrame(frame);
  window.ResenhaGamepad = { version: 1, game: GAME,
    get connected() { return connected; } };
})();
