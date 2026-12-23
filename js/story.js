/*
  Draws a 1080 x 1920 picture of a listing for Instagram stories, in the browser.
  Key content stays between y=250 and y=1580, clear of Instagram's own buttons.
*/
const StoryImage = (() => {
  const W = 1080, H = 1920, X = 80, INNER = W - X * 2, STICKER_Y = 1530;

  function loadPhoto(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const timer = setTimeout(() => reject(new Error('Photo took too long')), 15000);
      img.onload = () => { clearTimeout(timer); resolve(img); };
      img.onerror = () => { clearTimeout(timer); reject(new Error("Photo didn't load")); };
      // The page already loaded this photo without cross-origin access; a separate address avoids that cached copy.
      img.src = url + (url.includes('?') ? '&' : '?') + 'story=1';
    });
  }

  function box(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  // Breaks text into at most `max` lines, ending with … if it doesn't fit.
  function lines(ctx, text, width, max) {
    const out = [];
    let line = '';
    for (let word of String(text).split(/\s+/).filter(Boolean)) {
      while (ctx.measureText(word).width > width && word.length > 1) word = word.slice(0, -2) + '…';
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width <= width) { line = next; continue; }
      out.push(line); line = word;
    }
    if (line) out.push(line);
    if (out.length <= max) return out;
    const cut = out.slice(0, max);
    let last = cut[max - 1].replace(/…$/, '');
    while (last && ctx.measureText(last + '…').width > width) last = last.slice(0, -1);
    cut[max - 1] = last.trimEnd() + '…';
    return cut;
  }

  function tag(ctx, text, x, y, bg, fg) {
    ctx.font = '700 32px Inter, Arial, sans-serif';
    const w = ctx.measureText(text).width + 48;
    ctx.fillStyle = bg; box(ctx, x, y, w, 64, 32); ctx.fill();
    ctx.fillStyle = fg; ctx.fillText(text, x + 24, y + 43);
    return w;
  }

  function logo(ctx, x, y) {
    ctx.save();
    ctx.translate(x, y); ctx.scale(0.72, 0.72);
    box(ctx, 0, 0, 100, 100, 24); ctx.fillStyle = '#1C1F23'; ctx.fill(); ctx.clip();
    ctx.fillStyle = '#1E4FD6'; ctx.beginPath();
    [[0, 80], [60, 0], [100, 0], [100, 24], [40, 100], [0, 100]].forEach(([a, b], i) => (i ? ctx.lineTo(a, b) : ctx.moveTo(a, b)));
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(80, 20, 6, 0, Math.PI * 2); ctx.fill();
    ctx.font = '700 48px Oswald, sans-serif'; ctx.textAlign = 'center'; ctx.fillText('LR', 42, 70);
    ctx.restore();
    ctx.fillStyle = '#fff'; ctx.font = '700 46px Oswald, sans-serif'; ctx.fillText('LOCKERROOM', x + 92, y + 53);
  }

  async function make({ name, photo, meta, price, was, proof }) {
    try {
      await Promise.race([
        Promise.all(['700 48px Oswald', '500 38px Inter', '700 32px Inter'].map(f => document.fonts.load(f))),
        new Promise(r => setTimeout(r, 3000)),
      ]);
    } catch (e) { /* falls back to system fonts */ }
    const img = photo ? await loadPhoto(photo).catch(e => { console.error(e); return null; }) : null;

    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0A0B0D'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#1E4FD6'; ctx.beginPath(); ctx.moveTo(0, 1560); ctx.lineTo(W, 900); ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fill();
    logo(ctx, X, 250);

    const top = 350, ph = 600;
    if (img) {
      ctx.save();
      box(ctx, X, top, INNER, ph, 32); ctx.clip();
      const iw = img.naturalWidth, ih = img.naturalHeight;
      const place = (src, s) => ctx.drawImage(src, X + (INNER - iw * s) / 2, top + (ph - ih * s) / 2, iw * s, ih * s);
      const fill = Math.max(INNER / iw, ph / ih), whole = Math.min(INNER / iw, ph / ih);
      if (whole / fill > 0.85) place(img, fill); // close enough in shape that almost nothing is lost
      else {
        // Show the whole photo over a soft, darkened copy of itself (tiny copy scaled up, since Safari lacks canvas blur).
        const tiny = document.createElement('canvas');
        tiny.width = 24; tiny.height = Math.max(1, Math.round(24 * ih / iw));
        tiny.getContext('2d').drawImage(img, 0, 0, tiny.width, tiny.height);
        ctx.imageSmoothingQuality = 'high'; place(tiny, fill);
        ctx.fillStyle = 'rgba(10,11,13,.45)'; ctx.fillRect(X, top, INNER, ph);
        place(img, whole);
      }
      ctx.restore();
      let tx = X + 28;
      if (was) tx += tag(ctx, 'Price drop', tx, top + ph - 92, '#fff', '#0A0B0D') + 14;
      if (proof) tag(ctx, '▶ Proof Run video', tx, top + ph - 92, 'rgba(10,11,13,.85)', '#fff');
    }

    let y = img ? 1054 : 560;
    ctx.fillStyle = '#fff';
    ctx.font = `700 ${img ? 80 : 120}px Oswald, sans-serif`;
    const lh = img ? 92 : 138;
    for (const line of lines(ctx, String(name || 'Race gear').toUpperCase(), INNER, img ? 2 : 4)) { ctx.fillText(line, X, y); y += lh; }
    if (meta) {
      ctx.font = '500 38px Inter, Arial, sans-serif';
      ctx.fillText(lines(ctx, meta, INNER, 1)[0] || '', X, y - 26); y += 44;
    }
    y += 68;
    ctx.font = '700 112px Oswald, sans-serif'; ctx.fillText(price, X, y);
    if (was) {
      const px = X + ctx.measureText(price).width + 32;
      ctx.font = '600 60px Oswald, sans-serif'; ctx.globalAlpha = .8; ctx.fillText(was, px, y);
      ctx.fillRect(px - 6, y - 26, ctx.measureText(was).width + 12, 5); ctx.globalAlpha = 1;
    }
    ctx.textAlign = 'right'; ctx.font = '600 36px Inter, Arial, sans-serif'; ctx.fillText('shoplockerroom.com', W - X, y);

    // Room for Instagram's Link sticker, centred on STICKER_Y. Only that sticker can be tapped.
    ctx.textAlign = 'center'; ctx.font = '700 38px Inter, Arial, sans-serif'; ctx.fillText('Tap the link to see this listing', W / 2, STICKER_Y - 88);

    return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('No image'))), 'image/jpeg', 0.92));
  }
  return { make };
})();
