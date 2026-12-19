import { Spider } from "catvod";

// ============================================================
// wp-rest.js —— 通用 WordPress REST 数据源引擎
//
// 目的：把「同一族站点」的解析逻辑抽成一份引擎，站点差异只落在 config.json 的 ext 里。
//      { "api": "./wp-rest.js", "ext": { "base": "https://example.com", ... } }
//
// 引擎能力（全部走 WP 标准接口，不抓 HTML）：
//   homeContent     → tab（ext.cats 或 /wp-json/wp/v2/categories）
//   categoryContent → /wp-json/wp/v2/posts（可按分类/标签过滤、分页）
//   detailContent   → /wp-json/wp/v2/posts?slug=…（标题/正文图/分类）
//   action("gal|")  → 正文图片（图集页）
//   searchContent   → /wp-json/wp/v2/posts?search=…
//   action("side|") → 标签分面（ext.tags 打开时）
//
// ext 可配项（全部可选，除 base）：
//   base           站点根地址，必须有
//   kind           "gallery" | "video"，写进每张卡的 vod_type（默认 gallery）
//   pageSize       每页条数，默认 30（WP 上限 100）
//   cats           [{ id, name }]，指定 tab；缺省则自动拉分类
//   maxCats        自动拉分类时最多几个 tab，默认 8
//   countFrom      "content" | "slug" | "none"：卡片角标 NP 的来源，默认 content
//   slugCountRe    countFrom=slug 时的正则（字符串），默认 "(?:^|-)(\\d{1,4})-photos?(?:-|$)"
//   coverFrom      "content" | "featured"，默认 content（正文第一张图）
//   stripCoverRe   角标计数时剔除的图片 URL 正则（字符串），例如封面拼图
//   tags           true 时侧栏给标签分面
//   fields         覆盖默认请求字段（进阶）
// ============================================================

const DEFAULT_SLUG_RE = "(?:^|-)(\\d{1,4})-photos?(?:-|$)";
const IMG_RE_SRC = '(?:data-src|src)="(https?:\\/\\/[^"]+?\\.(?:webp|jpe?g|png|gif)(?:\\?[^"]*)?)"';

