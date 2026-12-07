'use strict';

/**
 * 把 Markdown 转成 .docx（Word）
 * 不依赖任何第三方库：docx 本质就是一个 zip，里面放几份固定结构的 XML，
 * zip 那部分我们自己在 lib/zip.js 里已经实现了。
 */

const { zip } = require('./zip');

const { trimBlock, esc, fontStack, runs: runsOf, layoutOf, groupBlocks, sectionCounter } = require('../public/manuscript');
const { splitPart } = require('./manuscript');

function runXml(r, level, manuscript, defaultFont) {
  // CSS pixels → half-points; the standard submission uses 14 pt throughout.
  const size = manuscript ? Math.round(1.5 * (r.size || [18,30,24,21,19][level])) : 28;
  const fonts = (r.family || defaultFont).split(',').map(f => f.trim().replace(/^'|'$/g, ''));
  const eastAsia = fonts.find(f => f && !/^WritingDesk-|^(?:sans-)?serif$/i.test(f)) || (fonts.includes('sans-serif') ? '微软雅黑' : '宋体');

  const rpr = [
    `<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="${eastAsia}"/>`,
    (r.bold || level) ? '<w:b/>' : '',
    r.italic ? '<w:i/>' : '',
    r.strike ? '<w:strike/>' : '',
    r.underline ? '<w:u w:val="single"/>' : '',
    r.color ? `<w:color w:val="${r.color.slice(1)}"/>` : '',
    r.background ? `<w:shd w:val="clear" w:fill="${r.background.slice(1)}"/>` : '',
    r.mark && !r.background ? '<w:highlight w:val="yellow"/>' : '',
    `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`
  ].join('');

  return `<w:r><w:rPr>${rpr}</w:rPr><w:t xml:space="preserve">${esc(r.text)}</w:t></w:r>`;
}

function paraRuns(runs, level, pageBreak, layout, picture, manuscript, textRun, kind = '', num) {
  const {align, line, before, after} = layout;
  const em = manuscript ? [270,450,360,315,285][level] : 280;
  const spacing = '<w:spacing w:before="'+Math.round(before == null ? (level ? 240 : 0) : before*em)+
    '" w:after="'+Math.round(after == null ? (level ? 160 : 120) : after*em)+
    '" w:line="'+Math.round((line ?? (level ? 1.4 : manuscript ? 1.95 : 1.5))*240)+'" w:lineRule="auto"/>';
  const props = [
    level ? '<w:pStyle w:val="Heading'+level+'"/><w:keepNext/>' : '',
    pageBreak ? '<w:pageBreakBefore/>' : '',
    num ? '<w:numPr><w:ilvl w:val="'+num.depth+'"/><w:numId w:val="'+num.id+'"/></w:numPr>' : '',
    kind === 'quote' ? '<w:pBdr><w:left w:val="single" w:sz="10" w:space="6" w:color="805952"/></w:pBdr>' : '',
    spacing,
    kind === 'quote' ? '<w:ind w:left="360"/>' :
      !num && !level && kind !== 'gap' && !['center','right'].includes(align) && !runs.every(r=>r.image)
        ? '<w:ind w:firstLineChars="200"/>' : '',
    align ? '<w:jc w:val="'+(align === 'justify' ? 'both' : align)+'"/>' : ''
  ];
  const content = runs.map(r=>r.image ? picture(r) : r.br ? '<w:r><w:br/></w:r>' : textRun(r,level)).join('');
  return '<w:p><w:pPr>'+props.join('')+'</w:pPr>'+content+'</w:p>';
}

