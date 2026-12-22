// CosXive（cosxive.net）—— BiliTV / FongMi TVBox QuickJS 插件
//
// 站点：Vite + TanStack SPA，页面数据源为只读 JSON API（无需 Cookie/年龄门/登录）。
// API（Accept: application/json；仅 GET）：
//   /api/adult/snapshots/post/ranking?period=24h|3d|7d&media=all|image|video
//   /api/adult/snapshots/post/trend?media=...
//   /api/adult/snapshots/post/new?media=...
//   /api/adult/cosplayers                          （目录 groups[{cosplayer,posts}]）
//   /api/adult/cosplayers/<slug>?media=...         （profile.posts 缺 cosplayer 身份，需注入）
//   /api/adult/media/<encodeURIComponent(mediaId)> （详情，返回整帖所有 media）
//
// 要点（2026-12-23 侦查，见 D:\AI\temp\cosxive-scout\report.md）：
//   * snapshots 无 page/cursor/total；full 请求不带 initial=1；不传 sort；Trend/New 不能带 period/sort。
//     每个 view+period+media 的返回列表是独立的（image/video 不是 all 的本地筛选子集），必须分别请求，
//     随后在插件内按 50 张卡片本地分页（缓存 5 分钟）。
//   * 帖子里所有 image 合成一张图集卡（media id 取首图），每个 video / animated-gif 各一张卡；
//     按 post.media 原顺序在首图位置发图卡一次。media=image 只出图卡，video 只出视频/GIF 卡，all 都出。
//   * 无标题/正文：卡片名用 cosplayerDisplayName（缺则 username/slug），vod_meta="@"+username；
//     无浏览数 → views=0；rate=0。vod_id 必须是 media.id（带冒号），不是 post.id。
//   * 播放：video/gif 的 sourceUrl 原样保留（含 ?tag=xx）；playerContent 直链只带 UA，绝无 Referer/Cookie。
//   * 图集：action("gal|<mediaId>") 重新拉详情，返回该帖所有 image 的 sourceUrl。
//   * 无全站/帖子搜索；searchContent 返回空并记日志（不伪造帖子搜索）。

import { Spider, openWeb } from "catvod";

const BASE = "https://cosxive.net";
const API = BASE + "/api/adult";
const UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const PLUGIN_VERSION = "2026-12-23.1";
const PAGE_SIZE = 50;
const CACHE_TTL = 300000;
const REQ_TIMEOUT = 12000;
const TOTAL_BUDGET = 15000;
const RETRY_WAIT = 300;

const PERIODS = ["24h", "3d", "7d"];
const MEDIAS = ["all", "image", "video"];

function apiHeaders() {
  return {
    "Accept": "application/json",
    "User-Agent": UA,
  };
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function normPeriod(v) {
  const s = String(v == null ? "" : v);
  return PERIODS.indexOf(s) >= 0 ? s : "24h";
}

function normMedia(v) {
  const s = String(v == null ? "" : v);
  return MEDIAS.indexOf(s) >= 0 ? s : "all";
}

function isPlayable(m) {
  return !!m && (m.mediaType === "video" || m.mediaType === "animated-gif");
}

function dimsOf(m) {
  const w = Number(m && m.width);
  const h = Number(m && m.height);
  if (!isFinite(w) || !isFinite(h) || w <= 0 || h <= 0) return "";
  return Math.round(w) + "\u00d7" + Math.round(h);
}

function mediaStats(media) {
  let images = 0;
  let videos = 0;
  const list = Array.isArray(media) ? media : [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m) continue;
    if (m.mediaType === "image") images++;
    else if (isPlayable(m)) videos++;
  }
  return { images: images, videos: videos };
}

