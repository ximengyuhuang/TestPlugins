// xChina（xchina.co）—— BiliTV / catvod QuickJS 插件
//
// 站类型：混合站（视频 + 套图）
//   影片   /videos/N                     分页用数字路径，?page= 无效
//          分类 /video-category/<slug>/N   jav|cn|movie|ai|other
//   套图   /photos/N
//   自拍   /amateurs/N
//   模特   /models  → /model/<id>（该模特的作品：视频 + 套图）
//   热门   /trend
//   详情   /video/<id>、/photo/<id>
//   搜索   /search?q=<词>
//
// 卡片：
//   <a href="/video/6ae4aea8d28b8"><span class="ph aspect-video">
//     <img src="https://r2.xchina.download/cover/6ae4aea8d28b8.webp">
//     <span class="cover-pill">模特私拍</span>
//     <span class="cover-pill tabular-nums">17:30</span>
//   套图的角标是「429P + 1V」这种
//
// 播放：<div id="video-player" data-src="/hls/<id>/master.m3u8">  → HLS
// 套图：img.xchina.io/photos/<id>/NNNNN_600x0.webp（_600x0 是尺寸后缀）
//
// 分类形式（2026-11-23 拍板 A）：内容类型做 tab，影片分类做二级 chips。

import { Spider, openWeb } from "catvod";

const BASE = "https://xchina.co";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAGE_SIZE = 24;

// 2026-12-20：xchina.co 也开始 Cloudflare 挑战（部分页面 403 Cf-Mitigated: challenge）→ 借 App WebView cookie
let CF_COOKIE = "";
let CF_UA = "";
function uaNow() { return CF_UA || UA; }

// 影片分类（作为「影片」tab 的二级 chips）
// 套图的顶层系列（/photos 页面顶部 chips；每个系列页里还有一层子系列）
// 套图标签（/categories?type=photo，37 个）
const PHOTO_TAGS = [
  { slug: "pussy-visible", name: "露底" }, { slug: "interaction", name: "互动" },
  { slug: "sex", name: "性爱" }, { slug: "exposure", name: "露出" },
  { slug: "stockings", name: "丝袜" }, { slug: "lingerie", name: "情趣内衣" },
  { slug: "props", name: "道具" }, { slug: "shaved", name: "白虎" },
  { slug: "bondage", name: "捆绑" }, { slug: "lesbian", name: "女同" },
  { slug: "cosplay", name: "Cosplay" }, { slug: "maid", name: "女仆" },
  { slug: "jk", name: "JK" }, { slug: "ol", name: "OL" },
  { slug: "ancient", name: "古装" }, { slug: "nurse", name: "护士" },
  { slug: "police", name: "警察" }, { slug: "bunny-girl", name: "兔女郎" },
  { slug: "air-hostess", name: "空姐" }, { slug: "teacher", name: "教师" },
  { slug: "one-piece-swimsuit", name: "连体泳装" }, { slug: "fishnet", name: "渔网袜" },
  { slug: "garter", name: "吊袜带" }, { slug: "pantyhose", name: "连裤袜" },
  { slug: "white-stockings", name: "白丝袜" }, { slug: "black-stockings", name: "黑丝袜" },
  { slug: "color-stockings", name: "彩色丝袜" }, { slug: "high-heels", name: "高跟鞋" },
  { slug: "outdoor", name: "户外" }, { slug: "bathroom", name: "浴室" },
  { slug: "car", name: "车内" }, { slug: "classroom", name: "教室" },
  { slug: "wedding-dress", name: "婚纱" }, { slug: "bikini", name: "比基尼" },
  { slug: "cheongsam", name: "旗袍" }, { slug: "spreading", name: "掰穴" },
  { slug: "peeing", name: "放尿" },
];

const PHOTO_SERIES = [
  { id: "618e4909ea9b6", name: "各国其他套图" },
  { id: "665f65ec88e78", name: "中国工作室" },
  { id: "6660093348354", name: "秀人网旗下" },
  { id: "665f66f97ec4d", name: "其他套图" },
  { id: "665f7c561767e", name: "台湾工作室" },
  { id: "665f65d784f88", name: "日本工作室" },
  { id: "665f6627c7295", name: "韩国工作室" },
];

// 2026-12-15：系列/分类的排序档位（站点 ?sort=read|comment|length，缺省=最新）
const CAT_ORDERS = [
  { n: "最新", v: "" },
  { n: "观看最多", v: "read" },
  { n: "评论最多", v: "comment" },
  { n: "时长最长", v: "length" },
];

// 2026-12-15：套图系列的 5 档排序（/photo-series/<id>?sort=hot|comment|recent|vol，缺省=最新）
const PHOTO_ORDERS = [
  { n: "最新", v: "" },
  { n: "最热门", v: "hot" },
  { n: "评论最多", v: "comment" },
  { n: "最近评论", v: "recent" },
  { n: "番号排序", v: "vol" },
];

const VIDEO_CATS = [
  { slug: "jav", name: "日本AV" },
  { slug: "cn", name: "国产" },
  { slug: "movie", name: "电影" },
  { slug: "ai", name: "AI视频" },
  { slug: "other", name: "其他" },
];

/** 模特真名：/model/<slug> 锚点里「查看模特全部作品」不是名字，改从锚点内文本 / alt / title / h1 取 */
function realModelName(html, slug, fallback) {
  const h = String(html || "");
  const gen = /^(查看模特全部作品|查看模特|查看全部|View all|模特)$/i;
  const key = 'href="/model/' + slug + '"';
  let at = -1;
  let tries = 0;
  while ((at = h.indexOf(key, at + 1)) >= 0 && tries < 4) {
    tries++;
    const win = h.substring(at, Math.min(h.length, at + 500));
    const al = win.match(/alt="([^"]{1,40})"/);
    if (al && al[1].trim()) return clean(al[1]);
    const ti = win.match(/title="([^"]{1,40})"/);
    if (ti && ti[1].trim()) return clean(ti[1]);
    const end = win.match(/>([^<>]{1,40})\s*<\/a>/);
    if (end) {
      const nm = clean(end[1]);
      if (nm && !gen.test(nm)) return nm;
    }
  }
  const h1 = h.match(/<h1[^>]*>([\s\S]{0,120}?)<\/h1>/);
  if (h1) {
    const nm = clean(h1[1]);
    if (nm && !gen.test(nm)) return nm;
  }
  return fallback;
}

/**
 * 2026-12-15：/categories 总分类页 → [{slug, name, count, series:[{id, name, count}]}]
 * 结构：<h2 class="section-title"><a href="/video-category/jav">日本AV</a> <span>4,559</span></h2>
 *       后跟卡片网格 <a href="/video-series/20" class="card ...">糖心Vlog … 1,792</a>
 */
