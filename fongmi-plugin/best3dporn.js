// best3dporn.org —— BiliTV / FongMi TVBox QuickJS plugin
// WordPress "DHD-like" video theme. No login / age gate. HTML only (no public video API).
// Cards are div.video-block[data-post-id]; thumbnails are lazy data-src; videos resolve
// through pl.php -> 3dhq1.org direct mp4.

import { Spider, openWeb } from "catvod";

const BASE = "https://best3dporn.org";
const PLUGIN_VERSION = "2026-12-23.1";
const UA = "Mozilla/5.0 (Linux; Android 14; AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const PAGE_SIZE = 30;
const CACHE_TTL = 300000; // 5 min
const REQ_BUDGET = 12000;
const PER_ATTEMPT = 7000;
const TOP_PATH = "/top-100-most-viewed-3d-porn-videos/";

const DIRS = {
  tags: { tax: "tags", prefix: "tag:", label: "标签", path: "tag" },
  characters: { tax: "actors", prefix: "actor:", label: "角色", path: "actor" },
  artists: { tax: "categories", prefix: "artist:", label: "画师", path: "artist" },
};

function hdrs() {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": BASE + "/",
  };
}

function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

const NAMED = {
  amp: "&", quot: "\"", apos: "'", lt: "<", gt: ">", nbsp: " ",
  ndash: "\u2013", mdash: "\u2014", hellip: "\u2026",
  lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d",
  laquo: "\u00ab", raquo: "\u00bb", copy: "\u00a9", reg: "\u00ae", trade: "\u2122",
  times: "\u00d7", divide: "\u00f7", middot: "\u00b7", bull: "\u2022",
  eacute: "\u00e9", egrave: "\u00e8", agrave: "\u00e0", ccedil: "\u00e7",
  uuml: "\u00fc", ouml: "\u00f6", auml: "\u00e4", szlig: "\u00df", ntilde: "\u00f1",
};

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

