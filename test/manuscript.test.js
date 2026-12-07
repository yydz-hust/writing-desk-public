'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readable, splitPart } = require('../lib/manuscript');
const { toHtml } = require('../lib/export');
const { runs, plain } = require('../public/manuscript');

test('跨格式替换保留共同首尾，改动继承起点样式，同一句多次出现均可替换', () => {
  const {replaceVisible} = require('../lib/manuscript');
  const line = '关<u>关雎</u><span style="color:#285688">鸠！</span>';
  const {md, count} = replaceVisible('# 标题\r\n' + line + line, '关关雎鸠', '关关白鹭');
  assert.equal(count, 2);
  assert.equal(md, '# 标题\r\n' + '关<u>关白鹭</u><span style="color:#285688">！</span>'.repeat(2));
  assert.equal(replaceVisible(line, 'color', 'x').count, 0);
  assert.equal(replaceVisible('关关\n雎鸠', '关关雎鸠', '改').count, 0);
  assert.equal(replaceVisible('## 雎<u>鸠！</u>', '雎鸠！', '白鹭！').md, '## 白鹭<u>！</u>');
  assert.equal(replaceVisible('文<u>章</u>', '文章', '文与章').md, '文与<u>章</u>');
});

test('修复只取回现稿中唯一对应的小节，不把旧正文或重复句带回来', async () => {
  const damaged = '# \n\n<span style="font-size:18px">渡口《样书》\n东岸\n新写的一段。\n回程\n回程\n</span>\n';
  const old = '# 渡口\n\n## 东岸\n\n旧句。\n\n### 回程\n\n## 已删节\n';
  const fixed = await readable(damaged, 'works/样书/03 新章.md', async function*() { yield damaged; yield old; });
  const html = toHtml([{ md: fixed, base: 3 }]);
  assert.match(html, /<h1>渡口<\/h1>.*<h2>3\.1　<span style="font-size:18px">东岸<\/span><\/h2>/s);
  assert.match(html, /新写的一段/);
  assert.equal((html.match(/>回程</g) || []).length, 2);
  assert.doesNotMatch(html, /<h3>|旧句|已删节|《样书》|&lt;span/);
  assert.equal(await readable(fixed, 'works/样书/03 新章.md', () => {throw Error('不应再查历史');}), fixed);
});

test('没有历史时保留文字和段落，不猜小节；正常空标题不触发修复', async () => {
  const rel = 'works/样书/04 新章.md';
  const noHistory = async function*(){};
  const fixed = await readable('# \n\n夜航《样书》\n小路\n末段\n', rel, noHistory);
  assert.equal(fixed, '# 夜航\n\n小路\n\n末段\n');
  const original = '# \n\n一封普通的信。';
  assert.equal(await readable(original, rel, noHistory), original);
});

test('章名和嵌套行内字体保留结构，用户写的尖括号保持为文字', () => {
  const md = '# <span style="font-family:\'KaiTi\',serif">第二章</span>\n\n## <u>雨声</u>\n\n<span style="font-size:22px"><span style="font-family:serif">**原稿**</span>结尾</span> <例子>';
  const { title, lines } = splitPart({md});
  assert.equal(plain(title),'第二章');
  assert.deepEqual(runs(lines.at(-1)), [
    {text:'原稿',size:22,family:'serif',bold:true}, {text:'结尾',size:22}, {text:' <例子>'}
  ]);
  const html = toHtml([{md,base:2}]);
  assert.match(html,/<h2>2.1　<u>雨声<\/u><\/h2>/);
  assert.match(html,/&lt;例子&gt;/);
  assert.doesNotMatch(html,/&lt;span/);
});

