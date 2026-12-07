'use strict';

/**
 * 导出 HTML / TXT。
 * docx 那边有 lib/docx.js，这里补上另外两种真正会转换的格式——
 * 之前服务端除 docx 外一律原样返回 .md，用户点「导出 HTML」拿到的还是 Markdown。
 */

const { trimBlock, esc, fontStack, html: inlineHtml, renderBlocks, plain, sectionCounter } = require('../public/manuscript');
const { splitPart } = require('./manuscript');

const CSS = `
:root { color-scheme: light; }
html { background: #faf6ec; }
body {
  margin: 0; padding: 64px 24px 120px; background: #faf6ec; color: #241f19;
  font-family: var(--body-font);
  font-size: 18px; line-height: 1.95; letter-spacing: .015em;
}
img { max-width: 100%; max-height: 220mm; height: auto; vertical-align: middle; }
article { max-width: 820px; margin: 0 auto; }
h1 { font-size: 1.5em; font-weight: 600; letter-spacing: .08em; margin: 0 0 .5em; }
h2 { font-size: 1.24em; font-weight: 600; letter-spacing: .06em; margin: 1.9em 0 .8em; }
h3 { font-size: 1.1em; font-weight: 600; letter-spacing: .05em; margin: 1.8em 0 .55em; color: #574e3f; }
h4 { font-size: 1.02em; font-weight: 600; letter-spacing: .04em; margin: 1.5em 0 .45em; color: #574e3f; }
p, li, h1, h2, h3, h4 { white-space: pre-wrap; }
p { margin: 0 0 .45em; text-indent: 2em; }
blockquote { margin: 1.5em 0; padding: .15em 0 .15em 1.1em; border-left: 2px solid #9b2d22; color: #574e3f; }
blockquote p { text-indent: 0; margin: 0; }
ul, ol { margin: 0 0 1em; padding-left: 1.4em; }
li { margin: .28em 0; }
hr { border: 0; height: 1px; background: #e2d7c0; margin: 2.4em auto; width: 24%; }
.chapter + .chapter { margin-top: 3em; padding-top: 2em; border-top: 1px solid #e2d7c0; }
mark { background: rgba(196,158,58,.32); color: inherit; padding: 0 1px; }
s { color: #9a8f7b; }
u { text-underline-offset: 3px; }
strong { font-weight: 700; }
@page { size: A4; margin: 23mm 22mm 24mm; }
@media print {
  html, body { background: white; color: #201f1d; }
  body { padding: 0; font-size: 14pt; line-height: 1.75; overflow-wrap: anywhere; }
  img { max-width: 100%; max-height: 220mm; height: auto; vertical-align: middle; }
article { max-width: none; }
  body.standard :is(h1,h2,h3,h4) { font-size: inherit; }
  h1, h2, h3, h4 { break-after: avoid; }
  body.standard article span { font-size: inherit !important; }
  body.manuscript { font-size: 18px; line-height: 1.95; }
  h1 { margin-bottom: 1em; }
  .chapter + .chapter { break-before: page; margin: 0; padding: 0; border: 0; }
  p, li { orphans: 2; widows: 2; }
  mark, span { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
}
`;

function toHtml(parts, documentTitle, layout = 'standard', font = 'song', fontFaces = '') {
  const body = parts.map(p => {
    const {title, fallback, lines} = splitPart(p);
    const head = title ? inlineHtml(title, p.images) : esc(fallback || '');
    return '<section class="chapter"><h1>'+head+'</h1>'+renderBlocks(lines, p.images, sectionCounter(p.base))+'</section>';
  }).join('\n');

  const title = esc(documentTitle || (parts.length === 1 && parts[0].title) || '写作台');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>:root { --body-font: ${fontStack(font)}; }
${fontFaces}
${CSS}</style>
</head>
<body class="${layout === 'manuscript' ? 'manuscript' : 'standard'}">
<article>
${body}
</article>
</body>
</html>
`;
}

function stripInlineMd(s) {
  return plain(s)
    .replace(/`([^`]+)`/g, '$1');
}

function toText(parts) {
  const body = parts.map(p => {
    const lines = String(p.md || '').replace(/\r\n/g, '\n').split('\n').map(raw => {
      const line = trimBlock(raw);
      if (!raw) return '';
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) return '────────';
      const h = raw.match(/^#{1,4}[ \t](.*)$/);
      if (h) return stripInlineMd(h[1]);
      if (raw.startsWith('>')) return '　' + stripInlineMd(raw.replace(/^>[ \t]?/, ''));
      const list = raw.match(/^([ \t]*)([-*]|\d+\.)[ \t](.*)$/);
      if (list) {
        const mark = /^\d/.test(list[2]) ? list[2] : '·';
        return list[1] + mark + ' ' + stripInlineMd(list[3]);
      }
      return stripInlineMd(raw);
    });
    return lines.join('\n').replace(/\n$/, '');
  });

  return body.join('\n\n────────\n\n') + '\n';
}

module.exports = { toHtml, toText };
