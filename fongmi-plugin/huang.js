// 黄视频（huang.video）—— BiliTV / catvod QuickJS 插件
//
// 站类型：纯视频（国产 AV / 短剧 / PMV / ASMR），无图集
//   全部   /videos?sort=<排序>&creator_id=<博主>&page=N
//   分类   /c/<slug>?sort=<排序>&creator_id=<博主>&page=N     slug: tangxin|influencers|tanhua|pmv|asmr
//   短剧   /c/shorts?page=N        卡片是系列 → /series/<id> → 剧集列表
//   详情   /videos/<id>             JSON-LD 里直接给 m3u8
//   搜索   /search?q=<词>
//
// 站点自带两行筛选（照抄）：
//   分类 chips：全部分类 / 糖心Vlog / 网红福利姬 / 探花大神 / PMV / ASMR
//   博主 chips：当前分类下的博主，带 creator_id（全部分类 97 个 / 糖心 45 / PMV 7 / ASMR 1）
//
// 排序：latest 最新 / popular 最热门 / popular_24h 24h最热 / popular_7d 7天最热

import { Spider, openWeb } from "catvod";

const BASE = "https://huang.video";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAGE_SIZE = 24;

const SORTS = [
  { n: "最新", v: "latest" },
  { n: "最热门", v: "popular" },
  { n: "24h 最热", v: "popular_24h" },
  { n: "7天最热", v: "popular_7d" },
];

// 短剧没有博主筛选（站点本身也没有）
const NO_CREATOR = { shorts: 1 };

function hdrs(ref) {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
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
  return decode(String(s || "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
}

/** 解析列表卡片：<article id="video_123"> / <article id="series_456"> */
function parseCards(html) {
  const text = String(html || "");
  const marks = [];
  const re = /<article id="(?:video|series)_\d+"/g;
  let m;
  while ((m = re.exec(text)) !== null) marks.push(m.index);

  const out = [];
  const seen = {};
  for (let i = 0; i < marks.length; i++) {
    const from = marks[i];
    const to = i + 1 < marks.length ? marks[i + 1] : text.length;
    const b = text.substring(from, to);

    const idm = b.match(/<article id="(video|series)_(\d+)"/);
    if (!idm) continue;
    const kind = idm[1];
    const num = idm[2];
    // 注意：video → /videos/<id>，series → /series/<id>（不能统一加 s）
    const url = BASE + (kind === "series" ? "/series/" : "/videos/") + num;
    if (seen[url]) continue;
    seen[url] = 1;

    const img = b.match(/<img[^>]*src="([^"]+)"/);
    const title = b.match(/class="card-title[^"]*"[^>]*>\s*<a[^>]*>([\s\S]{0,200}?)<\/a>/) ||
      b.match(/aria-label="([^"]{1,120})"/);
    const dur = b.match(/<span class="badge[^"]*"[^>]*>\s*([\d:]{3,10})\s*<\/span>/);
    const who = b.match(/href="\/creators\/[^"]+"[^>]*>\s*([^<]{1,30})/);

    out.push({
      vod_id: url,
      vod_name: clean(title ? title[1] : "") || url,
      vod_pic: img ? decode(img[1]) : "",
      // 视频角标 = 时长；系列无角标
      vod_remarks: dur ? dur[1] : "",
      vod_meta: who ? clean(who[1]) : "",
      _creator: who ? clean(who[1]) : "",
    });
  }
  return out;
}

/** 站点自带的两行筛选：分类 chips + 博主 chips */
function parseCreators(html) {
  const text = String(html || "");
  const out = [];
  const seen = {};
  const re = /<a[^>]*href="([^"]*creator_id=(\d+))"[^>]*?(?:title="([^"]{1,30})")?[^>]*>\s*(?:<span[^>]*>\s*)?([^<]{0,30})/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const cid = m[2];
    let name = clean(m[3] || "") || clean(m[4] || "");
    if (!cid || !name || seen[cid]) continue;
    seen[cid] = 1;
    out.push({ name: name, value: cid, count: "" });
  }
  return out;
}

/** 详情页 JSON-LD */
function parseJsonLd(html) {
  const text = String(html || "");
  const re = /<script type="application\/ld\+json">([\s\S]{0,4000}?)<\/script>/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    try {
      const obj = JSON.parse(m[1].trim());
      if (obj && (obj["@type"] === "VideoObject" || obj.contentUrl)) return obj;
    } catch (e) { }
  }
  return null;
}