function strip(s) {
  return String(s || "")
    .replace(/<[^>]*>/g, "")
    .replace(/&#8211;|&ndash;/g, "–").replace(/&#8217;|&rsquo;/g, "'")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (m, c) => { try { return String.fromCharCode(Number(c)); } catch (e) { return " "; } })
    .replace(/\s+/g, " ")
    .trim();
}

function imagesOf(html) {
  const out = [];
  const seen = {};
  let m;
  const re = new RegExp(IMG_RE_SRC, "gi");
  while ((m = re.exec(String(html || ""))) !== null) {
    const src = m[1];
    if (seen[src]) continue;
    seen[src] = 1;
    out.push(src);
  }
  return out;
}

/* 大小写无关取响应头（X-WP-Total / X-WP-TotalPages） */
function headerOf(headers, name) {
  if (!headers) return "";
  const want = String(name || "").toLowerCase();
  for (const k of Object.keys(headers)) {
    if (String(k).toLowerCase() === want) return String(headers[k] == null ? "" : headers[k]);
  }
  return "";
}

export default class WpRest extends Spider {
  init(extend) {
    let cfg = {};
    try {
      cfg = typeof extend === "string" ? JSON.parse(extend || "{}") : (extend || {});
    } catch (e) { cfg = {}; }
    this.cfg = cfg || {};
    this.base = String(this.cfg.base || "").replace(/\/+$/, "");
    this.kind = this.cfg.kind || "gallery";
    this.pageSize = Math.min(100, Math.max(1, Number(this.cfg.pageSize) || 30));
    this.cover = this.cfg.coverFrom || "content";
    this.countFrom = this.cfg.countFrom || "content";
    this.slugRe = new RegExp(this.cfg.slugCountRe || DEFAULT_SLUG_RE, "i");
    this.stripCoverRe = this.cfg.stripCoverRe ? new RegExp(this.cfg.stripCoverRe, "i") : null;
    this.cats = Array.isArray(this.cfg.cats) ? this.cfg.cats : null;
    this.maxCats = Number(this.cfg.maxCats) || 8;
    this.withTags = !!this.cfg.tags;
    this.cfgCache = { cats: null, tags: null };
    this.postCache = {};
  }

  // ---------- 基础 ----------
  /** 返回正文 + 响应头（X-WP-Total 等） */
  async reqFull(path) {
    if (!this.base) return { text: "", headers: {} };
    const url = path.indexOf("http") === 0 ? path : this.base + path;
    const r = await this.net.req(url, {
      headers: {
        "Accept": "application/json",
        "Accept-Language": "en-US,en;q=0.9",
        "Referer": this.base + "/",
      },
      redirect: 1,
    });
    const c = r && (r.content !== undefined ? r.content : r.body);
    return { text: typeof c === "string" ? c : "", headers: (r && r.headers) || {} };
  }

  async req(path) {
    return (await this.reqFull(path)).text;
  }

  /** 返回解析好的 JSON + 响应头 */
  async apiFull(path) {
    const rr = await this.reqFull("/wp-json" + path);
    if (!rr.text) return { data: null, headers: rr.headers };
    try { return { data: JSON.parse(rr.text), headers: rr.headers }; }
    catch (e) { return { data: null, headers: rr.headers }; }
  }

  async api(path) {
    return (await this.apiFull(path)).data;
  }

  /** 从详情 URL 取 slug：取路径最后一段（兼容 /2026/11/post-slug/ 日期永久链接） */
  slugOf(url) {
    const path = String(url || "").replace(this.base, "").split("?")[0].split("#")[0];
    const segs = path.split("/").filter(Boolean);
    const last = segs.length ? segs[segs.length - 1] : "";
    return last.replace(/\.html?$/, "");
  }

  page(list, pg, limit, total) {
    return {
      list: list || [],
      page: pg,
      limit: limit,
      total: total || (list ? list.length : 0),
      pagecount: Math.max(1, Math.ceil((total || 0) / Math.max(1, limit))),
    };
  }

  /** 该站的"非正文图"正则（如封面拼图），用于角标口径统一 */
  isNoise(url) {
    return this.stripCoverRe ? this.stripCoverRe.test(String(url || "")) : false;
  }

  photosOf(post) {
    const content = (post && post.content && post.content.rendered) || "";
    const all = imagesOf(content).filter((u) => !this.isNoise(u));
    if (this.countFrom === "slug") {
      const m = String((post && post.slug) || "").match(this.slugRe);
      return m ? Number(m[1]) : all.length;
    }
    if (this.countFrom === "none") return 0;
    return all.length;
  }

  coverOf(post) {
    if (this.cover === "featured") {
      const f = this.featuredOf(post);
      if (f) return f;
    }
    const content = (post && post.content && post.content.rendered) || "";
    const all = imagesOf(content);
    const real = all.filter((u) => !this.isNoise(u));
    return (real[0] || all[0] || "");
  }

  toCard(post) {
    const slug = String(post.slug || "");
    const link = String(post.link || (this.base + "/" + slug + "/"));
    const title = post.title && post.title.rendered ? strip(post.title.rendered) : slug;
    const n = this.photosOf(post);
    const card = {
      vod_id: link,
      vod_name: title,
      vod_pic: this.coverOf(post),
      vod_remarks: n > 0 ? n + "P" : (this.kind === "gallery" ? "图集" : ""),
      vod_type: this.kind,
    };
    if (this.cfg.showDate && post.date) card.vod_meta = String(post.date).slice(0, 10);
    return card;
  }

  fields() {
    let f = this.cfg.fields || "id,slug,link,title,content,categories,date,featured_media";
    if (this.cover === "featured") {
      if (f.indexOf("featured_media") < 0) f += ",featured_media";
      if (f.indexOf("_embedded") < 0) f += ",_links,_embedded";
    }
    return f;
  }

  /** _embed=wp:featuredmedia 带来的站点真实缩略图（600×315 那个），不是正文第一张 */
  featuredOf(post) {
    try {
      const e = post && post._embedded && post._embedded["wp:featuredmedia"];
      const u = e && e[0] && e[0].source_url;
      return u ? String(u) : "";
    } catch (e) { return ""; }
  }

  // ---------- 首页 ----------
  async loadCats() {
    if (this.cats) return this.cats;
    if (this.cfgCache.cats) return this.cfgCache.cats;
    const arr = await this.api("/wp/v2/categories?per_page=100&orderby=count&order=desc&_fields=id,name,slug,count");
    const list = (arr || []).filter((c) => Number(c.count) > 0).slice(0, this.maxCats)
      .map((c) => ({ id: String(c.id), name: strip(c.name) || c.slug }));
    this.cfgCache.cats = list;
    return list;
  }

  async homeContent() {
    const cls = [{ type_id: "latest", type_name: "最新" }];
    try {
      for (const c of await this.loadCats()) cls.push({ type_id: "cat:" + c.id, type_name: c.name });
    } catch (e) { }
    return { class: cls };
  }

  // ---------- 列表 ----------
  async listRest(query, pg) {
    const embed = this.cover === "featured" ? "&_embed=wp:featuredmedia" : "";
    const url = "/wp/v2/posts?per_page=" + this.pageSize + "&page=" + pg +
      "&_fields=" + encodeURIComponent(this.fields()) + embed + (query || "");
    const rr = await this.apiFull(url);
    const arr = rr.data;
    if (!arr || !arr.length) return this.page([], pg, this.pageSize, (pg - 1) * this.pageSize);
    const list = arr.map((p) => this.toCard(p));
    // 2026-12-20：真总数在响应头 X-WP-Total / X-WP-TotalPages（MissKon: 51868 条 = 2594 页）
    // 旧逻辑 arr.length>=pageSize → pg*pageSize+1 → only pagecount 2（所有站都假）
    let total = parseInt(headerOf(rr.headers, "x-wp-total"), 10) || 0;
    if (!total) {
      const tp = parseInt(headerOf(rr.headers, "x-wp-totalpages"), 10) || 0;
      if (tp) total = tp * this.pageSize;
    }
    if (!total) total = arr.length >= this.pageSize ? pg * this.pageSize + 1
      : (pg - 1) * this.pageSize + arr.length;
    return this.page(list, pg, this.pageSize, total);
  }

  async categoryContent(tid, pg, filter, extend) {
    const p = Math.max(1, Number(pg) || 1);
    const t = String(tid || "latest");
    const ext = extend || {};
    const media = String(ext.media || "");
    if (media.indexOf("tag:") === 0) return this.listRest("&tags=" + encodeURIComponent(media.substring(4)), p);
    if (t.indexOf("cat:") === 0) return this.listRest("&categories=" + t.substring(4), p);
    return this.listRest("", p);
  }

  // ---------- 详情 ----------
  async fetchBySlug(slug) {
    const key = String(slug || "");
    if (this.postCache && this.postCache[key]) return this.postCache[key];
    const embed = this.cover === "featured" ? "&_embed=wp:featuredmedia" : "";
    const arr = await this.api("/wp/v2/posts?slug=" + encodeURIComponent(slug) +
      "&_fields=" + encodeURIComponent(this.fields()) + embed);
    const post = (arr && arr.length) ? arr[0] : null;
    if (post && this.postCache) this.postCache[key] = post;
    return post;
  }

  async detailContent(ids) {
    const raw = String((ids && ids[0]) || "");
    const pageUrl = raw.indexOf("http") === 0 ? raw : this.base + raw;
    const slug = this.slugOf(pageUrl);
    if (!slug) return { list: [] };

    const post = await this.fetchBySlug(slug);
    if (!post) return { list: [] };

    const title = strip((post.title && post.title.rendered) || slug);
    const imgs = imagesOf((post.content && post.content.rendered) || "").filter((u) => !this.isNoise(u));
    const cats = (post.categories || []).map(String);
    if (!this.cats && !this.cfgCache.cats) {
      try { await this.loadCats(); } catch (e) { }
    }
    const catNames = (this.cats || this.cfgCache.cats || [])
      .filter((c) => cats.indexOf(c.id) >= 0).map((c) => c.name);

    const lines = [];
    if (catNames.length) lines.push("分类：" + catNames.join(" / "));
    if (imgs.length) lines.push("共 " + imgs.length + " 张");

    const main = {
      vod_id: pageUrl,
      vod_name: title || slug,
      vod_pic: imgs[0] || this.coverOf(post),
      vod_remarks: imgs.length ? imgs.length + "P" : "",
      vod_content: lines.join("\n"),
      vod_play_from: "",
      vod_play_url: "",
      gallery: this.kind === "gallery" || imgs.length > 0,
    };

    // 2026-12-20：可按 ext.recs=8 在同分类里拿相关推荐（wp-rest 以前 detail 只返主条目，相关=0）
    const out = [main];
    const nRec = Math.max(0, Math.min(12, Number(this.cfg.recs) || 0));
    if (nRec > 0 && cats.length) {
      try {
        const q = "/wp/v2/posts?per_page=" + nRec + "&exclude=" + encodeURIComponent(String(post.id || "")) +
          "&categories=" + encodeURIComponent(cats.join(",")) +
          "&_fields=" + encodeURIComponent(this.fields()) +
          (this.cover === "featured" ? "&_embed=wp:featuredmedia" : "");
        const rel = await this.api(q);
        if (Array.isArray(rel)) {
          const seen = {};
          seen[String(post.id || "")] = 1;
          for (const rp of rel) {
            if (!rp || seen[String(rp.id)] ) continue;
            seen[String(rp.id)] = 1;
            out.push(this.toCard(rp));
            if (out.length >= nRec + 1) break;
          }
        }
      } catch (e) { }
    }
    return { list: out };
  }

  async galleryImages(pageUrl) {
    const slug = this.slugOf(pageUrl);
    const post = await this.fetchBySlug(slug);
    if (!post) return [];
    return imagesOf((post.content && post.content.rendered) || "").filter((u) => !this.isNoise(u));
  }

  // ---------- 搜索 ----------
  async searchContent(key, quick, pg) {
    const p = Math.max(1, Number(pg) || 1);
    const kw = String(key || "").trim();
    if (!kw) return this.page([], p, this.pageSize, 0);
    return this.listRest("&search=" + encodeURIComponent(kw), p);
  }

  async playerContent() {
    return { parse: 0, url: "", msg: this.kind === "gallery" ? "图集站，没有视频" : "该站未提供直链" };
  }

  // ---------- 侧栏（可选）----------
  async loadTags() {
    if (this.cfgCache.tags) return this.cfgCache.tags;
    const arr = await this.api("/wp/v2/tags?per_page=60&orderby=count&order=desc&_fields=id,name,slug,count");
    const list = (arr || []).map((t) => ({
      id: "tag:" + t.id,
      name: strip(t.name) || t.slug,
      count: String(t.count || ""),
    }));
    this.cfgCache.tags = list;
    return list;
  }

  async action(action) {
    const raw = String(action || "");

    if (raw.indexOf("gal|") === 0) {
      const u = raw.substring(4).replace(/^gal:\/\//, "");
      const pageUrl = u.indexOf("http") === 0 ? u : this.base + u;
      const imgs = await this.galleryImages(pageUrl);
      return { list: imgs.map((x) => ({ url: x })) };
    }

    if (raw.indexOf("side|") === 0) {
      if (!this.withTags) return { groups: [] };
      try {
        const tags = await this.loadTags();
        if (!tags.length) return { groups: [] };
        return { groups: [{ name: "热门标签", facet: "tagsearch", items: tags }] };
      } catch (e) {
        return { groups: [] };
      }
    }

    if (raw.indexOf("facet|") === 0) {
      const parts = raw.split("|");
      const kind = String(parts[1] || "");
      const kw = String(parts[2] || "").trim();
      const pg = Math.max(1, Number(parts[3] || 1) || 1);
      if (kind !== "tags") return { items: [] };
      const q = "/wp/v2/tags?per_page=100&page=" + pg +
        (kw ? "&search=" + encodeURIComponent(kw) : "&orderby=count&order=desc") +
        "&_fields=id,name,slug,count";
      const arr = await this.api(q);
      return {
        items: (arr || []).map((t) => ({
          id: "tag:" + t.id,
          name: strip(t.name) || t.slug,
          count: String(t.count || ""),
        })),
      };
    }

    return "";
  }
}
