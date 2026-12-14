// vip-screen-data.js
// Binds real data from a JSON source (GitHub raw or any URL) into every element
// that carries a data-field attribute inside the VIP screen. No value is
// hardcoded here: a field with no value (missing / null / empty) renders "—".
// The source is polled periodically so the screen stays up to date.
(function () {
  "use strict";

  // Override from the page with: window.VIP_DATA_URL = "https://...";
  var SOURCE_URL =
    (typeof window !== "undefined" && window.VIP_DATA_URL) ||
    "https://raw.githubusercontent.com/neymarkali/zingo-pro/freebuff/61bfeed57b9eabde3022d6dc/vip-screen-data.json";
  var POLL_MS = 30000;
  var DASH = "—";

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c];
    });
  }

  function setField(name, value) {
    var nodes = document.querySelectorAll('[data-field="' + name + '"]');
    if (!nodes.length) return;
    nodes.forEach(function (node) {
      if (value == null || value === "") {
        node.textContent = DASH;
        node.classList.remove("sel");
        return;
      }
      // opt-* style: { label, team, selected }
      if (typeof value === "object" && !Array.isArray(value)) {
        if (value.label != null || value.team != null) {
          var lbl = value.label != null ? String(value.label) : "";
          var team = value.team != null ? String(value.team) : "";
          node.innerHTML =
            escapeHtml(lbl) + (team ? "<small>" + escapeHtml(team) + "</small>" : "");
          if (value.selected) node.classList.add("sel");
          else node.classList.remove("sel");
          return;
        }
        node.textContent = JSON.stringify(value);
        return;
      }
      var str = String(value);
      // match-teams may carry a small "vs" span from the source
      if (name === "match-teams" && /<[^>]+>/.test(str)) {
        node.innerHTML = str;
      } else {
        node.textContent = str;
      }
    });
  }

  function apply(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) data = {};
    document.querySelectorAll("[data-field]").forEach(function (node) {
      setField(node.getAttribute("data-field"), data[node.getAttribute("data-field")]);
    });
  }

  function fetchAndApply() {
    fetch(SOURCE_URL, { cache: "no-store" })
      .then(function (r) {
        if (!r.ok) throw new Error("http " + r.status);
        return r.json();
      })
      .then(apply)
      .catch(function () {
        // on failure, leave dashes in place
      });
  }

  function init() {
    fetchAndApply();
    setInterval(fetchAndApply, POLL_MS);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
