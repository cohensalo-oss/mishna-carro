// Áudio: gravação, decodificação, tocar um trecho exato, sinais sonoros e divisão automática em mishnaiot
let ctx;

export function ac() {
  if (!ctx) {
    try { ctx = new AudioContext({ sampleRate: 24000 }); } catch { ctx = new AudioContext(); }
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

export async function decode(blob) {
  const data = await blob.arrayBuffer();
  return await ac().decodeAudioData(data);
}

// Toca buf de a até b (segundos). Resolve no fim ou quando signal é abortado.
export function playRange(buf, a, b, signal) {
  return new Promise(res => {
    const c = ac();
    const src = c.createBufferSource();
    src.buffer = buf;
    src.connect(c.destination);
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', abort);
      res();
    };
    const abort = () => { try { src.stop(); } catch {} end(); };
    src.onended = end;
    if (signal?.aborted) return end();
    signal?.addEventListener('abort', abort);
    const start = Math.max(0, a);
    src.start(0, start, Math.max(0.05, Math.min(b, buf.duration) - start));
  });
}

export function sleep(ms, signal) {
  return new Promise(res => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true });
  });
}

function tone(freq, start, dur, gain = 0.25) {
  const c = ac();
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = 'sine';
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, c.currentTime + start);
  g.gain.linearRampToValueAtTime(gain, c.currentTime + start + 0.02);
  g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + start + dur);
  o.connect(g).connect(c.destination);
  o.start(c.currentTime + start);
  o.stop(c.currentTime + start + dur + 0.05);
}

// Sinais: 'turn' = sua vez de falar, 'ok' = acertou, 'bad' = errou, 'next' = próxima etapa
export function cue(kind) {
  const seq = {
    turn: [[660, 0, 0.12], [880, 0.15, 0.18]],
    ok: [[784, 0, 0.12], [988, 0.12, 0.12], [1319, 0.24, 0.3]],
    bad: [[330, 0, 0.18], [262, 0.2, 0.3]],
    next: [[523, 0, 0.15]],
  }[kind] || [];
  seq.forEach(([f, s, d]) => tone(f, s, d));
  const total = Math.max(...seq.map(([, s, d]) => s + d), 0);
  return new Promise(r => setTimeout(r, total * 1000 + 150));
}

// ---------- gravação ----------
export const openStream = () => navigator.mediaDevices.getUserMedia({
  audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true },
});

// own = microfone aberto aqui (fecha no fim); senão usa o stream recebido e o deixa aberto (um arquivo por mishna)
export async function startRecorder(shared) {
  const stream = shared || await openStream();
  const types = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
  const mime = types.find(t => window.MediaRecorder?.isTypeSupported?.(t)) || '';
  const mr = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 48000 } : {});
  const chunks = [];
  mr.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  let t0 = 0, pausedAt = 0, pausedTotal = 0;
  await new Promise(r => { mr.onstart = () => { t0 = performance.now(); r(); }; mr.start(1000); });
  return {
    elapsed: () => ((pausedAt || performance.now()) - t0 - pausedTotal) / 1000,
    paused: () => !!pausedAt,
    pause() { if (!pausedAt) { mr.pause(); pausedAt = performance.now(); } },
    resume() { if (pausedAt) { mr.resume(); pausedTotal += performance.now() - pausedAt; pausedAt = 0; } },
    stop: () => new Promise(r => {
      mr.onstop = () => {
        if (!shared) stream.getTracks().forEach(t => t.stop());
        r(new Blob(chunks, { type: mr.mimeType || mime || 'audio/webm' }));
      };
      mr.stop();
    }),
  };
}

