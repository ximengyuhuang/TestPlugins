// Hanime1（hanime1.me）—— BiliTV / catvod QuickJS 插件
//
// 站类型：纯视频（H 動漫）
//   ⚠️ 站点对桌面 UA / curl 指纹做 Cloudflare 挑战（Cf-Mitigated: challenge），
//      但**安卓 Chrome UA 直接放行**（实测 200），所以 UA 必须是手机 Chrome。
//
//   列表  /search?query=&type=&genre=<类型>&sort=<排序>&date=<时间>&duration=<时长>&tags[]=<标签>&page=N
//   详情  /watch?v=<id>          og:title / og:image / og:video:duration
//   作者  <a id="video-artist-name" href="?query=xxx">
//   分类  <a href="?genre=xxx">（作者旁）
//   标签  <div class="video-tags-wrapper"> 里的 ?tags[]=xxx
//   播放  https://vdownload.hembed.com/<id>-1080p.mp4?secure=...（1080p/720p/480p）
//
// 筛选：类型(10) / 标签(7 组 240 个) / 排序(9) / 时间(7) / 时长(8)

import { Spider, openWeb } from "catvod";

const BASE = "https://hanime1.me";
// 手机 Chrome 指纹：过 Cloudflare 的关键
const UA = "Mozilla/5.0 (Linux; Android 14; ELI-AN00) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const PAGE_SIZE = 60;

// ---------------- 站点筛选值（与站点表单一致） ----------------
const GENRES = ["全部", "裏番", "泡麵番", "Motion Anime", "3DCG", "2.5D", "2D動畫", "AI生成", "MMD", "Cosplay", "新番預告"];

const SORTS = ["最新上市", "最新上傳", "本日排行", "本週排行", "本月排行", "觀看次數", "讚好比例", "時長最長", "他們在看"];

const DATES = ["全部", "過去 24 小時", "過去 2 天", "過去 1 週", "過去 1 個月", "過去 3 個月", "過去 1 年"];

const DURS = ["全部", "1 分鐘 +", "5 分鐘 +", "10 分鐘 +", "20 分鐘 +", "30 分鐘 +", "60 分鐘 +", "0 - 10 分鐘"];

// 标签分 7 组，与站点「影片屬性/人物關係/角色設定/外貌身材/情境場所/故事劇情/性交體位」一致
const TAG_GROUPS = [
  ["影片屬性", ["無碼", "AI解碼", "中文字幕", "中文配音", "同人作品", "斷面圖", "ASMR", "1080p", "60FPS"]],
  ["人物關係", ["近親", "姐", "妹", "母", "女兒", "師生", "情侶", "青梅竹馬", "同事"]],
  ["角色設定", ["JK", "處女", "御姐", "熟女", "人妻", "女教師", "男教師", "女醫生", "女病人", "護士",
    "OL", "女警", "大小姐", "偶像", "女僕", "巫女", "魔女", "修女", "風俗娘", "公主",
    "女忍者", "女戰士", "女騎士", "魔法少女", "異種族", "天使", "妖精", "魔物娘", "魅魔", "吸血鬼",
    "女鬼", "獸娘", "福瑞", "乳牛", "機械娘", "碧池", "痴女", "雌小鬼", "不良少女", "傲嬌",
    "病嬌", "無口", "無表情", "眼神死", "正太", "偽娘", "扶他"]],
  ["外貌身材", ["短髮", "馬尾", "雙馬尾", "丸子頭", "巨乳", "乳環", "舌環", "貧乳", "黑皮膚", "曬痕",
    "眼鏡娘", "獸耳", "尖耳朵", "異色瞳", "美人痣", "肌肉女", "白虎", "陰毛", "腋毛", "大屌",
    "黑屌", "著衣", "水手服", "體操服", "泳裝", "比基尼", "死庫水", "和服", "兔女郎", "圍裙",
    "啦啦隊", "絲襪", "吊襪帶", "熱褲", "迷你裙", "性感內衣", "緊身衣", "丁字褲", "高跟鞋", "睡衣",
    "婚紗", "旗袍", "古裝", "哥德", "口罩", "刺青", "淫紋", "身體寫字"]],
  ["情境場所", ["校園", "教室", "圖書館", "保健室", "體育倉庫", "游泳池", "愛情賓館", "醫院", "辦公室", "浴室",
    "窗邊", "公共廁所", "公眾場合", "戶外野戰", "電車", "車震", "遊艇", "露營帳篷", "電影院", "健身房",
    "沙灘", "溫泉", "夜店", "監獄", "教堂"]],
  ["故事劇情", ["純愛", "戀愛喜劇", "後宮", "十指緊扣", "開大車", "NTR", "精神控制", "藥物", "痴漢", "阿嘿顏",
    "哭泣", "精神崩潰", "獵奇", "BDSM", "綑綁", "眼罩", "項圈", "調教", "異物插入", "尋歡洞",
    "肉便器", "性奴隸", "胃凸", "強制", "輪姦", "凌辱", "性暴力", "逆強制", "女王樣", "榨精",
    "母女丼", "姐妹丼", "出軌", "醉酒", "攝影", "睡眠姦", "機械姦", "蟲姦", "性轉換", "百合",
    "耽美", "時間停止", "異世界", "怪獸", "哥布林", "世界末日"]],
  ["性交體位", ["手交", "指交", "玩乳頭", "乳交", "乳頭交", "肛交", "雙洞齊下", "腳交", "素股", "拳交",
    "3P", "群交", "口交", "跪舔", "深喉嚨", "口爆", "吞精", "舔蛋蛋", "舔穴", "69",
    "自慰", "腋交", "舔腋下", "髮交", "舔耳朵", "舔腳", "內射", "外射", "顏射", "潮吹",
    "懷孕", "噴奶", "放尿", "排便", "騎乘位", "背後位", "側面位", "顏面騎乘", "火車便當", "一字馬",
    "性玩具", "飛機杯", "跳蛋", "毒龍鑽", "觸手", "獸交", "頸手枷", "扯頭髮", "掐脖子", "打屁股",
    "肉棒打臉", "陰道外翻", "男乳首責", "接吻", "舌吻", "POV"]],
];

