// Read only a designated Outlook folder. Never ingest the entire mailbox or grant
// the importer an outbound route. Duplicate Graph events are safe to replay.
const { timingSafeEqual, createHash } = require('node:crypto');
const { SOURCES, LOSSES } = require('./sales');
const express = require('express');

function fromOutlook(m) {
  const email = m.from?.emailAddress?.address || '';
  const name = m.from?.emailAddress?.name || '';
  if (m.isDraft || !m.id || !email) return null;
  const subject = m.subject || '';
  const source = /@member\.theknot\.com$/i.test(email)
    ? 'The Knot'
    : /@(?:[\w-]+\.)*weddingwire\.com$/i.test(email)
      ? 'WeddingWire'
      : /@(?:[\w-]+\.)*zola\.com$/i.test(email)
        ? 'Zola'
        : 'Email';
  const relay = source !== 'Email';
  if (!relay && /^(no-?reply|mailer-daemon|postmaster)@/i.test(email)) return null;
  const content = m.body?.contentType?.toLowerCase() === 'text' ? m.body.content : m.bodyPreview;
  const raw = (content || '').trim();
  if (!raw || (relay && !/new message|sent you|inquiry|interested in|request|replied/i.test(subject)))
    return null;
  const alias = m.replyTo?.length === 1 ? m.replyTo[0]?.emailAddress?.address : '';
  // Never address a reply to a shared notifications mailbox.
  const address = source === 'The Knot' || !relay ? email : alias && alias !== email ? alias : '';
  const date = raw.match(/Wedding date:\s*(?:[a-z]{3}\s+)?(\d{1,2}\/\d{1,2}\/\d{4})/i)?.[1] || '';
  const names = relay
    ? subject.match(/([\p{L} .’'-]+?) (?:sent you|replied)/iu)?.[1]?.trim() || 'Check ' + source
    : name;
  return {
    source,
    email: address,
    names: names.slice(0, 300),
    event_date: date,
    message: raw
      .split(/\s+Reply directly to this email|\s+View on WeddingPro/i)[0]
      .trim()
      .slice(0, 5000),
    received_at: m.receivedDateTime,
    external_id: m.internetMessageId || m.id,
    thread_id: m.conversationId
  };
}
function createIntake(store, env, request = fetch) {
  const {
    SALES_GRAPH_TENANT: tenant,
    SALES_GRAPH_CLIENT: client,
    SALES_GRAPH_SECRET: secret,
    SALES_GRAPH_MAILBOX: box,
    SALES_GRAPH_FOLDER: folder
  } = env;
  const enabled = !!(tenant && client && secret && box && folder);
  const state = {
    outlook: enabled ? 'Pending' : 'Not connected',
    relay: (env.SALES_INTAKE_KEY || '').length >= 32,
    lastSync: null
  };
  let running;
  async function sync() {
    if (!enabled) return;
    if (running) return running;
    running = (async () => {
      const get = async (url, options) => {
        const r = await request(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) });
        if (!r.ok) throw new Error('Mailbox unavailable');
        return r.json();
      };
      try {
        const token = await get(
          'https://login.microsoftonline.com/' + encodeURIComponent(tenant) + '/oauth2/v2.0/token',
          {
            method: 'POST',
            body: new URLSearchParams({
              grant_type: 'client_credentials',
              client_id: client,
              client_secret: secret,
              scope: 'https://graph.microsoft.com/.default'
            })
          }
        );
        if (!token.access_token) throw new Error('Check connection');
        const since = await store.salesCursor();
        const end = new Date().toISOString();
        const query = new URLSearchParams({
          $top: '30',
          $orderby: 'receivedDateTime asc',
          $filter: 'receivedDateTime ge ' + since + ' and receivedDateTime le ' + end,
          $select:
            'id,from,subject,body,bodyPreview,replyTo,receivedDateTime,conversationId,internetMessageId,isDraft'
        });
        let next =
          'https://graph.microsoft.com/v1.0/users/' +
          encodeURIComponent(box) +
          '/mailFolders/' +
          encodeURIComponent(folder) +
          '/messages?' +
          query;
        while (next) {
          if (new URL(next).origin !== 'https://graph.microsoft.com') throw new Error('Invalid page');
          const page = await get(next, {
            headers: {
              Authorization: 'Bearer ' + token.access_token,
              Prefer: 'outlook.body-content-type="text"'
            }
          });
          const messages = page.value
            .map(fromOutlook)
            .filter((m) => m && m.message && m.email.toLowerCase() !== box.toLowerCase());
          if (messages.length) await store.importSales(messages);
          next = page['@odata.nextLink'];
        }
        await store.setSalesCursor(end);
        state.lastSync = end;
        state.outlook = 'Connected';
      } catch {
        state.outlook = 'Check connection';
      }
    })().finally(() => {
      running = null;
    });
    return running;
  }
  return { state, sync };
}
function installIntake(app, store, env) {
  // Server-to-server only. Never trust external status, approval or pricing fields.
  const key = env.SALES_INTAKE_KEY;
  if (!store || !key || key.length < 32) return;
  const digest = (s) => createHash('sha256').update(s).digest();
  app.post(
    '/api/studio-inbound',
    (req, res, next) => {
      if (!timingSafeEqual(digest(req.get('authorization') || ''), digest('Bearer ' + key)))
        return res.sendStatus(401);
      next();
    },
    express.json({ limit: '32kb' }),
    async (req, res) => {
      if (!req.body || typeof req.body.external_id !== 'string' || !req.body.external_id.trim())
        return res.sendStatus(400);
      try {
        const [result] = await store.importSales([req.body]);
        res.json({ result: result.result });
      } catch (e) {
        res.sendStatus(e.salesError ? 400 : 503);
      }
    }
  );
}
function mountSales(api, { store, mail, intake }) {
  const handle = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e.salesError) return res.status(e.status).json({ error: e.message });
      next(e);
    }
  };
  api.get(
    '/sales',
    handle(async (req, res) => {
      const rows = await store.salesQueue();
      res.json({
        rows,
        sources: SOURCES,
        losses: LOSSES,
        connections: intake.state,
        sending: { ready: mail.ready, from: mail.from, reason: mail.reason }
      });
    })
  );
  api.post(
    '/sales/import',
    handle(async (req, res) =>
      res.json({ results: await store.importSales(req.body?.entries, { historical: true }) })
    )
  );
  api.post(
    '/sales/sync',
    handle(async (req, res) => {
      await intake.sync();
      res.json(intake.state);
    })
  );
  api.post(
    '/sales/:id/:action',
    handle(async (req, res) => {
      if (!/^[1-9]\d{0,14}$/.test(req.params.id)) return res.sendStatus(404);
      const send = req.params.action === 'approve';
      if (send && !mail.ready) return res.status(409).json({ error: mail.reason });
      if ((send || req.params.action === 'handoff') && intake.state.outlook !== 'Not connected') {
        await intake.sync();
        if (intake.state.outlook !== 'Connected')
          return res.status(409).json({ error: 'Check the Outlook connection before sending.' });
      }
      const claimed = await store.salesAction(req.params.id, req.params.action, req.body || {});
      if (req.params.action === 'handoff') return res.json(claimed);
      if (send) {
        try {
          await mail.send(claimed);
        } catch {
          await store.salesResult(claimed.idempotencyKey, false);
          return res.status(502).json({ error: 'Delivery is unconfirmed. Check Resend before trying again.' });
        }
        await store.salesResult(claimed.idempotencyKey, true);
      }
      res.json({ ok: true });
    })
  );
}
function startSales(store, intake) {
  let busy = false;
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      await intake.sync();
      await store.salesQueue();
    } catch {
      console.error('Sales inbox refresh failed. Check the studio database.');
    } finally {
      busy = false;
    }
  }
  refresh();
  const timer = setInterval(refresh, 5 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
module.exports = { startSales, createIntake, installIntake, mountSales, fromOutlook };
