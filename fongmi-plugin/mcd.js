// 7m4gg5e37m.mcdrfrange.buzz —— BiliTV / catvod QuickJS 插件
//
// 2026-12-20 v5：域名已换皮为「极乐AI天堂」（站点 template=ai）——旧 MacCMS 的 /vodtype//voddetail//vodplay/ 全部没了
//   tabs   最新 /search/---time-------N---/（174 页） · 热门 /search/---hits-------N---/（174 页）
//          AI成人短剧 /aidj/25/ · AI成人漫剧 /aidj/26/ · 单行本 /seseben/8/ · 同人志 /seseben/7/ · 杂志&短篇 /seseben/6/
//          子分类（汉化/日语/外语/CG画集/…）→ 各 tab 的 sub 筛选
//   列表   24 条/页；/xxx/page/N/；尾页链接 title="尾页" → 真页数
//   卡片   div.video-element → a[href="/detail/<id>/" 或 "/detail-<id>/"] + img.video-cover-img + h4.video-title
//          + .video-publish（日期）+ .video-view（N 浏览）
//   视频详情 /detail/<id>/ → h1.vd-title / og:title / og:image / .vd-section-text / .vd-meta-item
//          a.vd-play-btn → /play/<id>-1-1/ → play 页有 .vp-episode-list 选集 + .vp-tag-links 标签 + player_data
//   取流    player_data.url = "8607|1"、from = huangguo →
//          /huangguo-web/app.js 里的 SITE ("https://huangguoai.io") 与 HG_SIG_SECRET 做 HMAC-SHA256 签名
//          → worker /api/play?url=<SITE/video/8607/>&ep=1 （X-HG-Ts/X-HG-Sig）→ {url: m3u8, proxy: …}
//          ⚠ 分片/密钥是 AES-128，**不能带 Referer**（带站内 Referer → 403）；m3u8 带不带都行 → 播放 header 只给 UA
//   漫画   色色本/同人志/… 的详情是 /detail-<id>/：id="comicpage" 里 img.runtime-image 整本图片（实测 203 张）
//          → gallery:true + action("gal|<页面URL>") 返回图片列表；vod_remarks="203P"
//   搜索   /search/-------------/?wd=<词>&page=N（form action；&page= 实测能用）
//
// 旧版（2026-11-25）的 MacCMS 模板 xioaxinnu 结构、旧 loadCats、旧 voddetail 解析已全部作废。
//
// 2026-12-20 v6：这是**混合站**（视频 + 图集）——列表卡逐条发 `vod_type`：
//   /detail-<id>/ = gallery（漫画/图集），/detail/<id>/ = video（短剧/漫剧）。
//   漫画详情 gallery:true + gal| 返回图片；视频详情走选集/黄果取流。

import { Spider, openWeb } from "catvod";

const BASE = "https://7m4gg5e37m.mcdrfrange.buzz";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAGE_SIZE = 24;
const CACHE_MS = 180000;

/**
 * 站点分类（来自首页顶栏 vod-cat-menu；父分类的“更多本本 >”就是 /seseben/8|7|6/）
 * kids 是子分类（全部在 /seseben/<kid id>/）
 */
const TOP_CATS = [
  { id: "25", name: "AI成人短剧", path: "/aidj/25/" },
  { id: "26", name: "AI成人漫剧", path: "/aidj/26/" },
  { id: "8", name: "单行本", path: "/seseben/8/", kids: [["21", "汉化"], ["22", "日语"], ["23", "外语"]] },
  {
    id: "7", name: "同人志", path: "/seseben/7/",
    kids: [["13", "汉化"], ["14", "日语"], ["15", "外语"], ["16", "CG画集"], ["17", "3D漫画"], ["18", "AI图集"], ["24", "Cosplay"]],
  },
  { id: "6", name: "杂志&短篇", path: "/seseben/6/", kids: [["10", "汉化"], ["11", "日语"], ["12", "外语"]] },
];

