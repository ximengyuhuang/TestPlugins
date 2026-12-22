// 3d-hentai.org —— BiliTV / FongMi TVBox QuickJS 插件
//
// 站点事实（2026-12-22 侦查，见 D:\AI\temp\3dscout\report.md）：
//   列表   SSR，WP 主题；<article class="video-block" data-post-id="...">，
//          每页约 25~26 条；首页 /page/N/，排序 /?filter=most-viewed|longest，
//          第 N 页 /page/N/?filter=...；taxonomy 页 /tag|actor|franchise|artist/<slug>/page/N/
//   搜索   /?s=<kw>（pg>1 为 /page/N/?s=<kw>）；空搜索会回退最新列表，必须本地判空；
//          关键词搜不到时 h1 是 "0 ... found"，也会回退 24 条最新，需要识别计数 0。
//   详情   h1.video-title / og:image / .video-meta（views、时长、time[datetime]）/
//          #rating .percentage / .video-info .video-description / .tax-row chips
//   播放   JSON-LD VideoObject.contentUrl（mp4，直链，不带 Referer 也可播）；
//          fallback: .dh3-facade[data-src] / npl.php iframe → <source src>。
//   相关   section.related-videos 内 12 张 article.video-block。
//   目录   WP REST /wp-json/wp/v2/{tags,actors,franchise,categories}?per_page=100&page=N
//          → 文件夹（vod_tag:"folder"），点进去走 tag:/actor:/franchise:/artist: 路由。
//
// 字段：列表卡 vod_id/vod_name/vod_pic/vod_remarks(时长)/views/rate；
//       详情主项 vod_id/vod_name/vod_pic/vod_content/vod_remarks(时长)/vod_play_from/
//       vod_play_url/gallery + added/views/rate/vod_views/vod_rate。
// 路由：latest / web / tagdir / actordir / frandir / artistdir / tag: / actor: / franchise: / artist:

import { Spider, openWeb } from "catvod";

const BASE = "https://3d-hentai.org";
const PLUGIN_VERSION = "2026-12-22.1";
// 移动 Chrome UA（站点给移动端同样的 SSR 页面）
const UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const PAGE_SIZE = 26;
const CACHE_TTL = 120000;
const REQ_BUDGET = 12000;   // 单次 getResp 的总预算（含重试），避开 App 15s 看门狗
const PER_ATTEMPT = 7000;   // 单次请求超时

const DIRS = {
  tagdir: { tax: "tags", prefix: "tag:", name: "标签" },
  actordir: { tax: "actors", prefix: "actor:", name: "角色" },
  frandir: { tax: "franchise", prefix: "franchise:", name: "系列" },
  artistdir: { tax: "categories", prefix: "artist:", name: "画师" },
};

function hdrs() {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/json,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": BASE + "/",
  };
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

const NAMED = {
  amp: "&", quot: "\"", apos: "'", lt: "<", gt: ">", nbsp: " ",
  ndash: "\u2013", mdash: "\u2014", hellip: "\u2026",
  lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d",
  laquo: "\u00ab", raquo: "\u00bb", copy: "\u00a9", reg: "\u00ae", trade: "\u2122",
  times: "\u00d7", divide: "\u00f7", middot: "\u00b7", bull: "\u2022",
  prime: "\u2032", Prime: "\u2033", deg: "\u00b0", hearts: "\u2665",
  eacute: "\u00e9", egrave: "\u00e8", agrave: "\u00e0", ccedil: "\u00e7",
  uuml: "\u00fc", ouml: "\u00f6", auml: "\u00e4", szlig: "\u00df", ntilde: "\u00f1",
};

