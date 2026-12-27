import { convert, ocrToSolfaText, layoutPagesToSolfa, createLogger, renderPiano, encodeWav } from '../src/index.js';
import { verticalRules } from '../src/rules.js';
import { musicXmlToSolfa } from '../src/stave-to-solfa.js';

const $ = (id) => document.getElementById(id);
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.7.76/build/pdf.min.mjs';
const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.7.76/build/pdf.worker.min.mjs';
const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
const OSMD = 'https://cdn.jsdelivr.net/npm/opensheetmusicdisplay@1.8.9/build/opensheetmusicdisplay.min.js';

const log = createLogger({
  level: 'info',
  sink: (e) => {
    const line = `${e.time.slice(11, 23)} ${e.level.toUpperCase().padEnd(5)} [${e.category}] ${e.message}` + (e.data !== undefined ? ' ' + JSON.stringify(e.data) : '');
    (console[e.level] || console.log)(line);
    const box = $('log');
    box.textContent += line + '\n';
    box.scrollTop = box.scrollHeight;
  },
});

window.addEventListener('error', (ev) => log.error('window', ev.message, { file: ev.filename, line: ev.lineno }));
window.addEventListener('unhandledrejection', (ev) => log.error('window', `unhandled rejection: ${ev.reason && ev.reason.message || ev.reason}`));

let lastXml = '';
const status = (s) => { $('status').textContent = s; log.info('ui', s); };

function loadScript(src) {
  const t0 = performance.now();
  log.debug('net', `loading ${src}`);
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = () => { log.info('net', 'loaded script', { src, ms: Math.round(performance.now() - t0) }); resolve(); };
    el.onerror = () => { log.error('net', 'script failed to load (offline or blocked?)', { src }); reject(new Error(`Could not load ${src}`)); };
    document.head.appendChild(el);
  });
}

async function recognize(worker, source, label) {
  const t0 = performance.now();
  const { data } = await worker.recognize(source);
  log.info('ocr', `recognised ${label}`, { chars: data.text.length, confidence: Math.round(data.confidence), ms: Math.round(performance.now() - t0) });
  log.debug('ocr', `raw text of ${label}`, { text: data.text });
  return data.text;
}

async function pdfPageItems(page) {
  const content = await page.getTextContent();
  const items = content.items
    .filter((it) => it.str !== undefined)
    .map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: it.height || Math.abs(it.transform[3]) }));
  try {
    const pdfjs = await import(PDFJS);
    items.rules = verticalRules(await page.getOperatorList(), pdfjs.OPS);
  } catch (e) {
    log.warn('pdf', 'could not read drawn barlines', { message: e.message });
  }
  return items;
}

function itemsToPlainText(items) {
  const rows = new Map();
  for (const it of items) {
    const y = Math.round(it.y / 3);
    rows.set(y, [...(rows.get(y) || []), it]);
  }
  return [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, its]) => its.sort((a, b) => a.x - b.x).map((i) => i.str).join(' ')).join('\n');
}
async function extract() {
  const files = [...$('files').files];
  log.audit('extract clicked', { files: files.map((f) => ({ name: f.name, type: f.type, bytes: f.size })), voices: $('voices').value });
  if (!files.length) return status('Choose one or more PDF or image files first.');
  let worker = null;
  const getWorker = async () => {
    if (worker) return worker;
    if (!window.Tesseract) await loadScript(TESSERACT);
    worker = await window.Tesseract.createWorker('eng');
    log.info('ocr', 'tesseract worker ready');
    return worker;
  };
  try {
    const pages = [];
    const layoutPages = [];
    for (const file of files) {
      const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      if (isPdf) {
        status(`Reading ${file.name}…`);
        const pdfjs = await import(PDFJS);
        pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
        const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
        log.info('pdf', `opened ${file.name}`, { pages: pdf.numPages });
        for (let n = 1; n <= pdf.numPages; n++) {
          const page = await pdf.getPage(n);
          const items = await pdfPageItems(page);
          const text = itemsToPlainText(items);
          const visible = text.replace(/\s/g, '').length;
          log.info('pdf', `page ${n} text layer`, { items: items.length, visibleChars: visible });
          log.debug('pdf', `page ${n} extracted text`, { text });
          if (visible > 20) { layoutPages.push(items); pages.push(null); continue; }
          status(`No text layer on page ${n}; running OCR…`);
          const viewport = page.getViewport({ scale: 2.5 });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
          pages.push(await recognize(await getWorker(), canvas, `${file.name} p${n}`));
        }
      } else {
        status(`OCR ${file.name}…`);
        pages.push(await recognize(await getWorker(), file, file.name));
      }
    }
    const voices = $('voices').value.split(',');
    const header = $('text').value.match(/^(title|composer|key|doh|lah|time|tempo|octave).*$/gim) || [];
    const parts = [];
    if (layoutPages.length) {
      log.audit('grid layout reader', { pages: layoutPages.length });
      parts.push(layoutPagesToSolfa(layoutPages, { logger: log }));
    }
    parts.push(...pages.filter((p) => p != null).map((p) => ocrToSolfaText(p, { parts: voices, logger: log })));
    $('text').value = [...header, ...parts].join('\n\n');
    status('Text extracted. Compare it with your original, listen below, then convert.');
    await refreshFromText();
  } catch (e) {
    log.error('extract', e.message, { stack: e.stack });
    status(`Extraction failed: ${e.message} (see log below)`);
  } finally {
    if (worker) await worker.terminate();
  }
}