const CAT_MAP = {};
for (const c of TOP_CATS) {
  CAT_MAP[c.id] = { id: c.id, name: c.name, path: c.path, parent: "" };
  for (const k of (c.kids || [])) {
    CAT_MAP[k[0]] = { id: k[0], name: k[1], path: "/seseben/" + k[0] + "/", parent: c.name };
  }
}

function subGroupOf(tid) {
  const c = TOP_CATS.find((x) => x.id === String(tid));
  if (!c || !c.kids || !c.kids.length) return null;
  const value = [{ n: "全部", v: "" }];
  for (const k of c.kids) value.push({ n: k[1], v: k[0] });
  return { key: "sub", name: "分类", inline: true, order: 0, value: value };
}

function hdrs(ref) {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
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
  return decode(String(s || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function abs(u) {
  if (!u) return "";
  if (u.indexOf("http") === 0) return u;
  if (u.indexOf("//") === 0) return "https:" + u;
  return BASE + (u.charAt(0) === "/" ? u : "/" + u);
}

function countOf(t) {
  const m = String(t || "").replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(万|w|W)?/);
  if (!m) return 0;
  let n = parseFloat(m[1]) || 0;
  if (m[2]) n *= 10000;
  return Math.round(n);
}

/** 列表卡片：按 div.video-element 切（class 里可能有换行/空格），不用固定字符窗口 */
function parseCards(html) {
  const src = String(html || "");
  const parts = src.split(/<div\b[^>]*\bclass="[^"]*\bvideo-element\b[^"]*"[^>]*>/);
  const out = [];
  const seen = {};
  for (let pi = 1; pi < parts.length; pi++) {
    const raw = parts[pi];
    // 列表卡 → /detail/<id>/ 或 /detail-<id>/（漫画）；详情页「相关推荐」的卡 → 直接 /play/<id>-1-1/
    //    → 后者也归一到 /detail/<id>/（App 的 recs 点进去要的是详情 URL）
    const link = raw.match(/href="([^"]*\/detail[^"]*)"/) || raw.match(/href="([^"]*\/play\/\d+-\d+-\d+\/?)"/);
    if (!link) continue;
    const pm0 = link[1].match(/\/play\/(\d+)-\d+-\d+/);
    const url = pm0 ? BASE + "/detail/" + pm0[1] + "/" : abs(link[1]).split("#")[0];
    if (seen[url]) continue;

    let title = "";
    const h4 = raw.match(/<h4[^>]*>([\s\S]*?)<\/h4>/);
    if (h4) title = strip(h4[1]);

    let pic = "";
    let imgTag = "";
    const imgs = raw.match(/<img\b[^>]*>/g) || [];
    for (const t of imgs) {
      if (t.indexOf("video-cover-img") >= 0) { imgTag = t; break; }
      if (!imgTag && t.indexOf("bookmarker") < 0) imgTag = t;
    }
    if (imgTag) {
      const sm = imgTag.match(/\bsrc="([^"]+)"/);
      if (sm) pic = abs(decode(sm[1]));
      if (!title) {
        const am = imgTag.match(/\balt="([^"]*)"/);
        if (am) title = strip(am[1]);
      }
    }
    if (!title) continue;
    if (seen[url]) continue;
    seen[url] = 1;

    const pm = raw.match(/class="[^"]*video-publish[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const vm = raw.match(/class="[^"]*video-view[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    out.push({
      url: url,
      title: title,
      pic: pic,
      remark: "",
      publish: pm ? strip(pm[1]) : "",
      views: vm ? countOf(strip(vm[1])) : 0,
      // 2026-12-20 v6（混合站）：/detail-<id>/ = 漫画图集 → gallery；/detail/<id>/ = 视频
      kind: url.indexOf("/detail-") >= 0 ? "gallery" : "video",
    });
  }
  return out;
}

/** 真页数：<a ... title="尾页"> 的 href 最后一个数字（/aidj/25/page/94/、/search/---time-------174---/） */
function pageTotalOf(html, p, count) {
  const s = String(html || "");
  let mx = 0;
  const a = s.match(/<a[^>]*title="尾页"[^>]*>/);
  if (a) {
    const hm = a[0].match(/\bhref="([^"]+)"/);
    if (hm) {
      const nums = hm[1].match(/\d+/g) || [];
      const last = nums.length ? parseInt(nums[nums.length - 1], 10) : 0;
      if (last > 0) mx = last;
    }
  }
  if (!mx) {
    let m;
    const re = /title="第(\d+)页"/g;
    while ((m = re.exec(s)) !== null) {
      const v = parseInt(m[1], 10) || 0;
      if (v > mx) mx = v;
    }
  }
  if (mx > 0) return mx * PAGE_SIZE;
  return (p - 1) * PAGE_SIZE + count;
}

