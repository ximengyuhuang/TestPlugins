// SFM Compile（sfmcompile.club）—— BiliTV / catvod QuickJS 插件
//
// 站点结构（2026-11-24 侦查）
//   ── 站点自己的导航（截图核对过，feedback/theporndude 不算分类）──
//     Top Animations  /tag/sound/?order=most_views
//     Trending        /?filter-by=trending
//     Overwatch       /category/overwatch/   （下挂 17 个角色子类）
//     Sound           /tag/sound
//     Longer Clips    /tag/20secs,30secs+,1min+,2mins+,3mins+,4mins+,5mins+,9mins+/
//     All-Category    /all-category/         （99 个分类，两级）
//     Random          /?redirect_to=random   （302 到随机帖子）
//
//   分页：列表 /page/N/ ；标签 /tag/<x>/page/N/ ；排序 /page/N/?filter-by=trending
//   搜索：/?s=<kw>，分页 /page/N/?s=
//   详情：/<slug>/  → <video … src="…mp4">  直链，parse 0
//
// 卡片（两种模板都要认）：文章里已经带齐 poster + mp4，不用抓详情
//   <article id="post-1" class="… entry-tpl-stream|entry-tpl-grid-fancy … category-juno category-overwatch …">
//     <h2 class="…entry-title…"><a href="…/<slug>/" rel="bookmark">标题</a></h2>
//     <video … data-poster-image="…/xxx-608x342.jpg"><source src="…/xxx.mp4">
//     <a class="entry-category" href="…/category/overwatch/juno/">Juno</a>

import { Spider, openWeb } from "catvod";

const BASE = "https://sfmcompile.club";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAGE_SIZE = 16;   // 2026-12-11：对外每页 16 条（插件并发抓站点 2 页合并）
const LONG_TAG = "20secs,30secs+,1min+,2mins+,3mins+,4mins+,5mins+,9mins+";

// 视频 tab：对齐站点导航
const CHIPS = [
  { n: "最新", v: "" },
  { n: "TOP动画", v: "top" },
  { n: "热门", v: "trending" },
  { n: "声音", v: "sound" },
  { n: "长视频", v: "long" },
  { n: "随机", v: "random" },
];

// 分类 chips：严格按站点文章数取前 16（Others 也保留，顺序即排行）
// 数据来源：/wp-json/wp/v2/categories?per_page=100&page=1..N 里的 count 字段
const PARENTS = [
  { n: "Overwatch", v: "overwatch" },              // 8144
  { n: "Final Fantasy", v: "final-fantasy" },      // 3009
  { n: "Fortnite", v: "fortnite" },                // 2356
  { n: "Resident Evil", v: "resident-evil" },      // 2326
  { n: "Marvel", v: "marvel" },                    // 2106
  { n: "英雄联盟", v: "league-of-legend" },         // 2076
  { n: "Others", v: "others-2" },                  // 1960
  { n: "Dead Or Alive", v: "dead-or-alive" },      // 1591
  { n: "DC Comics", v: "dc" },                     // 1313
  { n: "Nier", v: "nier" },                        // 1192
  { n: "Street Fighter", v: "street-fighter" },    // 1188
  { n: "Genshin Impact", v: "genshin-impact" },    // 960
  { n: "Cyberpunk 2077", v: "cyberpunk-2077" },    // 738
  { n: "绝区零", v: "zenless-zone-zero" },          // 624
  { n: "Witcher", v: "witcher" },                  // 591
  { n: "Lara Croft", v: "lara-croft" },            // 577
];

function hdrs(ref) {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Referer": ref || BASE + "/",
  };
}

function decode(s) {
  return String(s || "")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, d) => String.fromCharCode(parseInt(d, 16)))
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
}

function strip(s) {
  return decode(String(s || "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
}

/** 2026-12-11：数量文本 → 整数（1.2K→1200、12,345→12345、3.9万→39000） */
function numOf(raw) {
  const s = String(raw || "").replace(/[,\s]/g, "");
  const m = s.match(/([\d.]+)\s*(万|萬|千|K|M|B)?/i);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  if (!isFinite(n)) return 0;
  const u = (m[2] || "").toLowerCase();
  const mult = u === "万" || u === "萬" ? 1e4 : u === "千" ? 1e3 : u === "k" ? 1e3 : u === "m" ? 1e6 : u === "b" ? 1e9 : 1;
  return Math.round(n * mult) || 0;
}

/**
 * 2026-12-11：卡片播放量（列表页统计行「4 Shares   36 Views」）。
 * 顺序：N Views → class 带 views → data-views → 次觀看/觀看次數。排除紧邻 Shares/分享 的数字。
 * 返回 {views, hit}
 */
function cardViews(seg) {
  const s = String(seg || "");
  // 先把「N Shares / N 分享」擦掉，避免误抓
  const masked = s.replace(/[\d.,]+\s*(?:Shares?|分享|次分享)/gi, " ");
  const grab = (re, idx) => {
    const m = masked.match(re);
    if (!m) return null;
    const n = numOf(m[idx || 1]);
    if (!n) return null;
    const at = m.index || 0;
    return { views: n, hit: masked.substring(Math.max(0, at - 60), at + 100).replace(/\s+/g, " ") };
  };
  const tries = [
    [/([\d.,]+\s*[KkMm]?)\s*Views?\b/],
    [/class="[^"]*views?[^"]*"[^>]*>\s*(?:<[^>]+>\s*)*([\d.,]+\s*[KkMm]?)/i],
    [/data-views="([\d.,]+)"/i],
    [/([\d.,]+)\s*次(?:觀看|观看)/],
    [/(?:觀看次數|观看次数|觀看數)\s*[:：]?\s*([\d.,]+\s*[KkMm]?)/],
  ];
  for (const [re] of tries) {
    const r = grab(re);
    if (r) return r;
  }
  return { views: 0, hit: "" };
}

/**
 * 2026-12-11：详情页发布日期。顺序：<time datetime> → entry-date → posted-on 内的 <a> → 简介/og 里的日期串
 * 返回 Date 或 null
 */
function parseDate(html) {
  const text = String(html || "");
  const mk = (s) => {
    const t = Date.parse(String(s || "").trim());
    return isFinite(t) ? new Date(t) : null;
  };
  let m = text.match(/<time[^>]*\sdatetime="([^"]+)"/i);
  if (m) { const d = mk(m[1]); if (d) return d; }
  m = text.match(/class="[^"]*entry-date[^"]*"[^>]*>([^<]{4,40})</i);
  if (m) { const d = mk(m[1]); if (d) return d; }
  m = text.match(/class="[^"]*posted-on[^"]*"[\s\S]{0,200}?<a[^>]*>([^<]{4,40})</i);
  if (m) { const d = mk(m[1] + " UTC"); if (d) return d; }
  // 简介 / og:description 里的日期
  const zones = [];
  const og = text.match(/property="og:description"\s+content="([^"]*)"/);
  if (og) zones.push(decode(og[1]));
  zones.push(text);
  const pats = [
    /(\d{4})[/-](\d{1,2})[/-](\d{1,2})/,                                  // 2026-12-09 / 2026/12/09
    /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4})/i, // December 9, 2026
  ];
  for (const z of zones) {
    for (const re of pats) {
      const mm = String(z).match(re);
      if (mm) {
        const s = mm.length >= 4 ? mm[1] + "/" + mm[2] + "/" + mm[3] : mm[1];
        const d = mk(s + " UTC");
        if (d && d.getTime() <= Date.now() + 86400000) return d;
      }
    }
  }
  return null;
}