function stripTags(s) {
  return decode(String(s == null ? "" : s)
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ").trim();
}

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

function metaContent(html, key) {
  const src = String(html == null ? "" : html);
  const re = /<meta\b[^>]*>/gi;
  const want = String(key || "").toLowerCase();
  let m;
  while ((m = re.exec(src)) !== null) {
    const tag = m[0];
    const k = (attr(tag, "property") || attr(tag, "name") || attr(tag, "itemprop") || "").toLowerCase();
    if (k === want) return decode(attr(tag, "content"));
  }
  return "";
}

function microMeta(html, prop) {
  const src = String(html == null ? "" : html);
  const re = /<meta\b[^>]*>/gi;
  const want = String(prop || "").toLowerCase();
  let m;
  while ((m = re.exec(src)) !== null) {
    if ((attr(m[0], "itemprop") || "").toLowerCase() === want) return decode(attr(m[0], "content")).trim();
  }
  return "";
}

function cleanSlug(raw) {
  let s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  try { s = decodeURIComponent(s); } catch (e) { return ""; }
  if (!s || s.length > 200 || s.indexOf("..") >= 0) return "";
  if (!/^[A-Za-z0-9._~\u0080-\uffff-]+$/.test(s)) return "";
  if (s.charAt(0) === ".") return "";
  return s;
}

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

function extractSource(html) {
  const src = String(html == null ? "" : html);
  let m = src.match(/<source\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i);
  if (m) return absUrl(m[1]);
  m = src.match(/<video\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i);
  if (m) return absUrl(m[1]);
  return "";
}

// ---------------- list ----------------

/** Split list cards at each div.video-block[data-post-id]. Ads have no data-post-id. */
function parseCards(html) {
  const src = String(html == null ? "" : html);
  const startRe = /<div\b[^>]*\bdata-post-id\s*=\s*["']?(\d+)["']?[^>]*>/gi;
  const starts = [];
  let sm;
  while ((sm = startRe.exec(src)) !== null) starts.push({ at: sm.index, end: startRe.lastIndex, id: sm[1] });
  const out = [];
  const seen = {};
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i].at;
    const stop = i + 1 < starts.length ? starts[i + 1].at : Math.min(src.length, start + 12000);
    const seg = src.slice(start, stop);
    if (!/\bvideo-block\b/.test(seg.slice(0, 700))) continue;

    let infoA = seg.match(/<a\b[^>]*class\s*=\s*["'][^"']*\binfos\b[^"']*["'][^>]*>/i);
    let url = infoA ? absUrl(attr(infoA[0], "href")) : "";
    let title = "";
    if (infoA) {
      const contentA = seg.match(/<a\b[^>]*class\s*=\s*["'][^"']*\binfos\b[^"']*["'][^>]*>[\s\S]*?<\/a>/i);
      if (contentA) {
        const tm = contentA[0].match(/<span\b[^>]*class\s*=\s*["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
        if (tm) title = stripTags(tm[1]);
      }
    }
    if (!url) {
      const th = seg.match(/<a\b[^>]*class\s*=\s*["'][^"']*\bthumb\b[^"']*["'][^>]*>/i);
      if (th) url = absUrl(attr(th[0], "href"));
    }
    if (!url) url = absUrl(attr(seg.substring(0, seg.indexOf(">") + 1), "href"));
    if (!url || seen[url]) continue;

    const imgM = seg.match(/<img\b[^>]*>/i);
    const imgTag = imgM ? imgM[0] : "";
    let pic = imgTag ? absUrl(attr(imgTag, "data-src") || attr(imgTag, "src") || attr(imgTag, "data-lazy-src")) : "";
    if (!title && imgTag) title = stripTags(attr(imgTag, "alt"));
    if (!title && infoA) title = stripTags(attr(infoA[0], "title"));
    if (!title) title = "Best3DPorn";
    seen[url] = 1;

    const dM = seg.match(/<span\b[^>]*class\s*=\s*["'][^"\']*\bduration\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const dur = dM ? stripTags(dM[1]) : "";
    const vM = seg.match(/<span\b[^>]*class\s*=\s*["'][^"\']*\bviews-number\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const views = vM ? toInt(stripTags(vM[1])) : 0;
    out.push({ vod_id: url, vod_name: title, vod_pic: pic, vod_remarks: dur, views: views, rate: 0, vod_type: "video" });
  }
  return out;
}

function pageInfo(html) {
  const src = String(html == null ? "" : html);
  let pages = 0;
  let m;
  const re = /href\s*=\s*["'][^"']*\/page\/(\d+)\/?(?:[?#][^"']*)?["']/gi;
  while ((m = re.exec(src)) !== null) {
    const n = parseInt(m[1], 10) || 0;
    if (n > pages) pages = n;
  }
  let next = "";
  const rel = src.match(/<link\b[^>]*\brel\s*=\s*["']next["'][^>]*>/i);
  if (rel) next = absUrl(attr(rel[0], "href"));
  if (!next) {
    const nx = src.match(/<a\b[^>]*class\s*=\s*["'][^"']*\bnext\b[^"']*["'][^>]*>/i);
    if (nx) next = absUrl(attr(nx[0], "href"));
  }
  return { pages: pages, next: next };
}

// ---------------- detail ----------------

function parseDetail(html, url) {
  const src = String(html == null ? "" : html);
  let title = "";
  const h1 = src.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) title = stripTags(h1[1]);
  if (!title) title = stripTags(metaContent(src, "og:title"));
  if (!title) title = stripTags(metaContent(src, "name"));
  let pic = absUrl(metaContent(src, "og:image"));
  if (!pic) pic = absUrl(microMeta(src, "thumbnailUrl"));
  let duration = isoDuration(microMeta(src, "duration"));
  let added = microMeta(src, "uploadDate");
  const descM = src.match(/<div\b[^>]*class\s*=\s*["'][^"']*\bvideo-description\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  const desc = descM ? stripTags(descM[1]) : "";
  let embed = microMeta(src, "embedUrl");
  if (!embed) {
    const iframeRe = /<iframe\b[^>]*>/gi;
    let im;
    while ((im = iframeRe.exec(src)) !== null) {
      const s = attr(im[0], "src");
      if (/\/pl\.php/i.test(s)) { embed = absUrl(s); break; }
    }
  }
  if (embed) embed = absUrl(embed);

  const tags = [];
  const seen = {};
  const tagBlockM = src.match(/<div\b[^>]*class\s*=\s*["'][^"']*\bvideo-cat-tag\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  if (tagBlockM) {
    const aRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = aRe.exec(tagBlockM[1])) !== null) {
      const hm = decode(am[1]).match(/\/tag\/([^\/?#"']+)/i);
      if (!hm) continue;
      const slug = cleanSlug(hm[1]);
      if (!slug || seen[slug]) continue;
      const nm = stripTags(am[2]) || slug;
      seen[slug] = 1;
      tags.push({ slug: slug, name: nm });
    }
  }

  let related = [];
  const ri = src.search(/class\s*=\s*["'][^"']*\brelated-videos\b/i);
  if (ri >= 0) related = parseCards(src.slice(ri)).slice(0, 10);

  return {
    title: title, pic: pic, duration: duration, added: added, desc: desc,
    tags: tags, embed: embed, play: "", related: related, views: 0, rate: 0,
  };
}

// -----------------------------------------------------------------------------

export default class Best3DPorn extends Spider {
  init() { this.cache = {}; }
  _log(msg) { try { if (typeof this.log === "function") this.log("[best3dporn] " + msg); } catch (e) { } }
  _empty(pg) { const out = this.page([], Number(pg) || 1, PAGE_SIZE, 0); out.pagecount = 1; return out; }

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
        settled = true; clearTimeout(timer); resolve(r);
      }, function (e) {
        if (settled) return;
        settled = true; clearTimeout(timer); reject(e);
      });
    });
  }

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
          if (code >= 400 && code < 500 && code !== 408 && code !== 429) break;
        }
      } catch (e) { lastErr = String((e && e.message) || e); }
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

  async getHtml(url) { const r = await this.getResp(url); return r.text || ""; }

  _pageFromHtml(html, pg, opts) {
    const p = Number(pg) || 1;
    const o = opts || {};
    const cards = parseCards(html);
    if (!cards.length) return this._empty(p);
    const info = pageInfo(html);
    let pages = info.pages > 0 ? info.pages : 1;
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
      { type_id: "top", type_name: "Top100" },
      { type_id: "tags", type_name: "标签" },
      { type_id: "characters", type_name: "角色" },
      { type_id: "artists", type_name: "画师" },
      { type_id: "web", type_name: "网页" },
    ];
  }

  async homeContent() {
    return { class: this.homeClasses(), filters: {}, pluginVersion: PLUGIN_VERSION };
  }

  async homeVideoContent() { return await this.listFrom(BASE + "/", 1); }

  _latestUrl(p) { return p > 1 ? BASE + "/page/" + p + "/" : BASE + "/"; }

  _taxUrl(type, slug, p) {
    const path = { tag: "tag", actor: "actor", artist: "artist" }[type];
    if (!path) return "";
    return BASE + "/" + path + "/" + encodeURIComponent(slug) + "/" + (p > 1 ? "page/" + p + "/" : "");
  }

  async _topContent(pg) {
    const p = Number(pg) || 1;
    const html = await this.getHtml(BASE + TOP_PATH);
    if (!html) return this._empty(p);
    const all = parseCards(html);
    if (!all.length) return this._empty(p);
    const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
    if (p > pages) return this._empty(p);
    const slice = all.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE);
    const out = this.page(slice, p, PAGE_SIZE, all.length);
    out.pagecount = pages;
    return out;
  }

  async _dirContent(kind, pg) {
    const p = Number(pg) || 1;
    const d = DIRS[kind];
    if (!d) return this._empty(p);
    const url = BASE + "/wp-json/wp/v2/" + d.tax + "?per_page=100&page=" + p + "&_fields=id,name,slug,count";
    const res = await this.getResp(url);
    if (!res.text) return this._empty(p);
    let arr = null;
    try { arr = JSON.parse(res.text); } catch (e) { arr = null; }
    if (!Array.isArray(arr)) { this._log("dir bad json " + kind); return this._empty(p); }
    const list = [];
    const seen = {};
    for (let i = 0; i < arr.length; i++) {
      const it = arr[i] || {};
      const slug = cleanSlug(it.slug);
      if (!slug) continue;
      const id = d.prefix + slug;
      if (seen[id]) continue;
      seen[id] = 1;
      list.push({
        vod_id: id,
        vod_name: stripTags(it.name) || slug,
        vod_pic: "",
        vod_remarks: toInt(it.count) + " 部",
        vod_tag: "folder",
      });
    }
    let pages = 0;
    const headers = res.headers || {};
    const keys = Object.keys(headers);
    for (let i = 0; i < keys.length; i++) {
      if (String(keys[i]).toLowerCase() === "x-wp-totalpages") { pages = toInt(headers[keys[i]]); break; }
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
      if (t === "web") {
        try { openWeb({ url: BASE + "/" }); } catch (e) { }
        return this._empty(p);
      }
      if (t === "latest" || t === "") return await this.listFrom(this._latestUrl(p), p);
      if (t === "top") return await this._topContent(p);
      if (DIRS[t]) return await this._dirContent(t, p);
      const m = /^(tag|actor|artist):(.+)$/.exec(t);
      if (m) {
        const slug = cleanSlug(m[2]);
        if (!slug) { this._log("bad slug " + t.slice(0, 80)); return this._empty(p); }
        const u = this._taxUrl(m[1], slug, p);
        if (!u) return this._empty(p);
        return await this.listFrom(u, p);
      }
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
      return this._pageFromHtml(html, p, { search: true });
    } catch (e) {
      this._log("search error " + String((e && e.message) || e));
      return this._empty(p);
    }
  }

  async _resolveEmbed(url) {
    const u = absUrl(url);
    if (!u) return "";
    if (isDirectMedia(u)) return u;
    const html = await this.getHtml(u);
    if (!html) return "";
    return extractSource(html);
  }

  async detailContent(ids) {
    try {
      let url = String(Array.isArray(ids) ? (ids[0] || "") : (ids && ids.id) || ids || "").trim();
      if (!url) return { list: [] };
      if (!/^https?:\/\//i.test(url)) url = absUrl(url);
      const html = await this.getHtml(url);
      if (!html) return { list: [] };
      const d = parseDetail(html, url);
      let play = d.play;
      if (!play && d.embed) play = await this._resolveEmbed(d.embed);
      const lines = [];
      if (d.desc) lines.push(d.desc);
      if (d.tags.length) {
        const chips = d.tags.map(function (t) { return "[a=cr:" + JSON.stringify({ id: "tag:" + t.slug }) + "/]" + t.name + "[/a]"; });
        lines.push("#标签|" + chips.join(" "));
      }
      const item = {
        vod_id: url, vod_name: d.title || "Best3DPorn", vod_pic: d.pic || "",
        vod_content: lines.join("\n"), vod_remarks: d.duration || "", added: d.added || "",
        views: 0, rate: 0, vod_views: 0, vod_rate: 0, gallery: false,
        vod_play_from: "Best3DPorn", vod_play_url: play ? "正片$" + play : "",
      };
      const rel = [];
      for (let i = 0; i < d.related.length; i++) {
        const c = d.related[i];
        rel.push({ vod_id: c.vod_id, vod_name: c.vod_name, vod_pic: c.vod_pic, vod_remarks: c.vod_remarks, views: c.views, rate: 0 });
      }
      return { list: [item].concat(rel) };
    } catch (e) {
      this._log("detail error " + String((e && e.message) || e));
      return { list: [] };
    }
  }

  async playerContent(flag, id) {
    const raw = String(id == null ? "" : id).trim();
    if (!raw) throw new Error("best3dporn: 播放 id 为空");
    const header = { "User-Agent": UA };
    if (isDirectMedia(raw)) return { parse: 0, url: raw, header: header };
    let u = /^https?:\/\//i.test(raw) ? raw : absUrl(raw);
    if (/\/pl\.php/i.test(u)) {
      const h = await this.getHtml(u);
      const src = h ? extractSource(h) : "";
      if (src) return { parse: 0, url: src, header: header };
      throw new Error("best3dporn: pl.php 未找到播放地址");
    }
    const html = await this.getHtml(u);
    if (!html) throw new Error("best3dporn: 详情请求失败");
    const d = parseDetail(html, u);
    let play = d.play;
    if (!play && d.embed) play = await this._resolveEmbed(d.embed);
    if (!play) throw new Error("best3dporn: 未找到播放地址");
    return { parse: 0, url: play, header: header };
  }
}
