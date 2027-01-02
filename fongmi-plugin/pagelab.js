// PageLab — BiliTV 固定页面样张站
//
// 目的：不拉真实站点、不登录、不要 cookie。所有页面数据都是固定 fixture，
// 用来核对 App 的已启用页面长什么样、哪些字段由插件提供。
//
// 首页 tabs：目录 / 视频 / 多集 / 音频 / 图集 / 画师
//   - 目录：文件夹行 → 视频/多集/音频/图集/画师总览/单作者作品
//   - 视频：普通单集详情
//   - 多集：3 集详情，播完自动接下一集
//   - 音频：MP3（无 Xing 头 CBR），详情显示封面、可 seek
//   - 图集：GalleryActivity（6 张）→ ImageActivity 大图
//   - 画师：所有作者 → ListActivity(artist:<key>) 单个作者作品
//
// 数据都在本文件；图片与媒体是 TestPlugins 下的静态文件：
//   fongmi-plugin/pagelab/assets/*, fongmi-plugin/pagelab/media/*
// 不是外部站点摘录，也不是真实作品。
import { Spider } from "catvod";

const PLUGIN_VERSION = "2027-01-02.2";
const BASE = "https://testplugins.pages.dev/fongmi-plugin/";
const ASSET = BASE + "pagelab/assets/";
const MEDIA = BASE + "pagelab/media/";
const TAG = "[pagelab]";
const PAGE_SIZE = 24;

const AUTHORS = [
  { key: "alice", name: "作者甲 · Alice", avatar: ASSET + "avatar-alice.png" },
  { key: "bob", name: "作者乙 · Bob", avatar: ASSET + "avatar-bob.png" },
  { key: "carol", name: "作者丙 · Carol", avatar: ASSET + "avatar-carol.png" },
];

const GALLERY_IMAGES = [
  ASSET + "gallery-01.jpg", ASSET + "gallery-02.jpg", ASSET + "gallery-03.jpg",
  ASSET + "gallery-04.jpg", ASSET + "gallery-05.jpg", ASSET + "gallery-06.jpg",
];

// id 固定，标题前都带「PageLab」；页面用途写进 body，便于截图核对。
const ITEMS = {
  "lab:video": {
    kind: "video",
    title: "PageLab · 普通视频（单集）",
    pic: ASSET + "cover-video.jpg",
    cardBadge: "视频|00:06",
    detailBadge: "00:06 · 1203 次观看",
    views: 1203,
    added: "2027-01-01",
    author: "carol",
    labels: ["普通视频", "单集", "video"],
    body: "固定测试内容：普通视频详情。\n用来核对：封面、时长/观看、简介、作者、标签、相关推荐、单集标题。\n视频为 6 秒测试画面（640×360）+ 提示音。",
    // Cloudflare Pages 的静态文件不支持 Range（对 Range 请求回 200 全量），PDL 会报
    // "worker failed"；用 HLS（m3u8 + ts）绕开 Range，PageLab 的播放页就能稳定跑。
    episodes: [{ name: "正片", url: MEDIA + "video-single.m3u8" }],
    related: ["lab:series", "lab:audio"],
  },
  "lab:series": {
    kind: "video",
    title: "PageLab · 多集视频（3 集自动接续）",
    pic: ASSET + "cover-series.jpg",
    cardBadge: "多集|3 集",
    detailBadge: "3 集 · 每集 4 秒 · 5001 次观看",
    views: 5001,
    added: "2027-01-01",
    author: "alice",
    labels: ["多集", "选集", "自动下一集"],
    body: "固定测试内容：多集视频详情。\n用来核对：多集 chips、当前集高亮、播完自动接下一集、最后一集停住。\n每集是 4 秒测试画面；3 集内容相同、URL 不同。",
    episodes: [
      { name: "第 1 集 · 4 秒", url: MEDIA + "episode-01.m3u8" },
      { name: "第 2 集 · 4 秒", url: MEDIA + "episode-02.m3u8" },
      { name: "第 3 集 · 4 秒", url: MEDIA + "episode-03.m3u8" },
    ],
    related: ["lab:video", "lab:gallery"],
  },
  "lab:audio": {
    kind: "video",
    title: "PageLab · 纯音频 MP3（封面 / 时长 00:20）",
    pic: ASSET + "cover-audio.jpg",
    cardBadge: "MP3|00:20",
    detailBadge: "00:20 · 882 次观看",
    views: 882,
    added: "2027-01-01",
    author: "alice",
    labels: ["纯音频", "MP3", "封面"],
    body: "固定测试内容：纯音频 MP3 详情。\n用来核对：封面完整显示不裁切、没有黑边、没有 firstframe-timeout；总时长 00:20 可拖。\nMP3 是 20 秒 CBR、无 Xing/Info 头（和 HentaiASMR 的坑一致）。",
    episodes: [{ name: "正片", url: MEDIA + "audio-cbr.mp3" }],
    bgPlay: true,
    related: ["lab:series", "lab:video"],
  },
  "lab:gallery": {
    kind: "gallery",
    title: "PageLab · 图集（6 张）",
    pic: ASSET + "cover-gallery.jpg",
    cardBadge: "图集|6P",
    detailBadge: "6 张 · 固定样张",
    views: 842,
    added: "2027-01-01",
    author: "bob",
    labels: ["图集", "图片", "GalleryActivity"],
    body: "固定测试内容：图集详情。\n用来核对：GalleryActivity 图片网格、张数、标签、相关推荐；点图进入 ImageActivity。",
    images: GALLERY_IMAGES,
    tags: [
      { name: "图集", id: "t:图集" },
      { name: "固定样张", id: "t:固定样张" },
    ],
    related: ["lab:video", "lab:audio"],
  },
};

