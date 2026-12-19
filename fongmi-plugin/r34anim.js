// R34Anim —— FongMi / TVBox QuickJS 源
// 站点：r34anim.com（Rule 34 Animated，WordPress + hu 主题，3D 动画视频）
//
// 侦察结论（2026-11-13）：
//   列表    /page/N/                        每页 12 条，共 871 页 / 2,613 个视频
//   分类    /rule34/<slug>/                 34 个（REST: /wp-json/wp/v2/categories）
//   标签    /rule34-tag/<slug>/             389 个（REST: /wp-json/wp/v2/tags，4 页）
//   搜索    /?s=关键词
//   取流    帖子页直接是 <video><source src="…mp4">，站内 wp-content 托管（明文，最省事）
//
// 分类（用户拍板）：最新 | 34 个分类全平铺 | 标签（首字母分组）| 搜索 | 网页
// 说明：本机代理能访问，但手机代理连不上这个域名（TLS 卡住），真机验证需先解决线路。

import { Spider, openWeb } from "catvod";

const BASE = "https://www.r34anim.com";
const UA =
  "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const PAGE_SIZE = 12;
const PLUGIN_VERSION = "2026-12-20.4";

function headers(ref) {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": ref || BASE + "/",
  };
}

function clean(s) {
  return String(s)
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

// 列表卡片：<article id="post-N" class="... category-x tag-y ...">
//   <a href="https://www.r34anim.com/<slug>/" title="标题"> <img src="封面.webp">
function parseCards(html) {
  const out = [];
  const seen = {};
  const parts = String(html).split('<article id="post-');
  for (let i = 1; i < parts.length; i++) {
    // v2：按 </article> 切段（原来 slice(0,3000) 会截掉长 srcset/noscript 的 article）
    const raw = parts[i];
    const end = raw.indexOf("</article>");
    const seg = end > 0 ? raw.slice(0, end) : raw.slice(0, 12000);

    let url = "";
    let title = "";
    const a1 = seg.match(/<a href="(https:\/\/www\.r34anim\.com\/[^"]+)"[^>]*title="([^"]*)"/);
    const a2 = seg.match(/<a href="(https:\/\/www\.r34anim\.com\/[^"]+)"[^>]*>/);
    if (a1) {
      url = a1[1];
      title = a1[2];
    } else if (a2) {
      url = a2[1];
    }
    if (!url) continue;
    // 排除分类/标签/分页链接
    if (/\/rule34\/|\/rule34-tag\/|\/page\/|\/all-tags\/|\?s=/.test(url)) continue;
    if (seen[url]) continue;
    seen[url] = 1;

    // v2：封面优先 data-src（lazy 图），再 src
    let pic = "";
    const im = seg.match(/<img[^>]+data-src="([^"]+)"/) || seg.match(/<img[^>]+src="([^"]+)"/);
    if (im) pic = im[1];

    if (!title) {
      const alt = seg.match(/<img[^>]+alt="([^"]{3,120})"/);
      if (alt) title = alt[1];
    }
    title = clean(title);
    if (!title) title = decodeURIComponent(url.replace(BASE, "").split("/").filter(Boolean).pop() || "视频");

    // v2：卡片元数据（站上：类别 · 👁 (4,046) · 🕒 (17+ Min) · 🔊）
    let views = 0;
    const em = seg.match(/fa-eye[^>]*>\s*<\/i>\s*\(([\d,]+)\)/);
    if (em) views = parseInt(em[1].replace(/,/g, ""), 10) || 0;
    let dur = "";
    const dm = seg.match(/fa-clock[^>]*>\s*<\/i>\s*\(([^)]+)\)/);
    if (dm) dur = dm[1].trim();
    const sound = /fa-volume-up/.test(seg);

    out.push({ url: url, title: title, pic: pic, views: views, dur: dur, sound: sound });
  }
  return out;
}

// v2：/page/N 的最大值（分页里的 Last Page 也是 /page/219/）
function maxPageOf(html) {
  let max = 0;
  const re = /\/page\/(\d+)/g;
  let m;
  while ((m = re.exec(String(html || ""))) !== null) {
    const n = parseInt(m[1], 10) || 0;
    if (n > max) max = n;
  }
  return max;
}

