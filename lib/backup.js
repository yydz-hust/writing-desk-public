'use strict';

/**
 * 每日备份
 *
 * 把整个写作目录打成一个 zip，放进 <根目录>/backups/。
 * 服务启动时检查一次，之后每 6 小时检查一次；当天已经备份过就跳过。
 *
 * 备份里不含 .versions 和 backups 自己 —— 历史版本和旧备份不该被套娃打包。
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const { zip } = require('./zip');

const { atomicWrite } = require('./storage');
const KEEP = 30;

function backupDir(root) {
  return path.join(root, 'backups');
}

function todayName(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.zip`;
}

function stampName(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_` +
    `${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.zip`;
}

async function collect(dir, base, out) {
  const ents = await fsp.readdir(dir, { withFileTypes: true });
  for (const e of ents) {
    if (e.name === '.versions' || e.name === 'backups' || e.name === '.replacements') continue;
    const rel = base ? base + '/' + e.name : e.name;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      await collect(abs, rel, out);
    } else if (e.name.endsWith('.md') || /^\.trash\/[\w-]+\/\.meta\.json$/.test(rel) ||
        (base === 'assets' && /^[a-f0-9]{64}-\d{1,4}x\d{1,4}\.png$/.test(e.name))) {
      const st = await fsp.stat(abs);
      const data = await fsp.readFile(abs);
      if (data) out.push({ name: rel, data, mtime: st ? st.mtime : new Date() });
    }
  }
}

async function list(root) {
  const dir = backupDir(root);
  let names;
  try {
    names = (await fsp.readdir(dir)).filter(n => n.endsWith('.zip')).sort().reverse();
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const st = await fsp.stat(path.join(dir, name)).catch(() => null);
    if (st) out.push({ name, size: st.size, time: st.mtimeMs });
  }
  return out;
}

/**
 * @param {string} root 写作根目录
 * @param {{force?:boolean}} opts force=true 时即使今天已备份也再打一份（带时分秒）
 */
async function makeBackup(root, opts = {}) {
  const dir = backupDir(root);
  await fsp.mkdir(dir, { recursive: true });

  const name = opts.force ? stampName() : todayName();
  const target = path.join(dir, name);

  if (!opts.force) {
    const exists = await fsp.stat(target).then(() => true).catch(() => false);
    if (exists) {
      const st = await fsp.stat(target);
      return { skipped: true, file: path.join('backups', name), size: st.size };
    }
  }

  const files = [];
  await collect(root, '', files);
  if (!files.length) return { skipped: true, empty: true, file: null };

  const buf = zip(files);
  await atomicWrite(target, buf);
  await prune(root);

  return {
    skipped: false,
    file: path.join('backups', name),
    size: buf.length,
    count: files.length
  };
}

async function prune(root) {
  const items = await list(root);
  for (const old of items.slice(KEEP)) {
    await fsp.unlink(path.join(backupDir(root), old.name)).catch(() => {});
  }
}

module.exports = { makeBackup, list, backupDir };