// 目录不是内容卡，全部 vod_tag=folder → MainActivity 的文件夹行 → ListActivity。
const DIRECTORY = [
  { id: "video", name: "01 · 视频详情（单集）", note: "列表 → 详情 → 播放" },
  { id: "series", name: "02 · 多集视频（3 集，自动下一集）", note: "选集 / 自动接续" },
  { id: "audio", name: "03 · 纯音频 MP3（封面 + 时长）", note: "封面 / 进度条" },
  { id: "gallery", name: "04 · 图集（6 张）", note: "Gallery → 大图" },
  { id: "artistdir", name: "05 · 画师总览（3 位作者）", note: "点作者进作品页" },
  { id: "artist:alice", name: "06 · 作者作品：作者甲 · Alice", note: "单个作者的作品列表" },
];

function norm(s) {
  return String(s == null ? "" : s).toLowerCase();
}

function fmtOf(url) {
  const u = String(url || "");
  if (/\.mp3(?:$|\?)/i.test(u)) return "mp3";
  if (/\.m3u8(?:$|\?)/i.test(u)) return "hls";
  return "mp4";
}

function authorOf(key) {
  for (const a of AUTHORS) if (a.key === key) return a;
  return null;
}

function itemsOfAuthor(key) {
  const out = [];
  for (const id of Object.keys(ITEMS)) if (ITEMS[id].author === key) out.push(id);
  return out;
}

function cardOf(id) {
  const it = ITEMS[id];
  if (!it) return null;
  return {
    vod_id: id,
    vod_name: it.title,
    vod_pic: it.pic,
    vod_type: it.kind,
    vod_remarks: it.cardBadge,
    views: it.views,
    rate: 0,
    added: it.added,
  };
}

function folderOf(id, name, note) {
  return { vod_id: id, vod_name: name, vod_tag: "folder", vod_remarks: note || "" };
}

function cardsPage(spider, ids, p) {
  const cards = [];
  for (const id of ids) {
    const c = cardOf(id);
    if (c) cards.push(c);
  }
  return spider.page(cards, p, PAGE_SIZE, cards.length);
}

export default class PageLab extends Spider {
  init(ext) {}

  async homeContent() {
    return {
      class: [
        { type_id: "directory", type_name: "目录" },
        { type_id: "video", type_name: "视频" },
        { type_id: "series", type_name: "多集" },
        { type_id: "audio", type_name: "音频" },
        { type_id: "gallery", type_name: "图集" },
        { type_id: "artistdir", type_name: "画师" },
      ],
      // 只给「视频」列表一个排序示例，其它页面不带筛选，便于看纯页面骨架。
      filters: {
        video: [
          {
            name: "排序",
            key: "sort",
            role: "sort",
            value: [
              { n: "默认", v: "" },
              { n: "标题 Z→A", v: "za" },
            ],
          },
        ],
      },
      pluginVersion: PLUGIN_VERSION,
    };
  }

