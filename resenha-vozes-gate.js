/* ============================================================
   RESENHA VOZES GATE — personalização de vozes por nível
   Modelo aprovado pelo Kelvin (2026-12-20):
   - GRÁTIS: 2 slots (Corre: Patroa "passa" + Zé "zePorta")
   - PRO (Carteirinha ativa): todos os slots + exportar/importar
   - COMPRADOR DE PACOTE: slots do pacote comprado
   - Quem já gravou uma voz continua ouvindo ela (grandfather):
     o gate trava EDITAR, nunca tocar.
   Lê resenha_entitlements (Loja do Boteco). Sem o módulo da
   loja, lê o localStorage direto. Áudio padrão nunca muda.
   ============================================================ */
(function () {
  'use strict';
  var ENT_KEY = 'resenha_entitlements';

  /* slots grátis: "jogo:slot" */
  var FREE_SLOTS = { 'corre:passa': 1, 'corre:zePorta': 1 };

  /* slot -> pacote (chaves do Corre; espelha o catálogo da Loja) */
  var PACK_SLOTS = {
    'corre:passa': 'patroa-completa', 'corre:passa2': 'patroa-completa',
    'corre:passa3': 'patroa-completa', 'corre:passa4': 'patroa-completa', 'corre:peguei': 'patroa-completa',
    'corre:tonto': 'patroa-completa', 'corre:bike': 'patroa-completa',
    'corre:sinal': 'patroa-completa', 'corre:feira': 'patroa-completa',
    'corre:sitio': 'patroa-completa', 'corre:rodoviaria': 'patroa-completa',
    'corre:carnaval': 'patroa-completa',
    'corre:zePorta': 'vozes-boteco', 'corre:zeVenceu': 'vozes-boteco',
    'corre:garcomGelada': 'vozes-boteco', 'corre:garcomCaipirinha': 'vozes-boteco',
    'corre:feirante': 'vozes-boteco', 'corre:carrinho1': 'vozes-boteco',
    'corre:carrinho2': 'vozes-boteco', 'corre:sorvete1': 'vozes-boteco',
    'corre:sorvete2': 'vozes-boteco', 'corre:sorvete3': 'vozes-boteco',
    'corre:cobrador1': 'vozes-boteco', 'corre:cobrador2': 'vozes-boteco',
    'corre:puxador1': 'vozes-boteco', 'corre:puxador2': 'vozes-boteco',
    'corre:animal-bode-balido': 'animais-resenha', 'corre:animal-gato-miado': 'animais-resenha',
    'corre:animal-caramelo-latido': 'animais-resenha', 'corre:animal-pombo-arrulho': 'animais-resenha',
    'corre:animal-caranguejo-garra': 'animais-resenha', 'corre:animal-galinha-cacarejo': 'animais-resenha',
    'corre:animal-galinha-assustada': 'animais-resenha', 'corre:animal-burro-zurro': 'animais-resenha'
  };
  var PACK_NOMES = {
    'patroa-completa': 'Patroa Completa — R$ 4,90',
    'vozes-boteco': 'Vozes do Boteco — R$ 9,90',
    'animais-resenha': 'Animais da Resenha — R$ 4,90'
  };

  function loadEnt() {
    try {
      var d = JSON.parse(localStorage.getItem(ENT_KEY) || 'null');
      if (d && typeof d === 'object' && d.packs) return d;
    } catch (e) {}
    return { version: 1, uid: null, packs: {} };
  }
  function entryActive(e) {
    if (!e) return false;
    if (e.expiresAt && Date.now() > e.expiresAt) return false;
    return true;
  }
  function isPro() {
    if (window.ResenhaLoja && ResenhaLoja.carteirinhaState) {
      try { return !!ResenhaLoja.carteirinhaState().active; } catch (e) {}
    }
    return entryActive(loadEnt().packs['carteirinha']);
  }
  function hasPack(id) {
    if (window.ResenhaLoja && ResenhaLoja.has) {
      try { return !!ResenhaLoja.has(id); } catch (e) {}
    }
    return entryActive(loadEnt().packs[id]);
  }
  function packFor(game, slot) {
    var pid = PACK_SLOTS[game + ':' + slot];
    if (pid) return pid;
    if (window.ResenhaLoja && ResenhaLoja.voicePackForSlot) {
      try { return ResenhaLoja.voicePackForSlot(slot) || null; } catch (e) {}
    }
    return null;
  }
  function canEdit(game, slot) {
    if (FREE_SLOTS[game + ':' + slot]) return true;
    if (isPro()) return true;
    var pid = packFor(game, slot);
    if (pid && hasPack(pid)) return true;
    return false;
  }
  function tier(game, slot) {
    if (FREE_SLOTS[game + ':' + slot]) return 'gratis';
    if (isPro()) return 'pro';
    var pid = packFor(game, slot);
    if (pid && hasPack(pid)) return 'pacote';
    return 'bloqueado';
  }
  function canExportImport() { return isPro(); }

  /* ---------- upsell ---------- */
  function hubBase() {
    /* jogos vivem em /<jogo>/ ; hub na raiz */
    return location.pathname.indexOf('/index.html') >= 0 || /\/[^\/]+\/$/.test(location.pathname) ? '../' : './';
  }
  function lojaUrl(packId) {
    var q = '?loja=' + encodeURIComponent(packId || 'carteirinha');
    /* build standalone de teste: hub é outro arquivo (RESENHA_TEST_LINKS) */
    try {
      var tl = window.RESENHA_TEST_LINKS;
      if (tl && tl.hub) return tl.hub + q + '#loja';
      if (window.RESENHA_TEST_MODE && document.referrer && /hub-/.test(document.referrer)) {
        return document.referrer.split('?')[0] + q + '#loja';
      }
    } catch (e) {}
    return hubBase() + q + '#loja';
  }
  function ensureStyle() {
    if (document.getElementById('rvg-style')) return;
    var st = document.createElement('style');
    st.id = 'rvg-style';
    st.textContent =
      '.rvg-back{position:fixed;inset:0;background:rgba(4,8,20,.72);z-index:99990;display:flex;align-items:flex-end;justify-content:center}' +
      '.rvg-sheet{background:#14224a;color:#fff;border:2px solid rgba(255,217,59,.55);border-radius:20px 20px 0 0;padding:20px 18px 26px;max-width:520px;width:100%;box-sizing:border-box;font-family:inherit;text-align:center}' +
      '.rvg-sheet h3{margin:0 0 8px;font-size:20px}.rvg-sheet p{margin:6px 0;font-size:15px;line-height:1.45;color:#dbe4ff}' +
      '.rvg-btn{display:block;width:100%;min-height:52px;margin:10px 0 0;border:0;border-radius:14px;font-size:16px;font-weight:800;cursor:pointer;background:linear-gradient(180deg,#ffd93b,#f5a623);color:#3a2400}' +
      '.rvg-btn.ghost{background:transparent;color:#ffe082;border:1.5px solid rgba(255,217,59,.6)}' +
      '.rvg-close{margin-top:12px;background:none;border:0;color:#aebbe8;font-size:15px;cursor:pointer;min-height:44px}' +
      '.rvg-badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:800;vertical-align:middle}' +
      '.rvg-badge.gratis{background:#2f9e44;color:#fff}.rvg-badge.pro{background:linear-gradient(180deg,#ffd93b,#f5a623);color:#3a2400}' +
      '.rvg-badge.pacote{background:#1971c2;color:#fff}.rvg-badge.bloqueado{background:#495057;color:#e9ecef}' +
      '.rvg-testbar{position:fixed;left:8px;bottom:8px;z-index:99995;background:#0b1533;color:#fff;border:1.5px dashed #ffd93b;border-radius:12px;padding:8px;font-size:12px;max-width:230px}' +
      '.rvg-testbar b{display:block;margin-bottom:6px}.rvg-testbar button{margin:2px;min-height:36px;border-radius:8px;border:1px solid #ffd93b;background:#1c2c5e;color:#ffe082;font-weight:700;cursor:pointer}';
    document.head.appendChild(st);
  }
  function upsell(game, slot, slotLabel) {
    ensureStyle();
    var pid = packFor(game, slot);
    var back = document.createElement('div');
    back.className = 'rvg-back';
    var sheet = document.createElement('div');
    sheet.className = 'rvg-sheet';
    sheet.setAttribute('role', 'dialog');
    var h = document.createElement('h3');
    h.textContent = '🔒 Voz Pro';
    sheet.appendChild(h);
    var p1 = document.createElement('p');
    p1.textContent = 'Personalizar "' + (slotLabel || slot) + '" é pra sócio do boteco. Com a Carteirinha tu personaliza TODAS as vozes de todos os jogos — e pode exportar e importar tuas vozes.';
    sheet.appendChild(p1);
    var p2 = document.createElement('p');
    p2.textContent = 'Fica tranquilo: a voz original continua tocando, e se tu já gravou uma voz aqui, ela continua valendo.';
    sheet.appendChild(p2);
    var bPro = document.createElement('button');
    bPro.className = 'rvg-btn';
    bPro.textContent = '🎫 Carteirinha do Boteco — R$ 9,90/mês';
    bPro.onclick = function () { location.href = lojaUrl('carteirinha'); };
    sheet.appendChild(bPro);
    if (pid && PACK_NOMES[pid]) {
      var bPack = document.createElement('button');
      bPack.className = 'rvg-btn ghost';
      bPack.textContent = 'Ou só este pacote: ' + PACK_NOMES[pid];
      bPack.onclick = function () { location.href = lojaUrl(pid); };
      sheet.appendChild(bPack);
    }
    var bClose = document.createElement('button');
    bClose.className = 'rvg-close';
    bClose.textContent = 'Agora não';
    bClose.onclick = function () { back.remove(); };
    sheet.appendChild(bClose);
    back.appendChild(sheet);
    back.addEventListener('click', function (ev) { if (ev.target === back) back.remove(); });
    document.body.appendChild(back);
    return back;
  }
  function badgeHtml(game, slot) {
    var t = tier(game, slot);
    if (t === 'gratis') return '<span class="rvg-badge gratis">GRÁTIS</span>';
    if (t === 'pro') return '<span class="rvg-badge pro">🎫 PRO</span>';
    if (t === 'pacote') return '<span class="rvg-badge pacote">📦 PACOTE</span>';
    return '<span class="rvg-badge bloqueado">🔒 PRO</span>';
  }
  /* bloqueia a ação de editar; devolve true se pode editar */
  function guard(game, slot, slotLabel) {
    if (canEdit(game, slot)) return true;
    upsell(game, slot, slotLabel);
    return false;
  }
  function guardExportImport() {
    if (canExportImport()) return true;
    upsell('hub', 'exportar-importar', 'Exportar / importar vozes');
    return false;
  }

  /* ---------- painel de teste (?teste=1) ---------- */
  function setTestTier(name) {
    var ent = loadEnt();
    delete ent.packs['carteirinha'];
    delete ent.packs['patroa-completa'];
    delete ent.packs['vozes-boteco'];
    delete ent.packs['animais-resenha'];
    var now = Date.now();
    if (name === 'pro') ent.packs['carteirinha'] = { ownedAt: now, source: 'teste', expiresAt: now + 30 * 86400000 };
    if (name === 'patroa') ent.packs['patroa-completa'] = { ownedAt: now, source: 'teste' };
    if (name === 'boteco') ent.packs['vozes-boteco'] = { ownedAt: now, source: 'teste' };
    if (name === 'animais') ent.packs['animais-resenha'] = { ownedAt: now, source: 'teste' };
    ent.updatedAt = now;
    try { localStorage.setItem(ENT_KEY, JSON.stringify(ent)); } catch (e) {}
    location.reload();
  }
  function maybeTestBar() {
    try {
      if (new URLSearchParams(location.search).get('teste') !== '1') return; /* opt-in exato: ?teste=0 nao abre o painel */
    } catch (e) { return; }
    ensureStyle();
    var bar = document.createElement('div');
    bar.className = 'rvg-testbar';
    bar.innerHTML = '<b>🧪 TESTE vozes: nível</b>';
    [['gratis', 'Grátis'], ['pro', 'Pro'], ['patroa', 'Pacote Patroa'], ['boteco', 'Pacote Boteco'], ['animais', 'Pacote Animais']].forEach(function (pair) {
      var b = document.createElement('button');
      b.textContent = pair[1];
      b.onclick = function () { setTestTier(pair[0]); };
      bar.appendChild(b);
    });
    document.body.appendChild(bar);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', maybeTestBar);
  else maybeTestBar();

  window.ResenhaVozesGate = {
    canEdit: canEdit, tier: tier, isPro: isPro, hasPack: hasPack,
    packFor: packFor, canExportImport: canExportImport,
    guard: guard, guardExportImport: guardExportImport,
    upsell: upsell, badgeHtml: badgeHtml, lojaUrl: lojaUrl,
    FREE_SLOTS: FREE_SLOTS, _setTestTier: setTestTier
  };
})();