function parseCatSections(html) {
  const text = String(html || "");
  const heads = [];
  const reH = /<h2[^>]*class="[^"]*section-title[^"]*"[^>]*>\s*<a href="\/video-category\/([^"]+)"[^>]*>([^<]{1,30})<\/a>[\s\S]{0,160}?<span[^>]*text-subtle[^>]*>([^<]{1,20})<\/span>/g;
  let m;
  while ((m = reH.exec(text)) !== null) {
    heads.push({ at: m.index, slug: m[1], name: clean(m[2]), count: clean(m[3]) });
  }
  const cards = [];
  const reC = /<a href="\/video-series\/(\d+)"[^>]*class="card[^"]*"[\s\S]{0,400}?<span class="[^"]*truncate[^"]*">([^<]{1,40})<\/span><span class="[^"]*text-subtle[^"]*">([^<]{1,20})<\/span>/g;
  while ((m = reC.exec(text)) !== null) {
    cards.push({ at: m.index, id: m[1], name: clean(m[2]), count: clean(m[3]) });
  }
  const sections = heads.map((h) => ({ slug: h.slug, name: h.name, count: h.count, series: [] }));
  for (const c of cards) {
    let idx = -1;
    for (let i = 0; i < heads.length; i++) if (heads[i].at < c.at) idx = i;
    if (idx >= 0) sections[idx].series.push({ id: c.id, name: c.name, count: c.count });
  }
  return sections;
}

// 2026-12-15（v11）：/categories?type=photo → [{id,name,count,series:[{id,name,count}]}]
// h2 section：<a href="/photo-series/<顶层id>">秀人网旗下</a> <span>16,381</span>
// 卡片：<a href="/photo-series/<子id>" class="card ..."> …名字… …11,032… </a>
function parsePhotoCatSections(html) {
  const text = String(html || "");
  const heads = [];
  const reH = /<h2[^>]*class="[^"]*section-title[^"]*"[^>]*>\s*<a href="\/photo-series\/([a-z0-9]+)"[^>]*>([^<]{1,30})<\/a>[\s\S]{0,200}?<span[^>]*text-subtle[^>]*>([^<]{1,20})<\/span>/g;
  let m;
  while ((m = reH.exec(text)) !== null) {
    heads.push({ at: m.index, id: m[1], name: clean(m[2]), count: clean(m[3]) });
  }
  const cards = [];
  const reC = /<a href="\/photo-series\/([a-z0-9]+)"[^>]*class="card[^"]*"[\s\S]{0,600}?<span class="[^"]*truncate[^"]*">([^<]{1,40})<\/span><span class="[^"]*text-subtle[^"]*">([^<]{1,20})<\/span>/g;
  while ((m = reC.exec(text)) !== null) {
    cards.push({ at: m.index, id: m[1], name: clean(m[2]), count: clean(m[3]) });
  }
  const sections = heads.map((h) => ({ id: h.id, name: h.name, count: h.count, series: [] }));
  for (const c of cards) {
    let idx = -1;
    for (let i = 0; i < heads.length; i++) if (heads[i].at < c.at) idx = i;
    if (idx >= 0) sections[idx].series.push({ id: c.id, name: c.name, count: c.count });
  }
  return sections;
}

// 2026-12-15（v10）：系列 / 分类列表路径（listPage 自己会拼 /<p> 和 ?sort=）
function seriesPath(id) { return "/video-series/" + id; }
function categoryPath(slug) { return "/video-category/" + slug; }

/** 名字首字母（A-Z；非字母归到 #）——模特页 A–Z 分组用 */
function headLetter(name) {
  const s = String(name || "").trim();
  if (!s) return "#";
  const c = s.charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : "#";
}

function hdrs(ref) {
  const h = {
    "User-Agent": uaNow(),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Referer": ref || BASE + "/",
    "Upgrade-Insecure-Requests": "1",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": ref ? "same-origin" : "none",
  };
  if (CF_COOKIE) h["Cookie"] = CF_COOKIE;
  return h;
}

function decode(s) {
  return String(s || "")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, d) => String.fromCharCode(parseInt(d, 16)))
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
}

function clean(s) {
  return decode(String(s || "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
}

/** 列表卡片：视频和套图两种结构，统一解析 */
function parseCards(html) {
  const text = String(html || "");
  const out = [];
  const seen = {};

  // 以 <a href="/(video|photo)/xxx" 为锚点切块
  const marks = [];
  const re = /<a[^>]+href="\/(video|photo|amateur)\/([a-z0-9]+)"/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    marks.push({ at: m.index, kind: m[1], id: m[2] });
  }

  for (let i = 0; i < marks.length; i++) {
    const from = marks[i].at;
    const to = i + 1 < marks.length ? marks[i + 1].at : Math.min(text.length, from + 3000);
    const b = text.substring(from, to);

    // 只要有封面的卡片：侧边栏/相关推荐里的纯文字链接会被排除
    // 2026-12-15：套图系列页第 2 页起封面在 img.xchina.io/photos2/（第 1 页也会混少量）
    if (b.indexOf("r2.xchina.download/cover/") < 0
        && b.indexOf("img.xchina.io/photos/") < 0
        && b.indexOf("img.xchina.io/photos2/") < 0
        && b.indexOf("img.xchina.io/amateurs/") < 0) continue;

    const key = marks[i].kind + "/" + marks[i].id;
    if (seen[key]) continue;
    seen[key] = 1;

    const img = b.match(/<img[^>]*src="([^"]+)"/);
    const alt = b.match(/<img[^>]*alt="([^"]*)"/);
    // 2026-12-20：新 /photos/new 是竖图 300x400 (0.75)，视频是 400x225 (1.78) → 按卡片下发 vod_ratio，别被站点 1.78 裁
    const imgTag = (b.match(/<img[^>]+>/) || [""])[0];
    const wm = imgTag.match(/\bwidth="(\d+)"/);
    const hm = imgTag.match(/\bheight="(\d+)"/);
    const cardRatio = wm && hm ? Math.round((Number(wm[1]) / Number(hm[1])) * 1000) / 1000 : 0;

    // 角标：取 cover-pill 里像「17:30」「429P + 1V」的那个
    let badge = "";
    const pills = b.match(/<span class="cover-pill[^"]*"[^>]*>([^<]{1,20})<\/span>/g) || [];
    for (const p of pills) {
      const t = clean(p);
      if (/^\d{1,2}:\d{2}/.test(t) || /^\d+\s*P/i.test(t) || /P\s*\+\s*\d+\s*V/i.test(t)) {
        badge = t;
        break;
      }
    }

    let name = clean(alt ? alt[1] : "");
    // 有的 alt 是「名字 名字」重复，去掉重复段
    const parts = name.split(" ");
    if (parts.length === 2 && parts[0] === parts[1]) name = parts[0];
    if (!name) {
      // 兜底：块内的标题文本
      const tt = b.match(/<span class="[^"]*truncate[^"]*"[^>]*>([^<]{1,60})</);
      if (tt) name = clean(tt[1]);
    }

    // 站点原始角标是「429P + 1V」，App 只认「429P·1V」这种格式，
    // 带加号会被当成普通视频（卡片上不会出现「视频/图集」双按钮）
    badge = badge.replace(/\s*\+\s*/g, "·").replace(/\s+/g, "").trim();

    let vtype = /·/.test(badge) ? "mixed" : /V$/.test(badge) ? "video" : /P$/.test(badge) ? "gallery" : "";
    if (!vtype) vtype = marks[i].kind === "video" ? "video" : "gallery";
    out.push({
      vod_id: BASE + "/" + marks[i].kind + "/" + marks[i].id,
      vod_name: name || (marks[i].kind + " " + marks[i].id),
      vod_pic: img ? decode(img[1]) : "",
      vod_remarks: badge,
      // bili289：显式类型（站点角标已归一化成 NP / NP·MV / 1V）；时长卡=video；无角标图卡=gallery
      vod_type: vtype,
      vod_ratio: cardRatio,
    });
  }
  return out;
}