// 标签 key → 组名（用于把选中的标签按组分到不同 extend 项）
const TAG_BY_GROUP = {};
for (const [gname, tags] of TAG_GROUPS) TAG_BY_GROUP[gname] = tags;

// WebView 过完 Cloudflare 验证后存在 App 里的 cookie（App 侧 action("cookie|<host>") 提供）
let CF_COOKIE = "";

function hdrs(ref) {
  const h = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
    "Accept-Language": "zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7",
    "Sec-Ch-Ua": '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    "Sec-Ch-Ua-Mobile": "?1",
    "Sec-Ch-Ua-Platform": '"Android"',
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": ref ? "same-origin" : "none",
    "Sec-Fetch-User": "?1",
    "Upgrade-Insecure-Requests": "1",
    "Referer": ref || BASE + "/",
  };
  if (CF_COOKIE) {
    h["Cookie"] = CF_COOKIE;
    h["Sec-Fetch-Site"] = "same-origin";
  }
  return h;
}

/** 播放请求头：手机 UA + Referer（有 cf_clearance 时一并带上） */
function playerHeader() {
  const h = { "User-Agent": UA, "Referer": BASE + "/" };
  if (CF_COOKIE) h["Cookie"] = CF_COOKIE;
  return h;
}

/**
 * 2026-12-11：页面里能看到的真实末页（?page=N 链接 / pagination 区块里的数字）。
 * 拿不到返回 0，由调用方保守估页数。
 */
function realLastPage(html, curPage) {
  const text = String(html || "");
  let max = 0;
  const re = /[?&]page=(\d{1,4})\b/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const n = parseInt(m[1], 10);
    if (n > max && n < 5000) max = n;
  }
  if (max > 0 && max >= curPage) return max;
  return 0;
}

function decode(s) {  return String(s || "")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, d) => String.fromCharCode(parseInt(d, 16)))
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/\\u0026/g, "&");
}

function clean(s) {
  return decode(String(s || "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
}

/** 详情页右侧播放列表（站点自带的相关影片，12 个，可「更多相關影片」续加载） */
function parsePlaylist(html, selfId) {
  const out = [];
  const text = String(html || "");
  const i = text.indexOf('id="playlist-scroll"');
  if (i < 0) return out;
  const seg = text.substring(i, i + 60000);

  const re = /<div class="playlist-video-card[\s\S]*?data-href="([^"]*watch\?v=(\d+))"[\s\S]*?<\/div>\s*<\/div>/g;
  // 上面结构不稳，改用逐项扫描
  const reItem = /playlist-hover-wrap[^>]*data-href="([^"]*watch\?v=(\d+))"/g;
  let m;
  while ((m = reItem.exec(seg)) !== null) {
    const vid = m[2];
    if (vid === String(selfId)) continue;
    if (out.some((x) => x.vod_id === BASE + "/watch?v=" + vid)) continue;

    const tail = seg.substring(m.index, m.index + 3000);
    const img = tail.match(/class="main-thumb"[^>]*src="([^"]+)"/);
    const dur = tail.match(/class="duration"[^>]*>\s*([0-9:]{3,8})\s*</);
    const tt = tail.match(/<h4 class="video-title"[^>]*>([\s\S]{0,200}?)<\/h4>/);

    out.push({
      vod_id: BASE + "/watch?v=" + vid,
      vod_name: clean(tt ? tt[1] : "") || ("视频 " + vid),
      vod_pic: img ? decode(img[1]) : "",
      vod_remarks: dur ? clean(dur[1]) : "",
    });
  }
  return out;
}

/**
 * 2026-12-13：详情页板块切片 —— 从第一个命中的标记开始，到任一 stop 标记前（或 maxLen 处）。
 * 返回 { html, hit }；没命中返回空串。
 */
function sectionSlice(html, markers, stopMarkers, maxLen) {
  const text = String(html || "");
  let at = -1;
  let hit = "";
  for (const mk of markers || []) {
    const i = text.indexOf(mk);
    if (i >= 0 && (at < 0 || i < at)) { at = i; hit = mk; }
  }
  if (at < 0) return { html: "", hit: "" };
  let end = Math.min(text.length, at + (maxLen || 40000));
  for (const sm of stopMarkers || []) {
    const j = text.indexOf(sm, at + hit.length);
    if (j > at && j < end) end = j;
  }
  return { html: text.substring(at, end), hit: hit };
}

/**
 * 2026-12-13：把一段 HTML 里的 watch?v= 卡片逐条解析（相关影片 3 列网格 / 社群列表共用）。
 * 返回 [{vod_id, vod_name, vod_pic, vod_remarks, views, rate, added, uploader}]
 */
/**
 * 2026-12-13（最终版）：从一段卡片 HTML 里解析出条目（相关视频网格 / 社群列表共用）。
 * 传入单个卡片块的 HTML 片段即可。
 */
function parseCardChunk(b, selfId, seen) {
  const text = String(b || "");
  const vm = text.match(/watch\?v=(\d+)/);
  if (!vm) return null;
  const vid = vm[1];
  if (selfId && vid === String(selfId)) return null;
  const url = "https://hanime1.me/watch?v=" + vid;
  if (seen && seen[url]) return null;
  if (seen) seen[url] = 1;

  const img = text.match(/<img[^>]*(?:data-src|src)="([^"]+)"[^>]*>/i);
  const titleM = text.match(/title="([^"]{2,140})"/) || text.match(/alt="([^"]{2,140})"/) ||
    text.match(/class="[^"]*(?:video-title|title)[^"]*"[^>]*>([^<]{1,140})</);
  const dur = text.match(/(\d{1,2}:\d{2}(?::\d{2})?)/);
  const rateM = text.match(/(\d{1,3})\s*%/);
  const vw = cardViews(text);
  const addedM = text.match(/(\d+\s*(?:秒|分鐘|分钟|小時|小时|天|週|周|個月|个月|年)前)/);
  const upM = text.match(/([\w\u4e00-\u9fa5.\-]{2,24})\s*(?:·|•)\s*\d+\s*(?:秒|分鐘|分钟|小時|小时|天|週|周|個月|个月|年)前/) ||
    text.match(/class="[^"]*(?:uploader|artist|author)[^"]*"[^>]*>([^<]{2,24})</);

  return {
    vod_id: url,
    vod_name: clean(titleM ? titleM[1] : "") || url,
    vod_pic: img ? decode(img[1]) : "",
    vod_remarks: dur ? dur[1] : "",
    views: vw.views,
    rate: rateM ? Math.min(100, parseInt(rateM[1], 10) || 0) : 0,
    added: addedM ? addedM[1].replace(/\s+/g, "") : "",
    uploader: upM ? clean(upM[1]) : "",
  };
}

