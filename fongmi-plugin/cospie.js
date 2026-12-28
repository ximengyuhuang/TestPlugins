import { Spider, openWeb } from "catvod";

// ============================================================
// Cospie（cospie.xyz）—— 角色扮演 / Cosplay 视频站
// 2026-12-28 站点侦察（真实 HTML + 浏览器）：
//   · 首屏 18+ 门：给任意请求带 Cookie: age_ok=1 即可看真实内容。
//   · 首页 /?q=&sort=&page=N；sort = 空(默认) / latest / most-viewed / longest。
//   · /browse = 分类 162 + 标签 Top30 + 演员 Top30 的目录；各条是 /cat/… /tag/… /actor/…。
//   · /watch/<id>：h1 标题、.kv 五项(时长/播放量/好评率/日期/id)、.chip.c 分类、.chip 标签。
//     播放链接是外站 https://cosxplay.com/embed/<id>（“缓冲播放”）。
//   · /api/related?p=<id> → 相关推荐 HTML（6 条）；不滚屏时页面不直接含。
//   · 列表是无限滚动：HTML 有 #more[data-next]；普通 ?page=N 可直接拿整页。
// 播放：cosxplay embed 有 Cloudflare JS 挑战，QuickJS 直取 403。
//       App 已支持 web:// 交给 WebView 播放 → 这里用 web://<embed URL>，不伪造直链。
// ============================================================

const BASE = "https://cospie.xyz";
const UA = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const PLUGIN_VERSION = "2026-12-28.1";
const PAGE_SIZE = 43;       // 分类/标签页第 1 页的实际条数
const DIR_PAGE_SIZE = 60;
const AGE_COOKIE = "age_ok=1";

const SORTS = [
  { n: "默认", v: "" },
  { n: "最新", v: "latest" },
  { n: "最热", v: "most-viewed" },
  { n: "最长", v: "longest" },
];
const VALID_SORTS = { "": 1, latest: 1, "most-viewed": 1, longest: 1 };

function headers(referer) {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Cookie": AGE_COOKIE,
    "Referer": referer || BASE + "/",
  };
}

function decode(s) {
  return String(s == null ? "" : s)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

function clean(s) {
  return decode(String(s == null ? "" : s).replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ").trim();
}

function abs(u) {
  const s = String(u == null ? "" : u).trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (s.indexOf("//") === 0) return "https:" + s;
  return BASE + (s.charAt(0) === "/" ? s : "/" + s);
}

function countToInt(s) {
  const m = String(s == null ? "" : s).replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*([KkMm万]?)/);
  if (!m) return 0;
  let n = parseFloat(m[1]);
  if (!isFinite(n)) return 0;
  const u = m[2].toLowerCase();
  if (u === "k") n *= 1000;
  else if (u === "m") n *= 1000000;
  else if (u === "万") n *= 10000;
  return Math.round(n);
}

function itemId(u) {
  const m = String(u == null ? "" : u).match(/\/watch\/(\d+)/);
  return m ? m[1] : (/^\d+$/.test(String(u || "").trim()) ? String(u).trim() : "");
}

function hasNext(html) {
  const s = String(html || "");
  return /id="more"[^>]*data-next="\d+"/.test(s) || /下一页\s*→/.test(s);
}

function safeSort(v) {
  const s = String(v == null ? "" : v).trim();
  return VALID_SORTS[s] ? s : "";
}

/** 列表卡：标题 / 封面 / 时长 / 播放量 / 好评率；不造 HD。 */
function parseCards(html) {
  const src = String(html || "");
  const out = [];
  const seen = {};
  const re = /<a\b[^>]*\bclass="[^"]*\bcard\b[^"]*"[^>]*>[\s\S]*?<\/a>/gi;
  let m;
  while ((m = re.exec(src)) !== null) {
    const b = m[0];
    const h = b.match(/\bhref="([^"]+)"/i);
    if (!h) continue;
    const href = decode(h[1]);
    const id = itemId(href);
    if (!id || seen[id]) continue;
    seen[id] = 1;

    const tm = b.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    let title = clean(tm ? tm[1] : "");
    if (!title) title = "cospie #" + id;

    const imgTag = (b.match(/<img\b[^>]*>/i) || [""])[0];
    const im = imgTag.match(/\bdata-src="([^"]+)"/i) || imgTag.match(/\bsrc="([^"]+)"/i);
    const pic = im ? abs(decode(im[1])) : BASE + "/p/" + id + ".jpg";

    const dm = b.match(/<span[^>]*class="[^"]*\bdur\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    let dur = clean(dm ? dm[1] : "");
    if (!/^\d{1,2}:\d{2}(?::\d{2})?$/.test(dur)) dur = "";

    const mm = b.match(/<span[^>]*class="[^"]*\bm\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    const meta = clean(mm ? mm[1] : "");
    let views = 0;
    const vw = meta.match(/([\d.,]+\s*[KkMm万]?)\s*次播放/);
    if (vw) views = countToInt(vw[1]);
    const rateM = meta.match(/(\d{1,3})\s*%/);
    const rate = rateM ? Math.min(100, parseInt(rateM[1], 10)) : 0;

    out.push({
      vod_id: BASE + "/watch/" + id,
      vod_name: title,
      vod_pic: pic,
      vod_remarks: dur,
      views: views,
      rate: rate,
    });
  }
  return out;
}

