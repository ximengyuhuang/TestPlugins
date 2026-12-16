// Javtiful（javtiful.com /zh）—— BiliTV / catvod QuickJS 插件
//
// 站类型：纯视频（无图集）
//
//   推荐   /zh/foryou                    服务端每次随机 → 下拉刷新 = 换一批
//   视频   /zh/videos                    全部
//          /zh/censored                  有码
//          /zh/uncensored                无码
//          /zh/reducing-mosaic           减码
//   分类   /zh/categories → /zh/category/<名字>
//   频道   /zh/channels   → /zh/channel/<slug>
//   女优   /zh/actresses  → /zh/actress/<slug>
//   搜索   /zh/search?q=<词>
//
// 排序（?sort=）：added_today/added_week/added_month、
//                 popular_today/popular_week/popular_month、most_liked/most_viewed
// 分页：?page=N（23 条/页）
//
// 卡片：
//   <article class="video-card">
//     <a href="/zh/video/116220/slug" class="video-card__thumbnail">
//       <img src="占位.svg" data-front-lazy-src="/uploads/…/thumb.jpg">   ← 封面在 data 属性
//       <span class="video-card__type">Uncensored</span>
//       <span class="video-card__details"><strong>FHD</strong>01:47:35</span>
//     </a>
//     <a class="video-card__title" title="标题">标题</a>
//     <div class="video-card__meta">5.2K 次观看 · 刚刚</div>
//
// 播放（关键：HTML 里没有 src，票是单次有效的）：
//   详情页内联 JSON  "playback":{"endpoint":"/zh/video/<id>/playback","ticket":"p1.xxx"}
//   → POST endpoint（form: ticket=<票>，带 X-Requested-With）
//   → {"sources":[{"src":"/zh/media/video/<id>/720p?expires=&signature=","type":"video/mp4"}]}
//   → 带 Referer 拉 /zh/media/... （206 video/mp4）

import { Spider, openWeb } from "catvod";

const BASE = "https://javtiful.com";
const LANG = "/zh";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAGE_SIZE = 23;

// 视频类型（视频 tab 的二级）
const VIDEO_TYPES = [
  { slug: "", name: "全部", path: "/videos" },
  { slug: "censored", name: "有码", path: "/censored" },
  { slug: "uncensored", name: "无码", path: "/uncensored" },
  { slug: "reducing-mosaic", name: "减码", path: "/reducing-mosaic" },
];

// 排序 9 项
const ORDERS = [
  { n: "最新", v: "" },
  { n: "今日新增", v: "added_today" },
  { n: "本周新增", v: "added_week" },
  { n: "本月新增", v: "added_month" },
  { n: "今日热门", v: "popular_today" },
  { n: "本周热门", v: "popular_week" },
  { n: "本月热门", v: "popular_month" },
  { n: "最多点赞", v: "most_liked" },
  { n: "最多观看", v: "most_viewed" },
];

// 分类 tab 的排序（站点分类页只给 4 项）
const CAT_ORDERS = [
  { n: "最新", v: "" },
  { n: "今日新增", v: "added_today" },
  { n: "本周新增", v: "added_week" },
  { n: "本月新增", v: "added_month" },
  { n: "热门", v: "popular_week" },
];

// VIDEO TYPE（分类页的 4 项）
const CAT_TYPES = [
  { n: "全部", v: "" },
  { n: "有码", v: "censored" },
  { n: "无码", v: "uncensored" },
  { n: "减码", v: "reducing-mosaic" },
];

/** 卡片类型 → 中文短词（角标用） */
const TYPE_CN = {
  "reducing mosaic": "减码",
  "uncensored": "无码",
  "censored": "有码",
};

function hdrs(ref) {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Referer": ref || BASE + LANG + "/main",
  };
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

/** 列表卡片 */
function parseCards(html, ctxType) {
  const text = String(html || "");
  const out = [];
  const seen = {};
  const re = /<article class="video-card"[\s\S]*?<\/article>/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const b = m[0];
    const link = b.match(/href="(\/zh\/video\/\d+\/[^"]*)"/);
    if (!link) continue;
    const url = BASE + link[1];
    if (seen[url]) continue;
    seen[url] = 1;

    const pic = b.match(/data-front-lazy-src="([^"]+)"/);
    const title = b.match(/class="video-card__title"[^>]*title="([^"]*)"/)
      || b.match(/class="video-card__title"[^>]*>([^<]{1,200})</);

    // 角标：类型·时长（如「减码·01:47:35」），画质本站全是 FHD，不显示
    const tMatch = b.match(/video-card__type">([^<]*)</);
    const typeCn = tMatch
      ? (TYPE_CN[clean(tMatch[1]).toLowerCase()] || "")
      : (ctxType || "");      // 卡片没写类型 → 用所在列表的类型（有码/无码/减码）
    const dur = b.match(/<strong>[^<]*<\/strong>\s*(\d{1,2}:\d{2}(?::\d{2})?)/) ||
      b.match(/(\d{1,2}:\d{2}(?::\d{2})?)\s*<\/span>/);
    const durText = dur ? dur[1] : "";

    // 2026-12-13：右上角技术标**用站点原词**（FHD/UHD/HD/4K…，不做档位映射），只做清洗与兜底
    let qual = "";
    const qm = b.match(/<strong>([^<]{1,20})<\/strong>/);
    if (qm) {
      const raw = clean(qm[1]);
      const tok = raw.split(/\s+/)[0] || "";
      if (tok && tok.length <= 8 && raw.length <= 12) qual = tok;
    }

    // 播放量：video-card__meta 里「7K 次观看」/「3万 次观看」
    let views = 0, added = "";
    const metaM = b.match(/class="video-card__meta"[^>]*>([\s\S]{0,200}?)<\/div>/);
    const metaTxt = metaM ? clean(metaM[1]) : "";
    const vm = metaTxt.match(/([\d.,]+)\s*([KkMm万])?\s*次(?:观看|觀看|播放)/);
    if (vm) {
      const n = parseFloat(String(vm[1]).replace(/,/g, "")) || 0;
      const u = (vm[2] || "").toLowerCase();
      const mult = u === "k" ? 1e3 : u === "m" ? 1e6 : (u === "万" ? 1e4 : 1);
      views = Math.round(n * mult) || 0;
    }
    const am = metaTxt.match(/·\s*([^·]{1,20}?前|刚刚)$/);
    if (am) added = am[1].trim();

    // vod_remarks = 类型|时长 · 清晰度（左上类型 / 右下时长 / 右上清晰度）
    const right = [durText, qual].filter(Boolean).join(" · ");
    const remarks = typeCn ? (typeCn + "|" + right) : right;

    out.push({
      vod_id: url,
      vod_name: clean(title ? (title[1] || title[0]) : ""),
      vod_pic: pic ? BASE + decode(pic[1]).replace(BASE, "") : "",
      vod_remarks: remarks,
      views: views,
      added: added,
    });
  }
  return out;
}