function pageUrlOf(raw) {
  let u = String(raw || "").trim();
  u = u.replace(/^(v|p):/, "");
  const bar = u.lastIndexOf("|");
  if (bar > 0 && /^\d+$/.test(u.slice(bar + 1))) u = u.slice(0, bar);
  if (u.indexOf("http") === 0) return u;
  return BASE + (u.charAt(0) === "/" ? u : "/" + u);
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

function cfNotice(hasCookie) {
  return {
    vod_id: "__cf__",
    vod_name: (hasCookie ? "Cloudflare 验证过期或未过\n" : "xChina 需要 Cloudflare 验证\n") +
      "长按顶部站点名 → 网页里过验证 → 点「存 Cookie」→ 返回下拉刷新",
    vod_pic: "",
    vod_remarks: "提示",
  };
}

/** 套图详情里的 data-inline-videos（HTML-escaped JSON [{src,poster},...]）→ mp4 列表 */
function inlineVideos(html) {
  const mm = String(html || "").match(/data-inline-videos="([^"]*)"/);
  if (!mm) return [];
  const raw = decode(mm[1]);
  const out = [];
  const seen = {};
  try {
    const arr = JSON.parse(raw);
    for (const x of arr || []) {
      const u = x && x.src ? decode(String(x.src)) : "";
      if (u && !seen[u]) { seen[u] = 1; out.push(u); }
    }
  } catch (e) {
    const re = /"src"\s*:\s*"([^"]+)"/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      if (!seen[m[1]]) { seen[m[1]] = 1; out.push(m[1]); }
    }
  }
  return out;
}

// @bili-helpers END

export default class XChina extends Spider {
  init() { }

  /** App 在 category 里注入 extend.cookie / extend.ua（cookie 来自 WebView 过 CF 后保存） */
  takeExtend(extend) {
    if (extend && typeof extend === "object") this._extend = extend;
    const ex = this._extend || {};
    if (ex.cookie) CF_COOKIE = String(ex.cookie);
    if (ex.ua) CF_UA = String(ex.ua);
  }

  async homeContent() {
    // 2026-12-15（v13）：去掉「模特」tab（入口改到抽屉「全部模特」）
    const classes = [
      { type_id: "video", type_name: "影片" },
      { type_id: "photo", type_name: "套图" },
      { type_id: "amateur", type_name: "自拍" },
      { type_id: "trend", type_name: "热门" },
      { type_id: "web", type_name: "网页" },
    ];
    // 影片：二级 = 分类，三级 = 该分类下的系列
    const vMedia = [{ n: "全部", v: "" }].concat(
      VIDEO_CATS.map((c) => ({ n: c.name, v: "v:" + c.slug })));
    // 套图：二级 = 顶层系列，三级 = 该系列下的子系列（国模/日模/韩模…）
    const pMedia = [{ n: "全部", v: "" }].concat(
      PHOTO_SERIES.map((c) => ({ n: c.name, v: "p:" + c.id })));

    // 套图二级：「顶层系列」列表最后再挂一个「套图标签」入口，
    // 选中它后三级 chips 变成 37 个标签（站点不支持系列+标签组合，所以做成互斥入口）
    const pMediaAll = pMedia.concat([{ n: "套图标签", v: "tags" }]);

    const filters = {
      // 2026-12-16（v14）：影片 tab 的 media（分类 chips）去掉——与抽屉「影片分类」重复；
      // 只留 order 组（没有 chips 组时 App 会隐藏整条筛选栏，无害）
      video: [
        { key: "order", role: "sort", name: "排序", value: CAT_ORDERS },
      ],
      photo: [
        // 2026-12-16（v15）：套图 tab 的 media（分类/顶层系列 chips）去掉——与抽屉「套图系列」重复；
        // 只留 5 档排序组（没有 chips 组时 App 会隐藏整条筛选栏，无害）
        { key: "order", role: "sort", name: "排序", value: PHOTO_ORDERS },
      ],
    };
    // 2026-12-15（v11）：/categories 与 /categories?type=photo 并发各抓一次（5s 缓存）
    // 2026-12-16（v16）：home 不再需要分类数据（筛选改动态），这里不再抓，省 2 个请求
    // 2026-12-16（v16）：动态筛选——home 不再预生成 nav|/series:/ps: 的筛选组（原来 ~177KB），
    // 改由 ListActivity 调 action("filters|<tid>") 按页要；这里只留 tab 用的 video/photo 排序组。
    // 连 "*": [] 也删掉 —— 有它 ListActivity 会当成「该页无筛选」不再问动态接口。
    return { class: classes, filters: filters };
  }

