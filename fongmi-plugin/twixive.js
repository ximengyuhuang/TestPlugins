// TwiXive (twixive.net) — BiliTV / FongMi QuickJS plugin
// Ranking / Trend / New video feeds come from the site's public JSON API.
// That API is Host/Origin-gated: send Origin: https://twixive.net (and Referer).
// Videos are direct video.twimg.com MP4s; do NOT send a twixive.net Referer to them.

import { Spider, openWeb } from "catvod";

const BASE = "https://twixive.net";
const API = "https://api.twixive.net";
const PLUGIN_VERSION = "2026-12-23.2";
const PAGE_SIZE = 50;
const CACHE_TTL = 300000;
const REQ_BUDGET = 15000;
const PER_ATTEMPT = 10000;
const UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const PERIODS = {
  "24h": { days: 1, label: "24小时", path: "24h" },
  "3d": { days: 3, label: "3天", path: "3days" },
  "7d": { days: 7, label: "7天", path: "7days" },
};

function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

function pageFromPath(path) {
  return BASE + "/" + (path || "");
}

function apiHeaders(refererPath) {
  return {
    "User-Agent": UA,
    "Accept": "application/json",
    "Origin": BASE,
    "Referer": BASE + "/" + (refererPath || ""),
  };
}

function pad3(n) {
  const s = String(n);
  return s.length >= 3 ? s : ("000" + s).slice(-3);
}

