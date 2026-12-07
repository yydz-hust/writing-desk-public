'use strict';
const el = id => document.getElementById(id);
let library = {dates:[],works:[]}, mode = 'diary', doc = null;
let dirty = false, changing = false, saving = null, timer;

async function api(route, data) {
  const res = await fetch('/api/'+route, data === undefined ? {} : {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)
  });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || '请求失败。');
  return result;
}
function message(text) { el('status').textContent = text; }
function count() { el('count').textContent = Array.from(el('body').value.replace(/\s/g,'')).length+' 字'; }
function button(text, action, active) {
  const b = document.createElement('button');
  b.textContent = text;
  b.onclick = action;
  if (active !== undefined) {
    b.className = 'item';
    b.setAttribute('aria-current',String(active));
  }
  return b;
}
function openItem(id) {
  return change(async()=>display(await api('document?id='+encodeURIComponent(id))));
}
function renderList() {
  const list = el('list');
  list.replaceChildren();
  const diaries = mode === 'diary';
  el('section').textContent = diaries ? '日记' : '作品';
  el('create').textContent = diaries ? '写日记' : '新建作品';
  el('diaries').setAttribute('aria-pressed',String(diaries));
  el('works').setAttribute('aria-pressed',String(!diaries));
  if (diaries) {
    for (const date of library.dates) {
      const id = 'diary/'+date;
      list.append(button(date,()=>openItem(id),doc?.id===id));
    }
  } else {
    for (const book of library.works) {
      const heading = document.createElement('h3');
      heading.textContent = book.title;
      list.append(heading);
      for (const chapter of book.chapters) list.append(button(chapter.title,()=>openItem(chapter.id),doc?.id===chapter.id));
      list.append(button('新建章节',()=>ask('chapter',book.id)));
    }
  }
}
function display(next) {
  doc = next;
  dirty = false;
  el('empty').hidden = !!doc;
  el('editor').hidden = !doc;
  el('title').value = doc?.title || '';
  el('body').value = doc?.body || '';
  message(doc ? '已保存' : '');
  count();
  renderList();
}
async function flush() {
  clearTimeout(timer);
  if (saving) return saving;
  saving = (async()=>{
    while (dirty && doc) {
      const title = el('title').value.trim(), body = el('body').value;
      message('正在保存…');
      const result = await api('save',{id:doc.id,revision:doc.revision,title,body});
      Object.assign(doc,{title,body,revision:result.revision});
      dirty = title !== el('title').value.trim() || body !== el('body').value;
      for (const book of library.works) {
        const chapter = book.chapters.find(c=>c.id===doc.id);
        if (chapter) chapter.title = title;
      }
      renderList();
    }
    if (doc) message('已保存');
  })();
  try { await saving; } finally { saving = null; }
}
function userSave() { flush().catch(err=>message(err.message)); }
function edited() {
  dirty = true;
  message('待保存');
  count();
  clearTimeout(timer);
  timer = setTimeout(userSave,650);
}
async function change(action) {
  if (changing) return;
  changing = true;
  el('library').inert = document.querySelector('nav').inert = true;
  el('title').readOnly = el('body').readOnly = true;
  try { await flush(); await action(); } catch (err) { message(err.message); }
  finally {
    changing = false;
    el('library').inert = document.querySelector('nav').inert = false;
    el('title').readOnly = el('body').readOnly = false;
  }
}
function tab(next) {
  if (next !== mode) change(async()=>{
    const updated = await api('library');
    library = updated; mode = next; display(null);
  });
}
function ask(kind, book) {
  if (changing) return;
  const date = kind === 'diary';
  el('formTitle').textContent = date ? '写日记' : kind==='book' ? '新建作品' : '新建章节';
  el('prompt').textContent = date ? '日期' : '名称';
  el('entry').type = date ? 'date' : 'text';
  const now = new Date();
  el('entry').value = date ? [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-') : '';
  el('form').showModal();
  el('entry').focus();
  el('form').querySelector('form').onsubmit = ev=>{
    ev.preventDefault();
    const value = el('entry').value.trim();
    if (!value) return;
    el('form').close();
    change(async()=>{
      const next = await api(kind,date ? {date:value} : {title:value,book});
      library = await api('library');
      display(kind==='book' ? null : next);
      if (kind==='book') message('作品已创建，可以新建第一章。');
    });
  };
}
el('diaries').onclick = ()=>tab('diary');
el('works').onclick = ()=>tab('works');
el('create').onclick = ()=>ask(mode==='diary'?'diary':'book');
el('cancel').onclick = ()=>el('form').close();
el('title').oninput = el('body').oninput = edited;
el('save').onclick = userSave;
el('download').onclick = ()=>{
  if (!doc) return;
  const name = el('title').value.trim() || '稿件';
  const link = document.createElement('a');
  link.download = name.replace(/[<>:"/\\|?*]/g,'_')+'.md';
  link.href = URL.createObjectURL(new Blob(['# '+name+'\n\n'+el('body').value],{type:'text/markdown;charset=utf-8'}));
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
};
window.addEventListener('keydown',ev=>{
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase()==='s') { ev.preventDefault(); userSave(); }
});
window.addEventListener('beforeunload',ev=>{ if (dirty) { ev.preventDefault();ev.returnValue=''; } });
change(async()=>{ library = await api('library'); renderList(); });
