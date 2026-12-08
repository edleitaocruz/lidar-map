# Headless Chrome walkthrough of the site on the local dev server. Screenshots go to /tmp/shots.
import asyncio, sys
from playwright.async_api import async_playwright
Q = '?global=/fake/global/{z}/{x}/{y}.png&mapurl=/fake/map/{z}/{x}/{y}.png&saturl=/fake/sat/{z}/{x}/{y}.png&geocoder=/fake/geo&photon=/fake/photon&overpass=/fake/overpass'
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
        pg = await b.new_page(viewport={'width': 1300, 'height': 820})
        logs = []
        pg.on('console', lambda m: logs.append(f'{m.type}: {m.text}') if m.type in ('error', 'warning') else None)
        pg.on('pageerror', lambda e: logs.append(f'PAGEERROR: {e}'))
        async def route(r):
            u = r.request.url
            if u.startswith('http://localhost:8888'): await r.continue_()
            else: await r.abort()
        await pg.route('**/*', route)
        await pg.goto('http://localhost:8888/' + Q)
        await pg.wait_for_timeout(1500)
        await pg.screenshot(path='/tmp/shots/01_loading.png')
        await pg.wait_for_timeout(16000)
        await pg.screenshot(path='/tmp/shots/02_loaded.png')
        steps = [('#vDSM', '03_trees'), ('#vSW', '04_swipe'), ('[data-m=lrm]', '05_lrm'), ('[data-m=chm]', '06_canopy'),
                 ('[data-m=hs]', None), ('#vDTM', None), ('[data-base=sat]', '07_sat'), ('[data-base=map]', '08_map'), ('[data-base=none]', None),
                 ('#d3', '09_3d')]
        for sel, shot in steps:
            await pg.click(sel); await pg.wait_for_timeout(3500 if sel == '#d3' else 1200)
            if shot: await pg.screenshot(path=f'/tmp/shots/{shot}.png')
        await pg.mouse.move(800, 400); await pg.mouse.down(); await pg.mouse.move(950, 330, steps=8); await pg.mouse.up(); await pg.wait_for_timeout(800)
        await pg.screenshot(path='/tmp/shots/10_3d_orbit.png')
        await pg.click('#d2'); await pg.wait_for_timeout(600)
        await pg.fill('#q', 'Conimbriga'); await pg.press('#q', 'Enter'); await pg.wait_for_timeout(1500)
        await pg.screenshot(path='/tmp/shots/11_search.png')
        await pg.click('#results button'); await pg.wait_for_timeout(5000)
        await pg.screenshot(path='/tmp/shots/12_went.png')
        for _ in range(5): await pg.click('#zout'); await pg.wait_for_timeout(300)
        await pg.wait_for_timeout(3000)
        await pg.screenshot(path='/tmp/shots/13_zoomed_out.png')
        title = await pg.title()
        await pg.set_viewport_size({'width': 390, 'height': 844}); await pg.wait_for_timeout(1500)
        await pg.screenshot(path='/tmp/shots/14_phone.png', full_page=True)
        print('TITLE', title)
        print('\n'.join(logs[-25:]))
        await b.close()
asyncio.run(main())
