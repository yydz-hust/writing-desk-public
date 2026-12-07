'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');

const port = Number(process.env.PORT || 7720);
const host = '127.0.0.1';
const root = path.resolve(process.env.WRITING_ROOT || path.join(os.homedir(), '写作台公开版稿件'));
const diary = path.join(root, 'diary');
const books = path.join(root, 'books');
fs.mkdirSync(diary, { recursive: true });
fs.mkdirSync(books, { recursive: true });

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const bookId = new RegExp('^' + uuid + '$');
const docId = new RegExp('^(diary/\\d{4}-\\d{2}-\\d{2}|books/' + uuid + '/[0-9]{6})$');
const revision = data => createHash('sha256').update(data).digest('hex');
const read = file => fs.readFileSync(file, 'utf8');
function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function dateValid(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}
function title(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 120 || /[\r\n]/.test(value)) fail(400, '标题须为 1 至 120 个字符。');
  return value.trim();
}
function fileFor(id) {
  if (typeof id !== 'string' || !docId.test(id)) fail(400, '稿件编号无效。');
  return path.join(root, id + '.md');
}
function unpack(id, raw) {
  const end = raw.indexOf('\n');
  const heading = end < 0 ? raw : raw.slice(0, end);
  return { id, title: heading.replace(/^# /, '').trimEnd(), body: end < 0 ? '' : raw.slice(end + 1).replace(/^\r?\n/, ''), revision: revision(raw) };
}
function catalog() {
  const dates = fs.readdirSync(diary).filter(f => f.endsWith('.md') && dateValid(f.slice(0,-3))).sort().reverse().map(f => f.slice(0,-3));
  const works = fs.readdirSync(books, {withFileTypes:true}).filter(e => e.isDirectory() && bookId.test(e.name)).map(e => {
    const dir = path.join(books, e.name);
    const chapters = fs.readdirSync(dir).filter(f => /^[0-9]{6}\.md$/.test(f)).sort().map(f => {
      const file = path.join(dir, f);
      return { id: 'books/' + e.name + '/' + f.slice(0,-3), title: unpack('', read(file)).title };
    });
    return { id:e.name, title:read(path.join(dir,'title.txt')), chapters };
  }).sort((a,b) => a.title.localeCompare(b.title,'zh'));
  return { dates, works };
}
async function payload(req) {
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8*1024*1024) fail(413, '单篇超过 8 MB，请分章保存。');
    parts.push(chunk);
  }
  try { const obj = JSON.parse(Buffer.concat(parts)); if (obj && typeof obj === 'object') return obj; } catch {}
  fail(400, '请求格式无效。');
}
const assets = new Map([['/', ['index.html','text/html']], ['/app.js',['app.js','text/javascript']], ['/style.css',['style.css','text/css']]]);
const server = http.createServer(async (req,res) => {
  function reply(status, data) {
    res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
    res.end(JSON.stringify(data));
  }
  try {
    const address = host + ':' + server.address().port;
    if (req.headers.host !== address || (req.headers.origin && req.headers.origin !== 'http://' + address)) fail(403, '仅接受本机书房请求。');
    const url = new URL(req.url, 'http://' + address);
    const route = url.pathname;
    if (assets.has(route) && req.method === 'GET') {
      const [file,type] = assets.get(route);
      res.writeHead(200, {'Content-Type':type+'; charset=utf-8','X-Content-Type-Options':'nosniff'});
      return res.end(read(path.join(__dirname,'public',file)));
    }
    if (req.method === 'GET' && route === '/api/library') return reply(200,catalog());
    if (req.method === 'GET' && route === '/api/document') {
      const id = url.searchParams.get('id');
      return reply(200,unpack(id,read(fileFor(id))));
    }
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') fail(404, '路径无效。');
    const v = await payload(req);
    if (route === '/api/book') {
      const name = title(v.title), id = randomUUID(), dir = path.join(books,id);
      fs.mkdirSync(dir);
      try { fs.writeFileSync(path.join(dir,'title.txt'),name); } catch (err) { fs.rmdirSync(dir); throw err; }
      return reply(201,{id});
    }
    if (route === '/api/diary' || route === '/api/chapter') {
      let id, name;
      if (route === '/api/diary') {
        if (!dateValid(v.date)) fail(400,'请选择有效日期。');
        id = 'diary/' + v.date; name = v.date;
        if (fs.existsSync(fileFor(id))) return reply(200,unpack(id,read(fileFor(id))));
      } else {
        if (!bookId.test(v.book) || !fs.existsSync(path.join(books,v.book,'title.txt'))) fail(404,'作品不存在。');
        const chapters = fs.readdirSync(path.join(books,v.book)).filter(f=>/^[0-9]{6}\.md$/.test(f)).sort();
        const next = Number(chapters.at(-1)?.slice(0,6) || 0) + 1;
        if (next > 999999) fail(400,'章节数已达上限。');
        id = 'books/'+v.book+'/'+String(next).padStart(6,'0'); name = title(v.title);
      }
      const raw = '# '+name+'\n\n';
      fs.writeFileSync(fileFor(id),raw,{flag:'wx'});
      return reply(201,unpack(id,raw));
    }
    if (route === '/api/save') {
      const file = fileFor(v.id), old = read(file);
      if (revision(old) !== v.revision) fail(409,'这篇稿件已在别处修改。请先下载当前草稿，再刷新核对。');
      if (typeof v.body !== 'string') fail(400,'正文格式无效。');
      const raw = '# '+title(v.title)+'\n\n'+v.body, tmp = file+'.'+randomUUID()+'.tmp';
      try { fs.writeFileSync(tmp,raw,{flag:'wx'}); fs.renameSync(tmp,file); }
      finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
      return reply(200,{revision:revision(raw)});
    }
    fail(404,'路径无效。');
  } catch (err) {
    reply(err.status || (err.code==='ENOENT'?404:500),{error:err.status?err.message:err.code==='ENOENT'?'稿件不存在。':'读写失败，请检查磁盘和目录权限。'});
  }
});
server.listen(port,host,()=>console.log('写作台 http://'+host+':'+server.address().port+'\n稿件目录 '+root));
