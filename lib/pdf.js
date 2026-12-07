'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { toHtml } = require('./export');

const { FONT_FACES } = require('../public/manuscript');
const { findFontFile } = require('./fonts');

const run = promisify(execFile);

async function findBrowser() {
  for (const vendor of ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']) {
    for (const base of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
      if (!base) continue;
      const exe = path.join(base, vendor);
      try { await fs.access(exe); return exe; } catch { /* 检查下一个安装位置 */ }
    }
  }
  throw new Error('PDF 导出需要本机安装 Microsoft Edge 或 Google Chrome');
}

async function printFaces(parts, font) {
  const rules = [];
  for (const [key, names] of Object.entries(FONT_FACES)) {
    const alias = 'WritingDesk-' + key;
    if (font !== key && !parts.some(part => part.md?.includes(alias))) continue;
    const sources = names.map(name => 'local("' + name + '")');
    const file = findFontFile(key);
    if (file) {
      const data = await fs.readFile(file);
      const type = path.extname(file).slice(1);
      sources.push('url("data:font/' + type + ';base64,' + data.toString('base64') + '")');
    }
    rules.push('@font-face{font-family:"' + alias + '";src:' + sources.join(',') + '}');
  }
  return rules.join('\n');
}

async function build(parts, title, layout, font = 'song') {
  const browser = await findBrowser();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'writing-desk-pdf-'));
  try {
    const source = path.join(dir, 'manuscript.html');
    const output = path.join(dir, 'manuscript.pdf');
    await fs.writeFile(source, toHtml(parts, title, layout, font, await printFaces(parts, font)), 'utf8');
    await run(browser, [
      '--headless', '--disable-extensions', '--disable-background-networking', '--no-first-run',
      '--no-pdf-header-footer', '--user-data-dir=' + path.join(dir, 'profile'),
      '--print-to-pdf=' + output, pathToFileURL(source).href
    ], { windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 });
    // Windows 上的 Edge 启动器可能把打印交给子进程后就退出。
    const deadline = Date.now() + 60000;
    do {
      const pdf = await fs.readFile(output).catch(err => {
        if (!['ENOENT', 'EBUSY', 'EPERM'].includes(err.code)) throw err;
      });
      if (pdf?.subarray(0, 5).toString() === '%PDF-' && pdf.subarray(-32).toString().trimEnd().endsWith('%%EOF')) return pdf;
      await delay(150);
    } while (Date.now() < deadline);
    throw new Error('等待 PDF 写完超时');
  } catch {
    throw new Error('未能生成 PDF，请检查本机浏览器和临时目录的可用空间，再试一次');
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
}

module.exports = { build };