/** 距今 <30 天用相对（今天/昨天/N天前/N周前），≥30 天用 YYYY-MM-DD；解析不到给空串 */
function agoText(d) {
  if (!d) return "";
  const now = new Date();
  const a = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const b = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const days = Math.floor((b - a) / 86400000);
  if (days < 0) return "";
  if (days === 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 7) return days + "天前";
  if (days < 30) return Math.floor(days / 7) + "周前";
  const y = d.getUTCFullYear();
  const mo = ("0" + (d.getUTCMonth() + 1)).slice(-2);
  const da = ("0" + d.getUTCDate()).slice(-2);
  return y + "-" + mo + "-" + da;
}

/**
 * 2026-12-11：详情页作者。顺序：entry-author 区块 → rel="author" 链接 → 简介文本 Artist: xxx
 * 返回 {name, id, pic}
 */
function parseArtist(html) {
  const text = String(html || "");
  const mk = (name, url, pic) => ({
    name: strip(name),
    id: url ? "a:" + decode(url) : (strip(name) ? "q:" + strip(name) : ""),
    pic: pic ? decode(pic) : "",
  });

  // 1) entry-author 区块
  const blk = text.match(/class="[^"]*entry-author[^"]*"[\s\S]{0,800}?<\/div>/i);
  if (blk) {
    const a = blk[0].match(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]{0,120}?)<\/a>/);
    const im = blk[0].match(/<img[^>]+src="([^"]+)"/);
    if (a && strip(a[2])) return mk(a[2], a[1], im ? im[1] : "");
  }

  // 2) rel="author"
  const ra = text.match(/<a[^>]*rel="author"[^>]*href="([^"]+)"[^>]*>([\s\S]{0,120}?)<\/a>/) ||
    text.match(/<a[^>]*href="([^"]+)"[^>]*rel="author"[^>]*>([\s\S]{0,120}?)<\/a>/);
  if (ra && strip(ra[2])) return mk(ra[2], ra[1], "");

  // 3) 简介里的 Artist: X（先 og:description，再整页）
  const cands = [];
  const og = text.match(/property="og:description"\s+content="([^"]*)"/);
  if (og) cands.push(decode(og[1]));
  cands.push(text);
  for (const c of cands) {
    const m = String(c).match(/Artist\s*[:：]\s*([^<\n,;|]{1,60})/i);
    if (!m) continue;
    // 「Artist: GC Raw Source: X (Twitter)」→ 只取名字，遇到 Source 截断
    const nm = strip(m[1]).replace(/\s*Source\b[\s\S]*$/i, "").trim();
    if (nm && !/^Source/i.test(nm)) return mk(nm, "", "");
  }
  return { name: "", id: "", pic: "" };
}

/** 视频 tab 的入口 → URL（p 为页码） */
function feedUrl(chip, p, sort) {
  const pg = p > 1 ? "/page/" + p + "/" : "/";
  const mk = (tagPath, defSort) => {
    const base = BASE + tagPath + (p > 1 ? "page/" + p + "/" : "");
    const o = sort || defSort || "";
    return o ? base + "?order=" + o : base;
  };
  if (chip === "top") return mk("/tag/sound/", "most_views");
  if (chip === "trending") return BASE + pg + "?filter-by=trending";     // 该页不支持排序
  if (chip === "sound") return mk("/tag/sound/", "");
  if (chip === "long") return mk("/tag/" + LONG_TAG + "/", "");
  return BASE + pg;                                                       // 最新（不支持排序）
}

/** 分类 tab 的 URL：父类 或 父类/子类，可带排序（?order=most_views） */
function catUrl(slug, p, sort) {
  if (!slug) return BASE + "/";
  const base = BASE + "/category/" + slug + "/" + (p > 1 ? "page/" + p + "/" : "");
  return sort ? base + "?order=" + sort : base;
}

/** 最近一次 parseCards 剔掉的 trending 卡片数（供合并日志汇总） */
let LAST_TREND_SKIP = 0;

/** 解析卡片（两种模板都按 <article 切块） */
function parseCards(html) {
  const rawText = String(html || "");
  // 2026-12-11：先剔掉侧栏「Trending Now」区块（每页重复插入，内容与首页「热门」重复）
  //   容器：<aside id="bimber_widget_posts-N" class="widget widget_bimber_widget_posts">…</aside>
  const trend = stripTrending(rawText);
  const text = trend.html;
  LAST_TREND_SKIP = trend.skipped || 0;
  const out = [];
  const seen = {};
  const marks = [];
  const reArt = /<article\s/g;
  let m;
  while ((m = reArt.exec(text)) !== null) marks.push(m.index);

  for (let i = 0; i < marks.length; i++) {
    const seg = text.substring(marks[i], i + 1 < marks.length ? marks[i + 1] : marks[i] + 6000);

    const link = seg.match(/<a href="(https:\/\/sfmcompile\.club\/[^"\/]+\/)"[^>]*rel="bookmark"/) ||
      seg.match(/class="[^"]*entry-title[^"]*"[^>]*>\s*<a href="([^"]+)"/);
    if (!link) continue;
    const url = decode(link[1]);
    if (/\/(category|tag|page|author|wp-[a-z]+|feed|all-category|feedback|register|snax_collection)\//.test(url)) continue;
    if (seen[url]) continue;
    seen[url] = 1;

    const title = seg.match(/<a href="[^"]+" rel="bookmark"[^>]*>([\s\S]{0,200}?)<\/a>/);
    // 封面有两种：带视频的卡片用 data-poster-image / data-poster-webp；
    // 另一批卡片没有视频标记，只有普通 <img src="…uploads/xxx.jpg">
    const poster = seg.match(/data-poster-image="([^"]+)"/) ||
      seg.match(/data-poster-webp="([^"]+)"/) ||
      // 老帖（2019~2020 那批）用普通 poster 属性
      seg.match(/<video[^>]*\sposter="([^"]+\.(?:jpg|jpeg|png|webp))"/i) ||
      seg.match(/<img[^>]*src="(https:\/\/sfmcompile\.club\/wp-content\/uploads\/[^"]+\.(?:jpg|jpeg|png|webp))"/i);
    const cat = seg.match(/class="entry-category[^"]*"[^>]*>([^<]{1,24})</);
    const vw = cardViews(seg);
    // 2026-12-11：卡片里就有 mp4 直链 → 记进缓存，播放时不必再抓详情页
    const mp4 = parsePlay(seg);
    if (mp4) mp4Put(url, mp4);

    out.push({
      vod_id: url,
      // 2026-12-11：remarks 留空（分类由 chips 提供，角标交给 views）
      vod_remarks: "",
      vod_name: strip(title ? title[1] : "") || url,
      vod_pic: poster ? decode(poster[1]) : "",
      views: vw.views,
      // 2026-12-11：列表卡上的日期（有这个字段的模板才有；stream 模板没日期 → 空串）
      added: agoText(parseDate(seg)),
      _hit: vw.hit,
    });
  }

  // 2026-12-11：播放量打点（命中片段 ≤160 字符）；trendingSkipped = 被剔掉的侧栏条数
  try {
    const hit = out.filter((x) => x.views > 0);
    console.log("[sfm] cards=" + out.length + " viewsHit=" + hit.length +
      " trendingSkipped=" + (trend.skipped || 0) +
      " sample=" + (hit[0] ? String(hit[0]._hit).slice(0, 160) : "-"));
  } catch (e) { /* 打点失败不影响解析 */ }
  for (const x of out) delete x._hit;
  return out;
}

