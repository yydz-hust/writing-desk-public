'use strict';

/* ═══════════════════════════════════════════════════════════════
   写作台 · 前端
   数据来源永远是硬盘上的 Markdown 文件，这里只负责显示与编辑
   ═══════════════════════════════════════════════════════════════ */

const $ = id => document.getElementById(id);
const APP_VERSION = '公开版 2';

// 这些服务端能力缺一不可，缺了就说明服务还是旧代码
const NEED_FEATURES = ['force', 'trash', 'replace', 'export', 'work-materials', 'history-moves', 'font-files', 'export-colors', 'revision-save', 'images', 'image-format', 'paragraph-layout', 'export-body-font', 'rich-links', 'safe-trash-restore', 'replace-selected'];
const CN_MONTH = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
const CN_DAY = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十', '三十一'];
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

/* ───────────── 状态 ───────────── */
const state = {
  tree: { diary: [], works: [], today: '' },
  current: null,
  mode: 'diary',      // 'diary' | 'work'，两边各管各的
  dirty: false,
  saving: false,
  srcMode: false
};

// 左栏里哪些章是展开的
const expanded = new Set();
const foldedSections = new Map(); // 章路径 → 收起的节编号
const openWorks = new Set();   // 全部目录仅展开手动选择的作品
let pendingScroll = null;
let pendingSectionChange = null;
let pendingAdd = null;
let selSec = null;   // { p, i } 目录中选中的节
let sectionCaret = null; // 左栏取得焦点前的正文选区

const DEFAULT_DOC_WIDTH = 840;
const prefs = Object.assign(
  { theme: 'day', homePalette: 'mono', paperColor: 'mono', showHomeCover: false, font: 'song', fz: 18, lh: 1.95, docw: DEFAULT_DOC_WIDTH, columnMode: 'manual', railw: 230, indent: true, immerse: 'off', goal: 500 },
  JSON.parse(localStorage.getItem('writing-desk-public:prefs') || '{}')
);

/* ───────────── 基础设施 ───────────── */
let versionWarn = '';

function setOffline(on, text) {
  const el = $('offline');
  if (!el) return;
  if (text) $('offlineText').textContent = text;
  el.classList.toggle('on', on || !!versionWarn);
}

async function api(method, url, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);

  const opt = { method, headers: {}, signal: ctrl.signal };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }

  let res, data;
  try {
    res = await fetch(url, opt);
    data = await res.json().catch(() => null);
  } catch (err) {
    setOffline(true);
    throw Object.assign(new Error(err.name === 'AbortError' ? '服务没有响应' : '连不上本地服务'), { unconfirmed: true });
  } finally {
    clearTimeout(timer);
  }

  setOffline(false);

  if (!res.ok) throw Object.assign(new Error(data?.error || 'HTTP ' + res.status), { status: res.status });
  if (data === null) throw Object.assign(new Error('没有收到完整的服务应答'), { unconfirmed: true });
  return data;
}

let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2000);
}

function pad(n) { return String(n).padStart(2, '0'); }

function isoToday() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function cnDate(dateStr) {
  const [, m, d] = dateStr.split('-').map(Number);
  return `${CN_MONTH[m - 1]}月${CN_DAY[d - 1]}日`;
}

const CN_NUM = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

function cnNum(n) {
  if (n < 10) return CN_NUM[n];
  if (n === 10) return '十';
  if (n < 20) return '十' + CN_NUM[n - 10];
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return CN_NUM[tens] + '十' + (ones ? CN_NUM[ones] : '');
}

function weekdayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return '周' + WEEK[new Date(y, m - 1, d).getDay()];
}

const countWords = Manuscript.wordCount;

/* ───────────── Markdown ↔ HTML ───────────── */
function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function inlineHtml(s) { return Manuscript.html(s); }

/** 行内样式白名单：只认 font-size（10–96px）和 font-family（衬线/无衬线/我们那六种字体栈） */
function sanitizeSpanStyle(style) {
  const keep = [];
  for (const decl of String(style || '').split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const raw = decl.slice(i + 1).trim();
    const val = raw.toLowerCase();

    if (prop === 'font-size') {
      const m = val.match(/^(\d+(?:\.\d+)?)px$/);
      const n = m ? Math.round(Number(m[1])) : 0;
      if (n >= 10 && n <= 96) keep.push(`font-size:${n}px`);
    } else if (prop === 'color' || prop === 'background-color') {
      const color = Manuscript.hexColor(val);
      if (color) keep.push(prop + ':' + color);
    } else if (prop === 'font-family') {
      const key = familyKey(raw);
      if (key === 'serif' || key === 'sans-serif') keep.push(`font-family:${key}`);
      else if (FONT_STACK_CANON.has(key)) keep.push(`font-family:${FONT_STACK_CANON.get(key)}`);
    }
  }
  return keep.join(';');
}

function mdToHtml(md) {
  return Manuscript.renderBlocks(Manuscript.balancedLines(md)) + '\n<p data-input-line><br></p>';
}

function inlineMd(node) {
  let s = '';
  for (const n of node.childNodes) {
    if (n.nodeType === 3) s += Manuscript.escapeText(n.nodeValue.replace(/\u00a0/g, ' '));
    else if (n.nodeName === 'STRONG' || n.nodeName === 'B') s += '**' + inlineMd(n) + '**';
    else if (n.nodeName === 'EM' || n.nodeName === 'I') s += '<em>' + inlineMd(n) + '</em>';
    else if (n.nodeName === 'U') s += '<u>' + inlineMd(n) + '</u>';
    else if (n.nodeName === 'S' || n.nodeName === 'STRIKE' || n.nodeName === 'DEL') s += '~~' + inlineMd(n) + '~~';
    else if (n.nodeName === 'MARK') s += '==' + inlineMd(n) + '==';
    else if (n.nodeName === 'IMG' && n.dataset.image) {
      const depth = (node.closest('article')?.dataset.path || state.current?.p || '').split('/').length - 1;
      s += '![图片](' + '../'.repeat(depth) + 'assets/' + n.dataset.image + ')' + Manuscript.imageFormat(n.dataset.scale, n.dataset.frame);
    }
    else if (n.nodeName === 'BR') s += '\n';
    else if (n.nodeName === 'A') s += Manuscript.linkMarkup(n.getAttribute('href'), inlineMd(n));
    else if (n.nodeName === 'SPAN') {
      const raw = n.getAttribute('style') || '';
      const clean = sanitizeSpanStyle(raw);
      let inner = inlineMd(n);
      if (/font-weight:\s*(bold|bolder|[6-9]00)/i.test(raw)) inner = '**' + inner + '**';
      s += clean ? `<span style="${clean}">${inner}</span>` : inner;
    }
    else s += inlineMd(n);
  }
  const marker = Manuscript.layoutMarker(node.dataset || {});
  if (!marker || !Manuscript.trimBlock(s)) return s;
  // A soft line break stays in the same aligned paragraph on screen and in exports.
  return node.matches('p,div') ? s.split('\n').map(line => Manuscript.trimBlock(line) ? marker + line : line).join('\n') : marker + s;
}

/** 列表转 Markdown：子列表缩进两格，一级一项 */
function listToMd(el, depth = 0) {
  const ordered = el.nodeName === 'OL';
  const lines = [];
  let i = 0;

  for (const li of el.children) {
    if (li.nodeName !== 'LI') continue;
    i++;
    // 只取这一项自己的文字，嵌套列表单独递归，否则会被拼成一行
    const clone = li.cloneNode(true);
    clone.querySelectorAll('ul, ol').forEach(x => x.remove());
    const text = inlineMd(clone).replace(/\n/g, ' ');
    lines.push('  '.repeat(depth) + (ordered ? `${i}. ` : '- ') + text);
    for (const sub of [...li.children]) {
      if (sub.nodeName === 'UL' || sub.nodeName === 'OL') lines.push(...listToMd(sub, depth + 1));
    }
  }

  return lines;
}

function isInlineBodyNode(node) {
  return node.nodeType === Node.TEXT_NODE || node.matches?.('img,br,span,strong,b,i,em,mark,u,s,strike,del,a,font');
}

function htmlToMd(root) {
  const blocks = [];
  let loose = document.createElement('p');
  function finishLoose() {
    const text = inlineMd(loose);
    if (text) blocks.push(text);
    loose = document.createElement('p');
  }
  for (const el of root.childNodes) {
    if (isInlineBodyNode(el)) {
      if (el.nodeType !== Node.TEXT_NODE || Manuscript.trimBlock(el.textContent) || !el.textContent.includes('\n')) loose.append(el.cloneNode(true));
      continue;
    }
    if (loose.hasChildNodes()) finishLoose();
    const tag = el.nodeName;

    if (el.classList && el.classList.contains('doc-meta')) continue;

    if (tag === 'H1') { blocks.push('# ' + inlineMd(el).replace(/\n$/, '')); continue; }
    if (tag === 'H2') { blocks.push('## ' + inlineMd(el).replace(/\n$/, '')); continue; }
    if (tag === 'H3') { blocks.push('### ' + inlineMd(el).replace(/\n$/, '')); continue; }
    if (tag === 'H4') { blocks.push('#### ' + inlineMd(el).replace(/\n$/, '')); continue; }
    if (tag === 'HR') { blocks.push('---'); continue; }

    if (tag === 'BLOCKQUOTE') {
      const lines = [...el.children].flatMap(p => inlineMd(p).replace(/\n$/, '').split('\n'));
      if (!lines.length) lines.push(inlineMd(el).replace(/\n$/, ''));
      blocks.push(lines.map(line => '> ' + line).join('\n'));
      continue;
    }

    if (tag === 'UL' || tag === 'OL') {
      const lines = listToMd(el, 0);
      if (lines.length) blocks.push(lines.join('\n'));
      continue;
    }

    if ((tag === 'P' || tag === 'DIV') && !el.textContent && !el.querySelector('img,hr') && el.querySelectorAll('br').length <= 1) {
      if (!(el === root.lastElementChild && el.hasAttribute('data-input-line'))) blocks.push('');
      continue;
    }

    const t = inlineMd(el).replace(/\n$/, '');
    if (t) blocks.push(t);
  }

  if (loose.hasChildNodes()) finishLoose();
  // Empty bodies and authored blank paragraphs have different on-disk lengths.
  if (!blocks.length) return '';
  if (blocks.every(block => block === '')) return '\n\n'.repeat(blocks.length) + '\n';
  return blocks.join('\n\n') + '\n';
}

/* ───────────── 首页与侧栏共用的头像 ───────────── */
const avatarKey = 'writing-desk-public:avatar';

function bindAvatars() {
  const dialog = $('avatarDialog');
  const reset = $('avatarReset');
  const triggers = document.querySelectorAll('.avatar-trigger');

  function apply(id) {
    const photo = typeof id === 'string' && id.startsWith('data:image/webp;base64,');
    reset.disabled = !photo;
    const thumb = $('avatarThumb');
    thumb.hidden = !photo;
    if (photo) thumb.src = id;
    else thumb.removeAttribute('src');
    for (const trigger of triggers) {
      const portrait = trigger.querySelector('img');
      portrait.hidden = !photo;
      if (photo) portrait.src = id;
      else portrait.removeAttribute('src');
    }
  }

  for (const trigger of triggers) {
    trigger.addEventListener('click', () => {
      apply(localStorage.getItem(avatarKey));
      $('avatarMessage').textContent = '';
      dialog.showModal();
      $('avatarUpload').focus();
    });
  }
  reset.addEventListener('click', () => saveAvatar(''));

  function saveAvatar(value) {
    try {
      if (value) localStorage.setItem(avatarKey, value);
      else localStorage.removeItem(avatarKey);
    } catch {
      $('avatarMessage').textContent = '头像未保存，浏览器存储不可用或空间不足。';
      return;
    }
    apply(value);
    dialog.close();
  }

  const fileInput = $('avatarFile');
  let importSequence = 0;
  dialog.addEventListener('close', () => { importSequence++; });
  $('avatarUpload').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    const sequence = ++importSequence;
    const message = $('avatarMessage');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      message.textContent = '请选择 JPEG、PNG 或 WebP 照片。';
      return;
    }
    message.textContent = '正在读取照片…';
    try {
      const bitmap = await createImageBitmap(file);
      try {
        if (!dialog.open || sequence !== importSequence) return;
        const side = Math.min(bitmap.width, bitmap.height);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = Math.min(256, side);
        canvas.getContext('2d').drawImage(bitmap,
          (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side,
          0, 0, canvas.width, canvas.height);
        saveAvatar(canvas.toDataURL('image/webp', 0.85));
      } finally { bitmap.close(); }
    } catch {
      if (dialog.open && sequence === importSequence) message.textContent = '照片读取失败，请重新选择图片。';
    }
  });
  // 让原生弹窗处理 Esc，保留打开弹窗时的侧栏与编辑状态。
  dialog.addEventListener('keydown', event => event.stopPropagation());
  window.addEventListener('storage', event => {
    if (event.key === avatarKey || event.key === null) apply(localStorage.getItem(avatarKey));
  });
  apply(localStorage.getItem(avatarKey));
}

/* ═══════════════ 创作书衣 ═══════════════ */
const covers = [
  { id: 'stone', name: '石灰', color: '#a3a6a7' },
  { id: 'navy', name: '藏蓝', color: '#546677' },
  { id: 'sage', name: '灰绿', color: '#819087' },
  { id: 'sand', name: '沙色', color: '#b4a48e' },
  { id: 'plum', name: '灰紫', color: '#918898' }
];

function coverFor(name) {
  const id = localStorage.getItem('writing-desk-public:cover:' + name);
  return covers.find(cover => cover.id === id) || covers[0];
}

function assignNewWorkCover(name, works) {
  const key = 'writing-desk-public:cover:' + name;
  if (localStorage.getItem(key)) return;
  const counts = new Map(covers.map(image => [image.id, 0]));
  for (const work of works) {
    if (work.name === name) continue;
    const id = coverFor(work.name).id;
    counts.set(id, counts.get(id) + 1);
  }
  const leastUsed = covers.reduce((best, image) =>
    counts.get(image.id) < counts.get(best.id) ? image : best);
  localStorage.setItem(key, leastUsed.id);
}

function latestChapter(work) {
  return work.docs.reduce((last, doc) =>
    !last || (doc.updated || 0) > (last.updated || 0) ? doc : last, null);
}

function worksByRecentWriting(works) {
  return works.map(work => ({ work, updated: latestChapter(work)?.updated || 0 }))
    .sort((a, b) => b.updated - a.updated)
    .map(item => item.work);
}

function workParts(w) {
  const words = w.docs.reduce((s, d) => s + (d.words || 0), 0);
  const last = latestChapter(w);
  return { words, last, chapters: w.docs.length };
}

function coverMarkup(cover) {
  return `<span class="work-cover" style="--cover-color:${cover.color}" aria-hidden="true"></span>`;
}

function coverButton(w) {
  return `<button type="button" class="cover-edit" data-jacket="${escAttr(w.name)}" aria-label="为《${escAttr(w.name)}》选书衣">选书衣</button>`;
}

function openCoverPicker(name) {
  const dialog = $('coverDialog');
  dialog.dataset.work = name;
  $('coverTitle').textContent = `《${name}》的书衣`;
  const current = coverFor(name);
  $('coverChoices').innerHTML = covers.map(cover =>
    `<button type="button" class="cover-choice" data-cover-id="${cover.id}" aria-pressed="${cover === current}">
      ${coverMarkup(cover)}<span>${cover.name}</span>
    </button>`).join('');
  dialog.showModal();
  $('coverChoices').querySelector('[aria-pressed="true"]').focus();
}

function workCardHtml(w) {
  const { words, last } = workParts(w);
  return `
    <div class="jacketed"><button class="work-card" data-p="${escAttr(last ? last.p : '')}" data-work="${escAttr(w.name)}" title="${escAttr(w.name)}">
      ${coverMarkup(coverFor(w.name))}
      <span class="work-info">
        <span class="work-name">${escHtml(w.name)}</span>
        <span class="work-meta">${w.docs.length} 章${words ? ' · ' + words.toLocaleString() + ' 字' : ''}</span>
        <span class="work-last">${last ? '最近：' + escHtml(last.title) : '还没有章节'}</span>
      </span>
    </button>${coverButton(w)}</div>`;
}

function workFeatureHtml(w) {
  const last = latestChapter(w);
  return `
    <div class="jacketed featured-jacket"><button class="work-feature" data-p="${escAttr(last ? last.p : '')}" data-work="${escAttr(w.name)}" title="${escAttr(w.name)}">
      ${coverMarkup(coverFor(w.name))}
      <span class="feature-body">
        <span class="feature-kicker">${last ? '最近动笔' : '尚未开篇'}</span>
        <span class="feature-name">${escHtml(w.name)}</span>
        <span class="feature-resume"><span>${last ? '续写〈' + escHtml(last.title) + '〉' : '写第一章'}</span><span aria-hidden="true">→</span></span>
      </span>
    </button>
    <button class="jacket-menu-btn" popovertarget="jacketMenu" aria-label="《${escAttr(w.name)}》的封面菜单" title="封面菜单">⋯</button>
    <div id="jacketMenu" class="desk-menu" popover>${coverButton(w)}</div></div>`;
}

function workLineHtml(w) {
  const { words, last, chapters } = workParts(w);
  return `
    <button class="work-line" data-p="${escAttr(last ? last.p : '')}" data-work="${escAttr(w.name)}" title="${escAttr(w.name)}">
      <span class="line-main">
        <span class="line-name">${escHtml(w.name)}</span>
        <span class="line-meta">${chapters} 章${words ? ' · ' + words.toLocaleString() + ' 字' : ''}</span>
      </span>
      <span class="line-arrow" aria-hidden="true">›</span>
    </button>`;
}

/* ═══════════════ 首页 ═══════════════ */
function renderHome() {
  const { diary, works } = state.tree;

  // 左栏：日记
  $('homeDiaryCount').textContent = diary.length ? `${diary.length} 篇` : '';
  const today = isoToday();
  const todayButton = $('homeToday');
  const writtenToday = diary.some(d => d.date === today);
  const todayAction = writtenToday ? '接着写今天的日记' : '写今天的日记';
  $('homeTodayLabel').textContent = writtenToday ? '接着写' : '写今天';
  todayButton.title = todayAction;
  todayButton.setAttribute('aria-label', todayAction);
  const old = diary.find(d => d.date < today && d.date.slice(5) === today.slice(5));
  const oldPage = $('oldPage');
  oldPage.hidden = !old;
  if (old) {
    const years = Number(today.slice(0, 4)) - Number(old.date.slice(0, 4));
    oldPage.href = '#/doc/' + encodeURIComponent(old.p);
    oldPage.innerHTML = `<span>旧日一页</span> ${years === 1 ? '去年' : years + ' 年前的'}今日 · ${escHtml(old.title)} →`;
  }
  renderCalendar();

  // 右栏：创作，最近更新的一部做主角，其余收成小列表
  $('workCount').textContent = works.length ? `${works.length} 部` : '';
  const ordered = worksByRecentWriting(works);
  const featured = ordered[0];
  const remembered = localStorage.getItem('writing-desk-public:lastChapter') || readLast()?.p;
  const resumeWork = ordered.find(w => w.docs.some(d => d.p === remembered)) || featured;
  const resume = resumeWork?.docs.find(d => d.p === remembered) || (resumeWork && latestChapter(resumeWork));
  const ribbon = $('resumeBook');
  ribbon.hidden = !resume;
  if (resume) {
    ribbon.href = '#/doc/' + encodeURIComponent(resume.p);
    const action = resume.p === remembered ? '回到上次打开的' : '打开';
    ribbon.firstElementChild.textContent = action + '《' + resumeWork.name + '》 →';
    ribbon.title = action + '《' + resumeWork.name + '》 · ' + resume.title;
  } else ribbon.removeAttribute('href');
  const rest = ordered.slice(1);
  $('spines').innerHTML = works.length
    ? workFeatureHtml(featured) +
      (rest.length ? `<div class="work-rest">${rest.map(workLineHtml).join('')}</div>` : '')
    : '<div class="empty-note">还没有创作，点右上角的加号开篇。</div>';
  $('spines').classList.remove('sparse');

  loadStatus();
}

/* ───────────── 日记总览 ───────────── */
let dvCur = null;
let dvFullMonth = false;
const compactDiary = matchMedia('(max-width: 900px)');

function renderDiaryView() {
  const now = new Date();
  if (!dvCur) dvCur = { y: now.getFullYear(), m: now.getMonth() };
  const { y, m } = dvCur;
  const todayIso = isoOf(now);

  const { cells, count, words, monthDocs } = calendarMonth(y, m, todayIso, true);
  $('dvTitle').textContent = `${y} 年 ${m + 1} 月`;
  const compact = compactDiary.matches;
  const week = compact && !dvFullMonth;
  const toggle = $('dvMonthToggle');
  toggle.hidden = !compact;
  $('dvTitle').hidden = compact;
  toggle.textContent = $('dvTitle').textContent;
  toggle.setAttribute('aria-expanded', String(!week));
  toggle.setAttribute('aria-label', toggle.textContent + (week ? '，展开整月' : '，收起为一周'));
  if (week) {
    const currentMonth = y === now.getFullYear() && m === now.getMonth();
    const anchor = currentMonth ? now.getDate() : Number(monthDocs.at(-1)?.date.slice(-2) || 1);
    const sunday = anchor - new Date(y, m, anchor).getDay();
    $('dvGrid').innerHTML = Array.from({length:7}, (_, i) => {
      const day = new Date(y, m, sunday + i);
      const date = isoOf(day);
      const entries = state.tree.diary.filter(d => d.date === date);
      return calendarDay(date, entries, todayIso, {large:true, inlinePicker:true, adjacent:day.getMonth() !== m});
    }).join('');
  } else $('dvGrid').innerHTML = cells;

  const st = streakDays();
  const diary = state.tree.diary;
  $('diaryTotal').textContent = `共 ${diary.length} 篇日记 · ${diary.reduce((sum, d) => sum + d.words, 0).toLocaleString()} 字`;
  $('dvSum').textContent = count
    ? `${count} 篇 · ${words.toLocaleString()} 字${st > 1 ? ' · 连续 ' + st + ' 天' : ''}`
    : '这个月还没写';

  monthDocs.sort((a, b) => b.date.localeCompare(a.date) || (b.seq || 0) - (a.seq || 0));
  $('dvList').innerHTML = monthDocs.length
    ? monthDocs.map((d, i) => `
      <li>${monthDocs[i - 1]?.date !== d.date ? `<time class="diary-group-date" datetime="${d.date}">${d.date.slice(5).replace('-', ' / ')}</time>` : ''}<button class="recent-item" data-p="${escAttr(d.p)}">
        <span class="r-title">${escHtml(d.title)}</span>
        <span class="r-snip">${escHtml(d.preview || '')}</span>
        <span class="r-words">${d.words} 字</span>
      </button></li>`).join('')
    : '<li class="empty-note">这个月还没有日记。点日历上任意一天就能写。</li>';
}

/* ───────────── 作品总览 ───────────── */
function renderBooksView() {
  const works = state.tree.works;
  const chapters = works.flatMap(w => w.docs);
  $('worksTotal').textContent = `共 ${works.length} 部创作 · ${chapters.length} 章 · ${chapters.reduce((sum, d) => sum + d.words, 0).toLocaleString()} 字`;

  const cards = works.map(workCardHtml).join('');

  $('bookGrid').innerHTML = works.length
    ? cards
    : '<div class="empty-note" style="grid-column:1/-1">还没有创作。<button class="ov-link" id="bcNew">建一部 →</button></div>';

  const nb = $('bcNew');
  if (nb) nb.addEventListener('click', openWorkDialog);
}

let calCur = null;

function isoOf(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 连续写了多少天（今天还没写就从昨天往前数，不算断） */
function streakDays() {
  const set = new Set(state.tree.diary.map(d => d.date));
  const d = new Date();
  if (!set.has(isoOf(d))) d.setDate(d.getDate() - 1);
  let n = 0;
  while (set.has(isoOf(d))) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}

function calendarMonth(y, m, todayIso, large, inlinePicker = true) {
  const byDate = new Map();
  for (const d of state.tree.diary) {
    if (!byDate.has(d.date)) byDate.set(d.date, []);
    byDate.get(d.date).push(d);
  }

  const startPad = new Date(y, m, 1).getDay();
  const days = new Date(y, m + 1, 0).getDate();

  let cells = '';
  for (let i = 0; i < startPad; i++) cells += '<span class="cal-day empty"></span>';

  let count = 0;
  let words = 0;
  const monthDocs = [];

  for (let d = 1; d <= days; d++) {
    const iso = `${y}-${pad(m + 1)}-${pad(d)}`;
    const docs = byDate.get(iso) || [];
    const w = docs.reduce((s, x) => s + (x.words || 0), 0);
    if (docs.length) { count += docs.length; words += w; monthDocs.push(...docs); }

    cells += calendarDay(iso, docs, todayIso, {large, inlinePicker, words:w});
  }
  return { cells, count, words, monthDocs };
}

function calendarDay(iso, docs, todayIso, {large, inlinePicker, adjacent = false, words}) {
  const d = Number(iso.slice(-2));
  const w = words ?? docs.reduce((sum, doc) => sum + doc.words, 0);
  const lv = w === 0 ? 0 : w < 100 ? 1 : w < 300 ? 2 : w < 600 ? 3 : 4;
  const many = docs.length > 1 ? `<i class="cal-many">${docs.length}</i>` : '';
  const future = iso > todayIso && !docs.length;
  const label = iso + (docs.length ? ` · ${docs.length} 篇 · ${w} 字` : (future ? ' · 还没到' : ' · 还没写'));
  return `<button class="cal-day ${adjacent ? "adjacent " : ""}${large ? "big " : ""}l${lv}${iso === todayIso ? ' today' : ''}${future ? ' future' : ''}" data-date="${iso}"${docs.length ? ' data-recorded' : ''}${many && inlinePicker ? ' aria-expanded="false"' : ''}${future ? ' disabled' : ''} aria-label="${label}" title="${label}">${d}${many}</button>`;
}

function bindCalendar(grid) {
  function closeSlip(returnFocus) {
    const trigger = grid.querySelector('[aria-expanded="true"]');
    if (!trigger) return;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-controls');
    grid.querySelector('.day-slip')?.remove();
    if (returnFocus) trigger.focus();
  }
  grid.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') closeSlip(true);
  });
  grid.addEventListener('click', ev => {
    const add = ev.target.closest('[data-add-date]');
    if (add) { newDiary(add.dataset.addDate); return; }
    const button = ev.target.closest('button[data-date]');
    if (!button || button.disabled) return;
    const wasOpen = button.getAttribute('aria-expanded') === 'true';
    closeSlip(false);
    if (wasOpen) return;
    const date = button.dataset.date;
    const entries = state.tree.diary.filter(d => d.date === date);
    if (entries.length < 2) { openDate(date); return; }

    // 纸签占满当前星期下的一行，后面的日期仍从星期日开始。
    const cells = [...grid.children];
    const rowEnd = Math.min(cells.length, Math.ceil((cells.indexOf(button) + 1) / 7) * 7);
    const slip = document.createElement('div');
    slip.className = 'day-slip';
    slip.id = grid.id + 'Slip';
    slip.innerHTML = `<div class="slip-head"><strong>${cnDate(date)} · ${entries.length} 篇</strong>
      ${date <= isoToday() ? `<button class="ov-link" data-add-date="${date}">再记一篇 ＋</button>` : ''}</div>` +
      entries.map(d => `<a href="#/doc/${encodeURIComponent(d.p)}"><small>其${cnNum(d.seq || 1)}</small><span>${escHtml(d.title)}</span></a>`).join('');
    cells[rowEnd - 1].after(slip);
    button.setAttribute('aria-expanded', 'true');
    button.setAttribute('aria-controls', slip.id);
    slip.querySelector('a').focus({ preventScroll: true });
  });
}

