/* web copy: run the interface from this folder */
(function () {
  var s = document.createElement("script");
  s.type = "module";
  s.src = "./assets/app.js?v=" + Date.now();
  document.body.appendChild(s);
})();
