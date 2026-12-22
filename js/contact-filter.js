/*
  Contact-info filter for LockerRoom messages.
  Used in the browser (instant feedback) and on the server (the real gate in /api/messages).

  Blocks: phone numbers (incl. spelled-out digits), emails (incl. "at gmail dot com"),
  social handles/apps, links, street addresses and postal codes, card/ID-like numbers,
  and outside payment methods (e-transfer, Venmo, PayPal, ...).

  checkMessage(text, opts) -> { ok: true } | { ok: false, category, message }
  opts.allowMeeting: a paid local-pickup order, so meeting places and addresses are fine.
*/
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ContactFilter = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const MESSAGES = {
    phone: "Phone numbers can't be shared in messages.",
    email: "Email addresses can't be shared in messages.",
    social: "Social media and other messaging apps can't be shared here.",
    link: "Links to other websites can't be shared in messages.",
    address: "Addresses can't be shared in messages. Your shipping address goes to the seller automatically after you buy.",
    payment: "Payments have to go through LockerRoom checkout, so Buyer Protection covers you.",
    number: "Long numbers like card, ID or account numbers can't be shared in messages.",
  };

  const NUMBER_WORDS = {
    zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', for: '4', five: '5',
    six: '6', seven: '7', eight: '8', ate: '8', nine: '9', niner: '9', ten: '10',
  };

  // Distinctive words, matched after undoing tricks like "g m a i l", "1nsta gram", "p.a.y.p.a.l".
  const KEYWORDS = [
    ['email', /(gmail|hotmail|yahoo|icloud|protonmail|outlook(com|ca)|ymail)/],
    ['social', /^(instagram|insta|snapchat|whatsapp|telegram|facebook|tiktok|discord|wechat|linkedin|twitter)$/],
    ['payment', /^(etransfer|etransfers|interac|venmo|zelle|paypal|cashapp|westernunion|moneygram|bitcoin|crypto|ethereum|usdt)$/],
    ['phone', /^(phonenumber|cellnumber)$/],
  ];

  // Whole words / phrases on the normal (lowercased) text.
  const PHRASES = [
    ['social', /\b(insta|ig|snap|fb|dm|dms|kik|signal app|messenger|whats ?app)\b/],
    ['social', /\b(add|find|follow|message|msg|hit) me (on|at|up)\b/],
    ['phone', /\b(text|call|phone|ring|txt|reach) me\b/],
    ['phone', /\b(my|your|ur) (cell|number|#|phone|mobile)\b/],
    ['email', /\b(e-?mail|mail) me\b/],
    ['email', /\b(my|your|ur) e-?mail\b/],
    ['payment', /\b(e[- ]?transfer|etf|emt|pay ?pal|cash ?app|wire (transfer|me|it)|bank transfer|pay (you|me) (directly|outside|off)|outside (of )?(lockerroom|the (site|app))|off (the )?(site|app|platform)|cash only|pay (in )?cash|cash (on|at) pickup|cheque|money order)\b/],
    ['address', /\b(my|our) (address|house)\b/],
    ['address', /\b(meet|pick ?up|pickup) (at|in person|at my)\b/],
  ];

  const EMAIL_RE = /[a-z0-9._%+-]+\s*(@|\(at\)|\[at\]|\{at\}|\sat\s)\s*[a-z0-9-]+\s*(\.|\(dot\)|\[dot\]|\sdot\s)\s*[a-z]{2,}/i;
  const HANDLE_RE = /(^|[\s(])@[a-z0-9_.]{2,}/i;
  const URL_RE = /\b(https?:\/\/|www\.)|\b[a-z0-9-]{2,}\s*(\.|\sdot\s|\(dot\))\s*(com|ca|net|org|io|co|me|ly|app|us|info|biz|link|gg|xyz)\b/i;
  const POSTAL_CA_RE = /\b[abceghj-nprstvxy]\s?\d\s?[a-z]\s?-?\s?\d\s?[a-z]\s?\d\b/i;
  const STREET_RE = /\b\d{1,6}\s+(?:[a-z0-9.'-]+\s+){1,4}(street|st|avenue|ave|road|rd|drive|dr|boulevard|blvd|crescent|cres|court|ct|lane|ln|way|place|pl|terrace|trail|circle|cir|parkway|pkwy|highway|hwy|concession|sideroad|rue|chemin|ch|rang)\b\.?/i;
  const ZIP_CONTEXT_RE = /\b(zip|postal|po box|p\.o\.|apt|unit|suite)\b/i;
  const ALLOWED_DOMAIN = /shoplockerroom\s*(\.|dot)\s*com/gi;

  function normalize(text) {
    return String(text || '')
      .normalize('NFKC')
      .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '') // zero-width + soft hyphen
      .replace(/[\u2010-\u2015\u2212]/g, '-')
      .replace(/[\uFF10-\uFF19]/g, d => String.fromCharCode(d.charCodeAt(0) - 0xFF10 + 48))
      .toLowerCase();
  }

  // "four one six" -> "4 1 6"; keeps everything else.
  function wordsToDigits(t) {
    return t.replace(/\b[a-z]+\b/g, w => (NUMBER_WORDS[w] !== undefined ? NUMBER_WORDS[w] : w));
  }

  // Finds runs of digits separated only by phone-style punctuation/spaces.
  function digitRuns(t) {
    const runs = [];
    const re = /\+?\(?\d[\d\s().\-\/_*#,]*\d|\d/g;
    let m;
    while ((m = re.exec(t))) {
      const groups = m[0].split(/[^\d]+/).filter(Boolean);
      runs.push({ raw: m[0], digits: groups.join(''), groups });
    }
    return runs;
  }

  const isYear = g => /^(19|20)\d\d$/.test(g);
  const phoneShape = gs => /^(1?)(\d{3})(\d{3})(\d{4})$/.test(gs.join('')) &&
    (gs.length === 1 || gs.map(g => g.length).join(',').match(/^(1,)?3,3,4$|^(1,)?3,7$|^(1,)?6,4$/));

  function phoneOrNumber(t) {
    for (const r of digitRuns(t)) {
      const n = r.digits.length;
      if (n < 7) continue;
      if (r.groups.every(isYear)) continue;              // "2022-2023", "2021 2022 2023"
      // Specs typed in a row ("188 / 30 / 2023") have a year and short numbers but no phone shape.
      if (r.groups.length >= 3 && r.groups.some(isYear) && r.groups.every(g => isYear(g) || g.length <= 3) && !phoneShape(r.groups)) continue;
      if (n >= 13) return 'number';                       // card numbers
      if (n >= 9) return 'phone';                         // phones (10/11) and SIN-like (9)
      // 7-8 digits: block if it looks like a local phone number (3-4 split) or one blob.
      if (/^\d{3}$/.test(r.groups[r.groups.length - 2] || '') && /^\d{4}$/.test(r.groups[r.groups.length - 1])) return 'phone';
      if (r.groups.length === 1) return 'phone';
    }
    return null;
  }

  // Undo leetspeak inside each word, glue spaced-out letters back together,
  // and return every word plus each pair/triple of neighbouring words joined.
  function keywordCandidates(t) {
    const unleet = w => w
      .replace(/0/g, 'o').replace(/@/g, 'a').replace(/[1!|]/g, 'i').replace(/3/g, 'e')
      .replace(/4/g, 'a').replace(/[5$]/g, 's').replace(/7/g, 't')
      .replace(/[^a-z]/g, '');
    const words = [];
    let letters = '';
    for (const tok of t.split(/[\s,;:]+/)) {
      const w = unleet(tok);
      if (w.length === 1) { letters += w; continue; }
      if (letters) { words.push(letters); letters = ''; }
      if (w) words.push(w);
    }
    if (letters) words.push(letters);
    const out = [];
    for (let i = 0; i < words.length; i++) {
      out.push(words[i]);
      if (i + 1 < words.length) out.push(words[i] + words[i + 1]);
      if (i + 2 < words.length) out.push(words[i] + words[i + 1] + words[i + 2]);
    }
    return out;
  }

  function checkMessage(input, opts) {
    const allowMeeting = !!(opts && opts.allowMeeting);
    const raw = String(input || '');
    if (!raw.trim()) return { ok: false, category: 'empty', message: 'Write a message first.' };
    if (raw.length > 1000) return { ok: false, category: 'length', message: 'Keep messages under 1,000 characters.' };

    let t = normalize(raw).replace(ALLOWED_DOMAIN, ' lockerroom ');
    const found = (category) => ({ ok: false, category, message: MESSAGES[category] });

    if (EMAIL_RE.test(t)) return found('email');
    if (URL_RE.test(t)) return found('link');
    if (HANDLE_RE.test(t)) return found('social');
    if (!allowMeeting && (POSTAL_CA_RE.test(t) || STREET_RE.test(t))) return found('address');
    if (!allowMeeting && ZIP_CONTEXT_RE.test(t) && /\b\d{5}(-\d{4})?\b/.test(t)) return found('address');

    const digitsText = wordsToDigits(t);
    const num = phoneOrNumber(digitsText);
    if (num) return found(num);

    for (const [category, re] of PHRASES) {
      if (allowMeeting && category === 'address') continue;
      if (re.test(t)) return found(category);
    }

    const candidates = keywordCandidates(t);
    for (const [category, re] of KEYWORDS) if (candidates.some(c => re.test(c))) return found(category);

    return { ok: true };
  }

  return { checkMessage, MESSAGES };
});
