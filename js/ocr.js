/* OCR מקומי (Tesseract.js) + שכבת טקסט בלתי-נראית + בדיקת איכות */
(function (root) {
  'use strict';
  const url = p => new URL(p, document.baseURI).href;
  const LANGS = [
    ['heb', 'עברית'], ['eng', 'אנגלית'], ['fra', 'צרפתית'],
    ['ara', 'ערבית'], ['deu', 'גרמנית'], ['tur', 'טורקית']
  ];
  let scriptPromise = null;
  function loadScript() {
    if (root.Tesseract) return Promise.resolve();
    if (!scriptPromise) scriptPromise = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = url('vendor/tesseract/tesseract.min.js');
      s.onload = res;
      s.onerror = () => { scriptPromise = null; rej(new Error('טעינת מנוע ה-OCR נכשלה')); };
      document.head.appendChild(s);
    });
    return scriptPromise;
  }

  /* ---------- תיקון כתיבה מימין לשמאל בשכבת הטקסט ---------- */
  // Tesseract כותב מילים בעברית/ערבית במטריצה הפוכה ובסדר לוגי, וחלק מהצופים מחלצים אותן הפוכות.
  // כאן השכבה נכתבת מחדש בסדר חזותי (משמאל לימין) — המוסכמה שצופי PDF יודעים לפענח.
  const LTR_RUN = /[0-9A-Za-zÀ-ɏ](?:[0-9A-Za-zÀ-ɏ.,:\/-]*[0-9A-Za-zÀ-ɏ])?/g;
  function visualOrder(word) {
    const rev = Array.from(word).reverse().join('');
    return rev.replace(LTR_RUN, run => Array.from(run).reverse().join(''));
  }
  const toHex = s => Array.from({ length: s.length }, (_, i) =>
    s.charCodeAt(i).toString(16).padStart(4, '0')).join('').toUpperCase();
  const fromHex = h => String.fromCharCode(...(h.match(/.{4}/g) || []).map(x => parseInt(x, 16)));
  const num = v => +v.toFixed(3);

  /** מקבל את זרם התוכן של Tesseract ומחזיר זרם מתוקן, או null אם אין בו טקסט מימין לשמאל */
  function rewriteRtl(content) {
    const begin = content.indexOf('BT'), end = content.lastIndexOf('ET');
    if (begin < 0 || end < 0) return null;
    const tokens = content.slice(begin + 2, end).match(/<[0-9A-Fa-f]*>|\[|\]|[^\s\[\]<>]+/g) || [];
    const words = [];
    let stack = [], m = [1, 0, 0, 1, 0, 0], font = '', size = 0, tz = 100, rtl = false;
    for (const t of tokens) {
      if (t === 'Tm') m = stack.slice(-6).map(Number);
      else if (t === 'Td') {
        const [x, y] = stack.slice(-2).map(Number);
        m = [m[0], m[1], m[2], m[3], x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
      } else if (t === 'Tf') { [font, size] = [stack[stack.length - 2], Number(stack[stack.length - 1])]; }
      else if (t === 'Tz') tz = Number(stack[stack.length - 1]);
      else if (t === 'TJ') {
        const raw = stack.filter(x => x[0] === '<').map(x => fromHex(x.slice(1, -1))).join('');
        const text = raw.replace(/[‎‏]/g, '').trim();
        if (text) {
          const mirrored = m[0] * m[3] - m[1] * m[2] < 0;
          const width = text.length * 0.5 * size * tz / 100;
          const [a, b, c, d, e, f] = m;
          const w = mirrored
            ? { text: visualOrder(text), m: [-a, -b, c, d, e + a * width, f + b * width] }
            : { text, m: m.slice() };
          rtl = rtl || mirrored;
          words.push(Object.assign(w, { font, size, tz }));
        }
      }
      if (/^(Tm|Td|Tf|Tz|TJ|Tr)$/.test(t)) stack = [];
      else if (t !== '[' && t !== ']') stack.push(t);
    }
    if (!rtl) return null;
    // קיבוץ לשורות ומיון כל שורה משמאל לימין
    const lines = [];
    for (const w of words) {
      const line = lines[lines.length - 1], ref = line && line[0];
      const off = ref ? Math.abs((w.m[4] - ref.m[4]) * -ref.m[1] + (w.m[5] - ref.m[5]) * ref.m[0]) /
        (Math.hypot(ref.m[0], ref.m[1]) || 1) : Infinity;
      if (ref && off < ref.size * 0.5) line.push(w); else lines.push([w]);
    }
    const out = ['BT', '3 Tr'];
    for (const line of lines) {
      line.sort((p, q) => p.m[4] - q.m[4]);
      for (const w of line) out.push(`${w.m.map(num).join(' ')} Tm ${w.font} ${w.size} Tf ${num(w.tz)} Tz [ <${toHex(w.text + ' ')}> ] TJ`);
    }
    out.push('ET');
    return content.slice(0, begin) + out.join('\n') + content.slice(end + 2);
  }
  async function fixRtlLayer(bytes) {
    const { PDFDocument, PDFName, PDFArray, decodePDFRawStream } = root.PDFLib;
    const doc = await PDFDocument.load(bytes);
    const node = doc.getPage(0).node;
    const contents = node.Contents();
    if (!contents) return bytes;
    const streams = contents instanceof PDFArray
      ? contents.asArray().map(r => doc.context.lookup(r)) : [contents];
    const text = streams.map(s => Array.from(decodePDFRawStream(s).decode(), c => String.fromCharCode(c)).join('')).join('\n');
    const fixed = rewriteRtl(text);
    if (!fixed) return bytes;
    node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(fixed)));
    return doc.save();
  }

  /** יוצר מנוע OCR. יש לסגור אותו ב-close() בסיום. */
  async function create(langs, onProgress) {
    await loadScript();
    let fail;
    const failed = new Promise((_, rej) => { fail = rej; });
    const created = root.Tesseract.createWorker(langs, 1, {
      workerPath: url('vendor/tesseract/worker.min.js'),
      corePath: url('vendor/tesseract/core'),
      langPath: url('vendor/tessdata'),
      workerBlobURL: false,
      logger: m => { if (m.status === 'recognizing text' && onProgress) onProgress(m.progress || 0); },
      errorHandler: e => fail(new Error(String(e)))
    });
    const worker = await Promise.race([created, failed]);
    // ברירת המחדל של Tesseract.js מניחה גוש טקסט יחיד; AUTO מזהה פסקאות וטורים
    await worker.setParameters({ tessedit_pageseg_mode: '3' });
    return {
      /** מחזיר טקסט, ביטחון (0..100) ו-PDF של שכבת טקסט בלבד במידות התמונה */
      async read(canvas) {
        const { data } = await worker.recognize(canvas,
          { pdfTextOnly: true, pdfTitle: 'scan' }, { text: true, pdf: true });
        return {
          text: (data.text || '').replace(/[\u200e\u200f]/g, '').trim(),
          confidence: Math.round(data.confidence || 0),
          pdf: data.pdf ? await fixRtlLayer(new Uint8Array(data.pdf)) : null
        };
      },
      async close() { try { await worker.terminate(); } catch { /* כבר נסגר */ } }
    };
  }

  /**
   * מניח את שכבת הטקסט על עמוד PDF (pdf-lib).
   * R = הזווית (0/90/180/270) שבה העמוד הוצג כשהטקסט זוהה.
   */
  async function placeLayer(out, pg, layerBytes, R) {
    if (!layerBytes) return;
    R = ((R % 360) + 360) % 360;
    const [layer] = await out.embedPdf(layerBytes, [0]);
    const box = pg.getCropBox();
    const W = box.width, H = box.height;
    const swapped = R === 90 || R === 270;
    const width = swapped ? H : W, height = swapped ? W : H;
    // הפינה השמאלית-תחתונה של התצוגה, במרחב העמוד
    const corner = R === 90 ? [W, 0] : R === 180 ? [W, H] : R === 270 ? [0, H] : [0, 0];
    pg.drawPage(layer, {
      x: box.x + corner[0], y: box.y + corner[1], width, height,
      rotate: root.PDFLib.degrees(R)
    });
  }

  /* ---------- בדיקת איכות (מתוך "בודק ה-OCR") ---------- */
  const GARBAGE_RE = /[�\x00-\x08\x0B\x0C\x0E-\x1F|\\#@~`^<>{}]/g;
  function textQuality(text) {
    const chars = text.replace(/\s/g, '').length;
    const garbage = (text.match(GARBAGE_RE) || []).length;
    const garbageRatio = chars ? garbage / chars : 0;
    const status = chars < 50 ? 'missing' : garbageRatio > 0.25 ? 'broken' : 'ok';
    return { chars, garbageRatio, status };
  }

  root.OCR = { LANGS, create, placeLayer, textQuality, rewriteRtl };
})(window);
