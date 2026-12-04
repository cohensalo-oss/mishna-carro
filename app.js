import { TRACTATES } from './data.js';
import * as db from './db.js';
import { chapterText, tokenize, letters, gem } from './text.js';
import * as A from './audio.js';
import { listen, compare, splitParts, phraseAround, speechSupported } from './shinun.js';
import * as L from './lesson.js';
import * as M from './match.js';

// muda junto com sw.js: use tools/bump.py
const VERSION = 11;

const app = document.getElementById('app');
const dock = document.getElementById('dock');
const dockExtra = document.getElementById('dock-extra');
const byId = Object.fromEntries(TRACTATES.map(t => [t.id, t]));

const DEFAULTS = { denoise: true, repeats: 3, shinun: true, parts: true, partMax: 16, check: 'audio', level: 'normal', threshold: 80, attempts: 4, lesson: true, lessonRate: 1, advance: true };
let settings = { ...DEFAULTS };

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = s => { s = Math.max(0, s || 0); return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };
const $ = sel => app.querySelector(sel);
const $$ = sel => [...app.querySelectorAll(sel)];
const chKey = (tid, ch) => `${tid}.${ch}`;
const title = (tr, ch, m) => `${tr.he} ${gem(ch)}${m ? ':' + gem(m) : ''}`;

let toastT;
function toast(msg, ms = 2600) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), ms);
}

function go(hash) { location.hash = hash; }

function showDock(on) {
  dock.hidden = !on;
  document.body.classList.toggle('docked', on);
}

// Limpeza da tela anterior (para gravação, sessão no carro etc.)
let cleanup = [];
function onLeave(fn) { cleanup.push(fn); }

async function route() {
  const fns = cleanup; cleanup = [];
  for (const f of fns) { try { await f(); } catch {} }
  showDock(false);
  dockExtra.innerHTML = '';
  drawUpdate();
  const [view, ...args] = (location.hash.replace(/^#\/?/, '') || 'home').split('/').map(decodeURIComponent);
  const views = { home, upload, record, review, study, chapter, car, settings: settingsView };
  try {
    await (views[view] || home)(...args);
  } catch (e) {
    console.error(e);
    app.innerHTML = `<div class="top"><button class="back" onclick="history.back()">›</button><h1>שגיאה</h1></div>
      <div class="card warn"><p>${esc(e.message || e)}</p></div>`;
  }
  window.scrollTo(0, 0);
}

// ---------------- atualização ----------------
// A versão nova baixa inteira e fica esperando (sw.js). Só entra quando o usuário aperta o botão.
let swReg = null, updating = false, laterUntil = 0;
const updateReady = () => !!(swReg && swReg.waiting && swReg.active);
// não atrapalha (nem recarrega) no meio do estudo no carro ou de uma gravação
const busyScreen = () => /^#\/(car|record|review|upload)\b/.test(location.hash);

function drawUpdate() {
  const bar = document.getElementById('update');
  if (bar) bar.hidden = !updateReady() || busyScreen() || Date.now() < laterUntil;
  if (bar && !bar.hidden) { // (index.html de uma versão antiga não tem a faixa)
    bar.querySelector('#upNow').onclick = applyUpdate;
    bar.querySelector('#upLater').onclick = () => { laterUntil = Date.now() + 3600e3; drawUpdate(); };
  }
  const box = $('#upBox');
  if (!box) return;
  box.innerHTML = `<p class="muted small">גרסה ${VERSION}${updateReady() ? ' · יש גרסה חדשה' : ''}</p>` + (updateReady()
    ? '<button class="primary" id="upSet">⬇️ עדכון עכשיו</button>' : '<button id="upCheck">🔄 בדיקת עדכונים</button>');
  $('#upSet')?.addEventListener('click', applyUpdate);
  $('#upCheck')?.addEventListener('click', checkUpdate);
}

function applyUpdate() {
  if (updating) return;
  updating = true;
  toast('מעדכן…', 8000);
  if (!swReg?.waiting) { location.reload(); return; }
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  swReg.waiting.postMessage('skipWaiting');
  setTimeout(() => location.reload(), 6000); // por garantia
}

// espera a versão que está baixando ficar pronta (true) ou falhar (false)
const installed = w => new Promise(r => {
  const f = () => { if (w.state !== 'installing') { w.removeEventListener('statechange', f); r(w.state !== 'redundant'); } };
  w.addEventListener('statechange', f);
  f();
});

async function checkUpdate() {
  if (!swReg) { toast('העדכון אינו זמין בדפדפן הזה'); return; }
  toast('בודק…', 20000);
  try {
    await swReg.update();
    const w = swReg.installing;
    if (w && !(await installed(w))) throw new Error('install');
    laterUntil = 0;
    drawUpdate();
    toast(updateReady() ? 'יש גרסה חדשה' : 'האפליקציה מעודכנת ✓');
  } catch { toast('הבדיקה נכשלה. בדקו את החיבור לאינטרנט ונסו שוב.', 5000); }
}

function watchUpdates(reg) {
  swReg = reg;
  reg.addEventListener('updatefound', () => { if (reg.installing) installed(reg.installing).then(drawUpdate); });
  if (reg.installing) installed(reg.installing).then(drawUpdate);
  drawUpdate();
  const check = () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); };
  document.addEventListener('visibilitychange', check); // ao voltar para o app
  window.addEventListener('online', check);
  setInterval(check, 30 * 60e3);
}

function header(text, back = '#/') {
  return `<div class="top"><button class="back" data-href="${back}" aria-label="חזרה">›</button><h1>${text}</h1></div>`;
}

app.addEventListener('click', e => {
  const b = e.target.closest('[data-href]');
  if (b) go(b.dataset.href);
});

// ---------------- início ----------------
async function home() {
  const chapters = await db.chapterList();
  app.innerHTML = `
    <h1 style="margin-top:18px">משנה בדרך</h1>
    <p class="muted">הקריאה שלך, שינון, והשיעור של משנה יומית.</p>
    <div class="home-cards">
      <button class="home-card main" data-href="#/study"><b>🚗 לימוד ברכב</b><span>${chapters.length ? (chapters.length === 1 ? 'פרק אחד מוקלט' : chapters.length + ' פרקים מוקלטים') : 'קודם מקליטים פרק'}</span></button>
      <button class="home-card" data-href="#/upload"><b>🎙️ הקלטת פרק</b><span>קוראים פרק, והאפליקציה מחלקת אותו למשניות</span></button>
      <button class="home-card" data-href="#/settings"><b>⚙️ הגדרות</b><span>חזרות, שינון, גיבוי</span></button>
    </div>
    ${speechSupported || settings.check === 'audio' ? '' : '<div class="card warn small">בדפדפן הזה אין זיהוי דיבור, ולכן השינון כבוי. באנדרואיד פתחו את האפליקציה ב־Chrome.</div>'}`;
}

// ---------------- escolher capítulo para gravar ----------------
function tractateOptions(sel) {
  let html = '', seder = '';
  for (const t of TRACTATES) {
    if (t.seder !== seder) { if (seder) html += '</optgroup>'; seder = t.seder; html += `<optgroup label="${esc(seder)}">`; }
    html += `<option value="${t.id}" ${t.id === sel ? 'selected' : ''}>${esc(t.he)}</option>`;
  }
  return html + '</optgroup>';
}

