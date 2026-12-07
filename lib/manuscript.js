'use strict';
const { plain, balancedLines, runs, escapeText } = require('../public/manuscript');
const heading = /^(#{1,4})[ \t]+(.+)$/;
function titleOf(md) {
  const m = String(md).match(/^#[ \t]+([^\r\n]+)$/m);
  return m ? plain(m[1]).trim() : '';
}

// Old whole-document font selections left an empty H1 and joined the UI byline to
// the first text line. Only this fingerprint is repaired; never substitute old prose.
async function readable(md, rel, history) {
  if (!/^#[ \t]*\r?\n/.test(md)) return md;
  const book = /^works\/([^/]+)\//.exec(rel);
  const lines = balancedLines(md).slice(1).filter(s => plain(s).trim());
  if (!lines.length) return md;
  const first = plain(lines[0]).trim();
  const byline = book ? '《'+book[1]+'》' : first.match(/\d{4} 年 \d{1,2} 月 \d{1,2} 日 · (?:周|星期)[日一二三四五六](?: · 当天第 \d+ 条)?$/)?.[0];
  if (!byline || !first.endsWith(byline) || first === byline) return md;
  const title = first.slice(0, -byline.length).trimEnd();
  const positions = new Map();
  lines.slice(1).forEach((line,i) => {
    const key = plain(line).trim();
    positions.set(key, positions.has(key) ? -1 : i+1);
  });
  for await (const old of history()) {
    if (titleOf(old) !== title) continue;
    const seen = new Set(), heads = new Map();
    for (const raw of old.split(/\r?\n/)) {
      const h = raw.match(heading);
      if (!h || h[1].length < 2) continue;
      const key = plain(h[2]).trim(), i = positions.get(key);
      if (i > 0 && !seen.has(key)) heads.set(i,h[1]);
      else if (i > 0) heads.delete(i);
      seen.add(key);
    }
    for (const [i, prefix] of heads) lines[i] = prefix+' '+lines[i];
    break;
  }
  lines[0] = '# '+title;
  return lines.join('\n\n')+'\n';
}

function splitPart(p) {
  const lines = balancedLines(p.md);
  const i = lines.findIndex(l => l.trim());
  const first = i >= 0 && lines[i].match(/^#[ \t]+(.+)$/);
  if (first) lines.splice(0, i + (lines[i + 1] === '' ? 2 : 1));
  return { title: first ? first[1] : null, fallback: p.title, lines };
}
// Keep Markdown markers in place. Only edit the source slots that drew the
// matching characters, so text outside the change keeps its exact styling.
function replaceVisible(md, find, replacement) {
  let count = 0;
  if (!find || /[\r\n]/.test(find)) return { md, count };
  const from = Array.from(find), to = Array.from(replacement);
  let prefix = 0, suffix = 0;
  while (prefix < from.length && from[prefix] === to[prefix]) prefix++;
  while (suffix < Math.min(from.length, to.length) - prefix &&
         from.at(-1-suffix) === to.at(-1-suffix)) suffix++;
  const insert = escapeText(to.slice(prefix, to.length - suffix).join(''));
  const keepStart = from.slice(0, prefix).join('').length;
  const keepEnd = from.slice(from.length - suffix).join('').length;
  const result = md.split(/(\r\n|\r|\n)/).map((line, i) => {
    if (i % 2 || !line) return line;
    const marker = line.match(/^(?:#{1,4}\s+|>\s?|\s*(?:[-*]|\d+\.)\s+)/)?.[0] || '';
    const slots = [], source = line.split('');
    const text = runs(line.slice(marker.length), (token, pos, rawLength) => {
      for (let j = 0; j < token.length; j++) slots.push({ start: marker.length + pos + j, length: rawLength === token.length ? 1 : rawLength });
    }).map(r => r.text).join('');
    for (let pos = text.indexOf(find); pos >= 0; pos = text.indexOf(find, pos + find.length)) {
      count++;
      const start = pos + keepStart, end = pos + find.length - keepEnd;
      if (start < end) {
        for (const slot of slots.slice(start,end)) source.fill('',slot.start,slot.start+slot.length);
        source[slots[start].start] = insert;
      } else if (insert) {
        if (start > pos) source[slots[start - 1].start + slots[start - 1].length - 1] += insert;
        else source[slots[start].start] = insert + source[slots[start].start];
      }
    }
    return source.join('');
  }).join('');
  return { md: result, count };
}
module.exports = { readable, titleOf, splitPart, replaceVisible };
