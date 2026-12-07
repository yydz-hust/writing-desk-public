'use strict';

(() => {
  const dialog = $('reviewDialog');
  const compose = $('reviewCompose');
  const pages = $('reviewPages');
  const list = $('reviewList');
  let session = null;
  let draft = null;
  let selected = null;
  let writing = false;
  let editTarget = null;

  // The sidecar lives next to the manuscripts. Hidden Markdown files are included
  // in backups but skipped by the manuscript tree, search and book exports.
  async function readNotes(path) {
    let data;
    try { data = await api('GET', '/api/doc?p=' + encodeURIComponent(path)); }
    catch (err) { if (err.status === 404) return {notes:[], revision:null}; throw err; }
    const notes = JSON.parse(data.md);
    if (!Array.isArray(notes)) throw new Error('批注文件格式有误');
    return {notes, revision:data.revision};
  }

  function sourceDoc(note, docs) {
    const exact = docs.find(d => d.p.split('/').pop() === note.file);
    if (exact) return exact;
    const stem = note.file.replace(/^\d+\s+/, '');
    const matches = docs.filter(d => d.p.split('/').pop().replace(/^\d+\s+/, '') === stem);
    return matches.length === 1 ? matches[0] : null;
  }

  // Resolve a quotation across inline formatting. Repeated quotations must
  // still have a unique matching context before the editor selects anything.
  function locate(body, note) {
    if (typeof note.quote !== 'string' || !note.quote) return null;
    const text = body.textContent;
    let positions = [];
    for (let i = text.indexOf(note.quote); i !== -1; i = text.indexOf(note.quote, i + 1)) positions.push(i);
    if (positions.length > 1 || note.repeated) {
      positions = positions.filter(i => text.slice(0, i).endsWith(note.before) &&
        text.slice(i + note.quote.length).startsWith(note.after));
      if (positions.length > 1 && text.length === note.length) positions = positions.filter(i => i === note.start);
    }
    if (positions.length !== 1) return null;
    const start = positions[0], end = start + note.quote.length;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const range = new Range();
    let offset = 0;
    for (let node; (node = walker.nextNode());) {
      const next = offset + node.length;
      if (offset <= start && start < next) range.setStart(node, start - offset);
      if (offset < end && end <= next) { range.setEnd(node, end - offset); return range; }
      offset = next;
    }
    return null;
  }

  function underline(s) {
    if (!window.CSS?.highlights) return;
    const marks = new Highlight();
    for (const note of s.notes) {
      const body = s.pages.get(sourceDoc(note, s.docs)?.p)?.querySelector('.chapter-body');
      const range = body && locate(body, note);
      if (range) marks.add(range);
    }
    CSS.highlights.set('desk-review', marks);
  }

  const pendingPages = new WeakMap();
  function load(s, article) {
    if (article.querySelector('.chapter-body')) return;
    if (!pendingPages.has(article)) {
      pendingPages.set(article, loadPage(s, article).finally(() => pendingPages.delete(article)));
    }
    return pendingPages.get(article);
  }

  async function loadPage(s, article) {
    try {
      const data = await api('GET', '/api/doc?p=' + encodeURIComponent(article.dataset.path));
      if (session !== s) return;
      const body = document.createElement('div');
      body.className = 'chapter-body';
      const md = data.md.replace(/^(?:\uFEFF)?(?:[ \t]*\r?\n)*#[ \t]+[^\r\n]*(?:\r?\n|$)/, '').replace(/^\r?\n/, '');
      body.innerHTML = mdToHtml(md);
      numberHeadings(body, Number(article.dataset.number));
      body.querySelectorAll('span[style]').forEach(prepareInk);
      article.lastElementChild.replaceWith(body);
      s.observer.unobserve(article);
      underline(s);
    } catch (err) {
      if (session !== s) return;
      const retry = document.createElement('button');
      retry.textContent = '重新载入本章';
      retry.onclick = () => load(s, article);
      article.lastElementChild.replaceWith(retry);
      $('reviewStatus').textContent = err.message;
    }
  }

  async function jumpReader(s, note) {
    const request = Symbol();
    s.jumpRequest = request;
    clearTimeout(s.highlightTimer);
    CSS.highlights?.delete('desk-review-current');
    const doc = sourceDoc(note, s.docs);
    if (!doc) { $('reviewStatus').textContent = '原章节已移走，原句仍保留在批注中。'; return; }
    const article = s.pages.get(doc.p);
    await load(s, article);
    if (session !== s || s.jumpRequest !== request) return;
    const body = article.querySelector('.chapter-body');
    if (!body) { $('reviewStatus').textContent = '本章未能载入，可点引文重试。'; return; }
    const range = locate(body, note);
    if (!range) { $('reviewStatus').textContent = '原句已变化或位置不唯一，批注仍保留。'; return; }
    const firstLine = range.getClientRects()[0];
    if (!firstLine) return;
    pages.focus({preventScroll:true});
    pages.scrollTop += firstLine.top - pages.getBoundingClientRect().top - pages.clientHeight / 3;
    if (CSS.highlights) {
      const mark = new Highlight(range);
      mark.priority = 1;
      CSS.highlights.set('desk-review-current', mark);
      s.highlightTimer = setTimeout(() => CSS.highlights.delete('desk-review-current'), 1800);
    }
    $('reviewStatus').textContent = '已定位到〈' + doc.title + '〉的原句';
  }

  function jumpEditor(note) {
    const doc = sourceDoc(note, session.docs);
    if (!doc) { $('reviewStatus').textContent = '原章节已移走，原句仍保留在批注中。'; return; }
    dialog.close();
    editTarget = {p:doc.p, note};
    if (isOpenDoc(doc.p)) selectInEditor(doc.p);
    else location.hash = '/doc/' + encodeURIComponent(doc.p);
  }

  function selectInEditor(p) {
    if (editTarget?.p !== p || !isOpenDoc(p)) return;
    const range = locate(docEl, editTarget.note);
    editTarget = null;
    if (!range) { toast('已打开原章。原句已变化或位置不唯一，批注仍保留。'); return; }
    if (state.srcMode) $('srcBtn').click();
    docEl.focus({preventScroll:true});
    const sel = getSelection();
    sel.removeAllRanges(); sel.addRange(range);
    range.startContainer.parentElement.scrollIntoView({block:'center'});
  }
  document.addEventListener('desk-document-open', ev => selectInEditor(ev.detail));

  function renderList(s) {
    list.replaceChildren();
    $('reviewListToggle').textContent = (s.work ? '本书待改 ' : '本篇待改 ') + s.notes.length;
    const heading = document.createElement('h2');
    heading.textContent = s.work ? '本书批注' : '本篇批注';
    list.append(heading);
    if (!s.notes.length) list.append('选中正文，再点「划线批注」记下想法。');
    for (const note of s.notes) {
      const item = document.createElement('section');
      const title = document.createElement('small');
      title.textContent = sourceDoc(note, s.docs)?.title || note.title;
      const quote = document.createElement('button');
      quote.className = 'review-citation';
      quote.title = '在读稿页查看原句';
      quote.onclick = () => jumpReader(s, note);
      quote.textContent = note.display || note.quote;
      const memo = document.createElement('p');
      memo.textContent = note.memo;
      const jump = document.createElement('button');
      jump.textContent = '回正文修改'; jump.onclick = () => jumpEditor(note);
      const done = document.createElement('button');
      done.className = 'review-done';
      done.textContent = '标为已改'; done.onclick = () => persist(s, note, true);
      item.append(title,quote,memo,jump,done); list.append(item);
    }
    underline(s);
  }

  async function persist(s, note, remove) {
    if (writing || session !== s) return;
    writing = true;
    $('reviewSave').disabled = true;
    const status = compose.open ? $('reviewError') : $('reviewStatus');
    status.textContent = '正在保存…';
    try {
      const data = await readNotes(s.path);
      const notes = remove ? data.notes.filter(n => n.id !== note.id) :
        [note, ...data.notes.filter(n => n.id !== note.id)];
      const md = JSON.stringify(notes, null, 2) + '\n';
      const ack = await api('PUT','/api/review-notes',{p:s.path, md, revision:data.revision});
      if (!ack.ok || !ack.revision) throw new Error('保存未确认，请重试');
      if (s !== session) return;
      s.changed = true; s.notes = notes; renderList(s);
      if (compose.open) compose.close();
      $('reviewStatus').textContent = remove ? '已从待改列表移除' : '批注已保存';
    } catch (err) { status.textContent = err.status === 404 ? '请先重启写作台服务以启用批注保存，再点保存。' : '批注未确认，请重试。' + err.message; }
    finally { writing = false; $('reviewSave').disabled = false; }
  }

  function readSelection() {
    if (!session || compose.open) return;
    const sel = getSelection(), r = sel.rangeCount && sel.getRangeAt(0);
    const node = r && r.commonAncestorContainer;
    const body = (node?.parentElement && (node.nodeType === 1 ? node : node.parentElement).closest('.chapter-body'));
    selected = null;
    if (body && pages.contains(body) && !r.collapsed && r.toString().trim()) {
      const article = body.closest('article');
      const prefix = r.cloneRange();
      prefix.selectNodeContents(body); prefix.setEnd(r.startContainer, r.startOffset);
      const text = body.textContent, start = prefix.toString().length, quote = r.toString();
      selected = {file:article.dataset.path.split('/').pop(),title:article.firstElementChild.textContent,
        quote,display:sel.toString(),repeated:text.indexOf(quote)!==text.lastIndexOf(quote),start,length:text.length,before:text.slice(Math.max(0,start-40),start),after:text.slice(start+quote.length,start+quote.length+40)};
    }
    $('reviewAdd').disabled = !selected;
  }
  document.addEventListener('selectionchange',readSelection);
  $('reviewAdd').onmousedown = ev => ev.preventDefault();
  $('reviewAdd').onclick = () => {
    if (!selected) return;
    draft = {...selected,id:crypto.randomUUID?.() || Date.now() + '-' + Math.random()};
    $('reviewQuote').textContent = draft.display;
    $('reviewText').value = ''; $('reviewError').textContent = '';
    compose.showModal(); $('reviewText').focus();
  };
  $('reviewSave').onclick = () => {
    const memo = $('reviewText').value.trim();
    if (!memo) { $('reviewError').textContent = '写下想改的地方再保存。'; return; }
    persist(session,{...draft,memo},false);
  };
  $('reviewCancel').onclick = () => { if (!writing) compose.close(); };
  $('reviewExit').onclick = () => { if (!writing) dialog.close(); };
  $('reviewListToggle').onclick = () => {
    list.hidden = !list.hidden;
    $('reviewListToggle').setAttribute('aria-expanded', String(!list.hidden));
  };

  $('reviewOpen').onclick = async () => {
    const p = state.current?.p;
    if (!isOpenDoc(p)) return;
    if (pendingReading || composingEditors.has(docEl)) { toast('请先完成当前输入，再进入读稿'); return; }
    await flush();
    if (!isOpenDoc(p) || pendingSaves.size) { toast('请先确认正文已保存，再进入读稿'); return; }
    try {
      const status = await api('GET', '/api/status');
      if (!isOpenDoc(p) || dialog.open) return;
      if (!status.features?.includes('review-notes')) {
        toast('请在稿件已保存后重启写作台服务，再打开读稿批注');
        return;
      }
    } catch (err) { toast(err.message); return; }
    if (pendingSaves.size || pendingReading || composingEditors.has(docEl)) { toast('请等当前输入保存后再读稿'); return; }
    dialog.classList.toggle('no-indent', !prefs.indent);
    const work = activeManuscript(), docs = work?.docs || [findInTree(p)];
    const parent = p.slice(0,p.lastIndexOf('/')+1);
    const s = {work,docs,notes:[],pages:new Map(),path:parent+(work ? '.读稿批注.md' : '.'+p.split('/').pop()+'.批注.md')};
    session = s; selected = null; editTarget = null;
    $('reviewTitle').textContent = (work?.name || docs[0].title) + ' · 读稿';
    $('reviewStatus').textContent = '选中一句正文，可留下待改想法。';
    list.hidden = true; $('reviewListToggle').setAttribute('aria-expanded','false');
    $('reviewAdd').disabled = true;
    pages.replaceChildren();
    s.observer = new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting && session === s) load(s,e.target);
    },{root:pages,rootMargin:'500px 0px'});
    docs.forEach((doc,i) => {
      const article = document.createElement('article'); article.className = 'doc';
      article.dataset.path = doc.p; article.dataset.number = i+1;
      const heading = document.createElement('h1'); heading.textContent = doc.title;
      const loading = document.createElement('p'); loading.textContent = '载入正文中…';
      article.append(heading,loading); pages.append(article); s.pages.set(doc.p,article); s.observer.observe(article);
    });
    dialog.showModal(); s.pages.get(p).scrollIntoView({block:'start'});
    renderList(s);
    try { const data = await readNotes(s.path); if (session === s && !s.changed) {s.notes=data.notes;renderList(s);} }
    catch(err) { if (session === s) $('reviewStatus').textContent = '读取批注失败：'+err.message; }
  };
  for (const modal of [dialog,compose]) {
    modal.addEventListener('keydown',ev => ev.stopPropagation());
    modal.addEventListener('cancel',ev => { if (writing) ev.preventDefault(); });
  }
  dialog.addEventListener('close',() => {
    clearTimeout(session?.highlightTimer);
    CSS.highlights?.delete('desk-review-current');
    session?.observer.disconnect(); session=null; selected=null;
    CSS.highlights?.delete('desk-review'); pages.replaceChildren();
  });
  window.addEventListener('hashchange',() => {
    if (dialog.open) { if (compose.open) compose.close(); dialog.close(); }
    if (editTarget && location.hash !== '#/doc/'+encodeURIComponent(editTarget.p)) editTarget=null;
  });
})();