/** HTML entity 解码：十进制、十六进制、常见命名实体（单次扫描，避免二次解码） */
function decode(s) {
  return String(s == null ? "" : s).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, function (m, g) {
    if (g.charAt(0) === "#") {
      const hex = g.charAt(1) === "x" || g.charAt(1) === "X";
      const n = hex ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
      if (!isFinite(n) || n <= 0 || n > 0x10ffff) return m;
      try {
        if (typeof String.fromCodePoint === "function") return String.fromCodePoint(n);
        return String.fromCharCode(n);
      } catch (e) { return m; }
    }
    let v = NAMED[g];
    if (v === undefined) v = NAMED[g.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** 去标签 + entity 解码 + 空白折叠（只用于标题/名称/纯文本字段，不用于带 [a=cr:...] 的 JSON） */
function stripTags(s) {
  return decode(String(s == null ? "" : s)
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** 读取 HTML 标签里的属性值（双引号/单引号/无引号） */
function attr(tag, name) {
  if (!tag) return "";
  const re = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>\"']+))", "i");
  const m = String(tag).match(re);
  if (!m) return "";
  return m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : (m[3] || ""));
}

function absUrl(u) {
  let s = decode(String(u == null ? "" : u)).trim();
  if (!s) return "";
  if (s.indexOf("//") === 0) return "https:" + s;
  if (/^https?:\/\//i.test(s)) return s;
  if (s.charAt(0) === "/") return BASE + s;
  return BASE + "/" + s;
}

/** 是否直链媒体：只看 URL 的 path，避免 npl.php/?poster=..&video=xxx.mp4 被误判为 mp4 */
function isDirectMedia(u) {
  const s = String(u == null ? "" : u).trim();
  if (!/^https?:\/\//i.test(s)) return false;
  const pathPart = s.split("#")[0].split("?")[0];
  return /\.(?:mp4|m3u8|webm|mov)$/i.test(pathPart);
}

function toInt(s) {
  const n = parseInt(String(s == null ? "" : s).replace(/[^\d]/g, ""), 10);
  return isFinite(n) ? n : 0;
}

/** 读取 meta 的 content（property / name 属性均可，顺序不限） */
function metaContent(html, key) {
  const src = String(html == null ? "" : html);
  const re = /<meta\b[^>]*>/gi;
  const want = String(key || "").toLowerCase();
  let m;
  while ((m = re.exec(src)) !== null) {
    const tag = m[0];
    const k = (attr(tag, "property") || attr(tag, "name") || "").toLowerCase();
    if (k === want) return decode(attr(tag, "content"));
  }
  return "";
}

/** slug 安全处理：只允许字母/数字/._~-/非 ASCII，拒绝路径分隔符等；解码后由调用方 encodeURIComponent */
function cleanSlug(raw) {
  let s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  try { s = decodeURIComponent(s); } catch (e) { return ""; }
  if (!s || s.length > 200) return "";
  if (s.indexOf("..") >= 0) return "";
  if (!/^[A-Za-z0-9._~\u0080-\uffff-]+$/.test(s)) return "";
  if (s.charAt(0) === ".") return "";
  return s;
}

function cleanSort(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (s === "most-viewed" || s === "longest") return s;
  return "";
}

// -----------------------------------------------------------------------------
// 列表 / 分页
// -----------------------------------------------------------------------------

/**
 * 列表卡片。只认 <article ... data-post-id="...">，不会误吃广告或目录卡。
 * 返回 [{vod_id, vod_name, vod_pic, vod_remarks(时长), views, rate}]
 */
function parseCards(html) {
  const src = String(html == null ? "" : html);
  const re = /<article\b[^>]*\bdata-post-id\s*=\s*["']?\d+["']?[^>]*>[\s\S]*?<\/article>/gi;
  const out = [];
  const seen = {};
  let m;
  while ((m = re.exec(src)) !== null) {
    const seg = m[0];

    // 链接 + 标题：a.infos[href] / .infos .title
    const infoA = seg.match(/<a\b[^>]*class\s*=\s*["'][^"']*\binfos\b[^"']*["'][^>]*>/i);
    let url = "";
    let title = "";
    if (infoA) {
      url = absUrl(attr(infoA[0], "href"));
      const blockM = seg.match(/<a\b[^>]*class\s*=\s*["'][^"']*\binfos\b[^"']*["'][^>]*>[\s\S]*?<\/a>/i);
      if (blockM) {
        const tb = blockM[0].match(/<span\b[^>]*class\s*=\s*["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
        if (tb) title = stripTags(tb[1]);
        if (!title) title = stripTags(blockM[0].replace(/^<a\b[^>]*>/i, "").replace(/<\/a>\s*$/i, ""));
      }
    }
    if (!url) {
      // 兜底：a.thumb 的 href
      const th = seg.match(/<a\b[^>]*class\s*=\s*["'][^"']*\bthumb\b[^"']*["'][^>]*>/i);
      if (th) url = absUrl(attr(th[0], "href"));
    }
    if (!url || seen[url]) continue;

    // 封面：a.thumb img[src]（懒加载站点给的是真实 src）
    let pic = "";
    let imgTag = "";
    const thumbA = seg.match(/<a\b[^>]*class\s*=\s*["'][^"']*\bthumb\b[^"']*["'][^>]*>/i);
    if (thumbA) {
      const rest = seg.slice(thumbA.index + thumbA[0].length);
      const end = rest.indexOf("</a>");
      const chunk = end >= 0 ? rest.slice(0, end) : rest.slice(0, 1500);
      imgTag = (chunk.match(/<img\b[^>]*>/i) || [""])[0];
    }
    if (!imgTag) imgTag = (seg.match(/<img\b[^>]*>/i) || [""])[0];
    if (imgTag) pic = absUrl(attr(imgTag, "src") || attr(imgTag, "data-src") || attr(imgTag, "data-lazy-src"));
    if (!title && imgTag) title = stripTags(attr(imgTag, "alt"));
    if (!title) continue;
    seen[url] = 1;

    // 时长
    const dM = seg.match(/<span\b[^>]*class\s*=\s*["'][^"']*\bduration\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const dur = dM ? stripTags(dM[1]) : "";

    // 观看数
    const vM = seg.match(/<span\b[^>]*class\s*=\s*["'][^"']*\bviews-number\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const views = vM ? toInt(stripTags(vM[1])) : 0;

    // 评分（%），无 .rating 或空 = 0（不报错）
    let rate = 0;
    const rM = seg.match(/<span\b[^>]*class\s*=\s*["'][^"']*\brating\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    if (rM) {
      const txt = stripTags(rM[1].replace(/<svg\b[\s\S]*?<\/svg>/gi, " "));
      const pm = txt.match(/(\d{1,3})\s*%/);
      if (pm) rate = Math.max(0, Math.min(100, parseInt(pm[1], 10) || 0));
    }

    out.push({
      vod_id: url,
      vod_name: title,
      vod_pic: pic,
      vod_remarks: dur,
      views: views,
      rate: rate,
    });
  }
  return out;
}

/**
 * 分页信息：nav.pagination-nav 内 .page-numbers 数字最大值为总页数；
 * 没有分页器 = 1。next 链接用于搜索页无数字分页时的兜底（p+1）。
 */
function pageInfo(html) {
  const src = String(html == null ? "" : html);
  const navM = src.match(/<nav\b[^>]*class\s*=\s*["'][^"']*\bpagination-nav\b[^"']*["'][^>]*>[\s\S]*?<\/nav>/i);
  const block = navM ? navM[0] : "";
  let pages = 0;
  let m;
  const reNum = /class\s*=\s*["'][^"']*\bpage-numbers\b[^"']*["'][^>]*>\s*(\d+)\s*</gi;
  while ((m = reNum.exec(block)) !== null) {
    const n = parseInt(m[1], 10) || 0;
    if (n > pages) pages = n;
  }
  // 兜底：分页块里 /page/N/ 的 href
  const reHref = /href\s*=\s*["'][^"']*\/page\/(\d+)\/?[^"']*["']/gi;
  while ((m = reHref.exec(block)) !== null) {
    const n = parseInt(m[1], 10) || 0;
    if (n > pages) pages = n;
  }
  let next = "";
  if (navM) {
    const reA = /<a\b[^>]*>/gi;
    let a;
    while ((a = reA.exec(block)) !== null) {
      const cls = attr(a[0], "class");
      if (/\bnext\b/i.test(cls) && /\bpage-numbers\b/i.test(cls)) {
        next = absUrl(attr(a[0], "href"));
        if (next) break;
      }
    }
    if (!next) {
      const a2 = block.match(/<a\b[^>]*class\s*=\s*["'][^"']*\bnext\b[^"']*["'][^>]*>/i);
      if (a2) next = absUrl(attr(a2[0], "href"));
    }
  } else {
    const a2 = src.match(/<a\b[^>]*class\s*=\s*["'][^"']*\bnext\b[^"']*\bpage-numbers\b[^"']*["'][^>]*>/i);
    if (a2) next = absUrl(attr(a2[0], "href"));
  }
  return { pages: pages, next: next };
}

// -----------------------------------------------------------------------------
// 详情
// -----------------------------------------------------------------------------

function ldObjects(html) {
  const src = String(html == null ? "" : html);
  const out = [];
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(src)) !== null) {
    const raw = m[1].trim();
    if (!raw) continue;
    let obj = null;
    try { obj = JSON.parse(raw); } catch (e) {
      try { obj = JSON.parse(decode(raw)); } catch (e2) { obj = null; }
    }
    if (obj) out.push(obj);
  }
  return out;
}

function findVideoObject(objs) {
  const queue = (objs || []).slice();
  let guard = 0;
  while (queue.length && guard < 200) {
    guard++;
    const o = queue.shift();
    if (!o || typeof o !== "object") continue;
    if (Array.isArray(o)) {
      for (let i = 0; i < o.length; i++) queue.push(o[i]);
      continue;
    }
    const t = o["@type"];
    const types = Array.isArray(t) ? t : [t];
    for (let i = 0; i < types.length; i++) {
      if (types[i] === "VideoObject") return o;
    }
    if (o["@graph"]) queue.push(o["@graph"]);
  }
  return null;
}

function ldStr(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return ldStr(v[0]);
  if (typeof v === "object") return ldStr(v["@id"] || v.url || v.contentUrl || "");
  return String(v);
}

function ldViews(v) {
  const arr = Array.isArray(v) ? v : [v];
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i];
    if (s && s.userInteractionCount != null) return toInt(s.userInteractionCount);
  }
  return 0;
}

/** ISO 8601 duration（PT1M10S）→ 01:10 / 01:02:03 */
function isoDuration(d) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(String(d || "").trim());
  if (!m) return "";
  function p2(n) { n = String(n); return n.length < 2 ? "0" + n : n; }
  const days = parseInt(m[1] || "0", 10) || 0;
  const h = (parseInt(m[2] || "0", 10) || 0) + days * 24;
  const mi = parseInt(m[3] || "0", 10) || 0;
  const s = Math.floor(parseFloat(m[4] || "0") || 0);
  if (!h && !mi && !s && !m[4] && !m[3] && !m[2]) return "";
  if (h > 0) return p2(h) + ":" + p2(mi) + ":" + p2(s);
  return p2(mi) + ":" + p2(s);
}

/** 从 npl.php 页面或 embed 里取 <source src>/<video src> */
function extractSource(html) {
  const src = String(html == null ? "" : html);
  let m = src.match(/<source\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i);
  if (m) return absUrl(m[1]);
  m = src.match(/<video\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i);
  if (m) return absUrl(m[1]);
  return "";
}

/**
 * 解析详情页。
 * 返回 {title,pic,duration,added,views,rate,desc,groups:[{label,items:[{type,slug,name}]}],play,related}
 */
function parseDetail(html, url) {
  const src = String(html == null ? "" : html);
  const vo = findVideoObject(ldObjects(src));

  // 标题
  let title = "";
  const h1 = src.match(/<h1\b[^>]*class\s*=\s*["'][^"']*\bvideo-title\b[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) title = stripTags(h1[1]);
  if (!title) title = stripTags(metaContent(src, "og:title"));
  if (!title && vo) title = stripTags(ldStr(vo.name));

  // 封面
  let pic = absUrl(metaContent(src, "og:image"));
  if (!pic && vo) pic = absUrl(ldStr(vo.thumbnailUrl));

  // 时长：.video-meta 里的 meta-item（第二个通常是 01:10），再 LD duration
  let duration = "";
  const dm = src.match(/<span\b[^>]*class\s*=\s*["'][^"']*\bmeta-item\b[^"']*["'][^>]*>\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*<\/span>/i);
  if (dm) duration = dm[1];
  if (!duration && vo) duration = isoDuration(ldStr(vo.duration));

  // 观看数
  let views = 0;
  const vm = src.match(/<span\b[^>]*class\s*=\s*["'][^"']*\bviews-number\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
  if (vm) views = toInt(stripTags(vm[1]));
  if (!views && vo) views = ldViews(vo.interactionStatistic);

  // 上传时间：time[datetime] → LD uploadDate
  let added = "";
  const tm = src.match(/<time\b[^>]*\bdatetime\s*=\s*["']([^"']+)["'][^>]*>/i);
  if (tm) added = decode(tm[1]).trim();
  if (!added && vo) added = ldStr(vo.uploadDate).trim();

  // 评分：#rating 里的 .percentage（空 = 0 分/未评分）
  let rate = 0;
  const rIdx = src.search(/id\s*=\s*["']rating["']/i);
  if (rIdx >= 0) {
    const chunk = src.slice(rIdx, rIdx + 5000);
    const pm = chunk.match(/<span\b[^>]*class\s*=\s*["'][^"']*\bpercentage\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    if (pm) {
      const n = toInt(stripTags(pm[1]));
      rate = Math.max(0, Math.min(100, n));
    }
  }

  // 简介（仅 .video-description，SEO meta description 不是简介）
  let desc = "";
  const dm2 = src.match(/<div\b[^>]*class\s*=\s*["'][^"']*\bvideo-description\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  if (dm2) desc = stripTags(dm2[1]);

  // 分类 chips
  const groups = [];
  const defs = [
    { key: "tax-actors", type: "actor", label: "角色", path: "actor" },
    { key: "tax-franchise", type: "franchise", label: "系列", path: "franchise" },
    { key: "tax-category", type: "artist", label: "艺术家", path: "artist" },
    { key: "tax-post_tag", type: "tag", label: "标签", path: "tag" },
  ];
  for (let di = 0; di < defs.length; di++) {
    const d = defs[di];
    const rowRe = new RegExp("<div\\b[^>]*class\\s*=\\s*[\"'][^\"']*\\b" + d.key + "\\b[^\"']*[\"'][^>]*>([\\s\\S]*?)<\\/div>", "i");
    const rowM = src.match(rowRe);
    if (!rowM) continue;
    const items = [];
    const seen = {};
    const aRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    const slugRe = new RegExp("/" + d.path + "/([^/\"?#]+)");
    let am;
    while ((am = aRe.exec(rowM[1])) !== null) {
      const href = decode(am[1]);
      const sm = href.match(slugRe);
      if (!sm) continue;
      const slug = cleanSlug(sm[1]);
      if (!slug || seen[slug]) continue;
      const name = stripTags(am[2]) || slug;
      seen[slug] = 1;
      items.push({ type: d.type, slug: slug, name: name });
    }
    if (items.length) groups.push({ label: d.label, items: items });
  }

  // 播放地址：LD VideoObject.contentUrl → .dh3-facade[data-src] → npl.php
  let play = "";
  let embed = "";
  if (vo) {
    play = absUrl(ldStr(vo.contentUrl));
    embed = absUrl(ldStr(vo.embedUrl));
    if (play && !/^https?:\/\//i.test(play)) play = "";
  }
  if (!play) {
    const fac = src.match(/<[^>]*\bclass\s*=\s*["'][^"']*\bdh3-facade\b[^"']*["'][^>]*>/i);
    if (fac) {
      const ds = absUrl(attr(fac[0], "data-src"));
      if (isDirectMedia(ds)) play = ds;
      else if (ds && !embed) embed = ds;
    }
  }
  if (!play && !embed) {
    const ifr = src.match(/<iframe\b[^>]*\bsrc\s*=\s*["']([^"']*npl\.php[^"']*)["']/i);
    if (ifr) embed = absUrl(ifr[1]);
  }

  // 相关推荐：仅 section.related-videos 内的 cards
  let related = [];
  const relM = src.match(/<section\b[^>]*class\s*=\s*["'][^"']*\brelated-videos\b[^"']*["'][^>]*>[\s\S]*?<\/section>/i);
  if (relM) related = parseCards(relM[0]);

  return {
    title: title,
    pic: pic,
    duration: duration,
    added: added,
    views: views,
    rate: rate,
    desc: desc,
    groups: groups,
    play: play,
    embed: embed,
    related: related,
  };
}

// -----------------------------------------------------------------------------
// Spider
// -----------------------------------------------------------------------------

export default class Hentai3D extends Spider {
  init() {
    this.cache = {};
  }

  _log(msg) {
    try { if (typeof this.log === "function") this.log("[3dhentai] " + msg); } catch (e) { }
  }

  _empty(pg) {
    const out = this.page([], Number(pg) || 1, PAGE_SIZE, 0);
    out.pagecount = 1;
    return out;
  }

  _reqOnce(url, timeoutMs) {
    const self = this;
    return new Promise(function (resolve, reject) {
      let settled = false;
      const timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error("timeout " + timeoutMs + "ms"));
      }, timeoutMs);
      let pr;
      try { pr = self.net.req(url, { headers: hdrs() }); }
      catch (e) { settled = true; clearTimeout(timer); reject(e); return; }
      Promise.resolve(pr).then(function (r) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(r);
      }, function (e) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  /** 带缓存 + 最多 2 次重试（短退避）的请求；返回 {text, headers}，失败 text="" */
  async getResp(url) {
    if (!this.cache) this.cache = {};
    const c = this.cache[url];
    if (c && Date.now() - c.ts < CACHE_TTL) return { text: c.text, headers: c.headers || {} };
    const start = Date.now();
    let lastErr = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      const remain = REQ_BUDGET - (Date.now() - start);
      if (remain < 800) break;
      const timeout = Math.min(PER_ATTEMPT, remain);
      try {
        const r = await this._reqOnce(url, timeout);
        const code = Number(r && (r.code != null ? r.code : r.status));
        if (code === 200) {
          let text = r.content != null ? r.content : (r.body != null ? r.body : (r.data != null ? r.data : ""));
          if (text != null && typeof text !== "string") {
            try { text = JSON.stringify(text); } catch (e) { text = String(text); }
          }
          text = text == null ? "" : String(text);
          if (text) {
            const headers = (r && r.headers) || {};
            this.cache[url] = { text: text, headers: headers, ts: Date.now() };
            return { text: text, headers: headers };
          }
          lastErr = "empty body";
        } else {
          lastErr = "HTTP " + code;
          // 4xx（除 408/429）不重试
          if (code >= 400 && code < 500 && code !== 408 && code !== 429) break;
        }
      } catch (e) {
        lastErr = String((e && e.message) || e);
      }
      if (attempt < 2) {
        const wait = 400 * (attempt + 1);
        const left = REQ_BUDGET - (Date.now() - start) - wait;
        if (left < 800) break;
        await sleep(wait);
      }
    }
    this._log("fetch fail " + lastErr + " " + String(url).slice(0, 110));
    return { text: "", headers: {} };
  }

  async getHtml(url) {
    const r = await this.getResp(url);
    return r.text || "";
  }

  /** 从列表 HTML 构造 page；pagecount 取分页器最大值，搜索页可借 next 兜底 p+1 */
  _pageFromHtml(html, pg, opts) {
    const p = Number(pg) || 1;
    const o = opts || {};
    const cards = parseCards(html);
    if (!cards.length) return this._empty(p);
    const info = pageInfo(html);
    let pages = info.pages;
    if (pages < 1) pages = 1;
    if (info.next && pages <= p) pages = p + 1;
    if (o.search && pages < p) pages = p;
    if (pages < p) pages = p;
    const out = this.page(cards, p, PAGE_SIZE, pages * PAGE_SIZE);
    out.pagecount = pages;
    return out;
  }

  async listFrom(url, pg, opts) {
    const p = Number(pg) || 1;
    const html = await this.getHtml(url);
    if (!html) return this._empty(p);
    return this._pageFromHtml(html, p, opts);
  }

  homeClasses() {
    return [
      { type_id: "latest", type_name: "最新" },
      { type_id: "tagdir", type_name: "标签" },
      { type_id: "actordir", type_name: "角色" },
      { type_id: "frandir", type_name: "系列" },
      { type_id: "artistdir", type_name: "画师" },
      { type_id: "web", type_name: "网页" },
    ];
  }

  async homeContent() {
    const filters = {
      latest: [
        {
          name: "排序",
          key: "sort",
          role: "sort",
          value: [
            { n: "最近添加", v: "" },
            { n: "最多观看", v: "most-viewed" },
            { n: "最长", v: "longest" },
          ],
        },
      ],
    };
    return { class: this.homeClasses(), filters: filters, pluginVersion: PLUGIN_VERSION };
  }

  async homeVideoContent() {
    return await this.listFrom(BASE + "/", 1);
  }

  _latestUrl(p, sort) {
    const s = cleanSort(sort);
    const q = s ? "?filter=" + encodeURIComponent(s) : "";
    if (p > 1) return BASE + "/page/" + p + "/" + q;
    return BASE + "/" + q;
  }

  _taxUrl(type, slug, p) {
    const path = { tag: "tag", actor: "actor", franchise: "franchise", artist: "artist" }[type];
    if (!path) return "";
    const enc = encodeURIComponent(slug);
    return BASE + "/" + path + "/" + enc + "/" + (p > 1 ? "page/" + p + "/" : "");
  }

  /** WP REST 目录 → 文件夹列表；vod_id = tag:/actor:/franchise:/artist: + slug */
  async _dirContent(kind, pg) {
    const p = Number(pg) || 1;
    const d = DIRS[kind];
    if (!d) return this._empty(p);
    const url = BASE + "/wp-json/wp/v2/" + d.tax + "?per_page=100&page=" + p + "&_fields=id,name,slug,count";
    const res = await this.getResp(url);
    if (!res.text) return this._empty(p);
    let arr = null;
    try { arr = JSON.parse(res.text); } catch (e) { arr = null; }
    if (!Array.isArray(arr)) {
      this._log("dir bad json " + kind);
      return this._empty(p);
    }
    const list = [];
    const seen = {};
    for (let i = 0; i < arr.length; i++) {
      const it = arr[i] || {};
      const slug = cleanSlug(it.slug);
      if (!slug) continue;
      const id = d.prefix + slug;
      if (seen[id]) continue;
      seen[id] = 1;
      const name = stripTags(it.name) || slug;
      list.push({
        vod_id: id,
        vod_name: name,
        vod_pic: "",
        vod_remarks: toInt(it.count) + " 部",
        vod_tag: "folder",
      });
    }
    let pages = 0;
    const headers = res.headers || {};
    const keys = Object.keys(headers);
    for (let i = 0; i < keys.length; i++) {
      if (String(keys[i]).toLowerCase() === "x-wp-totalpages") {
        pages = toInt(headers[keys[i]]);
        break;
      }
    }
    if (!pages) pages = arr.length >= 100 ? p + 1 : p;
    if (pages < p) pages = p;
    const out = this.page(list, p, 100, pages * 100);
    out.pagecount = pages;
    return out;
  }

  async categoryContent(tid, pg, filter, extend) {
    try {
      const p = Number(pg) || 1;
      const t = String(tid == null ? "" : tid);
      const ext = extend || {};

      if (t === "web") {
        try { openWeb({ url: BASE + "/" }); } catch (e) { }
        return this._empty(p);
      }

      if (t === "latest" || t === "") {
        return await this.listFrom(this._latestUrl(p, ext.sort), p);
      }

      if (DIRS[t]) return await this._dirContent(t, p);

      const m = /^(tag|actor|franchise|artist):(.+)$/.exec(t);
      if (m) {
        const slug = cleanSlug(m[2]);
        if (!slug) {
          this._log("bad slug " + t.slice(0, 80));
          return this._empty(p);
        }
        const url = this._taxUrl(m[1], slug, p);
        if (!url) return this._empty(p);
        return await this.listFrom(url, p);
      }

      // 未知 tid：记录日志，返回空页（绝不静默回落首页）
      this._log("unknown tid " + t.slice(0, 80));
      return this._empty(p);
    } catch (e) {
      this._log("category error " + String((e && e.message) || e));
      return this._empty(Number(pg) || 1);
    }
  }

  async searchContent(key, quick, pg) {
    const p = Number(pg) || 1;
    try {
      const kw = String(key == null ? "" : key).trim();
      if (!kw) return this._empty(p);
      const q = encodeURIComponent(kw);
      const url = p > 1 ? BASE + "/page/" + p + "/?s=" + q : BASE + "/?s=" + q;
      const html = await this.getHtml(url);
      if (!html) return this._empty(p);
      // 搜不到时站点 h1 "0 ... found with ..." 并回退最新列表 → 手动判 0
      const h1 = html.match(/<h1\b[^>]*class\s*=\s*["'][^"']*\bpage-title\b[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
      if (h1 && /^\s*0\b/.test(stripTags(h1[1]))) return this._empty(p);
      return this._pageFromHtml(html, p, { search: true });
    } catch (e) {
      this._log("search error " + String((e && e.message) || e));
      return this._empty(p);
    }
  }

  async detailContent(ids) {
    try {
      const id0 = Array.isArray(ids) ? ids[0] : (ids && ids.id) || "";
      let url = String(id0 == null ? "" : id0).trim();
      if (!url) return { list: [] };
      if (!/^https?:\/\//i.test(url)) url = absUrl(url);
      const html = await this.getHtml(url);
      if (!html) return { list: [] };

      const d = parseDetail(html, url);
      let play = d.play;
      if (!play && d.embed) play = await this._resolveEmbed(d.embed);

      const lines = [];
      if (d.desc) lines.push(d.desc);
      for (let gi = 0; gi < d.groups.length; gi++) {
        const g = d.groups[gi];
        const chips = [];
        for (let i = 0; i < g.items.length; i++) {
          const it = g.items[i];
          const id = it.type + ":" + it.slug;
          chips.push("[a=cr:" + JSON.stringify({ id: id }) + "/]" + it.name + "[/a]");
        }
        lines.push("#" + g.label + "|" + chips.join(" "));
      }

      const item = {
        vod_id: url,
        vod_name: d.title || "3d-hentai",
        vod_pic: d.pic,
        vod_content: lines.join("\n"),
        vod_remarks: d.duration || "",
        added: d.added || "",
        views: d.views || 0,
        rate: d.rate || 0,
        vod_views: d.views || 0,
        vod_rate: d.rate || 0,
        gallery: false,
        vod_play_from: "direct",
        vod_play_url: play ? "正片$" + play : "",
      };

      const rel = [];
      for (let i = 0; i < d.related.length; i++) {
        const c = d.related[i];
        rel.push({
          vod_id: c.vod_id,
          vod_name: c.vod_name,
          vod_pic: c.vod_pic,
          vod_remarks: c.vod_remarks,
          views: c.views,
          rate: c.rate,
        });
      }
      return { list: [item].concat(rel) };
    } catch (e) {
      this._log("detail error " + String((e && e.message) || e));
      return { list: [] };
    }
  }

  /** embed/npl.php → <source src>（带一次直接请求，失败返回空） */
  async _resolveEmbed(url) {
    const u = absUrl(url);
    if (!u) return "";
    if (isDirectMedia(u)) return u;
    const html = await this.getHtml(u);
    if (!html) return "";
    return extractSource(html);
  }

  async playerContent(flag, id) {
    const raw = String(id == null ? "" : id).trim();
    const header = { "User-Agent": UA, "Referer": BASE + "/" };
    if (!raw) throw new Error("3d-hentai: 播放 id 为空");
    // 已经是直链（mp4/m3u8 等；只看 path，npl.php/?...video=xxx.mp4 不算）
    if (isDirectMedia(raw)) {
      return { parse: 0, url: raw, header: header };
    }
    let pageUrl = raw;
    if (!/^https?:\/\//i.test(pageUrl)) pageUrl = absUrl(pageUrl);
    // npl.php 页面直接取 source
    if (/npl\.php/i.test(pageUrl)) {
      const ph = await this.getHtml(pageUrl);
      const src = ph ? extractSource(ph) : "";
      if (src) return { parse: 0, url: src, header: header };
      throw new Error("3d-hentai: npl 页未找到播放地址");
    }
    // 详情 URL（或重试时传来的页面地址）→ 重新解析 contentUrl / fallback
    const html = await this.getHtml(pageUrl);
    if (!html) throw new Error("3d-hentai: 详情请求失败");
    const d = parseDetail(html, pageUrl);
    let play = d.play;
    if (!play && d.embed) play = await this._resolveEmbed(d.embed);
    if (!play) throw new Error("3d-hentai: 未找到播放地址");
    return { parse: 0, url: play, header: header };
  }
}
