import json
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://localhost:8796/index.html'); 
    pg.wait_for_function('typeof statusJSON === "function" && typeof S !== "undefined" && S.M', timeout=90000)
    pg.wait_for_timeout(4000)
    out = pg.evaluate('JSON.stringify(statusJSON())')
    open('/home/claude/lcl-league/data/status.json', 'w').write(out if out.startswith('{') else json.dumps(json.loads(out)))
    print('errors', errs[:3]); b.close()
