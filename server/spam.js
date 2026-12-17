// Spots website inquiries that a bot sent, so they can be dropped before any email goes out.
// A bot gets the same "ok" answer as a couple, so it learns nothing about what gave it away.

// Two hidden fields that people never see or fill in; a bot filling every box fills them.
const TRAP_FIELDS = ['company', 'website'];
// The page's own script adds how long the page was open (milliseconds) as `t` when it sends the letter.
// The contact forms wait out this window so visitors using autofill are not silently dropped.
const MIN_OPEN_MS = 3000;
// Names and a wedding date never hold a link; the bots that hit the form put one in every box.
const LINK = /https?:\/\/|\bwww\.|share\.google/i;

// Why a contact-form letter looks sent by a bot, or null when it looks like a person.
function spamReason(formName, body) {
  if (TRAP_FIELDS.some((field) => String(body[field] || '').trim())) return 'trap field filled';
  if (formName !== 'contact') return null;
  const openMs = Number(body.t);
  if (String(body.t ?? '').trim() !== '' && Number.isFinite(openMs) && openMs >= 0 && openMs < MIN_OPEN_MS) return 'sent too fast';
  const names = String(body.names || '').trim();
  const date = String(body.event_date || '').trim();
  if (LINK.test(names) || LINK.test(date)) return 'link in names or date';
  if (names && names === date) return 'names and date are the same text';
  return null;
}

// A contact-form letter that did not come through the page's own script (no `t`). That is a script
// posting straight to the endpoint, or a page left open since before this check went live; the second
// gets a message asking to reload, so no couple is lost without knowing.
function missingPageTime(formName, body) {
  if (formName !== 'contact') return false;
  const raw = String(body.t ?? '').trim();
  return raw === '' || !Number.isFinite(Number(raw)) || Number(raw) < 0;
}

module.exports = { MIN_OPEN_MS, TRAP_FIELDS, missingPageTime, spamReason };
