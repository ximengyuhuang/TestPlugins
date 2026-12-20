// rou.video (肉視頻) —— FongMi / TVBox QuickJS 源（重写版）
//
// 站点结构（2026-11 现状）：
//   /home                     首页，多区块
//   /v?order=createdAt&page=N 全部视频，order: createdAt / likeCount / viewCount
//   /t/<标签>?order=&page=N   标签页
//   /search?q=<关键词>&page=N 搜索（SSR，可直接抓）
//   /series?f=fresh           剧集列表
//   /v/<id>                   视频详情（SSR，$_TSR.router 中带完整对象）
//   /s/<id>                   剧集合集页（episodes 列表）
//   /cat                      全部标签
//
// 取流：详情页 ev:{d:"<base64>",k:NN} → base64 后每字节 -k → {"videoUrl":"/api/hls/<id>"}
//       GET /api/hls/<id>（Cookie: ob=1，不跟随 302）→ 签名 PNG 地址
//       PNG 自定义块 roUd 里是 m3u8；分片 PNG 的 roUd 里是裸 MPEG-TS
//       插件改写分片地址走本地代理，代理按 Range 剥出 TS 给播放器

import { Spider, openWeb } from "catvod";

const BASE = "https://rou.video";
const UA =
  "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function b64ToBytes(s) {
  const out = [];
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === "=") break;
    const v = B64.indexOf(c);
    if (v < 0) continue;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 0xff);
    }
  }
  return out;
}

function bytesToUtf8(bytes) {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const c = bytes[i++];
    if (c < 0x80) out += String.fromCharCode(c);
    else if (c < 0xc0) continue;
    else if (c < 0xe0) out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[i++] & 0x3f));
    else if (c < 0xf0)
      out += String.fromCharCode(((c & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
    else {
      const cp = ((c & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      const off = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (off >> 10), 0xdc00 + (off & 0x3ff));
    }
  }
  return out;
}

function decodeEntities(s) {
  if (!s) return "";
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\\u0026/g, "&");
}

// ---------------------------------------------------------------- inflate

function inflateRaw(data) {
  let pos = 0;
  let bitbuf = 0;
  let bitcnt = 0;

  function bits(n) {
    while (bitcnt < n) {
      if (pos >= data.length) throw new Error("unexpected end");
      bitbuf |= data[pos++] << bitcnt;
      bitcnt += 8;
    }
    const v = bitbuf & ((1 << n) - 1);
    bitbuf >>>= n;
    bitcnt -= n;
    return v;
  }

  function build(lengths) {
    let maxLen = 0;
    for (const l of lengths) if (l > maxLen) maxLen = l;
    const count = new Array(maxLen + 1).fill(0);
    for (const l of lengths) if (l) count[l]++;
    const next = new Array(maxLen + 1).fill(0);
    let code = 0;
    for (let b = 1; b <= maxLen; b++) {
      code = (code + count[b - 1]) << 1;
      next[b] = code;
    }
    const map = new Map();
    for (let i = 0; i < lengths.length; i++) {
      const l = lengths[i];
      if (!l) continue;
      map.set(l * 65536 + next[l], i);
      next[l]++;
    }
    return { map, maxLen };
  }

  function sym(h) {
    let code = 0;
    for (let len = 1; len <= h.maxLen; len++) {
      code = (code << 1) | bits(1);
      const s = h.map.get(len * 65536 + code);
      if (s !== undefined) return s;
    }
    throw new Error("bad huffman");
  }

  const LB = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LE = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DB = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DE = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

  const out = [];
  let final = 0;
  while (!final) {
    final = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitbuf = 0;
      bitcnt = 0;
      const len = data[pos] | (data[pos + 1] << 8);
      pos += 4;
      for (let i = 0; i < len; i++) out.push(data[pos++]);
      continue;
    }
    let lit;
    let dist;
    if (type === 1) {
      const l = new Array(288);
      for (let i = 0; i < 144; i++) l[i] = 8;
      for (let i = 144; i < 256; i++) l[i] = 9;
      for (let i = 256; i < 280; i++) l[i] = 7;
      for (let i = 280; i < 288; i++) l[i] = 8;
      lit = build(l);
      dist = build(new Array(30).fill(5));
    } else if (type === 2) {
      const hlit = bits(5) + 257;
      const hdist = bits(5) + 1;
      const hclen = bits(4) + 4;
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
      const cl = new Array(19).fill(0);
      for (let i = 0; i < hclen; i++) cl[order[i]] = bits(3);
      const clh = build(cl);
      const lens = [];
      while (lens.length < hlit + hdist) {
        const s = sym(clh);
        if (s < 16) lens.push(s);
        else if (s === 16) {
          const prev = lens[lens.length - 1];
          const rep = 3 + bits(2);
          for (let i = 0; i < rep; i++) lens.push(prev);
        } else if (s === 17) {
          const rep = 3 + bits(3);
          for (let i = 0; i < rep; i++) lens.push(0);
        } else {
          const rep = 11 + bits(7);
          for (let i = 0; i < rep; i++) lens.push(0);
        }
      }
      lit = build(lens.slice(0, hlit));
      dist = build(lens.slice(hlit));
    } else {
      throw new Error("bad block");
    }

    for (;;) {
      const s = sym(lit);
      if (s < 256) out.push(s);
      else if (s === 256) break;
      else {
        const li = s - 257;
        const len = LB[li] + bits(LE[li]);
        const ds = sym(dist);
        const d = DB[ds] + bits(DE[ds]);
        const start = out.length - d;
        for (let i = 0; i < len; i++) out.push(out[start + i]);
      }
    }
  }
  return out;
}

function inflateZlib(bytes) {
  if ((bytes[0] & 0x0f) === 8) return inflateRaw(bytes.slice(2));
  return inflateRaw(bytes);
}

// ---------------------------------------------------------------- PNG

// 只解析 PNG 块头找 roUd，返回 {offset, length(len含 flag 字节)}
// 不需要读到块数据本身，所以读几 KB 就能算出来
function readRoUdHeader(bytes) {
  let off = 8;
  while (off + 8 <= bytes.length) {
    const len = ((bytes[off] << 24) >>> 0) + (bytes[off + 1] << 16) + (bytes[off + 2] << 8) + bytes[off + 3];
    if (off + 4 <= bytes.length) {
      const t0 = bytes[off + 4];
      const t1 = bytes[off + 5];
      const t2 = bytes[off + 6];
      const t3 = bytes[off + 7];
      if (t0 === 0x72 && t1 === 0x6f && t2 === 0x55 && t3 === 0x64) {
        return { offset: off, length: len };
      }
    }
    if (len <= 0) break;
    off += 12 + len;
  }
  return null;
}

// 找 roUd 自定义块，返回 {flag, data}
function readRoUd(bytes) {
  let off = 8;
  while (off + 12 <= bytes.length) {
    const len = (bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3];
    if (len < 0) return null;
    const t0 = bytes[off + 4];
    const t1 = bytes[off + 5];
    const t2 = bytes[off + 6];
    const t3 = bytes[off + 7];
    if (t0 === 0x72 && t1 === 0x6f && t2 === 0x55 && t3 === 0x64) {
      if (len < 1) return null;
      const payload = bytes.slice(off + 9, off + 8 + len);
      return { flag: bytes[off + 8], data: payload, offset: off };
    }
    off += 12 + len;
  }
  return null;
}

