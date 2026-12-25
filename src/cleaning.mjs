export function textOf(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "object") {
    return value["zh-CN"] || value["zh_CN"] || value.cn || value.en || value["en-US"] || "";
  }
  return "";
}

export function stripHtml(value) {
  const raw = textOf(value);
  if (!raw) return "";
  if (!raw.includes("<") && !raw.includes("&nbsp;") && !raw.includes("&NBSP;")) {
    return raw.replace(/\s+/g, " ").trim();
  }
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

let lastHaystackRaw = "";
let lastHaystackLower = "";
let prevHaystackRaw = "";
let prevHaystackLower = "";
const termLowerCache = new Map();

function normalizeHaystack(haystack) {
  const rawHaystack = typeof haystack === "string" ? haystack : String(haystack || "");
  if (rawHaystack === lastHaystackRaw) return lastHaystackLower;
  if (rawHaystack === prevHaystackRaw) return prevHaystackLower;
  const normalized = rawHaystack.toLowerCase();
  prevHaystackRaw = lastHaystackRaw;
  prevHaystackLower = lastHaystackLower;
  lastHaystackRaw = rawHaystack;
  lastHaystackLower = normalized;
  return normalized;
}

function normalizeTermLower(term) {
  let cached = termLowerCache.get(term);
  if (cached === undefined) {
    cached = term.toLowerCase();
    if (termLowerCache.size >= 4096) termLowerCache.clear();
    termLowerCache.set(term, cached);
  }
  return cached;
}

const RE_TERM_GO = /(^|[^a-z0-9])go(?=$|[^a-z0-9])/;
const RE_TERM_GRO = /(^|[^a-z0-9])gro(?=[^a-z]|$)/;
const RE_TERM_GOR = /(^|[^a-z0-9])gor(?=\s*(?:plus|premium|permium|super|ultra|ulltra|ulrta|heavy|hevey|free|普号|白号|bot|build|cdk|月卡|充值|代充))/;
const RE_TERM_GROK = /(^|[^a-z0-9])(grok|gork|gr0k)/;
const RE_TERM_G2OK = /(^|[^a-z0-9])g2ok(?=$|[^a-z0-9]|\d)/;
const RE_TERM_GROOK = /(^|[^a-z0-9])grook(?=$|[^a-z0-9]|\d)/;
const RE_TERM_GRK = /(^|[^a-z0-9])grk(?=$|[^a-z0-9]|\d)/;
const RE_TERM_XAI = /(^|[^a-z0-9])xai(?=$|[^a-z0-9])/;
const RE_TERM_G_ROK = /(^|[^a-z0-9])g[\s._/-]+r[\s._/-]*[o02][\s._/-]*(?:k|\(k\)|\*)(?=$|[^a-z0-9]|\d)/;
const RE_TERM_MUSE = /(^|[^a-z0-9])muse(?=[^a-z]|$)/;
const RE_TERM_GOOGLE_PRO = /(?:google|谷歌)\s*pro(?=$|[^a-z])/;

export function sanitizeHttpUrl(value, fallback = null) {
  const raw = String(value || "").trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href;
      }
    } catch {
      // ignore invalid URL
    }
  }
  if (fallback && fallback !== value) {
    return sanitizeHttpUrl(fallback, null);
  }
  return null;
}

const SPECIAL_TERM_REGEXES = new Map([
  ["go", RE_TERM_GO],
  ["gro", RE_TERM_GRO],
  ["gor", RE_TERM_GOR],
  ["grok", RE_TERM_GROK],
  ["gork", RE_TERM_GROK],
  ["gr0k", RE_TERM_GROK],
  ["g2ok", RE_TERM_G2OK],
  ["grook", RE_TERM_GROOK],
  ["grk", RE_TERM_GRK],
  ["xai", RE_TERM_XAI],
  ["g rok", RE_TERM_G_ROK],
  ["g r o k", RE_TERM_G_ROK],
  ["muse", RE_TERM_MUSE],
  ["google pro", RE_TERM_GOOGLE_PRO],
  ["谷歌pro", RE_TERM_GOOGLE_PRO],
  ["谷歌 pro", RE_TERM_GOOGLE_PRO],
]);

const compiledTermsCache = new WeakMap();

function getCompiledTerms(terms) {
  let compiled = compiledTermsCache.get(terms);
  if (compiled) return compiled;
  compiled = new Array(terms.length);
  for (let i = 0; i < terms.length; i += 1) {
    const raw = terms[i];
    const lower = raw.toLowerCase();
    compiled[i] = {
      raw,
      lower,
      regex: SPECIAL_TERM_REGEXES.get(lower) || null,
    };
  }
  compiledTermsCache.set(terms, compiled);
  return compiled;
}

function includesNormalizedTerm(normalizedHaystack, term) {
  const normalizedTerm = normalizeTermLower(term);
  const regex = SPECIAL_TERM_REGEXES.get(normalizedTerm);
  if (regex) return regex.test(normalizedHaystack);
  return normalizedHaystack.includes(normalizedTerm);
}

function includesTerm(haystack, term) {
  return includesNormalizedTerm(normalizeHaystack(haystack), term);
}

function matchedTerms(haystack, terms) {
  if (!terms || terms.length === 0) return [];
  const normalizedHaystack = normalizeHaystack(haystack);
  const compiled = getCompiledTerms(terms);
  const matches = [];
  for (let i = 0; i < compiled.length; i += 1) {
    const entry = compiled[i];
    if (entry.regex ? entry.regex.test(normalizedHaystack) : normalizedHaystack.includes(entry.lower)) {
      matches.push(entry.raw);
    }
  }
  return matches;
}

function hasAnyNormalizedTerm(normalizedHaystack, terms) {
  if (!terms || terms.length === 0) return false;
  const compiled = getCompiledTerms(terms);
  for (let i = 0; i < compiled.length; i += 1) {
    const entry = compiled[i];
    if (entry.regex ? entry.regex.test(normalizedHaystack) : normalizedHaystack.includes(entry.lower)) {
      return true;
    }
  }
  return false;
}

function firstMatchedSubtype(haystack, subtypeTerms = {}) {
  const normalizedHaystack = normalizeHaystack(haystack);
  for (const [subtype, terms] of Object.entries(subtypeTerms)) {
    if (hasAnyNormalizedTerm(normalizedHaystack, terms)) return subtype;
  }
  return "unknown";
}

function titleReasonTermsForSubtype(rules, subtype) {
  return [
    ...new Set([
      ...(rules.titleSubtypeTerms?.[subtype] || []),
      ...(rules.subtypeTerms?.[subtype] || []),
    ]),
  ];
}

function explicitPlanSubtype(haystack, subtypeTerms = {}, rules = {}) {
  // 标题里的 free/plus/pro/go 明确套餐词优先。如果包含 team 则优先归为 free。
  // 这里只认核心套餐词，不直接复用 subtypeTerms 全量词表。
  if (matchedTerms(haystack, ["team", "free", "fre", "free号", "普号", "普通号", "普通账号", "普通帐号", "bug free", "bug free号"]).length > 0) {
    return "free";
  }
  const hasPlus = matchedTerms(haystack, ["plus", "puls"]).length > 0;
  const has5x = matchedTerms(haystack, rules?.pro5xTerms || ["5x", "5倍"]).length > 0;
  const has20x = matchedTerms(haystack, rules?.pro20xTerms || ["20x", "20倍"]).length > 0;
  const hasPro = matchedTerms(haystack, ["pro", "5x", "20x"]).length > 0;

  if (hasPlus) {
    // 包含 plus 且无明确 5x / 20x 交付词时，优先归为 plus（如 "G pro plus" 无5x归入plus）
    if (!has5x && !has20x) {
      return "plus";
    }
    return "pro";
  }

  if (hasPro) {
    return "pro";
  }

  if (matchedTerms(haystack, ["go"]).length > 0) {
    return "go";
  }

  return "unknown";
}

function stripPlusUpgradeContext(text) {
  return text
    .replace(/(?:可|自行|自己|如需|支持)?\s*(?:升级|开通|开|充值)\s*(?:plus|puls)/gi, " ")
    .replace(/(?:非|不是|并非)\s*[-_]?\s*(?:plus|puls)/gi, "")
    .replace(/(?:不含|没有|无)\s*[-_]?\s*(?:plus|puls)/gi, "")
    .replace(/[=＝]\s*[0-9一二三四五六七八九十两]+\s*小时\s*(?:plus|puls)/gi, "")
    .replace(/(?:plus|puls|pro|free)\s*(?:[/／]\s*(?:plus|puls|pro|free|codex|gpt))*\s*接\s*[-_]?\s*(?:码|马|🐴|🐎)/gi, " ")
    .replace(/(?:chatg|chatgpt|gpt)\s+(?:plus|puls)\s+codex\s+接\s*[-_]?\s*(?:码|马|🐴|🐎)/gi, " ");
}

function stripTeamWarningContext(text) {
  return text
    .replace(/(?:自己账号|账号)?\s*(?:有|带|含)?\s*team\s*(?:不能|不可|无法|请勿|禁止|别|禁)\s*(?:冲|充|使用)?/gi, " ")
    .replace(/(?:请勿|不要|禁|不支持|不能|无法)\s*(?:使用|带|有)?\s*team/gi, " ")
    .replace(/(?:非|不是|并非|不含|没有|无)\s*[-_]?\s*team/gi, " ");
}

function stripHypotheticalPlusContext(text) {
  return text
    .replace(/(?:如果|若|如|假设|倘若|遇到|若遇|如有|若有)[^。！!？?\n]{0,30}(?:出现|存在|是|发生)?[^。！!？?\n]{0,20}(?:不是|并非|不含|没有|无)\s*[-_]?(?:plus|puls)(?:的情况|的问题)?/gi, " ")
    .replace(/(?:如果|若|如|假设|倘若|遇到|若遇|如有|若有|出现)[^。！!？?\n]{0,50}(?:不是|并非|不含|没有|无)\s*[-_]?(?:plus|puls)[^。！!？?\n]{0,50}(?:换号|换|补|补偿|赔|退|处理|售后|包换|包退|联系)/gi, " ")
    .replace(/除非\s*(?:出现|存在)?[^。！!？?\n]{0,30}(?:不是|并非|不含|没有|无)\s*[-_]?(?:plus|puls)/gi, " ");
}

function stripPlanPrerequisiteContext(text) {
  return text
    .replace(
      /(?:(?:需|需要)\s*(?:自备)?\s*(?:账号|帐号)?\s*(?:本身)?\s*(?:已经是|已有|已开通|需是|需要是|需要|需|是)?|自备\s*(?:账号|帐号)?\s*(?:本身)?\s*(?:已经是|已有|已开通|需是|需要是|需要|需|是)?|(?:账号|帐号)\s*(?:本身)?\s*(?:已经是|已有|已开通|需是|需要是)|(?:本身)\s*(?:已经是|已有|已开通|需是|需要是)|已经是|已有|已开通)\s*(?:plus|puls|pro)(?:[或/与及和、\s]+(?:plus|puls|pro))*\s*(?:订阅|会员|账号|帐号)?/gi,
      " ",
    )
    .replace(/[（(]\s*(?:gpt\s*)?(?:free|Free)\s*账号(?:勿|请勿|无法|不能|不可)[下拍购买].*?[)）]/gi, " ")
    .replace(/(?:需知[：:]\s*)?(?:gpt\s*)?(?:free|Free)\s*账号(?:勿|请勿|无法|不能|不可|禁止|别)\s*(?:下拍|下单|购买|充值|使用|升级)/gi, " ")
    .replace(/[（(]\s*(?:free|Free)账号勿[下拍].*?[)）]/gi, " ")
    .replace(/(?:free|Free)账号勿[下拍]/gi, " ")
    .replace(/[（(]\s*(?:无须|无需|不需|不用|不必|不限)\s*(?:账号|帐号)?\s*(?:为|是)?\s*(?:free|Free)\s*(?:状态|账号|帐号)?\s*[)）]/gi, " ")
    .replace(/(?:无须|无需|不需|不用|不必|不限)\s*(?:账号|帐号)\s*(?:为|是)?\s*(?:free|Free)\s*(?:状态|账号|帐号)?/gi, " ");
}

