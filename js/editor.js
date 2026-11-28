/* עורך ה-PDF — מבוסס על "סדנת PDF" */
pdfjsLib.GlobalWorkerOptions.workerSrc =
  'vendor/pdfjs/pdf.worker.min.js';
const { PDFDocument } = PDFLib;

/* ---------- מצב ---------- */
const sources = new Map();   // id -> {bytes, pdfjs, name, size}
let pages = [];              // [{uid, srcId, pageIdx, thumb, blank}]
let srcCounter = 0, uidCounter = 0;
let baseName = 'document';
let dirty = false;           // האם יש שינויים שטרם נשמרו
function markDirty() { dirty = true; }
window.addEventListener('beforeunload', e => {
  if (dirty) { e.preventDefault(); e.returnValue = ''; }
});

const $ = id => document.getElementById(id);
const dropzone = $('dropzone'), fileInput = $('fileInput'),
      toolbar = $('toolbar'), pagesEl = $('pages');

/* ---------- טעינה ---------- */
dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', e => { if (e.key==='Enter'||e.key===' ') fileInput.click(); });
['dragover','dragenter'].forEach(ev => dropzone.addEventListener(ev, e => {
  e.preventDefault(); dropzone.classList.add('drag');
}));
['dragleave','drop'].forEach(ev => dropzone.addEventListener(ev, e => {
  e.preventDefault(); dropzone.classList.remove('drag');
}));
dropzone.addEventListener('drop', e => {
  const f = e.dataTransfer.files[0];
  if (f && f.type === 'application/pdf') loadMain(f);
});
fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) loadMain(fileInput.files[0]);
});

async function readSource(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const pdfjs = await pdfjsLib.getDocument({
    data: bytes.slice(0), isEvalSupported: false,
    cMapUrl: 'vendor/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: 'vendor/pdfjs/standard_fonts/'
  }).promise;
  const id = 's' + (++srcCounter);
  sources.set(id, { bytes, pdfjs, name: file.name, size: file.size });
  return id;
}

function updateFileInfo(label) {
  $('fileInfo').textContent = `${label} · ${pages.length} עמוד${pages.length === 1 ? '' : 'ים'}`;
}

async function loadMain(file) {
  setStatus('טוען את הקובץ…', true);
  try {
    // איפוס מלא של המצב לפני קובץ חדש
    sources.clear(); pages = []; srcCounter = 0;
    history = []; selected.clear();
    stopPlacing(); currentSig = null; uploadedSigUrl = null;
    $('dlLink').hidden = true;
    baseName = file.name.replace(/\.pdf$/i, '') || 'document';
    const id = await readSource(file);
    const src = sources.get(id);
    for (let i = 0; i < src.pdfjs.numPages; i++) {
      pages.push({ uid: ++uidCounter, srcId: id, pageIdx: i, thumb: null, blank: false });
    }
    dropzone.style.display = 'none';
    $('orStart').style.display = 'none';
    toolbar.classList.add('show');
    updateFileInfo(`${file.name} · ${fmtSize(file.size)}`);
    hideStatus();
    dirty = false; refreshUndo();
    renderGrid();
    makeThumbs();
  } catch (err) {
    setStatus('לא הצלחנו לפתוח את הקובץ. ודאו שזה PDF תקין ולא מוגן בסיסמה.', false);
    console.error(err);
  }
}

/* התחלה ישירה ממסמך ריק (בלי לטעון PDF) — למשל כדי לבנות PDF מתמונות בלבד */
function startEmpty() {
  sources.clear(); pages = []; srcCounter = 0;
  history = []; selected.clear();
  stopPlacing(); currentSig = null; uploadedSigUrl = null;
  $('dlLink').hidden = true;
  baseName = 'images-' + new Date().toISOString().slice(0, 10);
  dropzone.style.display = 'none';
  $('orStart').style.display = 'none';
  toolbar.classList.add('show');
  updateFileInfo('מסמך חדש');
  hideStatus();
  dirty = false; refreshUndo();
  renderGrid();
  // פתיחה ישירה של חלונית התמונות, כי זו הסיבה שבשבילה לוחצים כאן
  img2pdfFiles = [];
  $('img2pdfCount').textContent = 'לא נבחרו תמונות';
  $('img2pdfStatus').textContent = '';
  $('img2pdfModal').classList.add('show');
}
$('startEmptyBtn').addEventListener('click', e => { e.stopPropagation(); startEmpty(); });

/* פתיחת קובץ חדש (עם אזהרה אם יש עבודה לא שמורה) */
document.getElementById('newFileBtn').addEventListener('click', () => {
  if (dirty && !confirm('יש שינויים שטרם נשמרו. לפתוח קובץ אחר ולאבד אותם?')) return;
  fileInput.value = '';
  fileInput.click();
});

/* ---------- תמונות ממוזערות ---------- */
async function makeThumbs() {
  const myToken = gridToken;
  for (const p of pages) {
    if (p.blank || p.thumb) continue;
    let thumb;
    if (p.imgUrl) {
      const im = await loadImg(p.imgUrl);
      const rot = (p.rot || 0) % 360;
      const dispW = rot % 180 ? p.imgH : p.imgW;
      const s = 220 / dispW;
      thumb = imgPageCanvas(im, rot, p.imgW * s, p.imgH * s).toDataURL('image/jpeg', 0.75);
    } else {
      thumb = await renderThumb(p.srcId, p.pageIdx, p.rot || 0);
    }
    if (myToken !== gridToken) return;   // הרשת השתנתה בינתיים — נעצור, יופעל מחדש
    p.thumb = thumb;
    const img = pagesEl.querySelector(`[data-uid="${p.uid}"] .face > img`);
    if (img) img.src = thumb;
  }
}
async function renderThumb(srcId, pageIdx, rot) {
  const src = sources.get(srcId);
  const page = await src.pdfjs.getPage(pageIdx + 1);
  const rotation = (page.rotate + (rot || 0)) % 360;
  const vp = page.getViewport({ scale: 1, rotation });
  const scale = 220 / vp.width;
  const v = page.getViewport({ scale, rotation });
  const c = document.createElement('canvas');
  c.width = v.width; c.height = v.height;
  await page.render({ canvasContext: c.getContext('2d'), viewport: v }).promise;
  return c.toDataURL('image/jpeg', 0.75);
}

/* ---------- היסטוריה (ביטול פעולה) ---------- */
let history = [];
const HISTORY_MAX = 40;
function snapshot() {
  // שכפול רדוד של רשומות העמוד ללא התמונה הממוזערת הכבדה (מיוצרת מחדש ברינדור).
  // imgUrl נשמר כהפניה (אותו dataURL משותף) כדי לא לשכפל תמונות מלאות בזיכרון.
  return pages.map(p => {
    const c = { ...p, thumb: null };
    if (p.sigs) c.sigs = p.sigs.map(s => ({ ...s }));
    return c;
  });
}
function pushHistory() {
  history.push(snapshot());
  if (history.length > HISTORY_MAX) history.shift();
  refreshUndo();
}
function refreshUndo() {
  const b = document.getElementById('undoBtn');
  if (b) b.disabled = history.length === 0;
}
function undo() {
  if (!history.length) return;
  pages = history.pop();
  selected.clear();
  renderGrid(); makeThumbs(); refreshUndo(); markDirty();
}
// עוטף כל פעולה שמשנה את pages: שומר snapshot ומסמן "לא נשמר"
function mutate(fn) {
  pushHistory();
  fn();
  markDirty();
}

/* ---------- בחירה מרובה ---------- */
const selected = new Set();   // uids
function toggleSel(uid) {
  if (selected.has(uid)) selected.delete(uid); else selected.add(uid);
  syncSelUI();
}
function clearSel() { selected.clear(); syncSelUI(); }
function syncSelUI() {
  pagesEl.querySelectorAll('.card').forEach(c => {
    const on = selected.has(+c.dataset.uid);
    c.classList.toggle('sel', on);
    const pick = c.querySelector('.pick');
    if (pick) { pick.classList.toggle('on', on); pick.textContent = on ? '✓' : ''; }
  });
  const bar = document.getElementById('selbar');
  bar.classList.toggle('show', selected.size > 0);
  document.getElementById('selCount').textContent = `${selected.size} נבחרו`;
}