// 从 PNG 字节解出文本（播放列表）
function decodePngText(bytes) {
  const chunk = readRoUd(bytes);
  if (!chunk) return "";
  const raw = chunk.flag & 1 ? inflateZlib(chunk.data) : chunk.data;
  return bytesToUtf8(raw);
}


// ---------------------------------------------------------------- 通用

/** 相对地址绝对化（QuickJS 里没有 URL，纯字符串拼接） */
function absUrl(base, u) {
  const s = String(u || "").trim();
  if (!s) return s;
  if (/^https?:\/\//i.test(s)) return s;
  if (s.indexOf("//") === 0) return "https:" + s;
  const b = String(base || BASE).replace(/[?#].*$/, "");
  if (s.charAt(0) === "/") {
    const m = b.match(/^https?:\/\/[^/]+/);
    return (m ? m[0] : BASE) + s;
  }
  const dir = b.replace(/[^/]*$/, "");
  let out = dir + s;
  out = out.replace(/\/\.\//g, "/");
  while (/\/[^/]+\/\.\.\//.test(out)) out = out.replace(/\/[^/]+\/\.\.\//, "/");
  return out;
}

function headers(ref) {
  return {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Referer": ref || BASE + "/",
  };
}

// ---------------------------------------------------------------- RSC / TanStack Router payload
//
// 2026-12-21：站点改版，列表页不再是 <a href="/v/..."> 锚点，而是把路由数据放进
// inline <script data-tsr-stream-part>：`$_TSR.router=($R=>$R[0]={...})(...);`，
// 数据是带引用的 JS 字面量（$R[n]=... / !0 / !1）。这里写一个只认数据字面量的小
// 解析器，把 payload 读成 $R.tsr 数组（元素即页面路由数据），不用 eval/new Function，
// QuickJS 可直接跑。解析失败返回 null，调用方继续走旧 SSR 锚点逻辑。

function tsrParsePayload(s, start) {
  let i = start;
  const n = s.length;
  const refs = [];

  function fail() {
    throw new Error("bad tsr payload");
  }
  function ws() {
    while (i < n) {
      const c = s.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) i++;
      else break;
    }
  }
  function parseString() {
    const q = s.charAt(i++);
    let out = "";
    let chunk = i;
    while (i < n) {
      const ch = s.charAt(i);
      if (ch === q) {
        out += s.substring(chunk, i);
        i++;
        return out;
      }
      if (ch === "\\") {
        out += s.substring(chunk, i);
        i++;
        const e = s.charAt(i++);
        if (e === "n") out += "\n";
        else if (e === "r") out += "\r";
        else if (e === "t") out += "\t";
        else if (e === "b") out += "\b";
        else if (e === "f") out += "\f";
        else if (e === "v") out += "\v";
        else if (e === "0") out += "\0";
        else if (e === "u") {
          out += String.fromCharCode(parseInt(s.substr(i, 4), 16));
          i += 4;
        } else if (e === "\n") {
          /* 行继续 */
        } else if (e === "\r") {
          if (s.charAt(i) === "\n") i++;
        } else out += e;
        chunk = i;
        continue;
      }
      i++;
    }
    fail();
  }
  function isDigit(c) {
    return c >= 48 && c <= 57;
  }
  function parseNumber() {
    const st = i;
    if (s.charAt(i) === "-") i++;
    while (i < n && isDigit(s.charCodeAt(i))) i++;
    if (s.charAt(i) === ".") {
      i++;
      while (i < n && isDigit(s.charCodeAt(i))) i++;
    }
    const e = s.charAt(i);
    if (e === "e" || e === "E") {
      i++;
      if (s.charAt(i) === "+" || s.charAt(i) === "-") i++;
      while (i < n && isDigit(s.charCodeAt(i))) i++;
    }
    const v = Number(s.substring(st, i));
    if (v !== v) fail();
    return v;
  }
  function parseRef() {
    if (s.substr(i, 2) !== "$R") fail();
    i += 2;
    ws();
    if (s.charAt(i) !== "[") fail();
    i++;
    ws();
    let key;
    const c = s.charAt(i);
    if (c === '"' || c === "'") key = parseString();
    else key = parseNumber();
    ws();
    if (s.charAt(i) !== "]") fail();
    i++;
    ws();
    if (s.charAt(i) === "=") {
      i++;
      const v = parseValue();
      refs[key] = v;
      return v;
    }
    return refs[key];
  }
  function parseArray() {
    i++;
    const a = [];
    for (;;) {
      ws();
      if (s.charAt(i) === "]") {
        i++;
        return a;
      }
      a.push(parseValue());
      ws();
      const d = s.charAt(i);
      if (d === ",") {
        i++;
        continue;
      }
      if (d === "]") {
        i++;
        return a;
      }
      fail();
    }
  }
  function parseObject() {
    i++;
    const o = {};
    for (;;) {
      ws();
      if (s.charAt(i) === "}") {
        i++;
        return o;
      }
      let k;
      if (s.charAt(i) === '"' || s.charAt(i) === "'") k = parseString();
      else {
        const st = i;
        while (i < n) {
          const c = s.charAt(i);
          if (c === ":" || c === " " || c === "\t" || c === "\n" || c === "\r" || c === "}" || c === ",") break;
          i++;
        }
        k = s.substring(st, i);
        if (!k) fail();
      }
      ws();
      if (s.charAt(i) !== ":") fail();
      i++;
      const v = parseValue();
      if (k === "__proto__") Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
      else o[k] = v;
      ws();
      const d = s.charAt(i);
      if (d === ",") {
        i++;
        continue;
      }
      if (d === "}") {
        i++;
        return o;
      }
      fail();
    }
  }
  function parseValue() {
    ws();
    if (i >= n) fail();
    const c = s.charAt(i);
    if (c === "{") return parseObject();
    if (c === "[") return parseArray();
    if (c === '"' || c === "'") return parseString();
    if (c === "-" || c === "." || isDigit(s.charCodeAt(i))) return parseNumber();
    if (c === "$") return parseRef();
    if (c === "!") {
      i++;
      const b = s.charAt(i++);
      if (b === "0") return true;   // JS 里 !0 === true
      if (b === "1") return false;  // !1 === false
      fail();
    }
    const st = i;
    while (i < n) {
      const cc = s.charCodeAt(i);
      if (isDigit(cc) || (cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122) || cc === 95 || cc === 36) i++;
      else break;
    }
    const w = s.substring(st, i);
    if (w === "true") return true;
    if (w === "false") return false;
    if (w === "null") return null;
    if (w === "undefined") return undefined;
    if (w === "NaN") return NaN;
    if (w === "Infinity") return Infinity;
    fail();
  }

  const value = parseValue();
  return { refs: refs, value: value };
}

let tsrCachedHtml = null;
let tsrCached = null;

/** 从列表/详情 HTML 的内联 RSC payload 读出 $R.tsr 数组；失败返回 null */
function readTsr(html) {
  try {
    if (!html || typeof html !== "string") return null;
    if (html === tsrCachedHtml) return tsrCached;
    let tsr = null;
    const re = /<script\b[^>]*data-tsr-stream-part[^>]*>([\s\S]*?)<\/script>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const s = m[1];
      const at = s.indexOf("$_TSR.router=");
      if (at < 0) continue;
      const p = s.indexOf("$R[0]=", at);
      if (p < 0) continue;
      const r = tsrParsePayload(s, p);
      if (r && r.refs && r.refs.length) {
        tsr = r.refs;
        break;
      }
    }
    if (tsr) {
      tsrCachedHtml = html;
      tsrCached = tsr;
    }
    return tsr;
  } catch (e) {
    return null;
  }
}

function tsrName(o) {
  if (!o) return "";
  const v = typeof o.name === "string" && o.name ? o.name : o.nameZh;
  return v ? decodeEntities(String(v)) : "";
}

function tsrTags(o) {
  const arr = o && (Array.isArray(o.tags) ? o.tags : Array.isArray(o.tagsZh) ? o.tagsZh : []);
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    if (typeof arr[i] === "string" && arr[i]) out.push(arr[i]);
  }
  return out;
}

function tsrResolution(o) {
  const src = o && o.sources;
  if (!Array.isArray(src) || !src.length) return 0;
  const first = Number(src[0] && src[0].resolution) || 0;
  if (first > 0) return first;
  let max = 0;
  for (let i = 0; i < src.length; i++) {
    const v = Number(src[i] && src[i].resolution) || 0;
    if (v > max) max = v;
  }
  return max;
}

function isTsrVideo(o) {
  return (
    !!o &&
    typeof o === "object" &&
    !Array.isArray(o) &&
    typeof o.id === "string" &&
    o.id.length > 0 &&
    (typeof o.duration === "number" || Array.isArray(o.sources)) &&
    (typeof o.name === "string" || typeof o.nameZh === "string") &&
    !(typeof o.episodeCount === "number")
  );
}

function isTsrSeries(o) {
  return (
    !!o &&
    typeof o === "object" &&
    !Array.isArray(o) &&
    typeof o.id === "string" &&
    o.id.length > 0 &&
    (typeof o.episodeCount === "number" ||
      typeof o.totalEpisodes === "number" ||
      typeof o.epLabel === "string" ||
      typeof o.firstEpisodeId === "string")
  );
}

function tsrVideoCard(v) {
  const tags = tsrTags(v);
  const meta = tags.slice(0, 2).join("·");
  const dur = fmtDur(Math.floor(Number(v.duration) || 0));
  const res = tsrResolution(v);
  const parts = [];
  if (dur) parts.push(dur);
  if (res) parts.push(String(res) + "P");
  return {
    vod_id: String(v.id),
    vod_name: tsrName(v) || String(v.id),
    vod_pic: decodeEntities(String(v.coverImageUrl || "")),
    // 与旧 UI 一致：`类型|时长 · 清晰度`
    vod_remarks: (meta ? meta + "|" : "") + parts.join(" · "),
    views: Number(v.viewCount) || 0,
  };
}

function tsrSeriesCard(s) {
  const tags = tsrTags(s);
  const meta = tags.slice(0, 2).join("·");
  let n = Number(s.episodeCount) || Number(s.totalEpisodes) || 0;
  let label = n > 0 ? "共 " + n + " 集" : s.epLabel ? String(s.epLabel) : "";
  if (!n && label) {
    const m = label.match(/(\d+)/);
    if (m) n = Number(m[1]) || 0;
    if (n > 0) label = "共 " + n + " 集";
  }
  return {
    vod_id: "s:" + String(s.id),
    vod_name: tsrName(s) || String(s.id),
    vod_pic: decodeEntities(String(s.coverImageUrl || "")),
    vod_remarks: (meta ? meta + "|" : "") + label,
    views: Number(s.viewCount) || 0,
  };
}

// 解析列表页的卡片（HTML 锚点，兼容 SSR 对象键顺序不一致的页面）
function parseCards(html, kind) {
  // 2026-12-21：新版 RSC 列表优先：扫描 tsr 各对象里的数组，按数据形状取视频/剧集。
  // 首页的 latestVideos / dailyHot* / hot* 都是 video 数组，按出现顺序收集并去重；
  // 剧集（含 episodeCount）不会混进视频列表。读不到 tsr 时继续走下面的旧锚点逻辑。
  try {
    const tsr = readTsr(html);
    if (tsr) {
      const cards = [];
      const got = {};
      for (let ti = 0; ti < tsr.length; ti++) {
        const obj = tsr[ti];
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;
        const keys = Object.keys(obj);
        for (let ki = 0; ki < keys.length; ki++) {
          const arr = obj[keys[ki]];
          if (!Array.isArray(arr)) continue;
          for (let ai = 0; ai < arr.length; ai++) {
            const it = arr[ai];
            if (kind === "series" ? !isTsrSeries(it) : !isTsrVideo(it)) continue;
            const id = String(it.id);
            if (got[id]) continue;
            got[id] = 1;
            cards.push(kind === "series" ? tsrSeriesCard(it) : tsrVideoCard(it));
          }
        }
      }
      if (cards.length) return cards;
    }
  } catch (e) {
    /* 新数据解析失败：继续旧 HTML 锚点 */
  }

  const out = [];
  const seen = {};
  const isSeriesPage = kind === "series";

  // 2026-12-13：views / 清晰度 / 时长 / 标签**不在卡片 <a> 片段里**，
  // 而在页面底部 React SSR 数据块（id:"c…" 之后约 1400 字内）。先在全页建索引。
  const ssr = {};
  try {
    const idRe = /id:"(c[a-z0-9]{20,})"/g;
    let im;
    while ((im = idRe.exec(html)) !== null) {
      const sid = im[1];
      if (ssr[sid]) continue;
      const w = html.substring(im.index, im.index + 1400);
      const vm = w.match(/viewCount:(\d+)/);
      const rm = w.match(/resolution:(\d+)/);
      const dm = w.match(/duration:([0-9.]+)/);
      let meta = "";
      const tm = w.match(/tags:\$R\[\d+\]=\[([^\]]*)\]/) || w.match(/tags:\[([^\]]*)\]/);
      if (tm) {
        const words = (tm[1].match(/"([^"]+)"/g) || []).map((x) => x.replace(/"/g, "")).filter(Boolean);
        meta = words.slice(0, 2).join("·");            // 左上角标空间小，最多 2 个词
      }
      ssr[sid] = {
        views: vm ? parseInt(vm[1], 10) || 0 : 0,
        res: resOk(rm ? parseInt(rm[1], 10) : 0),
        dur: dm ? parseFloat(dm[1]) : 0,
        meta: meta,
      };
    }
  } catch (e) { /* 索引失败就只用锚点信息 */ }

  const re = isSeriesPage
    ? /<a href="\/s\/(c[a-z0-9]{20,})"[^>]*class="group block min-w-0"[^>]*>([\s\S]{0,1800}?)<\/a>/g
    : /<a href="\/v\/(c[a-z0-9]{20,})"[^>]*class="group block min-w-0"[^>]*>([\s\S]{0,1800}?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const id = m[1];
    if (seen[id]) continue;
    const seg = m[2];

    let pic = "";
    let title = "";
    const imgs = seg.match(/<img[^>]*>/g) || [];
    for (const tag of imgs) {
      const src = (tag.match(/src="([^"]+)"/) || [])[1] || "";
      const alt = (tag.match(/alt="([^"]*)"/) || [])[1] || "";
      if (!src) continue;
      if (!pic) pic = src;
      if (alt && !title) {
        pic = src;
        title = alt;
      }
    }
    if (!title) {
      const h3 = seg.match(/<h3[^>]*>([\s\S]*?)<\/h3>/);
      if (h3) title = h3[1].replace(/<[^>]+>/g, "").trim();
    }
    if (!pic || !title) continue;

    seen[id] = 1;
    let dur = parseCnDur(seg);
    const eps = seg.match(/共\s*(\d+)\s*集/);

    // 2026-12-13：字段来自全页 SSR 索引；卡片片段里若也有（部分页面）就优先用片段的
    const info = ssr[id] || { views: 0, res: 0, dur: 0, meta: "" };
    let views = info.views, res = info.res, meta = info.meta;
    try {
      const vm = seg.match(/viewCount:(\d+)/);
      if (vm) views = parseInt(vm[1], 10) || 0;
      const rm = seg.match(/resolution:(\d+)/);
      if (rm) res = resOk(parseInt(rm[1], 10));
      if (!dur && info.dur) dur = fmtDur(Math.floor(info.dur));
      if (!dur) {
        const dm = seg.match(/duration:([0-9.]+)/);
        if (dm) dur = fmtDur(Math.floor(parseFloat(dm[1])));
      }
      const tm = seg.match(/tags:\$R\[\d+\]=\[([^\]]*)\]/) || seg.match(/tags:\[([^\]]*)\]/);
      if (tm) {
        const words = (tm[1].match(/"([^"]+)"/g) || []).map((x) => x.replace(/"/g, "")).filter(Boolean);
        meta = words.slice(0, 2).join("·");   // 左上角标空间小，最多 2 个词
      }
    } catch (e) { /* 解析失败就给空 */ }

    const parts = [];
    if (isSeriesPage && eps) parts.push("共 " + eps[1] + " 集");
    else if (dur) parts.push(dur);
    if (res) parts.push(String(res) + "P");

    out.push({
      vod_id: isSeriesPage ? "s:" + id : id,
      vod_name: decodeEntities(title),
      vod_pic: decodeEntities(pic),
      // 2026-12-13：`类型|时长 · 清晰度` —— 竖线左边进左上角标，右边进右下(时长)/右上(清晰度)
      // 只有标签时也要保留竖线（否则会被当成时长显示在右下角）
      vod_remarks: (meta ? meta + "|" : "") + parts.join(" · "),
      views: views,
    });
  }
  return out;
}

