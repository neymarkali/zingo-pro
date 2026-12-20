/* ZINGO bootstrap.
   The installed app runs the interface bundled inside the APK. It does not load
   its screens from a remote website, so the app is self-contained and works
   offline for the shell. Live data still comes from the ZINGO API. */
(function () {
  var build = (window.ZINGO_BUILD) || { code: 0, name: "" };
  // Clear any stale WebView / Cache Storage entries left by a previous install,
  // so an update always shows the new interface instead of the cached one.
  try {
    if (window.caches && caches.keys) {
      caches.keys().then(function (keys) { keys.forEach(function (k) { caches.delete(k); }); }).catch(function () {});
    }
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
      navigator.serviceWorker.getRegistrations().then(function (rs) { rs.forEach(function (r) { r.unregister(); }); }).catch(function () {});
    }
  } catch (e) { /* best effort */ }
  var s = document.createElement("script");
  s.type = "module";
  s.src = "./assets/app.js?v=" + (build.code || 0);
  document.body.appendChild(s);
})();