function matchFreeUpgradePurpose(text) {
  return text.match(
    /(?:(?:开通?|升级)\s*(?:plus|puls)|(?:plus|puls)\s*(?:开通?|升级))\s*专用/i,
  )?.[0] || "";
}

function matchNonPlusNegation(text) {
  return text.match(/(?:非|不是|并非|不含)\s*[-_]?\s*(?:plus|puls)/i)?.[0] || "";
}

function hasSmsNegation(text) {
  return /不支持.{0,8}接\s*[-_]?\s*(?:码|马|🐴|🐎)|不能.{0,8}接\s*[-_]?\s*(?:码|马|🐴|🐎)|无法.{0,8}接\s*[-_]?\s*(?:码|马|🐴|🐎)|禁止.{0,8}接\s*[-_]?\s*(?:码|马|🐴|🐎)|如需.{0,8}接\s*[-_]?\s*(?:码|马|🐴|🐎)|(?:需要|需)\s*(?:自行|自己|手机|自己手机)?\s*接\s*[-_]?\s*(?:码|马|🐴|🐎)|自行接\s*[-_]?\s*(?:码|马|🐴|🐎)|自己接\s*[-_]?\s*(?:码|马|🐴|🐎)|接\s*[-_]?\s*(?:码|马|🐴|🐎)可登|接\s*[-_]?\s*(?:码|马|🐴|🐎)登录|接\s*[-_]?\s*(?:码|马|🐴|🐎)以后|不含接\s*[-_]?\s*(?:码|马|🐴|🐎)|无接\s*[-_]?\s*(?:码|马|🐴|🐎)|没绑手机|未绑手机|需绑卡|需绑手机|官方充值|直充/.test(text);
}

function hasStrongSmsServiceSignal(text) {
  return (
    /(?:短效|长效|单次|\d+次|一次性)?接\s*[-_]?\s*(?:码|马|🐴|🐎)专用/.test(text)
    || /短效接\s*[-_]?\s*(?:码|马|🐴|🐎)|长效接\s*[-_]?\s*(?:码|马|🐴|🐎)|短效\s*[-_]?\s*(?:码|马|🐴|🐎)|长效\s*[-_]?\s*(?:码|马|🐴|🐎)|单次接\s*[-_]?\s*(?:码|马|🐴|🐎)|单次\s*[-_]?\s*(?:码|马|🐴|🐎)|\d+次接\s*[-_]?\s*(?:码|马|🐴|🐎)|\d+次\s*[-_]?\s*(?:码|马|🐴|🐎)|一次性接\s*[-_]?\s*(?:码|马|🐴|🐎)|一次性\s*[-_]?\s*(?:码|马|🐴|🐎)/.test(text)
    || /接\s*[-_]?\s*(?:码|马|🐴|🐎)成功率|质保接\s*[-_]?\s*(?:码|马|🐴|🐎)成功|质保不来\s*[-_]?\s*(?:码|马|🐴|🐎)|不出\s*[-_]?\s*(?:码|马|🐴|🐎)支持换号|包接到|质保首\s*[-_]?\s*(?:码|马|🐴|🐎)|质保首接|保首接\s*[-_]?\s*(?:码|马|🐴|🐎)/.test(text)
    || /(?:可|支持|自助|自动)换号|\d+次自助换号|换号\d+次|换号码|无限换号/.test(text)
    || /(?:全)?自动(?:发卡)?(?:取(?:码|马|🐴|🐎)|接\s*[-_]?\s*(?:码|马|🐴|🐎)|接?短信)|自助(?:取(?:码|马|🐴|🐎)|接\s*[-_]?\s*(?:码|马|🐴|🐎))|无限取(?:码|马|🐴|🐎)|接\s*[-_]?\s*(?:码|马|🐴|🐎)服务/.test(text)
    || /(?:plus|puls|pro|free|gpt|chatg|codex|g)[\s/／]*(?:plus|puls|pro|free|gpt|chatg|codex|g)*[\s/／]*接\s*[-_]?\s*(?:码|马|🐴|🐎|🔥)/.test(text)
    || /接手机验证(?:码|马|🐴|🐎)|手机验证(?:码|马|🐴|🐎)|短信接\s*[-_]?\s*(?:码|马|🐴|🐎)|短信验证(?:码|马)?|接\s*[-_]?\s*(?:码|马|🐴|🐎)验证|手机接\s*[-_]?\s*(?:码|马|🐴|🐎)/.test(text)
    || /(?:实卡|实体卡|虚拟卡|美卡).{0,10}(?:多次|单次|\d+次)?验证|可多次验证|多次验证/.test(text)
    || /(?:实卡|实体卡).{0,12}接\s*[-_]?\s*(?:码|马|🐴|🐎)/.test(text)
    || /(?:自动化|自动)?codex绑定|绑定codex/.test(text)
    || /【(?:单次|短效|长效)?接\s*[-_]?\s*(?:码|马|🐴|🐎)】|t-mobile/.test(text)
    || /(?:美国|美区|us|实体|虚拟)?实卡.{0,20}(?:可(?:以)?绑|[一二两三四\d]绑|绑号|有效期|可注册)/i.test(text)
    || /(?:可(?:以)?绑\s*\d+(?:-\d+)?个?号?|[一二两三四\d]绑)/.test(text)
    || /接不到退款|秒接/.test(text)
  );
}

export function isTutorialProduct(title) {
  const text = String(title || "").trim();
  if (!text) return false;

  // 1. 明确的教程标签括号：【教程】、[教程]、(教程) 等，排除账号卖点/免责括号（如【带教程】、【看教程】）
  const bracketMatches = text.match(/[【\[(（][^】\])）]*?[】\])）]/g) || [];
  for (const b of bracketMatches) {
    const inner = b.slice(1, -1).trim();
    if (/教程/.test(inner)) {
      if (!/(?:带|送|含|附|包|配|有|赠送|提供|无|不提供|没有|看|请看|参考|阅读|不会|未阅读)/.test(inner)) {
        return true;
      }
    }
  }

  // 2. 剥离账号商品中常见的教程说明/赠品/免责声明
  const stripped = text
    .replace(/[（(][^）)]*?教程[^）)]*?[)）]/gi, " ")
    .replace(/[【\[][^】\]]*?(?:带|送|含|附|包|配|有|赠送|提供|无|不提供|没有|看|请看|参考|阅读|不会|未阅读)\s*(?:视频|图文|详细|使用|登录|新手|充值|反代|反向代理|注册)?\s*教程[^】\]]*?[】\]]/gi, " ")
    .replace(/(?:带|送|含|附|包|配|有|赠送|提供|无|不提供|没有|无需|不需要)\s*(?:视频|图文|详细|使用|登录|新手|充值|反代|反向代理|注册)?\s*教程/gi, " ")
    .replace(/(?:看|看下|请看|阅读|参考|搞不懂|不懂)\s*(?:视频|图文|详细|使用|登录|新手)?\s*教程/gi, " ");

  // 3. 常见独立教程特征词
  if (/(?:反代|反向代理|订阅|开通|注册|登录|使用|充值|接\s*[-_]?\s*(?:码|马|🐴|🐎)|导入|sub2api|sub2|视频|图文|新手|小白|保姆级)\s*教程/i.test(stripped)) {
    return true;
  }

  // 4. 以教程开头或以教程结尾
  if (/^教程(?=$|\s|[:：])/i.test(stripped)) {
    return true;
  }
  if (/教程\s*(?:（.*）|\(.*\)|\{.*\}|【.*】|\[.*\])*\s*$/i.test(stripped)) {
    return true;
  }

  return false;
}

export function isCreditQuotaProduct(title) {
  const text = String(title || "").toLowerCase().trim();
  if (!text) return false;
  if (/(?:非|not|no)\s*[-_]?\s*api/.test(text)) return true;
  if (/(?:^|[^a-z0-9$刀美])\d+\s*(?:额度|信用点数?)/.test(text)) return true;
  if (/(?:^|[^a-z0-9])\d+\s*点(?:数|官方|正规|codex|gpt|额度|充值|代充|直充)/.test(text)) return true;
  if (/(?:codex|chatgpt|gpt|openai)\s*(?:官方|正规)?\s*点数/.test(text)) return true;
  if (/点数\s*(?:充值|代充|直充|卡密|额度|补充包)/.test(text)) return true;
  if (/信用点数?\s*(?:代充|充值|直充|官方充值)?/.test(text)) return true;
  if (/credits?\s*(?:充值|代充|直充|补充包|包|额度)/.test(text)) return true;
  if (/(?:官方充值|直充|充值).{0,8}(?:codex|gpt)?.{0,8}额度|额度.{0,8}(?:官方充值|直充|充值)/.test(text)) return true;
  return false;
}

function isNonCodexPlatformSmsTitle(titleOnly) {
  const hasOtherPlatform = /(?:^|[^a-z0-9])(claude|anthropic|google|gmail|youtube|telegram|twitter|tiktok|apple|whatsapp|discord|facebook|instagram)(?=$|[^a-z0-9])|谷歌|油管|电报|苹果/.test(titleOnly);
  if (!hasOtherPlatform) return false;
  const hasCodexTitleAnchor = /(?:^|[^a-z0-9])(codex|chatgpt|gpt|openai)(?=$|[^a-z0-9])|(?:^|[^a-z0-9])g\s*(?:plus|puls|pro|free)(?=$|[^a-z0-9])|g\s*接\s*[-_]?\s*(?:码|马|🐴|🐎|🔥)/.test(titleOnly);
  return !hasCodexTitleAnchor;
}

function isFinishedAccountSmsMention(text) {
  // Plus/Free 成品号会写“美区长效接码/已使用...接码”，这是账号卖点而不是接码服务本身。
  return (
    /已使用.{0,12}(?:长效|短效|单次)?接\s*[-_]?\s*(?:码|马|🐴|🐎)/.test(text)
    || /(?:成品|直卡|现货|账号注册|谷歌账号|google\s*账号|rt\s*文件|首登|free号|plus号|pro号|账号|帐号|有\s*rt).{0,24}(?:长效|短效|单次)?接\s*[-_]?\s*(?:码|马|🐴|🐎)/.test(text)
    || /(?:长效|短效|单次)?接\s*[-_]?\s*(?:码|马|🐴|🐎).{0,24}(?:成品|直卡|现货|账号注册|谷歌账号|google\s*账号|rt\s*文件|首登|free号|plus号|pro号|账号|帐号|有\s*rt)/.test(text)
  ) && !/(?:质保不来\s*[-_]?\s*(?:码|马|🐴|🐎)|注册通用|接\s*[-_]?\s*(?:码|马|🐴|🐎)专用|单次接\s*[-_]?\s*(?:码|马|🐴|🐎)|短效\s*[-_]?\s*(?:码|马|🐴|🐎)|包接到|质保接\s*[-_]?\s*(?:码|马|🐴|🐎)成功|接\s*[-_]?\s*(?:码|马|🐴|🐎)成功率|接不到退款|秒接|接\s*[-_]?\s*(?:码|马|🐴|🐎)验证|换号码|无限换号|同一账[号户]|可(?:以)?绑\s*\d+(?:-\d+)?个?号?|[一二两三四\d]绑)/i.test(text);
}

function isSmsServiceProduct(titleOnly, smsMatches, accountStateMatches) {
  return (
    smsMatches.length > 0
    && accountStateMatches.length === 0
    && !isNonCodexPlatformSmsTitle(titleOnly)
    && !hasSmsNegation(titleOnly)
    && hasStrongSmsServiceSignal(titleOnly)
    && !isFinishedAccountSmsMention(titleOnly)
  );
}

function normalizePrice(value) {
  const price = Number.parseFloat(value);
  return Number.isFinite(price) ? price : null;
}

