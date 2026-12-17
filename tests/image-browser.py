"""Fresh browser contexts verify the settings gateway without a setup conversation or model calls.

Pi Web 0.12 with the same Settings tabs as the HA add-on and the Podman image: Omnigent, Agent Connect
and AI 帳號 are iframes served by their own sockets through the gateway on :30141 (HA selectors:
tests/omnigent-native-browser.mjs in Woow_ha_pi_agent_add_on). AI 帳號 is off by default in k3s, so its
tab shows the "not enabled" page. Nothing is clicked that pairs, signs in or sends a prompt.
"""
import ipaddress
import json
from pathlib import Path
import re
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright

base, version, phase, output = sys.argv[1:]
parsed_base = urlparse(base)
assert parsed_base.scheme == 'http' and parsed_base.port and not parsed_base.username and not parsed_base.password
assert not parsed_base.path and not parsed_base.query and not parsed_base.fragment
address = ipaddress.IPv4Address(parsed_base.hostname)
assert address == ipaddress.ip_address('127.0.0.1') or any(
    address in ipaddress.ip_network(n) for n in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16'))
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
TABS = ['MCP', 'Omnigent', 'Agent Connect', 'AI 帳號']


def fetch(path, headers=None, timeout=5):
    """(status, body bytes) for a GET through the gateway; HTTP errors are answers, not exceptions."""
    try:
        with opener.open(urllib.request.Request(base + path, headers=headers or {}), timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


def get(path, headers=None, timeout=5):
    status, body = fetch(path, headers, timeout)
    assert status == 200, f'{path} returned {status}'
    return json.loads(body)


def page_token(path, name):
    # Each settings page carries its own in-memory token; never print it.
    status, body = fetch(path)
    assert status == 200, f'{path} returned {status}'
    match = re.search(rb'<meta name="' + name.encode() + rb'" content="([0-9a-f]{64})">', body)
    assert match, f'{path} has no {name}'
    return match.group(1).decode()


def settings_status(page, name):
    """GET /api/<name> with the page token; without it the bridge must refuse (403)."""
    header = f'x-{name}-token'
    token = page_token(page, f'{name}-token')
    # Cold Omnigent status includes parallel engine version probes (each bounded to 5s).
    timeout = 30 if name == 'omnigent' else 60
    assert fetch(f'/api/{name}', timeout=timeout)[0] == 403, f'/api/{name} answered without the page token'
    return get(f'/api/{name}', {header: token}, timeout)


deadline = time.monotonic() + 150
while True:
    try:
        get('/api/home')
        break
    except Exception:
        if time.monotonic() >= deadline:
            raise RuntimeError('image did not become ready within 150 seconds') from None
        time.sleep(0.5)

# The old Pi Web 0.10 setup routes are gone: the gateway sends /api/omnigent/* (not /api/omnigent) to
# Pi Web, which has no such route, and the settings sockets serve only their own pages.
for retired in ('/api/omnigent/onboarding', '/omnigent/onboarding', '/omnigent/launcher.js', '/paseo/launcher.js', '/paseo-web'):
    assert fetch(retired)[0] == 404, f'{retired} is still served'
omnigent = settings_status('/omnigent', 'omnigent')
assert omnigent['installed'] and omnigent['active'] and omnigent['version'] == version
assert omnigent['loginConfirmed'] is False and omnigent['server'] is None
assert 'onboardingUrl' not in omnigent
agent_connect = settings_status('/paseo/setup', 'paseo')
assert agent_connect['installed'] and agent_connect['enabled'] and agent_connect['version']
status, body = fetch('/api/ai-accounts')
assert status == 404 and json.loads(body) == {'error': {'code': 'AI_ACCOUNTS_DISABLED'}}, 'AI 帳號 must be off by default'

views = []
with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, args=['--no-sandbox', '--disable-dev-shm-usage'])
    try:
        for mobile in (False, True):
            context = browser.new_context(viewport={'width':390 if mobile else 1440,'height':844 if mobile else 900}, locale='en-US')
            page = context.new_page()
            model_requests = []
            def observe(request):
                if request.method == 'POST':
                    try:
                        if request.post_data_json.get('type') in ('prompt', 'steer', 'follow_up'):
                            model_requests.append(request.url)
                    except (AttributeError, ValueError):
                        pass
            page.on('request', observe)
            try:
                page.goto(base + '/', wait_until='domcontentloaded', timeout=30000)
                # Upstream hydrates as desktop, then closes the phone drawer. Waiting on its resolved state
                # avoids clicking Settings just before it slides away.
                page.locator('.sidebar-container:not(.sidebar-mobile-pending)').wait_for(state='attached', timeout=30000)
                page.wait_for_timeout(1100)
                assert not get('/api/sessions').get('sessions'), 'a fresh volume must have no conversation'
                assert 'session' not in parse_qs(urlparse(page.url).query), 'home must not open a setup conversation'
                for name in ('Omnigent', 'Agent Connect', 'Paseo'):
                    assert page.get_by_role('link', name=name, exact=True).count() == 0, f'home must not show a {name} link'
                assert page.get_by_role('button', name=re.compile('Agent Connect|Paseo', re.I)).count() == 0, \
                    'home must not show an Agent Connect shortcut'
                assert not model_requests

                if mobile:
                    # The phone drawer closes in an effect after hydration; wait for it (as the HA
                    # browser test does) instead of checking once and maybe clicking a sliding sidebar.
                    page.locator('.sidebar-container.sidebar-closed').wait_for(state='attached', timeout=20000)
                    page.get_by_role('button', name='Show sidebar', exact=True).click()
                page.get_by_role('button', name='Settings', exact=True).click()
                dialog = page.locator('.settings-dialog-surface')
                dialog.wait_for(state='visible', timeout=20000)
                labels = dialog.locator('.settings-section-tab').all_text_contents()
                assert 'MCP' in labels and labels[labels.index('MCP'):labels.index('MCP') + 4] == TABS, \
                    f'Settings tabs must follow MCP in the HA/Podman order: {labels!r}'
                options = dialog.locator('.settings-mobile-section-picker option').evaluate_all(
                    'nodes => nodes.map(node => node.value)')
                assert options[options.index('mcp'):options.index('mcp') + 4] == ['mcp', 'omnigent', 'paseo', 'aiaccounts'], \
                    f'the phone section picker must have the same order: {options!r}'
                picker = dialog.locator('.settings-mobile-section-picker')
                def select(section, label):
                    if picker.is_visible():
                        picker.select_option(section)
                    else:
                        dialog.get_by_role('button', name=label, exact=True).click()

                def is_paseo_status(response):
                    return urlparse(response.url).path == '/api/paseo' and response.request.method == 'GET'
                # The page asks for its status the moment it loads, and the first answer can be slow while the
                # Agent Connect service is still starting: wait for that request instead of sleeping.
                with page.expect_response(is_paseo_status, timeout=60000) as first_read:
                    select('paseo', 'Agent Connect')
                paseo_status = first_read.value.status
                assert paseo_status == 200, f'Settings > Agent Connect status returned {paseo_status}'
                assert page.locator('iframe[title="Agent Connect"]').get_attribute('src') == '/paseo/setup?embedded=1'
                paseo = page.frame_locator('iframe[title="Agent Connect"]')
                notice = paseo.locator('#notice').filter(has_not_text='讀取中')
                notice.wait_for(timeout=30000)
                # The wording depends on the service phase; only "not installed" would be wrong here.
                assert '未安裝' not in notice.inner_text(), 'Agent Connect page cannot find the image plugin'
                assert paseo.locator('#onboarding').count() == 0, 'Settings must not link to a setup conversation'

                select('aiaccounts', 'AI 帳號')
                assert page.locator('iframe[title="AI 帳號"]').get_attribute('src') == '/ai-accounts?embedded=1'
                accounts = page.frame_locator('iframe[title="AI 帳號"]')
                accounts.locator('h1').filter(has_text='AI 帳號').wait_for(timeout=20000)
                assert '這個環境沒有開啟' in accounts.locator('body').inner_text(), 'AI 帳號 shows the not-enabled page'
                assert accounts.locator('script').count() == 0 and accounts.locator('button').count() == 0

                select('omnigent', 'Omnigent')
                assert page.locator('iframe[title="Omnigent"]').get_attribute('src') == '/omnigent?embedded=1'
                frame = page.frame_locator('iframe[title="Omnigent"]')
                frame.locator('#notice').filter(has_not_text='正在讀取狀態').wait_for(timeout=40000)
                frame.locator('#setup button:enabled').wait_for(timeout=20000)
                assert frame.locator('[name=server]').input_value() == '', 'no Omnigent server is distributed'
                assert frame.locator('[name=password]').get_attribute('type') == 'password'
                assert frame.locator('#onboarding').count() == 0

                assert not get('/api/sessions').get('sessions'), 'opening Settings must not create a conversation'
                assert 'session' not in parse_qs(urlparse(page.url).query)
                assert not model_requests
                views.append({'viewport':'mobile' if mobile else 'desktop','homeUnchanged':True,
                              'paseoShortcutAbsent':True,'settingsBindingVisible':True,
                              'setupConversationCount':0,'modelRequests':0,'pairingClicks':0,
                              'settingsTabs':TABS,'aiAccountsDisabledPage':True,'paseoStatus':paseo_status})
                print(json.dumps({'viewport':views[-1]['viewport'],'passed':True}), flush=True)
            finally:
                context.close()
    finally:
        browser.close()
receipt = {'phase':phase,'passed':True,'views':views}
Path(output).write_text(json.dumps(receipt, indent=2) + '\n')
print(json.dumps(receipt))