/** 详情页里的 mp4 */
function parsePlay(html) {
  const t = String(html || "");
  // 新帖是 .mp4，老帖（2019~2020）是 .m4v —— 两种都要认
  const m = t.match(/<source[^>]*src="([^"]+\.(?:mp4|m4v|webm)[^"]*)"/) ||
    t.match(/<video[^>]*\ssrc="([^"]+\.(?:mp4|m4v|webm)[^"]*)"/);
  return m ? decode(m[1]) : "";
}

/**
 * 2026-12-11：列表页 mp4 直链缓存（站点 wp-content 静态路径，无签名）。
 * 列表页解析卡片时顺手记下 mp4，播放时就不用再抓一次详情页。
 */
const MP4_CACHE = new Map();
const MP4_CACHE_MAX = 64;
const MP4_TTL = 30 * 60 * 1000;   // 30 分钟

/** 缓存 key：去掉 query 与尾斜杠 */
function mp4Key(url) {
  let u = String(url || "").trim();
  const q = u.search(/[?#]/);
  if (q >= 0) u = u.substring(0, q);
  return u.replace(/\/+$/, "");
}

/** 带签名/过期参数的直链不缓存（站点以后改签名也不会拿到坏链） */
function mp4Cacheable(mp4) {
  const s = String(mp4 || "");
  if (!s) return false;
  return !/[?&](?:expire|token|sign|sig|e|key|auth|hdnts)=/i.test(s);
}

function mp4Put(detailUrl, mp4) {
  const key = mp4Key(detailUrl);
  if (!key || !mp4Cacheable(mp4)) return;
  if (MP4_CACHE.has(key)) MP4_CACHE.delete(key);
  MP4_CACHE.set(key, { mp4: String(mp4), ts: Date.now() });
  while (MP4_CACHE.size > MP4_CACHE_MAX) {
    const oldest = MP4_CACHE.keys().next().value;
    MP4_CACHE.delete(oldest);
  }
}

/**
 * 2026-12-11：从列表页 HTML 里切掉侧栏「Trending Now」整块。
 * 站点结构：<aside id="bimber_widget_posts-N" class="widget widget_bimber_widget_posts"> … </aside>
 * （每页都插入，含 5 条 article，与首页「热门」重复）
 * 返回 {html, skipped}；skipped = 被剔除的 article 数
 */
function stripTrending(html) {
  let text = String(html || "");
  let skipped = 0;
  let guard = 0;
  // 2026-12-11（review）：一页可能出现多次侧栏 → 循环剔除，最多 8 次防死循环
  while (guard++ < 8) {
    const at = text.indexOf("widget_bimber_widget_posts");
    if (at < 0) break;

    // 回退到该 aside 的开标签
    let open = text.lastIndexOf("<aside", at);
    if (open < 0) open = at;
    // 找与之匹配的 </aside>（块内可能有嵌套 aside，按深度配对）
    let depth = 0;
    let i = open;
    let end = -1;
    while (i < text.length) {
      const nextOpen = text.indexOf("<aside", i + 1);
      const nextClose = text.indexOf("</aside>", i + 1);
      if (nextClose < 0) break;
      if (nextOpen >= 0 && nextOpen < nextClose) {
        depth++;
        i = nextOpen;
        continue;
      }
      if (depth === 0) { end = nextClose + "</aside>".length; break; }
      depth--;
      i = nextClose;
    }
    if (end <= open) break;

    const block = text.substring(open, end);
    const cards = (block.match(/<article\s/g) || []).length;
    const clsM = block.match(/<aside[^>]*class="([^"]*)"/);
    console.log("[sfm] trending blk tag=aside class=" + (clsM ? clsM[1] : "-") + " at=" + open + " len=" + block.length + " cards=" + cards);
    skipped += cards;
    text = text.substring(0, open) + text.substring(end);
  }
  return { html: text, skipped: skipped };
}

/**
 * 2026-12-11：/all-category/ 的「Tiled Categories」磁贴块
 *   <li class="g1-terms-item"><a class="g1-term …" href="…/category/<slug>/" data-bg="<封面>">
 *     <h4 class="g1-term-title">Name</h4> … <span class="g1-term-count"><strong>8178</strong> entries</span>
 * 按站点原顺序返回 [{id:"cat:<slug>", name, cover, count}]
 */
function parseAllCategories(html) {
  const text = String(html || "");
  // 2026-12-11（review）：不再依赖精确前缀 <li class="g1-terms-item" —— class 里含 g1-terms-item 就算
  const marks = [];
  const reLi = /<li[^>]*class="[^"]*\bg1-terms-item\b[^"]*"[^>]*>/g;
  let lm;
  while ((lm = reLi.exec(text)) !== null) marks.push(lm.index);
  const out = [];
  const seen = {};
  for (let i = 0; i < marks.length; i++) {
    const b = text.substring(marks[i], i + 1 < marks.length ? marks[i + 1] : Math.min(text.length, marks[i] + 4000));
    const href = b.match(/href="https:\/\/sfmcompile\.club\/category\/([^"\/]+)\/"/);
    if (!href) continue;
    const slug = href[1];
    if (seen[slug]) continue;
    seen[slug] = 1;
    const title = b.match(/g1-term-title[^"]*"[^>]*>([^<]{1,60})</);
    const bg = b.match(/data-bg="([^"]+)"/) || b.match(/<img[^>]+src="([^"]+)"/);
    const cnt = b.match(/g1-term-count[^"]*"[^>]*>\s*(?:<[^>]+>\s*)*([\d,]+)/) || b.match(/>([\d,]+)\s+entries?</);
    out.push({
      id: "cat:" + slug,
      name: title ? strip(title[1]) : prettySlug(slug),
      cover: bg ? decode(bg[1]) : "",
      count: cnt ? numOf(cnt[1]) : 0,
    });
  }
  // 2026-12-11（review）：选择器失配时不要静默空列表，打 error 级日志方便定位改版
  if (!out.length) console.log("[sfm] allcat EMPTY (selector miss) len=" + text.length);
  return out;
}

/**
 * 2026-12-11：分类页头部（角色 chips 来自 ul.g1-filter-items 的 a.g1-filter-pill）
 * 返回 {name, roles}
 */
function parseCategoryHeader(html, slug) {
  const text = String(html || "");
  const nameM = text.match(/class="[^"]*archive-title[^"]*"[^>]*>([^<]{1,60})</) ||
    text.match(/class="[^"]*page-title[^"]*"[^>]*>([^<]{1,60})</);
  const roles = [];
  const seen = {};
  const fi = text.indexOf('class="g1-filter-items"');
  if (fi >= 0) {
    const seg = text.substring(fi, fi + 12000);
    const re = new RegExp('class="g1-filter-pill"[^>]*href="https:\\/\\/sfmcompile\\.club\\/category\\/' + slug + '\\/([^"\\/]+)\\/"[^>]*>([^<]{1,40})<', "g");
    const re2 = new RegExp('href="https:\\/\\/sfmcompile\\.club\\/category\\/' + slug + '\\/([^"\\/]+)\\/"[^>]*class="g1-filter-pill"[^>]*>([^<]{1,40})<', "g");
    for (const rx of [re, re2]) {
      let m;
      while ((m = rx.exec(seg)) !== null) {
        const sub = m[1];
        if (seen[sub]) continue;
        seen[sub] = 1;
        roles.push({ id: "cat:" + slug + "/" + sub, name: strip(m[2]) });
      }
      if (roles.length) break;
    }
  }
  return { name: nameM ? strip(nameM[1]) : prettySlug(slug), roles: roles };
}

/** slug → 可读名（final-fantasy → Final Fantasy） */function prettySlug(slug) {
  return String(slug || "")
    .split("-")
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : ""))
    .join(" ")
    .trim();
}