const DEFAULT_PRICE_FLOORS = {
  "codex:pro_5x": 150,
  "codex:pro_20x": 100,
  "gemini:ultra_5x": 150,
  "gemini:ultra_20x": 200,
  "grok:plus": 15,
  "grok:premium": 25,
  "grok:super": 200,
  "grok:ultra": 300,
};

export function isBlockedPrice(price, category, subtype, rules = {}) {
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) return true;
  if (price >= 2000) return true;

  if (category && subtype) {
    const key = `${category}:${subtype}`;
    const floor = rules.priceFloors?.[key] ?? DEFAULT_PRICE_FLOORS[key];
    if (typeof floor === "number" && price < floor) {
      return true;
    }
  }

  return false;
}

export function resolveAcgPrice(raw) {
  const price = normalizePrice(raw.price);
  const userPrice = normalizePrice(raw.user_price);

  if (price !== null && userPrice !== null) {
    // 正常情况下零售价 price >= userPrice（或两者相等）。
    // 若会员价显著大于零售价（例如 2 倍及以上），说明零售标价存在漏输 0 或倒挂失误，优先采纳 user_price
    if (userPrice >= price * 2) {
      return userPrice;
    }
    return price;
  }

  return price ?? userPrice ?? null;
}

function normalizeStockStatus(stockCount, explicitStatus, isSoldOut = false) {
  if (isSoldOut || explicitStatus === "out_of_stock" || stockCount === 0) return "out_of_stock";
  if (explicitStatus === "low_stock") return "low_stock";
  if (explicitStatus === "in_stock") return "in_stock";
  if (typeof stockCount === "number" && stockCount > 0 && stockCount <= 5) return "low_stock";
  if (typeof stockCount === "number" && stockCount > 0) return "in_stock";
  return "unknown";
}

function buildResult(category, subtype, confidence, tags, matchReasons, extra = {}) {
  return {
    brand: category === "grok" ? "grok" : (category === "gemini" ? "gemini" : "codex"),
    category,
    subtype,
    confidence,
    tags: [...new Set(tags)],
    matchReasons,
    ...extra,
  };
}

export function refineCodexPlanSubtype(haystack, subtype, rules = {}) {
  if (subtype === "plus" || subtype === "plus_trial" || subtype === "plus_ready" || subtype === "plus_topup") {
    return { subtype: "plus", parent: "plus", matches: [] };
  }

  if (subtype === "go") {
    return { subtype: "free", parent: "free", matches: [] };
  }

  if (subtype === "pro") {
    const heavyMatches = matchedTerms(haystack, rules.pro20xTerms || []);
    if (heavyMatches.length > 0) {
      return { subtype: "pro_20x", parent: "pro", matches: heavyMatches };
    }
    const standardMatches = matchedTerms(haystack, rules.pro5xTerms || []);
    if (standardMatches.length > 0) {
      return { subtype: "pro_5x", parent: "pro", matches: standardMatches };
    }
    const plusMatches = matchedTerms(haystack, ["plus", "puls"]);
    if (plusMatches.length > 0) {
      return { subtype: "plus", parent: "plus", matches: plusMatches };
    }
    if (matchedTerms(haystack, ["pro"]).length > 0) {
      return { subtype: "pro_5x", parent: "pro", matches: ["pro"] };
    }
    return { subtype: "unknown", parent: "unknown", matches: [] };
  }

  return { subtype, parent: subtype, matches: [] };
}

function finalizeCodexPlanResult(result, haystack, rules) {
  if (!result || result.category !== "codex") return result;
  const refined = refineCodexPlanSubtype(haystack, result.subtype, rules);
  if (refined.subtype === result.subtype) return result;
  const tags = refined.subtype === "unknown"
    ? ["unknown"]
    : [...new Set([refined.parent, refined.subtype, ...(result.tags || [])])];
  return {
    ...result,
    subtype: refined.subtype,
    confidence: refined.subtype === "unknown" ? Math.min(result.confidence, 0.68) : result.confidence,
    tags,
    matchReasons: [
      ...(result.matchReasons || []),
      ...refined.matches.slice(0, 2).map((term) => `命中交付词: ${term}`),
    ],
  };
}

function stripNoiseDurationText(text, noiseTerms = []) {
  let output = text;
  for (const term of noiseTerms) {
    output = output.split(term.toLowerCase()).join(" ");
  }
  return output.replace(/\s+/g, " ").trim();
}

function stripGrokWarrantyNoiseText(text) {
  let output = text;
  output = output.replace(/(?:大概率|大概|只能|只|能|可|保)?\s*活\s*\d+(?:\s*[-~～至到]\s*\d+)?\s*天/gi, " ");
  output = output.replace(/已稳定?\s*\d+\s*天/gi, " ");
  output = output.replace(/(?:成品质保|质保|保)?\s*订阅\s*\d+\s*(?:h|小时|天|周)/gi, " ");
  output = output.replace(/质保\s*(?:订阅)?\s*(?:一|1|两|2)\s*周(?:订阅)?/gi, " ");
  output = output.replace(/(?:成品)?质保\s*\d+\s*(?:h|小时|天)(?:订阅)?/gi, " ");
  output = output.replace(/\d+\s*(?:分钟|小时|h|m|天|周|月|个\s*月)\s*(?:质保|保|售后)/gi, " ");
  output = output.replace(/质保\s*(?:发货\s*)?\d+\s*(?:分钟|小时|h|m|天)(?:内)?(?:首登|激活)?/gi, " ");
  output = output.replace(/保\s*\d+\s*(?:分钟|小时|h|m|天)(?:内)?(?:首登|激活)/gi, " ");
  return output.replace(/\s+/g, " ").trim();
}

function durationMeta(subtype, matches = []) {
  if (subtype === "m1") {
    return { subtype: "m1", durationDays: 30, durationLabel: "1M", matches };
  }
  if (subtype === "m3") {
    return { subtype: "m3", durationDays: 90, durationLabel: "3M", matches };
  }
  if (subtype === "m12" || subtype === "y1") {
    return { subtype: "m12", durationDays: 365, durationLabel: "12M", matches };
  }
  return { subtype: "others", durationDays: null, durationLabel: "Others", matches };
}

function matchGrokDuration(text, durationTerms = {}) {
  const ordered = [
    ["m12", durationTerms.m12 || durationTerms.y1 || []],
    ["m3", durationTerms.m3 || []],
    ["m1", durationTerms.m1 || []],
  ];

  for (const [subtype, terms] of ordered) {
    const matches = matchedTerms(text, terms);
    if (matches.length > 0) {
      return durationMeta(subtype, matches);
    }
  }

  const yearMatch = text.match(/(?:^|[^a-z0-9])(?:(\d+)\s*年|(\d+)\s*(?:个\s*)?年|一年|年卡|(\d+)\s*year|one\s*year)(?=$|[^a-z0-9])/i);
  if (yearMatch) {
    return durationMeta("m12", [yearMatch[0].trim()]);
  }

  const monthMatch = text.match(/(\d+|一|两|二|三|四|五|六|七|八|九|十|十二|半)\s*(?:个\s*)?月/);
  if (monthMatch) {
    const numMap = { "半": 0.5, "一": 1, "两": 2, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10, "十二": 12 };
    const months = numMap[monthMatch[1]] ?? Number(monthMatch[1]);
    if (Number.isFinite(months)) {
      if (months <= 1) return durationMeta("m1", [monthMatch[0]]);
      if (months <= 3) return durationMeta("m3", [monthMatch[0]]);
      if (months > 3) return durationMeta("m12", [monthMatch[0]]);
    }
  }

  const weekMatch = text.match(/(\d+|一|两|二|三|四)\s*(?:个\s*)?周/);
  if (weekMatch) {
    const weekMap = { "一": 1, "两": 2, "二": 2, "三": 3, "四": 4 };
    const weeks = weekMap[weekMatch[1]] ?? Number(weekMatch[1]);
    if (Number.isFinite(weeks)) {
      const days = weeks * 7;
      if (days <= 31) return durationMeta("m1", [weekMatch[0]]);
      if (days <= 90) return durationMeta("m3", [weekMatch[0]]);
      return durationMeta("m12", [weekMatch[0]]);
    }
  }

  const dayMatch = text.match(/(\d+)\s*天/);
  if (dayMatch) {
    const days = Number(dayMatch[1]);
    if (Number.isFinite(days)) {
      if (days <= 31) return durationMeta("m1", [dayMatch[0]]);
      if (days <= 90) return durationMeta("m3", [dayMatch[0]]);
      if (days > 90) return durationMeta("m12", [dayMatch[0]]);
    }
  }

  return { subtype: "others", durationDays: null, durationLabel: "Others", matches: [] };
}

