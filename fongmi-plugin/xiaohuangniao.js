// xiaohuangniao.me（小黄鸟）—— BiliTV / catvod QuickJS 插件
//
// Next.js 站（API 在 /api）：
//   /api/tweet?page=N&limit=16                         全量 API（无筛选；v3 起不单独做 tab）
//   /api/tweet?...&minViewCount=10000&minDuration=180000  站内默认「热门」列表 (679/46页)
//   /api/tweet?...&minDuration=15000                   抖推 (7376/50页，前端只留 video)
//   /api/search/tweets?q=..&page=N&limit=16            搜索
//   /api/requestdb?type=hot-tweets&limit=12|20         首页推荐（数组）
//   /tweets/<tweetId>                                 详情 HTML，数据在 __next_f 的 "tweet":{…}
//   /categories                                         98 个关键词分类（SSR）
//
// 混合站：一条推文 mediaUrls 可以是 photo / video / animated_gif 的任意组合
//   np / nv -> 角标 NP, NV, NP·MV；video 可直接 mp4；photo 走 action("gal|…")。
//   mediaUrls[].url 已是最高码率 mp4；poster 在 extendedEntities.media[i].media_url_https。

import { Spider, openWeb } from "catvod";

const BASE = "https://xiaohuangniao.me";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAGE_SIZE = 16;
let SPIDER = null;                 // init() 里指向本实例，供卡片图 URL 使用 App 的本地代理
const FALLBACK_ICON = BASE + "/favicon-256x256.png";

/**
 * 封面兜底：原 pbs 图（很多已 403/404）→ 作者头像 → 站点图标。
 * 走 App 本地 proxyUrl，由插件 proxy(params) 用 this.net.stream 实际拉流；
 * 这样 403 的媒体封面能在图片加载时自动换成头像，不用先做 HEAD（16 个 HEAD 会卡 0.5~5s）。
 * App 不可用 proxyUrl 时退回原地址（测试/其它宿主）。
 */
function coverUrl(raw, avatar) {
  const u = String(raw || "");
  if (!u) return "";
  try {
    if (SPIDER && SPIDER.proxyUrl) {
      return SPIDER.proxyUrl({ u: u, a: String(avatar || ""), z: FALLBACK_ICON, m: "xhimg" });
    }
  } catch (e) { }
  return u;
}