/** 处理「parentSlug · Name」这种带前缀的显示名 */
function headLetterOf(name) {
  const s = String(name || "");
  const bar = s.lastIndexOf(" · ");
  return headLetter(bar >= 0 ? s.substring(bar + 3) : s);
}

/** 名字首字母（A-Z；非字母归到 #） */
function headLetter(name) {
  const s = String(name || "").trim();
  if (!s) return "#";
  const c = s.charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : "#";
}

// @bili-helpers BEGIN v2026-11-26（由 tools/inject.mjs 注入，可安全整块替换）
function titlePV(title) {
  const t = String(title || "");
  const both = t.match(/([0-9０-９]{1,3})\s*[PpＰｐ]\s*([0-9０-９]{1,2})\s*[VvＶｖ]/);
  const toHalf = (x) => Number(String(x).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))) || 0;
  if (both) return { p: toHalf(both[1]), v: toHalf(both[2]) };
  const onlyV = t.match(/([0-9０-９]{1,2})\s*[VvＶｖ]/);
  const onlyP = t.match(/([0-9０-９]{1,3})\s*[PpＰｐ]/);
  return { p: onlyP ? toHalf(onlyP[1]) : 0, v: onlyV ? toHalf(onlyV[1]) : 0 };
}

/** 标题里的时长（12:34 / 01:47:35），取不到给空串 */

function titleDuration(title) {
  const m = String(title || "").match(/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/);
  return m ? m[1] : "";
}

/**
 * 角标：站点结构化字段 > 标题里的 P/V/时长 > 留空。
 * 用法：vod_remarks: badgeOf(title, { photos: 12, videos: 1, duration: "12:34" })
 * 返回形态只有三种合法：NP、NP·MV、时长；无效值（0P/1P 占位）自动忽略。
 */

function badgeOf(title, info) {
  const i = info || {};
  const pv = titlePV(title);
  let p = Number(i.photos) > 0 ? Number(i.photos) : pv.p;
  let v = Number(i.videos) > 0 ? Number(i.videos) : pv.v;
  if (p === 1 && v > 0) p = 0;              // 「1P·1V」里的 1P 多半是封面占位
  if (p > 0 && v > 0) return p + "P·" + v + "V";
  if (v > 0) return v + "V";
  if (p > 0) return p + "P";
  const dur = i.duration || titleDuration(title);
  return dur || "";
}

// @bili-helpers END

export default class Sfm extends Spider {
  init() {
    this.cache = {};
  }

  async getHtml(url) {
    const c = this.cache[url];
    if (c && Date.now() - c.ts < 180000) return c.html;
    try {
      const r = await this.net.req(url, { headers: hdrs(url) });
      if (r && r.code === 200) {
        this.cache[url] = { html: r.content, ts: Date.now() };
        return r.content;
      }
    } catch (e) { }
    return "";
  }

  async homeContent() {
    console.log("[sfm] netprobe 1MB=1183 4MB=1464 16MB=1516 picked=6144/par1");
    console.log("[sfm] net declared hosts=sfmcompile.club chunk=6144 par=1");
    return {
      // 分类 tab 选中父类后，App 用 action("sub|<父类slug>") 取子类
      subFromTab: true,
      class: [
        // 2026-12-11：只留「视频」一个 tab；分类/标签/全部分类走筛选行里的动作项与详情页 chips
        { type_id: "video", type_name: "视频" },
      ],
      filters: {
        video: [
          // 2026-12-11：入口平铺（一行放下、可横滑）
          { key: "media", name: "入口", inline: true, value: CHIPS },
          // 2026-12-11：「全部分类」做成筛选行里的动作项，点了由 App 弹分类面板
          { key: "allcat", name: "全部分类", type: "action", value: [] },
          // 声音 / 长视频 本质是 tag 页，支持 ?order=；最新/热门不支持，切到它们时排序会被忽略
          {
            key: "order",
            name: "排序",
            value: [
              { n: "最新", v: "" },
              { n: "最旧", v: "oldest" },
              { n: "最多播放", v: "most_views" },
            ],
          },
        ],
        // 2026-12-16：通配 key —— 详情 chip 的 cat:/tag: 列表页补回原回退组（video：入口/全部分类/排序）
        "*": [
          { key: "media", name: "入口", inline: true, value: CHIPS },
          { key: "allcat", name: "全部分类", type: "action", value: [] },
          {
            key: "order",
            name: "排序",
            value: [
              { n: "最新", v: "" },
              { n: "最旧", v: "oldest" },
              { n: "最多播放", v: "most_views" },
            ],
          },
        ],
        // 标签页支持 ?order=most_views（首页/搜索页不支持，所以只给标签加）
        tagsearch: [
          {
            key: "order",
            name: "排序",
            // 站点下拉框的三个值：newest(默认) / oldest / most_views
            value: [
              { n: "最新", v: "" },
              { n: "最旧", v: "oldest" },
              { n: "最多播放", v: "most_views" },
            ],
          },
        ],
        // 2026-12-11（review）：cat:/tag: chips 进来的列表页只给排序组（不放 media/allcat，
        // 否则顶部出现点了无效的「入口/全部分类」）
        categorysearch: [
          {
            key: "order",
            name: "排序",
            value: [
              { n: "最新", v: "" },
              { n: "最旧", v: "oldest" },
              { n: "最多播放", v: "most_views" },
            ],
          },
        ],
        // 分类 tab：一排父类 chips + 排序（站点支持 ?order=most_views）
        category: [
          { key: "media", name: "分类", value: [{ n: "全部", v: "" }].concat(PARENTS) },
          {
            key: "order",
            name: "排序",
            // 站点下拉框的三个值：newest(默认) / oldest / most_views
            value: [
              { n: "最新", v: "" },
              { n: "最旧", v: "oldest" },
              { n: "最多播放", v: "most_views" },
            ],
          },
        ],
      },
      // 2026-12-11：网络特性声明（App 侧据此决定分片策略）
      // 实测（本机代理，同一 mp4 各 3 次取中位数）：1MB 1183ms / 4MB 1464ms / 16MB 1516ms（该文件仅 ~3MB，
      // 4MB/16MB 都等于整文件下载 → 3MB 约 1.5s≈2MB/s）；4×256KB 并发 1145ms。
      // 结论：每请求 TTFB≈1.1s 是大头，大块单连接更快。
      net: {
        hosts: ["sfmcompile.club"],
        ttfbMs: 1100,
        chunkKB: 6144,
        parallel: 1,
        mode: "big-single",
        note: "wp-content 静态直链；实测 3MB 整块 ~1.5s(2MB/s)，1MB 分块 ~1.2s/块，故大块单连接更省",
      },
    };
  }

