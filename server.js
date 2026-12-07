'use strict';

/**
 * 写作台 · 本地服务
 *
 * 零依赖：只用 Node 内置模块，不需要 npm install。
 * 数据全部是硬盘上的 Markdown 文件，数据库不存在，删掉本程序文字也不会丢。
 *
 *   writing/
 *     diary/2026/2026-11-11.md
 *     works/作品名/01 第一章.md
 *
 * 启动：
 *   node server.js
 *   node server.js --host 0.0.0.0 --pass 你的密码   （手机访问用）
 */

const http = require('node:http');
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { exec } = require('node:child_process');
const versions = require('./lib/versions');
const { atomicWrite, readVersion, checkRevision } = require('./lib/storage');
const replacement = require('./lib/replacement');
const backup = require('./lib/backup');
const docx = require('./lib/docx');
const exporter = require('./lib/export');
const manuscript = require('./lib/manuscript');
const { FONT_FACES, plain, wordCount, balancedLines, imageToken, html: inlineHtml } = require('./public/manuscript');
const pdf = require('./lib/pdf');
const { findFontFile } = require('./lib/fonts');

/* ---------------- 配置 ---------------- */
/** 本机装了哪些字体：读 Windows 字体注册表，只用来给前端标注「未安装」 */
function systemFonts() {
  return new Promise(resolve => {
    if (process.platform !== 'win32') return resolve([]);

    const keys = [
      'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts',
      'HKCU\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'
    ];
    const found = [];
    let left = keys.length;

    for (const key of keys) {
      exec(`reg query "${key}"`, { maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
        if (!err && stdout) {
          for (const line of String(stdout).split(/\r?\n/)) {
            // 形如：    KaiTi (TrueType)    REG_SZ    C:\Windows\Fonts\kaiti.ttf
            const m = line.match(/^\s{2,}(.+?)\s{4,}REG_\w+\s{4,}(.+?)\s*$/);
            if (!m) continue;

            // 名字在，文件没了 —— Windows 常见的残留条目，不能算装了
            const file = m[2].trim().replace(/^"(.*)"$/, '$1');
            const abs = path.isAbsolute(file) ? file : path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts', file);
            if (!fs.existsSync(abs)) continue;

            const name = m[1].replace(/\s*\((TrueType|OpenType|Type 1)\)\s*$/i, '').trim();
            for (const part of name.split('&')) {
              const p = part.trim();
              if (p) found.push(p);
            }
          }
        }
        if (--left === 0) resolve([...new Set(found)]);
      });
    }
  });
}

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const ROOT = path.resolve(
  process.env.WRITING_ROOT || arg('root', path.join(os.homedir(), '写作台公开版'))
);
const PUBLIC = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || arg('port', 7721));
const HOST = process.env.HOST || arg('host', '127.0.0.1');
const PASS = process.env.PASS || arg('pass', '');

// Browser cookies are shared across ports. Keep this instance's login separate.
const sessionToken = PASS ? require('node:crypto').randomBytes(32).toString('hex') : '';
const DIARY_DIR = path.join(ROOT, 'diary');
const WORKS_DIR = path.join(ROOT, 'works');

// 前端会核对这些能力，缺了就直接提示重启，免得改了服务端却还在用旧的
const SERVER_VERSION = 'v34';
const FEATURES = ['seq', 'heads', 'force', 'trash', 'replace', 'rename', 'reorder', 'export', 'work-materials', 'history-moves', 'font-files', 'pdf', 'export-colors', 'export-selected', 'revision-save', 'images', 'image-format', 'paragraph-layout', 'export-body-font', 'rich-links', 'safe-trash-restore', 'replace-selected', 'review-notes'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

// 让那个最小化的控制台窗口有个像样的标题
try { process.title = '写作台'; } catch { /* 无所谓 */ }

/* ---------------- 小工具 ---------------- */
const CN_MONTH = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
const CN_DAY = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十', '三十一'];

function cnDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return `${CN_MONTH[m - 1]}月${CN_DAY[d - 1]}日`;
}

const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 1 → 一，12 → 十二，27 → 二十七 */
function cnNum(n) {
  if (n < 10) return CN_NUM[n];
  if (n === 10) return '十';
  if (n < 20) return '十' + CN_NUM[n - 10];
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return CN_NUM[tens] + '十' + (ones ? CN_NUM[ones] : '');
}

function todayStr() {
  const t = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}

function safePath(rel) {
  const abs = path.resolve(ROOT, rel);
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) throw new Error('路径越界');
  return abs;
}

const countWords = wordCount;

function stripBom(s) {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

async function readText(abs) {
  return stripBom(await fsp.readFile(abs, 'utf8'));
}

/**
 * 给写盘操作加个上限：万一某个目录被系统锁死，writeFile 会一直挂着不返回，
 * 界面就会永远转圈。超时至少能把错误抛回去，让人看见。
 */
function withTimeout(promise, ms, label) {
  let timer;
  const alarm = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + '超时，可能没有写入权限')), ms);
  });
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    alarm
  ]);
}

const W = (promise, label = '写文件') => withTimeout(promise, 12000, label);