/* ---------- רשת העמודים ---------- */
function renderGrid() {
  pagesEl.innerHTML = '';
  pages.forEach((p, i) => {
    const card = document.createElement('div');
    card.className = 'card' + (selected.has(p.uid) ? ' sel' : '');
    card.draggable = true;
    card.dataset.uid = p.uid;
    const on = selected.has(p.uid);
    const sigMarks = (p.sigs || []).map(s =>
      `<div class="sigmark" style="left:${s.x*100}%;top:${s.y*100}%;width:${s.w*100}%"><img src="${s.url}" alt=""></div>`).join('');
    card.innerHTML = `
      <span class="num">${i + 1}</span>
      <button class="pick ${on ? 'on' : ''}" title="בחירת העמוד" aria-label="בחירת העמוד">${on ? '✓' : ''}</button>
      <div class="face">
        ${p.blank
          ? `<div class="blankface">עמוד ריק</div>`
          : `<img alt="עמוד ${i + 1}" ${p.thumb ? `src="${p.thumb}"` : ''}>`}
        ${sigMarks}
      </div>
      <div class="acts">
        <button class="icobtn" data-act="right" title="הזזה ימינה" aria-label="הזזה ימינה">▶</button>
        <button class="icobtn" data-act="insert" title="הוספת עמוד ריק אחרי" aria-label="הוספת עמוד ריק אחרי">＋</button>
        <button class="icobtn" data-act="rot" title="סיבוב 90°" aria-label="סיבוב 90 מעלות">⟳</button>
        ${p.sigs && p.sigs.length ? `<button class="icobtn del" data-act="unsign" title="הסרת החתימות מהעמוד" aria-label="הסרת החתימות מהעמוד">🖋</button>` : ''}
        <button class="icobtn del" data-act="del" title="מחיקת העמוד" aria-label="מחיקת העמוד">✕</button>
        <button class="icobtn" data-act="left" title="הזזה שמאלה" aria-label="הזזה שמאלה">◀</button>
      </div>`;
    // גרירה
    card.addEventListener('dragstart', () => { dragUid = p.uid; card.classList.add('dragging'); });
    card.addEventListener('dragend', () => { dragUid = null; card.classList.remove('dragging'); clearOver(); stopAutoScroll(); });
    card.addEventListener('dragover', e => { e.preventDefault(); card.classList.add('over'); });
    card.addEventListener('dragleave', () => card.classList.remove('over'));
    card.addEventListener('drop', e => { e.preventDefault(); dropOn(p.uid); });
    card.addEventListener('click', () => { if (placing) openPlace(p.uid); });
    // checkbox בחירה
    card.querySelector('.pick').addEventListener('click', e => {
      e.stopPropagation(); toggleSel(p.uid);
    });
    // כפתורים
    card.querySelectorAll('.icobtn').forEach(b =>
      b.addEventListener('click', e => { e.stopPropagation(); act(b.dataset.act, p.uid); }));
    pagesEl.appendChild(card);
  });
  gridToken++;   // מבטל תמונות ממוזערות שעוד רצות מרינדור קודם
  syncSelUI();
}
let dragUid = null;
let gridToken = 0;   // מונע כתיבת thumb לרשת ישנה
function clearOver(){ pagesEl.querySelectorAll('.over').forEach(c=>c.classList.remove('over')); }
function idxOf(uid){ return pages.findIndex(p => p.uid === uid); }
function dropOn(targetUid) {
  if (dragUid == null || dragUid === targetUid) { clearOver(); return; }
  mutate(() => {
    const from = idxOf(dragUid), to = idxOf(targetUid);
    const [moved] = pages.splice(from, 1);
    pages.splice(to, 0, moved);
  });
  clearOver(); renderGrid();
}

/* --- auto-scroll בזמן גרירה לקצה החלון --- */
let autoScrollTimer = null;
function stopAutoScroll(){ if (autoScrollTimer) { cancelAnimationFrame(autoScrollTimer); autoScrollTimer = null; } }
document.addEventListener('dragover', e => {
  if (dragUid == null) return;
  const margin = 90, speed = 18;
  const y = e.clientY, h = window.innerHeight;
  let dir = 0;
  if (y < margin) dir = -1; else if (y > h - margin) dir = 1;
  stopAutoScroll();
  if (dir) {
    const step = () => { window.scrollBy(0, dir * speed); autoScrollTimer = requestAnimationFrame(step); };
    autoScrollTimer = requestAnimationFrame(step);
  }
});

function act(kind, uid) {
  const i = idxOf(uid);
  if (kind === 'del') {
    mutate(() => { pages.splice(i, 1); });
    selected.delete(uid);
  } else if (kind === 'unsign') {
    mutate(() => { pages[i].sigs = []; });
  } else if (kind === 'rot') {
    mutate(() => { pages[i].rot = ((pages[i].rot || 0) + 90) % 360; pages[i].thumb = null; });
  } else if (kind === 'insert') {
    mutate(() => pages.splice(i + 1, 0, { uid: ++uidCounter, srcId: null, pageIdx: -1, thumb: null, blank: true }));
  } else if (kind === 'right' && i > 0) {          // RTL: ימינה = אחורה ברשימה
    mutate(() => { [pages[i-1], pages[i]] = [pages[i], pages[i-1]]; });
  } else if (kind === 'left' && i < pages.length - 1) {
    mutate(() => { [pages[i], pages[i+1]] = [pages[i+1], pages[i]]; });
  } else return;
  renderGrid();
  if (kind === 'rot') makeThumbs();
}

/* --- פעולות על הבחירה --- */
document.getElementById('selAll').addEventListener('click', () => {
  pages.forEach(p => selected.add(p.uid)); syncSelUI();
});
document.getElementById('selClear').addEventListener('click', clearSel);
document.getElementById('selDelete').addEventListener('click', () => {
  if (!selected.size) return;
  mutate(() => { pages = pages.filter(p => !selected.has(p.uid)); });
  selected.clear(); renderGrid();
});
document.getElementById('selRotate').addEventListener('click', () => {
  if (!selected.size) return;
  mutate(() => pages.forEach(p => {
    if (selected.has(p.uid)) { p.rot = ((p.rot || 0) + 90) % 360; p.thumb = null; }
  }));
  renderGrid(); makeThumbs();
});
document.getElementById('undoBtn').addEventListener('click', undo);

/* ---------- הוספות מהסרגל ---------- */
$('addBlankBtn').addEventListener('click', () => {
  pushHistory();
  pages.push({ uid: ++uidCounter, srcId: null, pageIdx: -1, thumb: null, blank: true });
  markDirty(); renderGrid();
});
$('addPdfBtn').addEventListener('click', () => $('appendInput').click());
$('appendInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  setStatus('מוסיף עמודים…', true);
  try {
    pushHistory();
    const id = await readSource(f);
    const src = sources.get(id);
    for (let i = 0; i < src.pdfjs.numPages; i++) {
      pages.push({ uid: ++uidCounter, srcId: id, pageIdx: i, thumb: null, blank: false });
    }
    markDirty(); hideStatus(); updateFileInfo(baseName); renderGrid(); makeThumbs();
  } catch (err) {
    setStatus('לא הצלחנו לפתוח את הקובץ הנוסף.', false); console.error(err);
  }
});