async function run() {
  log.audit('convert clicked');
  go('loading');
  $('loadmsg').textContent = 'Building your MusicXML file.';
  const t0 = performance.now();
  try {
    await new Promise((r) => setTimeout(r, 60));
    const { xml, warnings, score } = convert($('text').value, { logger: log });
    lastXml = xml;
    lastScore = score;
    $('dlwarnings').textContent = warnings.length ? `Heads-up, ${warnings.length} warning(s):\n` + warnings.join('\n') : '';
    await new Promise((r) => setTimeout(r, Math.max(0, 900 - (performance.now() - t0))));
    go('download');
  } catch (e) {
    log.error('convert', e.message, { stack: e.stack });
    go('upload');
    $('hint').textContent = `Could not convert: ${e.message}. See the log below.`;
    return;
  }
  $('preview').textContent = 'Rendering preview…';
  try {
    if (!window.opensheetmusicdisplay) await loadScript(OSMD);
    $('preview').innerHTML = '';
    const osmd = new window.opensheetmusicdisplay.OpenSheetMusicDisplay($('preview'));
    await osmd.load(lastXml);
    osmd.render();
    log.info('preview', 'rendered');
  } catch (e) {
    log.error('preview', e.message, { stack: e.stack });
    $('preview').textContent = `Preview unavailable (${e.message}); the download is unaffected.`;
  }
}