function build(parts, layout = 'standard', font = 'song') {
  const defaultFont = fontStack(font);
  const manuscript = layout === 'manuscript';
  const lists = [];
  function newList(ordered) {
    lists.push(ordered);
    return lists.length;
  }
  const links = new Map();
  function textRun(r, level) {
    const xml = runXml(r, level, manuscript, defaultFont);
    if (!r.href) return xml;
    if (!links.has(r.href)) links.set(r.href, 'link'+(links.size+1));
    return '<w:hyperlink r:id="'+links.get(r.href)+'">'+xml+'</w:hyperlink>';
  }
  const media = new Map();
  let drawing = 0;
  function picture({image: id, scale: percent, frame}, images) {
    if (!media.has(id)) media.set(id, images.get(id));
    const [, w, h] = id.match(/-(\d+)x(\d+)\.png$/);
    const scale = Math.min(9525 * percent / 100, 5900000 / w, 8400000 / h);
    const size = 'cx="'+Math.round(w * scale)+'" cy="'+Math.round(h * scale)+'"';
    const border = frame === 'none' ? '' : '<a:ln w="'+(frame === 'thick' ? 28575 : 9525)+'"><a:solidFill><a:srgbClr val="58534E"/></a:solidFill><a:prstDash val="'+(frame === 'dashed' ? 'dash' : 'solid')+'"/></a:ln>';
    return '<w:r><w:drawing><wp:inline><wp:extent '+size+'/>' +
      '<wp:docPr id="'+(++drawing)+'" name="插图"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="插图"/><pic:cNvPicPr/></pic:nvPicPr>' +
      '<pic:blipFill><a:blip r:embed="img'+id+'"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext '+size+'/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'+border+'</pic:spPr>' +
      '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  }
  const body = parts.map((p,i) => {
    const {title, fallback, lines} = splitPart(p);
    const pictureRun = r=>picture(r,p.images);
    const next = sectionCounter(p.base);
    const paragraph = (text,level=0,kind='',num=null) => paraRuns(runsOf(text),level,false,layoutOf(text),pictureRun,manuscript,textRun,kind,num);
    const result = [paraRuns(title ? runsOf(title) : [{text:fallback || ''}],1,i>0,{},pictureRun,manuscript,textRun)];
    for (const raw of groupBlocks(lines)) {
      const text = trimBlock(raw);
      const heading = /^(#{1,4})[ \t](.*)$/.exec(raw);
      if (heading) {
        const level = heading[1].length;
        const runs = runsOf(heading[2]);
        if (level > 1) runs.unshift({text:next(level)+'　'});
        result.push(paraRuns(runs,level,false,layoutOf(heading[2]),pictureRun,manuscript,textRun));
      } else if (!raw || /^(?:-{3,}|\*{3,}|_{3,})$/.test(text)) result.push(paragraph('',0,'gap'));
      else if (text.startsWith('>')) {
        for (const line of raw.split('\n')) result.push(paragraph(line.trimStart().replace(/^>[ \t]?/,''),0,'quote'));
      } else if (/^(?:[-*]|\d+\.)[ \t]+/.test(text)) {
        const levels = [];
        for (const line of raw.split('\n')) {
          const [,indent,mark,body] = /^([ \t]*)([-*]|\d+\.)[ \t](.*)$/.exec(line);
          const depth = Math.min(8,levels.length,Math.floor(indent.replace(/\t/g,'  ').length/2));
          levels.length = Math.min(levels.length,depth+1);
          const ordered = /^\d/.test(mark);
          if (!levels[depth] || levels[depth].ordered !== ordered) levels[depth] = {id:newList(ordered),ordered,depth};
          result.push(paragraph(body,0,'list',levels[depth]));
        }
      } else {
        const runs = raw.split('\n').flatMap((line,index)=>[...(index ? [{br:true}] : []),...runsOf(line)]);
        result.push(paraRuns(runs,0,false,layoutOf(text),pictureRun,manuscript,textRun));
      }
    }
    return result.join('');
  }).join('');

  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr></w:body>
</w:document>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>\n<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const styles = '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' + [1,2,3,4].map(l => '<w:style w:type="paragraph" w:styleId="Heading'+l+'"><w:name w:val="heading '+l+'"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:outlineLvl w:val="'+(l-1)+'"/></w:pPr></w:style>').join('') + '</w:styles>';
  const numbering = '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'+
    [false,true].map((ordered,index)=>'<w:abstractNum w:abstractNumId="'+index+'"><w:multiLevelType w:val="multilevel"/>'+
      Array.from({length:9},(_,d)=>'<w:lvl w:ilvl="'+d+'"><w:start w:val="1"/><w:numFmt w:val="'+(ordered?'decimal':'bullet')+
        '"/><w:lvlText w:val="'+(ordered?'%'+(d+1)+'.':'•')+'"/><w:pPr><w:ind w:left="'+(360*(d+1))+'" w:hanging="240"/></w:pPr></w:lvl>').join('')+'</w:abstractNum>').join('')+
    lists.map((ordered,i)=>'<w:num w:numId="'+(i+1)+'"><w:abstractNumId w:val="'+Number(ordered)+'"/></w:num>').join('')+'</w:numbering>';
  const styleRel = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    [...links].map(([href,id]) => '<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="'+esc(href)+'" TargetMode="External"/>').join('') +
    [...media.keys()].map(id => '<Relationship Id="img'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/'+id+'"/>').join('') + '</Relationships>';
  return zip([
    ...[...media].map(([id,data]) => ({ name: "word/media/" + id, data })),
    { name: "word/numbering.xml", data: Buffer.from(numbering) },
    { name: "word/styles.xml", data: Buffer.from(styles) },
    { name: "word/_rels/document.xml.rels", data: Buffer.from(styleRel) },
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rels, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(document, 'utf8') }
  ]);
}

module.exports = { build };