async function upload() {
  const last = (await db.get('kv', 'lastUpload')) || { tid: 'Mishnah_Berakhot', ch: 1 };
  app.innerHTML = `${header('הקלטת פרק')}
    <label class="field"><span>מסכת</span><select id="tr">${tractateOptions(last.tid)}</select></label>
    <label class="field"><span>פרק</span><select id="ch"></select></label>
    <div id="info" class="muted small"></div>
    <div class="spacer"></div>
    <button class="big primary" id="rec">🎙️ הקלטה עכשיו</button>
    <div class="spacer"></div>
    <button class="big" id="file">📁 העלאת קובץ שמע</button>
    <input type="file" id="fileIn" accept="audio/*,.m4a,.mp3,.aac,.wav,.ogg,.opus,.webm" hidden>
    <p class="muted small">בהקלטה כאן לוחצים "המשנה הבאה" בסוף כל משנה: כל משנה נשמרת בקובץ משלה, ואחר כך אפשר להקליט מחדש משנה אחת בלבד.
      בהעלאת קובץ האפליקציה מחפשת את ההפסקות בין המשניות, ואפשר לתקן אחר כך.</p>`;
  const trSel = $('#tr'), chSel = $('#ch');
  const fillCh = async keep => {
    const tr = byId[trSel.value];
    chSel.innerHTML = tr.ch.map((n, i) => `<option value="${i + 1}">פרק ${gem(i + 1)} · ${n} משניות</option>`).join('');
    if (keep) chSel.value = String(Math.min(keep, tr.ch.length));
    await info();
  };
  const info = async () => {
    const have = await db.get('chapters', chKey(trSel.value, chSel.value));
    $('#info').textContent = have ? '⚠️ הפרק הזה כבר מוקלט. הקלטה חדשה תחליף את כולו. כדי לתקן משנה אחת, הקליטו אותה מחדש בדף הפרק (לימוד ← הפרק).' : '';
  };
  trSel.onchange = () => fillCh(1);
  chSel.onchange = info;
  await fillCh(last.ch);
  const remember = () => db.put('kv', 'lastUpload', { tid: trSel.value, ch: +chSel.value });
  $('#rec').onclick = async () => { await remember(); go(`#/record/${trSel.value}/${chSel.value}`); };
  $('#file').onclick = () => $('#fileIn').click();
  $('#fileIn').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    await remember();
    pendingUpload = { blob: f, tid: trSel.value, ch: +chSel.value, source: 'file' };
    go(`#/review/${trSel.value}/${chSel.value}/new`);
  };
}

// gravação ou arquivo ainda não salvos, passados para a tela de revisão
let pendingUpload = null;

// ---------------- áudio do capítulo ----------------
// Capítulo gravado no app: um arquivo por mishna (parts). Capítulo antigo ou enviado como arquivo: um áudio só (audio + cuts).
// Uma mishna regravada num capítulo antigo vira parts: as outras apontam para o trecho do áudio antigo (range).
const nOf = rec => rec.n || rec.parts?.length || rec.cuts.length - 1;
async function chapterAudio(rec) {
  if (!rec.parts) return { raw: await A.decode(rec.audio), cuts: rec.cuts };
  let whole = null;
  const list = [];
  for (const p of rec.parts) {
    if (p.blob) list.push(await A.decode(p.blob));
    else { whole ||= await A.decode(rec.audio); list.push(A.sliceBuffer(whole, p.range[0], p.range[1])); }
  }
  const { buf, cuts } = A.concatBuffers(list);
  return { raw: buf, cuts };
}
// o que se ouve: com menos ruído de fundo (a comparação no שינון usa o original)
const forEars = raw => (settings.denoise ? A.denoise(raw) : raw);

// ---------------- gravar no app ----------------
// Cada "המשנה הבאה" fecha o arquivo da mishna e abre outro. only = regravar só essa mishna.
async function record(tid, ch, only) {
  const tr = byId[tid]; ch = +ch; only = +only || 0;
  const back = only ? `#/chapter/${tid}/${ch}` : '#/upload';
  app.innerHTML = `${header(title(tr, ch), back)}<p class="muted">טוען את הטקסט…</p>`;
  const text = await chapterText(tr, ch);
  const old = only ? await db.get('chapters', chKey(tid, ch)) : null;
  if (only && (!old || only > nOf(old))) { go('#/upload'); return; }
  const first = only ? only - 1 : 0, last = only ? only - 1 : text.length - 1;
  let cur = first, rec = null, stream = null, files = [], durs = [], tick, busy = false;
  const elapsed = () => durs.reduce((a, b) => a + b, 0) + (rec ? rec.elapsed() : 0);
  const draw = () => {
    const recording = !!rec;
    app.innerHTML = `${header(title(tr, ch), back)}
      <div class="row"><span class="timer" id="timer">${recording ? '<span class="rec-dot"></span> ' : ''}${fmt(elapsed())}</span>
        <span class="grow"></span><span class="muted">${only ? `הקלטה מחדש של משנה ${gem(only)}` : `משנה ${cur + 1} מתוך ${text.length}`}</span></div>
      <div class="prompter"><div class="label">משנה ${gem(cur + 1)}</div><div class="he">${esc(text[cur])}</div></div>
      ${cur < last ? `<div class="prompter next"><div class="label">הבאה: משנה ${gem(cur + 2)}</div><div class="he">${esc(text[cur + 1])}</div></div>` : ''}
      <div style="position:sticky;bottom:12px;display:grid;gap:10px">
      ${!recording ? `<button class="huge primary" id="start">🎙️ התחלת הקלטה</button>
        <p class="muted small center">${only ? `קוראים את משנה ${gem(only)} ולוחצים "סיום". שאר המשניות נשארות כמו שהן.` : 'מתחילים לקרוא את משנה א. בסוף כל משנה לוחצים "הבאה": כל משנה נשמרת בקובץ משלה, ואפשר להקליט אותה מחדש לבד.'}</p>` : `
        <button class="huge primary" id="next">${cur < last ? 'המשנה הבאה ‹' : '✓ סיום'}</button>
        <div class="controls">
          <button id="undo" ${cur === first ? 'disabled' : ''}>↶<small>אחורה</small></button>
          <button id="pause">${rec.paused() ? '▶' : '⏸'}<small>${rec.paused() ? 'המשך' : 'השהיה'}</small></button>
          <button id="stop" class="danger">✕<small>ביטול</small></button>
        </div>`}
      </div>`;
    $('#start')?.addEventListener('click', start);
    $('#next')?.addEventListener('click', next);
    $('#undo')?.addEventListener('click', undo);
    $('#pause')?.addEventListener('click', () => { rec.paused() ? rec.resume() : rec.pause(); draw(); });
    $('#stop')?.addEventListener('click', async () => {
      if (!confirm('למחוק את ההקלטה הזאת?')) return;
      await stopAll(); go(back);
    });
  };
  const stopAll = async () => { clearInterval(tick); if (rec) await rec.stop(); rec = null; stream?.getTracks().forEach(t => t.stop()); stream = null; };
  const start = async () => {
    try {
      A.ac();
      stream = await A.openStream();
      rec = await A.startRecorder(stream);
    } catch (e) {
      toast('אין גישה למיקרופון: ' + e.message, 5000);
      return;
    }
    await wake(true);
    tick = setInterval(() => { const t = document.getElementById('timer'); if (t && rec) t.innerHTML = '<span class="rec-dot"></span> ' + fmt(elapsed()); }, 250);
    draw();
  };
  // fecha o arquivo desta mishna
  const close = async () => { const d = rec.elapsed(), blob = await rec.stop(); rec = null; return [blob, d]; };
  const next = async () => {
    if (busy) return;
    busy = true;
    try {
      const [blob, d] = await close();
      files.push(blob); durs.push(d);
      if (cur < last) {
        cur++;
        rec = await A.startRecorder(stream);
        draw();
        return;
      }
      await stopAll();
      await save();
    } finally { busy = false; }
  };
  // volta para a mishna anterior: ela e a atual são gravadas de novo
  const undo = async () => {
    if (busy || cur === first) return;
    busy = true;
    try {
      await close();
      files.pop(); durs.pop();
      cur--;
      rec = await A.startRecorder(stream);
      draw();
    } finally { busy = false; }
  };
  const save = async () => {
    const key = chKey(tid, ch);
    if (only) {
      const cur0 = await db.get('chapters', key);
      const parts = cur0.parts ? cur0.parts.slice() : cur0.cuts.slice(0, -1).map((a, i) => ({ range: [a, cur0.cuts[i + 1]] }));
      parts[only - 1] = { blob: files[0] };
      await db.put('chapters', key, { ...cur0, parts, n: nOf(cur0), updated: Date.now() });
      toast(`משנה ${gem(only)} נשמרה ✓`);
    } else {
      const was = await db.get('chapters', key);
      await db.put('chapters', key, {
        key, tid, ch, n: text.length, parts: files.map(blob => ({ blob })), mime: files[0]?.type,
        created: was?.created || Date.now(), updated: Date.now(),
      });
      toast('הפרק נשמר ✓');
    }
    navigator.storage?.persist?.();
    go(`#/chapter/${tid}/${ch}`);
  };
  onLeave(async () => { await stopAll(); await wake(false); });
  draw();
}