async function checkWritable() {
  const probe = path.join(ROOT, '.write-test');
  try {
    await withTimeout(fsp.mkdir(ROOT, { recursive: true }), 8000, '建目录');
    await withTimeout(fsp.writeFile(probe, 'ok', 'utf8'), 8000, '写入');
    await fsp.unlink(probe).catch(() => {});
    return true;
  } catch (err) {
    console.error('');
    console.error('  ✗ 数据目录写不进去：' + ROOT);
    console.error('    原因：' + err.message);
    console.error('    常见于 Windows 的「文档 / 桌面」被安全软件锁住。');
    console.error('    换一个位置再启动，例如：');
    console.error('      node server.js --root "D:\\写作台公开版"');
    console.error('');
    return false;
  }
}

function parseTitle(md) {
  return manuscript.titleOf(md);
}

async function readManuscript(rel) {
  const md = await readText(safePath(rel));
  return manuscript.readable(md, rel, () => versions.contents(ROOT, rel));
}

function previewOf(md) {
  const line = md.split('\n').find(l => {
    const t = l.trim();
    return t && !t.startsWith('#') && !t.startsWith('>') && !t.startsWith('-') && !/^[-*_]{3,}$/.test(t);
  }) || '';
  return plain(line).replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

/** 抽出 ## / ### / #### 这几级，给左栏的「节」和目录用 */
function headingsOf(md, limit = 60) {
  const out = [];
  for (const line of md.split(/\r?\n/)) {
    const m = line.match(/^(#{2,4})\s+(.+)$/);
    if (m) {
      out.push({ lv: m[1].length, text: plain(m[2]).trim().slice(0, 60) });
      if (out.length >= limit) break;
    }
  }
  return out;
}

async function walk(dir, base = '') {
  let out = [];
  let ents;
  try {
    ents = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of ents) {
    if (e.name.startsWith('.')) continue;
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) out = out.concat(await walk(path.join(dir, e.name), rel));
    else if (e.name.endsWith('.md')) out.push(rel);
  }
  return out;
}

/* ---------------- 响应 ---------------- */
function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendText(res, code, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type });
  res.end(text);
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('内容过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new Error('请求格式错误')); }
    });
    req.on('error', reject);
  });
}

/* ---------------- 鉴权（仅当设置了 --pass） ---------------- */
function cookieValue(req, key) {
  const raw = req.headers.cookie || '';
  const hit = raw.split(';').map(s => s.trim()).find(s => s.startsWith(key + '='));
  return hit ? decodeURIComponent(hit.slice(key.length + 1)) : '';
}

function authed(req) {
  if (!PASS) return true;
  return cookieValue(req, 'writing_desk_public') === sessionToken;
}

/* ---------------- 业务 ---------------- */
function isChapter(file) {
  return /^\d+/.test(file) && !/^\d+\s*(人物|灵感)\.md$/i.test(file);
}

function compareWorkFiles(a, b) {
  return Number(isChapter(b)) - Number(isChapter(a)) || a.localeCompare(b, 'zh-Hans-CN', { numeric: true });
}

async function buildTree() {
  const files = await walk(ROOT);
  const diary = [];
  const workMap = new Map();

  for (const rel of files) {
    let md, current;
    try {
      current = await readVersion(safePath(rel));
      md = await manuscript.readable(stripBom(current.md), rel, () => versions.contents(ROOT, rel));
    } catch { continue; }
    const updated = current.mtime;

    const dm = rel.match(/^diary\/(\d{4})\/(\d{4}-\d{2}-\d{2})(?:-(\d+))?\.md$/);
    if (dm) {
      diary.push({
        p: rel, revision: current.revision,
        date: dm[2],
        seq: dm[3] ? Number(dm[3]) : 1,
        title: parseTitle(md) || cnDate(dm[2]),
        preview: previewOf(md),
        words: countWords(md),
        updated
      });
      continue;
    }

    const wm = rel.match(/^works\/([^/]+)\/(.+)$/);
    if (wm) {
      const name = wm[1];
      if (!workMap.has(name)) workMap.set(name, { name, docs: [], materials: [] });
      const work = workMap.get(name);
      const group = isChapter(wm[2]) ? work.docs : work.materials;
      group.push({
        p: rel, revision: current.revision,
        file: wm[2],
        title: parseTitle(md) || wm[2].replace(/\.md$/, ''),
        preview: previewOf(md),
        words: countWords(md),
        updated,
        heads: headingsOf(md)
      });
    }
  }

  // 新的日期在前；同一天内按第几条正序排（第 1 条在上）
  diary.sort((a, b) => b.date.localeCompare(a.date) || (a.seq - b.seq));

  const works = [...workMap.values()].map(w => {
    w.docs.sort((a, b) => compareWorkFiles(a.file, b.file));
    w.materials.sort((a, b) => compareWorkFiles(a.file, b.file));
    w.words = w.docs.reduce((s, d) => s + d.words, 0);
    return w;
  }).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));

  return { diary, works, today: todayStr() };
}

/**
 * 同一天可以有多条日记：
 *   diary/2026/2026-11-11.md      第 1 条
 *   diary/2026/2026-11-11-2.md    第 2 条
 * 如果最新那条还是空白的，就不再新建，直接打开它，免得点一下多一条空稿。
 */
