'use strict';

/**
 * 版本快照
 *
 * 每次保存前，把「被覆盖掉的旧稿」另存一份到 <根目录>/.versions/ 下。
 * 一个文档一个文件夹，文件名就是时间，永远不覆盖，按名字排序即按时间排序。
 *
 *   .versions/diary__2026__2026-11-11.md/2026-11-11_15-42-03.md
 *
 * 只留最近 40 版，再往前的自动删掉（够用，也不至于把硬盘塞满）。
 */

const fsp = require('node:fs/promises');
const path = require('node:path');

const { atomicWrite } = require('./storage');
const byStamp = (a, b) => a.slice(0, 19).localeCompare(b.slice(0, 19)) || Number(a.slice(20, -3) || 1) - Number(b.slice(20, -3) || 1);
const KEEP = 40;
const NAME_RE = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(-\d+)?\.md$/;

function versionRoot(root) {
  return path.join(root, '.versions');
}

function docDir(root, rel) {
  return path.join(versionRoot(root), rel.replace(/[\\/]/g, '__'));
}

function stamp(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_` +
    `${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function stampToTime(name) {
  const [date, time] = name.replace(/\.md$/, '').split('_');
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm, ss] = time.split('-').map(Number);
  return new Date(y, m - 1, d, hh, mm, ss).getTime();
}

function countWords(md) {
  const body = md.replace(/^#\s+.*$/gm, '');
  const cjk = (body.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) || []).length;
  const latin = (body.match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + latin;
}

/** 把 content 存成这个文档的一个历史版本。与最新一版相同时复用已有快照。 */
async function snapshot(root, rel, content) {
  if (typeof content !== 'string') throw new Error('历史正文格式错误');

  const dir = docDir(root, rel);
  await fsp.mkdir(dir, { recursive: true });

  const names = (await fsp.readdir(dir)).filter(n => NAME_RE.test(n)).sort(byStamp);
  const latest = names.at(-1);
  if (latest && await fsp.readFile(path.join(dir, latest), 'utf8') === content) return null;

  const base = stamp(new Date());
  const sameSecond = names.filter(n => n.startsWith(base));
  const sequence = sameSecond.length ? Number(sameSecond.at(-1).slice(20, -3) || 1) + 1 : 1;
  const name = base + (sequence > 1 ? '-' + sequence : '') + '.md';
  await atomicWrite(path.join(dir, name), content);

  // 超出保留数量的，从最老的开始删
  names.push(name);
  names.sort(byStamp);
  const extra = names.length - KEEP;
  for (let i = 0; i < extra; i++) {
    await fsp.unlink(path.join(dir, names[i])).catch(() => {});
  }

  return name;
}

/** 列出某个文档的历史版本，新的在前 */
async function list(root, rel) {
  const dir = docDir(root, rel);
  let names;
  try {
    names = (await fsp.readdir(dir)).filter(n => NAME_RE.test(n)).sort(byStamp).reverse();
  } catch {
    return [];
  }

  const out = [];
  for (const name of names) {
    const abs = path.join(dir, name);
    try {
      const md = await fsp.readFile(abs, 'utf8');
      const st = await fsp.stat(abs);
      const first = md.split('\n').find(l => l.trim() && !l.startsWith('#')) || '';
      out.push({
        v: name,
        time: stampToTime(name),
        size: st.size,
        words: countWords(md),
        preview: first.replace(/[*_`#>]/g, '').trim().slice(0, 50)
      });
    } catch { /* 单个文件坏了就跳过 */ }
  }
  return out;
}

/** 读某一版的内容 */
async function read(root, rel, v) {
  if (!NAME_RE.test(v)) throw new Error('版本名不对');
  const abs = path.join(docDir(root, rel), v);
  return await fsp.readFile(abs, 'utf8');
}

async function* contents(root, rel) {
  const dir = docDir(root, rel);
  const names = await fsp.readdir(dir).catch(err => { if (err.code === 'ENOENT') return []; throw err; });
  for (const name of names.filter(n => NAME_RE.test(n)).sort((a,b) => b.localeCompare(a, 'en', {numeric:true}))) {
    yield await read(root, rel, name);
  }
}

module.exports = { docDir, snapshot, list, read, countWords, contents };
