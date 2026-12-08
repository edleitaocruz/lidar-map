# Walkthrough of pins, rings, loading an area, saved areas and the new relief modes (fake DGT).
import asyncio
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
            await (r.continue_() if r.request.url.startswith('http://localhost:8888') else r.abort())
        await pg.route('**/*', route)
        await pg.goto('http://localhost:8888/' + Q + '#40.0996,-8.4917,15.5')
        await pg.wait_for_timeout(9000)
        await pg.screenshot(path='/tmp/shots/a01_start.png')
        await pg.click('#pinBtn'); await pg.wait_for_timeout(300)
        await pg.screenshot(path='/tmp/shots/a02_pinning.png')
        await pg.mouse.click(820, 410); await pg.wait_for_timeout(2500)
        await pg.screenshot(path='/tmp/shots/a03_pin.png')
        await pg.click('#ringMore'); await pg.wait_for_timeout(2500)
        await pg.screenshot(path='/tmp/shots/a04_ring1.png')
        await pg.click('#ringMore'); await pg.wait_for_timeout(2500)
        await pg.click('#ringMore'); await pg.wait_for_timeout(2500)
        await pg.click('#zout'); await pg.wait_for_timeout(2500)
        await pg.screenshot(path='/tmp/shots/a05_ring3.png')
        print('ring3:', await pg.inner_text('#areaPin'))
        await pg.click('#ringLess'); await pg.wait_for_timeout(1500); await pg.click('#ringLess'); await pg.wait_for_timeout(2500)
        await pg.click('#areaLoad'); await pg.wait_for_timeout(8000)
        await pg.screenshot(path='/tmp/shots/a06_loading.png')
        print('loading:', await pg.inner_text('#areaSec'))
        for i in range(30):
            t = await pg.inner_text('#areaSec')
            if 'Area ready' in t: break
            await pg.wait_for_timeout(5000)
        await pg.screenshot(path='/tmp/shots/a07_loaded.png')
        print('loaded:', await pg.inner_text('#areaSec'))
        await pg.click('#zin'); await pg.click('#zin'); await pg.wait_for_timeout(6000)
        await pg.screenshot(path='/tmp/shots/a08_z17.png')
        for m in ['svf', 'open', 'rrim']:
            await pg.click(f'[data-m={m}]'); await pg.wait_for_timeout(3500)
            await pg.screenshot(path=f'/tmp/shots/a09_{m}.png')
        await pg.click('[data-m=open]'); await pg.click('#opNeg'); await pg.wait_for_timeout(3000)
        await pg.screenshot(path='/tmp/shots/a10_open_neg.png')
        await pg.click('#vDSM'); await pg.click('[data-m=rrim]'); await pg.wait_for_timeout(3000)
        await pg.screenshot(path='/tmp/shots/a11_rrim_dsm.png')
        await pg.click('#vDTM'); await pg.click('#areaClear'); await pg.wait_for_timeout(500)
        for _ in range(3): await pg.click('#zout'); await pg.wait_for_timeout(300)
        await pg.wait_for_timeout(2500)
        await pg.screenshot(path='/tmp/shots/a12_saved.png')
        await pg.click('[data-a3]'); await pg.wait_for_timeout(9000)
        await pg.screenshot(path='/tmp/shots/a13_3d.png')
        await pg.set_viewport_size({'width': 390, 'height': 844}); await pg.click('#d2'); await pg.wait_for_timeout(2500)
        await pg.screenshot(path='/tmp/shots/a14_phone.png', full_page=True)
        print('\n'.join(logs[-25:]))
        await b.close()
asyncio.run(main())