/** 系列页的剧集 */
function parseEpisodes(html) {
  // v4：原来 {0,220} 的内层上限 + 站上缩进换行 → 第 7 集起就匹配不上（9 集只出 6 集）；
  //     而且整页其它 /videos/ 链接（开始观看）也会混进来 → 先截到「剧集」区块再抓。
  const full = String(html || "");
  const ti = full.indexOf('id="episodes-title"');
  const ei = ti >= 0 ? full.indexOf("</ol>", ti) : -1;
  const text = ti >= 0 ? full.slice(ti, ei > 0 ? ei : ti + 30000) : full;
  const out = [];
  const seen = {};
  const re = /<a[^>]*href="(\/videos\/(\d+))"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const id = m[2];
    if (seen[id]) continue;
    seen[id] = 1;
    const inner = m[3];
    const label = inner.match(/<span class="font-semibold[^"]*"[^>]*>\s*([^<]{1,20})/) ||
      inner.match(/>\s*(第[\s\S]{0,8}?集)\s*</);
    const dur = inner.match(/<span class="text-sm[^"]*"[^>]*>\s*([\d:]{3,10})\s*</);
    const name = clean(label ? label[1] : "") || ("第" + (out.length + 1) + "集");
    out.push({ id: id, name: dur ? name + " " + dur[1] : name });
  }
  return out;
}

/** 详情页「相关视频」区块（站点自带，8 个） */
function parseRelated(html) {
  const out = [];
  const text = String(html || "");
  const i = text.indexOf('id="related-videos-title"');
  if (i < 0) return out;
  const seg = text.substring(i, i + 40000);

  const re = /<article id="video_(\d+)"[^>]*>([\s\S]*?)<\/article>/g;
  let m;
  while ((m = re.exec(seg)) !== null) {
    const id = m[1];
    const b = m[2];
    const vid = BASE + "/videos/" + id;
    if (out.some((x) => x.vod_id === vid)) continue;

    const aria = b.match(/aria-label="([^"]*)"/);
    const img = b.match(/<img[^>]*src="([^"]+)"/);
    const dur = b.match(/class="badge[^"]*"[^>]*>([^<]+)</);
    const who = b.match(/href="\/creators\/[^"]+"[^>]*>\s*([^<]{1,30})/);

    out.push({
      vod_id: vid,
      vod_name: clean(aria ? aria[1] : ""),
      vod_pic: img ? decode(img[1]) : "",
      vod_remarks: dur ? clean(dur[1]) : "",
      vod_meta: who ? clean(who[1]) : "",
    });
  }
  return out;
}

/** v4：真页数 —— 站上分页写 aria-label="第 N 页"（/videos 109、/c/shorts 28）；没就退旧逻辑 */
function pageTotalOf(html, p, count) {
  const s = String(html || "");
  let max = 0;
  const re = /aria-label="第\s*(\d+)\s*页"/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const v = parseInt(m[1], 10) || 0;
    if (v > max) max = v;
  }
  if (!max) {
    const re2 = /[?&]page=(\d+)/g;
    while ((m = re2.exec(s)) !== null) {
      const v = parseInt(m[1], 10) || 0;
      if (v > max) max = v;
    }
  }
  if (max > 0) return max * PAGE_SIZE;
  if (count >= PAGE_SIZE - 1) return (p + 1) * PAGE_SIZE;
  return (p - 1) * PAGE_SIZE + count;
}

function pageUrlOf(raw) {
  let u = String(raw || "").trim();
  u = u.replace(/^(v|p):/, "");
  const bar = u.lastIndexOf("|");
  if (bar > 0 && /^\d+$/.test(u.slice(bar + 1))) u = u.slice(0, bar);
  if (u.indexOf("http") === 0) return u;
  return BASE + (u.charAt(0) === "/" ? u : "/" + u);
}

// @bili-helpers BEGIN v2026-11-26（由 tools/inject.mjs 注入，可安全整块替换）
function titlePV(title) {
  const t = String(title || "");
  const both = t.match(/([0-9０-９]{1,3})\s*[PpＰｐ]\s*([0-9０-９]{1,2})\s*[VvＶｖ]/);
  const toHalf = (x) => Number(String(x).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))) || 0;
  if (both) return { p: toHalf(both[1]), v: toHalf(both[2]) };
  const onlyV = t.match(/([0-9０-９]{1,2})\s*[VvＶｖ]/);
  const onlyP = t.match(/([0-9０-９]{1,3})\s*[PpＰｐ]/);
  return { p: onlyP ? toHalf(onlyP[1]) : 0, v: onlyV ? toHalf(onlyV[1]) : 0 };
}

