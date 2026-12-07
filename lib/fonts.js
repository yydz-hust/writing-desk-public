'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Only these font families have a file fallback in the editor and PDF renderer.
const files = new Map([
  ['ysong', 'SourceHanSerifSC-Regular.otf'], ['yhei', 'SourceHanSansCN-Regular.otf'],
  ['wenkai', 'LXGWWenKai-Regular.ttf'], ['zhisong', 'LXGWZhiSongCL.ttf'],
  ['kinghwa', '京華老宋体v2.002.ttf'], ['huiwen', '匯文明朝體v1.0.ttf'],
  ['hwzhengkai', 'HuiwenZhengkai.ttf'], ['chillkai', 'ChillKai.ttf']
]);

function findFontFile(key) {
  const name = files.get(key);
  if (!name) return;
  const dirs = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts'),
    process.env.WINDIR && path.join(process.env.WINDIR, 'Fonts')
  ];
  return dirs.filter(Boolean).map(dir => path.join(dir, name)).find(file => fs.existsSync(file));
}

module.exports = { findFontFile };