// Microfone para o שינון: devolve o som (mono) desde go() até o usuário parar de falar.
export async function openMic() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true },
  });
  const c = ac();
  const src = c.createMediaStreamSource(stream), node = c.createScriptProcessor(2048, 1, 1), mute = c.createGain();
  mute.gain.value = 0;
  src.connect(node); node.connect(mute).connect(c.destination);
  let on = null;
  node.onaudioprocess = e => on?.(new Float32Array(e.inputBuffer.getChannelData(0)));
  const close = () => { on = null; try { src.disconnect(); node.disconnect(); mute.disconnect(); } catch {} stream.getTracks().forEach(t => t.stop()); };
  return {
    close,
    // maxMs: limite; silenceMs: silêncio que encerra; startMs: espera máxima até começar a falar
    listen: ({ maxMs, silenceMs = 2200, startMs = 9000, signal, stop, onState }) => new Promise(res => {
      const chunks = [], db = [];
      const ms = (2048 / c.sampleRate) * 1000;
      let done = false, quiet = 0, loud = 0, spoke = false;
      const finish = () => {
        if (done) return;
        done = true; on = null; clearTimeout(t);
        const out = new Float32Array(chunks.reduce((s, x) => s + x.length, 0));
        let p = 0;
        for (const x of chunks) { out.set(x, p); p += x.length; }
        res(spoke ? { data: out, rate: c.sampleRate } : null);
      };
      // se o microfone não mandar nada (fone ocupado, por exemplo), não fica preso
      const t = setTimeout(finish, maxMs + 3000);
      signal?.addEventListener('abort', finish, { once: true });
      stop?.addEventListener('abort', finish, { once: true });
      on = x => {
        chunks.push(x);
        let s = 0;
        for (const v of x) s += v * v;
        const d = 10 * Math.log10(s / x.length + 1e-10);
        db.push(d);
        const sorted = db.slice().sort((a, b) => a - b);
        const lo = sorted[Math.floor(sorted.length * 0.1)], hi = sorted[Math.floor(sorted.length * 0.95)];
        const speech = d > lo + Math.max(7, 0.4 * (hi - lo));
        if (speech) { loud += ms; quiet = 0; if (loud > 250 && !spoke) { spoke = true; onState?.('speech'); } } else quiet += ms;
        const T = chunks.length * ms;
        if (T > maxMs || (spoke ? quiet > silenceMs : T > startMs)) finish();
      };
    }),
  };
}

// muda a taxa de amostragem (para 16 kHz, usada na comparação)
export async function resample(data, from, to) {
  if (from === to) return data;
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil((data.length * to) / from)), to);
  const b = off.createBuffer(1, data.length, from);
  b.copyToChannel(data, 0);
  const src = off.createBufferSource();
  src.buffer = b; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0);
}

// um AudioBuffer a partir de amostras (com o volume ajustado)
export function toBuffer(data, rate) {
  let peak = 0;
  for (const v of data) peak = Math.max(peak, Math.abs(v));
  const g = peak ? Math.min(8, 0.8 / peak) : 1;
  const b = ac().createBuffer(1, data.length, rate);
  b.copyToChannel(data.map(v => v * g), 0);
  return b;
}

// ---------- juntar e cortar ----------
export function sliceBuffer(buf, a, b) {
  const r = buf.sampleRate, i0 = Math.max(0, Math.round(a * r)), i1 = Math.min(buf.length, Math.round(b * r));
  const out = ac().createBuffer(1, Math.max(1, i1 - i0), r);
  out.copyToChannel(buf.getChannelData(0).slice(i0, i1), 0);
  return out;
}

// Junta os áudios (um por mishna) com um pequeno silêncio entre eles. cuts[i] = onde começa a mishna i.
export function concatBuffers(list, gap = 0.4) {
  const r = ac().sampleRate, g = Math.round(gap * r);
  const parts = list.map(b => (b.sampleRate === r ? b.getChannelData(0) : null) || stretch(b.getChannelData(0), b.sampleRate, r));
  const out = ac().createBuffer(1, Math.max(1, parts.reduce((s, x) => s + x.length + g, 0)), r), d = out.getChannelData(0);
  const cuts = [0];
  let p = 0;
  for (const x of parts) { d.set(x, p); p += x.length + g; cuts.push(p / r); }
  return { buf: out, cuts };
}
function stretch(x, from, to) {
  const o = new Float32Array(Math.floor((x.length * to) / from));
  for (let i = 0; i < o.length; i++) { const t = (i * from) / to, k = Math.floor(t); o[i] = x[k] + ((x[k + 1] ?? x[k]) - x[k]) * (t - k); }
  return o;
}