// ---------------- revisar cortes ----------------
async function review(tid, ch, mode) {
  const tr = byId[tid]; ch = +ch;
  const back = mode === 'new' ? '#/upload' : `#/chapter/${tid}/${ch}`;
  app.innerHTML = `${header('כיוון חיתוכים · ' + title(tr, ch), back)}<p class="muted">מכין את השמע…</p>`;
  const text = await chapterText(tr, ch);
  let blob, cuts, isNew = mode === 'new';
  if (isNew) {
    if (!pendingUpload || pendingUpload.tid !== tid || pendingUpload.ch !== ch) { go('#/upload'); return; }
    blob = pendingUpload.blob;
  } else {
    const rec = await db.get('chapters', chKey(tid, ch));
    if (!rec) { go('#/study'); return; }
    if (rec.parts) { go(`#/chapter/${tid}/${ch}`); return; } // um arquivo por mishna: não há cortes para ajustar
    blob = rec.audio;
    cuts = rec.cuts;
  }
  let buf;
  try { buf = await A.decode(blob); } catch (e) { throw new Error('לא הצלחתי לקרוא את קובץ השמע. נסו MP3 או M4A. (' + e.message + ')'); }
  if (isNew) {
    if (pendingUpload.source === 'rec') {
      const m = pendingUpload.marks.slice();
      m[m.length - 1] = buf.duration;
      cuts = A.snapCuts(buf, m.map(t => Math.min(t, buf.duration)));
    } else {
      cuts = A.autoCuts(buf, text.map(letters));
    }
  }
  let playing = null;
  const stopPlay = () => { playing?.abort(); playing = null; };
  const play = async (a, b) => {
    stopPlay();
    const ctl = new AbortController();
    playing = ctl;
    await A.playRange(buf, a, b, ctl.signal);
    if (playing === ctl) playing = null;
  };
  onLeave(stopPlay);
  const draw = () => {
    app.innerHTML = `${header('כיוון חיתוכים · ' + title(tr, ch), back)}
      <p class="muted small">${isNew && pendingUpload.source === 'file' ? 'החיתוכים נקבעו לפי ההפסקות בקריאה. ' : ''}לחצו ▶ כדי לשמוע כל משנה. אם ההתחלה לא במקום, תקנו בכפתורים ושמעו שוב ("▶ התחלה" משמיע רק את השניות הראשונות).</p>
      ${text.map((t, i) => `
        <div class="cut">
          <div class="row"><b class="he" style="font-size:22px;color:var(--accent)">משנה ${gem(i + 1)}</b><span class="grow"></span>
            <span class="muted small">${fmt(cuts[i])} – ${fmt(cuts[i + 1])}</span>
            <button data-play="${i}">▶</button></div>
          <div class="he">${esc(t)}</div>
          ${i > 0 ? `<div class="nudge">
            <button data-n="${i}" data-d="-1">−1 שנ׳</button><button data-n="${i}" data-d="-0.25">−¼ שנ׳</button>
            <button data-n="${i}" data-d="0.25">+¼ שנ׳</button><button data-n="${i}" data-d="1">+1 שנ׳</button>
          </div><div class="row" style="margin-top:6px"><button class="ghost small" data-head="${i}">▶ התחלה</button></div>` : ''}
        </div>`).join('')}
      <div class="spacer"></div>
      <button class="big primary" id="save">✓ שמירת הפרק</button>`;
    $$('[data-play]').forEach(b => b.onclick = () => { const i = +b.dataset.play; play(...A.trimRange(buf, cuts[i], cuts[i + 1])); });
    $$('[data-head]').forEach(b => b.onclick = () => { const i = +b.dataset.head; play(cuts[i], cuts[i] + 3); });
    $$('[data-n]').forEach(b => b.onclick = () => {
      const i = +b.dataset.n;
      cuts[i] = Math.min(cuts[i + 1] - 0.3, Math.max(cuts[i - 1] + 0.3, cuts[i] + +b.dataset.d));
      const y = window.scrollY; draw(); window.scrollTo(0, y);
      play(cuts[i], cuts[i] + 3);
    });
    $('#save').onclick = async () => {
      stopPlay();
      await db.put('chapters', chKey(tid, ch), {
        key: chKey(tid, ch), tid, ch, cuts, audio: blob, mime: blob.type, n: text.length,
        created: isNew ? Date.now() : undefined, updated: Date.now(),
      });
      navigator.storage?.persist?.();
      pendingUpload = null;
      toast('הפרק נשמר ✓');
      go(`#/chapter/${tid}/${ch}`);
    };
  };
  draw();
}

// ---------------- lista para estudar ----------------
async function study() {
  const chapters = await db.chapterList();
  const order = Object.fromEntries(TRACTATES.map((t, i) => [t.id, i]));
  chapters.sort((a, b) => order[a.tid] - order[b.tid] || a.ch - b.ch);
  const groups = {};
  for (const c of chapters) (groups[c.tid] ||= []).push(c);
  app.innerHTML = `${header('לימוד')}
    ${chapters.length ? '' : '<div class="card"><p>עוד לא הוקלט אף פרק.</p><button class="primary" data-href="#/upload">🎙️ הקלטת הפרק הראשון</button></div>'}
    ${Object.entries(groups).map(([tid, list]) => `
      <h2 class="he" style="text-align:start">${esc(byId[tid].he)}</h2>
      <div class="list">${list.map(c => `
        <button class="item" data-href="#/chapter/${tid}/${c.ch}">
          <span class="num">${gem(c.ch)}</span><span class="grow">פרק ${gem(c.ch)}</span><span class="chip">${c.n} משניות</span>
        </button>`).join('')}</div>`).join('')}`;
}

