// TwiSave（twisave.jp/zh-tw）—— BiliTV / FongMi TVBox QuickJS 插件
//
// 站点事实（2026-12-22 侦查，见 D:\AI\temp\twisave-scout\report.md）：
//   Next.js SSR；所有 HTML 必须带静态 Cookie: twisave_age_ok=1，否则是年龄门（200/约19KB/0卡）。
//   首页 rank：/zh-tw?period=24h|3d|7d|30d|trend&sort=view|download&page=N（40/页，最大95/94页）
//   最新 latest：/zh-tw/history?page=N（40/页，95页）
//   随机 random：/zh-tw/random（仅第一页，40卡，无分页）
//   搜索：/zh-tw/search?q=<kw>&page=N（40/页；可见「…的搜尋結果：N 筆」给 total）
//   列表卡只有 href / 缩略图 / 下载数 / 观看数（缩写）；无标题、作者、日期。标题用不造假 fallback。
//   详情：JSON-LD VideoObject(name/description/creator/uploadDate/interactionStatistic/
//         thumbnailUrl/contentUrl)；RSC 另有 videoUrl(SD) 与 videoUrlHd(HD)；
//         下载数只在可见文字「⬇ N 次下載」。相关推荐在含「相關影片」的 <section> 内，12 条。
//   播放：video.twimg.com 直链；CDN 对 Referer: twisave.jp 返回 403（必须不带 Referer/Cookie），
//         playerContent 的 header 只放 User-Agent。
//
// 路由：homeContent 的 class：rank / latest / random
//       categoryContent: rank（period+sort 过滤器）、latest、random
//       searchContent(key, quick, pg)；detailContent 接受 URL / 路径 / tweetId；playerContent 直链。

import { Spider } from "catvod";

const BASE = "https://twisave.jp";
const PREFIX = "/zh-tw";
const UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const PLUGIN_VERSION = "2026-12-23.1";
const PAGE_SIZE = 40;
const CACHE_TTL = 60000;
const REQ_TIMEOUT = 10000;
const TOTAL_BUDGET = 13500;
const RETRY_WAIT = 500;

const PERIODS = { "24h": 1, "3d": 1, "7d": 1, "30d": 1, "trend": 1 };
const SORTS = { view: 1, download: 1 };

function htmlHeaders() {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
    "Cookie": "twisave_age_ok=1",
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
  times: "\u00d7", middot: "\u00b7", bull: "\u2022", deg: "\u00b0",
};

/** HTML entity 解码（单次扫描；数字实体 + 常见命名实体） */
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

/** 去掉 script/style/template 与 HTML 注释，仅保留可见 DOM（排除 RSC mirror 重复卡片） */
function visibleHtml(html) {
  return String(html == null ? "" : html)
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<template\b[\s\S]*?<\/template>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, "");
}

/** 去标签 + 注释 + entity 解码 + 空白折叠（用于可见文本/数字） */
function stripToText(html) {
  return decode(visibleHtml(html).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function attr(tag, name) {
  if (!tag) return "";
  const re = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>\"']+))", "i");
  const m = String(tag).match(re);
  if (!m) return "";
  return m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : (m[3] || ""));
}