/* ---------- תמונות כעמודים ---------- */
function fileToDataURL(f) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result); r.onerror = rej;
    r.readAsDataURL(f);
  });
}
// קנבס של עמוד-תמונה במרחב התצוגה: w,h = מידות לא-מסובבות, T = סיבוב עם כיוון השעון
function imgPageCanvas(im, T, w, h) {
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  const c = document.createElement('canvas');
  if (T === 90 || T === 270) { c.width = h; c.height = w; }
  else { c.width = w; c.height = h; }
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.save();
  if (T === 90) { x.translate(c.width, 0); x.rotate(Math.PI / 2); }
  else if (T === 180) { x.translate(c.width, c.height); x.rotate(Math.PI); }
  else if (T === 270) { x.translate(0, c.height); x.rotate(-Math.PI / 2); }
  x.drawImage(im, 0, 0, w, h);
  x.restore();
  return c;
}
$('addImgBtn').addEventListener('click', () => $('addImgInput').click());
$('addImgInput').addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length) return;
  setStatus('טוען תמונות…', true);
  try {
    pushHistory();
    let skipped = 0;
    for (const f of files) {
      if (!f.type.startsWith('image/')) { skipped++; continue; }
      let url = await fileToDataURL(f);
      const im = await loadImg(url);
      let mime = f.type;
      if (mime !== 'image/jpeg' && mime !== 'image/png') {
        const c = document.createElement('canvas');
        c.width = im.naturalWidth; c.height = im.naturalHeight;
        c.getContext('2d').drawImage(im, 0, 0);
        url = c.toDataURL('image/png'); mime = 'image/png';
      }
      const f2 = Math.min(1, 841.89 / Math.max(im.naturalWidth, im.naturalHeight));
      pages.push({
        uid: ++uidCounter, srcId: null, pageIdx: -1, blank: false, thumb: null,
        imgUrl: url, imgMime: mime,
        imgW: im.naturalWidth * f2, imgH: im.naturalHeight * f2
      });
    }
    hideStatus(); markDirty(); updateFileInfo(baseName); renderGrid(); makeThumbs();
    if (skipped) setStatus(`${skipped} קבצים שנבחרו לא היו תמונות ולא נוספו.`, false);
  } catch (err) {
    setStatus('לא הצלחנו לטעון חלק מהתמונות.', false); console.error(err);
  }
});

/* ---------- תמונות ל-PDF עם OCR (שכבת טקסט להטמעה) ---------- */
let img2pdfFiles = [];
$('img2pdfBtn').addEventListener('click', () => {
  img2pdfFiles = [];
  $('img2pdfCount').textContent = 'לא נבחרו תמונות';
  $('img2pdfStatus').textContent = '';
  $('img2pdfInput').value = '';
  $('img2pdfModal').classList.add('show');
});
$('img2pdfClose').addEventListener('click', () => $('img2pdfModal').classList.remove('show'));
$('img2pdfPick').addEventListener('click', () => $('img2pdfInput').click());
$('img2pdfInput').addEventListener('change', e => {
  const all = [...e.target.files];
  img2pdfFiles = all.filter(f => f.type.startsWith('image/'));
  const skipped = all.length - img2pdfFiles.length;
  $('img2pdfCount').textContent = img2pdfFiles.length
    ? `${img2pdfFiles.length} תמונות נבחרו` + (skipped ? ` (${skipped} קבצים לא-תמונה דולגו)` : '')
    : 'לא נבחרו תמונות';
});
$('img2pdfOcrToggle').addEventListener('change', () =>
  $('img2pdfLangRow').style.display = $('img2pdfOcrToggle').checked ? 'flex' : 'none');

$('img2pdfRun').addEventListener('click', async () => {
  if (!img2pdfFiles.length) { $('img2pdfStatus').textContent = 'בחרו לפחות תמונה אחת.'; return; }
  const doOcr = $('img2pdfOcrToggle').checked;
  const lang = $('img2pdfLang').value;
  const btn = $('img2pdfRun'); btn.disabled = true;
  const prog = $('img2pdfProg'); prog.hidden = false; prog.value = 0;
  let worker = null;
  try {
    pushHistory();
    if (doOcr) {
      $('img2pdfStatus').textContent = 'טוען את מנוע ה-OCR…';
      worker = await OCR.create(lang, f => prog.value = Math.round(f * 100));
    }
    for (let k = 0; k < img2pdfFiles.length; k++) {
      const f = img2pdfFiles[k];
      $('img2pdfStatus').textContent = `מעבד תמונה ${k + 1} מתוך ${img2pdfFiles.length}…`;
      prog.value = doOcr ? 0 : Math.round((k / img2pdfFiles.length) * 100);
      let url = await fileToDataURL(f);
      const im = await loadImg(url);
      let mime = f.type;
      if (mime !== 'image/jpeg' && mime !== 'image/png') {
        const c0 = document.createElement('canvas');
        c0.width = im.naturalWidth; c0.height = im.naturalHeight;
        c0.getContext('2d').drawImage(im, 0, 0);
        url = c0.toDataURL('image/png'); mime = 'image/png';
      }
      const f2 = Math.min(1, 841.89 / Math.max(im.naturalWidth, im.naturalHeight));
      const page = {
        uid: ++uidCounter, srcId: null, pageIdx: -1, blank: false, thumb: null,
        imgUrl: url, imgMime: mime,
        imgW: im.naturalWidth * f2, imgH: im.naturalHeight * f2
      };
      if (doOcr) {
        const scale = Math.min(2.5, 1600 / im.naturalWidth);
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(im.naturalWidth * scale));
        c.height = Math.max(1, Math.round(im.naturalHeight * scale));
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(im, 0, 0, c.width, c.height);
        const r = await worker.read(c);
        if (r.text) page.ocr = { pdf: r.pdf, rot: 0, text: r.text };
      }
      pages.push(page);
    }
    markDirty(); updateFileInfo(baseName);
    $('img2pdfStatus').textContent =
      `הסתיים — ${img2pdfFiles.length} עמודים נוספו${doOcr ? ' עם שכבת טקסט לחיפוש' : ''}.`;
    img2pdfFiles = [];
    renderGrid(); makeThumbs();
    setTimeout(() => $('img2pdfModal').classList.remove('show'), 1000);
  } catch (e) {
    console.error(e);
    $('img2pdfStatus').textContent = 'שגיאה בעיבוד התמונות. אם זו הפעם הראשונה עם OCR, ודאו חיבור אינטרנט ונסו שוב.';
  } finally {
    if (worker) await worker.close();
    prog.hidden = true; btn.disabled = false;
  }
});

/* ---------- דחיסה ---------- */
$('toggleCompress').addEventListener('click', () =>
  $('compressPanel').classList.toggle('show'));
document.querySelectorAll('[name=cmode]').forEach(r =>
  r.addEventListener('change', () =>
    $('qualityRow').classList.toggle('show', getMode() === 'image')));
$('quality').addEventListener('input', () =>
  $('qualityVal').textContent = $('quality').value);
function getMode(){ const r = document.querySelector('[name=cmode]:checked'); return r ? r.value : 'none'; }

/* ---------- חתימות ---------- */
let currentSig = null;        // {url (PNG), aspect}
let placing = false, placeUid = null, uploadedSigUrl = null;
const sigGhost = $('sigGhost'), ghostImg = $('sigGhostImg');

$('sigBtn').addEventListener('click', () => $('sigModal').classList.add('show'));
$('sigCancel').addEventListener('click', () => $('sigModal').classList.remove('show'));

// לשוניות
document.querySelectorAll('#sigModal .tabs .btn').forEach(t =>
  t.addEventListener('click', () => {
    document.querySelectorAll('#sigModal .tabs .btn').forEach(b => b.classList.toggle('active', b === t));
    document.querySelectorAll('#sigModal .tabpane').forEach(pn =>
      pn.classList.toggle('show', pn.dataset.pane === t.dataset.tab));
  }));

// לוח ציור
const pad = $('sigPad'), pctx = pad.getContext('2d');
pctx.lineWidth = 2.5; pctx.lineCap = 'round'; pctx.lineJoin = 'round'; pctx.strokeStyle = '#16213E';
let drawing = false;
function padPos(e) {
  const r = pad.getBoundingClientRect();
  return [(e.clientX - r.left) * pad.width / r.width, (e.clientY - r.top) * pad.height / r.height];
}
pad.addEventListener('pointerdown', e => {
  drawing = true; pad.setPointerCapture(e.pointerId);
  const [x, y] = padPos(e); pctx.beginPath(); pctx.moveTo(x, y);
});
pad.addEventListener('pointermove', e => {
  if (!drawing) return;
  const [x, y] = padPos(e); pctx.lineTo(x, y); pctx.stroke();
});
['pointerup', 'pointercancel'].forEach(ev => pad.addEventListener(ev, () => drawing = false));
$('sigClear').addEventListener('click', () => pctx.clearRect(0, 0, pad.width, pad.height));

