'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const context = vm.createContext({Intl,document:{createElement:()=>({getContext:()=>({measureText:text=>({width:[...text].length*28})})})}});
const layout = vm.runInContext(fs.readFileSync(require('node:path').join(__dirname,'../public/cards-layout.js'),'utf8')+'\nCardLayout',context);
const base = {shape:'square',style:'diary',title:'',date:'',family:'serif',paper:'#f7f1e5',ink:'#47392f',accent:'#994f3e',textScale:0.6,align:'justify'};
test('高清按相同页面坐标重绘文字和配图，模糊半径随输出像素倍增',()=>{
  const opts = {...base,backdrop:true,shade:true,blur:3,photoZoom:1,cropX:0.5,cropY:0.5,image:{naturalWidth:800,naturalHeight:600}};
  const pages = layout.pages(['窗外细雨。'],opts);
  function draw(density) {
    const marks = [], filters = [], transforms = [];
    const ctx = new Proxy({
      fillText:(...args)=>marks.push(args),
      drawImage:(...args)=>marks.push(args),
      scale:(...args)=>transforms.push(args),
      set filter(value) { filters.push(value); }
    },{get:(obj,key)=>obj[key] || (()=>{})});
    const sheet = {getContext:()=>ctx};
    layout.draw(sheet,pages,0,opts,density);
    return {sheet,marks,filters,transforms};
  }
  const standard = draw(1), hd = draw(2);
  assert.equal(hd.sheet.width,2*standard.sheet.width);
  assert.equal(hd.sheet.height,2*standard.sheet.height);
  assert.deepEqual(hd.transforms,[[2,2]]);
  assert.deepEqual(hd.marks,standard.marks);
  assert.deepEqual(hd.filters,['blur(6px)','blur(64px)']);
});
test('60% 正文保留全部文字并能分页，三种版式均有有效坐标',()=>{
  for (const style of ['diary','slip','excerpt']) {
    const content = Array.from({length:25},(_,i)=>'第'+i+'段。'+ '窗外的雨声渐渐停了。'.repeat(10));
    const pages = layout.pages(content,{...base,style});
    assert.ok(pages.length>1);
    const text = pages.flatMap(p=>p.ops.filter(o=>o.body).map(o=>o.value)).join('');
    assert.equal(text,content.join(''));
    for (const p of pages) for (const op of p.ops) assert.ok(Number.isFinite(op.x)&&Number.isFinite(op.y));
  }
});
test('自由配图保留正文分页，纵横长图在极端画幅和位置下保持比例且不越界',()=>{
  for (const ratio of [0.1,1,10]) for (const ratioW of [1,3]) {
    const opts={...base,shape:'custom',ratioW,ratioH:ratioW===1?3:1,freePhoto:true,photoWidth:0.9,photoY:1,image:{naturalWidth:1000,naturalHeight:1000*ratio}};
    const content=['测试正文。'.repeat(150)];
    const pages=layout.pages(content,opts);
    const plain=layout.pages(content,{...opts,image:null});
    assert.deepEqual(pages.map(p=>p.height),plain.map(p=>p.height));
    for (const page of pages) {
      const frame=layout.freePhotoFrame(page,opts);
      assert.equal(frame.x,(page.width-frame.w)/2);
      assert.ok(Math.abs(frame.h/frame.w-ratio)<1e-9);
      assert.ok(frame.x>=0&&frame.y>=0&&frame.x+frame.w<=page.width+1e-8&&frame.y+frame.h<=page.height+1e-8);
      assert.equal(page.ops[0].free,true);
    }
  }
});
test('自由配图绘制忽略旧取景和放大，导出使用最新移动坐标',()=>{
  const opts={...base,freePhoto:true,photoWidth:0.4,photoY:0,image:{naturalWidth:1000,naturalHeight:500},blur:0,photoZoom:2,cropX:1,cropY:1,photoOpacity:1};
  const pages=layout.pages(['测试正文'],opts);
  opts.photoY=1;
  const calls=[];
  const ctx=new Proxy({drawImage:(...args)=>calls.push(args)},{get:(o,k)=>o[k]||(()=>{})});
  layout.draw({getContext:()=>ctx},pages,0,opts);
  const frame=layout.freePhotoFrame(pages[0],opts);
  assert.deepEqual(calls[0],[opts.image,frame.x,frame.y,frame.w,frame.h]);
});

