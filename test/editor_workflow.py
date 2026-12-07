"""隔离浏览器回归：python test/editor_workflow.py（Python Playwright 与本机 Edge）。"""
from io import BytesIO
import os
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import quote
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright


def select_format(page, control, value):
    field = page.locator('#' + control)
    if not field.is_visible():
        page.locator('#formatOverflow').click()
    # 原生下拉框在按下指针时保存正文选区。
    field.dispatch_event('pointerdown')
    field.select_option(value)


def run(page, base, root):
    api = page.request
    assert Path(api.get(base + '/api/status').json()['root']) == root
    work = api.post(base + '/api/work', data={'name': '写作回归'}).json()
    path = work['p']
    params = {'p': path}

    def document():
        return api.get(base + '/api/doc', params=params).json()

    # 交替写入可区分的版本，后面验证异步预览与实际恢复的正文一致。
    for body in ['初稿', '二稿', '段落一。\n\n' + ('长段正文。' * 60 + '\n\n') * 18 + '最后一段。']:
        saved = api.put(base + '/api/doc', data={
            'p': path, 'md': '# 第一章\n\n' + body + '\n', 'revision': document()['revision']
        })
        assert saved.ok
    page.goto(base)
    ribbon = page.locator('#resumeBook')
    expect(ribbon).to_have_text('打开《写作回归》 →')
    cover = page.locator('.work-feature .work-cover')
    toggle = page.get_by_role('checkbox', name='显示首页书皮')
    expect(cover).to_be_hidden()
    page.locator('#moreBtn').click()
    toggle.check()
    expect(cover).to_be_visible()
    page.reload()
    expect(cover).to_be_visible()
    page.locator('.jacket-menu-btn').focus()
    page.locator('.jacket-menu-btn').click()
    page.locator('#jacketMenu [data-jacket]').click()
    page.locator('#coverChoices button').first.click()
    page.locator('#moreBtn').click()
    toggle.uncheck()
    page.reload()
    expect(cover).to_be_hidden()
    expect(page.locator('.jacket-menu-btn')).to_be_hidden()
    ribbon.click()
    expect(page.locator('#docTitle')).to_have_text('第一章')
    expect(page.locator('#fmtBar')).to_be_hidden()
    page.locator('#fmtToggle').click()
    page.locator('#pinFormat').click()
    expect(page.locator('#pinFormat')).to_have_attribute('aria-pressed', 'true')
    editor = page.locator('#doc')
    last = editor.get_by_text('最后一段。', exact=True)
    last.evaluate("e=>{e.parentElement.focus();getSelection().selectAllChildren(e)}")
    select_format(page, 'fontSelect', 'kai')
    select_format(page, 'alignSelect', 'center')
    select_format(page, 'fzVal', '14')
    select_format(page, 'lineSelect', '1.25')
    editor.press('Control+a')
    for field in ['fontSelect', 'alignSelect', 'fzVal', 'lineSelect']:
        expect(page.locator('#' + field)).to_have_value('mixed')
    expect(page.locator('#lineCaption')).to_have_text('行距 · 混合')
    for field, value in [('fontSelect','song'), ('alignSelect','left'), ('fzVal','18'), ('lineSelect','1.5')]:
        select_format(page, field, value)
    last = editor.locator('p').filter(has_text='最后一段。')
    expect(last).to_have_attribute('data-align','left')
    expect(last).to_have_attribute('data-line','1.5')
    expect(page.locator('#lineCaption')).to_have_text('行距 1.5')
    assert 'WritingDesk-song' in last.locator('span').last.evaluate('e=>getComputedStyle(e).fontFamily')
    select_format(page, 'listSelect', 'ol')
    expect(editor.locator('ol li').first).to_contain_text('段落一。')
    editor.press('Control+z')
    expect(editor.locator('ol')).to_have_count(0)
    editor.press('Control+Shift+z')
    expect(editor.locator('ol li').first).to_contain_text('段落一。')

    paper = page.locator('#paper')
    editor.press('Control+End')
    y = paper.evaluate('e=>e.scrollTop')
    assert y > 500
    page.locator('#deskMore').click()
    page.locator('#srcBtn').click()
    expect(page.locator('#srcView')).to_be_visible()
    page.locator('#deskMore').click()
    page.locator('#srcBtn').click()
    assert abs(paper.evaluate('e=>e.scrollTop') - y) < 2

    editor.press('Control+s')
    page.wait_for_function('!state.dirty && !state.saving')
    page.locator('#deskMore').click()
    page.locator('#histBtn').click()
    entries = page.locator('#histList .hist-item')
    first, second = entries.nth(0), entries.nth(1)
    later_version = second.get_attribute('data-v')
    wanted = api.get(base + '/api/version', params={'p': path,'v':later_version}).json()['md']
    held = []

    def delay_first(route):
        if not held:
            held.append(route)
        else:
            route.continue_()

    page.route('**/api/version?*', delay_first)
    first.click()
    expect(page.locator('#histRestore')).to_be_disabled()
    second.click()
    expect(page.locator('#histRestore')).to_be_enabled()
    preview = page.locator('#histPreview').inner_text()
    with page.expect_response(lambda r: '/api/version?' in r.url):
        held[0].continue_()
    page.wait_for_load_state('networkidle')
    assert page.locator('#histPreview').inner_text() == preview
    page.locator('#histRestore').click()
    expect(page.locator('#histDialog')).not_to_be_visible()
    assert document()['md'] == wanted

    # 通过编辑器的粘贴入口写入，重开后再改另一段，以磁盘文件为准。
    editor.click()
    editor.press('Control+End')
    editor.press('Enter')
    poem = '　　月落在纸上'
    literal = '[作者手记](https://example.org/note)'
    href = 'https://example.org/source?a=1&b=(2)'

    def paste(mime, value):
        editor.evaluate("""(el, [mime, value]) => {
          const data = new DataTransfer();
          data.setData(mime, value);
          el.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true}));
        }""", [mime, value])

    paste('text/plain', poem + '\\n' + literal)
    editor.press('End')
    editor.press('Enter')
    paste('text/html', '<a href="' + href.replace('&', '&amp;') + '"><strong>原始</strong>访谈</a>')

    def save():
        editor.press('Control+s')
        page.wait_for_function('!state.dirty && !state.saving')
        return (root / path).read_text(encoding='utf-8')

    for cycle in range(2):
        md = save()
        assert poem in md and literal in md
        page.reload()
        link = editor.locator('a')
        expect(link).to_have_count(1)
        expect(link).to_have_attribute('href', href)
        expect(link).to_have_text('原始访谈')
        assert poem in editor.text_content() and literal in editor.text_content()
        if cycle == 0:
            editor.press('Control+Home')
            page.keyboard.insert_text('再改一处。')

    # 拦截外部导航，只验证编辑器允许用 Ctrl+单击打开所存的准确地址。
    page.context.route('https://example.org/**', lambda route: route.fulfill(body='ok'))
    with page.context.expect_page() as opened:
        link.click(modifiers=['Control'])
    opened.value.wait_for_load_state()
    assert opened.value.url == href
    opened.value.close()

    def export(fmt):
        response = api.get(base + '/api/export', params={**params, 'format':fmt}, timeout=90000)
        assert response.ok, response.status
        return response.body()

    for fmt in ['md', 'txt', 'html']:
        contents = export(fmt).decode('utf-8')
        assert poem in contents and literal in contents
        if fmt == 'html':
            assert ('href="' + href.replace('&', '&amp;') + '"') in contents
    with ZipFile(BytesIO(export('docx'))) as archive:
        ns = {'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
              'r':'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
        document_xml = ET.fromstring(archive.read('word/document.xml'))
        relationships = ET.fromstring(archive.read('word/_rels/document.xml.rels'))
        link_ids = {rel.get('Id') for rel in relationships
                    if rel.get('Target') == href and rel.get('TargetMode') == 'External'}
        labels = [el for el in document_xml.findall('.//w:hyperlink', ns)
                  if el.get('{'+ns['r']+'}id') in link_ids]
        assert ''.join(''.join(el.itertext()) for el in labels) == '原始访谈'
        assert poem in ''.join(document_xml.itertext())



def opened(tab, path):
    tab.wait_for_function("p=>document.querySelector('#desk.on #doc')?.closest('article').dataset.path===p", arg=path)


def manuscript_regressions(page, base, root):
    api = page.request
    assert Path(api.get(base + '/api/status').json()['root']) == root
    book = '保稿复验'
    first = api.post(base + '/api/work', data={'name': book}).json()['p']
    second = api.post(base + '/api/chapter', data={'work': book, 'force': True}).json()['p']
    original = '# 潮门\n\n  甲  乙。  \n\n' + ('潮声。' * 60 + '\n\n') * 30 + '归舟。\n'
    rich = '# 灯室\n\n**<span style="font-family:KaiTi">林岑归来。</span>**\n'
    for path, md in [(first, original), (second, rich)]:
        revision = api.get(base + '/api/doc', params={'p': path}).json()['revision']
        assert api.put(base + '/api/doc', data={'p': path, 'md': md, 'revision': revision}).ok

    def end_of(paragraph):
        paragraph.evaluate("""e=>{e.closest('[contenteditable]').focus();
          getSelection().selectAllChildren(e);getSelection().collapseToEnd()}""")

    def saved():
        page.keyboard.press('Control+s')
        page.wait_for_function('!state.dirty && !state.saving')

    page.goto(base + '/#/doc/' + quote(first, safe=''))
    opened(page, first)
    end_of(page.locator('#doc p').nth(-2))
    page.keyboard.press('Enter')
    page.keyboard.press('Enter')
    saved()
    expected = original + '\n\n\n\n'
    assert (root / first).read_bytes() == expected.encode()
    page.reload()
    opened(page, first)
    assert page.locator('#doc p').first.inner_text() == '  甲  乙。  '
    assert page.locator('#doc p').all_inner_texts()[-3:] == ['\n'] * 3

    page.locator('#railCurrent').click()
    paper = page.locator('#paper')
    position = paper.evaluate('e=>{e.scrollTop=1800;return e.scrollTop}')
    assert position > 1000
    chapter = page.locator('#workList .chapter')
    chapter.nth(1).click()
    opened(page, second)
    chapter.first.click()
    opened(page, first)
    assert abs(paper.evaluate('e=>e.scrollTop') - position) < 3
    chapter.nth(1).click()
    opened(page, second)
    page.locator('#deskMore').click()
    page.locator('#toolBtn').click()
    page.locator('[data-tool=check]').click()
    expect(page.locator('#checkDialog')).to_be_visible()
    expect(page.locator('#checkList .check-item')).to_have_count(0)
    page.locator('#checkClose').click()

    end_of(page.locator('#doc p').first)
    page.keyboard.press('Control+a')
    page.wait_for_function("document.activeElement.id==='bookPages'")
    page.keyboard.press('Delete')
    saved()
    assert (root / first).read_bytes() == '# 潮门\n'.encode()
    page.keyboard.press('Control+z')
    saved()
    assert (root / first).read_bytes() == expected.encode()
    assert (root / second).read_bytes() == rich.encode()

    page.goto(base + '/#/doc/' + quote(second, safe=''))
    opened(page, second)
    end_of(page.locator('#doc p').first)
    page.keyboard.insert_text('新稿。')
    session = page.context.new_cdp_session(page)
    session.send('Input.imeSetComposition', {'text': 'lin', 'selectionStart': 3, 'selectionEnd': 3})
    page.wait_for_function('!state.saving && !state.dirty')
    assert '新稿。' in (root / second).read_text(encoding='utf8')
    assert 'lin' not in (root / second).read_text(encoding='utf8')
    expect(page.locator('#saveState')).to_have_text('选字中…')
    page.locator('#searchBtn').click()
    expect(page.locator('#searchDialog')).not_to_be_visible()
    expect(page.locator('#doc')).to_be_focused()
    assert 'lin' not in (root / second).read_text(encoding='utf8')
    session.send('Input.insertText', {'text': '林'})
    saved()
    confirmed = (root / second).read_bytes()
    # Some Windows IMEs return the reading before delivering a mouse click.
    # A selected formatted paragraph must survive declining that ambiguous edit.
    page.locator('#doc p').first.evaluate("e=>{e.parentElement.focus();getSelection().selectAllChildren(e)}")
    session.send('Input.imeSetComposition', {'text': 'lin', 'selectionStart': 3, 'selectionEnd': 3})
    session.send('Input.insertText', {'text': 'lin'})
    expect(page.locator('#readingDialog')).to_be_visible()
    expect(page.locator('#saveState')).to_have_text('拼音待确认')
    assert (root / second).read_bytes() == confirmed
    page.locator('#readingUndo').click()
    assert (root / second).read_bytes() == confirmed
    expect(page.locator('#doc p').first).to_contain_text('新稿。林')
    session.detach()
    assert '新稿。林' in (root / second).read_text(encoding='utf8')

    other = page.context.new_page()
    other.goto(base + '/#/doc/' + quote(second, safe=''))
    opened(other, second)
    end_of(other.locator('#doc p').first)
    other.keyboard.insert_text('甲稿。')
    other.keyboard.press('Control+s')
    other.wait_for_function('!state.saving && !state.dirty')
    other.close()
    page.locator('#focusBtn').click()
    end_of(page.locator('#doc p').first)
    page.keyboard.insert_text('乙稿。')
    page.keyboard.press('Control+s')
    expect(page.locator('#saveState')).to_contain_text('冲突')
    expect(page.locator('#saveState')).to_be_visible()
    assert '乙稿。' not in (root / second).read_text(encoding='utf8')
    assert '甲稿。' in (root / second).read_text(encoding='utf8')


def paste_and_change_font(page, base, root):
    path = page.request.post(base + '/api/diary', data={'date': '2026-12-03', 'force': True}).json()['p']
    page.goto(base + '/#/doc/' + quote(path, safe=''))
    opened(page, path)
    editor = page.locator('#doc')
    page.context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=base)
    session = page.context.new_cdp_session(page)
    editor.click()

    def paste(text):
        page.evaluate('(s)=>navigator.clipboard.writeText(s)', text)
        page.keyboard.press('Control+v')

    def select_piece(text):
        editor.evaluate("""(el, text) => {
          el.focus();
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let n;
          while ((n = walker.nextNode())) {
            const i = n.data.indexOf(text);
            if (i >= 0) { getSelection().setBaseAndExtent(n,i,n,i+text.length); return; }
          }
          throw Error('Missing passage');
        }""", text)

    def expect_saved():
        expect(page.locator('#saveState')).to_contain_text('已保存')
        page.wait_for_function('!state.dirty && !state.saving')
        return (root / path).read_text(encoding='utf8')

    paste('湖边。')
    for button, add, expected in [
        ('readingUndo', '山中一夜雨。', '湖边。山中一夜雨。'),
        ('readingKeep', '风入松。', '湖边。山中一夜雨。lin风入松。')
    ]:
        session.send('Input.imeSetComposition', {'text': 'lin', 'selectionStart': 3, 'selectionEnd': 3})
        paste(add)
        expect(page.locator('#readingDialog')).to_be_visible()
        page.locator('#' + button).click()
        assert expected in expect_saved()
    session.detach()

    # A Windows input service may send a start without a matching end.
    editor.dispatch_event('compositionstart', {'data': ''})
    select_piece('山中一夜雨')
    font = page.locator('#popFont')
    expect(font).to_be_visible()
    font.click()
    page.keyboard.press('Escape')
    font.select_option('kai')
    md = expect_saved()
    assert 'WritingDesk-kai' in md and '山中一夜雨' in md
    page.reload()
    opened(page, path)
    span = editor.locator('span').filter(has_text='山中一夜雨')
    expect(span).to_have_text('山中一夜雨')
    assert 'WritingDesk-kai' in span.evaluate('e=>getComputedStyle(e).fontFamily')
    expect(editor).to_contain_text('湖边。山中一夜雨。lin风入松。')