function pageTotal(html, p, count) {
  const max = maxPageOf(html);
  if (max > 0) return max * PAGE_SIZE;
  return (p - 1) * PAGE_SIZE + count;
}

/** v2：Top10 的 views 文案 "590.9k views" → 590900 */
function viewNum(s) {
  const m = String(s || "").replace(/,/g, "").match(/([\d.]+)\s*([kKmM])?/);
  if (!m) return 0;
  let n = parseFloat(m[1]) || 0;
  const u = (m[2] || "").toLowerCase();
  if (u === "k") n *= 1000;
  else if (u === "m") n *= 1000000;
  return Math.round(n);
}

// Top10 页：<ul class="wpp-list"><li><a href="帖子"><img data-src="封面">
function parseTop10(html) {
  const out = [];
  const seen = {};
  const t = String(html || "");
  let wi = t.indexOf('class="wpp-list"');
  const block = wi >= 0 ? t.slice(wi, wi + 80000) : t;
  const re = /<li\b[^>]*>([\s\S]*?)<\/li>/g;
  let m;
  while ((m = re.exec(block)) !== null) {
    const seg = m[1];
    let url = "";
    let title = "";
    const am = seg.match(/<a[^>]*href="(https:\/\/www\.r34anim\.com\/[^"]+)"[^>]*class="[^"]*wpp-post-title[^"]*"[^>]*>([\s\S]*?)<\/a>/) ||
      seg.match(/<a[^>]*class="[^"]*wpp-post-title[^"]*"[^>]*href="(https:\/\/www\.r34anim\.com\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (am) {
      url = am[1];
      title = clean(am[2]);
    } else {
      const a = seg.match(/<a[^>]*href="(https:\/\/www\.r34anim\.com\/[^"]+)"[^>]*>/);
      if (!a) continue;
      url = a[1];
    }
    if (seen[url]) continue;
    if (/\/rule34(-tag)?\/|\/page\/|all-tags|wp-json|top-10/.test(url)) continue;
    seen[url] = 1;
    let pic = "";
    const im = seg.match(/data-src="([^"]+)"/) || seg.match(/<img[^>]+src="(https:[^"]+)"/);
    if (im) pic = im[1];
    if (!title) {
      title = decodeURIComponent(url.replace(BASE, "").split("/").filter(Boolean).pop() || "视频")
        .replace(/-/g, " ")
        .replace(/\b\w/g, (m) => m.toUpperCase());
    }
    let views = 0;
    const vm = seg.match(/wpp-views[^>]*>\s*([\s\S]{0,40}?)<\/span>/);
    if (vm) views = viewNum(vm[1]);
    out.push({ url: url, title: title, pic: pic, views: views });
  }
  return out;
}