function renderCalendar() {
  const now = new Date();
  if (!calCur) calCur = { y: now.getFullYear(), m: now.getMonth() };

  const { y, m } = calCur;
  const { cells, count, words } = calendarMonth(y, m, isoOf(now), false);
  $('calTitle').textContent = `${y} 年 ${m + 1} 月`;
  $('calGrid').innerHTML = cells;

  const st = y === now.getFullYear() && m === now.getMonth() ? streakDays() : 0;
  const summary = [`当月 ${count} 篇`];
  if (words) summary.push(`${words.toLocaleString()} 字`);
  if (count && st > 1) summary.push(`连续 ${st} 天`);
  $('calSum').textContent = summary.join(' · ');
}

const adjustableHome = matchMedia('(min-width: 1060px)');
const homeGrips = document.querySelectorAll('.home-grip');
function homeWidthMax() {
  return Math.min(1600, $('home').clientWidth - 112);
}

function layoutHomeWidth(requested = prefs.homeWidth) {
  const home = $('home');
  if (!home.classList.contains('on')) return;
  if (!adjustableHome.matches) {
    home.style.removeProperty('--home-width');
    return;
  }
  const max = homeWidthMax();
  const width = Math.max(820, Math.min(max, Number.isFinite(requested) ? requested : Math.min(1200, home.clientWidth - 192)));
  home.style.setProperty('--home-width', width + 'px');
  for (const grip of homeGrips) {
    grip.setAttribute('aria-valuemin', 820);
    grip.setAttribute('aria-valuemax', max);
    grip.setAttribute('aria-valuenow', width);
    grip.setAttribute('aria-valuetext', width + ' 像素');
  }
}

function bindHomeWidth() {
  for (const grip of homeGrips) {
    const direction = grip.dataset.edge === 'right' ? 1 : -1;
    const width = () => Number(grip.getAttribute('aria-valuenow'));
    let drag;
    function commit() {
      prefs.homeWidth = width();
      savePrefs();
    }
    function reset() {
      delete prefs.homeWidth;
      layoutHomeWidth();
      savePrefs();
    }
    grip.onpointerdown = ev => {
      if (drag || ev.button !== 0) return;
      drag = { id: ev.pointerId, x: ev.clientX, width: width() };
      grip.setPointerCapture(ev.pointerId);
      $('home').classList.add('resizing');
    };
    grip.onpointermove = ev => {
      if (drag?.id === ev.pointerId) layoutHomeWidth(drag.width + Math.round(2 * direction * (ev.clientX - drag.x)));
    };
    grip.onpointerup = ev => {
      if (drag?.id !== ev.pointerId) return;
      commit();
      drag = null;
      $('home').classList.remove('resizing');
    };
    grip.onlostpointercapture = () => {
      if (!drag) return;
      drag = null;
      $('home').classList.remove('resizing');
      layoutHomeWidth();
    };
    grip.ondblclick = reset;
    grip.onkeydown = ev => {
      const step = direction * (ev.shiftKey ? 80 : 16);
      if (ev.key === 'Enter') reset();
      else {
        const widths = { ArrowLeft: width() - step, ArrowRight: width() + step, Home: 820, End: homeWidthMax() };
        if (!Object.hasOwn(widths, ev.key)) return;
        layoutHomeWidth(widths[ev.key]);
        commit();
      }
      ev.preventDefault();
    };
  }
}