/** 列表卡片：一次构造（图集卡 / 视频卡 / GIF 卡） */
function makeCard(post, primary, kind, remark) {
  const username = String((post && post.cosplayerUsername) || "").replace(/^@/, "");
  let name = "";
  if (post) name = post.cosplayerDisplayName || post.cosplayerUsername || post.cosplayerSlug || "";
  if (!name) name = "CosXive";
  const card = {
    vod_id: String((primary && primary.id) || ""),
    vod_name: String(name),
    vod_pic: String((primary && (primary.thumbnailUrl || primary.sourceUrl)) || ""),
    vod_remarks: remark,
    vod_type: kind === "gallery" ? "gallery" : "video",
    views: 0,
    rate: 0,
  };
  if (username) card.vod_meta = "@" + username;
  return card;
}

/**
 * 按站点规则拆卡：
 *   - 所有 image 合成一张图集卡（在 post.media 第一个 image 的位置发出，用首图 media.id）
 *   - 每个 video/animated-gif 各一张独立卡（用自己的 media.id）
 * mediaFilter 仅决定输出哪类卡；调用方使用 API 按该 filter 返回的 items，绝不本地再筛帖子。
 */
function cardsFromPosts(posts, mediaFilter) {
  const cards = [];
  const wantImage = mediaFilter !== "video";
  const wantVideo = mediaFilter !== "image";
  const list = Array.isArray(posts) ? posts : [];
  for (let pi = 0; pi < list.length; pi++) {
    const post = list[pi] || {};
    const media = Array.isArray(post.media) ? post.media : [];
    const images = [];
    for (let i = 0; i < media.length; i++) {
      const m = media[i];
      if (m && m.mediaType === "image") images.push(m);
    }
    let imageEmitted = false;
    for (let i = 0; i < media.length; i++) {
      const m = media[i];
      if (!m) continue;
      if (m.mediaType === "image") {
        if (imageEmitted) continue;
        imageEmitted = true;
        if (!wantImage) continue;
        const primary = images[0];
        if (!primary || !primary.id) continue;
        cards.push(makeCard(post, primary, "gallery", images.length + "P"));
      } else if (isPlayable(m)) {
        if (!wantVideo) continue;
        if (!m.id) continue;
        const isGif = m.mediaType === "animated-gif";
        cards.push(makeCard(post, m, isGif ? "gif" : "video", isGif ? "GIF" : "视频"));
      }
    }
  }
  return cards;
}

/** 详情选集：多条时带类型/序号/真实分辨率（用 U+00D7），单条用「正片」；sourceUrl 原样不动 */
function buildPlayUrl(media) {
  const src = Array.isArray(media) ? media : [];
  const plays = [];
  for (let i = 0; i < src.length; i++) {
    const m = src[i];
    if (isPlayable(m) && m.sourceUrl) plays.push(m);
  }
  if (!plays.length) return "";
  const parts = [];
  let videoSeq = 0;
  let gifSeq = 0;
  for (let i = 0; i < plays.length; i++) {
    const m = plays[i];
    const isGif = m.mediaType === "animated-gif";
    let label = "正片";
    if (plays.length > 1) {
      if (isGif) { gifSeq++; label = "GIF " + gifSeq; }
      else { videoSeq++; label = "视频 " + videoSeq; }
      const d = dimsOf(m);
      if (d) label += " · " + d;
    }
    parts.push(label + "$" + m.sourceUrl);
  }
  return parts.join("#");
}

/** 详情备注：纯图 nP；纯视频 nV；mixed nV|nP（App 解析 | 后 N P 显示图集） */
function detailRemarks(stats) {
  const i = stats.images || 0;
  const v = stats.videos || 0;
  if (i > 0 && v > 0) return v + "V|" + i + "P";
  if (v > 0) return v + "V";
  if (i > 0) return i + "P";
  return "";
}

