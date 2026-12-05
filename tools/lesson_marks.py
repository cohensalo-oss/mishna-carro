"""Finds where each mishna starts inside the משנה יומית lessons, writes lessons.json.

At the start of each mishna the rabbi announces it: "משנה ב'", "משנה ג'" (and sometimes "פרק ו'").
Default: tools/kws.py finds by sound the places where the rabbi says "משנה"; Whisper (ivrit-ai) hears only 3 s at
the best of them to read the number. Nothing is transcribed or kept but the times.
--full transcribes the whole lesson instead (about 10 times slower).

    python tools/lesson_marks.py ברכות            # one masechet
    python tools/lesson_marks.py ברכות שבת --limit 20
    python tools/lesson_marks.py --all --limit 40 # next 40 lessons not done yet

lessons.json = { "<drive file id>": { "c:i": seconds, ..., "_": number of mishnayot found } }
"""
import argparse, json, math, os, re, sys, time, urllib.error, urllib.request

SITE = 'https://ecohen100-collab.github.io/mishna-yomit/'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'lessons.json')

ONES = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט']
TENS = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ']
def gem(n):
    if n == 15: return 'טו'
    if n == 16: return 'טז'
    return TENS[n // 10] + ONES[n % 10]

NAMES = {1: 'אלף', 2: 'בית', 3: 'גימל גמל', 4: 'דלת דלד', 5: 'הא הי', 6: 'וו ואו', 7: 'זין זיין', 8: 'חית חת',
         9: 'טית טת', 10: 'יוד יוד', 11: 'יא', 12: 'יב'}
ORD = {1: 'ראשונה', 2: 'שנייה שניה', 3: 'שלישית', 4: 'רביעית', 5: 'חמישית', 6: 'שישית', 7: 'שביעית', 8: 'שמינית',
       9: 'תשיעית', 10: 'עשירית'}

ORD_M = {1: 'ראשון', 2: 'שני', 3: 'שלישי', 4: 'רביעי', 5: 'חמישי', 6: 'שישי', 7: 'שביעי', 8: 'שמיני',
         9: 'תשיעי', 10: 'עשירי'}

def clean(w):
    return re.sub(r'[^א-ת0-9]', '', w)

def forms(n):
    f = {gem(n), str(n)}
    f.update(NAMES.get(n, '').split())
    f.update(ORD.get(n, '').split())
    f.update(ORD_M.get(n, '').split())
    return {x for x in f if x}

def site():
    html = urllib.request.urlopen(SITE).read().decode('utf-8')
    a = html.index('const SEDARIM = ')
    b = html.index(';\n', a)
    sed = json.loads(html[a + 16:b])
    key = re.search(r"DRIVE_KEY\s*=\s*['\"]([^'\"]+)", html).group(1)
    return [m for s in sed for m in s['m']], key

def lessons_of(m):
    """[(lesson number, drive id, [(c, i), ...])]"""
    ln = lambda j: math.ceil((m['off'] + j) / 3) - math.ceil((m['off'] + 1) / 3) + 1
    out = {}
    j = 0
    for c, cnt in enumerate(m['ch'], 1):
        for i in range(1, cnt + 1):
            j += 1
            out.setdefault(ln(j), []).append((c, i))
    a = m.get('a') or []
    # some lessons have no audio on the site (null)
    return [(n, a[n - 1], mem) for n, mem in sorted(out.items()) if n - 1 < len(a) and a[n - 1]]

def find_marks(segments, members):
    """segments: iterator of (start, end, text). Returns {"c:i": t}. Stops when all are found."""
    marks, k = {}, 0
    for s0, s1, text in segments:
        words = text.split()
        for p, w in enumerate(words):
            cw = clean(w)
            if cw not in ('משנה', 'פרק') or p + 1 >= len(words):
                continue
            nxt = clean(words[p + 1])
            # the announcement can be for this mishna or (if one was missed) a later one
            for q in range(k, len(members)):
                c, i = members[q]
                ok = (cw == 'משנה' and nxt in forms(i)) or (cw == 'פרק' and i == 1 and nxt in forms(c))
                if ok:
                    # time inside the segment, proportional to the characters before the word
                    t = s0 + (s1 - s0) * len(' '.join(words[:p])) / max(len(text), 1)
                    marks[f'{c}:{i}'] = round(max(0, t - 0.3), 1)
                    k = q + 1
                    break
            if k >= len(members):
                return marks
    return marks

# "משנה" as Whisper sometimes hears it in an announcement
MISHNA = {'משנה', 'ישנה', 'בשנה'}
COMMON = {'את', 'זה', 'זו', 'של', 'על', 'לא', 'כל', 'הם', 'הן', 'יש', 'אם', 'גם', 'עם', 'מה', 'הוא', 'היא', 'אני',
          'לנו', 'לו', 'לי', 'כי', 'רק', 'אז', 'כן', 'מי', 'אל', 'או'}

def loose(words):
    """'משנה' + a short word at the start of a snippet: an announcement whose number Whisper misheard ("משנה גיל")."""
    for p, w in enumerate(words[:3]):
        if clean(w) in MISHNA and p + 1 < len(words):
            nxt = clean(words[p + 1])
            if 1 <= len(nxt) <= 4 and nxt not in COMMON:
                return p
    return None

def kws_marks(model, audio, members, templates, sr=16000, pack=8, rounds=3, skip=None):
    """Finds the places where the rabbi says "משנה" by sound (tools/kws.py), then lets Whisper hear only 3 s at
    each of them, best first, until every announcement of this lesson is found. Returns ({"c:i": t}, notes)."""
    import numpy as np
    import kws
    cands = [t for t in kws.candidates(audio, templates, k=pack * rounds, skip=skip) if t > 3]
    hits, soft, notes = {}, {}, []
    for r in range(rounds):
        group = cands[r * pack:(r + 1) * pack]
        if not group:
            break
        parts, table, at = [], [], 0.0
        for t in group:
            a = max(0.0, t - 0.5)
            x = audio[int(a * sr):int((a + 3.0) * sr)]
            parts += [x, np.zeros(sr // 2, dtype=audio.dtype)]
            table.append((at, at + len(x) / sr, a))
            at += len(x) / sr + 0.5
        segs, _ = model.transcribe(np.concatenate(parts), language='he', beam_size=1, word_timestamps=True,
                                   vad_filter=False, condition_on_previous_text=False)
        words = [(w.start, w.word) for sg in segs for w in sg.words]
        for j, (p0, p1, a) in enumerate(table):
            ws = [(t, w) for t, w in words if p0 - 0.2 <= t < p1 + 0.1]
            if not ws:
                continue
            tw = [w for _, w in ws]
            notes.append(f'{a:.0f}: {" ".join(tw).strip()}')
            for p, w in enumerate(tw):
                cw = clean(w)
                if cw not in MISHNA | {'פרק'} or p + 1 >= len(tw):
                    continue
                nxt = clean(tw[p + 1])
                for q, (c, m) in enumerate(members):
                    if (cw in MISHNA and nxt in forms(m)) or (cw == 'פרק' and m == 1 and nxt in forms(c)):
                        hits.setdefault(q, []).append(a + ws[p][0] - p0)
                        break
            lp = loose(tw)
            if lp is not None:
                soft.setdefault(a + ws[lp][0] - p0, True)
        # at least two rounds: the rabbi also says "משנה ב'" when he talks about it later
        if r >= 1 and all(q in hits for q in range(1, len(members))):
            break
    strict = {q: min(v) for q, v in hits.items()}
    # in order: each mishna after the previous one; a misheard number fills a gap between two found ones.
    # The lesson starts with its first mishna.
    marks, prev = {}, -1.0
    for q, (c, m) in enumerate(members):
        nxt = min([strict[r] for r in strict if r > q], default=1e9)
        t = 0.3 if q == 0 else strict.get(q)
        if t is not None and t <= prev:
            t = None
        if t is None:
            cand = [u for u in sorted(soft) if prev + 5 < u < nxt - 5]
            t = cand[0] if cand else None
        if t is not None:
            marks[f'{c}:{m}'] = round(max(0, t - 0.3), 1)
            prev = t
    return marks, notes

_last = [0.0]
def download(url, f, gap=40, waits=(600, 1200, 2400, 3600)):
    """Google blocks a computer that downloads too much too fast ("Sorry..." 403): one file every `gap` seconds,
    and on a block wait and try again."""
    for w in (*waits, None):
        time.sleep(max(0.0, _last[0] + gap - time.time()))
        _last[0] = time.time()
        try:
            urllib.request.urlretrieve(url, f + '.part')
            os.replace(f + '.part', f)
            return
        except urllib.error.HTTPError as e:
            if e.code not in (403, 429, 500, 503) or w is None:
                raise
            print(f'   download blocked ({e.code}), waiting {w // 60} min', flush=True)
            time.sleep(w)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('names', nargs='*', help='masechtot (Hebrew name as on the site)')
    ap.add_argument('--all', action='store_true')
    ap.add_argument('--limit', type=int, default=0, help='max lessons this run')
    ap.add_argument('--cache', default=os.path.join(ROOT, '..', 'lesson-audio'))
    ap.add_argument('--model', default='ivrit-ai/whisper-large-v3-turbo-ct2')
    ap.add_argument('--redo', action='store_true')
    ap.add_argument('--missing', action='store_true', help='redo lessons where some mishna was not found')
    ap.add_argument('--full', action='store_true', help='transcribe the whole lesson (slow)')
    ap.add_argument('--out', default=OUT)
    ap.add_argument('--threads', type=int, default=os.cpu_count() or 4)
    ap.add_argument('--push', action='store_true', help='commit and push lessons.json after each masechet')
    ap.add_argument('--keep', action='store_true', help='keep the downloaded audio')
    args = ap.parse_args()

    tractates, key = site()
    if not args.all:
        tractates = [m for m in tractates if m['n'] in args.names]
        if not tractates:
            sys.exit('masechet not found')
    out = args.out
    data = json.load(open(out, encoding='utf-8')) if os.path.exists(out) else {}
    todo = [(m, l) for m in tractates for l in lessons_of(m)
            if args.redo or l[1] not in data or (args.missing and data[l[1]].get('_', 0) < len(l[2]))]
    if args.limit:
        todo = todo[:args.limit]
    print(f'{len(todo)} lessons to do', flush=True)
    if not todo:
        return
    from faster_whisper import WhisperModel
    from faster_whisper import decode_audio
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import kws
    templates = kws.load_templates()
    model = WhisperModel(args.model, device='cpu', compute_type='int8', cpu_threads=args.threads)
    os.makedirs(args.cache, exist_ok=True)
    for m, (n, fid, members) in todo:
        t0 = time.time()
        f = os.path.join(args.cache, fid + '.mp3')
        try:
            if not os.path.exists(f):
                download(f'https://www.googleapis.com/drive/v3/files/{fid}?alt=media&key={key}', f)
            if args.full:
                segs, info = model.transcribe(f, language='he', beam_size=1, vad_filter=True,
                                              condition_on_previous_text=False)
                seen = []
                def keep(it):
                    for s in it:
                        if re.search(r'משנ|פרק', s.text): seen.append(f'{s.start:.0f}: {s.text.strip()}')
                        yield s.start, s.end, s.text
                marks = find_marks(keep(segs), members)
            else:
                marks, seen = kws_marks(model, decode_audio(f), members, templates)
        except Exception as e:
            print(f'{m["n"]} {n}: error {e}', flush=True)
            continue
        marks['_'] = len([k for k in marks if k != '_'])
        data[fid] = marks
        json.dump(data, open(out, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'), sort_keys=True)
        if not args.keep:
            try:
                os.remove(f)
            except OSError:
                pass
        print(f'{m["n"]} lesson {n}: {marks["_"]}/{len(members)} {marks}  ({time.time() - t0:.0f}s)', flush=True)
        if marks['_'] < len(members):
            print('   not found; mentions:', ' | '.join(seen), flush=True)
        last = (m, (n, fid, members)) == todo[-1]
        if args.push and (last or todo[todo.index((m, (n, fid, members))) + 1][0] is not m):
            publish(out, m['n'])

def publish(path, name):
    """After each masechet: commit and push lessons.json only, so the app gets the new times."""
    import subprocess
    run = lambda *a: subprocess.run(['git', '-C', ROOT, *a], capture_output=True, text=True)
    run('add', os.path.relpath(path, ROOT))
    msg = f'lessons.json: {name}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>'
    r = run('commit', '-m', msg, '--', os.path.relpath(path, ROOT))
    if r.returncode == 0:
        p = run('push', 'origin', 'HEAD')
        print(f'   pushed ({name})' if p.returncode == 0 else f'   push failed: {p.stderr.strip()}', flush=True)

if __name__ == '__main__':
    main()