function hdrs(ref) {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/json,application/xml;q=0.9,*/*;q=0.8",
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

function clean(s) {
  return decode(String(s || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function textOf(t) {
  return decode(String((t && t.text) || "")).replace(/\r/g, "").trim();
}

function titleOf(t) {
  let s = textOf(t).replace(/\s+/g, " ").trim();
  if (!s) {
    const a = (t && t.author) || {};
    s = a.name ? a.name + (a.userName ? " (@" + a.userName + ")" : "") : "tweet " + ((t && t.tweetId) || "");
  }
  if (s.length > 100) s = s.substring(0, 98) + "…";
  return s;
}

function dateOf(t) {
  const d = String((t && t.tweetCreatedAt) || "");
  return d && d.length >= 10 ? d.substring(0, 10) : "";
}

function metaOf(t) {
  const a = (t && t.author) || {};
  const parts = [];
  if (a.userName) parts.push("@" + a.userName);
  const d = dateOf(t);
  if (d) parts.push(d.substring(5));
  return parts.join(" · ");
}

function fmtCount(n) {
  n = Number(n) || 0;
  if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, "") + "亿";
  if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, "") + "万";
  return String(n);
}

function fmtDuration(ms) {
  const total = Math.round((Number(ms) || 0) / 1000);
  if (total <= 0) return "";
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const p2 = (x) => (x < 10 ? "0" : "") + x;
  return (h > 0 ? h + ":" + p2(m) : String(m)) + ":" + p2(s);
}

function tweetUrl(t) {
  return BASE + "/tweets/" + String((t && t.tweetId) || "");
}

function tweetIdFrom(raw) {
  const s = String(raw || "");
  const m = s.match(/\/tweets\/(\d+)/) || s.match(/^(\d{6,})/) || s.match(/[?&]tweetId=(\d+)/);
  return m ? m[1] : "";
}

function bestVideo(e) {
  const vs = (e && e.video_info && Array.isArray(e.video_info.variants)) ? e.video_info.variants : [];
  let best = "", br = -1, m3u8 = "";
  for (const v of vs) {
    const u = String((v && v.url) || "");
    if (!u) continue;
    if (/\.m3u8/i.test(u) && !m3u8) m3u8 = u;
    if (/\.mp4/i.test(u)) {
      const b = Number(v.bitrate) || 0;
      if (b > br) { br = b; best = u; }
    }
  }
  return best || m3u8;
}

/** 统一 mediaUrls + extendedEntities 为 [{type,url,poster,width,height,duration}] */
function mediaOf(t) {
  const out = [];
  const seen = {};
  const arr = (t && Array.isArray(t.mediaUrls)) ? t.mediaUrls : [];
  const ex = (t && t.extendedEntities && Array.isArray(t.extendedEntities.media)) ? t.extendedEntities.media : [];

  for (let i = 0; i < arr.length; i++) {
    const m = arr[i] || {};
    let type = String(m.type || "photo");
    const e = ex[i] || {};
    let url = String(m.url || "");
    if (!url) url = type === "photo"
      ? String(e.media_url_https || e.media_url || e.url || "")
      : (bestVideo(e) || "");
    if (!url) continue;
    if (type === "animated_gif") type = "video";
    let poster = type === "photo" ? url : String(e.media_url_https || e.media_url || e.preview_image_url || "");
    const key = type + "|" + url;
    if (seen[key]) continue;
    seen[key] = 1;
    out.push({ type, url, poster, width: Number(m.width) || 0, height: Number(m.height) || 0, duration: Number(m.duration) || 0 });
  }

  if (!out.length && ex.length) {
    for (const e of ex) {
      if (!e) continue;
      let type = String(e.type || "photo");
      let url = type === "photo" ? String(e.media_url_https || e.media_url || e.url || "") : bestVideo(e);
      if (!url) continue;
      if (type === "animated_gif") type = "video";
      const key = type + "|" + url;
      if (seen[key]) continue;
      seen[key] = 1;
      const large = (e.sizes && e.sizes.large) || {};
      out.push({
        type, url,
        poster: String(e.media_url_https || e.media_url || e.preview_image_url || url),
        width: Number(large.w) || 0, height: Number(large.h) || 0,
        duration: Number(e.video_info && e.video_info.duration_millis) || 0,
      });
    }
  }
  return out;
}

function statsOf(t) {
  const media = mediaOf(t);
  let p = 0, v = 0, dur = 0;
  for (const m of media) {
    if (m.type === "photo") p++;
    else { v++; if (!dur) dur = m.duration; }
  }
  let badge = "";
  if (p > 0 && v > 0) badge = p + "P·" + v + "V";
  else if (p > 0) badge = p + "P";
  else if (v === 1 && dur > 0) badge = fmtDuration(dur);
  else if (v > 0) badge = v + "V";
  const kind = p > 0 ? (v > 0 ? "mixed" : "gallery") : (v > 0 ? "video" : "");
  let pic = "";
  const f = media[0];
  if (f) pic = f.type === "photo" ? f.url : (f.poster || "");
  if (!pic) {
    for (const m of media) if (m.type === "video" && m.poster) { pic = m.poster; break; }
  }
  let ratio = 0;
  if (f && f.width > 0 && f.height > 0) {
    const r = Math.round((f.width / f.height) * 1000) / 1000;
    if (r > 0.2 && r < 3.5) ratio = r;
  }
  return { media, p, v, dur, badge, kind, pic, ratio };
}

function cardOf(t) {
  const st = statsOf(t);
  const c = {
    vod_id: tweetUrl(t),
    vod_name: titleOf(t),
    vod_pic: coverUrl(st.pic, (t && t.author && t.author.profilePicture) || ""),
    vod_remarks: st.badge,
  };
  if (st.kind) c.vod_type = st.kind;
  if (st.ratio) c.vod_ratio = st.ratio;
  if (Number(t && t.viewCount) > 0) c.views = Number(t.viewCount);
  const meta = metaOf(t);
  if (meta) c.vod_meta = meta;
  // 2026-12-20：短视频流要用的作者/头像（v4；其它站不读也不影响）
  const au = (t && t.author) || {};
  if (au.name) c.vod_author = String(au.name);
  if (au.userName) c.vod_author_id = String(au.userName);
  if (au.profilePicture) c.vod_avatar = coverUrl(au.profilePicture, "");
  return c;
}

function detailOf(t) {
  const st = statsOf(t);
  const c = cardOf(t);
  const a = (t && t.author) || {};
  const lines = [];
  if (a.name) lines.push("作者：" + a.name + (a.userName ? " (@" + a.userName + ")" : ""));
  const d = String((t && t.tweetCreatedAt) || "");
  if (d) lines.push("时间：" + d.substring(0, 16).replace("T", " "));
  const stt = [];
  if (Number(t && t.viewCount) > 0) stt.push("观看 " + fmtCount(t.viewCount));
  if (Number(t && t.likeCount) > 0) stt.push("赞 " + fmtCount(t.likeCount));
  if (Number(t && t.retweetCount) > 0) stt.push("转 " + fmtCount(t.retweetCount));
  if (stt.length) lines.push(stt.join(" · "));
  const body = textOf(t);
  if (body) { if (lines.length) lines.push(""); lines.push(body); }

  const item = Object.assign({}, c, {
    gallery: st.p > 0,
    vod_content: lines.join("\n"),
  });
  const vids = st.media.filter((m) => m.type !== "photo");
  if (vids.length) {
    item.vod_play_from = "视频";
    item.vod_play_url = vids.map((m, i) => "视频" + (i + 1) + "$" + m.url).join("#");
  } else {
    item.vod_play_from = "网页查看";
    item.vod_play_url = "网页查看$web://" + tweetUrl(t);
  }
  return item;
}

/** Next.js RSC 流：self.__next_f.push([1,"..."]) → 拼回 payload 文本 */
function rscPayload(html) {
  const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  let m;
  const parts = [];
  const src = String(html || "");
  while ((m = re.exec(src)) !== null) {
    try { parts.push(JSON.parse(m[1])); } catch (e) { }
  }
  return parts.join("");
}

/** 详情 HTML → tweet 对象（payload 里 `"tweet":{...}`，花括号配对） */
function extractTweet(html) {
  const p = rscPayload(html);
  let from = 0;
  let k;
  while ((k = p.indexOf('"tweet":{', from)) >= 0) {
    const start = k + 8;
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = start; i < p.length; i++) {
      const ch = p[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    if (end > 0) {
      try {
        const t = JSON.parse(p.slice(start, end));
        if (t && t.tweetId) return t;
      } catch (e) { }
    }
    from = start + 1;
  }
  return null;
}

/** /categories SSR：<button class="group relative…"> → name(alt)/热度/封面 */
function parseCategories(html) {
  const out = [];
  const seen = {};
  const blocks = String(html || "").match(/<button[^>]*class="group relative[^"]*"[\s\S]*?<\/button>/g) || [];
  for (const b of blocks) {
    const nm = b.match(/<img[^>]*\balt="([^"]*)"/) || b.match(/<p[^>]*class="[^"]*text-white[^"]*"[^>]*>([^<]+)<\/p>/);
    let name = nm ? clean(decode(nm[1])) : "";
    if (!name || seen[name]) continue;
    seen[name] = 1;
    const cm = b.match(/([\d,]+)(?:<!--\s*-->)?\s*热度/);
    const picm = b.match(/<img[^>]*\bsrc="([^"]+)"/);
    out.push({ name, count: cm ? cm[1].replace(/,/g, "") + " 热度" : "", pic: picm ? decode(picm[1]) : "" });
  }
  return out;
}

