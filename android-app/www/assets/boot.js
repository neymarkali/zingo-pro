/* ZINGO bootstrap.
   The installed app runs the interface bundled inside the APK. It does not load
   its screens from a remote website, so the app is self-contained and works
   offline for the shell. Live data still comes from the ZINGO API. */
(function () {
  var build = (window.ZINGO_BUILD) || { code: 0, name: "" };
  var s = document.createElement("script");
  s.type = "module";
  s.src = "./assets/app.js?v=" + (build.code || 0);
  document.body.appendChild(s);
})();
