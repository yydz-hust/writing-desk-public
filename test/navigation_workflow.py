"""隔离 Edge 回归。运行 python -X utf8 test/navigation_workflow.py。"""
import tempfile
from pathlib import Path
from urllib.parse import quote

from playwright.sync_api import expect, sync_playwright

from mutation_workflow import append_text, check_disk, instance, open_doc, ready


BOOK = '切章时序'
A, B, C = [f'works/{BOOK}/{name}.md' for name in ['01 灯室', '02 灯室', '03 港口']]
ORIGINAL = {
    A: '# 灯室\n\n甲首。  \n\n' + ('海上起雾。' * 30 + '\n\n') * 36 + '甲末。\n',
    B: '# 灯室\n\n　乙首。\n\n乙末。\n',
    C: '# 港口\n\n丙首。\n\n丙末。\n',
}


def chapter(page, path):
    return page.locator('#workList .chapter[data-p="' + path + '"]')


def arrival_cases(page, base, root, outcome):
    expected = ORIGINAL.copy()
    for path, md in expected.items():
        (root / path).write_bytes(md.encode())
    open_doc(page, base, A)
    page.locator('#railCurrent').click()
    # A is long enough that B is outside the background preload margin.
    old_text = page.locator('#doc p').first.bounding_box()
    writes = []
    page.on('request', lambda req: writes.append(req.post_data_json) if req.method == 'PUT' else None)
    url = base + '/api/doc?p=' + quote(B, safe='')
    held = []

    def first_response(route):
        if held:
            route.continue_()
        else:
            held.append((route, route.fetch()))

    page.route(url, first_response)
    chapter(page, B).click()
    for _ in range(100):
        if held:
            break
        page.wait_for_timeout(20)
    assert held and held[0][1].json()['md'] == ORIGINAL[B]
    expect(chapter(page, B)).to_have_class('chapter active')
    expect(page.locator('#saveState')).to_contain_text('正在打开')
    # Click the same screen pixel that accepted typing in v137.
    page.mouse.click(old_text['x'] + 20, old_text['y'] + 5)
    page.keyboard.insert_text('不应写入旧章。')
    page.keyboard.press('Control+s')
    page.keyboard.press('Control+z')
    page.wait_for_timeout(1000)
    assert not writes
    assert not page.evaluate('pendingSaves.size || localDrafts().length')
    check_disk(root, {p: md.encode() for p, md in expected.items()})
    route, response = held[0]
    if outcome == 'open-target':
        route.fulfill(response=response)
        target, end = B, '乙末。'
    elif outcome == 'return':
        # Selecting the still-displayed old path must cancel the pending open.
        chapter(page, A).click()
        expect(page.locator('#saveState')).to_contain_text('已保存')
        route.abort('connectionreset')
        target, end = A, '甲末。'
    else:
        chapter(page, C).click()
        ready(page, C)
        chapter(page, B).click()
        ready(page, B)
        append_text(page, '乙末。', '已确认的新句。')
        expected[B] = expected[B].replace('乙末。', '乙末。已确认的新句。')
        assert (root / B).read_bytes() == expected[B].encode()
        if outcome == 'stale-success':
            route.fulfill(response=response)
        else:
            route.abort('connectionreset')
        target, end = B, '乙末。已确认的新句。'
    page.wait_for_load_state('networkidle')
    ready(page, target)
    expect(chapter(page, target)).to_have_class('chapter active')
    expect(page.locator('#doc p').filter(has_text=end)).to_have_count(1)
    append_text(page, end, '还能继续写。')
    expected[target] = expected[target].replace(end, end + '还能继续写。')
    check_disk(root, {p: md.encode() for p, md in expected.items()})
    page.reload()
    ready(page, target)
    expect(page.locator('#doc')).to_contain_text('还能继续写。')


def main():
    evidence = Path(tempfile.mkdtemp(prefix='writing-desk-navigation-'))
    print('证据目录:', evidence, flush=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge')
        for outcome in ['open-target', 'stale-success', 'stale-error', 'return']:
            root = evidence / outcome
            root.mkdir()
            with browser.new_context(viewport={'width': 1440, 'height': 850}) as context:
                page = context.new_page()
                page.set_default_timeout(7000)
                with instance(page.request, root) as base:
                    (root / A).parent.mkdir(parents=True)
                    arrival_cases(page, base, root, outcome)
                print('PASS:', outcome)
        browser.close()


if __name__ == '__main__':
    main()