/* ======================================================================
 * HMAC-SHA256（huangguo worker 签名用）—— QuickJS 没 crypto.subtle，纯 JS 实现
 * ====================================================================== */
function rotr(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }
const K256 = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function sha256Bytes(bytes) {
  let H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const l = bytes.length;
  const total = Math.ceil((l + 9) / 64) * 64;
  const data = new Array(total).fill(0);
  for (let i = 0; i < l; i++) data[i] = bytes[i] & 255;
  data[l] = 0x80;
  const hi = Math.floor((l * 8) / 4294967296);
  const lo = (l * 8) >>> 0;
  data[total - 8] = (hi >>> 24) & 255; data[total - 7] = (hi >>> 16) & 255;
  data[total - 6] = (hi >>> 8) & 255; data[total - 5] = hi & 255;
  data[total - 4] = (lo >>> 24) & 255; data[total - 3] = (lo >>> 16) & 255;
  data[total - 2] = (lo >>> 8) & 255; data[total - 1] = lo & 255;
  const w = new Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = ((data[off + i * 4] << 24) | (data[off + i * 4 + 1] << 16) | (data[off + i * 4 + 2] << 8) | data[off + i * 4 + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const t1 = (h + S1 + ch + K256[i] + w[i]) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = [];
  for (let i = 0; i < 8; i++) out.push((H[i] >>> 24) & 255, (H[i] >>> 16) & 255, (H[i] >>> 8) & 255, H[i] & 255);
  return out;
}

function hmacSha256Hex(key, msg) {
  const K = new Array(64).fill(0);
  const src = [];
  for (let i = 0; i < key.length; i++) src.push(key.charCodeAt(i) & 255);
  let kk = src;
  if (src.length > 64) kk = sha256Bytes(src);
  for (let i = 0; i < kk.length; i++) K[i] = kk[i];
  const inner = [], outer = [];
  for (let i = 0; i < 64; i++) { inner.push(K[i] ^ 0x36); outer.push(K[i] ^ 0x5c); }
  for (let i = 0; i < msg.length; i++) inner.push(msg.charCodeAt(i) & 255);
  const h1 = sha256Bytes(inner);
  for (let i = 0; i < h1.length; i++) outer.push(h1[i]);
  const h2 = sha256Bytes(outer);
  let out = "";
  for (let i = 0; i < h2.length; i++) out += ("0" + h2[i].toString(16)).slice(-2);
  return out;
}

/* ===================== 详情页小解析 ===================== */

function detailMetaOf(html) {
  const out = {};
  const re = /class="vd-meta-label"[^>]*>([\s\S]*?)<\/span>[\s\S]{0,300}?class="vd-meta-value"[^>]*>([\s\S]*?)<\/span>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const k = strip(m[1]);
    const v = strip(m[2]);
    if (k && out[k] === undefined) out[k] = v;
  }
  return out;
}

function descOf(html) {
  const m = String(html || "").match(/<div[^>]*class="[^"]*vd-section-text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
  return m ? strip(m[1]) : "";
}

function parsePlayData(html) {
  const s = String(html || "");
  const m = s.match(/player_data\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch (e) { return null; }
}

/** 播放页的 .vp-episode-list → [{name,href}] */
function parseEpisodes(html) {
  const s = String(html || "");
  const m = s.match(/<div[^>]*class="[^"]*vp-episode-list[^"]*"[^>]*>/);
  if (!m) return [];
  const start = m.index + m[0].length;
  const end = s.indexOf("</div>", start);
  const seg = s.slice(start, end > start ? end : start + 30000);
  const out = [];
  const seen = {};
  const re = /<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let mm;
  while ((mm = re.exec(seg)) !== null) {
    if (mm[1].indexOf("/play/") < 0) continue;
    const href = abs(mm[1]);
    if (seen[href]) continue;
    seen[href] = 1;
    out.push({ name: strip(mm[2]) || ("第" + (out.length + 1) + "集"), href: href });
  }
  return out;
}

/** 播放页的 .vp-tag-links → 标签名列表 */
function parseTagNames(html) {
  const s = String(html || "");
  const m = s.match(/<div[^>]*class="[^"]*vp-tag-links[^"]*"[^>]*>/);
  if (!m) return [];
  const start = m.index + m[0].length;
  const end = s.indexOf("</div>", start);
  const seg = s.slice(start, end > start ? end : start + 12000);
  const out = [];
  const seen = {};
  const re = /<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let mm;
  while ((mm = re.exec(seg)) !== null) {
    const nm = strip(mm[2]);
    if (!nm || seen[nm]) continue;
    seen[nm] = 1;
    out.push(nm);
  }
  return out;
}

/**
 * 漫画页图片：只取 img.runtime-image（推荐位是普通 img，不会混进来）。
 * 实测 /detail-381202/ 整本 203 张在 #comicpage #content 的 <p><img class="runtime-image" src=…> 里。
 */
function parseComicImages(html) {
  const s = String(html || "");
  const out = [];
  const seen = {};
  const re = /<img\b[^>]*>/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const tag = m[0];
    if (tag.indexOf("runtime-image") < 0) continue;
    const src = tag.match(/\bdata-src="([^"]+)"/) || tag.match(/\bsrc="([^"]+)"/);
    if (!src) continue;
    const u = abs(decode(src[1]));
    if (!u || seen[u]) continue;
    seen[u] = 1;
    out.push(u);
  }
  return out;
}

/** 漫画 runtime 的 aid：优先 runtime-data 的 data-en="qy0-<aid>"；否则取图片路径 /data/<a>/<b>/ → a+b */
function comicAidOf(html, imgs) {
  const s = String(html || "");
  const dm = s.match(/id="runtime-data"[^>]*data-en="([^"]*)"/);
  if (dm) {
    const am = dm[1].match(/^qy0-(\d+)$/i);
    if (am) return am[1];
  }
  for (const u of imgs || []) {
    const m = String(u).match(/\/data\/(\d+)\/(\d+)\//);
    if (m) return m[1] + m[2];
  }
  return "";
}

export default class Mcd extends Spider {
  init() {
    this.cache = {};
    this.hgConfCache = null;
  }

  async getHtml(url) {
    const c = this.cache[url];
    if (c && Date.now() - c.ts < CACHE_MS) return c.html;
    for (let i = 0; i < 2; i++) {
      try {
        const r = await this.net.req(url, { headers: hdrs(url) });
        if (r && r.code === 200 && r.content) {
          this.cache[url] = { html: r.content, ts: Date.now() };
          return r.content;
        }
      } catch (e) { }
      await new Promise((res) => setTimeout(res, 800));
    }
    return "";
  }

  async homeContent() {
    const cls = [{ type_id: "latest", type_name: "最新" }, { type_id: "hot", type_name: "热门" }];
    for (const c of TOP_CATS) cls.push({ type_id: c.id, type_name: c.name });
    cls.push({ type_id: "web", type_name: "网页" });

    const filters = {};
    for (const c of TOP_CATS) {
      const g = subGroupOf(c.id);
      if (g) filters[c.id] = [g];
    }

    return {
      class: cls,
      filters: filters,
      // 2026-12-20 实测：首页 .909s / 最新 .716s / ai短剧 .701s / 色色本 .875s / 详情 .781s / 播放页 .719s
      //   图 .34-.37s（media.hgpicimg.cc、t*.qy0.ru）；m3u8 .08s；分片 0.26s/1.9MB→6–7MB/s（4路 9.6MB/s）
      //   HLS 是 AES-128（key 在 tp1.hfdqcn.cn）；⚠ 带站内 Referer → 403 → player header 不写 Referer
      net: {
        hosts: ["mcdrfrange.buzz", "huangguoai.io", "bustvg.cn", "hfdqcn.cn", "hgpicimg.cc", "qy0.ru"],
        ttfbMs: 850,
        chunkKB: 512,
        parallel: 4,
        images: { parallel: 8, thumbSuffix: "", preload: 2 },
        mode: "hls4",
        note: "TTFB~0.85s；HLS AES-128 分片 1.9MB/.26s→6–7MB/s，4路9.6MB/s → 4路预取；图片8",
      },
    };
  }

  cardsToList(cards) {
    return cards.map((c) => ({
      vod_id: c.url,
      vod_name: c.title,
      vod_pic: c.pic,
      vod_remarks: c.remark || "",
      vod_meta: c.publish || "",
      views: c.views || 0,
      // 2026-12-20 v6（混合站逐条路由）：视频 → 详情页；漫画图集 → 直接进图集页
      vod_type: c.kind || "video",
    }));
  }

  async listFrom(url, p, cat) {
    const html = await this.getHtml(url);
    if (!html) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
    const cards = parseCards(html);
    if (cat) {
      const label = cat.parent ? cat.parent + " · " + cat.name : cat.name;
      for (const c of cards) if (!c.remark) c.remark = label;
    }
    return this.page(this.cardsToList(cards), p, PAGE_SIZE, pageTotalOf(html, p, cards.length));
  }

  async categoryContent(tid, pg, filter, extend) {
    const p = Math.max(1, Number(pg) || 1);
    const t = String(tid || "latest");
    const ext = extend || {};

    if (t === "web") {
      try { openWeb({ url: BASE + "/gao/" }); } catch (e) { }
      return this.page([], p, PAGE_SIZE, 0);
    }
    if (t === "latest") return this.listFrom(BASE + "/search/---time-------" + p + "---/", p);
    if (t === "hot") return this.listFrom(BASE + "/search/---hits-------" + p + "---/", p);
    if (t.indexOf("q:") === 0) return this.searchContent(t.substring(2), false, p);

    // 子筛选：{sub:"21"} → /seseben/21/；没选 = 父分类
    let id = String(ext.sub || "").trim();
    if (!id) id = t.replace(/^cat:/, "").replace(/^c:/, "");
    id = id.replace(/^cat:/, "").replace(/^c:/, "");

    const cat = CAT_MAP[id];
    if (cat) {
      const url = BASE + cat.path + (p > 1 ? "page/" + p + "/" : "");
      return this.listFrom(url, p, cat);
    }
    return this.listFrom(BASE + "/search/---time-------" + p + "---/", p);
  }

  /** 详情主条目（视频 / 漫画共用标题、封面） */
  async detailContent(ids) {
    const raw = String((ids && ids[0]) || "");
    const pageUrl = raw.indexOf("http") === 0 ? raw : BASE + raw;
    const html = await this.getHtml(pageUrl);
    if (!html) return { list: [] };

    let title = "";
    const ogt = html.match(/property="og:title"[^>]*content="([^"]*)"/);
    if (ogt) title = strip(ogt[1]);
    if (!title) {
      const h1 = html.match(/<h1[^>]*class="[^"]*vd-title[^"]*"[^>]*>([\s\S]*?)<\/h1>/);
      if (h1) title = strip(h1[1]);
    }
    if (!title) {
      const tt = html.match(/<title>([^<]*)<\/title>/);
      if (tt) title = strip(tt[1]).replace(/\s*-\s*极乐AI天堂.*$/, "").trim();
    }

    let pic = "";
    const ogi = html.match(/property="og:image"[^>]*content="([^"]+)"/);
    if (ogi) pic = abs(decode(ogi[1]));

    const isComic = html.indexOf('id="comicpage"') >= 0;

    const item = {
      vod_id: pageUrl,
      vod_name: title || pageUrl,
      vod_pic: pic,
      vod_content: "",
      vod_remark: "",
      vod_remarks: "",
      gallery: false,
      vod_play_from: "极乐AI天堂",
      vod_play_url: "",
    };

    if (isComic) {
      const imgs = parseComicImages(html);
      const lines = [];
      const d = descOf(html);
      if (d) lines.push(d);
      if (imgs.length) lines.push("共 " + imgs.length + " 张");
      item.vod_content = lines.join("\n");
      item.vod_remarks = imgs.length ? imgs.length + "P" : "";
      item.gallery = imgs.length > 0;
      item.vod_play_url = "网页查看$web://" + pageUrl;
    } else {
      const meta = detailMetaOf(html);
      const desc = descOf(html);
      const playBtn = html.match(/<a[^>]*class="[^"]*vd-play-btn[^"]*"[^>]*>/);
      let playPath = "";
      if (playBtn) {
        const hm = playBtn[0].match(/\bhref="([^"]+)"/);
        if (hm) playPath = hm[1];
      }
      if (!playPath) {
        const hm = html.match(/href="(\/play\/\d+-\d+-\d+\/)"/);
        if (hm) playPath = hm[1];
      }

      // 拉一次播放页：拿选集、标签、player_data（getHtml 有缓存，稍后 playerContent 会命中）
      let playHtml = "";
      if (playPath) playHtml = await this.getHtml(abs(playPath));

      let eps = parseEpisodes(playHtml);
      if (!eps.length && playPath) {
        // 兜底：备注「更新至N集」→ 拼 /play/<id>-1-N/
        const nm = String(meta["备注"] || "").match(/(\d+)\s*集/);
        const n = nm ? parseInt(nm[1], 10) : 0;
        if (n > 1) {
          for (let i = 1; i <= n; i++) eps.push({ name: "第" + i + "集", href: abs(playPath.replace(/-\d+\/$/, "-" + i + "/")) });
        } else {
          eps = [{ name: "正片", href: abs(playPath) }];
        }
      }
      if (eps.length) item.vod_play_url = eps.map((e) => e.name + "$" + e.href).join("#");

      item.vod_remarks = meta["备注"] || "";
      if (meta["发布时间"]) item.added = meta["发布时间"];

      const lines = [];
      if (desc) lines.push(desc);
      const bits = [];
      for (const k of ["主演", "地区", "语言", "年代", "发布时间", "总点击量"]) {
        if (meta[k]) bits.push(k + "：" + meta[k]);
      }
      if (bits.length) lines.push(bits.join(" · "));
      const tags = parseTagNames(playHtml);
      if (tags.length) {
        lines.push(tags.map((t) => '[a=cr:{"id":"q:' + String(t).replace(/["\\]/g, "") + '"}/]' + t + "[/a]").join(" · "));
      }
      item.vod_content = lines.join("\n");
    }

    const rel = [];
    const seen = {};
    seen[pageUrl] = 1;
    for (const c of parseCards(html)) {
      if (rel.length >= 8) break;
      if (seen[c.url]) continue;
      seen[c.url] = 1;
      rel.push({ vod_id: c.url, vod_name: c.title, vod_pic: c.pic, vod_remarks: c.remark || "", views: c.views || 0 });
    }

    return { list: [item].concat(rel) };
  }

  /* ---------- huangguo getPlay（签名走 worker） ---------- */

  async hgConf() {
    if (this.hgConfCache) return this.hgConfCache;
    let site = "https://huangguoai.io";
    let secret = "hg-dx150-2026-11-w7Qm4pLz";
    let workers = [];
    try {
      const app = await this.getHtml(BASE + "/huangguo-web/app.js");
      if (app) {
        const sm = app.match(/const\s+SITE\s*=\s*['"]([^'"]+)['"]/);
        if (sm) site = sm[1];
        const km = app.match(/HG_SIG_SECRET\s*=\s*['"]([^'"]+)['"]/);
        if (km) secret = km[1];
      }
    } catch (e) { }
    try {
      const wc = await this.getHtml(BASE + "/huangguo-web/worker-config.js");
      if (wc) {
        const qs = wc.match(/"([A-Za-z0-9+/=]{20,})"/g) || [];
        for (const q of qs) {
          try { workers.push(b64decode(JSON.parse(q))); } catch (e) { }
        }
      }
    } catch (e) { }
    if (!workers.length) workers = ["https://hg23444253.hgwork51.buzz"];
    this.hgConfCache = { site: site, secret: secret, workers: workers };
    return this.hgConfCache;
  }

  async hgPlay(srcId, ep) {
    const conf = await this.hgConf();
    const path = "/api/play?url=" + encodeURIComponent(conf.site + "/video/" + srcId + "/") + "&ep=" + ep;
    const win = Math.floor(Date.now() / 1000 / 300);
    const sig = hmacSha256Hex(conf.secret, win + "\n" + path);
    const headers = {
      "User-Agent": UA,
      "Accept": "application/json, text/plain, */*",
      "X-HG-Ts": String(win * 300),
      "X-HG-Sig": sig,
    };
    let lastErr = "";
    for (let i = 0; i < Math.min(3, conf.workers.length); i++) {
      try {
        const r = await this.net.req(conf.workers[i] + path, { headers: headers });
        if (r && r.code === 200 && r.content) {
          const j = JSON.parse(r.content);
          if (j && j.url) return j;
          lastErr = "no url";
        } else lastErr = "http " + (r && r.code);
      } catch (e) { lastErr = String(e).slice(0, 100); }
    }
    throw new Error("huangguo getPlay 失败：" + lastErr);
  }

  async playerContent(flag, id) {
    const raw = String(id || "");
    const header = { "User-Agent": UA };
    if (/\.(?:m3u8|mp4)(?:$|\?)/i.test(raw)) return { parse: 0, url: raw, header: header };

    const pageUrl = raw.indexOf("http") === 0 ? raw : BASE + raw;
    const html = await this.getHtml(pageUrl);
    if (!html) throw new Error("播放页取不到");

    const pd = parsePlayData(html);
    if (!pd) throw new Error("播放页没有 player_data");

    let url = String(pd.url || "");
    const from = String(pd.from || "");
    if (/^https?:\/\//i.test(url) && /\.(?:m3u8|mp4)(?:$|\?)/i.test(url)) return { parse: 0, url: url, header: header };

    // huangguo：url = "8607|1"（源片 ID|第几集）
    let m = url.match(/^(\d+)\|(\d+)$/);
    if (!m) throw new Error("player_data.url 格式不认识：" + url.slice(0, 60));
    const srcId = m[1];
    const ep = m[2];
    const j = await this.hgPlay(srcId, ep);
    return { parse: 0, url: j.url, header: header };
  }

  async searchContent(key, quick, pg) {
    const p = Number(pg) || 1;
    const url = BASE + "/search/-------------/?wd=" + encodeURIComponent(String(key || "")) + (p > 1 ? "&page=" + p : "");
    return this.listFrom(url, p);
  }

  /**
   * 图集图片：页面里的 img.runtime-image 是**旧链接**（直接 GET → 403「圖片鏈接已失效」）。
   * 页面引用的 /qycollector/runtime3.js 会调 /qycollector/runtime.php?aid=<aid> 拿带 verify 的签名 URL。
   *   aid = 图片路径 /data/4145/14/ → "414514"（或 data-en="qy0-…"）
   * 返回 {code:1,count:203,images:{"https://img5.qy0.ru/…/001P.webp":"…?verify=…"}}
   */
  async resolveComicImages(html) {
    const imgs = parseComicImages(html);
    if (!imgs.length) return imgs;
    const aid = comicAidOf(html, imgs);
    if (!aid) return imgs;
    try {
      const r = await this.net.req(BASE + "/qycollector/runtime.php?aid=" + encodeURIComponent(aid), { headers: hdrs() });
      if (r && r.code === 200 && r.content) {
        const j = JSON.parse(r.content);
        if (j && j.code === 1 && j.images) {
          const pathOf = (u) => {
            const t = String(u || "").split("?")[0];
            const m = t.match(/^https?:\/\/[^/]+(\/.*)$/);
            return m ? m[1] : t;
          };
          const byPath = {};
          for (const k of Object.keys(j.images)) byPath[pathOf(k)] = j.images[k];
          const out = [];
          for (const u of imgs) {
            out.push(j.images[u] || j.images[u.split("?")[0]] || byPath[pathOf(u)] || u);
          }
          if (out.length) return out;
        }
      }
    } catch (e) { }
    return imgs;
  }

  async action(op) {
    const s = String(op || "");
    if (!s) return [];

    if (s.indexOf("gal|") === 0) {
      const u0 = s.substring(4).trim();
      const u = u0.indexOf("http") === 0 ? u0 : abs(u0);
      const html = await this.getHtml(u);
      if (!html) return { list: [] };
      const imgs = await this.resolveComicImages(html);
      return { list: imgs.map((x) => ({ url: x })) };
    }

    if (s.indexOf("filters|") === 0) {
      let req = {};
      try { req = JSON.parse(s.substring(8)); } catch (e) { req = {}; }
      const g = subGroupOf(String(req.tid || ""));
      return g ? [g] : [];
    }

    if (s === "side|") {
      const groups = [];
      groups.push({ name: "主分类", items: TOP_CATS.map((c) => ({ name: c.name, count: "", id: "cat:" + c.id })) });
      for (const c of TOP_CATS) {
        if (!c.kids || !c.kids.length) continue;
        groups.push({ name: c.name, items: c.kids.map((k) => ({ name: k[1], count: "", id: "cat:" + k[0] })) });
      }
      return { groups: groups };
    }

    if (s.indexOf("facet|category|") === 0) {
      const rest = s.substring("facet|category|".length);
      const bar = rest.lastIndexOf("|");
      const kw = (bar >= 0 ? rest.substring(0, bar) : rest).trim().toLowerCase();
      const page = Math.max(1, Number(bar >= 0 ? rest.substring(bar + 1) : "1") || 1);
      const all = Object.keys(CAT_MAP).map((k) => CAT_MAP[k]);
      const hit = kw ? all.filter((c) => c.name.toLowerCase().indexOf(kw) >= 0) : all;
      const PAGE = 100;
      const from = (page - 1) * PAGE;
      return { items: hit.slice(from, from + PAGE).map((c) => ({ id: "cat:" + c.id, name: c.name, count: "" })) };
    }

    return [];
  }
}

/** 极简 base64 decode（worker-config.js 的 worker URL 是 base64） */
function b64decode(s) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = String(s || "").replace(/[^A-Za-z0-9+/=]/g, "");
  let out = "";
  for (let i = 0; i < clean.length; i += 4) {
    const c1 = chars.indexOf(clean[i]);
    const c2 = chars.indexOf(clean[i + 1]);
    const c3 = chars.indexOf(clean[i + 2]);
    const c4 = chars.indexOf(clean[i + 3]);
    out += String.fromCharCode((c1 << 2) | (c2 >> 4));
    if (clean[i + 2] !== "=" && c3 >= 0) out += String.fromCharCode(((c2 & 15) << 4) | (c3 >> 2));
    if (clean[i + 3] !== "=" && c4 >= 0) out += String.fromCharCode(((c3 & 3) << 6) | c4);
  }
  return out;
}