/** 标题里的时长（12:34 / 01:47:35），取不到给空串 */

function titleDuration(title) {
  const m = String(title || "").match(/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/);
  return m ? m[1] : "";
}

/**
 * 角标：站点结构化字段 > 标题里的 P/V/时长 > 留空。
 * 用法：vod_remarks: badgeOf(title, { photos: 12, videos: 1, duration: "12:34" })
 * 返回形态只有三种合法：NP、NP·MV、时长；无效值（0P/1P 占位）自动忽略。
 */

function badgeOf(title, info) {
  const i = info || {};
  const pv = titlePV(title);
  let p = Number(i.photos) > 0 ? Number(i.photos) : pv.p;
  let v = Number(i.videos) > 0 ? Number(i.videos) : pv.v;
  if (p === 1 && v > 0) p = 0;              // 「1P·1V」里的 1P 多半是封面占位
  if (p > 0 && v > 0) return p + "P·" + v + "V";
  if (v > 0) return v + "V";
  if (p > 0) return p + "P";
  const dur = i.duration || titleDuration(title);
  return dur || "";
}

// @bili-helpers END

export default class HuangVideo extends Spider {
  init() { }

  async homeContent() {
    // 一级 tab：全部 / 短剧 / 5 个分类 / 网页
    const classes = [
      { type_id: "videos", type_name: "全部" },
      { type_id: "shorts", type_name: "短剧" },
      { type_id: "tangxin", type_name: "糖心" },
      { type_id: "influencers", type_name: "网红" },
      { type_id: "tanhua", type_name: "探花" },
      { type_id: "pmv", type_name: "PMV" },
      { type_id: "asmr", type_name: "ASMR" },
      { type_id: "web", type_name: "网页" },
    ];

    // v4：App 的 renderFiltersInner(tid) 只看 filterGroups.get(tid)（不回退 "*"），
    //     refreshDynamicFilters 也只在 cur 非空时才去 action("filters|")。
    //     只给 "*" → 排序按钮 / 博主 chips 都出不来 → 每个 tab 显式一套 sort 组。
    const sortGroup = { key: "order", role: "sort", name: "排序", value: SORTS };
    const filters = {};
    for (const c of classes) {
      filters[c.type_id] = c.type_id === "web" ? [] : [sortGroup];
    }

    return {
      class: classes,
      filters: filters,
      subFromTab: true,
      // v4：实测 TTFB 0.21-0.42s（搜索 0.63），图 30KB TTFB ~0.21s，
      //     HLS 720p 分片 960KB TTFB 0.21s total 0.35s → 2.7MB/s；码率约 3.5Mbps → 单连接 6 倍余量。
      //     bili617 的 HLS 预取按 net.parallel 开并发 → 这站只给 2 路（免得白预取）；图片 8 路。
      net: {
        hosts: ["huang.video", "h.matecdn.com"],
        ttfbMs: 230,
        chunkKB: 512,
        parallel: 2,
        images: { parallel: 8, thumbSuffix: "", preload: 2 },
        mode: "fast",
        note: "TTFB~0.23s；HLS 分片 960KB 单连接 2.7MB/s（码率0.44MB/s）→ 只需 2 路预取；图片 8",
      },
    };
  }

  /** 分类页 URL（不含 page） */
  listUrl(tid, extend) {
    const ex = extend || {};
    const parts = [];
    const sort = ex.order || ex.sort || "";
    if (sort && sort !== "latest") parts.push("sort=" + encodeURIComponent(sort));
    const up = ex.sub || ex.up || "";
    if (up && !NO_CREATOR[tid]) parts.push("creator_id=" + encodeURIComponent(up));

    const q = parts.length ? "?" + parts.join("&") : "";
    if (tid === "videos" || !tid) return BASE + "/videos" + q;
    if (tid === "shorts") return BASE + "/c/shorts" + q;   // 短剧无博主
    return BASE + "/c/" + tid + q;
  }

