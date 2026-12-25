(function () {
  const IDLE_TIMEOUT_MS = 15 * 1000;
  const STORAGE_KEY_BLOCKED = "codex_rec_blocked";
  const STORAGE_KEY_SUBMITTED = "codex_rec_submitted_at";
  const STORAGE_KEY_PROMPTED = "codex_rec_prompted_date";

  function sharedCookieDomain() {
    const host = String(window.location?.hostname || "").toLowerCase();
    return host === "jiuge.space" || host.endsWith(".jiuge.space") ? ".jiuge.space" : "";
  }

  function getLocalDateKey(date = new Date()) {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(date);
      const year = parts.find((p) => p.type === "year")?.value;
      const month = parts.find((p) => p.type === "month")?.value;
      const day = parts.find((p) => p.type === "day")?.value;
      if (year && month && day) return `${year}-${month}-${day}`;
    } catch {}
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function readSharedState(key) {
    try {
      if (sharedCookieDomain()) {
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const match = String(document.cookie || "").match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`));
        if (match) return decodeURIComponent(match[1]);
      }
    } catch {}
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function writeSharedState(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {}
    const domain = sharedCookieDomain();
    if (!domain) return;
    try {
      const secureAttr = window.location?.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${key}=${encodeURIComponent(value)}; domain=${domain}; path=/; max-age=31536000; SameSite=Lax${secureAttr}`;
    } catch {}
  }

  function isDebug() {
    try {
      return (
        window.__DEBUG_REC__ === true ||
        new URLSearchParams(window.location.search).has("rec_debug")
      );
    } catch {
      return false;
    }
  }

  function shouldRun() {
    const isPublicDomain =
      window.location.hostname !== "localhost" &&
      window.location.hostname !== "127.0.0.1";
    if (!isPublicDomain && !isDebug()) {
      return false;
    }

    // Wide screen / PC check (min-width: 1024px)
    if (!window.matchMedia("(min-width: 1024px)").matches && !isDebug()) {
      return false;
    }

    // 1. Actively clicked 'x': permanent block
    if (readSharedState(STORAGE_KEY_BLOCKED) === "permanent" && !isDebug()) {
      return false;
    }

    // 2. Submitted successfully: 7 days cooldown
    const submittedAt = Number(readSharedState(STORAGE_KEY_SUBMITTED) || 0);
    if (submittedAt && Date.now() - submittedAt < 7 * 24 * 60 * 60 * 1000 && !isDebug()) {
      return false;
    }

    // 3. Naturally ignored: at most once per calendar day (GMT+8 / local)
    const todayStr = getLocalDateKey();
    const promptedDate = readSharedState(STORAGE_KEY_PROMPTED);
    if (promptedDate === todayStr && !isDebug()) {
      return false;
    }

    return true;
  }

  if (!shouldRun()) {
    return;
  }

  let idleTimer = null;
  let remainingMs = isDebug() ? 3000 : IDLE_TIMEOUT_MS;
  let lastActiveTimestamp = Date.now();
  let isWidgetShown = false;

  function resetIdleTimer() {
    if (isWidgetShown) return;
    lastActiveTimestamp = Date.now();
    remainingMs = isDebug() ? 3000 : IDLE_TIMEOUT_MS;
    clearTimeout(idleTimer);
    if (!document.hidden) {
      idleTimer = setTimeout(triggerPrompt, remainingMs);
    }
  }

  function handleVisibilityChange() {
    if (isWidgetShown) return;
    if (document.hidden) {
      clearTimeout(idleTimer);
      const elapsed = Date.now() - lastActiveTimestamp;
      remainingMs = Math.max(0, remainingMs - elapsed);
    } else {
      lastActiveTimestamp = Date.now();
      if (remainingMs <= 0) {
        triggerPrompt();
      } else {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(triggerPrompt, remainingMs);
      }
    }
  }

  const activityEvents = ["mousemove", "mousedown", "keydown", "scroll", "touchstart"];
  let throttleTimeout = null;
  function onUserActivity() {
    if (throttleTimeout) return;
    throttleTimeout = setTimeout(() => {
      throttleTimeout = null;
      resetIdleTimer();
    }, 1000);
  }

  function cleanupIdleListeners() {
    clearTimeout(idleTimer);
    clearTimeout(throttleTimeout);
    idleTimer = null;
    throttleTimeout = null;
    activityEvents.forEach((evt) => {
      window.removeEventListener(evt, onUserActivity);
    });
    document.removeEventListener("visibilitychange", handleVisibilityChange);
  }

  activityEvents.forEach((evt) => {
    window.addEventListener(evt, onUserActivity, { passive: true });
  });
  document.addEventListener("visibilitychange", handleVisibilityChange);

  idleTimer = setTimeout(triggerPrompt, remainingMs);

  function triggerPrompt() {
    if (isWidgetShown) return;
    cleanupIdleListeners();
    if (!shouldRun()) return;

    isWidgetShown = true;
    const todayStr = getLocalDateKey();
    writeSharedState(STORAGE_KEY_PROMPTED, todayStr);

    renderWidget();
  }

  function clearNode(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function createCloseIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.5");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const l1 = document.createElementNS("http://www.w3.org/2000/svg", "line");
    l1.setAttribute("x1", "18");
    l1.setAttribute("y1", "6");
    l1.setAttribute("x2", "6");
    l1.setAttribute("y2", "18");
    const l2 = document.createElementNS("http://www.w3.org/2000/svg", "line");
    l2.setAttribute("x1", "6");
    l2.setAttribute("y1", "6");
    l2.setAttribute("x2", "18");
    l2.setAttribute("y2", "18");
    svg.append(l1, l2);
    return svg;
  }

  function renderWidget() {
    const existing = document.getElementById("recommendWidget");
    if (existing) existing.remove();

    const container = document.createElement("div");
    container.id = "recommendWidget";
    container.className = "recommend-widget";

    document.body.appendChild(container);
    renderBubble(container);
  }

  function renderBubble(container) {
    clearNode(container);

    const bubble = document.createElement("div");
    bubble.className = "recommend-bubble";
    bubble.id = "recommendBubble";
    bubble.setAttribute("role", "region");
    bubble.setAttribute("aria-label", "推荐店铺气泡");

    const openBtn = document.createElement("button");
    openBtn.className = "recommend-bubble-btn";
    openBtn.id = "recommendOpenBtn";
    openBtn.type = "button";

    const icon = document.createElement("span");
    icon.className = "recommend-bubble-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "💡";

    const text = document.createElement("span");
    text.className = "recommend-bubble-text";
    text.textContent = "发现好店？推荐给我们";
    openBtn.append(icon, text);

    const blockBtn = document.createElement("button");
    blockBtn.className = "recommend-bubble-close";
    blockBtn.id = "recommendBlockBtn";
    blockBtn.type = "button";
    blockBtn.title = "不再提示";
    blockBtn.setAttribute("aria-label", "不再提示");
    blockBtn.appendChild(createCloseIcon());

    bubble.append(openBtn, blockBtn);
    container.appendChild(bubble);

    blockBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      writeSharedState(STORAGE_KEY_BLOCKED, "permanent");
      dismissWidget();
    });

    openBtn.addEventListener("click", () => {
      renderFormCard(container);
    });
  }

  function renderFormCard(container) {
    const renderTime = Date.now();
    clearNode(container);

    const card = document.createElement("div");
    card.className = "recommend-card";
    card.id = "recommendCard";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "false");
    card.setAttribute("aria-labelledby", "recommendCardTitle");

    const header = document.createElement("div");
    header.className = "recommend-card-header";

    const title = document.createElement("h3");
    title.id = "recommendCardTitle";
    title.className = "recommend-card-title";
    title.textContent = "推荐商品 / 店铺链接";

    const closeBtn = document.createElement("button");
    closeBtn.className = "recommend-card-close";
    closeBtn.id = "recommendCardCloseBtn";
    closeBtn.type = "button";
    closeBtn.title = "不再提示";
    closeBtn.setAttribute("aria-label", "不再提示");
    closeBtn.appendChild(createCloseIcon());

    header.append(title, closeBtn);

    const form = document.createElement("form");
    form.className = "recommend-form";
    form.id = "recommendForm";

    const hpInput = document.createElement("input");
    hpInput.type = "text";
    hpInput.name = "website_hp";
    hpInput.className = "recommend-hp-field";
    hpInput.tabIndex = -1;
    hpInput.autocomplete = "off";
    hpInput.setAttribute("aria-hidden", "true");

    const fieldDiv = document.createElement("div");
    fieldDiv.className = "recommend-field";

    const urlInput = document.createElement("input");
    urlInput.type = "url";
    urlInput.id = "recommendUrlInput";
    urlInput.className = "recommend-input";
    urlInput.placeholder = "https://example.com/shop";
    urlInput.required = true;
    urlInput.autocomplete = "off";
    urlInput.spellcheck = false;
    fieldDiv.appendChild(urlInput);

    const errorMsg = document.createElement("div");
    errorMsg.className = "recommend-error-message";
    errorMsg.id = "recommendError";
    errorMsg.hidden = true;

    const actions = document.createElement("div");
    actions.className = "recommend-card-actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "recommend-btn-cancel";
    cancelBtn.id = "recommendCancelBtn";
    cancelBtn.textContent = "取消";

    const submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.className = "recommend-btn-submit";
    submitBtn.id = "recommendSubmitBtn";
    submitBtn.textContent = "确认推荐";

    actions.append(cancelBtn, submitBtn);
    form.append(hpInput, fieldDiv, errorMsg, actions);
    card.append(header, form);
    container.appendChild(card);

    setTimeout(() => urlInput?.focus(), 80);

    closeBtn.addEventListener("click", () => {
      writeSharedState(STORAGE_KEY_BLOCKED, "permanent");
      dismissWidget();
    });

    cancelBtn.addEventListener("click", () => {
      renderBubble(container);
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const rawUrl = urlInput.value.trim();
      errorMsg.hidden = true;
      errorMsg.textContent = "";

      if (!/^https?:\/\//i.test(rawUrl)) {
        errorMsg.textContent = "链接请以 http:// 或 https:// 开头";
        errorMsg.hidden = false;
        urlInput.focus();
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = "提交中...";

      try {
        const res = await fetch("/api/recommendations", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-requested-with": "fetch",
          },
          body: JSON.stringify({
            url: rawUrl,
            _hp: hpInput?.value || "",
            _t: renderTime,
          }),
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.message || `提交失败 (${res.status})`);
        }

        // Success: 7 days cool-down
        writeSharedState(STORAGE_KEY_SUBMITTED, String(Date.now()));

        clearNode(container);
        const successCard = document.createElement("div");
        successCard.className = "recommend-success-card";
        const successIcon = document.createElement("span");
        successIcon.className = "recommend-success-icon";
        successIcon.textContent = "🎉";
        const successText = document.createElement("span");
        successText.className = "recommend-success-text";
        successText.textContent = "感谢您的推荐！已收到";
        successCard.append(successIcon, successText);
        container.appendChild(successCard);

        setTimeout(() => {
          dismissWidget();
        }, 1500);
      } catch (err) {
        errorMsg.textContent = err.message || "提交失败，请稍后重试";
        errorMsg.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = "确认推荐";
      }
    });
  }

  function dismissWidget() {
    const container = document.getElementById("recommendWidget");
    if (!container) return;
    container.classList.add("is-dismissing");
    setTimeout(() => {
      container.remove();
    }, 280);
  }
})();