function saveFile(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

let lastScore = null;
let audioUrl = null;
let audioToken = 0;
let originalUrls = [];

const STEPS = ['welcome', 'upload', 'loading', 'download', 'thanks', 'reverse'];
function go(step) {
  for (const s of STEPS) $(`step-${s}`).hidden = s !== step;
  $('steps').hidden = step === 'welcome' || step === 'loading' || step === 'reverse';
  document.querySelectorAll('#steps span').forEach((el) => el.classList.toggle('on', el.dataset.s === step));
  if (step !== 'upload') $('player').pause();
  log.audit('page', { step });
  window.scrollTo(0, 0);
}

function showOriginal(files) {
  originalUrls.forEach((u) => URL.revokeObjectURL(u));
  originalUrls = [];
  const box = $('original');
  box.innerHTML = '';
  if (!files.length) { box.innerHTML = '<p class="muted" style="padding:1rem">Your file will appear here.</p>'; return; }
  for (const f of files) {
    const url = URL.createObjectURL(f);
    originalUrls.push(url);
    const pdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
    const el = document.createElement(pdf ? 'iframe' : 'img');
    el.src = url;
    if (pdf) el.style.height = '30rem'; else el.style.height = 'auto';
    box.appendChild(el);
  }
}

function pickedParts() {
  const v = $('voicepick').value;
  return !v || v === 'all' ? undefined : [+v];
}

async function renderAudio() {
  const token = ++audioToken;
  const player = $('player');
  if (!lastScore) return;
  $('audiostatus').textContent = 'Preparing audio…';
  await new Promise((r) => setTimeout(r, 20));
  const r = renderPiano(lastScore, { parts: pickedParts() });
  if (token !== audioToken) return;
  if (!r.notes) {
    player.removeAttribute('src');
    $('audiostatus').textContent = 'No notes to play.';
    return;
  }
  const old = audioUrl;
  audioUrl = URL.createObjectURL(new Blob([encodeWav(r.samples, r.sampleRate)], { type: 'audio/wav' }));
  const speed = +$('speed').value;
  player.defaultPlaybackRate = speed;
  player.src = audioUrl;
  player.playbackRate = speed;
  player.loop = $('loop').checked;
  if (old) URL.revokeObjectURL(old);
  $('audiostatus').textContent = `${Math.round(r.seconds)}s, ${r.notes} notes`;
  log.info('audio', 'audio ready', { seconds: Math.round(r.seconds), notes: r.notes });
}

// Re-reads the text box: updates the Convert button, the voice list and the audio.
async function refreshFromText() {
  const text = $('text').value.trim();
  $('convert').disabled = !text;
  $('hint').textContent = text ? '' : 'Upload a file or paste text to continue.';
  if (!text) { lastScore = null; $('audio').hidden = true; $('warnings').textContent = ''; return; }
  try {
    const { score, warnings, xml } = convert($('text').value, { logger: log });
    lastScore = score;
    lastXml = xml;
    $('warnings').textContent = warnings.length ? `${warnings.length} warning(s):\n` + warnings.join('\n') : '';
    const prev = $('voicepick').value;
    $('voicepick').innerHTML = '<option value="all">All voices together</option>' + score.parts.map((p, i) => `<option value="${i}">${p.name}</option>`).join('');
    if ([...$('voicepick').options].some((o) => o.value === prev)) $('voicepick').value = prev;
    $('audio').hidden = !score.parts.length;
    await renderAudio();
  } catch (e) {
    log.error('audio', e.message, { stack: e.stack });
    $('audio').hidden = true;
    $('warnings').textContent = `Could not read the text yet: ${e.message}`;
  }
}

function wavName(label) { return `score-${label.replace(/[^\w-]+/g, '_')}.wav`; }
function downloadWav(parts, label) {
  const r = renderPiano(lastScore, { parts });
  log.audit('download wav', { voice: label, seconds: Math.round(r.seconds), notes: r.notes });
  saveFile(wavName(label), encodeWav(r.samples, r.sampleRate), 'audio/wav');
}

function resetAll() {
  $('files').value = '';
  $('text').value = '';
  $('status').textContent = '';
  $('warnings').textContent = '';
  $('preview').innerHTML = '';
  lastXml = '';
  lastScore = null;
  audioToken++;
  $('player').removeAttribute('src');
  if (audioUrl) { URL.revokeObjectURL(audioUrl); audioUrl = null; }
  showOriginal([]);
  $('audio').hidden = true;
  $('convert').disabled = true;
  $('hint').textContent = 'Upload a file or paste text to continue.';
  go('upload');
}

function onFiles() {
  const files = [...$('files').files];
  log.audit('files selected', { files: files.map((f) => ({ name: f.name, type: f.type, bytes: f.size })) });
  if (!files.length) return;
  showOriginal(files);
  extract();
}

$('start').onclick = () => go('upload');
let reversePdfUrl = null;
let reverseReadToken = 0;
let recognizingPdf = false;
$('start-reverse').onclick = () => go('reverse');
$('reverse-back').onclick = () => go('welcome');
$('reverse-pdf').onchange = () => {
  reverseReadToken++;
  $('recognize-pdf').disabled = recognizingPdf || !$('reverse-pdf').files.length;
  if (reversePdfUrl) URL.revokeObjectURL(reversePdfUrl);
  reversePdfUrl = null;
  const box = $('reverse-original');
  box.replaceChildren();
  const file = $('reverse-pdf').files[0];
  if (file) {
    reversePdfUrl = URL.createObjectURL(file);
    const frame = document.createElement('iframe');
    frame.src = reversePdfUrl;
    frame.title = 'Original staff notation PDF';
    frame.style.cssText = 'width:100%;height:100%;border:0';
    box.appendChild(frame);
  }
};
function showReverseResult(xml) {
  const result = musicXmlToSolfa(xml);
  $('reverse-text').value = result.text;
  $('reverse-status').textContent = result.warnings.join(' ');
  $('reverse-download').disabled = false;
}
$('recognize-pdf').onclick = async () => {
  const file = $('reverse-pdf').files[0];
  if (!file) return;
  const token = ++reverseReadToken;
  recognizingPdf = true;
  $('recognize-pdf').disabled = true;
  $('reverse-download').disabled = true;
  $('reverse-text').value = '';
  $('reverse-status').textContent = 'Recognising locally with Audiveris; this may take several minutes…';
  try {
    const response = await fetch('/api/recognize', { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file });
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) throw new Error('Local recognition service unavailable. Start the app with npm run serve:omr.');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Recognition failed (${response.status}).`);
    if (token === reverseReadToken) showReverseResult(result.xml);
  } catch (e) {
    if (token === reverseReadToken) $('reverse-status').textContent = `Could not recognise PDF: ${e.message}`;
    log.error('reverse', e.message);
  } finally {
    recognizingPdf = false;
    $('recognize-pdf').disabled = !$('reverse-pdf').files.length;
  }
};
$('reverse-xml').onchange = async () => {
  const token = ++reverseReadToken;
  const file = $('reverse-xml').files[0];
  $('reverse-text').value = '';
  $('reverse-download').disabled = true;
  $('reverse-status').textContent = '';
  if (!file) return;
  try {
    const input = await file.text();
    if (token !== reverseReadToken) return;
    showReverseResult(input);
  } catch (e) {
    if (token !== reverseReadToken) return;
    $('reverse-status').textContent = `Could not convert: ${e.message}`;
    log.error('reverse', e.message);
  }
};
$('reverse-text').oninput = () => { $('reverse-download').disabled = !$('reverse-text').value.trim(); };
$('reverse-download').onclick = () => saveFile('solfa.txt', $('reverse-text').value, 'text/plain;charset=utf-8');
$('reverse-edit').onclick = async () => {
  if (!$('reverse-text').value.trim()) { $('reverse-status').textContent = 'Import MusicXML or enter solfa first.'; return; }
  $('text').value = $('reverse-text').value;
  go('upload');
  await refreshFromText();
};
$('files').onchange = onFiles;
const drop = $('drop');
['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => { $('files').files = e.dataTransfer.files; onFiles(); });
$('text').onchange = refreshFromText;
$('voicepick').onchange = () => renderAudio().catch((e) => log.error('audio', e.message, { stack: e.stack }));
$('speed').onchange = () => { $('player').defaultPlaybackRate = +$('speed').value; $('player').playbackRate = +$('speed').value; };
$('loop').onchange = () => { $('player').loop = $('loop').checked; };
$('player').onerror = () => { $('audiostatus').textContent = 'Playback failed in this browser.'; log.error('audio', 'audio element error', { code: $('player').error && $('player').error.code }); };
$('wav').onclick = () => downloadWav(undefined, 'all-voices');
$('wavall').onclick = async () => {
  for (const [i, p] of lastScore.parts.entries()) {
    downloadWav([i], p.name);
    await new Promise((r) => setTimeout(r, 400));
  }
};
$('back').onclick = () => go('upload');
$('again').onclick = resetAll;
$('convert').onclick = run;
const doDownload = () => { log.audit('download musicxml', { bytes: lastXml.length }); saveFile('score.musicxml', lastXml, 'application/vnd.recordare.musicxml+xml'); };
$('download').onclick = () => { doDownload(); go('thanks'); };
$('redownload').onclick = doDownload;
$('sample').onclick = async () => {
  log.audit('load sample');
  $('text').value = await (await fetch('./examples/sample.txt')).text();
  showOriginal([]);
  await refreshFromText();
};
$('debug').onchange = (e) => { log.setLevel(e.target.checked ? 'debug' : 'info'); log.audit('debug logging', { on: e.target.checked }); };
$('savelog').onclick = () => saveFile(`solfa2xml-log-${Date.now()}.txt`, log.toText(), 'text/plain');
$('clearlog').onclick = () => { log.clear(); $('log').textContent = ''; };

log.info('app', 'ready', { userAgent: navigator.userAgent });