// העלאת תמונה
$('sigImgBtn').addEventListener('click', () => $('sigImgInput').click());
$('sigImgInput').addEventListener('change', e => {
  const f = e.target.files[0]; if (!f) return;
  const r = new FileReader();
  r.onload = () => { uploadedSigUrl = r.result; $('sigImgName').textContent = f.name + ' ✓'; };
  r.readAsDataURL(f);
});

function trimCanvas(src) {
  const ctx = src.getContext('2d'), w = src.width, h = src.height;
  const d = ctx.getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = 0, maxY = 0, found = false;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (d[(y * w + x) * 4 + 3] > 10) {
      found = true;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (!found) return null;
  const m = 8;
  minX = Math.max(0, minX - m); minY = Math.max(0, minY - m);
  maxX = Math.min(w - 1, maxX + m); maxY = Math.min(h - 1, maxY + m);
  const c = document.createElement('canvas');
  c.width = maxX - minX + 1; c.height = maxY - minY + 1;
  c.getContext('2d').drawImage(src, minX, minY, c.width, c.height, 0, 0, c.width, c.height);
  return c;
}
async function typedToPng(text) {
  await document.fonts.load('64px "Frank Ruhl Libre"');
  const probe = document.createElement('canvas').getContext('2d');
  probe.font = '64px "Frank Ruhl Libre"';
  const w = Math.ceil(probe.measureText(text).width) + 40;
  const c = document.createElement('canvas'); c.width = w; c.height = 110;
  const ctx = c.getContext('2d');
  ctx.font = '64px "Frank Ruhl Libre"'; ctx.fillStyle = '#16213E';
  ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  ctx.fillText(text, w / 2, 58);
  return { url: c.toDataURL('image/png'), aspect: c.height / c.width };
}
function imgToPng(url) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => {
      const c = document.createElement('canvas');
      c.width = im.naturalWidth; c.height = im.naturalHeight;
      c.getContext('2d').drawImage(im, 0, 0);
      res({ url: c.toDataURL('image/png'), aspect: c.height / c.width });
    };
    im.onerror = rej; im.src = url;
  });
}

$('sigUse').addEventListener('click', async () => {
  const tab = document.querySelector('#sigModal .tabs .btn.active').dataset.tab;
  try {
    if (tab === 'draw') {
      const t = trimCanvas(pad);
      if (!t) { alert('ציירו חתימה קודם'); return; }
      currentSig = { url: t.toDataURL('image/png'), aspect: t.height / t.width };
    } else if (tab === 'type') {
      const txt = $('sigTypeInput').value.trim();
      if (!txt) { alert('הקלידו טקסט לחתימה'); return; }
      currentSig = await typedToPng(txt);
    } else {
      if (!uploadedSigUrl) { alert('בחרו קובץ תמונה'); return; }
      currentSig = await imgToPng(uploadedSigUrl);
    }
    $('sigModal').classList.remove('show');
    placing = true;
    $('placingBanner').classList.add('show');
    pagesEl.classList.add('placing');
  } catch (e) { console.error(e); alert('לא הצלחנו ליצור את החתימה, נסו שוב.'); }
});
$('placingCancel').addEventListener('click', stopPlacing);
function stopPlacing() {
  placing = false;
  $('placingBanner').classList.remove('show');
  pagesEl.classList.remove('placing');
}

async function openPlace(uid) {
  placeUid = uid;
  const p = pages[idxOf(uid)];
  let url;
  if (p.blank) {
    const land = (p.rot || 0) % 180 !== 0;
    const c = document.createElement('canvas');
    c.width = land ? Math.round(680 * 1.414) : 680;
    c.height = land ? 680 : Math.round(680 * 1.414);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    url = c.toDataURL();
  } else if (p.imgUrl) {
    const im = await loadImg(p.imgUrl);
    const rot = (p.rot || 0) % 360;
    const dispW = rot % 180 ? p.imgH : p.imgW;
    const s = 680 / dispW;
    url = imgPageCanvas(im, rot, p.imgW * s, p.imgH * s).toDataURL('image/jpeg', 0.85);
  } else {
    const src = sources.get(p.srcId);
    const page = await src.pdfjs.getPage(p.pageIdx + 1);
    const rotation = (page.rotate + (p.rot || 0)) % 360;
    const v1 = page.getViewport({ scale: 1, rotation });
    const v = page.getViewport({ scale: 680 / v1.width, rotation });
    const c = document.createElement('canvas'); c.width = v.width; c.height = v.height;
    await page.render({ canvasContext: c.getContext('2d'), viewport: v }).promise;
    url = c.toDataURL('image/jpeg', 0.85);
  }
  const pgImg = $('placePageImg');
  pgImg.onload = () => {
    ghostImg.src = currentSig.url;
    sigGhost.style.width = $('sigSize').value + '%';
    sigGhost.style.left = '55%'; sigGhost.style.top = '75%';
  };
  pgImg.src = url;
  $('placeModal').classList.add('show');
}
$('sigSize').addEventListener('input', () => sigGhost.style.width = $('sigSize').value + '%');
let ghostDrag = null;
sigGhost.addEventListener('pointerdown', e => {
  ghostDrag = { dx: e.clientX - sigGhost.offsetLeft, dy: e.clientY - sigGhost.offsetTop };
  sigGhost.setPointerCapture(e.pointerId);
});
sigGhost.addEventListener('pointermove', e => {
  if (!ghostDrag) return;
  const wrap = $('placeWrap');
  let x = e.clientX - ghostDrag.dx, y = e.clientY - ghostDrag.dy;
  x = Math.max(0, Math.min(x, wrap.clientWidth - sigGhost.offsetWidth));
  y = Math.max(0, Math.min(y, wrap.clientHeight - sigGhost.offsetHeight));
  sigGhost.style.left = x + 'px'; sigGhost.style.top = y + 'px';
});
['pointerup', 'pointercancel'].forEach(ev => sigGhost.addEventListener(ev, () => ghostDrag = null));

$('placeCancel').addEventListener('click', () => $('placeModal').classList.remove('show'));
$('placeConfirm').addEventListener('click', () => {
  const wrap = $('placeWrap');
  const W = wrap.clientWidth, H = wrap.clientHeight;
  pushHistory();
  const p = pages[idxOf(placeUid)];
  (p.sigs ||= []).push({
    url: currentSig.url, aspect: currentSig.aspect,
    x: sigGhost.offsetLeft / W, y: sigGhost.offsetTop / H, w: sigGhost.offsetWidth / W
  });
  markDirty();
  $('placeModal').classList.remove('show');
  renderGrid();
  // נשארים במצב מיקום כדי לאפשר חתימה על עמודים נוספים
});