/** 页面里有没有下一页（站点给的是 page=N+1 链接 / rel=next / 下一页） */
function hasNextPage(html, p) {
  const t = String(html || "");
  if (!t) return false;
  return t.indexOf("page=" + (p + 1)) >= 0
    || t.indexOf("page%3D" + (p + 1)) >= 0
    || t.indexOf('rel="next"') >= 0
    || t.indexOf("下一页") >= 0;
}

function pageUrlOf(raw) {
  let u = String(raw || "").trim();
  u = u.replace(/^(v|p):/, "");
  const bar = u.lastIndexOf("|");
  if (bar > 0 && /^\d+$/.test(u.slice(bar + 1))) u = u.slice(0, bar);
  if (u.indexOf("http") === 0) return u;
  return BASE + (u.charAt(0) === "/" ? u : "/" + u);
}


/** URL 解码（失败就原样返回） */
function safeDecode(s) {
  const v = String(s || "");
  try { return decodeURIComponent(v); } catch (e) { return v; }
}

/** 大小写无关地取响应头（redirect:0 时拿 Location 用） */
function headerOf(headers, name) {
  if (!headers) return "";
  const want = String(name || "").toLowerCase();
  for (const k of Object.keys(headers)) {
    if (String(k).toLowerCase() === want) return String(headers[k] || "");
  }
  return "";
}

/** 名字首字母（A-Z；非字母归到 #） */
function headLetter(name) {
  const s = String(name || "").trim();
  if (!s) return "#";
  const c = s.charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : "#";
}

/**
 * 2026-12-13：分类索引磁贴页（/zh/categories，105 个）
 * <a class="category-card" href="/zh/category/<slug>"><img …><span class="category-card__count">414 个视频</span><span class="category-card__name">女調查員</span></a>
 */
function parseCategoryTiles(html) {
  const text = String(html || "");
  const out = [];
  const seen = {};
  const re = /<a[^>]*class="[^"]*category-card[^"]*"[\s\S]{0,900}?<\/a>/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const b = m[0];
    const lk = b.match(/href="([^"]*\/category\/([^"\/]+))"/);
    if (!lk) continue;
    const slug = lk[2];
    if (seen[slug]) continue;
    seen[slug] = 1;
    const img = b.match(/<img[^>]*(?:src|data-src)="([^"]+)"/);
    const nm = b.match(/category-card__name[^>]*>([^<]{1,80})</);
    const cn = b.match(/category-card__count[^>]*>\s*([\d.,]+)\s*个/);
    out.push({
      slug: slug,
      name: clean(nm ? nm[1] : "") || slug,
      cover: img ? (img[1].indexOf("http") === 0 ? img[1] : BASE + img[1]) : "",
      count: cn ? parseInt(String(cn[1]).replace(/[,.]/g, ""), 10) || 0 : 0,
    });
  }
  return out;
}

/**
 * 2026-12-13：频道 / 女优索引列表（/zh/channels、/zh/actresses，每页 24 条）
 * <article class="directory-card directory-card--channel"><a class="directory-card__link" href="/zh/channel/<slug>">
 *   <img …><strong class="directory-card__name">FC2PPV</strong><span class="directory-card__count">5786 个视频</span></a></article>
 */
function parseDirectoryCards(html, kind) {
  const text = String(html || "");
  const linkKind = kind === "channel" ? "channel" : "actress";
  const out = [];
  const seen = {};
  const re = new RegExp('<a[^>]*class="[^"]*directory-card__link[^"]*"[\\s\\S]{0,1200}?</a>', "g");
  let m;
  while ((m = re.exec(text)) !== null) {
    const b = m[0];
    const lk = b.match(new RegExp('href="[^"]*\\/zh\\/' + linkKind + '\\/([^"\\/]+)"'));
    if (!lk) continue;
    const slug = lk[1];
    if (seen[slug]) continue;
    seen[slug] = 1;
    const img = b.match(/<img[^>]*(?:src|data-src)="([^"]+)"/);
    const nm = b.match(/directory-card__name[^>]*>([^<]{1,80})</);
    const cn = b.match(/directory-card__count[^>]*>([^<]{0,40})</);
    const cntTxt = cn ? clean(cn[1]) : "";
    out.push({
      slug: slug,
      name: clean(nm ? nm[1] : "") || slug,
      pic: img ? (img[1].indexOf("http") === 0 ? img[1] : BASE + img[1]) : "",
      meta: cntTxt,
    });
  }
  return out;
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

export default class Javtiful extends Spider {
  init() { }