// ---------- menos ruído de fundo ----------
// Subtração espectral: estima o ruído constante (carro, ventilador, chiado) pelos trechos mais quietos de cada
// frequência e o abaixa, sem mexer na voz. Não apaga ruídos súbitos (buzina, porta).
export function denoise(buf, { amount = 1.6, floor = 0.12 } = {}) {
  const x = buf.getChannelData(0), N = 512, H = 256, B = N / 2 + 1;
  const n = Math.max(1, Math.floor((x.length - N) / H) + 1);
  // raiz da janela de Hann na análise e na síntese: com metade de sobreposição, a soma volta ao sinal original
  const win = Float32Array.from({ length: N }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / N));
  const re = new Float64Array(N), im = new Float64Array(N);
  const frame = f => { for (let i = 0; i < N; i++) { re[i] = (x[f * H + i] || 0) * win[i]; im[i] = 0; } fftN(re, im, false); };
  // 1ª passada (1 quadro em 3): histograma do nível (dB) de cada frequência
  const BINS = 200, hist = new Uint32Array(B * BINS);
  let cnt = 0;
  for (let f = 0; f < n; f += 3, cnt++) {
    frame(f);
    for (let k = 0; k < B; k++) hist[k * BINS + Math.max(0, Math.min(BINS - 1, Math.round(10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-14) + 140)))]++; // -140 a +60 dB
  }
  // ruído de cada frequência: o nível que só 15% dos quadros ficam abaixo. Num trecho só de ruído, 15% dos quadros
  // ficam abaixo de 0,16 × a média (a potência de um quadro varia muito), por isso × 6
  const noise = new Float32Array(B);
  for (let k = 0; k < B; k++) {
    let c = 0, j = 0;
    for (; j < BINS; j++) { c += hist[k * BINS + j]; if (c >= cnt * 0.15) break; }
    noise[k] = 6 * 10 ** ((j - 140) / 10);
  }
  // 2ª passada: abaixa cada frequência conforme quanto dela é ruído
  const out = new Float32Array(x.length), g = new Float32Array(B), prev = new Float32Array(B).fill(1);
  for (let f = 0; f < n; f++) {
    frame(f);
    for (let k = 0; k < B; k++) g[k] = Math.max(floor, 1 - (amount * noise[k]) / (re[k] * re[k] + im[k] * im[k] + 1e-14));
    // suaviza entre frequências vizinhas e no tempo (evita o "som de água")
    for (let k = 0; k < B; k++) {
      const m = (g[Math.max(0, k - 1)] + 2 * g[k] + g[Math.min(B - 1, k + 1)]) / 4;
      const v = Math.max(m, 0.5 * prev[k] + 0.5 * m, floor);
      re[k] *= v; im[k] *= v; prev[k] = v;
    }
    for (let k = 1; k < N / 2; k++) { re[N - k] = re[k]; im[N - k] = -im[k]; }
    fftN(re, im, true);
    for (let i = 0; i < N; i++) { const j = f * H + i; if (j < out.length) out[j] += re[i] * win[i]; }
  }
  const o = ac().createBuffer(1, x.length, buf.sampleRate);
  o.copyToChannel(out, 0);
  return o;
}
function fftN(re, im, inv) {
  const N = re.length;
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const h = len >> 1, ang = ((inv ? 2 : -2) * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < N; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < h; k++) {
        const a = i + k, b = a + h, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inv) for (let i = 0; i < N; i++) { re[i] /= N; im[i] /= N; }
}

// ---------- divisão automática ----------
const HOP = 0.02;
const energyCache = new WeakMap();
// Energia (dB) a cada 20 ms e o limiar entre fala e silêncio.
function energy(buf) {
  let r = energyCache.get(buf);
  if (r) return r;
  const x = buf.getChannelData(0);
  const step = Math.round(buf.sampleRate * HOP);
  const n = Math.floor(x.length / step);
  const e = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * step, k = j + step; j < k; j++) s += x[j] * x[j];
    e[i] = 10 * Math.log10(s / step + 1e-10);
  }
  const sorted = Array.from(e).sort((a, b) => a - b);
  const lo = sorted[Math.floor(n * 0.1)] ?? -100;
  const hi = sorted[Math.floor(n * 0.8)] ?? 0;
  r = { e, hi, thr: lo + 0.3 * (hi - lo) };
  energyCache.set(buf, r);
  return r;
}

// Encontra pausas (silêncio) na gravação.
export function findGaps(buf, minGap = 0.2) {
  const { e, thr } = energy(buf);
  const n = e.length;
  const gaps = [];
  let run = -1, vStart = -1, vEnd = 0;
  for (let i = 0; i <= n; i++) {
    const quiet = i < n && e[i] < thr;
    if (i < n && !quiet) { if (vStart < 0) vStart = i; vEnd = i; }
    if (quiet && run < 0) run = i;
    if (!quiet && run >= 0) {
      if ((i - run) * HOP >= minGap) gaps.push({ start: run * HOP, end: i * HOP });
      run = -1;
    }
  }
  return { gaps, vStart: Math.max(0, vStart) * HOP, vEnd: (vEnd + 1) * HOP };
}

