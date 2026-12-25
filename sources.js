const sourceLinks = document.querySelector("#sourceLinks");
const sourceLinksSummary = document.querySelector("#sourceLinksSummary");
const sourcesUrl = document.body.dataset.sourcesUrl || "data/sources.json";

function clearElement(element) {
  while (element.firstChild) {
    element.removeChild(element.firstChild);
  }
}

function safeHttpUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function createSourceLinkCard(source) {
  const card = document.createElement("a");
  card.className = "source-link-card";
  const safeHref = safeHttpUrl(source?.url);
  if (safeHref) {
    card.href = safeHref;
    card.target = "_blank";
    card.rel = "noopener noreferrer";
  }

  const name = document.createElement("strong");
  name.textContent = source?.name || "";

  const url = document.createElement("span");
  url.className = "source-link-url";
  url.textContent = safeHref || source?.url || "";

  const adapter = document.createElement("span");
  adapter.className = "adapter-pill";
  adapter.textContent = source?.adapter || "";

  card.append(name, url, adapter);
  return card;
}

async function loadSourceLinks() {
  try {
    const response = await fetch(sourcesUrl);
    if (!response.ok) throw new Error(`sources HTTP ${response.status}`);

    const data = await response.json();
    const enabledSources = (Array.isArray(data.sources) ? data.sources : []).filter(
      (source) => source && source.enabled !== false,
    );
    const sources = sortSources(enabledSources);
    clearElement(sourceLinks);
    sourceLinksSummary.textContent = `共 ${sources.length} 个店铺链接`;

    const fragment = document.createDocumentFragment();
    for (const source of sources) {
      fragment.appendChild(createSourceLinkCard(source));
    }
    sourceLinks.appendChild(fragment);
  } catch (error) {
    sourceLinksSummary.textContent = `读取店铺链接失败：${error.message}`;
    clearElement(sourceLinks);
    console.error(error);
  }
}

loadSourceLinks();
