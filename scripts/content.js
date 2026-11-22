/*
 * IRCTC Autofill - content script.
 *
 * Responsibilities:
 *   - answer status/ping messages from the popup and dashboard
 *   - run the autofill engine on request or, when enabled, automatically
 *   - show a small result overlay
 *   - follow IRCTC's single-page navigation
 *
 * It never submits a form, never clicks BOOK/PAY, and never reads or writes
 * passwords, OTPs, CAPTCHA answers or payment details.
 */
(function (global) {
  'use strict';

  if (global.__irctcAutofillContentLoaded) return;
  global.__irctcAutofillContentLoaded = true;

  const IRCTC = (global.IRCTC = global.IRCTC || {});
  const api = IRCTC.browserApi;
  const dom = IRCTC.dom;
  const detection = IRCTC.detection;
  const engine = IRCTC.engine;
  const storage = IRCTC.storage;

  if (!api || !dom || !detection || !engine || !storage) {
    console.warn('[IRCTC Autofill] Required modules are missing; content script disabled.');
    return;
  }

  const OVERLAY_ID = 'irctc-autofill-overlay-host';
  let overlay = null;
  let overlayTimer = null;
  let running = false;
  let lastAutoKey = '';
  let lastHref = global.location.href;
  let lastPageKind = '';

  IRCTC.__debug = false;
  IRCTC.log = function log() {
    if (!IRCTC.__debug) return;
    try {
      console.log.apply(console, ['[IRCTC Autofill]'].concat(Array.prototype.slice.call(arguments)));
    } catch (_err) {
      /* ignore */
    }
  };

  const STATUS_LABEL = {
    filled: 'Filled',
    skipped: 'Skipped',
    failed: 'Failed',
    unsupported: 'Not supported'
  };

  const STATUS_COLOR = {
    filled: '#1a7f37',
    skipped: '#8a6d00',
    failed: '#b42318',
    unsupported: '#5f6368'
  };

  function overlayRoot() {
    if (overlay && overlay.isConnected) return overlay;
    const host = document.createElement('div');
    host.id = OVERLAY_ID;
    host.style.all = 'initial';
    host.style.position = 'fixed';
    host.style.right = '16px';
    host.style.bottom = '16px';
    host.style.zIndex = '2147483647';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .panel {
          width: 340px;
          max-width: calc(100vw - 32px);
          background: #ffffff;
          color: #1f2328;
          border: 1px solid #d0d7de;
          border-radius: 12px;
          box-shadow: 0 12px 32px rgba(16, 24, 40, 0.22);
          font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
          overflow: hidden;
        }
        .head {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 10px 12px;
          background: #0d52c4;
          color: #fff;
        }
        .head strong { flex: 1; font-size: 13px; font-weight: 600; }
        .close {
          appearance: none;
          border: 0;
          background: transparent;
          color: #fff;
          font-size: 18px;
          line-height: 1;
          cursor: pointer;
          padding: 0 2px;
        }
        .body { padding: 10px 12px; }
        .page { color: #57606a; margin-bottom: 6px; }
        .summary { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
        .chip {
          border-radius: 999px;
          padding: 2px 8px;
          font-size: 11px;
          font-weight: 600;
          background: #eef1f5;
          color: #30363d;
        }
        .list {
          max-height: 210px;
          overflow: auto;
          border-top: 1px solid #eaeef2;
          padding-top: 6px;
        }
        .row { display: flex; gap: 8px; padding: 3px 0; }
        .dot {
          flex: 0 0 auto;
          width: 7px;
          height: 7px;
          border-radius: 50%;
          margin-top: 6px;
        }
        .row .text { flex: 1; min-width: 0; }
        .row .field { font-weight: 600; }
        .row .msg { color: #57606a; }
        .foot {
          border-top: 1px solid #eaeef2;
          padding: 8px 12px;
          color: #57606a;
          font-size: 11px;
        }
        .empty { color: #57606a; }
      </style>
      <div class="panel" role="status" aria-live="polite">
        <div class="head"><strong>IRCTC Autofill</strong><button class="close" type="button" title="Close">×</button></div>
        <div class="body">
          <div class="page"></div>
          <div class="summary"></div>
          <div class="list"></div>
        </div>
        <div class="foot">Nothing is submitted automatically. Review every field before continuing.</div>
      </div>
    `;
    shadow.querySelector('.close').addEventListener('click', hideOverlay);
    document.documentElement.appendChild(host);
    overlay = host;
    return host;
  }

  function hideOverlay() {
    if (overlayTimer) {
      clearTimeout(overlayTimer);
      overlayTimer = null;
    }
    if (overlay && overlay.isConnected) overlay.remove();
    overlay = null;
  }

  function renderOverlay(title, pageLabel, results, summary, options) {
    const host = overlayRoot();
    const shadow = host.shadowRoot;
    const opts = options || {};
    shadow.querySelector('.head strong').textContent = title || 'IRCTC Autofill';
    shadow.querySelector('.page').textContent = pageLabel || '';

    const summaryNode = shadow.querySelector('.summary');
    summaryNode.textContent = '';
    const chips = [];
    if (summary) {
      if (summary.filled) chips.push(`${summary.filled} filled`);
      if (summary.skipped) chips.push(`${summary.skipped} skipped`);
      if (summary.failed) chips.push(`${summary.failed} failed`);
      if (summary.unsupported) chips.push(`${summary.unsupported} unsupported`);
    }
    if (!chips.length) chips.push(opts.message || 'No changes');
    chips.forEach((text) => {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = text;
      summaryNode.appendChild(chip);
    });

    const list = shadow.querySelector('.list');
    list.textContent = '';
    const items = (results || []).slice(0, 40);
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = opts.message || 'Nothing to report.';
      list.appendChild(empty);
    } else {
      items.forEach((item) => {
        const row = document.createElement('div');
        row.className = 'row';
        const dot = document.createElement('span');
        dot.className = 'dot';
        dot.style.background = STATUS_COLOR[item.status] || '#57606a';
        const text = document.createElement('div');
        text.className = 'text';
        const field = document.createElement('span');
        field.className = 'field';
        field.textContent = `${item.field || item.section || 'Field'}: `;
        const msg = document.createElement('span');
        msg.className = 'msg';
        msg.textContent = item.message || STATUS_LABEL[item.status] || item.status;
        text.appendChild(field);
        text.appendChild(msg);
        row.appendChild(dot);
        row.appendChild(text);
        list.appendChild(row);
      });
    }

    if (overlayTimer) clearTimeout(overlayTimer);
    overlayTimer = setTimeout(hideOverlay, opts.sticky ? 20000 : 9000);
  }

  function showError(message) {
    renderOverlay('IRCTC Autofill', detection.detect().label, [], null, {
      message,
      sticky: true
    });
  }

  function pageSummary() {
    const page = detection.detect();
    return page;
  }

  async function readState() {
    return storage.getState();
  }

  function confirmFill(state, page, scope) {
    const settings = state.settings || {};
    if (!settings.confirmBeforeFill) return true;

    const journey = state.journeys.find((item) => item.id === state.selection.journeyId);
    const passengers = state.passengers.filter((item) =>
      state.selection.passengerIds.includes(item.id)
    );
    const parts = [`Fill the IRCTC page "${page.label}"?`];
    if (journey) parts.push(`Journey: ${journey.label} (${journey.from.code || journey.from.name} → ${journey.to.code || journey.to.name}).`);
    if (scope !== 'journey' && scope !== 'train') {
      parts.push(`Passengers selected: ${passengers.length}.`);
    }
    parts.push('Nothing will be submitted.');
    try {
      return global.confirm(parts.join('\n'));
    } catch (_err) {
      return true;
    }
  }

  async function runFill(request) {
    const req = request || {};
    if (running) {
      return { ok: false, error: 'An autofill run is already in progress on this page.' };
    }
    running = true;

    try {
      const state = await readState();
      IRCTC.__debug = !!state.settings.debug;
      const page = pageSummary();
      const scope = req.scope || 'page';

      if (!req.auto && !req.confirmed && !confirmFill(state, page, scope)) {
        return { ok: false, cancelled: true, error: 'Autofill cancelled.' };
      }

      const payload = await storage.getFillPayload();
      const output = await engine.fillPage(payload, {
        scope,
        delayMs: req.auto ? 0 : state.settings.fillDelayMs
      });

      const title = req.auto ? 'IRCTC Autofill (automatic)' : 'IRCTC Autofill';
      renderOverlay(title, output.page ? output.page.label : page.label, output.results, output.summary);
      return { ok: true, result: output };
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      showError(message);
      return { ok: false, error: message };
    } finally {
      running = false;
    }
  }

  async function getStatus() {
    const state = await readState();
    IRCTC.__debug = !!state.settings.debug;
    const status = engine.status();
    return Object.assign({}, status, {
      selection: {
        journeyId: state.selection.journeyId,
        passengerIds: state.selection.passengerIds,
        contactId: state.selection.contactId
      },
      settings: {
        confirmBeforeFill: state.settings.confirmBeforeFill,
        autoFillJourneyOnLoad: state.settings.autoFillJourneyOnLoad,
        autoFillPassengersOnLoad: state.settings.autoFillPassengersOnLoad
      }
    });
  }

  async function autoFillCheck() {
    const page = detection.detect();
    if (
      page.kind !== detection.PAGES.HOME &&
      page.kind !== detection.PAGES.PASSENGER &&
      page.kind !== detection.PAGES.TRAIN_LIST
    ) {
      return;
    }

    const href = global.location.href;
    const key = `${page.kind}|${page.platform}|${href}`;
    if (key === lastAutoKey) return;
    if (page.kind === detection.PAGES.LOGIN) return;

    let state;
    try {
      state = await readState();
    } catch (_err) {
      return;
    }
    IRCTC.__debug = !!state.settings.debug;

    const wantsJourney =
      state.settings.autoFillJourneyOnLoad &&
      page.kind === detection.PAGES.HOME &&
      state.selection.journeyId;
    const wantsPassengers =
      state.settings.autoFillPassengersOnLoad &&
      page.kind === detection.PAGES.PASSENGER &&
      state.selection.passengerIds.length;
    const wantsTrain =
      state.settings.autoSelectTrain &&
      page.kind === detection.PAGES.TRAIN_LIST &&
      state.selection.journeyId;

    if (!wantsJourney && !wantsPassengers && !wantsTrain) return;
    if (running) return;

    lastAutoKey = key;
    const scope = wantsJourney ? 'journey' : wantsTrain ? 'train' : 'page';
    await runFill({ scope, auto: true, confirmed: true });
  }

  const messageHandler = (message) => {
    const type = message && message.type;
    if (!type || String(type).indexOf('IRCTC_') !== 0) return undefined;

    if (type === 'IRCTC_PING') {
      return Promise.resolve({
        ok: true,
        installed: true,
        version: api.runtime.id,
        url: global.location.href
      });
    }
    if (type === 'IRCTC_GET_STATUS') {
      return getStatus().then((status) => ({ ok: true, status }));
    }
    if (type === 'IRCTC_FILL') {
      return runFill(message);
    }
    if (type === 'IRCTC_SCAN_TRAINS') {
      const scanned = engine.scanTrains();
      return Promise.resolve({ ok: true, result: scanned });
    }
    if (type === 'IRCTC_SELECT_TRAIN') {
      return runFill({ scope: 'train', confirmed: message.confirmed }).then((response) => {
        if (response.ok) return response;
        return response;
      });
    }
    if (type === 'IRCTC_HIDE_OVERLAY') {
      hideOverlay();
      return Promise.resolve({ ok: true });
    }
    return undefined;
  };

  api.runtime.onMessage(messageHandler);

  // Follow IRCTC's client-side navigation without patching page globals.
  function navigationCheck() {
    const href = global.location.href;
    if (href === lastHref) return;
    lastHref = href;
    lastAutoKey = '';
    const page = detection.detect();
    if (page.kind !== lastPageKind) {
      lastPageKind = page.kind;
      IRCTC.log('Page changed', page.kind, href);
    }
    setTimeout(autoFillCheck, 900);
  }

  function start() {
    const page = detection.detect();
    lastPageKind = page.kind;
    IRCTC.log('Content script ready on', page.kind, page.platform);
    setTimeout(autoFillCheck, 1200);
    setInterval(() => {
      navigationCheck();
      autoFillCheck();
    }, 1800);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
