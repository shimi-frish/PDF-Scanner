/* סורק: מצלמה → עמודים → PDF */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const I = window.Imaging;
  const SRC_MAX = 3000;     // רזולוציית המקור שנשמרת
  const OUT_MAX = 2400;     // ~200dpi בדף A4

  let pages = [];           // {id, blob, w, h, quad, filter, rot, thumb}
  let stream = null, camStarting = false, screen = 'scrCamera';
  let autoOn = false, liveTimer = null, stable = 0, lastQuad = null, armed = true;
  let capturing = false, queue = Promise.resolve();
  let result = null, cancelled = false, nextId = 1;

  const prefs = Object.assign({ ocr: true, langs: ['heb', 'eng'], filter: 'auto' }, readPrefs());
  function readPrefs() { try { return JSON.parse(localStorage.getItem('scanPrefs')) || {}; } catch { return {}; } }
  function savePrefs() { try { localStorage.setItem('scanPrefs', JSON.stringify(prefs)); } catch { /* מצב פרטי */ } }

  let toastTimer = null;
  function toast(msg, ms = 2200) {
    const t = $('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }
  const tick = () => new Promise(r => setTimeout(r, 30));

  function show(id) {
    screen = id;
    document.querySelectorAll('.screen').forEach(s => { s.hidden = s.id !== id; });
    if (id === 'scrCamera') startCamera(); else stopCamera();
  }

  /* ---------- מצלמה ---------- */
  async function startCamera() {
    if (stream || camStarting) return;
    camStarting = true;
    $('camNote').hidden = true;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported');
      const s = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } }
      });
      if (screen !== 'scrCamera' || document.hidden) { s.getTracks().forEach(t => t.stop()); return; }
      stream = s;
      const v = $('video');
      v.srcObject = s;
      await v.play().catch(() => {});
      $('shutter').disabled = false;
      const track = s.getVideoTracks()[0];
      const caps = track.getCapabilities ? track.getCapabilities() : {};
      $('torchBtn').hidden = !caps.torch;
      $('torchBtn').setAttribute('aria-pressed', 'false');
      track.addEventListener('ended', () => { stopCamera(); camError({ name: 'ended' }); });
      liveLoop();
    } catch (e) {
      camError(e);
    } finally { camStarting = false; }
  }
  function camError(e) {
    $('shutter').disabled = true;
    $('camMsg').textContent = e.name === 'NotAllowedError'
      ? 'אין הרשאה למצלמה. אשרו גישה בהגדרות הדפדפן, או צלמו דרך מצלמת הטלפון.'
      : 'המצלמה לא זמינה כאן. אפשר לצלם דרך מצלמת הטלפון.';
    $('camNote').hidden = false;
  }
  function stopCamera() {
    clearTimeout(liveTimer);
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null;
    $('video').srcObject = null;
    $('shutter').disabled = true;
    drawOverlay(null);
    stable = 0; lastQuad = null;
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCamera();
    else if (screen === 'scrCamera') startCamera();
  });

  // מסגרת חיה סביב הדף + צילום אוטומטי כשהמסגרת יציבה
  function liveLoop() {
    clearTimeout(liveTimer);
    if (!stream) return;
    const v = $('video');
    if (v.videoWidth && !capturing) {
      const q = I.detectQuad(v, v.videoWidth, v.videoHeight);
      drawOverlay(q);
      const moved = q && lastQuad
        ? Math.max(...q.map((p, i) => Math.hypot(p.x - lastQuad[i].x, p.y - lastQuad[i].y))) : 1;
      stable = q && moved < 0.025 ? stable + 1 : 0;
      // אחרי צילום ממתינים שהדף יוחלף לפני הצילום האוטומטי הבא
      if (!q || moved > 0.12) armed = true;
      lastQuad = q;
      if (autoOn && armed && stable >= 4) { armed = false; stable = 0; capture(); }
    }
    liveTimer = setTimeout(liveLoop, 280);
  }
  function drawOverlay(q) {
    const c = $('overlay'), v = $('video');
    const W = c.clientWidth, H = c.clientHeight;
    if (!W) return;
    c.width = W; c.height = H;
    if (!q || !v.videoWidth) return;
    const s = Math.min(W / v.videoWidth, H / v.videoHeight);
    const w = v.videoWidth * s, h = v.videoHeight * s, ox = (W - w) / 2, oy = (H - h) / 2;
    const x = c.getContext('2d');
    x.beginPath();
    q.forEach((p, i) => x[i ? 'lineTo' : 'moveTo'](ox + p.x * w, oy + p.y * h));
    x.closePath();
    x.fillStyle = 'rgba(242,183,5,.18)'; x.fill();
    x.strokeStyle = '#F2B705'; x.lineWidth = 3; x.stroke();
  }

  /* ---------- קליטת עמוד ---------- */
  async function loadBitmap(blob) {
    // <img> מכבד את כיוון ה-EXIF בכל הדפדפנים
    const u = URL.createObjectURL(blob);
    try {
      const im = new Image();
      im.src = u;
      await im.decode();
      return im;
    } finally { URL.revokeObjectURL(u); }
  }
  const toBlob = (c, q = 0.92) => new Promise((res, rej) =>
    c.toBlob(b => b ? res(b) : rej(new Error('שמירת התמונה נכשלה')), 'image/jpeg', q));

  async function addImage(source) {
    const im = source instanceof Blob ? await loadBitmap(source) : source;
    const c = I.scaledCanvas(im, im.naturalWidth || im.width, im.naturalHeight || im.height, SRC_MAX);
    const quad = I.detectQuad(c, c.width, c.height);
    const page = {
      id: nextId++, blob: await toBlob(c), w: c.width, h: c.height,
      quad: quad || I.fullQuad(), filter: prefs.filter, rot: 0, thumb: ''
    };
    page.thumb = await makeThumb(page, c);
    pages.push(page);
    refreshCount();
    saveDraft();
    return !!quad;
  }
  async function makeThumb(p, srcCanvas) {
    let c = srcCanvas;
    if (!c) { const im = await loadBitmap(p.blob); c = I.scaledCanvas(im, p.w, p.h, SRC_MAX); }
    const small = I.scaledCanvas(c, c.width, c.height, 800);
    return I.rotate(I.enhance(I.warp(small, p.quad, 420), p.filter), p.rot).toDataURL('image/jpeg', 0.75);
  }
  async function capture() {
    if (!stream || capturing) return;
    capturing = true; armed = false;
    $('shutter').disabled = true;
    try {
      const v = $('video');
      // פריים מלא מזרם הווידאו: מה שרואים הוא מה שנקלט
      const c = I.makeCanvas(v.videoWidth, v.videoHeight);
      c.getContext('2d').drawImage(v, 0, 0);
      let shot = c;
      const track = stream.getVideoTracks()[0];
      if (window.ImageCapture) {
        try {   // באנדרואיד: תמונה ברזולוציה מלאה, אם היא באותו כיוון ויחס
          const blob = await Promise.race([
            new ImageCapture(track).takePhoto(),
            new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2500))
          ]);
          const im = await loadBitmap(blob);
          const a = im.naturalWidth / im.naturalHeight, b = c.width / c.height;
          if (Math.abs(a - b) / b < 0.03 && im.naturalWidth > c.width) shot = im;
        } catch { /* נשארים עם פריים הווידאו */ }
      }
      $('flash').classList.remove('on'); void $('flash').offsetWidth; $('flash').classList.add('on');
      navigator.vibrate?.(40);
      await tick();
      const found = await addImage(shot);
      toast(found ? `עמוד ${pages.length} נקלט` : `עמוד ${pages.length} נקלט — לא זוהו שוליים, אפשר לחתוך ב"סיום"`);
    } catch (e) {
      console.error(e); toast('הצילום נכשל, נסו שוב');
    } finally {
      capturing = false;
      $('shutter').disabled = !stream;
    }
  }
  function addFiles(list) {
    const files = [...list].filter(f => f.type.startsWith('image/') || !f.type);
    if (!files.length) return;
    queue = queue.then(async () => {
      let failed = 0;
      for (let i = 0; i < files.length; i++) {
        toast(`קולט תמונה ${i + 1} מתוך ${files.length}…`, 60000);
        await tick();
        try { await addImage(files[i]); } catch (e) { console.error(e); failed++; }
      }
      toast(failed ? `${failed} תמונות לא נקלטו (פורמט לא נתמך)` : 'התמונות נקלטו', 3000);
      if (pages.length) openReview();
    });
  }
  function refreshCount() {
    $('pageCount').textContent = pages.length;
    $('doneBtn').disabled = !pages.length;
    $('lastThumb').style.backgroundImage = pages.length ? `url(${pages[pages.length - 1].thumb})` : '';
  }
  function saveDraft() {
    Store.set('draft', pages).catch(e => console.warn('הטיוטה לא נשמרה', e));
  }

  $('shutter').addEventListener('click', capture);
  $('galleryBtn').addEventListener('click', () => $('galleryInput').click());
  $('camNative').addEventListener('click', () => $('nativeInput').click());
  $('camRetry').addEventListener('click', startCamera);
  for (const id of ['galleryInput', 'nativeInput'])
    $(id).addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
  $('autoBtn').addEventListener('click', () => {
    autoOn = !autoOn; armed = true; stable = 0;
    $('autoBtn').setAttribute('aria-pressed', autoOn);
    $('autoBtn').textContent = `צילום אוטומטי: ${autoOn ? 'פעיל' : 'כבוי'}`;
  });
  $('torchBtn').addEventListener('click', async () => {
    const on = $('torchBtn').getAttribute('aria-pressed') !== 'true';
    try {
      await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] });
      $('torchBtn').setAttribute('aria-pressed', on);
    } catch { toast('הפנס לא זמין'); }
  });
  $('doneBtn').addEventListener('click', openReview);

  /* ---------- סקירה ---------- */
  function defaultName() {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    return `סריקה ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`;
  }
  function openReview() {
    if (!pages.length) { show('scrCamera'); return; }
    if (!$('docName').value) $('docName').value = defaultName();
    const grid = $('grid');
    grid.replaceChildren(...pages.map((p, i) => {
      const b = document.createElement('button');
      b.className = 'card';
      b.setAttribute('aria-label', `תיקון עמוד ${i + 1}`);
      const n = document.createElement('span'); n.textContent = i + 1;
      const im = document.createElement('img'); im.src = p.thumb; im.alt = '';
      b.append(n, im);
      b.addEventListener('click', () => openCrop(i));
      return b;
    }));
    $('buildBtn').textContent = `יצירת PDF (${pages.length} ${pages.length === 1 ? 'עמוד' : 'עמודים'})`;
    show('scrReview');
  }
  $('moreBtn').addEventListener('click', () => show('scrCamera'));
  $('discardBtn').addEventListener('click', () => {
    if (confirm('למחוק את כל העמודים שצולמו?')) reset();
  });
  function reset() {
    pages = []; result = null;
    $('docName').value = '';
    Store.del('draft').catch(() => {});
    refreshCount();
    show('scrCamera');
  }
  $('ocrToggle').checked = prefs.ocr;
  $('langField').hidden = !prefs.ocr;
  $('ocrToggle').addEventListener('change', e => {
    prefs.ocr = e.target.checked; $('langField').hidden = !prefs.ocr; savePrefs();
  });
  $('langs').replaceChildren(...OCR.LANGS.map(([code, label]) => {
    const b = document.createElement('button');
    b.className = 'chip'; b.textContent = label;
    b.setAttribute('aria-pressed', prefs.langs.includes(code));
    b.addEventListener('click', () => {
      const on = !prefs.langs.includes(code);
      if (!on && prefs.langs.length === 1) { toast('צריך לבחור לפחות שפה אחת'); return; }
      prefs.langs = on ? [...prefs.langs, code] : prefs.langs.filter(c => c !== code);
      b.setAttribute('aria-pressed', on); savePrefs();
    });
    return b;
  }));

  /* ---------- תיקון עמוד ---------- */
  let edit = null;   // {index, img, quad, filter, rot, scale, ox, oy}
  async function openCrop(i) {
    const p = pages[i];
    const im = await loadBitmap(p.blob);
    edit = { index: i, img: im, quad: p.quad.map(q => ({ ...q })), filter: p.filter, rot: p.rot, drag: -1 };
    $('cropTitle').textContent = `עמוד ${i + 1} מתוך ${pages.length}`;
    $('movePrev').disabled = i === 0;
    $('moveNext').disabled = i === pages.length - 1;
    show('scrCrop');
    prepareCrop();
  }
  // תמונת תצוגה מסובבת ומסוננת, כדי שהגרירה תהיה חלקה
  function prepareCrop() {
    const small = I.scaledCanvas(edit.img, edit.img.naturalWidth, edit.img.naturalHeight, 1200);
    edit.view = I.rotate(I.enhance(small, edit.filter), edit.rot);
    document.querySelectorAll('#filterSeg button').forEach(b => b.classList.toggle('on', b.dataset.f === edit.filter));
    drawCrop();
  }
  // המרה בין קואורדינטות המקור לתצוגה המסובבת
  function rotPt(p, deg) {
    return deg === 90 ? { x: 1 - p.y, y: p.x } : deg === 180 ? { x: 1 - p.x, y: 1 - p.y }
      : deg === 270 ? { x: p.y, y: 1 - p.x } : { x: p.x, y: p.y };
  }
  function drawCrop() {
    if (!edit || screen !== 'scrCrop') return;
    const stage = $('cropStage'), c = $('cropCanvas'), v = edit.view;
    const PAD = 22, dpr = window.devicePixelRatio || 1;
    const W = stage.clientWidth, H = stage.clientHeight;
    c.width = W * dpr; c.height = H * dpr;
    c.style.width = W + 'px'; c.style.height = H + 'px';
    const s = Math.max(0.01, Math.min((W - 2 * PAD) / v.width, (H - 2 * PAD) / v.height));
    edit.w = v.width * s; edit.h = v.height * s; edit.ox = (W - edit.w) / 2; edit.oy = (H - edit.h) / 2;
    const x = c.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.drawImage(v, edit.ox, edit.oy, edit.w, edit.h);
    const pts = edit.quad.map(p => { const r = rotPt(p, edit.rot); return [edit.ox + r.x * edit.w, edit.oy + r.y * edit.h]; });
    edit.pts = pts;
    x.beginPath();
    x.rect(edit.ox, edit.oy, edit.w, edit.h);
    pts.forEach((p, i) => x[i ? 'lineTo' : 'moveTo'](p[0], p[1]));
    x.closePath();
    x.fillStyle = 'rgba(0,0,0,.5)'; x.fill('evenodd');
    x.beginPath();
    pts.forEach((p, i) => x[i ? 'lineTo' : 'moveTo'](p[0], p[1]));
    x.closePath();
    x.strokeStyle = '#F2B705'; x.lineWidth = 2; x.stroke();
    for (const p of pts) {
      x.beginPath(); x.arc(p[0], p[1], 11, 0, Math.PI * 2);
      x.fillStyle = 'rgba(242,183,5,.35)'; x.fill(); x.stroke();
    }
    if (edit.drag >= 0) drawLoupe(x, pts[edit.drag], W);
  }
  // זכוכית מגדלת בזמן גרירה — האצבע מסתירה את הפינה
  function drawLoupe(x, p, W) {
    const R = 55, cx = p[0] < W / 2 ? W - R - 10 : R + 10, cy = R + 10, v = edit.view;
    const k = v.width / edit.w, half = R / 2.2;
    x.save();
    x.beginPath(); x.arc(cx, cy, R, 0, Math.PI * 2); x.clip();
    x.fillStyle = '#000'; x.fillRect(cx - R, cy - R, 2 * R, 2 * R);
    x.drawImage(v, (p[0] - edit.ox - half) * k, (p[1] - edit.oy - half) * k, 2 * half * k, 2 * half * k, cx - R, cy - R, 2 * R, 2 * R);
    x.beginPath(); x.moveTo(cx - 12, cy); x.lineTo(cx + 12, cy); x.moveTo(cx, cy - 12); x.lineTo(cx, cy + 12); x.stroke();
    x.restore();
    x.beginPath(); x.arc(cx, cy, R, 0, Math.PI * 2); x.stroke();
  }
  const cc = $('cropCanvas');
  const evPt = e => { const r = cc.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  cc.addEventListener('pointerdown', e => {
    const [x, y] = evPt(e);
    let best = -1, bd = 50;
    edit.pts.forEach((p, i) => { const d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; best = i; } });
    if (best < 0) return;
    edit.drag = best; edit.grab = [edit.pts[best][0] - x, edit.pts[best][1] - y];
    cc.setPointerCapture(e.pointerId);
    drawCrop();
  });
  cc.addEventListener('pointermove', e => {
    if (!edit || edit.drag < 0) return;
    const [x, y] = evPt(e);
    const u = Math.min(1, Math.max(0, (x + edit.grab[0] - edit.ox) / edit.w));
    const v = Math.min(1, Math.max(0, (y + edit.grab[1] - edit.oy) / edit.h));
    edit.quad[edit.drag] = rotPt({ x: u, y: v }, (360 - edit.rot) % 360);
    drawCrop();
  });
  for (const ev of ['pointerup', 'pointercancel'])
    cc.addEventListener(ev, () => { if (edit) { edit.drag = -1; drawCrop(); } });
  window.addEventListener('resize', () => drawCrop());

  $('filterSeg').addEventListener('click', e => {
    const f = e.target.dataset.f;
    if (f) { edit.filter = f; prefs.filter = f; savePrefs(); prepareCrop(); }
  });
  $('cropRotate').addEventListener('click', () => { edit.rot = (edit.rot + 90) % 360; prepareCrop(); });
  $('cropFull').addEventListener('click', () => { edit.quad = I.fullQuad(); drawCrop(); });
  $('cropDetect').addEventListener('click', () => {
    const q = I.detectQuad(edit.img, edit.img.naturalWidth, edit.img.naturalHeight);
    if (q) { edit.quad = q; drawCrop(); } else toast('לא זוהו שוליים — גררו את הפינות ידנית');
  });
  async function commitCrop() {
    const p = pages[edit.index];
    const quad = I.orderQuad(edit.quad.map(q => [q.x, q.y])).map(([x, y]) => ({ x, y }));
    const next = { ...p, quad, filter: edit.filter, rot: edit.rot };
    next.thumb = await makeThumb(next);
    pages[edit.index] = next;
    refreshCount(); saveDraft();
  }
  $('cropSave').addEventListener('click', async () => {
    try { await commitCrop(); edit = null; openReview(); }
    catch (e) { console.error(e); toast('הפינות שנבחרו לא יוצרות דף תקין'); }
  });
  $('cropCancel').addEventListener('click', () => { edit = null; openReview(); });
  $('cropDelete').addEventListener('click', () => {
    if (!confirm('למחוק את העמוד?')) return;
    pages.splice(edit.index, 1); edit = null;
    refreshCount(); saveDraft(); openReview();
  });
  async function move(step) {
    const i = edit.index, j = i + step;
    try { await commitCrop(); } catch { toast('תקנו את הפינות לפני ההזזה'); return; }
    [pages[i], pages[j]] = [pages[j], pages[i]];
    saveDraft(); refreshCount();
    openCrop(j);
  }
  $('movePrev').addEventListener('click', () => move(-1));
  $('moveNext').addEventListener('click', () => move(1));

  /* ---------- בניית ה-PDF ---------- */
  function cleanName() {
    const n = $('docName').value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\.pdf$/i, '').trim();
    return n || defaultName();
  }
  let abortBuild = null;
  async function build() {
    cancelled = false;
    const stop = new Promise((_, rej) => { abortBuild = () => rej(new Error('cancelled')); });
    stop.catch(() => {});
    const guard = p => Promise.race([p, stop]);
    show('scrBusy');
    const prog = $('busyProg'), msg = $('busyMsg');
    const total = pages.length;
    let engine = null, engineError = null, pageNow = 0, firstPreview = '';
    const setProg = f => { prog.value = Math.round((pageNow + f) / total * 100); };
    try {
      prog.value = 0;
      const out = await PDFLib.PDFDocument.create();
      out.setTitle(cleanName());
      if (prefs.ocr) {
        msg.textContent = 'טוען את מנוע זיהוי הטקסט… (בפעם הראשונה זה לוקח קצת יותר)';
        const creating = OCR.create(prefs.langs.join('+'), f => setProg(0.2 + 0.75 * f));
        try { engine = await guard(creating); }
        catch (e) {
          if (cancelled) { creating.then(x => x.close(), () => {}); throw e; }
          console.error(e); engineError = e;
        }
      }
      const report = [], texts = [];
      for (pageNow = 0; pageNow < total; pageNow++) {
        if (cancelled) throw new Error('cancelled');
        const p = pages[pageNow];
        msg.textContent = `מעבד עמוד ${pageNow + 1} מתוך ${total}…`;
        setProg(0.05);
        await tick();
        const im = await loadBitmap(p.blob);
        const src = I.scaledCanvas(im, p.w, p.h, SRC_MAX);
        const flat = I.rotate(I.warp(src, p.quad, OUT_MAX), p.rot);
        const final = I.enhance(flat, p.filter);
        if (!pageNow) firstPreview = I.scaledCanvas(final, final.width, final.height, 700).toDataURL('image/jpeg', 0.8);
        const jpg = await (await toBlob(final, p.filter === 'bw' ? 0.72 : 0.82)).arrayBuffer();
        const img = await out.embedJpg(jpg);
        const k = 841.89 / Math.max(final.width, final.height);
        const pg = out.addPage([final.width * k, final.height * k]);
        pg.drawImage(img, { x: 0, y: 0, width: pg.getWidth(), height: pg.getHeight() });
        if (engine) {
          msg.textContent = `מזהה טקסט בעמוד ${pageNow + 1} מתוך ${total}…`;
          try {
            // ל-OCR משתמשים תמיד בגרסה אפורה ומנורמלת, באותן מידות
            const r = await guard(engine.read(p.filter === 'gray' ? final : I.enhance(flat, 'gray')));
            if (r.text) { await OCR.placeLayer(out, pg, r.pdf, 0); texts.push(`— עמוד ${pageNow + 1} —\n${r.text}`); }
            report.push({ n: pageNow + 1, confidence: r.confidence, chars: OCR.textQuality(r.text).chars });
          } catch (e) {
            if (cancelled) throw e;
            console.error(e); report.push({ n: pageNow + 1, failed: true });
          }
        }
        setProg(1);
      }
      msg.textContent = 'שומר…';
      const bytes = await out.save({ useObjectStreams: true });
      result = {
        file: new File([bytes], cleanName() + '.pdf', { type: 'application/pdf' }),
        text: texts.join('\n\n'), report, engineError, preview: firstPreview, pages: total
      };
      showDone();
    } catch (e) {
      if (!cancelled) { console.error(e); toast('יצירת הקובץ נכשלה: ' + e.message, 5000); }
      openReview();
    } finally {
      if (engine) engine.close();
      abortBuild = null;
    }
  }
  $('buildBtn').addEventListener('click', build);
  $('busyCancel').addEventListener('click', () => { cancelled = true; abortBuild?.(); });

  /* ---------- מוכן ---------- */
  // אחרי שהמסמך יצא מהאפליקציה אין צורך לשחזר את הטיוטה בפתיחה הבאה
  const delivered = () => Store.del('draft').catch(() => {});
  const fmtSize = b => b < 1048576 ? Math.round(b / 1024) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
  function showDone() {
    const r = result;
    $('donePreview').src = r.preview;
    $('doneName').textContent = r.file.name;
    $('doneInfo').textContent = `${r.pages} ${r.pages === 1 ? 'עמוד' : 'עמודים'} · ${fmtSize(r.file.size)}`;
    const lines = [];
    const line = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; lines.push(d); };
    if (r.engineError) line('warn', 'הקובץ נוצר ללא טקסט לחיפוש: מנוע ה-OCR לא נטען. בהרצה הראשונה נדרש חיבור לרשת.');
    else if (r.report.length) {
      const bad = r.report.filter(x => x.failed || x.chars < 20 || x.confidence < 60);
      if (!bad.length) line('ok', '✓ הטקסט זוהה בכל העמודים. הקובץ ניתן לחיפוש והעתקה.');
      for (const x of bad) line('warn', x.failed ? `⚠ עמוד ${x.n}: זיהוי הטקסט נכשל`
        : x.chars < 20 ? `⚠ עמוד ${x.n}: כמעט לא נמצא טקסט`
        : `⚠ עמוד ${x.n}: זיהוי חלש (${x.confidence}%) — כדאי לצלם שוב`);
    }
    $('doneReport').replaceChildren(...lines);
    $('copyBtn').hidden = !r.text;
    $('shareBtn').hidden = !(navigator.canShare && navigator.canShare({ files: [r.file] }));
    show('scrDone');
  }
  $('shareBtn').addEventListener('click', async () => {
    try { await navigator.share({ files: [result.file], title: result.file.name }); delivered(); }
    catch (e) { if (e.name !== 'AbortError') toast('השיתוף נכשל — השתמשו ב"שמירה בטלפון"', 4000); }
  });
  $('downloadBtn').addEventListener('click', () => {
    const u = URL.createObjectURL(result.file);
    const a = document.createElement('a');
    a.href = u; a.download = result.file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(u), 30000);
    delivered();
    toast('הקובץ נשמר בהורדות');
  });
  $('copyBtn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(result.text); toast('הטקסט הועתק'); }
    catch { toast('ההעתקה נחסמה בדפדפן'); }
  });
  $('editBtn').addEventListener('click', async () => {
    try { await Store.set('handoff', [result.file]); await delivered(); location.href = 'editor.html?from=app'; }
    catch (e) { console.error(e); toast('לא ניתן להעביר לעורך. שמרו את הקובץ ופתחו אותו שם.', 5000); }
  });
  $('backBtn').addEventListener('click', openReview);
  $('newBtn').addEventListener('click', reset);

  window.addEventListener('beforeunload', e => {
    if (screen === 'scrBusy') { e.preventDefault(); e.returnValue = ''; }
  });

  /* ---------- הפעלה: ישר למצלמה ---------- */
  show('scrCamera');
  // שחזור טיוטה אם האפליקציה נסגרה באמצע
  queue = queue.then(async () => {
    const d = await Store.get('draft');
    if (!d?.length) return;
    pages = d.concat(pages);
    pages.forEach((p, i) => { p.id = i + 1; });
    nextId = pages.length + 1;
    refreshCount();
    toast(`שוחזרו ${d.length} עמודים מהסריקה הקודמת`, 3500);
  }).catch(e => console.warn(e));

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.warn(e));
})();
