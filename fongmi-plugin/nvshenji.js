// nvshenji（nvshenji.xyz 女神集）—— BiliTV / catvod QuickJS 插件
//
// 站点：PBootCMS 纯套图站（没有视频）
//   首页 /                                最近更新 25 条，无分页（?page=2 返回同一批）
//   分类 /weimi-60/ /tiefen/ /daoyu/ /rihan/ /cos/ /zonghe/
//        综合子类 /OnlyFans/ /zhuanchang/ /jianzhang/ /miyu/ /sifang/（各自独立列表）
//        分页：/<slug>/ → /<slug>_2/ … /<slug>_N/（页尾「当前页/总页数」1/11）
//   女神 /nvshen/                         14 个模特入口（person 列表，无分页）
//        个人页 /<slug>.html 里的 JS: fetch('/author.php?author=' + encodeURIComponent('<名字>') + '&id=<id>')
//   详情 /<id>.html                        h1.focusbox-title / 上传时间 / 照片数量N张 / 分类 / 阅读
//        正文 <article id="lightgallery"> 一串 <img src="/static/upload/image/...">
//        相关推荐 <ul id = "like">（8 条，含当前自身；每条卡片带 /tags/<中文>）
//   搜索 /search/?keyword=<词>&page=N      实测 20 条/页，1/14
//   标签 /tags/<中文>                      实测 404 或返回不相关详情页 → 不直连，标签 chip 走站内搜索
//
// 约定：
//   - 纯图集：detailContent 的 gallery:true / vod_play_from / vod_play_url:"图集$<详情URL>"
//   - action("gal|<url>") 返回 { list:[{url}], tags:[{name}] }
//   - id 前缀（都路由到 categoryContent，除 s: 由 App 走搜索）：
//       c:<站点路径>      分类列表（如 c:/miyu/）
//       goddess           女神列表（/nvshen/）
//       p:/models/nvshen/<作者名URL编码>  该作者的作品（/author.php JSON）
//       s:<标签>          标签 chip → 搜索（App DetailActivity 识别 s: 前缀）
//
import { Spider, openWeb } from "catvod";

const BASE = "https://nvshenji.xyz";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SITE = "女神集";
const PLUGIN_VERSION = "2026-12-16.1";
const PAGE_SIZE = 20;

// 首页 tab → tid
const TABS = [
  { type_id: "latest", type_name: "最新" },
  { type_id: "c:/weimi-60/", type_name: "微密" },
  { type_id: "c:/tiefen/", type_name: "铁粉空间" },
  { type_id: "c:/daoyu/", type_name: "岛遇" },
  { type_id: "c:/rihan/", type_name: "日韩" },
  { type_id: "c:/cos/", type_name: "cosplay" },
  { type_id: "c:/zonghe/", type_name: "综合" },
  { type_id: "goddess", type_name: "女神" },
  { type_id: "web", type_name: "网页" },
];

// 综合页下拉子类（站点导航；各自是独立路径）
const ZONGHE_SUB = [
  { n: "全部", v: "" },
  { n: "OnlyFans", v: "/OnlyFans/" },
  { n: "专场", v: "/zhuanchang/" },
  { n: "舰长", v: "/jianzhang/" },
  { n: "秘语空间", v: "/miyu/" },
  { n: "私房", v: "/sifang/" },
];

function hdrs(ref) {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Referer": ref || BASE + "/",
  };
}

function decode(s) {
  return String(s == null ? "" : s)
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, d) => String.fromCharCode(parseInt(d, 16)))
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
}

function clean(s) {
  return decode(String(s == null ? "" : s).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function abs(u) {
  const s = String(u || "").trim();
  if (!s) return "";
  if (s.indexOf("http") === 0) return s;
  return BASE + (s.charAt(0) === "/" ? s : "/" + s);
}

/** 去掉 ?t={pboot:time} 之类的查询串（站点封面懒加载 URL 带的缓存参数） */
function barePic(u) {
  const s = String(u || "").trim();
  const q = s.indexOf("?");
  return q >= 0 ? s.substring(0, q) : s;
}

/** 列表页 URL：/<slug>/ 第 1 页，/<slug>_N/ 第 N 页 */
function listUrl(path, p) {
  const s = String(path || "/");
  if (p <= 1) return BASE + s;
  return BASE + s.replace(/\/+$/, "") + "_" + p + "/";
}

/** 列表卡片。结构见文件头注释。 */
function parseCards(html) {
  const out = [];
  const seen = {};
  const parts = String(html || "").split(/<li class="lpost\b/).slice(1);
  for (const raw of parts) {
    const b = raw.substring(0, 3000);
    const hm = b.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]{0,300}?)<\/a>/);
    if (!hm) continue;
    const id = abs(hm[1]);
    if (!id || seen[id]) continue;
    const title = clean(hm[2]);
    if (!title) continue;
    seen[id] = 1;

    const im = b.match(/<img[^>]*data-src="([^"]+)"/) || b.match(/<img[^>]*src="([^"]+)"/);
    const pic = im ? abs(barePic(im[1])) : "";
    const bm = b.match(/<span class="badge[^"]*"[^>]*>\s*([^<]{1,14}?)\s*<\/span>/);
    const badge = bm ? bm[1].trim() : "";
    const tm = b.match(/<time[^>]*>([\s\S]{0,200}?)<\/time>/);
    const dm = (tm ? tm[1] : "").match(/(\d{4}-\d{2}-\d{2})/);
    const date = dm ? dm[1] : "";
    const vm = b.match(/<span class="visits">\s*(\d+)\s*<\/span>/);
    const views = vm ? parseInt(vm[1], 10) || 0 : 0;
    const cm = b.match(/<a href="([^"]+)" class="item-meta"[^>]*>\s*([^<]{1,30})<\/a>/);
    const cat = cm ? { path: cm[1], name: clean(cm[2]) } : null;

    out.push({ id, title, pic, badge, date, views, cat });
  }
  return out;
}