  async categoryContent(tid, pg, filter, extend) {
    const p = Number(pg) || 1;
    const t = String(tid || "videos");

    if (t === "web") {
      try { openWeb({ url: BASE + "/" }); } catch (e) { }
      return this.page([], p, PAGE_SIZE, 0);
    }

    const base = this.listUrl(t, extend);
    const url = base + (base.indexOf("?") >= 0 ? "&" : "?") + "page=" + p;

    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }
    if (!html) return this.page([], p, PAGE_SIZE, Math.max(0, (p - 1) * PAGE_SIZE));

    const cards = parseCards(html);
    const total = pageTotalOf(html, p, cards.length);
    return this.page(cards, p, PAGE_SIZE, total);
  }

  async detailContent(ids) {
    const url = pageUrlOf(ids[0]);
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }

    // ---------- 系列（短剧）----------
    if (url.indexOf("/series/") > 0) {
      const eps = parseEpisodes(html);
      const t = html.match(/<title>([^<]*)<\/title>/);
      const title = clean(t ? t[1] : "").replace(/\s*\|\s*黄视频\s*$/, "").trim();
      const img = html.match(/property="og:image"\s+content="([^"]+)"/);

      if (!eps.length) {
        return {
          list: [{
            vod_id: url, vod_name: title || url, vod_pic: img ? decode(img[1]) : "",
            vod_content: "这个短剧还没有剧集", vod_remarks: "",
            gallery: false,
        vod_play_from: "黄视频", vod_play_url: "正片$" + url,
          }],
        };
      }

      return {
        list: [{
          vod_id: url,
          vod_name: title || url,
          vod_pic: img ? decode(img[1]) : "",
          vod_content: "共 " + eps.length + " 集",
          vod_remarks: eps.length + " 集",
          gallery: false,
        vod_play_from: "黄视频",
          vod_play_url: eps.map((e) => e.name + "$" + BASE + "/videos/" + e.id).join("#"),
        }],
      };
    }

    // ---------- 单个视频 ----------
    const ld = parseJsonLd(html);
    let title = ld && ld.name ? ld.name : "";
    if (!title) {
      const t = html.match(/<title>([^<]*)<\/title>/);
      title = clean(t ? t[1] : "").replace(/\s*\|\s*黄视频\s*$/, "").trim();
    }
    let pic = ld && ld.thumbnailUrl
      ? (Array.isArray(ld.thumbnailUrl) ? ld.thumbnailUrl[0] : ld.thumbnailUrl)
      : "";
    if (!pic) {
      const img = html.match(/property="og:image"\s+content="([^"]+)"/);
      pic = img ? decode(img[1]) : "";
    }
    let dur = "";
    if (ld && ld.duration) {
      const m = String(ld.duration).match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
      if (m) {
        // 注意：PT131S 这种「秒数超过 60」很常见，必须先合成总秒再拆
        const total = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
        const h = Math.floor(total / 3600);
        const mi = Math.floor((total % 3600) / 60);
        const se = total % 60;
        dur = h > 0
          ? h + ":" + ("0" + mi).slice(-2) + ":" + ("0" + se).slice(-2)
          : mi + ":" + ("0" + se).slice(-2);
      }
    }

    // 描述里常带「视频时长：28:21」和博主名
    const descM = html.match(/property="og:description"\s+content="([^"]*)"/);
    const desc = descM ? decode(descM[1]) : "";
    const whoM = html.match(/href="\/creators\/([a-z0-9\-]+)"[^>]*>\s*([^<]{1,30})/);

    // v4：详情页还有「319 次观看」和发布时间（JSON-LD uploadDate / <time datetime>）
    const vwM = html.match(/>\s*([\d,]+)\s*次观看\s*</);
    const views = vwM ? parseInt(vwM[1].replace(/,/g, ""), 10) || 0 : 0;
    let pubDate = "";
    if (ld && ld.uploadDate) pubDate = String(ld.uploadDate).slice(0, 10);
    if (!pubDate) {
      const tm = html.match(/<time[^>]*datetime="([^"]+)"/);
      if (tm) pubDate = String(tm[1]).slice(0, 10);
    }

    const lines = [];
    if (whoM) lines.push('[a=cr:{"id":"cr:' + whoM[1] + '"}/]' + clean(whoM[2]) + "[/a]");
    if (dur) lines.push("时长：" + dur);
    if (views) lines.push("观看：" + views);
    if (pubDate) lines.push("发布：" + pubDate);
    if (desc) lines.push(desc);

    const playUrl = ld && ld.contentUrl ? ld.contentUrl : "";

    // 相关推荐：优先用站点「相关视频」区块，没有就退回同博主
    let rel = parseRelated(html);
    if (!rel.length && whoM) rel = await this.relatedByCreator(whoM[1], url, 8);

    return {
      list: [{
        vod_id: url,
        vod_name: title || url,
        vod_pic: pic,
        vod_content: lines.join("\n"),
        vod_remarks: dur,
        vod_views: views,
        views: views,
        gallery: false,
        vod_play_from: "黄视频",
        vod_play_url: "正片$" + (playUrl || url),
      }, ...rel],
    };
  }

  /** 同博主的其他视频（站点没有推荐时兜底） */
  async relatedByCreator(slug, selfUrl, limit) {
    const out = [];
    if (!slug) return out;
    try {
      const r = await this.net.req(BASE + "/c/" + slug + "?page=1", { headers: hdrs() });
      if (!r || r.code !== 200) return out;
      for (const c of parseCards(r.content)) {
        if (!c.vod_id || c.vod_id === selfUrl) continue;
        if (out.some((x) => x.vod_id === c.vod_id)) continue;
        out.push({
          vod_id: c.vod_id,
          vod_name: c.vod_name,
          vod_pic: c.vod_pic,
          vod_remarks: c.vod_remarks,
          vod_meta: c.vod_meta || "",
        });
        if (out.length >= limit) break;
      }
    } catch (e) { }
    return out;
  }

  async playerContent(flag, id) {
    const url = pageUrlOf(id);
    // 详情页已经把 m3u8 直接塞进 play_url；这里兜底再抓一次
    if (/\.m3u8(\?|$)/.test(url) || /\.mp4(\?|$)/.test(url)) {
      return {
        parse: /\.m3u8/.test(url) ? 1 : 0,
        url: url,
        header: { "User-Agent": UA, "Referer": BASE + "/" },
      };
    }

    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }

    const ld = parseJsonLd(html);
    const real = ld && ld.contentUrl ? ld.contentUrl : "";
    if (!real) throw new Error("没找到播放地址");

    return {
      parse: /\.m3u8/.test(real) ? 1 : 0,
      url: real,
      header: { "User-Agent": UA, "Referer": BASE + "/" },
    };
  }

  /** 二级 chips：当前分类的博主（站点点自带，带 creator_id） */
  async action(op) {
    if (!op) return [];
    // 2026-12-16：动态筛选（原二级 chips 的博主并进来）—— action("filters|{tid,extend}")
    if (op.indexOf("filters|") === 0) {
      let req = {};
      try { req = JSON.parse(op.substring(8)); } catch (e) { req = {}; }
      const tid = String(req.tid || "");
      const ext = req.extend || {};
      const out = [];
      try {
        const h = await this.homeContent(true);
        const fl = (h && h.filters) || {};
        const st = fl[tid] || fl["*"] || [];
        for (const g of st) out.push(g);
      } catch (e) { }
      const media = String(ext.media || tid || "");   // subFromTab：没有 media 组时用 tab tid
      const creators = await this.subCreators(media);
      if (creators.length) {
        out.push({
          key: "sub", name: "博主", inline: true, order: 1,
          value: [{ n: "全部", v: "" }].concat(creators.map((o) => ({ n: o.name, v: o.value }))),
        });
      }
      return out;
    }
    return [];
  }

  /** 2026-12-16：某分类下的博主（原二级 chips 的逻辑） */
  async subCreators(tid) {
    const key = String(tid || "").trim();
    if (!key || NO_CREATOR[key]) return [];
    if (this.creatorCache && this.creatorCache[key]) return this.creatorCache[key];

    const url = key === "videos" ? BASE + "/videos" : BASE + "/c/" + key;
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }

    const list = html ? parseCreators(html) : [];
    if (!this.creatorCache) this.creatorCache = {};
    this.creatorCache[key] = list;
    return list;
  }

  async searchContent(key, quick, pg) {
    const p = Number(pg) || 1;
    const url = BASE + "/search?q=" + encodeURIComponent(key) + (p > 1 ? "&page=" + p : "");
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) { html = ""; }
    if (!html) return this.page([], p, PAGE_SIZE, 0);

    const cards = parseCards(html);
    const total = pageTotalOf(html, p, cards.length);
    return this.page(cards, p, PAGE_SIZE, total);
  }
}