test('日记末行日期、竖笺题款与书摘可见性随版式，日期只出现一次',()=>{
  const content=['窗外的树。'.repeat(320)];
  for (const [style,expected] of [['diary','2026.12.04'],['slip','十二月四日记'],['excerpt','']]) {
    const pages=layout.pages(content,{...base,style,date:'2026-12-04',paperMargin:'wide'});
    const notes=pages.flatMap(p=>p.ops.filter(o=>o.kind==='text' && !o.body));
    assert.deepEqual([...notes.map(o=>o.value)],expected ? [expected] : []);
    if (expected) {
      assert.ok(pages.at(-1).ops.includes(notes[0]));
      assert.ok(pages.at(-1).ops.some(o=>o.body));
      assert.equal(notes[0].vertical,style==='slip');
    }
  }
});
test('首行两字留白保留原文及手动换行，纸边和日期可分别更换',()=>{
  const opts={...base,date:'2026-12-04',dateFormat:'written',firstIndent:true,paperMargin:'wide',align:'left'};
  const page=layout.pages(['窗外。\n风起。'],opts)[0];
  const body=page.ops.filter(o=>o.body);
  assert.deepEqual([...body.map(o=>o.value)],['窗外。','风起。']);
  assert.equal(body[0].x-body[1].x,body[0].size*2);
  assert.equal(page.ops.at(-1).value,'十二月四日　星期五');
  const plain=layout.pages(['窗外。'],{...opts,dateFormat:'hidden',paperMargin:'narrow'})[0];
  assert.ok(plain.margin<page.margin);
  assert.ok(plain.ops.every(o=>o.body));
});

test('下方横幅铺满纸宽，诗句和署名齐移，长文各页不压图',()=>{
  const opts={...base,style:'excerpt',shape:'custom',ratioW:1,ratioH:2,banner:true,author:'小记',image:{naturalWidth:600,naturalHeight:400}};
  const content=['第一行。\n第二行。'];
  const upper=layout.pages(content,{...opts,textY:0})[0];
  const lower=layout.pages(content,{...opts,textY:1})[0];
  const shift=lower.ops[0].y-upper.ops[0].y;
  assert.ok(shift>0);
  for(let i=0;i<upper.ops.length-1;i++) assert.ok(Math.abs(lower.ops[i].y-upper.ops[i].y-shift)<1e-6);
  assert.deepEqual(upper.ops.at(-1),lower.ops.at(-1));
  const long=['下雨了。'.repeat(900)];
  for(const [w,h] of [[1,3],[1,1],[3,1]]){
    const sheets=layout.pages(long,{...opts,ratioW:w,ratioH:h,textY:1,textScale:1.5});
    assert.equal(sheets.flatMap(p=>p.ops.filter(o=>o.body).map(o=>o.value)).join(''),long[0]);
    for(const page of sheets){
      const band=page.ops.at(-1);
      assert.equal(band.x,0);assert.equal(band.w,page.width);
      assert.ok(page.ops.filter(o=>o.kind==='text').every(o=>o.y+o.size<=band.y));
    }
  }
});
test('手打空格和段首空行都尊重首行设置，正文点选仍对应原文',()=>{
  const content = ['\n　　风声。\n雨声。','  新段。'];
  for (const style of ['diary','excerpt','slip']) {
    const opts = {...base,style};
    const body = extra=>layout.pages(content,{...opts,...extra}).flatMap(p=>p.ops.filter(op=>op.body && op.value));
    const flush = body({flushFirst:true}), indent = body({firstIndent:true});
    assert.deepEqual([...indent.map(op=>op.value)],['风声。','雨声。','新段。']);
    assert.ok(body({})[0].value.startsWith('　　'));
    for (const [i,op] of indent.entries()) {
      const ref = flush[i];
      assert.equal(content.join('\n\n').slice(op.start,op.start+op.value.length),op.value);
      if(style !== 'slip') assert.equal(op.x-ref.x,i===1 ? 0 : 2*op.size);
      else assert.equal(op.y-indent[1].y,i===1 ? 0 : 2*op.size);
    }
  }
});
test('篇名、日期、署名、出处独立平移，正文坐标、分张和竖笺款印保持一致',()=>{
  for (const style of ['diary','slip','excerpt']) {
    const opts = {...base,style,title:'灯下',author:'山人',source:'窗边手记',date:'2026-12-04',dateFormat:'numeric'};
    const content = ['一夜听雨。'.repeat(180)];
    const orig = layout.pages(content,opts);
    const ops = (p,part)=>p.ops.filter(op=>op.part===part);
    for (const part of ['title','date','author','source']) {
      const moved = layout.pages(content,{...opts,[part+'Offset']:{x:1,y:-1}});
      assert.equal(moved.length,orig.length);
      let changed = false;
      for (const [i,p] of moved.entries()) {
        assert.equal(p.height,orig[i].height);
        assert.deepEqual(p.ops.filter(op=>op.part!==part),orig[i].ops.filter(op=>op.part!==part));
        const before = ops(orig[i],part), after = ops(p,part);
        if(!after.length) continue;
        const dx=after[0].x-before[0].x, dy=after[0].y-before[0].y;
        changed ||= dx!==0 || dy!==0;
        for (const [k,op] of after.entries()) {
          assert.ok(Math.abs(op.x-before[k].x-dx)<1e-7 && Math.abs(op.y-before[k].y-dy)<1e-7);
          assert.ok(op.x>=0 && op.x<=p.width && op.y>=0 && op.y<p.height);
        }
      }
      assert.ok(changed);
    }
  }
});