// 详情页取 mp4（<source src> 或 <video src> 或全页正则）
function parseMp4(html) {
  const t = String(html);
  const m =
    t.match(/<source[^>]+src="([^"]+\.mp4[^"]*)"/) ||
    t.match(/<video[^>]+src="([^"]+\.mp4[^"]*)"/) ||
    t.match(/(https:\/\/[^"'\s<>]+\.mp4)(?:\?[^"'\s<>]*)?/);
  if (!m) return "";
  return String(m[1]).replace(/\?_=\d+$/, "");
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

export default class R34Anim extends Spider {
  init(extend) {
    this.htmlCache = {};
    this.catCache = null;
    this.tagCache = null;
    this.log("r34anim ready");
  }

  cacheGet(u) {
    const c = this.htmlCache && this.htmlCache[u];
    return c && Date.now() - c.ts < 180000 ? c.html : "";
  }

  cacheSet(u, h) {
    this.htmlCache = this.htmlCache || {};
    this.htmlCache[u] = { html: h, ts: Date.now() };
  }

  async fetchPage(url) {
    const hit = this.cacheGet(url);
    if (hit) return hit;
    try {
      const r = await this.net.req(url, { headers: headers() });
      if (!r || r.code !== 200) return "";
      this.cacheSet(url, r.content);
      return r.content;
    } catch (e) {
      this.log("fetch failed: " + e);
      return "";
    }
  }

  async restJSON(path) {
    try {
      const r = await this.net.req(BASE + path, { headers: headers() });
      if (!r || r.code !== 200 || !r.content) return null;
      return JSON.parse(r.content);
    } catch (e) {
      return null;
    }
  }

  // 分类：REST 一次拿全（34 个）
  async loadCats() {
    if (this.catCache) return this.catCache;
    const arr = await this.restJSON("/wp-json/wp/v2/categories?per_page=100&orderby=count&order=desc&_fields=name,slug,count");
    const list = [];
    if (Array.isArray(arr)) {
      for (const c of arr) {
        const name = clean(c.name);
        if (!name || !c.slug) continue;
        list.push({ name: name, slug: c.slug, count: c.count || 0 });
      }
    }
    // 兜底：REST 挂了用硬编码
    if (list.length === 0) {
      const hard = "batman bioshock borderlands cyberpunk-2077 dead-or-alive dragon-age elden-ring farcry final-fantasy fortnite-rule-34 league-of-legends left-4-dead legend-of-zelda life-is-strange lollipop-chainsaw mass-effect metal-gear metroid mortal-kombat nier-automata overwatch resident-evil soulcalibur street-fighter tekken the-witcher tomb-raider unsorted-videos world-of-warcraft";
      for (const s of hard.split(" ")) {
        list.push({ name: s.replace(/-/g, " ").replace(/\b\w/g, (m) => m.toUpperCase()), slug: s, count: 0 });
      }
    }
    this.catCache = list;
    this.log("cats: " + list.length);
    return list;
  }

  // 标签：REST 4 页拿全（389 个）
  async loadTags() {
    if (this.tagCache) return this.tagCache;
    const all = [];
    for (let p = 1; p <= 6; p++) {
      const arr = await this.restJSON(
        "/wp-json/wp/v2/tags?per_page=100&page=" + p + "&orderby=name&order=asc&_fields=name,slug,count"
      );
      if (!Array.isArray(arr) || arr.length === 0) break;
      for (const t of arr) {
        const name = clean(t.name);
        if (!name || !t.slug) continue;
        all.push({ name: name, slug: t.slug, count: t.count || 0 });
      }
      if (arr.length < 100) break;
    }
    this.tagCache = all;
    this.log("tags: " + all.length);
    return all;
  }

  groupLetters(tags) {
    const map = {};
    for (const t of tags) {
      const ch = String(t.name).replace(/^[\s\u00a0]+/, "").charAt(0).toUpperCase();
      const key = /[A-Z]/.test(ch) ? ch : /[0-9]/.test(ch) ? "#" : "其他";
      if (!map[key]) map[key] = [];
      map[key].push(t);
    }
    const order = Object.keys(map).sort((a, b) => {
      if (a === "其他") return 1;
      if (b === "其他") return -1;
      if (a === "#") return 1;
      if (b === "#") return -1;
      return a.localeCompare(b);
    });
    return order.map((k) => ({ key: k, items: map[k] }));
  }

  async homeContent(filter) {
    // 照搬站点导航：Home | All Tags | Only 1+ Min | Only 3+ Min | Top 10
    const classes = [{ type_id: "latest", type_name: "最新", type_flag: "0" }];
    classes.push({ type_id: "dur1", type_name: "1分+", type_flag: "0" });
    classes.push({ type_id: "dur3", type_name: "3分+", type_flag: "0" });
    classes.push({ type_id: "top10", type_name: "Top 10", type_flag: "0" });

    // v2：34 个分类不再平铺成 34 个 tab → 挪到 ☰ 抽屉（照站点侧栏 29 个）；标签 tab 变可见
    const cats = await this.loadCats();
    classes.push({ type_id: "tagf", type_name: "标签", type_flag: "0" });
    classes.push({ type_id: "search", type_name: "搜索", type_flag: "1" });
    classes.push({ type_id: "web", type_name: "网页", type_flag: "1" });

    // 排序收进「筛选」（WordPress 的 ?order= / ?orderby=，实测有效）
    const sortF = [
      {
        key: "sort", role: "sort",
        name: "排序",
        value: [
          { n: "最新", v: "date" },
          { n: "最早", v: "asc" },
          { n: "随机", v: "rand" },
        ],
      },
    ];
    const filters = {};
    for (const c of classes) {
      if (c.type_id === "web" || c.type_id === "search" || c.type_id === "top10") continue;
      filters[c.type_id] = sortF;
    }
    // v2：分类从抽屉（ListActivity，tid=c:slug）进 → 照样要有排序组
    for (const c of cats) filters["c:" + c.slug] = sortF;
    return {
      class: classes,
      filters: filters,
      pluginVersion: PLUGIN_VERSION,
      // v4：网络特性声明（同 rule34video 的 net / ttfbMs；之前没声明 → 默认 chunk 256KB/4 路，图片 5）
      // 实测（本机代理 2026-12-20）：
      //   首页 TTFB 0.97-1.51s（一次 3.0s 抖动），245KB，total 1.8-2.4s
      //   缩略图 18KB：TTFB 0.85-1.06s
      //   mp4 130MB：TTFB ~0.9s；1MB单连接 422-442KB/s；4×1MB 1.69MB/s；4×2MB 2.9MB/s
      //   2×1MB 599KB/s、4×512KB 968KB/s、8×512KB 1.84MB/s、单 4MB 1.4MB/s（大块摊薄 TTFB）
      // → 这站 play_url 是 mp4 直链（parse:0）→ 走 pdl，吃 parallel/chunkKB → 1024KB × 4 路
      //   图片 ttfb>800 → App 提到 8 个许可（默认 5）
      net: {
        hosts: ["r34anim.com"],
        ttfbMs: 950,
        chunkKB: 1024,
        parallel: 4,
        images: { parallel: 8, thumbSuffix: "", preload: 2 },
        mode: "slow-ttfb-pdl4",
        note: "TTFB~0.95s；mp4 4x1MB 1.69MB/s、4x2MB 2.9MB/s；图片并发8",
      },
    };
  }

  cardsToList(cards) {
    return cards.map((c) => ({
      vod_id: c.url,
      vod_name: c.title,
      vod_pic: c.pic,
      vod_remarks: c.dur || "",
      views: c.views || 0,
    }));
  }

  async categoryContent(tid, pg, filter, extend) {
    const p = Number(pg) || 1;
    void filter;

    if (tid === "web") {
      try {
        openWeb({ url: BASE + "/" });
      } catch (e) {
        this.log("openWeb failed: " + e);
      }
      return this.page([], 1, PAGE_SIZE, 0);
    }
    if (tid === "search") {
      try {
        openWeb({ url: BASE + "/?s=" });
      } catch (e) {
        this.log("openWeb failed: " + e);
      }
      return this.page([], 1, PAGE_SIZE, 0);
    }

    // 标签：字母层 → 标签 → 视频
    if (tid === "tagf") {
      const tags = await this.loadTags();
      const list = this.groupLetters(tags).map((g) => ({
        vod_id: "seg:" + g.key,
        vod_name: g.key,
        vod_pic: "",
        vod_remarks: g.items.length + " 个",
        vod_tag: "folder",
      }));
      return this.page(list, 1, Math.max(list.length, 1), Math.max(list.length, 1));
    }
    if (tid.indexOf("seg:") === 0) {
      const key = tid.substring(4);
      const tags = await this.loadTags();
      const g = this.groupLetters(tags).find((x) => x.key === key);
      const list = (g ? g.items : []).map((t) => ({
        vod_id: "t:" + t.slug,
        vod_name: t.name,
        vod_pic: "",
        vod_remarks: t.count ? t.count + " 个" : "标签",
        vod_tag: "folder",
      }));
      return this.page(list, 1, Math.max(list.length, 1), Math.max(list.length, 1));
    }

    const sel = (extend && extend.sort) || "date";
    let q = "";
    if (sel === "asc") q = "?order=asc";
    else if (sel === "rand") q = "?orderby=rand";

    // Top 10 是独立页面（wpp-list 结构），单独解析
    if (tid === "top10") {
      const html = await this.fetchPage(BASE + "/top-10-sfm-rule34-videos/");
      const cards = html ? parseTop10(html) : [];
      return this.page(this.cardsToList(cards), 1, Math.max(cards.length, 1), Math.max(cards.length, 1));
    }

    let url = "";
    if (tid === "dur1" || tid === "dur3") {
      const slug = tid === "dur1" ? "1-min" : "3-min";
      url = BASE + "/rule34-tag/" + slug + "/" + (p > 1 ? "page/" + p + "/" : "") + q;
    } else if (tid.indexOf("t:") === 0) {
      url = BASE + "/rule34-tag/" + tid.substring(2) + "/" + (p > 1 ? "page/" + p + "/" : "") + q;
    } else if (tid.indexOf("c:") === 0) {
      url = BASE + "/rule34/" + tid.substring(2) + "/" + (p > 1 ? "page/" + p + "/" : "") + q;
    } else {
      url = BASE + "/" + (p > 1 ? "page/" + p + "/" : "") + q;
    }

    const html = await this.fetchPage(url);
    if (!html) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
    const cards = parseCards(html);
    if (cards.length === 0) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
    return this.page(this.cardsToList(cards), p, PAGE_SIZE, pageTotal(html, p, cards.length));
  }

  async detailContent(ids) {
    const list = [];
    for (const raw of ids) {
      const id = String(raw);
      const pageUrl = id.indexOf("http") === 0 ? id : BASE + id;
      const html = await this.fetchPage(pageUrl);

      let title = "";
      let pic = "";
      let mp4 = "";
      let desc = "";
      let views = 0;
      let author = "";
      let source = "";
      let sound = "";
      let dur = "";
      const cats = [];
      const tags = [];
      if (html) {
        const h1 = html.match(/<h1[^>]*>([\s\S]{0,200}?)<\/h1>/);
        if (h1) title = clean(h1[1]);
        if (!title) {
          const t = html.match(/<title>([^<]*)<\/title>/);
          if (t) title = clean(t[1]);
        }
        const og =
          html.match(/property="og:image"\s+content="([^"]+)"/) ||
          html.match(/content="([^"]+)"\s+property="og:image"/);
        if (og) pic = og[1];
        mp4 = parseMp4(html);
        // v2：og:description / views / 分类 / 标签 / Author·Source·Sound·Duration
        const ogd = html.match(/property="og:description"[^>]*content="([^"]*)"/) ||
          html.match(/content="([^"]*)"[^>]*property="og:description"/);
        if (ogd) desc = clean(ogd[1]);
        const em = html.match(/fa-eye[^>]*>\s*<\/i>\s*\(([\d,]+)\)/);
        if (em) views = parseInt(em[1].replace(/,/g, ""), 10) || 0;
        // 只在 meta-single 里找（详情页菜单里也有一堆 class 含 category 的 li）
        const msm = html.match(/<ul[^>]*class="[^"]*meta-single[^"]*"[^>]*>([\s\S]{0,800}?)<\/ul>/);
        if (msm) {
          const cre = /<a\b[^>]*href="[^"]*\/rule34\/([^"\/]+)\/"[^>]*>([\s\S]{0,80}?)<\/a>/g;
          let c;
          while ((c = cre.exec(msm[1])) !== null) {
            const nm = clean(c[2]);
            if (nm) cats.push({ slug: c[1], name: nm });
          }
        }
        const tm = html.match(/<div[^>]*class="[^"]*post-tags2[^"]*"[^>]*>([\s\S]{0,3000}?)<\/div>/);
        if (tm) {
          const tre = /<a\b[^>]*href="[^"]*\/rule34-tag\/([^"\/]+)\/"[^>]*>([\s\S]{0,80}?)<\/a>/g;
          let t2;
          while ((t2 = tre.exec(tm[1])) !== null) {
            const nm = clean(t2[2]);
            if (nm) tags.push({ slug: t2[1], name: nm });
          }
        }
        const am = html.match(/<strong>\s*Author:\s*<\/strong>\s*(?:<a[^>]*>([\s\S]{0,80}?)<\/a>)?/i);
        if (am) author = clean(am[1] || "");
        const sm = html.match(/<strong>\s*Source:\s*<\/strong>\s*(?:<a[^>]*href="([^"]+)"[^>]*>([\s\S]{0,200}?)<\/a>)?/i);
        if (sm) source = clean(sm[1] || "");
        const sdm = html.match(/<strong>\s*Sound:\s*<\/strong>\s*([^<]{0,40})/i);
        if (sdm) sound = clean(sdm[1]);
        const ddm = html.match(/<strong>\s*Duration:\s*<\/strong>\s*([^<]{0,40})/i);
        if (ddm) dur = clean(ddm[1]);
      }

      const lines = [];
      if (desc) lines.push(desc);
      if (author) lines.push("作者：" + author);
      if (source) lines.push("来源：" + source);
      if (sound) lines.push("声音：" + sound);
      if (dur) lines.push("时长：" + dur);
      if (views) lines.push("观看：" + views);
      if (cats.length) {
        lines.push("#分类|" + cats.map((c) => '[a=cr:{"id":"c:' + c.slug + '"}/]' + c.name + "[/a]").join(" · "));
      }
      if (tags.length) {
        lines.push("#标签|" + tags.map((t) => '[a=cr:{"id":"t:' + t.slug + '"}/]' + t.name + "[/a]").join(" · "));
      }
      if (!lines.length) lines.push(mp4 ? "mp4 直链" : "未找到视频地址");

      list.push({
        vod_id: pageUrl,
        vod_name: title || "R34Anim",
        vod_pic: pic,
        vod_content: lines.join("\n"),
        vod_play_from: "R34Anim",
        vod_play_url: "正片$" + (mp4 || pageUrl),
        vod_views: views,
        views: views,
        vod_remarks: dur || "",
      });
    }
    return { list: list };
  }

  async playerContent(flag, id, vipFlags) {
    void flag;
    void vipFlags;
    const pageUrl = String(id);
    let mp4 = pageUrl.indexOf(".mp4") > 0 ? pageUrl : "";
    if (!mp4) {
      const html = await this.fetchPage(pageUrl);
      mp4 = html ? parseMp4(html) : "";
    }
    if (!mp4) return { parse: 0, url: "", msg: "没找到视频地址" };
    return {
      parse: 0,
      url: mp4,
      header: { "User-Agent": UA, "Referer": BASE + "/" },
    };
  }

  async searchContent(key, quick, pg = "1") {
    void quick;
    const p = Number(pg) || 1;
    const url = BASE + "/" + (p > 1 ? "page/" + p + "/" : "") + "?s=" + encodeURIComponent(key);
    const html = await this.fetchPage(url);
    if (!html) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
    const cards = parseCards(html);
    if (cards.length === 0) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
    return this.page(this.cardsToList(cards), p, PAGE_SIZE, pageTotal(html, p, cards.length));
  }

  /**
   * v2：☰ 抽屉 —— 照站点 Expand Sidebar 的「Rule 34 Categories」29 个（顺序照侧栏）
   */
  async action(op) {
    const s = String(op == null ? "" : op);
    // v3：MainActivity 的「标签」tab（id=tagf）是特别分支 → ListActivity MODE_TAGS →
    //     action("tags|") 要 {groups:[{letter, items:[{name, id}]}]}（App 的字母分组标签页）
    if (s === "tags|") {
      const tags = await this.loadTags();
      const gg = this.groupLetters(tags);
      return {
        groups: gg.map((g) => ({
          letter: g.key,
          items: g.items.map((t) => ({ name: t.name, id: "t:" + t.slug })),
        })),
      };
    }
    if (s === "side|") {
      const cats = await this.loadCats();
      const want = ["Batman", "Bioshock", "Borderlands", "Cyberpunk 2077", "Dead or Alive", "Dragon Age",
        "Elden Ring", "Far Cry", "Final Fantasy", "Fortnite", "League of Legends", "Left 4 Dead",
        "Legend of Zelda", "Life is Strange", "Lollipop Chainsaw", "Mass Effect", "Metal Gear", "Metroid",
        "Mortal Kombat", "Nier Automata", "Overwatch", "Resident Evil", "Soulcalibur", "Street Fighter",
        "Tekken", "The Witcher", "Tomb Raider", "Unsorted Videos", "World of Warcraft"];
      const byName = {};
      for (const c of cats) byName[String(c.name).toLowerCase()] = c;
      const items = [];
      for (const n of want) {
        const c = byName[n.toLowerCase()];
        if (c) items.push({ name: c.name, id: "c:" + c.slug });
      }
      return { groups: [{ name: "分类", items: items }] };
    }
    return [];
  }

}
