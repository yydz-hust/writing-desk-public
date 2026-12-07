'use strict';

(() => {
  const defaultFont = 'ysong';
  const dialog = $('cardDialog'), canvas = $('cardCanvas');
  for (const panel of [dialog,$('cardZoomDialog')]) {
    panel.addEventListener('keydown',ev=>ev.stopPropagation());
  }
  let content = [], options, pages = [], index = 0, photoRequest = 0, localUrl = '', loading = false, saving = false;
  let visibleBodyStart, opening = 0, original = [], movedSource = null;
  const positionParts = [['Title','title'],['Date','date'],['Author','author'],['Source','source']];
  const textScales = [0.6,0.7,0.8,0.9,1,1.15,1.3,1.5];

  const papers = $('cardPapers');
  papers.replaceChildren(...PaperInk.palettes.map(PaperInk.swatch));
  function applyPalette(button) {
    options.paper = button.dataset.paper;
    options.accent = button.dataset.accent;
    setInk(button.dataset.ink);
  }
  function setInk(value, custom = false) {
    options.customInk = custom;
    options.ink = value;
    $('cardInk').value = value;
    $('cardResetInk').disabled = !custom;
  }

  function useFont(key) {
    options.family = fontStack(key);
    PaperInk.updateSwatches(papers,key);
    if (!options.customInk) setInk(papers.querySelector('[aria-pressed="true"]').dataset.ink);
  }

  function paragraphs(root) {
    const result = [];
    let part = '';
    function flushPart() {
      if (part) result.push(part.replace(/\u00a0/g,' '));
      part = '';
    }
    function visit(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (!(node.nodeValue.trim() === '' && /\n/.test(node.nodeValue) && !part)) part += node.nodeValue;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) { node.childNodes.forEach(visit); return; }
      if (node.matches('img,script,style,button')) return;
      if (node.hasAttribute('data-input-line') && !node.textContent.trim()) return;
      if (node.matches('br')) { part += '\n'; return; }
      const block = node.matches('p,div,li,h1,h2,h3,h4,blockquote,ul,ol');
      if (block) flushPart();
      if (node.matches('li')) part += node.parentElement?.matches('ol') ? (Array.from(node.parentElement.children).indexOf(node)+1)+'. ' : '• ';
      node.childNodes.forEach(visit);
      if (block) flushPart();
    }
    root.childNodes.forEach(visit);
    flushPart();
    while (result.length && !result[result.length-1].trim()) result.pop();
    return result;
  }

  function pressed(id,attr,value) {
    for (const button of $(id).querySelectorAll('button')) button.setAttribute('aria-pressed',String(button.dataset[attr] === value));
  }
  function exportDensity() { return prefs.cardDensity === 1 ? 1 : 2; }
  function showOutputSize() {
    const density = exportDensity();
    const size = invalidRatio() ? '' : canvas.width*density+' × '+canvas.height*density+' 像素';
    $('cardRatioSize').textContent = $('cardQualitySize').textContent = size;
    const label = density === 2 ? '高清 2×' : '标准 1×';
    $('cardQualityLabel').textContent = label;
    $('cardQualityButton').setAttribute('aria-label','导出清晰度，'+label);
  }
  $('cardDensity').onclick = ev => {
    const button = ev.target.closest('button[data-density]');
    if (!button) return;
    prefs.cardDensity = Number(button.dataset.density);
    savePrefs();
    pressed('cardDensity','density',button.dataset.density);
    showOutputSize();
    $('cardQualityPanel').hidePopover();
    $('cardQualityButton').focus();
  };
  function refreshPage() {
    visibleBodyStart = pages[index].ops.find(op=>op.start != null)?.start;
    CardLayout.draw(canvas,pages,index,options);
    syncBodyBox();
    if (!mini.hidden) drawMini();
    showOutputSize();
    canvas.toggleAttribute('data-photo',pages[index].ops.some(op=>op.kind === 'photo'));
    $('cardCount').textContent = '第 '+(index+1)+' 张 / 共 '+pages.length+' 张';
    const single = pages.length === 1;
    for (const id of ['cardPrev','cardNext','cardCount']) $(id).hidden = single;
    $('cardEditScope').textContent = single ? '仅用于本次成图' : '全文编辑 · 当前第 '+(index+1)+' 张';
    $('cardPrev').disabled = index === 0;
    $('cardNext').disabled = index >= pages.length-1;
    $('cardSave').textContent = pages.length > 1 ? '保存 '+pages.length+' 张 PNG' : '保存 PNG';
    $('cardCopy').textContent = pages.length > 1 ? '复制本张' : '复制图片';
    $('cardSave').title = pages.length > 1 ? '下载 ZIP，内含按阅读顺序编号的 PNG' : '下载当前图片';
  }
  function render(caret) {
    if (!dialog.open) return;
    options.title = $('cardTitle').value.trim();
    options.dateFormat = $('cardDateFormat').value;
    options.paperMargin = $('cardMargin').value;
    $('cardBodyPosition').hidden = options.style !== 'excerpt';
    options.bodyFrame = {width:Number($('cardBodyWidth').value)/100,
      x:Number($('cardBodyX').value)/100,y:Number($('cardBodyY').value)/100};
    options.firstIndent = $('cardIndent').value === '2';
    options.flushFirst = $('cardIndent').value === '0';
    for (const [name,part] of positionParts) {
      options[part+'Offset'] = {x:Number($('card'+name+'X').value)/100,y:Number($('card'+name+'Y').value)/100};
    }
    options.date = $('cardDate').value;
    $('cardPickDate').hidden = !!options.date;
    $('cardDate').tabIndex = options.date ? 0 : -1;
    options.author = $('cardAuthor').value.trim();
    options.source = $('cardSource').value.trim();
    options.align = $('cardAlign').value;
    $('cardAlignRow').hidden = options.style === 'slip';
    options.leading = Number($('cardLeading').value);
    options.paragraphGap = Number($('cardGap').value);
    $('cardLineLabel').textContent = options.style === 'slip' ? '列距' : '行距';
    readPhotoControls();
    const font = $('cardFonts').querySelector('[aria-pressed="true"]');
    $('cardTypeSummary').textContent = font.textContent+' · '+(options.textScale === 1 ? '标准字号' : $('cardSizeLabel').textContent);
    $('cardPaperChip').style.backgroundColor = options.paper;
    $('cardPaperSummary').textContent = papers.querySelector('[aria-pressed="true"]').textContent;
    $('cardPhotoSummary').textContent = options.image ? $('cardPlacement').selectedOptions[0].textContent : '无';
    const previousStart = visibleBodyStart;
    pages = CardLayout.pages(content,options);
    if (typeof caret === 'number') {
      const current = pages.findLastIndex(sheet=>sheet.ops.some(op=>op.start != null && op.start <= caret));
      index = Math.max(0,current);
    }
    index = Math.min(index,pages.length-1);
    for (const [name,part] of positionParts) {
      $('card'+name+'Position').hidden = !pages.some(p=>p.ops.some(op=>op.part === part));
    }
    refreshPage();
    if (!edit.hidden && typeof caret !== 'number' && previousStart !== visibleBodyStart) locateExcerpt();
    $('cardRestart').disabled = loading || saving;
    $('cardSave').disabled = $('cardCopy').disabled = loading || saving || invalidRatio() || (!options.image && !content.length);
  }
  const mini = $('cardMiniPreview');
  function drawMini() {
    const height = Math.max(1,Math.round(360*canvas.height/canvas.width));
    if (mini.width !== 360 || mini.height !== height) { mini.width = 360; mini.height = height; }
    mini.getContext('2d').drawImage(canvas,0,0,mini.width,mini.height);
  }
  function showMini(ev) {
    if (!ev.target.matches('input[type="range"]') || !matchMedia('(max-width:680px)').matches) return;
    const above = ev.target.getBoundingClientRect().top > innerHeight/2;
    mini.style.top = above ? '8dvh' : 'auto';
    mini.style.bottom = above ? 'auto' : '12dvh';
    mini.hidden = false;
    drawMini();
  }
  dialog.addEventListener('pointerdown',showMini);
  dialog.addEventListener('keydown',ev=>{ if (/^(Arrow|Page|Home|End)/.test(ev.key)) showMini(ev); });
  for (const event of ['pointerup','pointercancel','keyup']) window.addEventListener(event,()=>{ mini.hidden = true; },true);

  window.addEventListener('blur',()=>{ mini.hidden = true; });

  // Drafts live only in this window. Store the original file, not a decoded bitmap or a revoked blob URL.
  const drafts = new Map();
  const draftFields = [...dialog.querySelectorAll('.card-options select,.card-options input[id]')]
    .filter(el=>!['cardFile','cardPhoto','cardRatioW','cardRatioH','cardRatioSlide'].includes(el.id));
  let draftKey, inputImages, localFile, selectedScope;
  function saveDraft() {
    const fields = draftFields.map(el=>el.type === 'checkbox' ? el.checked : el.value);
    const photo = $('cardPhoto').selectedOptions[0];
    drafts.set(draftKey,{fields, original:original.join('\n\n'),text:excerpt.value,
      style:options.style,shape:options.shape,ratioW:options.ratioW,ratioH:options.ratioH,textScale:options.textScale,
      font:$('cardFonts').querySelector('[aria-pressed="true"]').dataset.fontKey,
      paper:papers.querySelector('[aria-pressed="true"]').dataset.paper,
      photo:photo?.dataset.local === undefined ? photo?.value : null, file:photo?.dataset.local !== undefined ? localFile : null,
      index,movedSource,customInk:options.customInk});
  }
  async function resumeDraft(draft,entry) {
    Object.assign(options,{style:draft.style,shape:draft.shape,ratioW:draft.ratioW,ratioH:draft.ratioH,textScale:draft.textScale});
    useFont(draft.font);
    pressed('cardTemplates','style',draft.style); pressed('cardFonts','fontKey',draft.font);
    pressed('cardPapers','paper',draft.paper); applyPalette(papers.querySelector('[aria-pressed="true"]'));
    showFrame(); showSize();
    if (draft.file) addLocalPhoto(draft.file);
    else $('cardPhoto').value = draft.photo || '';
    if ($('cardPhoto').value) await choosePhoto();
    if (entry !== opening) return;
    draftFields.forEach((el,i)=>{ if (el.type === 'checkbox') el.checked = draft.fields[i]; else el.value = draft.fields[i]; });
    setInk($('cardInk').value,draft.customInk);
    if (draft.text !== draft.original) excerpt.value = draft.text;
    movedSource = draft.movedSource;
    editExcerpt();
    index = Math.min(draft.index,pages.length-1);
    render();
  }
  async function open(selected,restart = false) {
    if (!state.current || (dialog.open && !restart)) return;
    if (!restart) {
      const range = selected ? selectionRange() : null;
      if (selected && (!range || !docEl.contains(range.commonAncestorContainer))) return;
      const root = range ? range.cloneContents() : docEl;
      original = paragraphs(root);
      inputImages = [...new Set([...root.querySelectorAll('img[data-image]')].map(el=>el.src))];
      let scope = 'doc';
      if (range) {
        const prefix = range.cloneRange();
        prefix.selectNodeContents(docEl); prefix.setEnd(range.startContainer,range.startOffset);
        scope = [prefix.toString().length,original.join('\n\n'),inputImages];
      }
      selectedScope = selected;
      draftKey = JSON.stringify([state.current.p,scope]);
    }
    const draft = drafts.get(draftKey);
    content = original;
    movedSource = null;
    excerpt.value = original.join('\n\n');
    excerpt.setSelectionRange(0,0);
    excerpt.scrollTop = 0;
    visibleBodyStart = undefined;
    setEditorOpen(false);
    for (const group of dialog.querySelectorAll('.card-group')) group.open = false;
    $('cardAlign').value = 'justify';
    $('cardShade').checked = true;
    $('cardLeading').value = '1';
    $('cardGap').value = '0.44';
    $('cardDateFormat').value = 'auto';
    $('cardMargin').value = 'standard';
    $('cardBodyPosition').open = false;
    resetBodyFrame();
    $('cardIndent').value = 'original';
    for (const [name] of positionParts) {
      $('card'+name+'Position').open = false;
      $('card'+name+'X').value = $('card'+name+'Y').value = '0';
    }
    $('cardRestore').disabled = $('cardToSource').disabled = true;
    const images = inputImages;
    if (!content.some(t=>t.trim()) && !images.length) { toast('这篇文稿还没有可以排版的内容'); return; }
    const date = state.current.p.match(/^diary\/\d{4}\/(\d{4}-\d{2}-\d{2})/)?.[1] || '';
    const title = $('docTitle').textContent.trim();
    const entry = ++opening;
    options = {style:'diary',family:fontStack(defaultFont),image:null,...(restart ? {shape:'auto',ratioW:3,ratioH:4} : framePreference()),textScale:1};
    $('cardTitle').value = date && title === describe(state.current.p).title ? '' : title;
    $('cardDate').value = date;
    $('cardSource').value = '';
    $('cardAuthor').value = '';
    $('cardPlacement').value = 'inline';
    $('cardTextY').value = '80';
    resetFreePhoto();
    $('cardOpacity').value = '32';
    $('cardBlur').value = '0';
    $('cardPhoto').replaceChildren(new Option('素纸，无配图',''));
    images.forEach((src,i)=>$('cardPhoto').add(new Option('本篇插图 '+(i+1),src)));
    $('cardCropRow').hidden = true;
    $('cardCrop').value = $('cardCropY').value = '50';
    $('cardPhotoZoom').value = '100';
    $('cardStatus').textContent = '';
    $('cardScope').textContent = selected ? '当前选段' : '当前篇章';
    index = 0;
    showFrame();
    pressed('cardDensity','density',String(exportDensity()));
    showSize();
    pressed('cardTemplates','style',options.style);
    const defaultPaper = [...papers.children].find(button=>button.textContent === '素刊');
    pressed('cardPapers','paper',defaultPaper.dataset.paper);
    useFont(defaultFont);
    applyPalette(defaultPaper);
    pressed('cardFonts','fontKey',$('cardSongFont').dataset.fontKey);
    if ($('exportDialog').open) $('exportDialog').close();
    hideSelPop();
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('.card-options').inert = true;
    loading = true;
    render();
    await fontAvailability;
    if (entry !== opening) return;
    const song = $('cardSongFont');
    const useSystemSong = $('fontSelect').querySelector('[value="ysong"]').disabled;
    song.dataset.fontKey = useSystemSong ? 'song' : 'ysong';
    song.textContent = useSystemSong ? '宋体' : '思源宋体';
    song.style.fontFamily = fontStack(song.dataset.fontKey);
    for (const b of $('cardFonts').children) b.disabled = b !== song && !!$('fontSelect').querySelector('option[value="'+b.dataset.fontKey+'"]')?.disabled;
    const key = song.dataset.fontKey;
    useFont(key);
    pressed('cardFonts','fontKey',key);
    loading = false;
    if (draft) await resumeDraft(draft,entry);
    if (entry !== opening) return;
    dialog.querySelector('.card-options').inert = false;
    render();
    if (!draft && !content.some(t=>t.trim()) && images.length) { $('cardPhoto').value = images[0]; choosePhoto(); }
  }

  async function choosePhoto() {
    const req = ++photoRequest, src = $('cardPhoto').value;
    options.image = null;
    $('cardCrop').value = $('cardCropY').value = '50';
    $('cardPhotoZoom').value = '100';
    $('cardCropRow').hidden = true;
    loading = !!src;
    $('cardStatus').textContent = src ? '正在读取配图…' : '';
    render();
    if (!src) return;
    const img = new Image();
    try {
      img.src = src;
      await img.decode();
      if (req !== photoRequest) return;
      options.image = img;
      $('cardCropRow').hidden = false;
      $('cardStatus').textContent = '';
    } catch {
      if (req !== photoRequest) return;
      $('cardPhoto').value = '';
      $('cardStatus').textContent = '图片读取失败，请重新选择。';
    } finally {
      if (req === photoRequest) { loading = false; render(); }
    }
  }
  function addLocalPhoto(file) {
    localFile = file;
    if (localUrl) { URL.revokeObjectURL(localUrl); $('cardPhoto').querySelector('[data-local]')?.remove(); }
    localUrl = URL.createObjectURL(file);
    const option = new Option(file.name,localUrl,true,true);
    option.dataset.local = '';
    $('cardPhoto').add(option);
  }
  $('cardFile').onchange = () => {
    const file = $('cardFile').files[0];
    if (!file) return;
    addLocalPhoto(file);
    $('cardFile').value = '';
    choosePhoto();
  };
  $('cardUpload').onclick = ()=>$('cardFile').click();
  $('cardPhoto').onchange = choosePhoto;
  const workbench = dialog.querySelector('.card-workbench');
  const narrowPreview = new IntersectionObserver(([entry])=>{
    $('cardPeek').hidden = !dialog.open || entry.intersectionRatio > 0.15;
  },{root:workbench,threshold:[0,0.15,1]});
  narrowPreview.observe(canvas);
  $('cardPeek').onclick = $('cardZoom').onclick = () => {
    const large = $('cardZoomDialog').querySelector('canvas');
    CardLayout.draw(large,pages,index,options,exportDensity());
    $('cardZoomCount').textContent = $('cardCount').textContent;
    $('cardZoomDialog').showModal();
    large.parentElement.scrollTop = 0;
  };
  $('cardZoomClose').onclick = () => $('cardZoomDialog').close();
  function readPhotoControls() {
    options.backdrop = $('cardPlacement').value === 'background';
    options.freePhoto = $('cardPlacement').value === 'free';
    options.photoWidth = Number($('cardPhotoWidth').value)/100;
    $('cardBannerOption').hidden = options.style !== 'excerpt';
    options.banner = options.style === 'excerpt' && $('cardPlacement').value === 'banner';
    options.textY = Number($('cardTextY').value)/100;
    $('cardTextYRow').hidden = !options.banner;
    options.photoY = Number($('cardPhotoY').value)/100;
    $('cardFreeControls').hidden = !options.freePhoto;
    $('cardCropControls').hidden = options.freePhoto;
    $('cardPhotoHint').textContent = options.freePhoto
      ? '配图水平居中，可在预览中上下拖动或用滑杆调整。'
      : options.banner ? '拖动「文字上下」可一起移动正文和落款。横幅铺满纸宽，在预览中拖动可调整取景。'
      : '可在预览中拖动取景，放大后可移动的范围更大。';
    options.photoOpacity = Number($('cardOpacity').value)/100;
    options.shade = $('cardShade').checked;
    options.blur = Number($('cardBlur').value);
    options.photoZoom = Number($('cardPhotoZoom').value)/100;
    options.cropX = Number($('cardCrop').value)/100;
    options.cropY = Number($('cardCropY').value)/100;
    $('cardShadeRow').hidden = $('cardOpacityRow').hidden = !(options.backdrop || options.freePhoto);
  }
  function resetFreePhoto() {
    $('cardPhotoWidth').value = '45';
    $('cardPhotoY').value = '50';
  }
  $('cardPhotoReset').onclick = () => { resetFreePhoto(); render(); };
  $('cardPlacement').onchange = () => {
    if ($('cardPlacement').value === 'free') $('cardOpacity').value = '100';
    if ($('cardPlacement').value === 'background') $('cardOpacity').value = '32';
    index = 0; render();
  };
  $('cardCropRow').oninput = ev => {
    if (ev.target === $('cardTextY')) { render(); return; }
    if (ev.target.type === 'range' || ev.target === $('cardShade')) { readPhotoControls(); refreshPage(); }
  };
  function canvasPoint(ev) {
    const rect = canvas.getBoundingClientRect();
    const scale = Math.min(rect.width/canvas.width,rect.height/canvas.height);
    const x = (ev.clientX-rect.left-(rect.width-canvas.width*scale)/2)/scale;
    const y = (ev.clientY-rect.top-(rect.height-canvas.height*scale)/2)/scale;
    return {x,y,scale};
  }
  const bodyBox = $('cardBodyBox'), position = $('cardBodyPosition');
  function syncBodyBox() {
    const box = pages[index]?.bodyBox;
    bodyBox.hidden = !box || !dialog.open || !position.open || !$('cardTypeGroup').open;
    if (bodyBox.hidden) return;
    const rect = canvas.getBoundingClientRect(), stage = bodyBox.offsetParent.getBoundingClientRect();
    const scale = Math.min(rect.width/canvas.width,rect.height/canvas.height);
    Object.assign(bodyBox.style,{
      left:rect.left-stage.left+(rect.width-canvas.width*scale)/2+box.x*scale+'px',
      top:rect.top-stage.top+(rect.height-canvas.height*scale)/2+box.y*scale+'px',
      width:box.w*scale+'px',height:box.h*scale+'px'
    });
  }
  new ResizeObserver(syncBodyBox).observe(canvas);
  for (const el of [position,$('cardTypeGroup')]) el.addEventListener('toggle',syncBodyBox);
  function resetBodyFrame() {
    for (const id of ['cardBodyX','cardBodyY','cardBodyWidth']) $(id).value = $(id).defaultValue;
  }
  $('cardBodyReset').onclick = () => { resetBodyFrame(); render(); };
  position.oninput = () => render();
  let bodyDrag;
  bodyBox.onpointerdown = ev => {
    if (!ev.isPrimary || ev.button !== 0) return;
    const box = pages[index].bodyBox;
    bodyDrag = {...box, edge:ev.target.dataset.edge, clientX:ev.clientX,clientY:ev.clientY,scale:canvasPoint(ev).scale};
    ev.preventDefault();
    bodyBox.setPointerCapture(ev.pointerId);
  };
  function sliderOffset(value,origin,min,max) {
    const travel = value < origin ? origin-min : max-origin;
    return travel > 0 ? (value-origin)*100/travel : 0;
  }
  bodyBox.onpointermove = ev => {
    const d = bodyDrag;
    if (!d || !ev.isPrimary) return;
    const dx = (ev.clientX-d.clientX)/d.scale, dy = (ev.clientY-d.clientY)/d.scale;
    let x = d.x+dx, width = d.w;
    if (d.edge) {
      const left = d.edge === 'left';
      const available = left ? d.x+d.w-d.inset : canvas.width-d.inset-d.x;
      width = Math.max(d.area*0.30,Math.min(d.area,available,d.w+(left ? -dx : dx)));
      $('cardBodyWidth').value = width/d.area*100;
      x = left ? d.x+d.w-width : d.x;
    } else $('cardBodyY').value = sliderOffset(d.y+dy,d.top,d.inset,d.bottom);
    $('cardBodyX').value = sliderOffset(x,pages[index].margin,d.inset,canvas.width-d.inset-width);
    render();
  };
  bodyBox.onlostpointercapture = () => { bodyDrag = null; };
  let drag, press;
  canvas.addEventListener('pointerdown', ev => {
    if (!ev.isPrimary || ev.button !== 0) return;
    press = {x:ev.clientX,y:ev.clientY};
    if (!pages[index]?.ops.some(op=>op.kind === 'photo')) return;
    const pic = photoFrame();
    if (!pic || !options.image) return;
    const {x,y,scale} = canvasPoint(ev);
    if (x < pic.x || x > pic.x+pic.w || y < pic.y || y > pic.y+pic.h) return;
    if (options.freePhoto) {
      drag = {free:true,x:ev.clientX,y:ev.clientY,scale,
        roomY:pages[index].height-pic.h,photoY:options.photoY};
      canvas.setPointerCapture(ev.pointerId);
      return;
    }
    const img = options.image;
    const view = CardLayout.photoView(pic,options);
    const dx = (img.naturalWidth-view.sw)*view.scale*scale;
    const dy = (img.naturalHeight-view.sh)*view.scale*scale;
    drag = {dx,dy,x:ev.clientX,y:ev.clientY,cropX:options.cropX,cropY:options.cropY};
    canvas.setPointerCapture(ev.pointerId);
  });
  canvas.addEventListener('pointermove', ev => {
    if (press && Math.hypot(ev.clientX-press.x,ev.clientY-press.y)>4) press = null;
    if (!drag || press) return;
    if (drag.free) {
      if (drag.roomY > 1) $('cardPhotoY').value = 100*(drag.photoY+(ev.clientY-drag.y)/drag.scale/drag.roomY);
      readPhotoControls(); refreshPage(); return;
    }
    if (drag.dx > 1) $('cardCrop').value = 100*(drag.cropX-(ev.clientX-drag.x)/drag.dx);
    if (drag.dy > 1) $('cardCropY').value = 100*(drag.cropY-(ev.clientY-drag.y)/drag.dy);
    readPhotoControls();
    refreshPage();
  });
  canvas.addEventListener('lostpointercapture', () => { drag = null; });
  $('cardPickDate').onclick = () => {
    const input = $('cardDate');
    if (input.showPicker) input.showPicker();
    else { $('cardPickDate').hidden = true; input.tabIndex = 0; input.focus(); }
  };
  for (const id of ['cardTitle','cardDate','cardSource','cardAuthor']) $(id).oninput = render;
  for (const [name,part] of positionParts) {
    const x = $('card'+name+'X'), y = $('card'+name+'Y');
    const update = () => {
      const hasPart = page => page.ops.some(op=>op.part === part);
      if (!hasPart(pages[index])) index = Math.max(0,pages.findIndex(hasPart));
      render();
    };
    x.oninput = y.oninput = update;
    $('card'+name+'Reset').onclick = () => { x.value = y.value = '0'; update(); };
  }
  function choices(id,key,apply) {
    $(id).onclick = ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      pressed(id,key,b.dataset[key]); apply(b.dataset[key],b); index = 0; render();
    };
  }
  function showSize() {
    const n = textScales.indexOf(options.textScale);
    $('cardSizeLabel').textContent = options.textScale === 1 ? '标准' : Math.round(100*options.textScale)+'%';
    $('cardSmaller').disabled = n === 0;
    $('cardLarger').disabled = n === textScales.length-1;
  }
  function resizeText(delta) {
    options.textScale = textScales[textScales.indexOf(options.textScale)+delta];
    showSize(); render(edit.hidden ? visibleBodyStart : excerpt.selectionStart);
  }
  $('cardSmaller').onclick = () => resizeText(-1);
  $('cardLarger').onclick = () => resizeText(1);
  function ratioAllowed(w,h) {
    return [w,h].every(n=>Number.isInteger(n) && n>0 && n<=9999) && w*3>=h && h*3>=w;
  }
  function invalidRatio() {
    return options.shape === 'custom' && !ratioAllowed($('cardRatioW').valueAsNumber,$('cardRatioH').valueAsNumber);
  }
  function framePreference() {
    const frame = prefs.cardFrame;
    if (frame && ['custom','auto','square'].includes(frame.shape) && ratioAllowed(frame.ratioW,frame.ratioH)) return frame;
    return {shape:'auto',ratioW:3,ratioH:4};
  }
  function showFrame() {
    const {shape,ratioW,ratioH} = options;
    pressed('cardShape','shape',shape);
    $('cardRatio').hidden = shape !== 'custom';
    $('cardRatioW').value = ratioW; $('cardRatioH').value = ratioH;
    $('cardRatioSlide').value = ratioW>=ratioH ? 100*(ratioW/ratioH-1) : 100*(1-ratioH/ratioW);
    $('cardRatioSlide').setAttribute('aria-valuetext',ratioW+' 比 '+ratioH);
    for (const id of ['cardRatioW','cardRatioH']) $(id).removeAttribute('aria-invalid');
    $('cardRatioError').hidden = true;
  }
  function photoFrame() {
    const isPhoto = op => op.kind === 'photo';
    if (options.freePhoto && options.image) return CardLayout.freePhotoFrame(pages[index],options);
    return pages[index].ops.find(isPhoto) || pages.find(sheet=>sheet.ops.some(isPhoto))?.ops.find(isPhoto);
  }
  function photoCenter() {
    const frame = options.image && !options.freePhoto && photoFrame();
    if (!frame) return null;
    const {sw,sh} = CardLayout.photoView(frame,options);
    const image = options.image;
    return {x:(image.naturalWidth-sw)*options.cropX+sw/2,y:(image.naturalHeight-sh)*options.cropY+sh/2};
  }
  function changeFrame(shape,ratioW,ratioH,center = photoCenter()) {
    Object.assign(options,{shape,ratioW,ratioH});
    showFrame();
    render(visibleBodyStart);
    const frame = center && photoFrame();
    if (frame) {
      const {sw,sh} = CardLayout.photoView(frame,options);
      function recenter(input,total,span,point) {
        if (total-span > 0.01) input.value = 100*(point-span/2)/(total-span);
      }
      recenter($('cardCrop'),options.image.naturalWidth,sw,center.x);
      recenter($('cardCropY'),options.image.naturalHeight,sh,center.y);
      readPhotoControls(); refreshPage();
    }
    prefs.cardFrame = {shape,ratioW,ratioH};
    savePrefs();
  }
  $('cardShape').onclick = ev => {
    const button = ev.target.closest('button');
    if (button && button.dataset.shape !== options.shape) changeFrame(button.dataset.shape,options.ratioW,options.ratioH);
  };
  let slideCenter;
  $('cardRatioSlide').onchange = () => { slideCenter = null; };
  $('cardRatioSlide').oninput = ev => {
    slideCenter ??= photoCenter();
    const value = Number(ev.target.value);
    changeFrame('custom',...CardLayout.reduceRatio(100+Math.max(0,value),100+Math.max(0,-value)),slideCenter);
  };
  for (const id of ['cardRatioW','cardRatioH']) $(id).oninput = () => {
    if (invalidRatio()) {
      $('cardRatioError').hidden = false;
      showOutputSize();
      $(id).setAttribute('aria-invalid','true');
      $('cardSave').disabled = $('cardCopy').disabled = true;
      return;
    }
    changeFrame('custom',$('cardRatioW').valueAsNumber,$('cardRatioH').valueAsNumber);
  };
  const excerpt = $('cardExcerpt');
  const edit = $('cardEdit');
  function locateExcerpt(position) {
    if (position == null) position = pages[index].ops.find(op=>op.start != null)?.start;
    if (position == null) position = index === 0 ? 0 : excerpt.value.length;
    excerpt.setSelectionRange(position,position);
    // Match the textarea's wrapping, including CJK and manual breaks, to find the line's scroll offset.
    const mirror = document.createElement('div'), tail = document.createElement('span');
    const style = getComputedStyle(excerpt);
    Object.assign(mirror.style,{position:'fixed',visibility:'hidden',pointerEvents:'none',
      boxSizing:'border-box',width:excerpt.clientWidth+'px',font:style.font,
      lineHeight:style.lineHeight,letterSpacing:style.letterSpacing,padding:style.padding,
      whiteSpace:'pre-wrap',overflowWrap:'break-word',top:'0',left:'0'});
    mirror.textContent = excerpt.value.slice(0,position);
    tail.textContent = excerpt.value.slice(position) || '\u200b';
    mirror.append(tail); dialog.append(mirror);
    const line = tail.getClientRects()[0];
    if (line) excerpt.scrollTop = line.top-mirror.getBoundingClientRect().top-parseFloat(style.paddingTop);
    mirror.remove();
  }
  function setEditorOpen(open) {
    edit.hidden = !open;
    $('cardStartEdit').setAttribute('aria-expanded',String(open));
    $('cardStartEdit').textContent = open ? '收起文字' : '改文字';
  }
  function openEditor(position) {
    setEditorOpen(true);
    excerpt.focus({preventScroll:true});
    locateExcerpt(position);
    edit.scrollIntoView({block:'nearest'});
  }
  $('cardStartEdit').onclick = () => {
    if (edit.hidden) openEditor();
    else setEditorOpen(false);
  };
  $('cardZoomEdit').onclick = () => { $('cardZoomDialog').close(); openEditor(); };
  canvas.addEventListener('pointercancel',()=>{ press = null; });
  canvas.addEventListener('pointerup',ev=>{
    if (!press || !ev.isPrimary) return;
    press = null;
    const {x,y} = canvasPoint(ev);
    const position = CardLayout.textPosition(pages[index],x,y,options.family);
    if (position != null) openEditor(position);
  });
  for (const id of ['cardLeading','cardGap','cardAlign','cardMargin','cardIndent','cardDateFormat']) $(id).onchange = () => render(edit.hidden ? visibleBodyStart : excerpt.selectionStart);
  // Two newlines separate paragraphs. Each additional newline leaves a full blank row or column.
  function insertBreak(blank) {
    const value = excerpt.value, pos = excerpt.selectionStart;
    let left = pos, right = pos;
    while (left && value[left-1] === '\n') left--;
    while (right < value.length && value[right] === '\n') right++;
    const existing = right-left;
    const count = blank ? Math.max(3,existing+1) : Math.max(2,existing);
    excerpt.focus();
    excerpt.setSelectionRange(right,right);
    if (count === existing) return;
    const extra = '\n'.repeat(count-existing);
    if (!document.execCommand('insertText',false,extra)) {
      excerpt.setRangeText(extra,right,right,'end'); editExcerpt();
    }
  }
  $('cardParagraph').onclick = () => insertBreak(false);
  $('cardBlank').onclick = () => insertBreak(true);
  function excerptSelection() {
    $('cardToSource').disabled = !excerpt.value.slice(excerpt.selectionStart,excerpt.selectionEnd).trim();
  }
  function editExcerpt() {
    const unchanged = excerpt.value === original.join('\n\n');
    content = unchanged ? original : excerpt.value.trim() ? excerpt.value.split(/(?<!\n)\n\n/) : [];
    $('cardRestore').disabled = unchanged && !movedSource;
    excerptSelection(); render(excerpt.selectionStart);
  }
  excerpt.oninput = editExcerpt;
  excerpt.onselect = excerptSelection;
  excerpt.addEventListener('selectionchange',excerptSelection);
  $('cardToSource').onclick = () => {
    const {selectionStart:start,selectionEnd:end} = excerpt;
    const text = excerpt.value.slice(start,end).trim();
    if (!text) return;
    const source = $('cardSource');
    const before = movedSource?.after === source.value ? movedSource.before : source.value;
    source.value = [source.value,text.replace(/\s*\n\s*/g,' ')].filter(Boolean).join(' · ');
    movedSource = {before,after:source.value};
    excerpt.setRangeText('',start,end,'end');
    excerpt.value = excerpt.value.replace(/^\n+|\n+$/g,'');
    $('cardCredits').open = true;
    editExcerpt();
  };
  $('cardRestore').onclick = () => {
    excerpt.value = original.join('\n\n');
    if (movedSource && $('cardSource').value === movedSource.after) $('cardSource').value = movedSource.before;
    movedSource = null; editExcerpt();
  };
  choices('cardTemplates','style',v=>{
    options.style = v;
    if (v !== 'excerpt' && $('cardPlacement').value === 'banner') $('cardPlacement').value = 'inline';
  });
  choices('cardFonts','fontKey',useFont);
  choices('cardPapers','paper',(_,button)=>applyPalette(button));
  $('cardInk').oninput = ev => { setInk(ev.target.value,true); render(); };
  $('cardResetInk').onclick = () => { applyPalette(papers.querySelector('[aria-pressed="true"]')); render(); };
  function turnPage(delta) {
    index = Math.max(0,Math.min(index+delta,pages.length-1));
    refreshPage();
    if (!edit.hidden) locateExcerpt();
  }
  $('cardPrev').onclick = () => turnPage(-1);
  $('cardNext').onclick = () => turnPage(1);

  // PNG files are already compressed. Store them in one UTF-8 ZIP for a single download.
  const crcTable = Uint32Array.from({length:256},(_,n)=>{
    for (let i=0;i<8;i++) n = n&1 ? (n>>>1)^0xedb88320 : n>>>1;
    return n;
  });
  function zipImages(files) {
    const parts = [], directory = [];
    const now = new Date();
    const date = ((now.getFullYear()-1980)<<9) | ((now.getMonth()+1)<<5) | now.getDate();
    const time = (now.getHours()<<11) | (now.getMinutes()<<5) | (now.getSeconds()>>1);
    let offset = 0, directorySize = 0;
    function header(length,signature) {
      const v = new DataView(new ArrayBuffer(length));
      v.setUint32(0,signature,true);
      return v;
    }
    for (const {name,bytes} of files) {
      const filename = new TextEncoder().encode(name);
      let crc = 0xffffffff;
      for (const b of bytes) crc = crcTable[(crc^b)&255] ^ (crc>>>8);
      crc = (crc^0xffffffff)>>>0;
      const local = header(30,0x04034b50), central = header(46,0x02014b50);
      central.setUint16(4,20,true);
      for (const [v,shift] of [[local,0],[central,2]]) {
        v.setUint16(4+shift,20,true); v.setUint16(6+shift,0x800,true);
        v.setUint16(10+shift,time,true); v.setUint16(12+shift,date,true);
        v.setUint32(14+shift,crc,true); v.setUint32(18+shift,bytes.length,true);
        v.setUint32(22+shift,bytes.length,true); v.setUint16(26+shift,filename.length,true);
      }
      central.setUint32(42,offset,true);
      parts.push(local,filename,bytes); directory.push(central,filename);
      offset += 30+filename.length+bytes.length; directorySize += 46+filename.length;
    }
    const end = header(22,0x06054b50);
    end.setUint16(8,files.length,true); end.setUint16(10,files.length,true);
    end.setUint32(12,directorySize,true); end.setUint32(16,offset,true);
    return new Blob([...parts,...directory,end],{type:'application/zip'});
  }
  const png = sheet => new Promise((resolve,reject)=>sheet.toBlob(blob=>blob ? resolve(blob) : reject(new Error('无法生成图片')),'image/png'));
  async function output(copy) {
    if (saving || loading) return;
    saving = true;
    const entry = opening, batch = pages, settings = {...options};
    const density = exportDensity(), sheet = document.createElement('canvas');
    function pagePng(pageIndex) {
      CardLayout.draw(sheet,batch,pageIndex,settings,density);
      return png(sheet);
    }
    const name = (settings.title || settings.date || '写作摘录').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,72);
    $('cardRestart').disabled = $('cardCopy').disabled = $('cardSave').disabled = true;
    let url;
    try {
      if (copy) {
        if (!navigator.clipboard?.write || !window.ClipboardItem) throw new Error('浏览器未开放图片剪贴板，可点保存 PNG。');
        $('cardStatus').textContent = '正在复制第 '+(index+1)+' 张…';
        await navigator.clipboard.write([new ClipboardItem({'image/png':pagePng(index)})]);
        if (entry === opening) $('cardStatus').textContent = '图片已复制';
      } else {
        let blob;
        if (batch.length === 1) blob = await pagePng(0);
        else {
          const files = [];
          for (let i=0; i<batch.length; i++) {
            if (entry !== opening) return;
            $('cardStatus').textContent = '正在生成 '+(i+1)+' / '+batch.length;
            files.push({name:name+'-'+String(i+1).padStart(String(batch.length).length,'0')+'.png',bytes:new Uint8Array(await (await pagePng(i)).arrayBuffer())});
          }
          blob = zipImages(files);
        }
        if (entry !== opening) return;
        const a = document.createElement('a');
        url = URL.createObjectURL(blob); a.href=url; a.download=name+(batch.length === 1 ? '.png' : '.zip'); a.click();
        $('cardStatus').textContent = batch.length === 1 ? '已生成图片' : '已打包 '+batch.length+' 张 PNG';
      }
    } catch (err) {
      if (entry === opening) $('cardStatus').textContent = copy ? '未能复制，请用「保存 PNG」。' : '生成失败，请重试。';
    } finally {
      sheet.width = sheet.height = 0;
      if (url) setTimeout(()=>URL.revokeObjectURL(url),30000);
      if (entry === opening) { saving = false; render(); }
    }
  }
  $('cardCopy').onclick=()=>output(true);
  $('cardSave').onclick=()=>output(false);
  $('imageExportBtn').onclick=()=>open(false);
  $('cardExport').onclick=()=>open(false);
  $('popCard').onclick=()=>open(true);
  $('cardClose').onclick=()=>dialog.close();
  $('cardRestart').onclick = () => {
    drafts.delete(draftKey);
    photoRequest++;
    if (localUrl) URL.revokeObjectURL(localUrl);
    localUrl = ''; localFile = null;
    open(selectedScope,true);
  };
  dialog.onclose=()=>{
    if (!dialog.querySelector('.card-options').inert) saveDraft();
    mini.hidden = true; localFile = null;
    slideCenter = null;
    opening++; photoRequest++; loading = false; saving = false;
    if (localUrl) URL.revokeObjectURL(localUrl);
    localUrl=''; options=null; content=[]; original=[]; excerpt.value=''; movedSource=null; pages=[];
  };
})();
