'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');

async function atomicWrite(dest, data) {
  const temp = path.join(path.dirname(dest), '.' + path.basename(dest) + '.' + randomUUID() + '.tmp');
  const file = await fs.open(temp, 'wx', 0o600);
  try {
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    await fs.rename(temp, dest);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex');
}

// The file identity stays with a chapter when reordered. Replacing the file
// changes its identity, even when two chapters happen to contain identical text.
async function readVersion(dest) {
  let file;
  try {
    file = await fs.open(dest, 'r');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const md = await file.readFile('utf8');
    const st = await file.stat({ bigint: true });
    const revision = digest([st.dev, st.ino, st.birthtimeNs, st.mtimeNs, digest(md)].join(':'));
    return { md, revision, mtime: Number(st.mtimeNs) / 1e6 };
  } finally {
    await file.close();
  }
}

function conflict(message) {
  return Object.assign(new Error(message), { status: 409 });
}

function checkRevision(current, expected) {
  if (expected === undefined) throw conflict('此页面缺少稿件版本，请先复制未存文字，再刷新页面');
  if ((current?.revision ?? null) !== expected) {
    throw conflict(current ? '稿件已被修改或移动，请保留本窗口草稿并重新打开最新版本' : '稿件已经移走或删除，已阻止写回旧位置');
  }
}

module.exports = { atomicWrite, digest, readVersion, checkRevision, conflict };