export default class XiaoHuangNiao extends Spider {
  init() {
    this.tweetCache = {};
    this.catCache = null;
    SPIDER = this;
  }

  async getJson(path) {
    try {
      const r = await this.net.req(BASE + path, { headers: hdrs(BASE + "/") });
      if (!r || Number(r.code) !== 200) return null;
      const j = JSON.parse(r.content);
      if (j && j.success === false) return null;
      return j;
    } catch (e) { return null; }
  }

  remember(tweets) {
    this.tweetCache = this.tweetCache || {};
    for (const t of tweets || []) if (t && t.tweetId) this.tweetCache[String(t.tweetId)] = t;
  }

  async loadTweet(id) {
    this.tweetCache = this.tweetCache || {};
    if (this.tweetCache[id]) return this.tweetCache[id];
    let html = "";
    try {
      const r = await this.net.req(BASE + "/tweets/" + encodeURIComponent(id), { headers: hdrs(BASE + "/") });
      if (r && Number(r.code) === 200) html = r.content;
    } catch (e) { html = ""; }
    if (!html) return null;
    const t = extractTweet(html);
    if (t) this.tweetCache[id] = t;
    return t;
  }

  /** JSON data -> page()；totalPages 由 API 自己给（如无筛选 API 50，热门 46），不要拿 total/16 算 */
  pageFrom(res, page, videoOnly) {
    if (!res || !res.success || !res.data) return this.page([], page, PAGE_SIZE, 0);
    const d = res.data;
    const tw = Array.isArray(d.tweets) ? d.tweets : [];
    this.remember(tw);
    let cards = tw.map(cardOf);
    if (videoOnly) cards = cards.filter((c) => c.vod_type === "video" || c.vod_type === "mixed");
    const total = Number(d.total) || cards.length;
    let pages = Number(d.totalPages) || Math.ceil(total / PAGE_SIZE) || 1;
    if (pages < 1) pages = 1;
    const out = this.page(cards, page, PAGE_SIZE, pages * PAGE_SIZE);
    out.pagecount = pages;
    out.total = total;
    return out;
  }

