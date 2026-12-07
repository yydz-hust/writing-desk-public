const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomicWrite, readVersion, checkRevision } = require('../lib/storage');
const replacement = require('../lib/replacement');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-revision-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, resolve: file => path.join(root, file) };
}

test('旧窗口不能写入已变更、已删除或被同文异章占用的位置', async t => {
  const { resolve } = await fixture(t);
  const file = resolve('01.md');
  await atomicWrite(file, '同文');
  const original = await readVersion(file);
  await atomicWrite(resolve('02.md'), '同文');
  await fs.rename(file, resolve('03.md'));
  assert.throws(() => checkRevision(null, original.revision), { status: 409 });
  await fs.rename(resolve('02.md'), file);
  const swapped = await readVersion(file);
  assert.throws(() => checkRevision(swapped, original.revision), { status: 409 });
  assert.throws(() => checkRevision(swapped, undefined), { status: 409 });
  checkRevision(await readVersion(resolve('03.md')), original.revision);
});

test('中途失败后重新载入计划，重复提交只替换一次，遇新修改拒绝继续', async t => {
  const { root, resolve } = await fixture(t);
  const files = ['01.md', '02.md'];
  for (const p of files) await atomicWrite(resolve(p), '春');
  const query = { find: '春', replace: '春风' };
  const id = randomUUID();
  const run = () => replacement.replace(root, id, query, async () => files, resolve);
  const rename = fs.rename;
  const fault = t.mock.method(fs, 'rename', async (src, dest) => {
    if (dest === resolve('02.md')) throw new Error('ENOSPC');
    return rename(src, dest);
  });
  await assert.rejects(run, /已完成 1\/2/);
  fault.mock.restore();
  assert.deepEqual(await Promise.all(files.map(p => fs.readFile(resolve(p), 'utf8'))), ['春风', '春']);
  const original = resolve('02-原件');
  await fs.rename(resolve('02.md'), original);
  await atomicWrite(resolve('02.md'), '另写一篇');
  await assert.rejects(run, { status: 409 });
  assert.equal(await fs.readFile(resolve('02.md'), 'utf8'), '另写一篇');
  await fs.rename(original, resolve('02.md'));
  assert.deepEqual(await run(), await run());
  assert.deepEqual(await Promise.all(files.map(p => fs.readFile(resolve(p), 'utf8'))), ['春风', '春风']);
});

test('选章时见到的版本已变化则整次计划不落稿，未选章不参与', async t => {
  const { root, resolve } = await fixture(t);
  const names = ['01.md', '02.md', '03.md'];
  for (const name of names) await atomicWrite(resolve(name), '甲');
  const selected = [names[0], names[2]];
  const revisions = {};
  for (const name of selected) revisions[name] = (await readVersion(resolve(name))).revision;
  const query = { find: '甲', replace: '乙', chapters: selected };
  const id = randomUUID();
  const replace = () => replacement.replace(root, id, query, async () => selected, resolve, revisions);
  await atomicWrite(resolve(names[2]), '甲的新句。');
  await assert.rejects(replace, { status: 409 });
  const contents = () => Promise.all(names.map(name => fs.readFile(resolve(name), 'utf8')));
  assert.deepEqual(await contents(), ['甲', '甲', '甲的新句。']);
  revisions[names[2]] = (await readVersion(resolve(names[2]))).revision;
  assert.equal((await replace()).total, 2);
  assert.deepEqual(await contents(), ['乙', '甲', '乙的新句。']);
});