def multiline_ideas(page, base, root):
    assert Path(page.request.get(base + '/api/status').json()['root']) == root
    diary = root / 'diary/2026/2026-12-06.md'
    diary.parent.mkdir(parents=True, exist_ok=True)
    diary.write_text('# 试写\n\n窗前的对话。', encoding='utf-8')
    ideas = root / '灵感.md'
    old = '- 2026-12-01 08:10 先前的灵感\n  第二行\n\n- 对话提示\n'
    ideas.write_bytes(old.encode())
    page.goto(base + '/#/doc/' + quote(diary.relative_to(root).as_posix(), safe=''))

    def open_ideas():
        page.click('#deskMore')
        page.click('#toolBtn')
        page.click('[data-tool="idea"]')

    open_ideas()
    items = page.locator('#ideaList .idea-item')
    expect(items).to_have_count(1)
    assert '\n  第二行\n\n- 对话提示' in items.first.text_content()
    text = '新的一段\n\n  <灯下>\n- 2026-12-02 12:30 对话中的时间'
    page.fill('#ideaInput', text)
    page.click('#ideaAdd')
    expect(items).to_have_count(2)
    assert items.first.inner_text().endswith(text)
    page.click('#ideaClose')
    page.reload()
    open_ideas()
    expect(items).to_have_count(2)
    assert items.first.inner_text().endswith(text)
    assert ideas.read_bytes().startswith(old.encode())
    page.click('#ideaClose')


