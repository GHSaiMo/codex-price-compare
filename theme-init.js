(function () {
  "use strict";
  try {
    var host = String(window.location && window.location.hostname || "").toLowerCase();
    var isSharedHost = host === "jiuge.space" || host.endsWith(".jiuge.space");
    var overrideTheme = null;

    if (isSharedHost) {
      var cookieMatch = String(document.cookie || "").match(/(?:^|;\s*)color-theme=(light|dark|system)(?:;|$)/);
      if (cookieMatch) {
        if (cookieMatch[1] === "light" || cookieMatch[1] === "dark") {
          overrideTheme = cookieMatch[1];
        } else if (cookieMatch[1] === "system") {
          overrideTheme = null;
          try {
            localStorage.removeItem("color-theme");
          } catch {}
        }
      } else {
        var saved = localStorage.getItem("color-theme");
        if (saved === "light" || saved === "dark") overrideTheme = saved;
      }
    } else {
      var localSaved = localStorage.getItem("color-theme");
      if (localSaved === "light" || localSaved === "dark") overrideTheme = localSaved;
    }

    var meta = document.querySelector('meta[name="color-scheme"]');
    var root = document.documentElement;
    var systemDark = Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    var effectiveTheme = overrideTheme || (systemDark ? "dark" : "light");

    if (meta) {
      meta.content = overrideTheme || "light dark";
    }
    if (root) {
      root.dataset.theme = effectiveTheme;
      root.style.colorScheme = overrideTheme || "light dark";
    }
  } catch {}
})();