async function createDiary(date, force) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日期格式不对');
  const [y] = date.split('-');
  const dirRel = `diary/${y}`;
  const dirAbs = safePath(dirRel);

  let files = [];
  try { files = await fsp.readdir(dirAbs); } catch { /* 还没建 */ }

  const re = new RegExp('^' + date + '(?:-(\\d+))?\\.md$');
  const seqs = files
    .map(f => {
      const m = f.match(re);
      return m ? (m[1] ? Number(m[1]) : 1) : null;
    })
    .filter(v => v !== null);

  const seq = (seqs.length ? Math.max(...seqs) : 0) + 1;

  // 只有"自动打开今天"这种场景才复用空稿；用户明确点 ＋ 时一律新建
  if (seq > 1 && !force) {
    const lastRel = seq - 1 === 1 ? `${dirRel}/${date}.md` : `${dirRel}/${date}-${seq - 1}.md`;
    try {
      const last = await readText(safePath(lastRel));
      if (!last.replace(/^#.*$/m, '').trim()) return { p: lastRel, created: false, seq: seq - 1 };
    } catch { /* 读不到就当没有 */ }
  }

  const fileRel = seq === 1 ? `${dirRel}/${date}.md` : `${dirRel}/${date}-${seq}.md`;
  const title = seq === 1 ? cnDate(date) : `${cnDate(date)} · 其${cnNum(seq)}`;

  await W(fsp.mkdir(dirAbs, { recursive: true }), '建目录');
  await atomicWrite(safePath(fileRel), `# ${title}\n\n`);
  return { p: fileRel, created: true, seq };
}

/** 删除不是真删：整份挪进 .trash/时间戳/ 下面，随时能捞回来 */
function trashDir() {
  return path.join(ROOT, '.trash');
}

async function toTrash(abs, rel) {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;

  const name = path.basename(abs);
  const meta = { rel: String(rel).replace(/\\/g, '/'), name, time: Date.now(), kind: 'doc' };
  if ((await fsp.stat(abs)).isDirectory()) meta.kind = 'work';
  await fsp.mkdir(trashDir(), { recursive: true });
  const dir = await fsp.mkdtemp(path.join(trashDir(), base + '-'));
  const stamp = path.basename(dir);
  try {
    await atomicWrite(path.join(dir, '.meta.json'), JSON.stringify(meta));
    await W(fsp.rename(abs, path.join(dir, name)), '移入回收站');
  } catch (err) {
    await fsp.rm(path.join(dir, '.meta.json'), { force: true });
    await fsp.rmdir(dir);
    throw err;
  }
  return stamp;
}

async function listTrash() {
  let ents;
  try {
    ents = await fsp.readdir(trashDir(), { withFileTypes: true });
  } catch {
    return [];
  }

  const out = [];
  for (const e of ents) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const dir = path.join(trashDir(), e.name);

    let meta = null;
    try { meta = JSON.parse(await fsp.readFile(path.join(dir, '.meta.json'), 'utf8')); } catch { /* 旧格式 */ }

    if (meta) {
      let size = 0;
      let count = 0;
      for (const f of await walk(dir)) {
        const st = await fsp.stat(path.join(dir, f)).catch(() => null);
        if (st) { size += st.size; count++; }
      }
      out.push({ id: e.name, rel: meta.rel, name: meta.name, kind: meta.kind, time: meta.time, size, count });
    } else {
      // 旧布局：.trash/<时间戳>/<原始相对路径>
      for (const f of await walk(dir)) {
        const rel = f.replace(/\\/g, '/');
        const st = await fsp.stat(path.join(dir, f)).catch(() => null);
        const target = legacyTrashTarget(rel);
        out.push({
          id: e.name + '::' + rel,
          rel: target || rel,
          manual: !target,
          name: path.basename(rel),
          kind: 'doc',
          time: 0,
          size: st ? st.size : 0,
          count: 1
        });
      }
    }
  }

  return out.sort((a, b) => (b.time || 0) - (a.time || 0));
}

async function ensureFree(dest) {
  const exists = await fsp.stat(dest).then(() => true).catch(() => false);
  if (exists) throw new Error('原位置已经有同名的了，先挪开再恢复');
}

function legacyTrashTarget(rel) {
  if (/^(?:works\/[^/]+\/[^/]+|diary\/\d{4}\/\d{4}-\d\d-\d\d(?:-\d+)?)\.md$/.test(rel)) return rel;
  const diary = /^((\d{4})-\d\d-\d\d(?:-\d+)?\.md)$/.exec(rel);
  if (diary) return 'diary/' + diary[2] + '/' + diary[1];
  if (/^[^/]+\/[^/]+\.md$/.test(rel)) return 'works/' + rel;
  return null;
}

async function legacyTrashFile(id) {
  const [stamp, rel, extra] = String(id).split('::');
  if (!/^[\w-]+$/.test(stamp) || !rel || extra !== undefined ||
      rel.split('/').some(part => !part || part.startsWith('.') || /[\\:]/.test(part))) throw new Error('编号不对');
  const dir = path.join(trashDir(), stamp);
  if (!(await walk(dir)).includes(rel)) throw new Error('回收站中没有这一项');
  return { dir, rel, src: path.join(dir, rel) };
}

