(() => {
  'use strict';
  const form = document.getElementById('event-form');
  const status = document.getElementById('response');
  const estimate = document.getElementById('estimate');
  const { collection, hours, names, event_date, email } = form.elements;
  const src = new URLSearchParams(window.location?.search || '').get('utm_source') || '';
  const channel = new Map([['ig','Instagram'],['instagram','Instagram'],['fb','Facebook'],['facebook','Facebook'],['google','Google'],['gbp','Google'],['theknot','The Knot'],['weddingwire','WeddingWire'],['zola','Zola']]).get(src.toLowerCase());
  if (channel) form.elements.source.value = channel;
  if (window.location?.hash === '#micro-weddings') collection.value = 'Micro wedding';
  const send = form.querySelector('button[type="submit"]');
  const emailFallback = 'You can also email contact@alex-claudio.com.';
  const report = (text, error = false) => {
    status.textContent = text;
    status.classList.toggle('error', error);
  };

  // Keep short weddings separate from party and corporate pricing, including when switching services.
  function updateEstimate() {
    const length = hours.value;
    const corporate = collection.value === 'Corporate event';
    const brief = document.getElementById('brief');
    brief.hidden = !corporate;
    brief.textContent = corporate ? 'What time should I arrive? Include priority photos, your first delivery deadline and where you plan to publish the images.' : '';
    form.elements.message.placeholder = corporate ? 'Schedule, deadline and intended use' : 'Timing, guests or a moment you want covered';
    if (!collection.value) {
      estimate.textContent = '';
    } else if (collection.value === 'Micro wedding') {
      const amount = { '2 hours': '$1,200', '4 hours': '$2,200' }[length];
      estimate.textContent = amount ? length + ' with Alex from ' + amount + ' on select dates, before tax and any travel.'
        : 'I’ll confirm wedding availability and the best coverage for your plans by email.';
    } else {
      const amount = { '2 hours': '$600', '3 hours': '$900', '4 hours': '$1,200' }[length];
      estimate.textContent = amount ? length + ' with Alex from ' + amount + ', before tax and any travel.'
        : 'Event coverage starts at $600 for two hours, plus $300 for each additional hour.';
    }
  }
  for (const link of document.querySelectorAll('[data-service]')) {
    link.addEventListener('click', () => {
      collection.value = link.dataset.service;
      updateEstimate();
    });
  }
  collection.addEventListener('change', updateEstimate);
  hours.addEventListener('change', updateEstimate);
  updateEstimate();

  let widgetId = null;
  let checking = false;
  async function loadCheck() {
    try {
      const config = await fetch('/api/form-config', { signal: AbortSignal.timeout(8000) });
      if (!config.ok) return;
      const { turnstileSiteKey } = await config.json();
      if (!turnstileSiteKey) return;
      checking = true;
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.addEventListener('load', () => {
        widgetId = window.turnstile.render(document.getElementById('check'), {
          sitekey: turnstileSiteKey, action: 'contact', appearance: 'interaction-only', size: 'flexible'
        });
      });
      script.addEventListener('error', () => report('The security check could not load. Please reload or email me directly.', true));
      document.head.appendChild(script);
    } catch {
      // The server still checks every submission if the site configuration could not be reached.
    }
  }
  const configReady = loadCheck();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (send.disabled) return;
    if (!names.value.trim() || !event_date.value.trim() || !/^\S+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) {
      report('Please enter your name, a date or month, and a valid email address.', true);
      (!names.value.trim() ? names : !event_date.value.trim() ? event_date : email).focus();
      return;
    }
    if ([names, event_date].some(field => /https?:\/\/|\bwww\.|share\.google/i.test(field.value)) ||
        names.value.trim() === event_date.value.trim()) {
      report('Please check your name and date. You can put links in the notes instead.', true);
      return;
    }
    send.disabled = true;
    report('Sending your inquiry…');
    let proof = '';
    try {
      // The endpoint quietly drops letters sent in under three seconds, including fast autofill.
      const wait = 3000 - performance.now();
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, Math.ceil(wait)));
      await configReady;
      if (checking) {
        if (widgetId !== null && window.turnstile) proof = window.turnstile.getResponse(widgetId);
        if (!proof) {
          report('Please wait for the security check and send again. ' + emailFallback, true);
          return;
        }
      }
      const fields = new URLSearchParams(new FormData(form));
      for (const [name, value] of fields) fields.set(name, value.trim());
      fields.set('message', [fields.get('collection'), fields.get('message')].filter(Boolean).join('\n'));
      fields.set('t', String(Math.round(performance.now())));
      if (proof) fields.set('cf-turnstile-response', proof);
      const result = await fetch(form.action, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: fields.toString(), signal: AbortSignal.timeout(25000)
      });
      const body = await result.json().catch(() => ({}));
      if (!result.ok || body.ok !== true) {
        const issue = result.status === 429 ? 'Please wait a few minutes before trying again.'
          : body.error || 'I couldn’t confirm receipt. Please try again.';
        report(issue + ' ' + emailFallback, true);
        return;
      }
      form.reset();
      form.hidden = true;
      report('Thank you. I received your inquiry and will email you about your date and coverage.');
      status.focus();
    } catch {
      report('I couldn’t confirm receipt. Please check your connection and try again. ' + emailFallback, true);
    } finally {
      send.disabled = false;
      if (proof && !form.hidden) window.turnstile.reset(widgetId);
    }
  });
  form.hidden = false;

  if (window.Ink) {
    const mark = document.querySelector('.mark');
    window.Ink.pen(mark, 'Alex Claudio', {
      font: 'society', em: 30, nib: { n: 7, w: 1.08, angle: 35 }, sw: .55, padX: 40, top: 980, bottom: 330
    }).show();
    mark.querySelector('span').hidden = true;
  }
})();
