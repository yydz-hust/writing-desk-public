const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');

const desktop = process.argv.includes('--desktop');
const port = Number(process.env.PORT || 7721);
const home = 'http://127.0.0.1:' + port + '/';
const root = path.resolve(process.env.WRITING_ROOT || path.join(os.homedir(), '写作台公开版'));
const script = path.join(__dirname, 'server.js');

async function isReady() {
  let response;
  try {
    response = await fetch(home + 'api/status', { signal: AbortSignal.timeout(5000), redirect: 'manual' });
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return false;
    throw new Error('无法确认写作台状态：' + error.message);
  }
  const status = response.ok && await response.json().catch(() => null);
  if (!status || typeof status.root !== 'string' || !Array.isArray(status.features) ||
      typeof status.backupCount !== 'number' || path.relative(root, status.root) !== '') {
    throw new Error('端口 ' + port + ' 已被占用，无法确认它是使用 ' + root + ' 的写作台。');
  }
  return true;
}

function openHome() {
  if (desktop) {
    for (const base of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
      if (!base) continue;
      const edge = path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
      if (fs.existsSync(edge)) {
        const browser = spawn(edge, ['--new-window', home], { detached: true, stdio: 'ignore' });
        return new Promise((resolve, reject) => {
          browser.once('error', reject);
          browser.once('spawn', () => { browser.unref(); resolve(); });
        });
      }
    }
  }
  execFileSync(process.env.ComSpec, ['/d', '/c', 'start', '""', home], { windowsVerbatimArguments: true });
}

async function startDesktopServer() {
  const server = spawn(process.execPath, [script], {
    cwd: __dirname, detached: true, windowsHide: true, stdio: 'ignore'
  });
  await new Promise((resolve, reject) => {
    server.once('spawn', resolve);
    server.once('error', reject);
  });
  server.unref();
  for (let i = 0; i < 50; i++) {
    await delay(250);
    if (await isReady()) return;
    if (server.exitCode !== null) break;
  }
  throw new Error('写作台未能启动。请运行项目中的 start.cmd 查看服务输出。');
}

async function main() {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须为有效端口号。');
  if (await isReady()) return openHome();
  if (desktop) {
    await startDesktopServer();
    return openHome();
  }

  // 手动启动服务时，在当前窗口保留日志与 Ctrl+C 操作。
  const server = spawnSync(process.execPath, [script, '--open'], { stdio: 'inherit' });
  if (server.error) throw server.error;
  if (server.status) {
    if (await isReady()) return openHome();
    process.exitCode = server.status;
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
  if (desktop && process.stdin.isTTY) {
    const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
    terminal.question('按回车关闭。', () => terminal.close());
  }
});
