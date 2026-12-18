// HentaiASMR（hentaiasmr.moe）—— BiliTV / catvod QuickJS 插件 v1
//
// 站点：WordPress + RetroTube 主题，日语 UI，内容是视频（不是纯音频）
//   list   /                      最新 15 条/页；/page/2/ … ；末页号形如 /page/2565
//          /?filter=latest|most-viewed|longest|random
//          /page/2/?filter=most-viewed   （排序 + 翻页可叠加）
//   card   <article data-post-id class="loop-video …">（广告 / secretpost / 分类 article 也带 <article>，只认 loop-video）
//          cover 在 img[data-src]（src 是 /placeholder.png）; span.views / span.duration
//   详情   /video-<slug>.html（也有非 video- 前缀的 slug）
//          h2.entry-title / meta[itemprop=thumbnailUrl|duration|uploadDate]
//          #video-views > span 是观看数；div.tags-list 里 a.label 是分类
//          playlist.push({ file: "https://cdn.hentaiasmr.moe/mfv/<postid>/<n>.mp4", title: "Track 1" }) ×9
//          相关推荐 = 详情页里另一批 article.loop-video（「関連ビデオ」）
//   分类   /categories（21/页，/categories/page/N，末页 77）
//   标签   /tags（单页 579KB，2000 个；a.nt-pill href=/tag/<slug> + span.nt-name / span.nt-count）
//          /tag/<slug>/ → 18 条/页 → /tag/<slug>/page/N/
//   演员   /voice-actors（18/页，/voice-actors/page/N，末页 241）→ /actor/<slug>
//   搜索   /?s=<词>（18条/页）→ /page/N/?s=<词>；末页号 /page/146?s=maid
//
// CDN：https://cdn.hentaiasmr.moe/mfv/<postid>/<n>.mp4
//      **必须带 Referer: https://hentaiasmr.moe/** + UA，否则 403；带 Referer → 206 video/mp4
//
// 约定：page 的 total 用「分页里最大页码 × PAGE_SIZE(15)」；没有末页号时才用 (p-1)*15 + 本页条数。
//       不要建 filters["*"] 通配（排序组只属于 latest）。

import { Spider, openWeb } from "catvod";

const BASE = "https://hentaiasmr.moe";
// 2026-12-18 v3：换成 Android Chrome 手机 UA（和 WebView 接近，cf_clearance 更可能被认可）
// 2026-12-18 v4：UA 必须和拿 cf_clearance 的 WebView 一致（cf_clearance 绑 UA）→ App 在 extend.ua 里传 WebView UA
let UA = "Mozilla/5.0 (Linux; Android 14; ELI-AN00) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const PLUGIN_VERSION = "2026-12-18.10";
const PAGE_SIZE = 15;
const REFERER = BASE + "/";

// Cloudflare 通过网页验证后 App 会把 WebView cookie 注入 extend.cookie；记在模块级，detail/player 也带上
let CF_COOKIE = "";

const CF_MSG = "被 Cloudflare 拦截了\n长按顶部站点名 → 网页 → 等站点通过验证 → 点「保存 cookie」→ 返回下拉刷新";
const CF_MSG_EXPIRED = "Cloudflare 仍拦截（cookie 可能过期）\n长按顶部站点名 → 网页里重新过验证 → 点「保存 cookie」→ 返回下拉刷新";

/** 是不是 Cloudflare 的挑战页（不是站点正常 HTML） */
function isCfChallenge(html) {
  const t = String(html || "");
  return /Just a moment/i.test(t) || /cf-challenge/i.test(t) || /cf_chl_|__cf_chl|challenge-platform/i.test(t);
}

function hdrs(ref) {
  const h = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "ja,en;q=0.8",
    "Referer": ref || REFERER,
  };
  if (CF_COOKIE) h["Cookie"] = CF_COOKIE;
  return h;
}

function decode(s) {
  return String(s == null ? "" : s)
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
}