/* ───────────── 备份状态 ───────────── */
function fmtStamp(ms) {
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return `${sameYear ? '' : d.getFullYear() + ' '}${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function loadStatus() {
  try {
    const s = await api('GET', '/api/status');
    const backup = s.lastBackup
      ? `上次备份 ${fmtStamp(s.lastBackup.time)} · 共 ${s.backupCount} 份`
      : '还没有备份，启动 8 秒后会自动备一份';

    const info = $('headInfo');
    if (info) info.textContent = `${s.root}\n${backup}\n${APP_VERSION}`;

    // 服务端缺能力：明确告诉人，不然会一直猜"怎么没生效"
    const has = s.features || [];
    const missing = NEED_FEATURES.filter(f => !has.includes(f));

    if (missing.length) {
      versionWarn = 'yes';
      setOffline(true, '服务端还是旧代码 —— 关掉任务栏里的「写作台」窗口，重新双击桌面快捷方式，再刷新页面');
    } else {
      versionWarn = '';
      setOffline(false);
    }
  } catch { /* 状态拿不到不影响写作 */ }
}

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escAttr(s) {
  return escHtml(s).replace(/"/g, '&quot;');
}

function readLast() {
  try { return JSON.parse(localStorage.getItem('writing-desk-public:last') || 'null'); } catch { return null; }
}
function writeLast(p, title) {
  localStorage.setItem('writing-desk-public:last', JSON.stringify({ p, title }));
  if (state.tree.works.some(w => w.docs.some(d => d.p === p))) localStorage.setItem('writing-desk-public:lastChapter', p);
}

/* ═══════════════ 写作台 ═══════════════ */
const bookPages = $('bookPages');
let docEl = $('doc');
let navigationId = 0;
let openingPath = null;

function setOpeningPath(path) {
  openingPath = path;
  const loading = path !== null;
  $('paper').inert = loading;
  document.querySelector('.writing-controls').inert = loading;
  document.querySelector('.top-actions').inert = loading;
  $('selPop').inert = loading;
  if (loading) {
    closeCtx();
    hideSelPop();
    markActive(path);
    $('saveState').textContent = '正在打开 ' + path.split('/').pop().replace(/\.md$/, '') + '…';
  }
}

function isOpenDoc(p) {
  return !openingPath && state.current?.p === p && location.hash.startsWith('#/doc/') &&
    decodeURIComponent(location.hash.slice(6)) === p;
}
// A hash change queues its route handler. Reject edits to the old page even
// in the interval before that handler makes the writing surface inert.
bookPages.addEventListener('beforeinput', ev => {
  if (!isOpenDoc(state.current?.p)) ev.preventDefault();
}, true);
bookPages.addEventListener('dblclick', ev => {
  if (ev.target.closest('#docTitle') && state.current) openRename('doc', state.current.p, $('docTitle').textContent);
});
let railMonth = isoToday().slice(0, 7);
let railDate = isoToday();

function renderDiaryRail() {
  const [year, month] = railMonth.split('-').map(Number);
  const today = isoToday();
  const { cells, monthDocs } = calendarMonth(year, month - 1, today, false, false);
  $('railMonth').textContent = `${year} 年 ${month} 月`;
  $('railGrid').innerHTML = cells;
  const opened = monthDocs.find(d => d.p === state.current?.p);
  if (opened) $('railGrid').querySelector(`[data-date="${opened.date}"]`).classList.add('open-day');
  const selected = $('railGrid').querySelector(`[data-date="${railDate}"]`);
  if (selected) selected.setAttribute('aria-pressed', 'true');
  const entries = monthDocs.filter(d => d.date === railDate);
  $('railDay').textContent = railDate ? cnDate(railDate) + ' · ' + entries.length + ' 篇' : '';
  $('diaryList').innerHTML = entries.map(d =>
    `<div class="row">
      <button class="item${d.p === state.current?.p ? ' active' : ''}" data-p="${escAttr(d.p)}">
        <span class="snip">${escHtml(d.title)}</span></button>
      <button class="row-x" data-del-doc="${escAttr(d.p)}" aria-label="删除《${escAttr(d.title)}》">×</button>
    </div>`).join('');
  if (railDate && railDate <= today) {
    $('diaryList').insertAdjacentHTML('beforeend', `<button class="rail-add" data-add-date="${railDate}">${entries.length ? '再记一篇' : '写这一天'} ＋</button>`);
  }
}

function turnRailMonth(delta) {
  const [y, m] = railMonth.split('-').map(Number);
  railMonth = isoOf(new Date(y, m - 1 + delta, 1)).slice(0, 7);
  const current = state.tree.diary.find(d => d.p === state.current?.p);
  const latest = state.tree.diary.find(d => d.date.startsWith(railMonth));
  railDate = current?.date.startsWith(railMonth) ? current.date : latest?.date || '';
  renderDiaryRail();
}

function renderRail() {
  $('reviewOpen').hidden = !state.current || (currentWork() && !activeManuscript());
  const mode = state.mode || 'diary';

  // 日记 / 作品 各占一个面板，井水不犯河水
  const currentOnly = !!(prefs.currentOutline && state.current);
  $('railAll').setAttribute('aria-pressed', String(!currentOnly));
  $('railCurrent').setAttribute('aria-pressed', String(currentOnly));
  $('workScope').hidden = mode !== 'work';
  $('diaryPane').hidden = mode !== 'diary';
  $('worksPane').hidden = mode !== 'work';

  $('todayBtn').hidden = mode === 'work';

  if (mode === 'diary') renderDiaryRail();
  else renderWorkList();
  if (openingPath) markActive(openingPath);
}

let lastWorkListHtml;
function sectionRows(path, heads) {
  const folded = foldedSections.get(path);
  let hiddenBelow = 0;
  return heads.map((h, i) => {
    if (hiddenBelow && h.lv > hiddenBelow) return '';
    hiddenBelow = 0;
    const hasChildren = heads[i + 1]?.lv > h.lv;
    const closed = hasChildren && folded?.has(h.num);
    if (closed) hiddenBelow = h.lv;
    const toggle = hasChildren
      ? `<button class="twisty" data-fold="${h.num}" data-doc="${escAttr(path)}" aria-expanded="${!closed}" aria-label="${closed ? '展开' : '收起'} ${h.num} 的子节">${closed ? '▸' : '▾'}</button>`
      : '<span class="twisty blank"></span>';
    const selected = selSec?.p === path && selSec.i === i;
    return `<div class="sec-row lv${h.lv}">${toggle}<button class="sec lv${h.lv}${selected ? ' sel' : ''}" data-doc="${escAttr(path)}" data-sec="${i}">
      <span class="num">${h.num}</span><span class="sec-name">${escHtml(h.text)}</span></button></div>`;
  }).join('');
}

function outlineChapterNumber(title, index) {
  const numbered = /^\s*(?:第\s*[〇零一二两三四五六七八九十百千万\d０-９]+\s*[章节回卷部篇幕集]|[\d０-９]+(?:[.．、:：）)\s]|$)|[一二三四五六七八九十百]+[、．]|chapter\s+(?:\d+|[ivxlcdm]+)\b)/i;
  return numbered.test(title) ? '' : String(index + 1).padStart(2, '0');
}

function renderWorkList() {
  const work = prefs.currentOutline && currentWork();
  const works = work ? state.tree.works.filter(w => w.name === work) : worksByRecentWriting(state.tree.works);
  const activeP = state.current?.p;
  const html = works.length ? works.map(w => {
    const shut = !work && !openWorks.has(w.name);
    const last = latestChapter(w);
    const target = currentWork() === w.name ? activeP : last?.p || w.materials?.[0]?.p;
    const name = escHtml(w.name);
    return `
    <div class="work-head${work ? '' : ' directory-work'}" data-work="${escAttr(w.name)}"${work ? ' tabindex="0"' : ''}>
      ${work ? '' : `<button class="wtwisty" data-wtoggle="${escAttr(w.name)}" aria-expanded="${!shut}" aria-label="${shut ? '展开' : '收起'}《${escAttr(w.name)}》" title="${shut ? '展开这个创作' : '收起这个创作'}"></button>`}
      ${work ? `<span class="wname">${name}</span>` : `<button class="work-open" aria-current="${w.name === currentWork()}" data-outline="${escAttr(target || '')}" aria-label="打开《${escAttr(w.name)}》的本篇目录">
        <span class="wname">${name}</span>
      </button>`}
      <button class="row-x" data-del-work="${escAttr(w.name)}" title="删除这个创作">×</button>
    </div>
    ${shut ? '' : `<div class="chapters">
      ${w.docs.map((d, idx) => {
        const on = d.p === activeP;
        const heads = on ? [...docEl.querySelectorAll('h2,h3,h4')].map(el => ({
          lv: Number(el.tagName[1]), text: el.textContent
        })) : d.heads || [];
        const numbered = numberList(heads.map((h, i) => ({ lv: h.lv, text: h.text, i })), idx + 1);
        const open = expanded.has(d.p);
        const hasSecs = numbered.length > 0;

        const twisty = hasSecs
          ? `<button class="twisty${open ? ' open' : ''}" aria-expanded="${open}" data-toggle="${escAttr(d.p)}" title="${open ? '收起小节' : '展开小节'}">${open ? '▾' : '▸'}</button>`
          : '<span class="twisty blank"></span>';

        const secs = open && hasSecs ? `<div class="secs">
          ${sectionRows(d.p, numbered)}
        </div>` : '';

        return `<div class="row">${twisty}
          <button class="chapter${on ? ' active' : ''}" draggable="true" data-p="${escAttr(d.p)}">
            ${work ? `<span class="chapter-number" aria-hidden="true">${outlineChapterNumber(d.title, idx)}</span>` : ''}<span class="chtitle">${escHtml(d.title)}</span>
          </button>
          <button class="row-x" data-del-doc="${escAttr(d.p)}" title="删除这一章">×</button>
        </div>${secs}`;
      }).join('')}
      ${w.materials?.length ? `<div class="month-label">创作资料</div>
        ${w.materials.map(d => `<button class="item" data-material="${escAttr(d.p)}" data-p="${escAttr(d.p)}">${escHtml(d.file)}</button>`).join('')}` : ''}
    </div>`}`;
  }).join('') : '<div class="month-label">还没有创作</div>';
  if (html !== lastWorkListHtml) {
    $('workList').innerHTML = html;
    lastWorkListHtml = html;
  }
}

function markActive(p) {
  document.querySelectorAll('.item,.chapter').forEach(el => {
    el.classList.toggle('active', el.dataset.p === p);
  });
}
/** 把一段 Markdown 画进编辑器（打开文档、恢复历史版本都走这里） */
function fillPage(article, data, base) {
  const p = data.p;
  const info = describe(p);
  const md = data.md;
  const heading = md.match(/^(?:\uFEFF)?(?:[ \t]*\r?\n)*#[ \t]+([^\r\n]*)(?:\r?\n|$)/);
  data.titleLine = heading ? heading[0].trimStart().replace(/\r?\n$/, '') : '';
  article.querySelector('h1').innerHTML = heading ? inlineHtml(heading[1]) : esc(info.title);
  article.querySelector('.doc-meta').textContent = info.meta;
  article.querySelector('.doc-meta').hidden = !info.meta;
  const body = article.querySelector('.chapter-body');
  body.innerHTML = mdToHtml(heading ? md.slice(heading[0].length).replace(/^\r?\n/, '') : md);
  body.querySelectorAll('span[style]').forEach(prepareInk);

  numberHeadings(body, base);
  // Rendering can reorder equivalent inline tags. Retain the source for exact undo.
  data.renderedMd = serializeMd(body, data);
  data.sourceMd = md;
}

function paintDoc(md) {
  sectionCaret = null;
  selSec = null;
  state.current.md = md;
  fillPage(docEl.closest('article'), state.current, docBase());
  if (state.srcMode) $('srcView').textContent = md;
  const info = describe(state.current.p);
  updateStats();
  renderRail();
  writeLast(state.current.p, info.title);
}

const pageStates = new WeakMap();
const pageObserver = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting && bookPages.contains(target)) loadChapterPage(target);
  }
}, { root: $('paper'), rootMargin: '100% 0px' });

const chapterOffsets = new Map();
function scrollToChapter(remembered = 0) {
  const paper = $('paper');
  const article = docEl.closest('article');
  const offset = article.getBoundingClientRect().top - paper.getBoundingClientRect().top;
  paper.scrollBy({ top: offset - parseFloat(getComputedStyle(paper).paddingTop) + remembered, behavior: 'instant' });
}

function onBodyEvent(type, handle) {
  bookPages.addEventListener(type, ev => {
    if (docEl.contains(ev.target)) handle(ev);
  });
}

function coversContents(range, element) {
  return range && range.startContainer === element && range.endContainer === element &&
    range.startOffset === 0 && range.endOffset === element.childNodes.length;
}
function isBookRange(range) { return coversContents(range, bookPages); }
function markWholeBook() {
  bookPages.focus({ preventScroll: true });
  const r = document.createRange();
  r.selectNodeContents(bookPages);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}
async function selectWritingContents() {
  docEl.focus({preventScroll:true});
  if (bookPages.children.length > 1) {
    await selectWholeBook();
    if (!isBookRange(selectionRange())) return;
  } else getSelection().selectAllChildren(docEl);
  if (brushStyle) applyBrush();
}

async function selectWholeBook() {
  const pages = [...bookPages.children], current = state.current;
  const selection = getSelection();
  const anchor = selection.anchorNode, offset = selection.anchorOffset;
  for (let i = 0; i < pages.length; i += 6) {
    await Promise.all(pages.slice(i,i+6).map(loadChapterPage));
    if (current !== state.current || !docEl.contains(document.activeElement) ||
        selection.anchorNode !== anchor || selection.anchorOffset !== offset) return;
  }
  if (pages.some(p => !p.isConnected || !pageStates.get(p)?.data)) { toast('有章节未载入，请重试全选'); return; }
  markWholeBook();
}

const bookEdits = [];
let bookEditIndex = 0;
function changeBook(change) {
  const pages = [...bookPages.children].map(page => ({
    editor: page.querySelector('.chapter-body'), data: pageStates.get(page).data
  }));
  for (const item of pages) item.before = item.editor.innerHTML;
  change();
  for (const item of pages) {
    item.after = item.editor.innerHTML;
    if (item.before !== item.after) scheduleSave(item.editor, item.data);
  }
  if (!pages.some(p => p.before !== p.after)) return;
  bookEdits.splice(bookEditIndex);
  bookEdits.push(pages);
  if (bookEdits.length > 12) bookEdits.shift();
  bookEditIndex = bookEdits.length;
  updateStats(); renderOutline(); updateUndoButtons();
}
function bookHistoryReady(applied) {
  return bookEdits[applied ? bookEditIndex - 1 : bookEditIndex]?.every(({ editor, data, before, after }) =>
    bookPages.contains(editor) && editor.closest('article').dataset.path === data.p && editor.innerHTML === (applied ? after : before));
}
function restoreBookEdit(applied) {
  if (!bookHistoryReady(applied)) return false;
  for (const item of bookEdits[applied ? bookEditIndex - 1 : bookEditIndex]) {
    if (item.before === item.after) continue;
    item.editor.innerHTML = applied ? item.before : item.after;
    scheduleSave(item.editor, item.data);
  }
  bookEditIndex += applied ? -1 : 1;
  markWholeBook(); updateStats(); renderOutline(); updateUndoButtons();
  return true;
}
function replaceBookBodies(text, markup = '') {
  changeBook(() => {
    for (const body of bookPages.querySelectorAll('.chapter-body')) body.innerHTML = '<p data-input-line><br></p>';
    const first = bookPages.firstElementChild;
    activateChapter(first);
    if (markup) {
      const template = document.createElement('template');
      template.innerHTML = markup;
      let paragraph = null;
      docEl.replaceChildren();
      for (const node of [...template.content.childNodes]) {
        if (isInlineBodyNode(node)) {
          if (!paragraph && node.nodeType === Node.TEXT_NODE && !Manuscript.trimBlock(node.data)) continue;
          if (!paragraph) { paragraph = document.createElement('p'); docEl.append(paragraph); }
          paragraph.append(node);
        } else { docEl.append(node); paragraph = null; }
      }
      docEl.querySelectorAll('span[style]').forEach(prepareInk);
    } else if (text) {
      docEl.replaceChildren(...text.split(/\r\n?|\n/).map(line => {
        const p = document.createElement('p');
        if (line) p.textContent = line; else p.append(document.createElement('br'));
        return p;
      }));
    }
    docEl.focus({preventScroll:true}); caretToEnd(docEl.lastElementChild || docEl);
  });
}
bookPages.addEventListener('keydown', ev => {
  if (ev.target !== bookPages || !isBookRange(getSelection().rangeCount && getSelection().getRangeAt(0))) return;
  const mod = ev.ctrlKey || ev.metaKey;
  const k = ev.key.toLowerCase();
  if (mod && ['a','b','i','u'].includes(k)) {
    ev.preventDefault();
    if (k !== 'a') applyInlineCmd({b:'bold',i:'italic',u:'underline'}[k]);
  } else if (!mod && !ev.altKey && (['Backspace','Delete','Enter'].includes(ev.key) || ev.key.length === 1 || ev.key === 'Process')) {
    if (ev.key === 'Process') { replaceBookBodies(''); return; }
    ev.preventDefault();
    replaceBookBodies(ev.key.length === 1 ? ev.key : '');
  }
});
// Edge can dispatch clipboard events to a toolbar sibling when the whole book
// is selected across independent contenteditable chapters.
for (const type of ['copy','cut','paste']) document.addEventListener(type, ev => {
  if (document.activeElement !== bookPages || state.srcMode) return;
  if (!isBookRange(getSelection().rangeCount && getSelection().getRangeAt(0))) return;
  ev.preventDefault();
  if (type !== 'paste') {
    const text = [...bookPages.children].map(p => p.querySelector('h1').innerText + '\n\n' + p.querySelector('.chapter-body').innerText.trimEnd());
    ev.clipboardData.setData('text/plain', text.join('\n\n'));
    const copy = bookPages.cloneNode(true);
    copy.querySelectorAll('.doc-meta').forEach(meta => meta.remove());
    for (const el of copy.querySelectorAll('[id],[contenteditable]')) {
      el.removeAttribute('id'); el.removeAttribute('contenteditable');
    }
    ev.clipboardData.setData('text/html', copy.innerHTML);
  }
  if (type === 'cut') replaceBookBodies('');
  if (type === 'paste') {
    const text = ev.clipboardData.getData('text/plain');
    const html = clipboardMarkup(ev.clipboardData.getData('text/html'));
    if (text || html) replaceBookBodies(text, html);
  }
});

function buildBookPages() {
  const active = docEl.closest('article');
  active.dataset.path = state.current.p;
  const work = state.tree.works.find(w => w.docs.some(d => d.p === state.current.p));
  const docs = work?.docs || [{ p: state.current.p }];
  bookPages.classList.toggle('continuous', docs.length > 1);
  const byPath = new Map();
  for (const article of [...bookPages.children]) {
    if (article !== active) byPath.set(article.dataset.path, article);
  }
  const pages = docs.map((d, i) => {
    if (d.p === active.dataset.path) return active;
    let page = byPath.get(d.p);
    if (page && (pendingSaves.has(d.p) || pageStates.get(page)?.data?.revision === d.revision)) {
      byPath.delete(d.p);
      numberHeadings(page.querySelector('.chapter-body'), i + 1);
      return page;
    }
    page = document.createElement('article');
    page.className = 'doc';
    page.dataset.path = d.p;
    page.innerHTML = '<header><h1 title="双击改标题"></h1><div class="doc-meta" hidden></div></header>' +
      '<div class="chapter-body" aria-busy="true">载入正文中…</div>';
    page.querySelector('h1').textContent = d.title;
    pageStates.set(page, { mtime: d.updated });
    pageObserver.observe(page);
    return page;
  });
  for (const page of byPath.values()) {
    pageObserver.unobserve(page);
    page.remove();
  }
  // 保持当前编辑节点挂载，增删相邻章时保留输入焦点和选区。
  let ref = active;
  for (let i = pages.indexOf(active) - 1; i >= 0; i--) {
    if (pages[i].nextElementSibling !== ref) ref.before(pages[i]);
    ref = pages[i];
  }
  ref = active;
  for (let i = pages.indexOf(active) + 1; i < pages.length; i++) {
    if (pages[i].previousElementSibling !== ref) ref.after(pages[i]);
    ref = pages[i];
  }
}

function loadChapterPage(page) {
  const entry = pageStates.get(page);
  if (!entry || entry.data) return;
  if (!entry.loading) entry.loading = fetchChapterPage(page, entry).finally(() => { entry.loading = null; });
  return entry.loading;
}

async function fetchChapterPage(page, entry) {
  const body = page.querySelector('.chapter-body');
  try {
    const data = await api('GET', '/api/doc?p=' + encodeURIComponent(page.dataset.path));
    if (!bookPages.contains(page) || entry !== pageStates.get(page)) return;
    fillPage(page, data, [...bookPages.children].indexOf(page) + 1);
    entry.data = data;
    body.contentEditable = 'true';
    body.spellcheck = false;
    body.setAttribute('role', 'textbox');
    body.setAttribute('aria-multiline', 'true');
    body.setAttribute('aria-label', page.querySelector('h1').textContent + '正文');
    body.removeAttribute('aria-busy');
    pageObserver.unobserve(page);
  } catch {
    if (bookPages.contains(page) && entry === pageStates.get(page)) {
      body.innerHTML = '<button type="button">重新载入本章</button>';
      body.removeAttribute('aria-busy');
    }
  }
}

function activateChapter(page) {
  const old = docEl.closest('article');
  const entry = pageStates.get(page);
  if (!entry?.data || page === old || state.srcMode) return;
  clearTimeout(history.timer);
  pushHistory();
  const previous = pageStates.get(old);
  previous.undo = { stack: history.stack, i: history.i };
  previous.mtime = findInTree(old.dataset.path)?.updated;
  for (const [selector, id] of [['header','docHead'], ['h1','docTitle'], ['.doc-meta','docMeta'], ['.chapter-body','doc']]) {
    old.querySelector(selector).removeAttribute('id');
    page.querySelector(selector).id = id;
  }
  docEl = $('doc');
  state.current = entry.data;
  sectionCaret = null;
  window.history.replaceState(null, '', '#/doc/' + encodeURIComponent(state.current.p));
  if (entry.undo) {
    Object.assign(history, entry.undo);
    updateUndoButtons();
  } else resetHistory();
  selSec = null;
  hideSelPop();
  if (prefs.currentOutline) expanded.add(state.current.p);
  updateStats();
  renderRail();
  writeLast(state.current.p, $('docTitle').textContent);
}

for (const type of ['pointerdown', 'focusin']) {
  bookPages.addEventListener(type, ev => {
    if (!isOpenDoc(state.current?.p)) return;
    const page = ev.target.closest('article');
    if (page && page !== docEl.closest('article')) activateChapter(page);
  }, true);
}
bookPages.addEventListener('click', ev => {
  if (ev.target.matches('.chapter-body > button')) loadChapterPage(ev.target.closest('article'));
});


async function openDoc(p, id) {
  const hash = location.hash;
  const isLatest = () => navigationId === id && location.hash === hash;
  if (state.current && state.current.p !== p && !state.srcMode) {
    const paper = $('paper');
    const offset = paper.getBoundingClientRect().top + parseFloat(getComputedStyle(paper).paddingTop)
      - docEl.closest('article').getBoundingClientRect().top;
    chapterOffsets.set(state.current.p, Math.max(0, Math.min(offset, docEl.closest('article').offsetHeight)));
  }
  setOpeningPath(p);
  await flush();
  if (!isLatest()) return;
  if (state.dirty) {
    if (state.current) {
      window.history.replaceState(null, '', '#/doc/' + encodeURIComponent(state.current.p));
      markActive(state.current.p);
    }
    return;
  }

  const visiblePage = [...bookPages.children].find(el => el.dataset.path === p && el !== docEl.closest('article'));
  const candidate = visiblePage && pageStates.get(visiblePage)?.data;
  const cached = candidate?.revision === findInTree(p)?.revision ? candidate : null;
  let data;
  try {
    data = cached || await api('GET', '/api/doc?p=' + encodeURIComponent(p));
    if (data.p !== p || typeof data.md !== 'string' || !data.revision) throw new Error('收到的正文或版本与请求不符');
  } catch (err) {
    if (!isLatest()) return;
    toast('打不开这篇：' + err.message);
    location.hash = '';
    return;
  }

  if (!isLatest()) return;
  if (cached) {
    state.srcMode = false;
    activateChapter(visiblePage);
  } else state.current = data;
  state.mode = data.p.startsWith('works/') ? 'work' : 'diary';
  if (state.mode === 'diary') {
    railDate = findInTree(p)?.date || isoToday();
    railMonth = railDate.slice(0, 7);
  }
  state.srcMode = false;
  if (prefs.currentOutline && state.mode === 'work') expanded.add(data.p);

  $('deskApp').classList.remove('src-mode');
  $('srcBtn').classList.remove('on');
  $('srcBtn').textContent = '源码';

  if (!cached) {
    const article = docEl.closest('article');
    article.dataset.path = p;
    pageStates.set(article, { data: state.current, mtime: data.mtime });
    paintDoc(data.md);
    resetHistory();
  }
  buildBookPages();

  setOpeningPath(null);
  markActive(p);
  scrollToChapter(chapterOffsets.get(p));
  requestAnimationFrame(positionDocGrips);
  setSaveState('saved');
  closeRail();

  if (pendingSectionChange?.p === p) {
    const { idx, action } = pendingSectionChange;
    pendingSectionChange = null;
    sectionTransform(p, idx, action);
    return;
  }

  // 从别处点「1.2 某节」跳过来时，等内容画好再滚
  if (pendingScroll && pendingScroll.p === p) {
    const target = pendingScroll.i;
    pendingScroll = null;
    selSec = { p, i: target };
    renderRail();
    scrollToHeading(target);
  }

  // 从别处点「＋ 新节」跳过来时，等内容画好再加一节
  if (pendingAdd?.p === p) {
    const { childOf } = pendingAdd;
    pendingAdd = null;
    insertPlannedSection(childOf, false);
    return;
  }

  // 空稿子把光标摆好，打开就能直接敲字
  const bodyOnly = data.md.replace(/^#.*$/m, '').trim();
  if (pendingSearchHit?.p === p) {
    jumpToSearchHit(pendingSearchHit);
    pendingSearchHit = null;
  } else if (!bodyOnly) focusDocEnd();
  document.dispatchEvent(new CustomEvent('desk-document-open', {detail:p}));
}

function scrollToHeading(i) {
  const target = [...docEl.querySelectorAll('h2,h3,h4')][i];
  if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function describe(p) {
  const diary = p.match(/^diary\/(\d{4})\/(\d{4}-\d{2}-\d{2})(?:-(\d+))?\.md$/);
  if (diary) {
    const date = diary[2];
    const seq = diary[3] ? Number(diary[3]) : 1;
    const [y, m, d] = date.split('-').map(Number);
    const suffix = seq > 1 ? ` · 其${cnNum(seq)}` : '';
    return {
      title: cnDate(date) + suffix,
      meta: `${y} 年 ${m} 月 ${d} 日 · ${weekdayOf(date)}${suffix ? ' · 当天第 ' + seq + ' 条' : ''}`,
      file: `diary/${y}/${date}${seq > 1 ? '-' + seq : ''}.md`
    };
  }
  const work = p.match(/^works\/([^/]+)\/(.+)$/);
  if (work) {
    const doc = findInTree(p);
    return {
      title: doc ? doc.title : work[2],
      meta: '',
      file: p
    };
  }
  return { title: p, meta: '', file: p };
}

function findInTree(p) {
  for (const w of state.tree.works) {
    const hit = w.docs.find(d => d.p === p) || w.materials?.find(d => d.p === p);
    if (hit) return hit;
  }
  return state.tree.diary.find(d => d.p === p) || null;
}

function currentMd(editor = docEl, data = state.current) {
  const md = serializeMd(editor, data);
  return md === data?.renderedMd ? data.sourceMd : md;
}

function serializeMd(editor, data) {
  const title = data?.titleLine;
  const body = htmlToMd(editor);
  return title ? title + (body ? '\n\n' + body : '\n') : body;
}

let lastWc = '0 字';

function updateStats() {
  const md = currentMd();
  const words = countWords(md);
  const paras = md.split(/(?:\r?\n){2,}/).filter(b => b.trim() && !b.trim().startsWith('#')).length;
  lastWc = `${words.toLocaleString()} 字 · ${paras} 段`;
  paintWc();
}

/** 选中正文一段字时，字数位置临时换成「已选 N 字」 */
function paintWc() {
  const el = $('wc');
  if (!el) return;
  const sel = getSelection();
  if (state.current && sel && sel.rangeCount && !sel.isCollapsed
      && ((docEl.contains(sel.anchorNode) && docEl.contains(sel.focusNode)) || isBookRange(sel.getRangeAt(0)))) {
    const t = sel.toString().trim();
    if (t) {
      el.textContent = `已选 ${countWords(t).toLocaleString()} 字`;
      el.classList.add('sel');
      return;
    }
  }
  el.textContent = lastWc;
  el.classList.remove('sel');
}

function renderOutline() {
  if (state.mode === 'work' && state.current) renderWorkList();
}

/** 当前这篇是某部作品里的第几章（从 1 开始）；日记返回 0，不参与编号 */
function docBase() {
  if (!state.current) return 0;
  for (const w of state.tree.works) {
    const i = w.docs.findIndex(d => d.p === state.current.p);
    if (i >= 0) return i + 1;
  }
  return 0;
}

/**
 * 统一编号：
 *   作品里的章 → 1.1 / 1.1.1 / 1.1.1.1（章本身占第一段）
 *   日记         → 1 / 1.1 / 1.1.1（没有章这一层）
 */
function numberList(heads, base) {
  const next = Manuscript.sectionCounter(base);
  return heads.map(h => ({...h, num: next(h.lv)}));
}

/** 从 Markdown 里抽出 ## ### #### 这几级 */
function outlineOf(md) {
  const heads = [];
  let i = 0;
  for (const line of md.split(/\r?\n/)) {
    const m = line.match(/^(#{2,4})\s+(.+)$/);
    if (m) heads.push({ lv: m[1].length, text: Manuscript.plain(m[2]).trim(), i: i++ });
  }
  return heads;
}

/** 把编号写到正文标题上（只是显示，不写进 Markdown） */
function numberHeadings(body = docEl, base = docBase()) {
  const els = [...body.querySelectorAll('h2,h3,h4')];
  const nums = numberList(els.map(h => ({ lv: Number(h.nodeName[1]) })), base);
  els.forEach((el, i) => { el.dataset.num = nums[i].num; });
}

/* ───────────── 撤销 / 重做 ───────────── */
const history = { stack: [], i: -1, timer: null };
const HISTORY_MAX = 120;
let selPopTimer = null;

function pathOf(node, offset) {
  const p = [];
  let n = node;
  while (n && n !== docEl) {
    p.unshift(Array.prototype.indexOf.call(n.parentNode.childNodes, n));
    n = n.parentNode;
  }
  return { p, offset };
}

function getCaretPath() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!docEl.contains(r.commonAncestorContainer)) return null;
  return { s: pathOf(r.startContainer, r.startOffset), e: pathOf(r.endContainer, r.endOffset) };
}

function nodeAtPath(path) {
  let n = docEl;
  for (const i of path) {
    if (!n) return null;
    n = n.childNodes[i];
  }
  return n;
}

function setCaretPath(c) {
  if (!c) return;
  try {
    const s = nodeAtPath(c.s.p);
    const e = nodeAtPath(c.e.p);
    if (!s || !e) return;
    const clamp = (node, off) => Math.min(off, node.nodeType === 3 ? node.length : node.childNodes.length);
    const r = document.createRange();
    r.setStart(s, clamp(s, c.s.offset));
    r.setEnd(e, clamp(e, c.e.offset));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  } catch { /* 结构变了就放弃定位 */ }
}

function snap() {
  return { html: docEl.innerHTML, caret: getCaretPath() };
}

function pushHistory() {
  const s = snap();
  const cur = history.stack[history.i];
  if (cur && cur.html === s.html) {
    history.stack[history.i] = s;   // 只是光标动了，更新位置
    updateUndoButtons();
    return;
  }
  history.stack.splice(history.i + 1);
  history.stack.push(s);
  if (history.stack.length > HISTORY_MAX) history.stack.shift();
  history.i = history.stack.length - 1;
  updateUndoButtons();
}

function resetHistory() {
  clearTimeout(history.timer);
  history.stack = [];
  history.i = -1;
  pushHistory();
}

function applyHistory(s) {
  sectionCaret = null;
  docEl.innerHTML = s.html;
  selSec = null;
  numberHeadings();
  updateStats();
  renderRail();
  setCaretPath(s.caret);
  scheduleSave();
  updateUndoButtons();
}

function undo() {
  if (!$('desk').classList.contains('on')) return;
  if (restoreBookEdit(true)) return;
  clearTimeout(history.timer);
  if (history.stack[history.i]?.html !== docEl.innerHTML) pushHistory();
  if (history.i <= 0) { toast('已经到最早的了'); return; }
  history.i--;
  applyHistory(history.stack[history.i]);
}

function redo() {
  if (restoreBookEdit(false)) return;
  clearTimeout(history.timer);
  if (!$('desk').classList.contains('on')) return;
  if (history.i >= history.stack.length - 1) { toast('已经是最新的了'); return; }
  history.i++;
  applyHistory(history.stack[history.i]);
}

function updateUndoButtons() {
  const u = $('undoBtn');
  const r = $('redoBtn');
  if (u) u.disabled = history.i <= 0 && !bookHistoryReady(true);
  if (r) r.disabled = history.i >= history.stack.length - 1 && !bookHistoryReady(false);
}

/* ───────────── 选中文字的小工具条 ───────────── */
const selPop = $('selPop');

function hideSelPop() {
  if (selPop?.querySelector('.ink-tool[aria-expanded="true"]')) $('formatPalette').hidePopover();
  selPop?.classList.remove('on');
}

function updateSelPop(anchor) {
  if (brushStyle) { hideSelPop(); return; }
  if (!selPop || document.activeElement === $('popFont') || $('formatPalette').contains(document.activeElement)) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || state.srcMode) { hideSelPop(); return; }

  const r = sel.getRangeAt(0);
  if (!docEl.contains(r.commonAncestorContainer) || !sel.toString().trim()) { hideSelPop(); return; }

  const rect = anchor || r.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height)) { hideSelPop(); return; }

  selPop.classList.add('on');
  const w = selPop.offsetWidth;
  const h = selPop.offsetHeight;
  const left = Math.min(Math.max(8, rect.left + rect.width / 2 - w / 2), window.innerWidth - w - 8);
  let top = rect.top - h - 8;
  if (top < 8) top = Math.min(rect.bottom + 8, innerHeight - h - 8);
  selPop.style.left = Math.round(left) + 'px';
  selPop.style.top = Math.round(top) + 'px';
}

const inlineTags = {bold: 'strong', italic: 'em', underline: 'u', strike: 's'};
const inlineSelectors = {bold: 'b,strong', italic: 'i,em', underline: 'u', strike: 's,strike,del'};

function applyInlineCmd(cmd) {
  if (!state.current || state.srcMode) return;
  if (selectionRange()) {
    formatSelection(cmd);
    return;
  }
  if (inlineTags[cmd] && docEl.contains(getSelection().anchorNode)) {
    document.execCommand(cmd === 'strike' ? 'strikeThrough' : cmd);
    updateFmtState();
  } else toast('请先选中要设置格式的文字');
}

/* ───────────── 行内字号 / 字体：有选区只改选中的那一段 ───────────── */
function selectionRange() {
  const sel = getSelection();
  if (!sel || sel.rangeCount !== 1 || sel.isCollapsed) return null;
  const r = sel.getRangeAt(0);
  if (!docEl.contains(r.commonAncestorContainer) && !isBookRange(r)) return null;
  return r;
}

// 夜读色只用于屏幕显示。保存与导出仍使用作者选定的原色。
function prepareInk(span) {
  if (span.style.fontFamily) {
    const stack = FONT_STACK_CANON.get(familyKey(span.style.fontFamily));
    span.dataset.inkFont = stack === FONT_STACKS.kinghwa ? 'kinghwa' : stack === FONT_STACKS.huiwen ? 'huiwen' : 'base';
  } else delete span.dataset.inkFont;
  for (const [property, key] of [['color', 'ink'], ['background-color', 'wash']]) {
    const color = span.style.getPropertyValue(property);
    span.toggleAttribute('data-' + key, !!color);
    if (color) span.style.setProperty('--original-' + key, color);
    else span.style.removeProperty('--original-' + key);
  }
}

function selectedPieces(range) {
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  const pieces = [];
  let n = walker.root.nodeType === Node.TEXT_NODE ? walker.root : walker.nextNode();
  for (; n; n = walker.nextNode()) {
    if (!n.parentElement?.closest('.chapter-body')) continue;
    if (!range.intersectsNode(n) || (!n.textContent.trim() && n.parentElement === docEl)) continue;
    const from = n === range.startContainer ? range.startOffset : 0;
    const to = n === range.endContainer ? range.endOffset : n.length;
    if (to > from) pieces.push({n, from, to});
  }
  return pieces;
}

// Split inline ancestors at the selection edges. Siblings keep their original styling.
function restyleText(text, property, value) {
  const wrappers = [];
  let parent = text.parentElement;
  while (parent && parent.matches('span,strong,b,em,i,u,s,strike,del,mark,font')) {
    const tail = parent.cloneNode(false);
    while (text.nextSibling) tail.append(text.nextSibling);
    parent.after(text);
    if (tail.hasChildNodes()) text.after(tail);
    const copy = parent.cloneNode(false);
    if (!parent.hasChildNodes()) parent.remove();
    const removesTag = inlineSelectors[property] && copy.matches(inlineSelectors[property]);
    if (property !== 'clear' && property !== 'brush' && !removesTag) {
      if (copy.tagName === 'SPAN') {
        if (property === 'paperInk') {
          copy.style.removeProperty('color');
          copy.style.removeProperty('background-color');
        } else copy.style.removeProperty(property);
        prepareInk(copy);
      }
      const oldMark = (property === 'background-color' || property === 'paperInk') && copy.tagName === 'MARK';
      if (!oldMark && (copy.tagName !== 'SPAN' || copy.style.length)) wrappers.push(copy);
    }
    parent = text.parentElement;
  }
  let branch = text;
  if (property === 'brush') {
    const span = document.createElement('span');
    for (const [key, setting] of Object.entries(value)) {
      if (inlineTags[key] || key === 'mark') wrappers.push(document.createElement(inlineTags[key] || 'mark'));
      else span.style.setProperty(key, setting);
    }
    if (span.style.length) { prepareInk(span); wrappers.push(span); }
  } else if (value) {
    const wrap = document.createElement(inlineTags[property] || 'span');
    if (property === 'paperInk') {
      wrap.style.color = value.ink;
      wrap.style.backgroundColor = value.paper;
      prepareInk(wrap);
    } else if (!inlineTags[property]) { wrap.style.setProperty(property, value); prepareInk(wrap); }
    branch.replaceWith(wrap);
    wrap.append(branch);
    branch = wrap;
  }
  for (const wrap of wrappers) {
    branch.replaceWith(wrap);
    wrap.append(branch);
    branch = wrap;
  }
}

let brushStyle = null;

function setBrushStyle(sample) {
  brushStyle = sample;
  $('formatBrush').setAttribute('aria-pressed', String(!!sample));
  bookPages.classList.toggle('brush-active', !!sample);
  if (sample) hideSelPop();
}

function toggleBrush() {
  if (brushStyle) { setBrushStyle(null); return; }
  const range = selectionRange();
  const source = range && selectedPieces(range)[0]?.n;
  if (!source) { toast('先选中带有样本格式的文字'); return; }
  // Only authored character formatting travels with the brush. Theme colors and
  // the font/weight inherited from headings are reading preferences or structure.
  const sample = {};
  for (let el = source.parentElement; el && !el.matches('.chapter-body'); el = el.parentElement) {
    for (const [key, selector] of Object.entries(inlineSelectors)) {
      if (el.matches(selector)) sample[key] = true;
    }
    if (el.matches('mark')) sample.mark = true;
    if (el.matches('span')) {
      for (const prop of ['font-family','font-size','color','background-color']) {
        if (el.style.getPropertyValue(prop)) sample[prop] ||= el.style.getPropertyValue(prop);
      }
    }
  }
  setBrushStyle(sample);
  toast('选中目标文字即可套用格式，Esc 取消');
}

function applyBrush() {
  if (!brushStyle || !selectionRange() || !selectedPieces(selectionRange()).length) return;
  const sample = brushStyle;
  setBrushStyle(null);
  formatSelection('brush', sample);
}

function formatSelection(property, value) {
  const range = selectionRange();
  if (!range) { toast('请先选中要设置格式的文字'); return; }
  if (isBookRange(range)) {
    const pieces = selectedPieces(range);
    if (inlineTags[property]) value = !pieces.every(({n}) => n.parentElement.closest(inlineSelectors[property]));
    changeBook(() => {
      for (const {n} of pieces) restyleText(n, property, value);
    });
    markWholeBook();
    return;
  }
  const wholeBody = coversContents(range, docEl);
  const pieces = selectedPieces(range);
  if (!pieces.length) return;
  if (inlineTags[property]) value = !pieces.every(({n}) => n.parentElement.closest(inlineSelectors[property]));
  pushHistory();
  const sel = getSelection();
  const backward = sel.anchorNode === range.endContainer && sel.anchorOffset === range.endOffset;
  let first, last;
  for (const {n, from, to} of pieces) {
    if (to < n.length) n.splitText(to);
    const text = from ? n.splitText(from) : n;
    restyleText(text, property, value);
    first ||= text;
    last = text;
  }
  docEl.focus({ preventScroll: true });
  if (wholeBody) sel.selectAllChildren(docEl);
  else if (backward) sel.setBaseAndExtent(last, last.length, first, 0);
  else sel.setBaseAndExtent(first, 0, last, last.length);
  pushHistory();
  scheduleSave();
  updateFmtState();
  updateSelPop();
}

function setFontSize(size) {
  if (selectionRange()) return formatSelection('font-size', size + 'px');
  prefs.fz = size;
  applyPrefs();
  savePrefs();
}

/* 六种正文字体：行内用字面量字体栈（单引号，免得和 style="" 的双引号打架） */
const LEGACY_FONT_STACKS = {
  song: "'Noto Serif SC','Source Han Serif SC','Songti SC','STSong','SimSun',serif",
  ysong: "'Source Han Serif SC','思源宋体','Noto Serif SC','Songti SC','SimSun',serif",
  zhisong: "'LXGW ZhiSong CL','LXGW ZhiSong','霞鹜致宋 CL','霞鹜致宋','Noto Serif SC','MS Mincho',serif",
  kai: "'KaiTi','STKaiti','楷体','Noto Serif SC',serif",
  wenkai: "'LXGW WenKai','LXGW WenKai GB','霞鹜文楷','KaiTi','STKaiti',serif",
  fang: "'FangSong','STFangsong','仿宋','Songti SC',serif",
  hei: "'PingFang SC','Microsoft YaHei','Noto Sans SC',sans-serif",
  yhei: "'思源黑体 CN','Source Han Sans CN','Source Han Sans SC','Noto Sans SC','PingFang SC','Microsoft YaHei',sans-serif"
};

// Local face names also provide portable fallbacks when a manuscript is exported.
const { FONT_FACES, fontStack } = Manuscript;
const FONT_STACKS = {};
const FONT_STACK_CANON = new Map();
function familyKey(family) {
  return family.replace(/['"\s]/g, '').toLowerCase();
}
for (const key of Object.keys(FONT_FACES)) {
  const stack = fontStack(key);
  FONT_STACKS[key] = stack;
  document.documentElement.style.setProperty('--f-' + key, stack);
  FONT_STACK_CANON.set(familyKey(stack), stack);
  for (const alias of FONT_FACES[key]) FONT_STACK_CANON.set(familyKey(alias), stack);
  if (LEGACY_FONT_STACKS[key]) FONT_STACK_CANON.set(familyKey(LEGACY_FONT_STACKS[key]), stack);
}

let fontAvailability;
async function loadFontAvailability() {
  const popFont = $('popFont');
  const fileFallbacks = new Set(['ysong', 'zhisong', 'wenkai', 'yhei', 'kinghwa', 'huiwen', 'hwzhengkai', 'chillkai']);
  await Promise.all(Array.from($('fontSelect').options, async option => {
    const key = option.value;
    if (key === 'mixed') return;
    const copy = option.cloneNode(true);
    popFont.append(copy);
    const sources = FONT_FACES[key].map(name => 'local("' + name + '")');
    if (fileFallbacks.has(key)) sources.push('url("/api/font-file/' + key + '")');
    const face = new FontFace('WritingDesk-' + key, sources.join(', '));
    try {
      document.fonts.add(await face.load());
    } catch {
      option.disabled = true;
      option.textContent += '（加载失败）';
      copy.disabled = true;
      copy.textContent = option.textContent;
    }
  }));
}

function setFont(key) {
  if (!FONT_STACKS[key]) return;
  if (selectionRange()) return formatSelection('font-family', FONT_STACKS[key]);
  prefs.font = key;
  applyPrefs();
  savePrefs();
}

function normalizeLists() {  // 浏览器有时把 <ol>/<ul> 塞进 <p> 里，Markdown 会读不到列表
  docEl.querySelectorAll('p > ul, p > ol, div > ul, div > ol').forEach(list => {
    const wrap = list.parentElement;
    if (wrap === docEl) return;
    const tail = wrap.cloneNode(false);
    while (list.nextSibling) tail.append(list.nextSibling);
    wrap.after(list);
    if (tail.hasChildNodes()) list.after(tail);
    if (!wrap.hasChildNodes()) wrap.remove();
  });
}

/** Tab / Shift+Tab：列表项缩进、反缩进 */
function shiftListIndent(outdent) {
  if (!state.current || state.srcMode) return false;

  const sel = getSelection();
  if (!sel.rangeCount) return false;
  const node = sel.anchorNode;
  const host = node && node.nodeType === 1 ? node : node && node.parentElement;
  const li = host && host.closest ? host.closest('li') : null;
  if (!li || !docEl.contains(li)) return false;

  const list = li.parentElement;
  if (!list || (list.nodeName !== 'UL' && list.nodeName !== 'OL')) return false;

  if (!outdent) {
    const prev = li.previousElementSibling;
    if (!prev || prev.nodeName !== 'LI') return false;   // 第一项没处缩进
  } else {
    const outerLi = list.parentElement;
    if (!outerLi || outerLi.nodeName !== 'LI') return false;  // 已经在最外层
  }

  pushHistory();
  const { anchorNode, anchorOffset, focusNode, focusOffset } = sel;

  if (!outdent) {
    const prev = li.previousElementSibling;
    let sub = [...prev.children].find(c => c.nodeName === 'UL' || c.nodeName === 'OL');
    if (!sub) {
      sub = document.createElement(list.nodeName);
      prev.append(sub);
    }
    sub.append(li);
  } else {
    const outerLi = list.parentElement;
    const outerList = outerLi.parentElement;
    outerList.insertBefore(li, outerLi.nextElementSibling);
    if (!list.children.length) list.remove();
  }

  normalizeLists();
  sel.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  scheduleSave();
  pushHistory();
  updateFmtState();
  return true;
}

function formatParagraphs(editor, range, key, value) {
  const blocks = [...editor.querySelectorAll('p,li,h2,h3,h4,:scope > div')]
    .filter(block => touchesParagraph(range, block));
  // Browsers can insert an image or a run of text directly in contenteditable.
  // Group those siblings exactly as the Markdown writer groups them.
  const groups = [];
  const wholeBody = coversContents(range, editor);
  const selectedNode = range.startContainer === editor && range.endContainer === editor &&
    range.endOffset === range.startOffset + 1 ? editor.childNodes[range.startOffset] : null;
  for (let node = editor.firstChild; node;) {
    if (!isInlineBodyNode(node)) { node = node.nextSibling; continue; }
    const group = [];
    while (node && isInlineBodyNode(node)) { group.push(node); node = node.nextSibling; }
    // Ignore the whitespace between the editor's rendered block elements.
    const hasContent = group.some(n => n.textContent.trim() || n.matches?.('img') || n.querySelector?.('img'));
    if (hasContent && group.some(n => range.intersectsNode(n))) groups.push(group);
  }
  for (const group of groups) {
    const block = document.createElement('p');
    group[0].before(block);
    block.append(...group);
    blocks.push(block);
  }
  if (groups.length && wholeBody) range.selectNodeContents(editor);
  else if (selectedNode && selectedNode.parentElement !== editor) range.selectNode(selectedNode);
  for (const block of blocks) {
    const props = {align:'text-align',line:'line-height',before:'margin-top',after:'margin-bottom'};
    for (const name of key === 'reset' ? Object.keys(props) : [key]) {
      if (key === 'reset' || value === '') {
        delete block.dataset[name];
        block.style.removeProperty(props[name]);
      } else {
        block.dataset[name] = value;
        block.style.setProperty(props[name], value + (name === 'before' || name === 'after' ? 'em' : ''));
      }
    }
    block.style.removeProperty('text-indent');
  }
}

function touchesParagraph(range, p) {
  if (p.matches('li')) {
    const children = [...p.childNodes].filter(n => !n.matches?.('ul,ol'));
    if (range.collapsed) return range.startContainer === p || children.some(n => n.contains(range.startContainer));
    if (!children.some(n => range.intersectsNode(n))) return false;
  }
  if (range.collapsed) return p.contains(range.startContainer);
  if (!range.intersectsNode(p)) return false;
  // 选区止于下一段第一个字之前时，该段不参与切换。
  for (const edge of ['start', 'end']) {
    const node = range[edge + 'Container'];
    if (!p.contains(node)) continue;
    const part = document.createRange();
    part.selectNodeContents(p);
    if (edge === 'start') part.setStart(node, range.startOffset);
    else part.setEnd(node, range.endOffset);
    if (!part.toString() && !part.cloneContents().querySelector('img,br')) return false;
  }
  return true;
}

// 只把正文段落纳入引用，保护小节、列表和分隔线的结构。
function toggleQuote() {
  const sel = getSelection();
  if (!sel.rangeCount) return false;
  const range = sel.getRangeAt(0);
  if (!docEl.contains(range.commonAncestorContainer)) return false;
  const paragraphs = [...docEl.querySelectorAll(':scope > :is(p,div), :scope > blockquote > :is(p,div)')];
  const selected = paragraphs.filter(p => touchesParagraph(range, p));
  if (!selected.length) { toast('请在正文段落中使用引用'); return false; }
  const unquote = selected.every(p => p.parentElement.tagName === 'BLOCKQUOTE');
  const chosen = new Set(selected);

  // 移动段落会让浏览器重置 Range，先记住端点及选区方向。
  const backward = !range.collapsed && sel.anchorNode === range.endContainer && sel.anchorOffset === range.endOffset;
  function endpoint(node, offset, atEnd) {
    if (node !== docEl && node.nodeName !== 'BLOCKQUOTE') return [node, offset];
    const child = node.childNodes[atEnd ? offset - 1 : offset];
    const target = child && child.nodeType === 1 ? child : selected[atEnd ? selected.length - 1 : 0];
    const p = target.nodeName === 'BLOCKQUOTE' ? (atEnd ? target.lastElementChild : target.firstElementChild) : target;
    return [p, atEnd ? p.childNodes.length : 0];
  }
  const start = endpoint(range.startContainer, range.startOffset, false);
  const end = range.collapsed ? start : endpoint(range.endContainer, range.endOffset, true);
  pushHistory();
  if (unquote) {
    for (const group of new Set(selected.map(p => p.parentElement))) {
      let remainder = null;
      for (const child of [...group.children]) {
        if (chosen.has(child)) {
          group.before(child);
          remainder = null;
        } else {
          if (!remainder) { remainder = document.createElement('blockquote'); group.before(remainder); }
          remainder.append(child);
        }
      }
      group.remove();
    }
  } else {
    // 合并连续选中的段落，已有的引用只参与合并一次。
    let group = null;
    for (const p of selected) {
      const quoted = p.parentElement.tagName === 'BLOCKQUOTE' ? p.parentElement : null;
      if (quoted) {
        if (group && group !== quoted && group.nextElementSibling === quoted) {
          group.append(...quoted.childNodes);
          quoted.remove();
        } else group = quoted;
      } else {
        if (!group || group.nextElementSibling !== p) {
          group = document.createElement('blockquote');
          p.before(group);
        }
        group.append(p);
      }
    }
  }
  docEl.focus({preventScroll: true});
  sel.setBaseAndExtent(...(backward ? end : start), ...(backward ? start : end));
  return true;
}

function applyBlockCmd(kind) {
  if (!state.current || state.srcMode) { toast('先切回排版视图'); return; }
  const wholeList = (kind === 'ol' || kind === 'ul') && coversContents(bodyRange(), docEl);
  if (kind !== 'quote' && !currentBlock() && !wholeList) { toast('先把光标点到要改的那一段里'); return; }
  if (kind !== 'quote') pushHistory();
  try {
    if (kind === 'quote') {
      if (!toggleQuote()) return;
    } else if (kind === 'ul') {
      document.execCommand('insertUnorderedList');
      normalizeLists();
    } else if (kind === 'ol') {
      document.execCommand('insertOrderedList');
      normalizeLists();
    } else if (kind === 'hr') {
      document.execCommand('insertHorizontalRule');
    }
  } catch { /* 忽略 */ }

  numberHeadings();
  updateStats();
  renderOutline();
  scheduleSave();
  pushHistory();
  updateFmtState();
  updateSelPop();
}

function commonFormat(items, read, fallback) {
  let first;
  for (const item of items) {
    const value = read(item);
    if (first === undefined) first = value;
    else if (first !== value) return 'mixed';
  }
  return first ?? fallback;
}

function updateFmtState() {
  const sel = window.getSelection();
  const inDoc = sel && sel.rangeCount && docEl.contains(sel.getRangeAt(0).commonAncestorContainer);
  const block = inDoc ? currentBlock() : null;
  let node = inDoc ? sel.getRangeAt(0).startContainer : null;
  if (node && node.nodeType === 3) node = node.parentNode;

  const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
  const wholeBook = isBookRange(range);
  if ((inDoc || wholeBook) && !document.activeElement?.closest('#fmtBar select')) {
    if (wholeBook) node = docEl;
    let line = block?.dataset.line || '';
    let size = prefs.fz;
    let align = block?.dataset.align || '';
    let family = familyKey(getComputedStyle(node).fontFamily);
    if (!range.collapsed) {
      const editors = wholeBook ? bookPages.querySelectorAll('.chapter-body') : [docEl];
      const blocks = [];
      for (const editor of editors) {
        for (const el of editor.querySelectorAll('p,li,h2,h3,h4,:scope > div')) {
          if (wholeBook || touchesParagraph(range, el)) blocks.push(el);
        }
      }
      line = commonFormat(blocks, el => el.dataset.line || '', line);
      align = commonFormat(blocks, el => el.dataset.align || '', align);
      const pieces = selectedPieces(range).filter(({n}) => !!n.textContent.trim());
      size = commonFormat(pieces, ({n}) => Math.round(parseFloat(getComputedStyle(n.parentElement).fontSize)), size);
      family = commonFormat(pieces, ({n}) => familyKey(getComputedStyle(n.parentElement).fontFamily), family);
    }
    $('lineSelect').value = line;
    $('lineCaption').textContent = line === 'mixed' ? '行距 · 混合' : line ? '行距 ' + Number(line) : '行距';
    $('alignSelect').value = align;
    const font = Object.keys(FONT_STACKS).find(key => family === familyKey(FONT_STACKS[key]));
    $('fontSelect').value = family === 'mixed' ? 'mixed' : font || prefs.font;
    $('fzVal').value = size;
  }

  const on = cmd => {
    try { return !!inDoc && document.queryCommandState(cmd); } catch { return false; }
  };

  document.querySelectorAll('#fmtBar [data-cmd]').forEach(b => {
    const cmd = b.dataset.cmd;
    let active = false;
    if (cmd === 'mark') active = !!(node && node.closest && node.closest('mark'));
    else if (cmd !== 'clear') active = on(cmd === 'strike' ? 'strikeThrough' : cmd);
    b.classList.toggle('on', active);
    b.setAttribute('aria-pressed', String(active));
  });

  document.querySelectorAll('#fmtBar [data-block]').forEach(b => {
    const kind = b.dataset.block;
    const active = kind === 'quote' ? !!block?.closest('blockquote')
      : kind === 'ul' ? !!block?.closest('ul')
      : kind === 'ol' ? !!block?.closest('ol')
      : false;
    b.classList.toggle('on', active);
    b.setAttribute('aria-pressed', String(active));
  });
}

/* ───────────── 保存 ───────────── */
function setSaveState(kind) {
  if (kind === 'saved' && (pendingSaves.size || openingPath || replacing || pendingReading)) return;
  const el = $('saveState');
  el.removeAttribute('title');
  el.classList.toggle('dirty', kind === 'dirty');
  el.classList.toggle('err', kind === 'err');
  if (kind !== 'err' && composingEditors.has(docEl)) el.textContent = '选字中…';
  else if (kind === 'dirty') el.innerHTML = '<i class="dot"></i>编辑中…';
  else if (kind === 'err') el.innerHTML = '<i class="dot"></i>没存上';
  else {
    const t = new Date();
    el.innerHTML = `<i class="dot"></i>已保存 <time>${pad(t.getHours())}:${pad(t.getMinutes())}</time>`;
  }
}

let saveTimer = null;
let saveRequest = null;
const pendingSaves = new Map();
// Separate keys per editing session: two windows never replace one another's drafts.
const draftSession = uniqueId();
let draftPrefix = '';
function uniqueId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}

function localDrafts() {
  if (!draftPrefix) return [];
  return Object.keys(localStorage).filter(k => k.startsWith(draftPrefix)).map(key => ({
    key, ...JSON.parse(localStorage.getItem(key))
  })).sort((a, b) => b.time - a.time);
}

function openDrafts() {
  const drafts = localDrafts();
  const select = $('draftList');
  select.replaceChildren(...drafts.map(d => new Option(d.p + ' · ' + new Date(d.time).toLocaleString(), d.key)));
  if (!drafts.length) { toast('没有待恢复的本机草稿'); return; }
  const preview = () => { $('draftText').value = JSON.parse(localStorage.getItem(select.value))?.md || ''; };
  select.onchange = preview;
  preview();
  $('draftDialog').showModal();
}

function scheduleSave(editor = docEl, data = state.current) {
  const key = draftPrefix + draftSession + ':' + data.p;
  if (composingEditors.has(editor) || pendingReading?.editor === editor) return;
  data.editGeneration = (data.editGeneration || 0) + 1;
  const md = currentMd(editor, data);
  let protectedDraft = false;
  try {
    if (draftPrefix) {
      localStorage.setItem(key, JSON.stringify({ p: data.p, md, time: Date.now() }));
      protectedDraft = true;
    }
  } catch { toast('本机草稿空间不足，请保持页面打开并立即保存'); }
  pendingSaves.set(data.p, { editor, data, key, protectedDraft, md });
  state.dirty = true;
  setSaveState('dirty');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 900);
}

async function saveNow() {
  if (saveRequest) return saveRequest;
  if (!pendingSaves.size) return;
  state.saving = true;
  saveRequest = (async () => {
    while (pendingSaves.size) {
      const [p, entry] = pendingSaves.entries().next().value;
      const md = entry.md;
      if (!entry.data.revision) throw new Error('请先复制文字，再更新服务并刷新页面');
      const res = await api('PUT', '/api/doc', { p, md, revision: entry.data.revision });
      if (!res.ok || typeof res.revision !== 'string' || !res.revision) {
        throw Object.assign(new Error('服务未返回保存版本'), { unconfirmed: true });
      }
      entry.data.revision = res.revision;
      entry.data.md = md;
      if (pendingSaves.get(p) === entry) {
        pendingSaves.delete(p);
        if (entry.protectedDraft) localStorage.removeItem(entry.key);
      }
      const page = pageStates.get(entry.editor.closest('article'));
      if (page) page.mtime = res.mtime;
      const listed = findInTree(p);
      if (listed) listed.revision = res.revision;
      updateTreeWords(p, md, res.words, res.mtime);
      if ($('home').classList.contains('on')) renderHome();
      renderRail();
    }
    setSaveState('saved');
  })().catch(err => {
    setSaveState('err');
    if (err.status === 409) {
      $('saveState').textContent = '保存冲突 · 请保留草稿';
      $('saveState').title = err.message + '。可到书房菜单找回本机草稿';
    } else if (err.unconfirmed) {
      $('saveState').textContent = '保存未确认 · 请核对';
      $('saveState').title = '请保留草稿，重连后核对磁盘版本';
    }
    toast((err.unconfirmed ? '保存未确认：' : '保存失败：') + err.message);
  }).finally(() => {
    state.dirty = pendingSaves.size > 0;
    state.saving = false;
    saveRequest = null;
  });
  return saveRequest;
}

async function flush() {
  clearTimeout(saveTimer);
  await saveNow();
}

function updateTreeWords(p, md, words, mtime) {
  const hit = findInTree(p);
  if (hit) {
    hit.updated = mtime;
    hit.words = words != null ? words : countWords(md);
    hit.heads = outlineOf(md);   // 小节树跟着正文实时变
    hit.preview = Manuscript.plain(md.split('\n').find(l => {
      const t = l.trim();
      return t && !t.startsWith('#') && !t.startsWith('>') && !/^[-*_]{3,}$/.test(t);
    }) || '').replace(/[*_`#]/g, '').slice(0, 40);
  }
}

