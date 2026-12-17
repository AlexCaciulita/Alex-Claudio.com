// Cloudflare Turnstile for the contact forms: an invisible check that only shows a question to suspected bots.
// It is on only when both keys are set in the environment, so the site keeps working without them.
//   TURNSTILE_SITE_KEY    the widget's public site key (sent to the page)
//   TURNSTILE_SECRET_KEY  the widget's secret key (only ever used here, never sent to the page)
// Docs: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TOKEN_FIELD = 'cf-turnstile-response';
const MAX_TOKEN_LENGTH = 2048;

function turnstileKeys(env) {
  const siteKey = String(env.TURNSTILE_SITE_KEY || '').trim();
  const secret = String(env.TURNSTILE_SECRET_KEY || '').trim();
  return siteKey && secret ? { siteKey, secret } : null;
}

// 'pass' or 'fail' as Cloudflare answers, or 'unavailable' when Cloudflare could not be asked;
// the caller lets a letter through then, so an outage at Cloudflare never costs a couple's inquiry.
async function verifyTurnstile({ secret, token, remoteip, fetchImpl = fetch, timeoutMs = 5000 }) {
  const response = String(token || '').trim();
  if (!response || response.length > MAX_TOKEN_LENGTH) return 'fail';
  const body = new URLSearchParams({ secret, response });
  if (remoteip) body.append('remoteip', remoteip);
  let result;
  try {
    const res = await fetchImpl(SITEVERIFY, { method: 'POST', body, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Turnstile answered ${res.status}`);
    result = await res.json();
  } catch (error) {
    console.error('Turnstile check could not run:', error && error.message ? error.message : error);
    return 'unavailable';
  }
  if (result && result.success === true) return 'pass';
  const codes = Array.isArray(result && result['error-codes']) ? result['error-codes'].join(', ') : '';
  console.log(`Turnstile turned a contact letter away${codes ? ` (${codes})` : ''}.`);
  return 'fail';
}

module.exports = { SITEVERIFY, TOKEN_FIELD, turnstileKeys, verifyTurnstile };