  async listTweets(path, page, videoOnly) {
    const sep = path.indexOf("?") >= 0 ? "&" : "?";
    const res = await this.getJson(path + sep + "page=" + page + "&limit=" + PAGE_SIZE);
    return this.pageFrom(res, page, videoOnly);
  }

  async searchTweets(q, page) {
    const res = await this.getJson("/api/search/tweets?q=" + encodeURIComponent(q) + "&page=" + page + "&limit=" + PAGE_SIZE);
    return this.pageFrom(res, page, false);
  }

  async listHot(page) {
    const res = await this.getJson("/api/requestdb?type=hot-tweets&limit=20");
    if (!res || !res.success) return this.page([], page, PAGE_SIZE, 0);
    let arr = Array.isArray(res.data) ? res.data : (res.data && res.data.tweets) || [];
    this.remember(arr);
    const cards = arr.map(cardOf);
    const from = (page - 1) * PAGE_SIZE;
    return this.page(cards.slice(from, from + PAGE_SIZE), page, PAGE_SIZE, cards.length);
  }

  async loadCategories() {
    if (this.catCache) return this.catCache;
    let html = "";
    try {
      const r = await this.net.req(BASE + "/categories", { headers: hdrs(BASE + "/") });
      if (r && Number(r.code) === 200) html = r.content;
    } catch (e) { html = ""; }
    const cats = parseCategories(html);
    if (cats.length) this.catCache = cats;
    return cats;
  }

  async listCategories() {
    const cats = await this.loadCategories();
    const rows = cats.map((c) => ({
      vod_id: "kw:" + c.name,
      vod_name: c.name,
      vod_pic: c.pic,
      vod_remarks: c.count || "",
      vod_tag: "folder",
    }));
    const out = this.page(rows, 1, rows.length || PAGE_SIZE, rows.length);
    out.listTitle = "内容分类";
    return out;
  }

  async homeContent() {
    SPIDER = this;
    // 与站点实际 tab 一致：推荐(首页 hot-tweets) / 热门(/tweets 默认过滤) / 抖推 / 分类；web 隐藏供长按
    return {
      class: [
        { type_id: "rec", type_name: "推荐" },
        { type_id: "hot", type_name: "热门" },
        { type_id: "tiktok", type_name: "抖推" },
        { type_id: "cats", type_name: "分类" },
        { type_id: "web", type_name: "网页" },
      ],
      filters: {},
    };
  }

