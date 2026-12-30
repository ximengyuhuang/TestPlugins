// Iwara（www.iwara.tv）—— BiliTV / catvod QuickJS 插件
//
// 站类型：视频站（Iwara 另有 Images；本插件先做 Videos 主链路）
// 数据面：api.iwara.tv（JSON API）；页面本身是 SPA，不需要抓 HTML。
//   /videos?page=N&sort=latest|trending|views|likes   （page 从 0 开始）
//   /search?query=...&type=videos&page=N
//   /video/{id}                 详情 / 文件 / user / tags
//   /video/{id}/related         相关推荐
//   /video/{id} 的 fileUrl 需带 X-Version: SHA1(fileId + "_" + expires + "_" + 固定盐) 才返回完整档位
//
// 所有请求带 Referer https://www.iwara.tv/ 与 X-Site: www.iwara.tv；API 免登录。
import { Spider, openWeb } from "catvod";

const BASE = "https://www.iwara.tv";
const API = "https://api.iwara.tv";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TAG = "[iwara]";
const PAGE_SIZE = 32;
const PLUGIN_VERSION = "2026-12-31.2";
const FILE_VERSION_SALT = "mSvL05GfEmeEmsEYfGCnVpEjYgTJraJN";

function headers(ref) {
  return {
    "User-Agent": UA,
    "Accept": "application/json",
    "Referer": ref || (BASE + "/"),
    "X-Site": "www.iwara.tv",
  };
}

function videoIdOf(v) {
  let s = String(v == null ? "" : v).trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) {
    const m = s.match(/\/video\/([A-Za-z0-9]+)/);
    if (m) return m[1];
  }
  if (s.indexOf("/video/") >= 0) {
    const m = s.match(/\/video\/([A-Za-z0-9]+)/);
    if (m) return m[1];
  }
  return s.split(/[?#]/)[0].replace(/\/+$/, "").split("/").pop();
}

function fmtDur(sec) {
  const n = Math.max(0, Math.floor(Number(sec) || 0));
  if (!n) return "";
  const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), s = n % 60;
  const ss = s < 10 ? "0" + s : "" + s;
  return (h > 0 ? h + ":" + (m < 10 ? "0" + m : m) : "" + m) + ":" + ss;
}

function shortAgo(iso) {
  const t = Date.parse(String(iso || ""));
  if (!t) return "";
  let d = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (d < 60) return "刚刚";
  if (d < 3600) return Math.floor(d / 60) + "分钟前";
  if (d < 86400) return Math.floor(d / 3600) + "小时前";
  if (d < 2592000) return Math.floor(d / 86400) + "天前";
  if (d < 31536000) return Math.floor(d / 2592000) + "个月前";
  return Math.floor(d / 31536000) + "年前";
}

function fmtCount(n) {
  n = Number(n) || 0;
  if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, "") + "亿";
  if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, "") + "万";
  return String(n);
}

function thumbOf(v) {
  if (!v || !v.file || !v.file.id) return "";
  const idx = (v.thumbnail == null ? 0 : v.thumbnail);
  // v2：Iwara 的缩略图文件名是两位零填充（thumbnail-02.jpg）；之前 thumbnail-2.jpg 会返回默认占位图。
  const nn = (Number(idx) < 10 ? "0" : "") + idx;
  return "https://i.iwara.tv/image/thumbnail/" + v.file.id + "/thumbnail-" + nn + ".jpg";
}