function normalizeMediaId(raw) {
  let s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) {
    const m = s.match(/\/(?:video|image)\/([^/?#]+)/);
    if (m) s = m[1];
  }
  try { s = decodeURIComponent(s); } catch (e) { }
  return s.trim();
}

export default class CosXive extends Spider {
  init() {
    this.cache = {};
  }

  _log(msg) {
    try { if (typeof this.log === "function") this.log("[cosxive] " + msg); } catch (e) { }
  }

  _empty(pg) {
    const out = this.page([], Math.max(1, Math.floor(Number(pg) || 1)), PAGE_SIZE, 0);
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
      try { pr = self.net.req(url, { headers: apiHeaders() }); }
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

  /** GET JSON：Accept application/json；5 分钟缓存；失败回退旧缓存；最多重试 1 次（300ms 退避）；4xx 不重试 */
  async _getJson(url) {
    if (!this.cache) this.cache = {};
    const old = this.cache[url];
    if (old && Date.now() - old.ts < CACHE_TTL) return old.data;
    const start = Date.now();
    let lastErr = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const remain = TOTAL_BUDGET - (Date.now() - start);
      if (remain < 600) break;
      const timeout = Math.min(REQ_TIMEOUT, remain);
      try {
        const r = await this._reqOnce(url, timeout);
        const code = Number(r && (r.code != null ? r.code : r.status));
        if (code === 200) {
          let text = r.content != null ? r.content : (r.body != null ? r.body : (r.data != null ? r.data : ""));
          if (text != null && typeof text !== "string") {
            try { text = JSON.stringify(text); } catch (e) { text = String(text); }
          }
          if (text) {
            let data = null;
            try { data = JSON.parse(String(text)); } catch (e) { lastErr = "bad json"; }
            if (data != null) {
              this.cache[url] = { data: data, ts: Date.now() };
              return data;
            }
          } else {
            lastErr = "empty body";
          }
        } else {
          lastErr = "HTTP " + code;
          if (code >= 400 && code < 500 && code !== 408 && code !== 429) break;
        }
      } catch (e) {
        lastErr = String((e && e.message) || e);
      }
      if (attempt === 0) {
        if (TOTAL_BUDGET - (Date.now() - start) - RETRY_WAIT < 600) break;
        await sleep(RETRY_WAIT);
      }
    }
    this._log("api fail " + lastErr + " " + String(url).slice(0, 120));
    if (old) {
      this._log("use stale cache " + String(url).slice(0, 100));
      return old.data;
    }
    return null;
  }

  /** 本地按张切片分页；total/pagecount 均按拆卡后的总卡数 */
  _pageOfCards(cards, pg) {
    const p = Math.max(1, Math.floor(Number(pg) || 1));
    const total = cards.length;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const start = (p - 1) * PAGE_SIZE;
    const list = start < total ? cards.slice(start, start + PAGE_SIZE) : [];
    const out = this.page(list, p, PAGE_SIZE, total);
    out.pagecount = pages;
    return out;
  }

  async _snapshotCards(view, extend) {
    const ext = extend || {};
    const media = normMedia(ext.media);
    let url;
    if (view === "ranking") {
      const period = normPeriod(ext.period);
      url = API + "/snapshots/post/ranking?period=" + period + "&media=" + media;
    } else {
      url = API + "/snapshots/post/" + view + "?media=" + media;
    }
    const data = await this._getJson(url);
    const items = data && Array.isArray(data.items) ? data.items : [];
    return cardsFromPosts(items, media);
  }

  async _directoryFolders() {
    const data = await this._getJson(API + "/cosplayers");
    const groups = data && Array.isArray(data.groups) ? data.groups : [];
    const out = [];
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i] || {};
      const c = g.cosplayer || {};
      const slug = String(c.slug || "").trim();
      if (!slug) continue;
      const username = String(c.username || "").replace(/^@/, "");
      const name = String(c.displayName || c.username || slug);
      const count = Array.isArray(g.posts) ? g.posts.length : (Number(c.eligiblePostCount) || 0);
      const folder = {
        vod_id: "cosplayer:" + slug,
        vod_name: name,
        vod_pic: String(c.avatarUrl || ""),
        vod_remarks: count + " 帖",
        vod_tag: "folder",
      };
      if (username) folder.vod_meta = "@" + username;
      out.push(folder);
    }
    return out;
  }

  async _cosplayerPosts(slug, media) {
    const url = API + "/cosplayers/" + encodeURIComponent(slug) + "?media=" + media;
    const data = await this._getJson(url);
    if (!data || !Array.isArray(data.posts)) return [];
    const username = String((data.account && data.account.username) || data.username || "").replace(/^@/, "");
    const out = [];
    for (let i = 0; i < data.posts.length; i++) {
      const p = data.posts[i] || {};
      const merged = Object.assign({}, p);
      if (!merged.cosplayerId) merged.cosplayerId = data.id;
      if (!merged.cosplayerSlug) merged.cosplayerSlug = data.slug || slug;
      if (!merged.cosplayerDisplayName) merged.cosplayerDisplayName = data.displayName || "";
      if (!merged.cosplayerUsername) merged.cosplayerUsername = username;
      if (!merged.cosplayerAvatarUrl) merged.cosplayerAvatarUrl = data.avatarSourceUrl || data.avatarUrl || "";
      out.push(merged);
    }
    return out;
  }

  async homeContent() {
    const classes = [
      { type_id: "ranking", type_name: "排行榜" },
      { type_id: "trend", type_name: "趋势" },
      { type_id: "new", type_name: "最新" },
      { type_id: "cosplayers", type_name: "Cosplayer" },
      { type_id: "web", type_name: "网页" },
    ];
    const mediaGroup = {
      name: "媒体",
      key: "media",
      value: [
        { n: "全部", v: "all" },
        { n: "图片", v: "image" },
        { n: "视频", v: "video" },
      ],
    };
    const filters = {
      ranking: [
        {
          name: "时间",
          key: "period",
          value: [
            { n: "24小时", v: "24h" },
            { n: "3天", v: "3d" },
            { n: "7天", v: "7d" },
          ],
        },
        { name: "媒体", key: "media", value: mediaGroup.value },
      ],
      trend: [{ name: "媒体", key: "media", value: mediaGroup.value }],
      new: [{ name: "媒体", key: "media", value: mediaGroup.value }],
      cosplayers: [],
      web: [],
    };
    return { class: classes, filters: filters, pluginVersion: PLUGIN_VERSION };
  }

  async homeVideoContent() {
    try {
      const cards = await this._snapshotCards("ranking", { period: "24h", media: "all" });
      return this._pageOfCards(cards, 1);
    } catch (e) {
      this._log("homeVideo error " + String((e && e.message) || e));
      return this._empty(1);
    }
  }

  async categoryContent(tid, pg, filter, extend) {
    try {
      const p = Math.max(1, Math.floor(Number(pg) || 1));
      const t = String(tid == null ? "" : tid);
      const ext = extend || {};

      if (t === "ranking" || t === "trend" || t === "new") {
        const cards = await this._snapshotCards(t, ext);
        return this._pageOfCards(cards, p);
      }

      if (t === "cosplayers") {
        const folders = await this._directoryFolders();
        return this._pageOfCards(folders, p);
      }

      if (t.indexOf("cosplayer:") === 0) {
        let slug = t.substring("cosplayer:".length).trim();
        try { slug = decodeURIComponent(slug); } catch (e) { }
        if (!slug) return this._empty(p);
        const media = normMedia(ext.media);
        const posts = await this._cosplayerPosts(slug, media);
        if (!posts.length) return this._empty(p);
        return this._pageOfCards(cardsFromPosts(posts, media), p);
      }

      if (t === "web") {
        try { openWeb({ url: BASE + "/home" }); } catch (e) { }
        return this._empty(p);
      }

      this._log("unknown tid " + t.slice(0, 80));
      return this._empty(p);
    } catch (e) {
      this._log("category error " + String((e && e.message) || e));
      return this._empty(Number(pg) || 1);
    }
  }

  /** 站点无全站/帖子搜索；不伪造帖子结果，仅记日志并返回空页 */
  async searchContent(key, quick, pg) {
    this._log("site has no post search (searchContent empty)");
    return this._empty(Number(pg) || 1);
  }

  async detailContent(ids) {
    try {
      const first = Array.isArray(ids) ? ids[0] : (ids && typeof ids === "object" ? (ids.vod_id || ids.id) : ids);
      const mediaId = normalizeMediaId(first);
      if (!mediaId) return { list: [] };
      const data = await this._getJson(API + "/media/" + encodeURIComponent(mediaId));
      const post = data && data.post;
      if (!post || !Array.isArray(post.media)) return { list: [] };

      const media = post.media;
      let current = null;
      for (let i = 0; i < media.length; i++) {
        if (media[i] && media[i].id === mediaId) { current = media[i]; break; }
      }
      if (!current) current = media[0] || {};

      const displayName = String(post.cosplayerDisplayName || post.cosplayerUsername || post.cosplayerSlug || "CosXive");
      const username = String(post.cosplayerUsername || "").replace(/^@/, "");
      const stats = mediaStats(media);

      const lines = [];
      lines.push("作者：" + displayName + (username ? " (@" + username + ")" : ""));
      if (post.canonicalUrl) lines.push("原帖：" + post.canonicalUrl);
      if (post.providerPublishedAt) lines.push("发布时间：" + post.providerPublishedAt);
      const interactions = [];
      if (post.likeCount != null) interactions.push("喜欢 " + post.likeCount);
      if (post.repostCount != null) interactions.push("转推 " + post.repostCount);
      if (post.bookmarkCount != null) interactions.push("书签 " + post.bookmarkCount);
      if (interactions.length) lines.push("互动：" + interactions.join(" · "));
      const mediaParts = [];
      if (stats.images) mediaParts.push("图片 " + stats.images + " 张");
      if (stats.videos) mediaParts.push("视频 " + stats.videos + " 个");
      if (mediaParts.length) lines.push("媒体：" + mediaParts.join(" · "));

      const pic = current.thumbnailUrl || current.sourceUrl || (media[0] && (media[0].thumbnailUrl || media[0].sourceUrl)) || "";
      const play = buildPlayUrl(media);
      const item = {
        vod_id: mediaId,
        vod_name: displayName,
        vod_pic: String(pic || ""),
        vod_content: lines.join("\n"),
        vod_remarks: detailRemarks(stats),
        added: String(post.providerPublishedAt || ""),
        views: 0,
        rate: 0,
        gallery: stats.images > 0,
        vod_play_from: play ? "CosXive" : "",
        vod_play_url: play,
      };
      return { list: [item] };
    } catch (e) {
      this._log("detail error " + String((e && e.message) || e));
      return { list: [] };
    }
  }

  /** gal|<mediaId> → 重新拉详情，返回该帖全部 image 的 sourceUrl；side| 等返回空 */
  async action(op) {
    try {
      let s = String(op == null ? "" : op);
      if (!/^gal\|/i.test(s)) {
        try {
          const dec = decodeURIComponent(s);
          if (/^gal\|/i.test(dec)) s = dec;
        } catch (e) { }
      }
      const m = /^gal\|([\s\S]+)$/i.exec(s);
      if (!m) return { list: [] };
      let mediaId = m[1].trim();
      try { mediaId = decodeURIComponent(mediaId); } catch (e) { }
      mediaId = normalizeMediaId(mediaId);
      if (!mediaId) return { list: [] };
      const data = await this._getJson(API + "/media/" + encodeURIComponent(mediaId));
      const post = data && data.post;
      if (!post || !Array.isArray(post.media)) return { list: [] };
      const list = [];
      for (let i = 0; i < post.media.length; i++) {
        const x = post.media[i];
        if (x && x.mediaType === "image" && x.sourceUrl) list.push({ url: x.sourceUrl });
      }
      return { list: list };
    } catch (e) {
      this._log("action error " + String((e && e.message) || e));
      return { list: [] };
    }
  }

  async playerContent(flag, id) {
    const raw = String(id == null ? "" : id).trim();
    if (!raw) throw new Error("CosXive: 播放地址为空");
    let u = raw;
    if (u.indexOf("//") === 0) u = "https:" + u;
    if (!/^https?:\/\//i.test(u)) throw new Error("CosXive: 无效的播放地址");
    // video.twimg.com 直链：只带 UA，绝不带 Referer/Cookie
    const header = JSON.stringify({ "User-Agent": UA });
    return { parse: 0, url: u, header: header };
  }
}
