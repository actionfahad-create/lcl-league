// Installable LCL app: registers the service worker (push notifications + offline page) and
// remembers the Android/desktop "Install app" offer so the Notifications page can show an Install button.
(function () {
  var inClaude = !!(window.claude && window.claude.use) || /claudeusercontent|claude\.ai/.test(location.host);
  if (inClaude || !('serviceWorker' in navigator) || !(location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) return;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); window.__lclInstall = e; document.dispatchEvent(new Event('lcl-installable')); });
  window.addEventListener('appinstalled', function () { window.__lclInstall = null; });
  navigator.serviceWorker.register('sw.js', { scope: './' }).catch(function () {});
  navigator.serviceWorker.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'lcl-open' && e.data.url) location.href = e.data.url;
  });
})();