test('横向横幅用最大字号排两行短诗时，篇名和出处可在同一张纸上读完',()=>{
  const opts={...base,style:'excerpt',shape:'custom',ratioW:3,ratioH:1,textScale:1.5,
    title:'听雨',source:'窗边手记',banner:true,image:{naturalWidth:800,naturalHeight:600}};
  const pages=layout.pages(['雨过空庭。\n一枝竹影落上书页。'],opts);
  assert.equal(pages.length,1);
  const text=pages[0].ops.filter(op=>op.kind==='text');
  assert.deepEqual([...text.map(op=>op.value)],['听雨','雨过空庭。','一枝竹影落上书页。','窗边手记']);
  assert.equal(text[1].size,69);
  assert.ok(text.every(op=>op.y+op.size<=pages[0].ops.at(-1).y));
});

test('竖笺短出处与作者、日期同列组落款，长出处以横排完整保留',()=>{
  const opts={...base,style:'slip',date:'2026-12-04',author:'山人'};
  for(const source of ['窗边手记','窗边手记'.repeat(10)]){
    const ops=layout.pages(['雨过空庭。'],{...opts,source}).flatMap(page=>page.ops);
    const credits=ops.filter(op=>['author','date','source'].includes(op.part) && op.kind==='text');
    const rows=credits.filter(op=>op.value!=='山人' && op.family==null);
    assert.equal(rows.map(op=>op.value).join(''),source);
    assert.ok(rows.every(op=>op.vertical===(source.length<=14)));
    if(source.length<=14) assert.ok(credits[0].x>rows[0].x && rows[0].x>credits.at(-1).x);
  }
});
test('中式破折号和省略号自动换行时成对，两端对齐也保留完整符号',()=>{
  for (const style of ['excerpt','slip']) {
    for (const pair of ['——','……']) {
      for (let n=1;n<=32;n++) {
        const text='春'.repeat(n)+pair+'雨'.repeat(35);
        const rows=layout.pages([text],{...base,style}).flatMap(page=>page.ops.filter(op=>op.body));
        assert.equal(rows.map(row=>row.value).join(''),text);
        assert.ok(rows.some(row=>row.value.includes(pair)));
        for (const row of rows) {
          if (row.runs && row.value.includes(pair)) assert.ok(row.runs.some(run=>run.text.includes(pair)));
        }
      }
    }
  }
});

test('自动折行尽量收拢段末孤字，并保留手动单字行及其原文位置',()=>{
  const opts={...base,style:'excerpt',align:'left'};
  const text='春'.repeat(28)+'处置它。';
  const body=s=>layout.pages([s],opts).flatMap(page=>page.ops.filter(op=>op.body));
  const joined=body(text), manual=body(text.replace('它。','\n它。'));
  assert.equal(joined.at(-1).value,'处置它。');
  assert.equal(joined.at(-1).start,text.indexOf('处置'));
  assert.equal(manual.at(-1).value,'它。');
});

test('书摘正文改宽后按新行宽分页，移动保留每行和独立落款',()=>{
  const text = Array.from({length:20},(_,n)=>'第'+n+'段，窗外下起雨来。'.repeat(9));
  const opts = {...base,style:'excerpt',source:'窗边手记'};
  const normal = layout.pages(text,opts);
  const frame = (width,x,y)=>layout.pages(text,{...opts,bodyFrame:{width,x,y}});
  const restored = frame(1,0,0);
  assert.deepEqual(restored.map(p=>p.ops),normal.map(p=>p.ops));
  const narrow = frame(.55,0,0), moved = frame(.55,.8,.9);
  assert.ok(narrow.length>normal.length);
  assert.equal(moved.length,narrow.length);
  const rows = p=>p.ops.filter(op=>op.body);
  assert.equal(narrow.flatMap(rows).map(op=>op.value).join(''),text.join(''));
  for (const [i,page] of moved.entries()) {
    assert.deepEqual(page.ops.filter(op=>!op.body),narrow[i].ops.filter(op=>!op.body));
    const box = page.bodyBox;
    if (!box) continue;
    assert.ok(box.x>page.margin && box.x+box.w<=page.width && box.y+box.h<=page.height-68);
    for (const [j,row] of rows(page).entries()) {
      const old = rows(narrow[i])[j];
      assert.equal(row.start,old.start);
      assert.equal(row.value,old.value);
      assert.ok(Math.abs(row.x-old.x-box.x+page.margin)<1e-6);
      (row.runs || []).forEach((run,k)=>assert.ok(Math.abs(run.x-old.runs[k].x-box.x+page.margin)<1e-6));
    }
  }
});
