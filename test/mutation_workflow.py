"""运行：python -X utf8 test/mutation_workflow.py（隔离 Edge 与临时磁盘稿）。"""
import os
import socket
import subprocess
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import quote
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright


@contextmanager
def instance(api, root):
    with socket.socket() as reservation:
        reservation.bind(('127.0.0.1', 0))
        port = reservation.getsockname()[1]
    assert port not in (7717, 7751)
    base = f'http://127.0.0.1:{port}'
    env = dict(os.environ, HOST='127.0.0.1', PORT=str(port), WRITING_ROOT=str(root), PASS='')
    proc = subprocess.Popen(['node', 'server.js'], env=env, cwd=Path(__file__).resolve().parents[1])
    try:
        for attempt in range(60):
            assert proc.poll() is None
            try:
                status = api.get(base + '/api/status', timeout=500).json()
            except Exception:
                if attempt == 59:
                    raise
                time.sleep(.1)
                continue
            assert status['root'] == str(root) and status['version'] == 'v34'
            break
        yield base
    finally:
        proc.terminate()
        proc.wait()


def document(api, base, path):
    return api.get(base + '/api/doc', params={'p': path}).json()


def create_manuscripts(api, base, book):
    first = api.post(base + '/api/work', data={'name': book}).json()['p']
    paths = [first] + [api.post(base + '/api/chapter', data={'work': book, 'force': True}).json()['p'] for _ in range(2)]
    paths.append(f'works/{book}/人物.md')
    originals = {}
    for index, path in enumerate(paths):
        original = f'# 标题{index}\n\n  沈澜  开头{index}。  \n\n中段{index}。\n\n结尾{index}。\n\n\n'
        revision = document(api, base, path).get('revision')
        assert api.put(base + '/api/doc', data={'p': path, 'md': original, 'revision': revision}).ok
        originals[path] = original.encode()
    return paths, originals


def open_doc(page, base, path):
    page.goto(base + '/#/doc/' + quote(path, safe=''))
    ready(page, path)


def ready(page, path):
    page.wait_for_function("path=>document.querySelector('#desk.on #doc')?.closest('article').dataset.path===path && state.current.p===path", arg=path)


def append_text(page, marker, addition):
    page.locator('#doc p').get_by_text(marker, exact=True).evaluate("""element=>{
        element.closest('[contenteditable]').focus();
        getSelection().selectAllChildren(element); getSelection().collapseToEnd();
    }""")
    page.keyboard.insert_text(addition)
    page.keyboard.press('Control+s')
    page.wait_for_function("!state.dirty && !state.saving && document.querySelector('#saveState').textContent.startsWith('已保存')")


def check_disk(root, expected):
    for path, content in expected.items():
        assert (root / path).read_bytes() == content, path


def replace_status_case(page, base, root):
    paths, original = create_manuscripts(page.request, base, '替换状态')
    path = paths[0]
    typed = original[path].replace('中段0。'.encode(), '中段0。刚输入。'.encode())
    final = typed.replace('沈澜'.encode(), '新名'.encode())
    open_doc(page, base, path)
    page.locator('#doc p').get_by_text('中段0。', exact=True).evaluate("""e=>{
        e.closest('[contenteditable]').focus();
        getSelection().selectAllChildren(e); getSelection().collapseToEnd();
    }""")
    page.keyboard.insert_text('刚输入。')
    page.keyboard.press('Control+f')
    page.locator('#findInput').fill('沈澜')
    page.locator('#replaceInput').fill('新名')
    page.locator('[name=findScope][value=doc]').check()
    held = []
    url = base + '/api/replace'
    page.route(url, lambda route: held.append(route))
    page.locator('#findRun').click()
    expect(page.locator('#manuscriptBusy')).to_be_visible()
    for _ in range(80):
        if held:
            break
        page.wait_for_timeout(25)
    assert held and held[0].request.post_data_json['find'] == '沈澜'
    expect(page.locator('#saveState')).to_contain_text('正在替换')
    assert (root / path).read_bytes() == typed
    held[0].abort('connectionreset')
    expect(page.locator('#saveState')).to_have_text('替换未确认')
    page.unroute(url)
    page.locator('#findRun').click()
    expect(page.locator('#findDialog')).not_to_be_visible()
    expect(page.locator('#saveState')).to_contain_text('已保存')
    check_disk(root, {**original, path: final})


