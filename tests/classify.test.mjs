import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  classifyProduct,
  isBlockedPrice,
  isCreditQuotaProduct,
  isTutorialProduct,
  matchManualOverride,
  normalize16688Product,
  normalizeAcgProduct,
  normalizeDujiaoProduct,
  normalizeDujiaoProducts,
  normalizeLdxpProduct,
  refineCodexPlanSubtype,
  resolveAcgPrice,
  sortProductsForDisplay,
} from "../src/cleaning.mjs";

const root = new URL("../", import.meta.url);
const rules = JSON.parse(await readFile(new URL("data/rules.json", root), "utf8"));
let productsData = null;
try {
  productsData = JSON.parse(await readFile(new URL("data/products.json", root), "utf8"));
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}

assert.deepEqual(
  classifyProduct("Codex接码 ( 美区 ) 单次接码", "只能用于codex登录", rules),
  {
    brand: "codex",
    category: "sms",
    subtype: "codex_sms",
    confidence: 0.95,
    tags: ["codex", "sms"],
    matchReasons: ["命中接码服务词: codex接码", "命中接码服务词: 单次接码"],
  },
);
assert.equal(
  classifyProduct("Codex接码 ( 美区 ) 单次接码", "适用于Free/Plus/Pro接码", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("codex接码，美国实卡（一般可绑3个号）", "此商品为Codex接码额度卡，适用于Free/Plus/Pro接码", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("Gpt短效码🔥包接到", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("Gpt短效码🔥包接到", "", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("【请看店铺公告】美国长效接码codex 注册通用🔥1-10天【质保不来码】PLUS", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("【请看店铺公告】美国长效接码codex 注册通用🔥1-10天【质保不来码】PLUS", "", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("美国实卡长效接码codex绑定注册通用🔥20-30天【质保不来码】PLUS接码codex接码", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("美国实卡长效接马codex绑定注册通用🔥20-30天【质保不来马】PLUS接马codex接马", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("CDK 美国实卡codex 单次接马 可以api对接 自动化codex绑定 PLUS接马codex接马", "注意注意：这是单次的 直接绑定可以下载josn 发货格式：CDK 兑换地址： https://cdk.sms688.cc/ 多号码自动轮换 绑定成功可以直接导出json文件 看清楚这是单次绑定 CDK发货 兑换网站兑换 如遇库存不足，需要大量可以联系客服。", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("CDK 美国实卡codex 单次接马 可以api对接 自动化codex绑定 PLUS接马codex接马", "", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("【高质量】Plus/codex接马 短效接马 美区（美卡百分百接马）源头可对接", "万号真实成功率94%！！！ 没有验证码之前不会过期不会失效 全自动发卡取码系统，拍下发送卡密和兑换地址，自助操作即可，无需人工 Codex接码，美区，100%一次通过✅", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("【高质量】Plus/codex接马 短效接马 美区（美卡百分百接马）源头可对接", "", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("ChatG plus Codex 接马 【单次接马】【智利】", "单次接码 看清楚 在下单 无售后", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("ChatG plus Codex 接马 【单次接马】【智利】", "", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("CDK 美国实卡codex 10次接马 可以api对接 自动化codex绑定 PLUS接马codex接马", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("CDK 美国实卡codex 10次接马 可以api对接 自动化codex绑定 PLUS接马codex接马", "", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("🗽秒接 无限换号码【五天】Codex🇺🇸手机接马验证（秒接 接不到退款 五天可接两次同一账号）", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("🗽秒接 无限换号码【五天】Codex🇺🇸手机接马验证（秒接 接不到退款 五天可接两次同一账号）", "", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("🗽秒接 无限换号码【五天】Codex🇺🇸手机接马验证（秒接 接不到退款 五天可接两次同一账", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("🗽秒接 无限换号码【五天】Codex🇺🇸手机接马验证（秒接 接不到退款 五天可接两次同一账", "", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("云自营👑Plus｜美区Codex接-码｜AI_云顶👑客户专用｜其他客户请勿拍！！！", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("云自营👑Plus｜美区Codex接-码｜AI_云顶👑客户专用｜其他客户请勿拍！！！", "", rules).subtype,
  "codex_sms",
);
{
  const rulesWithoutSmsManual = {
    ...rules,
    manualOverrides: {
      ...rules.manualOverrides,
      sms: { codex_sms: [] },
    },
  };
  assert.equal(
    classifyProduct("云自营👑Plus｜美区Codex接-码｜无直录测试", "", rulesWithoutSmsManual).category,
    "sms",
  );
  assert.equal(
    classifyProduct("云自营👑Plus｜美区Codex接-码｜无直录测试", "", rulesWithoutSmsManual).subtype,
    "codex_sms",
  );
  assert.equal(
    classifyProduct("G Free| 双-接-码+RT| 可用codex", "", rulesWithoutSmsManual).category,
    "codex",
  );
  assert.equal(
    classifyProduct("G Free| 双-接-码+RT| 可用codex", "", rulesWithoutSmsManual).subtype,
    "free",
  );
  assert.equal(
    classifyProduct("Gpt Free（codex已-接-码 | 高额度 | 刷新RT）", "", rulesWithoutSmsManual).subtype,
    "free",
  );
}
assert.equal(
  classifyProduct("G接马free号 有RT，附送微软长效邮箱", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("G接马free号 有RT，附送微软长效邮箱", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("【福利价】GPT Plus（直卡渠道）| 美区长效接码 | 谷歌账号家宽IP注册", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("【福利价】GPT Plus（直卡渠道）| 美区长效接码 | 谷歌账号家宽IP注册", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("【福利价】GPT Plus（直卡渠道）| 美区长效接马 | 谷歌账号家宽IP注册", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("【福利价】GPT Plus（直卡渠道）| 美区长效接马 | 谷歌账号家宽IP注册", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("谷歌账号注册的ChatGPT Plus｜已使用美区实卡长效接码 （后期随时用）", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("plus pro邀请额度增加 自行使用卖出无售后", "卡密激活 plus和pro额度增加 邀请 自行使用 自行确认自己账号邀请是否有资格 如果自己codex页面不显示邀请获取多少奖励就是0", rules).category,
  "other",
);
assert.equal(
  classifyProduct("ChatGPT Plus 邀请额度", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("gmail 短效谷歌 接码邮箱（GPT注册专用）", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("gmail 短效谷歌 接马邮箱（GPT注册专用）", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("Gmail 接码 （两次码|OpenAI业务|看清楚商品说明）", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("谷歌接码邮箱（GPT注册专用）", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("Pro 邀请资格 自行使用卖出无售后", "codex 邀请额度增加", rules).category,
  "other",
);
assert.equal(
  classifyProduct("【美区30天T-Mobile实体卡】", "ChatGPT接码，期限内可无限次接码", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("【groHeavy1个月成品】转直充丨补差价", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("反代教程【不要下单，直接点开看就行】记得看到最后", "json直接导入反代软件就能用，反代后使用codex，完全体gpt", rules).category,
  "other",
);
assert.equal(
  classifyProduct("📚 ChatGPT 土区开通稳定订阅教程【帮您少踩坑】", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("icloud 隐私邮箱 只关注可不可以注册GPT", "iCloud隐私邮箱，发货形式为邮箱----取码url，自行开通plus后,取件链接失效概不负责", rules).category,
  "other",
);
assert.equal(
  normalizeLdxpProduct({
    goods_key: "s9njn2",
    name: "icloud 隐私邮箱 只关注可不可以注册GPT",
    description: "iCloud隐私邮箱，发货形式为邮箱----取码url,自行开通plus后,取件链接失效概不负责",
    price: "0.18",
    extend: { stock_count: "20" },
    link: "/item/s9njn2",
  }, { id: "ldxp-test", name: "test", url: "https://pay.ldxp.cn/shop/test", adapter: "ldxp" }, rules),
  null,
);
assert.equal(
  classifyProduct("iCloud邮箱子号--指纹浏览器注册，已注册GPT，带有试用资格", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("G Plus试用资格号｜越南Gmail注册｜质保首登与免费升级资格", "越南Gmail OTP注册，G Plus (Free) 纯净号（已包含免费升级Plus免费试用资格）", rules).category,
  "other",
);
assert.equal(
  normalizeLdxpProduct({
    goods_key: "1cmdve",
    name: "G Plus试用资格号｜越南Gmail注册｜质保首登与免费升级资格",
    description: "越南Gmail OTP注册，G Plus (Free) 纯净号（已包含免费升级Plus免费试用资格）",
    price: "1.35",
    extend: { stock_count: "19" },
    link: "/item/1cmdve",
  }, { id: "ldxp-test", name: "test", url: "https://pay.ldxp.cn/shop/test", adapter: "ldxp" }, rules),
  null,
);
assert.equal(
  classifyProduct("【只有资格号可以充】OpenAI Pro20x正价代充【带官方账单】【质保一个月】", "", rules).subtype,
  "pro_20x",
);
assert.equal(
  classifyProduct("谷歌临时邮箱 注册gpt专用", "", rules).category,
  "other",
);
assert.equal(
  normalizeLdxpProduct({
    goods_key: "jftyl3",
    name: "📚 ChatGPT 土区开通稳定订阅教程【帮您少踩坑】",
    description: "",
    price: "1.00",
    extend: { stock_count: "99" },
    link: "/item/jftyl3",
  }, { id: "ldxp-test", name: "test", url: "https://pay.ldxp.cn/shop/test", adapter: "ldxp" }, rules),
  null,
);
assert.equal(
  classifyProduct("【教程】未接马plus G号接马并导入sub2api教程", "非账号！非账号！导入sub2api教程", rules).category,
  "other",
);
assert.equal(
  normalizeLdxpProduct({
    goods_key: "26skr0",
    name: "【教程】未接马plus G号接马并导入sub2api教程",
    description: "非账号！非账号！导入sub2api教程",
    price: "0.20",
    extend: { stock_count: "99" },
    link: "/item/26skr0",
  }, { id: "ldxp-test", name: "test", url: "https://pay.ldxp.cn/shop/test", adapter: "ldxp" }, rules),
  null,
);
assert.equal(
  classifyProduct("反向代理教程（免费的不需要下单）", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("ChatGPT Plus 成品号（看教程还不会使用的别拍）", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("ChatGPT Plus 成品号（看教程还不会使用的别拍）", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("ChatGPT Plus 成品号【带视频教程】", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("ChatGPT Plus 成品号【带视频教程】", "", rules).subtype,
  "plus",
);
for (const title of [
  "【GPT-K12充值】理论2年，可用codex，无需接码",
  "【GPT-K12充值】理论2年，可用codex",
  "【GPT-K12充值】质保首登，无需接码，可用codex",
  "ChatGPT K12充值 理论2年 可用codex",
]) {
  assert.equal(classifyProduct(title, "", rules).category, "other");
  assert.equal(
    normalizeLdxpProduct({
      goods_key: "k12-test",
      name: title,
      description: "",
      price: "39.90",
      extend: { stock_count: "4" },
      link: "/item/k12-test",
    }, { id: "ldxp-test", name: "test", url: "https://pay.ldxp.cn/shop/test", adapter: "ldxp" }, rules),
    null,
  );
}
for (const title of [
  "谷歌GPT K12 成品1个｜Sub2API/CPA JSON可选｜首登质保｜可刷AT",
  "《精品》谷歌GPTK12/json成品/可刷AT/基本能用完周限100-150刀",
]) {
  assert.equal(classifyProduct(title, "", rules).category, "codex");
  assert.equal(classifyProduct(title, "", rules).subtype, "free");
}

assert.equal(
  classifyProduct("CHATGPT FREE号 （已经接过码）", "RT JSON 包含账号密码", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("CHATGPT FREE号 （已经接过码）", "RT JSON 包含账号密码", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("【顶级月卡】CodexAPI 300刀额度/天", "", rules).subtype,
  "api",
);
assert.equal(
  classifyProduct("plus--【codex可用】--该商品质保30天", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("G pro plus 菲区充值 （质保一个月）", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("G pro plus 菲区充值 （质保一个月）", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct(
    "G pro plus 菲区充值 （质保一个月）",
    "菲律宾官方代充 plus 1个月 质保跟随openai官方",
    rules,
  ).subtype,
  "plus",
);
assert.equal(
  classifyProduct("ChatGPT Pro 20x 月卡 正价官方直充", "codex 额度刷新", rules).subtype,
  "pro_20x",
);
assert.equal(
  classifyProduct("ChatGPT Pro 5x 月卡 正价官方直充", "codex 额度刷新", rules).subtype,
  "pro_5x",
);
assert.equal(
  classifyProduct("ChatGPT Pro 成品号", "", rules).subtype,
  "pro_5x",
);
for (const title of [
  "Claude Pro 成品号/代充【质保一个月】美区",
  "【IOS美区】CLAUDE Pro 官方充值（月卡） (卡密可囤)",
  "Claude-Pro 直充月卡",
]) {
  assert.equal(classifyProduct(title, "", rules).category, "other");
  assert.equal(
    normalizeLdxpProduct({
      goods_key: "claude-pro-test",
      name: title,
      description: "ChatGPT Codex 可用",
      price: "169.00",
      extend: { stock_count: "8" },
      link: "/item/claude-pro-test",
    }, { id: "ldxp-test", name: "test", url: "https://pay.ldxp.cn/shop/test", adapter: "ldxp" }, rules),
    null,
  );
}
for (const title of [
  "Openai Codex 10美金额度🔥卡俄斯x1",
  "Openai Codex 100美金额度🔥创世纪x1",
  "Openai Codex 500美金额度🔥洛基x1 200并发x1",
  "100刀-ChatGPT Codex纯Pro线路-不限时",
  "200刀-ChatGPT Codex纯Pro线路-不限时",
  "🇺🇸 美国私人住宅IP ｜ 独享原生 ｜ 年付套餐",
]) {
  assert.equal(classifyProduct(title, "", rules).category, "other");
}
assert.equal(
  classifyProduct("ChatGPT Plus 月卡 正价官方直充", "稳定性仅次于纯Pro线路", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("Perplexity Pro max功能都有，破解版软件，只支持安卓系统", "ChatGPT 分类", rules).category,
  "other",
);
assert.equal(
  classifyProduct("微软长效-outlook-【gr/o2双令牌号】", "刷新令牌取件", rules).category,
  "other",
);
assert.equal(
  classifyProduct("GROK【普号|直登成品｜域名邮箱】只保首登", "", rules).category,
  "grok",
);
assert.equal(
  classifyProduct("GROK【普号|直登成品｜域名邮箱】只保首登", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct(
    "【Grok 普号】【帐密+sso】成品｜域名邮箱】无保---不支持grok build,量大联系",
    "GROK【 普号 |直登成品】域名邮箱 三段格式 帐号+密码+sso grok普号 没有会员 1个月 质保",
    rules,
  ).subtype,
  "free",
);
assert.equal(
  classifyProduct("grok普号(福利)", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("grok 普号（7天体验）", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("grok 普号（7天体验）", "", rules).durationLabel,
  "Free",
);
assert.equal(
  classifyProduct("Super Grok 7天会员号---带SSO--质保订阅，最长可用15天，稳定供货", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("supergrok尝鲜版（7-10天有效期特惠价）", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("Grok Super正规直充卡密（两个月）", "Super 正规充值两个月（30刀/月）", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("Grok Super正规直充卡密（两个月）", "Super 正规充值两个月（30刀/月）", rules).durationLabel,
  "3M",
);
assert.equal(
  classifyProduct("SuperGrok 一个月成品号", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("Grok Super直充卡密（3个月）", "", rules).subtype,
  "super",
);
assert.equal(
  classifyProduct("super gro 7天账号（账号/密码）只保证上号带会员无售后", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("super gro 7天账号（账号/密码）只保证上号带会员无售后", "", rules).durationLabel,
  "1M",
);
assert.equal(
  classifyProduct("Super gro 账号｜gro高级会员账户｜3个月有效期｜支持查询到期｜85天质保", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("【正规实付】Supergro Lite 6个月 质保订阅180天（包含同时长X Premium会员）【官方直充】", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("【正规实付】Supergro Lite 6个月 质保订阅180天（包含同时长X Premium会员）【官方直充】", "", rules).durationLabel,
  "12M",
);
assert.equal(
  classifyProduct("【正规实付】X Premium 6个月 质保订阅180天（包含同时长Supergro Lite会员）【官方直充】", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("【成品号】Supergrok 7天成品号【质保订阅5天】grok", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("超额版super gro 7天会员账号(150$+500$cli额度，无质保,需要速刷）", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("Supergrok Heavy月卡(可直充可成品，质保3天订阅）", "质保3天订阅！！！不质保封号", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Super gro heavy 速刷号成品（质保30分钟内首登，大概率活3天！介意不要下单）", "", rules).category,
  "grok",
);
assert.equal(
  classifyProduct("Super gro heavy 速刷号成品（质保30分钟内首登，大概率活3天！介意不要下单）", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Super gro heavy 速刷号成品（质保30分钟内首登，大概率活3天！介意不要下单）", "", rules).durationLabel,
  null,
);
assert.equal(
  classifyProduct("【质保30分钟首登)】Gro Heavy成品号 活2-3天", "", rules).category,
  "grok",
);
assert.equal(
  classifyProduct("【质保30分钟首登)】Gro Heavy成品号 活2-3天", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Supergro Heavy 成品！(成品质保订阅24h，不质保封号)", "", rules).category,
  "grok",
);
assert.equal(
  classifyProduct("Supergro Heavy 成品！(成品质保订阅24h，不质保封号)", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Supergro Heavy 成品！(成品质保订阅24h，不质保封号)", "", rules).durationLabel,
  null,
);
assert.equal(
  classifyProduct("Super G r o k Heavy 特殊渠道月卡成品号2（质保首登，首登成功后账号问题不会有任何售后和补偿，现货）", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Supergr0k Heavy月卡(质保2h内首登）", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("gro-Heavy 1 个月成品 已稳11天｜质保发货10分钟内首登（不接受不要买）散户不建议买！", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Super gro heavy一年（质保首登，直充质保会员到账）", "Super gro heavy一年官方价值3000美刀/年", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Super gro heavy一年（质保首登，直充质保会员到账）", "", rules).durationLabel,
  "12M",
);
assert.equal(
  classifyProduct("SuperGrok Heavy12个月年卡质保订阅7天，可开发票", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("SuperGrok Heavy12个月年卡质保订阅7天，可开发票", "", rules).durationLabel,
  "12M",
);
assert.equal(
  classifyProduct("【IOS美区】gro Supergro Heavy 官方充值（月卡） (ID直充)", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Super gr0k heavy成品（质保一周订阅）", "supergr0k heavy谷歌内购成品 质保1周", rules).category,
  "grok",
);
assert.equal(
  classifyProduct("Super gr0k heavy成品（质保一周订阅）", "supergr0k heavy谷歌内购成品 质保1周", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Super gr0k heavy成品（质保一周订阅）", "supergr0k heavy谷歌内购成品 质保1周", rules).durationLabel,
  null,
);
assert.equal(
  classifyProduct("X-Twitter Premium+自助卡密（赠送Super Grok）", "", rules).category,
  "grok",
);
assert.equal(
  classifyProduct("X-Twitter Premium+自助卡密（赠送Super Grok）", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("绝版 gork super 1年成品，", "一年x会员绑定成品Grok账号", rules).category,
  "grok",
);
assert.equal(
  classifyProduct("绝版 gork super 1年成品，", "一年x会员绑定成品Grok账号", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("绝版 gork super 1年成品，", "一年x会员绑定成品Grok账号", rules).durationLabel,
  "12M",
);
// Grok 新版五档体系（Free / Plus / Premium / Super / Ultra）与防误杀测试
assert.equal(
  classifyProduct("Grok·X推特·Cursor 8 美刀三合一订阅 Plus 月卡", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("Grok·X·Cursor 三合一订阅 30美刀 Premium 月卡", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("Grok·X·Cursor 三合一订阅 100美刀 Super 月卡", "", rules).subtype,
  "super",
);
assert.equal(
  classifyProduct("Grok·X·Cursor 三合一订阅 200美刀 Ultra 月卡", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("🔥🔥🔥【美区官方充值】 G.rok Plus 8美金套餐 一个月（可开票）", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("🔥🔥🔥【美区官方充值】 G.rok Premium 30美金套餐 一个月 需半价资格 质保30天订阅", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("🔥🔥🔥【美区官网直充】 G.rok Super 100美金套餐 一个月 质保30天订阅", "", rules).subtype,
  "super",
);
assert.equal(
  classifyProduct("🔥🔥🔥【美区官方充值】 G.rok Ultra 200美金套餐 一个月 需半价资格号", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("【卡冲官方充值】美区 Gor Ultra CDK", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("美区|卡冲官方充值 Gork Plus CDK", "Cursor 内支持 Claude 模型", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("G2ok旧版 Super充值码30美元一个月的不包含cursor/x premium/ 非全家桶", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("Gro* Plus 稳定正规渠道月卡直充服务（不支持Gro* bot，支持Cursor、X，质保订阅）", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("Gro_k Plus 1个月 新版 正规美区 质保订阅  bot请换Premium（源头）", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("gro Premium=plusX4 13-21天【支持bot,cursor,x】新版3合1，独享成品,接预订", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("【官方充值】Grok Super CDK", "正价代充", rules).subtype,
  "super",
);
assert.equal(
  classifyProduct("【卡冲半价优惠官方充值】美区 Grok SuperCDK", "", rules).subtype,
  "super",
);
assert.equal(
  classifyProduct("【旧版本】gro-Super  30刀  1个月卡 【30天质保订阅，不质保封号】", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("gro AI 长效微软邮箱 账密 SSO 不支持gro build、支持web/console", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("Gro Bot长效接马【10-30天】【源头美国ATT实卡-100%成功率】【无限接】", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("super gro成品号质保30天3人拼车月卡🚗稳定使用成品号🚀", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("【质保下单后24H内首登】Muse Ai稳定特殊渠道独享成品号对标Super Gr-ok（310亿 Token）", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("Cursor Pro 赠送 Grok", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("Grok ulrta 成品账号", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Grok plus 年费成品账号（官方正规充值）", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("Super Grok 1.5视频模型平替", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("【请看店铺公告】Bug Team 没被封就能一直用 240+的额度", "转换网址 http://xgrok.xdo.icu:18363/", rules).category,
  "other",
);
assert.equal(
  classifyProduct("Bug Team 没被封就能一直用", "GROK 描述里写了也没用", rules).category,
  "other",
);
assert.equal(
  classifyProduct("X（Twitter） Premium会员直充卡密", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("随机地区2020--2024年邮箱【包GCP资格】（适合做piexl，家庭组，挖矿,注册GPT）", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("美区 Apple ID 成品号 可注册GPT", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("苹果ID账号带邮箱，适合注册ChatGPT", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("ChatGPT GO 会员账号 成品号", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("ChatGPT GO 会员账号 成品号", "", rules).subtype,
  "free",
);
for (const title of [
  "【印区卡冲】Gpt go 卡冲（质保一个月）",
  "【IOS】GPT GO官方充值 仅质保不掉订阅，封号无售后",
]) {
  assert.equal(classifyProduct(title, "", rules).category, "codex");
  assert.equal(classifyProduct(title, "", rules).subtype, "free");
}
assert.equal(
  classifyProduct("ChatGPT Google Voice 账号", "", rules).subtype,
  "unknown",
);
assert.equal(
  classifyProduct("paypal实卡手机号", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("gpt接码（美卡，无质保，介意勿拍）", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("G接马，美国实卡（25min内可多次验证）", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("G接马，美国实卡（25min内可多次验证）", "", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("G接码，美国实卡（25min内可多次验证）", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("codex美国实卡大部分5天有效期 一般可绑2-3个号 可注册G", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("codex美国实卡大部分5天有效期 一般可绑2-3个号 可注册G", "", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("美国实卡大部分5天有效期 一般可绑2-3个号 可注册G", "gpt接码，美国实卡（一般可绑2-3个号）", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("美国实卡大部分5天有效期 一般可绑2-3个号 可注册G", "gpt接码，美国实卡（一般可绑2-3个号）", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("codex美国实卡 （渠道3 有效期5-15天，一般可绑3个号，会用的拍）", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("codex美国实卡 （渠道3 有效期5-15天，一般可绑3个号，会用的拍）", "", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("【接码】gpt plus/free短效接码专用| 美区卡 | 99%接码成功率，质保接码成功", "", rules).category,
  "sms",
);
assert.equal(
  classifyProduct("【接码】gpt plus/free短效接码专用| 美区卡 | 99%接码成功率，质保接码成功", "", rules).subtype,
  "codex_sms",
);
assert.equal(
  classifyProduct("【接码】gpt plus/free短效接码专用| 美区卡 | 99%接码成功率，质保接码成功", "", rules).tags.includes("sms"),
  true,
);
assert.equal(
  classifyProduct("GPT普号|Free Plan成品✅|rt 格式|自行转换|不会用勿拍|不支持接码登录", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("GPT普号|Free Plan成品✅|rt 格式|自行转换|不会用勿拍|不支持接码登录", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("福利网页Plus号,无法反代,不能直接登录codex.如需使用自行接码", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("福利网页Plus号,无法反代,不能直接登录codex.如需使用自行接码", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("GPT普号|Free Plan成品✅|账密直登+RT|长效邮箱|带接码地址|适合业务", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("Codex|账密直登+RT|Codex/GPT已经过手机验证解锁✅|长效邮箱|带接码地址【接码成本上涨，无奈涨价】", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("Gpt Fre 🔥100个（已接码）| outlook.com | 日本", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("gpt free 优质货已接码 可升级plus", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("Gpt Free（codex已接码 | 高额度 | 刷新RT | 非PLUS）| outlook | 美国 | 长效邮", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("Gpt Free（codex已接码 | 高额度 | 刷新RT | 非plus）| outlook | 美国 | 长效邮", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("gpt free 优质货已接码 可升级puls", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct(
    "【G Plus号】已绑手机+微软邮箱可接马｜美国家宽注册｜JSON含RT｜(Upi渠道)",
    "购卡须知 不教使用 小白别拍 不是Plus,不是Plus. 掉401可以重新获取授权 最低额度10M ✅ 特点 · Bug Free号(Codex/网页双支持) · 已绑手机",
    rules,
  ).category,
  "codex",
);
assert.equal(
  classifyProduct(
    "【G Plus号】已绑手机+微软邮箱可接马｜美国家宽注册｜JSON含RT｜(Upi渠道)",
    "购卡须知 不教使用 小白别拍 不是Plus,不是Plus. 掉401可以重新获取授权 最低额度10M ✅ 特点 · Bug Free号(Codex/网页双支持) · 已绑手机",
    rules,
  ).subtype,
  "free",
);
assert.equal(
  classifyProduct(
    "G Plus 未接马 默认日抛 质保首登 阿三出品",
    "购买前看清楚: 不是plus 出现问题先执行重拿刷新 此商品为team rt，质保首登，不懂不要买！以这里为准！",
    rules,
  ).subtype,
  "free",
);
assert.equal(
  classifyProduct(
    "微软邮箱plus 成品号，未接马（仔细看说明不会不要买）日抛日抛日抛",
    "Codex可用，质保1h内首登，微软邮箱，如果有账号出现不是plus的情况，直接找我换号，并补偿1元优惠劵",
    rules,
  ).subtype,
  "plus",
);
assert.equal(
  classifyProduct(
    "已接马plus【网页+codex反代】带RT 已绑定手机号验证 不包2验",
    "Codex反代可用，超3小时不售后，除非没有plus会员（是第一次登录封号才处理）",
    rules,
  ).subtype,
  "plus",
);
assert.equal(
  classifyProduct(
    "ChatGPT Pro 20x 月卡 正价官方直充",
    "正价官方代充，不是plus，20x算力保障",
    rules,
  ).subtype,
  "pro_20x",
);
assert.equal(
  classifyProduct("【Gmail+2FA稳定版✅】OpenAI普通账号｜高权重家宽注册｜独享号｜已注册两月", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("【Gmail+2FA稳定版✅】OpenAI普通账号｜高权重家宽注册｜独享号｜已注册两月", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct(
    "【Gmail+2FA稳定版✅】OpenAI普通账号｜高权重家宽注册｜独享号｜已注册两月",
    "购买说明：（codex登陆要接马！！！！网页版和手机APP直接登录） 只能登录openai，不能登录Google！看清再拍 给你一个全新的 OpenAI账号 可直接登录网页端以及手机APP使用。 发货格式： 【gmail----密码---2FA】",
    rules,
  ).subtype,
  "free",
);
assert.equal(
  classifyProduct("OpenAI普通账号｜验证码直登｜白号｜免费账号｜长效微软邮箱交付｜高权重家宽｜独享号｜", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("gpt free（90％可开plus）", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("gmail 邮箱 Free 已开通2fa, 百分百0元优惠，开plus专用", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("Gpt Free（codex已接码 | Plus升级专用 | 高额度）| outlook | 美国 | 长效邮箱", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("Gpt Free（codex已接码 | Plus升级专用 | 高额度）| outlook | 美国 | 长效邮箱", "", rules).matchReasons.some((reason) => reason.includes("Plus升级专用") || reason.includes("plus升级专用")),
  true,
);
assert.equal(
  classifyProduct("Free号 Plus升级专用", "codex 可用", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("gmail 邮箱 Free 已开通2fa, 百分百0元优惠，开plus专用", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("Gmail 邮箱，已开通 2FA，0 元优惠，开 Plus 专用", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("GPT Free 的 RT｜已接码｜支持 sub / cpa  / JSON 3个号=5小时plus", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("GPT Free 成品号｜已接码｜可刷新 RT｜支持 sub / cpa  / JSON 3个号=5小时plus", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("gptplus稳定cdk成品账密（需接码质保首登）", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("GPT puls 成品号 质保首登", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("GPT半成品账号 质保首登", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("codex丨菲区代充丨带账单丨质保", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("codex 1个月丨菲区代充丨卡充带账单丨质保丨无法覆盖", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("ChatGPT土区直充月卡", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("【日抛】PLUS未接码-仅网页-icloud📭（质保三小时内首登）", "ChatGPT Codex 可用", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("gptplus稳定cdk成品账密（需接码质保首登）", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("可达鸭GPT 额度卡 5个号", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("可达鸭GPT 额度卡 10个号", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("gpt team【成品号json反代专用】", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct(
    "【5x team车 8月26日21点发车】周限制，质保下单后4小时使用，额度最少400刀，401可找回",
    "1. 本商品为 GPT Team 成品 JSON，谷歌邮箱注册。",
    rules,
  ).subtype,
  "free",
);
assert.equal(
  classifyProduct(
    "【5x team车 8月26日21点发车】周限制，质保下单后4小时使用，额度最少400刀，401可找回",
    "1. 本商品为 GPT Team 成品 JSON，谷歌邮箱注册。",
    rules,
  ).category,
  "codex",
);
assert.equal(
  classifyProduct("Codex Team 月权益【车位】（正规车位）【可与plus并存，缓解额度不够用问题】", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("GPT Plus新号CDK充值（pix渠道）", "请勿使用team空间的token充值", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("GPt Plus 充值CDK kakao 新渠道 自动充值非成品需自备账号，自己账号有team不能冲", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("GPt Plus 充值CDK kakao 新渠道 自动充值非成品需自备账号，自己账号有team不能冲", "", rules).matchReasons.some((reason) => reason.includes("plus")),
  true,
);
assert.equal(
  classifyProduct("GPT成品号（三天内封号换新号，30天内质保掉订阅）", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("GPT成品号（三天内封号换新号，中转可用）", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("GPT PLUS 镜像站(天卡)", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("VISA 0 刀虚拟卡 485954 卡密有效期2个小时kiro别拍拍错不退", "不保证绑GPT不会被拒卡", rules).category,
  "other",
);
assert.equal(
  classifyProduct("0.1x 倍率Codex官方中转API 10美元=100美元", "Codex官方中转API 纯Plus号池0.1x倍率", rules).category,
  "other",
);
assert.equal(
  classifyProduct("0.1x 倍率 Codex官方中转API 50美元=500美元额度", "", rules).category,
  "other",
);
assert.equal(
  normalizeLdxpProduct({
    goods_key: "xa9hn6",
    name: "VISA 0 刀虚拟卡 485954 卡密有效期2个小时kiro别拍拍错不退",
    description: "不保证绑GPT不会被拒卡，这与个人手法有关",
    price: "9.90",
    extend: { stock_count: "12" },
    link: "/item/xa9hn6",
  }, { id: "ldxp-test", name: "test", url: "https://pay.ldxp.cn/shop/test", adapter: "ldxp" }, rules),
  null,
);
assert.equal(
  normalizeLdxpProduct({
    goods_key: "bgakju",
    name: "0.1x 倍率Codex官方中转API 10美元=100美元",
    description: "Codex官方中转API 纯Plus号池0.1x倍率",
    price: "10.00",
    extend: { stock_count: "5" },
    link: "/item/bgakju",
  }, { id: "ldxp-test", name: "test", url: "https://pay.ldxp.cn/shop/test", adapter: "ldxp" }, rules),
  null,
);
assert.equal(
  normalizeLdxpProduct({
    goods_key: "e16fey",
    name: "GPT PLUS 镜像站(天卡)",
    description: "",
    price: "9.90",
    extend: { stock_count: "12" },
    link: "/item/e16fey",
  }, { id: "ldxp-test", name: "test", url: "https://pay.ldxp.cn/shop/test", adapter: "ldxp" }, rules),
  null,
);
assert.equal(
  classifyProduct("全新微软邮箱，已注册好OpenAI（不含plus）", "", rules).category,
  "codex",
);
assert.equal(
  classifyProduct("全新微软邮箱，已注册好OpenAI（不含plus）", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("全新微软邮箱，已注册好OpenAI（不含 plus）", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("OpenAI 微软邮箱 不含Plus 长效", "", rules).subtype,
  "free",
);

const ldxp = normalizeLdxpProduct(
  {
    link: "https://pay.ldxp.cn/item/58iqfn",
    goods_key: "58iqfn",
    name: "codex接码！超级稳定，不出码支持换号！",
    price: 1.98,
    category: { name: "ChatGPT" },
    user: { nickname: "AI小铺", token: "echo_dream" },
    extend: { stock_count: 0 },
  },
  { name: "AI小铺", url: "https://pay.ldxp.cn/shop/echo_dream", adapter: "ldxp" },
  rules,
);
assert.equal(ldxp.category, "sms");
assert.equal(ldxp.stockStatus, "out_of_stock");
assert.equal(ldxp.stockCount, 0);

const highPriceLdxp = normalizeLdxpProduct(
  {
    link: "https://pay.ldxp.cn/item/high-price",
    goods_key: "high-price",
    name: "ChatGPT Plus 土区直充",
    price: 2000,
    category: { name: "ChatGPT" },
    extend: { stock_count: 8 },
  },
  { name: "AI小铺", url: "https://pay.ldxp.cn/shop/echo_dream", adapter: "ldxp" },
  rules,
);
assert.equal(highPriceLdxp, null);
if (productsData) {
  assert.deepEqual(
    productsData.items
      .filter((item) => typeof item.price === "number" && item.price >= 2000)
      .map((item) => ({ url: item.url, price: item.price })),
    [],
  );
  assert.deepEqual(
    productsData.items
      .filter((item) => /claude[\s-]*pro/i.test(item.title || ""))
      .map((item) => item.url),
    [],
  );
  assert.deepEqual(
    productsData.items
      .filter((item) => isTutorialProduct(item.title || ""))
      .map((item) => item.url),
    [],
  );
}

const acg = normalizeAcgProduct(
  {
    id: 51,
    name: "【试用款】CodexAPI 30刀额度 日卡",
    price: 1.68,
    stock: 56,
    category: { name: "TC中转站" },
  },
  { name: "ACG测试源", url: "https://acg.example/", adapter: "acg" },
  rules,
);
assert.equal(acg.category, "codex");
assert.equal(acg.subtype, "api");
assert.equal(acg.url, "https://acg.example/item/51");

const dujiao = normalizeDujiaoProduct(
  {
    id: 27,
    slug: "gpt-plus-1-2",
    title: { "zh-CN": "【土区】GPT PLUS 1个月自助充值CDK" },
    description: { "zh-CN": "Codex 额度未刷新可等待" },
    price_amount: "105.00",
    stock_status: "low_stock",
    is_sold_out: false,
    auto_stock_available: 2,
    category: { name: { "zh-CN": "gpt" } },
  },
  { name: "Spark-zone", url: "https://spark-zone.org/", adapter: "dujiao" },
  rules,
);
assert.equal(dujiao.subtype, "plus");
assert.equal(dujiao.stockStatus, "low_stock");

const p16688 = normalize16688Product(
  {
    goods_no: "G61857250",
    name: "美国实卡长效接马codex接马绑定注册通用🔥15-30天【质保不来码】PLUS接马codex接马codex长效 基本可以三绑",
    description: "登录 Codex 软件接马",
    price: 10,
    goods_category_no: "C915651",
    stock_available_quantity: 13,
    stock_available_status: "normal",
  },
  { id: "16688-s686505", name: "安安", url: "https://www.16688.store/shop/S686505", adapter: "16688" },
  rules,
  { C915651: "各类接🐴" },
);
assert.equal(p16688.category, "sms");
assert.equal(p16688.subtype, "codex_sms");
assert.equal(p16688.url, "https://www.16688.store/goods/G61857250");
assert.equal(p16688.stockStatus, "in_stock");
assert.equal(p16688.sourceCategory, "各类接🐴");

assert.deepEqual(
  sortProductsForDisplay([
    { price: 9, stockStatus: "out_of_stock" },
    { price: 5, stockStatus: "in_stock" },
    { price: 7, stockStatus: "low_stock" },
  ]).map((item) => item.price),
  [5, 7, 9],
);

assert.deepEqual(
  refineCodexPlanSubtype("【日抛】plus 未接码", "plus", rules).subtype,
  "plus",
);
assert.deepEqual(
  refineCodexPlanSubtype("chatgpt plus 月卡 正价官方直充", "plus", rules).subtype,
  "plus",
);
assert.equal(
  refineCodexPlanSubtype("ChatGPT GO 会员账号 成品号", "go", rules).subtype,
  "free",
);
assert.equal(
  refineCodexPlanSubtype("chatgpt pro 20x 月卡", "pro", rules).subtype,
  "pro_20x",
);
assert.equal(
  refineCodexPlanSubtype("ChatGPT Pro 成品号", "pro", rules).subtype,
  "pro_5x",
);
assert.equal(
  refineCodexPlanSubtype("Codex额度补充包（10美元codex额度补充包对应250额度）", "pro", rules).subtype,
  "unknown",
);

const creditPackDesc = "CODEX额度补充包，10美元官方直充（需要账号本身已经是plus或pro订阅） 写在前面：充值成品号，脚本号，反代，破限，频繁共享，包括但不限于上述原因导致的封号不提供任何质保，正价实充，只保功能不保封号。 充值步骤： 购买后会得到一个CDK，去指定平台完成充值操作即可。 对应的额度如下：10刀=250额度";
assert.deepEqual(
  classifyProduct("Codex额度补充包（10美元codex额度补充包对应250额度）", creditPackDesc, rules),
  {
    brand: "codex",
    category: "other",
    subtype: "unknown",
    confidence: 0,
    tags: [],
    matchReasons: ["命中标题排除词: 额度补充包", "命中标题排除词: 250额度"],
  },
);
assert.equal(
  classifyProduct("Codex 点数额度充值 (Free账号勿下)", "", rules).category,
  "other",
);

// Grok 规避词变体测试
assert.equal(
  classifyProduct("G rok Super heavy 速刷只接大量｜质保发货10分钟内首登（不接受不要买）散户不建议买！", "", rules).category,
  "grok",
);
assert.equal(
  classifyProduct("gro Super heavy速刷成品号|无质保 一个月(源头)【安卓IOS通用】无bot", "", rules).category,
  "grok",
);
assert.equal(
  classifyProduct("gro Super heavy速刷成品号|无质保 一个月(源头)【安卓IOS通用】无bot", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Super gro heavy成品30天订阅质保，不质保封号", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Supergro Heavy月卡谷歌内购成品号，质保订阅24小时，可开发票", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("【直充】X-Premium+Super gro一个月自助直充卡密【质保一个月】", "", rules).category,
  "grok",
);
assert.equal(
  classifyProduct("【直充】X-Premium+Super gro一个月自助直充卡密【质保一个月】", "", rules).subtype,
  "premium",
);
assert.equal(
  classifyProduct("Super G r o k Heavy 特殊渠道月卡成品号2（质保首登，首登成功后账号问题不会有任何售后和补偿，现货）", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("Supergr0k Heavy月卡(质保2h内首登）", "", rules).subtype,
  "ultra",
);
assert.equal(
  classifyProduct("gro普号（新号）", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("gro普号（库存）", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("【gro 普号】【帐密+sso】成品｜域名邮箱】无保---不支持gro build,量大联系", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("gro4.6 build号 质保一周", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("chatgpt group buy 拼车", "", rules).category,
  "codex",
);

// DeepSeek 排除规则测试（防 DeepSeek 混入 Codex / Grok）
assert.equal(
  classifyProduct("破甲版deepseekv4（一折，官方十倍额度）周卡", "支持api调用，接入codex/claude", rules).category,
  "other",
);
assert.equal(
  classifyProduct("破甲版deepseekv4（一折，官方十倍额度）一天试用卡", "支持api调用，接入codex/claude", rules).category,
  "other",
);
assert.equal(
  classifyProduct("破甲版deepseekv4（一折，官方十倍额度）轻享月卡", "支持api调用，接入codex/claude", rules).category,
  "other",
);
assert.equal(
  classifyProduct("DeepSeek R1 满血版 API 额度卡", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("深度求索 V3 账号", "", rules).category,
  "other",
);

// 杂项、安装包、纯邮箱母号排除测试
assert.equal(
  classifyProduct("G注册专用谷歌Gmai邮箱母号api可裂变!", "只能注册GPT!", rules).category,
  "other",
);
assert.equal(
  classifyProduct("Codex 桌面版 Windows 便携一键安装包", "便携解压即用", rules).category,
  "other",
);
assert.equal(
  classifyProduct("🟨【21-26年老号】谷歌邮箱成品老号·Gmail带2fa链接·包登录🟡自动发货", "", rules).category,
  "gemini",
);
assert.equal(
  classifyProduct("codex破甲", "提示词教程", rules).category,
  "other",
);
assert.equal(
  classifyProduct("codex邀请好友", "赠送额度", rules).category,
  "other",
);
assert.equal(
  classifyProduct("【正规实付】Cursor ultra月卡成品号", "", rules).category,
  "other",
);

// 额度充值（非api）等额度类商品直接丢弃，不放入 free 测试
const quotaTitles = [
  ["【官方充值】Codex 500额度 （非api）", "小久库存 202¥142"],
  ["【官方充值】Codex 500额度 （非api）", "小溜商店（代理对接码：uirn39bk）库存 202¥162"],
  ["【官方充值】Codex 1000额度 （非api）", "小久库存 256¥275"],
  ["【官方充值】Codex 1000额度 （非api）", "小溜商店（代理对接码：uirn39bk）库存 256¥313"],
  ["【官方充值】Codex 250额度 （非api）", "需知：gpt free账号无法购买额度"],
  ["【官方充值】Codex 2500额度 （非api）", ""],
  ["Codex 500额度 （非api）", ""],
  ["Codex 1000额度 （非api）", ""],
  ["Codex 500额度", ""],
  ["Codex 1000额度", ""],
  ["【官方充值】Codex 800额度", ""],
  ["Codex 额度充值", ""],
];

for (const [title, desc] of quotaTitles) {
  assert.equal(
    isCreditQuotaProduct(title),
    true,
    `isCreditQuotaProduct 应识别为 true: ${title}`,
  );
  assert.equal(
    classifyProduct(title, desc, rules).category,
    "other",
    `额度充值商品应归类为 other 并丢弃: ${title}`,
  );
}

// ==========================================
// Gemini 分类测试用例（方案A：Gmail / Pro / 拼车 / 5x / 20x）
// ==========================================

// 1. Gemini Pro 测试（兼容历史长周期链接与 1M/3M/无显式时长 Pro 成品号及 Antigravity Pro）
const g18m = classifyProduct("Gemini 18个月链接（无需绑卡，登陆即可领取）", "", rules);
assert.equal(g18m.category, "gemini");
assert.equal(g18m.subtype, "pro");
assert.equal(g18m.durationDays, 540);
assert.equal(g18m.durationLabel, "18M");
assert.deepEqual(g18m.tags, ["gemini", "pro"]);

const g18mJio = classifyProduct("JIO渠道 Gemini Pro 18个月 激活链接", "", rules);
assert.equal(g18mJio.category, "gemini");
assert.equal(g18mJio.subtype, "pro");

const g18mAntigravity = classifyProduct("包反重力首登|随机|gemini pro 18个月|（ 带JS格式 带RT）主页备用卡网", "", rules);
assert.equal(g18mAntigravity.category, "gemini");
assert.equal(g18mAntigravity.subtype, "pro");

const g18mMix = classifyProduct("美区|gemini pro一年或者18个月混装|老邮箱|（（ 谷歌云没封 ）主页备用卡网", "", rules);
assert.equal(g18mMix.category, "gemini");
assert.equal(g18mMix.subtype, "pro");

const g18m31 = classifyProduct("Gemini 3.1pro 18个月成品号 (22-25年账号)", "", rules);
assert.equal(g18m31.category, "gemini");
assert.equal(g18m31.subtype, "pro");

const g24m = classifyProduct("Gemini 24个月激活链接（无需绑卡，登陆即可领取）", "", rules);
assert.equal(g24m.category, "gemini");
assert.equal(g24m.subtype, "pro");
assert.equal(g24m.durationDays, 730);
assert.equal(g24m.durationLabel, "24M");
assert.deepEqual(g24m.tags, ["gemini", "pro"]);

const g2y = classifyProduct("Gemini Pro 2年订阅成品号【官方订阅｜美区老邮箱号】", "", rules);
assert.equal(g2y.category, "gemini");
assert.equal(g2y.subtype, "pro");

const g12m = classifyProduct("Gemini Pro 12个月成品【质保首登丨官方订阅】20-25年高权重老邮箱账号", "", rules);
assert.equal(g12m.category, "gemini");
assert.equal(g12m.subtype, "pro");
assert.equal(g12m.durationDays, 365);
assert.equal(g12m.durationLabel, "12M");
assert.deepEqual(g12m.tags, ["gemini", "pro"]);

const g12mPixel = classifyProduct("gemini pro pixel 一年认证号，2009–2017老邮箱（质保首登）", "", rules);
assert.equal(g12mPixel.category, "gemini");
assert.equal(g12mPixel.subtype, "pro");

const g12mGcp = classifyProduct("【包GCP】Gemini Pro 1年订阅成品号【官方订阅｜美区20-24老邮箱号】", "", rules);
assert.equal(g12mGcp.category, "gemini");
assert.equal(g12mGcp.subtype, "pro");

const g12mRenji = classifyProduct("人机验证号Gemini pro一年 登陆被封号申诉无售后 闲鱼客户 事多得 不要拍不是给你准备得", "", rules);
assert.equal(g12mRenji.category, "gemini");
assert.equal(g12mRenji.subtype, "pro");

const g6m = classifyProduct("gemini 6个月激活链接", "", rules);
assert.equal(g6m.category, "gemini");
assert.equal(g6m.subtype, "pro");
assert.equal(g6m.durationDays, 180);
assert.equal(g6m.durationLabel, "6M");

const gHalfYear = classifyProduct("Gemini Pro 半年官方订阅独享账号", "", rules);
assert.equal(gHalfYear.category, "gemini");
assert.equal(gHalfYear.subtype, "pro");

const g3m = classifyProduct("gemini 3个月激活链接", "", rules);
assert.equal(g3m.category, "gemini");
assert.equal(g3m.subtype, "pro");
assert.equal(g3m.durationDays, 90);
assert.equal(g3m.durationLabel, "3M");

const g3mLink = classifyProduct("Gemini 三个月优惠链接", "", rules);
assert.equal(g3mLink.category, "gemini");
assert.equal(g3mLink.subtype, "pro");

const g1m = classifyProduct("Gemini Pro 1个月官方订阅独享账号", "", rules);
assert.equal(g1m.category, "gemini");
assert.equal(g1m.subtype, "pro");
assert.equal(g1m.durationDays, 30);
assert.equal(g1m.durationLabel, "1M");

// 老邮箱年份不得误判为订阅时长
const gOldMailPro = classifyProduct("【自营】Gemini pro 可用最新模型（质保1小时内首登）2020-2026年邮箱", "", rules);
assert.equal(gOldMailPro.category, "gemini");
assert.equal(gOldMailPro.subtype, "pro");
assert.equal(gOldMailPro.durationLabel, null);

// 无显式时长的 Pro 与反重力 Pro 成品号应正常收录入 pro
const gNoDurationPro = classifyProduct("Gemini 3.1pro 反重力Antigravity 成品号（已过验证带凭证，可直接登录使用）", "", rules);
assert.equal(gNoDurationPro.category, "gemini");
assert.equal(gNoDurationPro.subtype, "pro");

const gAntigravityPro = classifyProduct("【反重力AntigravityPRO】老号抗封反重力3个月pro已过码 全模型支持 ！带rt凭证 质保1小时", "", rules);
assert.equal(gAntigravityPro.category, "gemini");
assert.equal(gAntigravityPro.subtype, "pro");

// 2. Gemini 家庭组 / 拼车测试（Pro 拼车与 Ultra 家庭组车位归入 family）
const gUltraFamily = classifyProduct("Google AI Ultra 20x【质保订阅】支持Antigravity反重力｜家庭组邀请版", "", rules);
assert.equal(gUltraFamily.category, "gemini");
assert.equal(gUltraFamily.subtype, "family");
assert.deepEqual(gUltraFamily.tags, ["gemini", "family"]);

const gUltra5xFamily = classifyProduct("Gemini Google AI Ultra 5x 【家庭组车位】【质保订阅30天】", "", rules);
assert.equal(gUltra5xFamily.category, "gemini");
assert.equal(gUltra5xFamily.subtype, "family");
assert.equal(gUltra5xFamily.durationLabel, "1M");

const gProFamily = classifyProduct("【拼车】（月卡）家庭组席位邀请Gemini Pro【限时特价】", "", rules);
assert.equal(gProFamily.category, "gemini");
assert.equal(gProFamily.subtype, "family");

const gGoogleUltraFamily = classifyProduct("谷歌ultra20x家庭组一个25000积分", "", rules);
assert.equal(gGoogleUltraFamily.category, "gemini");
assert.equal(gGoogleUltraFamily.subtype, "family");

// 3. Gemini Ultra 5x 独享测试（含 Ultar 错拼、仅写质保订阅30天、非家庭组、Antigravity Ultra 5x）
const gUltra5x = classifyProduct("Gemini ultra 5x ios充值 质保订阅30天", "", rules);
assert.equal(gUltra5x.category, "gemini");
assert.equal(gUltra5x.subtype, "ultra_5x");
assert.equal(gUltra5x.durationLabel, "1M");
assert.deepEqual(gUltra5x.tags, ["gemini", "ultra_5x"]);

const gUltar5x = classifyProduct("Gemini Ultar 5x （100刀iOS渠道）CDK兑换充值 非家庭组", "", rules);
assert.equal(gUltar5x.category, "gemini");
assert.equal(gUltar5x.subtype, "ultra_5x");

const gAgUltra5x = classifyProduct("【已售27000+，开发票快】 antigravity ultra 5x 独享成品号 可用反重力antigravity", "", rules);
assert.equal(gAgUltra5x.category, "gemini");
assert.equal(gAgUltra5x.subtype, "ultra_5x");

// 4. Gemini Ultra 20x 独享测试（含无时长独享、独享整组 Admin、车头独享、Gemini20x 半年老邮箱）
const gUltra20x = classifyProduct("Gemini Ultra 20x 【IOS土区渠道】【独享】【非家庭组】", "", rules);
assert.equal(gUltra20x.category, "gemini");
assert.equal(gUltra20x.subtype, "ultra_20x");
assert.deepEqual(gUltra20x.tags, ["gemini", "ultra_20x"]);

const gUltra20xAdmin = classifyProduct("【独享整组】Google AI Ultra 20x Gemini 1个月独享会员 25000积分 Admin可邀4人 30TB 质保30天", "", rules);
assert.equal(gUltra20xAdmin.category, "gemini");
assert.equal(gUltra20xAdmin.subtype, "ultra_20x");

const gUltra20xHead = classifyProduct("家庭组Gemini Ultra 20× 车头独享3个月 质保订阅3个月 家庭组管理员权限", "", rules);
assert.equal(gUltra20xHead.category, "gemini");
assert.equal(gUltra20xHead.subtype, "ultra_20x");

const gUltra20xOldMail = classifyProduct("Gemini20x半年左右老邮箱 过了反重力验证 带rt", "", rules);
assert.equal(gUltra20xOldMail.category, "gemini");
assert.equal(gUltra20xOldMail.subtype, "ultra_20x");
assert.equal(gUltra20xOldMail.durationLabel, null);

const gAgUltra20x = classifyProduct("【已售27000+，开发票快】antigravity ultra20x 独享成品号 可用反重力antigravity！！", "", rules);
assert.equal(gAgUltra20x.category, "gemini");
assert.equal(gAgUltra20x.subtype, "ultra_20x");

// 5. Gemini 排除规则测试（Plus 200GB 非 Pro、普号体验号、0刀卡、纯学生认证、纯反重力过验证服务、扫码解决、Apple ID）
for (const title of [
  "Gemini 普号体验号（无会员）",
  "Gemini12个月Plus激活链接|需要绑卡|质保24小时订阅|",
  "GeminiPlus 6个月链接（注意：非Pro，不用绑卡，一键激活 ）",
  "Gemini Plus 美区正价充值月卡",
  "0刀卡|适用Gemini其他自测【购买前先查看卡片库存】",
  "Gemini Pro学生认证一年（仅认证）",
  "反重力antigravity过验证 24小时自助代过 CDK激活 只能激活谷歌邮箱",
  "谷歌邮箱Gmail登陆扫码解决｜实测95%成功率",
  "google gmail 谷歌邮箱手机短效验证码（亲测可用）",
  "【美区】ID账号 可下APP/独享/质保/gmail后缀高权重",
]) {
  assert.equal(classifyProduct(title, "", rules).category, "other", `Expected other for ${title}`);
}

// 6. 反重力资格白号与纯 Gmail（含“登录扫码直接换新”、“适合冲ultar”、Google个人邮箱）应归入 gemini:gmail
for (const title of [
  "Antigravity反重力资格普号 【不保能薅Pro订阅羊毛】反重力白号不带pro带手机号【保1H首登】不带pro",
  "谷歌反重力白号 free号 已过反重力验证 无需扫码",
  "Gemini 白号🔥支持反重力Antigravity APP登录成品号｜已过验证直接登录使用",
  "【纯正美区个人】谷歌Gmail | 恢复（辅助）邮箱 | 登录扫码直接换新 | 独家货源",
  "老混合 gmail｜随机邮箱｜ 已过反重力验证 已经获取RT 适合冲ultar （已经检测全部有效 11.30.日）",
  "【美区Google个人邮箱】26年｜账号密码直接登录",
]) {
  const res = classifyProduct(title, "安卓注册 不包gcp", rules);
  assert.equal(res.category, "gemini", `Expected gemini for ${title}`);
  assert.equal(res.subtype, "gmail", `Expected gmail for ${title}`);
}

// 7. 干扰项排除测试：普通邮箱应归入 Gemini:gmail，第三方聚合模型归入 other
assert.equal(
  classifyProduct("【包GCP】Google邮箱2020-2024|混合地区|带2fa", "", rules).category,
  "gemini",
);
assert.equal(
  classifyProduct("【包GCP】Google邮箱2020-2024|混合地区|带2fa", "", rules).subtype,
  "gmail",
);
assert.equal(
  classifyProduct("精品稳定老号谷歌邮箱 gmail号 随机地区 21-22年居多", "", rules).category,
  "gemini",
);
assert.equal(
  classifyProduct("精品稳定老号谷歌邮箱 gmail号 随机地区 21-22年居多", "", rules).subtype,
  "gmail",
);
assert.equal(
  classifyProduct("美区 2-4 年谷歌邮箱（包gcp）", "", rules).category,
  "gemini",
);
assert.equal(
  classifyProduct("美区 2-4 年谷歌邮箱（包gcp）", "", rules).subtype,
  "gmail",
);
assert.equal(
  classifyProduct("Leonardo 8500分成品号 (不支持sd和H3，有gpt image2，gemini2图片模型)", "", rules).category,
  "other",
);
assert.equal(
  classifyProduct("【福利价】G Plus（直卡渠道）| 美区长效接马 | 谷歌账号家宽IP注册", "", rules).category,
  "codex",
);

// 7. 谷歌邮箱/Gmail 账号类商品测试（归入 gemini:gmail）
for (const title of [
  "谷歌邮箱【注册G专用】",
  "06-19年GMAIL邮箱/2FA/随机地区",
  "谷歌Gmail邮箱【注册G专用】无账户密码 邮箱登陆",
  "谷歌邮箱【注册gpt专用】",
  "20-24GMAIL邮箱/2FA/随机地区(看教程还不会使用的别拍)",
  "随机2022-2025年左右注册GMAIL邮箱/2FA/",
  "🟨【个人谷歌邮箱Gmail】时间23-24年左右注册GMAIL邮箱/辅助邮箱/2FA/随机地区 质保首登🟡自动发货",
  "🟨【21-26年老号】谷歌邮箱成品老号·Gmail带2fa链接·包登录🟡自动发货",
]) {
  const result = classifyProduct(title, "注册gpt专用或提供登录说明", rules);
  assert.equal(result.category, "gemini");
  assert.equal(result.subtype, "gmail");
  assert.equal(result.brand, "gemini");
  assert.equal(result.durationLabel, "Gmail");
  const normalized = normalizeLdxpProduct({
    goods_key: "gmail-reg-test",
    name: title,
    description: "时间20-24年左右注册GMAIL邮箱/2FA/美区 登录地址 accounts.google.com",
    price: "12.00",
    extend: { stock_count: "10" },
    link: "/item/gmail-reg-test",
  }, { id: "ldxp-test", name: "test", url: "https://pay.ldxp.cn/shop/test", adapter: "ldxp" }, rules);
  assert.notEqual(normalized, null);
  assert.equal(normalized.category, "gemini");
  assert.equal(normalized.subtype, "gmail");
}

// 确保合法的使用谷歌邮箱/Gmail的 Plus 成品号不被误杀
assert.equal(
  classifyProduct("【已接马】爆款Plus成品 谷歌邮箱家宽IP注册", "支持Codex开发环境与网页登录", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("【质保3天】谷歌邮箱plus会员月卡质保3天越南momo渠道", "codex绑定手机卡即可使用", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("G Plus 成品号|未接马|gmail邮箱|越南直卡渠道", "", rules).subtype,
  "plus",
);

// 8. ACG 价格倒挂与容错测试
assert.equal(resolveAcgPrice({ price: 66, user_price: 660 }), 660);
assert.equal(resolveAcgPrice({ price: 130, user_price: 130 }), 130);
assert.equal(resolveAcgPrice({ price: 100, user_price: 90 }), 100);
assert.equal(resolveAcgPrice({ price: null, user_price: 660 }), 660);
assert.equal(resolveAcgPrice({ price: "66", user_price: "660" }), 660);

// ACG 商品价格倒挂时自动校正为 user_price
const correctedAcgPro = normalizeAcgProduct(
  {
    id: 74,
    name: "ChatGPT Pro5x 菲区卡密",
    price: 66,
    user_price: 660,
    stock: "现货充足",
    category: { name: "gpt" },
  },
  { id: "acg-mika", name: "米卡店铺", url: "https://buy.aishopstore.com/", adapter: "acg" },
  rules,
);
assert.ok(correctedAcgPro);
assert.equal(correctedAcgPro.price, 660);
assert.equal(correctedAcgPro.subtype, "pro_5x");

// 9. 品类价格下限与异常价格拦截测试
assert.equal(isBlockedPrice(66, "codex", "pro_5x"), true);
assert.equal(isBlockedPrice(149, "codex", "pro_5x"), true);
assert.equal(isBlockedPrice(150, "codex", "pro_5x"), false);
assert.equal(isBlockedPrice(660, "codex", "pro_5x"), false);
assert.equal(isBlockedPrice(50, "codex", "pro_20x"), true);
assert.equal(isBlockedPrice(200, "codex", "pro_20x"), false);
assert.equal(isBlockedPrice(149, "gemini", "ultra_5x"), true);
assert.equal(isBlockedPrice(360, "gemini", "ultra_5x"), false);
assert.equal(isBlockedPrice(199, "gemini", "ultra_20x"), true);
assert.equal(isBlockedPrice(522, "gemini", "ultra_20x"), false);
assert.equal(isBlockedPrice(2500, "codex", "pro_5x"), true);
assert.equal(isBlockedPrice(0, "codex", "free"), true);
assert.equal(isBlockedPrice(-10, "codex", "plus"), true);

// 无法通过 user_price 校正且低于品类下限的 Pro 5x 商品应被过滤拦截
const uncorrectableAcgPro = normalizeAcgProduct(
  {
    id: 7499,
    name: "ChatGPT Pro5x 菲区卡密",
    price: 66,
    user_price: 66,
    stock: "现货充足",
    category: { name: "gpt" },
  },
  { id: "acg-mika", name: "米卡店铺", url: "https://buy.aishopstore.com/", adapter: "acg" },
  rules,
);
assert.equal(uncorrectableAcgPro, null);

// 10. 手工维护个例白名单 / 黑名单短路匹配测试 (manualOverrides)
const manualPlusResult = classifyProduct(
  "(质保30天)手搓一卡一指纹G 成品号 - 屎黄手搓品",
  "默认大家都是成年人...",
  rules,
);
assert.equal(manualPlusResult.category, "codex");
assert.equal(manualPlusResult.subtype, "plus");
assert.equal(manualPlusResult.confidence, 1.0);
assert.ok(manualPlusResult.matchReasons[0].includes("命中手工维护白名单: codex/plus"));

const manualSmsResult = classifyProduct(
  "云自营👑Plus｜美区Codex接-码｜AI_云顶👑客户专用｜其他客户请勿拍！！！",
  "",
  rules,
);
assert.equal(manualSmsResult.category, "sms");
assert.equal(manualSmsResult.subtype, "codex_sms");
assert.equal(manualSmsResult.confidence, 1.0);
assert.ok(manualSmsResult.matchReasons[0].includes("命中手工维护白名单: sms/codex_sms"));

// 测试归一化空格与大小写容错
const manualPlusSpaced = classifyProduct(
  "  (质保30天)手搓一卡一指纹g   成品号 - 屎黄手搓品  ",
  "",
  rules,
);
assert.equal(manualPlusSpaced.subtype, "plus");

// 测试 URL 与 ID 匹配维度
const customRulesWithUrlAndId = {
  ...rules,
  manualOverrides: {
    ...rules.manualOverrides,
    codex: {
      ...rules.manualOverrides.codex,
      pro_20x: [
        "https://example.com/item/special-pro",
        "custom-source:special-id",
      ],
    },
    other: {
      unknown: [
        "测试手工排除商品",
      ],
    },
  },
};

const matchedByUrl = classifyProduct("随意标题无关键字", "", customRulesWithUrlAndId, {
  url: "https://example.com/item/special-pro",
});
assert.equal(matchedByUrl.category, "codex");
assert.equal(matchedByUrl.subtype, "pro_20x");

const matchedById = classifyProduct("随意标题无关键字2", "", customRulesWithUrlAndId, {
  id: "custom-source:special-id",
});
assert.equal(matchedById.category, "codex");
assert.equal(matchedById.subtype, "pro_20x");

// 手工排除
const manualExcluded = classifyProduct("测试手工排除商品", "", customRulesWithUrlAndId);
assert.equal(manualExcluded.category, "other");

// normalizeLdxpProduct 完整流验证
const normalizedManualLdxp = normalizeLdxpProduct(
  {
    goods_key: "y477uj",
    name: "(质保30天)手搓一卡一指纹G 成品号 - 屎黄手搓品",
    description: "OpenAI 挽留期",
    price: "94.00",
    category: { name: "G Plus带质保" },
  },
  { id: "ldxp-ft7", name: "FT7", url: "https://wzyp.cn/shop/FT7", adapter: "ldxp" },
  rules,
);
assert.ok(normalizedManualLdxp);
assert.equal(normalizedManualLdxp.category, "codex");
assert.equal(normalizedManualLdxp.subtype, "plus");
assert.equal(normalizedManualLdxp.price, 94);

// 测试 gpt协议次数 丢弃 (手动黑名单与标题排除)
const gptProtocolResult = classifyProduct("gpt协议次数", "", rules);
assert.equal(gptProtocolResult.category, "other");
assert.equal(gptProtocolResult.subtype, "unknown");

const gptProtocolVariantResult = classifyProduct("【低价发卡】gpt协议次数 1000次", "", rules);
assert.equal(gptProtocolVariantResult.category, "other");
assert.equal(gptProtocolVariantResult.subtype, "unknown");

const normalizedGptProtocol = normalizeLdxpProduct(
  {
    goods_key: "protocol_test",
    name: "gpt协议次数",
    price: "10.00",
    category: { name: "协议" },
  },
  { id: "ldxp-test", name: "TestShop", url: "https://example.com/shop/test", adapter: "ldxp" },
  rules,
);
assert.equal(normalizedGptProtocol, null);

// 测试 Muse AI 商品全面过滤
const museCases = [
  "Muse AI 10亿token成品号（类似于SuperGroK bot）",
  "Muse AI成品号 带10亿token（对标SuperGro-k bot）",
  "Meta Muse AI 成品号",
  "Muse 10亿token成品号",
  "Muse成品号",
];
for (const title of museCases) {
  const res = classifyProduct(title, "Meta 旗下个人 AI 智能体 Muse", rules);
  assert.equal(res.category, "other", `Expected 'other' for ${title}`);
  assert.equal(res.subtype, "unknown", `Expected 'unknown' for ${title}`);

  const normalized = normalizeLdxpProduct(
    {
      goods_key: "muse_test",
      name: title,
      price: "50.00",
      description: "Meta Muse AI",
    },
    { id: "ldxp-test", name: "TestShop", url: "https://example.com/shop/test", adapter: "ldxp" },
    rules,
  );
  assert.equal(normalized, null, `Expected normalizeLdxpProduct to return null for ${title}`);
}

// 测试 OpenAI 新命名 Pro 100 / Pro 200 分类
const pro100Res = classifyProduct("GPT Pro 100 菲律宾区卡冲", "", rules);
assert.equal(pro100Res.category, "codex");
assert.equal(pro100Res.subtype, "pro_5x");

const pro200Res = classifyProduct("GPT Pro 200 菲律宾区卡冲", "", rules);
assert.equal(pro200Res.category, "codex");
assert.equal(pro200Res.subtype, "pro_20x");

// 测试 ACG 隐藏库存文本与状态映射
const acgSoldOut = normalizeAcgProduct(
  {
    id: 84,
    name: "GPT Plus 一个月成品账号【质保全程订阅和封号】",
    price: "120.00",
    stock: "已售罄",
    stock_state: 0,
    category: { name: "GPT" },
  },
  { id: "acg-aibuji", name: "AI补给站", url: "https://aibuji.com/", adapter: "acg" },
  rules,
);
assert.ok(acgSoldOut);
assert.equal(acgSoldOut.stockStatus, "out_of_stock");

const acgInStock = normalizeAcgProduct(
  {
    id: 51,
    name: "GPT PLUS【官方直充｜月卡｜质保30天订阅】",
    price: "132.00",
    stock: "非常多",
    stock_state: 4,
    category: { name: "GPT" },
  },
  { id: "acg-aibuji", name: "AI补给站", url: "https://aibuji.com/", adapter: "acg" },
  rules,
);
assert.ok(acgInStock);
assert.equal(acgInStock.stockStatus, "in_stock");

// 测试 Dujiao 人工代充库存合并与 Beibei 发卡字段兼容
const dujiaoManual = normalizeDujiaoProduct(
  {
    id: 16,
    slug: "chatgpt-pro-5x-philippines-monthly",
    title: { "zh-CN": "ChatGPT Pro 100（5X）月卡充值｜菲区" },
    price_amount: "680.00",
    auto_stock_available: 0,
    manual_stock_available: 1,
    stock_status: "in_stock",
    is_sold_out: false,
    category: { name: { "zh-CN": "ChatGPT" } },
  },
  { id: "dujiao-gpt-duo", name: "AI DUO", url: "https://www.gpt-duo.com/", adapter: "dujiao" },
  rules,
);
assert.ok(dujiaoManual);
assert.equal(dujiaoManual.stockCount, 1);
assert.equal(dujiaoManual.stockStatus, "in_stock");

const beibeiItem = normalizeDujiaoProduct(
  {
    id: "cmvg23pv202icuswk26bh8tft",
    slug: "chatgpt-plus-ph-account",
    title: "ChatGPT Plus 月卡｜菲区半价成品号｜官方正规充值【质保订阅】",
    price: 75,
    stock: 10,
    is_sold_out: false,
    status: "in_stock",
    category_label: "ChatGPT",
  },
  { id: "dujiao-qiuqiu", name: "球球", url: "https://qiuqiugpt.com/", adapter: "dujiao" },
  rules,
);
assert.ok(beibeiItem);
assert.equal(beibeiItem.price, 75);
assert.equal(beibeiItem.stockCount, 10);
assert.equal(beibeiItem.stockStatus, "in_stock");

// 测试托金小店等空邮箱、点数额度、Notion 等手工排除
const excludedTitles = [
  "全新微软空邮箱，用于换绑OpenAI账号（转移账号用）",
  "Codex 250点官方正规额度（开发者专属 / 正规代付）",
  "Codex 500点官方正规额度（开发者专属 / 正规代付）",
  "Codex 1000点官方正规额度（开发者专属 / 正规代付）",
  "【Claude平替】Notion AI 商业版12个月（代充），质保订阅90天【封号较少，能用Claude模型】",
];
for (const title of excludedTitles) {
  const result = classifyProduct(title, "包括 GPT5.6 等等", rules);
  assert.equal(result.category, "other", `Expected 'other' for ${title}`);
}

// Antipro 店铺回归：无须账号为Free状态 归入 plus；信用点数代充与神秘小站介绍排除
const antiproFreeStatePlus = classifyProduct(
  "【正规秒充】GPT Plus 官方充值（无须账号为Free状态）（充值是覆盖而非累计时间）",
  "自助激活： 打开充值网站自助充值激活PULS会员",
  rules,
);
assert.equal(antiproFreeStatePlus.category, "codex");
assert.equal(antiproFreeStatePlus.subtype, "plus");

for (const title of [
  "Codex 250 信用点数代充",
  "Codex 500 信用点数代充",
  "Codex 1000 信用点数代充",
]) {
  assert.equal(isCreditQuotaProduct(title), true);
  assert.equal(classifyProduct(title, "Codex 信用点数代充，额度为1000额度", rules).category, "other");
}

assert.equal(
  classifyProduct("神秘小站介绍", "目前GPT，claude系列全量支持，grok即将支持完毕。", rules).category,
  "other",
);

const antiproCdkPlus = classifyProduct(
  "《可以囤卡 自动化秒冲》 菲区CDK卡充Plus （带账单质保订阅）",
  "",
  rules,
);
assert.equal(antiproCdkPlus.category, "codex");
assert.equal(antiproCdkPlus.subtype, "plus");

// 11. 2026-11-30 未分类清洗与过滤逻辑复核回归测试
// 11.1 Emoji 马 (🐴/🐎)、自动短信验证/接短信/取码、codex接🔥、长效实卡“可以绑” -> sms/codex_sms
for (const [title, desc] of [
  ["Codex自动短信验证|美实卡|尊享急速|最快10秒|可导出所有格式|支持api对接| 推荐指数：⭐⭐⭐⭐⭐", "自动执行短信验证"],
  ["Codex自动接短信|尊享急速|最快10秒|可导出所有格式|支持api对接| 推荐指数：⭐⭐⭐⭐⭐", "自动执行短信验证"],
  ["Codex自动接短信验证10次|尊享急速|最快10秒|可导出所有格式|支持api对接| 推荐指数：⭐⭐⭐⭐⭐", "自动执行短信验证"],
  ["Codex自动接🐎|美实卡|尊享急速|最快10秒|可导出所有格式|推荐指数：⭐⭐⭐⭐⭐", "自动执行短信验证"],
  ["codex 接🐎美+1（可二次验证需新卡密）", "只能绑定codex"],
  ["Codex自动取码|尊享急速|最快10秒|可导出所有格式|支持自动/手动双模式| 推荐指数：⭐⭐⭐⭐⭐", "Codex 账号自动取码绑定手机号"],
  ["Codex自动取码10次|尊享急速|最快10秒|可导出所有格式|支持自动/手动双模式| 推荐指数：⭐⭐⭐⭐⭐", "Codex 账号自动取码绑定手机号"],
  ["【高成功率｜极力推荐】codex接🔥 VIP 加速实卡 100%接 成功率高～", "codex接🔥 VIP 加速实卡单次"],
  ["Codex 自动接🐴服务｜卡密自助提交｜codex  自动接🐴 自助接🐴 | 10次CDK", "发货格式：CDK"],
  ["【高级美国长期货】实卡codex 接马25-30天美国【可以绑2-3个codex账号】", "登录codex软件接验证码"],
]) {
  const res = classifyProduct(title, desc, rules);
  assert.equal(res.category, "sms", `Expected sms for ${title}`);
  assert.equal(res.subtype, "codex_sms", `Expected codex_sms for ${title}`);
}

// 11.2 保护带 🐴/🐎/已接短信/附送邮箱接马 的现有账号不被误判为 sms 或排除
assert.equal(
  classifyProduct("🚀源头直出🚀Plus 精品号【纯手搓】个人适用IC邮箱 未接🐴 当日新产 账密2FA格式。质保一小时", "登录codex需自行接马", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("G!P!T-Plus独享成品号，质保一小时内首登，支持登录网页，登录codex-需接🐴", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("Plus独享账号|·新注册的upi|·未接马·|codex需要接🐎", "", rules).subtype,
  "plus",
);
assert.equal(
  classifyProduct("codex free号 已接马已接短信含RT 带账密2fa成品号", "", rules).subtype,
  "free",
);
assert.equal(
  classifyProduct("G Free| 双接马+RT| 附送邮箱接马 | 可用codex", "", rules).subtype,
  "free",
);

// 11.3 纯 Gmail 用途含“可做 Codex/Claude” -> gemini/gmail
const gmailForCodex = classifyProduct(
  "AI专用个人谷歌『Gmail邮箱，可做 Codex/Claude，账密辅助邮箱』『全新白号，功能全部正常，需要干净环境登录』",
  "美国纯手工个人谷歌 Gmail 账号",
  rules,
);
assert.equal(gmailForCodex.category, "gemini");
assert.equal(gmailForCodex.subtype, "gmail");

// 11.4 个例手工白名单 -> codex/plus
assert.equal(
  classifyProduct("IC邮箱  未接马 账密2FA格式，质保一小时。", "登录codex需自行接🐴", rules, {
    url: "https://wzyp.cn/item/czn2y0",
  }).subtype,
  "plus",
);
assert.equal(
  classifyProduct("AI 1M Aple Pay", "保修范围排除 Codex、绕过Codex的工具", rules, {
    url: "https://www.16688.store/goods/G38024394",
  }).subtype,
  "plus",
);

// 11.5 点数类一律过滤 + 手工黑名单优先于白名单
for (const [title, desc, ctx] of [
  ["Codex 点数 菲区", "Codex 点数，菲区账号充值。每 250 点 ¥70", { url: "https://kelaode.vip/products/codexph" }],
  ["ChatGPT的Codex 点数充值（下单后卡密自助充值）", "ChatGPT Codex 的额度（点数）充值，不是 GPT 会员，不是 API", { url: "https://zzaibox.cn/item/510" }],
  ["ChatGPT的Codex 点数充值（下单后卡密自助充值）", "ChatGPT Codex 的额度（点数）充值", { url: "https://aibuji.com/item/510" }],
]) {
  assert.equal(isCreditQuotaProduct(title), true, `isCreditQuotaProduct should match ${title}`);
  assert.equal(classifyProduct(title, desc, rules, ctx).category, "other", `Expected other for ${title}`);
}
{
  const conflictRules = {
    ...rules,
    manualOverrides: {
      codex: { api: ["冲突测试商品"] },
      other: { unknown: ["冲突测试商品"] },
    },
  };
  assert.equal(classifyProduct("冲突测试商品", "", conflictRules).category, "other");
}

// 11.6 过滤逻辑复核：邀请奖励、配置软件、安装/定制服务、100分钟速刷、Muse0、非Codex接码、Claude KYC号、Dreamina即梦
for (const [title, desc] of [
  ["Codex 好友邀请奖励｜额度增加｜卡密自助邀请 | 邀请地址invite.550717.xyz", "Codex 好友邀请额度活动已结束"],
  ["Claude·防封·环境配置软件", "直接复制检测结果，发给 Codex、Cha🐔PT 等 AI"],
  ["codex安装费用", "官方一条龙安装价格200米"],
  ["Codex 一站式定制服务｜安装部署·网络·Plus 会员", "一站式安装部署服务"],
  ["G codex 10x 速刷（100分钟）", "人工交付"],
  ["（耐活稳定）谷歌邮箱Muse0-30亿随机额度成品账号质保1个小时，下单前看详情，必须换绑邮箱！！！", "Muse成品号"],
  ["🔥单次Claude验证码 Claude收码 Anthropic Claude验证码 短信接马 热销【智选系列】", "只支持Claude，codex接不了"],
  ["Google长效接马【15-30天】【美国ATT运营商实卡】【100%成功率接🐎】", "此产品是 Google接验证码，不是codex接验证码"],
  ["Gmail 邮箱接马 （三次码|OpenAI业务|看清楚商品说明）", "OpenAI 邮箱接码"],
  ["🔥 Google/Gmail//Gemini/YouTube 接马 美+1 有效期16-22天谷歌注册 谷歌接马 油管注册 油管接马", "只可用来接 Google、Gmail、YouTube 的验证码"],
  ["Google、Gmail、Youtube 接吗（一次码|看清楚商品说明）", "一次性接码"],
  ["谷歌邮箱扫码短信Gmail OTP 号码租用 CDK 链接获取验证码 全程保修", "租用 Gmail OTP 号码"],
  ["谷歌邮箱claude普号（已过kyc）", "Claude KYC"],
  ["Claude KYC普号-Gmail 已过认证persona", "Claude 普通账号"],
  ["Dreamina Basic 海外即梦｜成品账号7天（900-1200积分）质保1天-替代gro可用", "Dreamina 成品账号"],
]) {
  assert.equal(classifyProduct(title, desc, rules).category, "other", `Expected other for ${title}`);
}
// 保留支持 Codex 的全平台接码卡
assert.equal(
  classifyProduct("接马手机卡 用到倒闭 可接codex google claude 各种", "", rules).category,
  "sms",
);

// 11.7 Grok 五档价格下限与 Dujiao 多规格 SKU 拆分测试
assert.equal(isBlockedPrice(10, "grok", "plus", rules), true);
assert.equal(isBlockedPrice(31.97, "grok", "plus", rules), false);
assert.equal(isBlockedPrice(20, "grok", "premium", rules), true);
assert.equal(isBlockedPrice(33, "grok", "premium", rules), false);
assert.equal(isBlockedPrice(150, "grok", "super", rules), true);
assert.equal(isBlockedPrice(350, "grok", "super", rules), false);
assert.equal(isBlockedPrice(250, "grok", "ultra", rules), true);
assert.equal(isBlockedPrice(500, "grok", "ultra", rules), false);
assert.equal(isBlockedPrice(0.02, "grok", "free", rules), false);

{
  const nexakeyGrok = {
    id: 39,
    slug: "grokplus",
    title: { "zh-CN": "Grok + Cursor + X Premium" },
    description: { "zh-CN": "月付。四个档：Plus ¥58；Premium ¥210；Super ¥690；Ultra ¥1350。" },
    price_amount: "58.00",
    skus: [
      { id: 53, sku_code: "PLUS", spec_values: { "zh-CN": "Plus" }, price_amount: "58.00", auto_stock_available: 2, is_active: true },
      { id: 58, sku_code: "PREMIUMFULL", spec_values: { "zh-CN": "Premium 全价" }, price_amount: "210.00", auto_stock_available: 10, is_active: true },
      { id: 59, sku_code: "SUPERFULL", spec_values: { "zh-CN": "Super 全价" }, price_amount: "690.00", auto_stock_available: 9, is_active: true },
      { id: 60, sku_code: "ULTRAFULL", spec_values: { "zh-CN": "Ultra 全价" }, price_amount: "1350.00", auto_stock_available: 10, is_active: true },
    ],
  };
  const items = normalizeDujiaoProducts(
    nexakeyGrok,
    { id: "dujiao-nexakey", name: "NexaKey", adapter: "dujiao", url: "https://kelaode.vip" },
    rules,
  );
  assert.deepEqual(
    items.map((item) => [item.subtype, item.price, item.stockStatus, item.url]),
    [
      ["plus", 58, "low_stock", "https://kelaode.vip/products/grokplus"],
      ["premium", 210, "in_stock", "https://kelaode.vip/products/grokplus"],
      ["super", 690, "in_stock", "https://kelaode.vip/products/grokplus"],
      ["ultra", 1350, "in_stock", "https://kelaode.vip/products/grokplus"],
    ],
  );
}