/** /browse 的目录项 → folder 行，vod_id 形如 cat:/cat/xxx。 */
function parseDirectory(html, kind) {
  const src = String(html || "");
  const out = [];
  const seen = {};
  const re = /<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(src)) !== null) {
    const href = decode(m[1]);
    if (href.indexOf("/" + kind + "/") !== 0) continue;
    const inner = m[2];
    const b = inner.match(/<b[^>]*>([\s\S]*?)<\/b>/i);
    const name = clean(inner.replace(/<b[^>]*>[\s\S]*?<\/b>/i, " "));
    if (!name || seen[href]) continue;
    seen[href] = 1;
    const count = b ? countToInt(clean(b[1])) : 0;
    out.push({
      vod_id: kind + ":" + href,
      vod_name: name,
      vod_pic: "",
      vod_remarks: count > 0 ? count + " 部" : "",
      vod_tag: "folder",
    });
  }
  return out;
}

function chip(id, name) {
  const nm = String(name || "").replace(/[\[\]]/g, " ").trim();
  return '[a=cr:' + JSON.stringify({ id: id }) + "/]" + nm + "[/a]";
}

/**
 * 详情：真实字段只有 h1/.kv/.chip/外站 embed，没有简介正文、没有剧照。
 * 返回 item 供 detailContent 直接放进 list[0]。
 */