def main():
    with socket.socket() as reservation:
        reservation.bind(('127.0.0.1', 0))
        port = reservation.getsockname()[1]
    assert port not in (7717, 7751)
    base = f'http://127.0.0.1:{port}'
    root = Path(tempfile.mkdtemp(prefix='writing-desk-workflow-'))
    repo = Path(__file__).resolve().parents[1]
    env = dict(os.environ, HOST='127.0.0.1', PORT=str(port), WRITING_ROOT=str(root))
    process = subprocess.Popen(['node', 'server.js'], cwd=repo, env=env)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel='msedge')
            context = browser.new_context(viewport={'width': 1440, 'height': 850})
            page = context.new_page()
            for attempt in range(40):
                if process.poll() is not None:
                    raise RuntimeError(f'隔离服务未能启动，请检查 {port} 端口')
                try:
                    if page.request.get(base + '/api/status', timeout=1000).ok:
                        break
                except Exception:
                    if attempt == 39:
                        raise
                    time.sleep(.1)
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            run(page, base, root)
            paste_and_change_font(page, base, root)
            manuscript_regressions(page, base, root)
            with browser.new_context() as ideas_context:
                ideas_page = ideas_context.new_page()
                ideas_page.on('pageerror', lambda error: errors.append(str(error)))
                multiline_ideas(ideas_page, base, root)
            assert not errors, errors
            browser.close()
            print('PASS: mixed formats, list, undo/redo, scroll, restore, whitespace, links, proofreading, book undo, composition and focus conflicts')
    finally:
        if process.poll() is None:
            process.terminate()
        process.wait()


if __name__ == '__main__':
    main()
