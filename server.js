const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const express = require('express');
const { CATEGORIES: GALLERY_CATEGORIES, GalleryError, getGallery, getPublicOrigin } = require('./server/gallery');
const { SubmissionError, processSubmission, sendPackageEmail } = require('./server/submissions');
const { missingPageTime, spamReason } = require('./server/spam');
const { TOKEN_FIELD: TURNSTILE_FIELD, turnstileKeys, verifyTurnstile } = require('./server/turnstile');
const { GUIDE_CODE, pricePackage, readChoice } = require('./server/guide');
const { createAdminRouter } = require('./server/admin');
const { createAssistant } = require('./server/admin/assistant');
const { createPayments } = require('./server/payments');
const { parseWeddingDate } = require('./server/admin/dates');
const { createIntake, installIntake, startSales } = require('./server/admin/sales-intake');
const { createStore, safeMessage } = require('./server/admin/store');
const { createRateLimit, isBot, readGuideEvent, readTime, readView } = require('./server/analytics');

const ROOT = __dirname;
const SUBMISSION_WINDOW_MS = 15 * 60 * 1000;
const SUBMISSION_LIMIT = 10;
const VISIT_LIMIT = 300;
const VISIT_WINDOW_MS = 10 * 60 * 1000;
const GALLERY_SLUG = /^\/gallery\/([a-z0-9-]{6,64})\/?$/;
const CONTRACT_PAGE = /^\/contract\/([A-Za-z0-9_-]{32})\/?$/;
const COUPLE_PAGE = /^\/couple\/([A-Za-z0-9_-]{32})\/?$/;
const PUBLIC_PAGES = new Set([
  '/', '/portfolio/', '/links/', '/lead/', '/guide/', '/blog/', '/privacy/',
  '/events/', '/stories/', '/stories/seabeck-wedding/', '/stories/lord-hill-farms-wedding/',
  '/blog/seattle-wedding-rain-plan/',
  '/blog/how-many-hours-wedding-photography/',
  '/blog/wedding-photography-timeline/',
  '/blog/wedding-day-photography-tips/',
  '/blog/seattle-engagement-photos/',
  '/blog/seattle-wedding-sunset-times/',
  '/blog/wedding-family-photo-list/',
  '/blog/wedding-first-look/'
]);
const PRIVATE_PATHS = new Set([
  'ads',
  'design',
  'docs',
  'netlify',
  'node_modules',
  'scripts',
  'server',
  'tests',
  'tools'
]);
const PRIVATE_FILES = new Set([
  'package.json',
  'package-lock.json',
  'railway.json',
  'README.md',
  'server.js'
]);

function createSubmissionLimiter() {
  const requestsByIp = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const recent = (requestsByIp.get(ip) || []).filter((time) => now - time < SUBMISSION_WINDOW_MS);
    if (recent.length >= SUBMISSION_LIMIT) {
      return res.status(429).json({ error: 'Too many submissions. Please try again later.' });
    }
    recent.push(now);
    requestsByIp.set(ip, recent);
    if (requestsByIp.size > 1000) {
      for (const [key, times] of requestsByIp) {
        if (times.every((time) => now - time >= SUBMISSION_WINDOW_MS)) requestsByIp.delete(key);
      }
    }
    next();
  };
}

// The page a visit is counted under: one of the public pages or a client gallery, never anything else.
function countedPath(value) {
  const pathname = String(value || '').replace(/\/index(?:\.html)?$/, '/');
  if (PUBLIC_PAGES.has(pathname) || pathname === '/AlexClaudioVentures/') return pathname;
  const gallery = GALLERY_SLUG.exec(pathname);
  return gallery ? `/gallery/${gallery[1]}` : null;
}

// What a download from /cdn was: one photo or a whole gallery's zip, and which gallery.
function downloadOf(key) {
  const [slug, second, ...rest] = key.split('/');
  if (!slug || !second) return null;
  if (!rest.length && GALLERY_CATEGORIES.some((category) => second === `${slug}-${category}.zip`)) return { kind: 'zip', slug };
  if (rest.length === 1 && GALLERY_CATEGORIES.includes(second)) return { kind: 'photo', slug };
  return null;
}

const visitorOf = (req) => ({ ip: req.ip || req.socket.remoteAddress || '', userAgent: String(req.get('user-agent') || '') });