// /cat：三个分组（主分類 / 題材 / 片商），条目形如 <a href="/t/名字">名字1,234</a>
function parseCatPage(html) {
  const groups = { main: [], theme: [], studio: [] };
  const seen = { main: {}, theme: {}, studio: {} };

  function collect(seg, bucket) {
    const re = /<a[^>]+href="\/t\/([^"?#]+)"[^>]*>([\s\S]{0,1200}?)<\/a>/g;
    let m;
    while ((m = re.exec(seg)) !== null) {
      let name = "";
      try {
        name = decodeURIComponent(m[1]);
      } catch (e) {
        name = m[1];
      }
      name = name.split("?")[0];
      if (!name || seen[bucket][name]) continue;
      const text = m[2].replace(/<[^>]+>/g, "").trim();
      const cm = text.match(/([0-9][0-9,]*)\s*部影片/) || text.match(/([0-9][0-9,]*)\s*$/);
      const count = cm ? Number(cm[1].replace(/,/g, "")) : 0;
      const label = decodeEntities(name);
      seen[bucket][name] = 1;
      groups[bucket].push({ name: name, label: label, count: count });
    }
  }

  const ti = html.indexOf("題材 / 屬性");
  const si = html.indexOf("按主分類找片商");
  collect(ti > 0 ? html.substring(0, ti) : html, "main");
  if (ti >= 0) collect(html.substring(ti, si > ti ? si : html.length), "theme");
  if (si >= 0) collect(html.substring(si), "studio");
  return groups;
}