/** 广告/赞助块的判定 */
function isAdBlock(s) {
  return /贊助我們|贊助我们|sponsor|ad-container|adsbyjuicy/i.test(String(s || ""));
}

/**
 * A. 相关视频：id="related-tabcontent" 里的 class="desktop-grid-item" 网格（跳过广告块）
 */
function parseRelatedGrid(html, selfId) {
  const text = String(html || "");
  const at = text.indexOf('id="related-tabcontent"');
  if (at < 0) return [];
  let end = Math.min(text.length, at + 200 * 1024);
  const reNext = /id="[^"]*tabcontent[^"]*"/g;
  reNext.lastIndex = at + 24;
  const nx = reNext.exec(text);
  if (nx && nx.index > at) end = nx.index;
  const seg = text.substring(at, end);

  const out = [];
  const seen = {};
  const parts = seg.split(/class="desktop-grid-item"/);
  for (let i = 1; i < parts.length; i++) {
    const b = parts[i].substring(0, 4000);
    if (isAdBlock(b)) continue;
    const c = parseCardChunk(b, selfId, seen);
    if (c) out.push(c);
    if (out.length >= 40) break;
  }
  return out;
}

/**
 * B. 社群：class 含 related-watch-wrap 的 <a> 列表（排除 id="playlist-footer"）；
 *    若页面有 allIds 数组，按它的顺序排（不在数组里的排最后）。
 */
function parseSocialList(html) {
  const text = String(html || "");
  const out = [];
  const seen = {};
  const re = /<a[^>]*class="[^"]*related-watch-wrap[^"]*"[\s\S]*?<\/a>/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const b = m[0];
    if (/id="playlist-footer"/.test(b)) continue;          // 「更多 … 的影片」入口，排除
    const c = parseCardChunk(b, "", seen);
    if (c) out.push(c);
    if (out.length >= 40) break;
  }

  // allIds 排序
  const am = text.match(/allIds\s*=\s*\[([\d,\s]+)\]/);
  if (am && out.length > 1) {
    const order = {};
    am[1].split(",").forEach((v, i) => {
      const k = v.trim();
      if (k) order["https://hanime1.me/watch?v=" + k] = i;
    });
    out.sort((a, b2) => {
      const ia = order[a.vod_id];
      const ib = order[b2.vod_id];
      if (ia === undefined && ib === undefined) return 0;
      if (ia === undefined) return 1;
      if (ib === undefined) return -1;
      return ia - ib;
    });
  }
  return out;
}

/**
 * 2026-12-11：作者头像，多路兜底。返回 { pic, via }（via 用于日志对照）。
 * 顺序：作者锚点内 img → alt=作者名的 img → img.avatar / src 含 /image/avatar|/images/users → 作者容器内 img
 */
function pickArtist(html, name) {
  const text = String(html || "");
  const nm = String(name || "").trim();
  // 2026-12-11：只留 path（去掉 ?query 之类签名参数，避免过期）
  const cleanUrl = (u) => {
    const s = decode(String(u || "")).trim();
    if (!s) return "";
    const i = s.search(/[?#]/);
    return i >= 0 ? s.substring(0, i) : s;
  };
  const isAvatarPath = (u) => /\/image\/avatar\/|\/images\/users\/|avatar/i.test(String(u || ""));
  // 明显不是头像的图（封面 / 缩略 / 截图 / gif / data:）
  const notAvatar = (u) => /cover|thumbnail|poster|videos_screenshots|\.gif($|\?)|^data:/i.test(String(u || ""));
  const ok = (u) => !!u && isAvatarPath(u) && !notAvatar(u);

  // a) 全页找 src 像头像的（authors 头像目录优先）
  const all = [];
  const reImg = /<img[^>]*>/gi;
  let mi;
  while ((mi = reImg.exec(text)) !== null) {
    const tag = mi[0];
    const s = tag.match(/src="([^"]+)"/);
    if (!s) continue;
    if (!ok(s[1])) continue;
    all.push({ pic: cleanUrl(s[1]), via: /class="[^"]*avatar/i.test(tag) ? "img-avatar" : "avatar-path" });
    if (all.length >= 3) break;
  }
  if (all.length) return all[0];

  // b) alt 精确等于作者名（且不是封面之类）
  if (nm) {
    const esc = nm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp("<img[^>]*alt=\"" + esc + "\"[^>]*>", "i");
    const m = text.match(re);
    if (m) {
      const s = m[0].match(/src="([^"]+)"/);
      if (s && !notAvatar(s[1])) return { pic: cleanUrl(s[1]), via: "alt-match" };
    }
    const re2 = new RegExp("alt=\"" + esc + "\"[^>]*src=\"([^\"]+)\"", "i");
    const m2 = text.match(re2);
    if (m2 && !notAvatar(m2[1])) return { pic: cleanUrl(m2[1]), via: "alt-match" };
  }

  // c) 作者容器内的 <img>（排除封面/缩略/截图/gif/data:）
  const cBlock = text.match(/<div[^>]*class="[^"]*(?:user-info|video-artist|artist|uploader)[^"]*"[\s\S]{0,1200}?(?=<div[^>]*class="[^"]*(?:video-desc|video-tags|tab-content)|<\/body)/i);
  if (cBlock) {
    const re = /<img[^>]*src="([^"]+)"/gi;
    let m;
    while ((m = re.exec(cBlock[0])) !== null) {
      if (notAvatar(m[1])) continue;
      if (ok(m[1])) return { pic: cleanUrl(m[1]), via: "artist-container" };
      return { pic: cleanUrl(m[1]), via: "artist-container-other" };
    }
  }

  return { pic: "", via: "none" };
}

