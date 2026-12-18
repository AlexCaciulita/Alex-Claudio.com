// Loaded before admin.js. Use the same authenticated client, dialogs and DOM helpers.
window.studioSales = function ({
  h,
  api,
  say,
  fail,
  openDetail,
  openEditor,
  fmtDay,
  fmtStamp,
  fmtMoney,
  state
}) {
  const button = (label, onclick, cls = '') => h('button', { type: 'button', class: cls, onclick }, label);
  const tag = (label, cls = '') => h('span', { class: 'sales-tag ' + cls }, label);
  const sub = (label) => h('p', { class: 'sales-kicker' }, label);
  const label = (name, field) => h('label', {}, name, field);
  const title = (row) => row.names || row.email || 'Unnamed inquiry';
  const statuses = {
    reply: 'Reply needed',
    follow: 'Follow up',
    waiting: 'Scheduled',
    check: 'Check delivery',
    paused: 'Paused',
    closed: 'Closed'
  };
  const rank = { check: 0, reply: 1, follow: 2, waiting: 3, paused: 4, closed: 5 };
  const dateText = (row) => (row.date ? fmtDay(row.date) : row.dateText || 'Date undecided');
  const stageName = (r) => (r.stage === 'check' ? statuses.check : r.reason || statuses[r.stage]);

  function summary(rows) {
    const bySource = new Map();
    for (const r of rows) {
      if (!bySource.has(r.source)) bySource.set(r.source, [0, 0, 0, 0, 0]);
      const group = bySource.get(r.source);
      [true, r.called, r.quoted, r.signed, r.signed && r.paid].forEach((v, i) => {
        if (v) group[i]++;
      });
    }
    const cell = (name, n) => h('td', { 'data-label': name }, n);
    const fields = ['Source', 'Inquiries', 'Calls', 'Quotes', 'Signed', 'Signed & paid'];
    return h(
      'details',
      { class: 'sales-summary' },
      h('summary', {}, 'Results by source'),
      h(
        'div',
        { class: 'sales-scroll' },
        h(
          'table',
          { class: 'list' },
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              fields.map((k) => h('th', {}, k))
            )
          ),
          h(
            'tbody',
            {},
            [...bySource]
              .sort((a, b) => b[1][0] - a[1][0])
              .map(([key, v]) =>
                h(
                  'tr',
                  {},
                  [key, ...v].map((n, i) => cell(fields[i], n))
                )
              )
          )
        )
      ),
      h(
        'p',
        { class: 'small' },
        'All studio records. Calls and quotes are logged by hand. Signed and paid requires a signed studio contract and a recorded payment.'
      )
    );
  }
  function modal(name, content) {
    const d = h(
      'dialog',
      { class: 'sheet sales-dialog', 'aria-label': name },
      h(
        'div',
        { class: 'sheet-head' },
        h('h2', {}, name),
        button('Close', () => d.close(), 'quiet')
      ),
      content
    );
    document.body.append(d);
    d.addEventListener('close', () => d.remove(), { once: true });
    d.showModal();
    return d;
  }
  return function renderSales(root, live) {
    let result,
      selected = location.hash.match(/^#sales\/(\d+)$/)?.[1],
      filter = selected ? 'all' : location.hash.match(/^#sales\/(reply|follow|waiting)$/)?.[1] || 'open',
      source = '',
      term = '',
      seq = 0,
      dirty = false,
      busy = false;
    const head = h('div', { class: 'sales-top' });
    const stats = h('div', { class: 'sales-stats' });
    const toolbar = h('div', { class: 'sales-tools' });
    const queue = h('div', { class: 'sales-list', 'aria-label': 'Inquiries' });
    const pane = h('section', { class: 'sales-pane', 'aria-label': 'Selected inquiry' });
    const bottom = h('div');
    const warn = h('p', { class: 'error-text', role: 'alert' });
    root.append(head, stats, toolbar, warn, h('div', { class: 'sales-split' }, queue, pane), bottom);
    const changesOk = () => !dirty || window.confirm('Leave without saving this draft?');
    function connect() {
      const { outlook, lastSync, relay } = result.connections;
      const hint = h('p', { role: 'status' });
      const area = h('textarea', {
        rows: 6,
        placeholder: 'Paste a JSON array of inquiries or tab-separated rows from a spreadsheet.'
      });
      const file = h('input', { type: 'file', accept: '.json,.tsv,.txt' });
      file.onchange = async () => {
        const chosen = file.files[0];
        if (!chosen) return;
        if (chosen.size > 60000) {
          hint.textContent = 'Choose a file under 60 KB.';
          return;
        }
        area.value = await chosen.text();
      };
      const upload = button(
        'Import inquiries',
        async () => {
          try {
            const raw = area.value.trim();
            if (!raw) return;
            const entries = raw.startsWith('[')
              ? JSON.parse(raw)
              : raw
                  .split(/\r?\n/)
                  .filter(Boolean)
                  .map((line) => {
                    const [source, names, email, event_date, location, message, external_id] = line.split('\t');
                    return { source, names, email, event_date, location, message, external_id };
                  });
            upload.disabled = true;
            const { results } = await api('/sales/import', { method: 'POST', body: { entries } });
            hint.textContent = ['created', 'linked', 'duplicate']
              .map((s) => results.filter((r) => r.result === s).length + ' ' + s)
              .join(' · ');
            area.value = '';
            await load();
          } catch (e) {
            hint.textContent = e.message;
          } finally {
            upload.disabled = false;
          }
        },
        'primary'
      );
      const sync = button('Sync Outlook', async () => {
        sync.disabled = true;
        try {
          const status = await api('/sales/sync', { method: 'POST' });
          hint.textContent = status.outlook;
          await load();
        } catch (e) {
          hint.textContent = e.message;
        } finally {
          sync.disabled = false;
        }
      });
      modal(
        'Inquiry sources',
        h(
          'div',
          { class: 'sales-content' },
          h('h3', {}, 'Website & pricing guide'),
          h('p', {}, 'Connected directly to this studio.'),
          h('h3', {}, 'Outlook · ' + outlook),
          h(
            'p',
            {},
            lastSync
              ? 'Last checked ' + fmtStamp(lastSync)
              : 'Use a dedicated Outlook folder for inquiries, replies and marketplace notifications.'
          ),
          outlook !== 'Not connected'
            ? sync
            : h('p', {}, 'Configure the read-only mailbox connection in the website service.'),
          h('h3', {}, 'Incoming webhook · ' + (relay ? 'Enabled' : 'Not configured')),
          h(
            'p',
            {},
            'Use a connected provider for marketplace or social messages. Until connected, log replies here before approving a follow-up.'
          ),
          h('h3', {}, 'Import messages'),
          h(
            'p',
            {},
            'Paste up to 100 rows without headings. Use tabs between source, names, email, event date, location, message and an optional message ID.'
          ),
          h('p', { class: 'small' }, result.sources.join(' · ')),
          label('Choose a JSON or TSV file', file),
          label('Inbox rows', area),
          upload,
          hint
        )
      );
    }
    async function load(force = false) {
      if (!live() || (dirty && !force)) return;
      const mine = ++seq;
      try {
        const response = await api('/sales');
        if (mine !== seq || !live() || (dirty && !force)) return;
        result = response;
        dirty = false;
        const count = result.rows.filter((r) => ['reply', 'follow', 'check'].includes(r.stage)).length;
        const nav = document.querySelector('nav a[href="#sales"]');
        nav.querySelector('.sales-count')?.remove();
        if (count) nav.append(h('span', { class: 'sales-count' }, count));
        warn.textContent = '';
        result.rows.sort(
          (a, b) =>
            rank[a.stage] - rank[b.stage] ||
            a.due.localeCompare(b.due) ||
            a.last.localeCompare(b.last) ||
            Number(a.id) - Number(b.id)
        );
        head.replaceChildren(
          h('div', {}, sub('Client conversations'), h('h1', {}, 'Sales inbox')),
          h(
            'div',
            { class: 'sales-buttons' },
            button(
              'Sources & import',
              () => {
                if (!dirty) connect();
                else say('Save your draft first.', 'error');
              },
              'quiet'
            ),
            button(
              '+ Add inquiry',
              () => {
                if (changesOk()) {
                  dirty = false;
                  openEditor(null);
                }
              },
              'primary'
            )
          )
        );
        const search = h('input', {
          type: 'search',
          value: term,
          placeholder: 'Search couples, venues or dates',
          'aria-label': 'Search sales inbox'
        });
        search.oninput = () => {
          term = search.value.toLowerCase();
          draw(false);
        };
        const channels = [...new Set(result.rows.map((row) => row.source))].sort();
        const select = h(
          'select',
          { 'aria-label': 'Filter by source' },
          h('option', { value: '' }, 'All sources'),
          channels.map((c) => h('option', { value: c }, c))
        );
        select.value = channels.includes(source) ? source : '';
        source = select.value;
        select.onchange = () => {
          if (!changesOk()) {
            select.value = source;
            return;
          }
          dirty = false;
          source = select.value;
          draw();
        };
        toolbar.replaceChildren(
          search,
          select,
          button(
            'Refresh',
            () => {
              if (changesOk()) load(true);
            },
            'quiet'
          ),
          h('span', { class: 'sales-mode' }, 'Approval required')
        );
        bottom.replaceChildren(summary(result.rows));
        draw();
      } catch (e) {
        warn.textContent = e.message;
      }
    }
    function draw(reset = true) {
      const matches = (r) => !source || r.source === source;
      const options = {
        open: 'Open',
        reply: 'Reply needed',
        follow: 'Follow up',
        waiting: 'Scheduled',
        check: 'Check delivery',
        paused: 'Paused',
        all: 'All records'
      };
      const keep = (r, k) =>
        k === 'all' || (k === 'open' ? r.stage !== 'closed' && r.stage !== 'paused' : r.stage === k);
      stats.replaceChildren(
        ...Object.entries(options)
          .filter(([k]) => k !== 'check' || result.rows.some((r) => r.stage === 'check'))
          .map(([k, name]) => {
            const b = button('', () => {
              if (!changesOk()) return;
              filter = k;
              dirty = false;
              selected = null;
              draw();
            });
            b.setAttribute('aria-pressed', String(k === filter));
            b.append(
              h('span', {}, name),
              h('strong', {}, result.rows.filter((r) => matches(r) && keep(r, k)).length)
            );
            return b;
          })
      );
      const rows = result.rows.filter(
        (r) =>
          matches(r) &&
          keep(r, filter) &&
          [r.names, r.email, r.place, r.date, r.dateText, r.source].join(' ').toLowerCase().includes(term)
      );
      if (!rows.some((r) => r.id === selected) && !dirty) selected = rows[0]?.id;
      const row = result.rows.find((r) => r.id === selected);
      queue.replaceChildren(
        h(
          'div',
          { class: 'sales-list-head' },
          sub(rows.length === 1 ? '1 conversation' : rows.length + ' conversations')
        ),
        ...rows.map((r) => {
          const b = button(
            '',
            () => {
              if (r.id === selected) {
                if (innerWidth < 821) pane.scrollIntoView({ block: 'start' });
                return;
              }
              if (!changesOk()) return;
              dirty = false;
              selected = r.id;
              draw();
              if (innerWidth < 821) pane.scrollIntoView({ block: 'start' });
            },
            'sales-row'
          );
          b.setAttribute('aria-current', String(r.id === selected));
          const initials = title(r)
            .split(/\s+(?:&|and|\+)\s+/i)
            .map((n) => n[0])
            .slice(0, 2)
            .join('')
            .toUpperCase();
          b.append(
            h('span', { class: 'sales-avatar', 'aria-hidden': 'true' }, initials),
            h(
              'span',
              { class: 'sales-info' },
              h('strong', {}, title(r)),
              h('small', {}, r.source + ' · ' + dateText(r)),
              h(
                'span',
                { class: 'sales-bottom' },
                tag(stageName(r), r.stage),
                h(
                  'small',
                  {},
                  r.stage === 'waiting'
                    ? 'Due ' + fmtDay(r.due)
                    : fmtStamp(r.last).split(', ').slice(0, 1).join('')
                )
              )
            )
          );
          return b;
        })
      );
      if (!rows.length) queue.append(h('p', { class: 'empty' }, 'No matching inquiries.'));
      if (!reset && dirty) return;
      if (row) show(row);
      else
        pane.replaceChildren(
          h(
            'div',
            { class: 'sales-empty' },
            sub('Inbox'),
            h('h2', {}, 'Nothing waiting here'),
            h(
              'p',
              {},
              result.rows.length
                ? 'Choose another filter to see more conversations.'
                : 'New website inquiries will appear here. Add an existing conversation or connect another source.'
            ),
            button(
              result.rows.length ? 'View all records' : 'Add inquiry',
              () => {
                if (!result.rows.length) return openEditor(null);
                filter = 'all';
                term = source = '';
                load();
              },
              'primary'
            )
          )
        );
    }
    function show(r) {
      const p = r.pending;
      const err = h('p', { role: 'alert', class: 'error-text' });
      const submit = async (action, data = {}, done) => {
        if (busy) return;
        if (action !== 'save' && dirty && !changesOk()) return;
        busy = true;
        try {
          await api('/sales/' + r.id + '/' + action, { method: 'POST', body: { version: r.version, ...data } });
          dirty = false;
          if (done) done();
          say(
            {
              save: 'Draft saved',
              approve: 'Email sent',
              logged: 'Reply logged',
              received: 'New message recorded',
              snooze: 'Snoozed',
              close: 'Inquiry closed',
              pause: 'Follow-ups paused'
            }[action] || 'Updated'
          );
          await load(true);
        } catch (e) {
          err.textContent = e.message;
          fail(e);
          if (e.status === 502 || action === 'approve') {
            if (done) done();
            await load(true);
            warn.textContent = e.message;
          }
        } finally {
          busy = false;
        }
      };
      const latest = r.history.find((m) => m.state === 'received');
      const lastSent = r.history.find((m) => ['sent', 'logged'].includes(m.state));
      const story = /lord hill farms/i.test(r.place)
        ? ['Lord Hill Farms', '/stories/lord-hill-farms-wedding/']
        : /seabeck/i.test(r.place)
          ? ['Seabeck', '/stories/seabeck-wedding/']
          : null;
      const review = () => {
        const approved = {
          approve: true,
          to: p.recipient,
          subject: p.subject,
          body: p.body,
          version: r.version
        };
        const direct = result.sending.ready;
        const confirm = button(
          'Approve & send',
          () => {
            confirm.disabled = true;
            submit('approve', approved, () => d.close()).finally(() => (confirm.disabled = false));
          },
          'primary'
        );
        const d = modal(
          'Review email',
          h(
            'div',
            { class: 'sales-content' },
            sub(direct ? 'From ' + result.sending.from : 'Send from your own email app'),
            h('p', {}, 'To ' + p.recipient),
            h('h3', {}, p.subject),
            h('p', { class: 'pre sales-proof' }, p.body),
            h(
              'p',
              { class: 'small' },
              direct
                ? 'Check for replies in other channels first. This sends one email now. Each follow-up needs separate approval.'
                : 'Review the draft and send it in your mail app. Then use “I replied elsewhere” to start the follow-up timer.'
            ),
            h(
              'div',
              { class: 'sales-buttons' },
              button('Back to draft', () => d.close()),
              direct
                ? confirm
                : button(
                    'Approve & open mail',
                    async () => {
                      try {
                        const m = await api('/sales/' + r.id + '/handoff', { method: 'POST', body: approved });
                        d.close();
                        location.href =
                          'mailto:' +
                          encodeURIComponent(m.to).replace('%40', '@') +
                          '?subject=' +
                          encodeURIComponent(m.subject) +
                          '&body=' +
                          encodeURIComponent(m.text);
                      } catch (e) {
                        d.close();
                        fail(e);
                        await load(true);
                      }
                    },
                    'primary'
                  )
            )
          )
        );
      };
      const controls = h('div', { class: 'sales-buttons' });
      const log = (received) => {
        const box = h('textarea', { rows: 5, maxlength: 8000, value: received ? '' : p?.body || '' });
        const d = modal(
          received ? 'Log their reply' : 'Log my reply',
          h(
            'div',
            { class: 'sales-content' },
            h(
              'p',
              {},
              received
                ? 'This replaces the current draft and stops any scheduled follow-up.'
                : 'Record only a message you already sent. This advances the follow-up schedule.'
            ),
            label('Message', box),
            button(
              'Save message',
              () => {
                if (!box.value.trim()) {
                  box.focus();
                  return;
                }
                submit(received ? 'received' : 'logged', { body: box.value }, () => d.close());
              },
              'primary'
            )
          )
        );
      };
      const current = h('div', { class: 'sales-current' });
      if (p?.state === 'draft') {
        const subject = h('input', { value: p.subject, maxlength: 200 });
        const body = h('textarea', { rows: 8, value: p.body, maxlength: 8000 });
        const save = button('Save draft', () => submit('save', { subject: subject.value, body: body.value }));
        const reviewBtn = button('Review email →', review, 'primary');
        const copy = button('Copy message', async () => {
          try {
            await navigator.clipboard.writeText(body.value);
            say('Message copied');
          } catch {
            body.focus();
            body.select();
            say('Select Copy to copy your message.');
          }
        });
        function changed() {
          dirty = subject.value !== p.subject || body.value !== p.body;
          save.disabled = !dirty;
          reviewBtn.disabled = dirty || !r.canEmail;
        }
        subject.oninput = body.oninput = changed;
        changed();
        const insertStory = story
          ? button(
              'Add ' + story[0] + ' story',
              () => {
                const url = 'https://alex-claudio.com' + story[1];
                if (body.value.includes(url)) return;
                const sentence = 'Here are some photographs from ' + story[0] + ' · ' + url;
                body.value = body.value.replace(/\n+Alex\s*$/, '') + '\n\n' + sentence + '\n\nAlex';
                changed();
              },
              'link'
            )
          : null;
        current.append(
          h('div', { class: 'sales-line' }, sub(p.kind + ' · Draft'), tag('Needs approval', 'follow')),
          h('p', { class: 'sales-to' }, 'To  ' + (r.email || 'Original channel only')),
          label('Subject', subject),
          label('Message', body),
          insertStory,
          !r.canEmail || !result.sending.ready
            ? h(
                'p',
                { class: 'small' },
                !r.canEmail
                  ? 'No direct address. Copy the message into the original conversation, then log your reply.'
                  : 'Send with your own mail app. Direct studio sending is not configured.'
              )
            : h('p', { class: 'small' }, 'Save changes before reviewing. Nothing sends without your approval.'),
          h('div', { class: 'sales-buttons' }, reviewBtn, save, copy)
        );
        const later = h(
          'select',
          { 'aria-label': 'Snooze duration' },
          [1, 3, 7].map((n) => h('option', { value: n }, n + ' day' + (n === 1 ? '' : 's')))
        );
        controls.append(
          later,
          button('Snooze', () => submit('snooze', { days: Number(later.value) }))
        );
      } else if (r.stage === 'check') {
        current.append(
          h('h3', {}, p.state === 'sending' ? 'Sending approved email…' : 'Check delivery in Resend'),
          h('p', {}, p.recipient + ' · ' + p.subject),
          h('p', { class: 'pre' }, p.body)
        );
        if (p.state === 'uncertain')
          current.append(
            ...['delivered', 'unsent'].map((action) =>
              button(action === 'delivered' ? 'Confirm sent' : 'Confirm unsent', () => {
                if (window.confirm('Did you verify this delivery status with the provider?'))
                  submit(action, { checked: true });
              })
            )
          );
      } else {
        current.append(
          sub('Next step'),
          h('h3', {}, r.reason || r.kind + ' due ' + fmtDay(r.due)),
          h(
            'p',
            {},
            r.stage === 'waiting'
              ? 'A draft will appear for approval on the due date.'
              : r.clash
                ? 'The studio calendar already has a booking on this date. Check the record first.'
                : 'No sales email is scheduled.'
          )
        );
      }
      if (['new', 'replied'].includes(r.status) && !r.stopped && r.stage !== 'check' && !r.signed && !r.paid) {
        controls.append(button('Log their reply', () => log(true)));
        if (r.stage !== 'closed') controls.append(button('I replied elsewhere', () => log(false)));
        if (r.stage === 'paused') controls.append(button('Resume drafts', () => submit('resume')));
        else if (r.stage !== 'closed') controls.append(button('Pause', () => submit('pause')));
        if (!r.called) controls.append(button('Log call', () => submit('called')));
        if (!r.quoted) controls.append(button('Log quote', () => submit('quoted')));
        controls.append(
          button('Close lead', () => {
            const reason = h(
              'select',
              {},
              result.losses.map((t) => h('option', { value: t }, t))
            );
            const d = modal(
              'Close inquiry',
              h(
                'div',
                { class: 'sales-content' },
                label('Reason', reason),
                button(
                  'Move to not booked',
                  () => submit('close', { reason: reason.value }, () => d.close()),
                  'primary'
                )
              )
            );
          }),
          button(
            'Do not contact',
            () => {
              if (window.confirm('Stop studio email to this address across inquiries?')) submit('optout');
            },
            'danger'
          )
        );
      }
      const info = h(
        'div',
        { class: 'sales-content' },
        h(
          'div',
          { class: 'sales-line' },
          sub(r.source + ' · ' + r.service),
          button('Open record', () => openDetail(r.id), 'quiet')
        ),
        h('h2', {}, title(r)),
        h(
          'p',
          {},
          [
            dateText(r),
            r.place,
            r.hours && /^\d+$/.test(r.hours) ? r.hours + ' hours' : r.hours,
            r.price !== null ? fmtMoney(r.price) : null
          ]
            .filter(Boolean)
            .join(' · ')
        ),
        h(
          'div',
          { class: 'sales-badges' },
          r.date ? h('a', { href: '#calendar' }, 'Calendar ↗') : null,
          tag(
            !r.date
              ? 'Date to confirm'
              : r.clash
                ? 'Date booked'
                : r.status === 'booked'
                  ? 'Booked'
                  : 'No booking conflict',
            r.clash ? 'check' : ''
          ),
          r.called ? tag('Call held') : null,
          r.quoted ? tag('Quoted') : null,
          r.signed ? tag('Signed') : null,
          r.paid ? tag('Payment received') : null,
          r.lost ? tag(r.lost) : null
        ),
        h(
          'div',
          { class: 'sales-letter' },
          sub(latest ? 'Latest message · ' + fmtStamp(latest.at) : 'Inquiry · ' + fmtStamp(r.created)),
          h('p', { class: 'pre' }, latest?.body || r.message || r.care || 'No message recorded.'),
          r.care && r.care !== r.message && r.message ? h('p', {}, r.care) : null
        ),
        r.prior ? h('p', { class: 'sales-prior' }, r.prior) : null,
        lastSent
          ? h(
              'details',
              { class: 'previous-email' },
              h('summary', {}, 'Last reply · ' + fmtStamp(lastSent.at)),
              h('p', { class: 'pre' }, lastSent.body)
            )
          : null,
        current,
        err,
        controls,
        h(
          'details',
          { class: 'sales-summary' },
          h('summary', {}, 'Conversation history (' + r.history.length + ')'),
          r.history.map((m) =>
            h(
              'article',
              {},
              sub(m.channel + ' · ' + m.state + ' · ' + fmtStamp(m.at)),
              h('strong', {}, m.subject),
              h('p', { class: 'pre' }, m.body)
            )
          ),
          r.message ? h('p', { class: 'pre' }, 'Original inquiry · ' + r.message) : null
        )
      );
      pane.replaceChildren(info);
    }
    state.refresh = () => load();
    state.leave = changesOk;
    const unload = (e) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', unload);
    state.dispose = () => {
      document.querySelectorAll('.sales-dialog').forEach((d) => d.close());
      window.removeEventListener('beforeunload', unload);
      clearInterval(timer);
    };
    const timer = setInterval(() => {
      if (!live()) clearInterval(timer);
      else if (
        !busy &&
        !dirty &&
        !document.querySelector('dialog[open]') &&
        !document.hidden &&
        !document.activeElement.matches('input,textarea,select,summary') &&
        !root.querySelector('details[open]')
      )
        load();
    }, 60000);
    head.append(h('p', {}, 'Opening your inbox…'));
    load();
  };
};
