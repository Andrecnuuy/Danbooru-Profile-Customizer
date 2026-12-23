#!/usr/bin/env python3
"""Publishes a release from this repository. Used by .github/workflows/release.yml.

  release.py check              are the three secrets present and accepted?
  release.py prepare [X.Y.Z]    pick the release version and write it into the script and the Worker source
  release.py publish            upload server/dist/worker.js to Cloudflare, then the script to the gist

publish needs `npm run build` in server/ first. The gist id and the Worker name come from RELEASE-STAMP.txt.
Secrets come from the environment: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, GIST_TOKEN.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import uuid

ROOT = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(ROOT, 'userscript', 'danbooru-profile-customizer.user.js')
SERVER_VERSION_FILE = os.path.join(ROOT, 'server', 'src', 'danbooru.js')
WORKER = os.path.join(ROOT, 'server', 'dist', 'worker.js')
CF_API = os.environ.get('DPC_CF_API', 'https://api.cloudflare.com/client/v4')
GH_API = os.environ.get('DPC_GH_API', 'https://api.github.com')

# The three places that hold the version number. Each must match exactly once.
VERSION_PLACES = [
    (SCRIPT, r'^(// @version\s+)(\d+\.\d+\.\d+)()'),
    (SCRIPT, r"(const VERSION = ')(\d+\.\d+\.\d+)(')"),
    (SERVER_VERSION_FILE, r"(export const SERVER_VERSION = ')(\d+\.\d+\.\d+)(')"),
]


class Stop(Exception):
    """A release problem with a message the owner can act on."""


def read(path):
    with open(path, encoding='utf-8', newline='') as f:
        return f.read()


def write(path, text):
    with open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(text)


def stamp():
    pairs = (line.strip().split('=', 1) for line in read(os.path.join(ROOT, 'RELEASE-STAMP.txt')).splitlines()
             if '=' in line and not line.startswith('#'))
    values = dict(pairs)
    gist = re.search(r'gist\.github(?:usercontent)?\.com/[^/]+/([0-9a-f]+)/raw/', values.get('UPDATE_URL', ''))
    worker = re.match(r'https://([a-z0-9_-]+)\.[a-z0-9-]+\.workers\.dev', values.get('SERVER', ''))
    if not gist or not worker:
        raise Stop('RELEASE-STAMP.txt needs a gist UPDATE_URL and a workers.dev SERVER address.')
    return gist.group(1), worker.group(1)


def secret(name):
    value = os.environ.get(name, '').strip()
    if not value:
        raise Stop('The secret %s is missing. Add it in the repository: Settings, Secrets and variables, Actions.' % name)
    return value


def request(service, method, url, token, body=None, content_type=None):
    """Returns (parsed JSON, response headers). The token is never put into an error message."""
    headers = {'Authorization': 'Bearer ' + token, 'User-Agent': 'dpc-release', 'Accept': 'application/json'}
    if content_type:
        headers['Content-Type'] = content_type
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=body, headers=headers, method=method), timeout=60) as res:
            return json.loads(res.read().decode('utf-8')), res.headers
    except urllib.error.HTTPError as err:
        detail = err.read().decode('utf-8', 'replace')[:600]
        raise Stop('%s answered %d. %s' % (service, err.code, detail))
    except urllib.error.URLError as err:
        raise Stop('Could not reach %s: %s' % (service, err.reason))


def version_tuple(text):
    return tuple(int(part) for part in text.split('.'))


def versions_in_source():
    found = []
    for path, pattern in VERSION_PLACES:
        matches = re.findall(pattern, read(path), re.M)
        if len(matches) != 1:
            raise Stop('Expected one version number in %s, found %d.' % (os.path.relpath(path, ROOT), len(matches)))
        found.append(matches[0][1])
    return found


def set_version(version):
    for path, pattern in VERSION_PLACES:
        write(path, re.sub(pattern, lambda m: m.group(1) + version + m.group(3), read(path), flags=re.M))


def live_gist():
    """(file name in the gist, version users have now)."""
    gist_id, _ = stamp()
    gist, _headers = request('GitHub', 'GET', '%s/gists/%s' % (GH_API, gist_id), secret('GIST_TOKEN'))
    names = [name for name in gist.get('files', {}) if name.endswith('.user.js')]
    if len(names) != 1:
        raise Stop('Expected exactly one .user.js file in the gist, found %d.' % len(names))
    found = re.search(r'^// @version\s+(\d+\.\d+\.\d+)', gist['files'][names[0]].get('content', ''), re.M)
    if not found:
        raise Stop('The script in the gist has no version number.')
    return names[0], found.group(1)


def choose_version(source, live, wanted):
    """source = version on main, live = version in the gist, wanted = typed by the owner or ''."""
    if version_tuple(live) > version_tuple(source):
        raise Stop('The gist has version %s but main only has %s. Somebody changed the gist by hand: put that code into '
                   'main first, or this release would undo it.' % (live, source))
    if wanted:
        if not re.fullmatch(r'\d+\.\d+\.\d+', wanted):
            raise Stop('Write the version like 2.4.0.')
        if version_tuple(wanted) <= version_tuple(live) or version_tuple(wanted) < version_tuple(source):
            raise Stop('Version %s is not newer than what exists (gist %s, main %s).' % (wanted, live, source))
        return wanted
    if version_tuple(source) > version_tuple(live):
        return source
    major, minor, patch = version_tuple(source)
    return '%d.%d.%d' % (major, minor, patch + 1)


def check():
    account = secret('CLOUDFLARE_ACCOUNT_ID')
    token = secret('CLOUDFLARE_API_TOKEN')
    gist_token = secret('GIST_TOKEN')
    gist_id, worker = stamp()
    answer, _ = request('Cloudflare', 'GET', '%s/accounts/%s/workers/scripts/%s/settings' % (CF_API, account, worker), token)
    if not answer.get('success'):
        raise Stop('Cloudflare did not accept the request: %s' % json.dumps(answer.get('errors'))[:400])
    print('Cloudflare: the token can see the Worker "%s".' % worker)
    user, headers = request('GitHub', 'GET', GH_API + '/user', gist_token)
    gist, _ = request('GitHub', 'GET', '%s/gists/%s' % (GH_API, gist_id), gist_token)
    owner = (gist.get('owner') or {}).get('login')
    if owner != user.get('login'):
        raise Stop('GIST_TOKEN belongs to %s, but the gist belongs to %s.' % (user.get('login'), owner))
    scopes = headers.get('X-OAuth-Scopes')  # only classic tokens send this
    if scopes is not None and 'gist' not in [s.strip() for s in scopes.split(',')]:
        raise Stop('GIST_TOKEN does not have the "gist" scope.')
    name, live = live_gist()
    print('GitHub: the token belongs to the gist owner. Users have version %s now (%s).' % (live, name))


def prepare(wanted):
    source = versions_in_source()
    if len(set(source)) != 1:
        raise Stop('The script and the Worker disagree about the version: %s.' % ', '.join(source))
    _, live = live_gist()
    version = choose_version(source[0], live, wanted)
    set_version(version)
    print('Users have %s, main has %s, releasing %s.' % (live, source[0], version))
    if os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as f:
            f.write('version=%s\n' % version)


def stamped_script():
    with tempfile.TemporaryDirectory() as folder:
        out = os.path.join(folder, 'release.user.js')
        subprocess.run([sys.executable, os.path.join(ROOT, 'stamp-release.py'), SCRIPT, out], check=True, stdout=subprocess.DEVNULL)
        return read(out)


def upload_worker():
    account = secret('CLOUDFLARE_ACCOUNT_ID')
    token = secret('CLOUDFLARE_API_TOKEN')
    _, worker = stamp()
    if not os.path.exists(WORKER):
        raise Stop('server/dist/worker.js is missing. Run `npm run build` in server/ first.')
    boundary = 'dpc' + uuid.uuid4().hex
    parts = [('metadata', None, 'application/json', json.dumps({'main_module': 'worker.js'}).encode()),
             ('worker.js', 'worker.js', 'application/javascript+module', read(WORKER).encode('utf-8'))]
    body = b''
    for name, filename, kind, data in parts:
        disposition = 'form-data; name="%s"' % name + ('; filename="%s"' % filename if filename else '')
        body += ('--%s\r\nContent-Disposition: %s\r\nContent-Type: %s\r\n\r\n' % (boundary, disposition, kind)).encode() + data + b'\r\n'
    body += ('--%s--\r\n' % boundary).encode()
    # "Put script content": replaces the code only. Bindings, secrets, variables and cron triggers stay as they are.
    answer, _ = request('Cloudflare', 'PUT', '%s/accounts/%s/workers/scripts/%s/content' % (CF_API, account, worker), token,
                        body, 'multipart/form-data; boundary=' + boundary)
    if not answer.get('success'):
        raise Stop('Cloudflare refused the Worker: %s' % json.dumps(answer.get('errors'))[:600])
    print('Worker uploaded to Cloudflare.')


def publish():
    gist_id, _ = stamp()
    name, live = live_gist()
    source = versions_in_source()
    if len(set(source)) != 1 or version_tuple(source[0]) <= version_tuple(live):
        raise Stop('Nothing to publish: run `release.py prepare` first (main %s, gist %s).' % (source[0], live))
    script = stamped_script()
    upload_worker()  # the Worker first: it keeps working with older scripts, so this order is safe
    payload = json.dumps({'files': {name: {'content': script}}}).encode('utf-8')
    request('GitHub', 'PATCH', '%s/gists/%s' % (GH_API, gist_id), secret('GIST_TOKEN'), payload, 'application/json')
    _, now_live = live_gist()
    if now_live != source[0]:
        raise Stop('The gist still shows %s after the upload.' % now_live)
    print('Gist updated. Users get %s.' % now_live)


def main(argv):
    try:
        if argv[:1] == ['check'] and len(argv) == 1:
            check()
        elif argv[:1] == ['prepare'] and len(argv) <= 2:
            prepare(argv[1].strip() if len(argv) == 2 else '')
        elif argv[:1] == ['publish'] and len(argv) == 1:
            publish()
        else:
            raise Stop(__doc__)
    except Stop as problem:
        print('STOPPED: %s' % problem, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