  async homeContent() {
    const classes = [
      { type_id: "foryou", type_name: "推荐" },
      { type_id: "video", type_name: "视频" },
      { type_id: "category", type_name: "分类" },
      { type_id: "channelsearch", type_name: "频道" },
      { type_id: "actresssearch", type_name: "女优" },
      { type_id: "web", type_name: "网页" },
    ];

    const vMedia = VIDEO_TYPES.map((t) => ({ n: t.name, v: t.slug }));


    const filters = {
      video: [
        // 2026-12-15：类型组平铺在筛选条同一行（inline），不再展开占一行
        { key: "media", name: "类型", inline: true, order: 0, value: vMedia },
        { key: "order", role: "sort", name: "排序", value: ORDERS },
      ],
      // 多组筛选会渲染在 tab 行下方独立一行（bili241 起），不会再吃掉 tab 行
      category: [
        { key: "order", role: "sort", name: "排序", value: CAT_ORDERS },
        { key: "vtype", name: "类型", panel: true, order: 1, value: CAT_TYPES },
      ],
      // 频道 / 女优 下钻页也有同一套筛选（排序 + VIDEO TYPE）
      channelsearch: [
        { key: "order", role: "sort", name: "排序", value: CAT_ORDERS },
        { key: "vtype", name: "类型", panel: true, order: 1, value: CAT_TYPES },
      ],
      actresssearch: [
        { key: "order", role: "sort", name: "排序", value: CAT_ORDERS },
        { key: "vtype", name: "类型", panel: true, order: 1, value: CAT_TYPES },
      ],
    };
    // 2026-12-16：通配 key —— 频道/女优索引与下钻页的 tid（p:/zh/channels、p:/zh/actresses、ch:、ac:、
    // p:/zh/channel|actress|category/…）不在 filters 里；App 新语义不再回退第一套，这里补回原回退组（video）
    filters["*"] = filters.video;
    // 分类 chips 走动态筛选（action("filters|…")），不依赖 homeContent 联网
    return { class: classes, filters: filters, subFromTab: true };
  }

  /** 通用列表页：path + ?sort + ?page */
  /**
   * 2026-12-13：频道 / 女优索引列表页（person 布局 + 字母分组）
   * 每页 24 条；extend.letter（A~Z，空=全部）。
   * 注意：站点对 ?letter=A 实测无效（返回与不传相同），所以在本地按首字母过滤，
   * 并最多连抓 4 页凑够 24 条。
   */
  async indexPage(kind, p, letter) {
    const listPath = kind === "channel" ? "/channels" : "/actresses";
    const want = String(letter || "").toUpperCase();
    const fetchPage = async (pageNo) => {
      const qs = [];
      if (want) qs.push("letter=" + encodeURIComponent(want));
      if (pageNo > 1) qs.push("page=" + pageNo);
      const url = BASE + LANG + listPath + (qs.length ? "?" + qs.join("&") : "");
      try {
        const r = await this.net.req(url, { headers: hdrs() });
        if (r && r.code === 200) return r.content;
      } catch (e) { }
      return "";
    };

    let html = await fetchPage(p);
    let cards = html ? parseDirectoryCards(html, kind) : [];
    let more = html ? hasNextPage(html, p) : false;

    if (want) {
      // 本地按首字母过滤；不够 24 条就继续抓后面几页（最多 4 次请求）
      const got = [];
      const seen = {};
      let pageNo = 1;
      let tries = 0;
      while (tries < 4 && got.length < 24) {
        const h = pageNo === 1 ? html : await fetchPage(pageNo);
        if (!h) break;
        for (const c of parseDirectoryCards(h, kind)) {
          if (seen[c.slug]) continue;
          seen[c.slug] = 1;
          if (headLetter(c.name) === want) got.push(c);
        }
        if (pageNo > 1) more = hasNextPage(h, pageNo) || more;
        if (!hasNextPage(h, pageNo)) break;
        pageNo++;
        tries++;
        if (pageNo > 14) break;
      }
      cards = got;
    }

    const list = cards.map((c) => ({
      // App 只会对 p:/categories/、p:/models/ 前缀「再进一层列表」，否则直接开详情（会误触发播放）
      vod_id: "p:/models/zh/" + (kind === "channel" ? "channel" : "actress") + "/" + c.slug,
      vod_name: c.name,
      vod_pic: c.pic,
      vod_meta: c.meta,          // 「5786 个视频」
    }));
    const total = more ? (p + 1) * 24 : (p - 1) * 24 + list.length;
    const out = this.page(list, p, 24, total);
    out.listStyle = "person";
    out.letterGroup = true;
    return out;
  }

  async listPage(path, p, sort, vtype) {
    // 列表本身决定了类型（站点很多卡片不写 type），用它兜底角标
    const ctx = TYPE_CN[String(vtype || "").toLowerCase()]
      || (/^\/zh\/censored/.test(LANG + path) ? TYPE_CN["censored"] : "")
      || (/^\/zh\/uncensored/.test(LANG + path) ? TYPE_CN["uncensored"] : "")
      || (/^\/zh\/reducing-mosaic/.test(LANG + path) ? TYPE_CN["reducing mosaic"] : "");
    const qs = [];
    if (sort) qs.push("sort=" + sort);
    if (vtype) qs.push("video_type=" + vtype);   // 站点参数名是 video_type（type= 无效）
    if (p > 1) qs.push("page=" + p);
    // 必须带 /zh 前缀：不带会 302 到语言首页，设备上跟随重定向不稳定 → 空列表
    const fixed = path.indexOf(LANG + "/") === 0 ? path : LANG + path;
    const url = BASE + fixed + (qs.length ? "?" + qs.join("&") : "");

    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }
    if (!html) return this.page([], p, PAGE_SIZE, Math.max(0, (p - 1) * PAGE_SIZE));