  /**
   * 2026-12-16（v16）：ListActivity 按页取筛选 action("filters|<tid>")
   * 用 /categories 与 /categories?type=photo 的 5s 缓存构造，返回筛选组数组；未知 tid → []
   */
  async buildFilters(tid) {
    let t = String(tid || "");
    let cats = [];
    let pcats = [];
    try {
      const both = await Promise.all([this.loadCatData(), this.loadPhotoCatData()]);
      cats = both[0] || [];
      pcats = both[1] || [];
    } catch (e) { cats = []; pcats = []; }

    // 分类页（抽屉「影片分类」）：order + inline 全部+该分类系列
    if (t.indexOf("nav|/video-category/") === 0) {
      const slug = t.substring("nav|/video-category/".length);
      const sec = cats.find((c) => c.slug === slug);
      if (!sec) return [];
      return [
        { key: "order", role: "sort", name: "排序", value: CAT_ORDERS },
        {
          key: "media", name: "系列", inline: true, inlineMax: 999,
          value: [{ n: "全部", v: "" }].concat(sec.series.map((x) => ({ n: x.name, v: "series:" + x.id }))),
        },
      ];
    }
    // 视频系列页：order + inline 自己 + 同分类兄弟
    if (t.indexOf("series:") === 0) {
      const sid = t.substring(7);
      for (const sec of cats) {
        const s = sec.series.find((x) => x.id === sid);
        if (!s) continue;
        const sib = sec.series.filter((x) => x.id !== s.id).map((x) => ({ n: x.name, v: "series:" + x.id }));
        return [
          { key: "order", role: "sort", name: "排序", value: CAT_ORDERS },
          { key: "media", name: "系列", inline: true, inlineMax: 999, value: [{ n: s.name, v: "" }].concat(sib) },
        ];
      }
      return [{ key: "order", role: "sort", name: "排序", value: CAT_ORDERS }];
    }
    // 套图顶层系列页（抽屉「套图系列」）：order + inline 全部 + 该 section 子系列
    if (t.indexOf("nav|/photo-series/") === 0) {
      const top = t.substring("nav|/photo-series/".length);
      const sec = pcats.find((c) => c.id === top);
      if (!sec) return [];
      return [
        { key: "order", role: "sort", name: "排序", value: PHOTO_ORDERS },
        {
          key: "media", name: "系列", inline: true, inlineMax: 999,
          value: [{ n: "全部", v: "" }].concat(sec.series.map((x) => ({ n: x.name, v: "pseries:" + x.id }))),
        },
      ];
    }
    // 套图子系列页（ps:<id>）：order + inline 自己 + 同 section 兄弟
    if (t.indexOf("ps:") === 0) {
      const sid = t.substring(3);
      for (const sec of pcats) {
        const s = sec.series.find((x) => x.id === sid);
        if (!s) continue;
        const sib = sec.series.filter((x) => x.id !== sid).map((x) => ({ n: x.name, v: "ps:" + x.id }));
        return [
          { key: "order", role: "sort", name: "排序", value: PHOTO_ORDERS },
          { key: "media", name: "系列", inline: true, inlineMax: 999, value: [{ n: s.name, v: "" }].concat(sib) },
        ];
      }
      return [{ key: "order", role: "sort", name: "排序", value: PHOTO_ORDERS }];
    }
    return [];
  }

  /** 2026-12-15：/categories 总分类页（5 个分类 × 64+ 系列），5 秒内复用 */
  async loadCatData() {
    if (this.catData && this.catTs && Date.now() - this.catTs < 5000) return this.catData;
    let data = [];
    try {
      const r = await this.net.req(BASE + "/categories", { headers: hdrs() });
      if (r && r.code === 200) data = parseCatSections(r.content);
    } catch (e) { data = []; }
    if (data.length) {
      this.catData = data;
      this.catTs = Date.now();
    }
    return this.catData || [];
  }

  /** 2026-12-15（v11）：/categories?type=photo（7 个顶层套图系列 + 77 条子系列），5 秒内复用 */
  async loadPhotoCatData() {
    if (this.photoCatData && this.photoCatTs && Date.now() - this.photoCatTs < 5000) return this.photoCatData;
    let data = [];
    try {
      const r = await this.net.req(BASE + "/categories?type=photo", { headers: hdrs() });
      if (r && r.code === 200) data = parsePhotoCatSections(r.content);
    } catch (e) { data = []; }
    if (data.length) {
      this.photoCatData = data;
      this.photoCatTs = Date.now();
    }
    return this.photoCatData || [];
  }

  /** 2026-12-15（v11）：全部套图系列（77 条 folder 行；"pcats"） */
  async photoCatFolder() {
    const secs = await this.loadPhotoCatData();
    const rows = [];
    const seen = {};
    for (const sec of secs) {
      for (const s of sec.series) {
        if (seen[s.id]) continue;
        seen[s.id] = 1;
        rows.push({
          vod_id: "ps:" + s.id,
          vod_name: s.name,
          vod_pic: "",
          vod_remarks: s.count || "",
          vod_tag: "folder",
        });
      }
    }
    const out = this.page(rows, 1, rows.length || PAGE_SIZE, rows.length);
    out.listTitle = "全部套图系列";
    return out;
  }