/** 中文/西文数量：3.9万 → 39000、1.2K → 1200 */
function numOf(raw) {
  const s = String(raw || "").replace(/[,\s]/g, "");
  const m = s.match(/([\d.]+)\s*(万|萬|千|K|M|B)?/i);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  if (!isFinite(n)) return 0;
  const u = (m[2] || "").toLowerCase();
  const mult = u === "万" || u === "萬" ? 1e4 : u === "千" ? 1e3 : u === "k" ? 1e3 : u === "m" ? 1e6 : u === "b" ? 1e9 : 1;
  return Math.round(n * mult) || 0;
}

/** 2026-12-11：观看次数 / 好评率（「观看次数：3.9万次」「👍 100% (299)」）；取不到给 0 */
function parseDetailStats(html) {
  const text = String(html || "");
  let views = 0;
  let viewsText = "";
  const vm = text.match(/(?:观看次数|觀看次數|播放次数|Views)\s*[:：]?\s*([\d.,]+\s*[万萬千KkMm]?)/);
  if (vm) {
    views = numOf(vm[1]);
    // 角标用站点原样缩写：3.9万次 → 3.9万；不足 1 万给原数字
    const tok = String(vm[1]).replace(/[,\s]/g, "");
    const unit = (tok.match(/[万萬千KkMm]$/) || [""])[0];
    if (unit) viewsText = tok;
    else viewsText = views < 10000 ? String(views) : (views / 10000).toFixed(1).replace(/\.0$/, "") + "万";
  }
  let rate = 0;
  const rm = text.match(/(?:👍|好评率|好評率|likes?\s*ratio)[\s\S]{0,40}?(\d{1,3})\s*%/i) ||
    text.match(/(\d{1,3})\s*%\s*\(\s*\d+\s*\)/);
  if (rm) {
    const n = parseInt(rm[1], 10);
    if (n >= 0 && n <= 100) rate = n;
  }
  return { views: views, viewsText: viewsText, rate: rate };
}

function pageUrlOf(raw) {
  let u = String(raw || "").trim();
  u = u.replace(/^(v|mix)\|/, "");
  if (/^(t|a|c|q|g):/.test(u)) u = u.substring(2);
  const bar = u.lastIndexOf("|");
  if (bar > 0 && /^\d+$/.test(u.slice(bar + 1))) u = u.slice(0, bar);
  if (u.indexOf("http") === 0) return u;
  return BASE + (u.charAt(0) === "/" ? u : "/" + u);
}

/**
 * 2026-12-11：卡片播放量（多种形态兜底，命中即用；不含时长）
 *   1) 觀看次數：3.9萬次 / Views 12.3K   2) title="…Views: 12,345"
 *   3) data-views / data-view-count      4) class="…views…" 元素内文本
 *   5) 卡片内 <span class="…count…">3.9萬</span>
 * 返回 {views:int, via:string, hit:string(原始片段)}
 */
function cardViews(b) {
  const seg = String(b || "");
  const isDur = (s) => /^\s*\d{1,2}:\d{2}(:\d{2})?\s*$/.test(String(s || ""));
  const grab = (re, via) => {
    const m = seg.match(re);
    if (!m) return null;
    const n = numOf(m[1]);
    if (!n || isDur(m[1])) return null;
    const at = m.index || 0;
    return { views: n, via: via, hit: seg.substring(Math.max(0, at - 60), at + 120).replace(/\s+/g, " ") };
  };
  const tries = [
    [/(?:觀看次數|观看次数|播放次數|播放次数|播放数|Views?)\s*[:：]?\s*([\d.,]+\s*[万萬千KkMmBb]?)/i, "label"],
    [/title="[^"]*(?:Views?|觀看)[^"]*?[:：]?\s*([\d.,]+\s*[万萬千KkMmBb]?)[^"]*"/i, "title"],
    [/data-(?:views|view-count|view_count)="([\d.,]+\s*[万萬千KkMmBb]?)"/i, "data-attr"],
    [/class="[^"]*(?:views|view-count|view_count)[^"]*"[^>]*>\s*(?:<[^>]+>\s*)*([\d.,]+\s*[万萬千KkMmBb]?)/i, "class-views"],
    [/class="[^"]*count[^"]*"[^>]*>\s*(?:<[^>]+>\s*)*([\d.,]+\s*[万萬千KkMmBb]?)/i, "class-count"],
    // 2026-12-13：封面底部只有「6347次」这种裸「次」
    [/([\d.,]+\s*[万萬千KkMm]?)\s*次(?!前)/, "times"],
  ];
  for (const [re, via] of tries) {
    const r = grab(re, via);
    if (r) return r;
  }
  return { views: 0, via: "none", hit: "" };
}