// ---------------- capítulo ----------------
async function chapter(tid, ch) {
  const tr = byId[tid]; ch = +ch;
  const rec = await db.get('chapters', chKey(tid, ch));
  if (!rec) { go('#/study'); return; }
  let lessons = [], lessonErr = '';
  try {
    lessons = await Promise.all(Array.from({ length: nOf(rec) }, async (_, i) => {
      const l = await L.lessonOf(tr, ch, i + 1);
      if (!l) return null;
      const { merged } = await L.allMarks(l.id);
      return { ...l, exact: merged[ch + ':' + (i + 1)] != null };
    }));
  } catch (e) { lessonErr = e.message; }
  const lessonInfo = i => { const l = lessons[i]; return l ? `שיעור ${l.n}${l.exact ? ' ✓' : ''}` : ''; };
  const n = nOf(rec);
  app.innerHTML = `${header(title(tr, ch), '#/study')}
    <button class="huge primary" data-href="#/car/${tid}/${ch}/1">🚗 מתחילים מההתחלה</button>
    <h2>בחירת משנה</h2>
    <div class="mgrid">${Array.from({ length: n }, (_, i) => `
      <button data-href="#/car/${tid}/${ch}/${i + 1}">${gem(i + 1)}<small>${lessonInfo(i)}</small></button>`).join('')}</div>
    <h2>הקלטה מחדש של משנה אחת</h2>
    <p class="muted small">רק המשנה שבוחרים מוקלטת מחדש. השאר נשארות כמו שהן.</p>
    <div class="list">${Array.from({ length: n }, (_, i) => `
      <div class="item"><span class="num">${gem(i + 1)}</span><span class="grow">משנה ${gem(i + 1)}</span>
        <button data-hear="${i}" aria-label="השמעה">▶</button><button data-href="#/record/${tid}/${ch}/${i + 1}" aria-label="הקלטה מחדש">🎙️</button></div>`).join('')}</div>
    <div class="spacer"></div>
    ${lessonErr ? `<p class="muted small">${esc(lessonErr)}</p>` : lessons.some(Boolean) ? '' : '<p class="muted small">לא מצאתי באתר משנה יומית שיעורים לפרק הזה, ולכן ברכב יהיו רק הקריאה והשינון.</p>'}
    <div class="row">
      ${rec.parts ? '' : `<button data-href="#/review/${tid}/${ch}/edit">✂️ כיוון חיתוכים</button>`}
      <button data-href="#/record/${tid}/${ch}">🎙️ הקלטת כל הפרק מחדש</button>
      <button class="danger" id="del">🗑 מחיקה</button>
    </div>`;
  // ouvir uma mishna (para decidir se vale regravar)
  let audio = null, playing = null;
  const stopPlay = () => { playing?.abort(); playing = null; };
  onLeave(stopPlay);
  $$('[data-hear]').forEach(b => b.onclick = async () => {
    stopPlay();
    const ctl = (playing = new AbortController()), i = +b.dataset.hear;
    if (!audio) { toast('טוען…', 1500); const { raw, cuts } = await chapterAudio(rec); audio = { buf: forEars(raw), raw, cuts }; }
    if (ctl.signal.aborted) return;
    await A.playRange(audio.buf, ...A.trimRange(audio.raw, audio.cuts[i], audio.cuts[i + 1]), ctl.signal);
  });
  $('#del').onclick = async () => {
    if (!confirm(`למחוק את ההקלטה של ${title(tr, ch)}? אי אפשר לבטל את זה.`)) return;
    await db.del('chapters', chKey(tid, ch));
    go('#/study');
  };
}

// ---------------- tela acordada ----------------
let wakeLock = null, wantWake = false;
async function wake(on) {
  wantWake = on;
  try {
    if (on && !wakeLock && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && wantWake) wake(true); });