// 分类页里的「片商 / 子標籤」chips（线性解析，避免大页面上的正则回溯卡住）
function parseSubTags(html) {
  const at = html.indexOf("片商 / 子標籤");
  if (at < 0) return [];
  const seg = html.substring(at, at + 12000);
  const out = [];
  const seen = {};
  const parts = seg.split("<a ");
  for (let i = 1; i < parts.length && out.length < 80; i++) {
    const piece = parts[i];
    const h = piece.match(/href="\/t\/([^"]+)"/);
    if (!h) continue;
    let name = h[1].split("?")[0];
    try {
      name = decodeURIComponent(name);
    } catch (e) {}
    if (!name || seen[name]) continue;
    const c = piece.match(/>([0-9][0-9,]*)</);
    seen[name] = 1;
    out.push({
      name: name,
      value: name,
      count: c ? Number(c[1].replace(/,/g, "")) : 0,
    });
  }
  return out;
}

// 2026-12-13：只认标准清晰度档位，其它数字（如 resolution:426）当作没有
const RES_OK = [240, 360, 480, 540, 720, 1080, 1440, 2160, 4320];
function resOk(n) {
  const v = Number(n) || 0;
  return RES_OK.indexOf(v) >= 0 ? v : 0;
}

// 详情页右侧「相關視頻」：行式卡片（group grid ...）
function parseRelated(html) {
  // 2026-12-21：新版详情页的相关推荐在 tsr 路由数据的 relatedVideos 数组里
  try {
    const tsr = readTsr(html);
    if (tsr) {
      for (let ti = 0; ti < tsr.length; ti++) {
        const obj = tsr[ti];
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;
        if (!Array.isArray(obj.relatedVideos)) continue;
        const rel = [];
        const seenRel = {};
        for (let ri = 0; ri < obj.relatedVideos.length; ri++) {
          const v = obj.relatedVideos[ri];
          if (!isTsrVideo(v) || seenRel[v.id]) continue;
          seenRel[v.id] = 1;
          const card = tsrVideoCard(v);
          const vw = Number(v.viewCount) || 0;
          const lk = Number(v.likeCount) || 0;
          card.rate = vw > 0 && lk > 0 ? Math.min(100, Math.round((lk / vw) * 100)) || 0 : 0;
          card.added = agoFromIso(v.createdAt);
          rel.push(card);
        }
        if (rel.length) return rel;
      }
    }
  } catch (e) {
    /* 新数据解析失败：继续旧 HTML 锚点 */
  }

  const at = html.indexOf("相關視頻");
  const seg = at >= 0 ? html.substring(at) : html;

  // 2026-12-13：relatedVideos 是 SSR 对象数组，里面有 duration / createdAt / likeCount / sources.resolution。
  // 先按 id 建索引（窗口 1600 字），卡片锚点只用来拿标题/封面。
  const meta = {};
  try {
    const reObj = /id:"(c[a-z0-9]{20,})"/g;
    let om;
    while ((om = reObj.exec(html)) !== null) {
      const oid = om[1];
      if (meta[oid]) continue;
      const w = html.substring(om.index, om.index + 1600);
      const vm = w.match(/\bviewCount:(\d+)/);
      const lm = w.match(/likeCount:(\d+)/);
      const dm = w.match(/duration:([0-9.]+)/);
      const cm = w.match(/createdAt:"([^"]+)"/);
      const rsm = w.match(/sources:\$R\[\d+\]=\[\$R\[\d+\]=\{resolution:(\d+)/) || w.match(/resolution:(\d+)/);
      // 2026-12-13：站点没有百分比字段，只有 likeCount（点赞数）。
      // 用 likeCount/views 折算，<1% 视为 0（App 会隐藏 👍），并强制 ≤100。
      const vw = vm ? parseInt(vm[1], 10) || 0 : 0;
      const lk = lm ? parseInt(lm[1], 10) || 0 : 0;
      let rate = 0;
      if (vw > 0 && lk > 0) rate = Math.min(100, Math.round((lk / vw) * 100)) || 0;
      meta[oid] = {
        views: vw,
        rate: rate,
        dur: dm ? fmtDur(Math.floor(parseFloat(dm[1]))) : "",
        res: resOk(rsm ? parseInt(rsm[1], 10) : 0),
        added: cm ? agoFromIso(cm[1]) : "",
      };
    }
  } catch (e) { /* 索引失败就只给标题/封面 */ }

  const out = [];
  const seen = {};
  const re = /<a href="\/v\/(c[a-z0-9]{20,})"[^>]*class="group grid[^"]*"[^>]*>([\s\S]{0,1200}?)<\/a>/g;
  let m;
  while ((m = re.exec(seg)) !== null) {
    const id = m[1];
    if (seen[id]) continue;
    const body = m[2];
    const src = (body.match(/<img[^>]+src="([^"]+)"/) || [])[1] || "";
    const alt = (body.match(/<img[^>]+alt="([^"]*)"/) || [])[1] || "";
    const h3 = body.match(/<h3[^>]*>([\s\S]*?)<\/h3>/);
    const title = h3 ? h3[1].replace(/<[^>]+>/g, "").trim() : alt;
    if (!title) continue;
    seen[id] = 1;
    const inf = meta[id] || { views: 0, rate: 0, dur: "", res: 0, added: "" };
    const bits = [];
    if (inf.dur) bits.push(inf.dur);
    if (inf.res) bits.push(String(inf.res) + "P");
    out.push({
      vod_id: id,
      vod_name: decodeEntities(title),
      vod_pic: decodeEntities(src),
      // 角标：时长 · 清晰度
      vod_remarks: bits.join(" · "),
      views: inf.views,
      rate: inf.rate,
      added: inf.added,
    });
  }
  return out;
}

