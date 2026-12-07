'use strict';

// Preview and export share page coordinates. Rasterize at the requested density.
const CardLayout = (() => {
  const dateFamily = '"Source Han Serif SC", "SimSun", serif';
  const chineseDay = new Intl.NumberFormat('zh-CN-u-nu-hanidec',{useGrouping:false});
  function monthDay(n) {
    if (n < 10) return chineseDay.format(n);
    return (n >= 20 ? chineseDay.format(Math.floor(n/10)) : '')+'十'+(n%10 ? chineseDay.format(n%10) : '');
  }
  function dateLabel(value,format,style) {
    if (!value || format === 'hidden' || (style === 'excerpt' && format === 'auto')) return '';
    if (format === 'numeric' || (style === 'diary' && format === 'auto')) return value.replaceAll('-','.');
    const [,m,d] = value.split('-').map(Number);
    const written = monthDay(m)+'月'+monthDay(d)+'日';
    if (style === 'slip') return written+'记';
    return written+'　星期'+'日一二三四五六'[new Date(value+'T12:00:00Z').getUTCDay()];
  }
  const measure = document.createElement('canvas').getContext('2d');
  // Blend the smaller date, signature and folio type toward the actual paper.
  function secondaryInk(ink,paper) {
    const rgb = [1,3,5].map(i => Math.round(0.85*parseInt(ink.slice(i,i+2),16) + 0.15*parseInt(paper.slice(i,i+2),16)));
    return 'rgb('+rgb.join(',')+')';
  }
  const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
  const glyphs = text => Array.from(segmenter.segment(text), part => part.segment);
  const closing = /^[，。、：；！？）》」』】”’…,.!?:;%〕〉]/u;
  const opening = /[（《「『【“‘(〔〈]$/u;

  function pairPunctuation(parts) {
    const units = [];
    for (let i=0;i<parts.length;i++) {
      const char = parts[i];
      if ((char === '—' || char === '…') && parts[i+1] === char) {
        units.push(char+char);
        i++;
      } else units.push(char);
    }
    return units;
  }

  function lines(text, size, family, maxWidth, vertical = false, indent = 0) {
    measure.font = size + 'px ' + family;
    const result = [];
    const advances = new Map();
    function advance(char) {
      if (vertical) return char === '——' || char === '……' ? 2*size : size;
      if (!advances.has(char)) advances.set(char, measure.measureText(char).width);
      return advances.get(char);
    }
    for (const hardLine of text.split('\n')) {
      const chars = pairPunctuation(glyphs(hardLine));
      if (!chars.length) result.push('');
      for (let start = 0; start < chars.length;) {
        let end = start, used = result.length ? 0 : indent;
        while (end < chars.length && used + advance(chars[end]) <= maxWidth) used += advance(chars[end++]);
        end = Math.max(end, start + 1);
        if (end < chars.length) {
          // Keep short Latin words intact and avoid opening/closing punctuation at a bad break.
          if (/[a-z0-9]/i.test(chars[end]) && /[a-z0-9]/i.test(chars[end-1])) {
            let word = end;
            while (word > start && /[a-z0-9]/i.test(chars[word-1])) word--;
            if (word > start) end = word;
          }
          while (end > start + 1 && (opening.test(chars[end-1]) || closing.test(chars[end]))) end--;
        }
        result.push(chars.slice(start,end).join(''));
        start = end;
      }
    }
    return result;
  }

  function bodyRows(paragraph,size,family,limit,vertical,opts) {
    let first = true;
    const rows = [];
    for (let line of paragraph.split('\n')) {
      let indent = 0;
      if (first && line.trim()) {
        first = false;
        if (opts.firstIndent || opts.flushFirst) line = line.replace(/^[ \t\u00a0\u3000]+/u,'');
        if (opts.firstIndent && limit > 2*size) {
          indent = !vertical && opts.style === 'excerpt' && opts.bodyFrame?.width < 1
            ? Math.min(2*size,Math.max(0,limit-2*size)) : 2*size;
        }
      }
      const wrapped = lines(line,size,family,limit,vertical,indent);
      if (!vertical && wrapped.length > 1) balanceParagraphEnd(wrapped,limit);
      wrapped.forEach((value,i)=>{
        rows.push({value,indent:i === 0 ? indent : 0});
      });
    }
    return rows;
  }

  function balanceParagraphEnd(rows,limit) {
    const last = rows.length-1;
    const ending = rows[last];
    const short = /^(\p{Script=Han}{1,2})[。，！？；、」』）”’]*$/u.exec(ending);
    if (!short) return;
    const previous = rows[last-1];
    const word = words.segment(previous+ending).containing(previous.length-1);
    if (!word || !/^\p{Script=Han}{1,4}$/u.test(word.segment)) return;
    if (Array.from(short[1]).length === 2 && word.index+word.segment.length === previous.length) return;
    const head = previous.slice(0,word.index);
    const tail = previous.slice(word.index)+ending;
    if (opening.test(head) || measure.measureText(head).width < limit*0.65 || measure.measureText(tail).width > limit) return;
    rows[last-1] = head;
    rows[last] = tail;
  }

  function textOp(value, x, y, size, color, align = 'left', vertical = false) {
    return { kind:'text', value, x, y, size, color, align, vertical };
  }
  const rule = (x,y,w,h,color) => ({kind:'rule',x,y,w,h,color});
  const photo = (x,y,w,h,circle) => ({kind:'photo',x,y,w,h,circle});
  function reduceRatio(width,height) {
    let a = width, b = height;
    while (b) [a,b] = [b,a%b];
    return [width/a,height/a];
  }
  function dimensions(opts) {
    if (opts.shape !== 'custom') return {width:1080,height:opts.shape === 'square' ? 1080 : 0};
    const [w,h] = reduceRatio(opts.ratioW,opts.ratioH);
    // Keep comparable type size across shapes and give familiar ratios exact pixel dimensions.
    const unit = 1080/Math.sqrt(w*h);
    if (unit >= 16) return {width:w*Math.round(unit),height:h*Math.round(unit)};
    return {width:Math.round(w*unit),height:Math.round(h*unit)};
  }
  function pages(content, opts) {
    const ink = opts.ink;
    const soft = opts.paper === '#ffffff' && ink === '#000000' ? ink : secondaryInk(ink,opts.paper);
    const list = [];
    const {width,height} = dimensions(opts);
    const margin = Math.round(Math.min(width,height || width)*({narrow:0.065,wide:0.15}[opts.paperMargin] || 0.105));
    const area = width - margin * 2;
    const frame = opts.style === 'excerpt' && opts.bodyFrame;
    const bodyWidth = frame ? area * frame.width : area;
    const banner = opts.style === 'excerpt' && opts.banner && opts.image;
    const bannerPageHeight = height || 1920;
    const landscapeBand = banner && width > bannerPageHeight;
    const pageTop = landscapeBand ? Math.min(margin,Math.round(bannerPageHeight*0.05)) : margin;
    const bannerHeight = Math.round(Math.min(width*9/16,bannerPageHeight*(landscapeBand ? 0.20 : 0.29)));
    const bannerY = bannerPageHeight-bannerHeight-(landscapeBand ? 76 : Math.max(84,Math.round(bannerPageHeight*0.20)));
    const bannerGap = Math.round(Math.min(margin*0.65,bannerPageHeight*(landscapeBand ? 0.025 : 0.045)));
    const bottom = banner ? bannerY-bannerGap : height ? height-Math.max(90,margin) : 1640;
    const scale = opts.textScale || 1;
    const lineFactor = opts.leading ?? 1;
    const gapEm = opts.paragraphGap ?? 0.44;
    let page, y, authorInSlip = false, sourceInSlip = false;
    function begin() {
      page = {ops:[], width, margin, height:1350, folioInk:soft};
      list.push(page);
      y = pageTop;
    }
    function finish() {
      page.height = height || Math.max(1250,Math.min(1800,y+124));
    }
    function flow(rows, size, leading, color, gap = 0, align = 'left', keepTogether = true, body = false, part = null, face = null, tail = 0) {
      if (keepTogether && y + rows.length * leading > bottom && rows.length * leading <= bottom-pageTop && y > pageTop) {
        finish(); begin();
      }
      for (const [i,row] of rows.entries()) {
        if (y + leading + (i === rows.length-1 ? tail : 0) > bottom) { finish(); begin(); }
        const op = textOp(body ? row.value : row,align === 'right' ? width-margin : align === 'center' ? width/2 : margin,y,size,color,align);
        if (body) { op.body = true; op.indent = row.indent; op.x += op.indent; }
        if (part) op.part = part;
        if (face) op.family = face;
        page.ops.push(op);
        y += leading;
      }
      y += gap;
    }

    begin();
    const {style,title,date,author,source,family,image} = opts;
    const label = dateLabel(date,opts.dateFormat || 'auto',style);
    const inline = image && !banner && !opts.backdrop && !opts.freePhoto;
    const hero = inline && style === 'excerpt';
    const titleSize = style === 'slip' ? 44 : 56;
    const titleRows = title ? lines(title,titleSize,family,area) : [];
    const overlayTitle = hero && titleRows.length > 0 && titleRows.length <= 2;
    if (style === 'diary' && !height && content.join('').length < 180) y += 54;
    if (titleRows.length && !overlayTitle) flow(titleRows,titleSize,titleSize*(landscapeBand ? 1.16 : 1.4),ink,landscapeBand ? 10 : 40,'left',true,false,'title');
    if (inline) {
      const circle = style === 'slip';
      const normalHeight = circle ? 256 : 416;
      const photoHeight = height ? Math.min(normalHeight,Math.round(height*0.36)) : normalHeight;
      if (page.ops.length && y+photoHeight+58 > bottom) { finish(); begin(); }
      const photoWidth = circle ? photoHeight : hero ? width : area;
      if (hero && !page.ops.length) y = 0;
      page.ops.push(photo((width-photoWidth)/2,y,photoWidth,photoHeight,circle));
      if (overlayTitle) {
        page.ops.push(rule(0,y,width,photoHeight,'rgba(0,0,0,0.40)'));
        titleRows.forEach((row,i)=>page.ops.push({...textOp(row,margin,y+photoHeight-24-(titleRows.length-i)*70,titleSize,'#fffdf7'),part:'title'}));
      }
      y += photoHeight+58;
    }
    if (style === 'slip') {
      const step = Math.round(55*scale), pitch = Math.round(92*scale*lineFactor);
      const gap = Math.round(step*gapEm);
      let paragraph = 0, remaining = null;
      while (paragraph < content.length) {
        if (y+20+step*3 > bottom-44) { finish(); begin(); }
        const top = Math.max(y+20, height ? 128 : 185);
        const capacity = Math.min(18,Math.floor((bottom-44-top)/step));
        const noteSize = Math.min(26,Math.floor((bottom-top-18)/Math.max(1,glyphs(label).length)));
        const noteLane = label ? 64 : 0;
        const columns = [];
        let offset = 0;
        while (paragraph < content.length) {
          const newParagraph = !remaining;
          if (!remaining) {
            remaining = bodyRows(content[paragraph],step,family,capacity*step,true,opts);
          }
          const next = columns.length ? offset+pitch+(newParagraph ? gap : 0) : 0;
          const room = Math.floor((area-noteLane-step-next)/pitch)+1;
          if (room < 1 || (columns.length && remaining.length > room && step+(remaining.length-1)*pitch <= area-noteLane)) break;
          for (const [i,value] of remaining.splice(0,room).entries()) {
            offset = next+i*pitch;
            columns.push({...value,offset});
          }
          if (remaining.length) break;
          paragraph++; remaining = null;
        }
        const tallest = Math.max(...columns.map(col=>glyphs(col.value).length*step+col.indent));
        const note = paragraph === content.length ? label : '';
        const noteHeight = glyphs(note).length*noteSize;
        const signature = paragraph === content.length && author && glyphs(author).length <= 14 &&
          offset+step+noteLane+66 <= area && glyphs(author).length*28+20 <= bottom-top;
        const authorHeight = signature ? glyphs(author).length*28 : 0;
        const sourceHeight = glyphs(source || '').length*28;
        sourceInSlip = paragraph === content.length && sourceHeight > 0 && sourceHeight <= Math.min(14*28,bottom-top-20)
          && offset+step+noteLane+(signature ? 132 : 66) <= area;
        const creditWidth = (signature ? 66 : 0)+(sourceInSlip ? 66 : 0);
        const blockHeight = Math.max(tallest,noteHeight+18,authorHeight,sourceInSlip ? sourceHeight : 0);
        const startY = Math.max(top,((height || 1250)-blockHeight)/2);
        const right = width/2 + (offset+(note ? noteLane : 0)+creditWidth)/2;
        for (const col of columns) {
          const op = textOp(col.value,right-col.offset,startY+col.indent,step,ink,'center',true);
          op.body = true; page.ops.push(op);
        }
        y = startY+blockHeight+40;
        if (signature) {
          page.ops.push({...textOp(author,right-offset-step/2-36,startY+blockHeight-authorHeight,28,soft,'center',true),part:'author'});
          authorInSlip = true;
        }
        if (sourceInSlip) {
          page.ops.push({...textOp(source,right-offset-step/2-36-(signature ? 66 : 0),startY+blockHeight-sourceHeight,28,soft,'center',true),part:'source'});
        }
        if (note) {
          const x = right-offset-step/2-36-creditWidth;
          const noteY = startY+blockHeight-noteHeight-18;
          page.ops.push({...textOp(note,x,noteY,noteSize,soft,'center',true),family:dateFamily,part:'date'},
            {...rule(x-5,noteY+noteHeight+6,10,10,opts.accent),part:'date'});
        }
        if (paragraph < content.length) { finish(); begin(); }
      }
    } else {
      const size = Math.round(46*scale);
      content.forEach((p,i) => {
        flow(bodyRows(p,size,family,bodyWidth,false,opts),size,Math.round(76*scale*lineFactor),ink,
          i+1 < content.length ? Math.round(size*gapEm) : landscapeBand ? 10 : 38,'left',i > 0,true,null,null,i === content.length-1 && label && !author && !source ? 82 : 0);
      });
    }
    const footerAlign = banner && ['right','center'].includes(opts.align) ? opts.align : style === 'excerpt' ? 'left' : 'right';
    for (const [part,entry] of [['author',authorInSlip ? null : author],['source',sourceInSlip ? null : source]]) {
      if (!entry) continue;
      flow(lines(entry,29,family,area),29,44,soft,0,footerAlign,true,false,part);
    }
    if (label && style === 'slip' && !content.length) {
      const noteHeight = glyphs(label).length*26;
      if (y+noteHeight+22 > bottom) { finish(); begin(); }
      page.ops.push({...textOp(label,margin+13,y,26,soft,'center',true),family:dateFamily,part:'date'},
        {...rule(margin+8,y+noteHeight+6,10,10,opts.accent),part:'date'});
      y += noteHeight+22;
    } else if (label && style !== 'slip') {
      flow([label],28,44,soft,0,footerAlign,true,false,'date',dateFamily);
    }
    finish();
    // Map the wrapped lines back to UTF-16 offsets used by the excerpt textarea.
    const sourceText = content.join('\n\n');
    let cursor = 0;
    for (const sheet of list) {
      let endY = margin;
      for (const op of sheet.ops) {
        const height = op.kind === 'text' ? (op.vertical ? glyphs(op.value).length : 1)*op.size : op.h;
        endY = Math.max(endY,op.y+height);
        if (!op.body || !op.value) continue;
        op.start = sourceText.indexOf(op.value,cursor);
        cursor = op.start+op.value.length;
        if (!op.vertical) {
          const wrapped = cursor < sourceText.length && sourceText[cursor] !== '\n';
          positionLine(op,opts.family,opts.align || 'left',wrapped,bodyWidth-op.indent);
        }
      }
      if (banner) {
        sheet.height = bannerPageHeight;
        const shift = Math.max(0,bottom-endY)*(opts.textY ?? 0.80);
        for (const op of sheet.ops) op.y += shift;
        sheet.ops.push(photo(0,bannerY,width,bannerHeight,false));
      } else if (!height && opts.style !== 'slip') sheet.height = Math.ceil(endY+margin+(list.length>1 ? 44 : 0));
      if (frame) {
        const rows = sheet.ops.filter(op=>op.body);
        if (rows.length) {
          const top = rows[0].y;
          const last = rows[rows.length-1];
          const h = last.y + last.size - top;
          const inset = Math.min(24,margin/2);
          const right = width-inset-bodyWidth;
          const x = margin + frame.x*(frame.x < 0 ? margin-inset : right-margin);
          const floor = banner ? bannerY-bannerGap : sheet.height - (list.length > 1 ? 76 : inset);
          const bottom = Math.max(top,floor-h);
          const newTop = top + frame.y*(frame.y < 0 ? Math.max(0,top-inset) : bottom-top);
          sheet.bodyBox = {x,y:newTop,w:bodyWidth,h,top,area,inset,bottom};
          for (const op of rows) {
            op.x += x-margin;
            op.y += newTop-top;
            for (const run of op.runs || []) run.x += x-margin;
          }
        }
      }
      for (const part of ['title','date','author','source']) {
        const offset = opts[part+'Offset'];
        if (offset && (offset.x || offset.y)) placeBlock(sheet,part,offset,family,list.length > 1);
      }
      if (image && opts.freePhoto) sheet.ops.unshift({...freePhotoFrame(sheet,opts),free:true});
      if (image && opts.backdrop) sheet.ops.unshift(photo(0,0,width,sheet.height,false));
    }
    return list;
  }

  // Move a block within the finished page without changing body wrapping or pagination.
  function placeBlock(sheet,part,offset,family,hasFolio) {
    const block = sheet.ops.filter(op=>op.part === part);
    if (!block.length) return;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const op of block) {
      let x = op.x, w = op.w, h = op.h;
      if (op.kind === 'text') {
        measure.font = op.size+'px '+(op.family || family);
        w = op.vertical ? op.size : measure.measureText(op.value).width;
        h = op.size*(op.vertical ? glyphs(op.value).length : 1);
        x -= op.align === 'right' ? w : op.align === 'center' ? w/2 : 0;
      }
      left = Math.min(left,x); right = Math.max(right,x+w);
      top = Math.min(top,op.y); bottom = Math.max(bottom,op.y+h);
    }
    const inset = Math.min(24,sheet.margin/2);
    const dx = offset.x*(offset.x < 0 ? Math.max(0,left-inset) : Math.max(0,sheet.width-inset-right));
    const dy = offset.y*(offset.y < 0 ? Math.max(0,top-inset) : Math.max(0,sheet.height-(hasFolio ? 76 : inset)-bottom));
    for (const op of block) { op.x += dx; op.y += dy; }
    sheet.ops = sheet.ops.filter(op=>op.part !== part).concat(block);
  }

  const words = new Intl.Segmenter('zh',{granularity:'word'});
  function positionLine(op,family,align,wrapped,area) {
    measure.font = op.size+'px '+family;
    op.width = measure.measureText(op.value).width;
    if (align === 'right') op.x += area-op.width;
    if (align === 'center') op.x += (area-op.width)/2;
    if (align !== 'justify' || !wrapped) return;
    // Distribute space between Chinese glyphs, keeping alphabetic words and emoji intact.
    const segments = [];
    for (const {segment} of words.segment(op.value)) {
      if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(segment)) segments.push(...glyphs(segment));
      else segments.push(segment);
    }
    const parts = pairPunctuation(segments);
    if (parts.length < 2) return;
    const widths = parts.map(text=>measure.measureText(text).width);
    const gap = (area-widths.reduce((sum,w)=>sum+w,0))/(parts.length-1);
    if (gap <= 0 || gap > op.size*0.65) return;
    let x = op.x;
    op.runs = parts.map((text,i)=>{
      const run = {text,x};
      x += widths[i]+gap;
      return run;
    });
    op.width = area;
  }

  function shadeBody(ctx,page,opts,density) {
    const body = page.ops.filter(op=>op.body && op.value);
    if (!body.length) return;
    let left = page.width, top = page.height, right = 0, bottom = 0;
    for (const op of body) {
      const x = op.vertical ? op.x-op.size/2 : op.x;
      left = Math.min(left,x); top = Math.min(top,op.y);
      right = Math.max(right,x+(op.vertical ? op.size : op.width));
      bottom = Math.max(bottom,op.y+(op.vertical ? glyphs(op.value).length : 1)*op.size);
    }
    ctx.save();
    ctx.globalAlpha = 0.48;
    ctx.fillStyle = opts.paper;
    ctx.filter = 'blur('+32*density+'px)';
    ctx.fillRect(left-30,top-30,right-left+60,bottom-top+60);
    ctx.restore();
  }
  const verticalForms = {'，':'︐','。':'︒','、':'︑','：':'︓','；':'︔','！':'︕','？':'︖','…':'︙','—':'︱','（':'︵','）':'︶','「':'﹁','」':'﹂','『':'﹃','』':'﹄','《':'︽','》':'︾','【':'︻','】':'︼'};
  // Fit the original aspect ratio inside the page, then position within the remaining space.
  function freePhotoFrame(page,opts) {
    const ratio = opts.image.naturalHeight/opts.image.naturalWidth;
    const w = Math.min(page.width*opts.photoWidth,page.height*0.9/ratio);
    const h = w*ratio;
    return photo((page.width-w)/2,(page.height-h)*opts.photoY,w,h,false);
  }
  function draw(canvas, all, index, opts, density = 1) {
    const page = all[index];
    const width = page.width;
    canvas.width = width*density;
    canvas.height = Math.floor(page.height)*density;
    const ctx = canvas.getContext('2d');
    ctx.scale(density,density);
    ctx.fillStyle = opts.paper;
    ctx.fillRect(0,0,width,page.height);
    ctx.textBaseline = 'top';
    for (const stored of page.ops) {
      const op = stored.free ? freePhotoFrame(page,opts) : stored;
      ctx.fillStyle = op.color || opts.ink;
      if (op.kind === 'rule') ctx.fillRect(op.x,op.y,op.w,op.h);
      if (op.kind === 'text') {
        ctx.font = op.size + 'px ' + (op.family || opts.family);
        ctx.textAlign = op.align;
        if (op.vertical) glyphs(op.value).forEach((g,i) => ctx.fillText(verticalForms[g] || g,op.x,op.y+i*op.size));
        else if (op.runs) op.runs.forEach(run=>ctx.fillText(run.text,run.x,op.y));
        else ctx.fillText(op.value,op.x,op.y);
      }
      if (op.kind === 'photo') {
        const img = opts.image;
        const {sw,sh,pad} = photoView(op,opts);
        ctx.save();
        ctx.beginPath();
        if (op.circle) ctx.arc(op.x+op.w/2,op.y+op.h/2,op.w/2,0,Math.PI*2);
        else ctx.rect(op.x,op.y,op.w,op.h);
        ctx.clip();
        if (opts.blur) ctx.filter = 'blur('+opts.blur*density+'px)';
        if (opts.backdrop || opts.freePhoto) ctx.globalAlpha = opts.photoOpacity;
        if (stored.free) ctx.drawImage(img,op.x-pad,op.y-pad,op.w+2*pad,op.h+2*pad);
        else ctx.drawImage(img,(img.naturalWidth-sw)*opts.cropX,(img.naturalHeight-sh)*opts.cropY,sw,sh,
          op.x-pad,op.y-pad,op.w+2*pad,op.h+2*pad);
        ctx.restore();
        if ((opts.backdrop || opts.freePhoto) && opts.shade) shadeBody(ctx,page,opts,density);
      }
    }
    if (all.length > 1) {
      ctx.fillStyle = page.folioInk; ctx.font = '27px '+opts.family; ctx.textAlign = 'right';
      ctx.fillText((index+1)+' / '+all.length,width-page.margin,page.height-68);
    }
  }
  function photoView(frame,opts) {
    // Paint beyond the clip so the blur does not fade at the frame edges.
    const pad = 3*opts.blur;
    const w = frame.w+2*pad, h = frame.h+2*pad;
    const scale = Math.max(w/opts.image.naturalWidth,h/opts.image.naturalHeight)*opts.photoZoom;
    return {pad,scale,sw:w/scale,sh:h/scale};
  }
  function textPosition(page,x,y,family) {
    for (const op of page.ops) {
      if (op.start == null) continue;
      measure.font = op.size+'px '+family;
      const glyphList = glyphs(op.value);
      if (op.vertical) {
        if (Math.abs(x-op.x)>op.size/2 || y<op.y || y>op.y+glyphList.length*op.size) continue;
        const n = Math.round((y-op.y)/op.size);
        return op.start+glyphList.slice(0,n).join('').length;
      }
      if (y<op.y || y>op.y+op.size || x<op.x || x>op.x+op.width) continue;
      let position = op.start;
      for (const run of op.runs || [{text:op.value,x:op.x}]) {
        let prefix = '', lastX = run.x;
        for (const char of glyphs(run.text)) {
          prefix += char;
          const nextX = run.x+measure.measureText(prefix).width;
          if (x < (lastX+nextX)/2) return position;
          lastX = nextX; position += char.length;
        }
      }
      return position;
    }
    return null;
  }
  return {pages,draw,photoView,textPosition,reduceRatio,freePhotoFrame};
})();
