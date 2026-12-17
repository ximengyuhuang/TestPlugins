// Rule34Video（rule34video.com）—— BiliTV / catvod QuickJS 插件

// 插件自报版本：App 启动日志会打印，一眼看出手机跑的是哪一版
const PLUGIN_VERSION = "2026-12-10.383";
//
// 站类型：纯视频（单画质 360p mp4 直链，带 acctoken）
//   列表  /                                    路径式分页 /N/   24 条/页
//   分类  /categories/<slug>/                  路径式分页 /<N>/
//   标签  /tags/<slug>/                        路径式分页 /<N>/
//   模型  /models/<slug>/                      路径式分页 /<N>/
//   详情  /video/<id>/<slug>/                  播放地址 video_url: '.../get_file/.../<id>_360.mp4/?v-acctoken=...'
//   搜索  /search/<kw>/                        路径式 /<N>/ ；带高级筛选时站点自己走 /search/?from_videos=N
//   补全  /tags_json.php /categories_json.php /models_json.php   （分面搜索数据源）
//
// 筛选参数（全部来自站点 custom.min.js 的 FILTER 模块，非猜测）：
//   sort_by            post_date|video_viewed|rating|duration|pseudo_rand
//   flag1              组 id（Type），逗号多值；站点首页 data-groups 给出全集
//   post_date_from     1..6 = 站点自己的相对天数码（1=24h 2=2天 3=周 4=月 5=3月 6=年），0=今天；也接受 ISO YYYY-MM-DD
//   post_date_to       ISO（自定义区间）
//   duration_from/_to  秒
//   is_hd              1=720p+ 2=1080p+ 3=4K（站点把 4 归一到 3）
//   flag2              1=认证上传者 2=未认证
//   tag_ids / category_ids / model_ids  逗号数字 id；前缀 "all," = 同时满足(AND)，否则 OR
//   temp_skip_items    排除项，形态 tag:<id>,cat:<id>,model:<id>
//   分页               普通列表 = 路径式 /N/；/search/ = ?from_videos=N

import { Spider, openWeb } from "catvod";

const BASE = "https://rule34video.com";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAGE_SIZE = 24;

// ---------- 站点常量表（来源：站点 custom.min.js / 首页 data-groups） ----------

const SORTS = [
  ["post_date", "最近发布"],
  ["video_viewed", "最多观看"],
  ["rating", "最高评分"],
  ["duration", "时长最长"],
  ["pseudo_rand", "随机"],
];

/** Type（flag1）：站点首页 data-groups="2109:type:Straight,192:type:Gay,..." */
const GROUPS = [
  ["", "全部类型"],
  ["2109", "Straight"],
  ["192", "Gay"],
  ["15", "Futa"],
  ["4747", "Music"],
  ["1821", "Iwara"],
];

/** Date added（post_date_from 的相对码，和网页端 7 项一致） */
const DATES = [
  ["", "不限时间"],
  ["0", "今天"],
  ["1", "近 24 小时"],
  ["2", "近 2 天"],
  ["3", "近一周"],
  ["4", "近一月"],
  ["5", "近三月"],
  ["6", "近一年"],
];

/** Duration（duration_from/duration_to，秒；站点原样 "300-1200" 拆分） */
const DURS = [
  ["", "不限时长"],
  ["0-60", "1 分钟内"],
  ["60-300", "1-5 分钟"],
  ["300-1200", "5-20 分钟"],
  ["1200-", "20 分钟以上"],
];

/** Quality（is_hd） */
const QUALS = [
  ["", "任意画质"],
  ["1", "HD 720p+"],
  ["2", "Full HD 1080p+"],
  ["3", "4K"],
];

/** Uploaders（flag2） */
const UPS = [
  ["", "全部上传者"],
  ["1", "认证上传者"],
  ["2", "未认证上传者"],
];

/** 分面三组 → 站点补全接口 */
const FACETS = {
  tags: { endpoint: "/tags_json.php", param: "tag_ids", token: "tag", matchKey: "tagMatch" },
  cats: { endpoint: "/categories_json.php", param: "category_ids", token: "cat", matchKey: "catMatch" },
  arts: { endpoint: "/models_json.php", param: "model_ids", token: "model", matchKey: "artMatch" },
};

const GROUP_IDS = {};
for (const [v] of GROUPS) if (v) GROUP_IDS[v] = 1;

/**
 * tagwikirows 的第 5 段：老调用这里是 kw，新 App 这里是 sort。
 * 只认这几个词（站点 popular/az 与常见同义词），其余一律当关键词。
 */
const TW_SORT_KEYS = ["", "popular", "v", "videos", "count", "az", "alpha", "name", "new", "newest", "top"];

/**
 * 2026-12-09 用户定：搜索走站点单请求（tag_wiki.php?action=tags&view=search&q=），
 * 分片仅保留备用（下面的 TW_SHARD / TW_SHARD_MS / twCorpus 那套全部留库不删）。
 * 站点搜索一次只回 ≤50 条且 offset/limit 无效，全量 145 条要扫语料 → 用户拍板接受只拿前 50 条。
 * 需要回到扫全量时把它改成 true 即可，其它代码不用动。
 */
const TW_SHARD_SEARCH = false;
/** tagwikirows 每个 action 最多推进的语料条数（200/页 → 3 个请求，实测 ≈3.2s）；仅 TW_SHARD_SEARCH=true 时生效 */
const TW_SHARD = 600;
/** 单次 action 的软时间预算（ms）。App 15s 看门狗，这里留足余量；仅 TW_SHARD_SEARCH=true 时生效 */
const TW_SHARD_MS = 3500;

// ---------------- 小工具 ----------------

function hdrs(ref) {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Referer": ref || BASE + "/",
  };
}

function jsonHdrs(ref) {
  const h = hdrs(ref);
  h["Accept"] = "application/json, text/javascript, */*; q=0.01";
  h["X-Requested-With"] = "XMLHttpRequest";
  return h;
}

function decode(s) {
  s = String(s == null ? "" : s)
    .replace(/&middot;/g, "\u00b7")
    .replace(/&amp;/g, "&")
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&quot;/g, '"');
  return String(s || "")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, d) => String.fromCharCode(parseInt(d, 16)))
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
}