/** ISO 时间 → 相对时间（刚刚 / N分钟前 / N小时前 / N天前 / N个月前 / N年前） */
function agoFromIso(iso) {
  const t = Date.parse(String(iso || ""));
  if (!isFinite(t)) return "";
  const d = Date.now() - t;
  if (d < 0) return "";
  const min = Math.floor(d / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return min + "分钟前";
  const h = Math.floor(min / 60);
  if (h < 24) return h + "小时前";
  const day = Math.floor(h / 24);
  if (day < 30) return day + "天前";
  const mo = Math.floor(day / 30);
  if (mo < 12) return mo + "个月前";
  return Math.floor(mo / 12) + "年前";
}

// 卡片上的时长：2分59秒 / 1小時1分14秒
function parseCnDur(seg) {
  let m = seg.match(/(\d+)\s*小時\s*(\d+)\s*分\s*(\d+)\s*秒/);
  if (m) return m[1] + ":" + pad2(m[2]) + ":" + pad2(m[3]);
  m = seg.match(/(\d+)\s*分\s*(\d+)\s*秒/);
  if (m) return m[1] + ":" + pad2(m[2]);
  m = seg.match(/(\d+)\s*秒/);
  if (m) return "0:" + pad2(m[1]);
  return "";
}

function pad2(n) {
  const v = String(n);
  return v.length < 2 ? "0" + v : v;
}

function fmtDur(sec) {
  if (!sec || sec < 1) return "";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n) => (n < 10 ? "0" + n : "" + n);
  if (h > 0) return h + ":" + pad(m) + ":" + pad(ss);
  return m + ":" + pad(ss);
}

function totalPages(html) {
  let max = 0;
  // 2026-12-21：新版列表页的分页在 tsr 路由数据的 totalPage（不是 total）
  try {
    const tsr = readTsr(html);
    if (tsr) {
      for (let ti = 0; ti < tsr.length; ti++) {
        const obj = tsr[ti];
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;
        const direct = Number(obj.totalPage);
        if (isFinite(direct) && direct > max) max = direct;
        if (obj.l && typeof obj.l === "object") {
          const nested = Number(obj.l.totalPage);
          if (isFinite(nested) && nested > max) max = nested;
        }
      }
      if (max > 0) return max;
    }
  } catch (e) {
    /* 新数据解析失败：继续旧 HTML 分页链接 */
  }
  const re = /(?:[?&]|&amp;)page=(\d+)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const v = Number(m[1]);
    if (v > max) max = v;
  }
  return max;
}

function videoObject(html, id) {
  // 2026-12-21：新版详情页优先读 tsr 路由对象（video / series）
  try {
    const tsr = readTsr(html);
    if (tsr) {
      let v = null;
      for (let ti = 0; ti < tsr.length && !v; ti++) {
        const o = tsr[ti];
        if (!o || typeof o !== "object" || Array.isArray(o)) continue;
        if (o.video && typeof o.video === "object" && String(o.video.id) === id) v = o.video;
        else if (o.series && typeof o.series === "object" && String(o.series.id) === id) v = o.series;
      }
      if (!v) {
        for (let ti = 0; ti < tsr.length; ti++) {
          const o = tsr[ti];
          if (!o || typeof o !== "object" || Array.isArray(o)) continue;
          if (
            String(o.id) === id &&
            (typeof o.name === "string" || typeof o.nameZh === "string") &&
            (typeof o.duration === "number" || typeof o.episodeCount === "number")
          ) {
            v = o;
            break;
          }
        }
      }
      if (v) {
        return {
          name: tsrName(v) || id,
          pic: decodeEntities(String(v.coverImageUrl || "")),
          desc: typeof v.description === "string" ? decodeEntities(v.description) : "",
          duration: Number(v.duration) || 0,
          episodeCount: Number(v.episodeCount) || Number(v.totalEpisodes) || 0,
          tags: tsrTags(v),
        };
      }
    }
  } catch (e) {
    /* 新数据解析失败：继续旧正则 */
  }

  let at = html.indexOf('{id:"' + id + '"');
  if (at < 0) at = html.indexOf('id:"' + id + '"');
  if (at < 0) return null;
  const seg = html.substring(Math.max(0, at - 600), at + 4000);
  const nm = seg.match(/name:"([^"]*)"/);
  const cv = seg.match(/coverImageUrl:"([^"]+)"/);
  const ds = seg.match(/description:"([^"]*)"/);
  const du = seg.match(/duration:([0-9.]+)/);
  const ec = seg.match(/episodeCount:(\d+)/);
  const tags = [];
  const tg = seg.match(/tags:\$R\[\d+\]=\[([^\]]*)\]/);
  if (tg) {
    for (const it of tg[1].split(",")) {
      const s = it.replace(/^"|"$/g, "").trim();
      if (s && tags.indexOf(s) < 0) tags.push(decodeEntities(s));
    }
  }
  return {
    name: nm ? decodeEntities(nm[1]) : id,
    pic: cv ? decodeEntities(cv[1]) : "",
    desc: ds ? decodeEntities(ds[1]) : "",
    duration: du ? Number(du[1]) : 0,
    episodeCount: ec ? Number(ec[1]) : 0,
    tags: tags,
  };
}