function toCard(c) {
  return {
    vod_id: c.id,
    vod_name: c.title,
    vod_pic: c.pic,
    vod_remarks: c.badge || "",
    views: c.views || 0,          // 「阅读数」→ App 封面左下角 ▶ 角标（CardAdapter 读 views）
    added: c.date || "",          // 上传日期（SpiderManager.parseList 读 added；列表卡暂不显示）
    vod_type: "gallery",
    vod_meta: c.cat ? c.cat.name : "",
  };
}

/** 详情正文图（只取 <article id="lightgallery"> 里的，避免把封面占位/相关推荐图算进来） */
function articleImages(html) {
  const text = String(html || "");
  const i = text.indexOf("<article");
  const j = text.indexOf("</article>", i > 0 ? i : 0);
  const seg = i >= 0 && j > i ? text.substring(i, j) : text;
  const out = [];
  const seen = {};
  const re = /<img[^>]*src="([^"]+)"/g;
  let m;
  while ((m = re.exec(seg)) !== null) {
    const u = abs(decode(m[1]));
    if (!u || seen[u]) continue;
    seen[u] = 1;
    out.push(u);
  }
  return out;
}

/** 相关推荐区（<ul id = "like">）：返回 8 条卡片 + 当前这篇自身的标签 */
function parseRelated(html, selfUrl) {
  const text = String(html || "");
  const i = text.indexOf('id = "like"');
  if (i < 0) return { recs: [], selfTags: [] };
  const j = text.indexOf("</ul>", i);
  const block = text.substring(i, j > i ? j : i + 40000);
  const recs = [];
  let selfTags = [];
  const selfPath = selfUrl.replace(/^https?:\/\/[^/]+/i, "");
  const parts = block.split(/<li class="d-flex\b/).slice(1);
  for (const raw of parts) {
    const b = raw.substring(0, 4000);
    const hm = b.match(/<h2[^>]*>\s*<a href="([^"]+)"[^>]*>([\s\S]{0,300}?)<\/a>/);
    if (!hm) continue;
    const link = hm[1];
    const title = clean(hm[2]);
    if (!title) continue;
    const im = b.match(/<img[^>]*data-src="([^"]+)"/) || b.match(/<img[^>]*src="([^"]+)"/);
    const pic = im ? abs(barePic(im[1])) : "";
    const vm = b.match(/<span class="visits">\s*(\d+)\s*<\/span>/);
    const views = vm ? parseInt(vm[1], 10) || 0 : 0;
    const tm = b.match(/<time[^>]*>([\s\S]{0,200}?)<\/time>/);
    const dm = (tm ? tm[1] : "").match(/(\d{4}-\d{2}-\d{2})/);
    const date = dm ? dm[1] : "";
    const tags = [];
    const tre = /href="\/tags\/([^"]+)" class="tag-item">([^<]+)<\/a>/g;
    let tm2;
    while ((tm2 = tre.exec(b)) !== null) {
      const t = clean(tm2[2]);
      if (t && tags.indexOf(t) < 0) tags.push(t);
    }
    if (link === selfPath) selfTags = tags;
    recs.push({ id: abs(link), title, pic, views, date });
  }
  return { recs, selfTags };
}

