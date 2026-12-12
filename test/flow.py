# Walkthrough of the Areas / Look flow: what-next line, new area steps, bare-earth-only loading,
# Add trees, Remove trees, colours and reset (fake DGT).
import asyncio, json, sys
from playwright.async_api import async_playwright
Q = '?global=/fake/global/{z}/{x}/{y}.png&mapurl=/fake/map/{z}/{x}/{y}.png&saturl=/fake/sat/{z}/{x}/{y}.png&geocoder=/fake/geo&photon=/fake/photon&overpass=/fake/overpass'
SH = '/tmp/shots/'

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
        pg = await b.new_page(viewport={'width': 1300, 'height': 820})
        logs = []
        pg.on('console', lambda m: logs.append(f'{m.type}: {m.text}') if m.type in ('error', 'warning') else None)
        pg.on('pageerror', lambda e: logs.append(f'PAGEERROR: {e}'))
        async def route(r):
            await (r.continue_() if r.request.url.startswith('http://localhost:8888') else r.abort())
        await pg.route('**/*', route)
        await pg.goto('http://localhost:8888/' + Q + '#40.0996,-8.4917,15.5')
        await pg.wait_for_timeout(7000)
        nxt = lambda: pg.inner_text('#next')
        await pg.screenshot(path=SH + 'f01_start.png'); print('1 next:', await nxt())
        print('  tab:', await pg.get_attribute('#tab-area', 'aria-selected'))
        await pg.click('#newBtn'); await pg.wait_for_timeout(300)
        await pg.screenshot(path=SH + 'f02_step1.png'); print('2 next:', await nxt())
        await pg.mouse.click(820, 410); await pg.wait_for_timeout(200); print('3 next:', await nxt())
        await pg.click('#s1Finish'); await pg.wait_for_timeout(2500); print('  one square:', await pg.inner_text('#ringTxt'))
        await pg.click('#ringMore'); await pg.wait_for_timeout(2500); print('  grown:', await pg.inner_text('#ringTxt'))
        await pg.screenshot(path=SH + 'f03_step2.png'); print('4 next:', await nxt()); print('  cost:', await pg.inner_text('#areaCost'))
        print('  trees checked:', await pg.is_checked('#treesOn'))
        await pg.click('#areaLoad'); await pg.wait_for_timeout(3000)
        await pg.screenshot(path=SH + 'f04_step3.png'); print('5 next:', await nxt())
        for i in range(40):
            if await pg.get_attribute('#tab-look', 'aria-selected') == 'true': break
            await pg.wait_for_timeout(3000)
        await pg.wait_for_timeout(3000)
        await pg.screenshot(path=SH + 'f05_loaded_look.png'); print('6 next:', await nxt())
        print('  surf hint:', await pg.inner_text('#surfHint'), '| addTrees hidden:', await pg.is_hidden('#addTrees'), '| dsm disabled:', await pg.is_disabled('#vDSM'))
        st = await pg.evaluate("fetch('/api/storage?src=pt-dgt').then(r=>r.json())"); print('  storage:', json.dumps({k: st[k] for k in ('inAreasBare', 'inAreasTrees', 'm2')}))
        # colours (settings sheet)
        await pg.click('#gear'); await pg.wait_for_timeout(300); await pg.screenshot(path=SH + 'f05b_settings.png')
        await pg.evaluate("""() => { const s = (id, v) => { const el = document.querySelector(id); el.value = v; el.dispatchEvent(new Event('input')); }; s('#tc', '#d9a066'); s('#bgc', '#2a3d55'); }""")
        await pg.wait_for_timeout(2500); await pg.click('#setClose')
        await pg.click('#zout'); await pg.wait_for_timeout(3000)
        await pg.screenshot(path=SH + 'f06_colours.png')
        # add trees
        await pg.click('#addTrees'); await pg.wait_for_timeout(2500); print('7 next:', await nxt())
        await pg.screenshot(path=SH + 'f07_addtrees.png')
        for i in range(40):
            if await pg.get_attribute('#tab-look', 'aria-selected') == 'true': break
            await pg.wait_for_timeout(3000)
        await pg.wait_for_timeout(2500)
        print('8 dsm disabled after trees:', await pg.is_disabled('#vDSM'), '| addTrees hidden:', await pg.is_hidden('#addTrees'))
        await pg.click('[data-m=chm]'); await pg.wait_for_timeout(5000)
        await pg.screenshot(path=SH + 'f08_chm.png')
        st = await pg.evaluate("fetch('/api/storage?src=pt-dgt').then(r=>r.json())"); print('  storage:', json.dumps({k: st[k] for k in ('inAreasBare', 'inAreasTrees')}))
        # 3D (already in 3D after loading)
        print('9 in 3D:', await pg.get_attribute('#d3', 'aria-pressed'))
        await pg.wait_for_timeout(6000)
        await pg.screenshot(path=SH + 'f09_3d.png'); print('9 next:', await nxt())
        # menu: remove trees
        await pg.click('#tab-area'); await pg.wait_for_timeout(800)
        await pg.click('#placeBtn'); await pg.wait_for_timeout(300)
        await pg.click('#areaList [data-menu]'); await pg.wait_for_timeout(200)
        await pg.screenshot(path=SH + 'f10_menu.png')
        await pg.click('#areaList [data-drop]'); await pg.wait_for_timeout(200); print('10 drop ask:', await pg.inner_text('#areaList [data-drop]'))
        async with pg.expect_response(lambda r: '/api/areas' in r.url and r.request.method == 'POST') as rr:
            await pg.click('#areaList [data-drop]')
        print('  drop response:', await (await rr.value).text()); await pg.wait_for_timeout(2500)
        print('11 next:', await nxt()); print('  list:', await pg.inner_text('#areaList'))
        st = await pg.evaluate("fetch('/api/storage?src=pt-dgt').then(r=>r.json())"); print('  storage:', json.dumps({k: st[k] for k in ('inAreasBare', 'inAreasTrees')}))
        # reset look
        await pg.keyboard.press('Escape'); await pg.mouse.click(900, 500)
        await pg.click('#gear'); await pg.click('#resetLook'); await pg.wait_for_timeout(2000)
        print('12 after reset tc/bg:', await pg.input_value('#tc'), await pg.input_value('#bgc'), '| mode pressed:', await pg.get_attribute('[data-m=hs]', 'aria-pressed'))
        await pg.screenshot(path=SH + 'f11_reset.png')
        # empty place
        await pg.goto('about:blank'); await pg.goto('http://localhost:8888/' + Q + '#40.30,-8.10,15.5'); await pg.wait_for_timeout(6000)
        await pg.screenshot(path=SH + 'f12_elsewhere.png'); print('13 next:', await nxt())
        print('  3D tab disabled here?', await pg.is_disabled('#tab-look'))
        await pg.click('#next [data-act=scout]'); await pg.wait_for_timeout(600)
        print('LOGS:', '\n'.join(logs[:20]) or 'none')
        await b.close()
asyncio.run(main())