// המרת נקודה ממרחב התצוגה (מקור: פינה שמאלית-עליונה) למרחב העמוד ב-PDF (מקור: פינה שמאלית-תחתונה)
function dispToPage(u, v, W, H, T) {
  switch (T) {
    case 90:  return [v, u];
    case 180: return [W - u, H - v];
    case 270: return [W - v, H - u];
    default:  return [u, H - v];
  }
}
async function applySigs(out, pg, sigs, cache, T) {
  if (!sigs || !sigs.length) return;
  T = ((T % 360) + 360) % 360;
  const { x: bx, y: by, width: W, height: H } = pg.getCropBox();
  const swapped = T === 90 || T === 270;
  const DW = swapped ? H : W, DH = swapped ? W : H;
  for (let si = 0; si < sigs.length; si++) {
    const s = sigs[si];
    try {
      let img = cache.get(s.url);
      if (!img) {
        const bytes = dataURLtoBytes(s.url);
        // זיהוי הפורמט לפי חתימת הקובץ במקום להניח PNG
        img = (bytes[0] === 0xFF && bytes[1] === 0xD8)
          ? await out.embedJpg(bytes)
          : await out.embedPng(bytes);
        cache.set(s.url, img);
      }
      const dw = s.w * DW, dh = dw * s.aspect;
      if (!isFinite(dw) || !isFinite(dh) || dw <= 0 || dh <= 0) continue;  // חתימה פגומה — דילוג
      const [ax, ay] = dispToPage(s.x * DW, s.y * DH + dh, W, H, T);
      if (!isFinite(ax) || !isFinite(ay)) continue;
      pg.drawImage(img, { x: bx + ax, y: by + ay, width: dw, height: dh, rotate: PDFLib.degrees(T) });
    } catch (e) {
      throw new Error(`חתימה ${si + 1} נכשלה: ${e.message}`);
    }
  }
}

/* ---------- OCR ---------- */
function parseRange(s, max) {
  s = s.trim();
  if (!s) return [...Array(max).keys()];
  const set = new Set();
  for (const part of s.split(',')) {
    const t = part.trim();
    if (!t) continue;
    const m = t.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      let a = +m[1], b = +m[2];
      if (a < 1 || b < 1 || a > max || b > max) throw 0;
      if (a > b) [a, b] = [b, a];
      for (let i = a; i <= b; i++) set.add(i - 1);
    } else if (/^\d+$/.test(t)) {
      const n = +t;
      if (n < 1 || n > max) throw 0;
      set.add(n - 1);
    } else throw 0;
  }
  if (!set.size) throw 0;
  return [...set].sort((x, y) => x - y);
}
$('ocrBtn').addEventListener('click', () => $('ocrModal').classList.add('show'));
[['ocrClose'], ['ocrClose2']].forEach(([id]) =>
  $(id).addEventListener('click', () => $('ocrModal').classList.remove('show')));

$('ocrRun').addEventListener('click', async () => {
  if (!pages.length) { $('ocrStatus').textContent = 'טענו קודם קובץ PDF.'; return; }
  let idxs;
  try { idxs = parseRange($('ocrRange').value, pages.length); }
  catch { $('ocrStatus').textContent = 'טווח עמודים לא תקין — למשל: 1,3-5 (או להשאיר ריק לכל העמודים).'; return; }
  const btn = $('ocrRun'); btn.disabled = true;
  const prog = $('ocrProg'); prog.hidden = false; prog.value = 0;
  $('ocrActions').style.display = 'none';
  $('ocrText').value = '';
  let worker = null;
  const method = $('ocrMethod').value;
  try {
    if (method === 'ocr') {
      $('ocrStatus').textContent = 'טוען את מנוע הזיהוי…';
      worker = await OCR.create($('ocrLang').value, f => prog.value = Math.round(f * 100));
    }
    const out = [];
    let emptyNative = 0;
    for (let k = 0; k < idxs.length; k++) {
      const i = idxs[k], p = pages[i];
      $('ocrStatus').textContent = (method === 'ocr' ? 'מזהה טקסט בעמוד ' : 'מחלץ טקסט מעמוד ') +
        `${i + 1} (${k + 1} מתוך ${idxs.length})…`;
      prog.value = method === 'ocr' ? 0 : Math.round((k / idxs.length) * 100);
      if (p.blank) { out.push(`— עמוד ${i + 1} (ריק) —`); continue; }
      if (method === 'native') {
        if (p.ocr) { out.push(`— עמוד ${i + 1} —\n${p.ocr.text}`); continue; }
        if (p.imgUrl) {
          out.push(`— עמוד ${i + 1} (תמונה — אין שכבת טקסט; השתמשו ב־OCR) —`);
          continue;
        }
        const src = sources.get(p.srcId);
        const page = await src.pdfjs.getPage(p.pageIdx + 1);
        const tc = await page.getTextContent();
        let text = '', lastY = null;
        for (const it of tc.items) {
          if (!('str' in it)) continue;
          if (lastY !== null && Math.abs(it.transform[5] - lastY) > 2) text += '\n';
          else if (text && !text.endsWith('\n') && it.str && !text.endsWith(' ')) text += ' ';
          text += it.str;
          lastY = it.transform[5];
        }
        text = text.trim();
        if (!text) emptyNative++;
        out.push(`— עמוד ${i + 1} —\n` + (text || '(לא נמצאה שכבת טקסט בעמוד זה)'));
      } else {
        const { text } = await worker.read(await renderForOcr(p));
        out.push(`— עמוד ${i + 1} —\n` + text);
      }
      $('ocrText').value = out.join('\n\n');
    }
    $('ocrText').value = out.join('\n\n');
    let doneMsg;
    if (method === 'native' && emptyNative === idxs.length)
      doneMsg = 'לא נמצאה שכבת טקסט באף עמוד — המסמך כנראה סרוק. עברו לשיטת OCR ונסו שוב.';
    else if (method === 'native' && emptyNative > 0)
      doneMsg = `הסתיים. ${emptyNative} מהעמודים ללא שכבת טקסט (כנראה סרוקים) — כדאי להריץ עליהם OCR בנפרד.`;
    else
      doneMsg = 'הסתיים. אפשר לערוך, להעתיק או להוריד את הטקסט.';
    $('ocrStatus').textContent = doneMsg;
    $('ocrText').readOnly = false;
    $('ocrActions').style.display = 'flex';
    $('ocrCloseRow').style.display = 'none';
  } catch (e) {
    console.error(e);
    $('ocrStatus').textContent = method === 'ocr'
      ? 'שגיאה בזיהוי. בהרצה הראשונה נדרש חיבור אינטרנט לטעינת המנוע ומודלי השפה — בדקו את החיבור ונסו שוב.'
      : 'שגיאה בחילוץ הטקסט.';
  } finally {
    if (worker) await worker.close();
    prog.hidden = true;
    btn.disabled = false;
  }
});
$('ocrCopy').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('ocrText').value);
  $('ocrStatus').textContent = 'הטקסט הועתק ללוח.';
});
$('ocrDownload').addEventListener('click', () => {
  const blob = new Blob(['\ufeff' + $('ocrText').value], { type: 'text/plain;charset=utf-8' });
  saveBlob(blob, baseName + '-ocr.txt');
});

/* ---------- ייצוא לתמונות ---------- */
let zipReady = null;
function loadJSZip() {
  if (zipReady) return zipReady;
  zipReady = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/jszip.min.js';
    s.onload = res;
    s.onerror = () => { zipReady = null; rej(new Error('jszip load failed')); };
    document.head.appendChild(s);
  });
  return zipReady;
}
function loadImg(url) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im); im.onerror = rej; im.src = url;
  });
}
// רינדור עמוד לקנבס במרחב התצוגה: כולל סיבוב וחתימות
async function renderPageCanvas(p, scale) {
  let c;
  if (p.blank) {
    const land = (p.rot || 0) % 180 !== 0;
    c = document.createElement('canvas');
    c.width = Math.round((land ? 841.89 : 595.28) * scale);
    c.height = Math.round((land ? 595.28 : 841.89) * scale);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  } else if (p.imgUrl) {
    const im = await loadImg(p.imgUrl);
    c = imgPageCanvas(im, (p.rot || 0) % 360, p.imgW * scale, p.imgH * scale);
  } else {
    const src = sources.get(p.srcId);
    const page = await src.pdfjs.getPage(p.pageIdx + 1);
    const rotation = (page.rotate + (p.rot || 0)) % 360;
    const v = page.getViewport({ scale, rotation });
    c = document.createElement('canvas'); c.width = v.width; c.height = v.height;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: v }).promise;
  }
  const ctx = c.getContext('2d');
  for (const s of (p.sigs || [])) {
    const im = await loadImg(s.url);
    const w = s.w * c.width, h = w * s.aspect;
    ctx.drawImage(im, s.x * c.width, s.y * c.height, w, h);
  }
  return c;
}
function canvasToBlob(c, type, q) {
  return new Promise(res => c.toBlob(res, type, q));
}
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
$('imgExpBtn').addEventListener('click', () => $('imgExpModal').classList.add('show'));
$('imgClose').addEventListener('click', () => $('imgExpModal').classList.remove('show'));
$('imgFormat').addEventListener('change', () =>
  $('imgQualityRow').style.display = $('imgFormat').value === 'jpg' ? 'flex' : 'none');