// 站点两套卡片结构：首页 video-item-container / 分类页 home-rows-videos-div
// 统一按 watch?v= 链接切块
function parseCards(html) {
  const text = String(html || "");
  const marks = [];
  const re = /href="https:\/\/hanime1\.me\/watch\?v=\d+"/g;
  let m;
  while ((m = re.exec(text)) !== null) marks.push(m.index);

  const out = [];
  const seen = {};
  for (let i = 0; i < marks.length; i++) {
    const from = marks[i];
    const to = i + 1 < marks.length ? marks[i + 1] : Math.min(text.length, from + 4000);
    const b = text.substring(from, to);

    const link = b.match(/href="(https:\/\/hanime1\.me\/watch\?v=\d+)"/);
    if (!link) continue;
    const url = link[1];
    if (seen[url]) continue;
    seen[url] = 1;

    const img = b.match(/<img[^>]*src="([^"]*\/image\/cover\/[^"]*)"/) ||
      b.match(/<img[^>]*src="([^"]*hembed[^"]*(?:thumbnail|cover)[^"]*)"/) ||
      b.match(/<img[^>]*class="[^"]*main-thumb[^"]*"[^>]*src="([^"]+)"/);

    const titleM = b.match(/<div class="home-rows-videos-title">\s*([\s\S]{0,400}?)<\/div>/) ||
      b.match(/<div class="title">\s*([\s\S]{0,400}?)<\/div>/);
    const dur = b.match(/<div class="duration">\s*([\d:]{2,10})\s*<\/div>/);
    const vw = cardViews(b);
    // 2026-12-13：卡片上还有 好评率 / 播放量 / 上传时间（封面底部 + 上传者行）
    const rateM = b.match(/(\d{1,3})\s*%/);                 // 👍 97%
    const addedM = b.match(/(\d+\s*(?:秒|分鐘|分钟|小時|小时|天|週|周|個月|个月|年)前)/);
    if (out.length === 0) {
      try { console.log("[hanime1] card#0 raw=" + b.replace(/\s+/g, " ").slice(0, 300)); } catch (e) {}
    }

    out.push({
      vod_id: url,
      vod_name: clean(titleM ? titleM[1] : "") || url,
      vod_pic: img ? decode(img[1]) : "",
      // 角标只放时长（站点卡片没有画质角标）
      vod_remarks: dur ? dur[1] : "",
      views: vw.views,
      // 好评率：百分号前整数（0~100）；取不到 0
      rate: rateM ? Math.min(100, parseInt(rateM[1], 10)) || 0 : 0,
      // 上传时间：保留原文（如 "35分鐘前"）
      added: addedM ? addedM[1].replace(/\s+/g, "") : "",
      _via: vw.via,
      _hit: vw.hit,
    });
  }

  // 汇总打点：命中数 + 样本（第一张命中 / 第一张未命中）
  try {
    const hit = out.filter((x) => x.views > 0);
    const miss = out.filter((x) => !x.views);
    const s1 = hit[0] ? hit[0]._hit : "-";
    const s2 = miss[0] ? miss[0]._hit || miss[0].vod_name.slice(0, 120) : "-";
    console.log("[hanime1] cards=" + out.length + " viewsHit=" + hit.length +
      " sample=" + String(s1).slice(0, 180) + (miss.length ? " | miss=" + String(s2).slice(0, 180) : ""));
  } catch (e) { /* 打点失败不影响解析 */ }
  for (const x of out) { delete x._via; delete x._hit; }
  return out;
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

export default class Hanime1 extends Spider {
  init() {}

  /** App 会把 WebView 存的 cookie 放进 extend["cookie"]，这里取一次（并记住 extend 供详情/播放复用） */
  ensureCookie(extend) {
    if (extend && typeof extend === "object") this._extend = extend;
    const ck = extend && extend.cookie ? String(extend.cookie) : "";
    if (ck) CF_COOKIE = ck;
    console.log("[hanime1] cookie len=" + CF_COOKIE.length + " hasCF=" + CF_COOKIE.includes("cf_clearance"));
  }

  async homeContent() {
    // 入口：视频列表（分类/筛选都在筛选面板里）；网页用「长按顶部站点名」进，不占 tab
    const classes = [
      { type_id: "all", type_name: "视频" },
      { type_id: "web", type_name: "网页" },
    ];

    // 筛选：类型 / 标签(7组) / 排序 / 时间 / 时长
    const filters = {
      all: [
        { key: "order", name: "排序", value: SORTS.map((s) => ({ n: s, v: s })) },
        { key: "genre", name: "类型", value: GENRES.map((s) => ({ n: s, v: s })) },
        { key: "date", name: "时间", value: DATES.map((s) => ({ n: s, v: s })) },
        { key: "dur", name: "时长", value: DURS.map((s) => ({ n: s, v: s })) },
        // 7 组标签：选项全部本地下发 → local:true，App 用普通多选面板渲染（不带搜索框）
        ...TAG_GROUPS.map(([gname, tags]) => ({
          key: "tag_" + gname,
          name: gname,
          multi: true,
          local: true,
          value: tags.map((t) => ({ n: t, v: t })),
        })),
      ],
    };

    return { class: classes, filters: filters };
  }