/* ───────────── 编辑器行为 ───────────── */
try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch { /* 忽略 */ }

function currentBlock() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  let node = sel.anchorNode;
  if (!docEl.contains(node)) return null;
  if (node && node.nodeType === 3) node = node.parentNode;
  while (node && node !== docEl) {
    if (/^(P|H1|H2|H3|H4|BLOCKQUOTE|LI|DIV)$/.test(node.nodeName)) return node;
    node = node.parentNode;
  }
  return null;
}

function caretToStart(el) {
  const r = document.createRange();
  r.setStart(el, 0);
  r.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

/** 把光标所在的那一段改成 正文 / 节 / 小小节 / 更小 */
function caretToEnd(el) {
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

function levelOf(node) {
  const t = node && node.nodeName;
  return t === 'H2' ? 2 : t === 'H3' ? 3 : t === 'H4' ? 4 : 0;
}

function markFmtLevel(lv) {
  $('blockSelect').value = lv;
}

function setBlockHeading(level, block = currentBlock()) {
  if (state.srcMode) { toast('先切回排版视图'); return; }

  if (!block || block === docEl || !docEl.contains(block)) {
    toast('先把光标点到要改的那一段里');
    return;
  }
  if (block.nodeName === 'H1') { toast('标题不能改级别'); return; }
  if (levelOf(block) === level) return;
  if (block.closest('li, blockquote')) { toast('请先退出列表或引用，再设置小节'); return; }

  pushHistory();
  const el = level === 0 ? document.createElement('p') : document.createElement('h' + level);
  el.append(...block.childNodes);
  block.replaceWith(el);

  const emptyHeading = level && !el.textContent.trim();
  if (emptyHeading) el.textContent = '新的一节';
  else if (level) el.querySelectorAll('br').forEach(br => br.replaceWith(' '));
  docEl.focus({ preventScroll: true });
  caretToEnd(el);
  if (emptyHeading) getSelection().selectAllChildren(el);
  if (paragraphTarget === block) showParagraphHandle(el);
  numberHeadings();
  updateStats();
  renderOutline();
  scheduleSave();
  markFmtLevel(level);
  updateFmtState();
  pushHistory();
}

const paragraphHandle = $('paragraphHandle');
const paragraphStyle = $('paragraphStyle');
let paragraphTarget = null;

function showParagraphHandle(block) {
  paragraphTarget = block;
  const box = block?.isConnected && block.getBoundingClientRect();
  const paper = $('paper').getBoundingClientRect();
  paragraphHandle.hidden = !box || state.srcMode || box.top < paper.top || box.top + 12 > paper.bottom;
  if (paragraphHandle.hidden) return;
  paragraphHandle.style.left = Math.max(paper.left, box.left - 25) + 'px';
  paragraphHandle.style.top = box.top + Math.max(0, (parseFloat(getComputedStyle(block).lineHeight) - 24) / 2) + 'px';
  paragraphStyle.value = levelOf(block);
}

const paragraphSelector = '.chapter-body[contenteditable="true"] > :is(p,h2,h3,h4,div)';
bookPages.addEventListener('pointermove', ev => {
  if (document.activeElement !== paragraphStyle && !ev.buttons) {
    const block = ev.target.closest(paragraphSelector);
    if (!block && paragraphTarget?.isConnected) {
      const rect = paragraphTarget.getBoundingClientRect();
      if (ev.clientX >= rect.left - 25 && ev.clientX <= rect.left &&
          ev.clientY >= rect.top && ev.clientY <= rect.bottom) return;
    }
    showParagraphHandle(block);
  }
});
bookPages.addEventListener('click', ev => showParagraphHandle(ev.target.closest(paragraphSelector)));
$('paper').addEventListener('pointerleave', () => {
  if (document.activeElement !== paragraphStyle) showParagraphHandle(null);
});
bookPages.addEventListener('keyup', () => {
  const block = currentBlock();
  showParagraphHandle(block?.matches(paragraphSelector) ? block : null);
});
$('paper').addEventListener('scroll', () => showParagraphHandle(paragraphTarget), { passive: true });
window.addEventListener('resize', () => showParagraphHandle(paragraphTarget));
paragraphStyle.addEventListener('change', () => {
  const target = paragraphTarget;
  if (!target?.matches(paragraphSelector) || !bookPages.contains(target) || state.srcMode) return;
  activateChapter(target.closest('article'));
  setBlockHeading(Number(paragraphStyle.value), target);
});

function appendBlockAtEnd(el) {
  const last = docEl.lastElementChild;
  if (last && last.nodeName === 'P' && !last.textContent.trim()) docEl.insertBefore(el, last);
  else docEl.appendChild(el);
}

function bodyRange() {
  const sel = getSelection();
  if (sel.rangeCount !== 1) return null;
  const range = sel.getRangeAt(0);
  return docEl.contains(range.commonAncestorContainer) ? range : null;
}

onBodyEvent('focusout', () => {
  const range = bodyRange();
  if (range) sectionCaret = range.cloneRange();
});

function selectBodyPosition() {
  if (selSec) {
    selSec = null;
    renderOutline();
  }
}
onBodyEvent('pointerdown', selectBodyPosition);
onBodyEvent('keydown', ev => {
  if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(ev.key)) selectBodyPosition();
});

// 从光标处拆开当前块。两侧保留原来的段落、引用、列表和行内格式。
function insertAtBodyRange(h, range, block) {
  if (range.startContainer === docEl || block.nodeType === Node.TEXT_NODE) {
    range.insertNode(h);
    return;
  }
  // 在列表项或格式文字的边缘拆分时，将边界提到外层，避免留下空列表项。
  while (range.startContainer !== block) {
    const node = range.startContainer;
    const offset = range.startOffset;
    if (offset === 0) range.setStartBefore(node);
    else if (offset === (node.nodeType === Node.TEXT_NODE ? node.length : node.childNodes.length)) range.setStartAfter(node);
    else break;
    range.collapse(true);
  }
  const right = range.cloneRange();
  right.setEnd(block, block.childNodes.length);
  const left = range.cloneRange();
  left.setStart(block, 0);
  if (!left.toString() && !right.toString() && block.matches('p,div') && !block.textContent) {
    block.replaceWith(h);
  } else if (!left.toString()) {
    block.before(h);
  } else if (!right.toString()) {
    block.after(h);
  } else {
    const tail = block.cloneNode(false);
    tail.append(right.extractContents());
    block.after(h, tail);
  }
}

function insertPlannedSection(childOf = null, usePosition = true) {
  if (state.srcMode) { toast('先切回排版视图'); return; }
  const heads = [...docEl.querySelectorAll(':scope > :is(h2,h3,h4)')];
  const selected = usePosition && selSec?.p === state.current.p ? selSec.i : null;
  const anchorIndex = childOf ?? selected;
  const anchor = heads[anchorIndex];
  if (childOf !== null && (!anchor || levelOf(anchor) >= 4)) return;
  let range, block, before;
  let level = 2;
  if (anchor) {
    level = levelOf(anchor) + Number(childOf !== null);
    before = heads.slice(anchorIndex + 1).find(h => levelOf(h) <= levelOf(anchor));
  } else if (usePosition) {
    const saved = docEl.contains(document.activeElement) ? bodyRange() : sectionCaret;
    if (saved && docEl.contains(saved.commonAncestorContainer)) {
      range = saved.cloneRange();
      range.collapse(true); // 有选区时在起点插入，所选文字保留。
      block = range.startContainer;
      while (block !== docEl && block.parentNode !== docEl) block = block.parentNode;
      const at = block === docEl ? docEl.childNodes[range.startOffset] : block;
      const previous = heads.findLast(h => !at || (h.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING));
      level = levelOf(block) || levelOf(previous) || 2;
      docEl.focus({ preventScroll: true });
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(saved.cloneRange());
      if (levelOf(block)) {
        before = heads.slice(heads.indexOf(block) + 1).find(h => levelOf(h) <= level);
        range = null;
      }
    }
  }
  pushHistory();
  const h = document.createElement('h' + level);
  h.textContent = '新的一节';
  if (range) insertAtBodyRange(h, range, block);
  else if (before) before.before(h);
  else appendBlockAtEnd(h);
  finishSection(h, true);
}

function finishSection(h, scroll) {
  expanded.add(state.current.p);
  numberHeadings();
  updateStats();
  scheduleSave();
  markFmtLevel(levelOf(h));

  const newHeads = [...docEl.querySelectorAll('h2,h3,h4')];
  selSec = { p: state.current.p, i: newHeads.indexOf(h) };
  const folded = foldedSections.get(state.current.p);
  const parts = h.dataset.num.split('.');
  while (parts.length > 2) {
    parts.pop();
    folded?.delete(parts.join('.'));
  }

  if (scroll) h.scrollIntoView({ behavior: 'smooth', block: 'center' });
  docEl.focus();
  const r = document.createRange();
  r.selectNodeContents(h);
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(r);

  renderRail();
  toast('加了 ' + h.dataset.num);
  pushHistory();
}

// 只在作者键入分隔空格时识别；粘贴、输入法组词、引用和普通行文沿用原行为。
function tryNumberedSection(ev) {
  if (ev.inputType !== 'insertText' || ![' ', '　'].includes(ev.data) || ev.isComposing || !ev.cancelable) return false;
  const sel = getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return false;
  const block = currentBlock() || sel.anchorNode;
  if (block?.parentNode !== docEl || !(block.nodeType === 3 || /^(P|DIV)$/.test(block.nodeName))) return false;
  // 有些空编辑区会直接接收文本节点；若旁边还有同一行的内容，不单独转换它。
  if (block.nodeType === 3 && [block.previousSibling, block.nextSibling].some(n => n && !/^(P|DIV|H[1-6]|BR|UL|OL|BLOCKQUOTE|HR)$/.test(n.nodeName))) return false;
  if (block.querySelector?.('br:not(:last-child),div,p,ul,ol,blockquote,img,hr')) return false;
  const raw = block.textContent;
  if (raw.length > 40) return false;
  const num = raw.normalize('NFKC');
  if (!/^[1-9]\d*(?:\.[1-9]\d*){1,3}$/.test(num)) return false;
  const base = docBase();
  if (!base || !num.startsWith(base + '.')) return false;
  const tail = sel.getRangeAt(0).cloneRange();
  tail.setEnd(block, block.nodeType === 3 ? raw.length : block.childNodes.length);
  if (tail.toString()) return false;

  const level = num.split('.').length;
  const count = Manuscript.sectionCounter(base);
  const parents = [];
  for (const h of docEl.querySelectorAll('h2,h3,h4')) {
    if (!(h.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
    const lv = levelOf(h);
    count(lv);
    parents.length = lv + 1;
    parents[lv] = true;
  }
  for (let lv = 2; lv < level; lv++) if (!parents[lv]) return false;
  if (count(level) !== num) return false;
  ev.preventDefault();
  pushHistory();
  const h = document.createElement('h' + level);
  h.textContent = '新的一节';
  block.replaceWith(h);
  finishSection(h, false);
  return true;
}

function focusDocEnd() {
  if (state.srcMode) return;
  docEl.focus({ preventScroll: true });

  let target = docEl.lastElementChild;
  while (target && target.classList && target.classList.contains('doc-meta')) {
    target = target.previousElementSibling;
  }

  const r = document.createRange();
  if (target && /^(P|H1|H2|H3|LI|BLOCKQUOTE)$/.test(target.nodeName)) {
    r.selectNodeContents(target);
    r.collapse(false);
  } else {
    r.selectNodeContents(docEl);
    r.collapse(false);
  }

  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

function applyInputRule(input) {
  const block = currentBlock();
  if (!block || !block.isConnected) return;
  if (!/^(P|DIV)$/.test(block.nodeName)) return;

  if (![' ','-'].includes(input) || !getSelection().isCollapsed) return;
  const prefix = getSelection().getRangeAt(0).cloneRange();
  prefix.setStart(block,0);
  if (!/^(?:#{1,4} |[-*>] |---)$/.test(prefix.toString())) return;
  const text = block.textContent;
  let m;

  if ((m = text.match(/^(#{1,4})\s(.*)$/))) {
    const el = document.createElement('h' + m[1].length);
    el.textContent = m[2];
    block.replaceWith(el);
    caretToStart(el);
    return;
  }

  if (!block.closest('blockquote') && (m = text.match(/^>\s(.*)$/))) {
    const bq = document.createElement('blockquote');
    const p = document.createElement('p');
    p.textContent = m[1];
    bq.appendChild(p);
    block.replaceWith(bq);
    caretToStart(p);
    return;
  }

  if ((m = text.match(/^[-*]\s(.*)$/))) {
    const ul = document.createElement('ul');
    const li = document.createElement('li');
    li.textContent = m[1];
    ul.appendChild(li);
    block.replaceWith(ul);
    caretToStart(li);
    return;
  }

  if (text === '---') {
    const hr = document.createElement('hr');
    const p = document.createElement('p');
    p.appendChild(document.createElement('br'));
    block.replaceWith(hr);
    hr.after(p);
    caretToStart(p);
  }
}

const composingEditors = new WeakMap();
let pendingReading = null;
const readingDialog = $('readingDialog');
const finishCandidate = '请先选字，或按 Esc 取消选字后再离开正文';
// Moving focus can make Windows commit the literal preedit string. Keep the
// candidate window and its editor together until the writer confirms or cancels.
for (const type of ['pointerdown', 'mousedown', 'click']) {
  document.addEventListener(type, ev => {
    if (!composingEditors.has(docEl) || docEl.contains(ev.target)) return;
    // A selected passage may outlive the native candidate session on Windows.
    if (type === 'pointerdown' && ev.target.closest('#fmtBar, #selPop') && selectionRange()) {
      settleEditorComposition();
      if (!pendingReading) return;
    }
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (type === 'pointerdown' && !pendingReading) toast(finishCandidate);
  }, true);
}
document.addEventListener('keydown', ev => {
  const composition = composingEditors.get(docEl);
  if (!composition) return;
  composition.confirmKey = ['Enter', 'NumpadEnter', 'Space'].includes(ev.code) || /^Digit\d$/.test(ev.code);
  if (ev.key === 'Tab' || ((ev.ctrlKey || ev.metaKey) && ['k', 'f', 's'].includes(ev.key.toLowerCase()))) {
    ev.preventDefault();
    toast(finishCandidate);
  }
  // Let the IME process native keys without invoking editor shortcuts.
  ev.stopImmediatePropagation();
}, true);
document.addEventListener('keyup', () => {
  const composition = composingEditors.get(docEl);
  if (composition) composition.confirmKey = false;
}, true);
onBodyEvent('compositionstart', () => {
  composingEditors.set(docEl, {
    ...snap(),
    confirmKey: false
  });
  clearTimeout(history.timer);
  if (!$('saveState').classList.contains('err')) setSaveState('dirty');
});
onBodyEvent('compositionupdate', ev => {
  const composition = composingEditors.get(docEl);
  if (composition) composition.reading = ev.data;
});
bookPages.addEventListener('compositionend', ev => {
  finishComposition(ev.target.closest('.chapter-body'), ev.data);
});
function finishComposition(editor, text) {
  const composition = composingEditors.get(editor);
  if (!composition) return;
  composingEditors.delete(editor);
  const data = pageStates.get(editor.closest('article'))?.data;
  if (!data) return;
  // Windows may end composition with the raw reading BEFORE the outside
  // pointerdown. A native candidate click can also return Latin text. Give
  // the writer the choice instead of silently saving or discarding it.
  if (!composition.confirmKey && /^[a-zü][a-zü'’ ]*$/i.test(text || '') && editor.innerHTML !== composition.html) {
    pendingReading = { editor, data, ...composition };
    $('readingText').textContent = text;
    $('saveState').textContent = '拼音待确认';
    readingDialog.showModal();
    return;
  }
  scheduleSave(editor, data);
}

function settleEditorComposition() {
  const editor = docEl;
  const caret = getCaretPath();
  // Blur lets Edge finish the native composition before execCommand edits its DOM.
  // If the native session already ended without an event, reconcile the stale record.
  editor.blur();
  const stale = composingEditors.get(editor);
  if (stale) finishComposition(editor, stale.reading);
  if (!pendingReading) {
    editor.focus({ preventScroll: true });
    setCaretPath(caret);
  }
  return caret;
}
function resolveReading(keep) {
  const reading = pendingReading;
  if (!reading) return;
  pendingReading = null;
  readingDialog.close();
  if (keep) scheduleSave(reading.editor, reading.data);
  else {
    // Keep the exact node paths of the preedit selection, including newly pasted spans.
    reading.editor.innerHTML = reading.html;
    docEl.focus({ preventScroll: true });
    setCaretPath(reading.caret);
    if (!pendingSaves.size || !$('saveState').classList.contains('err')) {
      setSaveState(pendingSaves.size ? 'dirty' : 'saved');
    }
  }
  if (reading.paste && reading.editor === docEl && reading.data === state.current) {
    docEl.focus({ preventScroll: true });
    if (keep) setCaretPath(reading.paste.caret);
    pasteIntoBody(reading.paste.markup, reading.paste.plain);
  }
}
$('readingKeep').onclick = () => resolveReading(true);
$('readingUndo').onclick = () => resolveReading(false);
readingDialog.addEventListener('keydown', ev => ev.stopPropagation());
readingDialog.addEventListener('cancel', ev => { ev.preventDefault(); resolveReading(false); });
onBodyEvent('beforeinput', ev => {
  if (!ev.inputType.startsWith('insert')) return;
  const anchor = getSelection().anchorNode;
  const element = anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement;
  element?.closest('[data-input-line]')?.removeAttribute('data-input-line');
});
let pasting = false;
onBodyEvent('input', ev => {
  if (ev.isComposing || composingEditors.has(docEl) || pendingReading) return;
  if (!pasting && ev.inputType === 'insertText') applyInputRule(ev.data);
  cleanBlockStyle();
  selSec = null;          // 内容变了，旧的选中下标不再可信
  numberHeadings();
  renderOutline();
  updateStats();
  scheduleSave();
  updateParaFocus();
  typewriterScroll();
  clearTimeout(history.timer);
  history.timer = setTimeout(pushHistory, 500);
});

/** 从列表退出时浏览器会给新段落塞 style="text-indent:0"，Markdown 存不住，当场清掉 */
function cleanBlockStyle() {
  const blk = currentBlock();
  if (!blk || blk === docEl || !blk.hasAttribute || !blk.hasAttribute('style')) return;
  blk.style.removeProperty('text-indent');
}

// Use authored markup for in-editor copies. Native clipboard HTML also carries
// computed page colors and fonts, which would freeze the current reading theme.
for (const type of ['copy','cut']) onBodyEvent(type, ev => {
  const range = selectionRange();
  if (!range || isBookRange(range) || !ev.clipboardData) return;
  let fragment = range.cloneContents();
  let parent = range.commonAncestorContainer;
  if (parent.nodeType === Node.TEXT_NODE) parent = parent.parentElement;
  while (parent?.matches('span,b,strong,i,em,u,s,strike,del,mark,a')) {
    const wrapper = parent.cloneNode(false);
    wrapper.append(fragment);
    fragment = wrapper;
    parent = parent.parentElement;
  }
  const holder = document.createElement('div');
  holder.append(fragment);
  ev.preventDefault();
  ev.clipboardData.setData('text/plain', getSelection().toString());
  ev.clipboardData.setData('text/html', holder.innerHTML);
  if (type === 'cut') {
    pushHistory();
    document.execCommand('delete');
    pushHistory();
  }
});

// Build a fresh fragment from the formats Markdown can store. Never mount the
// clipboard DOM or import a remote image. Tables retain their plain-text rows.
function clipboardMarkup(html) {
  if (!html) return '';
  const template = document.createElement('template');
  template.innerHTML = html;
  if (template.content.querySelector('table,pre')) return '';
  function clean(node) {
    if (node.nodeType === Node.TEXT_NODE) return Manuscript.esc(node.data);
    if (node.nodeType !== Node.ELEMENT_NODE || node.matches('script,style,iframe,object,svg,template,head')) return '';
    const tag = node.localName;
    if (tag === 'br' || tag === 'hr') return '<' + tag + '>';
    if (tag === 'img') {
      const id = node.dataset.image;
      if (!id || !/^[a-f0-9]{64}-\d{1,4}x\d{1,4}\.png$/.test(id)) return Manuscript.esc(node.alt || '');
      const path = '/api/image/' + id;
      if (![path, location.origin + path].includes(node.getAttribute('src'))) return Manuscript.esc(node.alt || '');
      return Manuscript.html('![图片](assets/' + id + ')' + Manuscript.imageFormat(node.dataset.scale, node.dataset.frame));
    }
    let inner = Array.from(node.childNodes, clean).join('');
    if (!inner) return tag === 'p' ? '<p><br></p>' : '';
    if (node.querySelector('p,div,h1,h2,h3,h4,ol,ul,li,blockquote')) {
      if (node.matches('blockquote,ul,ol,li')) return '<' + tag + '>' + inner + '</' + tag + '>';
      return inner;
    }
    const style = node.style;
    if (!style) return inner;
    if (/^\d+(?:\.\d+)?pt$/.test(style.fontSize)) style.fontSize = Math.round(parseFloat(style.fontSize) * 4 / 3) + 'px';
    const cleanStyle = sanitizeSpanStyle(style.cssText);
    if (cleanStyle) inner = '<span style="' + Manuscript.esc(cleanStyle) + '">' + inner + '</span>';
    if (node.matches('b,strong') || /^(bold|[6-9]00)$/.test(style.fontWeight)) inner = '<strong>' + inner + '</strong>';
    if (node.matches('em,i') || style.fontStyle === 'italic') inner = '<em>' + inner + '</em>';
    if (tag === 'u' || style.textDecorationLine.includes('underline')) inner = '<u>' + inner + '</u>';
    if (node.matches('s,strike,del') || style.textDecorationLine.includes('line-through')) inner = '<s>' + inner + '</s>';
    if (tag === 'mark') inner = '<mark>' + inner + '</mark>';
    if (tag === 'a') return Manuscript.linkMarkup(node.getAttribute('href'), inner);
    if (node.matches('p,h1,h2,h3,h4,li,blockquote,ol,ul,div')) {
      const block = tag === 'div' || tag === 'h1' ? 'p' : tag;
      const align = node.dataset.align || style.textAlign;
      const attrs = Manuscript.alignAttr(Manuscript.layoutMarker({...node.dataset, align}));
      return '<' + block + attrs + '>' + inner + '</' + block + '>';
    }
    return inner;
  }
  return Array.from(template.content.childNodes, clean).join('');
}

onBodyEvent('click', ev => {
  const link = ev.target.closest?.('a[href]');
  if (!link) return;
  ev.preventDefault();
  const href = Manuscript.linkHref(link.getAttribute('href'));
  if (href && (ev.ctrlKey || ev.metaKey)) window.open(href, '_blank', 'noopener,noreferrer');
});

onBodyEvent('paste', ev => {
  ev.preventDefault();
  if (isBookRange(getSelection().rangeCount && getSelection().getRangeAt(0))) return;
  const data = ev.clipboardData;
  if (!data) return;
  pasteIntoBody(data.getData('text/html'), data.getData('text/plain'));
});

function pasteIntoBody(markup, plain) {
  const html = clipboardMarkup(markup);
  const text = plain.replace(/\r\n?/g, '\n');
  if (!html && !text) return false;
  if (composingEditors.has(docEl)) {
    const caret = settleEditorComposition();
    if (pendingReading) {
      pendingReading.paste = { markup, plain, caret };
      return true;
    }
  }
  pushHistory();
  pasting = true;
  try {
    if (!document.execCommand(html ? 'insertHTML' : 'insertText', false, html || text)) return false;
  } finally {
    pasting = false;
  }
  for (const span of docEl.querySelectorAll('span[style]')) prepareInk(span);
  pushHistory();
  return true;
}

// Edge 删除整段文字会留下 <p><br></p>，首段处的退格也无法越过编辑区边界。
function removeSelectedParagraphs(ev) {
  const sel = getSelection();
  if (!sel.rangeCount || !ev.cancelable) return false;
  const range = sel.getRangeAt(0);
  const paragraphAt = node => {
    const p = (node.nodeType === 1 ? node : node.parentElement)?.closest('p');
    return p?.parentElement === docEl ? p : null;
  };
  const first = paragraphAt(range.startContainer);
  const last = paragraphAt(range.endContainer);
  if (!first || !last) return false;

  if (range.collapsed) {
    if (ev.inputType !== 'deleteContentBackward' || first !== docEl.firstElementChild ||
        first.textContent || first.querySelector('img') || first.querySelectorAll('br').length > 1) return false;
  } else {
    const outside = document.createRange();
    outside.selectNodeContents(first);
    outside.setEnd(range.startContainer, range.startOffset);
    if (outside.toString() || outside.cloneContents().querySelector('img,br')) return false;
    outside.selectNodeContents(last);
    outside.setStart(range.endContainer, range.endOffset);
    if (outside.toString() || outside.cloneContents().querySelector('img,br')) return false;
  }

  const next = last.nextElementSibling;
  const prev = first.previousElementSibling;
  if (!next && !prev) return false;
  for (let block = first; block !== next; block = block.nextElementSibling) {
    if (block.tagName !== 'P') return false;
  }
  ev.preventDefault();
  pushHistory();
  range.setStartBefore(first);
  range.setEndAfter(last);
  range.deleteContents();
  if (next) caretToStart(next.querySelector('li, p') || next);
  else caretToEnd(prev);
  docEl.dispatchEvent(new InputEvent('input', { inputType: ev.inputType, bubbles: true }));
  pushHistory();
  return true;
}

onBodyEvent('beforeinput', ev => {
  if (tryNumberedSection(ev)) return;
  if (!ev.isComposing && /^delete/.test(ev.inputType) && removeSelectedParagraphs(ev)) return;
  if (ev.inputType !== 'insertParagraph' || ev.isComposing || !getSelection().isCollapsed) return;
  const p = currentBlock();
  if (p?.parentElement?.tagName !== 'BLOCKQUOTE' || p.textContent.trim()) return;
  ev.preventDefault();
  applyBlockCmd('quote');
});

onBodyEvent('keydown', ev => {
  // 仅列表项使用 Tab 缩进，普通正文沿用浏览器的焦点顺序。
  if (ev.key === 'Tab' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    if (!currentBlock()?.closest('li')) return;
    ev.preventDefault();
    shiftListIndent(ev.shiftKey);
    return;
  }
  const mod = ev.ctrlKey || ev.metaKey;
  if (!mod) return;
  const k = ev.key.toLowerCase();
  if (k === 'a') {
    ev.preventDefault();
    selectWritingContents();
  }
  if (k === 'b' && ev.shiftKey) { ev.preventDefault(); applyBlockCmd('quote'); return; }
  if (['b', 'i', 'u'].includes(k)) {
    ev.preventDefault();
    applyInlineCmd({b: 'bold', i: 'italic', u: 'underline'}[k]);
  }
  if (k === 's') { ev.preventDefault(); saveNow(); }
});

/* ═══════════════ 排版面板 ═══════════════ */
function applyWritingPalette() {
  const legacyNames = {xuan:'米笺',pearl:'月白',bamboo:'春水',mist:'雾蓝',lotus:'胭脂',lake:'雾蓝',sand:'杏茶',jade:'春水',honey:'麦穗',mono:'素刊',wisteria:'藤信',rose:'胭脂'};
  const legacyDark = {lotus:'漆朱',rose:'漆朱',mist:'夜航',lake:'黛青',bamboo:'远山',jade:'远山',wisteria:'夜航',mono:'铅印',pearl:'铅印'};
  const fallback = prefs.theme === 'night' ? legacyDark[prefs.paperColor] || '松烟' : legacyNames[prefs.paperColor] || '米笺';
  const pair = PaperInk.palettes.find(p=>p.name===prefs.writingPalette) || PaperInk.palettes.find(p=>p.name===fallback);
  const desk = $('desk');
  desk.toggleAttribute('data-plain-paper',pair.paper === '#ffffff');
  desk.dataset.inkTone = pair.dark ? 'dark' : 'light';
  desk.style.setProperty('--sheet',pair.paper);
  desk.style.setProperty('--ink',PaperInk.fontInk(pair,prefs.font));
  desk.style.setProperty('--base-ink',pair.ink);
  desk.style.setProperty('--kinghwa-ink',pair.kinghwa);
  desk.style.setProperty('--huiwen-ink',pair.huiwen);
  PaperInk.updateSwatches($('deskPapers'),prefs.font);
  desk.style.setProperty('--red',pair.accent);
  $('paperBtn').title = '写作页纸墨配色 · '+pair.name;
  for (const b of $('deskPapers').children) b.setAttribute('aria-pressed',String(b.dataset.paper===pair.paper));
}

function applyPrefs() {
  $('showHomeCover').checked = prefs.showHomeCover;
  $('home').classList.toggle('show-work-cover', prefs.showHomeCover);
  const homeChoices = Array.from(document.getElementsByName('homePalette'));
  const palette = homeChoices.find(option => option.value === prefs.homePalette) || homeChoices[0];
  for (const option of homeChoices) option.checked = prefs.theme !== 'night' && option === palette;
  document.body.dataset.homePalette = palette.value;
  document.documentElement.dataset.theme = prefs.theme;
  document.documentElement.dataset.font = prefs.font;
  document.documentElement.style.setProperty('--fz', prefs.fz + 'px');
  document.documentElement.style.setProperty('--lh', prefs.lh);
  prefs.docw = Math.min(1600, Math.max(560, Number(prefs.docw) || DEFAULT_DOC_WIDTH));
  document.documentElement.style.setProperty('--doc-w', preferredDocWidth() + 'px');
  $('columnMode').value = prefs.columnMode;
  prefs.railw = Math.min(420, Math.max(200, Number(prefs.railw) || 230));
  document.documentElement.style.setProperty('--rail-w', prefs.railw + 'px');
  $('deskApp').classList.toggle('no-indent', !prefs.indent);

  $('fzVal').value = prefs.fz;
  $('readingLine').value = prefs.lh;
  $('lineSelect').options[0].textContent = `跟随阅读设置（当前 ${prefs.lh} 倍）`;

  if (!$('goalRange').value || Number($('goalRange').value) !== prefs.goal) {
    $('goalRange').value = prefs.goal;
  }
  $('goalVal').textContent = prefs.goal;

  applyWritingPalette();
  segSet('indentSeg', prefs.indent ? 'on' : 'off');
  segSet('immerseSeg', prefs.immerse || 'off');
  if ($('fontSelect')) $('fontSelect').value = FONT_STACKS[prefs.font] ? prefs.font : 'song';
  setCompactFormat(!!prefs.fmtPinned || $('deskApp').classList.contains('fmt-open'));

  const themeAction = prefs.theme === 'night' ? '切换到日间' : '切换到夜读';
  $('homeThemeBtn').setAttribute('aria-label', themeAction);
  $('homeThemeBtn').title = themeAction;
  updateParaFocus();
  positionDocGrips();
}

/* ───────────── 正文栏宽：两根虚线拖着调 ───────────── */
const DOCW_MIN = 560;
const DOCW_MAX = 1600;

function preferredDocWidth() {
  // 正文的汉字按一字宽计算，另有 .015em 字距。
  return prefs.columnMode === 'comfort' ? Math.round(40 * prefs.fz * 1.015) : prefs.docw;
}

function maxDocW() {
  const paper = $('paper');
  // 纸张左右各 40px 内边距，再让出一条滚动条；页面还没显示时别把偏好压小
  const cw = paper ? paper.clientWidth : 0;
  if (!cw) return DOCW_MAX;
  return Math.max(DOCW_MIN, Math.min(DOCW_MAX, Math.floor(cw - 80)));
}

function applyDocW(w) {
  const next = Math.max(DOCW_MIN, Math.min(maxDocW(), Math.round(Number(w) || prefs.docw)));
  prefs.columnMode = 'manual';
  $('columnMode').value = 'manual';
  prefs.docw = next;
  document.documentElement.style.setProperty('--doc-w', next + 'px');
  const tip = $('docWidTip');
  if (tip) tip.textContent = `${next} px · 约 ${Math.round(next / (Number(prefs.fz) || 18))} 字`;
  positionDocGrips();
  return next;
}

/** 正文栏现在在屏幕上的左右缘；量不到（源码模式/还没渲染）就按栏宽推算 */
function docColumn() {
  const doc = $('doc');
  const paper = $('paper');
  if (!doc || !paper) return null;
  const r = doc.getBoundingClientRect();
  if (r.width > 40) return { left: r.left, right: r.right, center: r.left + r.width / 2 };

  const pr = paper.getBoundingClientRect();
  const inner = pr.width - 80;
  const w = Math.min(preferredDocWidth(), inner);
  const left = pr.left + 40 + (inner - w) / 2;
  return { left, right: left + w, center: left + w / 2 };
}

/** 虚线手柄离正文栏多远：要让开字，别贴着字挤 */
const GRIP_GAP = 26;

function positionDocGrips() {
  const stage = document.querySelector('.stage');
  const box = docColumn();
  if (!stage || !box) return;

  const sr = stage.getBoundingClientRect();
  const gripW = 18;
  const topbar = document.querySelector('.topbar');
  const top = topbar.offsetHeight ? topbar.getBoundingClientRect().bottom - sr.top + 8 : 48;

  for (const [id, edge, dir] of [['docGripL', box.left, -1], ['docGripR', box.right, 1]]) {
    const el = $(id);
    if (!el) continue;
    el.style.left = (edge + dir * GRIP_GAP - sr.left - gripW / 2) + 'px';
    el.style.top = top + 'px';
  }

  const tip = $('docWidTip');
  if (tip) {
    tip.style.left = (box.center - sr.left) + 'px';
    tip.style.top = (top + 2) + 'px';
  }
}

function bindDocGrips() {
  const stage = document.querySelector('.stage');
  if (!stage) return;

  // side：+1 左柄（手柄在正文左缘外侧）、-1 右柄
  const startDrag = (grip, side) => {
    // 手柄覆盖在纸面两侧，滚轮在这里也应翻动稿纸。
    grip.addEventListener('wheel', ev => {
      if (ev.ctrlKey || !ev.deltaY) return;
      const paper = $('paper');
      let distance = ev.deltaY;
      if (ev.deltaMode === WheelEvent.DOM_DELTA_LINE) distance *= parseFloat(getComputedStyle(docEl).lineHeight);
      if (ev.deltaMode === WheelEvent.DOM_DELTA_PAGE) distance *= paper.clientHeight;
      ev.preventDefault();
      paper.scrollBy(0, distance);
    }, { passive: false });
    grip.addEventListener('keydown', ev => {
      if (!['ArrowLeft', 'ArrowRight'].includes(ev.key)) return;
      ev.preventDefault();
      const box = docColumn();
      const step = ev.shiftKey ? 80 : 20;
      applyDocW(box.right - box.left + (ev.key === 'ArrowLeft' ? side : -side) * step);
      savePrefs();
    });
    grip.addEventListener('pointerdown', ev => {
      if (ev.button !== 0) return;
      const box = docColumn();
      if (!box) return;
      ev.preventDefault();

      try { grip.setPointerCapture(ev.pointerId); } catch { /* 合成事件没有活跃指针，照样能手拖 */ }
      grip.classList.add('dragging');
      document.body.classList.add('col-resizing');
      const tip = $('docWidTip');
      if (tip) { tip.hidden = false; tip.textContent = Math.round(box.right - box.left) + ' px'; }

      const center = box.center;
      // 手柄在正文栏外 26px，换算回栏缘再算宽度，按下时才不会跳
      const move = e => {
        const edge = e.clientX + side * GRIP_GAP;
        applyDocW(Math.abs(center - edge) * 2);
      };
      const end = () => {
        grip.classList.remove('dragging');
        document.body.classList.remove('col-resizing');
        if (tip) tip.hidden = true;
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', end);
        grip.removeEventListener('pointercancel', end);
        savePrefs();
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', end);
      grip.addEventListener('pointercancel', end);
    });
  };

  startDrag($('docGripL'), 1);
  startDrag($('docGripR'), -1);
}

/* ───────────── 左栏宽度 ───────────── */
function bindRailGrip() {
  const grip = $('railGrip');
  const rail = $('rail');
  if (!grip || !rail) return;

  grip.addEventListener('pointerdown', ev => {
    if (ev.button !== 0) return;
    ev.preventDefault();

    const startX = ev.clientX;
    const startW = rail.getBoundingClientRect().width;
    try { grip.setPointerCapture(ev.pointerId); } catch { /* 合成事件没有活跃指针 */ }
    grip.classList.add('dragging');
    document.body.classList.add('col-resizing');

    const move = e => {
      // 右边至少给正文留 620px
      const max = Math.max(240, Math.min(420, window.innerWidth - 620));
      const w = Math.max(200, Math.min(max, Math.round(startW + e.clientX - startX)));
      prefs.railw = w;
      document.documentElement.style.setProperty('--rail-w', w + 'px');
      positionDocGrips();
    };
    const end = () => {
      grip.classList.remove('dragging');
      document.body.classList.remove('col-resizing');
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', end);
      grip.removeEventListener('pointercancel', end);
      savePrefs();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  });
}

function setCompactFormat(open) {
  if (!open && $('formatExtra').matches(':popover-open')) $('formatExtra').hidePopover();
  $('deskApp').classList.toggle('fmt-open', open);
  $('fmtToggle').setAttribute('aria-expanded', String(open));
  $('pinFormat').setAttribute('aria-pressed', String(!!prefs.fmtPinned));
}

function savePrefs() {
  localStorage.setItem('writing-desk-public:prefs', JSON.stringify(prefs));
}

function segSet(id, v) {
  $(id).querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
}

function segWire(id, fn) {
  $(id).addEventListener('click', ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    segSet(id, b.dataset.v);
    fn(b.dataset.v);
    savePrefs();
  });
}

/* ═══════════════ 弹层与导航 ═══════════════ */
const workDialog = $('workDialog');
const searchDialog = $('searchDialog');

function openWorkDialog() {
  $('workName').value = '';
  workDialog.showModal();
  setTimeout(() => $('workName').focus(), 30);
}

const workCancel = document.querySelector('#workForm .btn:not(.primary)');
if (workCancel) {
  workCancel.type = 'button';
  workCancel.addEventListener('click', () => workDialog.close());
}

$('workForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  const name = $('workName').value.trim();
  if (!name) { toast('先给创作起个名字'); return; }
  try {
    const res = await api('POST', '/api/work', { name });
    const isNew = res.created && !state.tree.works.some(work => work.name === res.work);
    workDialog.close();
    await refreshTree();
    if (isNew) {
      try { assignNewWorkCover(res.work, state.tree.works); }
      catch { toast('作品已建立，当前浏览器未能保存书衣'); }
    }
    location.hash = '#/doc/' + encodeURIComponent(res.p);
  } catch (err) {
    toast('建不上：' + err.message);
  }
});

let searchTimer;
let searchRevision = 0;
let searchContext;
const searchCache = new Map();
let pendingSearchHit = null;
const searchBlocks = 'p,h1,h2,h3,h4,li';

function singleDocHits(p, md, q) {
  // 用和写作页相同的分段与行内格式解析，使跨字体、跨高亮的词也能匹配。
  const root = document.createElement('div');
  root.innerHTML = mdToHtml(md);
  const needle = q.toLowerCase();
  const title = findInTree(p)?.title || p;
  const hits = [];
  for (const block of root.querySelectorAll(searchBlocks)) {
    const copy = block.cloneNode(true);
    copy.querySelectorAll('ul,ol').forEach(list => list.remove());
    const line = copy.textContent;
    const offset = line.toLowerCase().indexOf(needle);
    if (offset < 0) continue;
    hits.push({p, title, snippet: line.slice(Math.max(0, offset - 28), offset + q.length + 48), block: hits.length});
  }
  return hits;
}

function jumpToSearchHit(hit) {
  const nodes = [$('docTitle'), ...docEl.querySelectorAll(searchBlocks)];
  const matches = nodes.filter(el => {
    const copy = el.cloneNode(true);
    copy.querySelectorAll('ul,ol').forEach(list => list.remove());
    return copy.textContent.toLowerCase().includes(hit.q.toLowerCase());
  });
  matches[hit.block]?.scrollIntoView({block: 'center', behavior: 'smooth'});
}

async function runSearch(revision) {
  const q = $('searchInput').value.trim();
  const scope = $('searchScope').value;
  if (!q || !searchDialog.open || revision !== searchRevision) return;
  const box = $('searchResults');
  try {
    let hits;
    if (scope) {
      const work = state.tree.works.find(w => scope === 'work:' + w.name);
      const docs = scope === 'diary' ? state.tree.diary : work ? [...work.docs, ...(work.materials || [])] : [];
      hits = [];
      for (let i = 0; i < docs.length; i += 4) {
        if (revision !== searchRevision) return;
        const matches = await Promise.all(docs.slice(i, i + 4).map(async d => {
          const pending = pendingSaves.get(d.p);
          let md;
          if (state.current?.p === d.p) md = currentMd();
          else if (pending) md = currentMd(pending.editor, pending.data);
          else {
            const cached = searchCache.get(d.p);
            if (cached?.updated === d.updated) md = cached.md;
            else {
              md = (await api('GET', '/api/doc?p=' + encodeURIComponent(d.p))).md;
              if (revision !== searchRevision) return [];
              searchCache.set(d.p, { updated: d.updated, md });
            }
          }
          return singleDocHits(d.p, md, q);
        }));
        for (const group of matches) hits.push(...group);
      }
    } else {
      // 全库查询从硬盘读取，先让刚输入的字也能被找到。
      await flush();
      if (state.dirty) throw new Error('当前稿件尚未保存');
      ({ hits } = await api('GET', '/api/search?q=' + encodeURIComponent(q)));
    }
    if (revision !== searchRevision) return;
    box.innerHTML = hits.length ? hits.map(h => `
      <button class="search-hit" data-p="${escAttr(h.p)}" data-block="${h.block ?? 0}">
        <b>${markText(h.title, q)}</b>
        <span>${markText(h.snippet, q)}</span>
      </button>`).join('') : '<div class="empty-note">没有找到。</div>';
  } catch (err) {
    if (revision === searchRevision) box.textContent = '搜索出错了：' + err.message;
  }
}

function markText(s, q) {
  const i = s.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return escHtml(s);
  return escHtml(s.slice(0, i)) + '<mark>' + escHtml(s.slice(i, i + q.length)) + '</mark>' + escHtml(s.slice(i + q.length));
}

function queueSearch() {
  const revision = ++searchRevision;
  clearTimeout(searchTimer);
  $('searchResults').replaceChildren();
  if ($('searchInput').value.trim()) searchTimer = setTimeout(() => runSearch(revision), 140);
}

function openSearch() {
  if (searchDialog.open) { $('searchInput').focus(); return; }
  const scope = $('searchScope');
  const previous = scope.value;
  scope.replaceChildren(new Option('所有文章', ''));
  for (const w of state.tree.works) scope.add(new Option('《' + w.name + '》', 'work:' + w.name));
  if (state.tree.diary.length) scope.add(new Option('日记', 'diary'));
  const book = currentWork();
  const context = $('desk').classList.contains('on') && state.current ? (book ? 'work:' + book : 'diary') : '';
  scope.value = context === searchContext ? previous : context;
  if (scope.selectedIndex < 0) scope.value = '';
  searchContext = context;
  searchDialog.showModal();
  $('searchInput').focus();
  queueSearch();
}

$('searchInput').addEventListener('input', queueSearch);
$('searchScope').addEventListener('change', queueSearch);
searchDialog.addEventListener('close', () => {
  if (searchDialog.open) return; // 快速重开时，旧的 close 事件可能刚送达。
  clearTimeout(searchTimer);
  searchRevision++;
  searchCache.clear();
});

$('searchResults').addEventListener('click', ev => {
  const b = ev.target.closest('.search-hit');
  if (!b) return;
  const hit = {p: b.dataset.p, q: $('searchInput').value.trim(), block: Number(b.dataset.block)};
  searchDialog.close();
  closeRail();
  if (state.current?.p === hit.p && $('desk').classList.contains('on')) {
    if (state.srcMode) $('srcBtn').click();
    jumpToSearchHit(hit);
  } else {
    pendingSearchHit = hit;
    location.hash = '#/doc/' + encodeURIComponent(hit.p);
  }
});

$('searchClose').addEventListener('click', () => searchDialog.close());

/* ───────────── 历史版本 ───────────── */
const histDialog = $('histDialog');
let histSel = null;
let histTime = 0;
let historyRequest = 0;

function fmtClock(ms) {
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function openHistory() {
  if (!state.current) return;
  const request = ++historyRequest;
  histSel = null;
  histTime = 0;
  $('histList').innerHTML = '';
  $('histPreview').innerHTML = '';
  $('histRestore').disabled = true;
  histDialog.showModal();

  try {
    const { versions } = await api('GET', '/api/versions?p=' + encodeURIComponent(state.current.p));
    if (!histDialog.open || request !== historyRequest) return;
    if (!versions.length) {
      $('histList').innerHTML = '<div class="empty-note">还没有历史版本。<br>改一次、等它自动保存，就会出现。</div>';
      return;
    }
    $('histList').innerHTML = versions.map(v => `
      <button class="hist-item" data-v="${escAttr(v.v)}" data-time="${v.time}">
        <b>${fmtClock(v.time)}</b>
        <span>${v.words} 字</span>
      </button>`).join('');
  } catch (err) {
    if (!histDialog.open || request !== historyRequest) return;
    $('histList').innerHTML = `<div class="empty-note">读不到历史：${escHtml(err.message)}</div>`;
  }
}

$('histList').addEventListener('click', async ev => {
  const b = ev.target.closest('.hist-item');
  if (!b) return;

  $('histList').querySelectorAll('.hist-item').forEach(x => x.classList.toggle('on', x === b));
  const request = ++historyRequest;
  const version = b.dataset.v;
  histSel = null;
  $('histRestore').disabled = true;
  $('histPreview').textContent = '正在读取…';

  try {
    const { md } = await api('GET',
      '/api/version?p=' + encodeURIComponent(state.current.p) + '&v=' + encodeURIComponent(version));
    if (!histDialog.open || request !== historyRequest) return;
    histSel = version;
    histTime = Number(b.dataset.time) || 0;
    $('histPreview').innerHTML = mdToHtml(md);
    $('histRestore').disabled = false;
  } catch (err) {
    if (!histDialog.open || request !== historyRequest) return;
    $('histPreview').textContent = '读不到这一版：' + err.message;
  }
});

$('histClose').addEventListener('click', () => histDialog.close());

$('histRestore').addEventListener('click', async () => {
  if (!histSel || !state.current) return;
  const request = historyRequest, current = state.current, version = histSel;
  $('histRestore').disabled = true;
  beginManuscriptChange('正在恢复并核对历史版本…');
  try {
    await flush();
    if (!histDialog.open || request !== historyRequest || current !== state.current) return;
    if (state.dirty) throw new Error('当前文字尚未保存，请先保留草稿');
    const checkpoint = editorCheckpoint();
    const r = await api('POST', '/api/restore', { p: current.p, v: version, revision: current.revision });
    if (!sameEditor(checkpoint)) return;
    state.current.revision = r.revision;
    state.dirty = false;
    state.current.md = r.md;
    updateTreeWords(state.current.p, r.md, r.words, Date.now());
    paintDoc(r.md);
    resetHistory();
    bookEdits.length = bookEditIndex = 0;
    setSaveState('saved');
    histDialog.close();
    toast('已恢复到 ' + fmtClock(histTime) + ' 的版本');
  } catch (err) {
    toast('恢复失败：' + err.message);
    $('histRestore').disabled = false;
  } finally {
    manuscriptBusy.close();
  }
});

/* ───────────── 查找替换 ───────────── */
const findDialog = $('findDialog');
let replacing = false;
const manuscriptBusy = $('manuscriptBusy');
manuscriptBusy.addEventListener('cancel', event => event.preventDefault());
manuscriptBusy.addEventListener('keydown', event => event.stopPropagation());

function beginManuscriptChange(message) {
  if (manuscriptBusy.open) throw new Error('另一项稿件操作尚未完成');
  $('manuscriptBusyText').textContent = message;
  manuscriptBusy.showModal();
}

function editorCheckpoint() {
  const current = state.current;
  return current && { current, path: current.p, revision: current.revision, generation: current.editGeneration };
}

function sameEditor(checkpoint) {
  return checkpoint && checkpoint.current === state.current && checkpoint.path === state.current.p &&
    checkpoint.revision === state.current.revision && checkpoint.generation === state.current.editGeneration &&
    !pendingSaves.has(checkpoint.path) && !composingEditors.has(docEl) &&
    location.hash === '#/doc/' + encodeURIComponent(checkpoint.path);
}

async function reloadUnedited(checkpoint) {
  if (!sameEditor(checkpoint)) return false;
  const data = await api('GET', '/api/doc?p=' + encodeURIComponent(checkpoint.path));
  if (!sameEditor(checkpoint)) return false;
  if (data.p !== checkpoint.path || typeof data.md !== 'string' || !data.revision) {
    throw new Error('没有收到当前文稿的正文和版本');
  }
  Object.assign(checkpoint.current, { revision: data.revision, mtime: data.mtime });
  paintDoc(data.md);
  resetHistory();
  setSaveState('saved');
  return true;
}

function updateFindChapters() {
  const scope = findDialog.querySelector('[name="findScope"]:checked').value;
  const count = $('findChapters').querySelectorAll(':checked').length;
  $('findChapters').hidden = scope !== 'selected';
  $('findRun').disabled = scope === 'selected' && !count;
  $('findRun').textContent = {
    doc: '替换' + $('findDocLabel').textContent,
    selected: `替换所选 ${count} 章`,
    work: '替换整部作品',
    all: '替换整个书房'
  }[scope];
}
findDialog.addEventListener('change', updateFindChapters);

function openFind() {
  $('findResult').textContent = '';
  const work = activeManuscript();
  $('findDocLabel').textContent = work ? '当前章' : '当前篇';
  $('findDocLabel').parentElement.hidden = !state.current;
  const bookOption = findDialog.querySelector('[value="work"]');
  bookOption.parentElement.hidden = !work;
  findDialog.querySelector('[value="selected"]').parentElement.hidden = !work;
  $('findChapters').innerHTML = (work?.docs || []).map((doc, index) =>
    '<label><input type="checkbox" value="' + escAttr(doc.p) + '" data-revision="' + escAttr(doc.revision) + '"' +
    (doc.p === state.current?.p ? ' checked' : '') + '> ' + (index + 1) + ' · ' + escHtml(doc.title) + '</label>').join('');
  findDialog.querySelector('input[value="' + (work ? 'work' : state.current ? 'doc' : 'all') + '"]').checked = true;
  const sel = window.getSelection();
  const picked = sel && !sel.isCollapsed && sel.anchorNode && docEl.contains(sel.anchorNode)
    ? sel.toString().slice(0, 40)
    : '';
  $('findInput').value = picked;
  $('replaceInput').value = '';
  updateFindChapters();
  findDialog.showModal();
  $('findInput').focus();
}

$('findClose').addEventListener('click', () => findDialog.close());
$('findOpen').addEventListener('click', () => { searchDialog.close(); openFind(); });

$('findRun').addEventListener('click', async () => {
  const find = $('findInput').value;
  const replace = $('replaceInput').value;
  if (!find) { toast('先写要查找的内容'); return; }

  const scope = document.querySelector('input[name="findScope"]:checked').value;
  const p = scope === 'doc' ? (state.current ? state.current.p : null) : null;
  if (scope === 'doc' && !p) { toast('当前没有打开的文稿'); return; }

  if (!confirm(`${$('findRun').textContent}：把「${find}」替换成「${replace || '（空）'}」？\n每篇改之前都会先留一份历史版本。`)) return;

  $('findRun').disabled = true;
  beginManuscriptChange('正在替换并核对正文，请稍候…');
  replacing = true;
  $('saveState').textContent = '正在替换并核对正文…';
  let committed = false;
  let verified = false;
  try {
    await flush();
    if (state.dirty) throw new Error('请等正文保存后再替换');
    const checkpoint = editorCheckpoint();
    const bookScope = scope === 'work' || scope === 'selected';
    const work = bookScope ? activeManuscript()?.name : null;
    if (bookScope && !work) throw new Error('当前作品未打开');
    const query = { find, replace, p, work };
    const chosen = [...$('findChapters').querySelectorAll(':checked')];
    if (scope === 'selected') {
      if (!chosen.length) throw new Error('请先选择章节');
      query.chapters = chosen.map(input => input.value);
    }
    const key = 'writing-desk-public:replace:' + draftPrefix + JSON.stringify(query);
    const id = localStorage.getItem(key) || uniqueId();
    localStorage.setItem(key, id);
    const revisions = Object.fromEntries(chosen.map(input => [input.value,
      input.value === checkpoint?.path ? checkpoint.revision : input.dataset.revision]));
    if (p) revisions[p] = checkpoint?.revision;
    const r = await api('POST', scope === 'selected' ? '/api/replace-selected' : '/api/replace', { ...query, revisions, id });
    if (!Number.isInteger(r.total) || !Array.isArray(r.details)) throw new Error('没有收到完整的替换结果');
    committed = true;
    localStorage.removeItem(key);
    if (!r.total) { verified = true; toast('没有找到'); return; }
    await refreshTree();
    const changedHere = r.details.some(item => item.p === checkpoint?.path);
    verified = !changedHere || await reloadUnedited(checkpoint);
    bookEdits.length = bookEditIndex = 0;
    findDialog.close();
    toast(`替换 ${r.total} 处，涉及 ${r.filesChanged} 篇`);
  } catch (err) {
    $('findResult').textContent = committed ? '替换已经落盘，但页面未更新，请关闭并刷新；不要重复替换。'
      : '替换未完成：' + err.message + '。用相同条件重试可继续本次操作。';
    toast('替换失败：' + err.message);
  } finally {
    replacing = false;
    manuscriptBusy.close();
    if (verified) setSaveState('saved');
    else if (!pendingSaves.size) {
      setSaveState('err');
      $('saveState').textContent = committed ? '替换已落盘 · 请刷新核对' : '替换未确认';
    }
    updateFindChapters();
  }
});

/* ───────────── 回收站 ───────────── */
const trashDialog = $('trashDialog');

function fmtSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

async function openTrash() {
  $('trashList').innerHTML = '<div class="empty-note">读取中…</div>';
  trashDialog.showModal();
  await loadTrash();
}

async function doBackup() {
  try {
    const r = await api('POST', '/api/backup');
    if (r.empty) { toast('书房还是空的，没什么可备'); return; }
    toast('已备份 ' + String(r.file).split(/[\\/]/).pop());
    loadStatus();
  } catch (err) {
    toast('备份失败：' + err.message);
  }
}

async function loadTrash() {
  try {
    const status = await api('GET', '/api/status');
    if (!status.features?.includes('safe-trash-restore')) {
      $('trashList').textContent = '请先升级到服务端 v32 再使用回收站；旧服务可能误删同批稿件。';
      return;
    }
    const { items } = await api('GET', '/api/trash');
    if (!items.length) {
      $('trashList').innerHTML = '<div class="empty-note">回收站是空的。</div>';
      return;
    }
    $('trashList').innerHTML = items.map(it => `
      <div class="trash-item">
        <div class="trash-main">
          <b>${escHtml(it.name)}</b>
          <span>${escHtml(it.rel)}</span>
        </div>
        <span class="trash-meta">${it.count > 1 ? it.count + ' 个文件 · ' : ''}${fmtSize(it.size || 0)}</span>
        ${it.manual ? '<span>旧备份缺少原位置，请手动找回</span>' : `<button class="btn" data-restore="${escAttr(it.id)}">恢 复</button>`}
        <button class="row-x" data-purge="${escAttr(it.id)}" title="彻底删除">×</button>
      </div>`).join('');
  } catch (err) {
    $('trashList').innerHTML = `<div class="empty-note">读不到：${escHtml(err.message)}</div>`;
  }
}

$('trashClose').addEventListener('click', () => trashDialog.close());

$('trashList').addEventListener('click', async ev => {
  const rest = ev.target.closest('[data-restore]');
  if (rest) {
    rest.disabled = true;
    try {
      await api('POST', '/api/trash/restore', { id: rest.dataset.restore });
      toast('已恢复');
      await loadTrash();
      await refreshTree();
    } catch (err) {
      toast('恢复失败：' + err.message);
      rest.disabled = false;
    }
    return;
  }

  const purge = ev.target.closest('[data-purge]');
  if (purge) {
    if (!confirm('彻底删除？这之后就找不回来了。')) return;
    try {
      await api('POST', '/api/trash/delete', { id: purge.dataset.purge });
      toast('已彻底删除');
      await loadTrash();
    } catch (err) {
      toast('删不掉：' + err.message);
    }
  }
});

/* ───────────── 新建与删除 ───────────── */
let creating = false;

/** 新建一条日记。同一天可以有很多条。 */
async function newDiary(date = isoToday()) {
  if (creating) return;
  creating = true;
  try {
    const res = await api('POST', '/api/diary', { date, force: true });
    await refreshTree();
    location.hash = '#/doc/' + encodeURIComponent(res.p);
    toast(date === isoToday()
      ? `记下一条${res.seq > 1 ? ' · 今天第 ' + res.seq + ' 条' : ''}`
      : `新建了 ${date} 的日记`);
  } catch (err) {
    toast('建不上：' + err.message);
  } finally {
    creating = false;
  }
}

/** 打开某一天（打开当天最后一条）；这一天还没有就新建 */
async function openDate(date) {
  const list = state.tree.diary.filter(x => x.date === date);
  if (list.length) {
    const latest = list[list.length - 1];
    if (state.current && state.current.p === latest.p && $('desk').classList.contains('on')) {
      toast('就是这一篇');
      return;
    }
    location.hash = '#/doc/' + encodeURIComponent(latest.p);
    return;
  }
  return newDiary(date);
}

function openToday() {
  return openDate(isoToday());
}

/** 在某一章里加一节；那一章没打开就先打开 */
function addSection(p, childOf = null) {
  if (!isOpenDoc(p) || !$('desk').classList.contains('on')) {
    pendingAdd = { p, childOf };
    expanded.add(p);
    location.hash = '#/doc/' + encodeURIComponent(p);
    return;
  }
  insertPlannedSection(childOf);
}

async function newChapter(work) {
  if (creating) return;
  creating = true;
  try {
    const res = await api('POST', '/api/chapter', { work, force: true });
    await refreshTree();
    location.hash = '#/doc/' + encodeURIComponent(res.p);
    toast('新建了一章');
  } catch (err) {
    toast('建不上：' + err.message);
  } finally {
    creating = false;
  }
}

/** 删掉这篇之后，退到哪一篇去 */
function siblingAfter(p) {
  for (const w of state.tree.works) {
    const i = w.docs.findIndex(d => d.p === p);
    if (i >= 0) return (w.docs[i + 1] || w.docs[i - 1] || {}).p || null;
  }
  const d = state.tree.diary;
  const j = d.findIndex(x => x.p === p);
  if (j >= 0) return (d[j + 1] || d[j - 1] || {}).p || null;
  return null;
}

/** 删除只是挪进 .trash，随时能捞回来 */
async function deleteDoc(p) {
  const hit = findInTree(p);
  const label = hit ? hit.title : p;
  if (!confirm(`删除《${label}》？\n它会移到 .trash 文件夹，不会真的丢。`)) return;

  const wasOpen = !!(state.current && state.current.p === p);
  const next = wasOpen ? siblingAfter(p) : null;

  try {
    await flush();
    if (state.dirty) throw new Error('正文尚未保存');
    await api('DELETE', '/api/doc', { p, revision: state.current?.p === p ? state.current.revision : hit?.revision });

    if (wasOpen) {
      state.current = null;
      if (next) {
        location.hash = '#/doc/' + encodeURIComponent(next);
      } else {
        location.hash = '';
      }
    }

    await refreshTree();
    toast('已移入 .trash');
  } catch (err) {
    toast('删不掉：' + err.message);
  }
}

async function deleteWork(name) {
  if (!confirm(`删除《${name}》整个创作（含所有章节）？\n它会移到 .trash 文件夹，不会真的丢。`)) return;

  const wasOpen = !!(state.current && state.current.p.startsWith('works/' + name + '/'));

  try {
    await flush();
    if (state.dirty) throw new Error('正文尚未保存');
    await api('DELETE', '/api/work', { name });

    if (wasOpen) {
      state.current = null;
      location.hash = '';
    }

    await refreshTree();

    if (wasOpen) {
      const other = state.tree.works.find(w => w.docs.length);
      if (other) location.hash = '#/doc/' + encodeURIComponent(other.docs[0].p);
    }

    toast('已移入 .trash');
  } catch (err) {
    toast('删不掉：' + err.message);
  }
}

/* ───────────── 沉浸：段落聚焦 / 打字机 ───────────── */
function updateParaFocus() {
  const on = prefs.immerse === 'para';
  docEl.querySelectorAll('.is-focus').forEach(el => el.classList.remove('is-focus'));

  const b = on ? currentBlock() : null;
  const hasBlock = !!(b && b !== docEl);

  // 光标不在正文里就别开，否则整篇都会被压暗
  $('deskApp').classList.toggle('app-para', on && hasBlock);
  if (hasBlock) b.classList.add('is-focus');
}

function typewriterScroll() {
  if (prefs.immerse !== 'type') return;
  const sel = window.getSelection();
  if (!sel?.rangeCount || !sel.isCollapsed || !docEl.contains(sel.focusNode)) return;
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  if (!rect || !rect.height) return;
  const paper = $('paper');
  const pr = paper.getBoundingClientRect();
  const target = pr.top + pr.height * 0.42;
  const delta = rect.top - target;
  if (Math.abs(delta) > 10) paper.scrollTop += delta;
}

onBodyEvent('keyup', ev => {
  if (!ev.isComposing && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) {
    typewriterScroll();
  }
});

/* ───────────── 工具菜单 ───────────── */
const toolMenu = $('toolMenu');

function toggleToolMenu(open) {
  const want = open === undefined ? !toolMenu.classList.contains('open') : open;
  toolMenu.classList.toggle('open', want);
}

/* ───────────── 导出 ───────────── */
const exportDialog = $('exportDialog');

function currentWork() {
  if (!state.current) return null;
  const m = state.current.p.match(/^works\/([^/]+)\//);
  return m ? m[1] : null;
}

function activeManuscript() {
  return $('desk').classList.contains('on') && state.tree.works.find(w => w.docs.some(d => d.p === state.current?.p));
}

function wireSeg(id) {
  const seg = $(id);
  if (!seg) return;
  seg.addEventListener('click', ev => {
    const b = ev.target.closest('button');
    if (!b || b.disabled) return;
    [...seg.children].forEach(x => x.classList.toggle('on', x === b));
  });
}

function updateExportMaterials() {
  const fmt = $('expFormat').querySelector('.on').dataset.v;
  $('exportRun').textContent = '下载 .' + fmt;
  $('exportLayoutRow').hidden = !['pdf','docx'].includes(fmt);
  $('layoutHint').textContent = $('exportLayout').value === 'standard' ? '标题与正文统一为 14 磅，保留段落设置、引用和列表。' : '保留标题层级、局部字号和手动设置的段落间距。';
  const scope = $('expScope').querySelector('.on').dataset.v;
  $('expMaterialsRow').hidden = scope !== 'work';
  $('expChapters').hidden = scope !== 'selected';
  $('previewExport').disabled = $('exportRun').disabled = scope === 'selected' && !$('expChapters').querySelector(':checked');
}

function openExport() {
  if (!state.current) { toast('先打开一篇文稿'); return; }
  const work = state.tree.works.find(w => w.name === currentWork());
  for (const b of $('expScope').children) {
    b.disabled = b.dataset.v !== 'doc' && !work;
    b.classList.toggle('on', b.dataset.v === (activeManuscript() ? 'work' : 'doc'));
  }
  $('expScope').firstElementChild.textContent = work?.docs.some(d => d.p === state.current.p) ? '当前章' : '当前这一篇';
  $('exportSub').textContent = work ? '《' + work.name + '》' : '当前这一篇';
  $('expChapters').innerHTML = (work?.docs || []).map((d, i) =>
    '<label><input type="checkbox" value="' + escAttr(d.file) + '"' + (d.p === state.current.p ? ' checked' : '') +
    '> ' + (i + 1) + ' · ' + escHtml(d.title) + '</label>').join('');
  $('expMaterials').checked = false;
  $('cardExport').textContent = work ? '当前章排成图片…' : '这一篇排成图片…';
  updateExportMaterials();
  exportDialog.showModal();
}

$('expChapters').addEventListener('change', updateExportMaterials);
$('exportClose').addEventListener('click', () => exportDialog.close());
async function runExport(preview = false) {
  const scope = $('expScope').querySelector('.on').dataset.v;
  const fmt = preview ? 'pdf' : $('expFormat').querySelector('.on').dataset.v;
  const q = new URLSearchParams();
  if (scope === 'work' && currentWork()) {
    q.set('work', currentWork());
    if ($('expMaterials').checked) q.set('materials', '1');
  } else if (scope === 'doc') q.set('p', state.current.p);
  q.set('format', fmt);
  q.set('layout', $('exportLayout').value);
  if (['pdf','docx','html'].includes(fmt)) q.set('font', prefs.font);

  const button = preview ? $('previewExport') : $('exportRun');
  button.disabled = true;
  button.textContent = '准备中…';
  try {
    await flush();
    if (state.dirty) throw new Error('当前稿件还未保存，请保存后重试');
    const selected = scope === 'selected';
    const url = (selected ? '/api/export-selected?' : '/api/export?') + q;
    const a = document.createElement('a');
    let blobUrl;
    if (fmt === 'pdf' || selected) {
      const chapters = [...$('expChapters').querySelectorAll(':checked')].map(cb => cb.value);
      const response = await fetch(url, selected ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ work: currentWork(), chapters })
      } : {});
      if (selected && response.status === 404) throw new Error('选章导出需要服务端 v20，请先保存稿件再重启服务');
      if (!response.ok) throw new Error((await response.json()).error || '导出失败');
      if (fmt === 'pdf' && !response.headers.get('Content-Type')?.startsWith('application/pdf')) {
        throw new Error('当前运行的服务还不支持 PDF，请先保存稿件，再重启写作台');
      }
      const name = response.headers.get('Content-Disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      a.download = name ? decodeURIComponent(name) : '写作台.' + fmt;
      blobUrl = URL.createObjectURL(await response.blob());
      if (preview) {
        $('previewPage').src = blobUrl+'#page=1&view=FitH';
        $('previewDialog').addEventListener('close', () => {
          $('previewPage').removeAttribute('src');
          URL.revokeObjectURL(blobUrl);
        }, {once:true});
        $('previewDialog').showModal();
        return;
      }
      a.href = blobUrl;
    } else {
      a.href = url;
      a.download = '';
    }
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (blobUrl) setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
    exportDialog.close();
    toast('开始下载');
  } catch (err) { toast(err.message); }
  finally { $('previewExport').textContent = '预览样张'; updateExportMaterials(); }
}
$('exportRun').onclick = () => runExport();
$('previewExport').onclick = () => runExport(true);
$('closePreview').onclick = () => $('previewDialog').close();

/* ───────────── 改名 ───────────── */
const renameDialog = $('renameDialog');
let renameCtx = null;

function openRename(kind, value, current) {
  renameCtx = { kind, value };
  $('renameTitle').textContent = kind === 'work' ? '创作改名' : '改名';
  $('renameSub').textContent = kind === 'work'
    ? '改的是文件夹名，里面的章节跟着走'
    : '改的是标题，文件还在原处';
  $('renameInput').value = current || '';
  renameDialog.showModal();
  setTimeout(() => {
    $('renameInput').focus();
    $('renameInput').select();
  }, 30);
}

$('renameClose').addEventListener('click', () => renameDialog.close());

$('renameRun').addEventListener('click', async () => {
  const v = $('renameInput').value.trim();
  if (!v || !renameCtx) return;

  const ctx = renameCtx;
  beginManuscriptChange('正在改名并核对稿件…');
  try {
    await flush();
    if (state.dirty) throw new Error('请等正文保存后再改名');
    if (ctx.kind === 'work') {
      const renamed = await api('POST', '/api/rename-work', { name: ctx.value, to: v });
      const oldKey = 'writing-desk-public:cover:' + ctx.value;
      if (renamed.name !== ctx.value) {
        localStorage.setItem('writing-desk-public:cover:' + renamed.name, coverFor(ctx.value).id);
        localStorage.removeItem(oldKey);
      }
      renameDialog.close();
      state.current = null;
      location.hash = '';
      await refreshTree();
      toast('改好了');
    } else {
      const checkpoint = editorCheckpoint();
      await api('POST', '/api/rename', { p: ctx.value, title: v, revision: state.current?.p === ctx.value ? state.current.revision : findInTree(ctx.value)?.revision });
      renameDialog.close();
      await refreshTree();
      if (checkpoint?.path === ctx.value) await reloadUnedited(checkpoint);
      toast('改好了');
    }
  } catch (err) {
    toast('改不了：' + err.message);
  } finally {
    manuscriptBusy.close();
  }
});

/* ───────────── 章节拖拽排序 ───────────── */
let dragPath = null;

function bindDrag() {
  $('workList').addEventListener('dragstart', ev => {
    if (openingPath) { ev.preventDefault(); return; }
    const row = ev.target.closest('.row');
    const ch = row && row.querySelector('.chapter');
    if (!ch) return;
    dragPath = ch.dataset.p;
    row.classList.add('dragging');
    ev.dataTransfer.effectAllowed = 'move';
    try { ev.dataTransfer.setData('text/plain', dragPath); } catch { /* 忽略 */ }
  });

  $('workList').addEventListener('dragend', () => {
    document.querySelectorAll('#workList .row').forEach(r => r.classList.remove('dragging', 'drag-over'));
    dragPath = null;
  });

  $('workList').addEventListener('dragover', ev => {
    const row = ev.target.closest('.row');
    if (!row || !dragPath) return;
    ev.preventDefault();
    document.querySelectorAll('#workList .row').forEach(r => r.classList.toggle('drag-over', r === row));
  });

  $('workList').addEventListener('drop', async ev => {
    const row = ev.target.closest('.row');
    if (!row || !dragPath) return;
    ev.preventDefault();
    document.querySelectorAll('#workList .row').forEach(r => r.classList.remove('dragging', 'drag-over'));

    const target = row.querySelector('.chapter');
    if (!target || target.dataset.p === dragPath) return;

    const w = state.tree.works.find(x => x.docs.some(d => d.p === dragPath));
    if (!w || !w.docs.some(d => d.p === target.dataset.p)) { dragPath = null; return; }

    const order = w.docs.map(d => d.p);
    const from = order.indexOf(dragPath);
    const to = order.indexOf(target.dataset.p);
    if (from < 0 || to < 0) return;

    order.splice(to, 0, order.splice(from, 1)[0]);
    dragPath = null;

    try {
      await applyChapterOrder(w.name, order);
      toast('顺序改了');
    } catch (err) {
      toast('排不了：' + err.message);
    }
  });
}

/* ───────────── 左栏右键菜单 ───────────── */
let ctxItems = [];

function closeCtx() { $('ctxMenu').classList.remove('on'); }

function openCtx(x, y, items) {
  const el = $('ctxMenu');
  el.innerHTML = items.map((it, i) => it.info ? `<div class="ctx-info">${escHtml(it.info)}</div>` : it === '-'
    ? '<div class="ctx-sep"></div>'
    : `<button data-i="${i}"${it.danger ? ' class="danger"' : ''}>${escHtml(it.label)}${
        it.hint ? `<span class="hint">${escHtml(it.hint)}</span>` : ''
      }</button>`).join('');

  el.style.left = '0px';
  el.style.top = '0px';
  el.classList.add('on');

  const r = el.getBoundingClientRect();
  el.style.left = Math.max(6, Math.min(x, innerWidth - r.width - 8)) + 'px';
  el.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 8)) + 'px';

  ctxItems = items;
}

async function applyChapterOrder(work, order) {
  beginManuscriptChange('正在排序并重新打开移动后的章节…');
  try {
    await flush();
    if (state.dirty || state.saving) throw new Error('请等正文保存后再排序');
    const revisions = Object.fromEntries(order.map(path => [path, findInTree(path)?.revision]));
    const current = state.current;
    if (current && order.includes(current.p)) revisions[current.p] = current.revision;
    const { paths } = await api('POST', '/api/reorder', { work, order, revisions });
    const next = current && paths[current.p];
    if (next && current === state.current) {
      current.p = next;
      docEl.closest('article').dataset.path = next;
    }
    if (location.hash.startsWith('#/doc/')) {
      const moved = paths[decodeURIComponent(location.hash.slice(6))];
      if (moved) window.history.replaceState(null, '', '#/doc/' + encodeURIComponent(moved));
    }
    bookEdits.length = bookEditIndex = 0;
    const checkpoint = editorCheckpoint();
    await refreshTree();
    if (next && checkpoint?.current === current) await reloadUnedited(checkpoint);
  } finally {
    manuscriptBusy.close();
  }
}

async function moveChapter(w, p, delta) {
  if (!w) return;
  const order = w.docs.map(d => d.p);
  const i = order.indexOf(p);
  const j = i + delta;
  if (i < 0) return;
  if (j < 0 || j >= order.length) {
    toast(delta < 0 ? '已经是第一章了' : '已经是最后一章了');
    return;
  }
  order.splice(j, 0, order.splice(i, 1)[0]);
  try {
    await applyChapterOrder(w.name, order);
    toast(delta < 0 ? '往上挪了一章' : '往下挪了一章');
  } catch (err) {
    toast('挪不了：' + err.message);
  }
}

function ctxForChapter(ch, ev) {
  const p = ch.dataset.p;
  const w = state.tree.works.find(x => x.docs.some(d => d.p === p));
  const idx = w ? w.docs.findIndex(d => d.p === p) : -1;
  const title = ch.querySelector('.chtitle').textContent;

  openCtx(ev.clientX, ev.clientY, [
    { label: '新建小节', run: () => { closeRail(); addSection(p); } },
    { label: '打开这一章', run: () => { location.hash = '#/doc/' + encodeURIComponent(p); } },
    '-',
    { label: '重命名', run: () => openRename('doc', p, title) },
    { label: '上移一章', hint: idx > 0 ? `第 ${idx} 位` : '到头了', run: () => moveChapter(w, p, -1) },
    { label: '下移一章', hint: w && idx < w.docs.length - 1 ? `第 ${idx + 2} 位` : '到底了', run: () => moveChapter(w, p, 1) },
    '-',
    { label: '删除这一章', danger: true, run: () => deleteDoc(p) }
  ]);
}

function ctxForWork(head, ev) {
  const name = head.dataset.work;
  const work = state.tree.works.find(w => w.name === name);
  if (!work) return;
  const updated = latestChapter(work)?.updated;
  const summary = [work.docs.length + ' 章'];
  if (head.classList.contains('directory-work')) summary.push(updated ? '最近动笔 ' + fmtStamp(updated) : '暂无正文');
  openCtx(ev.clientX, ev.clientY, [
    { info: summary.join(' · ') },
    { label: '新建一章', run: () => newChapter(name) },
    { label: '创作改名', run: () => openRename('work', name, name) },
    '-',
    { label: '删除整个创作', danger: true, run: () => deleteWork(name) }
  ]);
}

function ctxForDiary(item, ev) {
  const p = item.dataset.p;
  const hit = findInTree(p);
  openCtx(ev.clientX, ev.clientY, [
    { label: '打开', run: () => { location.hash = '#/doc/' + encodeURIComponent(p); } },
    { label: '改标题', run: () => openRename('doc', p, hit ? hit.title : '') },
    '-',
    { label: '删除这条日记', danger: true, run: () => deleteDoc(p) }
  ]);
}

/* 移动整个小节，包括正文和下级标题，使用编辑器已有的撤销与保存流程。 */
function sectionTransform(p, idx, action) {
  if (state.current?.p !== p) {
    pendingSectionChange = { p, idx, action };
    expanded.add(p);
    location.hash = '#/doc/' + encodeURIComponent(p);
    return;
  }
  if (state.srcMode) $('srcBtn').click();
  const heads = [...docEl.querySelectorAll(':scope > :is(h2,h3,h4)')];
  const head = heads[idx];
  if (!head) { toast('这一节找不到了，刷新一下目录'); return; }
  const level = levelOf(head);
  const after = i => heads.slice(i + 1).find(h => levelOf(h) <= level);
  const end = after(idx);
  let before;
  if (action !== 'delete') {
    const sibling = action === 'up'
      ? heads.slice(0, idx).reverse().find(h => levelOf(h) <= level)
      : end;
    if (levelOf(sibling) !== level) {
      toast(action === 'up' ? '它已经是这一层的第一节了' : '它已经是这一层的最后一节了');
      return;
    }
    before = action === 'up' ? sibling : after(heads.indexOf(sibling));
  }
  // 保留文末供继续输入的空段。
  const tail = docEl.lastElementChild;
  const placeholder = tail?.matches('p') && !tail.textContent ? tail : null;
  const range = document.createRange();
  range.setStartBefore(head);
  if (end || placeholder) range.setEndBefore(end || placeholder);
  else range.setEnd(docEl, docEl.childNodes.length);

  pushHistory();
  if (action === 'delete') range.deleteContents();
  else docEl.insertBefore(range.extractContents(), before || placeholder);
  if (!docEl.firstElementChild) docEl.innerHTML = '<p><br></p>';
  const target = action === 'delete' ? end || docEl.lastElementChild : head;
  docEl.focus({ preventScroll: true });
  caretToStart(target);
  target.scrollIntoView({ block: 'nearest' });
  selSec = null;
  numberHeadings();
  updateStats();
  renderRail();
  pushHistory();
  scheduleSave();
  toast(action === 'delete' ? '删掉了这一节，可撤销' : '挪好了');
}

function ctxForSection(sec, ev) {
  const p = sec.dataset.doc;
  const idx = Number(sec.dataset.sec);
  const label = (sec.textContent || '').replace(/^[\d.\s]+/, '').trim() || '这一节';

  openCtx(ev.clientX, ev.clientY, [
    ...(sec.classList.contains('lv4') ? [] : [
      { label: '新建子节', run: () => addSection(p, idx) },
      '-'
    ]),
    { label: '上移一节', run: () => sectionTransform(p, idx, 'up') },
    { label: '下移一节', run: () => sectionTransform(p, idx, 'down') },
    '-',
    {
      label: '删除这一节',
      danger: true,
      run: () => {
        if (confirm(`删除「${label}」？\n它下面的正文会一起删。文件的历史版本里还能找回。`)) {
          sectionTransform(p, idx, 'delete');
        }
      }
    }
  ]);
}

/* ───────────── 校对 ───────────── */
const checkDialog = $('checkDialog');

function runCheck() {
  if (!state.current) { toast('先打开一篇'); return; }
  const md = $('docTitle').textContent + '\n' + docEl.innerText;
  const items = [];
  const grab = (label, at, len) => {
    if (items.length >= 80) return;
    const s = Math.max(0, at - 10);
    items.push({ label, ctx: md.slice(s, at + len + 12).replace(/\n+/g, ' ') });
  };

  let m;
  const rePunct = /[,;:?!]/g;
  while ((m = rePunct.exec(md))) grab('英文标点 ' + m[0], m.index, 1);

  const reDup = /(的|了|是|在|和|就|都|也|很|我|你|他|她)\1/g;
  while ((m = reDup.exec(md))) grab('重复字 ' + m[1] + m[1], m.index, 2);

  const reWord = /([\u4e00-\u9fa5]{2,3})\1/g;
  while ((m = reWord.exec(md))) grab('重复词 ' + m[0], m.index, m[0].length);

  const reSpace = /[ \t]{2,}/g;
  while ((m = reSpace.exec(md))) grab('多余空格', m.index, m[0].length);

  $('checkSub').textContent = items.length ? `这篇查到 ${items.length} 处，看着改` : '这篇没查出明显毛病';
  $('checkList').innerHTML = items.length
    ? items.map(it => `<div class="check-item"><b>${escHtml(it.label)}</b><span class="ctx">…${escHtml(it.ctx)}…</span></div>`).join('')
    : '<div class="empty-note">干净。只有明显问题才会列出来，不当文学裁判。</div>';
  checkDialog.showModal();
}

$('checkClose').addEventListener('click', () => checkDialog.close());

/* ───────────── 起名 ───────────── */
const nameDialog = $('nameDialog');

const SURNAMES = [...'王李张刘陈杨赵黄周吴徐孙胡朱高林何郭马罗梁宋郑谢韩唐许邓冯曹彭曾陆程袁方沈'];
const GIVEN = [
  '明', '静', '磊', '敏', '健', '慧', '颖', '伟', '宁', '燕', '峰', '芳', '琳', '旭', '倩', '刚',
  '娟', '鹏', '杰', '洋', '平', '晨', '俊', '斌', '婷', '丹', '勇', '雪', '浩', '梅',
  '晓燕', '志强', '文静', '晓明', '秀英', '明远', '春梅', '建华', '晓玲', '海峰', '丽君',
  '志刚', '小敏', '国庆', '佳慧', '伟平', '桂芳', '海涛', '丽萍', '志文', '玉兰', '家明',
  '文娟', '永康', '淑芬', '世杰', '欣怡', '志鹏', '佳宁', '卫东', '美玲', '立新', '亚楠',
  '向阳', '晓霞', '嘉欣', '立军', '佳敏', '春生', '慧娟', '建平', '春晓'
];
const PLACE_PRE = ['青石', '白鹭', '落雁', '寒山', '望江', '长乐', '半坡', '松风', '临水', '云栖', '灯下', '南塘'];
const PLACE_SUF = ['渡口', '镇', '洲', '滩', '坊', '村', '楼', '寺', '桥', '巷', '湾', '关'];

let nameKindCur = 'person';

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function genNames() {
  const out = [];
  if (nameKindCur === 'person') {
    const available = [...GIVEN];
    while (out.length < 12) {
      const [given] = available.splice(Math.floor(Math.random() * available.length), 1);
      out.push(pick(SURNAMES) + given);
    }
  } else {
    const places = new Set();
    while (places.size < 12) places.add(pick(PLACE_PRE) + pick(PLACE_SUF));
    out.push(...places);
  }
  $('nameGrid').innerHTML = out.map(n => `<button data-name="${escAttr(n)}">${escHtml(n)}</button>`).join('');
}

function openNames() {
  nameKindCur = 'person';
  [...$('nameKind').children].forEach(b => b.classList.toggle('on', b.dataset.v === 'person'));
  genNames();
  nameDialog.showModal();
}

$('nameClose').addEventListener('click', () => nameDialog.close());
$('nameAgain').addEventListener('click', genNames);

$('nameKind').addEventListener('click', ev => {
  const b = ev.target.closest('button');
  if (!b) return;
  nameKindCur = b.dataset.v;
  [...$('nameKind').children].forEach(x => x.classList.toggle('on', x === b));
  genNames();
});

$('nameGrid').addEventListener('click', ev => {
  const b = ev.target.closest('[data-name]');
  if (!b) return;
  const name = b.dataset.name;
  nameDialog.close();
  docEl.focus();
  document.execCommand('insertText', false, name);
  pushHistory();
  scheduleSave();
  toast('插入了「' + name + '」');
});

/* ───────────── 人物 ───────────── */
const castDialog = $('castDialog');
let castCtx = null;

function materialPath(work, file) {
  const materials = state.tree.works.find(w => w.name === work)?.materials || [];
  const existing = materials.find(d => d.file === file) ||
    materials.find(d => d.file.replace(/^\d+\s*/, '') === file);
  return existing?.p || 'works/' + work + '/' + file;
}

async function openCast() {
  const work = currentWork();
  if (!work) { toast('先打开某个创作里的一章'); return; }

  const p = materialPath(work, '人物.md');
  $('castSub').textContent = `《${work}》的人物设定`;
  let md = '', revision = null;
  try { ({ md, revision } = await api('GET', '/api/doc?p=' + encodeURIComponent(p))); }
  catch (err) { if (err.status !== 404) { toast(err.message); return; } }

  const cards = [];
  let cur = null;
  for (const line of String(md).split('\n')) {
    const h = line.match(/^##\s+(.+)$/);
    if (h) { cur = { name: h[1].trim(), body: [] }; cards.push(cur); continue; }
    if (cur && line.trim() && !line.startsWith('#')) cur.body.push(line.trim());
  }

  $('castList').innerHTML = cards.length
    ? cards.map(c => `<div class="cast-card"><b>${escHtml(c.name)}</b><p>${escHtml(c.body.join(' ').slice(0, 140)) || '（还没写简介）'}</p></div>`).join('')
    : '<div class="empty-note">还没有人物设定。<br>点下面的「编辑人物设定」，用 <code>## 人名</code> 开头，一个人一段简介。</div>';

  castCtx = { work, p, exists: revision !== null };
  castDialog.showModal();
}

$('castClose').addEventListener('click', () => castDialog.close());

$('castEdit').addEventListener('click', async () => {
  if (!castCtx) return;
  castDialog.close();
  if (!castCtx.exists) {
    try {
      await api('PUT', '/api/doc', {
        p: castCtx.p, revision: null,
        md: '# 人物设定\n\n## 名字\n\n一句话介绍这个人。\n\n'
      });
      await refreshTree();
    } catch (err) { toast('建不上：' + err.message); return; }
  }
  location.hash = '#/doc/' + encodeURIComponent(castCtx.p);
});

/* ───────────── 灵感 ───────────── */
const ideaDialog = $('ideaDialog');
let ideaCtx = null;

function ideaPath() {
  const work = currentWork();
  return work ? materialPath(work, '灵感.md') : '灵感.md';
}

async function openIdea() {
  const p = ideaPath();
  let md = '', revision = null;
  try { ({ md, revision } = await api('GET', '/api/doc?p=' + encodeURIComponent(p))); }
  catch (err) { if (err.status !== 404) { toast(err.message); return; } }
  ideaCtx = { p, md, revision };
  renderIdeas(md);
  $('ideaInput').value = '';
  ideaDialog.showModal();
  setTimeout(() => $('ideaInput').focus(), 40);
}

const ideaHeader = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2})(?: |$)(.*)$/;

function resemblesIdeaHeader(line) {
  return ideaHeader.test(line.replace(/^\\+/, ''));
}

function renderIdeas(md) {
  const entries = [];
  for (const line of md.split(/\r?\n/)) {
    const current = entries.at(-1);
    const header = ideaHeader.exec(line);
    if (header) {
      entries.push({ stamp: header[1], lines: [header[2]] });
    } else if (!current?.stamp && line.trimStart().startsWith('- ')) {
      entries.push({ stamp: '', lines: [line.trimStart().slice(2)] });
    } else if (current) {
      // Legacy continuations can be unindented, including lines beginning with a bullet.
      current.lines.push(line.startsWith('\\') && resemblesIdeaHeader(line) ? line.slice(1) : line);
    }
  }
  $('ideaList').innerHTML = entries.length
    ? entries.slice(-40).reverse().map(entry => {
        const stamp = entry.stamp ? '<span>' + entry.stamp + '</span>' : '';
        return '<div class="idea-item">' + stamp + escHtml(entry.lines.join('\n').trimEnd()) + '</div>';
      }).join('')
    : '<div class="empty-note">还没有记过。想到一句就写一句。</div>';
}

$('ideaClose').addEventListener('click', () => ideaDialog.close());

$('ideaAdd').addEventListener('click', async () => {
  const text = $('ideaInput').value.trim();
  if (!text || !ideaCtx) return;

  const d = new Date();
  const p2 = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;

  const previous = ideaCtx.md;
  const separator = previous && !previous.endsWith('\n') ? '\n' : '';
  // Escape a pasted record heading so it stays inside this idea after reopening.
  const body = text.split('\n').map((line, i) => i && resemblesIdeaHeader(line) ? '\\' + line : line).join('\n');
  const next = previous + separator + '- ' + stamp + ' ' + body + '\n';
  try {
    const saved = await api('PUT', '/api/doc', { p: ideaCtx.p, md: next, revision: ideaCtx.revision });
    ideaCtx.revision = saved.revision;
    ideaCtx.md = next;
    $('ideaInput').value = '';
    renderIdeas(next);
    await refreshTree();
    toast('记下了');
  } catch (err) {
    toast('没记上：' + err.message);
  }
});

/* ═══════════════ 路由 ═══════════════ */
async function refreshTree() {
  state.tree = await api('GET', '/api/tree');
  if (state.current && $('desk').classList.contains('on')) buildBookPages();
  renderRail();
  if (!$('home').classList.contains('on')) return;
  renderHome();
}

function showHome() {
  closeRail();
  flush();
  $('desk').classList.remove('on');
  $('diaryView').classList.remove('on');
  $('booksView').classList.remove('on');
  $('home').classList.add('on');
  renderHome();
  layoutHomeWidth();
}

function showDesk() {
  if (!$('desk').classList.contains('on')) {
    openWorks.clear();
    expanded.clear();
  }
  $('home').classList.remove('on');
  $('diaryView').classList.remove('on');
  $('booksView').classList.remove('on');
  $('desk').classList.add('on');
  requestAnimationFrame(positionDocGrips);
}

function showDiaryView() {
  flush();
  $('home').classList.remove('on');
  $('desk').classList.remove('on');
  $('booksView').classList.remove('on');
  $('diaryView').classList.add('on');
  renderDiaryView();
}

function showBooksView() {
  flush();
  $('home').classList.remove('on');
  $('desk').classList.remove('on');
  $('diaryView').classList.remove('on');
  $('booksView').classList.add('on');
  renderBooksView();
}

async function route() {
  if (state.current && (composingEditors.has(docEl) || pendingReading)) {
    window.history.replaceState(null, '', '#/doc/' + encodeURIComponent(state.current.p));
    toast(pendingReading ? '请先决定是否保留这段拼音' : finishCandidate);
    return;
  }
  const id = ++navigationId;
  if (openingPath) setOpeningPath(null);
  setBrushStyle(null);
  if (pendingSectionChange && location.hash !== '#/doc/' + encodeURIComponent(pendingSectionChange.p)) pendingSectionChange = null;
  if (!location.hash.startsWith('#/doc/') && $('deskApp').classList.contains('focus')) leaveFocus();
  if (location.hash === '#/diary') { showDiaryView(); return; }
  if (location.hash === '#/books') { showBooksView(); return; }
  const m = location.hash.match(/^#\/doc\/(.+)$/);
  if (!m) { showHome(); return; }
  showDesk();
  try {
    await openDoc(decodeURIComponent(m[1]), id);
  } finally {
    if (navigationId === id && openingPath) setOpeningPath(null);
  }
}

/* ═══════════════ 事件绑定 ═══════════════ */
function bindImageTools() {
  const outline = $('imageOutline'), tools = $('imageTools'), paper = $('paper');
  let image = null, drag = null;
  const layout = new ResizeObserver(position);
  const changes = new MutationObserver(position);

  function restoreDrag() {
    if (!drag) return;
    if (drag.originalWidth === null) image.removeAttribute('width');
    else image.setAttribute('width', drag.originalWidth);
    drag = null;
  }
  function dismiss() {
    restoreDrag();
    image = null;
    layout.disconnect();
    changes.disconnect();
    outline.hidden = tools.hidden = true;
  }
  function position() {
    if (!image) return;
    if (!docEl.contains(image) || state.srcMode || !image.getClientRects().length) { dismiss(); return; }
    const r = image.getBoundingClientRect(), viewport = paper.getBoundingClientRect();
    const visible = r.bottom > viewport.top && r.top < viewport.bottom;
    outline.hidden = tools.hidden = !visible;
    if (!visible) return;
    Object.assign(outline.style, { left: r.left+'px', top: r.top+'px', width: r.width+'px', height: r.height+'px' });
    // Clip offscreen handles so scrolling cannot leave them over the editor toolbar.
    outline.style.clipPath = 'inset('+Math.max(-12, viewport.top-r.top)+'px -12px '+Math.max(-12, r.bottom-viewport.bottom)+'px -12px)';
    $('imageSize').textContent = Math.round(r.width) + ' px';
    tools.style.left = Math.max(4, Math.min(r.left, innerWidth-tools.offsetWidth-4))+'px';
    const above = r.top-tools.offsetHeight-12;
    tools.style.top = (above >= viewport.top ? above :
      Math.min(Math.max(viewport.top+4,r.bottom+12),viewport.bottom-tools.offsetHeight-4))+'px';
  }
  function scaleForWidth(width) {
    const maxWidth = image.parentElement.clientWidth || docEl.clientWidth;
    return Math.max(1, Math.min(200, Math.round(Math.min(width, maxWidth)*100/image.naturalWidth)));
  }
  function selectImage() {
    hideSelPop();
    docEl.focus({preventScroll:true});
    const range = document.createRange();
    range.selectNode(image);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  function apply(scale, frame) {
    if (!image || !docEl.contains(image)) { dismiss(); return; }
    if (scale === Number(image.dataset.scale || 100) && frame === (image.dataset.frame || 'none')) return;
    const token = '![图片](assets/'+image.dataset.image+')'+Manuscript.imageFormat(scale, frame);
    const template = document.createElement('template');
    template.innerHTML = Manuscript.html(token);
    const next = template.content.firstElementChild;
    pushHistory();
    layout.unobserve(image);
    image.replaceWith(next);
    image = next;
    selectImage();
    layout.observe(image);
    scheduleSave();
    pushHistory();
    position();
  }
  onBodyEvent('click', ev => {
    if (!ev.target.matches('img[data-image]') || state.srcMode) return;
    dismiss();
    image = ev.target;
    selectImage();
    $('imageFrame').value = image.dataset.frame || 'none';
    layout.observe(image);
    layout.observe(paper);
    changes.observe(bookPages, { childList: true, subtree: true });
    position();
  });
  document.addEventListener('pointerdown', ev => {
    if (image && ev.target !== image && !outline.contains(ev.target) && !tools.contains(ev.target)) dismiss();
  }, true);
  document.addEventListener('keydown', ev => {
    if (!image) return;
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'a' &&
        (tools.contains(ev.target) || outline.contains(ev.target))) {
      ev.preventDefault();
      dismiss();
      selectWritingContents();
      return;
    }
    if (ev.key === 'Escape') { ev.preventDefault(); dismiss(); docEl.focus({preventScroll:true}); }
    else if (docEl.contains(ev.target)) dismiss();
  });
  window.addEventListener('hashchange', dismiss);
  window.addEventListener('resize', position);
  document.addEventListener('scroll', position, true);
  $('imageFrame').onchange = ev => { if (image) apply(Number(image.dataset.scale || 100), ev.target.value); };
  $('imageReset').onclick = () => { if (image) apply(100, image.dataset.frame || 'none'); };
  outline.addEventListener('keydown', ev => {
    if (!image?.naturalWidth || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(ev.key)) return;
    ev.preventDefault();
    const step = ['ArrowRight','ArrowUp'].includes(ev.key) ? 16 : -16;
    apply(scaleForWidth(image.getBoundingClientRect().width + step), image.dataset.frame);
  });
  outline.addEventListener('pointerdown', ev => {
    const corner = ev.target.dataset.corner;
    if (!corner || drag || ev.button !== 0 || !image?.naturalWidth) return;
    ev.preventDefault();
    const rect = image.getBoundingClientRect();
    drag = { id: ev.pointerId, corner, x: ev.clientX, y: ev.clientY, width: rect.width,
      ratio: rect.width/rect.height, originalWidth: image.getAttribute('width'), scale: null };
    ev.target.setPointerCapture(ev.pointerId);
  });
  function preview(ev) {
    if (drag?.id !== ev.pointerId) return;
    const dx = (ev.clientX-drag.x)*(drag.corner.endsWith('e') ? 1 : -1);
    const dy = (ev.clientY-drag.y)*(drag.corner.startsWith('s') ? 1 : -1);
    if (drag.scale === null && Math.max(Math.abs(dx),Math.abs(dy)) < 2) return;
    const delta = Math.abs(dx) >= Math.abs(dy) ? dx : dy*drag.ratio;
    drag.scale = scaleForWidth(drag.width + delta);
    image.width = Math.max(1,Math.round(image.naturalWidth*drag.scale/100));
    position();
  }
  outline.addEventListener('pointermove', preview);
  outline.addEventListener('pointerup', ev => {
    if (drag?.id !== ev.pointerId) return;
    preview(ev);
    const scale = drag.scale;
    restoreDrag();
    if (scale !== null) apply(scale, image.dataset.frame);
    position();
  });
  outline.addEventListener('lostpointercapture', ev => {
    if (drag?.id === ev.pointerId) { restoreDrag(); position(); }
  });
}

function bind() {
  $('draftClose').onclick = () => $('draftDialog').close();
  $('draftRemove').onclick = () => {
    const key = $('draftList').value;
    if (!confirm('确认已另存这份草稿，可以删除本机副本？')) return;
    localStorage.removeItem(key);
    $('draftDialog').close();
    if (localDrafts().length) openDrafts();
  };
  // 断线横幅
  $('offlineRetry').addEventListener('click', () => location.reload());

  // 首页
  $('newWorkBtn').addEventListener('click', openWorkDialog);
  $('toBooksView').addEventListener('click', () => { location.hash = '#/books'; });
  $('homeToday').addEventListener('click', openToday);

  // 日记总览
  compactDiary.addEventListener('change', () => { if (dvCur) renderDiaryView(); });
  $('dvMonthToggle').addEventListener('click', () => { dvFullMonth = !dvFullMonth; renderDiaryView(); });
  $('dvPrev').addEventListener('click', () => {
    dvFullMonth = true;
    dvCur.m--;
    if (dvCur.m < 0) { dvCur.m = 11; dvCur.y--; }
    renderDiaryView();
  });
  $('dvNext').addEventListener('click', () => {
    dvFullMonth = true;
    dvCur.m++;
    if (dvCur.m > 11) { dvCur.m = 0; dvCur.y++; }
    renderDiaryView();
  });
  bindCalendar($('dvGrid'));
  $('dvList').addEventListener('click', ev => {
    const b = ev.target.closest('.recent-item');
    if (b) location.hash = '#/doc/' + encodeURIComponent(b.dataset.p);
  });
  $('dvToday').addEventListener('click', () => newDiary());
  $('dvHome').addEventListener('click', () => { location.hash = ''; });

  // 作品总览
  $('bvNew').addEventListener('click', openWorkDialog);
  $('bvHome').addEventListener('click', () => { location.hash = ''; });
  for (const shelf of [$('bookGrid'), $('spines')]) {
    shelf.addEventListener('click', ev => {
      const button = ev.target.closest('[data-jacket]');
      if (button) {
        button.closest('[popover]')?.hidePopover();
        openCoverPicker(button.dataset.jacket);
      }
    });
  }
  $('coverChoices').addEventListener('click', ev => {
    const button = ev.target.closest('[data-cover-id]');
    if (!button) return;
    const dialog = $('coverDialog');
    const work = dialog.dataset.work;
    localStorage.setItem('writing-desk-public:cover:' + work, button.dataset.coverId);
    dialog.close();
    const home = $('home').classList.contains('on');
    if (home) renderHome(); else renderBooksView();
    if (home) $('spines').querySelector('.jacket-menu-btn')?.focus();
    else $('bookGrid').querySelector(`[data-jacket="${CSS.escape(work)}"]`)?.focus();
  });
  $('bookGrid').addEventListener('click', ev => {
    const b = ev.target.closest('.work-card[data-work]');
    if (!b) return;
    if (b.dataset.p) location.hash = '#/doc/' + encodeURIComponent(b.dataset.p);
    else newChapter(b.dataset.work);
  });
  $('homeSearchBtn').addEventListener('click', openSearch);
  $('homePalettes').addEventListener('change', ev => {
    prefs.homePalette = ev.target.value;
    prefs.theme = 'day';
    applyPrefs();
    savePrefs();
  });
  $('homeThemeBtn').addEventListener('click', () => {
    prefs.theme = prefs.theme === 'night' ? 'day' : 'night';
    applyPrefs(); savePrefs();
  });

  $('spines').addEventListener('click', ev => {
    const s = ev.target.closest('.work-feature[data-work], .work-line[data-work]');
    if (!s) return;
    if (s.dataset.p) location.hash = '#/doc/' + encodeURIComponent(s.dataset.p);
    else newChapter(s.dataset.work);
  });

  // 日历
  $('calPrev').addEventListener('click', () => {
    calCur.m--;
    if (calCur.m < 0) { calCur.m = 11; calCur.y--; }
    renderCalendar();
  });
  $('calNext').addEventListener('click', () => {
    calCur.m++;
    if (calCur.m > 11) { calCur.m = 0; calCur.y++; }
    renderCalendar();
  });
  bindCalendar($('calGrid'));

  $('showHomeCover').addEventListener('change', ev => {
    prefs.showHomeCover = ev.target.checked;
    $('home').classList.toggle('show-work-cover', prefs.showHomeCover);
    savePrefs();
  });

  // 右上角「⋯」
  $('moreBtn').addEventListener('click', ev => {
    ev.stopPropagation();
    $('headMenu').classList.toggle('open');
  });

  $('headMenu').addEventListener('click', ev => {
    const b = ev.target.closest('[data-act]');
    if (!b) return;
    $('headMenu').classList.remove('open');
    if (b.dataset.act === 'trash') openTrash();
    else if (b.dataset.act === 'backup') doBackup();
    else if (b.dataset.act === 'drafts') openDrafts();
  });

  document.addEventListener('click', ev => {
    const menu = $('headMenu');
    if (menu.classList.contains('open') && !menu.contains(ev.target) && ev.target.id !== 'moreBtn') {
      menu.classList.remove('open');
    }
  });

  // 写作台
  $('backHomeBtn').addEventListener('click', () => { location.hash = ''; });
  $('todayBtn').addEventListener('click', () => newDiary());
  {
    const trigger = $('deskMore');
    const menu = trigger.popoverTargetElement;
    const positionMenu = () => {
      if (!menu.matches(':popover-open')) return;
      const rect = trigger.getBoundingClientRect();
      const left = Math.min(rect.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 6);
      menu.style.left = Math.max(6, left) + 'px';
      const below = rect.bottom + 6;
      menu.style.top = (below + menu.offsetHeight <= innerHeight - 6
        ? below : Math.max(6, rect.top - menu.offsetHeight - 6)) + 'px';
    };
    menu.addEventListener('toggle', positionMenu);
    window.addEventListener('resize', positionMenu);
    new ResizeObserver(positionMenu).observe(trigger.parentElement);
  }
  $('deskMoreMenu').addEventListener('click', ev => {
    if (ev.target.closest('button')) $('deskMoreMenu').hidePopover();
  }, true);
  $('searchBtn').addEventListener('click', openSearch);
  $('histBtn').addEventListener('click', openHistory);
  $('exportBtn').addEventListener('click', openExport);

  // 左栏右键：章 / 作品 / 日记，都能改名、挪位置、删除
  $('rail').addEventListener('contextmenu', ev => {
    if (openingPath) { ev.preventDefault(); return; }
    const sec = ev.target.closest('.sec[data-doc]');
    if (sec) { ev.preventDefault(); ctxForSection(sec, ev); return; }
    const ch = ev.target.closest('.chapter[data-p]');
    if (ch) { ev.preventDefault(); ctxForChapter(ch, ev); return; }
    const wh = ev.target.closest('.work-head[data-work]');
    if (wh) { ev.preventDefault(); ctxForWork(wh, ev); return; }
    const it = ev.target.closest('.item[data-p]');
    if (it) { ev.preventDefault(); ctxForDiary(it, ev); return; }
  });

  $('ctxMenu').addEventListener('click', ev => {
    const b = ev.target.closest('button[data-i]');
    if (!b) return;
    const it = ctxItems[Number(b.dataset.i)];
    closeCtx();
    if (it && it.run) it.run();
  });
  document.addEventListener('click', ev => {
    if (!ev.target.closest('#ctxMenu')) closeCtx();
  });
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') closeCtx();
  });

  $('diaryList').addEventListener('click', ev => {
    const add = ev.target.closest('[data-add-date]');
    if (add) { newDiary(add.dataset.addDate); return; }
    const del = ev.target.closest('[data-del-doc]');
    if (del) { deleteDoc(del.dataset.delDoc); return; }
    const b = ev.target.closest('.item');
    if (b) location.hash = '#/doc/' + encodeURIComponent(b.dataset.p);
  });

  $('railPrev').addEventListener('click', () => turnRailMonth(-1));
  $('railNext').addEventListener('click', () => turnRailMonth(1));
  $('railGrid').addEventListener('click', ev => {
    const button = ev.target.closest('button[data-date]');
    if (!button || button.disabled) return;
    railDate = button.dataset.date;
    const entries = state.tree.diary.filter(d => d.date === railDate);
    renderDiaryRail();
    if (entries.length === 1 && entries[0].p !== state.current?.p) {
      location.hash = '#/doc/' + encodeURIComponent(entries[0].p);
    } else {
      $('diaryList').querySelector('button')?.focus({ preventScroll: true });
    }
  });

  for (const id of ['railAll', 'railCurrent']) {
    $(id).addEventListener('click', () => {
      prefs.currentOutline = id === 'railCurrent';
      if (state.mode === 'work') {
        expanded.clear();
        if (prefs.currentOutline && state.current) expanded.add(state.current.p);
        else openWorks.clear();
      }
      savePrefs();
      renderRail();
    });
  }
  function handleDirectoryClick(ev) {
    const delDoc = ev.target.closest('[data-del-doc]');
    if (delDoc) { deleteDoc(delDoc.dataset.delDoc); return; }
    const delWork = ev.target.closest('[data-del-work]');
    if (delWork) { deleteWork(delWork.dataset.delWork); return; }

    const title = ev.target.closest('[data-outline]');
    if (title) {
      const p = title.dataset.outline;
      if (!p) return;
      $('railCurrent').click();
      if (!isOpenDoc(p)) location.hash = '#/doc/' + encodeURIComponent(p);
      return;
    }

    const wt = ev.target.closest('[data-wtoggle]');
    if (wt) {
      const n = wt.dataset.wtoggle;
      if (openWorks.has(n)) openWorks.delete(n); else openWorks.add(n);
      renderRail();
      return;
    }

    const tw = ev.target.closest('[data-toggle]');
    if (tw) {
      const p = tw.dataset.toggle;
      if (expanded.has(p)) expanded.delete(p); else expanded.add(p);
      renderRail();
      return;
    }

    const fold = ev.target.closest('[data-fold]');
    if (fold) {
      const { doc: path, fold: num } = fold.dataset;
      const folded = foldedSections.get(path) || new Set();
      if (folded.has(num)) folded.delete(num); else folded.add(num);
      foldedSections.set(path, folded);
      renderWorkList();
      $('workList').querySelector(`[data-doc="${CSS.escape(path)}"][data-fold="${num}"]`)?.focus({ preventScroll: true });
      return;
    }
    const sec = ev.target.closest('[data-sec]');
    if (sec) {
      const p = sec.dataset.doc;
      const i = Number(sec.dataset.sec);
      selSec = { p, i };
      if (isOpenDoc(p)) {
        scrollToHeading(i);
        closeRail();
        renderRail();
      } else {
        pendingScroll = { p, i };
        expanded.add(p);
        location.hash = '#/doc/' + encodeURIComponent(p);
      }
      return;
    }

    const ch = ev.target.closest('.chapter');
    if (ch) {
      const p = ch.dataset.p;
      selSec = null;
      sectionCaret = null;
      expanded.add(p);
      if (isOpenDoc(p)) { renderWorkList(); scrollToChapter(); }
      else location.hash = '#/doc/' + encodeURIComponent(p);
      return;
    }

    const material = ev.target.closest('[data-material]');
    if (material) { location.hash = '#/doc/' + encodeURIComponent(material.dataset.p); return; }
  }
  $('workList').addEventListener('click', handleDirectoryClick);

  // 顶栏
  let readingScrollTop = 0;
  $('srcBtn').addEventListener('click', () => {
    setBrushStyle(null);
    if (!state.srcMode) readingScrollTop = $('paper').scrollTop;
    state.srcMode = !state.srcMode;
    $('deskApp').classList.toggle('src-mode', state.srcMode);
    $('srcBtn').classList.toggle('on', state.srcMode);
    $('srcBtn').textContent = state.srcMode ? '排版' : '源码';
    if (state.srcMode) {
      $('srcView').textContent = currentMd();
      $('paper').scrollTop = 0;
    } else $('paper').scrollTop = readingScrollTop;
  });

  $('focusBtn').addEventListener('click', async () => {
    closeRail();
    $('aaPanel').classList.remove('open');
    toggleToolMenu(false);
    $('deskApp').classList.add('focus');
    docEl.focus({ preventScroll: true });
    requestAnimationFrame(positionDocGrips);
    try {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      if (!$('deskApp').classList.contains('focus') && document.fullscreenElement) await document.exitFullscreen();
    } catch { toast('当前浏览器未允许全屏，已进入专注布局'); }
  });
  $('focusExit').addEventListener('click', leaveFocus);
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && $('deskApp').classList.contains('focus')) leaveFocus();
    requestAnimationFrame(positionDocGrips);
  });

  // 工具栏：按钮按下时别把正文里的选区弄丢
  $('fmtBar').addEventListener('mousedown', ev => {
    if (ev.target.closest('button')) ev.preventDefault();
  });

  $('fmtBar').addEventListener('click', ev => {
    const inline = ev.target.closest('[data-cmd]');
    if (inline) { applyInlineCmd(inline.dataset.cmd); return; }

    const block = ev.target.closest('[data-block]');
    if (block) { applyBlockCmd(block.dataset.block); return; }
  });

  $('formatBrush').addEventListener('click', toggleBrush);
  $('popBrush').addEventListener('click', toggleBrush);
  bookPages.addEventListener('pointerup', ev => {
    if (brushStyle && ev.button === 0 && ev.target.closest('.chapter-body')) requestAnimationFrame(applyBrush);
  });
  bookPages.addEventListener('keyup', ev => {
    if (ev.key === 'Shift') applyBrush();
  });
  document.addEventListener('keydown', ev => {
    if (brushStyle && ev.key === 'Escape') { ev.preventDefault(); setBrushStyle(null); }
  });
  document.querySelector('.fmt-history').onmousedown = ev => ev.preventDefault();
  $('undoBtn').addEventListener('click', undo);
  $('redoBtn').addEventListener('click', redo);

  // Shift + 右键保留浏览器菜单；只在选中的正文文字上接管右键。
  onBodyEvent('contextmenu', ev => {
    const range = selectionRange();
    if (ev.shiftKey || brushStyle || state.srcMode || !range || !docEl.contains(range.commonAncestorContainer)) return;
    const hit = [...range.getClientRects()].some(rect =>
      ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom);
    if (!hit || !range.toString().trim()) return;
    ev.preventDefault();
    clearTimeout(selPopTimer);
    updateSelPop(new DOMRect(ev.clientX, ev.clientY, 1, 1));
  });

  // 选中文字的小工具条
  selPop.addEventListener('mousedown', ev => { if (ev.target.closest('button')) ev.preventDefault(); });
  selPop.addEventListener('click', ev => {
    const b = ev.target.closest('[data-cmd]');
    if (b) applyInlineCmd(b.dataset.cmd);
  });

  $('paper').addEventListener('scroll', hideSelPop);

  document.addEventListener('selectionchange', () => {
    if (!state.current) return;
    if (state.srcMode) { hideSelPop(); return; }
    const b = currentBlock();
    if (b && b !== docEl) markFmtLevel(levelOf(b));
    updateFmtState();
    paintWc();
    updateParaFocus();
    clearTimeout(selPopTimer);
    selPopTimer = setTimeout(() => updateSelPop(), 110);
  });

  // 纸边和页尾都可能命中可聚焦的长容器。阻止鼠标默认聚焦先将章首滚入视口。
  const paper = $('paper');
  function isPaperMargin(ev) {
    if (state.srcMode || ev.button !== 0 || (ev.target !== paper && ev.target !== bookPages)) return false;
    return ev.clientX < paper.getBoundingClientRect().left + paper.clientLeft + paper.clientWidth;
  }
  paper.addEventListener('mousedown', ev => {
    if (isPaperMargin(ev)) ev.preventDefault();
  });
  paper.addEventListener('click', ev => {
    if (!isPaperMargin(ev)) return;
    if (ev.clientY >= bookPages.getBoundingClientRect().bottom) {
      focusDocEnd();
    } else {
      const sel = getSelection();
      if (bodyRange() && !sel.isCollapsed) sel.collapse(sel.focusNode, sel.focusOffset);
    }
    hideSelPop();
  });

  $('aaBtn').addEventListener('click', ev => {
    ev.stopPropagation();
    toggleToolMenu(false);
    $('aaPanel').classList.toggle('open');
  });

  $('toolBtn').addEventListener('click', ev => {
    ev.stopPropagation();
    $('aaPanel').classList.remove('open');
    toggleToolMenu();
  });

  toolMenu.addEventListener('click', ev => {
    const b = ev.target.closest('[data-tool]');
    if (!b) return;
    toggleToolMenu(false);
    const t = b.dataset.tool;
    if (t === 'check') runCheck();
    else if (t === 'name') openNames();
    else if (t === 'cast') openCast();
    else if (t === 'idea') openIdea();
  });

  document.addEventListener('click', ev => {
    const panel = $('aaPanel');
    if (panel.classList.contains('open') && !panel.contains(ev.target) && !ev.target.closest('#aaBtn')) {
      panel.classList.remove('open');
    }
    if (toolMenu.classList.contains('open') && !toolMenu.contains(ev.target) && !ev.target.closest('#toolBtn')) {
      toggleToolMenu(false);
    }
  });

  // 排版
  // 有选区就只改选中的字，没选区才改整篇偏好
  $('deskPapers').onclick = ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    prefs.writingPalette = b.textContent;
    applyWritingPalette(); savePrefs();
    $('paperMenu').hidePopover();
    $('paperBtn').focus({preventScroll:true});
  };
  const toolbar = $('fmtBar');
  let savedRange = null;
  let savedBackward = false;
  function rememberSelection() {
    const sel = getSelection();
    if (sel.rangeCount && ((docEl.contains(sel.anchorNode) && docEl.contains(sel.focusNode)) || isBookRange(sel.getRangeAt(0)))) {
      savedRange = sel.getRangeAt(0).cloneRange();
      savedBackward = !sel.isCollapsed && sel.anchorNode === savedRange.endContainer && sel.anchorOffset === savedRange.endOffset;
    }
  }
  toolbar.addEventListener('pointerdown', rememberSelection);
  selPop.addEventListener('pointerdown', rememberSelection);
  $('popFont').addEventListener('change', ev => {
    const key = ev.target.value;
    ev.target.value = '';
    restoreSelection();
    if (selectionRange()) setFont(key);
    rememberSelection();
  });
  onBodyEvent('focusout', rememberSelection);
  function restoreSelection() {
    if (isBookRange(savedRange) && bookPages.children.length > 1 && !state.srcMode) { markWholeBook(); return; }
    if (!savedRange || !docEl.contains(savedRange.commonAncestorContainer)) return;
    docEl.focus({ preventScroll: true });
    const sel = getSelection();
    sel.removeAllRanges();
    if (savedBackward) sel.setBaseAndExtent(savedRange.endContainer, savedRange.endOffset, savedRange.startContainer, savedRange.startOffset);
    else sel.addRange(savedRange);
  }
  $('popCopy').onclick = () => {
    if (selPop.contains(document.activeElement)) restoreSelection();
    if (selectionRange()) toast(document.execCommand('copy') ? '已复制' : '请按 Ctrl+C 复制所选文字');
  };
  $('popPaste').onclick = async () => {
    if (selPop.contains(document.activeElement)) restoreSelection();
    const range = selectionRange();
    if (!range || !docEl.contains(range.commonAncestorContainer)) return;
    const {startContainer, startOffset, endContainer, endOffset} = range;
    const original = range.toString();
    try {
      let markup = '', text = '';
      if (navigator.clipboard?.read) {
        for (const item of await navigator.clipboard.read()) {
          if (item.types.includes('text/html')) markup = await (await item.getType('text/html')).text();
          if (item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text();
          if (markup || text) break;
        }
      } else text = await navigator.clipboard.readText();
      const current = selectionRange();
      if (!current || current.startContainer !== startContainer || current.startOffset !== startOffset ||
          current.endContainer !== endContainer || current.endOffset !== endOffset || current.toString() !== original) {
        toast('选区已改变，请重新选择要替换的文字');
        return;
      }
      if (!pasteIntoBody(markup, text)) toast('剪贴板没有可粘贴的文字');
    } catch {
      toast('浏览器未允许读取剪贴板，请按 Ctrl+V 替换选中文字');
    }
  };
  bindImageTools();
  let imageTarget;
  function pickImage() {
    restoreSelection();
    const selection = getSelection();
    if (!selection.rangeCount || !docEl.contains(selection.anchorNode) || !docEl.contains(selection.focusNode)) {
      toast('请先在正文中选择插图位置'); return;
    }
    imageTarget = { editor: docEl, range: selection.getRangeAt(0).cloneRange(), path: state.current.p };
    $('imageFile').click();
  }
  $('imageFile').addEventListener('change', async ev => {
    const file = ev.target.files[0], target = imageTarget;
    ev.target.value = '';
    if (!file || !target) return;
    try {
      if (!['image/png','image/jpeg','image/webp'].includes(file.type)) throw new Error('请选择 PNG、JPEG 或 WebP 图片');
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      let scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      let data;
      try {
        do {
          canvas.width = Math.max(1, Math.round(bitmap.width * scale));
          canvas.height = Math.max(1, Math.round(bitmap.height * scale));
          canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          data = canvas.toDataURL('image/png').split(',')[1];
          scale *= 0.75;
        } while (data.length > 3000000);
      } finally { bitmap.close(); }
      const { id } = await api('POST', '/api/image', { data });
      if (docEl !== target.editor || state.current?.p !== target.path || !docEl.contains(target.range.commonAncestorContainer)) {
        throw new Error('插图位置已改变，请重新选择位置');
      }
      docEl.focus(); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(target.range);
      pushHistory();
      if (!document.execCommand('insertHTML', false, Manuscript.html('![图片](assets/' + id + ')'))) throw new Error('请重新选择插图位置');
      scheduleSave(); pushHistory();
    } catch (err) { toast('插图失败：' + err.message); }
  });
  const palette = $('formatPalette');
  let paletteButton;
  function placePalette() {
    for (const [menu, button] of [[palette, paletteButton], [$('paperMenu'), $('paperBtn')]]) {
      if (!menu.matches(':popover-open')) continue;
      const rect = button.getBoundingClientRect();
      menu.style.left = Math.max(6, Math.min(rect.left, innerWidth - menu.offsetWidth - 6)) + 'px';
      const above = rect.top - menu.offsetHeight - 8;
      const below = rect.bottom + 8;
      const preferAbove = selPop.contains(button) && rect.top < (selectionRange()?.getBoundingClientRect().top ?? rect.bottom);
      menu.style.top = ((preferAbove && above >= 6) || below + menu.offsetHeight > innerHeight - 6
        ? Math.max(6, above) : below) + 'px';
    }
  }
  const trigger = $('popPaperInk');
  trigger.onclick = () => {
    if (palette.matches(':popover-open')) { palette.hidePopover(); return; }
    if (!savedRange || savedRange.collapsed) return;
    $('paperMenu').hidePopover();
    paletteButton = trigger;
    const picked = new Set();
    for (const {n} of selectedPieces(savedRange)) {
      let ink = '', paper = '';
      for (let el=n.parentElement; el && !el.matches('.chapter-body'); el=el.parentElement) {
        ink ||= Manuscript.hexColor(el.style.color);
        paper ||= Manuscript.hexColor(el.style.backgroundColor) || (el.tagName==='MARK' ? 'mark' : '');
      }
      picked.add(ink+'|'+paper);
    }
    const selectedFont = $('fontSelect').value;
    PaperInk.updateSwatches($('selectionPapers'),selectedFont === 'mixed' ? prefs.font : selectedFont);
    for (const b of $('selectionPapers').children) b.setAttribute('aria-pressed',String(picked.size===1 && picked.has(b.dataset.ink+'|'+b.dataset.paper)));
    $('inheritPaper').setAttribute('aria-pressed',String(picked.size===1 && picked.has('|')));
    palette.showPopover(); trigger.setAttribute('aria-expanded','true');
    placePalette();
    (palette.querySelector('[aria-pressed="true"]') || $('selectionPapers').firstElementChild).focus({preventScroll:true});
  };
  palette.onclick = ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    palette.hidePopover();
    restoreSelection();
    formatSelection('paperInk',b.dataset.paper ? b.dataset : null);
    rememberSelection();
  };
  document.addEventListener('pointerdown', ev => {
    if (palette.matches(':popover-open') && !ev.target.closest('#formatPalette, .ink-tool')) palette.hidePopover();
  });
  palette.addEventListener('focusout', ev => {
    if (ev.relatedTarget && !palette.contains(ev.relatedTarget)) palette.hidePopover();
  });
  palette.addEventListener('toggle', () => {
    trigger.setAttribute('aria-expanded',String(palette.matches(':popover-open')));
  });
  palette.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') {
      palette.hidePopover();
      paletteButton.focus();
      ev.preventDefault();
      ev.stopPropagation();
    }
  });
  $('paperMenu').addEventListener('toggle', placePalette);
  window.addEventListener('resize', placePalette);
  toolbar.parentElement.addEventListener('scroll', placePalette);
  toolbar.addEventListener('change', ev => {
    const control = ev.target;
    const value = control.value;
    restoreSelection();
    if (['alignSelect','lineSelect','spacingSelect'].includes(control.id)) {
      let key = control.id === 'alignSelect' ? 'align' : 'line', amount = value;
      if (control.id === 'spacingSelect') {
        if (!value) return;
        [key, amount] = value.split(':');
      }
      const range = getSelection().rangeCount && getSelection().getRangeAt(0);
      if (range) {
        if (isBookRange(range)) {
          changeBook(() => bookPages.querySelectorAll('.chapter-body').forEach(editor => formatParagraphs(editor, range, key, amount)));
          markWholeBook();
        } else if (docEl.contains(range.commonAncestorContainer)) {
          pushHistory();
          formatParagraphs(docEl, range, key, amount);
          scheduleSave();
          pushHistory();
        }
      }
      if (control.id === 'spacingSelect') control.value = '';
      updateFmtState();
    }
    else if (control.id === 'fontSelect') setFont(value);
    else if (control.id === 'fzVal') setFontSize(Number(value));
    else if (control.id === 'blockSelect') setBlockHeading(Number(value));
    else if (control.id === 'listSelect' || control.id === 'moreFormat') {
      if (value === 'image') pickImage();
      else if (value === 'strike' || value === 'clear') applyInlineCmd(value);
      else if (value) applyBlockCmd(value);
      control.value = '';
    }
    rememberSelection();
    updateFmtState();
  });
  $('fmtToggle').onmousedown = ev => ev.preventDefault();
  $('fmtToggle').onclick = () => {
    const open = !$('deskApp').classList.contains('fmt-open');
    if (!open && prefs.fmtPinned) { prefs.fmtPinned = false; savePrefs(); }
    setCompactFormat(open);
  };
  $('pinFormat').onclick = () => {
    prefs.fmtPinned = !prefs.fmtPinned;
    setCompactFormat(true);
    savePrefs();
  };
  $('paper').addEventListener('click', () => {
    if (!prefs.fmtPinned) setCompactFormat(false);
  });
  $('fmtBar').addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && !prefs.fmtPinned) {
      setCompactFormat(false);
      $('fmtToggle').focus({preventScroll:true});
    }
  });
  segWire('indentSeg', v => { prefs.indent = v === 'on'; applyPrefs(); });
  segWire('immerseSeg', v => { prefs.immerse = v; applyPrefs(); });

  wireSeg('expScope');
  $('expScope').addEventListener('click', updateExportMaterials);
  wireSeg('expFormat');
  $('expFormat').addEventListener('click', updateExportMaterials);
  $('exportLayout').addEventListener('change', updateExportMaterials);

  $('goalRange').addEventListener('input', ev => {
    prefs.goal = Number(ev.target.value);
    $('goalVal').textContent = prefs.goal;
    savePrefs();
    if ($('home').classList.contains('on')) renderHome();
  });

  bindDrag();
  bindDocGrips();
  bindRailGrip();

  // 双击改名
  $('workList').addEventListener('dblclick', ev => {
    if (ev.target.closest('.row-x, [data-toggle]')) return;

    const ch = ev.target.closest('.chapter');
    if (ch) {
      const d = findInTree(ch.dataset.p);
      openRename('doc', ch.dataset.p, d ? d.title : ch.textContent.trim());
      return;
    }

    const wh = ev.target.closest('.work-head[data-work]');
    if (wh) openRename('work', wh.dataset.work, wh.dataset.work);
  });

  for (const id of ['fzVal', 'lineSelect', 'fontSelect', 'alignSelect']) {
    const mixed = new Option('混合', 'mixed');
    mixed.disabled = true;
    mixed.hidden = true;
    $(id).add(mixed);
  }
  for (let size = 10; size <= 96; size++) $('fzVal').add(new Option(size, size));
  const heights = new Set([1,1.15,1.25,2.5,3]);
  for (let n=150; n<=230; n+=5) heights.add(n/100);
  for (const height of [...heights].sort((a,b)=>a-b)) {
    $('lineSelect').add(new Option(height + ' 倍', height));
    $('readingLine').add(new Option(height.toFixed(2), height));
  }
  $('readingLine').value = prefs.lh;
  $('columnMode').onchange = () => { prefs.columnMode = $('columnMode').value; applyPrefs(); savePrefs(); };
  $('readingLine').onchange = () => { prefs.lh = Number($('readingLine').value); applyPrefs(); savePrefs(); };
  for (const [index,key] of ['before','after'].entries()) {
    const group = $('spacingSelect').querySelectorAll('optgroup')[index];
    for (const n of [0,0.25,0.5,1,1.5,2]) group.append(new Option((index ? '段后 ' : '段前 ')+n+' 字', key+':'+n));
  }
  $('fzVal').value = prefs.fz;

  // 手机抽屉
  const rail = $('rail');
  const scrim = $('scrim');
  const docStatus = $('saveState').parentElement;
  const narrowDesk = matchMedia('(max-width: 860px)');
  function placeDocStatus() {
    const inStage = $('deskApp').classList.contains('focus') || (narrowDesk.matches && !rail.classList.contains('open'));
    const footer = $(inStage ? 'stageFooter' : 'railFooter');
    if (docStatus.parentElement !== footer) footer.append(docStatus);
  }
  const statusPlacement = new MutationObserver(placeDocStatus);
  for (const el of [rail, $('deskApp')]) statusPlacement.observe(el, {attributes: true, attributeFilter: ['class']});
  narrowDesk.addEventListener('change', placeDocStatus);
  placeDocStatus();
  $('openRailBtn').addEventListener('click', () => { rail.classList.add('open'); scrim.classList.add('show'); });
  scrim.addEventListener('click', closeRail);
  matchMedia('(max-width: 860px)').addEventListener('change', ev => { if (!ev.matches) closeRail(); });

  // 键盘
  document.addEventListener('keydown', ev => {
    if (openingPath) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') ev.preventDefault();
      return;
    }
    if (ev.isComposing) return;
    if (ev.key === 'Escape') {
      document.querySelectorAll('dialog[open]').forEach(d => d.close());
      if ($('deskApp').classList.contains('focus')) leaveFocus();
      $('aaPanel').classList.remove('open');
      hideSelPop();
      closeRail();
    }

    const mod = ev.ctrlKey || ev.metaKey;
    if (!mod) return;
    if (ev.target && ev.target.closest && ev.target.closest('input,textarea')) return;

    const k = ev.key.toLowerCase();
    if (k === 'z') { ev.preventDefault(); ev.shiftKey ? redo() : undo(); }
    else if (k === 'y') { ev.preventDefault(); redo(); }
    else if (k === 'f') { ev.preventDefault(); openFind(); }
    else if (k === 'k') { ev.preventDefault(); openSearch(); }
  });

  let deferredRoute = false;
  window.addEventListener('hashchange', () => {
    if (manuscriptBusy.open) deferredRoute = true;
    else route();
  });
  manuscriptBusy.addEventListener('close', () => {
    if (!deferredRoute || manuscriptBusy.open) return;
    deferredRoute = false;
    route();
  });

  // A local draft already exists. A last bounded write still requires the original revision.
  window.addEventListener('beforeunload', ev => {
    if (pendingReading) { ev.preventDefault(); ev.returnValue = ''; }
    for (const [p, entry] of pendingSaves) {
      if (!entry.protectedDraft) { ev.preventDefault(); ev.returnValue = ''; }
      if (!entry.data.revision) continue;
      fetch('/api/doc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ p, md: entry.md, revision: entry.data.revision }),
        keepalive: true
      }).catch(() => {});
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
}

function closeRail() {
  $('rail').classList.remove('open');
  $('scrim').classList.remove('show');
}

function leaveFocus() {
  $('deskApp').classList.remove('focus');
  if (document.fullscreenElement === document.documentElement) document.exitFullscreen().catch(() => {});
  docEl.focus({ preventScroll: true });
  requestAnimationFrame(positionDocGrips);
}

/* ═══════════════ 启动 ═══════════════ */
async function init() {
  const brand = document.querySelector('#home .home-brand');
  for (const slot of document.querySelectorAll('.shared-brand')) slot.replaceWith(brand.cloneNode(true));
  bindAvatars();
  for (const id of ['deskPapers','selectionPapers']) $(id).replaceChildren(...PaperInk.palettes.map(PaperInk.swatch));
  applyPrefs();
  bind();
  const formatGroups = [...$('fmtBar').children].filter(el => el.classList.contains('fmt-group'));
  let formatLayout = '';
  const formatResize = new ResizeObserver(([entry]) => {
    const width = entry.contentRect.width;
    if (!width) return;
    const layout = width >= 1360 ? 'full' : width >= 800 ? 'compact' : 'small';
    if (layout === formatLayout) return;
    formatLayout = layout;
    const menu = $('formatExtra');
    if (menu.matches(':popover-open')) menu.hidePopover();
    menu.toggleAttribute('popover', layout !== 'full');
    $('formatOverflow').hidden = layout === 'full';
    formatGroups.forEach(group => {
      const overflow = layout === 'small' || (layout === 'compact' && group.hasAttribute('data-compact-menu'));
      if (overflow) menu.append(group);
      else $('fmtBar').insertBefore(group, $('formatOverflow'));
    });
  });
  formatResize.observe(document.querySelector('.stage'));
  bindHomeWidth();
  let homeLayoutFrame;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(homeLayoutFrame);
    homeLayoutFrame = requestAnimationFrame(() => layoutHomeWidth());
  });

  try {
    await refreshTree();
  } catch (err) {
    toast('读不到书房：' + err.message);
  }

  fontAvailability = loadFontAvailability();   // 不 await，字体装没装不影响打开文档

  // 纸张宽度会随滚动条 / 窗口变，虚线手柄得跟着正文栏走
  if (window.ResizeObserver) {    const ro = new ResizeObserver(() => positionDocGrips());
    ro.observe($('paper'));
    ro.observe($('doc'));
  }
  let gripResizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(gripResizeTimer);
    gripResizeTimer = setTimeout(positionDocGrips, 120);
  });

  try {
    const status = await api('GET', '/api/status');
    draftPrefix = 'writing-desk-public:draft:' + status.root + ':';
    if (localDrafts().length) toast('有本机未确认保存的草稿，可在书房菜单中找回');
  } catch { /* The editor keeps pending text when local storage is unavailable. */ }
  await route();
}

init();