$('imgQuality').addEventListener('input', () =>
  $('imgQualityVal').textContent = $('imgQuality').value);

$('imgRun').addEventListener('click', async () => {
  if (!pages.length) { $('imgStatus').textContent = 'טענו קודם קובץ PDF.'; return; }
  let idxs;
  try { idxs = parseRange($('imgRange').value, pages.length); }
  catch { $('imgStatus').textContent = 'טווח עמודים לא תקין — למשל: 1,3-5 (או ריק לכל העמודים).'; return; }
  const fmt = $('imgFormat').value;
  const mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
  const q = +$('imgQuality').value / 100;
  const scale = +$('imgScale').value;
  const btn = $('imgRun'); btn.disabled = true;
  const prog = $('imgProg'); prog.hidden = false; prog.value = 0;
  try {
    if (idxs.length === 1) {
      $('imgStatus').textContent = 'מייצא עמוד…';
      const c = await renderPageCanvas(pages[idxs[0]], scale);
      const blob = await canvasToBlob(c, mime, q);
      saveBlob(blob, `${baseName}-page-${idxs[0] + 1}.${fmt}`);
      $('imgStatus').textContent = 'התמונה ירדה למחשב.';
    } else {
      $('imgStatus').textContent = 'מכין קובץ ZIP…';
      await loadJSZip();
      const zip = new JSZip();
      const pad = String(pages.length).length;
      for (let k = 0; k < idxs.length; k++) {
        $('imgStatus').textContent = `מייצא עמוד ${idxs[k] + 1} (${k + 1} מתוך ${idxs.length})…`;
        const c = await renderPageCanvas(pages[idxs[k]], scale);
        const blob = await canvasToBlob(c, mime, q);
        zip.file(`${baseName}-page-${String(idxs[k] + 1).padStart(pad, '0')}.${fmt}`, blob);
        prog.value = Math.round(((k + 1) / idxs.length) * 90);
        await new Promise(r => setTimeout(r));
      }
      $('imgStatus').textContent = 'אורז את הקובץ…';
      const zblob = await zip.generateAsync({ type: 'blob' }, m => prog.value = 90 + Math.round(m.percent / 10));
      saveBlob(zblob, `${baseName}-images.zip`);
      $('imgStatus').textContent = `הסתיים — ${idxs.length} תמונות נארזו ב־ZIP וירדו למחשב.`;
    }
  } catch (e) {
    console.error(e);
    $('imgStatus').textContent = 'שגיאה בייצוא. אם מדובר בקובץ ZIP, נדרש חיבור אינטרנט לטעינת רכיב האריזה בפעם הראשונה.';
  } finally { prog.hidden = true; btn.disabled = false; }
});

/* ---------- פיצול ---------- */
$('splitBtn').addEventListener('click', () => $('splitModal').classList.add('show'));
$('splitClose').addEventListener('click', () => $('splitModal').classList.remove('show'));
$('splitRun').addEventListener('click', async () => {
  if (!pages.length) { $('splitStatus').textContent = 'טענו קודם קובץ PDF.'; return; }
  let idxs;
  try { idxs = parseRange($('splitRange').value, pages.length); }
  catch { $('splitStatus').textContent = 'טווח עמודים לא תקין — למשל: 1,3-5 (או ריק לכל העמודים).'; return; }
  const mode = $('splitMode').value;
  const btn = $('splitRun'); btn.disabled = true;
  const prog = $('splitProg'); prog.hidden = false; prog.value = 0;
  try {
    if (mode === 'one') {
      $('splitStatus').textContent = 'בונה את הקובץ…';
      const bytes = await buildLosslessPdf(idxs, null,
        (d, t) => prog.value = Math.round(d / t * 100));
      saveBlob(new Blob([bytes], { type: 'application/pdf' }),
        `${baseName}-split.pdf`);
      $('splitStatus').textContent = `הקובץ ירד — ${idxs.length} עמודים.`;
    } else {
      $('splitStatus').textContent = 'מכין קובץ ZIP…';
      await loadJSZip();
      const zip = new JSZip();
      const libCache = new Map();   // המקורות נטענים פעם אחת לכל הקבצים
      const pad = String(pages.length).length;
      for (let k = 0; k < idxs.length; k++) {
        $('splitStatus').textContent = `בונה עמוד ${idxs[k] + 1} (${k + 1} מתוך ${idxs.length})…`;
        const bytes = await buildLosslessPdf([idxs[k]], libCache);
        zip.file(`${baseName}-page-${String(idxs[k] + 1).padStart(pad, '0')}.pdf`, bytes);
        prog.value = Math.round(((k + 1) / idxs.length) * 90);
        await new Promise(r => setTimeout(r));
      }
      $('splitStatus').textContent = 'אורז את הקובץ…';
      const zblob = await zip.generateAsync({ type: 'blob' },
        m => prog.value = 90 + Math.round(m.percent / 10));
      saveBlob(zblob, `${baseName}-split.zip`);
      $('splitStatus').textContent = `הסתיים — ${idxs.length} קבצי PDF נארזו ב־ZIP וירדו למחשב.`;
    }
  } catch (e) {
    console.error(e);
    $('splitStatus').textContent = 'שגיאה בפיצול. במצב ZIP נדרש חיבור אינטרנט לטעינת רכיב האריזה בפעם הראשונה.';
  } finally { prog.hidden = true; btn.disabled = false; }
});

/* ---------- ייצוא ---------- */
// סגירת כל החלוניות — מונע מצב שבו שכבת חלונית בלתי-נראית חוסמת קליקים בסרגל
function closeAllModals() {
  document.querySelectorAll('.modal.show').forEach(m => m.classList.remove('show'));
}
$('exportBtn').addEventListener('click', () => {
  closeAllModals();          // ניקוי כל שכבה תקועה לפני בנייה
  if (placing) stopPlacing();
  exportPdf();
});

// בניית PDF ללא אובדן מרשימת אינדקסים — משמש גם את השמירה וגם את הפיצול
async function buildLosslessPdf(idxs, libCache, onProg) {
  const out = await PDFDocument.create();
  const sigCache = new Map();
  libCache = libCache || new Map();
  for (const i of idxs) {
    const id = pages[i].srcId;
    if (id && !libCache.has(id))
      libCache.set(id, await PDFDocument.load(sources.get(id).bytes.slice(0), { ignoreEncryption: true }));
  }
  for (let k = 0; k < idxs.length; k++) {
    const p = pages[idxs[k]];
    let pg, T = 0;
    if (p.blank) {
      pg = out.addPage((p.rot || 0) % 180 ? [841.89, 595.28] : [595.28, 841.89]);
    } else if (p.imgUrl) {
      pg = out.addPage([p.imgW, p.imgH]);
      const bytes = dataURLtoBytes(p.imgUrl);
      const img = p.imgMime === 'image/png' ? await out.embedPng(bytes) : await out.embedJpg(bytes);
      pg.drawImage(img, { x: 0, y: 0, width: p.imgW, height: p.imgH });
      T = (p.rot || 0) % 360;
      if (T) pg.setRotation(PDFLib.degrees(T));
    } else {
      const [copied] = await out.copyPages(libCache.get(p.srcId), [p.pageIdx]);
      pg = out.addPage(copied);
      T = (((pg.getRotation().angle + (p.rot || 0)) % 360) + 360) % 360;
      pg.setRotation(PDFLib.degrees(T));
    }
    if (p.ocr) await OCR.placeLayer(out, pg, p.ocr.pdf, p.ocr.rot);
    await applySigs(out, pg, p.sigs, sigCache, T);
    if (onProg) onProg(k + 1, idxs.length);
  }
  return out.save({ useObjectStreams: true });
}