  /** 按 extend 拼查询串 */
  buildQuery(extend) {
    const ex = extend || {};
    const parts = [];
    parts.push("query=");
    parts.push("type=");
    parts.push("genre=" + encodeURIComponent(ex.genre || "全部"));
    parts.push("sort=" + encodeURIComponent(ex.order || ex.sort || ""));
    parts.push("date=" + encodeURIComponent(ex.date || ""));
    parts.push("dur=" + encodeURIComponent(ex.dur || ""));

    // 站点参数名是 duration，不是 dur
    const idx = parts.length - 1;
    parts[idx] = "duration=" + encodeURIComponent(ex.dur || "");

    // 标签：7 组任选（可多选）
    for (const [gname] of TAG_GROUPS) {
      const v = ex["tag_" + gname];
      if (!v) continue;
      String(v).split(",").forEach((t) => {
        const name = t.trim();
        if (name) parts.push("tags%5B%5D=" + encodeURIComponent(name));
      });
    }
    return parts.join("&");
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

    this.ensureCookie(extend);
    const url = BASE + "/search?" + this.buildQuery(extend) + "&page=" + p;

    let html = "";
    let code = 0;
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      code = r ? r.code : 0;
      if (r && r.code === 200) html = r.content;
    } catch (e) {
      html = "";
    }    console.log("[hanime1] req code=" + code + " len=" + (html ? html.length : 0) + " cookieLen=" + CF_COOKIE.length);
    if (!html) {
      console.log("[hanime1] empty html, cookie len=" + CF_COOKIE.length);
      return this.page([{ vod_id: "__cf", vod_name: CF_COOKIE
        ? "Cloudflare 仍拦截（cookie 可能过期）\n长按顶部站点名 → 网页里重新过验证 → 返回刷新"
        : "Hanime1 被 Cloudflare 拦截\n长按顶部站点名 → 网页里过验证 → 返回列表刷新",
        vod_pic: "", vod_remarks: "提示" }], 1, PAGE_SIZE, 1);
    }

