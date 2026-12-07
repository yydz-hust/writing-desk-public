/* The editor and the exporters read the same small inline Markdown dialect. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Manuscript = factory();
})(globalThis, () => {
  'use strict';
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // Trim structural whitespace without stripping author-entered ideographic spaces.
  const trimBlock = text => text.replace(/^[ \t\r\n\u00a0]+|[ \t\r\n\u00a0]+$/g, '');
  function linkHref(value) {
    return /^(?:https?:\/\/|mailto:)/i.test(value || '') && !/[\x00-\x20\x7f]/.test(value) ? value : '';
  }
  function linkMarkup(href, inner) {
    return linkHref(href) ? '<a href="'+esc(href)+'">'+inner+'</a>' : inner;
  }
  const tagPattern = /<span\s+style="([^"<>\n]*)"\s*>|<\/span>|<a href="[^"<>\n]*">|<\/a>|<\/?(?:u|em)>/gi;
  function hexColor(value) {
    if (/^#[\da-f]{6}$/i.test(value)) return value.toLowerCase();
    const rgb = value.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
    if (!rgb || rgb.slice(1).some(n => Number(n) > 255)) return '';
    return '#' + rgb.slice(1).map(n => Number(n).toString(16).padStart(2, '0')).join('');
  }
  const FONT_FACES = {
    song: ['SimSun', '宋体'], ysong: ['Source Han Serif SC', '思源宋体'],
    zhisong: ['LXGW ZhiSong CL', '霞鹜致宋 CL'], kai: ['KaiTi', '楷体'],
    wenkai: ['LXGW WenKai', '霞鹜文楷'], fang: ['FangSong', '仿宋'],
    hei: ['SimHei', '黑体'], yhei: ['Source Han Sans CN', '思源黑体 CN'],
    deng: ['DengXian', '等线'], yahei: ['Microsoft YaHei', '微软雅黑'],
    zhong: ['STZhongsong', '华文中宋'],
    kinghwa: ['KingHwa_OldSong', '京華老宋体'],
    huiwen: ['Huiwen-mincho', '汇文明朝体'],
    kongshankai: ['HYKongShanKai W', 'HYKongShanKai_W', '汉仪空山楷 W', '汉仪空山楷简', 'HYKongShanKai J', 'HYKongShanKai_J', '汉仪空山楷'],
    hwzhengkai: ['Huiwen-Zhengkai', 'HuiwenZhengkai-Regular', '汇文正楷', '匯文正楷'],
    chillkai: ['ChillKai', '寒蝉正楷体', '寒蟬正楷體'],
  };
  function fontStack(key) {
    if (!Object.hasOwn(FONT_FACES, key)) key = 'song';
    const fallback = ['hei', 'yhei', 'deng', 'yahei'].includes(key) ? 'sans-serif' : 'serif';
    return ['WritingDesk-' + key, ...FONT_FACES[key]].map(name => "'" + name + "'").join(',') + ',' + fallback;
  }
  function fontStyle(style) {
    const attrs = {};
    for (const decl of style.split(';')) {
      const [key, value = ''] = decl.split(':').map(x => x.trim());
      if (key === 'font-size' && /^\d+(?:\.\d+)?px$/.test(value)) {
        const n = Math.round(parseFloat(value));
        if (n >= 10 && n <= 96) attrs.size = n;
      }
      if (key === 'color' || key === 'background-color') {
        const color = hexColor(value);
        if (color) attrs[key === 'color' ? 'color' : 'background'] = color;
      }
      if (key === 'font-family' && /^(?:'[\p{L}\p{N}_ -]+'|[\p{L}\p{N}_ -]+)(?:\s*,\s*(?:'[\p{L}\p{N}_ -]+'|[\p{L}\p{N}_ -]+))*$/u.test(value)) attrs.family = value;
    }
    return attrs;
  }
  // Reopen cross-line styling inside each paragraph, never around its heading marker.
  function balancedLines(md) {
    const stack = [];
    return String(md).replace(/\r\n?/g, '\n').split('\n').map(line => {
      const prefix = stack.map(t => t.raw).join('');
      for (const m of line.matchAll(tagPattern)) {
        const tag = m[0].match(/^<\/?(span|u|em|a)/i)[1].toLowerCase();
        if (m[0][1] !== '/') stack.push({ raw: m[0], tag });
        else if (stack.at(-1)?.tag === tag) stack.pop();
      }
      if (!line) return '';
      const marker = line.match(/^(\s*(?:#{1,4}|>|[-*]|\d+\.)[ \t]+)(.*)$/);
      return (marker ? marker[1] : '') + prefix + (marker ? marker[2] : line) + stack.slice().reverse().map(t => '</' + t.tag + '>').join('');
    });
  }
  const imageToken = /!\[图片\]\((?:\.\.\/)*assets\/([a-f0-9]{64}-\d{1,4}x\d{1,4}\.png)\)(?:<!--img:((?:[1-9]\d?|1\d\d|200)):(none|thin|thick|dashed)-->)?/g;
  function alignment(s) {
    return /^<!--align:(left|center|right|justify)-->/.exec(s)?.[1] || '';
  }
  // Layout lives on the block; zero and an inherited value are distinct.
  const layoutToken = /^<!--para:([\d.]*),([\d.]*),([\d.]*)-->/;
  function layoutOf(line) {
    const align = alignment(line);
    const match = layoutToken.exec(line.replace(/^<!--align:(?:left|right|center|justify)-->/, ''));
    const layout = {align};
    for (const [i, key] of ['line','before','after'].entries()) {
      const raw = match?.[i+1];
      if (raw && Number.isFinite(+raw) && +raw >= (key === 'line' ? 1 : 0) && +raw <= 4) layout[key] = +raw;
    }
    return layout;
  }
  function layoutMarker({align,line,before,after}) {
    const spacing = [line,before,after];
    return (align ? '<!--align:'+align+'-->' : '') +
      (spacing.some(v => v != null && v !== '') ? '<!--para:'+spacing.join(',')+'-->' : '');
  }
  function alignAttr(s) {
    const {align,line,before,after} = layoutOf(s);
    const style = [], data = [];
    if (align) { data.push('data-align="'+align+'"'); style.push('text-align:'+align); }
    if (['center','right'].includes(align)) style.push('text-indent:0');
    for (const [key,value,property,unit] of [
      ['line',line,'line-height',''],['before',before,'margin-top','em'],['after',after,'margin-bottom','em']
    ]) {
      if (value == null) continue;
      data.push('data-'+key+'="'+value+'"');
      style.push(property+':'+value+unit);
    }
    return data.length ? ' '+data.join(' ')+' style="'+style.join(';')+'"' : '';
  }
  // Numeric character references keep literal punctuation readable in other
  // Markdown renderers and separate it from formatting supplied by the editor.
  function escapeText(text) {
    return text.replace(/[&*~=<]|!(?=\[图片\])|^([#>_-])|(?<=^\d{1,12})\.(?=\s)/gm,
      (ch, prefix, index) => {
        if (ch === '*' && /\s/.test(text[index-1] || '') && /\s/.test(text[index+1] || '')) return ch;
        return '<!--lit-->&#'+ch.charCodeAt(0)+';';
      });
  }
  function runs(s, onText) {
    const stack = [], out = [];
    const tokens = String(s).split(/(<!--lit-->&#(?:33|35|38|42|45|46|60|61|62|95|126);|<!--para:[\d.]*,[\d.]*,[\d.]*-->|<!--align:(?:left|center|right|justify)-->|!\[图片\]\((?:\.\.\/)*assets\/[a-f0-9]{64}-\d{1,4}x\d{1,4}\.png\)(?:<!--img:(?:[1-9]\d?|1\d\d|200):(?:none|thin|thick|dashed)-->)?|<span\s+style="[^"<>\n]*"\s*>|<\/span>|<a href="[^"<>\n]*">|<\/a>|<\/?(?:u|em)>|\*\*|~~|==|\*)/gi);
    const marks = { '**': 'bold', '*': 'italic', '~~': 'strike', '==': 'mark' };
    const active = {}, paired = new Set(), opened = new Map();
    let cursor = 0;
    for (const [i,token] of tokens.entries()) {
      const spacedStar = token === '*' && /\s/.test(s[cursor-1] || ' ') && /\s/.test(s[cursor+1] || ' ');
      if (Object.hasOwn(marks, token) && !spacedStar) {
        if (opened.has(token)) {
          paired.add(opened.get(token)); paired.add(i); opened.delete(token);
        } else opened.set(token,i);
      }
      cursor += token.length;
    }
    let offset = 0;
    for (const [i,token] of tokens.entries()) {
      const start = offset;
      offset += token.length;
      if (!token || alignment(token) || layoutToken.test(token)) continue;
      if (token.startsWith('![图片](')) {
        const match = [...token.matchAll(imageToken)][0];
        if (match) { out.push({ text: '', image: match[1], scale: Number(match[2] || 100), frame: match[3] || 'none' }); continue; }
      }
      if (/^<span\s/i.test(token)) { stack.push({ tag: 'span', ...fontStyle(token.slice(token.indexOf('"') + 1, token.lastIndexOf('"'))) }); continue; }
      const link = /^<a href="([^"<>\n]*)">$/i.exec(token);
      if (link) {
        const entities = {amp:'&', quot:'"', lt:'<', gt:'>'};
        const href = link[1].replace(/&(amp|quot|lt|gt);/g, (_, name) => entities[name]);
        stack.push({tag:'a', href:linkHref(href)});
        continue;
      }
      if (/^<em>$/i.test(token)) { stack.push({tag:'em', italic:true}); continue; }
      if (/^<u>$/i.test(token)) { stack.push({tag:'u', underline:true}); continue; }
      if (/^<\/(?:u|em|span|a)>$/i.test(token)) {
        if (stack.at(-1)?.tag === token.slice(2,-1).toLowerCase()) stack.pop();
        continue;
      }
      if (paired.has(i)) {
        if (active[marks[token]]) delete active[marks[token]];
        else active[marks[token]] = true;
        continue;
      }
      const entity = /^<!--lit-->&#(\d+);$/.exec(token);
      const literal = entity ? String.fromCharCode(Number(entity[1])) : token;
      const r = Object.assign({text: literal}, ...stack, active);
      delete r.tag;
      if (onText) onText(literal, start, token.length);
      out.push(r);
    }
    return out;
  }
  const frames = { none: '', thin: '1px solid', thick: '3px solid', dashed: '1px dashed' };
  function imageFormat(scale, frame) {
    const percent = Number(scale || 100);
    const edge = frame || 'none';
    if (!Number.isInteger(percent) || percent < 1 || percent > 200 || !Object.hasOwn(frames, edge)) return '';
    return percent === 100 && edge === 'none' ? '' : '<!--img:'+percent+':'+edge+'-->';
  }
  function html(s, images) {
    let activeLink = '';
    const fragments = [];
    for (const r of runs(s)) {
      const href = r.href || '';
      if (href !== activeLink) {
        if (activeLink) fragments.push('</a>');
        if (href) fragments.push('<a href="'+esc(href)+'">');
        activeLink = href;
      }
      if (r.image) {
        const src = images ? 'data:image/png;base64,' + images.get(r.image).toString('base64') : '/api/image/' + r.image;
        const width = Number(r.image.match(/-(\d+)x/)[1]);
        const style = r.frame === 'none' ? '' : ' style="border:'+frames[r.frame]+' #58534e"';
        const size = r.scale === 100 ? '' : ' width="'+Math.max(1, Math.round(width*r.scale/100))+'"';
        fragments.push('<img data-image="'+r.image+'" data-scale="'+r.scale+'" data-frame="'+r.frame+'"'+size+style+' src="'+src+'" alt="插图">');
        continue;
      }
      let t = esc(r.text);
      for (const [key, tag] of [['bold','strong'], ['italic','em'], ['strike','s'], ['mark','mark'], ['underline','u']]) {
        if (r[key]) t = '<'+tag+'>'+t+'</'+tag+'>';
      }
      const style = [r.family && 'font-family:'+r.family, r.size && 'font-size:'+r.size+'px', r.color && 'color:'+r.color, r.background && 'background-color:'+r.background].filter(Boolean).join(';');
      fragments.push(style ? '<span style="'+esc(style)+'">'+t+'</span>' : t);
    }
    if (activeLink) fragments.push('</a>');
    return fragments.join('');
  }
  const plain = s => runs(s).map(r => r.text).join('');
  function wordCount(md) {
    const text = String(md).split(/\r?\n/).filter(line=>!/^#\s/.test(line)).map(plain).join('\n');
    return (text.match(/[\u3400-\u4dbf\u4e00-\u9fff]|[A-Za-z0-9]+/g) || []).length;
  }
  function sectionCounter(base) {
    const c = [];
    return level => {
      c.length = level + 1;
      c[level] = (c[level] || 0) + 1;
      const n = base ? [base] : [];
      for (let i = 2; i <= level; i++) n.push(c[i] || 1);
      return n.join('.');
    };
  }
  function groupBlocks(lines) {
    // Keep adjacent headings, prose, quotes and lists separate even without blank lines.
    const blocks = [];
    let group = '', blankLines = 0;
    for (const line of lines) {
      const trimmed = trimBlock(line);
      if (!line) { group = ''; blankLines++; continue; }
      // A single blank line separates Markdown blocks. Extra pairs encode the
      // editable empty paragraphs the author left between two blocks.
      for (let i = 1; i < blankLines; i += 2) blocks.push('');
      blankLines = 0;
      const align = layoutMarker(layoutOf(trimmed));
      const kind = /^#{1,4}\s|^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed) ? 'single'
        : /^>/.test(trimmed) ? 'quote' : /^(?:[-*]|\d+\.)[ \t]+/.test(trimmed) ? 'list' : 'paragraph';
      if (group === kind && kind !== 'single' && (kind !== 'paragraph' || align === layoutMarker(layoutOf(trimBlock(blocks.at(-1)))))) blocks[blocks.length - 1] += '\n' + line;
      else blocks.push(line);
      group = kind;
    }
    // One LF terminates the file. Each additional pair encodes an empty paragraph.
    for (let i = 2; i < blankLines; i += 2) blocks.push('');
    return blocks;
  }
  function renderBlocks(lines, images, number) {
    const blocks = groupBlocks(lines);
    const inlineHtml = text => html(text, images);
    const out = [];

    for (let raw of blocks) {
      const b = trimBlock(raw);
      if (!raw) { out.push('<p><br></p>'); continue; }

      if (/^(-{3,}|\*{3,}|_{3,})$/.test(b)) { out.push('<hr>'); continue; }

      const h = raw.match(/^(#{1,4})[ \t](.*)$/);
      if (h) {
        const lv = Math.min(h[1].length, 4);
        out.push(`<h${lv}${alignAttr(h[2])}>${number && lv > 1 ? number(lv)+'　' : ''}${inlineHtml(h[2])}</h${lv}>`);
        continue;
      }

      if (b.startsWith('>')) {
        const lines = raw.split('\n').map(l => l.replace(/^>[ \t]?/, ''));
        out.push('<blockquote>' + lines.map(l => `<p${alignAttr(l)}>${inlineHtml(l) || '<br>'}</p>`).join('') + '</blockquote>');
        continue;
      }

      if (/^(?:[-*]|\d+\.)[ \t]+/.test(b)) { out.push(renderList(raw,inlineHtml)); continue; }

      out.push(`<p${alignAttr(raw)}>${raw.split('\n').map(inlineHtml).join('<br>')}</p>`);
    }


    return out.join('\n');
  }

  /** 列表按行首缩进还原层级：两格一级，Tab 也算两格 */
  function renderList(block,inlineHtml) {
    const root = { level: -1, kids: [] };
    const stack = [root];

    for (const line of block.split('\n')) {
      const m = line.match(/^([ \t]*)([-*]|\d+\.)[ \t](.*)$/);
      if (!m) continue;
      const level = Math.floor(m[1].replace(/\t/g, '  ').length / 2);
      const node = { level, tag: /^\d/.test(m[2]) ? 'ol' : 'ul', align: alignAttr(trimBlock(m[3])), html: inlineHtml(m[3]), kids: [] };
      while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
      stack[stack.length - 1].kids.push(node);
      stack.push(node);
    }

    function build(kids) {
      let html = '', tag = '';
      for (const item of kids) {
        if (item.tag !== tag) {
          if (tag) html += `</${tag}>`;
          tag = item.tag;
          html += `<${tag}>`;
        }
        html += '<li' + item.align + '>' + item.html + build(item.kids) + '</li>';
      }
      return html + (tag ? `</${tag}>` : '');
    }
    return build(root.kids);
  }

  return { trimBlock, linkHref, linkMarkup, FONT_FACES, fontStack, wordCount, groupBlocks, renderBlocks, escapeText, layoutOf, layoutMarker, imageToken, imageFormat, alignment, alignAttr, hexColor, esc, runs, html, plain, balancedLines, sectionCounter };
});
