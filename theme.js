const themeToggle = document.querySelector("#themeToggle");
const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
const systemColorSchemeQuery = window.matchMedia("(prefers-color-scheme: dark)");

function sharedThemeCookieDomain() {
  const host = String(window.location?.hostname || "").toLowerCase();
  return host === "jiuge.space" || host.endsWith(".jiuge.space") ? ".jiuge.space" : "";
}

function readSharedThemeCookie() {
  try {
    const match = String(document.cookie || "").match(/(?:^|;\s*)color-theme=(light|dark|system)(?:;|$)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function writeSharedThemeCookie(theme) {
  const domain = sharedThemeCookieDomain();
  if (!domain) return;
  try {
    const value = theme === "light" || theme === "dark" ? theme : "system";
    const secureAttr = window.location?.protocol === "https:" ? "; Secure" : "";
    document.cookie = `color-theme=${value}; domain=${domain}; path=/; max-age=31536000; SameSite=Lax${secureAttr}`;
  } catch {
    // Ignore cookie errors in restricted contexts.
  }
}

function systemTheme() {
  return systemColorSchemeQuery.matches ? "dark" : "light";
}

function storedTheme() {
  const cookieTheme = sharedThemeCookieDomain() ? readSharedThemeCookie() : null;
  if (cookieTheme === "light" || cookieTheme === "dark") return cookieTheme;
  if (cookieTheme === "system") {
    try {
      localStorage.removeItem("color-theme");
    } catch {}
    return null;
  }
  try {
    const value = localStorage.getItem("color-theme");
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function saveTheme(theme) {
  writeSharedThemeCookie(theme);
  try {
    if (theme === "light" || theme === "dark") {
      localStorage.setItem("color-theme", theme);
    } else {
      localStorage.removeItem("color-theme");
    }
  } catch {
    // Theme persistence is a convenience; the switch still works without storage.
  }
}

function applyTheme(overrideTheme) {
  const effectiveTheme = overrideTheme ?? systemTheme();
  const colorSchemeValue = overrideTheme ?? "light dark";
  if (colorSchemeMeta) {
    colorSchemeMeta.content = colorSchemeValue;
  }
  if (document.documentElement) {
    document.documentElement.dataset.theme = effectiveTheme;
    document.documentElement.style.colorScheme = colorSchemeValue;
  }
  if (document.body) {
    document.body.dataset.theme = effectiveTheme;
  }

  try {
    window.dispatchEvent(new CustomEvent("themechange", { detail: { theme: effectiveTheme, override: overrideTheme } }));
  } catch {}

  if (!themeToggle) return;

  themeToggle.setAttribute("aria-pressed", String(effectiveTheme === "dark"));
  themeToggle.title = effectiveTheme === "dark" ? "切换为淡色系" : "切换为黑色系";
}

if (themeToggle) {
  themeToggle.addEventListener("click", () => {
    const currentEffective = storedTheme() ?? systemTheme();
    const targetTheme = currentEffective === "dark" ? "light" : "dark";
    const nextOverride = targetTheme === systemTheme() ? null : targetTheme;
    applyTheme(nextOverride);
    saveTheme(nextOverride);
  });
}

systemColorSchemeQuery.addEventListener("change", () => {
  applyTheme(storedTheme());
});

window.addEventListener("storage", (event) => {
  if (event.key === "color-theme") {
    applyTheme(storedTheme());
  }
});

applyTheme(storedTheme());