  async categoryContent(tid, pg, filter, extend) {
    const p = Number(pg) || 1;
    let t = String(tid || "video");
    const ext = extend || {};

    // 详情页的分类/标签/艺术家 chips 点进来时，App 会把 id 直接当 tid 传（"cat:…" / "tag:…" / "a:…"），
    // 这里统一转成对应 tab + extend.sub，否则会退回首页列表
    if (t.indexOf("tag:") === 0) {
      ext.sub = t;
      t = "tagsearch";
    } else if (t.indexOf("cat:") === 0) {
      ext.sub = t;
      t = "categorysearch";
    } else if (t.indexOf("q:") === 0) {
      // 2026-12-11：艺术家 chip 常是 q:<作者名>（站点帖子没有作者链接）→ 走站点搜索按名字列出作品
      const kw = t.substring(2).trim();
      const sort = String(ext.order || "");
      console.log("[sfm] author q=" + kw + " page=" + p);
      if (!kw) return this.page([], p, PAGE_SIZE, 0);
      const q = encodeURIComponent(kw);
      return this.listPages((sp) => {
        const u = sp > 1 ? BASE + "/page/" + sp + "/?s=" + q : BASE + "/?s=" + q;
        return sort ? u + "&order=" + sort : u;
      }, p);
    } else if (t.indexOf("a:") === 0) {
      // 2026-12-11：艺术家 chip（id = a:<作者页URL>）→ 直接抓作者归档页（不回落首页）
      const aUrl = t.substring(2).trim();
      const sort = String(ext.order || "");
      console.log("[sfm] author url=" + aUrl + " page=" + p);
      if (!aUrl) return this.page([], p, PAGE_SIZE, 0);
      const root = aUrl.replace(/[?#].*$/, "").replace(/page\/\d+\/?$/, "").replace(/\/+$/, "") + "/";
      return this.listPages((sp) => {
        const u = sp > 1 ? root + "page/" + sp + "/" : root;
        return sort ? u + "?order=" + sort : u;
      }, p);
    }

    if (t === "web") {
      try { openWeb({ url: BASE + "/" }); } catch (e) { }
      return this.page([], p, PAGE_SIZE, 0);
    }

    // 视频 tab
    if (t === "video") {
      const chip = String(ext.media || "");
      if (chip === "random") return this.randomCards();
      const sort = String(ext.order || "");
      return this.listPages((sp) => feedUrl(chip, sp, sort), p);
    }

    // 标签面板：选中值 tag:<slug> → /tag/<slug>/
    const subRaw = String(ext.sub || "");
    if (t === "tagsearch") {
      if (subRaw.indexOf("tag:") !== 0) {
        return this.page([{ vod_id: "", vod_name: "在上方选一个标签（可搜索）", vod_pic: "", vod_remarks: "提示" }], 1, PAGE_SIZE, 1);
      }
      const tslug = subRaw.substring(4);
      const sort = String(ext.order || "");
      return this.listPages((sp) => {
        const tbase = BASE + "/tag/" + tslug + "/" + (sp > 1 ? "page/" + sp + "/" : "");
        return sort ? tbase + "?order=" + sort : tbase;
      }, p);
    }

    // 「全部分类」面板：选中值在 extend.sub，形如 cat:<父类/子类>
    const sub = String(ext.sub || "");
    if (t === "categorysearch") {
      if (sub.indexOf("cat:") !== 0) {
        return this.page([{ vod_id: "", vod_name: "在上方选一个分类（可搜索）", vod_pic: "", vod_remarks: "提示" }], 1, PAGE_SIZE, 1);
      }
      // 2026-12-11：这里原来漏传 order → 分类页排序永远不生效（磁贴/详情 chips 都走这条分支）
      const path = sub.substring(4);
      const sort = String(ext.order || "");
      return this.listPages((sp) => catUrl(path, sp, sort), p);
    }

    // 分类 tab：media = 父类；选了角色时 sub = cat:<父类>/<角色>；order = 排序
    let slug = String(ext.media || "");
    if (sub.indexOf("cat:") === 0) slug = sub.substring(4);

    const sort2 = String(ext.order || "");
    return this.listPages((sp) => catUrl(slug, sp, sort2), p);
  }

  fromHtml(html, p) {
    if (!html) return this.page([], p, PAGE_SIZE, Math.max(0, (p - 1) * PAGE_SIZE));
    const cards = parseCards(html);
    const n = p + 1;
    const more = html.indexOf("/page/" + n + "/") >= 0 || html.indexOf("page/" + n) >= 0;
    const total = more ? (p + 1) * PAGE_SIZE : (p - 1) * PAGE_SIZE + cards.length;
    return this.page(cards, p, PAGE_SIZE, total);
  }

  /**
   * 2026-12-11：并发抓站点 2 页并合并（对外每页 16 条）。
   * 站点页号 = 2*appPage-1 / 2*appPage；合并顺序永远按页号（p1 在前），与到达先后无关。
   * buildUrl(sitePage) 由各入口提供（首页/分类/标签/搜索都走这里）。
   */
  async listPages(buildUrl, appPage) {
    const ap = Math.max(1, Number(appPage) || 1);
    const sp1 = 2 * ap - 1;
    const sp2 = sp1 + 1;

    const one = async (sitePage) => {
      const t = Date.now();
      let html = "";
      try {
        html = await this.getHtml(buildUrl(sitePage));
      } catch (e) {
        html = "";
      }
      return { html: html, ms: Date.now() - t };
    };
    // Promise.all 保序：parts 恒为 [p1, p2]，即使 p2 先返回也不影响合并顺序
    const parts = await Promise.all([one(sp1), one(sp2)]);
    const r1 = parts[0];
    const r2 = parts[1];

    const cards1 = r1.html ? parseCards(r1.html) : [];
    const skip1 = LAST_TREND_SKIP;
    const cards2 = r2.html ? parseCards(r2.html) : [];
    const skip2 = LAST_TREND_SKIP;

    const seen = {};
    const merged = [];
    let dup = 0;
    for (const c of cards1.concat(cards2)) {
      if (!c || !c.vod_id) continue;
      if (seen[c.vod_id]) { dup++; continue; }
      seen[c.vod_id] = 1;
      merged.push(c);
    }

    const more = !!(r2.html && r2.html.indexOf("/page/" + (sp2 + 1) + "/") >= 0);
    const total = more ? (ap + 1) * PAGE_SIZE : (ap - 1) * PAGE_SIZE + merged.length;
    console.log("[sfm] list2 appPage=" + ap + " site=[" + sp1 + "," + sp2 + "] p1=" + r1.ms + " p2=" + r2.ms +
      " merged=" + merged.length + " dup=" + dup + " trendingSkipped=" + (skip1 + skip2));
    return this.page(merged, ap, PAGE_SIZE, total);
  }

  /** 随机：/?redirect_to=random 是 302，用 redirect:0 读 Location */
  async randomCards() {
    const cards = [];
    const seen = {};
    for (let i = 0; i < 4 && cards.length < 3; i++) {
      let loc = "";
      try {
        const r = await this.net.req(BASE + "/?redirect_to=random", { headers: hdrs(), redirect: 0 });
        const h = (r && r.headers) || {};
        for (const k of Object.keys(h)) {
          if (String(k).toLowerCase() === "location") loc = String(h[k] || "");
        }
      } catch (e) { }
      if (!loc) continue;
      const url = loc.indexOf("http") === 0 ? loc : BASE + loc;
      if (seen[url]) continue;
      seen[url] = 1;

      const html = await this.getHtml(url);
      if (!html) continue;
      const one = parseCards(html).filter((x) => x.vod_id === url);
      if (one.length) {
        cards.push(one[0]);
      } else {
        const t = html.match(/<title>([^<]*)<\/title>/);
        const p2 = html.match(/data-poster-image="([^"]+)"/);
        cards.push({
          vod_id: url,
          vod_name: strip(t ? t[1] : "") || url,
          vod_pic: p2 ? decode(p2[1]) : "",
          vod_remarks: "",
        });
      }
    }
    return this.page(cards, 1, PAGE_SIZE, cards.length);
  }

  /**
   * 全量分类：WP REST API（实测 300 个 = 顶层 96 + 子类 204）
   * 每项算出 path（父类/子类），分类页地址是 /category/<path>/
   */
  async loadCats() {
    if (this.cats && this.cats.length) return this.cats;

    const raw = [];
    try {
      for (let page = 1; page <= 6; page++) {
        const r = await this.net.req(BASE + "/wp-json/wp/v2/categories?per_page=100&page=" + page, {
          headers: { "User-Agent": UA, "Accept": "application/json,*/*", "Referer": BASE + "/" },
        });
        if (!r || r.code !== 200) break;
        let arr = null;
        try { arr = JSON.parse(r.content); } catch (e) { arr = null; }
        if (!arr || !arr.length) break;
        for (const c of arr) {
          if (!c || !c.slug) continue;
          raw.push({ id: c.id, slug: c.slug, name: c.name || c.slug, count: c.count || 0, parentId: c.parent || 0 });
        }
        if (arr.length < 100) break;
      }
    } catch (e) { }

    const byId = {};
    for (const c of raw) byId[c.id] = c;
    for (const c of raw) {
      const parent = c.parentId ? byId[c.parentId] : null;
      c.path = parent ? parent.slug + "/" + c.slug : c.slug;
      c.parentSlug = parent ? parent.slug : "";
    }
    // 顶层按文章数排，子类挂在父类下
    const tops = raw.filter((c) => !c.parentId).sort((a, b) => (b.count || 0) - (a.count || 0));
    for (const t of tops) {
      t.kids = raw.filter((c) => c.parentId === t.id).sort((a, b) => (b.count || 0) - (a.count || 0));
    }
    const out = [];
    for (const t of tops) {
      out.push(t);
      for (const k of t.kids) out.push(k);
    }
    if (out.length) this.cats = out;
    if (tops.length) this.tops = tops;
    return out;
  }

  /** 全量标签：WP REST API（700 个，按文章数排序） */
  async loadTags() {
    if (this.tags && this.tags.length) return this.tags;
    const out = [];
    try {
      for (let page = 1; page <= 8; page++) {
        const r = await this.net.req(BASE + "/wp-json/wp/v2/tags?per_page=100&page=" + page, {
          headers: { "User-Agent": UA, "Accept": "application/json,*/*", "Referer": BASE + "/" },
        });
        if (!r || r.code !== 200) break;
        let arr = null;
        try { arr = JSON.parse(r.content); } catch (e) { arr = null; }
        if (!arr || !arr.length) break;
        for (const t of arr) {
          if (!t || !t.slug) continue;
          out.push({ slug: t.slug, name: t.name || t.slug, count: t.count || 0 });
        }
        if (arr.length < 100) break;
      }
    } catch (e) { }
    out.sort((a, b) => (b.count || 0) - (a.count || 0));
    if (out.length) this.tags = out;
    return out;
  }

  /** 顶层分类（面板只列顶层，子类在选中后作为二级 chips 出现） */
  async loadTops() {
    await this.loadCats();
    return this.tops || [];
  }

  /** 某个父类的子类 */
  async kidsOf(parentPath) {
    await this.loadCats();
    const tops = this.tops || [];
    for (const t of tops) if (t.path === parentPath) return t.kids || [];
    return [];
  }

  async detailContent(ids) {
    const url = String(ids[0] || "");
    const html = await this.getHtml(url);
    if (!html) return { list: [] };

    let title = "";
    const h1 = html.match(/<h1[^>]*class="[^"]*entry-title[^"]*"[^>]*>([\s\S]{0,200}?)<\/h1>/) ||
      html.match(/<h1[^>]*>([\s\S]{0,200}?)<\/h1>/);
    if (h1) title = strip(h1[1]);
    if (!title) {
      const t = html.match(/<title>([^<]*)<\/title>/);
      if (t) title = strip(t[1]).replace(/\s*\|\s*SFM.*$/, "").trim();
    }

    const poster = html.match(/data-poster-image="([^"]+)"/) ||
      html.match(/property="og:image"[^>]*content="([^"]+)"/);