    let cards = parseCards(html, ctx);
    // 服务端偶发返回空壳（无 article），这里重试一次并加时间戳绕开缓存
    if (!cards.length) {
      try {
        const r2 = await this.net.req(url + (url.indexOf("?") >= 0 ? "&" : "?") + "_t=" + Date.now(), { headers: hdrs() });
        if (r2 && r2.code === 200) cards = parseCards(r2.content, ctx);
      } catch (e) { }
    }
    const total = hasNextPage(html, p)
      ? (p + 1) * PAGE_SIZE
      : (p - 1) * PAGE_SIZE + cards.length;
    return this.page(cards, p, PAGE_SIZE, total);
  }

  async categoryContent(tid, pg, filter, extend) {
    const p = Number(pg) || 1;
    let t = String(tid || "foryou");
    const ext = extend || {};

    // 2026-12-13：CategoryActivity（分类磁贴入口）会给 id 拼 cat: 前缀 → cat:p:/zh/category/…
    if (/^cat:p:\//.test(t) || /^cat:\/zh\//.test(t)) t = t.substring(4);
    // App 的「再进一层列表」路由前缀：p:/models、p:/categories
    // p:/models/zh/channel/x → p:/zh/channel/x（正好命中下面 /zh/channel、/zh/actress 分支）
    t = t.replace(/^p:\/(models|categories)(?=\/)/, "p:");

    if (t === "web") {
      try { openWeb({ url: BASE + LANG + "/main" }); } catch (e) { }
      return this.page([], p, PAGE_SIZE, 0);
    }

    // 推荐：服务端每次随机（下拉刷新即换一批）
    if (t === "foryou") return this.listPage("/foryou", p, "");

    // 视频：二级 = 类型
    if (t === "video") {
      const type = String(ext.media || "");
      const hit = VIDEO_TYPES.find((x) => x.slug === type) || VIDEO_TYPES[0];
      return this.listPage(hit.path, p, String(ext.order || ""));
    }

    // 分类：二级 chips = 分类名；点卡片进某分类
    if (t === "category") {
      let cat = String(ext.media || "");
      const subVal = String(ext.sub || "");
      if (!cat && subVal.indexOf("cat:") === 0) cat = subVal.substring(4);
      // 没选具体分类（= 全部）时，类型筛选走站点自己的分区路径
      if (!cat) {
        const vt = String(ext.vtype || "");
        const hit = VIDEO_TYPES.find((x) => x.slug === vt) || VIDEO_TYPES[0];
        return this.listPage(hit.path, p, String(ext.order || ""));
      }
      const vtype = String(ext.vtype || "");
      const qs = [];
      if (ext.order) qs.push("sort=" + ext.order);
      if (vtype) qs.push("video_type=" + vtype);
      if (p > 1) qs.push("page=" + p);
      const url = BASE + LANG + "/category/" + cat + (qs.length ? "?" + qs.join("&") : "");
      return this.reqPage(url, p, vtype);
    }

    // 2026-12-13：路径式 tid（p:/zh/...）——索引页与下钻
    if (t.indexOf("p:/zh/") === 0 || t === "allcat") {
      const path = t.replace(/^p:/, "");
      // 频道 / 女优索引（每页 24 条，支持 ?letter=A）
      if (path === "/zh/channels" || path === "/zh/actresses") {
        const kind = path === "/zh/channels" ? "channel" : "actress";
        return this.indexPage(kind, p, String(ext.letter || ""));
      }
      // 下钻：某频道 / 某女优 / 某分类的影片列表（都补 listTitle 让标题栏有上下文）
      const mch = path.match(/^\/zh\/(channel|actress)\/(.+)$/);
      if (mch) {
        const dOrder = String(ext.order || "");
        const dType = String(ext.vtype || ext.media || "");
        const slug = mch[2];
        const out = await this.listPage("/" + mch[1] + "/" + slug, p, dOrder, dType);
        out.listTitle = (mch[1] === "channel" ? "频道 · " : "女优 · ") + safeDecode(slug);
        return out;
      }
      // 分类磁贴点进来的列表（此前漏了这个分支 → 落到末尾显示全站影片）
      const mcat = path.match(/^\/zh\/category\/(.+)$/);
      if (mcat) {
        const slug = mcat[1];                      // 可能已是 URL 编码（%E5%A5%B3…），原样用
        const dOrder = String(ext.order || "");
        const dType = String(ext.vtype || ext.media || "");
        const out = await this.listPage("/category/" + slug, p, dOrder, dType);
        out.listTitle = "分类 · " + safeDecode(slug);
        return out;
      }
    }

    // 频道 / 女优：下钻时 tid 是 ch:<slug> / ac:<slug>
    // 这两个页面同样支持 排序 + VIDEO TYPE（站点自带筛选面板）
    const dOrder = String(ext.order || "");
    const dType = String(ext.vtype || ext.media || "");
    if (t.indexOf("ch:") === 0) {
      const slug = t.substring(3);
      const out = await this.listPage("/channel/" + slug, p, dOrder, dType);
      out.listTitle = "频道 · " + safeDecode(slug);
      return out;
    }
    if (t.indexOf("ac:") === 0) {
      const slug = t.substring(3);
      const out = await this.listPage("/actress/" + slug, p, dOrder, dType);
      out.listTitle = "女优 · " + safeDecode(slug);
      return out;
    }

    // 频道 / 女优：选中值在 extend.sub 里（ch:<slug> / ac:<slug>），
    // t 可能是 channel / channelsearch（面板模式）
    if (t === "channel" || t === "actress" || t === "channelsearch" || t === "actresssearch") {
      const isCh = t.indexOf("channel") === 0;
      const sv = String(ext.sub || "");
      if (isCh && sv.indexOf("ch:") === 0)
        return this.listPage("/channel/" + sv.substring(3), p, dOrder, dType);
      if (!isCh && sv.indexOf("ac:") === 0)
        return this.listPage("/actress/" + sv.substring(3), p, dOrder, dType);
      return this.page([{
        vod_id: "",
        vod_name: isCh ? "在上方选一个频道" : "在上方选一个女优",
        vod_pic: "",
        vod_remarks: "提示",
      }], 1, PAGE_SIZE, 1);
    }

    return this.listPage("/videos", p, "");
  }

  /** 分类索引（21 个），给 chips 用；缓存一次 */
  async loadCategories() {
    if (this.catCache) return this.catCache;
    const out = [];
    try {
      const r = await this.net.req(BASE + LANG + "/categories", { headers: hdrs() });
      if (r && r.code === 200) {
        const re = /href="\/zh\/category\/([^"]+)"[\s\S]{0,900}?<\/a>/g;
        let m;
        const seen = {};
        while ((m = re.exec(r.content)) !== null) {
          const slug = m[1];
          if (seen[slug]) continue;
          seen[slug] = 1;
          const nm = m[0].match(/category-card__name">([^<]{1,40})</);
          const capt = m[0].match(/category-card__caption">([\s\S]{0,120}?)<\/span>/);
          let name = nm ? clean(nm[1]) : "";
          if (!name && capt) name = clean(capt[1]);
          if (!name) {
            try { name = decodeURIComponent(slug); } catch (e) { name = slug; }
          }
          out.push({ slug: slug, name: name });
        }
      }
    } catch (e) { }
    if (out.length) this.catCache = out;   // 空结果不缓存，避免一次抖动永久为空
    return out;
  }

  /** 分类索引（21 个，做成二级 chips 的数据源） */
  async categoryList(p) {
    const out = [];
    try {
      const r = await this.net.req(BASE + LANG + "/categories", { headers: hdrs() });
      if (r && r.code === 200) {
        const re = /href="\/zh\/category\/([^"]+)"[\s\S]{0,900}?<\/a>/g;
        let m;
        const seen = {};
        while ((m = re.exec(r.content)) !== null) {
          const slug = m[1];
          if (seen[slug]) continue;
          seen[slug] = 1;
          const nm = m[0].match(/category-card__name">([^<]{1,40})</);
          const capt = m[0].match(/category-card__caption">([\s\S]{0,120}?)<\/span>/);
          let name = nm ? clean(nm[1]) : "";
          if (!name && capt) name = clean(capt[1]);
          if (!name) {
            try { name = decodeURIComponent(slug); } catch (e) { name = slug; }
          }
          out.push({ slug: slug, name: name });
        }
      }
    } catch (e) { }

    // 分类名取不到时用 slug 兜底；作为「文件夹」行
    return this.page(out.map((c) => ({
      vod_id: "cat:" + c.slug,
      vod_name: c.name,
      vod_pic: "",
      vod_remarks: "",
      vod_tag: "folder",
    })), p, 30, out.length);
  }

  /** 频道 / 女优 的分面搜索：facet|<kind>|<kw>|<page> */
  async facetIndex(op, kind) {
    const prefix = "facet|" + kind + "|";
    const rest = op.substring(prefix.length);
    const bar = rest.lastIndexOf("|");
    const kw = (bar >= 0 ? rest.substring(0, bar) : rest).trim().toLowerCase();
    const page = Math.max(1, Number(bar >= 0 ? rest.substring(bar + 1) : "1") || 1);

    const wrap = (arr) => ({
      items: arr.map((x) => ({ id: x.value, name: x.name, count: "", pic: x.pic || "" })),
    });

    // 没有关键词 → 直接取第 page 个索引页（每页 24 个），「加载更多」才真能翻
    if (!kw) {
      const items = await this.fetchIndexPage(kind, page);
      return wrap(items);
    }

    // 有关键词 → 全量索引里过滤（缓存），一次给 100 个
    const all = await this.indexChips(kind);
    const letter = kw.indexOf("^") === 0 ? kw.substring(1).toUpperCase() : "";
    const hit = letter
      ? all.filter((x) => headLetter(x.name) === letter)
      : all.filter((x) => x.name.toLowerCase().indexOf(kw) >= 0);
    const PAGE = 100;
    const from = (page - 1) * PAGE;
    return wrap(hit.slice(from, from + PAGE));
  }

  /** 取某个索引页（频道/女优，每页 24 个） */
  async fetchIndexPage(kind, page) {
    const listPath = kind === "channel" ? "/channels" : "/actresses";
    const linkKind = kind === "channel" ? "channel" : "actress";
    const prefix = kind === "channel" ? "ch:" : "ac:";
    const url = BASE + LANG + listPath + (page > 1 ? "?page=" + page : "");
    const out = [];
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (!r || r.code !== 200) return out;
      const re = new RegExp('href="/zh/' + linkKind + '/([^"]+)"[\\s\\S]{0,600}?directory-card__name">([^<]{1,60})<', "g");
      let m;
      const seen = {};
      while ((m = re.exec(r.content)) !== null) {
        const slug = m[1];
        if (seen[slug]) continue;
        seen[slug] = 1;
        const img = m[0].match(/<img[^>]*src="([^"]+)"/);
        const pic = img ? (img[1].indexOf("http") === 0 ? img[1] : BASE + img[1]) : "";
        out.push({ name: clean(m[2]) || slug, value: prefix + slug, pic: pic });
      }
    } catch (e) { }
    return out;
  }

  /** 频道 / 女优索引进 chips（取前 3 页，约 72 个），缓存 */
  async indexChips(kind) {
    if (!this.idxChipCache) this.idxChipCache = {};
    if (this.idxChipCache[kind]) return this.idxChipCache[kind];

    const listPath = kind === "channel" ? "/channels" : "/actresses";
    const linkKind = kind === "channel" ? "channel" : "actress";
    const prefix = kind === "channel" ? "ch:" : "ac:";
    const out = [];
    const seen = {};

    // 关键词搜索需要全量：最多抓 60 页（约 1440 个），够用且不会失控
    for (let p = 1; p <= 60; p++) {
      try {
        const url = BASE + LANG + listPath + (p > 1 ? "?page=" + p : "");
        const r = await this.net.req(url, { headers: hdrs() });
        if (!r || r.code !== 200) break;
        const re = new RegExp('href="/zh/' + linkKind + '/([^"]+)"[\\s\\S]{0,600}?directory-card__name">([^<]{1,60})<', "g");
        let m, added = 0;
        while ((m = re.exec(r.content)) !== null) {
          const slug = m[1];
          if (seen[slug]) continue;
          seen[slug] = 1;
          // 头像是在同一张卡片里的 <img src=...>（collections/channels|actresses）
          const img = m[0].match(/<img[^>]*src="([^"]+)"/);
          const pic = img ? (img[1].indexOf("http") === 0 ? img[1] : BASE + img[1]) : "";
          out.push({ name: clean(m[2]) || slug, value: prefix + slug, pic: pic });
          added++;
        }
        if (!added) break;
      } catch (e) { break; }
    }
    if (out.length) this.idxChipCache[kind] = out;
    return out;
  }

  /** 频道 / 女优索引（文件夹行，可翻页） */
  async directoryList(kind, p) {
    const listPath = kind === "channel" ? "/channels" : "/actresses";
    const linkKind = kind === "channel" ? "channel" : "actress";
    const out = [];
    try {
      const url = BASE + LANG + listPath + (p > 1 ? "?page=" + p : "");
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) {
        const re = new RegExp('href="/zh/' + linkKind + '/([^"]+)"[\\s\\S]{0,600}?directory-card__name">([^<]{1,60})<', "g");
        let m;
        const seen = {};
        while ((m = re.exec(r.content)) !== null) {
          const slug = m[1];
          if (seen[slug]) continue;
          seen[slug] = 1;
          const cnt = m[0].match(/directory-card__count">([^<]{1,30})</);
          out.push({
            vod_id: (kind === "channel" ? "ch:" : "ac:") + slug,
            vod_name: clean(m[2]) || slug,
            vod_pic: "",
            vod_remarks: cnt ? clean(cnt[1]) : "",
            vod_tag: "folder",
          });
        }
      }
    } catch (e) { }
    const total = out.length >= 20 ? (p + 1) * 30 : (p - 1) * 30 + out.length;
    return this.page(out, p, 30, total);
  }

  /** 直接请求某个列表 URL */
  async reqPage(url, p, vtype) {
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }
    if (!html) return this.page([], p, PAGE_SIZE, Math.max(0, (p - 1) * PAGE_SIZE));
    const cards = parseCards(html, TYPE_CN[String(vtype || "").toLowerCase()] || "");
    // 有下一页就把 total 撑到下一页，否则到本页为止（结果不足 12 条也能继续翻）
    const total = hasNextPage(html, p)
      ? (p + 1) * PAGE_SIZE
      : (p - 1) * PAGE_SIZE + cards.length;
    return this.page(cards, p, PAGE_SIZE, total);
  }

  async detailContent(ids) {
    const url = pageUrlOf(ids[0]);
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }

    let title = "";
    const t = html.match(/property="og:title"[^>]*content="([^"]*)"/) ||
      html.match(/<title>([^<]*)<\/title>/);
    if (t) title = clean(t[1]).replace(/\s*\|\s*Javtiful\s*$/i, "").trim();

    const pic = html.match(/property="og:image"[^>]*content="([^"]*)"/) ||
      html.match(/<video[^>]*poster="([^"]+)"/);
    const poster = pic ? (pic[1].indexOf("http") === 0 ? decode(pic[1]) : BASE + decode(pic[1])) : "";

    // 时长
    let dur = "";
    const dm = html.match(/"duration":"PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?"/);
    if (dm) {
      const h = Number(dm[1] || 0), mi = Number(dm[2] || 0), se = Number(dm[3] || 0);
      const total = h * 3600 + mi * 60 + se;
      dur = Math.floor(total / 3600) > 0
        ? Math.floor(total / 3600) + ":" + ("0" + Math.floor((total % 3600) / 60)).slice(-2) + ":" + ("0" + (total % 60)).slice(-2)
        : Math.floor(total / 60) + ":" + ("0" + (total % 60)).slice(-2);
    }

    // 女优 / 频道 / 分类 → chips（2026-12-14：加 caption「女优」「频道」，并在锚点内取头像）
    const lines = [];
    const chips = [];
    const absPic = (u) => {
      const v = String(u || "").trim();
      if (!v) return "";
      return v.indexOf("http") === 0 ? v : BASE + (v.charAt(0) === "/" ? v : "/" + v);
    };
    const are = /href="\/zh\/actress\/([^"]+)"[^>]*>([\s\S]{0,400}?)<\/a>/g;
    let am;
    const seenA = {};
    while ((am = are.exec(html)) !== null) {
      if (seenA[am[1]]) continue;
      const nm = clean(am[2]);
      if (!nm) continue;              // 只有图片没有文字就跳过，免得出现空 chip
      seenA[am[1]] = 1;
      const pim = am[2].match(/<img[^>]*(?:src|data-src)="([^"]+)"/);
      const pic = pim ? absPic(pim[1]) : "";
      chips.push('[a=cr:{"id":"ac:' + am[1] + '"' + (pic ? ',"pic":"' + pic.replace(/["\\]/g, "") + '"' : "") + "}/]" + nm + "[/a]");
      if (chips.length >= 6) break;
    }
    if (chips.length) lines.push("#女优|" + chips.join(" · "));

    const chre = /href="\/zh\/channel\/([^"]+)"[^>]*>([\s\S]{0,400}?)<\/a>/g;
    let cm;
    const chanChips = [];
    const seenC = {};
    while ((cm = chre.exec(html)) !== null) {
      if (seenC[cm[1]]) continue;
      const nm = clean(cm[2]);
      if (!nm) continue;
      seenC[cm[1]] = 1;
      const pim = cm[2].match(/<img[^>]*(?:src|data-src)="([^"]+)"/);
      const pic = pim ? absPic(pim[1]) : "";
      chanChips.push('[a=cr:{"id":"ch:' + cm[1] + '"' + (pic ? ',"pic":"' + pic.replace(/["\\]/g, "") + '"' : "") + "}/]" + nm + "[/a]");
      if (chanChips.length >= 4) break;
    }
    if (chanChips.length) lines.push("#频道|" + chanChips.join(" · "));

    if (dur) lines.push("时长：" + dur);

    // 相关推荐：站点详情页自带「相关视频」区块（#watch-related-panel）
    const rel = this.parseRelated(html, url);

    return {
      list: [{
        vod_id: url,
        vod_name: title || url,
        vod_pic: poster,
        vod_content: lines.join("\n"),
        vod_remarks: dur,
        gallery: false,
        vod_play_from: "Javtiful",
        vod_play_url: "正片$" + url,
      }, ...rel],
    };
  }

  /** 详情页「相关视频」区块 → 推荐卡片（排除自己，最多 8 个） */
  parseRelated(html, selfUrl) {
    const text = String(html || "");
    const i = text.indexOf('id="watch-related-panel"');
    if (i < 0) return [];
    const seg = text.substring(i, i + 40000);
    const out = [];
    for (const c of parseCards(seg)) {
      if (!c.vod_id || c.vod_id === selfUrl) continue;
      if (out.some((x) => x.vod_id === c.vod_id)) continue;
      out.push(c);
      if (out.length >= 8) break;
    }
    return out;
  }

  /**
   * 2026-12-13：站点改成 watch-config + POST /video/<id>/playback（不再输出 endpoint）。
   * 返回 { list: [{q, url}], defaultQ, raw } —— 供 playerContent 组 quality。
   */
  async resolvePlayInfo(url) {
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }
    if (!html) throw new Error("详情页打不开");

    let vid = "";
    let ticket = "";
    let endpoint = "";

    // 1) 新协议：<script id="watch-config" type="application/json">{…}</script>
    const cm = html.match(/<script id="watch-config" type="application\/json">([\s\S]*?)<\/script>/);
    if (cm) {
      let cfg = null;
      try { cfg = JSON.parse(cm[1]); } catch (e) { cfg = null; }
      if (cfg) {
        vid = cfg.videoId ? String(cfg.videoId) : "";
        ticket = cfg.playback && cfg.playback.ticket ? String(cfg.playback.ticket) : "";
        endpoint = cfg.playback && cfg.playback.endpoint ? String(cfg.playback.endpoint) : "";
      }
    }

    // 兜底：旧的內联写法 "playback":{"endpoint":…,"ticket":…}
    if (!ticket) {
      const m = html.match(/"playback":\{"endpoint":"([^"]+)","ticket":"([^"]+)"\}/);
      if (m) { endpoint = m[1]; ticket = m[2]; }
    }
    if (!vid) {
      const vm = html.match(/watch-config[\s\S]{0,200}?"videoId":(\d+)/) || url.match(/\/video\/(\d+)\//);
      if (vm) vid = vm[1];
    }
    if (!ticket) throw new Error("没找到播放票");
    if (!endpoint && vid) endpoint = "/video/" + vid + "/playback";
    if (!endpoint) throw new Error("没找到播放接口");

    let txt = "";
    try {
      const r = await this.net.req(BASE + endpoint, {
        method: "POST",
        postType: "form",
        data: { ticket: ticket },
        headers: Object.assign(hdrs(url), {
          "Accept": "application/json",
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
          "Origin": BASE,
        }),
      });
      if (r) txt = r.content || "";
    } catch (e) {
      txt = "";
    }
    if (!txt) throw new Error("播放接口无响应");

    let data = null;
    try { data = JSON.parse(txt); } catch (e) { data = null; }
    const srcs = (data && Array.isArray(data.sources)) ? data.sources : [];
    if (!data || !data.success || !srcs.length) throw new Error("播放接口未返回地址");

    const abs = (s) => {
      const v = String(s || "");
      if (!v) return "";
      return v.indexOf("http") === 0 ? v : BASE + (v.charAt(0) === "/" ? v : "/" + v);
    };
    const list = [];
    for (const s of srcs) {
      const u2 = abs(s.src);
      if (!u2) continue;
      const q = Number(String(s.label || s.size || "").replace(/\D/g, "")) || 0;
      list.push({ q: q, url: u2, type: String(s.type || "") });
    }
    if (!list.length) throw new Error("播放接口未返回地址");
    list.sort((a, b) => b.q - a.q);

    // 2026-12-13：/playback/token=… 会 302 到 cdn.jav.si，且该 CDN 缺 Origin 就 403
    // → 自己在插件里跟 302，把最终地址给播放器（并保留 first 作兜底）
    for (const it of list) {
      it.first = it.url;
      try {
        const r = await this.net.req(it.url, {
          headers: Object.assign(hdrs(url), { "Range": "bytes=0-1" }),
          redirect: 0,
        });
        const loc = headerOf(r && r.headers, "location");
        if (loc) {
          it.url = loc.indexOf("http") === 0 ? loc : ("https://cdn.jav.si" + (loc.charAt(0) === "/" ? loc : "/" + loc));
          it.via = "302";
        }
      } catch (e) { /* 跟不到就用 first，让播放器自己跳 */ }
    }

    const defQ = Number(data.defaultQuality) || list[0].q || 0;
    return { list: list, defaultQ: defQ, vid: vid, ticket: ticket };
  }

  /** 兼容旧调用：只取最高档地址 */
  async resolvePlay(url) {
    const info = await this.resolvePlayInfo(url);
    const hit = info.list.find((x) => x.q === info.defaultQ) || info.list[0];
    return hit.url;
  }

  async playerContent(flag, id) {
    const url = pageUrlOf(id);
    const info = await this.resolvePlayInfo(url);
    const cur = info.list.find((x) => x.q === info.defaultQ) || info.list[0];
    const isHls = info.list.some((x) => /\.m3u8(\?|$)/i.test(x.url)) || /mpegurl/i.test(cur.type || "");
    return {
      parse: isHls ? 1 : 0,
      url: cur.url,
      // 2026-12-13：cdn.jav.si 缺 Origin 直接 403（App 之前「播放失败(2000)」就是它）
      header: {
        "User-Agent": UA,
        "Referer": url,
        "Origin": BASE,
      },
      format: isHls ? "hls" : "mp4",
      quality: {
        current: cur.q,
        list: info.list.map((x) => ({ q: x.q, url: x.url })),
      },
    };
  }

  async action(op) {
    if (!op) return [];
    // 2026-12-16：动态筛选（原分类 tab 的 21 个分类 chips 并进来）
    if (op.indexOf("filters|") === 0) {
      let req = {};
      try { req = JSON.parse(op.substring(8)); } catch (e) { req = {}; }
      const tid = String(req.tid || "");
      const out = [];
      try {
        const h = await this.homeContent(true);
        const fl = (h && h.filters) || {};
        const st = fl[tid] || fl["*"] || [];
        for (const g of st) out.push(g);
      } catch (e) { }
      if (tid === "category") {
        const cats = await this.loadCategories();
        out.push({
          key: "sub", name: "分类", inline: true, order: 2,
          value: [{ n: "全部", v: "" }].concat(cats.map((c) => ({ n: c.name, v: "cat:" + c.slug }))),
        });
      }
      return out;
    }
    if (op.indexOf("gal|") === 0) return { list: [] };

    // 2026-12-13：CategoryActivity 会调 action("catpage|<cid>|") 拿 {count, roles}
    // 我们不做角色/女优二次筛选 → roles 空数组，面板里只有「全部」
    if (op.indexOf("catpage|") === 0) {
      const cid = String(op.split("|")[1] || "");
      let count = 0;
      try {
        const slug = safeDecode(cid.replace(/^cat:/, "").replace(/^p:/, ""));
        const tail = String(slug).split("/").pop() || "";
        // 分类索引里是按编码后的 slug 存的，比较时两边都解一次
        const hit = (this.allCatCache || []).find((c) => {
          const cs = safeDecode(c.slug);
          return cs === tail || cs === safeDecode(slug).replace(/^\/?(zh\/)?(category\/)?/, "");
        });
        if (hit) count = hit.count;
      } catch (e) { }
      return { count: count, roles: [] };
    }

    // 2026-12-13：全部分类磁贴页（/zh/categories，105 个，一次给全）
    if (op === "allcat|" || op === "allcat") {
      if (!this.allCatCache) {
        let tiles = [];
        try {
          const r = await this.net.req(BASE + LANG + "/categories", { headers: hdrs() });
          if (r && r.code === 200) tiles = parseCategoryTiles(r.content);
        } catch (e) { tiles = []; }
        if (tiles.length) this.allCatCache = tiles;
      }
      const tiles = this.allCatCache || [];
      return {
        list: tiles.map((c) => ({
          id: "p:/zh/category/" + c.slug,
          name: c.name,
          cover: c.cover,
          count: c.count,
        })),
      };
    }

    // 侧边栏：三条纯入口（全部…）在前，热门频道 / 热门女优两组在后
    if (op === "side|") {
      const groups = [{
        name: "全部入口",
        items: [
          { name: "全部分类", id: "allcat" },
          { name: "全部频道", id: "p:/zh/channels" },
          { name: "全部女优", id: "p:/zh/actresses" },
        ],
      }];
      try {
        const ch = await this.fetchIndexPage("channel", 1);
        const c24 = (ch || []).slice(0, 24);
        if (c24.length) {
          groups.push({
            name: "热门频道",
            facet: "channelsearch",
            items: c24.map((x) => ({ name: x.name, count: "", id: x.value })),
          });
        }
      } catch (e) { }
      try {
        const ac = await this.fetchIndexPage("actress", 1);
        const a24 = (ac || []).slice(0, 24);
        if (a24.length) {
          groups.push({
            name: "热门女优",
            facet: "actresssearch",
            items: a24.map((x) => ({ name: x.name, count: "", id: x.value })),
          });
        }
      } catch (e) { }
      return { groups: groups };
    }

    // 频道 / 女优：页内搜索面板（几百个条目，chips 横滑太累）
    if (op.indexOf("facet|channel|") === 0) return await this.facetIndex(op, "channel");
    if (op.indexOf("facet|actress|") === 0) return await this.facetIndex(op, "actress");

    return [];
  }

  async searchContent(key, quick, pg) {
    const p = Number(pg) || 1;
    const url = BASE + LANG + "/search?q=" + encodeURIComponent(key) + (p > 1 ? "&page=" + p : "");
    return this.reqPage(url, p);
  }
}
