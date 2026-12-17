// A couple's proposal page (/for/<couple>/): hours picker, collections, live total and buttons to copy the
// couple's choices. The prices come from the page's own <script type="application/json" id="proposal"> block, so
// each couple's page carries the prices Alex quoted them. Nothing is saved or sent from here.
(() => {
  const $ = (id) => document.getElementById(id);
  const block = $('proposal');
  if (!block) return;
  const P = JSON.parse(block.textContent);
  const money = (n) => '$' + n.toLocaleString('en-US');
  const clock = (h) => { const x = ((h + 11) % 12) + 1; return x + ':00 ' + (h < 12 ? 'AM' : 'PM'); };
  const price = (h) => (h <= P.min ? P.six : P.seven + (h - P.min - 1) * P.perHour);
  const albumName = { 10: '10 × 10 in leather album', 12: '12 × 12 in leather album' };
  const collectionPrice = (c) => price(c.hours) + (c.session ? P.session : 0) + (c.album ? P.albums[c.album] : 0);
  const end = P.endHour;
  let hours = P.min;

  const albumVal = () => Number(document.querySelector('input[name=album]:checked').value);
  const albumKey = (v) => (v === P.albums['10'] ? '10' : v === P.albums['12'] ? '12' : '');

  function code() {
    const p = ['my', hours + 'h'];
    if ($('second').checked) p.push('second');
    if ($('session').checked) p.push('engagement');
    const a = albumKey(albumVal());
    if (a) p.push('album' + a);
    return p.join('-');
  }
  // A link like #my-8h-second-album10 reopens the page with those choices.
  function readHash() {
    const h = (location.hash || '').slice(1);
    if (!/^my-\d{1,2}h(-[a-z0-9]+)*$/.test(h)) return false;
    const parts = h.split('-');
    const n = parseInt(parts[1], 10);
    if (!(n >= P.min && n <= P.max)) return false;
    hours = n;
    $('second').checked = parts.includes('second') && n >= P.secondFrom;
    $('session').checked = parts.includes('engagement');
    $(parts.includes('album12') ? 'album12' : parts.includes('album10') ? 'album10' : 'album0').checked = true;
    return true;
  }

  for (const [key, c] of Object.entries(P.collections)) {
    const el = $('cp-' + key);
    if (el) el.textContent = money(collectionPrice(c));
  }

  let lines = [];
  let total = 0;
  function draw() {
    $('hours').textContent = hours + ' hours';
    $('range').value = hours;
    $('minus').disabled = hours <= P.min;
    $('plus').disabled = hours >= P.max;
    $('window').textContent = 'For example, ' + clock(end - hours) + ' to ' + clock(end) + '. Extra hours start earlier in the day.';
    const canSecond = hours >= P.secondFrom;
    $('second').disabled = !canSecond;
    if (!canSecond) $('second').checked = false;
    $('secondRow').classList.toggle('off', !canSecond);
    $('secondNote').textContent = (canSecond ? 'A second angle on the day · ' : 'Available from ' + P.secondFrom + ' hours · ') + money(P.second);
    const album = albumVal();
    lines = [['Wedding day, ' + hours + ' hours', price(hours)]];
    if ($('second').checked) lines.push(['Second photographer', P.second]);
    if ($('session').checked) lines.push(['Engagement session', P.session]);
    if (album) lines.push([albumName[albumKey(album)], album]);
    total = lines.reduce((sum, l) => sum + l[1], 0);
    const ul = $('lines');
    ul.textContent = '';
    for (const [name, value] of lines) {
      const li = document.createElement('li');
      const a = document.createElement('span');
      a.textContent = name;
      const b = document.createElement('span');
      b.textContent = money(value);
      li.append(a, b);
      ul.append(li);
    }
    const retainer = Math.round(total * P.retainer);
    $('total').textContent = money(total);
    $('ret').textContent = 'A ' + Math.round(P.retainer * 100) + '% retainer of ' + money(retainer) + ' reserves your date.';
    $('budgetNote').textContent = total > P.budgetTop
      ? 'That is ' + money(total - P.budgetTop) + ' above the ' + money(P.budgetTop) + ' top of your budget.'
      : 'That is within the ' + P.budgetText + ' you set aside.';
    $('summary').value = ['Our choices for ' + P.dateText + ':',
      '- ' + hours + ' hours of coverage, about ' + clock(end - hours) + ' to ' + clock(end),
      ...lines.slice(1).map((l) => '- ' + l[0] + ': ' + money(l[1])),
      '- Estimated total: ' + money(total) + ' (plus tax)',
      '- ' + Math.round(P.retainer * 100) + '% retainer: ' + money(retainer)].join('\n');
    const mail = $('emailChoices');
    if (mail) mail.href = 'mailto:contact@alex-claudio.com?subject=' + encodeURIComponent('Photography coverage for ' + P.dateText) + '&body=' + encodeURIComponent($('summary').value);
    $('copied').textContent = '';
    const session = $('session').checked;
    const key = albumKey(album);
    for (const b of document.querySelectorAll('.sel')) {
      const c = P.collections[b.dataset.pick];
      const on = c.hours === hours && c.session === session && c.album === key;
      b.setAttribute('aria-pressed', String(on));
      b.textContent = on ? 'Selected' : 'Select';
    }
    $('stTotal').textContent = money(total);
    const extras = lines.length - 1;
    $('stInfo').textContent = hours + ' hours' + (extras ? ' · ' + extras + (extras > 1 ? ' extras' : ' extra') : '');
  }

  function pick(key) {
    const c = P.collections[key];
    hours = c.hours;
    $('second').checked = false;
    $('session').checked = c.session;
    $(c.album ? 'album' + c.album : 'album0').checked = true;
    draw();
    $('pickNote').textContent = c.name + ' chosen. Your total is ' + money(total) + '. You can change anything below.';
  }
  for (const b of document.querySelectorAll('.sel')) b.addEventListener('click', () => pick(b.dataset.pick));

  function copy(text, done) {
    const fail = () => {
      $('summary').focus();
      $('summary').select();
      $('copied').textContent = 'Your browser didn’t allow copying. The text below is selected, so you can copy it yourself.';
    };
    try { navigator.clipboard.writeText(text).then(() => { $('copied').textContent = done; }, fail); } catch (error) { fail(); }
  }
  $('copyText').addEventListener('click', () => copy($('summary').value, 'Copied. Paste it into your reply on The Knot.'));
  $('copyLink').addEventListener('click', () => copy(location.origin + location.pathname + '#' + code(), 'Link copied. It opens this page with your choices.'));
  $('minus').addEventListener('click', () => { if (hours > P.min) { hours--; draw(); } });
  $('plus').addEventListener('click', () => { if (hours < P.max) { hours++; draw(); } });
  $('range').addEventListener('input', (e) => { hours = Number(e.target.value); draw(); });
  for (const el of document.querySelectorAll('#extras input[type=checkbox], #extras input[type=radio]')) el.addEventListener('change', draw);
  window.addEventListener('hashchange', () => { if (readHash()) draw(); });

  // The total bar hides over the cover, the builder and the last section, where it would repeat what's on screen.
  if ('IntersectionObserver' in window) {
    const seen = new Set();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) (e.isIntersecting ? seen.add(e.target) : seen.delete(e.target));
      $('tbar').classList.toggle('away', seen.size > 0);
    });
    for (const el of [document.querySelector('.cover'), $('extras'), $('next')]) if (el) io.observe(el);
  }

  const fromLink = readHash();
  draw();
  if (fromLink) $('extras').scrollIntoView();
})();
