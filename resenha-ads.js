/* ============================================================
   RESENHA GAMES — Anúncios + Fichas (Fase 1 da monetização)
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
   ============================================================ */
(function () {
  'use strict';

  var CONFIG = {
    pubId: 'ca-pub-4462851348640156', // ID de editor do Kelvin (AdSense)
    testMode: true                    // vira false só após aprovação do site + H5 Games Ads
  };

  var sessionStart = Date.now();
  var adReady = false;
  var scriptFailed = false;

  /* ---------- carregamento do SDK H5 Games Ads ---------- */
  window.adsbygoogle = window.adsbygoogle || [];
  function adBreak(o) { window.adsbygoogle.push(o); }
  function adConfig(o) { window.adsbygoogle.push(o); }

  (function loadSdk() {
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
  })();

  /* ---------- utilidades de armazenamento ---------- */
  function lsGet(key, fallback) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
    catch (e) { return fallback; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  /* ---------- estatísticas locais (só neste aparelho) ---------- */
  function bumpStat(fn) {
    var st = lsGet('resenha_ads_stats', { rewarded: {}, interstitials: 0 });
    fn(st);
    lsSet('resenha_ads_stats', st);
  }

  /* ============================================================
     FICHAS — moeda do jogo (ganha jogando/anúncio, nunca compra
     nesta fase). Saldo compartilhado entre hub e jogos.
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
    var t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = 'position:fixed;left:50%;bottom:84px;transform:translateX(-50%);' +
      'background:#141021;color:#fff;border:2px solid #ffc93c;border-radius:14px;' +
      'padding:10px 16px;font:700 15px system-ui,sans-serif;z-index:99999;max-width:88vw;' +
      'text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.5)';
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 3400);
  }

  /* ---------- anúncio falso SÓ em testMode (sem SDK) ---------- */
  function fakeTestAd(onReward, onFail) {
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
     ANÚNCIO PREMIADO — recompensa SÓ quando o anúncio termina
     (adViewed). Fechou antes ou falhou = sem recompensa.
     ============================================================ */
  function rewarded(placement, onReward, onFail) {
    onReward = onReward || function () {};
    onFail = onFail || function () {};
    var settled = false;
    function reward() {
      if (settled) return; settled = true;
      bumpStat(function (st) {
        st.rewarded[placement] = st.rewarded[placement] || { req: 0, done: 0 };
        st.rewarded[placement].done++;
      });
      onReward();
    }
    function fail(reason) {
      if (settled) return; settled = true;
      onFail(reason || 'indisponivel');
    }
    bumpStat(function (st) {
      st.rewarded[placement] = st.rewarded[placement] || { req: 0, done: 0 };
      st.rewarded[placement].req++;
    });

    if (scriptFailed || (!adReady && CONFIG.testMode && CONFIG.pubId.indexOf('XXXX') >= 0)) {
      if (CONFIG.testMode) { fakeTestAd(reward, fail); return; }
      fail('indisponivel'); return;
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
  }

  /* ============================================================
     INTERSTICIAL — tetos rígidos:
     - nada nos primeiros 60s da sessão
     - no máximo 1 a cada 2 fases concluídas (por jogo)
     - mínimo de 90s entre um e outro
     - os jogos NUNCA chamam isso dentro de partida online
     ============================================================ */
  function caps() {
    return lsGet('resenha_ads_caps', { lastShown: 0, levels: {} });
  }
  function levelCompleted(game) {
    var c = caps();
    c.levels[game] = (c.levels[game] || 0) + 1;
    lsSet('resenha_ads_caps', c);
  }
  function interstitial(game, placement) {
    var now = Date.now();
    var c = caps();
    if (now - sessionStart < 60000) return false;
    if (now - (c.lastShown || 0) < 90000) return false;
    if ((c.levels[game] || 0) < 2) return false;
    c.levels[game] = 0;
    c.lastShown = now;
    lsSet('resenha_ads_caps', c);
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
     OFERTA PADRÃO — modal "anúncio ou fichas" usado pelos jogos.
     offerReward({placement, fichasCost, title, rewardLabel, onReward})
     ============================================================ */
  function offerReward(opts) {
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
      b.textContent = label;
      b.style.cssText = 'display:block;width:100%;margin:8px 0;padding:13px;border:none;border-radius:14px;' +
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

    var bAd = btn('🎬 Assistir anúncio', '#ffc93c', '#1b1233');
    bAd.onclick = function () {
      ov.remove();
      rewarded(opts.placement, function () { opts.onReward('anuncio'); }, function () {
        toast('Anúncio indisponível agora 😕 Usa tuas fichas ou tenta de novo já já.');
        if (opts.onFail) opts.onFail();
      });
    };
    card.appendChild(bAd);

    if (cost > 0) {
      var bF = btn('🪙 Usar ' + cost + ' fichas (saldo: ' + bal + ')', bal >= cost ? '#37c978' : '#5a5470', '#fff');
      bF.disabled = bal < cost;
      if (bal < cost) bF.style.opacity = '.55';
      bF.onclick = function () {
        if (Fichas.spend(cost, opts.placement)) { ov.remove(); opts.onReward('fichas'); }
      };
      card.appendChild(bF);
    }

    var bNo = btn('Agora não', 'transparent', '#cfc8ee');
    bNo.style.border = '2px solid #5a5470';
    bNo.onclick = function () { ov.remove(); if (opts.onFail) opts.onFail(); };
    card.appendChild(bNo);

    ov.appendChild(card);
    document.body.appendChild(ov);
    return ov;
  }

  /* botão "ganhar fichas" com limite diário (hub + menus online) */
  function fichasButton(container, opts) {
    var key = opts.key;              // ex.: 'hub-fichas'
    var amount = opts.amount || 15;
    var cap = opts.cap || 5;
    var b = document.createElement('button');
    b.style.cssText = 'padding:11px 16px;min-height:44px;border:none;border-radius:14px;cursor:pointer;' +
      'font:800 15px system-ui,sans-serif;background:#ffc93c;color:#1b1233';
    function render() {
      var used = Fichas.dailyCount(key);
      b.textContent = used >= cap
        ? '🎬 Fichas de hoje acabaram (volta amanhã)'
        : '🎬 +' + amount + ' fichas (' + (cap - used) + ' hoje)';
      b.disabled = used >= cap;
      b.style.opacity = used >= cap ? '.55' : '1';
    }
    b.onclick = function () {
      if (Fichas.dailyCount(key) >= cap) return;
      rewarded(key, function () {
        Fichas.bumpDaily(key);
        Fichas.add(amount, key);
        toast('🪙 +' + amount + ' fichas! Saldo: ' + Fichas.get());
        render();
      }, function () {
        toast('Anúncio indisponível agora 😕 Tenta de novo já já.');
      });
    };
    render();
    container.appendChild(b);
    return b;
  }

  window.Fichas = Fichas;
  window.ResenhaAds = {
    config: CONFIG,
    rewarded: rewarded,
    interstitial: interstitial,
    levelCompleted: levelCompleted,
    offerReward: offerReward,
    fichasButton: fichasButton,
    toast: toast,
    isTestMode: function () { return CONFIG.testMode; }
  };
})();