def editor_cases(page, base, root, navigate):
    api = page.request
    book = '切章组' if navigate else '续写组'
    paths, expected = create_manuscripts(api, base, book)
    first, second, third, person = paths
    page.goto('about:blank')
    open_doc(page, base, second)
    page.locator('#railCurrent').click()
    page.keyboard.press('Control+f')
    page.locator('#findInput').fill('沈澜')
    page.locator('#replaceInput').fill('新名')
    page.locator('[name=findScope][value=selected]').check()
    page.locator('#findChapters input').first.check()
    selected = page.locator('#findChapters input:checked').evaluate_all('els=>els.map(el=>el.value)')
    assert selected == paths[:2]
    held = []
    def hold(route):
        if not held and route.request.url.endswith(quote(second, safe='')):
            held.append((route, route.fetch()))
        else:
            route.continue_()
    page.route('**/api/doc?*', hold)
    page.locator('#findRun').click()
    for _ in range(80):
        if held:
            break
        page.wait_for_timeout(50)
    assert held
    expect(page.locator('#manuscriptBusy')).to_be_visible()
    expect(page.locator('#saveState')).to_contain_text('正在替换')
    page.keyboard.press('Escape')
    page.keyboard.insert_text('不可编辑时的按键')
    expect(page.locator('#manuscriptBusy')).to_be_visible()
    assert '不可编辑时的按键' not in page.locator('#doc').text_content()
    if navigate:
        page.evaluate("path=>location.hash='#/doc/'+encodeURIComponent(path)", third)
    held[0][0].fulfill(response=held[0][1])
    page.locator('#manuscriptBusy').wait_for(state='hidden')
    page.unroute('**/api/doc?*', hold)
    for path in selected:
        expected[path] = expected[path].replace('沈澜'.encode(), '新名'.encode())
    check_disk(root, expected)
    target, index = (third, 2) if navigate else (second, 1)
    ready(page, target)
    expect(page.locator('#docTitle')).to_have_text(f'标题{index}')
    expect(page.locator('#doc p').first).to_have_text(('沈澜' if navigate else '新名') + f' 开头{index}。')
    for prefix, addition in [('中段', '新写甲。'), ('结尾', '新写乙。')]:
        marker = f'{prefix}{index}。'
        append_text(page, marker, addition)
        expected[target] = expected[target].replace(marker.encode(), (marker + addition).encode())
        check_disk(root, expected)
    page.reload()
    ready(page, target)
    assert all(text in page.locator('#doc').text_content() for text in ('新写甲。', '新写乙。'))
    open_doc(page, base, second)
    expect(page.locator('#doc p').first).to_contain_text('新名')
    page.locator('#docTitle').dblclick()
    page.locator('#renameInput').fill('灯室改题')
    page.locator('#renameRun').click()
    expect(page.locator('#docTitle')).to_have_text('灯室改题')
    page.locator('.chapter[data-p="' + second + '"]').click(button='right')
    page.locator('#ctxMenu').get_by_text('下移一章').click()
    ready(page, third)
    page.locator('#manuscriptBusy').wait_for(state='hidden')
    expected[third], expected[second] = expected[second].replace('标题1'.encode(), '灯室改题'.encode()), expected[third]
    expect(page.locator('#docTitle')).to_have_text('灯室改题')
    assert page.evaluate('state.current.revision') == document(api, base, third)['revision']
    marker = '中段1。' if navigate else '中段1。新写甲。'
    append_text(page, marker, '排序后。')
    expected[third] = expected[third].replace(marker.encode(), (marker + '排序后。').encode())
    check_disk(root, expected)
    print('PASS:', book, '选章范围、延迟回读、续写、重开、改名和排序')


def trash_cases(page, base, root, evidence):
    api = page.request
    book = '完整书名'
    paths, original = create_manuscripts(api, base, book)
    date = '2026-11-18'
    diary = api.post(base + '/api/diary', data={'date': date}).json()['p']
    original[diary] = (root / diary).read_bytes()
    assert api.delete(base + '/api/doc', data={'p': diary, 'revision': document(api, base, diary)['revision']}).ok
    assert api.delete(base + '/api/work', data={'name': book}).ok
    archive = root / api.post(base + '/api/backup', data={}).json()['file']
    for legacy in (False, True):
        dest = evidence / ('旧ZIP' if legacy else '新ZIP')
        dest.mkdir()
        with ZipFile(archive) as backup:
            assert len([name for name in backup.namelist() if name.endswith('/.meta.json')]) == 2
            for name in backup.namelist():
                assert (dest / name).resolve().is_relative_to(dest)
                if legacy and name.endswith('/.meta.json'):
                    continue
                backup.extract(name, dest)
        if legacy:
            unknown = dest / '.trash' / 'orphan' / '01 旧章.md'
            unknown.parent.mkdir(parents=True)
            unknown.write_bytes('不能猜属于哪部书。'.encode())
        with instance(api, dest) as opened:
            page.goto(opened)
            page.locator('#moreBtn').click()
            page.locator('[data-act=trash]').click()
            restores = page.locator('#trashList [data-restore]')
            count = 5 if legacy else 2
            for left in range(count, 0, -1):
                expect(restores).to_have_count(left)
                restores.first.click()
            expect(restores).to_have_count(0)
            if legacy:
                expect(page.locator('#trashList')).to_contain_text('旧备份缺少原位置')
                item = api.get(opened + '/api/trash').json()['items'][0]
                assert item['manual'] and not api.post(opened + '/api/trash/restore', data={'id': item['id']}).ok
                assert unknown.read_bytes() == '不能猜属于哪部书。'.encode()
            check_disk(dest, original)
            tree = api.get(opened + '/api/tree').json()
            work = next(item for item in tree['works'] if item['name'] == book)
            assert [doc['p'] for doc in work['docs']] == paths[:3] and work['materials'][0]['p'] == paths[3]
            assert any(doc['p'] == diary for doc in tree['diary'])
            for path in paths + [diary]:
                open_doc(page, opened, path)
                assert document(api, opened, path)['md'].encode() == original[path]
        print('PASS:', dest.name, '目录、在册章数、人物、日记和全部原字节')


def main():
    evidence = Path(tempfile.mkdtemp(prefix='writing-desk-fixes-'))
    root = evidence / '样稿'
    root.mkdir()
    print('证据目录:', evidence, flush=True)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='msedge')
        context = browser.new_context(viewport={'width': 1600, 'height': 900})
        page = context.new_page()
        page.set_default_timeout(8000)
        page.on('dialog', lambda dialog: dialog.accept())
        errors = []
        page.on('pageerror', lambda err: errors.append(str(err)))
        with instance(page.request, root) as base:
            replace_status_case(page, base, root)
            for navigate in (False, True):
                editor_cases(page, base, root, navigate)
            trash_cases(page, base, root, evidence)
        assert not errors, errors
        browser.close()


if __name__ == '__main__':
    main()