// Onde a fala realmente começa e termina dentro de [a, b] (corta o silêncio das pontas).
export function trimRange(buf, a, b, padIn = 0.25, padOut = 0.35) {
  const { e, thr, hi } = energy(buf);
  const i0 = Math.max(0, Math.floor(a / HOP)), i1 = Math.min(e.length, Math.ceil(b / HOP));
  const MIN = 4; // 80 ms seguidos de som contam como fala (um clique não conta)
  // pedaços de som separados por pelo menos 160 ms de silêncio
  const parts = [];
  for (let i = i0; i < i1; i++) {
    if (e[i] < thr) continue;
    const l = parts.at(-1);
    if (l && i - l.to <= 8) { l.to = i; l.run = i - l.last === 1 ? l.run + 1 : 1; l.max = Math.max(l.max, e[i]); } else parts.push({ from: i, to: i, run: 1, best: 0, max: e[i] });
    const c = parts.at(-1);
    c.last = i;
    c.best = Math.max(c.best || 0, c.run);
  }
  // barulho nas pontas (mexer no celular, respirar): curto demais ou bem mais fraco que a fala
  const weak = p => p.best < MIN || (p.max < hi - 15 && (p.to - p.from) * HOP < 1.5);
  while (parts.length && weak(parts[0])) parts.shift();
  while (parts.length && weak(parts.at(-1))) parts.pop();
  const on = parts.length ? parts[0].from : -1, off = parts.length ? parts.at(-1).to + 1 : -1;
  if (on < 0 || off <= on) return [a, b];
  return [Math.max(a, on * HOP - padIn), Math.min(b, off * HOP + padOut)];
}

// Tempo de cada palavra dentro de seg=[a, b] (já sem silêncio nas pontas).
// weights[i] = duração relativa da palavra i; brk[i] = 2 se a palavra i termina uma frase (ponto), 1 se vírgula, 0 se nada.
// Devolve bounds (n+1): bounds[i] = { s, e } = fim da palavra i-1 e começo da palavra i (iguais quando não há pausa ali).
// Cada pausa da gravação é casada com uma fronteira entre palavras (de preferência com pontuação), escolhendo
// a combinação em que o ritmo de fala fica mais constante (programação dinâmica).
export function wordBounds(buf, [a, b], weights, brk, opt = {}) {
  const o = { minGap: 0.18, sigma: 1.1, r2: 2.5, r1: 2, r0: 2, skip2: 1.2, skip1: 0.2, skipGap: 4, ...opt };
  const n = weights.length;
  const gaps = findGaps(buf, o.minGap).gaps
    .map(g => ({ start: Math.max(g.start, a), end: Math.min(g.end, b) }))
    .filter(g => g.end - g.start >= o.minGap && g.start > a + 0.15 && g.end < b - 0.15);
  const K = gaps.length;
  // tempo "falado" (sem as pausas) até t, e o inverso
  const voiced = t => { let v = t - a; for (const g of gaps) { if (g.end <= t) v -= g.end - g.start; else if (g.start < t) v -= t - g.start; } return v; };
  const real = v => { let t = a + v; for (const g of gaps) { if (g.start < t) t += g.end - g.start; else break; } return t; };
  const cum = [0];
  for (let i = 0; i < n; i++) cum.push(cum[i] + weights[i]);
  const V = voiced(b), rate = V / (cum[n] || 1);
  // nós: 0 = início, 1..K = pausas, K+1 = fim
  const vAt = [0, ...gaps.map(g => voiced(g.start)), V];
  const gapCost = g => o.skipGap * Math.max(0, g.end - g.start - 0.08);
  const skipG = [0];
  for (let j = 1; j <= K; j++) skipG.push(skipG[j - 1] + gapCost(gaps[j - 1]));
  // pc[x] = custo das fronteiras pontuadas 1..x-1 que ficarem sem pausa
  const pc = [0, 0];
  for (let x = 1; x < n; x++) pc.push(pc[x] + (brk[x - 1] === 2 ? o.skip2 : brk[x - 1] === 1 ? o.skip1 : 0));
  const reward = x => (x >= n ? 0 : brk[x - 1] === 2 ? -o.r2 : brk[x - 1] === 1 ? -o.r1 : o.r0);
  const INF = 1e9;
  const best = Array.from({ length: K + 2 }, () => new Float64Array(n + 1).fill(INF));
  const from = Array.from({ length: K + 2 }, () => new Int32Array(n + 1).fill(-1));
  best[0][0] = 0;
  for (let j = 1; j <= K + 1; j++) {
    const xs = j === K + 1 ? [n] : Array.from({ length: n - 1 }, (_, k) => k + 1);
    for (const x of xs) {
      let bv = INF, bf = -1;
      for (let jp = 0; jp < j; jp++) {
        const D = vAt[j] - vAt[jp];
        const skipped = skipG[j - 1] - skipG[jp];
        for (let xp = jp === 0 ? 0 : 1; xp < x; xp++) {
          const prev = best[jp][xp];
          if (prev >= INF) continue;
          if (jp === 0 && xp !== 0) continue;
          const W = (cum[x] - cum[xp]) * rate;
          const e = D - W;
          const c = prev + (e * e) / (o.sigma * o.sigma * Math.max(W, 0.3)) + skipped + (pc[x] - pc[xp + 1]);
          if (c < bv) { bv = c; bf = jp * (n + 1) + xp; }
        }
      }
      if (bf >= 0) { best[j][x] = bv + reward(x); from[j][x] = bf; }
    }
  }
  // volta pelo caminho: quais pausas ficaram com qual fronteira
  const anchor = new Map(); // fronteira -> pausa
  for (let j = K + 1, x = n; j > 0;) {
    const f = from[j][x];
    if (f < 0) break;
    const jp = Math.floor(f / (n + 1)), xp = f % (n + 1);
    if (jp > 0) anchor.set(xp, gaps[jp - 1]);
    j = jp; x = xp;
  }
  const ks = [0, ...[...anchor.keys()].sort((p, q) => p - q), n];
  const vk = k => (k === 0 ? 0 : k === n ? V : voiced(anchor.get(k).start));
  const bounds = new Array(n + 1);
  for (let s = 0; s + 1 < ks.length; s++) {
    const lo = ks[s], hi = ks[s + 1], vlo = vk(lo), vhi = vk(hi);
    for (let i = lo + 1; i < hi; i++) {
      const t = real(vlo + ((cum[i] - cum[lo]) * (vhi - vlo)) / (cum[hi] - cum[lo] || 1));
      bounds[i] = { s: t, e: t };
    }
  }
  bounds[0] = { s: a, e: a };
  bounds[n] = { s: b, e: b };
  for (const [k, g] of anchor) bounds[k] = { s: g.start, e: g.end };
  return bounds;
}