// ---------------- modo carro ----------------
async function car(tid, ch, m) {
  const tr = byId[tid];
  let pos = { ch: +ch, m: +m };
  let chap = null, buf = null, raw = null, text = null;
  let stageCtl = null;          // aborta a etapa atual (pular)
  let sessionOver = false;
  let paused = false, resumeWait = null;
  let skipTo = null;            // 'repeat' | 'next' | 'prev'

  app.innerHTML = `<div class="car">
    <div class="top"><button class="back" id="exit" aria-label="יציאה">›</button><h1 id="ttl" class="he" style="text-align:start"></h1>
      <button class="ghost small" id="adj" title="כיוון השיעור">🎧 כיוון</button></div>
    <div class="progress"><div id="prog"></div></div>
    <div class="stage" id="stage">…</div>
    <div class="mtext" id="mtext"></div>
    <div class="heard" id="heard"></div>
    <div class="controls seek" id="seek" style="display:none">
      <button id="bBack15">−15<small>שניות אחורה</small></button>
      <button id="bFwd15">+15<small>שניות קדימה</small></button>
    </div>
    <div class="controls car-controls">
      <button id="bPrev">⏮<small>משנה קודמת</small></button>
      <button id="bPause">⏸<small>השהיה</small></button>
      <button id="bSkip">⏭<small>דילוג על שלב</small></button>
    </div>
    <button class="big" id="bNext">המשנה הבאה ‹</button>
  </div>`;
  const stageEl = $('#stage'), textEl = $('#mtext'), heardEl = $('#heard'), prog = $('#prog');
  const setStage = (cls, msg) => { stageEl.className = 'stage ' + cls; stageEl.textContent = msg; };
  let tokens = [];
  const paint = (range, okArr) => {
    textEl.innerHTML = tokens.map((t, i) => {
      let c = 'w';
      if (okArr) c += okArr[i] == null ? ' dim' : okArr[i] ? ' ok' : ' miss';
      else if (range && (i < range[0] || i >= range[1])) c += ' dim';
      else if (range) c += ' cur';
      return `<span class="${c}">${esc(t.disp)}</span>`;
    }).join(' ');
  };

  const waitIfPaused = async () => { while (paused && !sessionOver) await new Promise(r => (resumeWait = r)); };
  const newStage = () => { stageCtl = new AbortController(); return stageCtl.signal; };
  const setPaused = p => {
    paused = p;
    $('#bPause').innerHTML = p ? '▶<small>המשך</small>' : '⏸<small>השהיה</small>';
    if (p) { A.ac().suspend(); L.pause(); stageCtl?.abort('pause'); }
    else { A.ac().resume(); resumeWait?.(); }
  };

  $('#exit').onclick = () => go(`#/chapter/${tid}/${pos.ch}`);
  $('#bPause').onclick = () => setPaused(!paused);
  $('#bSkip').onclick = () => { if (paused) setPaused(false); stageCtl?.abort('skip'); };
  $('#bNext').onclick = () => { skipTo = 'next'; if (paused) setPaused(false); stageCtl?.abort('jump'); };
  $('#bPrev').onclick = () => { skipTo = 'prev'; if (paused) setPaused(false); stageCtl?.abort('jump'); };
  $('#adj').onclick = () => openCalibration();
  // ±15 s no שיעור (só aparecem enquanto o שיעור toca)
  const showSeek = on => { $('#seek').style.display = on ? '' : 'none'; };
  const seek = d => { const au = L.audio; au.currentTime = Math.max(0, Math.min((au.duration || 0) - 0.5, au.currentTime + d)); };
  $('#bBack15').onclick = () => seek(-15);
  $('#bFwd15').onclick = () => seek(15);

  onLeave(async () => { sessionOver = true; stageCtl?.abort('exit'); resumeWait?.(); L.pause(); A.ac().resume(); await wake(false); });
  A.ac();
  await wake(true);
  setupMediaSession();

  async function loadChapter(c) {
    if (chap && chap.ch === c) return true;
    const r = await db.get('chapters', chKey(tid, c));
    if (!r) return false;
    const ca = await chapterAudio(r);
    chap = { ...r, cuts: ca.cuts };
    raw = ca.raw;
    buf = forEars(raw);
    text = await chapterText(tr, c);
    return true;
  }

  // tempo de cada palavra na gravação: bounds[i] = {s: fim da palavra i-1, e: começo da palavra i},
  // alinhado com as pausas da leitura (A.wordBounds)
  let bounds = [];
  const wordFrom = (seg, w) => (w <= 0 ? seg[0] : Math.max(seg[0], bounds[w].e - 0.12));
  const wordTo = (seg, w) => (w >= tokens.length ? seg[1] : Math.min(seg[1], bounds[w].s + 0.2));
  const playWords = (seg, w0, w1, signal) => A.playRange(buf, wordFrom(seg, w0), wordTo(seg, w1), signal);

  // nas pontas internas de uma parte o corte do áudio é estimado: tolera uma palavra a menos ali
  const softOf = (a, b) => ({ softStart: a > 0 ? 1 : 0, softEnd: b < tokens.length ? 1 : 0 });
  const passes = r => Math.round(r.score * 100) >= settings.threshold && !r.serious;

  // Avalia a repetição do trecho [w0,w1). O usuário pode ter continuado além do trecho:
  // alinha com o resto da mishna e vê até onde as palavras continuam batendo.
  // Devolve { res, end }: end = até onde ele chegou (índice de palavra, exclusivo).
  function judge(w0, w1, heard) {
    const n = tokens.length;
    const part = compare(tokens.slice(w0, w1), heard, softOf(w0, w1));
    if (w1 < n) {
      const all = compare(tokens.slice(w0), heard, { freeEnd: true });
      let reach = -1, hits = 0;
      for (let k = w1 - w0; k < all.ok.length; k++) {
        if (!all.ok[k]) continue;
        hits++;
        // pelo menos 2 palavras certas depois do trecho, e a maioria das palavras até ali
        if (hits >= 2 && hits >= 0.6 * (k - (w1 - w0) + 1)) reach = k;
      }
      if (reach >= 0) {
        let end = w0 + reach + 1;
        // faltou só a última palavra da frase (o reconhecimento costuma perdê-la): conta a frase toda
        if (end < n && (end + 1 === n || tokens[end].brk === 2)) end++;
        const ext = compare(tokens.slice(w0, end), heard, softOf(w0, end));
        if (passes(ext) || !passes(part)) return { res: ext, end };
      }
    }
    return { res: part, end: w1 };
  }

  // ---- comparação som com som: a gravação do usuário é a referência ----
  let ref = null; // análise da gravação desta mishna (tempos contados a partir de seg[0])
  const audioCheck = () => settings.check === 'audio';
  async function loadRef(seg) {
    const a = Math.max(0, Math.round(seg[0] * raw.sampleRate)), b = Math.round(seg[1] * raw.sampleRate);
    ref = M.analyze(await A.resample(raw.getChannelData(0).slice(a, b), raw.sampleRate, M.RATE));
  }
  // palavras que caem dentro de [a,b] (s, na gravação inteira)
  const wordsIn = (seg, a, b, w0, w1) => {
    const out = [];
    for (let w = w0; w < w1; w++) {
      const s = w ? bounds[w].e : seg[0], e = w + 1 < tokens.length ? bounds[w + 1].s : seg[1];
      if ((s + e) / 2 > a && (s + e) / 2 < b || Math.min(e, b) - Math.max(s, a) > 0.5 * (b - a)) out.push(w);
    }
    return out;
  };

  // Devolve o mesmo formato do texto, mais spots = onde errou (tempos na gravação e na repetição)
  function judgeAudio(seg, w0, w1, att, prev) {
    const n = tokens.length, t0 = seg[0];
    const r = M.judge(ref, att, wordFrom(seg, w0) - t0 + (w0 ? 0.12 : 0), (w1 >= n ? seg[1] : bounds[w1].s) - t0, M.LEVELS[settings.level] || M.LEVELS.normal);
    if (r.silent) return null;
    // disse duas vezes a mesma coisa no mesmo lugar, depois de ouvir a correção: é o jeito dele de falar
    if (prev) r.bad = r.bad.filter(b => b.skip || !prev.r.bad.some(p => !p.skip && p.a < b.b && b.a < p.b && M.sameSaying(prev.att, [p.qa, p.qb], att, [b.qa, b.qb])));
    let end = w1;
    while (end < n && (end + 1 >= n ? seg[1] : bounds[end + 1].s) - t0 <= r.endT + 0.3) end++;
    if (end < w1 + 2 && end < n) end = w1;
    if (end > w1 && end < n && (end + 1 === n || tokens[end].brk === 2)) end++;
    const grade = (to, bad) => {
      const ok = new Array(to - w0).fill(true), spots = bad.map(b => ({ ...b, a: b.a + t0, b: b.b + t0 }));
      for (const s of spots) for (const w of wordsIn(seg, s.a, s.b, w0, to)) ok[w - w0] = false;
      const lost = bad.reduce((s, b) => s + b.n, 0);
      return { res: { ok, score: Math.max(0, 1 - lost / (r.frames || 1)), serious: bad.some(b => b.hard) }, end: to, spots, r };
    };
    const full = grade(end, r.bad);
    if (end === w1 || passes(full.res)) return full;
    // foi além e errou só na parte a mais: vale o trecho pedido
    const lim = (w1 >= n ? seg[1] : bounds[w1].s) - t0;
    const part = grade(w1, r.bad.filter(b => b.a < lim));
    return passes(part.res) ? part : full;
  }

  // Correção: o que o usuário disse, a mesma palavra na gravação, e depois o trecho certo da gravação
  async function correct(seg, w0, end, res, spots, said) {
    const n = tokens.length;
    const play = async (msg, fn) => {
      await waitIfPaused();
      if (sessionOver || skipTo) return false;
      const signal = newStage();
      if (msg) setStage('wrong', msg);
      await fn(signal);
      if (signal.aborted && signal.reason !== 'pause') return false;
      await A.sleep(350, signal);
      return !signal.aborted || signal.reason === 'pause';
    };
    let list;
    if (spots) {
      list = [...spots].sort((x, y) => (y.hard ? 1 : 0) - (x.hard ? 1 : 0) || y.n - x.n).slice(0, 2).sort((x, y) => x.a - y.a);
    } else {
      const m = w0 + Math.max(0, res.firstMiss);
      let k = m + 1;
      while (k < end && k < m + 3 && res.ok[k - w0] === false) k++;
      list = [{ w: [m, k] }];
    }
    for (const s of list) {
      const ws = s.w ? null : wordsIn(seg, s.a, s.b, w0, end);
      const range = s.w || (ws.length ? [ws[0], ws.at(-1) + 1] : null);
      if (range) paint(range);
      const label = range ? ` "${tokens.slice(range[0], Math.min(range[1], range[0] + 3)).map(t => t.disp).join(' ')}"` : '';
      if (spots && said && !s.skip && s.qa >= 0 && s.qb - s.qa > 0.2) {
        const a = Math.max(0, s.qa - 0.15), b = s.qb + 0.15;
        if (!(await play('כך אמרתם:', sig => A.playRange(said, a, b, sig)))) return;
      }
      // a palavra certa, da gravação
      const msg = s.skip ? `דילגתם על${label}:` : `כך בהקלטה:${label}`;
      if (!(await play(msg, sig => (s.w ? playWords(seg, s.w[0], s.w[1], sig)
        : A.playRange(buf, Math.max(seg[0], s.a - 0.15), Math.min(seg[1], s.b + 0.15), sig))))) return;
    }
    // e o trecho certo: a parte inteira, ou (se for longa) a frase em que errou
    let p0 = w0, p1 = end;
    if (end - w0 > settings.partMax * 1.5) {
      const miss = w0 + Math.max(0, res.ok.indexOf(false));
      const last = w0 + Math.max(0, res.ok.lastIndexOf(false));
      p0 = Math.max(w0, phraseAround(tokens, miss)[0]);
      p1 = Math.min(end, Math.max(phraseAround(tokens, miss)[1], Math.min(miss + 4, n), last - miss < 6 ? last + 1 : 0));
    }
    paint([p0, p1]);
    await play('הקשיבו לקטע הנכון', sig => playWords(seg, p0, p1, sig));
  }

  // ---- uma unidade de שינון (parte ou mishna inteira) ----
  // Devolve até onde o usuário chegou se passou (pode ser além de w1), ou null se não passou.
  async function drill(seg, [w0, w1], label, playFirst) {
    const n = tokens.length;
    const restDur = wordTo(seg, n) - wordFrom(seg, w0);
    const maxMs = restDur * 1800 + 6000;
    let prev = null; // tentativa anterior (som com som)
    let heardFirst = !playFirst;
    for (let attempt = 1; attempt <= settings.attempts; attempt++) {
      await waitIfPaused();
      if (sessionOver || skipTo) return;
      let signal = newStage();
      if (!heardFirst) {
        setStage('listen', `הקשיבו: ${label}`);
        paint([w0, w1]);
        await playWords(seg, w0, w1, signal);
        if (signal.aborted) { if (signal.reason === 'pause') { attempt--; continue; } return; }
        heardFirst = true;
        await A.sleep(400, signal);
      }
      const ask = `תורכם: חזרו על ${label}${attempt > 1 ? ` (ניסיון ${attempt})` : ''}`;
      setStage('turn', ask);
      paint([w0, w1]);
      heardEl.textContent = '';
      let out = null, said = null, att = null;
      let mic = null;
      try {
        if (audioCheck()) {
          mic = await A.openMic();
          await A.cue('turn');
          const stop = new AbortController();
          stageEl.onclick = () => stop.abort();
          heardEl.textContent = 'אפשר לגעת במסגרת למעלה כשסיימתם';
          const rec = signal.aborted ? null : await mic.listen({ maxMs, signal, stop: stop.signal, onState: () => setStage('turn', ask + ' · מקשיב…') });
          stageEl.onclick = null;
          mic.close();
          heardEl.textContent = '';
          if (rec && !signal.aborted) {
            setStage('turn', 'בודק…');
            await A.sleep(30); // deixa a tela atualizar antes da conta
            att = M.analyze(await A.resample(rec.data, rec.rate, M.RATE));
            said = A.toBuffer(rec.data, rec.rate);
            out = judgeAudio(seg, w0, w1, att, prev);
          }
        } else {
          await A.cue('turn');
          const heard = await listen({ maxMs, signal, onText: t => (heardEl.textContent = t) });
          if (heard) out = judge(w0, w1, heard);
        }
      } catch (e) {
        mic?.close();
        stageEl.onclick = null;
        const denied = e.name === 'NotAllowedError';
        toast(denied ? 'המיקרופון חסום. אשרו גישה למיקרופון לאתר הזה.' : e.message, 5000);
        settings.shinun = false;
        return;
      }
      if (signal.aborted) {
        if (signal.reason === 'pause') { attempt--; continue; }
        return;
      }
      if (!out) {
        setStage('wrong', 'לא שמעתי כלום. עוד פעם.');
        await A.cue('bad');
        continue;
      }
      const { res, end, spots } = out;
      const okArr = new Array(n);
      res.ok.forEach((v, i) => (okArr[w0 + i] = v));
      paint(null, okArr);
      const pct = Math.round(res.score * 100);
      if (passes(res)) {
        const more = end > w1 ? ` · המשכתם עד ${end >= n ? 'סוף המשנה' : `"${tokens[end - 1].disp}"`}` : '';
        setStage('good', `יפה מאוד! ${pct}%${more}`);
        await A.cue('ok');
        await A.sleep(end > w1 ? 1500 : 900, signal);
        return end;
      }
      setStage('wrong', `${pct}%. הקשיבו לתיקון`);
      await A.cue('bad');
      await correct(seg, w0, end, res, spots, said);
      if (stageCtl.signal.aborted && stageCtl.signal.reason !== 'pause') return;
      prev = att ? { att, r: out.r } : null;
    }
    // não chegou lá: segue (a correção acabou de tocar o trecho certo)
    return null;
  }

  // onde a aula desta mishna começa e termina
  async function lessonSegment(c, i) {
    const lesson = await L.lessonOf(tr, c, i);
    if (!lesson) return null;
    const dur = await L.load(lesson.url);
    const weights = await Promise.all(lesson.members.map(async ([x, y]) => letters((await chapterText(tr, x))[y - 1] || '') || 1));
    const { user: marks, merged } = await L.allMarks(lesson.id);
    return { lesson, marks, dur, ...L.segmentTimes(lesson, merged, weights, dur), userMark: marks[lesson.members[lesson.index].join(':')] != null };
  }

  async function lessonStage(from = null) {
    let s;
    try {
      setStage('lesson', 'טוען את השיעור…');
      s = await lessonSegment(pos.ch, pos.m);
    } catch (e) {
      setStage('wrong', e.message);
      await A.sleep(2500);
      return;
    }
    if (!s) {
      setStage('lesson', 'אין באתר שיעור על המשנה הזאת');
      await A.sleep(1500);
      return;
    }
    const signal = newStage();
    const label = `שיעור ${s.lesson.n}${s.lesson.members.length > 1 ? ` · משנה ${s.lesson.index + 1} מתוך ${s.lesson.members.length}` : ''}${s.exact ? '' : ' (התחלה משוערת)'}`;
    setStage('lesson', label);
    paint(null);
    showSeek(true);
    await L.playSegment(s.lesson.url, from ?? s.start, s.end, {
      signal,
      onBlocked: () => {
        setStage('lesson', '▶ לחצו כאן כדי להשמיע את השיעור');
        stageEl.onclick = () => { stageEl.onclick = null; L.audio.play(); setStage('lesson', label); };
      },
    });
    stageEl.onclick = null;
    if (signal.aborted && signal.reason === 'pause') {
      const at = L.position();
      await waitIfPaused();
      if (!sessionOver && !skipTo) return lessonStage(at);
    }
  }

  async function runMishna() {
    // sem o silêncio do começo e do fim
    const seg = A.trimRange(raw, chap.cuts[pos.m - 1], chap.cuts[pos.m]);
    tokens = tokenize(text[pos.m - 1]);
    bounds = A.wordBounds(raw, seg, tokens.map(t => t.norm.length + 1), tokens.map(t => t.brk));
    $('#ttl').textContent = title(tr, pos.ch, pos.m);
    prog.style.width = (100 * pos.m / text.length) + '%';
    heardEl.textContent = '';
    showSeek(false);
    updateMediaSession();
    paint(null);
    // 1) ouvir a própria leitura N vezes
    for (let i = 1; i <= settings.repeats; i++) {
      await waitIfPaused();
      if (sessionOver || skipTo) return;
      const signal = newStage();
      setStage('listen', `השמעה ${i} מתוך ${settings.repeats}`);
      paint([0, tokens.length]);
      await A.playRange(buf, seg[0], seg[1], signal);
      if (signal.aborted) { if (signal.reason === 'pause') { i--; continue; } if (signal.reason === 'skip') break; return; }
      await A.sleep(700, signal);
    }
    // 2) שינון
    if (settings.shinun && (audioCheck() || speechSupported)) {
      if (audioCheck()) await loadRef(seg);
      const n = tokens.length, max = settings.partMax;
      // os trechos a partir da palavra a (refeito depois de cada trecho, porque o usuário pode ter ido além)
      const planFrom = a => splitParts(tokens.slice(a), max).map(([x, y]) => [x + a, y + a]);
      let whole = true;
      if (settings.parts && n > Math.round(max * 1.4) && planFrom(0).length >= 2) {
        for (let start = 0, k = 1; start < n && settings.shinun; k++) {
          const plan = planFrom(start);
          const end = await drill(seg, plan[0], `חלק ${k} מתוך ${k - 1 + plan.length}`, true);
          if (sessionOver || skipTo) return;
          // leu a mishna inteira de uma vez, do começo ao fim: não precisa repetir tudo de novo
          if (start === 0 && end >= n) whole = false;
          start = end ?? plan[0][1];
        }
      }
      if (whole && settings.shinun) {
        await drill(seg, [0, n], 'המשנה כולה', false);
        if (sessionOver || skipTo) return;
      }
    }
    // 3) aula
    if (settings.lesson) {
      await waitIfPaused();
      if (sessionOver || skipTo) return;
      await lessonStage();
      showSeek(false);
    }
  }

  // avança para a próxima mishna gravada (inclusive no perek seguinte)
  async function step(dir) {
    if (dir > 0) {
      if (pos.m < chap.cuts.length - 1) { pos.m++; return true; }
      if (await loadChapter(pos.ch + 1)) { pos = { ch: pos.ch + 1, m: 1 }; return true; }
      return false;
    }
    if (pos.m > 1) { pos.m--; return true; }
    if (pos.ch > 1 && await loadChapter(pos.ch - 1)) { pos = { ch: pos.ch - 1, m: chap.cuts.length - 1 }; return true; }
    return true;
  }

  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    try {
      ms.setActionHandler('play', () => setPaused(false));
      ms.setActionHandler('pause', () => setPaused(true));
      ms.setActionHandler('nexttrack', () => $('#bNext')?.click());
      ms.setActionHandler('previoustrack', () => $('#bPrev')?.click());
    } catch {}
    onLeave(() => { for (const a of ['play', 'pause', 'nexttrack', 'previoustrack']) try { ms.setActionHandler(a, null); } catch {} });
  }
  function updateMediaSession() {
    if ('mediaSession' in navigator && window.MediaMetadata) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: title(tr, pos.ch, pos.m), artist: 'משנה בדרך' });
    }
  }

  // calibração da aula (para usar parado)
  async function openCalibration() {
    setPaused(true);
    showDock(true);
    dockExtra.innerHTML = '<div class="card" style="margin:0">טוען את השיעור…</div>';
    let s;
    try { s = await lessonSegment(pos.ch, pos.m); } catch (e) { s = null; toast(e.message, 5000); }
    if (!s) { dockExtra.innerHTML = ''; showDock(false); toast('אין באתר שיעור על המשנה הזאת'); return; }
    const au = L.audio;
    const close = () => { clearInterval(iv); au.pause(); dockExtra.innerHTML = ''; showDock(false); };
    const draw = () => {
      dockExtra.innerHTML = `<div class="card" style="margin:0">
        <div class="row"><b class="grow">שיעור ${s.lesson.n} · ${esc(title(tr, pos.ch, pos.m))}</b><button class="ghost" id="cClose">✕</button></div>
        <p class="small muted">השיעור עוסק ב־${s.lesson.members.map(([c, i]) => esc(title(tr, c, i))).join(', ')}.
          המשנה הזאת מתחילה ב־<bdi>${fmt(s.start)}</bdi>${s.userMark ? ' (סימנת ✓)' : s.exact ? ' (לפי "משנה…" של הרב ✓)' : ' (משוער)'}. הקשיבו ולחצו 📍 כשהרב מתחיל את המשנה הזאת.</p>
        <div class="row"><span class="timer" id="cPos" dir="ltr">${fmt(au.currentTime)} / ${fmt(s.dur)}</span></div>
        <div class="controls" style="margin:8px 0">
          <button id="cBack">−10<small>שניות</small></button>
          <button id="cPlay">${au.paused ? '▶' : '⏸'}<small>${au.paused ? 'השמעה' : 'השהיה'}</small></button>
          <button id="cFwd">+10<small>שניות</small></button>
        </div>
        <div class="row">
          <button class="primary grow" id="cMark">📍 המשנה מתחילה עכשיו</button>
          ${s.userMark ? '<button class="ghost" id="cUnmark">ביטול הסימון שלי</button>' : ''}
        </div></div>`;
      const q = sel => dockExtra.querySelector(sel);
      q('#cClose').onclick = close;
      q('#cBack').onclick = () => { au.currentTime = Math.max(0, au.currentTime - 10); };
      q('#cFwd').onclick = () => { au.currentTime = Math.min(s.dur, au.currentTime + 10); };
      q('#cPlay').onclick = () => {
        if (au.paused) {
          if (au.currentTime < 0.5) au.currentTime = Math.max(0, s.start - 3);
          au.play();
        } else au.pause();
        draw();
      };
      q('#cMark').onclick = async () => {
        s.marks[s.key] = au.currentTime;
        await L.setMarks(s.lesson.id, s.marks);
        s.start = au.currentTime;
        s.exact = s.userMark = true;
        toast(`סומן ב־${fmt(au.currentTime)} ✓`);
        draw();
      };
      q('#cUnmark')?.addEventListener('click', async () => {
        delete s.marks[s.key];
        await L.setMarks(s.lesson.id, s.marks);
        s = await lessonSegment(pos.ch, pos.m);
        draw();
      });
    };
    au.pause();
    au.currentTime = Math.max(0, s.start - 3);
    const iv = setInterval(() => { const el = dockExtra.querySelector('#cPos'); if (el) el.textContent = `${fmt(au.currentTime)} / ${fmt(s.dur)}`; }, 300);
    onLeave(() => clearInterval(iv));
    draw();
  }

  // ---- laço principal ----
  if (!(await loadChapter(pos.ch))) { go('#/study'); return; }
  while (!sessionOver) {
    skipTo = null;
    await runMishna();
    if (sessionOver) break;
    if (skipTo === 'prev') { await step(-1); continue; }
    if (skipTo === 'next' || settings.advance) {
      if (await step(1)) { await A.cue('next'); continue; }
      setStage('good', 'סיימתם את הפרקים המוקלטים. כל הכבוד!');
      break;
    }
    setStage('good', 'המשנה הסתיימה ✓ · ⏭ הבאה · ⏸ חזרה');
    // espera o usuário escolher
    const sig = newStage();
    await new Promise(r => sig.addEventListener('abort', r, { once: true }));
    if (sessionOver) break;
    if (skipTo === 'prev') await step(-1);
    else if (skipTo === 'next' || sig.reason === 'skip') { if (!(await step(1))) break; }
    await waitIfPaused(); // ⏸ e depois ▶ = repetir esta mishna
  }
}

