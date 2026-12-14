/* ZINGO bootstrap.
   The installed app runs the LIVE interface from the server, so a new screen, a
   changed text or a new button needs no new APK. If the server cannot be reached
   (or the deploy is broken), the copy inside the APK runs instead. */
(function () {
  var REMOTE = "https://patient-frost-753bzingo-pro.leithhasan1999.workers.dev/app/";
  var build = (window.ZINGO_BUILD) || { code: 0, name: "" };
  var started = false;

  function runLocal() {
    var s = document.createElement("script");
    s.type = "module";
    s.src = "./assets/app.js?v=" + (build.code || 0);
    document.body.appendChild(s);
  }

  function mount(html, version) {
    var doc = new DOMParser().parseFromString(html, "text/html");
    // every relative path (images, frames, media) now points at the server copy
    var base = document.createElement("base");
    base.href = REMOTE;
    document.head.appendChild(base);
    Array.prototype.forEach.call(doc.querySelectorAll('link[rel="stylesheet"]'), function (l) {
      var href = l.getAttribute("href");
      if (!href) return;
      var n = document.createElement("link");
      n.rel = "stylesheet";
      n.href = new URL(href, REMOTE).href + "?v=" + encodeURIComponent(version);
      document.head.appendChild(n);
    });
    document.title = doc.title || "ZINGO";
    document.body.innerHTML = doc.body.innerHTML;
    var s = document.createElement("script");
    s.type = "module";
    s.src = REMOTE + "assets/app.js?v=" + encodeURIComponent(version);
    s.onerror = function () { location.reload(); };
    document.body.appendChild(s);
    started = true;
  }

  function get(url, ms) {
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    if (ctrl) setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, ms);
    return fetch(url, { cache: "no-store", signal: ctrl ? ctrl.signal : undefined });
  }

  if (navigator.onLine === false) { runLocal(); return; }

  get(REMOTE + "version.json", 3500)
    .then(function (r) { if (!r.ok) throw 0; return r.json(); })
    .then(function (v) {
      var ver = (v && v.v) || String(Date.now());
      return get(REMOTE + "?v=" + encodeURIComponent(ver), 3500)
        .then(function (r) { if (!r.ok) throw 0; return r.text(); })
        .then(function (html) {
          // a broken deploy must never leave a blank screen
          if (html.indexOf('id="screen"') < 0) throw 0;
          mount(html, ver);
        });
    })
    .catch(function () { if (!started) runLocal(); });
})();