function stripGrokTierNoiseContext(text) {
  return String(text || "")
    .replace(/(?:x\s*[-·/／]?\s*twitter|twitter|x)\s*[-·/／]?\s*premium\+?/gi, " ")
    .replace(/(?:需要|要|用|带|含)?\s*(?:(?:grok|gork|gr0k|g2ok|gro[._/*-]?k?)\s*)?bot\s*(?:请|需)?\s*(?:换|选|拍|购|看|升|升级|转)\s*(?:plus|premium|permium|super|ultra)/gi, " ")
    .replace(/(?:可|自行|自己|如需|支持|适合|用来|用于|专门)\s*(?:用来)?\s*(?:升级|开通|开|充值)\s*(?:(?:grok|gork|gr0k|g2ok|gro[._/*-]?k?)\s*)?(?:plus|premium|permium|super|ultra|会员)/gi, " ")
    .replace(/(?:非|不是|并非|不含|不包含|不带|不支持|没有|无)\s*[-_]?\s*(?:plus|premium|permium|super|ultra|heavy|会员)/gi, " ")
    .replace(/(?:仅限|只限|需要|需|必须|只充|只能充值|适用于?)\s*free\s*(?:账号|帐号|号|状态)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isGrokSharedTitle(titleOnly) {
  const cleaned = String(titleOnly || "").replace(/(?:非|不是|并非|不含|无需|拒绝)\s*(?:拼车|合租|共享)/gi, " ");
  return /拼车|拼团|合租|车位|多人共享|共享号|共享账号|共享帐号/i.test(cleaned);
}

function classifyGrokProduct(titleText, descriptionText, rules) {
  const titleOnly = titleText.toLowerCase();
  const combined = `${titleText} ${descriptionText}`.toLowerCase();

  // 标题未出现 Grok 锚点时直接忽略，避免描述里的 xgrok 域名等误归类。
  const anchorMatches = matchedTerms(titleOnly, rules.grokAnchorTerms || []);
  if (anchorMatches.length === 0) {
    return buildResult("other", "unknown", 0, [], []);
  }

  // 排除词仅校验标题，防止商品详情页提及 Cursor 支持 Claude 或他牌提示导致误杀。
  const exclusionMatches = matchedTerms(titleOnly, rules.grokExclusionTerms || [])
    .filter((term) => {
      if (term === "x premium" || term === "twitter premium") {
        return anchorMatches.length === 0;
      }
      return true;
    });
  if (exclusionMatches.length > 0) {
    return buildResult(
      "other",
      "unknown",
      0,
      [],
      exclusionMatches.slice(0, 2).map((term) => `命中Grok排除词: ${term}`),
    );
  }

  if (/对标\s*(?:super\s*)?g[\s._/-]*r/i.test(titleOnly)) {
    return buildResult("other", "unknown", 0, [], ["命中Grok对标平替排除规则"]);
  }

  // 排除 Grok / Grok Bot 接码与短信验证服务
  const hasGrokSmsService = (
    /(?:短效|长效|单次|\d+次|一次)?接\s*[-_]?\s*(?:码|马|吗|🐴|🐎)|短信接\s*[-_]?\s*(?:码|马|吗|🐴|🐎)|短信验证|手机验证|号码租用|获取验证码|短效验证码|收码/i.test(titleOnly)
    && !/(?:已|未|没|免|无需)接\s*[-_]?\s*(?:码|马|🐴|🐎)/.test(titleOnly)
  );
  if (hasGrokSmsService) {
    return buildResult("other", "unknown", 0, [], ["命中Grok接码服务排除规则"]);
  }

  // 排除多人拼车/合租共享号，保持五档独享/直充比价纯净
  if (isGrokSharedTitle(titleOnly)) {
    return buildResult("other", "unknown", 0, [], ["命中Grok拼车/共享号排除规则"]);
  }

  const cleanedTitleForNoise = stripGrokWarrantyNoiseText(stripNoiseDurationText(titleOnly, rules.grokNoiseDurationTerms || []));
  const cleanedCombinedForNoise = stripGrokWarrantyNoiseText(stripNoiseDurationText(combined, rules.grokNoiseDurationTerms || []));

  const titleDuration = matchGrokDuration(cleanedTitleForNoise, rules.grokDurationTerms || {});
  const combinedDuration = matchGrokDuration(cleanedCombinedForNoise, rules.grokDurationTerms || {});
  const explicitDuration = ["m1", "m3", "m12"].includes(titleDuration.subtype)
    ? titleDuration
    : (["m1", "m3", "m12"].includes(combinedDuration.subtype) ? combinedDuration : null);

  const baseDurationExtra = {
    durationDays: explicitDuration?.durationDays ?? null,
    durationLabel: explicitDuration?.durationLabel ?? null,
  };
  const anchorReasons = anchorMatches.slice(0, 2).map((term) => `命中Grok锚点词: ${term}`);

  const cleanedForTier = stripGrokTierNoiseContext(cleanedTitleForNoise);
  const descLower = String(descriptionText || "").toLowerCase();

  // 1. 明确 Free / 普号 / 白号（无会员普通号、Build 普号）
  const hasExplicitFreeNoun = /普号|普通号|普通账号|普通帐号|白号|无会员|没有会员|福利号|体验号|(?:^|[^a-z0-9])free(?=$|[^a-z0-9])|(?:\bbuild\s*号)/i.test(cleanedForTier);
  if (hasExplicitFreeNoun) {
    const freeMatches = matchedTerms(cleanedForTier, rules.grokFreeTerms || []);
    return buildResult(
      "grok",
      "free",
      0.92,
      ["grok", "free"],
      [
        ...anchorReasons,
        ...(freeMatches.length > 0
          ? freeMatches.slice(0, 2).map((term) => `命中Free词: ${term}`)
          : ["命中Grok普号/白号特征"]),
      ],
      {
        durationDays: null,
        durationLabel: "Free",
      },
    );
  }

  // 2. Ultra（$200/月 · 50x · 原 Heavy）
  const hasUltraTier = /ultra|ulltra|ulrta|heavy|hevey|(?:^|[^a-z0-9])50\s*[x×倍](?=$|[^a-z0-9])|(?:^|[^a-z0-9])(?:\$\s*(?:200|300)|(?:200|300|3000|3600)\s*(?:\$|刀|美金|美元|美刀))(?=$|[^a-z0-9])/i.test(cleanedForTier);
  if (hasUltraTier) {
    const reasons = [...anchorReasons, "命中Grok Ultra(50x/原Heavy)档位特征"];
    if (explicitDuration?.matches?.length) reasons.push(`命中时长: ${explicitDuration.matches[0]}`);
    return buildResult("grok", "ultra", 0.94, ["grok", "ultra"], reasons, baseDurationExtra);
  }

  // 3. 明确新版 Super（$100/月 · 15x）
  const hasExplicitSuperTier = /(?:^|[^a-z0-9])15\s*[x×倍](?=$|[^a-z0-9])|(?:^|[^a-z0-9])(?:\$\s*100|100\s*(?:\$|刀|美金|美元|美刀))(?=$|[^a-z0-9])/i.test(cleanedForTier);
  if (hasExplicitSuperTier) {
    const reasons = [...anchorReasons, "命中Grok Super(15x/$100)档位特征"];
    if (explicitDuration?.matches?.length) reasons.push(`命中时长: ${explicitDuration.matches[0]}`);
    return buildResult("grok", "super", 0.94, ["grok", "super"], reasons, baseDurationExtra);
  }

  // 4. 明确 Premium（$30/月 · 4x · 含旧版 $30 SuperGrok）
  const hasExplicitPremiumTier = /premium|permium|(?:^|[^a-z0-9]|plus)4\s*[x×倍](?=$|[^a-z0-9])|plus\s*[x×]\s*4|(?:^|[^a-z0-9])(?:\$\s*30|30\s*(?:\$|刀|美金|美元|美刀))(?=$|[^a-z0-9])/i.test(cleanedForTier);
  if (hasExplicitPremiumTier) {
    const reasons = [...anchorReasons, "命中Grok Premium(4x/$30)档位特征"];
    if (explicitDuration?.matches?.length) reasons.push(`命中时长: ${explicitDuration.matches[0]}`);
    return buildResult("grok", "premium", 0.94, ["grok", "premium"], reasons, baseDurationExtra);
  }

  // 5. 明确 Plus（$8/月 · 1x · 含旧版 Lite）
  const hasExplicitPlusTier = /(?:^|[^a-z0-9]|grok|gork|gr0k|g2ok|grook|grk|gro)plus(?=$|[^a-z0-9]|\d)|(?:^|[^a-z0-9])(?:puls|lite)(?=$|[^a-z0-9])|(?:^|[^a-z0-9])(?:\$\s*8|8\s*(?:\$|刀|美金|美元|美刀))(?=$|[^a-z0-9])/i.test(cleanedForTier);
  if (hasExplicitPlusTier) {
    const reasons = [...anchorReasons, "命中Grok Plus($8)档位特征"];
    if (explicitDuration?.matches?.length) reasons.push(`命中时长: ${explicitDuration.matches[0]}`);
    return buildResult("grok", "plus", 0.94, ["grok", "plus"], reasons, baseDurationExtra);
  }

  // 6. 仅出现 Super / SuperGrok 时：区分新版 $100 Super 与旧版 $30 SuperGrok（归入 Premium）
  if (/super/i.test(cleanedForTier)) {
    const descHasNewSuper = /(?:^|[^a-z0-9])15\s*[x×倍](?=$|[^a-z0-9])|(?:^|[^a-z0-9])(?:\$\s*100|100\s*(?:\$|刀|美金|美元|美刀))(?=$|[^a-z0-9])|1080p/i.test(descLower);
    const hasLegacy30Super = /旧版|老版|老\s*super|绝版/i.test(`${cleanedForTier} ${descLower}`)
      || /(?:^|[^a-z0-9])(?:\$\s*30|30\s*(?:\$|刀|美金|美元|美刀))(?=$|[^a-z0-9])|(?:^|[^a-z0-9])4\s*[x×倍](?=$|[^a-z0-9])/i.test(descLower);
    const isLegacySuperPrefix = /super\s*g[\s._/-]*r/i.test(cleanedForTier);
    const hasNewBundleSignal = /新版|多合一|三合一|四合一|the x subscription/i.test(`${cleanedForTier} ${descLower}`);

    if (descHasNewSuper || (!hasLegacy30Super && (!isLegacySuperPrefix || hasNewBundleSignal))) {
      const reasons = [...anchorReasons, "命中Grok Super档位特征"];
      if (explicitDuration?.matches?.length) reasons.push(`命中时长: ${explicitDuration.matches[0]}`);
      return buildResult("grok", "super", 0.9, ["grok", "super"], reasons, baseDurationExtra);
    }

    const reasons = [...anchorReasons, "命中旧版SuperGrok(对应Premium)特征"];
    if (explicitDuration?.matches?.length) reasons.push(`命中时长: ${explicitDuration.matches[0]}`);
    return buildResult("grok", "premium", 0.88, ["grok", "premium"], reasons, baseDurationExtra);
  }

  // 7. 普号交付格式兜底（如“gro AI 长效微软邮箱 账密 SSO”，且无付费订阅/代充词）
  const hasPaidSignal = /cdk|代充|直充|官充|官方充值|卡付|卡充|月卡|季卡|年卡|订阅|会员/i.test(cleanedForTier);
  const hasFreeAccountFormat = /build|sso|账密|帐密|微软邮箱|域名邮箱|rt格式|sub2api|console|福利|体验/i.test(cleanedForTier);
  if (!hasPaidSignal && hasFreeAccountFormat) {
    return buildResult(
      "grok",
      "free",
      0.85,
      ["grok", "free"],
      [...anchorReasons, "命中Grok普号交付格式特征"],
      {
        durationDays: null,
        durationLabel: "Free",
      },
    );
  }

  return buildResult("other", "unknown", 0, [], ["未匹配到Grok有效档位特征，丢弃"]);
}

function stripGeminiWarrantyNoiseText(text) {
  let output = text;
  output = output.replace(/(?:大概率|大概|只能|只|能|可|保)?\s*活\s*\d+(?:\s*[-~～至到]\s*\d+)?\s*天/gi, " ");
  output = output.replace(/已稳定?\s*\d+\s*天/gi, " ");
  output = output.replace(/(?:成品质保|质保|保)?\s*订阅\s*\d+\s*(?:h|小时|天|周)/gi, " ");
  output = output.replace(/质保\s*(?:订阅)?\s*(?:一|1|两|2)\s*周(?:订阅)?/gi, " ");
  output = output.replace(/(?:成品)?质保\s*\d+\s*(?:h|小时|天)(?:订阅)?/gi, " ");
  output = output.replace(/\d+\s*(?:分钟|小时|h|m|天|周)\s*(?:质保|保|售后)/gi, " ");
  output = output.replace(/质保\s*(?:发货\s*)?\d+\s*(?:分钟|小时|h|m|天)(?:内)?(?:首登|激活)?/gi, " ");
  output = output.replace(/保\s*\d+\s*(?:分钟|小时|h|m|天)(?:内)?(?:首登|激活)/gi, " ");
  output = output.replace(/\d+\s*小时内包首登/gi, " ");
  output = output.replace(/包首登/gi, " ");
  return output.replace(/\s+/g, " ").trim();
}

function stripGeminiAccountAgeNoiseText(text) {
  return String(text || "")
    .replace(/20\d{2}\s*[-~～至到–—]\s*20\d{2}\s*年?/gi, " ")
    .replace(/(?:^|[^a-z0-9])\d{2}\s*[-~～至到–—]\s*\d{2}\s*年(?:\s*(?:左右)?\s*(?:注册|老号|老邮箱|邮箱|账号|帐号|居多))?/gi, " ")
    .replace(/(?:^|[^a-z0-9])20\d{2}\s*年(?:\s*(?:注册|老号|老邮箱|邮箱|账号|帐号|新号))?/gi, " ")
    .replace(/\d+\s*[-~～至到–—]\s*\d+\s*年\s*(?:左右|以上)?\s*(?:老邮箱|老号|邮箱|账号|帐号)/gi, " ")
    .replace(/(?:半年|一两?年|\d+(?:\.\d+)?\s*年)\s*(?:左右|以上)?\s*(?:老邮箱|老号)/gi, " ")
    .replace(/(?:1[0-2]|[1-9])\s*月\s*(?:\d{1,2}\s*[号日]|开通)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripGeminiUpgradeAndNegationContext(text) {
  return String(text || "")
    .replace(/(?:非|不是|并非|不含|不带|没有|无|不保能薅|能薅)\s*[-_]?\s*(?:pro|ultra|ultar|plus)(?:订阅羊毛|订阅|会员)?/gi, " ")
    .replace(/(?:适合|可用于|用于|可|用来|自行|自己|如需|支持)\s*(?:升级|开通|开|充值|充|冲)\s*(?:pro|ultra|ultar|plus|gemini|5x|20x)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isGeminiVerifyOrToolService(titleOnly) {
  // 0刀卡 / 虚拟绑卡工具 / 纯学生认证（不含会员）
  if (/(?:0|零)\s*刀卡|仅认证|单独学生认证/i.test(titleOnly)) {
    return true;
  }
  // 扫码解决 / 接码 / 短信验证服务（注意排除“登录扫码直接换新”这类真实邮箱质保语）
  if (/扫码解决|代过扫码|过扫码|扫码服务/i.test(titleOnly)) {
    return true;
  }
  // 反重力纯过验证/代过/权限开通服务（非账号成品/普号/白号/邮箱）
  const stripped = titleOnly
    .replace(/只能激活谷歌邮箱|激活谷歌邮箱|需要自行过验证|自行过验证|已过(?:反重力|antigravity)?(?:验证|验|码)/gi, " ");
  const hasVerifyServiceVerb = /(?:自助)?代过|过验证服务|权限开通|反重力激活|antigravity\s*激活|(?:反重力|antigravity)\s*过验证/i.test(stripped);
  const hasAccountOrPlanNoun = /成品|普号|普通号|白号|老号|资格号|资格普号|个人谷歌|gmail邮箱|谷歌邮箱|谷歌账号|google账号|google\s*(?:个人)?邮箱|独享|会员|\bpro\b|ultra|ultar|5\s*[x×倍]|20\s*[x×倍]/i.test(stripped);
  if (hasVerifyServiceVerb && !hasAccountOrPlanNoun) {
    return true;
  }
  return false;
}

function isGeminiFamilyGroupTitle(titleOnly) {
  const familyText = titleOnly.replace(/(?:非|不是|并非|不含|无需|不能加入)\s*家庭组/gi, " ");
  const isWholeGroupSolo = /独享整组|整组独享|车头独享|1人独享|一人独享|家庭组管理员|admin\s*可邀|可邀\s*\d+\s*人/i.test(familyText);
  if (isWholeGroupSolo) return false;
  return /家庭组|拼车|拼团|合租|车位|月席|席位邀请|家庭组席位|家庭组邀请|家庭组位置/i.test(familyText);
}

function durationMetaGemini(subtype, matches = []) {
  if (subtype === "m24") {
    return { subtype: "m24", durationDays: 730, durationLabel: "24M", matches };
  }
  if (subtype === "m18") {
    return { subtype: "m18", durationDays: 540, durationLabel: "18M", matches };
  }
  if (subtype === "m12" || subtype === "y1") {
    return { subtype: "m12", durationDays: 365, durationLabel: "12M", matches };
  }
  if (subtype === "m6") {
    return { subtype: "m6", durationDays: 180, durationLabel: "6M", matches };
  }
  if (subtype === "m3") {
    return { subtype: "m3", durationDays: 90, durationLabel: "3M", matches };
  }
  if (subtype === "m1") {
    return { subtype: "m1", durationDays: 30, durationLabel: "1M", matches };
  }
  return { subtype: "unsupported", durationDays: null, durationLabel: null, matches };
}

function matchGeminiDuration(text, durationTerms = {}) {
  const ordered = [
    ["m24", durationTerms.m24 || []],
    ["m18", durationTerms.m18 || []],
    ["m12", durationTerms.m12 || durationTerms.y1 || []],
    ["m6", durationTerms.m6 || []],
    ["m3", durationTerms.m3 || []],
    ["m1", durationTerms.m1 || []],
  ];

  for (const [subtype, terms] of ordered) {
    const matches = matchedTerms(text, terms);
    if (matches.length > 0) {
      return durationMetaGemini(subtype, matches);
    }
  }

  const explicitM = text.match(/(?:^|[^a-z0-9])(1|2|3|6|12|18|24)\s*m(?=$|[^a-z0-9])/i);
  if (explicitM) {
    const m = explicitM[1];
    if (m === "24") return durationMetaGemini("m24", [explicitM[0].trim()]);
    if (m === "18") return durationMetaGemini("m18", [explicitM[0].trim()]);
    if (m === "12") return durationMetaGemini("m12", [explicitM[0].trim()]);
    if (m === "6") return durationMetaGemini("m6", [explicitM[0].trim()]);
    if (m === "3") return durationMetaGemini("m3", [explicitM[0].trim()]);
    if (m === "2" || m === "1") return durationMetaGemini("m1", [explicitM[0].trim()]);
    return null;
  }

  const yearMatch = text.match(/(?:^|[^a-z0-9])(?:([1-5](?:\.\d+)?)\s*年|一年半|1\.5\s*年|两\s*年|年卡|([1-5])\s*year|one\s*year|two\s*year)(?=$|[^a-z0-9])/i);
  if (yearMatch) {
    if (/两年|2\s*年|2\s*year|two\s*year/i.test(yearMatch[0])) {
      return durationMetaGemini("m24", [yearMatch[0].trim()]);
    }
    if (/一年半|1\.5/i.test(yearMatch[0])) {
      return durationMetaGemini("m18", [yearMatch[0].trim()]);
    }
    if (/半年|0\.5/i.test(yearMatch[0])) {
      return durationMetaGemini("m6", [yearMatch[0].trim()]);
    }
    return durationMetaGemini("m12", [yearMatch[0].trim()]);
  }

  const monthMatch = text.match(/(\d+|一|两|二|三|四|五|六|七|八|九|十|十二|十八|二十四|半)\s*(?:个\s*)?月/);
  if (monthMatch) {
    const numMap = { "半": 0.5, "一": 1, "两": 2, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10, "十二": 12, "十八": 18, "二十四": 24 };
    const months = numMap[monthMatch[1]] ?? Number(monthMatch[1]);
    if (Number.isFinite(months)) {
      if (months >= 24) return durationMetaGemini("m24", [monthMatch[0]]);
      if (months >= 18) return durationMetaGemini("m18", [monthMatch[0]]);
      if (months > 6) return durationMetaGemini("m12", [monthMatch[0]]);
      if (months > 3) return durationMetaGemini("m6", [monthMatch[0]]);
      if (months >= 3) return durationMetaGemini("m3", [monthMatch[0]]);
      if (months > 0) return durationMetaGemini("m1", [monthMatch[0]]);
    }
  }

  const dayMatch = text.match(/(\d+)\s*天/);
  if (dayMatch) {
    const days = Number(dayMatch[1]);
    if (Number.isFinite(days)) {
      if (days >= 700) return durationMetaGemini("m24", [dayMatch[0]]);
      if (days >= 500) return durationMetaGemini("m18", [dayMatch[0]]);
      if (days > 180) return durationMetaGemini("m12", [dayMatch[0]]);
      if (days > 90) return durationMetaGemini("m6", [dayMatch[0]]);
      if (days >= 80) return durationMetaGemini("m3", [dayMatch[0]]);
      if (days >= 25) return durationMetaGemini("m1", [dayMatch[0]]);
    }
  }

  return null;
}

function classifyGeminiProduct(titleText, descriptionText, rules) {
  const titleOnly = titleText.toLowerCase();
  const combined = `${titleText} ${descriptionText}`.toLowerCase();

  const anchorMatches = matchedTerms(titleOnly, rules.geminiAnchorTerms || []);
  if (anchorMatches.length === 0) {
    return buildResult("other", "unknown", 0, [], []);
  }

  const exclusionMatches = matchedTerms(titleOnly, rules.geminiExclusionTerms || []);
  if (exclusionMatches.length > 0) {
    return buildResult(
      "other",
      "unknown",
      0,
      [],
      exclusionMatches.slice(0, 2).map((term) => `命中Gemini排除词: ${term}`),
    );
  }

  // Leonardo / 绘图聚合模型排除
  if (/leonardo|绘图|图片模型/i.test(titleOnly) && !/gemini\s*(?:pro|ultra|1\.5|2|3|4|advanced)/i.test(titleOnly)) {
    return buildResult("other", "unknown", 0, [], ["命中第三方模型聚合商品排除规则"]);
  }

  // 排除 Google/Gemini 接码与短信验证类服务
  const hasGeminiSmsService = (
    /(?:短效|长效|单次|\d+次|一次)?接\s*[-_]?\s*(?:码|马|吗|🐴|🐎)|短信接\s*[-_]?\s*(?:码|马|吗|🐴|🐎)|短信验证|手机验证|号码租用|获取验证码|短效验证码|收码/i.test(titleOnly)
    && !/(?:已|未|没|免|无需)接\s*[-_]?\s*(?:码|马|🐴|🐎)/.test(titleOnly)
  );
  if (hasGeminiSmsService) {
    return buildResult("other", "unknown", 0, [], ["命中Gemini接码服务排除规则"]);
  }

  // 排除 0刀卡、扫码解决、纯学生认证、纯反重力代过验证服务
  if (isGeminiVerifyOrToolService(titleOnly)) {
    return buildResult("other", "unknown", 0, [], ["命中Gemini工具/辅助服务排除规则"]);
  }

  const cleanedTitleForDuration = stripGeminiAccountAgeNoiseText(
    stripGeminiWarrantyNoiseText(stripNoiseDurationText(titleOnly, rules.geminiNoiseDurationTerms || [])),
  );
  const cleanedCombinedForDuration = stripGeminiAccountAgeNoiseText(
    stripGeminiWarrantyNoiseText(stripNoiseDurationText(combined, rules.geminiNoiseDurationTerms || [])),
  );

  let durationInfo = matchGeminiDuration(cleanedTitleForDuration, rules.geminiDurationTerms || {})
    || matchGeminiDuration(cleanedCombinedForDuration, rules.geminiDurationTerms || {});
  if (!durationInfo && /(?:质保|保)\s*(?:订阅)?\s*(?:30\s*天|一个月|1\s*个?月)/i.test(titleOnly)) {
    durationInfo = durationMetaGemini("m1", ["质保30天"]);
  }

  const cleanedForTier = stripGeminiUpgradeAndNegationContext(titleOnly);
  const hasUltra20x = /(?:^|[^a-z0-9]|gemini|ultra|ultar)20\s*[x×倍](?=$|[^a-z0-9])|200\s*(?:刀|美金|美元|\$)|250\s*(?:刀|美金|美元|\$)|30\s*tb|25000\s*积分|45000\s*积分/i.test(cleanedForTier);
  const hasUltra5x = /(?:^|[^a-z0-9]|gemini|ultra|ultar)5\s*[x×倍](?=$|[^a-z0-9])|100\s*(?:刀|美金|美元|\$)|20\s*tb/i.test(cleanedForTier);
  const hasUltraWord = /ultra|ultar/i.test(cleanedForTier);
  const hasProWord = /(?:^|[^a-z0-9])(?:gemini|google\s*ai|antigravity|反重力|3\.1|4\.0|4|2\.5)?\s*pro(?=$|[^a-z])|geminipro|antigravitypro|20\s*(?:刀|美金|美元|\$)|(?:^|[^a-z0-9])[25]\s*tb(?=$|[^a-z0-9])|advanced/i.test(cleanedForTier);
  const hasPlusWord = /(?:^|[^a-z0-9])(?:gemini)?\s*plus(?=$|[^a-z0-9])/i.test(cleanedForTier);

  // 1. 排除纯 Google AI Plus (200GB 非 Pro / 非 Ultra) 档位，防止低价 Plus 链接污染 Pro 榜单
  if (hasPlusWord && !hasProWord && !hasUltraWord && !hasUltra5x && !hasUltra20x) {
    return buildResult("other", "unknown", 0, [], ["命中Gemini Plus非Pro档位排除规则"]);
  }

  const baseDurationExtra = {
    durationDays: durationInfo?.durationDays ?? null,
    durationLabel: durationInfo?.durationLabel ?? null,
  };
  const anchorReasons = anchorMatches.slice(0, 2).map((term) => `命中Gemini锚点词: ${term}`);

  // 2. 家庭组 / 拼车车位（含 Pro 拼车与 Ultra 5x/20x 家庭组月席，不含“非家庭组”与“独享整组/车头独享”）
  if (isGeminiFamilyGroupTitle(titleOnly)) {
    const reasons = [...anchorReasons, "命中家庭组/拼车特征"];
    if (durationInfo?.matches?.length) reasons.push(`命中时长: ${durationInfo.matches[0]}`);
    return buildResult("gemini", "family", 0.92, ["gemini", "family"], reasons, baseDurationExtra);
  }

  // 3. Ultra 20x 独享（200/250 刀 / 30TB / 独享整组 Admin）
  if (hasUltra20x) {
    const reasons = [...anchorReasons, "命中Ultra 20x档位特征"];
    if (durationInfo?.matches?.length) reasons.push(`命中时长: ${durationInfo.matches[0]}`);
    return buildResult("gemini", "ultra_20x", 0.94, ["gemini", "ultra_20x"], reasons, baseDurationExtra);
  }

  // 4. Ultra 5x 独享（100 刀 / 20TB）
  if (hasUltra5x) {
    const reasons = [...anchorReasons, "命中Ultra 5x档位特征"];
    if (durationInfo?.matches?.length) reasons.push(`命中时长: ${durationInfo.matches[0]}`);
    return buildResult("gemini", "ultra_5x", 0.94, ["gemini", "ultra_5x"], reasons, baseDurationExtra);
  }

  // 5. 标题仅标明 Ultra 未标 5x/20x 时，参考描述判断，否则默认归入 Ultra 20x
  if (hasUltraWord) {
    const descHas5x = /(?:^|[^a-z0-9])5\s*[x×倍](?=$|[^a-z0-9])|100\s*(?:刀|美金|美元|\$)|20\s*tb/i.test(descriptionText);
    const descHas20x = /(?:^|[^a-z0-9])20\s*[x×倍](?=$|[^a-z0-9])|200\s*(?:刀|美金|美元|\$)|250\s*(?:刀|美金|美元|\$)|30\s*tb|25000\s*积分/i.test(descriptionText);
    const subtype = (descHas5x && !descHas20x) ? "ultra_5x" : "ultra_20x";
    const reasons = [...anchorReasons, `命中Ultra档位特征(${subtype})`];
    return buildResult("gemini", subtype, 0.9, ["gemini", subtype], reasons, baseDurationExtra);
  }

  // 6. 反重力资格白号 / 带反重力说明的纯 Gmail 账号 -> gemini/gmail
  const hasGmailOrAccountIdentity = /gmail|谷歌邮箱|谷歌账号|谷歌帐号|google账号|google帐号|google\s*(?:个人)?邮箱|谷歌\s*(?:个人)?邮箱/i.test(titleOnly);
  const hasAntigravityAnchor = /antigravity|反重力/i.test(titleOnly);
  const hasWhiteAccountSignal = /普号|普通号|白号|free|无订阅|无会员|资格号|资格普号|不带\s*pro|无\s*pro|不含\s*pro/i.test(titleOnly);
  const hasPaidSubscriptionSignal = /代充|直充|官方充值|自助充值|代开|ios|i0s|cdk|激活链接|兑换链接|优惠链接|订阅|会员|月卡|季卡|年卡/i.test(titleOnly);

  if (!hasProWord) {
    if (hasGmailOrAccountIdentity && !hasPaidSubscriptionSignal && !durationInfo) {
      return buildResult("gemini", "gmail", 0.9, ["gemini", "gmail"], [...anchorReasons, "命中Gmail/反重力白号特征"], {
        durationDays: null,
        durationLabel: "Gmail",
      });
    }
    if (hasAntigravityAnchor && (hasWhiteAccountSignal || (!hasPaidSubscriptionSignal && !durationInfo && /成品号|老号|账号|帐号|已过验证|已过验/.test(titleOnly) && !/gemini\s*4|opus\s*5/i.test(titleOnly)))) {
      return buildResult("gemini", "gmail", 0.9, ["gemini", "gmail"], [...anchorReasons, "命中反重力资格白号特征"], {
        durationDays: null,
        durationLabel: "Gmail",
      });
    }
  }

  // 7. 排除非反重力/非Gmail的纯“普号/体验号（无会员）”
  if (!hasProWord && /普号|普通号|白号|free|体验号|无会员|无订阅/i.test(titleOnly)) {
    return buildResult("other", "unknown", 0, [], ["命中Gemini无会员普号排除规则"]);
  }

  // 8. Gemini Pro 独享（明确带 Pro 或带订阅/代充/兑换链接/时长/模型4交付特征）
  const hasProDeliverySignal = hasProWord
    || Boolean(durationInfo)
    || hasPaidSubscriptionSignal
    || /成品号|成品账号|gemini\s*4|opus\s*5/i.test(titleOnly);

  if (!hasProDeliverySignal) {
    return buildResult("other", "unknown", 0, [], ["未匹配到Gemini有效套餐或交付特征，丢弃"]);
  }

  const reasons = [...anchorReasons, hasProWord ? "命中Gemini Pro档位特征" : "命中Gemini订阅/交付特征"];
  if (durationInfo?.matches?.length) {
    reasons.push(`命中时长: ${durationInfo.matches[0]}`);
  }

  return buildResult("gemini", "pro", 0.9, ["gemini", "pro"], reasons, baseDurationExtra);
}

export function isPureGmailProduct(titleText, descriptionText = "") {
  const title = String(titleText || "").trim();
  const lower = title.toLowerCase();

  // 1. 必须命中 Google / Gmail 身份词或注册老号模式
  const hasGmailIdentity = (
    /gmail|谷歌\s*(?:个人)?邮箱|谷歌账号|谷歌帐号|google账号|google帐号|google账户|google帐户|google\s*(?:个人)?邮箱|谷歌老号|gmail老号|gmail邮箱|谷歌mail|谷歌成品/i.test(lower) ||
    /(?:\d{2}[-_~至到]\d{2}|\d{4})\s*年?\s*(?:左右注册)?\s*(?:gmail|谷歌)/i.test(lower) ||
    /(?:老号|成品老号|邮箱成品).{0,10}(?:gmail|谷歌)/i.test(lower)
  );
  if (!hasGmailIdentity) return false;

  // 2. 接码 / OTP / 扫码解决 / 反重力纯代过验证服务排除
  if (/(?:短效|长效|单次|\d+次|一次)?接\s*[-_]?\s*(?:码|马|吗|🐴|🐎)|一次(?:码|马)|短信接\s*[-_]?\s*(?:码|马|吗|🐴|🐎)|短信验证(?:码|马)?|手机(?:短效)?验证(?:码|马)?|短效验证码|号码租用|获取验证码|扫码短信|扫码解决|otp\s*号码|换号|无限换号|秒接|收码/i.test(lower)) {
    return false;
  }
  if (isGeminiVerifyOrToolService(lower)) {
    return false;
  }

  // 2.5 排除 Apple ID 账号（仅因含“gmail后缀高权重”被误命中）
  if (/(?:(?:^|[^a-z0-9])id\s*账号|可下\s*app|apple\s*id|苹果\s*id)/i.test(lower)
      && !/(?:谷歌\s*(?:个人)?邮箱|谷歌账号|谷歌帐号|google\s*(?:个人)?邮箱|google\s*账号|google\s*帐号)/i.test(lower)) {
    return false;
  }

  // 3. Grok 排除
  if (/(?:^|[^a-z0-9])(grok|gork|gr0k|g2ok|grook|supergrok|g[\s._/-]*r[\s._/-]*[o02][\s._/-]*(?:k|\*)|spacexai)(?=$|[^a-z0-9]|\d)/i.test(lower)) {
    return false;
  }

  // 4. Gemini 订阅会员排除 (具有订阅档位或有效时长)
  const cleanedLower = stripGeminiUpgradeAndNegationContext(lower);
  if (/(?:gemini|双子座|google\s*ai|google\s*one\s*ai|antigravity|反重力)/i.test(lower) && (
      /(?:(?:^|[^a-z0-9]|gemini|antigravity)pro(?=$|[^a-z])|ultra|ultar|(?:^|[^a-z0-9]|gemini|ultra|ultar)(?:5|20)\s*[x×倍]|(?:^|[^a-z0-9])plus(?=$|[^a-z0-9]))/i.test(cleanedLower) ||
      /(?:18\s*个?月|一年半|1\.5\s*年|540\s*天|12\s*个?月|一年|年卡|365\s*天|6\s*个?月|半年|3\s*个?月|季卡|90\s*天|google\s*one\s*5tb|兑换链接|激活链接)/i.test(lower)
  )) {
    return false;
  }

  // 5. 剥离用于说明邮箱用途的修饰词
  const stripped = lower
    .replace(/(?:用于|只用于|专门|专为|支持)?\s*注册\s*(?:g|gpt|chatgpt|openai|plus|puls)\s*(?:专用)?/gi, " ")
    .replace(/(?:可做|可用于|适合做)\s*(?:注册\s*)?(?:codex|claude|gpt|chatgpt|openai)(?:\s*[/／、与和及]\s*(?:codex|claude|gpt|chatgpt|openai))*/gi, " ")
    .replace(/(?:只关注|仅关注)?可不可以注册\s*(?:g|gpt|chatgpt)/gi, " ")
    .replace(/(?:可|自行|自己|如需|支持)?\s*(?:升级|开通|开|充值)\s*(?:plus|puls)/gi, " ")
    .replace(/(?:不含|非|不是|并非|无需|没有|无)\s*[-_]?\s*(?:plus|puls)/gi, " ");

  // 6. 检查剩余文本中是否包含真正的 Codex / Claude 等第三方账号交付物
  const hasCodexCore = (
    /(?:^|[^a-z0-9])(?:codex|chatgpt|openai|claude)(?=$|[^a-z0-9])/i.test(stripped) ||
    /(?:^|[^a-z0-9])g\s*(?:free|plus|pro)(?=$|[^a-z0-9])/i.test(stripped) ||
    /(?:^|[^a-z0-9])(?:plus|puls)(?=$|[^a-z0-9])/i.test(stripped) ||
    /(?:^|[^a-z0-9])(?:free|普号|普通号|普通账号|普通帐号)(?=$|[^a-z0-9])/i.test(stripped) ||
    /(?:^|[^a-z0-9])(?:5x|20x|5倍|20倍)(?=$|[^a-z0-9])/i.test(stripped) ||
    Boolean(matchFreeUpgradePurpose(lower)) ||
    /team|k12|cpa|rt\s*文件|openai账号|openai普通账号/i.test(stripped)
  );

  if (hasCodexCore) {
    return false;
  }

  return true;
}

export function classifyGmailProduct(titleText, descriptionText = "", rules = {}) {
  if (!isPureGmailProduct(titleText, descriptionText)) {
    return buildResult("other", "unknown", 0, [], []);
  }

  const titleOnly = titleText.toLowerCase();
  const matched = (rules.geminiGmailTerms || [
    "gmail",
    "谷歌邮箱",
    "谷歌账号",
    "谷歌帐号",
    "google账号",
    "google帐号",
    "google账户",
    "google帐户",
    "google 邮箱",
    "google邮箱",
    "谷歌老号",
    "gmail老号",
    "gmail邮箱",
    "谷歌mail",
    "谷歌成品老号",
    "谷歌邮箱成品",
    "谷歌邮箱成品老号",
    "邮箱成品",
  ]).filter((t) => titleOnly.includes(t));

  const reasons = matched.length > 0
    ? matched.slice(0, 2).map((m) => `命中Gmail/Google账号特征: ${m}`)
    : ["命中Gmail/Google老号命名模式"];

  return buildResult(
    "gemini",
    "gmail",
    0.9,
    ["gemini", "gmail"],
    reasons,
    {
      durationDays: null,
      durationLabel: "Gmail",
    },
  );
}

function classifyCodexProduct(titleText, descriptionText, rules, precomputed = null) {
  const titleOnly = precomputed ? precomputed.titleOnly : titleText.toLowerCase();
  const titleExclusionMatches = precomputed?.titleExclusionCleared
    ? []
    : matchedTerms(titleOnly, rules.titleExclusionTerms || []);
  if (titleExclusionMatches.length > 0) {
    return buildResult(
      "other",
      "unknown",
      0,
      [],
      titleExclusionMatches.slice(0, 2).map((term) => `命中标题排除词: ${term}`),
    );
  }

  const combined = precomputed ? precomputed.combined : `${titleText} ${descriptionText}`.toLowerCase();
  const exclusionMatches = matchedTerms(combined, rules.exclusionTerms || []);
  if (exclusionMatches.length > 0) {
    return buildResult(
      "other",
      "unknown",
      0,
      [],
      exclusionMatches.slice(0, 2).map((term) => `命中排除词: ${term}`),
    );
  }

  const anchorMatches = precomputed ? precomputed.anchorMatches : matchedTerms(combined, rules.anchorTerms || []);
  const freeUpgradePurposeMatch = matchFreeUpgradePurpose(titleOnly);
  const titleNonPlusMatch = matchNonPlusNegation(titleOnly);
  let nonPlusNegationMatch = titleNonPlusMatch;
  if (!nonPlusNegationMatch && descriptionText && /(?:plus|puls)/i.test(descriptionText)) {
    nonPlusNegationMatch = matchNonPlusNegation(stripHypotheticalPlusContext(descriptionText));
  }
  const freeTitleHintMatch = Boolean(freeUpgradePurposeMatch || nonPlusNegationMatch);

  if (anchorMatches.length === 0 && !freeTitleHintMatch) {
    return buildResult("other", "unknown", 0, [], []);
  }

  const titleAccountStateMatches = matchedTerms(titleOnly, rules.accountStateTerms || []);
  const smsMatches = matchedTerms(titleOnly, rules.smsServiceTerms || []);

  if (
    smsMatches.length > 0
    && titleAccountStateMatches.length === 0
    && !hasSmsNegation(titleOnly)
    && !isFinishedAccountSmsMention(titleOnly)
    && isNonCodexPlatformSmsTitle(titleOnly)
  ) {
    return buildResult("other", "unknown", 0, [], ["命中非Codex平台接码排除规则"]);
  }

  if (isSmsServiceProduct(titleOnly, smsMatches, titleAccountStateMatches)) {
    return buildResult(
      "sms",
      rules.smsSubtype || "codex_sms",
      0.95,
      ["codex", "sms"],
      smsMatches.slice(0, 2).map((term) => `命中接码服务词: ${term}`),
    );
  }

  const subtypeTitleOnly = stripPlanPrerequisiteContext(stripTeamWarningContext(stripPlusUpgradeContext(titleOnly)));
  const rawExplicitTitleSubtype = explicitPlanSubtype(subtypeTitleOnly, rules.subtypeTerms, rules);
  const explicitTitleSubtype = (freeTitleHintMatch && rawExplicitTitleSubtype !== "pro")
    ? "free"
    : rawExplicitTitleSubtype;
  const titleOnlySubtype = (freeTitleHintMatch && rawExplicitTitleSubtype !== "pro")
    ? "free"
    : firstMatchedSubtype(subtypeTitleOnly, rules.titleSubtypeTerms);
  // 明确 free/plus/pro 优先于 titleSubtypeTerms 里的次要词（如 team）。
  const titleSubtype = explicitTitleSubtype !== "unknown"
    ? explicitTitleSubtype
    : (titleOnlySubtype !== "unknown"
      ? titleOnlySubtype
      : firstMatchedSubtype(subtypeTitleOnly, rules.subtypeTerms));

  if (["free", "plus", "pro", "go"].includes(titleSubtype)) {
    const reasons = [
      ...(freeUpgradePurposeMatch ? [`命中Free用途词: ${freeUpgradePurposeMatch}`] : []),
      ...(nonPlusNegationMatch ? [`命中非Plus词: ${nonPlusNegationMatch}`] : []),
      ...anchorMatches.slice(0, 2).map((term) => `命中Codex锚点词: ${term}`),
      ...matchedTerms(subtypeTitleOnly, titleReasonTermsForSubtype(rules, titleSubtype)).slice(0, 2).map((term) => `命中套餐词: ${term}`),
    ];
    return buildResult("codex", titleSubtype, 0.9, [titleSubtype], reasons);
  }

  if (smsMatches.length > 0 && titleAccountStateMatches.length === 0 && !isNonCodexPlatformSmsTitle(titleOnly) && !hasSmsNegation(titleOnly) && !isFinishedAccountSmsMention(titleOnly)) {
    return buildResult(
      "sms",
      rules.smsSubtype || "codex_sms",
      0.95,
      ["codex", "sms"],
      smsMatches.slice(0, 2).map((term) => `命中接码服务词: ${term}`),
    );
  }

  const subtypeCombined = stripPlanPrerequisiteContext(stripTeamWarningContext(stripPlusUpgradeContext(combined)));
  const subtype = firstMatchedSubtype(subtypeCombined, rules.subtypeTerms);
  const accountStateMatches = matchedTerms(combined, rules.accountStateTerms || []);
  const codexMatches = matchedTerms(combined, rules.codexTerms || []);
  const reasons = [
    ...anchorMatches.slice(0, 2).map((term) => `命中Codex锚点词: ${term}`),
    ...codexMatches.filter((term) => !anchorMatches.includes(term)).slice(0, 2).map((term) => `命中Codex相关词: ${term}`),
    ...accountStateMatches.slice(0, 2).map((term) => `命中账号状态词: ${term}`),
  ];
  return buildResult("codex", subtype, subtype === "unknown" ? 0.68 : 0.86, [subtype], reasons);
}

const manualMatchTextCache = new Map();

function normalizeManualMatchText(str) {
  const raw = typeof str === "string" ? str : String(str || "");
  let cached = manualMatchTextCache.get(raw);
  if (cached === undefined) {
    cached = raw.replace(/\s+/g, " ").trim().toLowerCase();
    if (manualMatchTextCache.size >= 4096) manualMatchTextCache.clear();
    manualMatchTextCache.set(raw, cached);
  }
  return cached;
}

const manualOverrideIndexCache = new WeakMap();

function buildManualOverrideResult(category, subtype, entryObj, target) {
  if (category === "other") {
    return buildResult(
      "other",
      subtype || "unknown",
      0,
      [],
      [entryObj?.reason || `命中手工维护排除名单: ${target}`],
    );
  }

  const brand = entryObj?.brand || (category === "grok" ? "grok" : (category === "gemini" ? "gemini" : "codex"));
  const tags = entryObj?.tags || (category === "codex" ? [subtype] : (category === "sms" ? ["codex", "sms"] : [category, subtype]));
  let durationDays = entryObj?.durationDays ?? null;
  let durationLabel = entryObj?.durationLabel ?? null;

  if (durationDays == null && durationLabel == null) {
    if (category === "gemini") {
      if (subtype === "gmail") { durationDays = null; durationLabel = "Gmail"; }
      else if (subtype === "m3" || subtype === "m1") { durationDays = 90; durationLabel = "3M"; }
      else if (subtype === "m6") { durationDays = 180; durationLabel = "6M"; }
      else if (subtype === "m12") { durationDays = 365; durationLabel = "12M"; }
      else if (subtype === "m24" || subtype === "m18") { durationDays = 730; durationLabel = "24M"; }
    } else if (category === "grok") {
      if (subtype === "free") { durationDays = null; durationLabel = "Free"; }
      else if (subtype === "m1") { durationDays = 30; durationLabel = "1M"; }
      else if (subtype === "m3") { durationDays = 90; durationLabel = "3M"; }
      else if (subtype === "m12") { durationDays = 365; durationLabel = "12M"; }
    }
  }

  return buildResult(
    category,
    subtype,
    entryObj?.confidence ?? 1.0,
    tags,
    [entryObj?.reason || `命中手工维护白名单: ${category}/${subtype}`],
    {
      brand,
      durationDays,
      durationLabel,
      ...(entryObj?.bypassPriceFloor ? { bypassPriceFloor: true } : {}),
    },
  );
}

function cloneOverrideResult(result) {
  return {
    ...result,
    tags: [...result.tags],
    matchReasons: [...result.matchReasons],
  };
}

function getManualOverrideIndex(manualOverrides) {
  let index = manualOverrideIndexCache.get(manualOverrides);
  if (index) return index;

  const byTitle = new Map();
  const byId = new Map();
  const byExactUrl = new Map();
  const urlRules = [];
  let order = 0;

  // 手工排除黑名单 (other) 始终优先于各类白名单，避免同商品冲突时排除失效
  const orderedCategories = [
    ...(manualOverrides.other ? ["other"] : []),
    ...Object.keys(manualOverrides).filter((key) => key !== "other"),
  ];

  for (const category of orderedCategories) {
    const subtypes = manualOverrides[category];
    if (!subtypes || typeof subtypes !== "object") continue;
    for (const [subtype, entries] of Object.entries(subtypes)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (!entry) continue;
        const entryObj = typeof entry === "object" ? entry : null;
        const target = typeof entry === "string" ? entry : (entryObj?.title || entryObj?.url || entryObj?.id || "");
        const compiled = {
          order: order++,
          result: buildManualOverrideResult(category, subtype, entryObj, target),
        };

        if (typeof entry === "string") {
          const normTarget = normalizeManualMatchText(entry);
          if (normTarget && !byTitle.has(normTarget)) {
            byTitle.set(normTarget, compiled);
          }
          if (!byId.has(entry)) {
            byId.set(entry, compiled);
          }
          if (!byExactUrl.has(entry)) {
            byExactUrl.set(entry, compiled);
          }
          if (entry && !/\s/.test(entry)) {
            urlRules.push({ pattern: entry, compiled });
          }
        } else if (entryObj) {
          if (entryObj.title) {
            const normTitle = normalizeManualMatchText(entryObj.title);
            if (normTitle && !byTitle.has(normTitle)) {
              byTitle.set(normTitle, compiled);
            }
          }
          if (entryObj.id && !byId.has(entryObj.id)) {
            byId.set(entryObj.id, compiled);
          }
          if (entryObj.url) {
            if (!byExactUrl.has(entryObj.url)) {
              byExactUrl.set(entryObj.url, compiled);
            }
            urlRules.push({ pattern: entryObj.url, compiled });
          }
        }
      }
    }
  }

  index = { byTitle, byId, byExactUrl, urlRules };
  manualOverrideIndexCache.set(manualOverrides, index);
  return index;
}

export function matchManualOverride(title, rules = {}, context = {}, precomputedTitleText = null) {
  const manualOverrides = rules?.manualOverrides;
  if (!manualOverrides || typeof manualOverrides !== "object") return null;

  const index = getManualOverrideIndex(manualOverrides);
  const titleText = precomputedTitleText !== null ? precomputedTitleText : stripHtml(title);
  const normalizedTitle = normalizeManualMatchText(titleText);
  const url = context?.url ? String(context.url).trim() : "";
  const id = context?.id ? String(context.id).trim() : "";

  let best = null;
  if (normalizedTitle) {
    const titleMatch = index.byTitle.get(normalizedTitle);
    if (titleMatch) best = titleMatch;
  }

  if (id) {
    const idMatch = index.byId.get(id);
    if (idMatch && (!best || idMatch.order < best.order)) {
      best = idMatch;
    }
  }

  if (url) {
    const exactUrlMatch = index.byExactUrl.get(url);
    if (exactUrlMatch && (!best || exactUrlMatch.order < best.order)) {
      best = exactUrlMatch;
    }
    const rulesList = index.urlRules;
    for (let i = 0; i < rulesList.length; i += 1) {
      const rule = rulesList[i];
      if (best && rule.compiled.order >= best.order) break;
      if (url.includes(rule.pattern)) {
        best = rule.compiled;
        break;
      }
    }
  }

  return best ? cloneOverrideResult(best.result) : null;
}

export function classifyProduct(title, description = "", rules = {}, context = {}) {
  const titleText = stripHtml(title);
  const manualResult = matchManualOverride(title, rules, context, titleText);
  if (manualResult) {
    return manualResult;
  }

  const titleOnly = titleText.toLowerCase();
  // Grok / Gemini 只看标题锚点，防止描述链接/域名把无关商品拉进分类。
  const hasGrokAnchor = hasAnyNormalizedTerm(titleOnly, rules.grokAnchorTerms || []);
  const hasGeminiAnchor = hasAnyNormalizedTerm(titleOnly, rules.geminiAnchorTerms || []);
  // Grok 新版官方套餐为 Grok + X + Cursor 多合一订阅，标题同时含 Grok 锚点且不以 Cursor 开头时豁免 cursor 标题排除词。
  const allowGrokCursorBundle = hasGrokAnchor && !/^\s*[【\[(（🔥\s]*cursor\b/i.test(titleOnly);
  const rawTitleExclusionMatches = matchedTerms(titleOnly, rules.titleExclusionTerms || []);
  const cursorExemptedForGrok = allowGrokCursorBundle && rawTitleExclusionMatches.includes("cursor");
  const titleExclusionMatches = cursorExemptedForGrok
    ? rawTitleExclusionMatches.filter((term) => term !== "cursor")
    : rawTitleExclusionMatches;
  if (titleExclusionMatches.length > 0) {
    return buildResult(
      "other",
      "unknown",
      0,
      [],
      titleExclusionMatches.slice(0, 2).map((term) => `命中标题排除词: ${term}`),
    );
  }

  if (isTutorialProduct(titleText)) {
    return buildResult(
      "other",
      "unknown",
      0,
      [],
      ["命中教程商品排除规则"],
    );
  }

  if (isCreditQuotaProduct(titleText)) {
    return buildResult(
      "other",
      "unknown",
      0,
      [],
      ["命中额度充值商品排除规则"],
    );
  }

  const descriptionText = stripHtml(description);
  let combined = null;
  let codexAnchorMatches = null;
  const getCombined = () => {
    if (combined === null) combined = `${titleText} ${descriptionText}`.toLowerCase();
    return combined;
  };
  const getCodexAnchors = () => {
    if (codexAnchorMatches === null) {
      codexAnchorMatches = matchedTerms(getCombined(), rules.anchorTerms || []);
    }
    return codexAnchorMatches;
  };

  if (hasGrokAnchor) {
    const grokResult = classifyGrokProduct(titleText, descriptionText, rules);
    if (grokResult.category !== "other") return grokResult;
    if (cursorExemptedForGrok || (getCodexAnchors().length === 0 && !hasGeminiAnchor)) return grokResult;
  }

  if (hasGeminiAnchor) {
    const geminiResult = classifyGeminiProduct(titleText, descriptionText, rules);
    if (geminiResult.category !== "other") return geminiResult;
    if (getCodexAnchors().length === 0) return geminiResult;
  }

  const gmailResult = classifyGmailProduct(titleText, descriptionText, rules);
  if (gmailResult.category !== "other") {
    return gmailResult;
  }

  return finalizeCodexPlanResult(
    classifyCodexProduct(titleText, descriptionText, rules, {
      titleOnly,
      combined: getCombined(),
      titleExclusionCleared: true,
      anchorMatches: getCodexAnchors(),
    }),
    titleOnly,
    rules,
  );
}

function withCommonFields(raw, source, rules, fields) {
  const safeSourceUrl = sanitizeHttpUrl(source?.url);
  const safeFieldUrl = sanitizeHttpUrl(fields.url);
  const isBareMotherSite = !safeFieldUrl || /^https?:\/\/[^\/]+\/?$/i.test(safeFieldUrl);
  const url = isBareMotherSite ? safeSourceUrl : safeFieldUrl;
  if (!url) return null;

  const classification = classifyProduct(fields.title, fields.descriptionText, rules, {
    url,
    id: `${source.id || source.name}:${fields.sourceProductId}`,
  });
  if (classification.category === "other") return null;
  const price = normalizePrice(fields.price);
  if (!classification.bypassPriceFloor && isBlockedPrice(price, classification.category, classification.subtype, rules)) return null;

  return {
    id: `${source.id || source.name}:${fields.sourceProductId}`,
    brand: classification.brand || (classification.category === "grok" ? "grok" : (classification.category === "gemini" ? "gemini" : "codex")),
    category: classification.category,
    subtype: classification.subtype,
    confidence: classification.confidence,
    tags: classification.tags,
    matchReasons: classification.matchReasons,
    durationDays: classification.durationDays ?? null,
    durationLabel: classification.durationLabel || null,
    title: fields.title,
    price,
    currency: "CNY",
    stockStatus: normalizeStockStatus(fields.stockCount, fields.stockStatus, fields.isSoldOut),
    stockCount: typeof fields.stockCount === "number" ? fields.stockCount : null,
    url,
    sourceId: source.id || null,
    sourceName: source.name,
    sourceUrl: safeSourceUrl,
    sourceAdapter: source.adapter,
    sourceCategory: fields.sourceCategory || "",
    descriptionText: stripHtml(fields.descriptionText).slice(0, 300),
    raw: fields.raw,
  };
}

export function normalizeLdxpProduct(raw, source, rules) {
  const safeSourceUrl = sanitizeHttpUrl(source?.url);
  if (!safeSourceUrl) return null;
  const base = new URL(safeSourceUrl);
  const rawLinkUrl = raw.link ? sanitizeHttpUrl(new URL(raw.link, base).href) : null;
  const fallbackKeyUrl = raw.goods_key ? sanitizeHttpUrl(new URL(`/item/${raw.goods_key}`, base).href) : null;
  const url = rawLinkUrl || fallbackKeyUrl || safeSourceUrl;
  const stockCount = Number(raw.extend?.stock_count);

  return withCommonFields(raw, source, rules, {
    sourceProductId: raw.goods_key || raw.id || raw.link || raw.name,
    title: raw.name,
    descriptionText: raw.description,
    price: raw.price,
    stockCount: Number.isFinite(stockCount) ? stockCount : null,
    url,
    sourceCategory: raw.category?.name,
    raw: {
      goodsType: raw.goods_type,
      goodsKey: raw.goods_key,
      category: raw.category?.name,
    },
  });
}

export function normalizeAcgProduct(raw, source, rules) {
  const safeSourceUrl = sanitizeHttpUrl(source?.url);
  if (!safeSourceUrl) return null;
  const base = new URL(safeSourceUrl);
  const stockCount = Number(raw.stock);
  const isSoldOut = raw.stock_state === 0 || raw.stock === "已售罄" || stockCount === 0;
  const stockStatus = isSoldOut
    ? "out_of_stock"
    : raw.stock_state === 1 || raw.stock === "即将售罄"
      ? "low_stock"
      : raw.stock_state >= 2 || ["一般", "充足", "非常多"].includes(raw.stock)
        ? "in_stock"
        : undefined;

  return withCommonFields(raw, source, rules, {
    sourceProductId: raw.id,
    title: raw.name,
    descriptionText: raw.description || "",
    price: resolveAcgPrice(raw),
    stockCount: Number.isFinite(stockCount) ? stockCount : null,
    stockStatus,
    isSoldOut,
    url: new URL(`/item/${raw.id}`, base).href,
    sourceCategory: raw.category?.name,
    raw: {
      id: raw.id,
      categoryId: raw.category_id,
      category: raw.category?.name,
      deliveryWay: raw.delivery_way,
      stockState: raw.stock_state,
    },
  });
}

export function normalizeDujiaoProduct(raw, source, rules) {
  const safeSourceUrl = sanitizeHttpUrl(source?.url);
  if (!safeSourceUrl) return null;
  const base = new URL(safeSourceUrl);
  const title = textOf(raw.title || raw.name);
  const descriptionText = `${textOf(raw.description)} ${stripHtml(raw.content)}`.trim();
  const rawStock = (Number(raw.auto_stock_available) || 0) + (Number(raw.manual_stock_available) || 0);
  const directStock = raw.stock ?? raw.stock_count;
  const stockCount = Number(directStock != null ? directStock : (rawStock > 0 ? rawStock : (raw.auto_stock_available ?? raw.manual_stock_available)));
  const price = raw.price_amount ?? raw.price;
  const isSoldOut = raw.is_sold_out === true || raw.stock_status === "out_of_stock" || raw.status === "out_of_stock" || stockCount === 0;
  const stockStatus = raw.stock_status || raw.status;

  return withCommonFields(raw, source, rules, {
    sourceProductId: raw.id || raw.slug,
    title,
    descriptionText,
    price,
    stockCount: Number.isFinite(stockCount) ? stockCount : null,
    stockStatus,
    isSoldOut,
    url: new URL(`/products/${raw.slug || raw.id}`, base).href,
    sourceCategory: textOf(raw.category?.name || raw.category_label || raw.category),
    raw: {
      id: raw.id,
      slug: raw.slug,
      category: textOf(raw.category?.name || raw.category_label || raw.category),
    },
  });
}

export function normalizeDujiaoProducts(raw, source, rules) {
  const activeSkus = Array.isArray(raw?.skus)
    ? raw.skus.filter((sku) => sku && sku.is_active !== false)
    : [];
  if (activeSkus.length > 1) {
    const baseTitle = textOf(raw.title || raw.name);
    const baseTitleLower = stripHtml(baseTitle).toLowerCase();
    if (hasAnyNormalizedTerm(baseTitleLower, rules?.grokAnchorTerms || [])) {
      const skuItems = activeSkus
        .map((sku) => {
          const specLabel = textOf(sku.spec_values) || sku.sku_code || String(sku.id || "");
          const skuCode = sku.sku_code || sku.id || specLabel;
          const hasAuto = sku.auto_stock_available != null && Number.isFinite(Number(sku.auto_stock_available));
          const hasManual = sku.manual_stock_total != null && Number.isFinite(Number(sku.manual_stock_total));
          const autoStock = hasAuto ? Math.max(0, Number(sku.auto_stock_available)) : 0;
          const manualStock = hasManual ? Math.max(0, Number(sku.manual_stock_total) - Number(sku.manual_stock_sold || 0)) : 0;
          const stockKnown = hasAuto || hasManual;
          const skuStock = autoStock + manualStock;
          const skuRaw = {
            ...raw,
            id: `${raw.id || raw.slug}:${skuCode}`,
            slug: raw.slug || raw.id,
            title: specLabel ? `${baseTitle} (${specLabel})` : baseTitle,
            content: "",
            price_amount: sku.price_amount ?? raw.price_amount ?? raw.price,
            stock: stockKnown ? skuStock : undefined,
            is_sold_out: stockKnown ? skuStock <= 0 : raw.is_sold_out,
            stock_status: stockKnown ? (skuStock <= 0 ? "out_of_stock" : skuStock <= 5 ? "low_stock" : "in_stock") : raw.stock_status,
          };
          return normalizeDujiaoProduct(skuRaw, source, rules);
        })
        .filter(Boolean);
      const distinctGrokSubtypes = new Set(skuItems.filter((item) => item.category === "grok").map((item) => item.subtype));
      if (distinctGrokSubtypes.size > 1) {
        return skuItems;
      }
    }
  }

  const single = normalizeDujiaoProduct(raw, source, rules);
  return single ? [single] : [];
}

export function normalize16688Product(raw, source, rules, categoryMap = new Map()) {
  const safeSourceUrl = sanitizeHttpUrl(source?.url);
  if (!safeSourceUrl) return null;
  const base = new URL(safeSourceUrl);
  const stockCount = Number(raw.stock_available_quantity);
  const categoryName = categoryMap instanceof Map
    ? (categoryMap.get(raw.goods_category_no) || "")
    : (categoryMap && Object.hasOwn(categoryMap, raw.goods_category_no) ? categoryMap[raw.goods_category_no] : "");
  const url = raw.goods_no ? new URL(`/goods/${raw.goods_no}`, base).href : safeSourceUrl;

  return withCommonFields(raw, source, rules, {
    sourceProductId: raw.goods_no || raw.id || raw.name,
    title: raw.name,
    descriptionText: raw.description || "",
    price: raw.price,
    stockCount: Number.isFinite(stockCount) ? stockCount : null,
    stockStatus: raw.stock_available_status,
    url,
    sourceCategory: categoryName,
    raw: {
      goodsNo: raw.goods_no,
      categoryNo: raw.goods_category_no,
      categoryName,
      stockStatus: raw.stock_available_status,
    },
  });
}

export function sortProductsForDisplay(items) {
  const stockRank = { in_stock: 0, low_stock: 0, unknown: 1, out_of_stock: 2 };
  return [...items].sort((a, b) => {
    const stockDiff = (stockRank[a.stockStatus] ?? 1) - (stockRank[b.stockStatus] ?? 1);
    if (stockDiff !== 0) return stockDiff;
    return (a.price ?? Number.POSITIVE_INFINITY) - (b.price ?? Number.POSITIVE_INFINITY);
  });
}