  async categoryContent(tid, pg, filter, extend) {
    let t = String(tid == null ? "" : tid);
    const p = Math.max(1, parseInt(pg, 10) || 1);
    const ext = extend || {};
    console.log(TAG + " category tid=" + t + " p=" + p);

    if (t === "directory") {
      const rows = [];
      for (const d of DIRECTORY) rows.push(folderOf(d.id, d.name, d.note));
      return this.page(rows, p, 20, rows.length);
    }
    if (t === "video") {
      const ids = ["lab:video"];
      if (ext.sort === "za") ids.reverse();
      return cardsPage(this, ids, p);
    }
    if (t === "series") return cardsPage(this, ["lab:series"], p);
    if (t === "audio") return cardsPage(this, ["lab:audio"], p);
    if (t === "gallery") return cardsPage(this, ["lab:gallery"], p);
    if (t === "artistdir") {
      const rows = [];
      for (const a of AUTHORS) {
        rows.push(folderOf("artist:" + a.key, a.name, itemsOfAuthor(a.key).length + " 部"));
      }
      return this.page(rows, p, 20, rows.length);
    }
    if (t.indexOf("artist:") === 0 || t.indexOf("a:") === 0) {
      const key = t.indexOf("artist:") === 0 ? t.substring(7) : t.substring(2);
      return cardsPage(this, itemsOfAuthor(key), p);
    }
    if (t.indexOf("t:") === 0) {
      const tag = t.substring(2);
      const ids = [];
      for (const id of Object.keys(ITEMS)) {
        const it = ITEMS[id];
        if ((it.labels || []).indexOf(tag) >= 0) ids.push(id);
      }
      return cardsPage(this, ids, p);
    }
    if (t.indexOf("search:") === 0) {
      const kw = norm(t.substring(7).trim());
      const ids = [];
      for (const id of Object.keys(ITEMS)) {
        const it = ITEMS[id];
        const a = authorOf(it.author);
        const hay = norm(it.title + " " + it.body + " " + (it.labels || []).join(" ") + " " + (a ? a.name : ""));
        if (!kw || hay.indexOf(kw) >= 0) ids.push(id);
      }
      console.log(TAG + " search kw=" + kw + " n=" + ids.length);
      return cardsPage(this, ids, p);
    }
    console.log(TAG + " unknown tid=" + t);
    return this.page([], p, PAGE_SIZE, 0);
  }

  async searchContent(key, quick, pg) {
    return this.categoryContent("search:" + (key == null ? "" : String(key)), pg, quick, {});
  }

  async detailContent(ids) {
    let id = String(ids && ids.length ? ids[0] : "");
    if (id.indexOf("mix|") === 0) id = id.substring(4);   // GalleryActivity.loadRecs 会传 mix|pageUrl
    const it = ITEMS[id];
    if (!it) return { list: [] };
    const a = authorOf(it.author);
    let lines = String(it.body || "").split("\n");
    if (a) lines.push("#作者|" + '[a=cr:{"id":"a:' + a.key + '"}/]' + a.name + "[/a]");
    if (it.labels && it.labels.length) {
      lines.push("#标签|" + it.labels.map((x) => '[a=cr:{"id":"t:' + x + '"}/]' + x + "[/a]").join(" "));
    }
    let playUrl = "";
    if (it.episodes && it.episodes.length) {
      playUrl = it.episodes.map((e) => e.name + "$" + e.url).join("#");
    }
    const main = {
      vod_id: id,
      vod_name: it.title,
      vod_pic: it.pic,
      vod_remarks: it.detailBadge || it.cardBadge,
      vod_content: lines.join("\n"),
      vod_play_from: it.episodes && it.episodes.length ? "PageLab" : "",
      vod_play_url: playUrl,
      gallery: it.kind === "gallery",
      bgPlay: !!it.bgPlay,
      views: it.views,
      added: it.added,
    };
    const out = [main];
    const rel = it.related || [];
    for (const rid of rel) {
      const rc = cardOf(rid);
      if (rc) out.push(rc);
    }
    return { list: out };
  }

  async playerContent(flag, id, flags) {
    const raw = String(id == null ? "" : id).trim();
    if (/^https?:\/\//i.test(raw)) {
      return { parse: 0, url: raw, header: {}, format: fmtOf(raw) };
    }
    for (const k of Object.keys(ITEMS)) {
      const it = ITEMS[k];
      if (!it.episodes) continue;
      for (const e of it.episodes) {
        if (e.url === raw || e.name === raw) {
          return { parse: 0, url: e.url, header: {}, format: fmtOf(e.url) };
        }
      }
    }
    throw new Error("PageLab 没有这个播放地址: " + raw);
  }

  async action(op) {
    const s = String(op == null ? "" : op);
    if (s.indexOf("gal|") === 0) {
      const id = s.substring(4);
      const it = ITEMS[id];
      if (!it || !it.images) return { imgs: [], tags: [] };
      return { imgs: it.images.slice(0), tags: it.tags || [] };
    }
    if (s === "side|") {
      // 抽屉里也给一份页面入口，和首页 tabs 不冲突（没有 facet → 没有「查看全部」）。
      const items = [];
      for (const d of DIRECTORY) items.push({ name: d.name, id: d.id });
      return { groups: [{ name: "PageLab 页面", items: items }] };
    }
    return { groups: [] };
  }
}