function safeDownloadName(key) {
  return path.basename(key).replace(/["\r\n]/g, '_') || 'download';
}

// options.env and options.store let tests run the site with their own settings and a stand-in database.
function createApp(options = {}) {
  const env = options.env || process.env;
  const store = Object.prototype.hasOwnProperty.call(options, 'store') ? options.store : createStore(env);
  const payments = createPayments({ env, fetch: options.stripeFetch || fetch });
  const assistant = createAssistant({ store, env, client: options.anthropic || null });
  // A website letter is saved, and then the assistant does the first pass on it: the date, a clash check, a draft reply.
  const saveInquiry = store
    ? (formName, data) => Promise.resolve().then(async () => {
        if (formName === 'contact' && store.recordWebReply) {
          const body = [data.message, data.care, data.hours && 'Coverage · ' + data.hours, data.location].filter(Boolean).join('\n').slice(0, 8000);
          const linked = await store.recordWebReply(String(data.email || ''), parseWeddingDate(data.event_date), body, 'Website');
          if (linked) return null;
        }
        return store.insertInquiry(formName, data);
      })
      .then((id) => {
        if (id && assistant && assistant.enabled && formName === 'contact') {
          assistant.triage(id).catch((error) => console.error('The assistant\u2019s first pass failed:', safeMessage(error)));
        }
        return id;
      })
      .catch((error) => { throw new Error(safeMessage(error)); })
    : null;
  // Inquiries and downloads are counted on the side; a failure here never touches the answer.
  const count = (kind, detail, req) => {
    if (!store || isBot(String(req.get('user-agent') || ''))) return;
    const visitor = visitorOf(req);
    Promise.resolve()
      .then(() => store.recordAction(kind, detail, visitor))
      .catch((error) => console.error('Counting a visit failed:', safeMessage(error)));
  };
  const visitAllowed = createRateLimit(VISIT_LIMIT, VISIT_WINDOW_MS);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));

  // The contact forms ask this whether to load Cloudflare Turnstile. Only the public site key is ever sent.
  app.get('/api/form-config', (req, res) => {
    const turnstile = turnstileKeys(env);
    res.set('Cache-Control', 'no-store');
    res.json({ turnstileSiteKey: turnstile ? turnstile.siteKey : null });
  });

  app.get('/api/gallery', async (req, res) => {
    try {
      const gallery = await getGallery(String(req.query.c || ''));
      res.set('Cache-Control', 'public, max-age=300');
      res.json(gallery);
    } catch (error) {
      if (!(error instanceof GalleryError)) console.error('Gallery request failed:', error);
      res.status(error.status || 500).json({ error: error.message || 'Unexpected error' });
    }
  });

  app.post(
    '/api/submissions',
    createSubmissionLimiter(),
    express.urlencoded({ extended: false, limit: '64kb' }),
    express.json({ limit: '64kb' }),
    async (req, res) => {
      const body = req.body || {};
      const formName = String(body['form-name'] || '');
      // Bot letters get the same answer as real ones, and nothing is emailed or saved.
      const spam = spamReason(formName, body);
      if (spam) {
        console.log(`Dropped a ${formName || 'website'} submission that looked automated (${spam}).`);
        return res.status(200).json({ ok: true });
      }
      if (missingPageTime(formName, body)) {
        return res.status(400).json({ error: 'Please reload the page and send your letter again' });
      }
      const turnstile = turnstileKeys(env);
      if (turnstile && formName === 'contact') {
        const verdict = await verifyTurnstile({
          secret: turnstile.secret, token: body[TURNSTILE_FIELD], remoteip: req.ip, fetchImpl: options.turnstileFetch || fetch
        });
        if (verdict === 'fail') {
          return res.status(400).json({ error: 'The page could not confirm this letter came from a person. Please reload it and send again' });
        }
      }
      try {
        await processSubmission(formName, body, { save: saveInquiry });
        count('inquiry', formName, req);
        res.status(200).json({ ok: true });
      } catch (error) {
        if (!(error instanceof SubmissionError)) console.error('Submission failed:', error);
        res.status(error.status || 500).json({ error: error.message || 'Unexpected error' });
      }
    }
  );

  // Visit counts for the studio dashboard. Each page's script sends one view, then how long the page stayed
  // in front. The answer is always empty, so nothing about the counting can be learned from it.
  app.post('/api/visit', express.text({ type: () => true, limit: '4kb' }), async (req, res) => {
    res.status(204).end();
    const { ip, userAgent } = visitorOf(req);
    const site = String(req.get('sec-fetch-site') || '').toLowerCase();
    if (!store || isBot(userAgent) || (site && site !== 'same-origin') || !visitAllowed(ip || 'unknown')) return;
    let body;
    try { body = JSON.parse(typeof req.body === 'string' ? req.body : ''); } catch (error) { return; }
    try {
      const time = readTime(body);
      if (time) {
        await store.recordTime(time);
        return;
      }
      const guideEvent = readGuideEvent(body);
      if (guideEvent) {
        await store.recordGuideEvent(guideEvent);
        return;
      }
      const view = readView(body, userAgent);
      const pathname = view && countedPath(view.path);
      if (pathname) await store.recordView({ ...view, path: pathname }, { ip, userAgent });
    } catch (error) {
      console.error('Counting a visit failed:', safeMessage(error));
    }
  });

  app.use('/cdn', async (req, res) => {
    if (!['GET', 'HEAD'].includes(req.method)) {
      return res.status(405).set('Allow', 'GET, HEAD').end();
    }
    const publicOrigin = getPublicOrigin();
    if (!publicOrigin) return res.status(500).json({ error: 'Server misconfigured' });

    const encodedKey = new URL(req.originalUrl, 'http://localhost').pathname.replace(/^\/cdn\/?/, '');
    let key;
    try {
      key = decodeURIComponent(encodedKey);
    } catch (error) {
      return res.status(400).json({ error: 'Invalid download path' });
    }
    if (!key || key.split('/').includes('..')) {
      return res.status(400).json({ error: 'Invalid download path' });
    }

    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
      const headers = {};
      if (req.headers.range) headers.Range = req.headers.range;
      const upstream = await fetch(`${publicOrigin}/${encodedKey}`, {
        method: req.method,
        headers,
        signal: controller.signal
      });
      res.status(upstream.status);
      for (const name of ['accept-ranges', 'cache-control', 'content-length', 'content-range', 'content-type', 'etag', 'last-modified']) {
        const value = upstream.headers.get(name);
        if (value) res.set(name, value);
      }
      res.set('Content-Disposition', `attachment; filename="${safeDownloadName(key)}"`);
      const download = downloadOf(key);
      if (download && req.method === 'GET' && upstream.ok && (!req.headers.range || /^bytes=0-/.test(req.headers.range))) {
        count(download.kind, download.slug, req);
      }
      if (req.method === 'HEAD' || !upstream.body) return res.end();
      // pipeline, not pipe: when the visitor leaves mid-download the stream errors, and an unhandled stream
      // error takes the whole site down.
      await pipeline(Readable.fromWeb(upstream.body), res);
    } catch (error) {
      if (!controller.signal.aborted) console.error('CDN proxy failed:', error);
      if (!res.headersSent) res.status(502).json({ error: 'Download unavailable' });
    }
  });

  // A couple's own link to the pricing guide is /guide/?for=<code>. The page asks whose link it is, for the
  // greeting, then sends the package to that inquiry. The code is the only key, and nothing else is revealed.
  const guideLimiter = createSubmissionLimiter();
  const guideCode = (req, res) => {
    res.set('Cache-Control', 'no-store');
    const code = String(req.params.code || '');
    if (store && GUIDE_CODE.test(code)) return code;
    res.status(404).json({ error: 'This link isn’t valid.' });
    return null;
  };
  app.get('/api/guide/:code', async (req, res) => {
    const code = guideCode(req, res);
    if (!code) return;
    try {
      // Alex's own look at the link (from the studio, with ?preview=1) doesn't count as the couple opening it.
      const couple = await store.guideCouple(code, { opened: req.query.preview !== '1' });
      if (!couple) return res.status(404).json({ error: 'This link isn’t valid.' });
      res.json({
        names: couple.names, sent: Boolean(couple.sent_at), date: couple.date, location: couple.location, note: couple.note,
        start: couple.start, prices: couple.prices, heldUntil: couple.held_until, expired: couple.expired
      });
    } catch (error) {
      console.error('Looking up a guide link failed:', safeMessage(error));
      res.status(503).json({ error: 'Please try again in a minute.' });
    }
  });
  app.post('/api/guide/:code', guideLimiter, express.json({ limit: '16kb' }), async (req, res) => {
    const code = guideCode(req, res);
    if (!code) return;
    const { choice, error } = readChoice(req.body);
    if (error) return res.status(400).json({ error });
    try {
      // Their own prices while they're held, otherwise the usual ones.
      const couple = await store.guideCouple(code);
      if (!couple) return res.status(404).json({ error: 'This link isn’t valid.' });
      const priced = pricePackage(choice, couple.prices);
      const saved = await store.saveGuidePackage(code, priced);
      if (!saved) return res.status(404).json({ error: 'This link isn’t valid.' });
      sendPackageEmail(saved, priced).catch((failure) => console.error('Package email failed:', failure));
      res.json({ ok: true, total: priced.total, collection: priced.collection });
    } catch (failure) {
      console.error('Saving a guide package failed:', safeMessage(failure));
      res.status(503).json({ error: 'Your package did not go through. Please try again, or write to contact@alex-claudio.com.' });
    }
  });

  app.use('/investment', (req, res) => res.redirect(301, '/'));

  // Pricing now lives on the homepage.
  app.use('/pricing', (req, res) => {
    const queryAt = req.originalUrl.indexOf('?');
    res.redirect(301, `/${queryAt < 0 ? '' : req.originalUrl.slice(queryAt)}#collections`);
  });

  // Short Instagram bio link: alex-claudio.com/ig -> inquiry form, tagged for attribution.
  app.get('/ig', (req, res) => res.redirect(302, '/?utm_source=instagram&utm_medium=social&utm_campaign=bio#contact'));

  // A couple's contract, shared as /contract/<code>. They read it and sign it there. Never cached or indexed.
  const contractHeaders = (res) => res.set({
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff'
  });
  app.get(CONTRACT_PAGE, (req, res) => {
    contractHeaders(res);
    res.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    res.sendFile(path.join(ROOT, 'contract', 'index.html'));
  });
  // A couple back from paying: Stripe is asked whether the session was paid, so the page can say so at once.
  const confirmCheckout = async (session) => {
    if (!payments.enabled || session.payment_status !== 'paid' || !session.metadata || !session.metadata.payment_id) return;
    await store.markPaidOnline(session.metadata.payment_id, { session: session.id, amountCents: session.amount_total });
  };
  const paymentsFor = async (token) => {
    const found = await store.contractPayments(token);
    if (!found) return null;
    return {
      can_pay: Boolean(payments.enabled),
      methods: found.methods,
      payments: found.payments.map(({ amount_cents: cents, ...rest }) => rest)
    };
  };

  app.get('/api/contract/:token', async (req, res) => {
    contractHeaders(res);
    if (!store) return res.status(404).json({ error: 'Not found.' });
    try {
      if (req.query.session && payments.enabled) {
        try {
          const session = await payments.session(String(req.query.session));
          const found = await store.contractPayments(req.params.token);
          if (found && found.payments.some((p) => p.id === String((session.metadata || {}).payment_id))) await confirmCheckout(session);
        } catch (error) {
          console.error('Checking a card payment failed:', safeMessage(error));
        }
      }
      const contract = await store.contractForClient(req.params.token);
      if (!contract) return res.status(404).json({ error: 'This link isn\u2019t active. Ask Alex for a new one.' });
      res.json({ contract, payments: contract.status === 'signed' ? await paymentsFor(req.params.token) : null });
    } catch (error) {
      console.error('Opening a contract failed:', safeMessage(error));
      res.status(500).json({ error: 'The contract couldn\u2019t be opened. Please try again.' });
    }
  });
  app.post('/api/contract/:token/sign', createSubmissionLimiter(), express.json({ limit: '512kb' }), async (req, res) => {
    contractHeaders(res);
    if (!store) return res.status(404).json({ error: 'Not found.' });
    const body = req.body || {};
    try {
      const result = await store.signContract(req.params.token, {
        name: body.name, signature: body.signature, address: body.address, phone: body.phone, agree: body.agree,
        ip: req.ip || '', agent: String(req.get('user-agent') || '')
      });
      if (!result) return res.status(404).json({ error: 'This link isn\u2019t active. Ask Alex for a new one.' });
      if (result.error) return res.status(result.status || 400).json({ error: result.error });
      res.json(result);
    } catch (error) {
      console.error('Signing a contract failed:', safeMessage(error));
      res.status(500).json({ error: 'The signature couldn\u2019t be saved. Please try again.' });
    }
  });

  // Paying a scheduled payment by card: Stripe Checkout for that payment's amount, back to the contract page after.
  app.post('/api/contract/:token/pay', createSubmissionLimiter(), express.json({ limit: '4kb' }), async (req, res) => {
    contractHeaders(res);
    if (!store || !payments.enabled) return res.status(404).json({ error: 'Card payments aren\u2019t set up.' });
    try {
      const found = await store.contractPayments(req.params.token);
      if (!found) return res.status(404).json({ error: 'This link isn\u2019t active.' });
      const payment = found.payments.find((p) => p.id === String((req.body || {}).payment_id || ''));
      if (!payment) return res.status(404).json({ error: 'Unknown payment.' });
      if (payment.paid) return res.status(409).json({ error: 'That one is paid already. Thank you!' });
      const origin = (env.PUBLIC_ORIGIN || `https://${req.hostname}`).replace(/\/$/, '');
      const page = `${origin}/contract/${req.params.token}`;
      const when = found.event_date ? new Date(`${found.event_date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '';
      const session = await payments.createCheckout({
        amountCents: payment.amount_cents,
        name: `${payment.label} \u00b7 Alex Claudio Photography`,
        description: [found.names, when].filter(Boolean).join(', '),
        email: found.email,
        successUrl: `${page}?session={CHECKOUT_SESSION_ID}`,
        cancelUrl: page,
        metadata: { payment_id: payment.id, inquiry_id: found.inquiry_id },
        idempotency: `pay-${payment.id}-${Math.floor(Date.now() / 600000)}`
      });
      res.json({ url: session.url });
    } catch (error) {
      console.error('Starting a card payment failed:', safeMessage(error));
      res.status(error.status || 500).json({ error: error.status ? error.message : 'Card payments aren\u2019t working right now. Please try again.' });
    }
  });

  // Stripe tells the site about finished payments here, even if the couple closed the page after paying.
  app.post('/api/stripe/webhook', express.raw({ type: () => true, limit: '256kb' }), async (req, res) => {
    if (!store || !payments.enabled) return res.status(404).end();
    const event = payments.verifyWebhook(req.body, req.get('stripe-signature'));
    if (!event) return res.status(400).json({ error: 'Invalid signature.' });
    try {
      if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) await confirmCheckout(event.data.object);
      res.json({ received: true });
    } catch (error) {
      console.error('A Stripe webhook failed:', safeMessage(error));
      res.status(500).json({ error: 'Not processed.' });
    }
  });

  // The couple's own page, /couple/<code>: their day, contract, payments, questionnaire and gallery.
  app.get(COUPLE_PAGE, (req, res) => {
    contractHeaders(res);
    res.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    res.sendFile(path.join(ROOT, 'portal', 'index.html'));
  });
  app.get('/api/couple/:token', async (req, res) => {
    contractHeaders(res);
    if (!store) return res.status(404).json({ error: 'Not found.' });
    try {
      const portal = await store.portalForCouple(req.params.token);
      if (!portal) return res.status(404).json({ error: 'This link isn\u2019t active. Ask Alex for a new one.' });
      const { inquiry_id: inquiryId, gallery_slug: slug, ...shown } = portal;
      res.json({
        ...shown,
        gallery: slug && portal.delivered ? { url: `/gallery/${slug}` } : null,
        can_pay: Boolean(payments.enabled && portal.contract && portal.contract.status === 'signed')
      });
    } catch (error) {
      console.error('Opening a couple page failed:', safeMessage(error));
      res.status(500).json({ error: 'This page couldn\u2019t be opened. Please try again.' });
    }
  });
  app.put('/api/couple/:token/questionnaire', createSubmissionLimiter(), express.json({ limit: '64kb' }), async (req, res) => {
    contractHeaders(res);
    if (!store) return res.status(404).json({ error: 'Not found.' });
    const body = req.body || {};
    if (!body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) return res.status(400).json({ error: 'Invalid request.' });
    try {
      const result = await store.saveQuestionnaire(req.params.token, body.answers, body.send === true);
      if (!result) return res.status(404).json({ error: 'This link isn\u2019t active.' });
      if (result.error) return res.status(400).json(result);
      res.json(result);
    } catch (error) {
      console.error('Saving a questionnaire failed:', safeMessage(error));
      res.status(500).json({ error: 'Your answers couldn\u2019t be saved. Please try again.' });
    }
  });

  // Client galleries shared as /gallery/<code>; the page reads the code from its own path.
  app.get(GALLERY_SLUG, (req, res) => {
    res.set('Cache-Control', 'public, max-age=0, must-revalidate');
    res.sendFile(path.join(ROOT, 'gallery', 'index.html'));
  });

  app.use((req, res, next) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.originalUrl, 'http://localhost').pathname);
    } catch (error) {
      return res.status(400).type('text').send('Invalid path');
    }
    const segments = pathname.split('/').filter(Boolean);
    if (PRIVATE_PATHS.has(segments[0]) || PRIVATE_FILES.has(segments[0])) {
      return res.status(404).type('text').send('Not found');
    }
    next();
  });

  app.use((req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) return next();
    const queryAt = req.originalUrl.indexOf('?');
    const pathname = queryAt < 0 ? req.originalUrl : req.originalUrl.slice(0, queryAt);
    const query = queryAt < 0 ? '' : req.originalUrl.slice(queryAt);
    const candidate = pathname.replace(/\/index(?:\.html)?$/, '/');
    const canonicalPath = PUBLIC_PAGES.has(candidate) ? candidate
      : PUBLIC_PAGES.has(`${candidate}/`) ? `${candidate}/` : pathname;
    if (req.hostname === 'www.alex-claudio.com') {
      return res.redirect(301, `https://alex-claudio.com${canonicalPath}${query}`);
    }
    if (canonicalPath !== pathname) return res.redirect(301, `${canonicalPath}${query}`);
    next();
  });

  // The private studio dashboard: sign-in, inquiries, calendar and older records.
  const intake = createIntake(store, env, options.salesFetch);
  app.locals.intake = intake;
  installIntake(app, store, env);
  app.use('/admin', createAdminRouter({ store, env, assistant, mailer: options.mailer, intake }));

  // A couple's own proposal page, /for/<couple>/, is shared by link only: never indexed, and the address isn't
  // passed on to the sites it links to.
  app.use('/for', (req, res, next) => {
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' });
    next();
  });

  // Couple pages that moved to a new address. The part after # (their saved choices) stays with the browser.
  const movedProposals = { '/for/andrew-and-mylaina-mqkl8': '/for/andrew-and-mylaina-investment/' };
  app.get(Object.keys(movedProposals).flatMap((from) => [from, `${from}/`]), (req, res) => {
    const queryAt = req.originalUrl.indexOf('?');
    const query = queryAt < 0 ? '' : req.originalUrl.slice(queryAt);
    res.redirect(301, movedProposals[req.path.replace(/\/$/, '')] + query);
  });

  app.use(express.static(ROOT, {
    dotfiles: 'ignore',
    extensions: ['html'],
    index: 'index.html',
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html') || ['robots.txt', 'sitemap.xml'].includes(path.basename(filePath))) {
        res.set('Cache-Control', 'public, max-age=0, must-revalidate');
      } else {
        res.set('Cache-Control', 'public, max-age=604800');
      }
    }
  }));

  app.use((req, res) => res.status(404).type('text').send('Not found'));
  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const store = createStore(process.env);
  const app = createApp({ store });
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`Alex Claudio site listening on port ${port}`);
  });
  if (store) {
    store.ready()
      .then(() => {
        console.log('Studio database ready');
        // Only prepare drafts. Customer delivery is an authenticated dashboard action.
        startSales(store, app.locals.intake);
      })
      .catch((error) => console.error('Studio database is not ready yet:', safeMessage(error)));
  }

  // A promise that fails with nobody waiting on it is logged instead of stopping the whole site.
  process.on('unhandledRejection', (error) => console.error('Unhandled promise rejection:', safeMessage(error)));

  // Railway stops the old copy with SIGTERM when a new deploy takes over. Finish the requests in
  // flight, close the studio database, and exit cleanly, so a normal stop isn't logged as a failure.
  let stopping = false;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received, stopping`);
    const force = setTimeout(() => process.exit(0), 10000);
    force.unref();
    server.close(() => {
      Promise.resolve(store && store.close())
        .catch((error) => console.error('Closing the studio database failed:', safeMessage(error)))
        .finally(() => { console.log('Stopped'); process.exit(0); });
    });
    server.closeIdleConnections();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

module.exports = { createApp };