class Nvshenji extends Spider {
  async getHtml(url) {
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content || "";
    } catch (e) { html = ""; }
    return html;
  }

  async homeContent() {
    const filters = {};
    filters["c:/zonghe/"] = [
      { key: "sub", name: "综合子类", value: ZONGHE_SUB },
    ];
    return {
      class: TABS,
      filters: filters,
      pluginVersion: PLUGIN_VERSION,
    };
  }

  /** 列表：网站分类页（带 _N 分页） */
  async listFrom(path, p) {
    const url = listUrl(path, p);
    const html = await this.getHtml(url);
    if (!html) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
    const cards = parseCards(html);
    const pm = html.match(/当前页\/总页数">\s*\d+\s*\/\s*(\d+)\s*</);
    const pages = pm ? parseInt(pm[1], 10) || 0 : 0;
    const total = pages ? pages * PAGE_SIZE : (p - 1) * PAGE_SIZE + cards.length;
    return this.page(cards.map(toCard), p, PAGE_SIZE, total);
  }

  /** 首页「最近更新」：25 条固定，站点不翻页（?page=2 返回同一批） */
  async latest() {
    const html = await this.getHtml(BASE + "/");
    const cards = html ? parseCards(html) : [];
    return this.page(cards.map(toCard), 1, cards.length || PAGE_SIZE, cards.length);
  }

  /** /nvshen/ 女神列表（14 人，单页）。卡片带 vod_tag:folder → App 渲染成文字行下钻 */
  async goddessList() {
    const html = await this.getHtml(BASE + "/nvshen/");
    const cards = [];
    if (html) {
      const parts = html.split(/<li class="lpost\b/).slice(1);
      for (const raw of parts) {
        const b = raw.substring(0, 3000);
        if (b.indexOf('id="goddess"') < 0) continue;
        const hm = b.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]{0,200}?)<\/a>/);
        if (!hm) continue;
        const name = (b.match(/data-author="([^"]+)"/) || [])[1] || clean(hm[2]);
        if (!name) continue;
        const im = b.match(/<img[^>]*data-src="([^"]+)"/);
        cards.push({
          vod_id: "p:/models/nvshen/" + encodeURIComponent(name),
          vod_name: clean(hm[2]) || name,
          vod_pic: im ? abs(barePic(im[1])) : "",
          vod_tag: "folder",
        });
      }
    }
    const out = this.page(cards, 1, cards.length || PAGE_SIZE, cards.length);
    out.listTitle = "女神列表";
    out.listStyle = "person";
    return out;
  }

  /** 女神个人作品：/author.php?author=<名字> 返回 JSON {total, list:[{id,title,ico,date}]} */
  async authorWorks(tid, p) {
    const name = decodeURIComponent(tid.substring("p:/models/nvshen/".length));
    let data = null;
    try {
      const r = await this.net.req(BASE + "/author.php?author=" + encodeURIComponent(name),
        { headers: hdrs(BASE + "/nvshen/") });
      if (r && r.code === 200) {
        try { data = JSON.parse(r.content || ""); } catch (e) { data = null; }
      }
    } catch (e) { data = null; }
    const list = data && Array.isArray(data.list) ? data.list : [];
    const cards = list.map((it) => ({
      vod_id: BASE + "/" + it.id + ".html",
      vod_name: it.title || String(it.id),
      vod_pic: it.ico ? abs(it.ico) : "",
      added: it.date || "",
      vod_type: "gallery",
    }));
    const from = (p - 1) * PAGE_SIZE;
    return this.page(cards.slice(from, from + PAGE_SIZE), p, PAGE_SIZE, cards.length);
  }

  async categoryContent(tid, pg, filter, extend) {
    const p = Number(pg) || 1;
    const t = String(tid || "latest");
    const ext = extend || {};

    if (t === "web") {
      try { openWeb({ url: BASE + "/" }); } catch (e) { }
      return this.page([], 1, PAGE_SIZE, 0);
    }
    if (t === "latest") return this.latest();
    if (t === "goddess") return this.goddessList();
    if (t.indexOf("p:/models/nvshen/") === 0) return this.authorWorks(t, p);
    // 标签 chip 的 id 是 s:<标签>：App 详情页自己会走搜索；这里也接住，保证前缀都有路由
    if (t.indexOf("s:") === 0) return this.searchContent(t.substring(2), true, p);
    if (t.indexOf("c:") === 0) {
      let path = t.substring(2);
      // 综合 tab 的子类筛选（key=sub，values 是站点路径）
      if (ext.sub) path = String(ext.sub);
      if (!path) return this.page([], p, PAGE_SIZE, 0);
      return this.listFrom(path, p);
    }
    // 未知 tid：显式空结果，不回落首页
    console.log("[nvshenji] unknown tid=" + t);
    return this.page([], p, PAGE_SIZE, 0);
  }

  async searchContent(key, quick, pg) {
    const p = Number(pg) || 1;
    const url = BASE + "/search/?keyword=" + encodeURIComponent(String(key || "")) + (p > 1 ? "&page=" + p : "");
    const html = await this.getHtml(url);
    if (!html) return this.page([], p, PAGE_SIZE, (p - 1) * PAGE_SIZE);
    const cards = parseCards(html);
    const pm = html.match(/当前页\/总页数">\s*\d+\s*\/\s*(\d+)\s*</);
    const pages = pm ? parseInt(pm[1], 10) || 0 : 0;
    const total = pages ? pages * PAGE_SIZE : (p - 1) * PAGE_SIZE + cards.length;
    return this.page(cards.map(toCard), p, PAGE_SIZE, total);
  }

  async detailContent(ids) {
    const raw = Array.isArray(ids) ? ids[0] : String(ids || "").split(",")[0];
    const url = abs(raw);
    const html = await this.getHtml(url);
    if (!html) return { list: [] };

    let title = "";
    const h1 = html.match(/<h1[^>]*class="[^"]*focusbox-title[^"]*"[^>]*>([\s\S]{0,200}?)<\/h1>/) ||
      html.match(/<h1[^>]*>([\s\S]{0,200}?)<\/h1>/);
    if (h1) title = clean(h1[1]);
    if (!title) {
      const t = html.match(/<title>([^<]*)/);
      if (t) title = clean(t[1]).replace(/-女神集.*$/, "").trim();
    }

    const dateM = html.match(/上传时间\s*(\d{4}-\d{2}-\d{2})/);
    const date = dateM ? dateM[1] : "";
    const cntM = html.match(/照片数量\s*(\d+)\s*张/);
    const cnt = cntM ? parseInt(cntM[1], 10) || 0 : 0;

    const ti = html.indexOf("Top-bar");
    const top = ti >= 0 ? html.substring(ti, ti + 1500) : html;
    const vm = top.match(/<span class="visits">\s*(\d+)\s*<\/span>/);
    const views = vm ? parseInt(vm[1], 10) || 0 : 0;
    const cm = top.match(/<a href="([^"]+)" class="item-meta"[^>]*>\s*([^<]{1,40})<\/a>/);
    const cat = cm ? { path: cm[1], name: clean(cm[2]) } : null;

    const imgs = articleImages(html);
    const count = cnt || imgs.length;

    const related = parseRelated(html, url);
    const tags = related.selfTags;

    // chips：分类（c: 路由）/ 标签（s: 由 App 走搜索）
    const lines = [];
    if (cat) {
      lines.push("#分类|" + '[a=cr:{"id":"c:' + cat.path + '"}/]' + cat.name + "[/a]");
    }
    if (tags.length) {
      lines.push("#标签|" + tags.map((t) => '[a=cr:{"id":"s:' + t + '"}/]#' + t + "[/a]").join(" "));
    }
    const plain = [];
    if (date) plain.push("上传 " + date);
    if (views) plain.push("阅读 " + views);
    if (count) plain.push(count + " 张");
    if (plain.length) lines.push(plain.join(" · "));

    const item = {
      vod_id: url,
      vod_name: title || url,
      vod_pic: imgs[0] || "",
      vod_content: lines.join("\n"),
      vod_remarks: count ? count + "P" : "",
      gallery: true,
      vod_play_from: SITE,
      vod_play_url: "图集$" + url,
    };

    const recs = related.recs
      .filter((r) => r.id && r.id !== url)
      .map((r) => ({
        vod_id: r.id,
        vod_name: r.title,
        vod_pic: r.pic,
        views: r.views,
        added: r.date,
      }));

    return { list: [item].concat(recs) };
  }

  async playerContent() {
    throw new Error("这是纯图集站，没有视频播放");
  }

  async action(op) {
    const s = String(op || "");

    if (s.indexOf("gal|") === 0) {
      const url = abs(s.substring(4));
      const html = await this.getHtml(url);
      if (!html) return { list: [], tags: [] };
      const imgs = articleImages(html);
      const tags = parseRelated(html, url).selfTags;
      return {
        list: imgs.map((u) => ({ url: u })),
        tags: tags.map((t) => ({ name: t })),
      };
    }

    if (s === "side|") {
      return {
        groups: [
          {
            name: "分类",
            items: TABS.filter((t) => t.type_id.indexOf("c:") === 0)
              .map((t) => ({ name: t.type_name, id: t.type_id })),
          },
          {
            name: "综合子类",
            items: ZONGHE_SUB.filter((x) => x.v).map((x) => ({ name: x.n, id: "c:" + x.v })),
          },
          {
            name: "女神",
            items: [{ name: "女神列表", id: "goddess" }],
          },
        ],
      };
    }

    if (s.indexOf("relv|") === 0) {
      // 相关推荐已在 detailContent 里一次给全（站点详情页固定 8 条），不再翻页
      return { list: [], hasMore: false };
    }

    return [];
  }
}

export default new Nvshenji();