function absUrl(u) {
  const s = decode(String(u == null ? "" : u)).trim();
  if (!s) return "";
  if (s.indexOf("//") === 0) return "https:" + s;
  if (/^https?:\/\//i.test(s)) return s;
  if (s.charAt(0) === "/") return BASE + s;
  return BASE + "/" + s;
}

/** 「4.3萬」「1.2k」「42,930」→ 整数 */
function parseCount(s) {
  let x = String(s == null ? "" : s).replace(/[,\s]/g, "").trim();
  if (!x) return 0;
  const m = /^(\d+(?:\.\d+)?)([kKwW萬万億亿]?)$/.exec(x);
  if (!m) return 0;
  let n = parseFloat(m[1]);
  const u = m[2];
  if (!isFinite(n)) return 0;
  if (u === "k" || u === "K") n *= 1000;
  else if (u === "w" || u === "W" || u === "萬" || u === "万") n *= 10000;
  else if (u === "億" || u === "亿") n *= 1e8;
  return Math.round(n);
}

function videoUrl(tweetId) {
  return BASE + PREFIX + "/video/" + tweetId;
}

/**
 * 列表卡：只从可见 DOM 的 <a href="/zh-tw/video/<id>"> 取块（RSC mirror 已随 script 去掉，另按 id 去重）。
 * 返回 {vod_id, vod_name, vod_pic, vod_remarks(下載 N), views, rate:0, downloads, rank}
 */
function parseCards(html) {
  const vis = visibleHtml(html);
  const re = /<a\b[^>]*\bhref\s*=\s*["'](?:https?:\/\/twisave\.jp)?\/zh-tw\/video\/(\d+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  const out = [];
  const seen = {};
  let m;
  while ((m = re.exec(vis)) !== null) {
    const tweetId = m[1];
    const block = m[2];
    if (!tweetId || seen[tweetId]) continue;
    seen[tweetId] = 1;

    const imgTag = (block.match(/<img\b[^>]*>/i) || [""])[0];
    let pic = "";
    if (imgTag) {
      const src = attr(imgTag, "src") || attr(imgTag, "data-src") || attr(imgTag, "data-lazy-src");
      pic = absUrl(src);
    }
    const alt = imgTag ? decode(attr(imgTag, "alt")).replace(/\s+/g, " ").trim() : "";

    const txt = stripToText(block);

    // 排行角标 #N（仅排行页有；列表/related 无）
    let rank = 0;
    const rm = txt.match(/#\s*(\d+)\b/);
    if (rm) rank = parseInt(rm[1], 10) || 0;

    // 底部：⬇ 下载数、👁 观看数（缩写）；♡ 是收藏按钮，不是计数
    const dm = txt.match(/⬇\uFE0F?\s*([\d.,]+\s*[kKwW萬万億亿]?)/);
    const vm = txt.match(/👁\uFE0F?\s*([\d.,]+\s*[kKwW萬万億亿]?)/);
    const dlText = dm ? dm[1].replace(/\s+/g, "") : "";
    const viewsText = vm ? vm[1].replace(/\s+/g, "") : "";
    const downloads = parseCount(dlText);
    const views = parseCount(viewsText);

    // 列表页没有标题；related 的 img alt 有真实标题前缀，可用则用
    let name = alt;
    if (!name) name = rank ? "TwiSave #" + rank : "TwiSave " + tweetId;

    out.push({
      vod_id: videoUrl(tweetId),
      vod_name: name,
      vod_pic: pic,
      vod_remarks: dlText ? "下載 " + dlText : "",
      views: views,
      rate: 0,
      downloads: downloads,
      rank: rank,
    });
  }
  return out;
}

/** 可见分页里最大的 page=N（含 &amp; 转义） */
function paginationMax(html) {
  const vis = visibleHtml(html);
  let max = 0;
  const re = /href\s*=\s*["'][^"']*(?:\?|&(?:amp;)?)page=(\d+)[^"']*["']/gi;
  let m;
  while ((m = re.exec(vis)) !== null) {
    const n = parseInt(m[1], 10) || 0;
    if (n > max) max = n;
  }
  return max;
}

/** 搜索页 total：「搜尋「a」的搜尋結果：3108 筆」 */
function searchTotal(html) {
  const txt = stripToText(html);
  const m = txt.match(/搜尋結果\s*[：:]\s*([\d,]+)\s*筆/);
  if (!m) return -1;
  const n = parseInt(m[1].replace(/,/g, ""), 10);
  return isFinite(n) ? n : -1;
}

// ----------------------------- 详情解析 helpers -----------------------------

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
  while (queue.length && guard < 100) {
    guard++;
    const o = queue.shift();
    if (!o || typeof o !== "object") continue;
    if (Array.isArray(o)) {
      for (let i = 0; i < o.length; i++) queue.push(o[i]);
      continue;
    }
    const t = o["@type"];
    const types = Array.isArray(t) ? t : [t];
    if (types.indexOf("VideoObject") >= 0) return o;
    if (o["@graph"]) queue.push(o["@graph"]);
  }
  return null;
}

function firstStr(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return firstStr(v[0]);
  if (typeof v === "object") return firstStr(v["@id"] || v.url || v.contentUrl || v.name || "");
  return String(v);
}

function ldViews(v) {
  const arr = Array.isArray(v) ? v : [v];
  for (let i = 0; i < arr.length; i++) {
    const s = arr[i];
    if (s && s.userInteractionCount != null) {
      const n = parseInt(String(s.userInteractionCount).replace(/[^\d]/g, ""), 10);
      if (isFinite(n)) return n;
    }
  }
  return 0;
}

/** 原始 HTML 的 RSC 转义串：\"videoUrlHd\":\"https://...mp4\" → url 数组 */
function rscVideoUrls(html, which) {
  const src = String(html == null ? "" : html);
  const re = which === "hd"
    ? /\\"videoUrlHd\\":\\"([^"\\]+)\\"/g
    : /\\"videoUrl\\":\\"([^"\\]+)\\"/g;
  const out = [];
  const seen = {};
  let m;
  while ((m = re.exec(src)) !== null) {
    let u = m[1].replace(/\\u0026/gi, "&").replace(/\\\//g, "/").trim();
    if (!/^https?:\/\//i.test(u)) continue;
    if (seen[u]) continue;
    seen[u] = 1;
    out.push(u);
  }
  return out;
}

/** 取视频分辨率（路径 /avc1/<w>x<h>/），不写死 1080/720/竖屏 */
function resolutionOf(u) {
  const m = String(u || "").match(/\/avc1\/(\d+)x(\d+)(?:\/|\.)/i);
  return m ? m[1] + "x" + m[2] : "";
}

/** 显示用分辨率标签：解析契约仍是 1920x1080（resolutionOf 不变），只把连接 x 显示为 U+00D7 */
function resLabel(res) {
  return String(res || "").replace(/x/i, "\u00d7");
}

/**
 * 选集标签：优先真实分辨率；双源同分辨率用码率标签区分；无分辨率才回退旧标签 HD/一般/正片。
 * 返回 vod_play_url（单源 W×H$url；双源 W×H$hd#W×H$sd）
 */
function playUrlOf(d) {
  const hd = d.hd || "";
  const sd = d.sd || "";
  const hdLabel = resLabel(resolutionOf(hd));
  const sdLabel = resLabel(resolutionOf(sd));
  if (hd && sd) {
    let a = hdLabel || "HD";
    let b = sdLabel || "一般";
    if (a === b) {
      if (hdLabel) {
        a = hdLabel + " 高码率";
        b = hdLabel + " 一般";
      } else {
        a = "HD";
        b = "一般";
      }
    }
    return a + "$" + hd + "#" + b + "$" + sd;
  }
  if (hd) return (hdLabel || "正片") + "$" + hd;
  if (sd) return (sdLabel || "正片") + "$" + sd;
  return "";
}

/**
 * 解析详情页。
 * 返回 {title, desc, handle, added, views, downloads, pic, hd, sd, remarks, related}
 */
function parseDetail(html, tweetId) {
  const src = String(html == null ? "" : html);
  const vo = findVideoObject(ldObjects(src));
  const vis = visibleHtml(src);
  const txt = stripToText(src);

  const title = vo ? String(vo.name == null ? "" : vo.name).trim() : "";
  let desc = vo ? String(vo.description == null ? "" : vo.description).trim() : "";
  if (!desc && vo && vo["@graph"]) desc = "";
  let handle = "";
  if (vo && vo.creator) {
    if (Array.isArray(vo.creator)) handle = firstStr(vo.creator[0] && vo.creator[0].name);
    else handle = firstStr(vo.creator.name || vo.creator["@id"] || "");
  }
  if (!handle) {
    const um = vis.match(/href\s*=\s*["']\/zh-tw\/user\/([^"'\/]+)["']/i);
    if (um) {
      try { handle = decodeURIComponent(um[1]); } catch (e) { handle = decode(um[1]); }
    }
  }
  handle = String(handle || "").replace(/^@/, "").trim();

  let added = vo ? firstStr(vo.uploadDate).trim() : "";
  let views = vo ? ldViews(vo.interactionStatistic) : 0;
  if (!views) {
    const vm = txt.match(/👁\uFE0F?\s*([\d,]+)\s*次觀看/);
    if (vm) views = parseInt(vm[1].replace(/,/g, ""), 10) || 0;
  }

  let thumb = "";
  if (vo) {
    if (Array.isArray(vo.thumbnailUrl)) thumb = String(vo.thumbnailUrl[0] || "");
    else thumb = firstStr(vo.thumbnailUrl);
  }
  const pic = absUrl(thumb);

  // 精确下载数：可见文字「⬇ 586 次下載」（去注释/标签后）
  let downloads = 0;
  const dm = txt.match(/⬇\uFE0F?\s*([\d,]+)\s*次下載/);
  if (dm) downloads = parseInt(dm[1].replace(/,/g, ""), 10) || 0;

  // 画质：RSC 的 videoUrlHd(HD) / videoUrl(SD)；contentUrl 可作 hd fallback
  const hdList = rscVideoUrls(src, "hd");
  const sdList = rscVideoUrls(src, "sd");
  const contentUrl = vo ? absUrl(firstStr(vo.contentUrl)) : "";
  const hd = hdList[0] || contentUrl || sdList[0] || "";
  const sdRaw = sdList[0] || "";
  const sd = sdRaw && sdRaw !== hd ? sdRaw : "";

  // remarks 同步为明确分辨率：双源分辨率不同 → "1920×1080 / 1280×720"；单源/同分辨率 → 单个数值
  const resList = [];
  const hdRes = resolutionOf(hd);
  const sdRes = sd ? resolutionOf(sd) : "";
  if (hdRes) resList.push(resLabel(hdRes));
  if (sdRes) {
    const t = resLabel(sdRes);
    if (resList.indexOf(t) < 0) resList.push(t);
  }
  const remarks = resList.join(" / ");

  // 相关推荐：仅标题含「相關影片」的 <section>
  let related = [];
  const sections = vis.match(/<section\b[^>]*>[\s\S]*?<\/section>/gi) || [];
  for (let i = 0; i < sections.length; i++) {
    if (sections[i].indexOf("相關影片") >= 0) {
      related = parseCards(sections[i]).slice(0, 12);
      break;
    }
  }

  return {
    title: title,
    desc: desc,
    handle: handle,
    added: added,
    views: views,
    downloads: downloads,
    pic: pic,
    hd: hd,
    sd: sd,
    remarks: remarks,
    related: related,
  };
}

// ---------------------------------- Spider ----------------------------------

export default class TwiSave extends Spider {
  init() {
    this.cache = {};
  }

  _log(msg) {
    try { if (typeof this.log === "function") this.log("[twisave] " + msg); } catch (e) { }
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
      try { pr = self.net.req(url, { headers: htmlHeaders() }); }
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

  /** HTML 请求（严格带年龄 Cookie），60s 内存缓存；失败最多重试 1 次（退避 500ms） */
  async getHtml(url) {
    if (!this.cache) this.cache = {};
    const c = this.cache[url];
    if (c && Date.now() - c.ts < CACHE_TTL) return c.text;
    const start = Date.now();
    let lastErr = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const remain = TOTAL_BUDGET - (Date.now() - start);
      if (remain < 700) break;
      const timeout = Math.min(REQ_TIMEOUT, remain);
      try {
        const r = await this._reqOnce(url, timeout);
        const code = Number(r && (r.code != null ? r.code : r.status));
        let text = r ? (r.content != null ? r.content : (r.body != null ? r.body : (r.data != null ? r.data : ""))) : "";
        if (text != null && typeof text !== "string") {
          try { text = JSON.stringify(text); } catch (e) { text = String(text); }
        }
        text = text == null ? "" : String(text);
        if (code === 200 && text) {
          this.cache[url] = { text: text, ts: Date.now() };
          return text;
        }
        lastErr = code === 200 ? "empty body" : "HTTP " + code;
        if (code >= 400 && code < 500 && code !== 408 && code !== 429) break;
      } catch (e) {
        lastErr = String((e && e.message) || e);
      }
      if (attempt === 0) {
        if (TOTAL_BUDGET - (Date.now() - start) - RETRY_WAIT < 800) break;
        await sleep(RETRY_WAIT);
      }
    }
    this._log("fetch fail " + lastErr + " " + String(url).slice(0, 120));
    return "";
  }

  _rankUrl(p, period, sort) {
    return BASE + PREFIX + "?period=" + encodeURIComponent(period) + "&sort=" + encodeURIComponent(sort) + "&page=" + p;
  }

  /** 列表页：40/页；pagecount=可见分页最大 page=N；空列表→空页（越界页 200 空列表） */
  _pageFromList(html, pg) {
    const p = Number(pg) || 1;
    const cards = parseCards(html);
    if (!cards.length) return this._empty(p);
    let pages = Math.max(1, paginationMax(html));
    if (pages < p) pages = p;
    const out = this.page(cards, p, PAGE_SIZE, pages * PAGE_SIZE);
    out.pagecount = pages;
    return out;
  }

  async _listFromUrl(url, pg) {
    const p = Number(pg) || 1;
    const html = await this.getHtml(url);
    if (!html) return this._empty(p);
    return this._pageFromList(html, p);
  }

  async homeContent() {
    const classes = [
      { type_id: "rank", type_name: "排行榜" },
      { type_id: "latest", type_name: "最新" },
      { type_id: "random", type_name: "隨機" },
    ];
    const filters = {
      rank: [
        {
          name: "時間",
          key: "period",
          value: [
            { n: "24小時", v: "24h" },
            { n: "3天", v: "3d" },
            { n: "1週", v: "7d" },
            { n: "1個月", v: "30d" },
            { n: "熱門上升", v: "trend" },
          ],
        },
        {
          name: "排序",
          key: "sort",
          role: "sort",
          value: [
            { n: "觀看數", v: "view" },
            { n: "下載數", v: "download" },
          ],
        },
      ],
      latest: [],
      random: [],
    };
    return { class: classes, filters: filters, pluginVersion: PLUGIN_VERSION };
  }

  async homeVideoContent() {
    try {
      return await this._listFromUrl(this._rankUrl(1, "24h", "view"), 1);
    } catch (e) {
      this._log("homeVideo error " + String((e && e.message) || e));
      return this._empty(1);
    }
  }

  async categoryContent(tid, pg, filter, extend) {
    try {
      const p = Number(pg) || 1;
      const t = String(tid == null ? "" : tid);
      const ext = extend || {};

      if (t === "rank") {
        const period = PERIODS[ext.period] ? ext.period : "24h";
        const sort = SORTS[ext.sort] ? ext.sort : "view";
        return await this._listFromUrl(this._rankUrl(p, period, sort), p);
      }

      if (t === "latest") {
        return await this._listFromUrl(BASE + PREFIX + "/history?page=" + p, p);
      }

      if (t === "random") {
        if (p > 1) return this._empty(p);
        const html = await this.getHtml(BASE + PREFIX + "/random");
        if (!html) return this._empty(1);
        const cards = parseCards(html);
        if (!cards.length) return this._empty(1);
        const out = this.page(cards, 1, PAGE_SIZE, PAGE_SIZE);
        out.pagecount = 1;
        return out;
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
      const url = BASE + PREFIX + "/search?q=" + encodeURIComponent(kw) + "&page=" + p;
      const html = await this.getHtml(url);
      if (!html) return this._empty(p);
      const cards = parseCards(html);
      if (!cards.length) return this._empty(p);
      const total = searchTotal(html);
      let pages;
      if (total >= 0) pages = total > 0 ? Math.ceil(total / PAGE_SIZE) : 0;
      else pages = Math.max(1, paginationMax(html));
      if (!pages) return this._empty(p);
      if (pages < p) pages = p;
      const out = this.page(cards, p, PAGE_SIZE, total >= 0 ? total : pages * PAGE_SIZE);
      out.pagecount = pages;
      return out;
    } catch (e) {
      this._log("search error " + String((e && e.message) || e));
      return this._empty(p);
    }
  }

  async detailContent(ids) {
    try {
      const first = Array.isArray(ids) ? ids[0] : (ids && typeof ids === "object" ? (ids.vod_id || ids.id) : ids);
      const raw = String(first == null ? "" : first).trim();
      if (!raw) return { list: [] };
      let tweetId = "";
      const m = raw.match(/(?:^|\/)(?:zh-tw\/)?video\/(\d+)/);
      if (m) tweetId = m[1];
      else if (/^\d+$/.test(raw)) tweetId = raw;
      if (!tweetId) {
        this._log("bad detail id " + raw.slice(0, 80));
        return { list: [] };
      }
      const pageUrl = videoUrl(tweetId);
      const html = await this.getHtml(pageUrl);
      if (!html) return { list: [] };
      const d = parseDetail(html, tweetId);
      if (!d.title && !d.hd && !d.desc) return { list: [] };

      // 选集标签用实际分辨率（W×H）；无分辨率才回退 HD/一般/正片
      const playUrl = playUrlOf(d);

      const lines = [];
      if (d.desc) lines.push(d.desc);
      if (d.handle) lines.push("作者：@" + d.handle);

      const item = {
        vod_id: pageUrl,
        vod_name: d.title || "TwiSave " + tweetId,
        vod_pic: d.pic || "",
        vod_content: lines.join("\n"),
        vod_remarks: d.remarks || "",
        added: d.added || "",
        views: d.views || 0,
        rate: 0,
        vod_views: d.views || 0,
        vod_rate: 0,
        downloads: d.downloads || 0,
        gallery: false,
        vod_play_from: "TwiSave",
        vod_play_url: playUrl,
      };

      return { list: [item].concat(d.related.slice(0, 12)) };
    } catch (e) {
      this._log("detail error " + String((e && e.message) || e));
      return { list: [] };
    }
  }

  async playerContent(flag, id) {
    const raw = String(id == null ? "" : id).trim();
    if (!raw) throw new Error("TwiSave: 播放地址为空");
    let u = raw;
    if (u.indexOf("//") === 0) u = "https:" + u;
    if (!/^https?:\/\//i.test(u)) throw new Error("TwiSave: 不是直链播放地址");
    // 视频 CDN 严禁带 TwiSave Referer / Cookie；header 只留 User-Agent
    const header = JSON.stringify({ "User-Agent": UA });
    return { parse: 0, url: u, header: header };
  }
}