function parseDetail(html, pageUrl) {
  const s = String(html || "");
  const id = itemId(pageUrl);
  const tm = s.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  let title = clean(tm ? tm[1] : "");
  if (!title) {
    const t2 = s.match(/<title>([\s\S]*?)<\/title>/i);
    title = clean(t2 ? t2[1] : "");
  }

  let pic = "";
  const pm = s.match(/<div[^>]*class="[^"]*\bplayer\b[^"]*"[^>]*>[\s\S]{0,600}?<img\b[^>]*\bsrc="([^"]+)"/i);
  if (pm) pic = abs(decode(pm[1]));
  if (!pic && id) pic = BASE + "/p/" + id + ".jpg";

  let kvs = [];
  const kvBlock = s.match(/<div[^>]*class="[^"]*\bkv\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  if (kvBlock) {
    const re = /<span[^>]*>([\s\S]*?)<\/span>/gi;
    let m;
    while ((m = re.exec(kvBlock[1])) !== null) {
      const t = clean(m[1]);
      if (t) kvs.push(t);
    }
  }
  let duration = "", viewsText = "", rate = 0, date = "";
  for (const k of kvs) {
    if (!duration && /^\d{1,2}:\d{2}(?::\d{2})?$/.test(k)) duration = k;
    if (!viewsText && /次播放/.test(k)) viewsText = k;
    if (!rate) {
      const rm = k.match(/(\d{1,3})\s*%/);
      if (rm) rate = Math.min(100, parseInt(rm[1], 10));
    }
    if (!date && /^\d{4}-\d{2}-\d{2}$/.test(k)) date = k;
  }
  let views = 0;
  if (viewsText) views = countToInt(viewsText);

  const cat = [];
  const tag = [];
  const seenC = {}, seenT = {};
  const are = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let am;
  while ((am = are.exec(s)) !== null) {
    const attrs = am[1];
    const cls = (attrs.match(/\bclass="([^"]*)"/i) || [])[1] || "";
    if (!/(^|\s)chip(\s|$)/.test(cls)) continue;
    const hrefM = attrs.match(/\bhref="([^"]+)"/i);
    if (!hrefM) continue;
    const href = decode(hrefM[1]);
    const name = clean(am[2]);
    if (!name) continue;
    const isCat = /(^|\s)c(\s|$)/.test(cls);
    const key = isCat ? "cat:" + href : "tag:" + href;
    if (isCat) {
      if (!seenC[key]) { seenC[key] = 1; cat.push({ id: key, name: name }); }
    } else if (href.indexOf("/tag/") === 0) {
      if (!seenT[key]) { seenT[key] = 1; tag.push({ id: key, name: name }); }
    }
  }

  let embed = "";
  const em = s.match(/https?:\/\/[^"'\\\s<>]*cosxplay\.com\/embed\/\d+/i);
  if (em) embed = em[0];
  if (!embed && id) embed = "https://cosxplay.com/embed/" + id;

  const lines = [];
  if (cat.length) lines.push("#分类|" + cat.map((x) => chip(x.id, x.name)).join(" "));
  if (tag.length) lines.push("#标签|" + tag.map((x) => chip(x.id, x.name)).join(" "));

  const remarks = [duration, viewsText, rate > 0 ? rate + "%" : ""].filter(Boolean).join(" · ");
  const url = pageUrl && /^https?:\/\//i.test(pageUrl) ? pageUrl : BASE + "/watch/" + id;
  return {
    vod_id: url,
    vod_name: title || ("cospie #" + id),
    vod_pic: pic,
    vod_content: lines.join("\n"),
    vod_remarks: remarks,
    vod_views: views,
    vod_rate: rate,
    views: views,
    rate: rate,
    added: date,
    gallery: false,
    vod_play_from: "网页播放",
    vod_play_url: "正片$web://" + embed,
    _duration: duration,
    _id: id,
  };
}

function cardFromItem(it) {
  return {
    vod_id: it.vod_id,
    vod_name: it.vod_name,
    vod_pic: it.vod_pic,
    vod_remarks: it._duration || "",
    views: it.views || 0,
    rate: it.rate || 0,
  };
}

function pageHeading(html, kind) {
  const s = String(html || "");
  let name = clean((s.match(/<h2[^>]*class="sec"[^>]*>([\s\S]*?)<\/h2>/i) || [])[1] || "");
  // 搜索页的 h2 把排序标签也串进来了，只取第一段。
  let n = "";
  const cm = s.match(/<div[^>]*class="[^"]*\bcrumb\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  if (cm) {
    const ct = clean(cm[1]);
    const nm = ct.match(/\/\s*([^/]+?)\s*·\s*([\d,]+)\s*部/);
    if (nm) { name = nm[1]; n = nm[2]; }
  }
  if (kind) name = name || "";
  return name + (n ? " · " + n + " 部" : "");
}

export default class Cospie extends Spider {
  constructor() {
    super();
    this._browseHtml = "";
    this._browseAt = 0;
  }

  _log(s) { console.log("[cospie] " + s); }

  async _get(url) {
    const r = await this.net.req(url, { headers: headers(url) });
    const code = Number(r && r.code ? r.code : 0);
    const html = r && r.content != null ? String(r.content) : "";
    if (code !== 200 || !html) throw new Error("HTTP " + code + " " + url);
    return html;
  }

  async _browse() {
    if (this._browseHtml && Date.now() - this._browseAt < 300000) return this._browseHtml;
    const h = await this._get(BASE + "/browse");
    this._browseHtml = h;
    this._browseAt = Date.now();
    return h;
  }

  async _directory(kind, p, title) {
    const html = await this._browse();
    const list = parseDirectory(html, kind);
    const total = list.length;
    const start = (p - 1) * DIR_PAGE_SIZE;
    const slice = start < total ? list.slice(start, start + DIR_PAGE_SIZE) : [];
    const out = this.page(slice, p, DIR_PAGE_SIZE, total);
    out.listTitle = title + " (" + total + ")";
    out.pagecount = Math.max(1, Math.ceil(total / DIR_PAGE_SIZE));
    return out;
  }

  async homeContent() {
    const classes = [
      { type_id: "home", type_name: "首页" },
      { type_id: "cats", type_name: "分类" },
      { type_id: "tags", type_name: "标签" },
      { type_id: "actors", type_name: "演员" },
      { type_id: "web", type_name: "网页" },
    ];
    const filters = {
      home: [{ key: "sort", role: "sort", name: "排序", value: SORTS }],
    };
    return { class: classes, filters: filters, pluginVersion: PLUGIN_VERSION };
  }

  async categoryContent(tid, pg, filter, extend) {
    const p = Math.max(1, Math.floor(Number(pg) || 1));
    const t = String(tid == null ? "" : tid);
    const ex = extend || {};
    try {
      if (t === "web") {
        try { openWeb({ url: BASE + "/" }); } catch (e) { }
        return this.page([], p, PAGE_SIZE, 0);
      }
      if (t === "cats") return await this._directory("cat", p, "分类");
      if (t === "tags") return await this._directory("tag", p, "标签 Top 30");
      if (t === "actors") return await this._directory("actor", p, "演员 Top 30");
      if (t === "search" || t.indexOf("search:") === 0) {
        return await this._search(t === "search" ? "" : t.substring(7), p, ex);
      }

      let url = "";
      let kind = "";
      if (t === "home") {
        url = BASE + "/?q=&sort=" + encodeURIComponent(safeSort(ex.sort)) + "&page=" + p;
      } else if (t.indexOf("cat:") === 0) {
        const path = t.substring(4);
        if (path.indexOf("/cat/") !== 0) return this.page([], p, PAGE_SIZE, 0);
        url = BASE + path + (path.indexOf("?") >= 0 ? "&" : "?") + "page=" + p;
        kind = "cat";
      } else if (t.indexOf("tag:") === 0) {
        const path = t.substring(4);
        if (path.indexOf("/tag/") !== 0) return this.page([], p, PAGE_SIZE, 0);
        url = BASE + path + (path.indexOf("?") >= 0 ? "&" : "?") + "page=" + p;
        kind = "tag";
      } else if (t.indexOf("actor:") === 0) {
        const path = t.substring(6);
        if (path.indexOf("/actor/") !== 0) return this.page([], p, PAGE_SIZE, 0);
        url = BASE + path + (path.indexOf("?") >= 0 ? "&" : "?") + "page=" + p;
        kind = "actor";
      } else {
        this._log("unknown tid " + t.slice(0, 80));
        return this.page([], p, PAGE_SIZE, 0);
      }

      const html = await this._get(url);
      const cards = parseCards(html);
      const more = hasNext(html);
      const total = more ? undefined : (p - 1) * PAGE_SIZE + cards.length;
      const out = this.page(cards, p, PAGE_SIZE, total);
      out.pagecount = more ? p + 1 : p;
      if (kind) out.listTitle = ({ cat: "分类 · ", tag: "标签 · ", actor: "演员 · " }[kind] || "") + pageHeading(html, kind);
      else if (t === "home") out.listTitle = "首页";
      this._log("page tid=" + t.slice(0, 50) + " p=" + p + " cards=" + cards.length + " next=" + more);
      return out;
    } catch (e) {
      this._log("category fail " + String((e && e.message) || e));
      return this.page([], p, PAGE_SIZE, 0);
    }
  }

  async _search(keyword, p, extend) {
    const kw = String(keyword == null ? "" : keyword).trim();
    if (!kw) return this.page([], p, PAGE_SIZE, 0);
    const ex = extend || {};

    // 站点搜索框声明支持「视频 id / 链接」；数字 id 在站内是直接跳到 watch 页面。
    let id = "";
    if (/^\d+$/.test(kw)) id = kw;
    else {
      const lm = kw.match(/^(?:https?:\/\/)?(?:www\.)?cospie\.xyz\/watch\/(\d+)\/?$/i);
      if (lm) id = lm[1];
    }
    if (id) {
      if (p > 1) return this.page([], p, 1, 1);
      const url = BASE + "/watch/" + id;
      const html = await this._get(url);
      const item = parseDetail(html, url);
      const out = this.page([cardFromItem(item)], 1, 1, 1);
      out.pagecount = 1;
      out.listTitle = "视频 id " + id;
      return out;
    }

    const url = BASE + "/?q=" + encodeURIComponent(kw) + "&sort="
      + encodeURIComponent(safeSort(ex.sort)) + "&page=" + p;
    const html = await this._get(url);
    const cards = parseCards(html);
    const more = hasNext(html);
    const out = this.page(cards, p, PAGE_SIZE, more ? undefined : (p - 1) * PAGE_SIZE + cards.length);
    out.pagecount = more ? p + 1 : p;
    out.listTitle = "搜索 · " + kw + (p > 1 ? " · 第 " + p + " 页" : "");
    this._log("search kw=" + kw.slice(0, 40) + " p=" + p + " cards=" + cards.length + " next=" + more);
    return out;
  }

  async searchContent(key, quick, pg) {
    return await this._search(key, Math.max(1, Math.floor(Number(pg) || 1)), {});
  }

  async detailContent(ids) {
    const raw = Array.isArray(ids) ? ids[0] : ids;
    let u = String(raw == null ? "" : raw).trim();
    if (/^\d+$/.test(u)) u = BASE + "/watch/" + u;
    if (!/^https?:\/\//i.test(u)) u = abs(u);
    const id = itemId(u);
    if (!id) return { list: [] };
    try {
      const html = await this._get(u);
      const item = parseDetail(html, u);
      let rel = [];
      try {
        const rh = await this._get(BASE + "/api/related?p=" + encodeURIComponent(id));
        rel = parseCards(rh).filter((c) => itemId(c.vod_id) !== id).slice(0, 12);
      } catch (e) {
        this._log("related fail " + String((e && e.message) || e));
      }
      this._log("detail id=" + id + " recs=" + rel.length + " title=" + item.vod_name.slice(0, 40));
      return { list: [item].concat(rel) };
    } catch (e) {
      this._log("detail fail " + String((e && e.message) || e));
      return { list: [] };
    }
  }

  /** web:// 原样交给 App 的 WebView（cosxplay embed 要跑 Cloudflare JS）。 */
  async playerContent(flag, id, flags) {
    let u = String(id == null ? "" : id).trim();
    if (!u) return { parse: 0, url: "", msg: "没有播放地址" };
    if (u.indexOf("web://") === 0) return { parse: 0, url: u, header: {} };
    if (/^https?:\/\//i.test(u)) return { parse: 0, url: "web://" + u, header: {} };
    if (/^\d+$/.test(u)) return { parse: 0, url: "web://https://cosxplay.com/embed/" + u, header: {} };
    return { parse: 0, url: "", msg: "没有播放地址" };
  }
}