function episodesOf(html) {
  // 2026-12-21：新版详情页的剧集列表在 tsr 路由数据的 episodes 数组里
  try {
    const tsr = readTsr(html);
    if (tsr) {
      for (let ti = 0; ti < tsr.length; ti++) {
        const obj = tsr[ti];
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;
        if (!Array.isArray(obj.episodes) || !obj.episodes.length) continue;
        const eps = [];
        const seenEp = {};
        for (let ei = 0; ei < obj.episodes.length; ei++) {
          const e = obj.episodes[ei];
          if (!e || typeof e !== "object" || !e.id || seenEp[e.id]) continue;
          seenEp[e.id] = 1;
          eps.push({ id: String(e.id), name: tsrName(e), ep: Number(e.episode) || 0 });
        }
        if (eps.length) {
          eps.sort((a, b) => a.ep - b.ep);
          return eps;
        }
      }
    }
  } catch (e) {
    /* 新数据解析失败：继续旧正则 */
  }

  const at = html.indexOf("episodes:$R[");
  if (at < 0) return [];
  const end = html.indexOf(",moreSeries", at);
  const seg = html.substring(at, end > at ? end : at + 16000);
  const out = [];
  const seen = {};
  const re = /\{id:"(c[a-z0-9]{20,})",name:"([^"]*)",episode:(\d+)/g;
  let m;
  while ((m = re.exec(seg)) !== null) {
    if (seen[m[1]]) continue;
    seen[m[1]] = 1;
    out.push({ id: m[1], name: decodeEntities(m[2]), ep: Number(m[3]) });
  }
  out.sort((a, b) => a.ep - b.ep);
  return out;
}

// ---------------------------------------------------------------- 主体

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

/**
 * 2026-12-12（真机 502）：会话原来存在插件实例上（this.sess），App 请求 /proxy 时实例可能已重建
 * → 取不到 session → 抛异常 → 本地代理 502。改成模块级全局，跨实例存活。
 */
const SESS = (globalThis.__rouSess = globalThis.__rouSess || {});
const SESS_MAX = 24;
const SESS_TTL = 30 * 60 * 1000;

function sessPut(token, rec) {
  SESS[token] = rec;
  const keys = Object.keys(SESS);
  if (keys.length > SESS_MAX) {
    // 按写入时间淘汰最旧的
    keys.sort((a, b) => (SESS[a].ts || 0) - (SESS[b].ts || 0));
    for (const k of keys.slice(0, keys.length - SESS_MAX)) delete SESS[k];
  }
}

function sessGet(token) {
  const s = SESS[token];
  if (!s) return null;
  if (s.ts && Date.now() - s.ts > SESS_TTL) { delete SESS[token]; return null; }
  return s;
}

export default class RouVideo extends Spider {
  init(extend) {
    void extend;
    this.sess = SESS;          // 兼容旧引用，指向同一份全局会话
    this.log("rou.video ready");
  }

  async homeContent(filter) {
    void filter;
    const classes = [
      { type_id: "home", type_name: "推荐", type_flag: "0" },
      { type_id: "latest", type_name: "视频", type_flag: "0" },
      { type_id: "series", type_name: "剧集", type_flag: "0" },
      { type_id: "web", type_name: "网页", type_flag: "1" },
    ];

    const media = [
      { n: "全部", v: "all" },
      { n: "自拍流出", v: "自拍流出" },
      { n: "國產AV", v: "國產AV" },
      { n: "探花", v: "探花" },
      { n: "日本", v: "日本" },
      { n: "麻豆傳媒", v: "麻豆傳媒" },
      { n: "OnlyFans", v: "OnlyFans" },
    ];
    const orders = [
      { n: "最新", v: "createdAt" },
      { n: "最多赞", v: "likeCount" },
      { n: "最多播放", v: "viewCount" },
    ];
    const seriesTags = [
      { n: "全部", v: "" },
      { n: "AI短劇", v: "AI短劇" },
      { n: "現代", v: "現代" },
      { n: "都市", v: "都市" },
      { n: "熟女", v: "熟女" },
      { n: "大男主", v: "大男主" },
      { n: "後宮", v: "後宮" },
      { n: "亂倫", v: "亂倫" },
      { n: "綠帽", v: "綠帽" },
    ];
    const seriesSort = [
      { n: "最新更新", v: "fresh" },
      { n: "最新发布", v: "" },
    ];
    const filters = {
      latest: [
        // 2026-12-15：分類组平铺在筛选条同一行（inline），不再展开占一行
        { key: "media", name: "分類", inline: true, order: 0, value: media },
        { key: "order", role: "sort", name: "排序", value: orders },
      ],
      series: [
        // 2026-12-15：題材组平铺在筛选条同一行（inline），不再组名占一行
        { key: "tag", name: "題材", inline: true, value: seriesTags },
        { key: "sort", role: "sort", name: "排序", value: seriesSort },
      ],
    };
    // 2026-12-16：通配 key —— 抽屉/详情的 t:（标签）等 tid 补回原回退组（latest：分類+排序）
    filters["*"] = filters.latest;
    return { class: classes, filters: filters };
  }

