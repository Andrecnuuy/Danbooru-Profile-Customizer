#!/usr/bin/env python3
"""stamp-release.py IN OUT : copy the userscript with the real @updateURL / @downloadURL / CONFIG.UPDATE_URL / CONFIG.SERVER from RELEASE-STAMP.txt."""
import re, sys, os
here = os.path.dirname(os.path.abspath(__file__))
stamp = dict(l.strip().split('=', 1) for l in open(os.path.join(here, 'RELEASE-STAMP.txt')) if '=' in l and not l.startswith('#'))
src = open(sys.argv[1]).read()
n = 0
for key in ('@updateURL   ', '@downloadURL '):
    pat = re.compile(r'^(// ' + re.escape(key) + r'\s+)\S+$', re.M)
    src, k = pat.subn(lambda m: m.group(1) + stamp['UPDATE_URL'], src); n += k
src, k = re.subn(r"(SERVER: ')https://danbooru-profile-customizer\.YOUR-SUBDOMAIN\.workers\.dev(')", lambda m: m.group(1) + stamp['SERVER'] + m.group(2), src); n += k
src, k = re.subn(r"(UPDATE_URL: ')https://gist\.githubusercontent\.com/YOUR-GITHUB-NAME/YOUR-GIST-ID/raw/danbooru-profile-customizer\.user\.js(')", lambda m: m.group(1) + stamp['UPDATE_URL'] + m.group(2), src); n += k
assert n == 4, 'expected 4 replacements, got %d' % n
open(sys.argv[2], 'w').write(src)
print('stamped', n, 'lines')