function smallThumb(url) {
  let u = String(url == null ? "" : url).trim();
  if (!u) return "";
  if (/^\/\//.test(u)) u = "https:" + u;
  if (!/^https?:\/\//i.test(u)) return u;
  // The site's own <img> uses pbs ?format=jpg&name=small (about 64KB vs 147KB original).
  if (/pbs\.twimg\.com/i.test(u)) {
    if (/[?&]name=/.test(u)) u = u.replace(/([?&])name=[^&]*/i, "$1name=small");
    else u += (u.indexOf("?") >= 0 ? "&" : "?") + "format=jpg&name=small";
  }
  return u;
}

function authorName(video, user) {
  const a = (video && video.author) || user || {};
  return String(a.name || a.username || "TwiXive");
}

function authorHandle(video, user) {
  const a = (video && video.author) || user || {};
  return String(a.username || "").replace(/^@/, "");
}

function metricsLine(metrics) {
  if (!metrics || typeof metrics !== "object") return "";
  const parts = [];
  if (metrics.downloads != null) parts.push("下载 " + metrics.downloads);
  if (metrics.archives != null) parts.push("收藏 " + metrics.archives);
  if (metrics.score != null) parts.push("热度 " + Math.round(Number(metrics.score) * 10) / 10);
  return parts.join(" · ");
}

export default class TwiXive extends Spider {
  init() {
    this.cache = {};
    this.inflight = {};
    this.feedMeta = {};
    this.userCardsCache = {};
  }

  _log(msg) {
    try { if (typeof this.log === "function") this.log("[twixive] " + msg); } catch (e) { }
  }

  _empty(pg) {
    const out = this.page([], Math.max(1, Number(pg) || 1), PAGE_SIZE, 0);
    out.pagecount = 1;
    return out;
  }

  _reqOnce(url, headers, timeoutMs) {
    const self = this;
    return new Promise(function (resolve, reject) {
      let settled = false;
      const timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error("timeout " + timeoutMs + "ms"));
      }, timeoutMs);
      let pr;
      try { pr = self.net.req(url, { headers: headers }); }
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

  async _getJson(url, headers) {
    if (!this.cache) this.cache = {};
    if (!this.inflight) this.inflight = {};
    const c = this.cache[url];
    if (c && Date.now() - c.ts < CACHE_TTL) return c.data;
    if (this.inflight[url]) return await this.inflight[url];
    const self = this;
    const job = (async function () {
      const start = Date.now();
      let lastErr = "";
      for (let attempt = 0; attempt < 3; attempt++) {
        const remain = REQ_BUDGET - (Date.now() - start);
        if (remain < 900) break;
        try {
          const r = await self._reqOnce(url, headers, Math.min(PER_ATTEMPT, remain));
          const code = Number(r && (r.code != null ? r.code : r.status));
          if (code === 200) {
            let text = r.content != null ? r.content : (r.body != null ? r.body : (r.data != null ? r.data : ""));
            if (text && typeof text !== "string") {
              try { text = JSON.stringify(text); } catch (e) { text = String(text); }
            }
            let j = null;
            try { j = typeof text === "string" ? JSON.parse(text) : text; } catch (e) { j = null; }
            if (j && typeof j === "object") {
              self.cache[url] = { data: j, ts: Date.now() };
              return j;
            }
            lastErr = "bad json";
          } else {
            lastErr = "HTTP " + code;
            if (code >= 400 && code < 500 && code !== 408 && code !== 429) break;
          }
        } catch (e) { lastErr = String((e && e.message) || e); }
        if (attempt < 2) {
          const wait = 450 * (attempt + 1);
          if (REQ_BUDGET - (Date.now() - start) - wait < 900) break;
          await sleep(wait);
        }
      }
      self._log("api fail " + lastErr + " " + String(url).slice(0, 130));
      return null;
    })();
    this.inflight[url] = job;
    try { return await job; }
    finally { if (this.inflight[url] === job) delete this.inflight[url]; }
  }

  _apiVideoUrl(kind, days) {
    if (kind === "day") {
      return API + "/api/rankings/video?kind=day&region=JP&limit=1000&offset=0&days=" + days;
    }
    return API + "/api/rankings/video?kind=" + encodeURIComponent(kind) + "&region=JP&limit=1000&offset=0";
  }

  _refererFor(kind, days) {
    if (kind === "day") return "ranking/" + (PERIODS[days] ? PERIODS[days].path : "24h");
    if (kind === "trend") return "trend/videos";
    return "new";
  }

  _cardFromItem(item, idx) {
    const v = (item && item.video) || {};
    if (!v.id || !v.url) return null;
    const a = v.author || {};
    const handle = String(a.username || "").replace(/^@/, "");
    return {
      vod_id: String(v.id),
      vod_name: String(a.name || a.username || "TwiXive"),
      vod_pic: smallThumb(v.thumbnail || ""),
      vod_remarks: "#" + pad3(idx + 1),
      vod_meta: handle ? "@" + handle : "",
      views: 0,
      rate: 0,
      vod_type: "video",
    };
  }

  async _loadFeedCards(kind, days) {
    const url = this._apiVideoUrl(kind, days);
    const j = await this._getJson(url, apiHeaders(this._refererFor(kind, days)));
    if (!j || !Array.isArray(j.items)) return [];
    const out = [];
    for (let i = 0; i < j.items.length; i++) {
      const it = j.items[i];
      const c = this._cardFromItem(it, i);
      if (c) {
        if (!this.feedMeta) this.feedMeta = {};
        this.feedMeta[c.vod_id] = {
          rank: i + 1,
          width: (it.video && it.video.width) || 0,
          height: (it.video && it.video.height) || 0,
          metrics: it.metrics || null,
        };
        out.push(c);
      }
    }
    return out;
  }

  _pageOfCards(cards, pg) {
    const p = Math.max(1, Number(pg) || 1);
    if (!cards.length) return this._empty(p);
    const pages = Math.max(1, Math.ceil(cards.length / PAGE_SIZE));
    const slice = cards.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE);
    const out = this.page(slice, p, PAGE_SIZE, cards.length);
    out.pagecount = pages;
    return out;
  }

  homeClasses() {
    return [
      { type_id: "ranking", type_name: "排行榜" },
      { type_id: "trend", type_name: "趋势" },
      { type_id: "new", type_name: "最新" },
      { type_id: "web", type_name: "网页" },
    ];
  }

  async homeContent() {
    const filters = {
      ranking: [
        {
          name: "时间", key: "period",
          value: [
            { n: "24小时", v: "24h" },
            { n: "3天", v: "3d" },
            { n: "7天", v: "7d" },
          ],
        },
      ],
      trend: [],
      new: [],
      web: [],
    };
    return { class: this.homeClasses(), filters: filters, pluginVersion: PLUGIN_VERSION };
  }

  async homeVideoContent() {
    return await this.categoryContent("ranking", 1, false, { period: "24h" });
  }

  async categoryContent(tid, pg, filter, extend) {
    try {
      const p = Math.max(1, Number(pg) || 1);
      const t = String(tid == null ? "" : tid);
      const ext = extend || {};
      if (t === "web") {
        try { openWeb({ url: BASE + "/home" }); } catch (e) { }
        return this._empty(p);
      }
      if (t === "ranking") {
        let period = String(ext.period || "24h");
        if (!PERIODS[period]) period = "24h";
        const cards = await this._loadFeedCards("day", PERIODS[period].days);
        return this._pageOfCards(cards, p);
      }
      if (t === "trend") {
        const cards = await this._loadFeedCards("trend", 0);
        return this._pageOfCards(cards, p);
      }
      if (t === "new") {
        const cards = await this._loadFeedCards("new", 0);
        return this._pageOfCards(cards, p);
      }
      if (t.indexOf("a:user:") === 0 || t.indexOf("user:") === 0) {
        let username = t.indexOf("a:user:") === 0 ? t.substring(7) : t.substring(5);
        try { username = decodeURIComponent(username); } catch (e) { }
        username = String(username || "").replace(/^@/, "").trim();
        if (!/^[A-Za-z0-9_]{1,32}$/.test(username)) {
          this._log("bad user " + t.slice(0, 80));
          return this._empty(p);
        }
        const cards = await this._userVideoCards(username);
        return this._pageOfCards(cards, p);
      }
      this._log("unknown tid " + t.slice(0, 80));
      return this._empty(p);
    } catch (e) {
      this._log("category error " + String((e && e.message) || e));
      return this._empty(Number(pg) || 1);
    }
  }

  async searchContent(key, quick, pg) {
    // TwiXive has no public keyword/video search (only the home downloader form).
    try { this._log("no video search endpoint (searchContent empty)"); } catch (e) { }
    return this._empty(pg);
  }

  async _userOtherVideos(username, currentId) {
    const name = String(username || "").replace(/^@/, "").trim();
    if (!name) return [];
    const u = API + "/api/users/" + encodeURIComponent(name) + "/videos";
    const j = await this._getJson(u, apiHeaders("user/" + encodeURIComponent(name)));
    if (!j || !Array.isArray(j.videos)) return [];
    const out = [];
    for (let i = 0; i < j.videos.length && out.length < 10; i++) {
      const v = j.videos[i];
      if (!v || !v.id || !v.url || String(v.id) === String(currentId)) continue;
      const a = j.user || {};
      out.push({
        vod_id: String(v.id),
        vod_name: String(a.name || a.username || "TwiXive"),
        vod_pic: smallThumb(v.thumbnail || ""),
        vod_remarks: "",
        vod_meta: a.username ? "@" + String(a.username).replace(/^@/, "") : "",
        views: 0,
        rate: 0,
        vod_type: "video",
      });
    }
    return out;
  }

  async _userVideoCards(username) {
    if (!this.userCardsCache) this.userCardsCache = {};
    const key = String(username).toLowerCase();
    const c = this.userCardsCache[key];
    if (c && Date.now() - c.ts < CACHE_TTL) return c.cards;
    let url = API + "/api/users/" + encodeURIComponent(username) + "/videos";
    let cards = [];
    let seen = {};
    let guard = 0;
    while (url && guard < 20) {
      guard++;
      const j = await this._getJson(url, apiHeaders("user/" + encodeURIComponent(username)));
      if (!j || !Array.isArray(j.videos)) break;
      const u = j.user || {};
      const name = String(u.name || u.username || "TwiXive");
      const handle = String(u.username || username).replace(/^@/, "");
      for (let i = 0; i < j.videos.length; i++) {
        const v = j.videos[i];
        if (!v || !v.id || !v.url || seen[String(v.id)]) continue;
        seen[String(v.id)] = 1;
        cards.push({
          vod_id: String(v.id),
          vod_name: name,
          vod_pic: smallThumb(v.thumbnail || ""),
          vod_remarks: "#" + pad3(cards.length + 1),
          vod_meta: handle ? "@" + handle : "",
          views: 0,
          rate: 0,
          vod_type: "video",
        });
      }
      const pi = j.pageInfo || {};
      if (pi.hasNextPage && pi.nextCursor) {
        url = API + "/api/users/" + encodeURIComponent(username) + "/videos?cursor=" + pi.nextCursor;
      } else break;
    }
    if (cards.length) this.userCardsCache[key] = { cards: cards, ts: Date.now() };
    return cards;
  }

  async detailContent(ids) {
    try {
      let raw = Array.isArray(ids) ? (ids[0] || "") : (ids && ids.id) || ids || "";
      raw = String(raw).trim();
      const mm = raw.match(/(\d{5,})/);
      if (!mm) return { list: [] };
      const id = mm[1];
      const data = await this._getJson(API + "/api/videos/" + encodeURIComponent(id), apiHeaders("video/" + id));
      if (!data || !data.video || !data.video.url) {
        this._log("detail empty id=" + id);
        return { list: [] };
      }
      const v = data.video;
      const u = data.user || v.author || {};
      const username = String(u.username || "").replace(/^@/, "");
      const name = String(u.name || u.username || "TwiXive");
      const meta = (this.feedMeta && this.feedMeta[String(v.id)]) || null;
      const lines = [];
      if (username) {
        const person = { id: "a:user:" + username };
        if (u.avatar) person.pic = u.avatar;
        lines.push("#作者|" + "[a=cr:" + JSON.stringify(person) + "/]" + name.replace(/[\[\]]/g, "") + "[/a]");
      } else {
        lines.push("作者：" + name);
      }
      if (v.postId && username) lines.push("原帖：https://x.com/" + username + "/status/" + v.postId);
      if (v.createdAt) lines.push("发布时间：" + v.createdAt);
      if (meta && meta.width && meta.height) lines.push("分辨率：" + meta.width + "×" + meta.height);
      else if (v.width && v.height) lines.push("分辨率：" + v.width + "×" + v.height);
      if (meta && meta.metrics) {
        const ml = metricsLine(meta.metrics);
        if (ml) lines.push(ml);
      }
      if (u.followersCount != null) lines.push("作者粉丝：" + u.followersCount);

      const item = {
        vod_id: String(v.id),
        vod_name: name,
        vod_pic: smallThumb(v.thumbnail || ""),
        vod_content: lines.join("\n"),
        vod_remarks: (meta && meta.width && meta.height) ? (meta.width + "×" + meta.height) : ((v.width && v.height) ? (v.width + "×" + v.height) : ""),
        added: v.createdAt || "",
        views: 0, rate: 0,
        gallery: false,
        vod_play_from: "TwiXive",
        vod_play_url: "正片$" + v.url,
      };
      if (username) item.vod_meta = "@" + username;
      const recs = await this._userOtherVideos(username, v.id);
      return { list: [item].concat(recs) };
    } catch (e) {
      this._log("detail error " + String((e && e.message) || e));
      return { list: [] };
    }
  }

  async playerContent(flag, id) {
    const raw = String(id == null ? "" : id).trim();
    if (!raw) throw new Error("twixive: 播放 id 为空");
    if (!/^https?:\/\//i.test(raw)) throw new Error("twixive: 不是直链 MP4");
    const header = { "User-Agent": UA };
    return { parse: 0, url: raw, header: header };
  }
}