    const cards = parseCards(html);
    return this.pageOf(cards, p, html);
  }

  /**
   * 2026-12-13：详情页板块探测（只打日志，不改解析）。
   * 输出三条：板块标题统计 / 评论区线索 / aside 里出现过的 class。
   */
  logDetailSections(html) {
    const text = String(html || "");
    const counts = {};
    const order = [];
    const seenAt = {};
    const add = (raw, at) => {
      const nm = clean(String(raw || "")).slice(0, 30);
      if (!nm) return;
      const key = nm + "@" + at;          // 同一处文本被多个采集器命中时只算一次
      if (seenAt[key]) return;
      seenAt[key] = 1;
      if (!counts[nm]) { counts[nm] = 0; order.push(nm); }
      counts[nm]++;
    };
    // 1) h1~h4 文本
    const reH = /<h[1-4][^>]*>([\s\S]{0,120}?)<\/h[1-4]>/gi;
    let m;
    while ((m = reH.exec(text)) !== null) add(m[1], m.index);
    // 2)/3) 其余容器：在「已挖掉标题」的副本上跑，避免同一个标题被多条正则重复计数
    const rest = text.replace(reH, " ");
    const reC = /class="[^"]*(?:title|heading|section|header)[^"]*"[^>]*>([^<]{1,60})</gi;
    while ((m = reC.exec(rest)) !== null) add(m[1], m.index);
    const rest2 = rest.replace(reC, " ");
    const reR = /<div class="home-rows-title"[^>]*>([^<]{1,60})</gi;
    while ((m = reR.exec(rest2)) !== null) add(m[1], m.index);

    const parts = order.slice(0, 14).map((k) => k + "(" + counts[k] + ")");
    console.log("[hanime1] detail sections: " + parts.join(" | ").slice(0, 600));

    // 4) 评论区线索
    const ci = text.search(/(id="comments"|留言|評論|评论|comment)/i);
    if (ci >= 0) console.log("[hanime1] comments hint=" + text.slice(ci, ci + 120).replace(/\s+/g, " ").slice(0, 180));

    // 5) aside / 右侧栏里出现的 class
    const aside = text.match(/<aside[\s\S]{0,20000}?<\/aside>/i) || text.match(/<div[^>]*class="[^"]*(?:sidebar|aside|right)[^"]*"[\s\S]{0,20000}?<\/div>/i);
    if (aside) {
      const cls = [];
      const reCl = /class="([^"]{1,120})"/g;
      let c;
      while ((c = reCl.exec(aside[0])) !== null && cls.length < 12) {
        const v = c[1].trim();
        if (v && cls.indexOf(v) < 0) cls.push(v);
      }
      console.log("[hanime1] aside classes: " + cls.join(" | ").slice(0, 600));
    } else {
      console.log("[hanime1] aside classes: (none)");
    }
  }

  /**
   * 2026-12-13：社群块结构探测（只打日志，不改解析）。
   * 3 条：allIds 上下文 / playlist 选择器 / 第一个社群条目上下文。
   */
  logSocialProbe(html) {
    const text = String(html || "");
    const cut = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, 900);

    // 1) allIds ±1500
    const ai = text.indexOf("allIds");
    console.log("[hanime1] allIds ctx=" + (ai >= 0 ? cut(text.slice(Math.max(0, ai - 1500), ai + 1500)) : "(none)"));

    // 2) 所有 playlist 相关选择器
    const marks = [];
    const re = /(id|class)="[^"]*playlist[^"]*"/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const v = m[0];
      if (marks.indexOf(v) < 0) marks.push(v);
      if (marks.length >= 20) break;
    }
    console.log("[hanime1] playlist marks=" + marks.join(","));

    // 3) 第一个社群条目上下文：按 allIds[0] 定位，否则「個影片」前 1500 字
    let id0 = "";
    const am = text.match(/allIds\s*=\s*\[([\d,\s]+)\]/);
    if (am) {
      const first = am[1].split(",")[0].trim();
      if (/^\d+$/.test(first)) id0 = first;
    }
    let ctx = "";
    if (id0) {
      const at = text.indexOf("watch?v=" + id0);
      if (at >= 0) ctx = text.slice(Math.max(0, at - 900), at + 900);
    }
    if (!ctx) {
      const si = text.indexOf("個影片");
      if (si >= 0) ctx = text.slice(Math.max(0, si - 1500), si);
    }
    console.log("[hanime1] social item ctx=" + (ctx ? cut(ctx) : "(none)"));
  }

  async detailContent(ids) {
    this.ensureCookie(this._extend);
    const url = pageUrlOf(ids[0]);
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) {
      html = "";
    }

    // 2026-12-13：详情页板块探测（只打日志，不改解析；每次开详情一条）
    if (html) {
      try {
        this.logDetailSections(html);
      } catch (e) { /* 探测失败不影响解析 */ }
      try {
        this.logSocialProbe(html);
      } catch (e) { /* 探测失败不影响解析 */ }
    }

    let title = "";
    let pic = "";
    let duration = "";

    if (html) {
      const t = html.match(/property="og:title"[^>]*content="([^"]*)"/);
      if (t) title = clean(t[1]).replace(/\s*-\s*Hanime1\.me.*$/i, "").trim();
      if (!title) {
        const t2 = html.match(/<title>([^<]*)<\/title>/);
        if (t2) title = clean(t2[1]).split(" - H動漫")[0].trim();
      }
      const img = html.match(/property="og:image"[^>]*content="([^"]*)"/);
      if (img) pic = decode(img[1]);
      const d = html.match(/property="og:video:duration"[^>]*content="(\d+)"/);
      if (d) {
        const sec = Number(d[1]);
        duration = Math.floor(sec / 60) + ":" + ("0" + (sec % 60)).slice(-2);
      }
    }

    const lines = [];
    if (duration) lines.push("时长：" + duration);

    // 2026-12-13（最终版）：相关视频 = id="related-tabcontent" 里的 desktop-grid-item 网格；
    //                     社群 = class="related-watch-wrap" 的 <a> 列表。两者失败都给空数组。
    const selfId = (url.match(/[?&]v=(\d+)/) || [])[1] || "";
    let relGrid = [];
    let socialList = [];
    try {
      relGrid = parseRelatedGrid(html, selfId);
    } catch (e) { relGrid = []; }
    try {
      socialList = parseSocialList(html);
    } catch (e) { socialList = []; }

    let rel = relGrid.length
      ? relGrid.map((c) => ({ vod_id: c.vod_id, vod_name: c.vod_name, vod_pic: c.vod_pic, vod_remarks: c.vod_remarks, views: c.views, rate: c.rate, added: c.added }))
      : parsePlaylist(html, selfId);
    console.log("[hanime1] related n=" + relGrid.length + " first=" + String((relGrid[0] || {}).vod_name || "-").slice(0, 20));

    // 作者（站点：标题上方的粉色链接 #video-artist-name）→ 作为「艺术家」chips，不再混进 meta
    let artistName = "";
    let artistId = "";
    // 2026-12-11：作者块里可能含 <img>，先整块取出再解析（旧正则遇 img 会漏）
    const amBlock = html.match(/<a[^>]*id="video-artist-name"[^>]*>([\s\S]{0,300}?)<\/a>/);
    if (amBlock) {
      const inner = amBlock[1] || "";
      artistName = clean(inner.replace(/<[^>]+>/g, " "));
      const hrefM = amBlock[0].match(/href="([^"]+)"/);
      if (hrefM) {
        const qm = hrefM[1].match(/query=([^&"]+)/);
        if (qm) {
          let kw = decode(qm[1]).replace(/\+/g, " ");
          try { kw = decodeURIComponent(kw); } catch (e) { }
          const ai = kw.indexOf("&");
          if (ai > 0) kw = kw.substring(0, ai);
          artistId = "q:" + kw.trim();
        }
      }
    }
    // 2026-12-11：头像 / 观看数 / 好评率（多路兜底 + via 打点）
    const artist = pickArtist(html, artistName);
    const artistPic = artist.pic;
    const stat = parseDetailStats(html);
    console.log("[hanime1] artist=" + artistName + " pic=" + (artistPic || "-") + " via=" + artist.via +
      " views=" + stat.views + " rate=" + stat.rate);
    // 2026-12-11：清晰度（详情页里同样有 vdownload 档位 / meta 行的 1080P）
    const qsDetail = [];
    let qm2;
    const qre = /vdownload\.hembed\.com\/\d+-(1080|720|480)p?\.mp4/gi;
    while ((qm2 = qre.exec(html)) !== null) qsDetail.push(parseInt(qm2[1], 10));
    if (!qsDetail.length) {
      const mre = /\b(1080|720|480)\s*[Pp]\b/g;
      while ((qm2 = mre.exec(html)) !== null) qsDetail.push(parseInt(qm2[1], 10));
    }
    const maxQ = qsDetail.length ? Math.max.apply(null, qsDetail) : 0;

    // 分类（作者旁的 genre 链接）
    const genres = [];
    const gm = html.match(/id="video-artist-name"[\s\S]{0,600}?search\?genre=([^"]+)"[^>]*>\s*([^<]{1,30})/);
    if (gm) {
      let g = decode(gm[1]);
      try { g = decodeURIComponent(g); } catch (e) { }
      genres.push('[a=cr:{"id":"g:' + g.trim() + '"}/]' + clean(gm[2]) + "[/a]");
    }

    // 标签（video-tags-wrapper 区块）
    const tags = [];
    const seenT = {};
    const tw = html.match(/class="video-details-wrapper video-tags-wrapper"[\s\S]{0,8000}/);
    if (tw) {
      const re = /href="[^"]*[?&]tags(?:%5B%5D|\[\])=([^"]+)"[^>]*>([\s\S]{0,80}?)<\/a>/g;
      let m;
      while ((m = re.exec(tw[0])) !== null) {
        let kw = decode(m[1]).replace(/\+/g, " ");
        try { kw = decodeURIComponent(kw); } catch (e) { }
        const ai = kw.indexOf("&");
        if (ai > 0) kw = kw.substring(0, ai);
        kw = kw.trim();
        if (!kw || seenT[kw]) continue;
        seenT[kw] = 1;
        const name = clean(m[2]).replace(/\(\d+\)$/, "").trim() || kw;
        tags.push('[a=cr:{"id":"q:' + kw + '"}/]' + name + "[/a]");
        if (tags.length >= 12) break;
      }
    }

    // chips 行：#艺术家 → #分类 → #标签（与 rule34video 同序；上传者/角色站点没有就跳过）
    const chip = (id, name, pic) => '[a=cr:{"id":"' + id + '"' + (pic ? ',"pic":"' + String(pic).replace(/["\\]/g, "") + '"' : "") + "}/]" + name + "[/a]";
    if (artistName) {
      lines.push("#艺术家|" + (artistId ? chip(artistId, artistName, artistPic) : artistName));
    }
    if (genres.length) lines.push("#分类|" + genres.join(" "));
    if (tags.length) lines.push("#标签|" + tags.join(" "));

    // 2026-12-13：社群分组（title 固定「社群」，sub = 上传者 · N 個影片；N 用实际条数）
    let groups = [];
    if (socialList.length) {
      const upName = artistName || socialList[0].uploader || "";
      const sub = (upName ? upName + " · " : "") + socialList.length + " 個影片";
      groups = [{
        key: "social",
        title: "社群",
        sub: sub,
        list: socialList.slice(0, 30).map((c) => ({
          vod_id: c.vod_id,
          vod_name: c.vod_name,
          vod_pic: c.vod_pic,
          vod_remarks: c.vod_remarks,
          views: c.views,
          rate: c.rate,
          added: c.added,
        })),
      }];
      console.log("[hanime1] social  n=" + socialList.length + " sub=" + sub);
    } else {
      console.log("[hanime1] social  n=0 sub=");
    }

    const detailOut = {
      list: [{
        vod_id: url,
        vod_name: title || url,
        vod_pic: pic,
        vod_content: lines.join("\n"),
        // 2026-12-11：meta 行 = 时长 · 观看数 · 好评率（各有才拼；App 详情页只读 vod_remarks）
        vod_remarks: [duration || "", stat.viewsText || "", stat.rate > 0 ? stat.rate + "%" : ""].filter(Boolean).join(" · "),
        // 2026-12-11：观看数 / 好评率（字段保留，App 以后支持可直接读）
        vod_views: stat.views,
        vod_rate: stat.rate,
        gallery: false,
        vod_play_from: "Hanime1",
        vod_play_url: "正片$" + url,
      }, ...rel],
    };
    if (groups.length) detailOut.groups = groups;
    return detailOut;
  }

  async playerContent(flag, id) {
    this.ensureCookie(this._extend);
    const url = pageUrlOf(id);
    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) {
      html = "";
    }
    if (!html) throw new Error("详情页打不开");

    // 2026-12-11：按档位收集（站点给 1080p/720p/480p 三种，个别视频只有 1 档）
    const byQ = {};
    const re = /(https:\/\/vdownload\.hembed\.com\/\d+-(1080p|720p|480p)\.mp4[^"'\s]*)/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const q = parseInt(m[2], 10) || 0;
      if (!q) continue;
      if (!byQ[q]) byQ[q] = m[1];
    }
    const qs = Object.keys(byQ).map(Number).sort((a, b) => b - a);
    if (!qs.length) throw new Error("没找到播放地址");

    const current = qs[0];                        // 最高档优先
    const target = byQ[current];
    console.log("[hanime1] quality picked=" + current + " avail=[" + qs.join(",") + "]");

    return {
      parse: 0,
      url: target,
      header: playerHeader(),
      // App 按实测带宽自动选档 / 不够自动降档
      quality: {
        current: current,
        list: qs.map((q) => ({ q: q, url: byQ[q] })),
      },
    };
  }

  /**
   * 2026-12-11：分页不再一律按 PAGE_SIZE 虚估。
   * 优先用页面里真实末页（realLastPage）；拿不到就保守认为「还有下一页」= pagecount p+1，
   * App 顶多多请求一页空列表，而不是虚高几十页。
   */
  pageOf(cards, p, html) {
    const n = (cards || []).length;
    const limit = n > 0 ? n : PAGE_SIZE;              // 站点每页实际条数
    const last = realLastPage(html, p);
    const total = last > 0 ? last * limit : (p + (n > 0 ? 1 : 0)) * limit;
    console.log("[hanime1] page=" + p + " cards=" + n + " lastPage=" + last);
    return this.page(cards || [], p, limit, total);
  }

  async searchContent(key, quick, pg) {
    const p = Number(pg) || 1;
    this.ensureCookie();
    const url = BASE + "/search?query=" + encodeURIComponent(key) + "&page=" + p;

    let html = "";
    try {
      const r = await this.net.req(url, { headers: hdrs() });
      if (r && r.code === 200) html = r.content;
    } catch (e) {
      html = "";
    }
    if (!html) return this.page([], p, PAGE_SIZE, 0);

    const cards = parseCards(html);
    return this.pageOf(cards, p, html);
  }
}
