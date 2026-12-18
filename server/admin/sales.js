// Sales lives alongside projects in studio.sqlite. No network operations occur here.
// A draft is never a job to send. Only an authenticated, versioned approval can claim it.
const { randomUUID, createHash } = require('node:crypto');
const { logActivity, addDays, parseTags } = require('./work');
const { localDay } = require('./analytics');
const { parseWeddingDate } = require('./dates');
const { pricePackage, money } = require('../guide');
const { greeting } = require('./reminders');

const REQUEST_STOP =
  /\b(unsubscribe|do not contact|don’t contact|don't contact|stop (emailing|contacting)|remove me)\b|^stop[.! ]*$/im;
function contactStopped(db, row) {
  const email = row.email.trim().toLowerCase();
  return (
    !!db
      .prepare('SELECT 1 FROM sales_optouts WHERE address_hash IN (?,?)')
      .get(hash(email), hash('lead:' + row.id)) ||
    REQUEST_STOP.test(row.message) ||
    parseTags(row.tags).some((t) => /^(do not contact|unsubscribe|opted out|no contact)$/i.test(t))
  );
}
const ADDRESS = /^[a-z0-9._+'%-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const SOURCES = [
  'Website',
  'The Knot',
  'WeddingWire',
  'Zola',
  'Instagram',
  'Facebook',
  'Google',
  'Referral',
  'Wedding show',
  'Email',
  'Other'
];
const LOSSES = [
  'Date unavailable',
  'Budget',
  'Style',
  'Chose another photographer',
  'No response',
  'Cancelled',
  'Other'
];
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function reject(message, status = 409) {
  throw Object.assign(new Error(message), { salesError: true, status });
}
function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
function migrateSales(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sales (
      inquiry_id INTEGER PRIMARY KEY REFERENCES inquiries(id) ON DELETE CASCADE,
      step INTEGER NOT NULL DEFAULT 0, due TEXT, paused INTEGER NOT NULL DEFAULT 0,
      lost TEXT, called TEXT, quoted TEXT, revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sales_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      inquiry_id INTEGER NOT NULL REFERENCES inquiries(id) ON DELETE CASCADE,
      channel TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL, recipient TEXT NOT NULL,
      subject TEXT NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL, approved_at TEXT,
      context TEXT, delivery_key TEXT UNIQUE
    );
    CREATE INDEX IF NOT EXISTS sales_notes ON notes(inquiry_id,id DESC);
    CREATE INDEX IF NOT EXISTS sales_thread ON sales_messages(inquiry_id,id DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS sales_pending ON sales_messages(inquiry_id)
      WHERE state IN ('draft','sending','uncertain');
    CREATE TABLE IF NOT EXISTS sales_inputs (
      event_hash TEXT PRIMARY KEY, thread_hash TEXT, inquiry_id INTEGER REFERENCES inquiries(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS sales_threads ON sales_inputs(thread_hash);
    CREATE TABLE IF NOT EXISTS sales_optouts (address_hash TEXT PRIMARY KEY);
    CREATE INDEX IF NOT EXISTS inquiries_by_email ON inquiries(lower(trim(email)));
    CREATE TRIGGER IF NOT EXISTS sales_protect_delivery BEFORE DELETE ON inquiries
      WHEN EXISTS(SELECT 1 FROM sales_messages WHERE inquiry_id=OLD.id AND state IN ('sending','uncertain'))
      BEGIN SELECT RAISE(ABORT,'Check pending delivery first'); END;
    CREATE TRIGGER IF NOT EXISTS sales_status AFTER UPDATE OF status ON inquiries WHEN NEW.status<>OLD.status
      BEGIN
        UPDATE sales SET revision=revision+1, step=CASE WHEN NEW.status='replied' THEN 1 ELSE 0 END,
          due=NULL,
          lost=CASE WHEN NEW.status='not_booked' THEN lost END WHERE inquiry_id=NEW.id;
        DELETE FROM sales_messages WHERE inquiry_id=NEW.id AND state='draft';
      END;
  `);
}
function text(value, limit = 300) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > limit) reject('Check the field length and format.', 400);
  return value.trim();
}
function compose(row, step, incoming, assistant) {
  const name = row.names.replace(/[\r\n]/g, ' ');
  const hi = greeting(name) + ',';
  const place = row.location ? ' at ' + row.location.replace(/[\r\n]/g, ' ') : '';
  const portraits =
    /\bportraits? only\b|\b(?:just|only) (?:wanting a photographer for |looking for )?(?:couple and family photos|(?:family |couple )?portraits?)\b|\bportrait session\b/i.test(
      row.message
    );
  const event = /corporate|celebration/i.test(row.service);
  const topic = portraits ? 'portrait session' : event ? 'event' : 'wedding';
  const subject = ('Your ' + topic + ' photography' + place).slice(0, 190);
  let lines;
  if (step === 1) {
    if (portraits)
      lines = [
        'Would you like to go over a location and timing for your family portraits? I can work out travel once I know where you plan to meet.'
      ];
    else if (/church|chapel|star of the sea/i.test(row.message + ' ' + row.location))
      lines = [
        'Are you still looking for coverage? I can send examples from a church ceremony and an evening reception so you can see how I photograph both.'
      ];
    else
      lines = [
        'Would it help to see a full gallery from a similar ' +
          topic +
          '? I can also walk you through what would fit into your timeline' +
          place +
          '.'
      ];
  } else if (step === 2) {
    lines = [
      'Are you still looking for a photographer' +
        place +
        '? If you’ve made plans, I’ll leave it here. If you’re still deciding, I’m happy to talk through the timing with you.'
    ];
  } else if (incoming) {
    lines = [
      'Thanks for getting back to me. I’m happy to go over the details with you. Would a short call help, or would you prefer to keep planning here?'
    ];
  } else if (assistant && !row.guide && !row.price_cents) {
    return { subject: assistant.subject.replace(/[\r\n]/g, ' ').slice(0, 200), body: assistant.body };
  } else {
    const rawHours = row.hours
      .trim()
      .toLowerCase()
      .replace(/\s*(hours?|hrs?)$/, '');
    const hours =
      Number(rawHours) || { six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 }[rawHours];
    const micro = /micro wedding/i.test(row.service);
    const choice = hours >= 6 && hours <= 12 ? hours : 6;
    let offer = '';
    if (row.price_cents || row.guide)
      offer = 'I’ll go over the details with you so the coverage fits your plans.';
    else if (portraits) offer = 'I can put together a portrait option around the people you’d like included.';
    else if (event)
      offer = 'Event photography starts at $600 for two hours with me, plus $300 for each additional hour.';
    else if (micro || (hours > 0 && hours < 6))
      offer = 'For a shorter wedding, I can check whether a custom coverage window fits your date.';
    else {
      const price = pricePackage({ hours: choice, second: false, session: false, album: '' }).total;
      offer =
        'For ' +
        choice +
        ' hours with me as your photographer, coverage starts at ' +
        money(price) +
        ' before tax and any travel.';
    }
    const details = [row.message, row.care].join(' ');
    const idea = event
      ? ''
      : /first look/i.test(details)
        ? 'I’d plan the first look before guests arrive so you have a little time together.'
        : /church|chapel/i.test(details)
          ? 'I can show you how I photograph a ceremony in low light.'
          : /family|parents/i.test(details)
            ? 'I’d plan a short family portrait list so you have more time with your guests.'
            : /dance|party/i.test(details)
              ? 'I’d leave room at the end for dancing once everyone is on the floor.'
              : '';
    lines = [
      'Thanks for reaching out about your ' + topic + place + '. ' + offer,
      idea,
      !row.wedding_date
        ? 'What date are you considering?'
        : !row.location
          ? 'Where are you planning to celebrate?'
          : event || portraits
            ? 'What time would you like me to start?'
            : 'What time is your ceremony? I can suggest a start and finish that leave room for the moments you care about.'
    ];
  }
  return { subject, body: [hi, ...lines, 'Alex'].filter(Boolean).join('\n\n') };
}
const rowsSql = `SELECT i.id,i.names,i.email,i.created_at,i.updated_at,i.status,i.source,i.form_name,
 i.message,i.location,i.hours,i.care,i.wedding_date,i.event_date,i.paid_cents,i.price_cents,i.tags,
 json_extract(CASE WHEN json_valid(i.fields) THEN i.fields ELSE '{}' END,'$.collection') service,
 s.step,s.due,s.paused,s.lost,s.quoted,s.called,s.revision,
 (SELECT body FROM notes WHERE inquiry_id=i.id AND body LIKE 'Prior reply · %' ORDER BY id DESC LIMIT 1) prior,
 g.sent_at package_at,g.updated_at guide_update,
 g.inquiry_id guide,
 EXISTS(SELECT 1 FROM contracts c WHERE c.inquiry_id=i.id AND c.status='signed') signed,
 EXISTS(SELECT 1 FROM contracts c WHERE c.inquiry_id=i.id AND c.status='sent') contract_out,
 EXISTS(SELECT 1 FROM payments p WHERE p.inquiry_id=i.id AND p.paid_at IS NOT NULL AND p.amount_cents>0) paid,
 EXISTS(SELECT 1 FROM inquiries b WHERE b.id<>i.id AND b.wedding_date=i.wedding_date AND b.status='booked') clash
 FROM inquiries i JOIN sales s ON s.inquiry_id=i.id LEFT JOIN guide_links g ON g.inquiry_id=i.id`;
function salesMethods({ use, timeZone }) {
  const day = (at) => localDay(timeZone, Number.isFinite(+new Date(at)) ? new Date(at) : new Date());
  function seed(db) {
    db.exec(`INSERT OR IGNORE INTO sales(inquiry_id,step,paused)
      SELECT id,CASE WHEN status='replied' THEN 1 ELSE 0 END,
      CASE WHEN status='replied' OR form_name='earlier-dashboard' OR source='Pricing link' THEN 1 ELSE 0 END FROM inquiries`);
  }
  const timeline = (db, id) =>
    db.prepare('SELECT * FROM sales_messages WHERE inquiry_id=? ORDER BY id DESC').all(id);
  function inspect(db, row, now, generate = true) {
    const today = day(now);
    const channel =
      row.source || { contact: 'Website', 'wedding-show-lead': 'Wedding show' }[row.form_name] || 'Other';
    const messages = timeline(db, row.id);
    let pending = messages.find((m) => ['draft', 'sending', 'uncertain'].includes(m.state));
    const last = messages.find((m) => ['received', 'sent', 'logged'].includes(m.state));
    const paid = !!row.paid || row.paid_cents > 0;
    const stopped = contactStopped(db, row);
    const reason = stopped
      ? 'Do not contact'
      : row.status === 'not_booked'
        ? 'Closed'
        : row.status === 'booked'
          ? 'Booked'
          : row.signed
            ? 'Signed'
            : paid
              ? 'Payment received'
              : row.contract_out
                ? 'Contract sent'
                : row.wedding_date && row.wedding_date <= today
                  ? 'Event today or past'
                  : row.clash
                    ? 'Date booked'
                    : row.step >= 3
                      ? 'Sequence complete'
                      : row.paused
                        ? 'Paused'
                        : null;
    let due = row.due || day(last?.at || row.created_at);
    if (!row.due && row.step === 1 && !row.paused && row.status === 'replied') {
      due = addDays(day(row.updated_at), 2);
      db.prepare('UPDATE sales SET due=? WHERE inquiry_id=?').run(due, row.id);
      row.due = due;
    }
    const kind = ['First reply', 'First follow-up', 'Final follow-up'][row.step] || '';
    const context = hash([
      row.id,
      row.email,
      channel,
      row.names,
      row.wedding_date,
      row.event_date,
      row.location,
      row.service,
      row.message,
      row.hours,
      row.care,
      row.price_cents,
      row.status,
      row.guide,
      row.package_at,
      row.step,
      last?.id
    ]);
    if (pending?.state === 'draft' && (pending.context !== context || (reason && reason !== 'Paused'))) {
      db.prepare('DELETE FROM sales_messages WHERE id=?').run(pending.id);
      pending = null;
    }
    if (!pending && !reason && due <= today && generate) {
      const assistant = db
        .prepare(
          'SELECT subject,body FROM drafts WHERE inquiry_id=? AND discarded_at IS NULL ORDER BY id DESC LIMIT 1'
        )
        .get(row.id);
      const copy = compose(
        row,
        row.step,
        last?.state === 'received' &&
          (messages.some((m) => ['sent', 'logged', 'history'].includes(m.state)) ||
            last.channel === 'Guide' ||
            row.form_name !== 'inbox' ||
            messages.filter((m) => m.state === 'received').length > 1),
        assistant
      );
      pending = db
        .prepare(
          `INSERT INTO sales_messages(inquiry_id,channel,kind,state,recipient,subject,body,at,context)
        VALUES(?,?,?,'draft',?,?,?,?,?) RETURNING *`
        )
        .get(row.id, channel, kind, row.email, copy.subject, copy.body, now, context);
    }
    const queued = pending?.state === 'draft' && !reason && due <= today;
    const review = pending && pending.state !== 'draft';
    if (!queued && !review) pending = null;
    const stage = review
      ? 'check'
      : reason
        ? reason === 'Paused'
          ? 'paused'
          : 'closed'
        : queued
          ? row.step
            ? 'follow'
            : 'reply'
          : 'waiting';
    const version = hash([
      context,
      row.revision,
      row.due,
      reason,
      pending?.id,
      pending?.state,
      pending?.subject,
      pending?.body
    ]);
    return {
      id: String(row.id),
      names: row.names,
      email: row.email,
      source: channel,
      service: row.service || 'Wedding',
      date: row.wedding_date,
      dateText: row.event_date,
      place: row.location,
      hours: row.hours,
      care: row.care,
      message: row.message,
      price: row.price_cents === null ? null : row.price_cents / 100,
      created: row.created_at,
      status: row.status,
      prior: row.prior,
      called: row.called,
      quoted: row.quoted,
      lost: row.lost,
      paid,
      signed: !!row.signed,
      clash: !!row.clash,
      stage,
      reason,
      stopped,
      due,
      kind,
      version,
      pending,
      history: messages.filter((m) => ['sent', 'logged', 'received', 'failed', 'history'].includes(m.state)),
      canEmail: ADDRESS.test(row.email) && !/^no-?reply@/i.test(row.email),
      last: last?.at || row.created_at
    };
  }
  function all(db, now) {
    seed(db);
    // If the process died during a handoff the operator must resolve it. Never blindly retry.
    db.prepare("UPDATE sales_messages SET state='uncertain' WHERE state='sending' AND approved_at<?").run(
      new Date(Date.parse(now) - 120000).toISOString()
    );
    return db
      .prepare(rowsSql + ' ORDER BY i.created_at DESC,i.id DESC')
      .all()
      .map((row) => inspect(db, row, now));
  }
  const change = (db, id, sql, ...values) =>
    db.prepare('UPDATE sales SET revision=revision+1,' + sql + ' WHERE inquiry_id=?').run(...values, id);
  function suppress(db, row) {
    const insert = db.prepare('INSERT OR IGNORE INTO sales_optouts VALUES(?)');
    insert.run(hash('lead:' + row.id));
    if (row.email.trim()) insert.run(hash(row.email.trim().toLowerCase()));
  }
  function contact(db, id, body, channel, at, received) {
    const prior = db.prepare('SELECT paused,step FROM sales WHERE inquiry_id=?').get(id);
    const step = received ? 0 : Math.min(3, prior.step + 1);
    const row = db.prepare('SELECT * FROM inquiries WHERE id=?').get(id);
    const stop = received && REQUEST_STOP.test(body);
    if (stop) suppress(db, row);
    db.prepare("DELETE FROM sales_messages WHERE inquiry_id=? AND state='draft'").run(id);
    db.prepare(
      `INSERT INTO sales_messages(inquiry_id,channel,kind,state,recipient,subject,body,at)
      VALUES(?,?,?,?,?,'',?,?)`
    ).run(
      id,
      channel,
      received ? 'Client reply' : 'Replied elsewhere',
      received ? 'received' : 'logged',
      row.email,
      body,
      at
    );
    if (['new', 'replied'].includes(row.status)) {
      db.prepare('UPDATE inquiries SET status=?,updated_at=? WHERE id=?').run(
        received ? 'new' : 'replied',
        at,
        id
      );
      change(
        db,
        id,
        'step=?,due=?,paused=?',
        step,
        received ? day(at) : step === 3 ? null : addDays(day(at), step === 1 ? 2 : 5),
        stop ? 1 : prior.paused
      );
      db.prepare('UPDATE drafts SET discarded_at=? WHERE inquiry_id=? AND discarded_at IS NULL').run(at, id);
    }
    logActivity(db, {
      inquiryId: id,
      kind: 'sales',
      summary: stop
        ? 'Contact stopped by request'
        : received
          ? 'Client replied via ' + channel
          : 'Logged a reply via ' + channel
    });
  }
  function finish(db, msg, ok, now) {
    const id = msg.inquiry_id;
    db.prepare('UPDATE sales_messages SET state=?,at=? WHERE id=?').run(ok ? 'sent' : 'failed', now, msg.id);
    const newer = db
      .prepare("SELECT 1 FROM sales_messages WHERE inquiry_id=? AND id>? AND state='received'")
      .get(id, msg.id);
    if (ok && !newer) {
      const step = msg.kind === 'First reply' ? 1 : msg.kind === 'First follow-up' ? 2 : 3;
      db.prepare("UPDATE inquiries SET status='replied',updated_at=? WHERE id=? AND status='new'").run(now, id);
      change(db, id, 'step=?,due=?', step, step === 3 ? null : addDays(day(now), step === 1 ? 2 : 5));
      db.prepare('UPDATE drafts SET discarded_at=? WHERE inquiry_id=? AND discarded_at IS NULL').run(now, id);
    }
    logActivity(db, {
      inquiryId: id,
      kind: 'sales',
      summary: ok
        ? 'Sent ' + msg.kind.toLowerCase() + ' to ' + msg.recipient
        : 'Delivery checked and marked unsent'
    });
  }
  return {
    // A repeat form submission with the same email and exact date is a reply.
    recordWebReply: (email, date, body, source) =>
      use((db) =>
        transaction(db, () => {
          if (!email || !date || !body) return null;
          const matches = db
            .prepare(
              "SELECT id FROM inquiries WHERE lower(trim(email))=? AND wedding_date=? AND status IN ('new','replied')"
            )
            .all(email.trim().toLowerCase(), date);
          if (matches.length !== 1) return null;
          const id = matches[0].id;
          db.prepare('INSERT OR IGNORE INTO sales(inquiry_id) VALUES(?)').run(id);
          const last = db
            .prepare('SELECT body FROM sales_messages WHERE inquiry_id=? ORDER BY id DESC LIMIT 1')
            .get(id);
          if (last?.body !== body) contact(db, id, body, source || 'Website', new Date().toISOString(), true);
          return String(id);
        })
      ),
    salesCursor: () =>
      use((db) => {
        const last = db.prepare("SELECT value FROM studio_settings WHERE name='sales_cursor'").get();
        return new Date(last ? Date.parse(last.value) - 3600000 : Date.now() - 30 * 86400000).toISOString();
      }),
    setSalesCursor: (at) =>
      use((db) =>
        db.prepare("INSERT OR REPLACE INTO studio_settings(name,value) VALUES('sales_cursor',?)").run(at)
      ),
    salesQueue: (now = new Date().toISOString()) => use((db) => transaction(db, () => all(db, now))),
    salesAction: (id, action, data, now = new Date().toISOString()) =>
      use((db) =>
        transaction(db, () => {
          id = Number(id);
          const row = db.prepare(rowsSql + ' WHERE i.id=?').get(id);
          if (!row) reject('Refresh the inbox to see this inquiry.', 404);
          const item = inspect(db, row, now, false);
          if (item.version !== data.version) reject('This conversation changed. Refresh and review it again.');
          const msg = item.pending;
          if (action === 'received' || action === 'logged') {
            const body = text(data.body, 8000);
            if (
              !body ||
              (action === 'logged' && (item.stage === 'check' || item.stopped || item.stage === 'closed'))
            )
              reject('Check the conversation before logging this message.', 400);
            contact(db, id, body, item.source, now, action === 'received');
            return;
          }
          if (item.stage === 'check') {
            if (msg.state !== 'uncertain' || !['delivered', 'unsent'].includes(action) || data.checked !== true)
              reject('Confirm delivery with your email provider first.');
            return finish(db, msg, action === 'delivered', now);
          }
          if (action === 'save' || action === 'approve' || action === 'handoff') {
            if (!msg || msg.state !== 'draft' || item.reason) reject('No eligible draft to review.');
            if (action === 'save') {
              const subject = text(data.subject, 200),
                body = text(data.body, 8000);
              if (!subject || !body || /[\r\n\0]/.test(subject))
                reject('Add a one-line subject and a message.', 400);
              db.prepare('UPDATE sales_messages SET subject=?,body=? WHERE id=?').run(subject, body, msg.id);
              change(db, id, 'paused=0');
              return;
            }
            if (
              data.approve !== true ||
              !item.canEmail ||
              data.to !== msg.recipient ||
              data.subject !== msg.subject ||
              data.body !== msg.body ||
              !msg.body.trim() ||
              !msg.subject.trim() ||
              /[\r\n\0]/.test(msg.subject)
            )
              reject('Approve the exact saved message and recipient.');
            if (action === 'handoff') {
              logActivity(db, {
                inquiryId: id,
                kind: 'sales',
                summary: 'Reviewed draft for manual delivery to ' + msg.recipient
              });
              return { to: msg.recipient, subject: msg.subject, text: msg.body };
            }
            const key = randomUUID();
            db.prepare("UPDATE sales_messages SET state='sending',approved_at=?,delivery_key=? WHERE id=?").run(
              now,
              key,
              msg.id
            );
            logActivity(db, {
              inquiryId: id,
              kind: 'sales',
              summary: 'Approved ' + msg.kind.toLowerCase() + ' for ' + msg.recipient
            });
            return { to: msg.recipient, subject: msg.subject, text: msg.body, idempotencyKey: key };
          }
          if (action === 'optout') {
            suppress(db, row);
            change(db, id, 'paused=1');
          } else if (
            action === 'close' &&
            LOSSES.includes(data.reason) &&
            ['new', 'replied'].includes(row.status) &&
            !item.paid &&
            !item.signed
          ) {
            db.prepare("UPDATE inquiries SET status='not_booked',updated_at=? WHERE id=?").run(now, id);
            change(db, id, 'lost=?', data.reason);
          } else if (action === 'pause') change(db, id, 'paused=1');
          else if (action === 'resume' && item.stage === 'paused') change(db, id, 'paused=0,due=?', day(now));
          else if (action === 'snooze' && msg && [1, 3, 7].includes(data.days))
            change(db, id, 'due=?', addDays(day(now), data.days));
          else if (action === 'called' || action === 'quoted') change(db, id, action + '=?', now);
          else reject('Choose a valid action for this inquiry.', 400);
          logActivity(db, {
            inquiryId: id,
            kind: 'sales',
            summary: {
              optout: 'Do not contact',
              close: 'Closed · ' + data.reason,
              pause: 'Paused sales follow-ups',
              resume: 'Resumed sales drafts',
              snooze: 'Snoozed for ' + data.days + ' days',
              called: 'Call held',
              quoted: 'Quote shared'
            }[action]
          });
        })
      ),
    salesResult: (key, success, now = new Date().toISOString()) =>
      use((db) =>
        transaction(db, () => {
          const msg = db
            .prepare("SELECT * FROM sales_messages WHERE delivery_key=? AND state='sending'")
            .get(key);
          if (!msg) reject('Check the delivery record before proceeding.');
          if (success) finish(db, msg, true, now);
          else {
            db.prepare("UPDATE sales_messages SET state='uncertain' WHERE id=?").run(msg.id);
            logActivity(db, {
              inquiryId: msg.inquiry_id,
              kind: 'sales',
              summary: 'Check email provider before retrying'
            });
          }
        })
      ),
    importSales: (entries, { historical = false } = {}) =>
      use((db) =>
        transaction(db, () => {
          if (!Array.isArray(entries) || !entries.length || entries.length > 100)
            reject('Import 1–100 messages per batch.', 400);
          seed(db);
          return entries.map((entry) => {
            if (!entry || !SOURCES.includes(entry.source)) reject('Choose a supported source.', 400);
            const source = entry.source,
              email = text(entry.email).toLowerCase(),
              names = text(entry.names),
              place = text(entry.location);
            const body = text(entry.message, 5000),
              date = text(entry.event_date, 200),
              wedding = parseWeddingDate(date);
            const external = text(entry.external_id, 1000),
              thread = text(entry.thread_id, 1000);
            if ((!email && !names) || (email && !ADDRESS.test(email)) || !body)
              reject('Include a name or valid email and the message.', 400);
            const at = entry.received_at ? new Date(entry.received_at) : new Date();
            if (!Number.isFinite(+at) || +at > Date.now() + 300000) reject('Check the received date.', 400);
            const stamp = at.toISOString();
            const key = hash([source, external || [names, email, date, body]]);
            const tk = thread ? hash([source, thread, email]) : null;
            const prev = db.prepare('SELECT inquiry_id FROM sales_inputs WHERE event_hash=?').get(key);
            if (prev) return { id: prev.inquiry_id, result: 'duplicate' };
            let id =
              tk &&
              db
                .prepare(
                  'SELECT inquiry_id FROM sales_inputs WHERE thread_hash=? AND inquiry_id IS NOT NULL LIMIT 1'
                )
                .get(tk)?.inquiry_id;
            if (!id && email) {
              const candidates = db
                .prepare('SELECT id,wedding_date FROM inquiries WHERE lower(trim(email))=?')
                .all(email)
                .filter((c) => !wedding || !c.wedding_date || c.wedding_date === wedding);
              if (candidates.length === 1) id = candidates[0].id;
            }
            if (id && wedding) {
              const linked = db.prepare('SELECT wedding_date FROM inquiries WHERE id=?').get(id);
              if (linked.wedding_date && linked.wedding_date !== wedding) id = null;
            }
            const created = !id;
            if (!id) {
              id = Number(
                db
                  .prepare(
                    `INSERT INTO inquiries(form_name,names,email,source,location,event_date,wedding_date,hours,created_at,updated_at)
           VALUES('inbox',?,?,?,?,?,?,?,?,?)`
                  )
                  .run(names, email, source, place, date, wedding, text(entry.hours), stamp, stamp)
                  .lastInsertRowid
              );
              db.prepare('INSERT INTO sales(inquiry_id) VALUES(?)').run(id);
            }
            db.prepare('INSERT INTO sales_inputs VALUES(?,?,?)').run(key, tk, id);
            const latest = db
              .prepare(
                "SELECT max(at) t FROM sales_messages WHERE inquiry_id=? AND state IN ('received','sent','logged')"
              )
              .get(id).t;
            const previous = db
              .prepare('SELECT created_at,updated_at,status FROM inquiries WHERE id=?')
              .get(id);
            const baseline =
              latest || (previous.status === 'replied' ? previous.updated_at : previous.created_at);
            if (!created && (baseline > stamp || (historical && entry.last_reply_on))) {
              // Never let an older sales import restart a live conversation, even in another channel.
              if (REQUEST_STOP.test(body)) suppress(db, { id, email });
              db.prepare(
                "INSERT INTO sales_messages(inquiry_id,channel,kind,state,recipient,subject,body,at) VALUES(?,?,'Earlier message','history',?,'',?,?)"
              ).run(id, source, email, body, stamp);
            } else {
              contact(db, id, body, source, stamp, true);
              if (created) db.prepare('UPDATE inquiries SET message=? WHERE id=?').run(body, id);
              if (created && historical && entry.last_reply_on) {
                const reply = parseWeddingDate(entry.last_reply_on);
                if (!reply || reply < day(stamp) || reply > day(new Date()))
                  reject('Check the historical reply date.', 400);
                // A dated summary is not a delivery receipt. Avoid inventing an exact send time.
                db.prepare("UPDATE inquiries SET status='replied' WHERE id=?").run(id);
                change(db, id, 'step=1,due=?', addDays(reply, 2));
                const note = 'Prior reply · ' + reply + ' · ' + text(entry.reply_summary, 1200);
                db.prepare('INSERT INTO notes(inquiry_id,body) VALUES(?,?)').run(id, note);
                logActivity(db, { inquiryId: id, kind: 'sales', summary: note });
              }
            }
            return { id, result: created ? 'created' : 'linked' };
          });
        })
      )
  };
}
module.exports = { contactStopped, salesMethods, migrateSales, SOURCES, LOSSES, hash };