function strip(s) {
  return decode(String(s == null ? "" : s).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** "944" / "1K" / "1.2M" → int；解析不了给 0 */
function numOf(s) {
  const m = String(s == null ? "" : s).replace(/,/g, "").match(/([\d.]+)\s*([KkMm])?/);
  if (!m) return 0;
  let n = parseFloat(m[1]);
  if (!isFinite(n)) return 0;
  const u = (m[2] || "").toLowerCase();
  if (u === "k") n *= 1000;
  else if (u === "m") n *= 1000000;
  return Math.round(n);
}

function absUrl(u) {
  const s = String(u || "").trim();
  if (!s) return "";
  if (s.indexOf("http") === 0) return s;
  return BASE + (s.charAt(0) === "/" ? s : "/" + s);
}

/** PT01H59M29S / P0DT3H19M28S → 01:59:29 / 03:19:28（2026-12-18：RJ 音声帖的 duration 带 D） */
function isoDur(s) {
  const m = String(s || "").match(/P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?/i);
  if (!m) return "";
  const h = (parseInt(m[1] || "0", 10) || 0) * 24 + (parseInt(m[2] || "0", 10) || 0);
  const mi = parseInt(m[3] || "0", 10) || 0;
  const se = parseInt(m[4] || "0", 10) || 0;
  const two = (x) => (x < 10 ? "0" + x : String(x));
  return h > 0 ? two(h) + ":" + two(mi) + ":" + two(se) : mi + ":" + two(se);
}

function attr(tag, name) {
  const m = String(tag || "").match(new RegExp('\\b' + name + '\\s*=\\s*"([^"]*)"', "i"));
  return m ? decode(m[1]) : "";
}

/**
 * 列表卡片：只认 <article class="… loop-video …">。
 * 返回 [{url,title,pic,dur,views}]
 */
function parseCards(html) {
  const out = [];
  const seen = {};
  const parts = String(html || "").split(/<article\b/i).slice(1);
  for (const raw of parts) {
    const end = raw.indexOf("</article>");
    const seg = end > 0 ? raw.slice(0, end) : raw.slice(0, 8000);
    const gt = seg.indexOf(">");
    const open = gt > 0 ? seg.slice(0, gt) : seg.slice(0, 500);
    if (!/\bloop-video\b/.test(open)) continue;
    // 主链接：seg 里第一个 <a href title>
    const am = seg.match(/<a\b[^>]*\bhref="([^"]+)"[^>]*\btitle="([^"]*)"/) ||
      seg.match(/<a\b[^>]*\btitle="([^"]*)"[^>]*\bhref="([^"]+)"/);
    let url = "";
    let title = "";
    if (am) {
      // 两种顺序：href 在 title 前 或 反之
      if (/^https?:\/\//.test(am[1]) || am[1].charAt(0) === "/") {
        url = absUrl(am[1]);
        title = decode(am[2]);
      } else {
        url = absUrl(am[2]);
        title = decode(am[1]);
      }
    }
    if (!url) continue;
    if (seen[url]) continue;
    if (!title) {
      const hm = seg.match(/<header[^>]*class="[^"]*entry-header[^"]*"[^>]*>([\s\S]{0,300}?)<\/header>/);
      if (hm) title = strip(hm[1]);
    }
    if (!title) continue;
    seen[url] = 1;

    const im = seg.match(/<img[^>]*\bdata-src="([^"]+)"/) || seg.match(/<img[^>]*\bsrc="([^"]+)"/);
    let pic = im ? decode(im[1]) : "";
    if (pic && /placeholder\.png$/i.test(pic)) pic = "";
    if (pic && pic.indexOf("http") !== 0) pic = absUrl(pic);

    const dm = seg.match(/<span[^>]*class="[^"]*\bduration\b[^"]*"[^>]*>([\s\S]{0,160}?)<\/span>/);
    const dur = dm ? strip(dm[1]) : "";
    const vm = seg.match(/<span[^>]*class="[^"]*\bviews\b[^"]*"[^>]*>([\s\S]{0,160}?)<\/span>/);
    const views = vm ? numOf(strip(vm[1])) : 0;

    out.push({ url, title, pic, dur, views });
  }
  return out;
}

function toCard(c) {
  return {
    vod_id: c.url,
    vod_name: c.title,
    vod_pic: c.pic,
    vod_remarks: c.dur || "",
    views: c.views || 0,
  };
}

/** 从 html 里找最大页码（分页链接 /page/N 或 /page/N/） */
function maxPageOf(html) {
  let max = 0;
  const re = /\/page\/(\d+)/g;
  let m;
  while ((m = re.exec(String(html || ""))) !== null) {
    const n = parseInt(m[1], 10) || 0;
    if (n > max) max = n;
  }
  return max;
}

// 2026-12-18 v7：站点 filter 下拉 7 项（顺序照站点）/ 标签/分类/搜索 只给 5 项（没有全局页 weekly/playlists）
const SORT7 = [
  { n: "最新", v: "latest" },
  { n: "本周热门", v: "weekly" },
  { n: "播放列表", v: "playlists" },
  { n: "热门", v: "popular" },
  { n: "最多观看", v: "most-viewed" },
  { n: "最长", v: "longest" },
  { n: "随机", v: "random" },
];
const SORT5 = [
  { n: "最新", v: "latest" },
  { n: "热门", v: "popular" },
  { n: "最多观看", v: "most-viewed" },
  { n: "最长", v: "longest" },
  { n: "随机", v: "random" },
];
const SORT5_LEGAL = ["latest", "popular", "most-viewed", "longest", "random"];
function order5(v) {
  const s = v == null ? "" : String(v);
  return SORT5_LEGAL.indexOf(s) >= 0 ? s : "latest";
}
function sortGroup7() {
  return { key: "order", role: "sort", name: "排序", value: SORT7.map((x) => ({ n: x.n, v: x.v })) };
}
function sortGroup5() {
  return { key: "order", role: "sort", name: "排序", value: SORT5.map((x) => ({ n: x.n, v: x.v })) };
}

class HentaiAsmr extends Spider {
  /** App 的 injectCookie：WebView 存的 cookie 只在 categoryContent 时放进 extend.cookie */
  ensureCookie(extend) {
    if (extend && typeof extend === "object") this._extend = extend;
    const ck = extend && extend.cookie ? String(extend.cookie) : "";
    if (ck) CF_COOKIE = ck;
    // v4：App 存 cookie 时一起存 WebView 的 UA → extend.ua；用它发请求，cf_clearance 才认
    if (extend && extend.ua) UA = String(extend.ua);
    console.log("[hentaiasmr] cookie len=" + CF_COOKIE.length +
      " hasCF=" + (CF_COOKIE.indexOf("cf_clearance") >= 0 ? "true" : "false") +
      " ua=" + (extend && extend.ua ? "webview" : "default"));
  }

  /** 被拦时的提示卡（一页一张，pagecount=1） */
  cfPage() {
    return this.page([{
      vod_id: "__cf",
      vod_name: CF_COOKIE ? CF_MSG_EXPIRED : CF_MSG,
      vod_pic: "",
      vod_remarks: "提示",
    }], 1, 1, 1);
  }

  async getHtml(url) {
    this._blocked = false;
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      const code = r ? r.code : 0;
      const body = r && r.content ? String(r.content) : "";
      if (code === 403 || isCfChallenge(body)) {
        this._blocked = true;
        console.log("[hentaiasmr] CF blocked code=" + code + " len=" + body.length +
          " cookieLen=" + CF_COOKIE.length);
        return "";
      }
      if (code === 200) return body;
    } catch (e) { }
    return "";
  }

  async homeContent() {
    const classes = [
      { type_id: "latest", type_name: "最新", type_flag: "0" },
      { type_id: "cats", type_name: "分类", type_flag: "0" },
      { type_id: "tags", type_name: "标签", type_flag: "0" },
      { type_id: "va", type_name: "VA", type_flag: "0" },
      { type_id: "search", type_name: "搜索", type_flag: "1" },
      { type_id: "web", type_name: "网页", type_flag: "1" },
    ];
    // 2026-12-18 v9：标签总览 (/tags) 顶上有个 Search 2,000 tags… 本地搜索框 → 用 App 的「分面搜索」面板
    //   type:"facet"（App 读的是 type，不是 kind）；点它 → FacetSearchPanel 输入关键词 → action("facetopt|tagkw|kw|page")
    //   key 不能叫 tags（FilterUi.isFacetGroup 会把 key=tags 也当 facet）——用 tagkw，别和标签 tab 的 tid 混
    // 2026-12-18 v10：分面组必须带 value（哪怕只是兜底）。App 的 FilterUi.dropdownGroups()
    //   只保留「有 options」或 kind=="action" 的组 → 光有 type:"facet" 会被 drop（chip 出现又秒没的根因）
    //   12 个兜底 = 站点 /tags 的 Popular 前 12 个（名字/slug 都照站点）
    const tagSearch = {
      key: "tagkw", name: "标签", type: "facet",
      value: [
        { n: "不限", v: "" },
        { n: "asmr", v: "asmr" },
        { n: "中出し", v: "%e4%b8%ad%e5%87%ba%e3%81%97" },
        { n: "男性向け", v: "%e7%94%b7%e6%80%a7%e5%90%91%e3%81%91" },
        { n: "binaural 【バイノーラル/ダミヘ】", v: "binaural-%e3%80%90%e3%83%90%e3%82%a4%e3%83%8e%e3%83%bc%e3%83%a9%e3%83%ab-%e3%83%80%e3%83%9f%e3%83%98%e3%80%91" },
        { n: "internal cumshot 【中出し】", v: "internal-cumshot-%e3%80%90%e4%b8%ad%e5%87%ba%e3%81%97%e3%80%91" },
        { n: "バイノーラル/ダミヘ", v: "%e3%83%90%e3%82%a4%e3%83%8e%e3%83%bc%e3%83%a9%e3%83%ab-%e3%83%80%e3%83%9f%e3%83%98" },
        { n: "ear licking 【耳舐め】", v: "ear-licking-%e3%80%90%e8%80%b3%e8%88%90%e3%82%81%e3%80%91" },
        { n: "ラブラブ/あまあま", v: "%e3%83%a9%e3%83%96%e3%83%a9%e3%83%96-%e3%81%82%e3%81%be%e3%81%82%e3%81%be" },
        { n: "lovey-dovey/sweet love 【ラブラブ/あまあま】", v: "lovey-dovey-sweet-love-%e3%80%90%e3%83%a9%e3%83%96%e3%83%a9%e3%83%96-%e3%81%82%e3%81%be%e3%81%82%e3%81%be%e3%80%91" },
        { n: "blowjob/fellatio 【フェラチオ】", v: "blowjob-fellatio-%e3%80%90%e3%83%95%e3%82%a7%e3%83%a9%e3%83%81%e3%82%aa%e3%80%91" },
        { n: "耳舐め", v: "%e8%80%b3%e8%88%90%e3%82%81" },
        { n: "フェラチオ", v: "%e3%83%95%e3%82%a7%e3%83%a9%e3%83%81%e3%82%aa" },
      ],
    };
    // 2026-12-18 v7：latest 7 项；search 5 项；cats/va/web 显式空（不设 "*" 通配）
    // t:/c: 的动态排序由 action("filters|<json>") 下发（见 action）
    const filters = { latest: [sortGroup7()], cats: [], tags: [tagSearch], va: [], search: [sortGroup5()], web: [] };
    return { class: classes, filters: filters, pluginVersion: PLUGIN_VERSION };
  }

  /** 通用列表：按 URL 取 HTML，按最大页码 × PAGE_SIZE 算 total */
  async listFrom(url, p, opt) {
    const html = await this.getHtml(url);
    const o = opt || {};
    if (!html) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
    const cards = parseCards(html);
    if (!cards.length) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
    const max = maxPageOf(html);
    const total = max > 0 ? max * PAGE_SIZE : (p - 1) * PAGE_SIZE + cards.length;
    const list = o.folder ? cards : cards.map(toCard);
    return this.page(list, p, PAGE_SIZE, total);
  }

  async tagList(p, ext) {
    if (!this.tagCache || !this.tagCache.length) {
      const html = await this.getHtml(BASE + "/tags");
      const out = [];
      const seen = {};
      if (html) {
        const re = /<a\b[^>]*class="[^"]*\bnt-pill\b[^"]*"[^>]*>[\s\S]{0,400}?<\/a>/g;
        let m;
        while ((m = re.exec(html)) !== null) {
          const whole = m[0];
          const gt = whole.indexOf(">");
          const open = gt > 0 ? whole.slice(0, gt) : whole;
          const href = attr(open, "href");
          if (!href) continue;
          const slug = href.replace(/^https?:\/\/[^/]+\/tag\//i, "").replace(/\/+$/, "").split(/[?#]/)[0];
          if (!slug || seen[slug]) continue;
          seen[slug] = 1;
          let name = attr(open, "data-name");
          const nm = whole.match(/<span[^>]*class="[^"]*nt-name[^"]*"[^>]*>([\s\S]{0,120}?)<\/span>/);
          if (nm) name = strip(nm[1]) || name;
          if (!name) continue;
          const cm = whole.match(/<span[^>]*class="[^"]*nt-count[^"]*"[^>]*>([\s\S]{0,40}?)<\/span>/);
          const count = cm ? strip(cm[1]) : "";
          out.push({
            vod_id: "t:" + slug,
            vod_name: name,
            vod_pic: "",
            vod_remarks: count ? count + " 帖" : "标签",
            vod_tag: "folder",
          });
        }
      }
      this.tagCache = out;
    }
    let all = this.tagCache || [];
    // v9：标签搜索选中（extend.tagkw = slug）→ 只留这一个标签
    const selTag = ext && ext.tagkw ? String(ext.tagkw) : "";
    if (selTag) all = all.filter((x) => x.vod_id === "t:" + selTag);
    const PS = 100;
    const from = (p - 1) * PS;
    return this.page(all.slice(from, from + PS), p, PS, all.length);
  }

  /**
   * v9：标签搜索（App FacetSearchPanel → action("facetopt|tagkw|<kw>|<page>")）
   * 在 /tags 抓到的 this.tagCache（2000 条）里按名称/slug 子串过滤，30/页。
   * 返回 App 要的 FilterOption 数组：{ value:[{n,v}], page, next }（next=下一页页码，0=没有）
   */
  async tagFacet(kw, pg) {
    if (!this.tagCache || !this.tagCache.length) {
      try { await this.tagList(1); } catch (e) { }
    }
    const all = this.tagCache || [];
    const q = String(kw == null ? "" : kw).trim().toLowerCase();
    const hits = q
      ? all.filter((x) => String(x.vod_name || "").toLowerCase().indexOf(q) >= 0 ||
        String(x.vod_id || "").substring(2).toLowerCase().indexOf(q) >= 0)
      : all;
    const PS = 30;
    const page = Math.max(1, Number(pg) || 1);
    const from = (page - 1) * PS;
    const value = hits.slice(from, from + PS).map((x) => ({
      n: x.vod_name + (x.vod_remarks ? " · " + x.vod_remarks : ""),
      v: String(x.vod_id || "").replace(/^t:/, ""),
    }));
    if (page === 1) value.unshift({ n: "不限", v: "" });
    return { value: value, page: page, next: from + PS < hits.length ? page + 1 : 0 };
  }

  /** /categories：分类总览（工作室/社团），21/页，path 无尾斜杠翻页 /categories/page/N */
  async catsList(p) {
    const url = BASE + "/categories" + (p > 1 ? "/page/" + p : "");
    const html = await this.getHtml(url);
    if (!html) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
    const out = [];
    const seen = {};
    const parts = html.split(/<article\b/i).slice(1);
    for (const raw of parts) {
      const end = raw.indexOf("</article>");
      const seg = end > 0 ? raw.slice(0, end) : raw.slice(0, 6000);
      const href = (seg.match(/<a\b[^>]*\bhref="([^"]*\/category\/[^"]+)"/) || [])[1];
      if (!href) continue;
      const slug = href.replace(/^https?:\/\/[^/]+/, "").replace(/^\/category\//, "").replace(/\/+$/, "").split(/[?#]/)[0];
      if (!slug || seen[slug]) continue;
      seen[slug] = 1;
      const nm = seg.match(/<span[^>]*class="[^"]*cat-title[^"]*"[^>]*>([\s\S]{0,160}?)<\/span>/);
      let name = nm ? strip(nm[1]) : "";
      if (!name) name = attr((seg.match(/<a\b[^>]*>/) || [""])[0], "title");
      if (!name) name = slug;
      const im = seg.match(/<img[^>]*\bdata-src="([^"]+)"/) || seg.match(/<img[^>]*\bsrc="([^"]+)"/);
      let pic = im ? decode(im[1]) : "";
      if (pic && /placeholder\.png$/i.test(pic)) pic = "";
      if (pic && pic.indexOf("http") !== 0) pic = absUrl(pic);
      out.push({ vod_id: "c:" + slug, vod_name: name, vod_pic: pic, vod_tag: "folder" });
    }
    const max = maxPageOf(html);
    const total = max > 0 ? max * PAGE_SIZE : (p - 1) * PAGE_SIZE + out.length;
    return this.page(out, p, PAGE_SIZE, total);
  }

  /** /voice-actors：VA 总览（18/页）→ a:<slug> */
  async vaList(p) {
    const url = BASE + "/voice-actors" + (p > 1 ? "/page/" + p : "");
    const html = await this.getHtml(url);
    if (!html) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
    const out = [];
    const seen = {};
    const parts = html.split(/<article\b/i).slice(1);
    for (const raw of parts) {
      const end = raw.indexOf("</article>");
      const seg = end > 0 ? raw.slice(0, end) : raw.slice(0, 6000);
      const href = (seg.match(/<a\b[^>]*\bhref="([^"]*\/actor\/[^"]+)"/) || [])[1];
      if (!href) continue;
      const slug = href.replace(/^https?:\/\/[^/]+/, "").replace(/^\/actor\//, "").replace(/\/+$/, "").split(/[?#]/)[0];
      if (!slug || seen[slug]) continue;
      seen[slug] = 1;
      const nm = seg.match(/<span[^>]*class="[^"]*actor-title[^"]*"[^>]*>([\s\S]{0,160}?)<\/span>/);
      let name = nm ? strip(nm[1]) : "";
      if (!name) name = attr((seg.match(/<a\b[^>]*>/) || [""])[0], "title") || slug;
      const im = seg.match(/<img[^>]*\bdata-src="([^"]+)"/) || seg.match(/<img[^>]*\bsrc="([^"]+)"/);
      let pic = im ? decode(im[1]) : "";
      if (pic && /placeholder\.png$/i.test(pic)) pic = "";
      if (pic && pic.indexOf("http") !== 0) pic = absUrl(pic);
      out.push({ vod_id: "a:" + slug, vod_name: name, vod_pic: pic, vod_tag: "folder" });
    }
    const max = maxPageOf(html);
    const total = max > 0 ? max * PAGE_SIZE : (p - 1) * PAGE_SIZE + out.length;
    return this.page(out, p, PAGE_SIZE, total);
  }

  async latestList(p, order) {
    const o = String(order || "latest");
    // v7：weekly 走「今週人気の」页，翻页是 ?pg=N（不是 /page/N）；末页号看 pg=(\d+) 的最大值
    if (o === "weekly") {
      const url = BASE + "/今週人気の" + (p > 1 ? "?pg=" + p : "");
      const html = await this.getHtml(url);
      if (!html) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
      const cards = parseCards(html);
      if (!cards.length) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
      let max = 0;
      const pre = /[?&]pg=(\d+)/g;
      let mm;
      while ((mm = pre.exec(html)) !== null) {
        const n = parseInt(mm[1], 10) || 0;
        if (n > max) max = n;
      }
      // 没有末页号时不要把 pagecount 锁死 1：p*PAGE_SIZE + cards.length 让 App 继续翻到空页为止
      const total = max > 0 ? max * PAGE_SIZE : (p * PAGE_SIZE + cards.length);
      return this.page(cards.map(toCard), p, PAGE_SIZE, total);
    }
    // v7：playlists 走 /most-playlists → v8：该页不是 article.loop-video，而是 cbxwpbookmark 的 <li> 列表
    if (o === "playlists") return await this.playlistsList(p);
    const f = o !== "latest" ? "?filter=" + encodeURIComponent(o) : "";
    const url = (p > 1 ? BASE + "/page/" + p + "/" : BASE + "/") + f;
    return this.listFrom(url, p);
  }

  /**
   * v8：/most-playlists 的真实结构（CUA view-source 实测）是
   *   <ul class="cbxwpbookmark-list-generic cbxwpbookmark-mostlist">
   *     <li class="cbxwpbookmark-mostlist-item"><a title="..." href="..."><img src="...">标题<i>(154)</i></a></li>
   * 不是 article.loop-video → parseCards 抓不到（会得 0 条）。整页 38 条、没有翻页链接 → 本地按 15/页 切片。
   */
  async playlistsList(p) {
    const html = await this.getHtml(BASE + "/most-playlists");
    const out = [];
    if (html) {
      const re = /<li\b[^>]*class="[^"]*cbxwpbookmark-mostlist-item[^"]*"[^>]*>([\s\S]*?)<\/li>/g;
      let m;
      const seen = {};
      while ((m = re.exec(html)) !== null) {
        const seg = m[1];
        const am = seg.match(/<a\b[^>]*\btitle="([^"]*)"[^>]*\bhref="([^"]+)"/) ||
          seg.match(/<a\b[^>]*\bhref="([^"]+)"[^>]*\btitle="([^"]*)"/);
        if (!am) continue;
        let url = "";
        let title = "";
        if (/^https?:\/\//.test(am[2]) || am[2].charAt(0) === "/") {
          title = decode(am[1]); url = absUrl(am[2]);
        } else {
          url = absUrl(am[1]); title = decode(am[2]);
        }
        if (!url || !title || seen[url]) continue;
        seen[url] = 1;
        const im = seg.match(/<img\b[^>]*\bsrc="([^"]+)"/);
        const pic = im ? decode(im[1]) : "";
        const bc = seg.match(/<i>\s*\((\d+)\)\s*<\/i>/);
        out.push({ url, title, pic, dur: bc ? "♥ " + bc[1] : "", views: 0 });
      }
      console.log("[hentaiasmr] playlists items=" + out.length + " htmlLen=" + html.length);
    }
    const from = (p - 1) * PAGE_SIZE;
    return this.page(out.slice(from, from + PAGE_SIZE).map(toCard), p, PAGE_SIZE, out.length);
  }

  async searchList(kw, p, order) {
    const o = order5(order);
    let url = (p > 1 ? BASE + "/page/" + p + "/" : BASE + "/") + "?s=" + encodeURIComponent(String(kw || ""));
    if (o !== "latest") url += "&filter=" + encodeURIComponent(o);
    return this.listFrom(url, p);
  }

  async categoryContent(tid, pg, filter, extend) {
    this.ensureCookie(extend);
    this._blocked = false;
    const out = await this._categoryInner(tid, pg, filter, extend);
    if (this._blocked) return this.cfPage();
    return out;
  }

  async _categoryInner(tid, pg, filter, extend) {
    const p = Number(pg) || 1;
    const t = String(tid == null ? "latest" : tid);
    const ext = extend || {};

    if (t === "web") {
      try { openWeb({ url: BASE + "/" }); } catch (e) { }
      return this.page([], 1, PAGE_SIZE, 0);
    }
    if (t === "search") {
      try { openWeb({ url: BASE + "/?s=" }); } catch (e) { }
      return this.page([], 1, PAGE_SIZE, 0);
    }
    if (t === "latest") return await this.latestList(p, ext.order || "latest");
    if (t === "cats") return await this.catsList(p);
    if (t === "tags") return await this.tagList(p, ext);
    if (t === "va") return await this.vaList(p);
    if (t.indexOf("search:") === 0) return await this.searchList(t.substring(7), p, ext.order);
    if (t.indexOf("c:") === 0) {
      const slug = t.substring(2);
      let url = BASE + "/category/" + slug + "/" + (p > 1 ? "page/" + p : "");
      const oc = order5(ext.order);
      if (oc !== "latest") url += "?filter=" + encodeURIComponent(oc);
      return await this.listFrom(url, p);
    }
    if (t.indexOf("t:") === 0) {
      const slug = t.substring(2);
      let url = BASE + "/tag/" + slug + "/" + (p > 1 ? "page/" + p + "/" : "");
      const ot = order5(ext.order);
      if (ot !== "latest") url += "?filter=" + encodeURIComponent(ot);
      return await this.listFrom(url, p);
    }
    if (t.indexOf("a:") === 0) {
      const slug = t.substring(2);
      return await this.listFrom(BASE + "/actor/" + slug + (p > 1 ? "/page/" + p + "/" : ""), p);
    }
    console.log("[hentaiasmr] unknown tid=" + t);
    return this.page([], p, PAGE_SIZE, 0);
  }

  async searchContent(key, quick, pg) {
    void quick;
    const p = Number(pg) || 1;
    this._blocked = false;
    const out = await this.searchList(key, p);
    if (this._blocked) return this.cfPage();
    return out;
  }

  async detailContent(ids) {
    const list = [];
    for (const raw of ids) {
      const id = String(raw);
      const pageUrl = id.indexOf("http") === 0 ? id : BASE + id;
      const html = await this.getHtml(pageUrl);
      if (this._blocked) {
        // 详情页被 Cloudflare 拦：返回带提示的 item，不崩
        list.push({
          vod_id: pageUrl,
          vod_name: CF_COOKIE ? CF_MSG_EXPIRED : CF_MSG,
          vod_pic: "",
          vod_content: "",
          vod_remarks: "提示",
          gallery: false,
        });
        continue;
      }

      let title = "";
      let pic = "";
      let dur = "";
      let date = "";
      let views = 0;
      let cats = [];
      const playParts = [];
      let recs = [];

      if (html) {
        const tm = html.match(/<h2[^>]*class="[^"]*entry-title[^"]*"[^>]*>([\s\S]{0,300}?)<\/h2>/);
        if (tm) title = strip(tm[1]);
        if (!title) {
          const h1 = html.match(/<h1[^>]*>([\s\S]{0,200}?)<\/h1>/);
          if (h1) title = strip(h1[1]);
        }
        if (!title) {
          const tt = html.match(/<title>([^<]*)/);
          if (tt) title = strip(tt[1]).replace(/\s*[-–—|]\s*Hentai ASMR.*$/i, "").trim();
        }
        const pi = html.match(/<meta[^>]*itemprop="thumbnailUrl"[^>]*content="([^"]*)"/) ||
          html.match(/<meta[^>]*content="([^"]*)"[^>]*itemprop="thumbnailUrl"/);
        if (pi) pic = decode(pi[1]);
        const di = html.match(/<meta[^>]*itemprop="duration"[^>]*content="([^"]*)"/) ||
          html.match(/<meta[^>]*content="([^"]*)"[^>]*itemprop="duration"/);
        if (di) dur = isoDur(di[1]);
        const ui = html.match(/<meta[^>]*itemprop="uploadDate"[^>]*content="([^"]*)"/) ||
          html.match(/<meta[^>]*content="([^"]*)"[^>]*itemprop="uploadDate"/);
        if (ui) date = String(ui[1]).slice(0, 10);
        const vw = html.match(/<div[^>]*id="video-views"[^>]*>([\s\S]{0,200}?)<\/div>/);
        if (vw) views = numOf(strip(vw[1]));

        // 分类：div.tags-list 里的 a.label（href=/category/<slug>）
        const tl = html.match(/<div[^>]*class="[^"]*tags-list[^"]*"[^>]*>([\s\S]{0,2500}?)<\/div>/);
        if (tl) {
          const cre = /<a\b[^>]*href="([^"]*\/category\/[^"]+)"[^>]*>([\s\S]{0,120}?)<\/a>/g;
          let cm;
          const seenC = {};
          while ((cm = cre.exec(tl[1])) !== null) {
            const slug = cm[1].replace(/^https?:\/\/[^/]+/, "").replace(/^\/category\//, "").replace(/\/+$/, "").split(/[?#]/)[0];
            const nm = strip(cm[2]);
            if (!slug || !nm || seenC[slug]) continue;
            seenC[slug] = 1;
            cats.push({ slug, name: nm });
          }
        }

        // playlist：一段一个 { file: "...", image: "...", title: "Track N" }
        const pre = /playlist\.push\(\{([\s\S]{0,1200}?)\}\)/g;
        let pm;
        while ((pm = pre.exec(html)) !== null) {
          const body = pm[1];
          const fm = body.match(/file\s*:\s*"([^"]+)"/);
          if (!fm) continue;
          const ttm = body.match(/title\s*:\s*"([^"]*)"/);
          playParts.push({ url: decode(fm[1]), title: decode(ttm ? ttm[1] : "") || ("Track " + (playParts.length + 1)) });
        }

        // 2026-12-18：RJ 音声帖是【单文件】jwplayer.setup({ file: "…mp3" })，不是 playlist.push 列表
        //   例：https://cdn.hentaiasmr.moe/mf/167361/merge/RJ01786223.mp3（meta contentURL 同值）
        if (!playParts.length) {
          let single = "";
          const jm = html.match(/jwplayer\(\s*["']player["']\s*\)\.setup\(\s*\{[\s\S]{0,800}?file\s*:\s*["']([^"']+)["']/);
          if (jm) single = jm[1];
          if (!single) {
            const cm2 = html.match(/<meta[^>]*itemprop="contentURL"[^>]*content="([^"]+)"/) ||
              html.match(/<meta[^>]*content="([^"]+)"[^>]*itemprop="contentURL"/);
            if (cm2) single = cm2[1];
          }
          if (single) playParts.push({ url: decode(single), title: "正片" });
        }

        recs = parseCards(html);
      }

      const lines = [];
      if (cats.length) {
        lines.push("#分类|" + cats.map((c) => '[a=cr:{"id":"c:' + c.slug + '"}/]' + c.name + "[/a]").join(" · "));
      }
      if (dur) lines.push("时长：" + dur);
      if (date) lines.push("上传：" + date);
      if (html) lines.push("观看：" + views);

      const item = {
        vod_id: pageUrl,
        vod_name: title || "HentaiASMR",
        vod_pic: pic,
        vod_content: lines.join("\n"),
        vod_remarks: dur || "",
        vod_views: views,
        added: date,
        vod_play_from: "HentaiASMR",
        vod_play_url: playParts.map((x) => x.title + "$" + x.url).join("#"),
        gallery: false,
        bgPlay: true,   // 2026-12-18 v6：声明式后台播放（只给详情主 item）
      };
      list.push(item);

      for (const c of recs) {
        if (!c.url || c.url === pageUrl) continue;
        list.push({
          vod_id: c.url,
          vod_name: c.title,
          vod_pic: c.pic,
          vod_remarks: c.dur || "",
          views: c.views || 0,
        });
      }
    }
    return { list: list };
  }

  /** id 就是 mp4 URL；CDN 必须带 Referer，不然 403 */
  async playerContent(flag, id) {
    void flag;
    return {
      parse: 0,
      url: String(id || ""),
      header: { "User-Agent": UA, "Referer": REFERER },
    };
  }

  async action(op) {
    const s = String(op == null ? "" : op);
    // 2026-12-18 v9：标签搜索（分面面板）→ action("facetopt|tagkw|<kw>|<page>")
    if (s.indexOf("facetopt|") === 0) {
      const seg = s.substring(9).split("|");
      if ((seg[0] || "") === "tagkw") return await this.tagFacet(seg[1] || "", seg[2]);
      return { value: [], page: 1, next: 0 };
    }
    if (s === "side|") {
      // 侧栏：分类总览入口 + 排序？没有动态数据就不给（App 会隐藏 ☰）
      return { groups: [] };
    }
    if (s.indexOf("relv|") === 0) {
      // 相关推荐已在 detailContent 一次给全
      return { list: [], hasMore: false };
    }
    // 2026-12-18 v7：动态筛选（App: SpiderManager.dynamicFilters(tid) → action("filters|" + JSON)）
    // 只有标签页 t:* / 分类页 c:* 给 5 项排序（不含全局页 weekly/playlists）；其它动态 tid 给空
    if (s.indexOf("filters|") === 0) {
      let tid = "";
      try {
        const arg = JSON.parse(s.substring(8));
        tid = arg && arg.tid ? String(arg.tid) : "";
      } catch (e) { tid = ""; }
      if (tid.indexOf("t:") === 0 || tid.indexOf("c:") === 0) return { groups: [sortGroup5()] };
      return { groups: [] };
    }
    return { msg: "未知操作" };
  }
}

export default HentaiAsmr;