  async categoryContent(tid, pg, filter, extend) {
    const t = String(tid || "hot");
    const p = Number(pg) || 1;
    if (t === "web") {
      try { openWeb({ url: BASE + "/" }); } catch (e) { }
      return this.page([], 1, PAGE_SIZE, 0);
    }
    if (t === "cats") return this.listCategories();
    if (t.indexOf("kw:") === 0) return this.searchTweets(t.substring(3), p);
    if (t === "rec" || t === "recommend") return this.listHot(p);
    if (t === "tiktok") return this.listTweets("/api/tweet?minDuration=15000", p, true);
    if (t === "hot") return this.listTweets("/api/tweet?minViewCount=10000&minDuration=180000", p, false);
    // v3：删掉自加的「全部」tab；旧缓存 all/new/latest / 未知 tid 一律回站内 /tweets 默认「热门」
    return this.listTweets("/api/tweet?minViewCount=10000&minDuration=180000", p, false);
  }

  async detailContent(ids) {
    const raw = String((ids && ids[0]) || "");
    const id = tweetIdFrom(raw);
    if (!id) return { list: [] };
    let t = (this.tweetCache || {})[id];
    if (!t) t = await this.loadTweet(id);
    if (!t) return { list: [] };
    return { list: [detailOf(t)] };
  }

  async action(op) {
    const s = String(op || "");
    if (!s) return [];
    if (s.indexOf("gal|") === 0) {
      const id = tweetIdFrom(s.substring(4));
      if (!id) return { list: [] };
      let t = (this.tweetCache || {})[id];
      if (!t) t = await this.loadTweet(id);
      if (!t) return { list: [] };
      const photos = mediaOf(t).filter((m) => m.type === "photo");
      const avatar = (t.author && t.author.profilePicture) || "";
      return { list: photos.map((m) => ({ url: coverUrl(m.url, avatar) })) };
    }
    if (s === "side|") {
      const cats = await this.loadCategories();
      return { groups: [{ name: "内容分类", items: cats.map((c) => ({ name: c.name, count: c.count || "", id: "kw:" + c.name })) }] };
    }
    return [];
  }

  async playerContent(flag, id) {
    const raw = String(id || "");
    const header = { "User-Agent": UA, "Referer": "https://x.com/" };
    if (/^https?:\/\//i.test(raw) && /\.(?:m3u8|mp4|webm)(?:[?#]|$)/i.test(raw)) {
      return { parse: /\.m3u8/i.test(raw) ? 1 : 0, url: raw, header: header };
    }
    const tid = tweetIdFrom(raw);
    let t = tid ? (this.tweetCache || {})[tid] : null;
    if (!t && tid) t = await this.loadTweet(tid);
    const st = t ? statsOf(t) : null;
    const v = st ? st.media.find((m) => m.type !== "photo") : null;
    if (!v || !v.url) throw new Error("没找到视频");
    return { parse: /\.m3u8/i.test(v.url) ? 1 : 0, url: v.url, header: header };
  }

  /** App 本地图片代理：pbs 原图 403/404 时依次试作者头像、站点图标；成功返回图片 stream。 */
  async proxy(params) {
    try {
      const p = params || {};
      const cand = [];
      const add = (x) => { const u = String(x || ""); if (u && cand.indexOf(u) < 0) cand.push(u); };
      add(p.u);
      add(p.a);
      add(p.z);
      const h = {
        "User-Agent": UA,
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      };
      for (const u of cand) {
        if (!/^https?:\/\//i.test(u)) continue;
        try {
          const r = await this.net.stream(u, { headers: h });
          if (r && r.code >= 200 && r.code < 300 && r.stream) {
            return [200, r.contentType || "image/jpeg", r.stream];
          }
        } catch (e) { }
      }
      return [502, "text/plain", "image upstream failed"];
    } catch (e) {
      return [502, "text/plain", "image proxy error"];
    }
  }

  async searchContent(key, quick, pg) {
    const k = String(key || "").trim();
    const p = Number(pg) || 1;
    if (!k) return this.page([], p, PAGE_SIZE, 0);
    return this.searchTweets(k, p);
  }
}