/** 纯 JS SHA1（QuickJS 没有 crypto.subtle）；输入都是 ASCII 的 id/expires/salt。 */
function sha1(s) {
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xC0 | (c >> 6), 0x80 | (c & 63));
    else bytes.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const hi = Math.floor(bitLen / 4294967296), lo = bitLen >>> 0;
  bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255);
  bytes.push((lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
  let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
  const w = new Array(80);
  for (let i = 0; i < bytes.length; i += 64) {
    for (let j = 0; j < 16; j++) {
      const k = i + j * 4;
      w[j] = ((bytes[k] << 24) | (bytes[k + 1] << 16) | (bytes[k + 2] << 8) | bytes[k + 3]) | 0;
    }
    for (let j = 16; j < 80; j++) {
      const x = w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16];
      w[j] = (x << 1) | (x >>> 31);
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let j = 0; j < 80; j++) {
      let f, k;
      if (j < 20) { f = (b & c) | ((~b) & d); k = 0x5A827999; }
      else if (j < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
      else if (j < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
      else { f = b ^ c ^ d; k = 0xCA62C1D6; }
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[j]) | 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
  }
  function hex(x) {
    let s = (x >>> 0).toString(16);
    while (s.length < 8) s = "0" + s;
    return s;
  }
  return hex(h0) + hex(h1) + hex(h2) + hex(h3) + hex(h4);
}

export default class Iwara extends Spider {
  init(ext) {}

  async _json(url, ref) {
    try {
      const r = await this.net.req(url, { headers: headers(ref) });
      if (!r || r.code !== 200 || !r.content) {
        console.log(TAG + " req code=" + (r ? r.code : 0) + " " + String(url).substring(0, 80));
        return null;
      }
      return JSON.parse(r.content);
    } catch (e) {
      console.log(TAG + " req fail " + String(url).substring(0, 80) + " " + e);
      return null;
    }
  }

  _card(v) {
    if (!v || !v.id) return null;
    const f = v.file || {};
    const dur = fmtDur(f.duration);
    return {
      vod_id: BASE + "/video/" + v.id,
      vod_name: String(v.title || v.id),
      vod_pic: thumbOf(v),
      vod_remarks: dur,
      views: Number(v.numViews) || 0,
      rate: 0,
      added: shortAgo(v.createdAt),
    };
  }

  _cards(results) {
    const out = [];
    for (const v of (results || [])) {
      if (!v || !v.id || !v.file) continue;
      const c = this._card(v);
      if (c) out.push(c);
    }
    return out;
  }

  _pageOf(data, p) {
    const results = (data && data.results) || [];
    const cards = this._cards(results);
    const lim = Math.max(1, Number(data && data.limit) || PAGE_SIZE);
    const out = this.page(cards, p, lim, Math.max(0, cards.length));
    out.pagecount = results.length >= lim ? p + 1 : p;   // videos 的 count 不是真实总数；按是否满页给下一页
    if (data && data.count && data.count > 0) out.total = Number(data.count) || 0;
    return out;
  }

  async homeContent() {
    return {
      class: [
        { type_id: "latest", type_name: "最新" },
        { type_id: "trending", type_name: "趋势" },
        { type_id: "views", type_name: "最多观看" },
        { type_id: "likes", type_name: "最多点赞" },
      ],
      filters: {},
      pluginVersion: PLUGIN_VERSION,
    };
  }

  async categoryContent(tid, pg, filter, extend) {
    let p = Math.max(1, parseInt(pg, 10) || 1);
    let t = String(tid == null ? "" : tid);
    if (t === "web") { try { openWeb({ url: BASE + "/" }); } catch (e) {} return this.page([], p, PAGE_SIZE, 0); }
    if (t.indexOf("search:") === 0) {
      const kw = t.substring(7);
      if (!kw) return this.categoryContent("latest", pg, filter, extend);
      const data = await this._json(API + "/search?query=" + encodeURIComponent(kw)
        + "&type=videos&page=" + (p - 1));
      return this._pageOf(data, p);
    }
    const sort = (t === "trending" || t === "views" || t === "likes") ? t : "latest";
    const data = await this._json(API + "/videos?page=" + (p - 1) + "&sort=" + sort);
    console.log(TAG + " list sort=" + sort + " p=" + p + " n=" + (data && data.results ? data.results.length : 0));
    return this._pageOf(data, p);
  }

  async searchContent(key, quick, pg) {
    return this.categoryContent("search:" + (key == null ? "" : String(key)), pg, quick, {});
  }

  async detailContent(ids) {
    const id = videoIdOf(ids && ids[0]);
    if (!id) return { list: [] };
    const v = await this._json(API + "/video/" + encodeURIComponent(id));
    if (!v || !v.id) return { list: [] };
    const imgs = [];
    const c = this._card(v) || {};
    const line = [];
    if (v.body) line.push(String(v.body).trim());
    const u = v.user || {};
    const uname = u.name || u.username || "";
    if (uname) line.push("上传者: " + uname + (u.username ? " (@" + u.username + ")" : ""));
    const tg = (v.tags || []).map((x) => x && x.id).filter(Boolean);
    if (tg.length) line.push("标签: " + tg.map((x) => "#" + String(x).replace(/_/g, " ")).join(" "));
    if (v.rating) line.push("分级: " + v.rating);
    const meta = [];
    if (v.file && v.file.duration) meta.push(fmtDur(v.file.duration));
    meta.push(fmtCount(v.numViews) + " 次观看");
    if (v.numLikes) meta.push(fmtCount(v.numLikes) + " 喜欢");
    c.vod_remarks = meta.join(" · ");
    c.vod_content = line.join("\n");
    c.vod_play_from = "Iwara";
    c.vod_play_url = "正片$" + v.id;
    const list = [c];
    const rel = await this._json(API + "/video/" + encodeURIComponent(id) + "/related");
    for (const r of ((rel && rel.results) || [])) {
      if (!r || !r.id || r.id === v.id || !r.file) continue;
      const rc = this._card(r);
      if (rc) list.push(rc);
    }
    return { list };
  }

  async _qualityList(v) {
    if (!v || !v.fileUrl) return { current: 0, list: [] };
    const fu = String(v.fileUrl);
    const fm = fu.match(/\/file\/([^/?]+)/);
    const em = fu.match(/[?&]expires=(\d+)/);
    const fid = fm ? fm[1] : ((v.file && v.file.id) || "");
    if (!fid || !em) return { current: 0, list: [] };
    const xv = sha1(fid + "_" + em[1] + "_" + FILE_VERSION_SALT);
    let arr = null;
    try {
      const r = await this.net.req(fu, {
        headers: Object.assign(headers(BASE + "/"), { "X-Version": xv }),
      });
      if (!r || r.code !== 200 || !r.content) {
        console.log(TAG + " fileUrl code=" + (r ? r.code : 0));
        return { current: 0, list: [] };
      }
      arr = JSON.parse(r.content);
    } catch (e) {
      console.log(TAG + " fileUrl fail " + e);
      return { current: 0, list: [] };
    }
    if (!Array.isArray(arr)) return { current: 0, list: [] };
    const out = [];
    const seen = {};
    for (const f of arr) {
      const nm = String((f && f.name) || "").trim();
      let q = 0;
      if (/^\d+$/.test(nm)) q = parseInt(nm, 10);
      else if (/^source$/i.test(nm)) {
        const w = Number(v.file && v.file.width) || 0, h = Number(v.file && v.file.height) || 0;
        q = Math.round(Math.min(w, h) || Math.max(w, h) || 1080);
      }
      if (!q) continue;   // preview 等非正片档不参与
      const view = f && f.src && f.src.view ? String(f.src.view) : "";
      if (!view) continue;
      const url = view.indexOf("//") === 0 ? "https:" + view : view;
      if (seen[url]) continue;
      seen[url] = 1;
      out.push({ q: q, url: url });
    }
    out.sort((a, b) => b.q - a.q);
    let pick = null;
    for (const q of [720, 540, 480, 360]) {
      pick = out.find((x) => x.q === q) || null;
      if (pick) break;
    }
    if (!pick && out.length) pick = out[0];
    return { current: pick ? pick.q : 0, list: out };
  }

  async playerContent(flag, id) {
    const vid = videoIdOf(id);
    if (!vid) throw new Error("Iwara 缺少视频 id");
    const v = await this._json(API + "/video/" + encodeURIComponent(vid));
    if (!v || !v.id) throw new Error("Iwara 详情打不开");
    if (!v.fileUrl) throw new Error("Iwara 没有播放地址");
    const qual = await this._qualityList(v);
    if (!qual.list.length) throw new Error("Iwara 没有可播放清晰度");
    let pick = qual.list.find((x) => x.q === qual.current) || qual.list[0];
    return {
      parse: 0,
      url: pick.url,
      header: {
        "User-Agent": UA,
        "Referer": BASE + "/",
        "X-Site": "www.iwara.tv",
      },
      format: "mp4",
      quality: { current: qual.current, list: qual.list },
    };
  }

  async action(op) {
    return { groups: [] };
  }
}