  // 全站标签（/cat 页面里 /t/<name> 链接）
  async loadTags() {
    if (this.tagCache) return this.tagCache;
    const out = [];
    const seen = {};
    try {
      const r = await this.net.req(BASE + "/cat", { headers: headers() });
      if (r && r.code === 200) {
        const re = /\/t\/([^"?#\/]+)/g;
        let m;
        while ((m = re.exec(r.content)) !== null) {
          let t = m[1];
          try {
            t = decodeURIComponent(t);
          } catch (e) {}
          if (!t || seen[t]) continue;
          seen[t] = 1;
          out.push(t);
        }
      }
    } catch (e) {
      this.log("loadTags failed: " + e);
    }
    this.tagCache = out;
    return out;
  }

  async loadCatPage() {
    if (this.catCache) return this.catCache;
    let html = "";
    try {
      const r = await this.net.req(BASE + "/cat", { headers: headers() });
      if (r && r.code === 200) html = r.content;
    } catch (e) {
      this.log("cat failed: " + e);
    }
    this.catCache = parseCatPage(html);
    return this.catCache;
  }

  letterKey(name) {
    const ch = String(name || "").trim().charAt(0).toUpperCase();
    return ch >= "A" && ch <= "Z" ? ch : "#";
  }

  async tagLetters() {
    const tags = await this.loadTags();
    const map = {};
    for (const t of tags) {
      const k = this.letterKey(t);
      (map[k] = map[k] || []).push(t);
    }
    return Object.keys(map)
      .sort()
      .map((k) => ({ key: k, items: map[k] }));
  }

  async categoryContent(tid, pg, filter, extend) {
    void filter;
    const p = Number(pg) || 1;

    if (tid === "web") {
      try {
        openWeb({ url: BASE + "/v" });
      } catch (e) {
        this.log("openWeb failed: " + e);
      }
      return this.page([], 1, 26, 0);
    }

    if (tid === "catf") {
      const cat = await this.loadCatPage();
      const list = [
        { key: "main", name: "主分類", items: cat.main },
        { key: "theme", name: "題材 / 屬性", items: cat.theme },
        { key: "studio", name: "片商", items: cat.studio },
      ].map((g) => ({
        vod_id: "cat:" + g.key,
        vod_name: g.name,
        vod_pic: "",
        vod_remarks: g.items.length + " 个",
        vod_tag: "folder",
      }));
      return this.page(list, 1, Math.max(list.length, 1), Math.max(list.length, 1));
    }

    if (tid.indexOf("cat:") === 0) {
      const key = tid.substring(4);
      const cat = await this.loadCatPage();
      const items = cat[key] || [];
      const list = items.map((t) => ({
        vod_id: "t:" + t.name,
        vod_name: t.label || t.name,
        vod_pic: "",
        vod_remarks: t.count ? t.count + " 部" : "标签",
        vod_tag: "folder",
      }));
      return this.page(list, 1, Math.max(list.length, 1), Math.max(list.length, 1));
    }

    const order = (extend && extend.order) || "createdAt";
    const media = (extend && extend.media) || "all";

    let url = "";
    let kind = "video";
    if (tid === "home") {
      url = BASE + "/home";
    } else if (tid === "latest") {
      const sub = (extend && extend.sub) || "";
      const tag = sub || (media === "all" ? "" : media);
      url =
        tag === ""
          ? BASE + "/v?order=" + order + "&page=" + p
          : BASE + "/t/" + encodeURIComponent(tag) + "?order=" + order + "&page=" + p;
    } else if (tid === "series") {
      const tag = (extend && extend.tag) || "";
      const sort = extend && extend.sort !== undefined ? extend.sort : "fresh";
      const qs = [];
      if (tag) qs.push("tag=" + encodeURIComponent(tag));
      if (sort) qs.push("f=" + sort);
      qs.push("page=" + p);
      url = BASE + "/series?" + qs.join("&");
      kind = "series";
    } else if (tid.indexOf("t:") === 0) {
      url = BASE + "/t/" + encodeURIComponent(tid.substring(2)) + "?order=" + order + "&page=" + p;
    } else {
      return this.page([], p, 26, 0);
    }

    let html = "";
    try {
      const r = await this.net.req(url, { headers: headers() });
      if (r && r.code === 200) html = r.content;
    } catch (e) {
      this.log("category failed: " + e);
    }

    const cards = parseCards(html, kind);
    const pages = tid === "home" ? 1 : Math.max(totalPages(html), p);
    return this.page(cards, p, 26, pages * 26); // 第4参是总条数，pagecount=ceil(total/limit)
  }

  async detailContent(ids) {
    const list = [];
    for (const raw of ids) {
      const key = String(raw).trim();
      const isSeries = key.indexOf("s:") === 0;
      const id = isSeries ? key.substring(2) : key.replace(/^.*\/v\//, "").replace(/[?#].*$/, "");
      const url = BASE + (isSeries ? "/s/" : "/v/") + id;

      let html = "";
      try {
        const r = await this.net.req(url, { headers: headers() });
        if (r && r.code === 200) html = r.content;
      } catch (e) {
        this.log("detail failed: " + e);
      }

      const info = videoObject(html, id) || { name: id, pic: "", desc: "", duration: 0, episodeCount: 0, tags: [] };
      const episodes = episodesOf(html);

      const parts = [];
      if (info.duration) parts.push("时长 " + fmtDur(info.duration));
      if (episodes.length) parts.push("共 " + episodes.length + " 集");
      // 标签做成可点链接：[a=cr:{"id":"t:名字"}/]名字[/a]
      const tagLinks = info.tags
        .map((t) => '[a=cr:{"id":"t:' + t + '"}/]' + t + "[/a]")
        .join(" · ");
      const content = [parts.join(" · "), tagLinks ? "标签：" + tagLinks : "", info.desc]
        .filter(Boolean)
        .join("\n");

      let playUrl;
      if (episodes.length > 0) {
        playUrl = episodes
          .map((e) => "第" + e.ep + "集$" + e.id)
          .join("#");
      } else {
        playUrl = "正片$" + id;
      }

      const related = parseRelated(html);
      for (const r of related) {
        if (r.vod_id === id) continue;
        list.push({
          vod_id: r.vod_id,
          vod_name: r.vod_name,
          vod_pic: r.vod_pic,
          vod_remarks: r.vod_remarks,
          // 2026-12-13：推荐卡第 3/4 行要的上传时间 / 播放量 / 点赞数
          views: r.views || 0,
          rate: r.rate || 0,
          added: r.added || "",
        });
      }

      list.unshift({
        vod_id: key,
        vod_name: info.name,
        vod_pic: info.pic,
        vod_content: content,
        vod_remarks: episodes.length ? "共 " + episodes.length + " 集" : fmtDur(info.duration),
        gallery: false,
        vod_play_from: "rou.video",
        vod_play_url: playUrl,
      });
    }
    return { list: list };
  }

  async action(op, value) {
    void value;
    const s = String(op === undefined || op === null ? "" : op);
    // 2026-12-16：动态筛选（原分类下的子標籤 chips 并进来）
    if (s.indexOf("filters|") === 0) {
      let req = {};
      try { req = JSON.parse(s.substring(8)); } catch (e) { req = {}; }
      const tid = String(req.tid || "");
      const ext = req.extend || {};
      const out = [];
      try {
        const h = await this.homeContent(true);
        const fl = (h && h.filters) || {};
        const st = fl[tid] || fl["*"] || [];
        for (const g of st) out.push(g);
      } catch (e) { }
      const media = String(ext.media || "");     // 没有 subFromTab：只有选了分類才给子標籤
      if (media && media !== "all") {
        const tags = await this.subTags(media);
        if (tags.length) {
          out.push({
            key: "sub", name: "子標籤", inline: true, order: 2,
            value: [{ n: "全部", v: "" }].concat(tags.map((o) => ({ n: o.name, v: o.value }))),
          });
        }
      }
      return out;
    }
    if (s.indexOf("tags|") === 0) {
      const tags = await this.loadTags();
      const groups = {};
      for (const t of tags) {
        const k = this.letterKey(t);
        (groups[k] = groups[k] || []).push({ name: t, id: "t:" + t, count: 0 });
      }
      const list = Object.keys(groups)
        .sort()
        .map((k) => ({ letter: k, items: groups[k] }));
      return { groups: list };
    }
    if (s.indexOf("relv|") === 0) {
      const parts = s.split("|");
      let url = parts.length > 1 ? parts[1] : "";
      if (url && url.indexOf("http") !== 0) url = BASE + "/v/" + url;
      const page = Number(parts.length > 2 ? parts[2] : "1") || 1;
      if (!url || page > 1) return { list: [], page: page, hasMore: false };
      let html = "";
      try {
        const r = await this.net.req(url, { headers: headers(url) });
        if (r && r.code === 200) html = r.content;
      } catch (e) {
        this.log("relv failed: " + e);
      }
      const list = parseRelated(html);
      return { list: list, page: 1, hasMore: false };
    }

    if (s.indexOf("side|") === 0) {
      const cat = await this.loadCatPage();
      const theme = cat.theme.map((t) => ({ name: t.label + " (" + t.count + ")", id: "t:" + t.name }));
      return { groups: [{ name: "熱門題材", items: theme }] };
    }

    return {};
  }

  /** 2026-12-16：某分類下的子標籤（原二级 chips 的逻辑） */
  async subTags(media) {
    let html = "";
    try {
      const r = await this.net.req(BASE + "/t/" + encodeURIComponent(media), { headers: headers() });
      if (r && r.code === 200) html = r.content;
    } catch (e) {
      this.log("sub tags failed: " + e);
    }
    return parseSubTags(html);
  }

  async searchContent(key, quick, pg) {
    void quick;
    const p = Number(pg) || 1;
    const url = BASE + "/search?q=" + encodeURIComponent(String(key || "")) + "&page=" + p;
    let html = "";
    try {
      const r = await this.net.req(url, { headers: headers() });
      if (r && r.code === 200) html = r.content;
    } catch (e) {
      this.log("search failed: " + e);
    }
    const cards = parseCards(html, "video");
    return this.page(cards, p, 26, Math.max(totalPages(html), p));
  }

  // ---------------------------------------------------------------- 取流

  async readAll(stream) {
    const out = [];
    for (;;) {
      const buf = await stream.read(65536);
      if (!buf) break;
      const arr = new Uint8Array(buf);
      for (let i = 0; i < arr.length; i++) out.push(arr[i]);
    }
    try {
      stream.close();
    } catch (e) {}
    return out;
  }

  async readUntilRoUd(stream, limit) {
    const out = [];
    while (out.length < limit) {
      let buf;
      try {
        buf = await stream.read(4096);
      } catch (e) {
        break;
      }
      if (!buf) break;
      const arr = new Uint8Array(buf);
      for (let i = 0; i < arr.length; i++) out.push(arr[i]);
      const h = readRoUdHeader(out);
      if (h) {
        try {
          stream.close();
        } catch (e) {}
        return h;
      }
    }
    try {
      stream.close();
    } catch (e) {}
    return readRoUdHeader(out);
  }

  async playerContent(flag, id, vipFlags) {
    void flag;
    void vipFlags;
    const vid = String(id).replace(/^.*\/v\//, "").replace(/[?#].*$/, "");
    const pageUrl = BASE + "/v/" + vid;

    const r = await this.net.req(pageUrl, { headers: headers() });
    if (!r || r.code !== 200) throw new Error("无法打开详情页");

    const m = r.content.match(/ev:(?:\$\w+\[\d+\]=)?\{d:"([^"]+)",k:(-?\d+)\}/);
    if (!m) throw new Error("找不到播放数据");

    const raw = b64ToBytes(m[1]);
    const key = Number(m[2]);
    let plain = "";
    for (let i = 0; i < raw.length; i++) plain += String.fromCharCode((raw[i] - key) & 0xff);
    const vu = plain.match(/"videoUrl":"([^"]+)"/);
    if (!vu) throw new Error("播放数据解密失败");
    const videoPath = vu[1];

    const r2 = await this.net.req(BASE + videoPath, {
      headers: {
        "User-Agent": UA,
        "Origin": BASE,
        "Referer": pageUrl,
        "Cookie": "ob=1",
      },
      redirect: 0,
    });
    const hd = (r2 && r2.headers) || {};
    let loc = hd.location || hd.Location || "";
    if (!loc) throw new Error("没有拿到签名地址（状态 " + (r2 ? r2.code : "?") + "）");
    if (loc.indexOf("http") !== 0) loc = BASE + loc;

    const st = await this.net.openStream(loc, {
      headers: {
        "User-Agent": UA,
        "Origin": BASE,
        "Referer": BASE + "/",
        "Accept-Encoding": "identity",
      },
    });
    const pngBytes = await this.readAll(st);
    let playlist = decodePngText(pngBytes);
    if (!playlist || playlist.indexOf("#EXTM3U") < 0) throw new Error("播放列表解析失败");

    // 2026-12-12：站点可能返回 master 播放列表（#EXT-X-STREAM-INF 指向子列表）。
    // 子列表同样是 PNG 包裹 → 必须在这里跟进去，否则 App 会把「子列表」当 TS 分片拉，永远起不了首帧。
    let baseForSeg = loc;
    let master = 0;
    if (playlist.indexOf("#EXT-X-STREAM-INF") >= 0) {
      const vline = playlist.split(/\r?\n/).map((x) => x.trim()).find((x) => x && x.charAt(0) !== "#") || "";
      if (vline) {
        const vurl = absUrl(loc, vline);
        const st2 = await this.net.openStream(vurl, {
          headers: { "User-Agent": UA, "Origin": BASE, "Referer": BASE + "/", "Accept-Encoding": "identity" },
        });
        const b2 = await this.readAll(st2);
        const pl2 = decodePngText(b2);
        if (pl2 && pl2.indexOf("#EXTM3U") >= 0) {
          playlist = pl2;
          baseForSeg = vurl;
          master = 1;
        }
      }
    }

    const token = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const segs = [];
    const lines = playlist.split(/\r?\n/);
    const out = [];
    for (const line of lines) {
      const l = line.trim();
      if (!l) continue;
      if (l.charAt(0) === "#") {
        // 密钥/初始化段里的 URI 也要绝对化（App 会直接去拉）
        out.push(l.replace(/URI="([^"]+)"/g, (m0, u) => 'URI="' + absUrl(baseForSeg, u) + '"'));
        continue;
      }
      segs.push(absUrl(baseForSeg, l));
      out.push(this.proxyUrl({ s: token, i: String(segs.length - 1) }));
    }
    sessPut(token, { segs: segs, playlist: out.join("\n"), ts: Date.now() });
    console.log("[rou] play ok parse=1 segs=" + segs.length + " master=" + master + " tok=1 format=hls sessKeys=" + Object.keys(SESS).length);

    const purl = this.proxyUrl({ s: token, m: "1" });
    return {
      parse: 1, // 1 = HLS：由 App 用 HlsMediaSource 加载
      url: purl,
      header: { "User-Agent": UA, "Referer": BASE + "/" },
      // 2026-12-12：数据源类型提示（本地代理 + m3u8 分片）
      format: "hls",
      // 2026-12-12：App 的选档逻辑要读 quality.list，为空时日志是 `listQs=[] cur=0`；
      // 这里给一条 q=720 的同一地址（App 会丢弃 q<=0，所以必须是正数）。
      quality: { current: 720, list: [{ q: 720, url: purl }] },
    };
  }

  async proxy(params) {
    // 2026-12-12：任何情况下都不抛（抛异常 App 就是 502），并打日志便于真机对照
    try {
      const p = params || {};
      const s = String(p.s || "");
      const sess = sessGet(s);
      console.log("[rou] proxy m=" + p.m + " i=" + p.i + " s=" + s.slice(0, 6) + " hit=" + (sess ? 1 : 0) + " keys=" + Object.keys(SESS).length);
      if (!sess) return [404, "text/plain", "no session"];

      if (p.m === "1") return [200, "application/vnd.apple.mpegurl", sess.playlist];

      const idx = Number(p.i);
      const remote = sess.segs[idx];
      if (!remote) return [404, "text/plain", "no segment"];

      const baseHeaders = {
        "User-Agent": UA,
        "Origin": BASE,
        "Referer": BASE + "/",
        "Accept-Encoding": "identity",
      };

      const headStream = await this.net.openStream(remote, {
        headers: Object.assign({}, baseHeaders, { "Range": "bytes=0-65535" }),
      });
      const h = await this.readUntilRoUd(headStream, 65536);
      if (!h) return [404, "text/plain", "no roUd"];
      const start = h.offset + 9;
      const end = h.offset + 8 + h.length - 1;

      const s2 = await this.net.stream(remote, {
        headers: Object.assign({}, baseHeaders, { "Range": "bytes=" + start + "-" + end }),
      });
      if (!s2 || !s2.stream) {
        try {
          s2 && s2.close && s2.close();
        } catch (e) {}
        return [404, "text/plain", "stream failed"];
      }
      return [200, "video/mp2t", s2.stream];
    } catch (e) {
      console.log("[rou] proxy error " + (e && e.message));
      return [502, "text/plain", "proxy error: " + (e && e.message)];
    }
  }
}