  /** 2026-12-15：分类目录 folder 行（"cats"=全部 67 个系列；nav|/video-category/<slug>=该分类的系列） */
  async catFolder(path) {
    const cats = await this.loadCatData();
    let secs = cats;
    let title = "全部分类";
    if (path) {
      const slug = String(path).replace(/^\/video-category\//, "");
      const sec = cats.find((c) => c.slug === slug);
      secs = sec ? [sec] : [];
      title = (sec ? sec.name : slug) + " 系列";
    }
    const rows = [];
    const seen = {};
    for (const sec of secs) {
      for (const s of sec.series) {
        // 全部分类：同一系列可能出现在多个 section（站点如此），按 id 去重 → 67 个
        if (!path) {
          if (seen[s.id]) continue;
          seen[s.id] = 1;
        }
        rows.push({
          vod_id: "series:" + s.id,
          vod_name: s.name,
          vod_pic: "",
          vod_remarks: s.count || "",
          vod_tag: "folder",
        });
      }
    }
    const out = this.page(rows, 1, rows.length || PAGE_SIZE, rows.length);
    out.listTitle = title;
    return out;
  }

  async categoryContent(tid, pg, filter, extend) {
    const p = Number(pg) || 1;
    this.takeExtend(extend);
    const t = String(tid || "video");
    const sub = (extend && extend.sub) ? String(extend.sub) : "";

    // 2026-12-15：模特 tab 的条目 id 是 model:<id>，之前不认 → 落到 /videos（全站）
    if (t.indexOf("model:") === 0) return this.listPage("/model/" + t.substring(6), p);
    // 2026-12-15（v13）：详情页模特 chip 的 id 是 m:<slug>
    if (t.indexOf("m:") === 0) return this.listPage("/model/" + t.substring(2), p);
    // 2026-12-15：全部模特（person 布局 + 字母分组）；App 的「进列表」前缀 p:/models/model/<id>
    if (t === "models") return this.modelList(p, String((extend && extend.letter) || ""));
    if (t.indexOf("p:/models/model/") === 0) return this.listPage("/model/" + t.substring(16), p);
    // 2026-12-15：全部分类（67 个系列的 folder 行）
    if (t === "cats") return this.catFolder("");
    // 2026-12-15（v10）：抽屉「影片分类」→ 直接该分类视频列表（顶部 inline「全部+系列」chips + 排序）
    if (t.indexOf("nav|/video-category/") === 0) {
      const slug = t.substring("nav|/video-category/".length);
      const med = String((extend && extend.media) || "");
      const ord = String((extend && extend.order) || "");
      if (med.indexOf("series:") === 0) {
        return this.listPage(seriesPath(med.substring(7)), p, ord);
      }
      return this.listPage(categoryPath(slug), p, ord);
    }
    // 2026-12-15：系列 → 系列视频列表（支持排序 + extend.media 选同分类其它系列）
    if (t.indexOf("series:") === 0) {
      const mediaSel = String((extend && extend.media) || "");
      const sid = mediaSel.indexOf("series:") === 0 ? mediaSel.substring(7) : t.substring(7);
      const ord = String((extend && extend.order) || "");
      return this.listPage(seriesPath(sid), p, ord);
    }
    // 2026-12-15（v11）：全部套图系列（77 条 folder 行）与单个套图系列（ps:<id>）
    if (t === "pcats") return this.photoCatFolder();
    // 2026-12-16（v15）：套图标签（37 个 folder 行）与标签列表
    if (t === "ptags") {
      const rows = PHOTO_TAGS.map((tg) => ({ vod_id: "tag:" + tg.slug, vod_name: tg.name, vod_pic: "", vod_remarks: "", vod_tag: "folder" }));
      const out = this.page(rows, 1, rows.length || PAGE_SIZE, rows.length);
      out.listTitle = "套图标签";
      return out;
    }
    if (t.indexOf("tag:") === 0) return this.listPage("/photos/tag/" + t.substring(4), p);
    if (t.indexOf("ps:") === 0) {
      const ord = String((extend && extend.order) || "");
      // 2026-12-15（v12）：inline「系列」chips 选到别的系列时 media="ps:<id2>"
      const med = String((extend && extend.media) || "");
      const sid = med.indexOf("ps:") === 0 ? med.substring(3) : t.substring(3);
      return this.listPage("/photo-series/" + sid, p, ord);
    }
    // 2026-12-15（v11）：抽屉「套图系列」→ 直接列表（顶部 inline 全部+子系列 chips + 5 档排序）
    if (t.indexOf("nav|/photo-series/") === 0) {
      const top = t.substring("nav|/photo-series/".length);
      const med = String((extend && extend.media) || "");
      const ord = String((extend && extend.order) || "");
      const sid = med.indexOf("pseries:") === 0 ? med.substring(8) : top;
      return this.listPage("/photo-series/" + sid, p, ord);
    }
    // 2026-12-15：抽屉里的 nav|<path> 入口
    if (t.indexOf("nav|") === 0) return this.listPage(t.substring(4), p);

    if (t === "web") {
      try { openWeb({ url: BASE + "/" }); } catch (e) { }
      return this.page([], p, PAGE_SIZE, 0);
    }

    const mediaRaw = (extend && extend.media) ? String(extend.media) : "";

    // 影片 tab：三级结构 = 分类(v:<slug>) → 系列(sub=series:<id>)
    if (t === "video") {
      const ord = String((extend && extend.order) || "");
      const series = sub.indexOf("series:") === 0 ? sub.substring(7) : "";
      if (series) return this.listPage(seriesPath(series), p, ord);
      const slug = mediaRaw.indexOf("v:") === 0 ? mediaRaw.substring(2) : "";
      // 2026-12-15：/video-category/<slug>?sort=read 实测站点认（首条随之变化）
      return this.listPage(slug ? categoryPath(slug) : "/videos/new", p, slug ? ord : "");
    }

    // 套图 tab：三级结构 = 顶层系列(p:<id>) → 子系列(sub=pseries:<id>)
    if (t === "photo") {
      // 二级选了「套图标签」→ 三级 chips 是 37 个标签
      if (mediaRaw === "tags") {
        const tg = sub.indexOf("tag:") === 0 ? sub.substring(4) : "";
        if (!tg) {
          return this.page([{
            vod_id: "",
            vod_name: "在上方选一个标签",
            vod_pic: "",
            vod_remarks: "提示",
          }], 1, PAGE_SIZE, 1);
        }
        return this.listPage("/photos/tag/" + tg, p);
      }

      const sub2 = sub.indexOf("pseries:") === 0 ? sub.substring(8) : "";
      const pord = String((extend && extend.order) || "");
      if (sub2) return this.listPage("/photo-series/" + sub2, p, pord);
      const sid = mediaRaw.indexOf("p:") === 0 ? mediaRaw.substring(2) : "";
      // 2026-12-15（v11）：系列页认 ?sort=；全部 /photos 不认（?sort=hot 会 301 回 /photos）
      return this.listPage(sid ? "/photo-series/" + sid : "/photos/new", p, sid ? pord : "");
    }
    if (t === "amateur") return this.listPage("/amateurs", p);
    if (t === "trend") return this.trendPage(p);

    // 2026-12-15（v13）：不再有「模特」tab（入口在抽屉「全部模特」），旧的 t==="model" 分支已删
    return this.listPage("/videos/new", p);
  }

  /** 某个分类下的系列（三级 chips）；缓存 */
  async seriesOfCategory(slug) {
    if (!this.seriesCache) this.seriesCache = {};
    if (this.seriesCache[slug]) return this.seriesCache[slug];

    // 不返回空值项：App 会自动在 chips 行首插入一个「全部」
    const out = [];
    try {
      const r = await this.net.req(BASE + "/video-category/" + slug, { headers: hdrs() });
      if (r && r.code === 200) {
        const re = /<a href="\/video-series\/(\d+)"[^>]*>\s*([^<]{1,24})/g;
        let m;
        const seen = {};
        while ((m = re.exec(r.content)) !== null) {
          const id = m[1];
          const nm = clean(m[2]);
          if (!nm || seen[id]) continue;
          seen[id] = 1;
          out.push({ name: nm, value: "series:" + id });
        }
      }
    } catch (e) { }
    this.seriesCache[slug] = out;
    return out;
  }

  /** 热门榜：/trend 只有排名和标题（无封面），给前 N 个补抓详情页封面 */
  async trendPage(p) {
    this.takeExtend();
    let html = "";
    try {
      const r = await this.net.req(BASE + "/trend", { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }
    if (!html) return this.page([cfNotice(!!CF_COOKIE)], 1, PAGE_SIZE, 1);

    const items = [];
    const seen = {};
    const re = /<a href="\/(video|photo|amateur)\/([a-z0-9]+)"[\s\S]{0,600}?<span class="block truncate group-hover:text-brand-600">([^<]{1,80})<\/span>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const kind = m[1], id = m[2];
      if (seen[kind + id]) continue;
      seen[kind + id] = 1;

      // 名次在锚点前面的序号 <span>
      const seg = html.substring(m.index, Math.min(html.length, m.index + 900));
      // 名次在锚点内部：<span class="w-8 ... tabular-nums ...">1</span>
      const rk = seg.match(/<span class="w-8[^"]*">\s*(\d{1,3})\s*<\/span>/)
        || seg.match(/tabular-nums[^"]*">\s*(\d{1,3})\s*<\/span>/);

      items.push({
        vod_id: BASE + "/" + kind + "/" + id,
        vod_name: clean(m[3]) || (kind + " " + id),
        vod_pic: "",
        vod_remarks: rk ? "#" + rk[1] : "",
      });
      if (items.length >= 50) break;
    }

    // /trend 是单页 Top50：本地按 24 分页（旧代码只看前24 → total 48/pagecount2，第2页重复）
    const pageItems = items.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE);
    await this.fillPics(pageItems, 24);
    return this.page(pageItems, p, PAGE_SIZE, items.length);
  }

  /** 给没有封面的条目补抓详情页封面（限量 + 缓存） */
  async fillPics(items, limit) {
    if (!this.picCache) this.picCache = {};
    const cache = this.picCache;
    for (const it of items) {
      if (!it.vod_pic && cache[it.vod_id]) it.vod_pic = cache[it.vod_id];
    }
    const todo = items.filter((x) => !x.vod_pic).slice(0, limit);
    if (!todo.length) return;
    await Promise.all(todo.map(async (it) => {
      try {
        const r = await this.net.req(it.vod_id, { headers: hdrs(it.vod_id) });
        if (!r || r.code !== 200) return;
        const c = r.content.match(/property="og:image"[^>]*content="([^"]*)"/);
        const img = r.content.match(/<img[^>]*src="(https:\/\/img\.xchina\.io\/[^"]+)"/);
        const pic = c && c[1].indexOf("xchina") > 0 ? decode(c[1]) : (img ? decode(img[1]) : "");
        if (!pic) return;
        it.vod_pic = pic;
        cache[it.vod_id] = pic;
      } catch (e) { }
    }));
  }