test('字色和高亮嵌套时分别继承，关闭内层后恢复外层颜色', () => {
  const line = '<span style="color:#285688">甲<span style="background-color:#c9e6bf">**乙**</span>丙</span>丁';
  assert.deepEqual(runs(line), [
    {text: '甲', color: '#285688'},
    {text: '乙', color: '#285688', background: '#c9e6bf', bold: true},
    {text: '丙', color: '#285688'},
    {text: '丁'}
  ]);
  assert.equal(plain(line), '甲乙丙丁');
  assert.match(toHtml([{md: line}]), /color:#285688;background-color:#c9e6bf"><strong>乙/);
});

test('相邻文字使用不同粗斜体时保存后仍能逐段辨认', () => {
  assert.deepEqual(runs('**甲**<em>乙</em>**<em>丙</em>**丁'), [
    {text:'甲', bold:true}, {text:'乙', italic:true},
    {text:'丙', bold:true, italic:true}, {text:'丁'}
  ]);
  assert.equal(plain('*旧稿斜体*'), '旧稿斜体');
});

test('插图和段落对齐能导出；查找替换不会修改图片地址和对齐属性', () => {
  const { replaceVisible } = require('../lib/manuscript');
  const id = 'a'.repeat(64) + '-80x40.png';
  const token = '![图片](../../assets/' + id + ')';
  const md = '# 试读\n\n<!--align:center-->图前' + token + '图后';
  const parts = [{ md, images: new Map([[id, Buffer.from([1, 2, 3])]]) }];
  const html = toHtml(parts);
  assert.match(html, /text-align:center/);
  assert.match(html, /src="data:image\/png;base64,AQID"/);
  assert.equal(replaceVisible(md, 'assets', '目录').count, 0);
  assert.equal(replaceVisible(md, 'center', 'right').count, 0);
  assert.equal(replaceVisible(md, '图后', '题注').md, md.replace('图后', '题注'));
  assert.equal(plain(md.split('\n').at(-1)), '图前图后');
});

test('同一图片在两处可独立设置缩放和边框，样式不计入正文', () => {
  const { html, imageFormat } = require('../public/manuscript');
  const { replaceVisible } = require('../lib/manuscript');
  const image = '![图片](../../assets/' + 'a'.repeat(64) + '-310x116.png)';
  const styled = image + imageFormat(50, 'dashed');
  const md = image + '甲' + styled + '乙';
  assert.deepEqual(runs(md).filter(run => run.image).map(run => [run.scale, run.frame]), [[100,'none'], [50,'dashed']]);
  assert.match(html(styled), /width="155" style="border:1px dashed/);
  assert.equal(imageFormat(100, 'none'), '');
  assert.equal(plain(md), '甲乙');
  assert.equal(replaceVisible(md, 'dashed', 'thin').md, md);
});

test('纯文本标记与真正的格式分别往返，替换能按可见文字更新完整转义', () => {
  const {escapeText, wordCount, html} = require('../public/manuscript');
  const {replaceVisible} = require('../lib/manuscript');
  for (const value of ['2 * 3 * 4', '**字面量**', '==高亮==', '<em>原样</em>', '&#42;', '1. 文']) {
    assert.equal(plain(escapeText(value)),value);
  }
  assert.equal(html('预算：2 * 3 * 4 元。'),'预算：2 * 3 * 4 元。');
  assert.equal(plain('&#42;'),'&#42;');
  const text = escapeText('**甲**');
  assert.equal(plain(replaceVisible(text,'*甲*','~乙~').md),'*~乙~*');
  assert.equal(wordCount(text),1);
  assert.equal(html('** 甲 **'),'<strong> 甲 </strong>');
});

test('编辑器与 HTML 导出保留软换行、场景空段、局部段落设置和嵌套列表', () => {
  const {renderBlocks,balancedLines} = require('../public/manuscript');
  const md = '<!--align:left--><!--para:1.5,0.5,1-->甲\n\n\n\n乙\n丙\n\n1. 核对\n  - 船票\n\n> 引用';
  for (const html of [renderBlocks(balancedLines(md)),toHtml([{md}])]) {
    assert.match(html,/line-height:1\.5;margin-top:0\.5em;margin-bottom:1em/);
    assert.match(html,/<p><br><\/p>\s*<p>乙<br>丙/);
    assert.match(html,/<ol><li>核对<ul><li>船票<\/li><\/ul>/);
    assert.match(html,/<blockquote><p>引用<\/p>/);
    assert.doesNotMatch(html,/text-align:left;text-indent:0/);
  }
});

test('PDF 打印样式沿用所选正文字体，局部字体仍可覆盖', () => {
  const {fontStack} = require('../public/manuscript');
  const parts = [{md: '# 字体\n\n甲\n\n<span style="font-family:KaiTi">乙</span>'}];
  for (const layout of ['standard', 'manuscript']) {
    const html = toHtml(parts, '样稿', layout, 'ysong');
    assert.ok(html.includes('--body-font: ' + fontStack('ysong')));
    assert.match(html, /font-family: var\(--body-font\)/);
    assert.doesNotMatch(html.split('@media print')[1].split('</style>')[0], /font-family:/);
    assert.match(html, /font-family:KaiTi/);
  }
  assert.equal(fontStack('unknown'), fontStack('song'));
});

test('京华老宋体含下划线的字体名可以随选区保存并导出', () => {
  const {fontStack} = require('../public/manuscript');
  const family = fontStack('kinghwa');
  const span = '<span style="font-family:' + family + '">桥</span>';
  assert.match(family, /KingHwa_OldSong/);
  assert.equal(runs(span)[0].family, family);
  assert.ok(toHtml([{md: '# 稿\n\n' + span}], '稿', 'manuscript', 'huiwen').includes(family));
});

test('手输全角空格在正文、软换行、引用、标题和列表中按原字符往返', () => {
  const {balancedLines, renderBlocks} = require('../public/manuscript');
  const {toText} = require('../lib/export');
  const md = '　　诗句　\n　续行\n\n　　\n\n> 　　引文\n\n## 　　小题\n\n- 　　提纲';
  const html = renderBlocks(balancedLines(md));
  assert.equal(html, '<p>　　诗句　<br>　续行</p>\n<p>　　</p>\n<blockquote><p>　　引文</p></blockquote>\n<h2>　　小题</h2>\n<ul><li>　　提纲</li></ul>');
  assert.ok(toText([{md}]).startsWith('　　诗句　\n　续行'));
});

test('链接保留地址与局部强调，替换只改标签，字面示例仍为正文', () => {
  const {linkMarkup, html, escapeText} = require('../public/manuscript');
  const {replaceVisible} = require('../lib/manuscript');
  const href = 'https://example.org/访谈?a=1&b=(2)';
  const md = linkMarkup(href, '**原始**访谈');
  assert.equal(html(md), '<a href="https://example.org/访谈?a=1&amp;b=(2)"><strong>原始</strong>访谈</a>');
  assert.equal(replaceVisible(md, '访谈', '采访').md, linkMarkup(href, '**原始**采访'));
  assert.equal(plain(md), '原始访谈');
  const literal = '[原始访谈](https://example.org)';
  assert.equal(html(escapeText(literal)), literal);
  assert.equal(html('<a href="data:text/plain,x">资料</a>'), '资料');
});

test('半角空格、纯空白段和章末空段在编辑器与导出中保留', () => {
  const { balancedLines, renderBlocks } = require('../public/manuscript');
  const body = '  甲  乙。  \n\n   \n\n丙。\n\n\n\n\n';
  const parts = [{md: '# 小舟\n\n' + body}];
  const paragraphs = '<p>  甲  乙。  </p>\n<p>   </p>\n<p>丙。</p>\n<p><br></p>\n<p><br></p>';
  assert.equal(renderBlocks(balancedLines(body)), paragraphs);
  assert.ok(toHtml(parts).includes(paragraphs));
  assert.equal(require('../lib/export').toText(parts), '小舟\n\n' + body);
});