// weights: tamanho (letras) de cada mishna. Devolve n+1 cortes [0, ..., duração].
export function autoCuts(buf, weights) {
  const { gaps, vStart, vEnd } = findGaps(buf);
  const n = weights.length;
  const cutAt = g => Math.max(g.start, g.end - 0.25);
  // Se exatamente n-1 pausas se destacam como bem mais longas, são elas.
  if (n > 1) {
    const inner = gaps.filter(g => g.start > vStart && g.end < vEnd);
    const byLen = inner.slice().sort((a, b) => (b.end - b.start) - (a.end - a.start));
    const len = g => (g ? g.end - g.start : 0);
    if (byLen.length >= n - 1 && len(byLen[n - 2]) >= 0.6 && len(byLen[n - 2]) >= 1.6 * len(byLen[n - 1])) {
      return [0, ...byLen.slice(0, n - 1).sort((a, b) => a.start - b.start).map(cutAt), buf.duration];
    }
  }
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const D = Math.max(1, vEnd - vStart);
  const win = Math.max(3, (D / n) * 0.45);
  const cuts = [0];
  let prev = vStart, cum = 0;
  for (let k = 1; k < n; k++) {
    cum += weights[k - 1];
    const T = vStart + (D * cum) / total;
    let best = null, bestScore = -1e9;
    for (const g of gaps) {
      const c = (g.start + g.end) / 2;
      if (c <= prev + 1) continue;
      const d = Math.abs(c - T);
      if (d > win) continue;
      const score = Math.min(g.end - g.start, 1.5) - 0.8 * (d / win);
      if (score > bestScore) { bestScore = score; best = g; }
    }
    const cut = best ? cutAt(best) : T;
    cuts.push(cut);
    prev = cut;
  }
  cuts.push(buf.duration);
  return cuts;
}

// Ajusta cortes marcados com toque para a pausa mais próxima (até `radius` segundos).
export function snapCuts(buf, cuts, radius = 1.5) {
  const { gaps } = findGaps(buf);
  return cuts.map((c, i) => {
    if (i === 0 || i === cuts.length - 1) return c;
    let best = null, bestScore = -1e9;
    for (const g of gaps) {
      const d = Math.min(Math.abs(g.end - c), Math.abs(g.start - c), c > g.start && c < g.end ? 0 : 1e9);
      if (d > radius) continue;
      const score = Math.min(g.end - g.start, 1.5) - d / radius;
      if (score > bestScore) { bestScore = score; best = g; }
    }
    return best ? Math.max(best.start, best.end - 0.25) : c;
  });
}
