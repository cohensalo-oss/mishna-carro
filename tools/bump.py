"""Run before publishing: raises VERSION in sw.js and app.js together (they must match, or the update will not install)."""
import os, re
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
pat = r'const VERSION = (\d+);'
read = lambda f: open(os.path.join(ROOT, f), encoding='utf-8', newline='').read()
src = {f: read(f) for f in ('sw.js', 'app.js')}
new = max(int(re.search(pat, s).group(1)) for s in src.values()) + 1
for f, s in src.items():
    open(os.path.join(ROOT, f), 'w', encoding='utf-8', newline='').write(re.sub(pat, f'const VERSION = {new};', s, count=1))
print('version', new)