// ---------------- configurações ----------------
async function settingsView() {
  const s = settings;
  const est = await navigator.storage?.estimate?.().catch(() => null);
  app.innerHTML = `${header('הגדרות')}
    <label class="switch"><span>הפחתת רעשי רקע<small>בהשמעת ההקלטות שלך: מנמיך רעש קבוע (מנוע, מזגן, רחש)</small></span><input type="checkbox" id="denoise" ${s.denoise ? 'checked' : ''}></label>
    <label class="field"><span>כמה פעמים לשמוע את הקריאה שלך</span>
      <select id="repeats">${[1, 2, 3, 4, 5].map(n => `<option ${n === s.repeats ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <label class="switch"><span>שינון בעל פה<small>האפליקציה מקשיבה לחזרה שלך ומתקנת</small></span><input type="checkbox" id="shinun" ${s.shinun ? 'checked' : ''}></label>
    <label class="switch"><span>שינון בחלקים<small>במשנה ארוכה: קודם כל קטע, ואחר כך הכול</small></span><input type="checkbox" id="parts" ${s.parts ? 'checked' : ''}></label>
    <label class="field"><span>אורך מרבי של קטע בשינון (מילים). הקטעים נגמרים בסוף משפט, לכן רובם קצרים יותר</span>
      <select id="partMax">${[8, 10, 12, 16, 20, 25, 30, 40].map(n => `<option ${n === s.partMax ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <label class="field"><span>איך בודקים את החזרה שלך</span>
      <select id="check">${[['audio', 'השוואה להקלטה שלי (בלי אינטרנט)'], ['text', 'זיהוי דיבור והשוואה לטקסט']].map(([v, t]) => `<option value="${v}" ${v === s.check ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label class="field"><span>רמת הקפדה (בהשוואה להקלטה)</span>
      <select id="level">${[['lenient', 'מקל'], ['normal', 'רגיל'], ['strict', 'מקפיד']].map(([v, t]) => `<option value="${v}" ${v === s.level ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label class="field"><span>אחוז הצלחה מינימלי למעבר</span>
      <select id="threshold">${[50, 60, 70, 75, 80, 85, 90].map(n => `<option ${n === s.threshold ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <label class="field"><span>מספר ניסיונות בשינון</span>
      <select id="attempts">${[1, 2, 3, 4, 5, 6, 8].map(n => `<option ${n === s.attempts ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <label class="switch"><span>שיעור משנה יומית<small>משמיע את השיעור אחרי השינון</small></span><input type="checkbox" id="lesson" ${s.lesson ? 'checked' : ''}></label>
    <label class="field"><span>מהירות השיעור</span>
      <select id="lessonRate">${[1, 1.25, 1.5, 1.75, 2].map(n => `<option value="${n}" ${n === s.lessonRate ? 'selected' : ''}>×${n}</option>`).join('')}</select></label>
    <label class="switch"><span>המשך אוטומטי<small>בסוף עוברים לבד למשנה הבאה</small></span><input type="checkbox" id="advance" ${s.advance ? 'checked' : ''}></label>
    <h2>עדכון האפליקציה</h2>
    <div id="upBox"></div>
    <h2>בדיקת זיהוי הדיבור</h2>
    <button id="test">🎤 אמרו משפט</button>
    <div class="heard" id="heard" style="margin-top:8px"></div>
    <h2>גיבוי</h2>
    <p class="muted small">ההקלטות שמורות רק בטלפון הזה${est ? ` (בשימוש ${(est.usage / 1e6).toFixed(0)} MB)` : ''}. כדאי לגבות מדי פעם.</p>
    <div class="row"><button id="exp">⬇️ ייצוא גיבוי</button><button id="imp">⬆️ ייבוא גיבוי</button>
      <input type="file" id="impIn" accept=".json,application/json" hidden></div>
    <p class="muted small" style="margin-top:24px">נוסח המשנה: ספריא (תורת אמת). השיעורים: <a href="https://ecohen100-collab.github.io/mishna-yomit/" target="_blank" rel="noopener">משנה יומית</a>.</p>`;
  drawUpdate();
  const save = async () => { await db.put('kv', 'settings', settings); };
  for (const k of ['repeats', 'partMax', 'threshold', 'attempts', 'lessonRate']) $('#' + k).onchange = e => { settings[k] = +e.target.value; L.setRate(settings.lessonRate); save(); };
  for (const k of ['check', 'level']) $('#' + k).onchange = e => { settings[k] = e.target.value; save(); };
  for (const k of ['denoise', 'shinun', 'parts', 'lesson', 'advance']) $('#' + k).onchange = e => { settings[k] = e.target.checked; save(); };
  $('#test').onclick = async () => {
    $('#heard').textContent = '…';
    try {
      const t = await listen({ onText: x => ($('#heard').textContent = x) });
      $('#heard').textContent = t || '(לא שמעתי כלום)';
    } catch (e) { $('#heard').textContent = e.message; }
  };
  $('#exp').onclick = exportBackup;
  $('#imp').onclick = () => $('#impIn').click();
  $('#impIn').onchange = e => e.target.files[0] && importBackup(e.target.files[0]);
}

const b64 = blob => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });

async function exportBackup() {
  toast('מכין גיבוי…');
  const chapters = [];
  for (const [, c] of await db.entries('chapters')) {
    chapters.push({ ...c, audio: c.audio ? await b64(c.audio) : undefined,
      parts: c.parts ? await Promise.all(c.parts.map(async p => (p.blob ? { blob: await b64(p.blob) } : p))) : undefined });
  }
  const kv = Object.fromEntries((await db.entries('kv')).filter(([k]) => k !== 'lastUpload'));
  const blob = new Blob([JSON.stringify({ app: 'mishna-carro', v: 1, chapters, kv })], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `mishna-carro-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'mishna-carro') throw new Error('הקובץ הזה אינו גיבוי של האפליקציה');
    if (!confirm(`לייבא ${data.chapters.length} פרקים? פרקים שכבר קיימים יוחלפו.`)) return;
    for (const c of data.chapters) {
      const blob = async u => (await fetch(u)).blob();
      const audio = c.audio ? await blob(c.audio) : undefined;
      const parts = c.parts ? await Promise.all(c.parts.map(async p => (p.blob ? { blob: await blob(p.blob) } : p))) : undefined;
      await db.put('chapters', c.key, { ...c, audio, parts });
    }
    for (const [k, v] of Object.entries(data.kv || {})) await db.put('kv', k, v);
    settings = { ...DEFAULTS, ...((await db.get('kv', 'settings')) || {}) };
    toast('הגיבוי יובא ✓');
    route();
  } catch (e) { toast('שגיאה: ' + e.message, 5000); }
}

// ---------------- iniciar ----------------
(async () => {
  settings = { ...DEFAULTS, ...((await db.get('kv', 'settings')) || {}) };
  L.setRate(settings.lessonRate);
  L.site().catch(() => {}); // já busca a tabela de aulas
  window.addEventListener('hashchange', route);
  route();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(watchUpdates).catch(() => {});
  }
})();
