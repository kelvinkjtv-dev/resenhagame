/* Resenha Games — registro do service worker (offline).
   Incluído no hub e nos 7 jogos. Não faz nada em file:// ou
   navegador sem suporte. Atualização nova: nunca recarrega no meio
   da partida — no hub mostra um aviso discreto; nos jogos, a versão
   nova entra na próxima abertura. */
(function () {
  'use strict';
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' &&
      location.hostname !== '127.0.0.1') return;

  var hadController = !!navigator.serviceWorker.controller;
  var isHub = location.pathname === '/' || location.pathname === '/index.html';

  function showUpdateToast() {
    if (!isHub || document.getElementById('resenha-sw-toast')) return;
    var bar = document.createElement('div');
    bar.id = 'resenha-sw-toast';
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);' +
      'z-index:99999;background:#0a1736;color:#fff;border:2px solid #ffd23f;' +
      'border-radius:14px;padding:10px 14px;font:600 14px system-ui,sans-serif;' +
      'display:flex;gap:10px;align-items:center;box-shadow:0 6px 24px rgba(0,0,0,.45);' +
      'max-width:92vw;text-align:center';
    var txt = document.createElement('span');
    txt.textContent = '🍺 Nova versão do Resenha!';
    var btn = document.createElement('button');
    btn.textContent = 'Atualizar';
    btn.style.cssText = 'background:#ffd23f;color:#0a1736;border:0;border-radius:10px;' +
      'padding:8px 12px;font:700 14px system-ui,sans-serif;cursor:pointer';
    btn.addEventListener('click', function () { location.reload(); });
    var close = document.createElement('button');
    close.textContent = '✕';
    close.setAttribute('aria-label', 'Fechar aviso');
    close.style.cssText = 'background:transparent;color:#fff;border:0;' +
      'font:700 14px system-ui,sans-serif;cursor:pointer;padding:4px';
    close.addEventListener('click', function () { bar.remove(); });
    bar.appendChild(txt);
    bar.appendChild(btn);
    bar.appendChild(close);
    document.body.appendChild(bar);
  }

  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(function (reg) {
      reg.addEventListener('updatefound', function () {
        var worker = reg.installing;
        if (!worker) return;
        worker.addEventListener('statechange', function () {
          if (worker.state === 'installed' && hadController) showUpdateToast();
        });
      });
    }).catch(function () { /* sem SW o jogo segue online normalmente */ });
  });
})();
