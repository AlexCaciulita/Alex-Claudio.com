// Packages from the pricing guide, priced on the server. The price list is the JSON block in guide/index.html,
// read once, so the page and the server always use the same numbers and a browser can't set its own total.
const fs = require('node:fs');
const path = require('node:path');

const PAGE = path.join(__dirname, '..', 'guide', 'index.html');
const WORDS = { 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten', 11: 'eleven', 12: 'twelve' };
const ALBUMS = { 10: '10 × 10 in leather album', 12: '12 × 12 in leather album' };
// A couple's guide link carries 18 random bytes, written as 24 URL-safe characters.
const GUIDE_CODE = /^[A-Za-z0-9_-]{24}$/;

let cached = null;
function priceList() {
  if (!cached) {
    const block = /<script type="application\/json" id="guide-prices">([\s\S]*?)<\/script>/.exec(fs.readFileSync(PAGE, 'utf8'));
    if (!block) throw new Error('guide/index.html has no price list');
    cached = JSON.parse(block[1]);
  }
  return cached;
}

const money = (n) => (n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US');

// What the couple chose, checked. Anything unexpected is refused, never guessed at.
function readChoice(body) {
  const P = priceList();
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const hours = Number(b.hours);
  if (!Number.isInteger(hours) || hours < P.baseHours || hours > P.maxHours) return { error: 'Choose between six and twelve hours.' };
  const album = b.album === undefined || b.album === null ? '' : String(b.album);
  if (album && !Object.prototype.hasOwnProperty.call(P.albums, album)) return { error: 'That album isn’t one of the choices.' };
  for (const key of ['session', 'second']) {
    if (b[key] !== undefined && typeof b[key] !== 'boolean') return { error: 'Something in the package wasn’t understood.' };
  }
  const notes = typeof b.notes === 'string' ? b.notes.trim().slice(0, 1500) : '';
  const window = typeof b.window === 'string' && /^[0-9a-z: ]{3,40}$/i.test(b.window.trim()) ? b.window.trim() : '';
  return { choice: { hours, session: b.session === true, album, second: b.second === true, notes, window } };
}

// A couple's own prices, set in the studio, in whole dollars. 0 means it's included at no charge. Six hours is
// priced in the proposal, so its price is blank unless Alex gives a couple a six-hour price of their own.
const PRICE_FIELDS = {
  sixHours: 'The six-hour price', sevenHours: 'The seven-hour price', perHour: 'Each extra hour',
  secondPhotographer: 'The second photographer', session: 'The engagement session', album10: 'The 10 × 10 album', album12: 'The 12 × 12 album'
};
const MAX_PRICE = 100000;

// The usual prices, in the flat shape the studio's form uses.
function usualPrices() {
  const P = priceList();
  return { sixHours: null, sevenHours: P.pricedFrom, perHour: P.perHour, secondPhotographer: P.secondPhotographer, session: P.session, album10: P.albums['10'], album12: P.albums['12'] };
}

// Checks a set of prices from the studio's form. Anything missing, fractional or out of range is refused.
function readPrices(input) {
  const b = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const prices = {};
  for (const [key, label] of Object.entries(PRICE_FIELDS)) {
    const raw = typeof b[key] === 'string' ? b[key].replace(/[$,\s]/g, '') : b[key];
    const blank = raw === '' || raw === null || raw === undefined;
    if (blank && key === 'sixHours') { prices[key] = null; continue; }
    const value = blank ? NaN : Number(raw);
    if (!Number.isInteger(value) || value < 0 || value > MAX_PRICE) return { error: `${label} needs a whole-dollar price between $0 and ${money(MAX_PRICE)}.` };
    prices[key] = value;
  }
  if (prices.sevenHours < 100) return { error: 'The seven-hour price needs to be at least $100.' };
  if (prices.sixHours !== null && (prices.sixHours < 100 || prices.sixHours >= prices.sevenHours)) {
    return { error: 'The six-hour price needs to be at least $100 and less than the seven-hour price, or left blank.' };
  }
  return { prices };
}

// The full price list with a couple's own prices in place of the usual ones.
function withPrices(flat) {
  const P = priceList();
  if (!flat) return P;
  return { ...P, sixHours: flat.sixHours, pricedFrom: flat.sevenHours, perHour: flat.perHour, secondPhotographer: flat.secondPhotographer, session: flat.session, albums: { 10: flat.album10, 12: flat.album12 } };
}

// The same lines and total the guide's package sheet shows, at a couple's own prices when they have them.
function pricePackage(choice, flat = null) {
  const P = withPrices(flat);
  // Six hours has no price in the guide; it is priced in the proposal, so that package has no total, unless the
  // couple's own link gives them a six-hour price.
  const hoursPrice = choice.hours < P.pricedFromHours ? (Number.isInteger(P.sixHours) ? P.sixHours : null)
    : P.pricedFrom + (choice.hours - P.pricedFromHours) * P.perHour;
  const lines = [{ name: `Wedding day, ${choice.hours} hours`, price: hoursPrice }];
  // A second photographer is an addition from eight hours; the collections are priced without one.
  const second = choice.hours >= P.secondFromHours && choice.second;
  if (second) lines.push({ name: 'Second photographer', price: P.secondPhotographer });
  if (choice.session) lines.push({ name: 'Engagement session', price: P.session });
  if (choice.album) lines.push({ name: ALBUMS[choice.album], price: P.albums[choice.album] });
  const total = lines.some((line) => line.price === null) ? null : lines.reduce((sum, line) => sum + line.price, 0);
  const match = Object.values(P.collections).find((c) => c.hours === choice.hours && c.session === choice.session
    && c.album === choice.album && second === Boolean(c.second));
  const collection = match ? match.name : '';
  const summary = [
    ...lines.map((line) => `${line.name}: ${line.price === null ? 'in the proposal' : line.price ? money(line.price) : 'included'}`),
    `Estimated total: ${total === null ? 'in the proposal' : money(total)}${collection ? ` (the ${collection} collection)` : ''}`,
    ...(choice.window ? [`Coverage window: ${choice.window}`] : []),
    ...(choice.notes ? ['', `Anything else: ${choice.notes}`] : [])
  ].join('\n');
  return { lines, total, collection, hoursText: `${WORDS[choice.hours]} hours`, summary };
}

module.exports = { GUIDE_CODE, PRICE_FIELDS, money, priceList, pricePackage, readChoice, readPrices, usualPrices, withPrices };