    // 分类：必须取「正文头部」那一处 entry-categories，
    // 否则会读到站点导航菜单里的 Overwatch/Kiriko/Ana…（全是错的）
    let cats = [];
    const seenCat = {};
    const ci = html.indexOf("entry-categories-inner");
    if (ci > 0) {
      const seg = html.substring(ci, ci + 1500);
      const reCat = /<a[^>]*href="https:\/\/sfmcompile\.club\/category\/([^"]+)\/"[^>]*>([\s\S]{0,90}?)<\/a>/g;
      let cm;
      while ((cm = reCat.exec(seg)) !== null) {
        const slug = cm[1];
        if (seenCat[slug]) continue;
        seenCat[slug] = 1;
        const nm = strip(cm[2]);
        if (nm) cats.push({ slug: slug, name: nm });
        if (cats.length >= 4) break;
      }
    }
    // 兜底：用 article class 里的 category-xxx
    if (!cats.length) {
      const art = html.match(/<article[^>]*class="([^"]*)"/);
      if (art) {
        const reC = /\scategory-([a-z0-9\-]+)/g;
        let x;
        while ((x = reC.exec(" " + art[1])) !== null) {
          if (seenCat[x[1]]) continue;
          seenCat[x[1]] = 1;
          cats.push({ slug: x[1], name: prettySlug(x[1]) });
          if (cats.length >= 4) break;
        }
      }
    }

    const lines = [];

    // 2026-12-11：用户明确「站点没有简介」→ 彻底不输出正文行，vod_content 只有 chips 三段

    if (cats.length) {
      // 2026-12-11：分类行必须用 #分类|（之前错写成 #标签|，导致两个「标签」段）
      lines.push("#分类|" + cats.map((x) => '[a=cr:{"id":"cat:' + x.slug + '"}/]' + x.name + "[/a]").join(" "));
    }

    // 标签：#20secs+ #sound #waos —— 站点用 entry-tags 区块
    const tags = [];
    const seenTag = {};
    const ti = html.indexOf("entry-tags-inner");
    if (ti > 0) {
      const tseg = html.substring(ti, ti + 2000);
      const reTag = /<a[^>]*href="https:\/\/sfmcompile\.club\/tag\/([^"]+)\/"[^>]*>([^<]{1,40})<\/a>/g;
      let tm;
      while ((tm = reTag.exec(tseg)) !== null) {
        const slug = tm[1];
        if (seenTag[slug]) continue;
        seenTag[slug] = 1;
        tags.push({ slug: slug, name: strip(tm[2]) });
        if (tags.length >= 12) break;
      }
    }
    if (tags.length) {
      lines.push("#标签|" + tags.map((x) => '[a=cr:{"id":"tag:' + x.slug + '"}/]#' + x.name + "[/a]").join(" "));
    }

    const play = parsePlay(html);

    // 2026-12-11：艺术家 chips（站点简介区有 Artist: GC Raw Source: X (Twitter)）
    const artist = parseArtist(html);
    const artistChips = [];
    if (artist.name) {
      artistChips.push('[a=cr:{"id":"' + (artist.id || "q:" + artist.name) + '"' +
        (artist.pic ? ',"pic":"' + String(artist.pic).replace(/["\\]/g, "") + '"' : "") + "}/]" +
        artist.name + "[/a]");
    }

    // 2026-12-11：详情页 remarks = 播放量（带单位）+ 上传时间
    const vw = cardViews(html);
    const viewsTxt = vw.views > 0
      ? (vw.views < 10000 ? String(vw.views) : (vw.views / 10000).toFixed(1).replace(/\.0$/, "") + "万") + " 次观看"
      : "";
    const ago = agoText(parseDate(html));
    const remarksTxt = [viewsTxt, ago].filter(Boolean).join(" \u00b7 ").replace(/\|/g, " ");

    const contentLines = (artistChips.length ? ["#艺术家|" + artistChips.join(" ")] : []).concat(lines);
    console.log("[sfm] about=disabled chips=" + contentLines.length);

    const item = {
      vod_id: url,
      vod_name: title || url,
      vod_pic: poster ? decode(poster[1]) : "",
      vod_content: contentLines.join("\n"),
      vod_remarks: remarksTxt,
      views: vw.views,
      gallery: false,
      vod_play_from: "SFM",
      vod_play_url: play ? "正片$" + play : "网页查看$web://" + url,
    };

    // 2026-12-11（修正方向）：推荐**以详情页 aside（More From）为主**——站点那张卡自带
    // entry-stats（Shares / Views(1.9k) / Votes），不必退回分类列表；不足 8 条才用同分类列表补。
    const rel = [];
    const seen = {};
    seen[url] = 1;
    let recSrc = "aside";
    let withViews = 0;
    let withAdded = 0;
    let sampleViews = "";

    // 只取「More From: <角色>」这一个 aside，不能把页面其它区块（Trending/最新等）也算进来
    let region = "";
    let moreFromCat = "";
    const mIdx = html.indexOf("g1-more-from");
    if (mIdx > 0) {
      const endIdx = html.indexOf("</aside>", mIdx);
      region = html.substring(mIdx, endIdx > mIdx ? endIdx : mIdx + 12000);
      // 这个 aside 的标题里带分类地址：More From: <a href="…/category/overwatch/">Overwatch</a>
      const c = region.match(/href="https:\/\/sfmcompile\.club\/category\/([^"]+)\/"/);
      if (c) moreFromCat = c[1];
    }

    // 1) aside 卡片优先（自带 Shares / Views / Votes）
    {
      const marks = [];
      const reArt = /<article\s/g;
      let am;
      while ((am = reArt.exec(region)) !== null) marks.push(am.index);

      for (let i = 0; i < marks.length && rel.length < 8; i++) {
        const seg = region.substring(marks[i], i + 1 < marks.length ? marks[i + 1] : marks[i] + 5000);

        const link = seg.match(/<a[^>]*href="(https:\/\/sfmcompile\.club\/[^"\/]+\/)"/);
        if (!link) continue;
        const u = decode(link[1]);
        if (seen[u]) continue;
        seen[u] = 1;

        // 标题：优先 a 的 title 属性，其次 alt
        const tAttr = seg.match(/<a[^>]*\stitle="([^"]{2,120})"/) || seg.match(/<img[^>]*\salt="([^"]{2,120})"/);
        // 封面：懒加载在 data-src / data-src-webp，src 是 data:image 占位
        const cov = seg.match(/data-src="(https:[^"]+\.(?:jpg|jpeg|png|webp))"/i) ||
          seg.match(/data-src-webp="(https:[^"]+\.(?:jpg|jpeg|png|webp))"/i) ||
          seg.match(/srcset="(https:[^\s"]+\.(?:jpg|jpeg|png|webp))/i);
        // 播放量（1.9k → 1900）；shares / votes 只进日志
        const vw = cardViews(seg);
        const vwRaw = seg.match(/entry-views[^"]*"[^>]*>\s*(?:<[^>]+>\s*)*([\d.,]+\s*[kKmM]?)/i);
        const shRaw = seg.match(/entry-shares[^"]*"[^>]*>\s*(?:<[^>]+>\s*)*([\d.,]+\s*[kKmM]?)/i);
        const voRaw = seg.match(/entry-votes[^"]*"[^>]*>\s*(?:<[^>]+>\s*)*([\d.,]+\s*[kKmM]?)/i);
        if (vw.views > 0 && !sampleViews) sampleViews = vwRaw ? String(vwRaw[1]).trim() + "=>" + vw.views : String(vw.views);
        if (shRaw || voRaw) {
          console.log("[sfm] rec aside shares=" + (shRaw ? numOf(shRaw[1]) : 0) + " votes=" + (voRaw ? numOf(voRaw[1]) : 0) + " views=" + vw.views);
        }

        rel.push({
          vod_id: u,
          vod_name: tAttr ? decode(tAttr[1]) : u,
          vod_pic: cov ? decode(cov[1]) : "",
          vod_remarks: "",
          views: vw.views,
          added: agoText(parseDate(seg)),
        });
      }
    }

    // 2) 不足 8 条 → 同分类列表页补齐（这些卡有 views，日期不一定有）
    if (rel.length < 8) {
      const recCat = moreFromCat || (cats.length ? cats[0].slug : "");
      if (recCat) {
        const pages = [BASE + "/category/" + recCat + "/", BASE + "/category/" + recCat + "/page/2/"];
        for (const cu of pages) {
          if (rel.length >= 8) break;
          const catHtml = await this.getHtml(cu);
          if (!catHtml) continue;
          for (const c of parseCards(catHtml)) {
            if (rel.length >= 8) break;
            if (!c.vod_id || seen[c.vod_id]) continue;
            seen[c.vod_id] = 1;
            rel.push({
              vod_id: c.vod_id,
              vod_name: c.vod_name,
              vod_pic: c.vod_pic,
              vod_remarks: "",
              views: typeof c.views === "number" ? c.views : 0,
              added: c.added || "",
            });
          }
        }
      }
    }

    for (const r of rel) {
      if (r.views > 0) withViews++;
      if (r.added) withAdded++;
    }
    if (rel.length) recSrc = (rel[0].views > 0 ? "aside" : "cat");
    console.log("[sfm] recs n=" + rel.length + " src=" + recSrc + " withViews=" + withViews +
      " withAdded=" + withAdded + " sample=" + (sampleViews || "-"));

    return { list: [item].concat(rel) };
  }

  /** 三级 chips：父类 → 子类 */
  async action(op) {
    if (!op) return [];

    // 2026-12-11：左侧抽屉彻底禁用（用户拍板不需要），任何情况下都不返回分组
    if (op === "side|") {
      console.log("[sfm] side disabled");
      return { groups: [] };
    }

    if (op.indexOf("gal|") === 0) return { list: [] };

    /**
     * 2026-12-11：详情页上拉加载更多推荐（App: DetailActivity.loadMoreRecs）
     * "relv|<详情页URL>|<页码>" → { list:[{id,name,pic,remarks,views,added}], hasMore }
     * App 必须拿到对象，返回数组会抛 JSONException。
     */
    if (op.indexOf("relv|") === 0) {
      const rest = op.substring(5);
      const bar = rest.lastIndexOf("|");
      const detailUrl = (bar >= 0 ? rest.substring(0, bar) : rest).trim();
      const pg = Math.max(1, Number(bar >= 0 ? rest.substring(bar + 1) : "1") || 1);
      if (!detailUrl) return { list: [], hasMore: false };

      let recCat = "";
      try {
        const dHtml = await this.getHtml(detailUrl);
        if (dHtml) {
          const mi = dHtml.indexOf("g1-more-from");
          if (mi > 0) {
            const seg = dHtml.substring(mi, dHtml.indexOf("</aside>", mi) > mi ? dHtml.indexOf("</aside>", mi) : mi + 12000);
            const c = seg.match(/href="https:\/\/sfmcompile\.club\/category\/([^"]+)\/"/);
            if (c) recCat = c[1];
          }
          if (!recCat) {
            const ci2 = dHtml.indexOf("entry-categories-inner");
            if (ci2 > 0) {
              const c2 = dHtml.substring(ci2, ci2 + 1500).match(/href="https:\/\/sfmcompile\.club\/category\/([^"\/]+(?:\/[^"\/]+)?)\/"/);
              if (c2) recCat = c2[1];
            }
          }
        }
      } catch (e) { /* 详情页失败就返回空 */ }

      if (!recCat) {
        console.log("[sfm] relv page=" + pg + " n=0 hasMore=false (no cat)");
        return { list: [], hasMore: false };
      }

      const listUrl = BASE + "/category/" + recCat + "/" + (pg > 1 ? "page/" + pg + "/" : "");
      const html = await this.getHtml(listUrl);
      const cards = html ? parseCards(html) : [];
      const out = [];
      for (const c of cards) {
        if (!c || !c.vod_id) continue;
        if (c.vod_id === detailUrl) continue;                 // 排除当前视频
        out.push({
          id: c.vod_id,
          name: c.vod_name,
          pic: c.vod_pic,
          remarks: "",
          views: typeof c.views === "number" ? c.views : 0,
          added: c.added || "",
        });
      }
      const hasMore = !!(html && html.indexOf("/page/" + (pg + 1) + "/") >= 0);
      console.log("[sfm] relv page=" + pg + " n=" + out.length + " hasMore=" + hasMore);
      return { list: out, hasMore: hasMore };
    }

    // 标签面板：WP REST API（实测 700 个标签，带文章数）
    if (op.indexOf("facet|tags|") === 0) {
      const rest = op.substring("facet|tags|".length);
      const bar = rest.lastIndexOf("|");
      const kw = (bar >= 0 ? rest.substring(0, bar) : rest).trim().toLowerCase();
      const page = Math.max(1, Number(bar >= 0 ? rest.substring(bar + 1) : "1") || 1);
      const all = await this.loadTags();
      const letterT = kw.indexOf("^") === 0 ? kw.substring(1).toUpperCase() : "";
      const hit = letterT
        ? all.filter((x) => headLetter(x.name) === letterT)
        : (kw
          ? all.filter((x) => x.name.toLowerCase().indexOf(kw) >= 0 || x.slug.toLowerCase().indexOf(kw) >= 0)
          : all);
      const PAGE = 100;
      const from = (page - 1) * PAGE;
      return {
        items: hit.slice(from, from + PAGE).map((x) => ({
          id: "tag:" + x.slug,
          name: x.name,
          count: x.count ? x.count + " 部" : "",
        })),
      };
    }

    // 分类面板：WP REST API 一次拿全（顶层 41 + 子类 59），带文章数
    if (op.indexOf("facet|category|") === 0 || op.indexOf("facet|categories|") === 0) {
      const prefix = op.indexOf("facet|categories|") === 0 ? "facet|categories|" : "facet|category|";
      const rest = op.substring(prefix.length);
      const bar = rest.lastIndexOf("|");
      const kw = (bar >= 0 ? rest.substring(0, bar) : rest).trim().toLowerCase();
      const page = Math.max(1, Number(bar >= 0 ? rest.substring(bar + 1) : "1") || 1);

      // 有搜索词 → 全量（含子类，方便直接找 Tifa/Kiriko）；没搜索词 → 只列顶层
      const all = await this.loadCats();
      // "^A" = 按首字母筛选（App 面板顶部的字母条）
      const letter = kw.indexOf("^") === 0 ? kw.substring(1).toUpperCase() : "";
      const hit = letter
        ? all.filter((x) => headLetterOf(x.name) === letter)
        : (kw
          ? all.filter((x) => x.name.toLowerCase().indexOf(kw) >= 0 || x.path.toLowerCase().indexOf(kw) >= 0)
          : (this.tops || []));
      const PAGE = 100;
      const from = (page - 1) * PAGE;
      return {
        items: hit.slice(from, from + PAGE).map((x) => {
          const kids = (x.kids || []).length;
          const nm = x.parentSlug ? (x.parentSlug + " · " + x.name) : x.name;
          return {
            id: "cat:" + x.path,
            name: nm,
            count: x.count ? x.count + " 部" + (kids ? " · " + kids + " 角色" : "") : "",
          };
        }),
      };
    }

    // 2026-12-11：「全部分类」动作项 → 扁平分类列表（站点 /all-category/ 磁贴，按文章数排序）
    if (op.indexOf("allcat|") === 0) {
      const html = await this.getHtml(BASE + "/all-category/");
      const list = parseAllCategories(html);
      const s = list[0];
      console.log("[sfm] allcat n=" + list.length + " sample=" + (s ? s.name + "/" + s.count : "-"));
      return { list: list };
    }

    // 2026-12-11：分类页头部（标题 / 视频数 / 角色 chips）
    if (op.indexOf("catpage|") === 0) {
      const seg = op.substring(8).split("|");
      const slug = String(seg[0] || "").trim().replace(/^cat:/, "").replace(/\/+$/, "");
      if (!slug) return { name: "", count: 0, roles: [] };
      const header = parseCategoryHeader(await this.getHtml(BASE + "/category/" + slug + "/"), slug);
      let count = 0;
      try {
        const all = parseAllCategories(await this.getHtml(BASE + "/all-category/"));
        const hit = all.filter((x) => x.id === "cat:" + slug)[0];
        if (hit) count = hit.count;
      } catch (e) { /* 取不到视频数不致命 */ }
      console.log("[sfm] catpage slug=" + slug + " roles=" + header.roles.length + " count=" + count);
      return { name: header.name, count: count, roles: header.roles };
    }

    if (op.indexOf("sub|") === 0) {
      const parent = op.substring(4).trim();
      if (!parent) return [];

      const html = await this.getHtml(BASE + "/category/" + parent + "/");
      const out = [];
      const seen = {};
      const reSub = new RegExp('href="https://sfmcompile\\.club/category/' + parent + '/([^"/]+)/"[^>]*>([^<]{1,24})<', "g");
      let m;
      while ((m = reSub.exec(html || "")) !== null) {
        const slug = m[1];
        if (seen[slug]) continue;
        seen[slug] = 1;
        const nm = strip(m[2]);
        if (!nm) continue;
        out.push({ name: nm, value: "cat:" + parent + "/" + slug });
      }
      return out;
    }
    return [];
  }

  async playerContent(flag, id) {
    const raw = String(id);
    const header = { "User-Agent": UA, "Referer": BASE + "/" };
    const fmtOf = (u) => (/\.m3u8(\?|$)/i.test(String(u)) ? "hls" : "mp4");   // 2026-12-12：数据源类型提示
    // 直链（新帖 .mp4 / 老帖 .m4v / 少量 .webm）
    if (/\.(?:mp4|m4v|webm)(?:$|\?)/i.test(raw)) return { parse: 0, url: raw, header: header, format: fmtOf(raw) };

    // 2026-12-11：先查列表页缓存（30 分钟内有效），命中就不请求站点
    const key = mp4Key(raw);
    const hit = MP4_CACHE.get(key);
    if (hit && Date.now() - hit.ts < MP4_TTL) {
      console.log("[sfm] play cache=hit url=" + String(hit.mp4).slice(-40));
      return { parse: 0, url: hit.mp4, header: { "User-Agent": UA, "Referer": raw }, format: fmtOf(hit.mp4) };
    }
    if (hit) MP4_CACHE.delete(key);                 // 过期：清掉再抓

    const html = await this.getHtml(raw);
    const play = html ? parsePlay(html) : "";
    if (!play) throw new Error("没找到播放地址");
    if (mp4Cacheable(play)) {
      mp4Put(raw, play);
      console.log("[sfm] play cache=miss url=" + String(play).slice(-40));
    } else {
      console.log("[sfm] play cache=skip(signed) url=" + String(play).slice(-40));
    }
    return { parse: 0, url: play, header: { "User-Agent": UA, "Referer": raw }, format: fmtOf(play) };
  }

  async searchContent(key, quick, pg) {
    const p = Number(pg) || 1;
    const kw = encodeURIComponent(key);
    // 2026-12-11：搜索也走「并发 2 页合并」，站点页号 = 2*appPage-1 / 2*appPage
    return this.listPages((sp) => (sp > 1 ? BASE + "/page/" + sp + "/?s=" + kw : BASE + "/?s=" + kw), p);
  }
}
