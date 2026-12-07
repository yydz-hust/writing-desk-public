'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWrite, digest, readVersion, checkRevision, conflict } = require('./storage');
const { replaceVisible } = require('./manuscript');
const versions = require('./versions');

// Stage complete outputs before publishing the plan. Renaming a staged file
// preserves its revision, so even a crash immediately after rename is resumable.
async function replace(root, id, query, listFiles, resolve, expectedRevisions) {
  if (!/^[a-f0-9-]{36}$/i.test(id || '')) throw new Error('请刷新页面，再发起替换');
  const folder = path.join(root, '.replacements', id);
  const journal = path.join(folder, 'plan.json');
  const key = digest(JSON.stringify(query));
  await fs.mkdir(folder, { recursive: true });
  let plan;
  try {
    plan = JSON.parse(await fs.readFile(journal, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (!plan) {
    const changes = [];
    for (const p of await listFiles()) {
      const current = await readVersion(resolve(p));
      if (expectedRevisions) checkRevision(current, expectedRevisions[p]);
      if (!current) throw conflict('章节已移走，请核对目录');
      const { md, count } = replaceVisible(current.md, query.find, query.replace);
      if (!count) continue;
      const temp = 'chapter-' + changes.length;
      await atomicWrite(path.join(folder, temp), md);
      const target = await readVersion(path.join(folder, temp));
      changes.push({ p, temp, before: current.revision, after: target.revision, count });
    }
    plan = { key, changes };
    await atomicWrite(journal, JSON.stringify(plan));
  }
  if (plan.key !== key) throw conflict('替换条件与原操作不符');
  if (plan.result) return plan.result;
  let completed = 0;
  for (const item of plan.changes) {
    try {
      const dest = resolve(item.p);
      const current = await readVersion(dest);
      if (current?.revision !== item.after) {
        if (current?.revision !== item.before) throw conflict('此章已被另外修改或移动');
        const temp = path.join(folder, item.temp);
        if ((await readVersion(temp))?.revision !== item.after) throw conflict('待写入的版本已变化');
        await versions.snapshot(root, item.p, current.md);
        await fs.rename(temp, dest);
      }
      completed++;
    } catch (err) {
      err.message = '已完成 ' + completed + '/' + plan.changes.length + ' 篇；停在 ' + item.p + '。' + err.message;
      throw err;
    }
  }
  const details = plan.changes.map(({ p, count }) => ({ p, count }));
  const result = { filesChanged: details.length, total: details.reduce((n, item) => n + item.count, 0), details };
  await atomicWrite(journal, JSON.stringify({ key, result }));
  return result;
}

module.exports = { replace };