  /** 通用列表页：/xxx/N（数字路径分页）；2026-12-15：可选 ?sort=（read/comment/length） */
  async listPage(base, p, sort) {
    const qs = sort ? "?sort=" + encodeURIComponent(sort) : "";
    const url = BASE + base + (p <= 1 ? "" : "/" + p) + qs;
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }
    if (!html) return this.page([cfNotice(!!CF_COOKIE)], 1, PAGE_SIZE, 1);

    // 首页 /videos 是多个板块拼的（近百条），和后续页大量重复：
    // App 追加时按 id 去重，重复的会被丢弃 → 翻页等于没翻。
    // 所以一页只返回一页的量，保证后续页全是新内容。
    const all = parseCards(html);
    const cards = all.length > PAGE_SIZE ? all.slice(0, PAGE_SIZE) : all;
    // 2026-12-20：新分页条 /videos/new 等有 data-total（200）；有它就用它，别再用 all.length>=12 猜
    const tm = html.match(/data-total="(\d+)"/);
    const totalPages = tm ? (parseInt(tm[1], 10) || 0) : 0;
    if (totalPages > 0) {
      const cm = html.match(/共\s*([0-9,]+)\s*(?:部|套)/);
      const realTotal = cm ? (parseInt(cm[1].replace(/,/g, ""), 10) || 0) : 0;
      const out = this.page(cards, p, PAGE_SIZE, realTotal || totalPages * PAGE_SIZE);
      out.pagecount = totalPages;
      if (realTotal) out.total = realTotal;
      return out;
    }
    const total = all.length >= 12 ? (p + 1) * PAGE_SIZE : (p - 1) * PAGE_SIZE + all.length;
    return this.page(cards, p, PAGE_SIZE, total);
  }


  /**
   * 2026-12-15：全部模特（/models 单页 57 个，无分页）→ person 布局 + A–Z 分组。
   * 站点对 ?letter= 无效 → 本地按首字母过滤；每页 24 条。
   */
  async modelList(p, letter) {
    const want = String(letter || "").toUpperCase();
    if (!this.modelCache) {
      const list = [];
      try {
        const r = await this.net.req(BASE + "/models", { headers: hdrs() });
        if (r && r.code === 200) {
          const re = /<a href="\/model\/([a-z0-9]+)"[\s\S]{0,600}?<img[^>]*src="([^"]+)"[^>]*alt="([^"]*)"[\s\S]{0,400}?<span class="mt-2 block truncate[^"]*">([^<]{1,40})[\s\S]{0,200}?<span class="block text-xs[^"]*">([^<]{1,40})</g;
          let m;
          const seen = {};
          while ((m = re.exec(r.content)) !== null) {
            const id = m[1];
            if (seen[id]) continue;
            seen[id] = 1;
            list.push({
              id: id,
              name: clean(m[4]) || clean(m[3]) || id,
              pic: m[2] ? decode(m[2]) : "",
              meta: clean(m[5]) || "",
            });
          }
        }
      } catch (e) { }
      if (list.length) this.modelCache = list;
    }
    let all = this.modelCache || [];
    if (want) all = all.filter((c) => headLetter(c.name) === want);
    const start = (p - 1) * 24;
    const cards = all.slice(start, start + 24).map((c) => ({
      // App 只对 p:/models/ 前缀「再进一层列表」
      vod_id: "p:/models/model/" + c.id,
      vod_name: c.name,
      vod_pic: c.pic,
      vod_meta: c.meta,     // 如「203 套图 · 6 视频」
    }));
    const out = this.page(cards, p, 24, all.length);
    out.listStyle = "person";
    out.letterGroup = true;
    // 2026-12-15：App 里 "models" 的本地兜底标题是「画师」，必须显式给标题
    out.listTitle = "全部模特";
    return out;
  }

  async detailContent(ids) {
    this.takeExtend();
    if (String(ids[0] || "") === "__cf__") {
      try { openWeb({ url: BASE + "/" }); } catch (e) { }
      return { list: [] };
    }
    const url = pageUrlOf(ids[0]);
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }
    if (!html) {
      return { list: [{
        vod_id: url,
        vod_name: "Cloudflare 验证未过\n长按顶部站点名 → 网页里过验证 → 存 Cookie → 返回刷新",
        vod_pic: "", vod_remarks: "提示", gallery: false,
      }] };
    }

    const isPhoto = url.indexOf("/photo/") > 0 || url.indexOf("/amateur/") > 0;

    // 2026-12-15：简介（App 显示在详情页顶部，单行折叠）
    let about = "";
    try {
      const dm = html.match(/<meta[^>]*name="description"[^>]*content="([^"]*)"/i)
        || html.match(/<meta[^>]*property="og:description"[^>]*content="([^"]*)"/i);
      if (dm) {
        // 2026-12-15：description 里是双重转义（&amp;#10; / &amp;quot;），clean() 只解一层 →
        // 解一次后再 clean 一次，把 &#10; 这类数字实体吃掉
        let a = clean(dm[1]);
        a = a.replace(/&amp;/gi, "&");
        about = clean(a).slice(0, 400);
      }
    } catch (e) { }

    // 标题
    let title = "";
    const t = html.match(/property="og:title"[^>]*content="([^"]*)"/) ||
      html.match(/<title>([^<]*)<\/title>/);
    if (t) {
      let raw = clean(t[1]);
      // 统一去掉尾巴「- 小黄书 xChina」
      raw = raw.replace(/\s*-\s*小黄书.*$/i, "").trim();
      // og:title 形如「标题 - 分类」，按 " - " 切后只取第一段（标题本身可能含空格，不含 " - "）
      const parts = raw.split(" - ");
      title = parts.length > 1 ? parts[0].trim() : raw;
    }

    // 封面
    const cov = html.match(/property="og:image"[^>]*content="([^"]*)"/);
    let pic = cov ? decode(cov[1]) : "";

    // 分类 / 模特 / 系列（面包屑）
    const lines = [];
    const crumbs = [];
    const cre = /<a href="\/(video-category|photo-category|video-series|photo-series|model)\/([^"]+)"[^>]*>([^<]{1,20})<\/a>/g;
    let cm;
    const seenC = {};
    while ((cm = cre.exec(html)) !== null) {
      const kind = cm[1], slug = cm[2], nm = clean(cm[3]);
      const key = kind + "/" + slug;
      if (seenC[key] || !nm) continue;
      seenC[key] = 1;
      crumbs.push({ kind: kind, slug: slug, name: nm });
    }
    if (crumbs.length) {
      // 2026-12-14：模特（c.kind==="model"）单独成行并带 caption（App 顶部人物区按 caption 归类）；
      // 分类 / 系列仍走原来的无 caption 行（App 会把它们当分类处理）。
      const models = crumbs.filter((c) => c.kind === "model");
      const others = crumbs.filter((c) => c.kind !== "model");
      if (models.length) {
        // 2026-12-15：锚点文本常是「查看模特全部作品」，换成模特真名（取不到才退回原文本）
        lines.push("#模特|" + models.map((c) => '[a=cr:{"id":"m:' + c.slug + '"}/]' + realModelName(html, c.slug, c.name) + "[/a]").join(" · "));
      }
      if (others.length) {
        // 2026-12-15（v13）：面包屑 chip 的 id 要能被 categoryContent 认（原来 s:/g: 落到 /videos）
        //   video-series → series:<id>、photo-series → ps:<id>、
        //   video-category → nav|/video-category/<slug>、photo-category → nav|/photo-category/<slug>
        lines.push(others.map((c) => {
          let id = "";
          if (c.kind === "video-series") id = "series:" + c.slug;
          else if (c.kind === "photo-series") id = "ps:" + c.slug;
          else if (c.kind === "video-category") id = "nav|/video-category/" + c.slug;
          else if (c.kind === "photo-category") id = "nav|/photo-category/" + c.slug;
          else id = "g:" + c.slug;
          return '[a=cr:{"id":"' + id + '"}/]' + c.name + "[/a]";
        }).join(" · "));
      }
    }

    if (isPhoto) {
      const pid = (url.match(/\/(?:photo|amateur)\/([a-z0-9]+)/i) || [])[1] || "";
      const imgs = this.parseImages(html, pid);
      const vids = inlineVideos(html);
      if (imgs.length) {
        lines.push("共 " + imgs.length + " 张");
        pic = pic || imgs[0];
      }
      if (vids.length) lines.push("含 " + vids.length + " 个视频");
      // 2026-12-15：套图详情补相关推荐（同系列 → 同模特 → 同分类）
      const ps = crumbs.find((c) => c.kind === "photo-series");
      const pm = crumbs.find((c) => c.kind === "model");
      const pc = crumbs.find((c) => c.kind === "photo-category");
      let prel = [];
      try {
        if (ps) prel = await this.relatedBy("/photo-series/" + ps.slug, url, 8);
        if (!prel.length && pm) prel = await this.relatedBy("/model/" + pm.slug, url, 8);
        if (!prel.length && pc) prel = await this.relatedBy("/photo-category/" + pc.slug, url, 8);
      } catch (e) { prel = []; }
      return {
        list: [{
          vod_id: url,
          vod_name: title || url,
          vod_pic: pic,
          vod_content: lines.join("\n"),
          vod_about: about,
          vod_remarks: (imgs.length ? imgs.length + "P" : "") + (vids.length ? (imgs.length ? "·" : "") + vids.length + "V" : ""),
          gallery: imgs.length > 0,
          vod_play_from: vids.length ? "视频" : "网页查看",
          vod_play_url: vids.length ? vids.map((u, i) => "视频" + (i + 1) + "$" + u).join("#") : "网页查看$web://" + url,
        }, ...prel],
      };
    }

    // 视频：data-src="/hls/<id>/master.m3u8"
    const sv = html.match(/data-src="(\/hls\/[^"]+\.m3u8[^"]*)"/);
    const playUrl = sv ? BASE + decode(sv[1]) : "";

    const dur = html.match(/<span class="[^"]*tabular-nums[^"]*"[^>]*>(\d{1,2}:\d{2}(?::\d{2})?)</);
    if (dur) lines.push("时长：" + clean(dur[1]));

    // 相关推荐：同系列优先（更精准），没有再退回同分类
    const series = crumbs.find((c) => c.kind === "video-series");
    const cat = crumbs.find((c) => c.kind === "video-category");
    let rel = series ? await this.relatedBy("/video-series/" + series.slug, url, 8) : [];
    if (!rel.length && cat) rel = await this.relatedBy("/video-category/" + cat.slug, url, 8);

    return {
      list: [{
        vod_id: url,
        vod_name: title || url,
        vod_pic: pic,
        vod_content: lines.join("\n"),
        vod_about: about,
        vod_remarks: dur ? clean(dur[1]) : "",
        gallery: false,          // 纯视频帖不给「查看图集」按钮
        vod_play_from: "xChina",
        vod_play_url: "正片$" + (playUrl || url),
      }, ...rel],
    };
  }

  /** 相关推荐：从某个列表页（系列/分类）取内容，排除自己、去重、限 8 个 */
  async relatedBy(path, selfUrl, limit) {
    const out = [];
    try {
      const r = await this.net.req(BASE + path, { headers: hdrs() });
      if (!r || r.code !== 200) return out;
      for (const c of parseCards(r.content)) {
        if (!c.vod_id || c.vod_id === selfUrl) continue;
        if (out.some((x) => x.vod_id === c.vod_id)) continue;
        out.push({
          vod_id: c.vod_id,
          vod_name: c.vod_name,
          vod_pic: c.vod_pic,
          vod_remarks: c.vod_remarks,
          vod_type: c.vod_type,
          vod_ratio: c.vod_ratio,
        });
        if (out.length >= limit) break;
      }
    } catch (e) { }
    return out;
  }

  /** 套图详情里的图片（按文件名去重，_600x0 → 原图） */
  parseImages(html, pid) {
    const out = [];
    const seen = {};
    // 2026-12-15（v11）：新图床目录 photos2/（photos/ 仍并存）
    // 2026-12-20：补 amateurs/（业余自拍）路径；并只收当前帖 id 的目录
    //   （水印/相关推荐里也有 img.xchina.io 其他帖的图 → 旧版把 18P 帖抓成 24 张）
    const re = /https:\/\/img\.xchina\.io\/(?:photos2?|amateurs)\/[a-z0-9]+\/[0-9]+(?:_600x0)?\.(?:webp|jpg|jpeg|png)/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const u = m[0];
      if (pid && u.indexOf("/" + pid + "/") < 0) continue;
      const key = u.replace(/_\d+x\d+(?=\.)/, "");
      if (seen[key]) continue;
      seen[key] = 1;
      out.push(u);
    }
    return out;
  }

  async playerContent(flag, id) {
    this.takeExtend();
    const url = pageUrlOf(id);
    // 2026-12-20：套图详情的 data-inline-videos 是 .mp4 直链；也直接交给播放器（别再当详情页抓）
    if (/\.(?:m3u8|mp4|webm)(?:[?#]|$)/i.test(url)) {
      return { parse: 1, url: url, header: { "User-Agent": UA, "Referer": BASE + "/" } };
    }
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }
    const sv = html.match(/data-src="(\/hls\/[^"]+\.m3u8[^"]*)"/);
    if (!sv) throw new Error("没找到播放地址");
    return { parse: 1, url: BASE + decode(sv[1]), header: { "User-Agent": UA, "Referer": BASE + "/" } };
  }

  async action(op) {
    this.takeExtend();
    if (!op) return [];

    // 2026-12-16（v16）：ListActivity 按页动态取筛选组
    if (op.indexOf("filters|") === 0) {
      // 2026-12-16：改为 JSON 形式 action("filters|{tid,extend}")（App 新约定）
      let req = {};
      try { req = JSON.parse(op.substring(8)); } catch (e) { req = {}; }
      const tid = String(req && req.tid !== undefined ? req.tid : (typeof req === "string" ? req : ""));
      try { return await this.buildFilters(tid); } catch (e) { return []; }
    }

    // 2026-12-15：抽屉入口（App 点条目 → ListActivity(query=id) → categoryContent(tid=id)）
    if (op === "side|") {
      // 2026-12-16（v14）：抽屉 = 全部入口(3) + 影片分类(5)（用户要求把分类加回来）
      const g1 = {
        name: "全部入口",
        items: [
          { name: "全部分类", id: "cats" },
          { name: "全部套图系列", id: "pcats" },
          { name: "套图标签", id: "ptags" },
          { name: "全部模特", id: "models" },
        ],
      };
      const g2 = {
        name: "影片分类",
        items: VIDEO_CATS.map((c) => ({ name: c.name, id: "nav|/video-category/" + c.slug })),
      };
      // 2026-12-16（v15）：套图系列组加回来（7 个顶层系列）
      const g3 = {
        name: "套图系列",
        items: PHOTO_SERIES.map((c) => ({ name: c.name, id: "nav|/photo-series/" + c.id })),
      };
      return { groups: [g1, g2, g3] };
    }

    // 2026-12-16：原二级 chips 已并入动态筛选（video/photo tab 的 media 组已删）
    // 图集
    if (op.indexOf("gal|") === 0) {
      const url = pageUrlOf(op.substring(4));
      let html = "";
      try {
        const r = await this.net.req(url, { headers: hdrs() });
        if (r && r.code === 200) html = r.content;
      } catch (e) { html = ""; }
      const pid = (url.match(/\/(?:photo|amateur)\/([a-z0-9]+)/i) || [])[1] || "";
      const imgs = this.parseImages(html, pid);
      const tags = this.detailTags(html);
      return { list: imgs.map((u) => ({ url: u })), tags: tags };
    }

    return [];
  }

  /** 套图某一顶层系列下的子系列（国模/日模/韩模…）；缓存 */
  async childSeries(seriesId) {
    if (!this.childCache) this.childCache = {};
    if (this.childCache[seriesId]) return this.childCache[seriesId];

    const out = [];
    try {
      const r = await this.net.req(BASE + "/photo-series/" + seriesId, { headers: hdrs() });
      if (r && r.code === 200) {
        const re = /<a href="\/photo-series\/([a-z0-9]+)"[^>]*class="chip[^"]*"[^>]*>\s*([^<]{1,16})</g;
        let m;
        const seen = {};
        while ((m = re.exec(r.content)) !== null) {
          const id = m[1], nm = clean(m[2]);
          if (!nm || id === seriesId || seen[id]) continue;
          seen[id] = 1;
          out.push({ name: nm, value: "pseries:" + id });
        }
      }
    } catch (e) { }
    this.childCache[seriesId] = out;
    return out;
  }

  /** 详情页的面包屑 → 标签 chips */
  detailTags(html) {
    const out = [];
    const re = /<a href="\/(video-category|video-series|model)\/([^"]+)"[^>]*>([^<]{1,20})<\/a>/g;
    let m;
    const seen = {};
    while ((m = re.exec(String(html || ""))) !== null) {
      const key = m[1] + "/" + m[2];
      if (seen[key]) continue;
      seen[key] = 1;
      const nm = clean(m[3]);
      if (!nm) continue;
      out.push({ name: nm, id: (m[1] === "model" ? "m:" : "g:") + m[2] });
    }
    return out.slice(0, 8);
  }

  async searchContent(key, quick, pg) {
    this.takeExtend();
    const p = Number(pg) || 1;
    const url = BASE + "/search?q=" + encodeURIComponent(key) + (p > 1 ? "&page=" + p : "");
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }
    if (!html) return this.page([cfNotice(!!CF_COOKIE)], 1, PAGE_SIZE, 1);

    const cards = parseCards(html);
    // 2026-12-20 实测 /search 结果页无分页（&page=2 与第1页完全相同）→ 不能再用 cards>=12→(p+1)*24
    return this.page(cards, 1, PAGE_SIZE, cards.length);
  }
}