function clean(s) {
  return decode(String(s || "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
}

/** JSON 字段用这个：只解实体、不收标签（标题里真可能出现尖括号） */
function plain(s) {
  return decode(String(s || "")).replace(/\s+/g, " ").trim();
}

/** 作品名归一化 key：解实体 → 小写 → 标点/空白折叠。
 *  角色榜卡的 cs-fr 是站点排版写法（"Genshin Impact"、"zenless zone zero"），
 *  而 tag_wiki 角色名括号里一律小写（"aether (genshin impact)"），必须归一化后再比。 */
function workKey(s) {
  return plain(s)
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d\u00b4`]/g, "'")
    .replace(/[^0-9a-z\u00c0-\u024f\u3040-\u30ff\u4e00-\u9fff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "a | b" 这类别名作品名 → 归一化 key 数组（去重、丢弃 <2 字符） */
function workKeys(s) {
  const raw = String(s == null ? "" : s);
  const out = [];
  const add = (k) => { if (k && k.length >= 2 && out.indexOf(k) < 0) out.push(k); };
  add(workKey(raw));
  raw.split(/[|｜]/).forEach((p) => add(workKey(p)));
  return out;
}

function absolute(u) {
  if (!u) return "";
  if (u.indexOf("http") === 0) return u;
  if (u.indexOf("//") === 0) return "https:" + u;
  return BASE + (u.charAt(0) === "/" ? u : "/" + u);
}

function pageUrlOf(raw) {
  let u = String(raw || "").trim();
  u = u.replace(/^(v|mix)\|/, "");
  if (u.indexOf("t:") === 0 || u.indexOf("a:") === 0 || u.indexOf("c:") === 0) u = u.substring(2);
  const bar = u.lastIndexOf("|");
  if (bar > 0 && /^\d+$/.test(u.slice(bar + 1))) u = u.slice(0, bar);
  return absolute(u);
}

/**
 * 2026-12-11：详情页 HTML 短期缓存。同一次进入里 detailContent 与 playerContent 会请求同一个视频页，
 * 第二次直接命中（省一次往返）。只用于详情页；列表/搜索/json 接口不进缓存，避免翻页拿到旧数据。
 */
const PAGE_CACHE = new Map();
const PAGE_CACHE_MAX = 4;                       // 2026-12-11（review）：整页 HTML 每条数百 KB，8 条太多
const PAGE_CACHE_BYTES_MAX = 8 * 1024 * 1024;   // 另设总字节上限 8MB
const PAGE_CACHE_TTL = 5 * 60 * 1000;           // 2026-12-11：详情页 5 分钟内不会变，减少重复抓取
let PAGE_CACHE_BYTES = 0;

/**
 * 2026-12-11：播放地址备忘（PLAY_MEMO）——详情页解析出来的直链直接存下，
 * 播放时零请求返回。站点对突发请求会限流/手机网络易 RST，这一步是主要加固。
 * key = pageKey(url)，TTL 30 分钟，FIFO 上限 64 条。
 */
const PLAY_MEMO = new Map();
const PLAY_MEMO_TTL = 30 * 60 * 1000;
const PLAY_MEMO_MAX = 64;
/**
 * 2026-12-11（真机回滚）：播放前的多档探测会把 v-acctoken 消耗掉 → 真正播放取不到数据。
 * 保留 probeQuality() 备用，但播放路径**默认不探测**；坏档交给 App 的 playFallback 逐个试。
 */
const PROBE_ON_PLAY = false;

function memoPut(url, playUrl, quality) {
  if (!playUrl) return;
  const key = pageKey(url);
  if (!key) return;
  if (PLAY_MEMO.has(key)) PLAY_MEMO.delete(key);
  PLAY_MEMO.set(key, { url: playUrl, quality: quality, ts: Date.now() });
  while (PLAY_MEMO.size > PLAY_MEMO_MAX) {
    const oldest = PLAY_MEMO.keys().next().value;
    PLAY_MEMO.delete(oldest);
  }
}

/** 清空缓存并重置字节计数 */
function pageCacheClear() {
  PAGE_CACHE.clear();
  PAGE_CACHE_BYTES = 0;
}

/** 缓存 key：去掉 query/hash 与尾斜杠差异 */
function pageKey(url) {
  let u = String(url || "").trim();
  const q = u.search(/[?#]/);
  if (q >= 0) u = u.substring(0, q);
  u = u.replace(/\/+$/, "");
  return u;
}

/**
 * 2026-12-10：详情页封面。旧写法 `src="…videos_screenshots…"` 会命中 `data-rd-src="`（相关推荐懒加载），
 * 拿到的是**别的视频**的 336x189 缩略图。改成：只认本视频 id 的路径、只认大图、排除列表缩略尺寸。
 */
function pickPoster(html, vid) {
  const h = String(html || "");
  const id = String(vid || "");
  const cands = [];
  const push = (u) => { if (u) cands.push(decode(u)); };
  // 明确的属性优先
  let m;
  if ((m = h.match(/timeline_screens_url\s*:\s*['"]([^'"]+)['"]/))) push(m[1]);
  if ((m = h.match(/preview_url\s*:\s*['"]([^'"]+)['"]/))) push(m[1]);
  if ((m = h.match(/poster="(https:\/\/rule34video\.com\/contents\/videos_screenshots\/[^"]+)"/))) push(m[1]);
  if ((m = h.match(/property="og:image"[^>]*content="([^"]+)"/))) push(m[1]);
  if ((m = h.match(/content="(https:\/\/rule34video\.com\/contents\/videos_screenshots\/[^"]+)"/))) push(m[1]);
  const rx = /(?<![-\w])src="(https:\/\/rule34video\.com\/contents\/videos_screenshots\/[^"]+)"/g;
  while ((m = rx.exec(h)) !== null) push(m[1]);

  for (const u of cands) {
    if (!/\/videos_screenshots\//.test(u)) continue;
    if (/\.mp4(\?|$)/i.test(u)) continue;                    // 只要图片
    if (/[{}]/.test(u)) continue;                             // timeline_screens_url 是 "{time}" 模板
    if (/\/timelines\//.test(u)) continue;                    // 时间轴小帧（196x109），不是封面
    if (id && u.indexOf("/" + id + "/") < 0) continue;        // 必须是本视频 id 的目录
    if (/\/(320x180|336x189|180x135|150x150|220x124)\//.test(u)) continue; // 列表缩略尺寸
    return u;
  }
  return "";
}

/** 名字是纯数字（站点把 id 当 slug、又取不到 alt/文本时的兜底产物）→ 不是有效名字 */
function isNumName(n) {
  return /^\d+$/.test(String(n == null ? "" : n).trim());
}

/** 2026-12-10：从「详情页实体区块」里切掉评论区/相关推荐，避免评论头像链接混进 Tags/上传者 */
function cutAtComments(s) {
  const marks = ['id="video_comments', 'class="list-comments', "custom_list_videos_related_videos_items", "Related Videos"];
  let end = s.length;
  for (const k of marks) {
    const i = s.indexOf(k);
    if (i >= 0 && i < end) end = i;
  }
  return s.substring(0, end);
}

/** slug 转可读名：3d → 3D、asa-mitaka-chainsaw-man → Asa Mitaka Chainsaw Man */
function slugName(slug) {
  const s = String(slug || "").replace(/\/$/, "");
  if (!s) return "";
  if (/^[0-9]+$/.test(s)) return s;
  return s.split("-").map((w) => (w.length <= 2 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
}

/** "1,2" / ["1","2"] → 去空去重的字符串数组 */
function toList(v) {
  const arr = Array.isArray(v) ? v : String(v == null ? "" : v).split(",");
  const out = [];
  const seen = {};
  for (let i = 0; i < arr.length; i++) {
    const s = String(arr[i] == null ? "" : arr[i]).trim();
    if (!s || seen[s]) continue;
    seen[s] = 1;
    out.push(s);
  }
  return out;
}

/** 分面 id：接受 "123" 或 "tag:123" / "cat:123" / "art:123"，只留数字，站点上限 20 */
function numericIds(v, limit) {
  const out = toList(v)
    .map((s) => String(s).replace(/^(tag|cat|art|model|artist)s?:/i, ""))
    .filter((s) => /^[0-9]+$/.test(s) && s !== "0");
  const max = limit || 20;
  return out.slice(0, max);
}

/** 把 tag_ids 的 "all," 前缀规则封起来：match=all → 前缀 all, */
function idsParam(state, kind, list) {
  if (!list.length) return "";
  const match = state[kind === "tags" ? "tagMatch" : kind === "cats" ? "catMatch" : "artMatch"] || "all";
  return (match === "all" ? "all," : "") + list.join(",");
}

function isoDate(d) {
  const y = d.getFullYear();
  const m = ("0" + (d.getMonth() + 1)).slice(-2);
  const day = ("0" + d.getDate()).slice(-2);
  return y + "-" + m + "-" + day;
}

// ---------------- 筛选状态 → query ----------------

/**
 * extend → 站点 query 片段数组。
 * allowDate=false 时丢掉 post_date_*（会员页/角色榜没有 .fs-bar，不发日期）。
 * 2026-12-08 实测：首页/分类/标签/画师/搜索 5 个列表页都接受 post_date_from（结果数确实变化）。
 */
function filterQuery(extend, allowDate) {
  const ex = extend || {};
  const q = [];
  const push = (k, v) => { if (v !== "" && v != null) q.push([k, String(v)]); };

  const sort = String(ex.order || ex.sort || "");
  if (SORTS.some((s) => s[0] === sort)) push("sort_by", sort);

  // Type（flag1）：已知 id 才发，未知数字也放行（站点自己会校验）
  const types = toList(ex.type).filter((s) => /^\d+$/.test(s) && (GROUP_IDS[s] || s.length <= 6));
  if (types.length) push("flag1", types.join(","));

  // Date：相对码或 ISO 区间
  const date = String(ex.date || ex.time || "");
  if (allowDate && date) {
    const m = /^(\d{4}-\d{2}-\d{2})[-~:]?(\d{4}-\d{2}-\d{2})?$/.exec(date);
    if (/^[0-6]$/.test(date)) push("post_date_from", date);
    else if (m) {
      push("post_date_from", m[1]);
      push("post_date_to", m[2] || isoDate(new Date()));
    }
  }

  // Duration
  const dur = String(ex.dur || "");
  if (/^\d+-\d*$/.test(dur)) {
    const parts = dur.split("-");
    if (parts[0] && parts[0] !== "0") push("duration_from", parts[0]);
    if (parts[1]) push("duration_to", parts[1]);
  } else if (/^\d+-\d+$/.test(dur)) {
    push("duration_from", dur.split("-")[0]);
  }

  // Quality / Uploaders
  const hd = String(ex.hd || "");
  if (/^[1234]$/.test(hd)) push("is_hd", hd === "4" ? "3" : hd);
  const up = String(ex.up || "");
  if (/^[12]$/.test(up)) push("flag2", up);

  // 分面三组（含 / 排除）
  // tags 组的值可能是 "dir:<slug>"（站点 tags_json 不给数字 id），这类走标签页路径
  const tagDirs = toList(ex.tags)
    .map((v) => String(v))
    .filter((v) => v.indexOf("dir:") === 0)
    .map((v) => v.substring(4))
    .filter((v) => v)
    .slice(0, 1);            // 站点一次只走一个标签路径

  const inc = {
    tags: numericIds(toList(ex.tags).filter((v) => String(v).indexOf("dir:") !== 0)),
    cats: numericIds(ex.cats),
    arts: numericIds(ex.arts),
  };
  for (const k in FACETS) push(FACETS[k].param, idsParam({
    tagMatch: ex.tagMatch || "all",
    catMatch: ex.catMatch || "all",
    artMatch: ex.artMatch || "any",
  }, k, inc[k]));

  const excl = [];
  toList(ex.excl).forEach((tk) => {
    const m = /^(tag|cat|model|artist)s?:?([0-9]+)$/i.exec(tk.trim());
    if (!m) return;
    const head = m[1].toLowerCase();
    const kind = /^cat/.test(head) ? "cat" : /^(model|artist)/.test(head) ? "model" : "tag";
    excl.push(kind + ":" + m[2]);
  });
  if (excl.length) push("temp_skip_items", excl.join(","));

  return { q, hasFacet: !!(inc.tags.length || inc.cats.length || inc.arts.length), tagDirs: tagDirs };
}

/** 排除项里同 id 的 inc 要剔掉（站点 parseState 就是这个语义） */
function filterQueryForPage(ex, allowDate) {
  const r = filterQuery(ex, allowDate);
  const drop = {};
  toList(ex && ex.excl).forEach((tk) => {
    const m = /^(tag|cat|model)s?:?([0-9]+)$/i.exec(String(tk).trim());
    if (m) drop[m[1].toLowerCase() + ":" + m[2]] = 1;
  });
  if (!Object.keys(drop).length) return r;
  r.q = r.q.filter((p) => {
    if (p[0] !== "tag_ids" && p[0] !== "category_ids" && p[0] !== "model_ids") return true;
    const kind = p[0] === "tag_ids" ? "tag" : p[0] === "category_ids" ? "cat" : "model";
    const ids = p[1].replace(/^all,/, "").split(",").filter((s) => !drop[kind + ":" + s]);
    p[1] = (p[1].indexOf("all,") === 0 ? "all," : "") + ids.join(",");
    return ids.length > 0;
  });
  return r;
}

/** 站点分页：/search/ 用 ?from_videos=N；其余用路径式 /N/ */
function buildListUrl(path, p, pairs, searchMode) {
  let base = path || "/";
  base = base.replace(/\/(\d+)\/$/, "/");
  if (!base) base = "/";
  if (base.charAt(base.length - 1) !== "/") base += "/";

  const query = pairs.map((kv) => kv[0] + "=" + encodeURIComponent(kv[1]));
  if (searchMode) {
    if (p > 1) query.push("from_videos=" + p);
    return BASE + base + (query.length ? "?" + query.join("&") : "");
  }
  if (base === "/") return BASE + (p > 1 ? "/" + p + "/" : "/") + (query.length ? "?" + query.join("&") : "");
  return BASE + (p > 1 ? base + p + "/" : base) + (query.length ? "?" + query.join("&") : "");
}

function hasNextPage(html, p) {
  const next = p + 1;
  return String(html).indexOf("page=" + next + "\"") >= 0 ||
    String(html).indexOf("page=" + next + "&") >= 0 ||
    String(html).indexOf("page=" + next + "'") >= 0 ||
    String(html).indexOf("/" + next + "/\"") >= 0;
}

/**
 * 站点分页块 → 真实页数。
 * `/models/`、`/categories/` 的 `.pagination` 每项是
 *   data-parameters="section:;sort_by:model_viewed;from:NN"，NN 是**页码**（01、02 … 304），不是偏移。
 * 里面混着 `.item.pager.prev/next` 与 `.item.jump_to`（跳页输入框），不是页码，要排除；
 * 数不到就退回「当前页」保守值（宁可少一页，也不要谎报页数导致 App 空转）。
 */
function pageCountFrom(html, p, perPage) {
  const text = String(html || "");
  const at = text.indexOf("_pagination");
  const seg = at >= 0 ? text.substring(at, at + 12000) : "";
  const re = /<div class="item([^"]*)"[\s\S]{0,400}?from:(\d+)"[\s\S]{0,300}?>([^<]{0,16})</g;
  let max = 0;
  let m;
  while ((m = re.exec(seg)) !== null) {
    const cls = String(m[1] || "").toLowerCase();
    if (cls.indexOf("pager") >= 0 || cls.indexOf("jump_to") >= 0) continue;
    // 页码项的文本是 "01"…"09"、中间的 "..."（其实是第 10 页）与末页的 "Last"
    const n = Number(m[2]);
    if (n > max) max = n;
  }
  if (max >= (Number(p) || 1)) return max;
  return perPage > 0 ? Math.max(1, Number(p) || 1) : 1;
}

/** 站点列表块自带 data-total / data-pages，能拿到就精确分页 */
function listMeta(html) {
  const m = /data-total="(\d+)"[\s\S]{0,2000}?data-pages="(\d+)"/.exec(String(html)) ||
    /data-pages="(\d+)"[\s\S]{0,2000}?data-total="(\d+)"/.exec(String(html));
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const totalFirst = /data-total=/.test(String(html).slice(m.index, m.index + 40));
  const total = totalFirst ? a : b;
  const pages = totalFirst ? b : a;
  if (!pages || pages < 1) return null;
  return { total: total || pages * PAGE_SIZE, pages: pages };
}

/** page() 第 4 参要的是「总条数」= 总页数 × 每页；拿不到 meta 就退回满页推定 */
function totalFor(html, cards, p) {
  const meta = listMeta(html);
  if (meta && meta.pages >= p) return meta.pages * PAGE_SIZE;
  const more = hasNextPage(html, p) || cards.length >= PAGE_SIZE - 1;
  return more ? (p + 1) * PAGE_SIZE : (p - 1) * PAGE_SIZE + cards.length;
}

// 卡片：<div class="item thumb video_N" data-video-card-id="ID"> … <a class="th …" href="/video/…" title="…"> <img class="thumb" src="…336x189/1.jpg">
/** 127 → 127、1234 → 1.2K、1234567 → 1.2M */
function shortNum(v) {
  const n = Number(String(v || "").replace(/[^0-9]/g, ""));
  if (!n) return "";
  if (n < 1000) return String(n);
  if (n < 1000000) return (n / 1000).toFixed(n < 10000 ? 1 : 0).replace(/\.0$/, "") + "K";
  return (n / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
}

/** "38 minutes ago" / "2 weeks ago" → "38分前" / "2周前"；识别不了原样返回 */
function shortAgo(v) {
  const t = String(v || "").trim();
  const m = t.match(/(\d+)\s*(minute|hour|day|week|month|year)/i);
  if (!m) return "";
  const n = m[1];
  const u = m[2].toLowerCase();
  const map = { minute: "分前", hour: "时前", day: "天前", week: "周前", month: "月前", year: "年前" };
  return n + (map[u] || "");
}

/**
 * 会员页卡片：站点用 <div class="item ma-v video_<id>" data-title data-dur data-views data-url>
 * 与列表页的 item thumb 结构不同，parseCards 抓不到（2026-12-07 实测）
 */
function parseMemberCards(html) {
  const out = [];
  const seen = {};
  // 结构：<div class="item ma-v video_<id>" data-title data-dur data-views data-url> ...
  // 用切分法（与 parseCards 一致），避免 <\/div> 嵌套匹配漏项
  const parts = String(html).split(/class="item ma-v[^"]*"/);
  for (let i = 1; i < parts.length; i++) {
    const block = parts[i].substring(0, 1500);
    const url = (block.match(/data-url="([^"]+)"/) || [])[1];
    const title = decode((block.match(/data-title="([^"]*)"/) || [])[1] || "");
    if (!url || !title || seen[url]) continue;
    seen[url] = 1;
    const dur = Number((block.match(/data-dur="(\d+)"/) || [])[1] || 0);
    const views = Number((block.match(/data-views="(\d+)"/) || [])[1] || 0);
    const img = (block.match(/<img[^>]+src="([^"]+)"/) || [])[1] || "";
    const mm = Math.floor(dur / 60);
    const ss = dur % 60;
    const durTxt = dur > 0 ? mm + ":" + (ss < 10 ? "0" + ss : ss) : "";
    out.push({
      vod_id: url,
      vod_name: title,
      vod_pic: img ? decode(img) : "",
      // 2026-12-11：播放量单独给 App（views 整数），角标只留时长，避免重复显示
      vod_remarks: durTxt,
      views: views,
    });
  }
  return out;
}

function parseCards(html) {
  const out = [];
  const seen = {};
  const parts = String(html).split(/class="item thumb video_\d+/);
  for (let i = 1; i < parts.length; i++) {
    const b = parts[i].substring(0, 4200);
    const link = b.match(/href="(https:\/\/rule34video\.com\/video\/[^"]+)"/);
    if (!link) continue;                       // 广告位没有 /video/ 链接
    const url = link[1];
    if (seen[url]) continue;
    seen[url] = 1;

    const img = b.match(/<img[^>]*class="thumb"[^>]*src="([^"]+)"/) || b.match(/<img[^>]*src="([^"]+videos_screenshots[^"]*)"/);
    const title = b.match(/<a[^>]*class="th[^"]*"[^>]*title="([^"]*)"/) || b.match(/<img[^>]*alt="([^"]*)"/);

    // 2026-12-06：站点卡片有 时长 / HD / 上传时间 / 评分% / 评论数 / 观看数
    const dur = b.match(/class="(?:time|duration)"[^>]*>\s*([\d:]{3,10})\s*</);
    const hd = /class="quality"[\s\S]{0,120}?custom-hd/.test(b) ? "HD" : "";
    const rate = b.match(/class="rating[^"]*"[^>]*>([\s\S]{0,180}?)<\/div>/);
    const views = b.match(/title="Views:\s*([\d,]+)"/);
    // 2026-12-11：整数播放量（站点可能给 "12,345" 或 "455K"/"1.2M"，都展开成整数；取不到 0）
    const viewsRaw = b.match(/title="Views:\s*([\d.,]+\s*[KMB]?)"/i);
    let viewsInt = 0;
    if (viewsRaw) {
      const vs = viewsRaw[1].replace(/[,\s]/g, "");
      const mult = /K$/i.test(vs) ? 1e3 : /M$/i.test(vs) ? 1e6 : /B$/i.test(vs) ? 1e9 : 1;
      viewsInt = Math.round(parseFloat(vs) * mult) || 0;
    } else if (views) {
      viewsInt = Number(String(views[1]).replace(/,/g, "")) || 0;
    }
    const addedT = b.match(/class="added[^"]*"[^>]*title="Submitted:\s*([^"]{1,30})"/);

    // 角标串：时长 · HD · 好评率 · 观看数（每项有才拼）
    // 2026-12-06：卡片只留 时长 · HD（其它数字自用没意义，标题占两行更清楚）
    // 2026-12-11：卡片上不再拼「|N versions」（版本切换改走详情页 versions 数组）
    // 角标串：时长 · HD
    const bits = [];
    if (dur) bits.push(dur[1]);
    if (hd) bits.push(hd);

    // 2026-12-11（review）：好评率 / 上传时间之前算了没输出
    const ratePct = rate ? rate[1].match(/(\d{1,3})\s*%/) : null;

    out.push({
      vod_id: url,
      vod_name: clean(title ? title[1] : "") || url,
      vod_pic: img ? decode(img[1]) : "",
      vod_remarks: bits.join(" · "),
      // 2026-12-11：播放量单独输出（整数）。站点这里可能是 "455K" 这种缩写，展开成数字
      views: viewsInt,
      rate: ratePct ? parseInt(ratePct[1], 10) : 0,      // 好评率，整数百分比（0~100）
      added: addedT ? shortAgo(addedT[1]) : "",           // 上传时间，如 "2周前"
    });
  }
  return out;
}

// ---------------- filters 声明 ----------------

function mapOpts(table) {
  return table.map((x) => ({ n: x[1], v: x[0] }));
}

/**
 * 分面组：tags / cats / arts
 * 站点约定：
 *   cats  → category_ids 用数字 id（categories_json.php 的 items[].id 就是数字）
 *   arts  → model_ids 用数字 id（models_json.php 同理）
 *   tags  → tag_ids 用数字 id，但 tags_json.php 返回的 items[].id 是**标签名**！
 *           真正的数字 id 只在页面元素 data-tag-id 上，所以 tags 组用
 *           `dir`（slug）当选项值，发送时再换成数字（见 tagIdCache）。
 */
function facetGroup(key, name) {
  return { key: key, name: name, multi: true, type: "facet", value: facetOptions(key) };
}

/** 内置一组常用分面选项（离线可用；App 点开就能选）
 *  ⚠️ 第一项必须是空值「不限」——App 会把每组第一项当默认选中，
 *     若第一项带了真实值，主页一进来就会带上 tag_ids/category_ids/model_ids，导致 0 条。
 */
function facetOptions(key) {
  // 2026-12-08：离线兜底表按站点 *_json.php（空关键词 = 全站最热 30 条）实测重写成各 12 条，
  // 不再是 5/1/1。要全量/按关键词查 → action("facetopt|<tags|cats|arts>|<关键字>|<页>")
  if (key === "tags") return [
    { n: "不限", v: "" },
    { n: "sound", v: "tag:23" },
    { n: "big breasts", v: "tag:1091" },
    { n: "moaning in pleasure", v: "tag:2584" },
    { n: "big penis", v: "tag:1515" },
    { n: "blowjob", v: "tag:22" },
    { n: "creampie", v: "tag:2073" },
    { n: "big butt", v: "tag:6929" },
    { n: "sex", v: "tag:9802" },
    { n: "futanari", v: "tag:15" },
    { n: "anal", v: "tag:13" },
    { n: "pov", v: "tag:2" },
    { n: "penis in pussy", v: "tag:1911" },
  ];
  if (key === "cats") return [
    { n: "不限", v: "" },
    { n: "3D", v: "cat:199" },
    { n: "2D", v: "cat:214" },
    { n: "iwara", v: "cat:1617" },
    { n: "MMD", v: "cat:92" },
    { n: "Overwatch", v: "cat:1" },
    { n: "Hentai", v: "cat:167" },
    { n: "Genshin Impact", v: "cat:269" },
    { n: "Koikatsu", v: "cat:1508" },
    { n: "Virt-A-Mate", v: "cat:334" },
    { n: "zenless zone zero", v: "cat:1656" },
    { n: "original", v: "cat:440" },
    { n: "Resident Evil", v: "cat:9" },
  ];
  if (key === "arts") return [
    { n: "不限", v: "" },
    { n: "Unknown Artist", v: "art:204" },
    { n: "OpenNSFW (VA)", v: "art:23587" },
    { n: "FPSBlyck", v: "art:31" },
    { n: "LazyProcrastinator", v: "art:283" },
    { n: "Noname55", v: "art:6" },
    { n: "General Butch", v: "art:55" },
    { n: "Zmsfm", v: "art:533" },
    { n: "AxenAnim", v: "art:1235" },
    { n: "Saveass", v: "art:830" },
    { n: "Bewyx", v: "art:197" },
    { n: "Bouquetman", v: "art:274" },
    { n: "GrandCupido", v: "art:134" },
  ];
  return [];
}

/** 列表页通用筛选组（日期可选：5 个列表页的 .fs-bar 都有 Date added，实测生效） */
/** 2026-12-05：分类/画师总览页的排序（对应站点 4 个按钮） */
// 2026-12-06：画师页 A–Z 首字母筛选（站点 data-parameters="section:A"）
function letterGroup() {
  const opts = [{ n: "全部", v: "" }];
  for (let c = 65; c <= 90; c++) {
    const L = String.fromCharCode(c);
    opts.push({ n: L, v: L });
  }
  return { key: "sec", name: "字母", order: 0, value: opts };
}

function folderSortGroup() {
  return {
    // 注意：key 不能叫 order / sort —— App 会把这类组当「排序组」特殊处理并剔除
    key: "fdir",
    role: "sort",
    name: "排序",
    // 注意：App 解析筛选项用的是 n / v 两个字段（不是 name / value）
    value: [
      { n: "A-Z", v: "title" },
      { n: "最多观看", v: "avg_videos_popularity" },
      { n: "最高评分", v: "avg_videos_rating" },
      { n: "最多视频", v: "total_videos" },
    ],
  };
}

function chipGroups(noDate) {
  const g = [
    { key: "order", role: "sort", name: "排序", value: mapOpts(SORTS) },
    { key: "type", name: "类型", multi: true, value: mapOpts(GROUPS) },
    { key: "dur", name: "时长", value: mapOpts(DURS) },
    { key: "hd", name: "画质", value: mapOpts(QUALS) },
    { key: "up", name: "上传者", value: mapOpts(UPS) },
    facetGroup("tags", "标签"),
    facetGroup("cats", "分类"),
    facetGroup("arts", "画师"),
  ];
  if (!noDate) g.splice(2, 0, { key: "date", name: "时间", value: mapOpts(DATES) });
  return g;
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

export default class Rule34Video extends Spider {
  init() {
    this.subCache = null;
    this.searchMemCache = {};   // 搜索内存缓存：同参数 5 分钟内复用
  }

  /**
   * 2026-12-11：详情页 HTML（8 条 / 30s LRU）。detailContent 与 playerContent 共用，
   * 同一次进入的第二次请求直接命中缓存。请求失败不写缓存，返回 ""。
   */
  async pageHtml(url) {
    const key = pageKey(url);
    const path = key.replace(/^https?:\/\/[^/]+/, "");
    const now = Date.now();
    const hit = PAGE_CACHE.get(key);
    if (hit && now - hit.ts < PAGE_CACHE_TTL) {
      PAGE_CACHE.delete(key);
      PAGE_CACHE.set(key, hit);                  // 触摸：移到队尾（LRU）
      console.log("[cache] hit=1 key=" + path);
      return hit.html;
    }
    if (hit) { PAGE_CACHE.delete(key); PAGE_CACHE_BYTES -= hit.size || 0; }   // 过期：清掉再取
    console.log("[cache] hit=0 key=" + path);

    let html = "";
    let code = 0;
    let err = "";
    this._reqCount = (this._reqCount || 0) + 1;    // 2026-12-11：detailContent 用它统计请求数
    try {
      const r = await this.net.req(url, { headers: hdrs(url) });
      code = r ? r.code : 0;
      if (r && r.code === 200 && r.content) html = r.content;
    } catch (e) {
      err = (e && e.message) ? e.message : String(e || "");
      html = "";
    }
    this._lastPageCode = code;
    this._lastPageErr = err;
    if (!html) {
      // 2026-12-11：失败要能看出原因（限流 429 / RST 异常），便于真机定位
      console.log("[r34] pagefail url=" + path + " code=" + code + " err=" + (err || "-"));
    }
    if (html) {
      const size = html.length;
      PAGE_CACHE.set(key, { html: html, ts: Date.now(), size: size });
      PAGE_CACHE_BYTES += size;
      // 条数 + 总字节双上限（2026-12-11 review）
      while (PAGE_CACHE.size > PAGE_CACHE_MAX || PAGE_CACHE_BYTES > PAGE_CACHE_BYTES_MAX) {
        if (PAGE_CACHE.size <= 1) break;
        const oldest = PAGE_CACHE.keys().next().value;
        const old = PAGE_CACHE.get(oldest);
        PAGE_CACHE.delete(oldest);
        PAGE_CACHE_BYTES -= (old && old.size) || 0;
        if (PAGE_CACHE_BYTES < 0) PAGE_CACHE_BYTES = 0;
      }
    }
    return html;
  }

  async homeContent() {
    // 2026-12-06：主页没有 tab 行（站点如此），分类/画师从抽屉进
    // 2026-12-11：追加「网页」项 → App 顶栏 btnWeb 按钮显示（App 侧只把它当 webCate，不占 tab）
    const classes = [
      { type_id: "p:/", type_name: "视频" },
      { type_id: "web", type_name: "网页" },
    ];
    const __home = {

      class: classes,
      filters: {
        // "*" = 所有列表页通用（App 的 SpiderManager.filtersOf 会退回通配组）
        // 站点 5 个列表页筛选条一致（标签/分类/画师/类型/时间/时长/画质/上传者），故通配组也带时间
        "*": chipGroups(false),
        "p:/": chipGroups(false),
        "cats": [folderSortGroup()],
        "models": [letterGroup()],
        "chartop": [
          { key: "byc", name: "榜类", order: 0, value: [
            { n: "最多观看", v: "watched" },
            { n: "最多收藏", v: "favourites" },
            { n: "最多视频", v: "videos" },
          ] },
          { key: "win", name: "时间", order: 1, value: [
            { n: "30 天", v: "30" }, { n: "全部时间", v: "all" },
          ] },
        ],
        // 搜索页：站点 ALL FILTERS 行（Type / Date added / Duration / Quality,uploaders + SORT）
        "search": (function () {
          const gs = chipGroups(false).slice();
          // 已有排序组就不重复加
          if (!gs.some((g) => g.key === "order" || g.key === "sort")) {
            gs.push({ key: "order", role: "sort", name: "\u6392\u5e8f", value: [
              { n: "\u6700\u76f8\u5173", v: "relevance" },
              { n: "\u6700\u65b0", v: "date" },
            ] });
          }
          return gs;
        })(),
        "tagwiki": [
          { key: "sortk", role: "sort", name: "排序", value: [
            { n: "最常用", v: "most" }, { n: "A-Z", v: "alpha" },
          ] },
          { key: "grp", name: "分组", order: 1, value: [
          { n: "Body", v: "Body" }, { n: "Positions", v: "Positions" },
          { n: "Sizes", v: "Sizes" }, { n: "Style", v: "Style" }, { n: "Characters", v: "Characters" },
          { n: "Categories", v: "Categories" }, { n: "Fetish", v: "Fetish" }, { n: "Franchise", v: "Franchise" },
          { n: "Genre", v: "Genre" }, { n: "Other", v: "Other" },
        ] }],
      },
    };
    __home.pluginVersion = PLUGIN_VERSION;
    // 2026-12-12：网络特性（bili549 手机实测，同一 49.5MB 文件经 VPN 代理）
    //   single 1×2048KB 386KB/s ttfb=3296ms；dual 2×2048KB 704KB/s；quad 4×2048KB 1203KB/s（3.1x 叠加，TTFB 不涨）
    //   → 单连接限速、多路线性叠加；起播用 4 路 ×512KB 更快（首块 ~0.9-1.2s），持续吞吐 1200KB/s 够 720P/1080P
    __home.net = {
      hosts: ["rule34video.com"],
      chunkKB: 512,
      parallel: 4,
      ttfbMs: 1450,
    };
    console.log("[r34] net declared hosts=" + __home.net.hosts.join(",") + " chunk=512 par=4 ttfb=1450");
    return __home;
  }

  /** 网页侧解析：文件夹条目（分类 / 模型） */
  /** 2026-12-06：画师页条目（站点 wrap_item → name + count 好评率 + 头像） */
  parseArtists(html) {
    const text = String(html || "");
    const out = [];
    const seen = {};
    const re = /<a[^>]+class="wrap_item"[^>]+href="https:\/\/rule34video\.com\/models\/([^"\/]+)\/([^"]*)"[\s\S]{0,900}?<\/a>/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const slug = m[1];
      if (!slug || seen[slug]) continue;
      seen[slug] = 1;
      const block = m[0];
      const nm = block.match(/<div class="name">([\s\S]{0,160}?)<\/div>/i);
      const name = nm ? clean(nm[1]) : slug;
      const rate = block.match(/<span>\s*(\d{1,3}%)\s*<\/span>/i);
      const pic = block.match(/src="(https:\/\/rule34video\.com\/contents\/[^"]+)"/i);
      out.push({
        vod_id: "p:/models/" + slug + "/",
        vod_name: name,
        vod_pic: pic ? decode(pic[1]) : "",
        vod_remarks: rate ? rate[1] : "",
      });
    }
    return out;
  }

  parseFolders(html, kind) {
    const text = String(html || "");
    const re = new RegExp('href="https:\\/\\/rule34video\\.com\\/' + kind + '\\/([^"/]+)\\/"', "g");
    const marks = [];
    let m;
    while ((m = re.exec(text)) !== null) {
      marks.push({ slug: m[1], start: m.index, end: m.index + m[0].length });
    }

    const out = [];
    const seen = {};
    for (let i = 0; i < marks.length; i++) {
      const cur = marks[i];
      if (seen[cur.slug]) continue;
      seen[cur.slug] = 1;

      const stop = i + 1 < marks.length ? marks[i + 1].start : Math.min(text.length, cur.end + 3000);
      const block = text.substring(cur.end, Math.min(stop, cur.end + 3000));

      const nameM = block.match(/<div class="name">\s*([\s\S]{0,120}?)\s*<div class="count">/);
      const name = clean(nameM ? nameM[1] : "") || slugName(cur.slug);
      const cntM = block.match(/<div class="count">([\s\S]{0,200}?)<\/div>/);
      const cnt = cntM ? (clean(cntM[1]).match(/\d+/) || [""])[0] : "";

      // 2026-12-06：分类/画师总览页按站点形态给「带图卡片」（图 + 名字，不显示数量）
      const picM = block.match(/src="(https:\/\/rule34video\.com\/contents\/[^"]+)"/);
      out.push({
        vod_id: "p:/" + kind + "/" + cur.slug + "/",
        vod_name: name,
        vod_pic: picM ? decode(picM[1]) : "",
        vod_remarks: "",
        vod_tag: "folder",
      });
    }
    return out;
  }

  /** 发请求：筛选模式下站点更挑参数，失败就退回「只带排序」再试一次，避免整页空掉 */
  async fetchList(url, fallbackUrl) {
    // 2026-12-11（review）：fallback 只试「与上一次不同」的 URL，避免同一地址连发两次
    const tried = {};
    const once = async (u) => {
      if (!u || tried[u]) return "";
      tried[u] = 1;
      try {
        const r = await this.net.req(u, { headers: hdrs(u) });
        if (r && r.code === 200 && r.content) return r.content;
      } catch (e) { /* 忽略 */ }
      return "";
    };
    let html = await once(url);
    if (html) return html;
    html = await once(fallbackUrl);
    if (html) return html;
    console.log("[r34] list fail url=" + url + (fallbackUrl && fallbackUrl !== url ? " fallback=" + fallbackUrl : ""));
    return "";
  }

  async categoryContent(tid, pg, filter, extend) {
    const p = Number(pg) || 1;

    if (tid === "web") {
      try {
        openWeb({ url: BASE + "/" });
      } catch (e) {
      }
      return this.page([], p, PAGE_SIZE, 0);
    }

    // 分类 / 模型：返回文件夹列表（App 渲染成文字行，点一下下钻）
    // 2026-12-05：支持站点那 4 个排序按钮（有 sort 参数时走 KVS 的 async 接口）
    // 2026-12-06：会员页（站点 /members/<id>/）—— 头部信息 + 该会员的视频
    if (/\/members\/\d+/.test(tid)) {
      let url0 = tid.replace(/^p:/, "");
      let u = url0.startsWith("http") ? url0 : BASE + (url0.startsWith("/") ? url0 : "/" + url0);
      // 视频列表在 /members/<id>/videos/（根页只有 8 条精选）；翻页用 ?from_videos=<页>（实测 02/03 内容不同）
      if (!/\/videos\//.test(u)) u = u.replace(/\/?$/, "/") + "videos/";
      if (p > 1) u = u.replace(/[?&]from_videos=\d+/, "") + (u.indexOf("?") >= 0 ? "&" : "?") + "from_videos=" + p;
      let html = "";
      try {
        const r = await this.net.req(u, { headers: hdrs(u) });
        if (r && r.code === 200) html = r.content;
      } catch (e) {
        html = "";
      }
      const nm = html.match(/<h1[^>]*id="rdp-name"[^>]*>([\s\S]{0,400}?)<\/h1>/i);
      const sub = html.match(/<h1[^>]*id="rdp-name"[\s\S]{0,300}?<p>([\s\S]{0,120}?)<\/p>/i);
      const av = html.match(/class="ma-av[^"]*"[^>]*>\s*<img[^>]+src="([^"]+)"/i);
      const stats = [];
      const stRe = /<a class="ma-stat"[^>]*>\s*<b>([\d,.]+)<\/b>\s*<span>([^<]{1,20})<\/span>/g;
      let sm;
      while ((sm = stRe.exec(html)) !== null) stats.push(sm[1] + " " + sm[2]);
      // 会员页的卡片结构不同，必须用 parseMemberCards（2026-12-07 修：原来一直 0 条）
      const cards = html ? parseMemberCards(html) : [];
      // 2026-12-11（review）：原来传 undefined → pagecount 恒 1，第 2 页以后不生效。
      // 用站点分页块里的 from_videos:<NN> 判断是否还有下一页，保证 pagecount 随页码增长。
      let maxPage = 0;
      const rePg = /data-parameters="[^"]*from_videos:(\d+)/g;
      let gm;
      while ((gm = rePg.exec(html || "")) !== null) {
        const n = parseInt(gm[1], 10);
        if (n > maxPage) maxPage = n;
      }
      const hasMore = maxPage > p;
      const total = hasMore ? (p + 1) * PAGE_SIZE : (p - 1) * PAGE_SIZE + cards.length;
      const res = this.page(cards, p, PAGE_SIZE, total);
      res.memberName = nm ? clean(nm[1]) : "";
      res.memberSub = sub ? clean(sub[1]) : "";
      res.memberPic = av ? decode(av[1]) : "";
      res.memberStats = stats.join("|");
      return res;
    }

    // 2026-12-06：标签百科页（站点 /tags/，数据走 tag_wiki.php）
    //   站点元素：标题 Tags (8,547) · 2,423 categories / 分组栏 / 表格（名字 + 分组 + 定义 + 数量）/ Most used·A-Z
    if (tid === "tagwiki") {
      const group = (extend && extend.grp) ? String(extend.grp) : "Style";
      const gmap = {
        "Body": "body", "Positions": "positions", "Sizes": "sizes",
        "Style": "style", "Characters": "characters", "Categories": "categories",
        "Fetish": "fetish", "Franchise": "franchise", "Genre": "genre", "Other": "other",
      };
      // 左栏点击时 App 直接给 slug（grpslug），避免全名反查
      const g = (extend && extend.grpslug) ? String(extend.grpslug) : (gmap[group] || "style");
      const sortk = (extend && extend.sortk) ? String(extend.sortk) : "most";
      const kw = (extend && extend.kw) ? String(extend.kw).trim() : "";
      const url = kw
        ? BASE + "/tag_wiki.php?action=autocomplete&q=" + encodeURIComponent(kw)
        : BASE + "/tag_wiki.php?action=tags&view=group&g=" + encodeURIComponent(g)
          + "&offset=" + ((p - 1) * 40) + "&limit=40";
      let html = "";
      try {
        const r = await this.net.req(url, { headers: jsonHdrs(BASE + "/tags/") });
        if (r && r.code === 200) html = r.content;
      } catch (e) {
        html = "";
      }
      let items = [], totals = null, groups = [];
      try {
        const d = JSON.parse(html);
        items = d.items || [];
        totals = d.totals || null;
        groups = d.groups || [];
      } catch (e) {
        items = [];
      }
      const shortOf = {};
      for (const gg of groups) shortOf[gg.slug || gg.g] = gg.short || gg.name || "";

      items = items.slice().sort((a, b) => {
        if (sortk === "alpha") return String(a.n || "").localeCompare(String(b.n || ""));
        return (Number(b.v) || 0) - (Number(a.v) || 0);
      });

      const rows = items.map((t) => {
        const name = t.n || t.name || "";
        const slug = (t.url || "").replace(/^\/tags\//, "").replace(/\/$/, "") || name;
        const gname = shortOf[t.slug || t.g] || clean(String(t.slug || t.g || "")).toUpperCase();
        const def = clean(t.s || "");
        return {
          // 给完整路径：pageUrlOf 会去掉 t: 前缀，只给 slug 会拼成 /4k（404）
          vod_id: "t:/tags/" + slug + "/",
          vod_name: name,
          vod_pic: "",
          vod_remarks: (t.v ? String(t.v).replace(/\B(?=(\d{3})+(?!\d))/g, ",") : "")
            + "|" + gname + "|" + def,
          vod_tag: "folder",
        };
      }).filter((x) => x.vod_id.length > 2);

      const res = this.page(rows, p, 100, rows.length >= 100 ? p * 100 + 1 : (p - 1) * 100 + rows.length);
      if (totals) {
        res.listTitle = "\u6807\u7b7e (" + (totals.tags || 0) + ") \u00b7 "
          + (totals.categories || 0) + " \u5206\u7c7b";
        // 站点表头：Popular tags (10,970 tags)
        res.tagEntries = String(totals.entries || 0);
        // 站点左栏分组（带计数）：Body 1682 / Positions 796 …
        try {
          res.tagGroups = groups.map((gg) => (gg.name || gg.short || "")
            + "|" + (gg.n || 0) + "|" + (gg.slug || gg.g || "")).join("\n");
        } catch (e) {
          res.tagGroups = "";
        }
      }
      return res;
    }


    // 2026-12-06：角色榜页（站点 /top-characters/）
    //   参数：?by=watched|favourites|videos  ?period=30|all
    //   卡片：article.cs-card → 作品名 + 「N characters · M videos」+ 前 3 名角色
    // 2026-12-07：搜索页走 category("search:<kw>")，这样能带筛选（searchContent 没有 extend 参数）
    if (String(tid).indexOf("search:") === 0) {
      const kw = String(tid).slice(7);
      const built = filterQueryForPage(extend || {}, true);
      const url = buildListUrl("/search/" + encodeURIComponent(kw) + "/", p, built.q, true);
      let html = "";
      try {
        const r = await this.net.req(url, { headers: hdrs(url) });
        if (r && r.code === 200) html = r.content;
      } catch (e) {
        html = "";
      }
      if (!html) return this.page([], p, PAGE_SIZE, Math.max(0, (p - 1) * PAGE_SIZE));
      const cards = parseCards(html);
      const total = totalFor(html, cards, p);
      const res = this.page(cards, p, PAGE_SIZE, total);
      res.listTitle = "\u641c\u7d22 \"" + kw + "\" (" + (total || cards.length) + ")";
      res.pluginVersion = PLUGIN_VERSION;
      return res;
    }

    if (tid === "chartop") {
      const by = (extend && extend.byc) ? String(extend.byc) : "watched";
      const period = (extend && extend.win) ? String(extend.win) : "30";
      const url = BASE + "/top-characters/?by=" + encodeURIComponent(by)
        + "&period=" + encodeURIComponent(period)
        + (p > 1 ? "&page=" + p : "");
      let html = "";
      for (let i = 0; i < 2; i++) {
        try {
          const r = await this.net.req(url, { headers: hdrs(BASE + "/top-characters/") });
          if (r && r.code === 200) html = r.content;
        } catch (e) {
          html = "";
        }
        if (html) break;
      }
      const out = [];
      const cardRe = /<article class="cs-card">([\s\S]{0,4000}?)<\/article>/g;
      let cm;
      while ((cm = cardRe.exec(html)) !== null) {
        const block = cm[1];
        const fr = block.match(/class="cs-fr"[^>]*>([^<]{1,80})</);
        if (!fr) continue;
        const name = clean(fr[1]);
        const meta = block.match(/class="cs-card__m">([^<]{0,60})</);
        let remark = meta ? clean(meta[1]) : "";
        remark = remark.replace(/(\d[\d,.]*[KMB]?)\s*characters/i, "$1 \u89d2\u8272")
                       .replace(/(\d[\d,.]*[KMB]?)\s*videos/i, "$1 \u89c6\u9891");
        const tops = [];
        const liRe = /<span class="cs-rk">\s*(\d+)\s*<\/span>[\s\S]{0,240}?class="cs-nm"[^>]*>([^<]{1,60})<[\s\S]{0,160}?<b>([^<]{1,12})<\/b>/g;
        let lm;
        while ((lm = liRe.exec(block)) !== null && tops.length < 3) {
          tops.push("#" + lm[1] + " " + clean(lm[2]) + " " + clean(lm[3]));
        }
        // 站点第 1 名在 cs-top 区块里，结构不同，单独抓
        // 站点第 1 名：<b class="cs-top__n">Wise</b> … <strong>9.1M</strong> views … 占比 width:10%
        const top1nm = block.match(/class="cs-top__n"[^>]*>([^<]{1,60})</);
        const top1v = block.match(/class="cs-top__v"[^>]*>\s*<strong>([\d,.]+[KMB]?)<\/strong>/);
        const top1p = block.match(/class="cs-bar"[^>]*>\s*<i[^>]*width:\s*(\d{1,3})%/);
        // 2026-12-08：#1 角色的封面图
        //   <span class="ma-thumb cs-top__img">…<img src="https://rule34video.com/contents/videos_screenshots/…/336x189/2.jpg">
        //   src 是绝对地址（336x189），懒加载时退回 data-rd-src；仍走 decode()+absolute() 与其它分支一致
        const top1img = block.match(/cs-top__img">[\s\S]{0,400}?<img[^>]*\s(?:src|data-rd-src)="([^"]{1,300})"/);
        const pic = top1img ? absolute(decode(top1img[1])) : "";
        const rest = [];
        const liRe2 = /<span class="cs-rk">\s*(\d+)\s*<\/span>[\s\S]{0,240}?class="cs-nm"[^>]*>([^<]{1,60})<[\s\S]{0,160}?<b>([^<]{1,12})<\/b>/g;
        let lm2;
        while ((lm2 = liRe2.exec(block)) !== null && rest.length < 2) {
          rest.push(lm2[1] + "|" + clean(lm2[2]) + "|" + clean(lm2[3]));
        }
        // remarks 结构：meta#1|名|观看|占比#2|..#3|..
        const parts = [remark];
        if (top1nm) {
          parts.push("1|" + clean(top1nm[1]) + "|" + (top1v ? clean(top1v[1]) : "") + "|" + (top1p ? top1p[1] : "10"));
        }
        for (const r of rest) parts.push(r);

        out.push({
          vod_id: "chw:" + name,
          vod_name: name,
          vod_pic: pic,
          vod_remarks: parts.join("#"),
        });
      }
      const res = this.page(out, p, out.length || 20, out.length);
      let fr = "", ch = "";
      try {
        // 结构：<div class="ma-stat"><b>191</b><span>franchises ranked</span></div>
        const fm = html.match(/<b>([\d,]+)<\/b>\s*<span>\s*franchises?\s+ranked/i);
        const cm2 = html.match(/<b>([\d,]+)<\/b>\s*<span>\s*characters?\s+counted/i);
        if (fm) fr = fm[1];
        if (cm2) ch = cm2[1];
      } catch (e) { /* 忽略 */ }
            // 站点分页：每页 12 个 franchise，共 191 个 → 16 页
      try {
        const tot = (String(html).match(/data-cs-total="(\d+)"/) || [])[1];
        if (tot) res.pagecount = Math.max(1, Math.ceil(Number(tot) / 12));
      } catch (e) { /* 忽略 */ }

res.listTitle = "\u89d2\u8272\u699c" + (fr ? " (" + fr + " \u4f5c\u54c1" + (ch ? " / " + ch + " \u89d2\u8272" : "") + ")" : " (" + out.length + ")");
      return res;
    }

    if (tid === "cats" || tid === "models") {
      const kind = tid === "cats" ? "categories" : "models";
      const path = "/" + kind + "/";
      const sort = extend && (extend.fdir || extend.sort) ? String(extend.fdir || extend.sort) : "";
      const section = extend && extend.sec ? String(extend.sec).toUpperCase() : "";
      // 2026-12-08 修：**任何情况下都走 ajax 分页块**。
      // 旧写法无筛选时用 `/models/?page=N` —— 站点根本不认 page 参数，每次都返回第 1 页，
      // 于是 pagecount = folders.length → 1，App 下滑永远不加载第 2 页。
      // 实测：block_id=list_models_models_list + sort_by=model_viewed + from=NN，
      // NN 是**页码**（01…304），与字母段 section:XX 共用同一套参数；Ajax 响应就是该页条目块 + 分页块。
      const blockId = tid === "cats"
        ? "list_categories_categories_list"
        : "list_models_models_list";
      const sortBy = sort || (tid === "cats" ? "avg_videos_rating" : "model_viewed");
      const from = String(p).padStart(2, "0");
      const url = BASE + path + "?mode=async&function=get_block&block_id=" + blockId
        + "&sort_by=" + encodeURIComponent(sortBy)
        + (section ? "&section=" + section : "")
        + "&from=" + from;
      let html = "";
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await this.net.req(url, { headers: hdrs(url) });
          if (r && r.code === 200) html = r.content;
        } catch (e) {
          html = "";
        }
        if (html) break;
      }
      const folders = html
        ? (kind === "models" ? this.parseArtists(html) : this.parseFolders(html, kind))
        : [];

      // 站点右下 aside 的 Top 榜（画师页 = Top Artists；分类页 = Top Categories）
      let topBoard = "";
      try {
        const re2 = /<a href="https:\/\/rule34video\.com\/(?:models|categories)\/([^"\/]+)\/" class="item">\s*<div class="position">(\d+)<\/div>[\s\S]{0,600}?<div class="name">\s*([^<]{1,60})[\s\S]{0,300}?<span>(\d{1,6})<\/span>/g;
        const got = [];
        let bm;
        while ((bm = re2.exec(String(html || ""))) !== null && got.length < 10) {
          got.push("#" + bm[2] + " " + clean(bm[3]) + " " + bm[4]);
        }
        topBoard = got.join("|");
      } catch (e) {
        topBoard = "";
      }
      // 页数用站点 .pagination 的 from:NN 数出来（画师 304 页 / 分类 65 页），
      // 数不到就取当前页保守值，绝不返回 pagecount=1。
      const perPage = folders.length || (kind === "models" ? 48 : 36);
      const pagecount = pageCountFrom(html, p, perPage);
      const total = Math.max(folders.length, (pagecount - 1) * perPage + folders.length);
      const res2 = this.page(folders, p, perPage, total);
      res2.pagecount = pagecount;   // App 只认这个字段决定能否下滑
      // 站点 /categories/ 没有榜单块；/models/ 有 Top Artists 左栏（HTML 里取不到），
      // 这里用「本站点排序结果的前 10 名画师」近似
      if (kind === "models" && folders.length) {
        const top = folders.slice(0, 10).map((f, i) =>
          "#" + (i + 1) + " " + f.vod_name + (f.vod_remarks ? " " + f.vod_remarks : ""));
        res2.topBoard = top.join("|");
      }
      return res2;
    }

    // chw:<作品> → 该作品下的角色（文件夹行，可继续下钻到视频列表）
    // 2026-12-05：来源有两种 —— 抽屉条目（tid = chw:xx）、「查看全部」里点作品（extend.sub = chw:xx）
    // 支持「往下滑加载下一页」：同页内会继续多取数据，直到凑够 60 条或数据用尽
    const subSel = extend && extend.sub ? String(extend.sub) : "";
    const chwSource = String(tid).indexOf("chw:") === 0
      ? String(tid)
      : (subSel.indexOf("chw:") === 0 ? subSel : "");
    if (chwSource) {
      const work = chwSource.substring(4);
      const t0 = Date.now();
      // 2026-12-08：作品名大小写/空格/别名（"A | B"）不一致 → 归一化比对，见 isCharOfWork
      const wk = workKeys(work);
      if (!this._workServed) this._workServed = {};
      if (!this._workServed[work] || p === 1) this._workServed[work] = {};
      const served = this._workServed[work];

      const rows = [];
      // 2026-12-11：**最多 3 页**（charsUpto 内部并发、上限 3），串行 25 页会触发 App ANR
      let chars = [];
      try {
        chars = await this.charsUpto(600);
      } catch (e) {
        chars = [];
      }
      const pages = this._charsReqsLast || 0;
      for (const c of chars) {
        if (!this.isCharOfWork(c.name, wk)) continue;
        if (served[c.id]) continue;
        served[c.id] = 1;
        rows.push({
          vod_id: c.id,
          vod_name: c.name,
          vod_pic: "",
          vod_remarks: (c.count || "") ? c.count + " 视频" : "",
          vod_tag: "folder",
        });
        if (rows.length >= 60) break;
      }
      // 只有「真取满 3 页且没到底」才认为还有更多——不假装有下一页
      const hasMore = !this._charsDone && pages >= 3 && rows.length >= 60;
      const total = hasMore ? (p + 1) * 60 : (p - 1) * 60 + rows.length;
      console.log("[r34] chw pages=" + pages + " cards=" + rows.length + " ms=" + (Date.now() - t0) + " cap=3");
      if (Date.now() - t0 > 6000) console.log("[r34] budget hit chw ms=" + (Date.now() - t0) + " cards=" + rows.length);
      return this.page(rows, p, 60, total);
    }

    // p:<路径> → 路径；t:/a:/c: → 对应页
    let path = "/";
    const sid = String(tid);
    if (sid.indexOf("p:") === 0) {
      // 2026-12-11（review）：p: 也要先去掉 host，否则会拼成 https://sitehttps://site/…
      path = sid.substring(2).replace(/^https?:\/\/[^/]+/, "");
      if (!path) path = "/";
    } else if (sid.indexOf("t:") === 0 || sid.indexOf("a:") === 0 || sid.indexOf("c:") === 0) {
      path = pageUrlOf(sid).replace(/^https?:\/\/[^/]+/, "");
    }

    // path 里可能自带查询（抽屉里预设的排序/筛选，如 "p:/?sort_by=rating"）
    let pathPart = path;
    let fixedQuery = "";
    const qi = path.indexOf("?");
    if (qi >= 0) {
      pathPart = path.substring(0, qi);
      fixedQuery = path.substring(qi + 1);
    }
    const isSearchPath = /^\/search\//.test(pathPart) || pathPart === "/search/";
    const isHome = pathPart === "/" || pathPart === "";
    // 2026-12-08 实测（date_probe.txt）：站点的 5 个视频列表页共用同一个 .fs-bar，
    // 都含 Date added，且 post_date_from 在分类/标签/画师/搜索页同样生效
    // （分类 10→1/0、标签 217375→20017/352、画师 44→2/0、搜索 17492→28）。
    // 会员页 /members/<id>/videos/ 与角色榜 /top-characters/ 没有 .fs-bar，不参与日期筛选。
    const datePathOk = /^\/(categories|tags|models)\/[^/]+\//.test(pathPart);
    const allowDate = isHome || isSearchPath || datePathOk;

    const fixed = [];
    if (fixedQuery) {
      fixedQuery.split("&").forEach((kv) => {
        const i = kv.indexOf("=");
        if (i > 0) fixed.push([kv.substring(0, i), decodeURIComponent(kv.substring(i + 1))]);
      });
    }

    const built = filterQueryForPage(extend || {}, allowDate);

    // tags 组若是 dir:<slug>（站点不给数字 tag id），直接换成 /tags/<slug>/ 路径
    if (built.tagDirs && built.tagDirs.length && !isSearchPath) {
      pathPart = "/tags/" + encodeURIComponent(built.tagDirs[0]) + "/";
      built.tagDirs = [];
    }
    const hasFilter = built.q.length > 0;
    // 站点的规则：带分面（tag_ids/category_ids/model_ids）时统一走 /search/
    let basePath = pathPart;
    let searchMode = isSearchPath;
    if (built.hasFacet && !isSearchPath) {
      basePath = "/search/";
      searchMode = true;
    }

    const keys = {};
    for (const kv of fixed) keys[kv[0]] = 1;
    const pairs = fixed.slice();
    for (const kv of built.q) if (!keys[kv[0]]) pairs.push(kv);

    const url = buildListUrl(basePath, p, pairs, searchMode);
    // 退回地址：只保留 sort_by，保证列表至少能出内容
    const onlySort = fixed.filter((kv) => kv[0] === "sort_by");
    const fallbackUrl = hasFilter ? buildListUrl(pathPart || "/", p, onlySort, isSearchPath) : url;

    let html = await this.fetchList(url, fallbackUrl);

    // 2026-12-09：`/tags/<slug>/` 只服务 tag（t:tag）。**分类（t:cat，如 3D、2D）在站点是
    // `/categories/<slug>/`**：/tags/3d/ 实测 404（384 字节空壳），于是整页 0 条、也没有下一页请求。
    // 百科接口里 `3D` 的 url 字段就是 "/categories/3d/"，但历史 id 仍是 "p:/tags/3d/"，
    // 所以这里只对这一种入口做路径兜底（含 /tags/<slug>/<n>/ 分页），不动其它列表路径。
    if (!html && !searchMode && !built.hasFacet) {
      const catPath = String(pathPart || "").replace(/\/\d+\/$/, "/")
        .replace(/^\/tags\/([^/]+)\/$/, "/categories/$1/");
      if (catPath !== pathPart && /^\/categories\/[^/]+\/$/.test(catPath)) {
        const catUrl = buildListUrl(catPath, p, pairs, false);
        html = await this.fetchList(catUrl, hasFilter ? buildListUrl(catPath, p, onlySort, false) : catUrl);
      }
    }

    if (!html) return this.page([], p, PAGE_SIZE, Math.max(0, (p - 1) * PAGE_SIZE));

    // 列表标题：<h[12] class="title"> Newest <span class="total_results">(349,090)</span></h2>

    try {

      const tm = String(html || "").match(

        /<h[12][^>]*class="title"[^>]*>\s*([\s\S]{0,140}?)\s*<span[^>]*class="total_results"[^>]*>\s*\(([\d,]+)\)/i);

      if (tm) {

        const nm = clean(tm[1]);

        const mp = { newest: "最新", "most viewed": "最多观看", "top rated": "最高评分", longest: "最长", random: "随机" };

        this._curTitle = (mp[nm.toLowerCase()] || nm) + " (" + tm[2] + ")";

      }

    } catch (e) {

      this._curTitle = "";

    }

    const cards = parseCards(html);

    // 2026-12-06：画师主页 —— 头部（头像 + 名字 + 好评率），站点有 Subscribe 按钮（需登录，不做）
    let artistName = "", artistRate = "", artistPic = "";
    try {
      if (/\/models\/[^\/]+/.test(String(url))) {
        const nm = html.match(/<h1[^>]*class="title"[^>]*>\s*([^<]{1,60})/i)
          || html.match(/<div class="name">\s*([^<]{1,60})/i);
        if (nm) artistName = clean(nm[1]);
        const rt = html.match(/class="count positive"[^>]*>[\s\S]{0,120}?<span>\s*(\d{1,3}%)\s*<\/span>/i)
          || html.match(/(\d{1,3})%\s*<\/span>/i);
        if (rt) artistRate = rt[1].indexOf("%") >= 0 ? rt[1] : rt[1] + "%";
        const av = html.match(/<span class="ma-av[^"]*"[^>]*>\s*<img[^>]+src="([^"]+)"/i)
          || html.match(/class="avatar"[^>]*>\s*<img[^>]+src="([^"]+)"/i);
        if (av) artistPic = decode(av[1]);
      }
    } catch (e) {
      artistName = "";
    }
    const res = this.page(cards, p, PAGE_SIZE, totalFor(html, cards, p));
    res.listTitle = this._curTitle || "";
    if (artistName) {
      res.memberName = artistName;
      res.memberSub = artistRate ? "👍 " + artistRate + " 好评" : "画师";
      res.memberPic = artistPic;
      res.memberStats = "";
    }
    return res;
  }

  /** 解析详情页的 Categories / Artist / Tags 区块（按 vp-group 切，避开侧边栏） */
  detailGroups(html) {
    const text = String(html || "");
    const out = {};
    // 2026-12-05：详情页 5 个区块（实测 label 文字）：
    //   Uploaded by(members) / Characters(tags!) / Categories(categories) / Artist(models) / Tags(tags)
    // 注意 Characters 与 Tags 都是 /tags/ 链接，**只能靠 label 区分**。
    // 区块结束 = 下一个 label；不要用 <div class="row 截断（Tags 区块在 row vp-tags 里）。
    const re = /<div class="label[^"]*">\s*([^<]{1,24}?)\s*<\/div>([\s\S]*?)(?=<div class="label[^"]*">|$)/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const label = m[1].trim();
      // 2026-12-10：label 区块会一路吃到下一个 label（Tags 后面就是评论区），
      // 评论头像 <a href="/members/<id>/">（里面只有 svg）会被当成 tag/uploader，名字退化成纯数字 id。
      const block = cutAtComments(m[2]);
      const items = [];
      const seen = {};
      // 每种区块里的链接形态：categories/ models/ tags/
      const rx = /href="https:\/\/rule34video\.com\/(categories|models|tags|members|profile|users)\/([^"\/]+)\/"[^>]*>([\s\S]{0,2000}?)<\/a>/g;
      let mm;
      while ((mm = rx.exec(block)) !== null) {
        const url = "https://rule34video.com/" + mm[1] + "/" + mm[2] + "/";
        if (seen[url]) continue;
        seen[url] = 1;
        // 名字：优先 img alt，其次链接文本
        const alt = mm[3].match(/alt="([^"]{1,60})"/);
        const txt = mm[3].replace(/<[^>]+>/g, " ");
        const nm = (alt ? decode(alt[1]) : clean(txt)) || slugName(mm[2]);
        if (isNumName(nm)) continue;                 // 2026-12-10：纯数字名字一律跳过
        // 2026-12-10：头像（站点用 <div class="wrap_image"><img src="…"></div>，无懒加载）
        const img = mm[3].match(/<img[^>]+src="([^"]+)"/);
        items.push({
          url: url,
          name: nm,
          pic: img ? decode(img[1]) : "",
        });
      }
      if (items.length) out[label] = items;
    }
    return out;
  }

  /** 一行 chips：#标题|[a=cr:{"id":"…"}/]名字[/a] …（2026-12-05） */
  chipLine(caption, arr, prefix) {
    if (!arr || !arr.length) return "";
    const chips = arr.map((x) => {
      const nm = String(x.name).replace(/[\[\]]/g, " ");
      // 2026-12-10：带头像的 chip 才加 pic（无头像保持旧格式，不写 "pic":""）
      const pic = x.pic ? ',"pic":"' + String(x.pic).replace(/["\\]/g, "") + '"' : "";
      return '[a=cr:{"id":"' + prefix + x.url + '"' + pic + "}/]" + nm + "[/a]";
    });
    return "#" + caption + "|" + chips.join(" ");
  }

  /**
   * 详情页的实体区块（2026-12-05）
   * 站点只给 Categories 用了 <div class="label">，其余（ARTIST / TAGS / CHARACTERS /
   * Uploaded by）标记不一致，靠标签文字匹配不可靠。
   * 做法：取「播放器之后 → Related Videos 之前」这一段，按 href 类型直接分类。
   */
  detailEntities(html) {
    const text = String(html || "");
    // 起点：播放器；终点：相关推荐
    let start = text.indexOf('id="video_player"');
    if (start < 0) start = text.indexOf('class="video-player');
    if (start < 0) start = text.indexOf("<video");
    if (start < 0) start = 0;
    let end = text.indexOf("Related Videos");
    if (end < 0) end = text.indexOf("related_videos");
    if (end < 0 || end < start) end = text.length;
    const seg = cutAtComments(text.substring(start, end));

    const kinds = {
      models: "artist", artist: "artist", artists: "artist",
      characters: "character", character: "character",
      categories: "category", category: "category",
      tags: "tag",
      profile: "uploader", members: "uploader", uploaders: "uploader", user: "uploader", users: "uploader",
    };
    const out = { artist: [], uploader: [], character: [], category: [], tag: [] };
    const seen = {};
    const re = /href="https:\/\/rule34video\.com\/([a-z\-]+)\/([^"\/]+)\/"[^>]*>([\s\S]{0,2000}?)<\/a>/g;
    let m;
    while ((m = re.exec(seg)) !== null) {
      const kind = kinds[m[1]];
      if (!kind) continue;
      const url = "https://rule34video.com/" + m[1] + "/" + m[2] + "/";
      if (seen[url]) continue;
      seen[url] = 1;
      const inner = m[3];
      const alt = inner.match(/alt="([^"]{1,60})"/);
      const titleAttr = inner.match(/title="([^"]{1,60})"/);
      const txt = inner.replace(/<[^>]+>/g, " ");
      const name = decode(alt ? alt[1] : (titleAttr ? titleAttr[1] : "")) || clean(txt) || slugName(m[2]);
      if (!name) continue;
      if (isNumName(name)) continue;               // 2026-12-10：纯数字名字（评论头像 / 数字 slug）跳过
      // 2026-12-10：头像（同 detailGroups：wrap_image 里的普通 src）
      const img = inner.match(/<img[^>]+src="([^"]+)"/);
      out[kind].push({ url: url, name: name, pic: img ? decode(img[1]) : "" });
      if (out[kind].length >= 30) {
        // 单类最多 30 个，避免整页扫太多
      }
    }
    return out;
  }

  /** 详情页的「Related Videos」区块（最多 8 个，站点 data-display-limit=8） */
  relatedVideos(html) {
    const out = [];
    if (!html) return out;
    const start = html.indexOf('id="custom_list_videos_related_videos_items"');
    if (start < 0) return out;
    // 2026-12-10：窗口原来固定 60000 字符；且时长用「锚点后 2000 字符」硬切，
    // 而单项 HTML 有 2700~5600 字符（大量空白），time 常落在窗口外 → 角标丢失。
    // 改为按 <div class="item thumb"> 切单项块，时长/封面都在块内找。
    const seg = html.substring(start, start + 120000);

    const reItem = /<div class="item thumb[\s\S]*?(?=<div class="item thumb|<script|$)/g;
    let it;
    while ((it = reItem.exec(seg)) !== null) {
      const block = it[0];
      const a = block.match(/<a class="th" href="(https:\/\/rule34video\.com\/video\/[^"]+)"\s+title="([^"]*)"/);
      if (!a) continue;
      const url = decode(a[1]);
      if (!url || out.some((x) => x.url === url)) continue;

      const pic = block.match(/data-rd-jpg="([^"]+)"/) || block.match(/data-rd-src="([^"]+)"/);
      const dur = block.match(/<div class="time">([^<]+)<\/div>/);
      // 2026-12-10：和列表页 parseCards 同一判据（右上角 HD 角标），拼成「时长 · HD」
      const hd = /class="quality"[\s\S]{0,120}?custom-hd/.test(block) ? "HD" : "";

      // 2026-12-10：站点推荐卡同样带 上传时间 / 好评率 / 观看数（实测都有）
      //   <div class="added …" title="Submitted: 2 weeks ago">
      //   <div class="rating …">98% (415)</div>
      //   <div class="views video-views-count …" title="Views: 455K">
      const addedRaw = block.match(/class="added[^"]*"[^>]*title="Submitted:\s*([^"]{1,30})"/);
      const rateRaw = block.match(/class="rating[^"]*"[^>]*>([\s\S]{0,180}?)<\/div>/);
      const ratePct = rateRaw ? rateRaw[1].match(/(\d{1,3})\s*%/) : null;
      const viewsRaw = block.match(/title="Views:\s*([\d.,]+\s*[KMB]?)"/i) ||
        block.match(/class="views video-views-count[^"]*"[\s\S]{0,300}?>\s*([\d.,]+\s*[KMB]?)\s*</i);
      let views = 0;
      if (viewsRaw) {
        const vs = viewsRaw[1].replace(/[,\s]/g, "");
        const mult = /K$/i.test(vs) ? 1e3 : /M$/i.test(vs) ? 1e6 : /B$/i.test(vs) ? 1e9 : 1;
        views = Math.round(parseFloat(vs) * mult) || 0;
      }

      out.push({
        url: url,
        name: clean(a[2]) || url,
        pic: pic ? decode(pic[1]) : "",
        remarks: [dur ? clean(dur[1]) : "", hd].filter(Boolean).join(" \u00b7 "),
        views: views,
        rate: ratePct ? parseInt(ratePct[1], 10) : 0,
        added: addedRaw ? shortAgo(addedRaw[1]) : "",
      });
    }
    return out;
  }

  async detailContent(ids) {
    const url = pageUrlOf(ids[0]);
    let title = "";
    let pic = "";
    let html = "";
    this._reqCount = 0;                            // 2026-12-11：统计详情页发出的网络请求数（目标 = 1）

    // 2026-12-11：走 pageHtml() 缓存（detailContent 内只抓一次；播放走 PLAY_MEMO 零请求）
    html = await this.pageHtml(url);

    if (html) {
      const t = html.match(/<title>([^<]+)<\/title>/);
      if (t) title = clean(t[1]).replace(/\s*[-|]\s*Rule34Video.*$/i, "").trim();
      // 2026-12-10：取本视频自己的封面（旧正则命中 data-rd-src → 拿到别的视频缩略图）
      const vidOf = (String(url).match(/\/video\/(\d+)\//) || [])[1] || "";
      pic = pickPoster(html, vidOf);
      // 2026-12-11：解析出播放直链并存进 PLAY_MEMO → 点播时零请求
      try {
        const built = this.buildQuality(html);
        if (built) memoPut(url, built.url, built.quality);
      } catch (e) { /* 解析失败不影响详情页 */ }
    }
    console.log("[r34] detail reqs=" + (this._reqCount || 0));

    // 2026-12-05：站点只有 Categories 用 <div class="label"> 标记，其余区块标记不一致，
    // 所以改为「播放器之后 → Related 之前」按 href 类型取（见 detailEntities）。
    // 按 label 映射语义（2026-12-05 实测）
    const groups = this.detailGroups(html);
    const pick = (names) => {
      for (const k of Object.keys(groups)) {
        const lk = String(k).toLowerCase().replace(/\s+/g, " ").trim();
        for (const n of names) if (lk === n) return groups[k];
      }
      return [];
    };
    const artists = pick(["artist", "artists"]);
    const uploaders = pick(["uploaded by", "uploader"]);
    const characters = pick(["characters", "character"]);
    const cats = pick(["categories", "category"]);
    const tags = pick(["tags", "tag"]);

    const lines = [
      this.chipLine("艺术家", artists, "a:"),
      this.chipLine("上传者", uploaders, "p:"),
      this.chipLine("角色", characters, "p:"),
      this.chipLine("分类", cats, "p:"),
      // 2026-12-10：标签没有头像，保持旧格式（不带 pic）
      this.chipLine("标签", tags.map((x) => ({ url: x.url, name: x.name })), "t:"),
    ].filter(Boolean);


    // 2026-12-06：详情页元信息（站点「2 weeks ago · 71.2K views」）
    let detailMeta = "";
    try {
      const am = html.match(/(\d+)\s+(minute|hour|day|week|month|year)s?\s+ago/i);
      const vm = html.match(/title="Views:\s*([\d,.]+\s*[KMB]?)"/i)
        || html.match(/([\d,.]+\s*[KMB]?)\s+views\b/i);
      const parts = [];
      if (am) parts.push(shortAgo(am[1] + " " + am[2]));
      if (vm) {
        const raw = vm[1].replace(/\s+/g, "");
        parts.push(/[KMB]$/i.test(raw) ? raw.toUpperCase() : shortNum(raw));
      }
      detailMeta = parts.filter(Boolean).join(" · ");
    } catch (e) {
      detailMeta = "";
    }

    // About 描述块（站点详情页 About 段）
    let aboutText = "";    try {
      const am2 = html.match(/<div class="[^"]*video-desc[^"]*"[^>]*>([\s\S]{0,1200}?)<\/div>/i)
        || html.match(/<div class="[^"]*about[^"]*"[^>]*>([\s\S]{0,1200}?)<\/div>/i);
      if (am2) aboutText = clean(am2[1].replace(/<br\s*\/?>/gi, "\n")).slice(0, 800);
    } catch (e) {
      aboutText = "";
    }
    // 站点「MORE FROM THIS UPLOADER」：同一艺术家的其它视频（取第 1 页，排除当前）
    // 播放器下方缩略图条（站点 videos_screenshots 多张）
    const thumbs = [];
    try {
      const tr = /src="(https:\/\/rule34video\.com\/contents\/videos_screenshots\/[^"]+)"/g;
      let tm;
      while ((tm = tr.exec(html)) !== null && thumbs.length < 12) {
        const u = decode(tm[1]);
        if (thumbs.indexOf(u) < 0) thumbs.push(u);
      }
    } catch (e) { /* 忽略 */ }

    // 2026-12-11：多版本（站点 vv-head 分段：<a class="is-on" aria-current="page"> 是当前版本）
    // 每个版本是独立视频 id；当前版本那段站点不给 href，用本页 URL 兜底。没有 vv-head → []
    const versions = [];
    try {
      const vh = html.indexOf('class="vv-head"');
      if (vh >= 0) {
        let seg = html.substring(vh, vh + 6000);
        const navEnd = seg.indexOf("</nav>");
        if (navEnd > 0) seg = seg.substring(0, navEnd);
        const reA = /<a\b([^>]*)>([\s\S]*?)<\/a>/g;
        let ma;
        while ((ma = reA.exec(seg)) !== null) {
          const attrs = ma[1] || "";
          const inner = ma[2] || "";
          const hrefM = attrs.match(/href="([^"]+)"/);
          const nameM = inner.match(/<span>([\s\S]*?)<\/span>/);
          const nm = clean(nameM ? nameM[1].replace(/<[^>]+>/g, " ") : inner.replace(/<[^>]+>/g, " "))
            .replace(/[✓✔]/g, "").trim();
          const cur = /class="[^"]*\bis-on\b[^"]*"/.test(attrs) || /aria-current="page"/.test(attrs);
          let abs = hrefM ? decode(hrefM[1]) : "";
          if (abs && abs.charAt(0) === "/") abs = BASE + abs;
          if (!abs) abs = cur ? url : "";              // 当前版本没有 href → 用本页 URL
          if (!abs) continue;
          versions.push({ id: abs, name: nm || abs, current: cur });
        }
      }
    } catch (e) { /* 忽略 */ }

    const list = [{
      vod_id: url,
      vod_name: title || url,
      vod_pic: pic,
      vod_remarks: detailMeta,
      vod_about: aboutText,
      vod_thumbs: thumbs.join("\n"),
      vod_content: lines.join("\n"),
      gallery: false,
      versions: versions,
      vod_play_from: "Rule34Video",
      vod_play_url: "正片$" + url,
    }];

    // 相关推荐：详情页自带的 Related Videos 区块（App 渲染成底部横向列表）
    for (const r of this.relatedVideos(html)) {
      list.push({
        vod_id: r.url,
        vod_name: r.name,
        vod_pic: r.pic,
        vod_remarks: r.remarks,
        // 2026-12-10：三个附加字段（App 侧可直接读）
        views: r.views,
        rate: r.rate,
        added: r.added,
      });
    }

    return { list: list, versions: versions };
  }

  /**
   * 2026-12-11：详情页正文头部的分类（entry-categories-inner）。
   * 不能用 detailEntities()：那会把站点导航菜单里的分类也扫进来（实测一堆无关作品）。
   */
  detailCategories(html) {
    const text = String(html || "");
    const ci = text.indexOf("entry-categories-inner");
    if (ci < 0) return [];
    const seg = text.substring(ci, ci + 1500);
    const out = [];
    const seen = {};
    const re = /<a[^>]*href="(https:\/\/rule34video\.com\/categories\/[^"]+\/)"[^>]*>([\s\S]{0,90}?)<\/a>/g;
    let m;
    while ((m = re.exec(seg)) !== null) {
      const u = decode(m[1]);
      if (seen[u]) continue;
      seen[u] = 1;
      out.push({ url: u, name: clean(m[2]) });
      if (out.length >= 4) break;
    }
    return out;
  }

  /**
   * 2026-12-11：从详情页 HTML 解析档位（detailContent 与 playerContent 共用）
   * 返回 { url, quality:{current,list} } 或 null
   */
  buildQuality(html) {
    if (!html) return null;
    // 2026-12-11：候选穷举 —— key 里带 url 且**路径本身是 .mp4** 就收
    // （video_url / video_alt_url / alt2 / alt3 / 不规则命名都行；preview_url1 这种 .mp4.jpg 要排除）
    const cands = [];
    const seenUrl = {};
    const rx = /([a-z0-9_]*url[a-z0-9_]*)\s*:\s*['"]([^'"]+)['"]/gi;
    let mm;
    while ((mm = rx.exec(html)) !== null) {
      const key = mm[1];
      if (/_text$/i.test(key)) continue;                  // *_text 是档位标签，不是地址
      const raw = decode(mm[2]);
      const pathOnly = raw.split(/[?#]/)[0].replace(/\/+$/, "");
      if (!/\.mp4$/i.test(pathOnly)) continue;             // 只认真正的 mp4 直链
      // 2026-12-11（真机实测）：页面里同时有不带 token 的同档地址，那种必然 403 → 只收带 v-acctoken 的
      if (!/v-acctoken=/i.test(raw)) {
        console.log("[r34] url skip=notoken path=" + pathOnly.slice(-30));
        continue;
      }
      if (seenUrl[raw]) continue;
      seenUrl[raw] = 1;
      // q 推断：① 对应 *_text 的 "NNNp" ② 文件名里的 _NNNp? ③ 交给下面按顺序兜底
      let q = 0;
      const tx = html.match(new RegExp(key + "_text\\s*:\\s*['\"](\\d{3,4})p", "i"));
      if (tx) q = parseInt(tx[1], 10);
      if (!q) {
        const fn = pathOnly.match(/_(\d{3,4})p?(?:\.mp4|$)/i);
        if (fn) q = parseInt(fn[1], 10);
      }
      cands.push({ key: key, url: raw, q: q });
    }
    if (!cands.length) {
      const m = html.match(/video_url:\s*['"]([^'"]+)['"]/);
      if (!m) return null;
      const one = decode(m[1]);
      if (!/v-acctoken=/i.test(one)) {
        console.log("[r34] url skip=notoken path=" + one.split(/[?#]/)[0].slice(-30));
        return null;
      }
      cands.push({ key: "video_url", url: one, q: 360 });
    }

    // ③ 仍没有 q 的候选：按候选顺序赋默认档，保证每个候选 q ≥ 240（App 会丢弃 q<=0）
    const DEFAULTS = [360, 480, 720, 1080, 1440, 2160];
    let di = 0;
    for (const c of cands) {
      if (c.q > 0) continue;
      c.q = DEFAULTS[Math.min(di, DEFAULTS.length - 1)];
      di++;
      c.guessed = 1;
    }
    // 去重（同 URL 只留一条）+ 按 q 降序
    const uniq = [];
    const seen2 = {};
    for (const c of cands.slice().sort((a, b) => b.q - a.q)) {
      if (seen2[c.url]) continue;
      seen2[c.url] = 1;
      uniq.push(c);
    }
    cands.length = 0;
    for (const c of uniq) cands.push(c);
    console.log("[r34] qlist n=" + cands.length + " qs=[" + cands.map((c) => c.q).join(",") + "] tok=true probe=" + (PROBE_ON_PLAY ? "on" : "off"));

    // 2026-12-11（真机）：默认档 720 → 480 → 360 → 最大可用（不要把 480 排到 720 前面）
    const pos = cands.filter((c) => c.q > 0);
    let best = cands[0];
    if (pos.length) {
      const byQ = (q) => pos.find((c) => c.q === q);
      best = byQ(720) || byQ(480) || byQ(360) || pos.slice().sort((a, b) => b.q - a.q)[0];
    }
    // quality.list 仍按 q 降序（App 靠它降档/切换）；**地址一律用页面原文，不替换成重定向后的 final**
    cands.sort((a, b) => b.q - a.q);
    console.log("[r34] pick default chosen=" + best.q + " avail=[" + cands.map((c) => c.q).join(",") + "]");
    return {
      url: best.url,
      quality: {
        current: best.q,
        list: cands.map((c) => ({ q: c.q, url: c.url })),
      },
    };
  }

  /**
   * 2026-12-11：坏档自检（并发，4s 超时）。非 200/206 的档不删，标 bad:true 排到末尾；
   * 超时/异常（code 0/-1）只记日志不判坏（弱网误杀更糟）。
   */
  async probeQuality(list) {
    const timer = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r(null), 4000))]);
    const results = await Promise.all((list || []).map(async (it) => {
      let code = 0;
      let final = it.url;
      try {
        const r = await timer(this.net.req(it.url, { headers: { "User-Agent": UA, "Range": "bytes=0-1" } }));
        code = r ? r.code : 0;
        // 2026-12-11：跟随重定向；若 net.req 没跟（返回 3xx），就从 location 取最终地址
        if (r && code >= 300 && code < 400) {
          const h = r.headers || {};
          let loc = "";
          for (const k of Object.keys(h)) if (String(k).toLowerCase() === "location") loc = String(h[k] || "");
          if (loc) {
            final = absolute(loc);
            console.log("[r34] qprobe q=" + it.q + " redirect→" + final.slice(-30));
            const r2 = await timer(this.net.req(final, { headers: { "User-Agent": UA, "Range": "bytes=0-1" } }));
            code = r2 ? r2.code : 0;
          }
        }
      } catch (e) { code = -1; }
      const ok = code === 200 || code === 206;
      const unknown = code === 0 || code === -1;
      console.log("[r34] qprobe q=" + it.q + " code=" + (unknown ? "TIMEOUT" : code) +
        " final=" + String(final).slice(-30) + " bad=" + (!ok && !unknown));
      return { q: it.q, url: ok ? final : it.url, ok: ok, unknown: unknown };
    }));
    const unknownList = results.filter((x) => !x.ok && x.unknown).map((x) => ({ q: x.q, url: x.url }));
    const bad = results.filter((x) => !x.ok && !x.unknown).map((x) => ({ q: x.q, url: x.url, bad: true }));
    return { list: results.filter((x) => x.ok).map((x) => ({ q: x.q, url: x.url })).concat(unknownList, bad), badCount: bad.length };
  }

  async playerContent(flag, id) {
    const url = pageUrlOf(id);
    const key = pageKey(url);
    const header = { "User-Agent": UA, "Referer": url };

    // 2026-12-11：播放零请求加固 —— 详情页解析时已把直链存进 PLAY_MEMO
    const memo = PLAY_MEMO.get(key);
    if (memo && Date.now() - memo.ts < PLAY_MEMO_TTL) {
      console.log("[r34] play memo=hit key=" + key.replace(/^https?:\/\/[^/]+/, "") + " q=" + (memo.quality ? memo.quality.current : "-"));
      return {
        parse: 0,
        url: memo.url,
        header: header,
        format: /\.m3u8(\?|$)/i.test(memo.url) ? "hls" : "mp4",
        quality: memo.quality || { current: 0, list: [] },
      };
    }

    // 未命中：抓一次页面（失败等 300ms 重试一次），成功后回写 memo
    let html = await this.pageHtml(url);
    let code = html ? 200 : (this._lastPageCode || 0);
    if (!html) {
      console.log("[r34] play memo=miss retry key=" + key.replace(/^https?:\/\/[^/]+/, ""));
      await new Promise((r) => setTimeout(r, 300));
      html = await this.pageHtml(url);
      code = html ? 200 : (this._lastPageCode || 0);
    }
    if (!html) {
      const why = "详情页打不开(code=" + (code || "?") + (this._lastPageErr ? " err=" + this._lastPageErr : "") + ")";
      throw new Error(why);
    }

    const built = this.buildQuality(html);
    if (!built) throw new Error("没找到播放地址");
    // 2026-12-11：冷启动时逐档 Range 探测（跟随 302），坏档标 bad:true 排末尾；
    // 默认档只在「可用档」里选（全 bad 才退回全部，让 App 自己试）
    if (PROBE_ON_PLAY) {
      try {
        const probed = await this.probeQuality(built.quality.list);
        if (probed && probed.list && probed.list.length) {
          // 只参考探测结论决定默认档，**绝不替换档位地址**（token 可能绑定首次请求）
          const good = probed.list.filter((x) => !x.bad && !x.unknown);
          const pool = good.length ? good : built.quality.list;
          const pos = pool.filter((x) => x.q > 0);
          let pick = pos[0] || pool[0];
          if (pos.length) {
            const byQ = (qq) => pos.find((x) => x.q === qq);
            pick = byQ(720) || byQ(480) || byQ(360) || pos.slice().sort((a, b) => b.q - a.q)[0];
          }
          if (pick) {
            const orig = built.quality.list.filter((x) => x.q === pick.q)[0];
            built.quality.current = pick.q;
            built.url = orig ? orig.url : built.url;
          }
          console.log("[r34] pick default chosen=" + built.quality.current + " good=" + good.length +
            " bad=" + probed.badCount + " pool=" + pool.map((x) => x.q).join(","));
        }
      } catch (e) { /* 探测失败不影响播放 */ }
    } else {
      console.log("[r34] probe=off");
    }
    memoPut(url, built.url, built.quality);
    console.log("[r34] play memo=miss key=" + key.replace(/^https?:\/\/[^/]+/, "") + " q=" + built.quality.current);
    return {
      parse: 0,
      url: built.url,
      header: header,
      format: /\.m3u8(\?|$)/i.test(built.url) ? "hls" : "mp4",   // 2026-12-12：数据源类型提示
      quality: built.quality,
    };
  }

  // ---------------- 侧边栏（App 左侧抽屉） ----------------
  // App 调 action("side|") 期望 { groups:[{name, items:[{name, id}]}] }
  // App 调 action("facet|<tags|cats|arts>|<关键字>[|<页码>]") 期望 { items:[{id,name,count}] }
  async action(op) {
    const s = String(op || "");

    // App 调 action("facetopt|<tags|cats|arts>|<关键字>[|<页码>]") 期望 FilterOption 数组 {n,v}
    if (s.indexOf("facetopt|") === 0) {
      const seg = s.substring(9).split("|");
      return this.facetSearch(seg[0] || "tags", seg[1] || "", seg[2]);
    }

    if (s.indexOf("facet|") === 0) {
      const seg = s.substring(6).split("|");
      // 2026-12-05：chars（角色）不在 FACETS 里，之前会被当成 tags → 空关键词直接返回空
      const kind = (seg[0] === "chars" || FACETS[seg[0]]) ? seg[0] : "tags";
      const kw = seg[1] || "";
      const pg = Number(seg[2]) || 1;
      const r = await this.facet(kind, kw, pg);
      // 2026-12-08：顺手带上 FilterOption 形状（n/v），App 可以直接当筛选项渲染
      if (FACETS[kind]) r.value = this.facetValues(kind, r.items || []);
      return r;
    }

    // App 调 action("tagwikirows|<g>|<offset>|<limit>|<kw>|<sort>|<scanFrom>")
    //   → { items,total,offset,limit,next,scanNext,scanDone }
    // 2026-12-09：kw 为空时**只走一次站点分页请求**，绝不触发 twCorpus（旧代码把
    // "|popular" 当成关键词 → 无关键词也拉全量语料 → 55 请求 52s → App 看门狗重启）。
    if (s.indexOf("tagwikirows|") === 0) {
      const seg = s.split("|");
      const tail = seg.slice(4);
      let kw = "", sort = "", scanFrom = 0;
      if (tail.length >= 2) {                  // 6~7 段：kw|sort|scanFrom
        kw = tail[0] || "";
        sort = tail[1] || "";
        scanFrom = tail[2] || 0;
      } else {                                 // 5 段老调用：第 5 段可能是 kw 也可能是 sort
        const t = plain(tail[0]).trim();
        if (TW_SORT_KEYS.indexOf(t.toLowerCase()) >= 0) sort = t; else kw = tail[0] || "";
      }
      return this.tagWikiRows(seg[1] || "all", seg[2], seg[3], kw, sort, scanFrom);
    }

    // App 调 action("tagwikipanel|<id>|<dir>") → 单条详情
    if (s.indexOf("tagwikipanel|") === 0) {
      const seg = s.split("|");
      return this.tagWikiPanel(seg[1] || "", seg[2] || "");
    }

    // App 调 action("tagwikigroups|") → 左栏分组 + 总量
    if (s.indexOf("tagwikigroups|") === 0) return this.tagWikiGroups();

    /**
     * 2026-12-11（review）：详情页上拉加载更多推荐
     * "relv|<详情URL>|<page>" → { list:[{id,name,pic,remarks,views,rate,added}], hasMore }
     * id 用插件自己的 detail id（绝对 URL，可直接被详情页打开）
     */
    if (s.indexOf("relv|") === 0) {
      const rest = s.substring(5);
      const bar = rest.lastIndexOf("|");
      const detailUrl = pageUrlOf(bar >= 0 ? rest.substring(0, bar) : rest);
      const pg = Math.max(1, Number(bar >= 0 ? rest.substring(bar + 1) : "1") || 1);
      if (!detailUrl) return { list: [], hasMore: false };

      let recCat = "";
      try {
        const dHtml = await this.pageHtml(detailUrl);
        if (dHtml) {
          // 用 label 区块解析（detailEntities 会带上导航菜单里的分类）
          const g = this.detailGroups(dHtml);
          const pickOne = (keys) => {
            for (const k of Object.keys(g)) {
              if (keys.indexOf(String(k).toLowerCase()) < 0) continue;
              const arr = g[k] || [];
              if (arr.length) return String(arr[0].url || "");
            }
            return "";
          };
          recCat = pickOne(["categories", "category"]) || pickOne(["tags", "tag"]);
          recCat = String(recCat || "").replace(/^https?:\/\/[^/]+/, "");
        }
      } catch (e) { /* 详情页失败就当没有分类 */ }

      if (!recCat) {
        console.log("[r34] relv page=" + pg + " n=0 hasMore=false (no cat)");
        return { list: [], hasMore: false };
      }

      const catPath = recCat.replace(/^\/?/, "/").replace(/\/?$/, "/").replace(/\/\d+\/$/, "/");
      // 分类页分页是路径式：/categories/<slug>/<N>/（?from_videos= 实测无效）
      const listUrl = BASE + catPath + (pg > 1 ? pg + "/" : "");
      let html = "";
      try {
        const r = await this.net.req(listUrl, { headers: hdrs(listUrl) });
        if (r && r.code === 200) html = r.content;
      } catch (e) { html = ""; }

      const cards = html ? parseCards(html) : [];
      const out = [];
      const seen = {};
      seen[detailUrl] = 1;
      for (const c of cards) {
        if (!c || !c.vod_id || seen[c.vod_id]) continue;
        seen[c.vod_id] = 1;
        out.push({
          id: c.vod_id,
          name: c.vod_name,
          pic: c.vod_pic,
          remarks: c.vod_remarks || "",
          views: c.views || 0,
          rate: c.rate || 0,
          added: c.added || "",
        });
      }
      // 2026-12-11（review）：hasMore 收紧 —— 本页要有内容、页码 < 50，
      // 且站点分页块里的最大页 > 当前页（原来只判断 .pagination 存在 → 单页分类恒 true）
      let maxPage = 0;
      const rePg = /data-parameters="[^"]*(?:from|from_videos):(\d+)/g;
      let gm;
      while ((gm = rePg.exec(html || "")) !== null) {
        const n = parseInt(gm[1], 10);
        if (n > maxPage) maxPage = n;
      }
      const hasMore = out.length > 0 && pg < 50 && maxPage > pg;
      console.log("[r34] relv page=" + pg + " n=" + out.length + " hasMore=" + hasMore + " maxPage=" + maxPage);
      return { list: out, hasMore: hasMore };
    }

    if (s.indexOf("side|") !== 0) return {};

    const groups = [];

    // 2026-12-17：App 不再自己加「全部标签›」→ 侧栏全部由插件给
    groups.unshift({ name: "标签百科", items: [{ name: "全部标签 ›", id: "tagwiki" }] });

    // ① 热门角色：tag_wiki 的 characters 组（4,820 条，按视频数排序）
    // 「热门角色」按站点层级：组 → 作品 → 作品里的角色 → 视频
    let chars = [];
    try {
      chars = await this.charsAll();
    } catch (e) {
      chars = [];
    }
    if (chars.length) {
      this._charsCache = chars.slice(0, 20);
      const works = this.worksOf(chars, 20);
      if (works.length) {
      // 站点入口在汉堡菜单里；这里放到组末，点进去就是「角色榜」页
      const items = works.concat([{ name: "角色榜", id: "chartop" }]);
      groups.push({ name: "热门角色", items: items });
    }
    }

    // ② 热门搜索：首页侧边栏 Trending searches（标签云）
    let html = "";
    try {
      const r = await this.net.req(BASE + "/", { headers: hdrs(BASE + "/") });
      if (r && r.code === 200) html = r.content;
    } catch (e) {
      html = "";
    }

    const trending = html ? this.sideTrending(html) : [];
    if (trending.length) groups.push({ name: "热门搜索", items: trending });

    // ④ 热门分类（带视频数）
    const cats = html ? this.parseAside(html, "categories", 10) : [];
    if (cats.length) {
      const items = cats.concat([{ name: "全部分类", id: "cats" }]);
      groups.push({ name: "热门分类", items: items });
    }

    // ⑤ 热门画师（带视频数）
    const artists = html ? this.parseAside(html, "models", 10) : [];
    if (artists.length) {
      const items = artists.concat([{ name: "全部画师", id: "models" }]);
      groups.push({ name: "热门画师", items: items });
    }

    return { groups: groups };
  }

  /** 热门搜索：首页侧边栏 Trending searches 区块（也是标签云） */
  sideTrending(html) {
    const text = String(html || "");
    const at = text.indexOf("Trending searches");
    if (at < 0) return [];
    const next = text.indexOf('<div class="box', at + 10);
    const seg = text.substring(at, next > at ? next : at + 6000);

    const out = [];
    const seen = {};
    const re = /href="https:\/\/rule34video\.com\/tags\/([^"/]+)\/"[^>]*>([^<]{0,60})<\/a>/g;
    let m;
    while ((m = re.exec(seg)) !== null) {
      const slug = m[1];
      if (seen[slug]) continue;
      seen[slug] = 1;
      out.push({ name: clean(m[2]) || slugName(slug), id: "p:/tags/" + slug + "/" });
      if (out.length >= 30) break;
    }
    return out;
  }

  /** 分面搜索：代理站点自己的三个 *_json.php 自动补全接口 */
  /**
   * 角色（Characters）：站点 /tag_wiki.php 的 characters 组，共 4,820 条，按视频数排序。
   * 比抓 /top-characters/ 页面稳（那个页面的正文其实是分类列表）。
   *   view=group&g=characters&offset=N&limit=M
   */
  // ---------------- 标签百科三层 action（2026-12-08） ----------------
  /**
   * 组名统一：接口的 g 只认 slug（body/positions/moments/camera/motion/sizes/style/
   * characters/categories/other），传内部键（static/position_act/...）会 404 {"code":"group"}。
   * 这里内部键、slug、短名都接受。返回 "" 表示「全部」。
   */
  twSlugOf(g) {
    const k = plain(g).toLowerCase().replace(/\s+/g, " ");
    if (!k || k === "all") return "";
    const map = {
      static: "body", body: "body", "body & features": "body",
      position_act: "positions", positions: "positions", "positions & acts": "positions",
      momentary: "moments", moments: "moments",
      camera: "camera", motion: "motion",
      subjective: "sizes", sizes: "sizes",
      meta: "style", style: "style", "style & genre": "style",
      character: "characters", characters: "characters",
      category: "categories", categories: "categories",
      other: "other",
    };
    if (map[k]) return map[k];
    return /^[a-z_]+$/.test(k) ? k : "";
  }

  /** 组短名：与站点左栏一致（Body/Positions/Moments/Camera/Motion/Sizes/Style/Characters/Categories/Other） */
  twShortOf(g, slug) {
    const key = this.twSlugOf(slug) || this.twSlugOf(g);
    const map = {
      body: "Body", positions: "Positions", moments: "Moments", camera: "Camera",
      motion: "Motion", sizes: "Sizes", style: "Style", characters: "Characters",
      categories: "Categories", other: "Other",
    };
    return map[key] || plain(slug || g);
  }

  /** tag_wiki.php 的 JSON 取法：沿用 jsonHdrs + 与 tagWikiChars 一致的重试（2 次） */
  async twJson(url) {
    let body = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await this.net.req(url, { headers: jsonHdrs(BASE + "/tags/") });
        if (r && r.code === 200) body = r.content;
      } catch (e) {
        body = "";
      }
      if (body) break;
    }
    if (!body) return null;
    try {
      const o = JSON.parse(body);
      return o && o.status === "ok" ? o : null;
    } catch (e) {
      return null;
    }
  }

  /** 契约行：[{id,n,g,gn,v,dir}] */
  twRows(items) {
    const out = [];
    for (const it of items || []) {
      const id = Number(it && it.id) || 0;
      const n = plain(it && (it.n || it.name));
      if (!id || !n) continue;
      out.push({
        id: id,
        n: n,
        g: String((it && it.g) || ""),
        gn: this.twShortOf(it && it.g, it && it.slug),
        v: Number(it && it.v) || 0,
        dir: String((it && it.dir) || ""),
      });
    }
    return out;
  }

  /**
   * 全量语料（按视频数降序，200/页），**只给关键词分片扫描用**；无关键词路径一律不许调它。
   * 2026-12-09 用户定：搜索走站点单请求，本函数与 twShard 分片只保留备用
   * （TW_SHARD_SEARCH=false 时全文件没有任何调用点）。
   * 常驻内存，want=取到这么多条就停（下次接着往后取）；deadline=到点就收手，别撑爆单次 action。
   */
  async twCorpus(want, deadline) {
    if (!this._twAll) this._twAll = [];
    if (this._twAllDone) return this._twAll;
    const all = this._twAll;
    const goal = Math.max(0, Number(want) || 0);
    let guard = 0;
    while (guard++ < 80) {
      if (goal && all.length >= goal) break;          // 够用就停，下次接着往后取
      if (deadline && Date.now() > deadline) break;   // 时间预算到：先返回，下个分片继续
      const d = await this.twJson(BASE + "/tag_wiki.php?action=tags&view=popular&offset="
        + all.length + "&limit=200");
      if (!d || !Array.isArray(d.items)) return all.length ? all : null;   // 网络/限流：别把半截当全量
      if (!d.items.length) { this._twAllDone = true; break; }
      for (const it of d.items) all.push(it);
      if (all.length >= (Number(d.total) || 0) || d.items.length < 200) { this._twAllDone = true; break; }
    }
    return all;
  }

  /** 关键词命中入袋：同 id 去重 + 组过滤 + （非别名桶）名字必须包含 lc */
  twPut(st, it, lc, slug, alias) {
    const id = Number(it && it.id) || 0;
    if (!id || st.map[id]) return;
    const r = this.twRows([it])[0];
    if (!r) return;
    if (slug && this.twSlugOf(r.g) !== slug) return;
    if (!alias && lc && r.n.toLowerCase().indexOf(lc) < 0) return;
    st.map[id] = r;
  }

  /** 命中袋 → 有序数组（popular=按视频数降序，az=按名字升序） */
  twHits(st, sort) {
    const rows = [];
    for (const k in st.map) rows.push(st.map[k]);
    const az = sort === "az" || sort === "alpha" || sort === "name";
    if (az) {
      rows.sort((a, b) => {
        const x = a.n.toLowerCase(), y = b.n.toLowerCase();
        return x < y ? -1 : (x > y ? 1 : 0);
      });
    } else {
      rows.sort((a, b) => b.v - a.v);
    }
    return rows;
  }

  /**
   * 关键词 → **一次**站点搜索请求（2026-12-09 用户拍板的方案 A）。
   *   GET tag_wiki.php?action=tags&view=search&q=<kw>
   *   封包：{status,view,q,total,groups[{g,slug,name,n}],names{total,items},also{total,items},mentioned}
   * 要点：
   *   - total 是站点搜索的总命中（如 genshin=145），不是本次返回条数；
   *   - names.items 最多 50 条（offset/limit 无效），also 是「别名命中、名字里没有关键词」的补充桶；
   *   - 条目自带 g/gn，所以按组过滤在本地做（g=all 或空则不过滤）；
   *   - 不要分页、不要碰 twCorpus：next/scanNext 恒为 0，scanDone 恒为 true。
   */
  async twSearchRows(slug, word, ord, lim) {
    const d = await this.twJson(BASE + "/tag_wiki.php?action=tags&view=search&q=" + encodeURIComponent(word));
    if (!d) return { items: [], total: 0, offset: 0, limit: 0, next: 0, scanNext: 0, scanDone: true };

    // names（名字命中）+ also（别名命中）；站点若换封包成平铺 items，也兜住
    const raw = [];
    const put = (arr) => { for (const it of arr || []) raw.push(it); };
    put(d.names && d.names.items);
    put(d.also && d.also.items);
    if (!raw.length) put(d.items);

    // 去重（同 id 可能同时出现在两个桶里）
    const seen = {};
    let rows = [];
    for (const r of this.twRows(raw)) {
      if (seen[r.id]) continue;
      seen[r.id] = 1;
      rows.push(r);
    }

    // total：优先顶层的站点总命中；老封包没有 total 时用 names.total+also.total 拼
    let total = Number(d.total) || 0;
    if (!total) {
      total = (Number(d.names && d.names.total) || 0) + (Number(d.also && d.also.total) || 0);
    }

    // 组过滤：条目自带 g（内部键），用 twSlugOf 归一后跟请求的 slug 比
    if (slug) {
      rows = rows.filter((r) => this.twSlugOf(r.g) === slug);
      // 站点 groups 里带了该组命中数（如 genshin/character=143），比 rows.length 准
      let gn = 0;
      for (const grp of d.groups || []) {
        if (this.twSlugOf(grp && grp.slug) === slug || this.twSlugOf(grp && grp.g) === slug) {
          gn = Number(grp && grp.n) || 0;
          break;
        }
      }
      total = gn || rows.length;
    }

    if (ord === "az" || ord === "alpha" || ord === "name") {
      rows = rows.slice().sort((a, b) => {
        const x = a.n.toLowerCase(), y = b.n.toLowerCase();
        return x < y ? -1 : (x > y ? 1 : 0);
      });
    }
    rows = rows.slice(0, lim);
    return {
      items: rows,
      total: total,
      offset: 0,
      limit: rows.length,
      next: 0,
      scanNext: 0,
      scanDone: true,
    };
  }

  /**
   * ① 分页列表。
   *   无关键词 → **一次**站点分页请求（组：view=group&g=<slug>；全部：view=popular），
   *              返回 items/total/next，scanNext=0，不碰语料。
   *   关键词   → **一次**站点搜索请求（view=search&q=），见 twSearchRows（2026-12-09 用户拍板）。
   *              备用路径：TW_SHARD_SEARCH=true 时改回分片扫描（TW_SHARD 条/次，twCorpus 拉语料，
   *              返回 scanNext 让 App 下一轮接着扫）。
   */
  async tagWikiRows(g, offset, limit, kw, sort, scanFrom) {
    const off = Math.max(0, Number(offset) || 0);
    const lim = Math.max(1, Math.min(200, Number(limit) || 50));
    const word = plain(kw).replace(/^\|+/, "").trim();
    const slug = this.twSlugOf(g);
    const ord = plain(sort).toLowerCase();

    // ---------------- ① 无关键词：单请求分页 ----------------
    if (!word) {
      const url = slug
        ? BASE + "/tag_wiki.php?action=tags&view=group&g=" + encodeURIComponent(slug) + "&offset=" + off + "&limit=" + lim
        : BASE + "/tag_wiki.php?action=tags&view=popular&offset=" + off + "&limit=" + lim;
      const d = await this.twJson(url);
      if (!d) return { items: [], total: 0, offset: off, limit: lim, next: 0, scanNext: 0, scanDone: true };
      const items = this.twRows(d.items);
      const total = Number(d.total) || 0;
      const next = items.length && off + items.length < total ? off + items.length : 0;
      return { items: items, total: total, offset: off, limit: lim, next: next, scanNext: 0, scanDone: true };
    }

    // ---------------- ② 关键词：站点搜索单请求（默认） ----------------
    // 2026-12-09 用户定：搜索走站点单请求，分片扫语料仅保留备用（TW_SHARD_SEARCH=false）。
    // 站位实测：站点搜索 ~900ms 返回 names(≤50)+also，而扫 5 个分片 16s 起、全量 60s+。
    if (!TW_SHARD_SEARCH) return await this.twSearchRows(slug, word, ord, lim);

    // ---------------- ②' 关键词：分片扫描（备用，TW_SHARD_SEARCH=true 才走） ----------------
    const lc = word.toLowerCase();
    const key = (slug || "all") + "\u0001" + lc;
    if (!this._twScan) this._twScan = {};
    const st = this._twScan[key] || (this._twScan[key] = {
      scan: 0, stall: 0, hasSearch: false, siteTotal: 0, map: {},
    });
    const t0 = Date.now();

    // 站点搜索：只在首个分片做一次，拿 total + 别名桶（名字里没有关键词的）
    if (!st.hasSearch) {
      const d = await this.twJson(BASE + "/tag_wiki.php?action=tags&view=search&q=" + encodeURIComponent(word));
      st.siteTotal = d
        ? (Number(d.names && d.names.total) || 0) + (Number(d.also && d.also.total) || 0)
        : 0;
      st.hasSearch = true;
      const also = (d && d.also && d.also.items) || [];
      for (const it of also) this.twPut(st, it, lc, slug, true);
    }

    let rows = this.twHits(st, ord);
    let corpusDone = !!this._twAllDone;

    // 每次调用都**必须**推进一个分片（哪怕命中已够这一页）：否则 scanNext 原地不动，
    // App 按 scanNext 循环会死在这里。推进量固定 TW_SHARD，单次 action 仍有界。
    // 语料已到底但还没扫到末尾时也要进（corpusDone 只说明「没有下一页」，不等于「已扫完」）。
    if (st.scan < (this._twAll || []).length || !corpusDone) {
      const from = Math.max(st.scan, Math.max(0, Number(scanFrom) || 0));
      const to = from + TW_SHARD;
      const all = await this.twCorpus(to, t0 + TW_SHARD_MS);
      const corpus = all || [];
      const end = Math.min(corpus.length, to);
      for (let i = from; i < end; i++) this.twPut(st, corpus[i], lc, slug, false);
      const before = st.scan;
      st.scan = Math.max(st.scan, end);
      corpusDone = !!this._twAllDone;
      // 卡住（网络挂/取不到新语料）别让 App 无限循环：连续 3 次没进展就收工
      st.stall = st.scan > before ? 0 : st.stall + 1;
      if (st.stall >= 3) corpusDone = true;
      rows = this.twHits(st, ord);
    }

    const scanDone = corpusDone && st.scan >= (this._twAll || []).length;
    const scanNext = scanDone ? 0 : st.scan;
    // 未扫完时 total 用站点搜索的数字兜着（组过滤会略高估，扫完就换成精确值）
    const total = scanDone ? rows.length : Math.max(st.siteTotal, rows.length);
    const items = rows.slice(off, off + lim);
    return {
      items: items,
      total: total,
      offset: off,
      limit: lim,
      next: off + lim < total ? off + lim : 0,
      scanNext: scanNext,
      scanDone: scanDone,
    };
  }

  /** counts_html / not_counts_html → ["..."]（<li> 文本） */
  twLiText(html) {
    const out = [];
    const re = /<li[^>]*>([\s\S]*?)<\/li>/gi;
    let m;
    const s = String(html || "");
    while ((m = re.exec(s)) !== null) {
      const t = clean(m[1]);
      if (t && out.indexOf(t) < 0) out.push(t);
    }
    return out;
  }

  /** ② 单条详情：action=panel&id=<id>（无 id 时退化到 &t=tag&dir=<slug>） */
  async tagWikiPanel(id, dir) {
    const sid = plain(id).trim();
    const sd = plain(dir).trim();
    const empty = {
      id: /^\d+$/.test(sid) ? Number(sid) : 0,
      n: "", gn: "", v: 0, s: "",
      counts: [], notCounts: [], aliases: [], url: "",
    };
    const url = /^\d+$/.test(sid)
      ? BASE + "/tag_wiki.php?action=panel&id=" + sid
      : (sd ? BASE + "/tag_wiki.php?action=panel&t=tag&dir=" + encodeURIComponent(sd) : "");
    if (!url) return empty;
    const d = await this.twJson(url);
    const e = d && d.entry ? d.entry : null;
    if (!e) return empty;
    return {
      id: Number(e.id) || empty.id,
      n: plain(e.n),
      gn: this.twShortOf(e.g, e.slug),
      v: Number(e.v) || 0,
      s: plain(e.s || e.short),
      counts: this.twLiText(e.counts_html),
      notCounts: this.twLiText(e.not_counts_html),
      aliases: (Array.isArray(e.a) ? e.a : []).map((x) => plain(x)).filter((x) => !!x),
      url: String(e.url || (e.dir ? "/tags/" + e.dir + "/" : "")),
    };
  }

  /** ③ 分组列表：借用任意一次 group 请求的 groups/totals */
  async tagWikiGroups() {
    const d = await this.twJson(BASE + "/tag_wiki.php?action=tags&view=group&g=body&offset=0&limit=1");
    const t = (d && d.totals) || {};
    return {
      groups: ((d && d.groups) || []).map((x) => ({
        g: String(x.g || ""),
        gn: plain(x.short || x.name),
        v: Number(x.n) || 0,
      })),
      totals: { tags: Number(t.tags) || 0, categories: Number(t.categories) || 0 },
    };
  }

  async tagWikiChars(limit, page) {
    const lim = Math.max(1, Math.min(200, Number(limit) || 20));
    const pg = Math.max(1, Number(page) || 1);
    const off = (pg - 1) * lim;
    const url = BASE + "/tag_wiki.php?action=tags&view=group&g=characters&offset=" + off + "&limit=" + lim;
    let body = "";
    for (let attempt = 0; attempt < 2; attempt++) {     // 站点偶尔限流，重试一次
      try {
        const r = await this.net.req(url, { headers: jsonHdrs(BASE + "/top-characters/") });
        if (r && r.code === 200) body = r.content;
      } catch (e) {
        body = "";
      }
      if (body) break;
    }
    if (!body) return null;               // 取不到 ≠ 没有数据：返回 null 让上层重试
    let obj = null;
    try {
      obj = JSON.parse(body);
    } catch (e) {
      obj = null;
    }
    if (!obj) return null;                // 被限流/验证页（HTML）也按失败处理，别当「取完了」
    const raw = obj && Array.isArray(obj.items) ? obj.items : [];
    const out = [];
    for (const it of raw) {
      const name = plain(it.n || it.name || "");
      const dir = String(it.dir || "");
      const page2 = String(it.url || (dir ? "/tags/" + dir + "/" : ""));
      if (!name || !page2) continue;
      const item = { name: name, id: "t:" + BASE + page2.replace(BASE, "") };
      if (it.v != null) item.count = String(it.v);
      out.push(item);
    }
    return out;
  }

  /** 从「角色名 (作品名)」取作品名；无括号返回空串 */
  charWorkOf(name) {
    const m = String(name || "").match(/\(([^()]{2,60})\)\s*$/);
    return m ? clean(m[1]) : "";
  }

  /** 角色属于哪个作品：归一化比对（大小写/标点不敏感，支持「A | B」别名与包含关系） */
  isCharOfWork(name, keys) {
    const list = keys && keys.length ? keys : workKeys(keys || "");
    if (!list.length) return false;
    const own = workKeys(this.charWorkOf(name));
    if (!own.length) return false;
    for (const a of own) {
      for (const b of list) {
        if (a === b) return true;
        // 包含兜底： "(genshin)" vs "Genshin Impact"、"(final fantasy vii)" vs "Final Fantasy"
        if (b.length >= 6 && a.indexOf(b) >= 0) return true;
        if (a.length >= 6 && b.indexOf(a) >= 0) return true;
      }
    }
    return false;
  }

  /** 角色缓存：按需扩容（每页 200）—— 2026-12-11：单次调用最多 3 页且**并发**，防 ANR */
  async charsUpto(want) {
    if (!this._charsAll) this._charsAll = [];
    const target = Math.max(200, Number(want) || 200);
    const MAX_PAGES = 3;
    let fetched = 0;
    this._charsReqsLast = 0;

    while (this._charsAll.length < target && !this._charsDone && fetched < MAX_PAGES) {
      const have = this._charsAll.length;
      const need = Math.min(MAX_PAGES - fetched, Math.max(1, Math.ceil((target - have) / 200)));
      const first = Math.floor(have / 200) + 1;
      const jobs = [];
      for (let i = 0; i < need; i++) {
        jobs.push(this.tagWikiChars(200, first + i).catch(() => null));
      }
      const pages = await Promise.all(jobs);
      fetched += pages.length;
      this._charsReqsLast = fetched;

      for (const page of pages) {
        if (page === null) return this._charsAll;      // 网络/限流失败：下次进来还能重试
        if (!page.length) { this._charsDone = true; return this._charsAll; }
        for (const it of page) this._charsAll.push(it);
        if (page.length < 200) { this._charsDone = true; return this._charsAll; }
        if (this._charsAll.length >= target) return this._charsAll;
      }
    }
    return this._charsAll;
  }

  /** 抽屉用：先取 600 条（3 页）就够排出热门作品 */
  async charsAll() {
    return this.charsUpto(600);
  }

  /** 角色按作品聚合 → 抽屉第一层（作品），按视频数合计降序 */
  worksOf(chars, limit) {
    const map = {};
    const order = [];
    for (const c of chars) {
      const w = this.charWorkOf(c.name);
      if (!w) continue;
      if (!map[w]) {
        map[w] = { name: w, n: 0, v: 0 };
        order.push(w);
      }
      map[w].n += 1;
      map[w].v += Number(c.count || 0) || 0;
    }
    order.sort((a, b) => map[b].v - map[a].v);
    return order.slice(0, limit || 20).map((w) => ({
      name: map[w].name,
      id: "chw:" + w,
      count: String(map[w].n),
    }));
  }

  /** 兜底：直接抓 /top-characters/ 页面里的角色链接 */
  async topCharsPage(page) {
    const pg = Math.max(1, Number(page) || 1);
    const url = BASE + "/top-characters/" + (pg > 1 ? pg + "/" : "");
    let html = "";
    for (let i = 0; i < 2; i++) {
      try {
        const r = await this.net.req(url, { headers: hdrs(BASE + "/top-characters/") });
        if (r && r.code === 200) html = r.content;
      } catch (e) {
        html = "";
      }
      if (html) break;
    }
    if (!html) return [];
    const out = [];
    const seen = {};
    const re = /href="https:\/\/rule34video\.com\/tags\/([^"\/]+)\/"[^>]*>([\s\S]{0,600}?)<\/a>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const slug = m[1];
      if (seen[slug]) continue;
      seen[slug] = 1;
      const inner = m[2];
      const alt = inner.match(/alt="([^"]{1,60})"/);
      const nm = inner.match(/<div class="name">\s*([^<]{1,60})/);
      const name = decode(alt ? alt[1] : "") || clean(nm ? nm[1] : "") || slugName(slug);
      if (!name) continue;
      out.push({ name: name, id: "t:" + BASE + "/tags/" + slug + "/" });
      if (out.length >= 60) break;
    }
    return out;
  }

  /** 角色模糊搜索（站点 autocomplete） */
  async tagWikiSearchChars(kw, limit) {
    const q = String(kw || "").trim();
    if (!q) return [];
    const url = BASE + "/tag_wiki.php?action=autocomplete&q=" + encodeURIComponent(q);
    let body = "";
    try {
      const r = await this.net.req(url, { headers: jsonHdrs(BASE + "/") });
      if (r && r.code === 200) body = r.content;
    } catch (e) {
      body = "";
    }
    if (!body) return [];
    let obj = null;
    try {
      obj = JSON.parse(body);
    } catch (e) {
      obj = null;
    }
    const raw = obj && Array.isArray(obj.items) ? obj.items : [];
    const out = [];
    for (const it of raw) {
      if (String(it.t || "tag") !== "tag") continue;
      const name = plain(it.n || "");
      const dir = String(it.dir || "");
      if (!name || !dir) continue;
      out.push({ name: name, id: "t:" + BASE + "/tags/" + dir + "/" });
      if (out.length >= (limit || 30)) break;
    }
    return out;
  }

  /**
   * 浏览全部分类 / 全部画师（对应站点侧边栏的 All Categories / All Artists）
   * 站点结构：/categories/、/categories/2/ …（画师同理），每条带缩略图
   */
  async facetBrowse(kind, pg) {
    const path = kind === "arts" ? "/models/" : "/categories/";
    const url = BASE + path + (pg > 1 ? pg + "/" : "");
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs(url) });
      if (r && r.code === 200) html = r.content;
    } catch (e) {
      html = "";
    }
    if (!html) return { items: [] };

    const slugKind = kind === "arts" ? "models" : "categories";
    const items = [];
    const seen = {};
    const re = new RegExp('href="https:\\/\\/rule34video\\.com\\/' + slugKind + '\\/([^"/]+)\\/"[^>]*>([\\s\\S]{0,2000}?)<\\/a>', "g");
    let m;
    while ((m = re.exec(html)) !== null) {
      const slug = m[1];
      if (seen[slug]) continue;
      seen[slug] = 1;
      const inner = m[2];
      const alt = inner.match(/alt="([^"]{1,60})"/);
      const nm = inner.match(/<div class="name">\s*([^<]{1,60})/);
      const name = decode(alt ? alt[1] : "") || clean(nm ? nm[1] : "") || slugName(slug);
      if (!name) continue;
      const img = inner.match(/src="(https:\/\/rule34video\.com\/contents\/[^"]+)"/);
      const cntM = inner.match(/class="count"[^>]*>[\s\S]{0,80}?<span>\s*([\d.,]+\s*[KkMm]?)\s*<\/span>/);
      const item = { id: "p:/" + slugKind + "/" + slug + "/", name: name };
      if (cntM) item.count = cntM[1].replace(/\s+/g, "");
      if (img) item.pic = decode(img[1]);
      items.push(item);
      if (items.length >= 100) break;
    }
    return { items: items };
  }

  /**
   * 分面条目 → FilterOption 数组（{n,v}）。**第一项固定是空值「不限」**：
   * App 会把每组第一项当默认选中，带真实值会导致一进列表就带上 *_ids → 0 条。
   * v 沿用现有约定（facetOptions / numericIds）：
   *   tags → "tag:<数字 id>"（tags_json 的 id 现在是数字，2026-12-08 实测；老写法 "dir:<slug>" 仍兼容）
   *   cats → "cat:<数字 id>"   arts → "art:<数字 id>"
   *   发送时 numericIds() 会把 tag:/cat:/art: 前缀剥掉。
   */
  facetValues(kind, items) {
    const pre = kind === "cats" ? "cat:" : kind === "arts" ? "art:" : "tag:";
    const out = [{ n: "不限", v: "" }];
    const seen = {};
    for (const it of items || []) {
      if (!it) continue;
      const name = plain(it.name || it.title || "");
      if (!name) continue;
      const id = String(it.id == null ? "" : it.id);
      let v = "";
      if (/^[0-9]+$/.test(id) && id !== "0") v = pre + id;
      else if (kind === "tags" && (it.slug || it.dir)) v = "dir:" + String(it.slug || it.dir);
      if (!v || seen[v]) continue;
      seen[v] = 1;
      out.push({ n: name, v: v });
    }
    return out;
  }

  /**
   * 按关键词查分面选项（App 的分面搜索框调这个）。
   *   action("facetopt|tags|genshin")   action("facetopt|cats|genshin")   action("facetopt|arts|jack")
   *   action("facetopt|tags|")          → 空关键词 = 站点最热 30 条
   * 站点每页最多 30 条，页码从 1 开始（tags_json 的 &page=N 实测生效）。
   */
  async facetSearch(kind, kw, pg) {
    const k = FACETS[kind] ? kind : "tags";
    const page = Math.max(1, Number(pg) || 1);
    let r = null;
    try {
      r = await this.facet(k, String(kw || ""), page, true);
    } catch (e) {
      r = null;
    }
    const items = (r && r.items) || [];
    const total = Number(r && r.total) || 0;
    const value = this.facetValues(k, items);
    return {
      value: value,                      // FilterOption 数组，首项「不限」
      items: items,                      // 原样（id/name/count/slug），给需要跳转的 UI 用
      kind: k,
      q: String(kw || ""),
      page: page,
      total: total,                      // 站点 total_count = 本页条数，不是全站总数
      next: value.length > 1 && items.length >= 30 ? page + 1 : 0,   // 0 = 没有下一页
    };
  }

  async facet(kind, kw, pg, skipBrowse) {
    const def = FACETS[kind] || FACETS.tags;
    const q = String(kw || "").trim();
    const page = Number(pg) || 1;

    // 2026-12-05：站点侧边栏的 All Categories / All Artists = 分页列表页。
    // 空关键词时直接读这些页（带缩略图），关键词非空仍走自动补全 JSON。
    // 2026-12-08：分面搜索要的是能直接当筛选值的数字 id，browse 页给的是 "p:/categories/x/"，故传 skipBrowse 走 JSON。
    if (!q && !skipBrowse && (kind === "cats" || kind === "arts")) {
      return this.facetBrowse(kind, page);
    }
    // 角色：走 tag_wiki（浏览全部分页 / 模糊搜索）
    // 角色维度的「查看全部」= 浏览全部作品（与站点一致：角色 → 作品 → 角色）
    if (kind === "chars") {
      if (page === 1 || !this._workServedFacet) this._workServedFacet = {};
      const served = this._workServedFacet;

      const rows = [];
      // 2026-12-11：同样只取一次（≤3 页、并发），不再 5 轮串行
      let chars = [];
      try {
        chars = await this.charsUpto(600);
      } catch (e) {
        chars = [];
      }
      const works = this.worksOf(chars, 9999);
      for (const w of works) {
        if (served[w.id]) continue;
        if (q && String(w.name).toLowerCase().indexOf(q.toLowerCase()) < 0) continue;
        served[w.id] = 1;
        rows.push(w);
        if (rows.length >= 60) break;
      }
      return { items: rows };
    }
    // 2026-12-08：**空关键词时不要带 `q` 参数**。
    // 站点实测：`?q=&advanced_search=true` 返回 {"total_count":0,"items":""}；
    // 而完全不出现 q 才返回「全站最热 30 条」。以前拼了空 q，导致面板首屏只有「不限」一条。
    let u = BASE + def.endpoint + "?advanced_search=true";
    if (q) u += "&q=" + encodeURIComponent(q);
    if (kind === "tags") u += "&id=true";
    if (pg > 1) u += "&page=" + pg;

    let html = "";
    try {
      const r = await this.net.req(u, { headers: jsonHdrs(BASE + "/") });
      if (r && r.code === 200) html = r.content;
    } catch (e) {
      html = "";
    }
    if (!html) return { items: [] };

    let obj = null;
    try {
      obj = JSON.parse(html);
    } catch (e) {
      obj = null;
    }
    const raw = obj && Array.isArray(obj.items) ? obj.items : [];
    const items = [];
    for (let i = 0; i < raw.length; i++) {
      const it = raw[i] || {};
      const id = String(it.id == null ? "" : it.id);
      const dir = String(it.dir || "");
      const name = plain(it.title || it.name || dir || "") || id;

      // categories / models：id 就是数字，直接用
      // tags：tags_json 的 id 是**标签名**，站点 tag_ids 只认数字。
      //       但 /tags/<dir>/ 这条页面本身就能当标签筛选，所以 tags 项用 dir 走搜索路径。
      if (kind === "tags") {
        if (!dir && !id) continue;
        items.push({
          id: "dir:" + (dir || id),
          name: name,
          count: String(it.total == null ? "" : it.total),
          slug: dir || id,
        });
        continue;
      }

      if (!/^[0-9]+$/.test(id) || id === "0") continue;
      items.push({
        id: id,
        name: name,
        count: String(it.total == null ? "" : it.total),
        slug: dir,
      });
    }
    return { kind: kind, page: pg || 1, total: Number(obj && obj.total_count) || 0, items: items };
  }

  /** 从首页「侧边栏区域」解析某类条目（categories / models） */
  parseAside(html, kind, limit) {
    const text = String(html || "");
    const at = text.indexOf('class="aside');
    if (at < 0) return [];
    const seg = text.substring(at, at + 20000);

    const out = [];
    const seen = {};
    const re = new RegExp('href="https:\\/\\/rule34video\\.com\\/' + kind + '\\/([^"/]+)\\/"', "g");
    const marks = [];
    let m;
    while ((m = re.exec(seg)) !== null) {
      marks.push({ slug: m[1], idx: m.index, end: m.index + m[0].length });
    }
    for (let i = 0; i < marks.length; i++) {
      const cur = marks[i];
      if (seen[cur.slug]) continue;
      seen[cur.slug] = 1;
      const stop = i + 1 < marks.length ? marks[i + 1].idx : Math.min(seg.length, cur.end + 1500);
      const block = seg.substring(cur.end, Math.min(stop, cur.end + 1500));

      const nm = block.match(/<div class="name">\s*([\s\S]{0,120}?)\s*(?:<div|$)/);
      const alt = block.match(/alt="([^"]{1,60})"/);
      const name = clean(nm ? nm[1] : "") || (alt ? decode(alt[1]) : "") || slugName(cur.slug);

      // 2026-12-05：站点侧边栏条目带「缩略图 + 视频数」，一起取出来
      const img = block.match(/src="(https:\/\/rule34video\.com\/contents\/[^"]+)"/);
      const cntM = block.match(/class="count"[^>]*>[\s\S]{0,120}?<span>\s*([\d.,]+\s*[KkMm]?)\s*<\/span>/);
      const pic = img ? decode(img[1]) : "";
      const count = cntM ? cntM[1].replace(/\s+/g, "") : "";

      const item = { name: name, id: "p:/" + kind + "/" + cur.slug + "/" };
      if (count) item.count = count;
      if (pic) item.pic = pic;
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** 站点 /top-characters/ 的角色榜（服务端渲染，直接解析 /tags/ 链接） */
  topCharacters(html, limit) {
    const text = String(html || "");
    const at = text.search(/top[-_ ]?characters|characters/i);
    const seg = at > 0 ? text.substring(at, at + 40000) : text;

    const out = [];
    const seen = {};
    const re = /href="https:\/\/rule34video\.com\/tags\/([^"\/]+)\/"[^>]*>([\s\S]{0,2000}?)<\/a>/g;
    let m;
    while ((m = re.exec(seg)) !== null) {
      const slug = m[1];
      if (seen[slug]) continue;
      seen[slug] = 1;
      const inner = m[2];
      const alt = inner.match(/alt="([^"]{1,60})"/);
      // 名字：profile_name > alt > 链接文字
      const pn = inner.match(/class="profile_name">([^<]{1,60})</);
      const nm = pn ? clean(pn[1]) : clean(inner.replace(/<[^>]+>/g, " "));
      const name = decode(alt ? alt[1] : "") || nm || slugName(slug);
      if (!name) continue;
      const img = inner.match(/src="(https:\/\/rule34video\.com\/contents\/[^"]+)"/);
      const item = { name: name, id: "t:" + "https://rule34video.com/tags/" + slug + "/" };
      const cntM = inner.match(/class="count"[^>]*>[\s\S]{0,80}?<span>\s*([\d.,]+\s*[KkMm]?)\s*<\/span>/);
      if (cntM) item.count = cntM[1].replace(/\s+/g, "");
      if (img) item.pic = decode(img[1]);
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  }

  async searchContent(key, quick, pg) {
    const p = Number(pg) || 1;
    const url = buildListUrl("/search/" + encodeURIComponent(key) + "/", p, [], false);
    // 同参数 5 分钟内复用结果（搜索冷启 ~2.7s，回退/重进能立刻出）
    const ck = url;
    const hit = this.searchMemCache[ck];
    if (hit && Date.now() - hit.t < 5 * 60 * 1000) return hit.v;

    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs(url) });
      if (r && r.code === 200) html = r.content;
    } catch (e) {
      html = "";
    }
    if (!html) return this.page([], p, PAGE_SIZE, 0);

    const cards = parseCards(html);
    const total = totalFor(html, cards, p);
    const res = this.page(cards, p, PAGE_SIZE, total);
    this.searchMemCache[ck] = { t: Date.now(), v: res };
    // 站点搜索页标题：Search results for "xxx" (N)
    res.listTitle = "\u641c\u7d22 \"" + key + "\" (" + (total || cards.length) + ")";
    res.pluginVersion = PLUGIN_VERSION;
    return res;
  }
}
