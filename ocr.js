/* On-device MRZ reader: Tesseract (Apache-2.0) + MRZ model by Doubango (BSD-3). */
window.MRZ = (function () {
  var ready = null, M = null, api = null, chain = Promise.resolve();
  var WL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<';

  function init(loadModel) {
    if (ready) return ready;
    ready = (async function () {
      if (typeof TesseractCore !== 'function') throw new Error('core-missing');
      M = await TesseractCore({});
      var data = await loadModel();
      M.FS.writeFile('./mrz.traineddata', data);
      M.FS.writeFile('/cfg', 'load_system_dawg 0\nload_freq_dawg 0\n');
      api = new M.TessBaseAPI();
      if (api.Init(null, 'mrz', 1, '/cfg') === -1) throw new Error('init-failed');
      api.SetVariable('tessedit_char_whitelist', WL);
    })();
    ready.catch(function () { ready = null; });
    return ready;
  }

  function canvas(w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
    return c;
  }
  function ctx(c) { return c.getContext('2d', { willReadFrequently: true }); }

  // Rotated crop: region centred at (cx,cy) of size w*h in src pixels, rotated by ang (rad), scaled by k.
  function warp(src, cx, cy, w, h, ang, k) {
    var c = canvas(w * k, h * k), x = ctx(c);
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.setTransform(k, 0, 0, k, c.width / 2, c.height / 2);
    x.rotate(-ang);
    x.drawImage(src, -cx, -cy);
    x.setTransform(1, 0, 0, 1, 0, 0);
    return c;
  }

  // Grayscale, flatten uneven light (divide by blurred background), stretch contrast.
  function clean(c) {
    var w = c.width, h = c.height, x = ctx(c);
    var bw = Math.max(4, Math.round(w / 24)), bh = Math.max(4, Math.round(h / 24));
    var b = canvas(bw, bh), bx = ctx(b);
    bx.imageSmoothingEnabled = true; bx.imageSmoothingQuality = 'high';
    bx.drawImage(c, 0, 0, bw, bh);
    var big = canvas(w, h), gx = ctx(big);
    gx.imageSmoothingEnabled = true; gx.imageSmoothingQuality = 'high';
    gx.filter = 'blur(' + Math.max(2, Math.round(w / 60)) + 'px)';
    gx.drawImage(b, 0, 0, w, h);
    var d = x.getImageData(0, 0, w, h), p = d.data, q = gx.getImageData(0, 0, w, h).data;
    var n = w * h, g = new Float32Array(n), hist = new Uint32Array(256), i, j;
    for (i = 0, j = 0; j < n; i += 4, j++) {
      var v = p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114;
      var bg = q[i] * 0.299 + q[i + 1] * 0.587 + q[i + 2] * 0.114;
      var r = v / Math.max(30, bg) * 230; if (r > 255) r = 255;
      g[j] = r; hist[r | 0]++;
    }
    var lo = 0, hi = 255, acc = 0;
    for (; lo < 250; lo++) { acc += hist[lo]; if (acc > n * 0.005) break; }
    acc = 0;
    for (; hi > lo + 5; hi--) { acc += hist[hi]; if (acc > n * 0.30) break; }
    var s = 255 / Math.max(1, hi - lo);
    for (i = 0, j = 0; j < n; i += 4, j++) { var o = (g[j] - lo) * s; o = o < 0 ? 0 : o > 255 ? 255 : o; p[i] = p[i + 1] = p[i + 2] = o; p[i + 3] = 255; }
    x.putImageData(d, 0, 0);
    return c;
  }

  // Score how strongly the dark pixels form horizontal lines (higher = better aligned).
  function lineScore(c) {
    var w = c.width, h = c.height, p = ctx(c).getImageData(0, 0, w, h).data, rows = new Float32Array(h);
    for (var y = 0; y < h; y++) { var s = 0; for (var x = 0, i = y * w * 4; x < w; x++, i += 4) s += 255 - p[i]; rows[y] = s; }
    var t = 0; for (y = 1; y < h; y++) { var d = rows[y] - rows[y - 1]; t += d * d; }
    return t;
  }
  function deskew(src, cx, cy, w, h) {
    var k = Math.min(1, 640 / w), best = 0, bs = -1, a;
    for (a = -10; a <= 10; a += 1) {
      var s = lineScore(clean(warp(src, cx, cy, w, h, a * Math.PI / 180, k)));
      if (s > bs) { bs = s; best = a; }
    }
    var b2 = best;
    for (a = best - 0.5; a <= best + 0.5; a += 0.25) {
      var s2 = lineScore(clean(warp(src, cx, cy, w, h, a * Math.PI / 180, k)));
      if (s2 > bs) { bs = s2; b2 = a; }
    }
    return b2 * Math.PI / 180;
  }

  function bytes(c) {
    return new Promise(function (res, rej) {
      c.toBlob(function (b) {
        if (!b) return rej(new Error('encode'));
        b.arrayBuffer().then(function (a) { res(new Uint8Array(a)); }, rej);
      }, 'image/png');
    });
  }
  // Serialise all engine calls.
  function run(fn) { var r = chain.then(fn, fn); chain = r.catch(function () {}); return r; }
  function recog(c, psm, tsv) {
    return run(async function () {
      await ready;
      var b = await bytes(c);
      M.FS.writeFile('/input', b);
      api.SetVariable('tessedit_pageseg_mode', String(psm));
      if (api.SetImageFile(1, 0) === 1) throw new Error('image');
      api.Recognize(null);
      var out = tsv ? api.GetTSVText() : api.GetUTF8Text();
      api.Clear();
      return out || '';
    });
  }

  // ---- MRZ rules ----
  function cv(c) { return c >= '0' && c <= '9' ? +c : c >= 'A' && c <= 'Z' ? c.charCodeAt(0) - 55 : 0; }
  function cd(s) { var t = 0; for (var i = 0; i < s.length; i++) t += cv(s[i]) * [7, 3, 1][i % 3]; return t % 10; }
  function ok(s, c) { return cd(s) === (c === '<' ? 0 : Number(c)); }
  function toN(s) { return s.replace(/[OQD]/g, '0').replace(/[IL]/g, '1').replace(/Z/g, '2').replace(/S/g, '5').replace(/B/g, '8').replace(/G/g, '6'); }
  function lines(t) {
    return String(t).toUpperCase().replace(/[«‹]/g, '<').split(/\r?\n/)
      .map(function (l) { return l.replace(/[^A-Z0-9<]/g, ''); })
      .filter(function (l) { return l.length >= 20; });
  }
  function scoreL2(s) {
    var num = s.slice(0, 9), sc = 0;
    if (ok(num, toN(s[9])) || ok(num.replace(/O/g, '0'), toN(s[9]))) sc += 3;
    if (ok(toN(s.slice(13, 19)), toN(s[19]))) sc += 3;
    if (ok(toN(s.slice(21, 27)), toN(s[27]))) sc += 3;
    if (/[MF<]/.test(s[20])) sc += 1;
    if (/^[A-Z<]{3}$/.test(s.slice(10, 13).replace(/0/g, 'O'))) sc += 1;
    return sc;
  }
  function pick(text) {
    var L = lines(text), best = null, i, off;
    for (i = 0; i < L.length; i++) {
      for (off = 0; off <= Math.min(3, L[i].length - 28); off++) {
        var s = (L[i].slice(off) + '<'.repeat(44)).slice(0, 44), sc = scoreL2(s);
        if (sc > 0 && (!best || sc > best.sc)) best = { sc: sc, l2: s, i: i };
      }
    }
    if (!best) return null;
    var fix1 = function (s) { var k = s.search(/P[A-Z<][A-Z<]{3}/); return k >= 0 && k < 4 ? s.slice(k) : s; };
    var l1 = '', prev = best.i > 0 ? L[best.i - 1] : '';
    if (prev && /<</.test(prev)) l1 = fix1(prev);
    else for (i = 0; i < L.length; i++) if (i !== best.i && /^.{0,3}P[A-Z<]/.test(L[i]) && /<</.test(L[i])) { l1 = fix1(L[i]); break; }
    if (l1) l1 = (l1 + '<'.repeat(44)).slice(0, 44);
    return { l1: l1, l2: best.l2, sc: best.sc, valid: best.sc >= 9 };
  }
  function better(a, b) { return !a ? b : !b ? a : (b.sc + (b.l1 ? 0.5 : 0)) > (a.sc + (a.l1 ? 0.5 : 0)) ? b : a; }

  // Read an MRZ band already roughly framed (cx,cy,w,h in src pixels).
  async function readBand(src, cx, cy, w, h) {
    var ang = deskew(src, cx, cy, w, h);
    var k = Math.min(3, 1500 / w);
    var c = clean(warp(src, cx, cy, w, h, ang, k));
    var r = pick(await recog(c, 6));
    if (r && r.valid && r.l1) return r;
    var r2 = pick(await recog(c, 4));
    return better(r, r2);
  }

  // Group the '<<' words into separate MRZ blocks (several passports on one page).
  function groups(core, lh) {
    var g = [];
    core.slice().sort(function (a, b) { return a.y - b.y; }).forEach(function (b) {
      var hit = null;
      for (var i = 0; i < g.length; i++) {
        var c = g[i], vg = b.y - c.y1, ov = Math.min(b.x + b.w, c.x1) - Math.max(b.x, c.x0);
        if (vg < lh * 2.5 && b.y + b.h > c.y0 - lh * 2.5 && ov > -lh * 1.6) { hit = c; break; }
      }
      if (hit) { hit.x0 = Math.min(hit.x0, b.x); hit.y0 = Math.min(hit.y0, b.y); hit.x1 = Math.max(hit.x1, b.x + b.w); hit.y1 = Math.max(hit.y1, b.y + b.h); hit.n++; }
      else g.push({ x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h, n: 1 });
    });
    return g.filter(function (c) { return c.x1 - c.x0 >= lh * 8; });
  }

  // Find and read every passport MRZ in a still photo or scanned page (any of the 4 orientations).
  // Returns {list: [valid results, top to bottom], weak: best unconfirmed result or null}.
  async function readPhotoAll(img, opt) {
    opt = opt || {};
    var W = img.naturalWidth || img.width, H = img.naturalHeight || img.height, weak = null, list = [];
    var rots = [0, 90, 270, 180];
    for (var ri = 0; ri < rots.length; ri++) {
      if (opt.signal && opt.signal.aborted) break;
      var rot = rots[ri], side = rot % 180 ? [H, W] : [W, H];
      var ks = Math.min(1, (opt.maxSide || 2400) / Math.max(side[0], side[1]));
      var R;
      if (rot) { R = canvas(side[0] * ks, side[1] * ks); var rx = ctx(R); rx.translate(R.width / 2, R.height / 2); rx.rotate(rot * Math.PI / 180); rx.drawImage(img, -W * ks / 2, -H * ks / 2, W * ks, H * ks); }
      else R = warp(img, W / 2, H / 2, W, H, 0, ks);
      var kd = Math.min(1, 1600 / Math.max(R.width, R.height * 0.75)), det = clean(warp(R, R.width / 2, R.height / 2, R.width, R.height, 0, kd));
      var tsv = await recog(det, 11, true), all = [], core = [];
      tsv.split('\n').forEach(function (row) {
        var f = row.split('\t');
        if (f.length < 12 || f[0] !== '5') return;
        var t = f[11].replace(/[^A-Z0-9<]/g, '');
        if (!t) return;
        var b = { x: +f[6] / kd, y: +f[7] / kd, w: +f[8] / kd, h: +f[9] / kd };
        all.push(b);
        if (t.length >= 4 && /<</.test(t)) core.push(b);
      });
      if (!core.length) continue;
      var hs = core.map(function (b) { return b.h; }).sort(function (a, b) { return a - b; });
      var lh = hs[hs.length >> 1] || 20, G = groups(core, lh);
      for (var gi = 0; gi < G.length; gi++) {
        if (opt.signal && opt.signal.aborted) break;
        var c = G[gi], gw = c.x1 - c.x0;
        var top = c.y0 - lh * 0.6, bot = c.y1 + lh * 2.6;
        var x0 = c.x0, y0 = c.y0, x1 = c.x1, y1 = c.y1, used = [], grew = true;
        var band = all.filter(function (b) { var m = b.y + b.h / 2; return m >= top && m <= bot && b.h <= lh * 1.8 && b.h >= lh * 0.5; });
        while (grew) {
          grew = false;
          band.forEach(function (b, i) {
            if (used[i] || b.x > x1 + lh * 1.6 || b.x + b.w < x0 - lh * 1.6) return;
            used[i] = true; grew = true;
            x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
          });
        }
        if (x1 - x0 > gw * 1.9 + lh * 6) { x0 = Math.max(x0, c.x0 - gw * 0.45); x1 = Math.min(x1, c.x1 + gw * 0.45); }
        var ax0 = Math.max(0, x0 - lh * 2), ax1 = Math.min(R.width, x1 + lh * 2);
        var ay0 = Math.max(0, Math.min(y0, c.y0) - lh * 1.2), ay1 = Math.min(R.height, Math.max(y1, c.y1 + lh * 1.8) + lh * 1.2);
        var r = await readBand(R, (ax0 + ax1) / 2, (ay0 + ay1) / 2, ax1 - ax0, ay1 - ay0);
        if (r && r.valid) {
          if (!list.some(function (q) { return q.l2 === r.l2; })) { r.y = ay0; r.x = ax0; list.push(r); }
          if (opt.max && list.length >= opt.max) break;
        } else weak = better(weak, r);
      }
      if (list.length) break;
    }
    list.sort(function (a, b) { return Math.abs(a.y - b.y) > 40 ? a.y - b.y : a.x - b.x; });
    return { list: list, weak: weak };
  }

  async function readPhoto(img) {
    var r = await readPhotoAll(img, { max: 1 });
    return r.list[0] || r.weak;
  }

  return { init: init, readBand: readBand, readPhoto: readPhoto, readPhotoAll: readPhotoAll, pick: pick };
})();