async function pruneEmptyTrashDirs(item) {
  let folder = path.dirname(item.src);
  while (true) {
    try { await fsp.rmdir(folder); }
    catch (err) { if (['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(err.code)) return; throw err; }
    if (folder === item.dir) return;
    folder = path.dirname(folder);
  }
}

async function restoreTrash(id) {
  const root = trashDir();

  if (String(id).includes('::')) {
    const item = await legacyTrashFile(id);
    const rel = legacyTrashTarget(item.rel);
    if (!rel) throw new Error('旧备份没有原位置记录，请保留原 ZIP 并手动找回此稿');
    const dest = safePath(rel);
    await ensureFree(dest);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await W(fsp.rename(item.src, dest), '恢复');
    await pruneEmptyTrashDirs(item);
    return { rel };
  }

  if (!/^[\w-]+$/.test(String(id))) throw new Error('编号不对');
  const dir = path.join(root, String(id));
  const meta = JSON.parse(await fsp.readFile(path.join(dir, '.meta.json'), 'utf8'));
  const dest = safePath(meta.rel);
  await ensureFree(dest);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await W(fsp.rename(path.join(dir, meta.name), dest), '恢复');
  await fsp.unlink(path.join(dir, '.meta.json'));
  await fsp.rmdir(dir).catch(err => { if (err.code !== 'ENOTEMPTY' && err.code !== 'EEXIST') throw err; });
  return { rel: meta.rel };
}

async function deleteTrash(id) {
  const root = trashDir();
  if (String(id).includes('::')) {
    const item = await legacyTrashFile(id);
    await W(fsp.unlink(item.src), '彻底删除');
    await pruneEmptyTrashDirs(item);
    return { ok: true };
  }
  if (!/^[\w-]+$/.test(String(id))) throw new Error('编号不对');
  await W(fsp.rm(path.join(root, String(id)), { recursive: true, force: true }), '彻底删除');
  return { ok: true };
}

async function saveManuscript(rel, md, revision) {
  const abs = safePath(rel);
  const current = await readVersion(abs);
  checkRevision(current, revision);
  if (current?.md !== md) {
    if (current) await versions.snapshot(ROOT, rel, current.md);
    await atomicWrite(abs, md);
  }
  const result = await readVersion(abs);
  return { ok: true, revision: result.revision, mtime: result.mtime, words: countWords(md) };
}

// Stage both manuscripts and their existing snapshot directories before swapping names.
async function moveFiles(moves) {
  const staged = [];
  const done = [];
  try {
    for (const [from, to] of moves) {
      const temp = path.join(path.dirname(from), '.move-' + require('node:crypto').randomUUID());
      await fsp.rename(from, temp);
      staged.push({ from, temp, to });
    }
    for (const item of staged) {
      await ensureFree(item.to);
      await fsp.rename(item.temp, item.to);
      done.push(item);
    }
  } catch (err) {
    for (const item of done.reverse()) await fsp.rename(item.to, item.temp);
    for (const item of staged.reverse()) await fsp.rename(item.temp, item.from);
    throw err;
  }
}

async function historyMoves(paths) {
  const moves = [];
  const targets = [];
  for (const [from, to] of paths) {
    const source = versions.docDir(ROOT, from);
    const dest = versions.docDir(ROOT, to);
    targets.push(dest);
    const exists = await fsp.stat(source).catch(err => {
      if (err.code !== 'ENOENT') throw err;
    });
    if (exists) moves.push([source, dest]);
  }
  // An unrelated archive at a destination must never become this manuscript's history.
  const sources = new Set(moves.map(([source]) => source.toLowerCase()));
  for (const dest of targets) {
    if (!sources.has(dest.toLowerCase())) await ensureFree(dest);
  }
  return moves;
}

async function reorderWork(work, order, revisions) {
  const dir = safePath('works/' + work);
  const chapters = (await fsp.readdir(dir)).filter(f => f.endsWith('.md') && isChapter(f));
  const names = order.map(p => path.basename(p)).filter(isChapter);
  if (names.length !== chapters.length || new Set(names).size !== names.length ||
      names.some(name => !chapters.includes(name))) throw new Error('章节列表已变化，请刷新再排序');
  for (const name of names) {
    const rel = 'works/' + work + '/' + name;
    checkRevision(await readVersion(safePath(rel)), revisions?.[rel]);
  }
  const paths = [];
  names.forEach((name, i) => {
    const next = String(i + 1).padStart(2, '0') + ' ' + name.replace(/^\d+\s*/, '');
    if (name !== next) paths.push(['works/' + work + '/' + name, 'works/' + work + '/' + next]);
  });
  const moves = paths.map(([from, to]) => [safePath(from), safePath(to)]);
  await moveFiles(moves.concat(await historyMoves(paths)));
  return { ok: true, count: names.length, paths: Object.fromEntries(paths) };
}

async function createWork(name) {
  const clean = String(name || '').trim().replace(/[\\/:*?"<>|]/g, '').slice(0, 40);
  if (!clean) throw new Error('作品名不能为空');
  const rel = `works/${clean}/01 第一章.md`;
  const abs = safePath(rel);
  await W(fsp.mkdir(path.dirname(abs), { recursive: true }), '建目录');

  let created = false;
  try { await fsp.access(abs); }
  catch {
    await atomicWrite(abs, `# 第一章\n\n`);
    created = true;
  }
  return { p: rel, work: clean, created };
}

async function createChapter(work, force) {
  const dirRel = `works/${work}`;
  const abs = safePath(dirRel);
  let files;
  try { files = await fsp.readdir(abs); } catch { throw new Error('找不到这部作品'); }

  files = files.filter(f => f.endsWith('.md') && isChapter(f));
  const nums = files
    .map(f => (f.match(/^(\d+)/) || [])[1])
    .filter(Boolean)
    .map(Number);
  const maxNum = nums.length ? Math.max(...nums) : 0;

  // 同上：明确点「＋ 新章」时一定新建
  if (maxNum > 0 && !force) {
    const lastFile = files.find(f => Number((f.match(/^(\d+)/) || [])[1]) === maxNum);
    if (lastFile) {
      try {
        const last = await readText(safePath(`${dirRel}/${lastFile}`));
        if (!last.replace(/^#.*$/m, '').trim()) return { p: `${dirRel}/${lastFile}`, created: false };
      } catch { /* 忽略 */ }
    }
  }

  const next = String(maxNum + 1).padStart(2, '0');
  const rel = `${dirRel}/${next} 新章.md`;
  await atomicWrite(safePath(rel), `# 第${cnNum(Number(next))}章\n\n`);
  return { p: rel, created: true };
}

async function search(q) {
  const needle = String(q || '').trim().toLowerCase();
  if (!needle) return [];
  const files = await walk(ROOT);
  const hits = [];

  for (const rel of files) {
    let md;
    try { md = await readText(path.join(ROOT, rel)); } catch { continue; }
    const lines = balancedLines(md).map(line => plain(line.replace(/^(?:#{1,4}\s+|>\s?|[-*]\s+|\d+\.\s+)/, '')));
    const line = lines.find(text => text.toLowerCase().includes(needle));
    if (line === undefined) continue;
    const idx = line.toLowerCase().indexOf(needle);
    const start = Math.max(0, idx - 28);
    hits.push({
      p: rel,
      title: parseTitle(md) || path.basename(rel, '.md'),
      snippet: line.slice(start, idx + needle.length + 48)
    });
    if (hits.length >= 60) break;
  }
  return hits;
}

/* ---------------- 路由 ---------------- */
async function handleApi(req, res, u) {
  const route = u.pathname.slice(4); // 去掉 /api

  if (route === '/login' && req.method === 'POST') {
    const body = req.parsedBody;
    if (PASS && body.pass === PASS) {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Set-Cookie': `writing_desk_public=${sessionToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`
      });
      res.end(JSON.stringify({ ok: true }));
    } else {
      sendJSON(res, 401, { ok: false, error: '密码不对' });
    }
    return true;
  }

  if (!authed(req)) { sendJSON(res, 401, { ok: false, error: '需要密码' }); return true; }

  if (route === '/image' && req.method === 'POST') {
    const encoded = req.parsedBody?.data;
    if (typeof encoded !== 'string' || encoded.length > 3000000) throw new Error('图片过大');
    const png = Buffer.from(encoded, 'base64');
    if (png.length < 33 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
        png.toString('ascii', 12, 16) !== 'IHDR') throw new Error('图片格式不符');
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
    if (!width || !height || Math.max(width, height) > 1600) throw new Error('图片尺寸不符');
    const hash = require('node:crypto').createHash('sha256').update(png).digest('hex');
    const id = hash + '-' + width + 'x' + height + '.png';
    await fsp.mkdir(path.join(ROOT, 'assets'), { recursive: true });
    await atomicWrite(path.join(ROOT, 'assets', id), png);
    sendJSON(res, 200, { id });
    return true;
  }
  if (/^\/image\/[a-f0-9]{64}-\d{1,4}x\d{1,4}\.png$/.test(route) && req.method === 'GET') {
    const image = await fsp.readFile(path.join(ROOT, 'assets', path.basename(route)));
    res.writeHead(200, { 'Content-Type': 'image/png', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
    res.end(image);
    return true;
  }

  if (route === '/tree' && req.method === 'GET') {
    sendJSON(res, 200, await buildTree());
    return true;
  }

  if (route === '/doc' && req.method === 'GET') {
    const rel = u.searchParams.get('p') || '';
    const current = await readVersion(safePath(rel));
    if (current) {
      const md = await manuscript.readable(stripBom(current.md), rel, () => versions.contents(ROOT, rel));
      sendJSON(res, 200, { ...current, md, p: rel });
    } else {
      sendJSON(res, 404, { ok: false, error: '找不到这篇' });
    }
    return true;
  }

  if (route === '/review-notes' && req.method === 'PUT') {
    const { p, md, revision } = req.parsedBody;
    const workNotes = /^works\/[^/\\]+\/\.读稿批注\.md$/;
    const diaryNotes = /^diary\/\d{4}\/\.\d{4}-\d{2}-\d{2}(?:-\d+)?\.md\.批注\.md$/;
    if ((!workNotes.test(p) && !diaryNotes.test(p)) || !Array.isArray(JSON.parse(md))) throw new Error('批注文件格式错误');
    sendJSON(res, 200, await saveManuscript(p, md, revision));
    return true;
  }

  if (route === '/doc' && (req.method === 'PUT' || req.method === 'POST')) {
    const body = req.parsedBody;
    if (typeof body.md !== 'string') throw new Error('正文格式错误');
    sendJSON(res, 200, await saveManuscript(body.p, body.md, body.revision));
    return true;
  }

  if (route === '/versions' && req.method === 'GET') {
    const rel = u.searchParams.get('p') || '';
    safePath(rel);
    sendJSON(res, 200, { versions: await versions.list(ROOT, rel) });
    return true;
  }

  if (route === '/version' && req.method === 'GET') {
    const rel = u.searchParams.get('p') || '';
    safePath(rel);
    try {
      const md = await versions.read(ROOT, rel, u.searchParams.get('v') || '');
      sendJSON(res, 200, { md });
    } catch {
      sendJSON(res, 404, { ok: false, error: '找不到这个版本' });
    }
    return true;
  }

  if (route === '/restore' && req.method === 'POST') {
    const body = req.parsedBody;
    const rel = body.p || '';
    const md = await versions.read(ROOT, rel, body.v || '');
    const saved = await saveManuscript(rel, md, body.revision);
    sendJSON(res, 200, { ...saved, md });
    return true;
  }

  if ((route === '/replace' || route === '/replace-selected') && req.method === 'POST') {
    const body = req.parsedBody;
    if (!body.find) throw new Error('要查找的内容不能为空');
    const query = { find: body.find, replace: body.replace ?? '', p: body.p || null, work: body.work || null };
    if (route === '/replace-selected') {
      if (!query.work || query.p || !body.revisions || !Array.isArray(body.chapters) || !body.chapters.length ||
          new Set(body.chapters).size !== body.chapters.length) throw new Error('请重新选择章节');
      query.chapters = body.chapters;
    }
    const files = async () => {
      if (query.p) return [query.p];
      if (!query.work) return walk(ROOT);
      const dir = safePath('works/' + query.work);
      const chapters = (await fsp.readdir(dir)).filter(f => f.endsWith('.md') && isChapter(f))
        .sort(compareWorkFiles).map(f => 'works/' + query.work + '/' + f);
      if (!query.chapters) return chapters;
      for (const selected of query.chapters) {
        if (!chapters.includes(selected)) throw new Error('章节已变化，请重新选择');
      }
      return query.chapters;
    };
    const expected = query.chapters || query.p ? body.revisions : null;
    sendJSON(res, 200, await replacement.replace(ROOT, body.id, query, files, safePath, expected));
    return true;
  }

  if (route === '/trash' && req.method === 'GET') {
    sendJSON(res, 200, { items: await listTrash() });
    return true;
  }

  if (route === '/trash/restore' && req.method === 'POST') {
    const body = req.parsedBody;
    sendJSON(res, 200, await restoreTrash(body.id));
    return true;
  }

  if (route === '/trash/delete' && req.method === 'POST') {
    const body = req.parsedBody;
    sendJSON(res, 200, await deleteTrash(body.id));
    return true;
  }

  if (route === '/rename' && req.method === 'POST') {
    const body = req.parsedBody;
    const rel = body.p || '';
    const title = String(body.title || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!title) throw new Error('标题不能为空');

    const current = await readVersion(safePath(rel));
    checkRevision(current, body.revision);
    const md = current.md;
    const next = /^#\s/m.test(md)
      ? md.replace(/^#\s.*$/m, '# ' + title)
      : '# ' + title + '\n\n' + md;

    const saved = await saveManuscript(rel, next, body.revision);
    sendJSON(res, 200, { ...saved, title });
    return true;
  }

  if (route === '/rename-work' && req.method === 'POST') {
    const body = req.parsedBody;
    const name = String(body.name || '');
    const to = String(body.to || '').trim().replace(/[\\/:*?"<>|]/g, '').slice(0, 40);
    if (!to) throw new Error('新名字不能为空');
    if (to === name) { sendJSON(res, 200, { ok: true, name: to }); return true; }

    const src = safePath(`works/${name}`);
    const dest = safePath(`works/${to}`);
    await ensureFree(dest);
    const paths = (await walk(src)).map(file => ['works/' + name + '/' + file, 'works/' + to + '/' + file]);
    await moveFiles([[src, dest], ...await historyMoves(paths)]);
    sendJSON(res, 200, { ok: true, name: to });
    return true;
  }

  if (route === '/reorder' && req.method === 'POST') {
    const body = req.parsedBody;
    sendJSON(res, 200, await reorderWork(body.work, body.order || [], body.revisions));
    return true;
  }

  const selectedExport = route === '/export-selected' && req.method === 'POST';
  if (selectedExport || (route === '/export' && req.method === 'GET')) {
    const selection = selectedExport ? req.parsedBody : null;
    const p = selectedExport ? null : u.searchParams.get('p');
    const work = selectedExport ? selection.work : u.searchParams.get('work');
    const fmt = (u.searchParams.get('format') || 'md').toLowerCase();

    const layout = u.searchParams.get('layout') === 'manuscript' ? 'manuscript' : 'standard';
    const fontKey = u.searchParams.get('font');
    const font = Object.hasOwn(FONT_FACES, fontKey) ? fontKey : 'song';
    const parts = [];
    let name = '导出';

    if (p) {
      const md = await readManuscript(p);
      const file = path.basename(p);
      let base = 0;
      if (p.startsWith('works/') && isChapter(file)) {
        const files = (await fsp.readdir(path.dirname(safePath(p)))).filter(f => f.endsWith('.md') && isChapter(f)).sort(compareWorkFiles);
        base = files.indexOf(file) + 1;
      }
      parts.push({ title: parseTitle(md) || path.basename(p, '.md'), md, base });
      name = parts[0].title;
    } else if (work) {
      const dirAbs = safePath(`works/${work}`);
      const files = (await fsp.readdir(dirAbs))
        .filter(f => !f.startsWith('.') && f.endsWith('.md') && (isChapter(f) || u.searchParams.get('materials') === '1'))
        .sort(compareWorkFiles);
      const chapters = files.filter(isChapter);
      const selected = selectedExport ? new Set(selection.chapters) : null;
      if (selected && (!Array.isArray(selection.chapters) || !selected.size ||
          [...selected].some(file => !chapters.includes(file)))) throw new Error('章节已变化，请重新选择');
      for (const f of files) {
        if (selected && !selected.has(f)) continue;
        const md = await readManuscript(`works/${work}/${f}`);
        parts.push({ title: parseTitle(md) || path.basename(f, '.md'), md, base: chapters.indexOf(f) + 1 });
      }
      name = selected ? work + '（选章）' : work;
    } else {
      throw new Error('没说要导出什么');
    }

    if (!parts.length) throw new Error('没有内容可导出');
    const safeName = String(name).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);

    if (['docx','html','pdf','md'].includes(fmt)) {
      const images = new Map();
      for (const part of parts) {
        for (const match of part.md.matchAll(imageToken)) {
          const id = match[1];
          if (!images.has(id)) images.set(id, await fsp.readFile(path.join(ROOT, 'assets', id)));
        }
        part.images = images;
      }
    }
    if (fmt === 'pdf') {
      // 文稿已在队列中读成快照，排版时让其他稿件继续保存。
      sendPdf(parts, safeName, res, layout, font);
      return true;
    }

    if (fmt === 'docx') {
      const buf = docx.build(parts, layout, font);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Disposition': `attachment; filename="export.docx"; filename*=UTF-8''${encodeURIComponent(safeName + '.docx')}`,
        'Content-Length': buf.length
      });
      res.end(buf);
      return true;
    }

    if (fmt === 'html' || fmt === 'txt') {
      const text = fmt === 'html' ? exporter.toHtml(parts, name, layout, font) : exporter.toText(parts);
      const buf = Buffer.from(text, 'utf8');
      const ext = fmt === 'html' ? 'html' : 'txt';
      const type = fmt === 'html' ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8';
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Disposition': `attachment; filename="export.${ext}"; filename*=UTF-8''${encodeURIComponent(safeName + '.' + ext)}`,
        'Content-Length': buf.length
      });
      res.end(buf);
      return true;
    }

    const text = parts.map(x => String(x.md).replace(imageToken, (token, id, scale) => scale ? inlineHtml(token, x.images) : '![图片](data:image/png;base64,' + x.images.get(id).toString('base64') + ')').replace(/\r?\n$/, '')).join('\n\n---\n\n') + '\n';
    const buf = Buffer.from(text, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="export.md"; filename*=UTF-8''${encodeURIComponent(safeName + '.md')}`,
      'Content-Length': buf.length
    });
    res.end(buf);
    return true;
  }

  // Only allowlisted fonts may be served from the Windows font directories.
  if (route.startsWith('/font-file/') && req.method === 'GET') {
    const file = findFontFile(route.slice('/font-file/'.length));
    if (file) {
      const stat = await fsp.stat(file);
      res.writeHead(200, {
        'Content-Type': file.endsWith('.otf') ? 'font/otf' : 'font/ttf',
        'Cache-Control': 'private, max-age=86400', 'Content-Length': stat.size
      });
      const stream = fs.createReadStream(file);
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
      return true;
    }
    sendJSON(res, 404, { error: '没有找到该字体文件' });
    return true;
  }

  if (route === '/fonts' && req.method === 'GET') {
    const families = await systemFonts();
    sendJSON(res, 200, { families });
    return true;
  }

  if (route === '/status' && req.method === 'GET') {    const backups = await backup.list(ROOT);    sendJSON(res, 200, {
      root: ROOT,
      version: SERVER_VERSION,
      features: FEATURES,
      backupCount: backups.length,
      lastBackup: backups[0] ? { name: backups[0].name, size: backups[0].size, time: backups[0].time } : null
    });
    return true;
  }

  if (route === '/backup' && req.method === 'POST') {
    sendJSON(res, 200, await backup.makeBackup(ROOT, { force: true }));
    return true;
  }

  if (route === '/diary' && req.method === 'POST') {
    const body = req.parsedBody;
    sendJSON(res, 200, await createDiary(body.date || todayStr(), !!body.force));
    return true;
  }

  if (route === '/work' && req.method === 'POST') {
    const body = req.parsedBody;
    sendJSON(res, 200, await createWork(body.name));
    return true;
  }

  if (route === '/chapter' && req.method === 'POST') {
    const body = req.parsedBody;
    sendJSON(res, 200, await createChapter(body.work, !!body.force));
    return true;
  }

  // 删除 = 挪进 .trash，不真删
  if (route === '/doc' && req.method === 'DELETE') {
    const body = req.parsedBody;
    const rel = body.p || '';
    const abs = safePath(rel);
    checkRevision(await readVersion(abs), body.revision);
    await toTrash(abs, rel);
    sendJSON(res, 200, { ok: true });
    return true;
  }

  if (route === '/work' && req.method === 'DELETE') {
    const body = req.parsedBody;
    const name = String(body.name || '');
    if (!name) throw new Error('作品名不能为空');
    const rel = `works/${name}`;
    const abs = safePath(rel);
    await toTrash(abs, rel);
    sendJSON(res, 200, { ok: true });
    return true;
  }

  if (route === '/search' && req.method === 'GET') {
    sendJSON(res, 200, { hits: await search(u.searchParams.get('q')) });
    return true;
  }

  sendJSON(res, 404, { ok: false, error: '没有这个接口' });
  return true;
}

async function sendPdf(parts, name, res, layout, font) {
  try {
    const buf = await pdf.build(parts, name, layout, font);
    if (res.destroyed) return;
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="export.pdf"; filename*=UTF-8''${encodeURIComponent(name + '.pdf')}`,
      'Content-Length': buf.length
    });
    res.end(buf);
  } catch (err) {
    if (!res.destroyed) sendJSON(res, err.status || 500, { ok: false, error: err.message });
  }
}

async function serveStatic(req, res, u) {
  let rel = decodeURIComponent(u.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';

  if (PASS && !authed(req)) {
    sendText(res, 200, LOGIN_HTML, MIME['.html']);
    return;
  }

  const abs = path.join(PUBLIC, rel);
  if (!abs.startsWith(PUBLIC + path.sep)) { sendText(res, 403, '禁止访问'); return; }

  try {
    const buf = await fsp.readFile(abs);
    const ext = path.extname(abs).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=60'
    });
    res.end(buf);
  } catch {
    // 前端是单页应用，未知路径回落到 index.html
    try {
      const buf = await fsp.readFile(path.join(PUBLIC, 'index.html'));
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
      res.end(buf);
    } catch {
      sendText(res, 404, '页面不存在');
    }
  }
}

const LOGIN_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>写作台 · 请输入密码</title>
<style>
  body{margin:0;height:100dvh;display:grid;place-items:center;background:#f6f1e6;color:#2b241b;
       font-family:"Songti SC","STSong","SimSun",serif}
  .box{text-align:center;padding:40px 32px;border:1px solid #ddd2bd;background:#fbf7ee;min-width:280px}
  h1{font-size:18px;letter-spacing:.3em;font-weight:400;margin:0 0 28px}
  input{width:100%;padding:10px;border:1px solid #ddd2bd;background:#fffdf8;font-size:15px;
        text-align:center;letter-spacing:.2em;outline:none;font-family:inherit}
  input:focus{border-color:#9b2d22}
  button{margin-top:16px;width:100%;padding:10px;border:0;background:#9b2d22;color:#fbf7ee;
         font-size:14px;letter-spacing:.2em;cursor:pointer;font-family:inherit}
  .err{color:#9b2d22;font-size:12px;height:16px;margin-top:10px;letter-spacing:.1em}
</style></head><body>
<div class="box">
  <h1>写 作 台</h1>
  <form id="f">
    <input id="p" type="password" placeholder="密码" autocomplete="current-password" autofocus>
    <button type="submit">进 入</button>
  </form>
  <div class="err" id="e"></div>
</div>
<script>
document.getElementById('f').addEventListener('submit', async ev => {
  ev.preventDefault();
  const r = await fetch('/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pass: document.getElementById('p').value })
  });
  if (r.ok) location.reload();
  else document.getElementById('e').textContent = '密码不对';
});
</script></body></html>`;

/* ---------------- 启动 ---------------- */
async function main() {
  const writable = await checkWritable();
  if (writable) {
    await fsp.mkdir(DIARY_DIR, { recursive: true }).catch(() => {});
    await fsp.mkdir(WORKS_DIR, { recursive: true }).catch(() => {});
  }

  let apiQueue = Promise.resolve();
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
    try {
      if (u.pathname.startsWith('/api/')) {
        // Consume the body while the request is live, before waiting for disk operations.
        if (['POST', 'PUT', 'DELETE'].includes(req.method)) req.parsedBody = await readBody(req);
        const operation = apiQueue.then(() => handleApi(req, res, u));
        apiQueue = operation.catch(() => {});
        await operation;
      } else {
        await serveStatic(req, res, u);
      }
    } catch (err) {
      if (!res.headersSent) sendJSON(res, err.status || 500, { ok: false, error: err.message });
      else res.end();
    }
  });

  server.listen(PORT, HOST, () => {
    console.log('');
    console.log('  写作台已启动');
    console.log('  数据目录  ' + ROOT);
    console.log('');
    if (HOST === '127.0.0.1') {
      console.log('  本机访问  http://127.0.0.1:' + PORT);
    } else {
      console.log('  本机访问  http://127.0.0.1:' + PORT);
      for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
        for (const a of addrs || []) {
          if (a.family === 'IPv4' && !a.internal) {
            console.log('  手机访问  http://' + a.address + ':' + PORT + '   (' + name + ')');
          }
        }
      }
      if (!PASS) console.log('\n  提醒：当前没有设置密码，同一网络内任何人都能打开你的日记。');
    }
    console.log('');
    console.log('  按 Ctrl+C 停止');
    console.log('');

    // 启动 8 秒后备份一次，之后每 6 小时看一眼（当天备过就跳过）
    const runBackup = () => {
      const operation = apiQueue.then(() => backup.makeBackup(ROOT));
      apiQueue = operation.catch(() => {});
      operation.then(r => {
        if (!r || r.skipped) return;
        console.log('  已备份  ' + r.file + '  (' + (r.size / 1024).toFixed(1) + ' KB, ' + r.count + ' 个文件)');
      }).catch(err => console.error('  备份失败：' + err.message));
    };
    setTimeout(runBackup, 8000);
    setInterval(runBackup, 6 * 60 * 60 * 1000).unref();

    if (process.argv.includes('--open')) {
      const url = HOST === '127.0.0.1' ? `http://127.0.0.1:${PORT}` : `http://127.0.0.1:${PORT}`;
      exec(`cmd /c start "" "${url}"`);
    }
  });
}

main();
