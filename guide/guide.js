// The pricing guide's package builder. Hours, an engagement session and an album add up to a package that a couple
// can send Alex with their date, or share as a link: /guide/?h=9&s=1&a=12, or /guide/?c=signature for a collection.
// Prices come from the JSON block in index.html, so they live in one place.
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const Ink = window.Ink;

  const P = JSON.parse($('#guide-prices').textContent);
  // The usual prices, kept as they are: a couple's own link may put theirs in P.
  const STD = JSON.parse($('#guide-prices').textContent);
  const WORDS = { 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten', 11: 'eleven', 12: 'twelve' };
  const ALBUMS = {
    10: { name: '10 × 10 in leather album', sub: '30 pages, designed by me', short: 'a 10 × 10 album' },
    12: { name: '12 × 12 in leather album', sub: '40 pages, designed by me', short: 'a 12 × 12 album' }
  };
  const money = (n) => '$' + n.toLocaleString('en-US');
  // A private guide can still leave the six-hour price for the proposal.
  const PROPOSAL = 'In your proposal';
  const priceLabel = (n) => (n === null ? PROPOSAL : n ? money(n) : 'Included');
  const totalLabel = (n) => (n === null ? PROPOSAL : money(n));
  const listJoin = (a) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);

  // Clicks in the guide, for the studio's Analytics page. Each one rides on the visit counter's page view
  // (assets/visits.js): no cookies, and nothing is sent when that view isn't counted, as in the studio's own browser.
  const ONCE = new Set(['builder', 'letter', 'window', 'copy']);
  const CHOICES = new Set(['start', 'hours', 'session', 'album', 'second', 'window', 'copy']);
  const tracked = new Set();
  let trackedCount = 0;
  function track(event, detail = '', value = null) {
    const page = window.acVisitPage;
    if (!page || trackedCount >= 120 || (ONCE.has(event) && tracked.has(event))) return;
    // Choosing anything in the builder means they reached it, even if they jumped straight past its top.
    if (CHOICES.has(event) && !tracked.has('builder')) track('builder');
    tracked.add(event);
    trackedCount += 1;
    const body = JSON.stringify({ kind: 'guide', page, event, detail, value });
    try {
      if (navigator.sendBeacon && navigator.sendBeacon('/api/visit', body)) return;
    } catch (error) { /* fall back to fetch */ }
    fetch('/api/visit', { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => {});
  }

  const state = { hours: 8, session: false, album: '', second: false };

  const q = new URLSearchParams(location.search);
  // A link Alex copies from the studio dashboard carries ?for=<code>: the package then goes to that couple's inquiry.
  const forCode = /^[A-Za-z0-9_-]{24}$/.test(q.get('for') || '') ? q.get('for') : '';
  // Alex opening a couple's link from the studio adds ?preview=1, so it doesn't count as the couple opening it.
  const preview = Boolean(forCode) && q.get('preview') === '1';
  const linked = P.collections[(q.get('c') || q.get('collection') || '').toLowerCase()];
  // A link that names a package opens on it, ahead of the collection Alex chose for the couple.
  const chose = Boolean(linked) || ['h', 's', 'a', 'p'].some((key) => q.has(key));
  if (linked) Object.assign(state, { hours: linked.hours, session: linked.session, album: linked.album, second: Boolean(linked.second) });
  const linkedHours = Number(q.get('h'));
  if (Number.isInteger(linkedHours) && linkedHours >= P.baseHours && linkedHours <= P.maxHours) state.hours = linkedHours;
  if (q.has('s')) state.session = q.get('s') === '1';
  if (q.has('a')) state.album = P.albums[q.get('a')] ? q.get('a') : '';
  if (q.has('p')) state.second = state.hours >= P.secondFromHours && q.get('p') === '1';
  const channel = new Map([['ig','Instagram'],['instagram','Instagram'],['fb','Facebook'],['facebook','Facebook'],['google','Google'],['gbp','Google'],['theknot','The Knot'],['weddingwire','WeddingWire'],['zola','Zola']]).get((q.get('utm_source') || '').toLowerCase());
  for (const link of [$('#shortWeddings a'), $('#shortCover')]) {
    if (forCode) link.hidden = true;
    else if (channel) link.href = '/events/?utm_source=' + encodeURIComponent(q.get('utm_source')) + '#micro-weddings';
  }
  if (forCode) $('#shortWeddings').hidden = true;

  // Six-hour prices are independent of the incremental rate, including on a personal guide.
  const hoursPrice = (h) => (h < P.pricedFromHours ? (Number.isInteger(P.sixHours) ? P.sixHours : null) : P.pricedFrom + (h - P.pricedFromHours) * P.perHour);
  // From eight hours a second photographer can be added for P.secondPhotographer. The collections are priced
  // without one, so every extra hour or extra choice always costs more (tests/guide-links.test.mjs checks this).
  const canHaveSecond = () => state.hours >= P.secondFromHours;
  const hasSecond = () => canHaveSecond() && state.second;
  const collectionPrice = (c) => (hoursPrice(c.hours) === null ? null
    : hoursPrice(c.hours) + (c.session ? P.session : 0) + (c.album ? P.albums[c.album] : 0) + (c.second ? P.secondPhotographer : 0));

  function items() {
    const rate = state.hours < P.pricedFromHours ? 'With Alex as your sole photographer'
      : money(P.pricedFrom) + ' for ' + WORDS[P.pricedFromHours] + ' hours, then ' + money(P.perHour) + ' an hour';
    const list = [{ key: 'hours', name: 'Wedding day, ' + state.hours + ' hours', sub: rate, price: hoursPrice(state.hours) }];
    if (hasSecond()) list.push({ key: 'second', name: 'Second photographer', sub: 'With me for all ' + WORDS[state.hours] + ' hours', price: P.secondPhotographer });
    if (state.session) list.push({ key: 'session', name: 'Engagement session', sub: '60 minutes, before the wedding', price: P.session });
    if (state.album) list.push({ key: 'album', name: ALBUMS[state.album].name, sub: ALBUMS[state.album].sub, price: P.albums[state.album] });
    return list;
  }
  const total = () => (items().some((it) => it.price === null) ? null : items().reduce((sum, it) => sum + it.price, 0));

  function matching() {
    const c = Object.values(P.collections).find((x) => x.hours === state.hours && x.session === state.session && x.album === state.album && hasSecond() === Boolean(x.second));
    return c ? c.name : '';
  }

  function words() {
    const parts = [WORDS[state.hours] + ' hours of coverage' + (hasSecond() ? ' with a second photographer' : '')];
    if (state.album) parts.push(ALBUMS[state.album].short);
    if (state.session) parts.push('an engagement session');
    return listJoin(parts);
  }

  const query = (share) => (forCode ? '?for=' + forCode + (preview && !share ? '&preview=1' : '') + '&' : '?') + 'h=' + state.hours + (state.session ? '&s=1' : '') + (state.album ? '&a=' + state.album : '') + (hasSecond() ? '&p=1' : '') + (moved ? '&start=' + start : '') + (!share && channel ? '&utm_source=' + encodeURIComponent(q.get('utm_source')) : '');

  /* ---------- Handwriting ---------- */

  function sigOpts(em, label) {
    return {
      font: 'society', em,
      nib: { n: em > 60 ? 11 : 7, w: em * 0.036, angle: 35 },
      sw: Math.max(0.55, em * 0.0072),
      padX: 40, top: 980, bottom: 330,
      label
    };
  }

  function watch(el, fn, margin = '0px 0px -12% 0px') {
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { io.disconnect(); fn(); }
    }, { rootMargin: margin });
    io.observe(el);
  }

  if (Ink) {
    const markSig = Ink.pen($('#mark'), 'Alex Claudio', sigOpts(innerWidth < 600 ? 24 : 30));
    markSig.play({ duration: 1800, delay: 200, lift: 40 });
    const coverNote = Ink.pen($('#coverNote'), 'for the two of you', { font: 'felix', em: clamp(innerWidth * 0.022, 19, 32), sw: 1.5 });
    coverNote.play({ duration: 1500, delay: 1100 });
    const helloSig = Ink.pen($('#helloSig'), 'Alex Claudio', sigOpts(Math.min(84, innerWidth * 0.16), 'Alex Claudio'));
    watch($('#helloSig'), () => helloSig.play({ duration: 2200, delay: 200, lift: 50 }));
    const footSig = Ink.pen($('#footSig'), 'Alex Claudio', sigOpts(Math.min(150, innerWidth * 0.11), 'Alex Claudio'));
    watch($('#footSig'), () => footSig.play({ duration: 2500, delay: 250, lift: 60 }));
  } else {
    document.documentElement.classList.remove('js');
  }

  /* ---------- Cover and navigation ---------- */

  const cover = $('.cover');
  const nav = $('#nav');
  requestAnimationFrame(() => cover.classList.add('ready'));
  let navQueued = false;
  function navTone() {
    navQueued = false;
    const overCover = cover.getBoundingClientRect().bottom > nav.offsetHeight;
    nav.classList.toggle('on-dark', overCover);
    nav.classList.toggle('solid', !overCover);
  }
  addEventListener('scroll', () => { if (!navQueued) { navQueued = true; requestAnimationFrame(navTone); } }, { passive: true });
  navTone();

  const risers = $$('[data-rise]');
  const riseIo = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      e.target.classList.add('in');
      riseIo.unobserve(e.target);
    });
  }, { rootMargin: '0px 0px -8% 0px' });
  risers.forEach((el) => {
    const siblings = Array.from(el.parentElement.children).filter((x) => x.hasAttribute('data-rise'));
    const i = siblings.indexOf(el);
    if (i > 0) el.style.transitionDelay = Math.min(i, 6) * 70 + 'ms';
    riseIo.observe(el);
  });

  /* ---------- The day: when the hours fall ---------- */

  const DAY0 = 660, DAY1 = 1440, SPAN = DAY1 - DAY0;
  const MOMENTS = [
    [780, 'getting dressed', 'getting dressed'],
    [870, 'first look', 'the first look'],
    [960, 'ceremony', 'the ceremony'],
    [1000, 'family photos', 'family photos'],
    [1080, 'dinner', 'dinner and toasts'],
    [1185, 'golden hour', 'golden hour'],
    [1230, 'first dance', 'the first dance'],
    [1350, 'send-off', 'the send-off']
  ];
  // Where the window sits for each length until the couple moves it.
  const START = { 6: 840, 7: 810, 8: 780, 9: 780, 10: 765, 11: 720, 12: 690 };
  const requestedStart = Number(q.get('start'));
  let moved = /^\d{3,4}$/.test(q.get('start') || '') && requestedStart % 15 === 0
    && requestedStart >= DAY0 && requestedStart + state.hours * 60 <= DAY1;
  let start = moved ? requestedStart : START[state.hours];

  function fmt(m) {
    if (m === 720) return 'noon';
    if (m === 1440) return 'midnight';
    const h = Math.floor(m / 60) % 24, mm = m % 60;
    return (h % 12 || 12) + (mm ? ':' + String(mm).padStart(2, '0') : '') + (h < 12 ? ' am' : ' pm');
  }
  function fmtRange(a, b) {
    const plain = ![720, 1440].includes(a) && ![720, 1440].includes(b) && (a < 720) === (b < 720);
    return (plain ? fmt(a).replace(/ [ap]m$/, '') : fmt(a)) + ' to ' + fmt(b);
  }

  const dayline = $('#dayline'), win = $('#win'), winLabel = $('#winLabel'), fit = $('#fit');
  const dayScroll = $('.day-scroll');
  const tickLabel = (m) => (m === 660 ? '11 am' : m === 720 ? 'noon' : m === 780 ? '1 pm' : m === 1440 ? 'midnight' : String((m / 60) % 12 || 12));
  for (let m = DAY0; m <= DAY1; m += 60) {
    const t = document.createElement('span');
    t.className = 'tick';
    t.style.left = ((m - DAY0) / SPAN) * 100 + '%';
    const b = document.createElement('b');
    b.textContent = tickLabel(m);
    t.appendChild(b);
    dayline.insertBefore(t, win);
  }
  const momentEls = MOMENTS.map(([m, name, phrase], i) => {
    const el = document.createElement('div');
    el.className = 'moment ' + (i % 2 ? 'down' : 'up');
    el.style.left = ((m - DAY0) / SPAN) * 100 + '%';
    const label = document.createElement('span');
    label.className = 'ml';
    label.textContent = name;
    const time = document.createElement('small');
    time.textContent = fmt(m);
    label.appendChild(time);
    const dot = document.createElement('span');
    dot.className = 'dot';
    el.append(dot, label);
    dayline.appendChild(el);
    return { el, m, phrase };
  });

  function renderDay() {
    const length = state.hours * 60;
    const end = start + length;
    win.style.left = ((start - DAY0) / SPAN) * 100 + '%';
    win.style.width = (length / SPAN) * 100 + '%';
    winLabel.textContent = fmtRange(start, end);
    win.setAttribute('aria-valuemin', DAY0);
    win.setAttribute('aria-valuemax', DAY1 - length);
    win.setAttribute('aria-valuenow', start);
    win.setAttribute('aria-valuetext', fmtRange(start, end));
    const inside = [], outside = [];
    momentEls.forEach((o) => {
      const isIn = o.m >= start && o.m <= end;
      o.el.classList.toggle('in', isIn);
      o.el.classList.toggle('out', !isIn);
      (isIn ? inside : outside).push(o.phrase);
    });
    fit.textContent = outside.length === 0
      ? 'Everything on this example day fits inside your ' + WORDS[state.hours] + ' hours.'
      : 'Inside your hours: ' + inside.length + ' of ' + MOMENTS.length + ' moments. Outside them: ' + listJoin(outside) + '.';
  }

  function centerWindow(smooth) {
    if (dayScroll.scrollWidth <= dayScroll.clientWidth + 2) return;
    const x = dayline.offsetLeft + ((start - DAY0 + state.hours * 30) / SPAN) * dayline.offsetWidth;
    dayScroll.scrollTo({ left: Math.max(0, x - dayScroll.clientWidth / 2), behavior: smooth && !reduce ? 'smooth' : 'auto' });
  }

  let drag = null;
  win.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, s: start, w: dayline.clientWidth };
    win.setPointerCapture(e.pointerId);
    win.classList.add('dragging');
    e.preventDefault();
  });
  win.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dm = ((e.clientX - drag.x) / drag.w) * SPAN;
    const next = clamp(Math.round((drag.s + dm) / 15) * 15, DAY0, DAY1 - state.hours * 60);
    if (next !== start) { start = next; moved = true; renderDay(); track('window'); }
  });
  function rememberPackage() {
    try { history.replaceState(null, '', location.pathname + query() + location.hash); } catch { /* copying still works */ }
    $('#copied').textContent = '';
    renderLetter();
  }
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    win.classList.remove('dragging');
    if (moved) rememberPackage();
  };
  win.addEventListener('pointerup', endDrag);
  win.addEventListener('pointercancel', endDrag);
  win.addEventListener('keydown', (e) => {
    const last = DAY1 - state.hours * 60;
    const step = { ArrowLeft: -15, ArrowDown: -15, ArrowRight: 15, ArrowUp: 15, PageDown: -60, PageUp: 60 }[e.key];
    if (step) start = clamp(start + step, DAY0, last);
    else if (e.key === 'Home') start = DAY0;
    else if (e.key === 'End') start = last;
    else return;
    e.preventDefault();
    moved = true;
    renderDay();
    rememberPackage();
    track('window');
  });

  /* ---------- The package sheet ---------- */

  const builder = $('#builder');
  const sheet = $('#sheet');
  const linesEl = $('#sheetLines');
  const totalEl = $('#total'), statusEl = $('#totalStatus'), barTotal = $('#barTotal');
  const matchEl = $('#sheetMatch');
  let shownKeys = new Set(items().map((it) => it.key));
  let shownTotal = total();
  let tween = 0;
  let lastMatch = null;

  function syncInputs() {
    $$('.hour input', builder).forEach((i) => {
      i.checked = Number(i.value) === state.hours;
      i.parentElement.classList.toggle('on', i.checked);
    });
    const second = $('#second');
    second.checked = hasSecond();
    second.disabled = !canHaveSecond();
    second.parentElement.classList.toggle('on', hasSecond());
    second.parentElement.classList.toggle('is-off', !canHaveSecond());
    $('#secondMeta').textContent = canHaveSecond()
      ? (state.second ? 'Added \u00b7 ' + priceLabel(P.secondPhotographer) : priceLabel(P.secondPhotographer))
      : 'From ' + WORDS[P.secondFromHours] + ' hours';
    const session = $('#session');
    session.checked = state.session;
    session.parentElement.classList.toggle('on', state.session);
    $$('.album input', builder).forEach((i) => {
      i.checked = i.value === state.album;
      i.parentElement.classList.toggle('on', i.checked);
    });
  }

  function renderSheet() {
    const list = items();
    linesEl.textContent = '';
    for (const it of list) {
      const li = document.createElement('li');
      li.className = 'line' + (shownKeys.has(it.key) ? '' : ' new');
      const name = document.createElement('span');
      name.className = 'l-name';
      name.textContent = it.name;
      const sub = document.createElement('small');
      sub.textContent = it.sub;
      name.appendChild(sub);
      const lead = document.createElement('span');
      lead.className = 'lead';
      const price = document.createElement('span');
      price.className = 'l-price';
      price.textContent = priceLabel(it.price);
      li.append(name, lead, price);
      linesEl.appendChild(li);
    }
    shownKeys = new Set(list.map((it) => it.key));
  }

  function showTotal(to) {
    cancelAnimationFrame(tween);
    const paint = (n) => {
      totalEl.textContent = totalLabel(n);
      barTotal.textContent = totalLabel(n);
      totalEl.classList.toggle('is-word', n === null);
      barTotal.classList.toggle('is-word', n === null);
    };
    const from = shownTotal;
    if (reduce || from === to || from === null || to === null) { shownTotal = to; paint(to); return; }
    const t0 = performance.now();
    const frame = (now) => {
      const t = Math.min(1, (now - t0) / 650);
      shownTotal = t === 1 ? to : Math.round((from + (to - from) * (1 - Math.pow(1 - t, 3))) / 10) * 10;
      paint(shownTotal);
      if (t < 1) tween = requestAnimationFrame(frame);
    };
    tween = requestAnimationFrame(frame);
  }

  function renderMatch(play) {
    const name = matching();
    if (name === lastMatch) return;
    lastMatch = name;
    matchEl.textContent = '';
    if (!name) return;
    if (!Ink) { matchEl.textContent = 'The same as my ' + name + ' collection.'; return; }
    const note = Ink.pen(matchEl, "that's my " + name, { font: 'felix', em: 26, sw: 1.5, label: 'The same as my ' + name + ' collection' });
    if (play && !reduce) note.play({ duration: 1100 }); else note.show();
  }

  function renderLetter() {
    $('#pkgWords').textContent = words() + (moved ? ', from ' + fmtRange(start, start + state.hours * 60) : '');
    // A custom six-hour quote can leave the amount for the proposal.
    $('#pkgCost').hidden = total() === null;
    if (total() !== null) $('#pkgTotal').textContent = money(total());
  }

  function update(user) {
    syncInputs();
    renderSheet();
    showTotal(total());
    renderMatch(user);
    if (!user) renderLetter();
    const name = matching();
    statusEl.textContent = total() === null ? 'Six hours is priced in your proposal.'
      : 'Estimated total ' + money(total()) + (name ? ', the same as my ' + name + ' collection.' : '.');
    if (user) rememberPackage();
  }

  function setHours(h, user) {
    state.hours = h;
    if (!canHaveSecond()) state.second = false;
    if (!moved) start = START[h];
    start = clamp(start, DAY0, DAY1 - h * 60);
    renderDay();
    update(user);
    if (user) centerWindow(true);
  }

  builder.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'hours') { setHours(Number(t.value), true); track('hours', '', state.hours); }
    else if (t.name === 'session') { state.session = t.checked; update(true); track('session', t.checked ? 'on' : 'off'); }
    else if (t.name === 'second') { state.second = t.checked; update(true); track('second', t.checked ? 'on' : 'off'); }
    else if (t.name === 'album') { state.album = t.value; update(true); track('album', t.value || 'none'); }
  });
  builder.addEventListener('submit', (e) => e.preventDefault());

  $$('[data-start]').forEach((button) => button.addEventListener('click', () => {
    const c = P.collections[button.dataset.start];
    state.session = c.session;
    state.album = c.album;
    state.second = Boolean(c.second);
    moved = false;
    setHours(c.hours, true);
    track('start', c.name);
    $('#build').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    sheet.classList.remove('flash');
    void sheet.offsetWidth;
    sheet.classList.add('flash');
  }));

  $('#copyLink').addEventListener('click', async () => {
    track('copy');
    const url = location.origin + '/guide/' + query(true) + '#build';
    const note = $('#copied');
    try {
      await navigator.clipboard.writeText(url);
      note.textContent = 'Link copied. It opens this guide with your package filled in.';
    } catch (e) {
      note.textContent = 'Copy this link: ' + url;
    }
  });

  $('#sendPkg').addEventListener('click', (e) => {
    e.preventDefault();
    $('#send').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    setTimeout(() => (personal ? $('button[type="submit"]', form) : $('#fNames')).focus({ preventScroll: true }), reduce ? 0 : 700);
  });

  // On a phone the sheet sits below the choices, so a small bar keeps the total in view while choosing.
  const bar = $('#bar');
  let buildIn = false, sheetIn = false;
  const barIo = new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.target === sheet) sheetIn = e.isIntersecting; else buildIn = e.isIntersecting; });
    bar.classList.toggle('show', buildIn && !sheetIn);
  }, { rootMargin: '0px 0px -30% 0px' });
  barIo.observe($('.controls'));
  barIo.observe(sheet);

  /* ---------- The letter ---------- */

  const form = $('#sendForm');
  const sizeInput = (el) => { el.style.width = Math.max(el.value.length, el.placeholder.length) + 1.4 + 'ch'; };
  $$('.lines input:not([type="checkbox"])', form).forEach((el) => {
    sizeInput(el);
    el.addEventListener('input', () => { sizeInput(el); el.classList.remove('bad'); });
  });

  function inquiryNotes() {
    const gallery = $('#galleryRequest').checked ? 'Please send a full wedding gallery with indoor ceremony and reception photos.' : '';
    return [gallery, $('#notes').value.trim()].filter(Boolean).join('\n');
  }
  function message() {
    const lines = items().map((it) => it.name + ': ' + priceLabel(it.price).toLowerCase());
    lines.push('Estimated total: ' + (total() === null ? 'in the proposal' : money(total())));
    if (moved) lines.push('Coverage window: ' + fmtRange(start, start + state.hours * 60));
    const notes = inquiryNotes();
    return 'Package from the pricing guide\n' + lines.join('\n') + (notes ? '\n\nAnything else: ' + notes : '');
  }

  // The page's text repeats the usual prices. On a couple's own link with prices of their own, each one is
  // swapped for theirs: amounts inside sentences by matching the usual amount, labels and card prices outright.
  function repaintPrices() {
    const swaps = new Map();
    for (const key of ['pricedFrom', 'perHour', 'secondPhotographer', 'session']) if (STD[key] !== P[key]) swaps.set(money(STD[key]), money(P[key]));
    if (swaps.size) {
      const pattern = new RegExp(Array.from(swaps.keys(), (amount) => amount.replace(/[$.,]/g, '\\$&')).join('|'), 'g');
      for (const el of [$('.cover .lede'), ...$$('#build .step-help'), ...$$('.col-option'), ...$$('#questions .qa p')]) {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) node.nodeValue = node.nodeValue.replace(pattern, (amount) => swaps.get(amount));
      }
    }
    const six = hoursPrice(P.baseHours);
    $$('[data-six]').forEach((el) => {
      el.textContent = six === null ? 'Six hours is priced in your proposal.' : 'Six hours with me start at ' + money(six) + '.';
    });
    $$('.hour input', builder).forEach((i) => {
      const price = hoursPrice(Number(i.value));
      i.parentElement.querySelector('.hour-p').textContent = price === null ? 'Ask' : money(price);
    });
    $$('.album input', builder).forEach((i) => { if (i.value) i.parentElement.querySelector('.opt-meta').textContent = priceLabel(P.albums[i.value]); });
    $('#session').closest('label').querySelector('.opt-meta').textContent = '60 minutes · ' + priceLabel(P.session);
    $$('[data-start]').forEach((button) => {
      const price = collectionPrice(P.collections[button.dataset.start]);
      const el = button.closest('.col-card').querySelector('.col-price');
      el.textContent = price === null ? 'Priced in your proposal' : money(price);
      el.classList.toggle('col-price-word', price === null);
    });
  }

  // With a couple's own link, the letter only needs the package: their names, date and email are already
  // on the inquiry, and the package is added to it. The link can also carry their date and place, a note
  // from Alex, prices of their own (held until a set day) and the collection to start from.
  let personal = null;
  function makePersonal(couple) {
    personal = couple;
    const names = String(couple.names || '').trim();
    $('#kicker').textContent = ['Pricing guide for ' + (names || 'the two of you'), couple.date, couple.location].filter(Boolean).join(' · ');
    if (names) {
      $('#personalNames').textContent = names;
      $('.lines .personal', form).hidden = false;
    }
    $$('.lines .guest', form).forEach((p) => { p.hidden = true; });
    $('#sendBody').textContent = 'It comes straight to me, and I’ll write back within a few hours.';
    $('#sendLabel').textContent = 'Send my package';
    $('#sentBefore').hidden = !couple.sent;
    if (couple.note) {
      $('#personalNote').textContent = couple.note;
      $('#personalNote').hidden = false;
    }
    const p = couple.prices;
    if (p) {
      Object.assign(P, { sixHours: p.sixHours, pricedFrom: p.sevenHours, perHour: p.perHour, secondPhotographer: p.secondPhotographer, session: p.session, albums: { 10: p.album10, 12: p.album12 } });
      repaintPrices();
    }
    if (couple.heldUntil) {
      $('#heldNote').textContent = couple.expired
        ? 'The prices I held for you ended on ' + couple.heldUntil + '. These are my current prices.'
        : 'These prices are held for you until ' + couple.heldUntil + '.';
      $('#heldNote').hidden = false;
      $('#coverMeta').textContent = couple.expired ? 'My current prices' : 'Prices held until ' + couple.heldUntil;
    }
    const start = P.collections[couple.start];
    if (start && !chose) Object.assign(state, { hours: start.hours, session: start.session, album: start.album, second: Boolean(start.second) });
    // Drawn again at once, with no count-up from the usual total.
    shownTotal = total();
    shownKeys = new Set(items().map((it) => it.key));
    setHours(state.hours, false);
    centerWindow(false);
  }
  const showPrices = () => document.documentElement.classList.remove('holding');
  if (q.has('for')) {
    // Never send a couple a standard quote while their own terms are loading or unavailable.
    const sections = $$('.skip, #nav, #main, #bar');
    const loading = $('#guideLoading');
    loading.hidden = false;
    sections.forEach((el) => { el.inert = true; el.style.visibility = 'hidden'; });
    const unavailable = () => {
      sections.forEach((el) => { el.style.display = 'none'; });
      loading.hidden = true;
      $('#guideUnavailable').hidden = false;
      $('#retryGuide').addEventListener('click', () => location.reload());
    };
    if (!forCode) unavailable();
    else fetch('/api/guide/' + forCode + (preview ? '?preview=1' : ''), {
      headers: { Accept: 'application/json' }, signal: window.AbortSignal?.timeout?.(10000)
    }).then((res) => (res.ok ? res.json() : null))
      .then((couple) => {
        if (!couple) return unavailable();
        loading.hidden = true;
        makePersonal(couple);
        sections.forEach((el) => { el.inert = false; el.style.visibility = ''; });
        showPrices();
      }).catch(unavailable);
  } else {
    showPrices();
  }

  async function sendPackage() {
    return fetch('/api/guide/' + forCode, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        hours: state.hours, session: state.session, album: state.album, second: hasSecond(),
        notes: inquiryNotes(), window: moved ? fmtRange(start, start + state.hours * 60) : ''
      })
    });
  }

  // Cloudflare Turnstile, when the site has keys for it: an invisible check that shows a question only to suspected bots.
  let turnstileId = null;
  fetch('/api/form-config').then((res) => (res.ok ? res.json() : {})).then(({ turnstileSiteKey }) => {
    if (!turnstileSiteKey) return;
    const box = document.createElement('div');
    box.className = 'turnstile';
    $('.sign', form).before(box);
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.addEventListener('load', () => {
      turnstileId = window.turnstile.render(box, { sitekey: turnstileSiteKey, appearance: 'interaction-only', action: 'contact' });
    });
    document.head.appendChild(script);
  }).catch(() => {});

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#formError');
    const bad = [];
    if (!personal) ['fNames', 'fDate', 'fEmail'].forEach((id) => {
      const el = $('#' + id);
      const v = el.value.trim();
      const ok = id === 'fEmail' ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) : v.length > 0;
      el.classList.toggle('bad', !ok);
      if (!ok) bad.push(el);
    });
    if (bad.length) {
      err.textContent = 'Your names, the date and an email are all I need to reply.';
      bad[0].focus();
      return;
    }
    if (form.classList.contains('sending')) return;
    const proof = !personal && turnstileId !== null && window.turnstile ? window.turnstile.getResponse(turnstileId) || '' : null;
    if (proof === '') {
      err.textContent = 'One moment, the page is still checking your letter. Please press send again, or write to contact@alex-claudio.com.';
      return;
    }
    const send = $('button[type="submit"]', form);
    const data = new URLSearchParams();
    data.set('form-name', 'contact');
    for (const name of ['names', 'event_date', 'location', 'email', 'company', 'website']) data.set(name, form.elements[name].value.trim());
    if (proof) data.set('cf-turnstile-response', proof);
    data.set('hours', WORDS[state.hours] + ' hours');
    data.set('collection', matching() || 'Custom package');
    data.set('message', message());
    if (channel) data.set('source', channel);
    form.classList.add('sending');
    send.disabled = true;
    err.textContent = personal ? 'Sending your package\u2026' : 'Sending your letter\u2026';
    let ok = false;
    try {
      if (!personal) {
        // Let fast autofill submissions finish the server's three-second spam window.
        const wait = 3050 - performance.now();
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, Math.ceil(wait)));
        data.set('t', String(Math.round(performance.now())));
      }
      const res = personal
        ? await sendPackage()
        : await fetch(form.dataset.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: data.toString() });
      ok = res.ok;
      if (!ok) {
        const body = await res.json().catch(() => ({}));
        err.textContent = res.status === 429 ? 'Too many letters sent from here in a short time. Please try again in a few minutes, or write to contact@alex-claudio.com.'
          : personal && res.status === 404 ? 'This link has stopped working. Please write to contact@alex-claudio.com.'
            : body.error ? body.error.replace(/\.$/, '') + '. You can also write to contact@alex-claudio.com.' : 'Your letter did not go through. Please try again, or write to contact@alex-claudio.com.';
      }
    } catch (e2) {
      err.textContent = 'Your letter did not go through. Please check your connection and try again, or write to contact@alex-claudio.com.';
    }
    // A Turnstile pass works once, so get a fresh one ready in case they send again.
    if (proof) window.turnstile.reset(turnstileId);
    form.classList.remove('sending');
    send.disabled = false;
    if (!ok) return;
    err.textContent = '';
    form.classList.add('sent');
    $('#sentBefore').hidden = true;
    track('sent', personal ? 'personal' : 'letter', total());
    track('package', matching() || 'Custom', state.hours);
    const box = $('#thanks');
    box.textContent = '';
    if (!Ink) { box.textContent = "Thank you. I'll write back within a few hours."; return; }
    const em = innerWidth < 600 ? 26 : 40;
    const lines = innerWidth < 600 ? ['thank you.', "I'll write back", 'within a few hours.'] : ['thank you.', "I'll write back within a few hours."];
    const pens = lines.map((t, i) => Ink.pen(box, t, { font: 'felix', em, sw: 1.6, label: i === 0 ? "Thank you. I'll write back within a few hours." : undefined }));
    for (const [i, p] of pens.entries()) await p.play({ duration: i === 0 ? 900 : 1500, delay: i ? 120 : 0 });
  });

  /* ---------- First paint ---------- */

  watch($('#builder'), () => track('builder'), '0px 0px -35% 0px');
  watch($('#sendForm'), () => track('letter'), '0px 0px -25% 0px');

  renderDay();
  update(false);
  // On a phone the day line scrolls sideways; start with the window in view.
  requestAnimationFrame(() => centerWindow(false));
  addEventListener('load', () => centerWindow(false), { once: true });
})();