async function exportPdf() {
  if (!pages.length) { setStatus('אין עמודים לשמירה — הוסיפו לפחות עמוד אחד.', false); return; }
  const btn = $('exportBtn');
  const prog = $('prog');
  btn.disabled = true;
  try {
    const mode = getMode();
    setStatus(mode === 'image' ? 'דוחס עמודים…' : 'בונה את הקובץ…', true);
    prog.hidden = false; prog.value = 0;
    let bytes;
    if (mode === 'image') {
      const out = await PDFDocument.create();
      const sigCache = new Map();
      const q = +$('quality').value / 100;
      const scale = +$('scale').value;
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        let pg;
        if (p.blank) {
          pg = out.addPage((p.rot || 0) % 180 ? [841.89, 595.28] : [595.28, 841.89]);
        } else {
          let c, w1, h1;
          if (p.imgUrl) {
            const im = await loadImg(p.imgUrl);
            c = imgPageCanvas(im, (p.rot || 0) % 360, p.imgW * scale, p.imgH * scale);
            const land = (p.rot || 0) % 180 !== 0;
            w1 = land ? p.imgH : p.imgW; h1 = land ? p.imgW : p.imgH;
          } else {
            const src = sources.get(p.srcId);
            const page = await src.pdfjs.getPage(p.pageIdx + 1);
            const rotation = (page.rotate + (p.rot || 0)) % 360;
            const v1 = page.getViewport({ scale: 1, rotation });
            const v = page.getViewport({ scale, rotation });
            c = document.createElement('canvas');
            c.width = v.width; c.height = v.height;
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
            await page.render({ canvasContext: ctx, viewport: v }).promise;
            w1 = v1.width; h1 = v1.height;
          }
          const jpgBytes = dataURLtoBytes(c.toDataURL('image/jpeg', q));
          const img = await out.embedJpg(jpgBytes);
          pg = out.addPage([w1, h1]);
          pg.drawImage(img, { x: 0, y: 0, width: w1, height: h1 });
          if (p.ocr) {
            const T = ((p.imgUrl ? 0 : (await sources.get(p.srcId).pdfjs.getPage(p.pageIdx + 1)).rotate) + (p.rot || 0)) % 360;
            await OCR.placeLayer(out, pg, p.ocr.pdf, p.ocr.rot - T);
          }
        }
        await applySigs(out, pg, p.sigs, sigCache, 0);
        prog.value = Math.round(((i + 1) / pages.length) * 100);
        await new Promise(r => setTimeout(r));   // לתת ל־UI לנשום
      }
      bytes = await out.save({ useObjectStreams: true });
    } else {
      // שמירה מחדש ללא אובדן: העתקת עמודים מהמקורות
      bytes = await buildLosslessPdf([...Array(pages.length).keys()], null,
        (d, t) => prog.value = Math.round(d / t * 100));
    }
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const origSize = [...sources.values()].reduce((a, s) => a + s.size, 0);
    const pct = origSize ? Math.round((1 - blob.size / origSize) * 100) : 0;
    $('statusMsg').textContent =
      `מוכן! ${pages.length} עמודים · ${fmtSize(blob.size)} (המקור: ${fmtSize(origSize)})`;
    $('delta').textContent = pct > 0 ? `חיסכון של ${pct}%` : '';
    const dl = $('dlLink');
    if (dl.dataset.url) URL.revokeObjectURL(dl.dataset.url);
    dl.dataset.url = url;
    dl.href = url; dl.download = baseName + '-edited.pdf'; dl.hidden = false;
    lastFile = new File([blob], dl.download, { type: 'application/pdf' });
    $('shareBtn').hidden = !(navigator.canShare && navigator.canShare({ files: [lastFile] }));
    $('status').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    dirty = false;   // נשמר בהצלחה
    prog.hidden = true;
  } catch (err) {
    console.error(err);
    const detail = err && err.message ? ` (${err.message})` : '';
    setStatus('משהו השתבש בבניית הקובץ' + detail + '. נסו שוב, או בחרו מצב דחיסה אחר.', false);
  } finally { btn.disabled = false; }
}

/* ---------- עזר ---------- */
function dataURLtoBytes(u) {
  const b64 = u.split(',')[1], bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}
function fmtSize(b) {
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(2) + ' MB';
}
function setStatus(msg, busy) {
  $('status').classList.add('show');
  $('statusMsg').textContent = msg;
  $('delta').textContent = '';
  $('dlLink').hidden = true;
  $('shareBtn').hidden = true;
  $('prog').hidden = !busy;
}
function hideStatus(){ $('status').classList.remove('show'); }

/* ---------- מקלדת גלובלית ---------- */
document.addEventListener('keydown', e => {
  // Escape: סגירת חלונית פתוחה, אחרת יציאה ממצב מיקום חתימה
  if (e.key === 'Escape') {
    const open = document.querySelector('.modal.show');
    if (open) { open.classList.remove('show'); e.preventDefault(); return; }
    if (placing) { stopPlacing(); e.preventDefault(); return; }
    if (selected.size) { clearSel(); e.preventDefault(); }
    return;
  }
  // התעלמות מקיצורים כשמקלידים בשדה טקסט
  const t = e.target.tagName;
  if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') return;
  // Ctrl/Cmd+Z: ביטול
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault(); undo();
  }
});
// לחיצה על רקע כהה של חלונית סוגרת אותה
document.querySelectorAll('.modal').forEach(m =>
  m.addEventListener('click', e => { if (e.target === m) m.classList.remove('show'); }));


/* ---------- רינדור עמוד ל-OCR (כולל סיבוב, בלי חתימות) ---------- */
async function renderForOcr(p) {
  let c;
  if (p.imgUrl) {
    const im = await loadImg(p.imgUrl);
    const dispW = (p.rot || 0) % 180 ? p.imgH : p.imgW;
    const dispH = (p.rot || 0) % 180 ? p.imgW : p.imgH;
    const s = 2400 / Math.max(dispW, dispH);
    c = imgPageCanvas(im, (p.rot || 0) % 360, p.imgW * s, p.imgH * s);
  } else {
    const page = await sources.get(p.srcId).pdfjs.getPage(p.pageIdx + 1);
    const rotation = (page.rotate + (p.rot || 0)) % 360;
    const v1 = page.getViewport({ scale: 1, rotation });
    const scale = Math.min(4, 2400 / Math.max(v1.width, v1.height));
    const v = page.getViewport({ scale, rotation });
    c = document.createElement('canvas');
    c.width = Math.round(v.width); c.height = Math.round(v.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: v }).promise;
  }
  return c;
}

/* ---------- טיפול אוטומטי: בדיקת איכות + OCR היכן שצריך ---------- */
let autoRunning = false, autoCancel = null;
$('autoLang').replaceChildren(...[
  ['heb+eng', 'עברית + אנגלית'], ...OCR.LANGS,
  ['fra+eng', 'צרפתית + אנגלית'], ['ara+eng', 'ערבית + אנגלית'], ['fra+ara+eng', 'צרפתית + ערבית + אנגלית']
].map(([v, t]) => new Option(t, v)));
try { const v = localStorage.getItem('autoLang'); if (v) $('autoLang').value = v; } catch { /* מצב פרטי */ }
for (const id of ['ocrLang', 'img2pdfLang'])
  for (const [v, t] of [['ara', 'ערבית'], ['ara+eng', 'ערבית + אנגלית'], ['deu', 'גרמנית'], ['tur', 'טורקית']])
    $(id).add(new Option(t, v));

$('autoBtn').addEventListener('click', () => {
  if (autoRunning) return;
  $('autoPanel').classList.add('show');
  $('autoGo').hidden = false;
  $('autoMsg').textContent = 'בדיקת כל העמודים והוספת טקסט לחיפוש היכן שחסר. בחרו שפה ולחצו "התחלה".';
});
$('autoGo').addEventListener('click', () => runAuto());
$('autoClose').addEventListener('click', () => $('autoPanel').classList.remove('show'));
$('autoStop').addEventListener('click', () => autoCancel?.());

function setBusyEditing(on) {
  autoRunning = on;
  document.body.classList.toggle('busy', on);
  $('toolbar').inert = on; $('pages').inert = on; $('selbar').inert = on;
  $('autoStop').hidden = !on; $('autoClose').hidden = on; $('autoLangField').hidden = on;
  $('autoProg').hidden = !on;
  $('autoGo').hidden = on;
}
async function runAuto() {
  if (!pages.length) { $('autoMsg').textContent = 'טענו קודם קובץ PDF או תמונות.'; return; }
  const lang = $('autoLang').value;
  try { localStorage.setItem('autoLang', lang); } catch { /* מצב פרטי */ }
  let stopped = false, engine = null, rejectStop;
  const stop = new Promise((_, rej) => { rejectStop = rej; });
  stop.catch(() => {});
  autoCancel = () => { stopped = true; rejectStop(new Error('stopped')); };
  const guard = x => Promise.race([x, stop]);
  setBusyEditing(true);
  const prog = $('autoProg'); prog.value = 0;
  const list = pages.slice();
  const done = { had: 0, added: 0, fixed: 0, empty: [], weak: [], failed: [] };
  const changes = [];
  try {
    for (let k = 0; k < list.length; k++) {
      const p = list[k];
      prog.value = Math.round(k / list.length * 100);
      $('autoMsg').textContent = `בודק עמוד ${k + 1} מתוך ${list.length}…`;
      if (p.blank) continue;
      if (p.ocr) { done.had++; continue; }
      let broken = false;
      if (!p.imgUrl) {
        const page = await sources.get(p.srcId).pdfjs.getPage(p.pageIdx + 1);
        const q = OCR.textQuality((await page.getTextContent()).items.map(i => i.str || '').join(' '));
        if (q.status === 'ok') { done.had++; continue; }
        broken = q.status === 'broken';
      }
      if (!engine) {
        $('autoMsg').textContent = 'טוען את מנוע זיהוי הטקסט…';
        const creating = OCR.create(lang, f => prog.value = Math.round((currentK + f) / list.length * 100));
        try { engine = await guard(creating); }
        catch (e) { creating.then(x => x.close(), () => {}); throw e; }
      }
      currentK = k;
      $('autoMsg').textContent = `מזהה טקסט בעמוד ${k + 1} מתוך ${list.length}…`;
      try {
        const c = await renderForOcr(p);
        const r = await guard(engine.read(c));
        if (!r.text) { done.empty.push(k + 1); continue; }
        if (r.confidence < 60) done.weak.push(k + 1);
        if (broken) {
          // שכבת טקסט פגומה: מחליפים את העמוד בתמונה שלו עם שכבה חדשה, כדי שלא יהיה טקסט כפול
          const ratio = 841.89 / Math.max(c.width, c.height);
          changes.push([p.uid, {
            uid: p.uid, srcId: null, pageIdx: -1, blank: false, thumb: null, sigs: p.sigs,
            imgUrl: c.toDataURL('image/jpeg', 0.85), imgMime: 'image/jpeg',
            imgW: c.width * ratio, imgH: c.height * ratio, ocr: { pdf: r.pdf, rot: 0, text: r.text }
          }]);
          done.fixed++;
        } else {
          let T = p.rot || 0;
          if (!p.imgUrl) T += (await sources.get(p.srcId).pdfjs.getPage(p.pageIdx + 1)).rotate;
          changes.push([p.uid, { ...p, ocr: { pdf: r.pdf, rot: T % 360, text: r.text } }]);
          done.added++;
        }
      } catch (e) {
        if (stopped) throw e;
        console.error(e); done.failed.push(k + 1);
      }
    }
  } catch (e) {
    if (!stopped) { console.error(e); done.error = e.message; }
  } finally {
    if (engine) engine.close();
    if (changes.length) {
      mutate(() => { for (const [uid, next] of changes) { const i = idxOf(uid); if (i >= 0) pages[i] = next; } });
      renderGrid(); makeThumbs();
    }
    setBusyEditing(false);
    const lines = [done.error ? `⚠ הטיפול נכשל: ${done.error}` : stopped ? 'הטיפול נעצר.' : '✓ הטיפול הושלם.'];
    if (done.had) lines.push(`${done.had} עמודים כבר כללו טקסט תקין.`);
    if (done.added) lines.push(`${done.added} עמודים קיבלו טקסט לחיפוש.`);
    if (done.fixed) lines.push(`${done.fixed} עמודים עם טקסט פגום הומרו לתמונה וזוהו מחדש.`);
    if (done.weak.length) lines.push(`⚠ זיהוי חלש, כדאי לבדוק: עמודים ${done.weak.join(', ')}`);
    if (done.empty.length) lines.push(`לא נמצא טקסט: עמודים ${done.empty.join(', ')}`);
    if (done.failed.length) lines.push(`⚠ נכשל: עמודים ${done.failed.join(', ')}`);
    if (changes.length) lines.push('לחצו "שמירת הקובץ" לקבלת המסמך.');
    $('autoMsg').textContent = lines.join('\n');
  }
}
let currentK = 0;

/* ---------- צילום עמוד ישירות מהעורך ---------- */
$('camBtn').addEventListener('click', () => $('camInput').click());
$('camInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  setStatus('מעבד את הצילום…', true);
  try {
    const url = URL.createObjectURL(f);
    const im = await loadImg(url);
    URL.revokeObjectURL(url);
    const src = Imaging.scaledCanvas(im, im.naturalWidth, im.naturalHeight, 3000);
    const quad = Imaging.detectQuad(src, src.width, src.height) || Imaging.fullQuad();
    const c = Imaging.enhance(Imaging.warp(src, quad, 2400), 'auto');
    const ratio = 841.89 / Math.max(c.width, c.height);
    mutate(() => pages.push({
      uid: ++uidCounter, srcId: null, pageIdx: -1, blank: false, thumb: null,
      imgUrl: c.toDataURL('image/jpeg', 0.82), imgMime: 'image/jpeg',
      imgW: c.width * ratio, imgH: c.height * ratio
    }));
    hideStatus(); updateFileInfo(baseName); renderGrid(); makeThumbs();
  } catch (err) {
    console.error(err); setStatus('לא הצלחנו לקלוט את הצילום.', false);
  }
});

/* ---------- שיתוף ---------- */
var lastFile = null;
$('shareBtn').addEventListener('click', async () => {
  try { await navigator.share({ files: [lastFile], title: lastFile.name }); }
  catch (e) { if (e.name !== 'AbortError') setStatus('השיתוף נכשל. נסו לשמור שוב ולהוריד את הקובץ.', false); }
});

/* ---------- קבלת קובץ מהסורק או משיתוף מהטלפון ---------- */
(async () => {
  if (!new URLSearchParams(location.search).has('from')) return;
  try {
    const files = await Store.get('handoff');
    if (!files?.length) return;
    const pdfs = files.filter(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    const images = files.filter(f => f.type.startsWith('image/'));
    if (pdfs.length) await loadMain(pdfs[0]);
    else if (images.length) { startEmpty(); $('img2pdfModal').classList.remove('show'); }
    const addVia = async (inputId, list) => {
      const dt = new DataTransfer();
      list.forEach(f => dt.items.add(f));
      $(inputId).files = dt.files;
      $(inputId).dispatchEvent(new Event('change'));
    };
    if (images.length) await addVia('addImgInput', images);
    else if (pdfs.length > 1) for (const f of pdfs.slice(1)) await addVia('appendInput', [f]);
    await Store.del('handoff');
    window.history.replaceState(null, '', location.pathname);   // history כאן הוא מחסנית הביטול
  } catch (e) {
    console.error(e); setStatus('לא הצלחנו לקבל את הקובץ. טענו אותו ידנית.', false);
  }
})();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.warn(e));
