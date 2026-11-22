/*
 * IRCTC Booking Autofill - popup and dashboard UI.
 *
 * One script powers both the toolbar popup and the full-page dashboard. All
 * profile data stays in browser.storage.local; this file never talks to a
 * network service.
 */
(function () {
  'use strict';

  const api = window.IRCTC && window.IRCTC.browserApi;
  const storage = window.IRCTC && window.IRCTC.storage;
  const constants = window.IRCTC && window.IRCTC.constants;
  if (!api || !storage || !constants) {
    document.body.innerHTML =
      '<div style="padding:20px;font:14px sans-serif">The extension modules failed to load. Reload the extension and try again.</div>';
    return;
  }

  const IS_DASHBOARD = document.body.dataset.mode === 'dashboard';
  const $ = (selector, root) => (root || document).querySelector(selector);
  const $$ = (selector, root) => Array.prototype.slice.call((root || document).querySelectorAll(selector));

  let state = null;
  let pageStatus = null;
  let activeTabInfo = null;
  let lastResult = null;
  let lastScan = null;
  let busy = false;
  let toastTimer = null;
  let statusTimer = null;
  let stateRefreshTimer = null;
  let currentTab = 'dashboard';
  const dirty = { preferences: false, settings: false };

  const STATUS_COLORS = {
    filled: 'var(--success)',
    skipped: 'var(--warning)',
    failed: 'var(--danger)',
    unsupported: 'var(--muted)'
  };

  const STATUS_LABELS = {
    filled: 'Filled',
    skipped: 'Skipped',
    failed: 'Failed',
    unsupported: 'Not supported'
  };

  /* ------------------------------------------------------------------ */
  /* Helpers                                                             */
  /* ------------------------------------------------------------------ */

  function esc(value) {
    return String(value === null || value === undefined ? '' : value).replace(
      /[&<>"']/g,
      (character) =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;'
        })[character]
    );
  }

  function formatDate(iso) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!match) return iso || 'Not set';
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (Number.isNaN(date.getTime())) return iso || 'Not set';
    return date.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  }

  function formatTime(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function stationText(station) {
    if (!station) return '—';
    if (station.code && station.name) return `${station.name} (${station.code})`;
    return station.code || station.name || '—';
  }

  function stationShort(station) {
    if (!station) return '—';
    return station.code || station.name || '—';
  }

  function classLabel(code) {
    const item = constants.TRAVEL_CLASSES.find((entry) => entry.code === code);
    return item ? item.label : code || '—';
  }

  function selectedJourney() {
    if (!state) return null;
    return state.journeys.find((item) => item.id === state.selection.journeyId) || null;
  }

  function selectedPassengers() {
    if (!state) return [];
    return state.selection.passengerIds
      .map((id) => state.passengers.find((item) => item.id === id))
      .filter(Boolean);
  }

  function selectedContact() {
    if (!state) return null;
    return (
      state.contacts.find((item) => item.id === state.selection.contactId) ||
      state.contacts.find((item) => item.isDefault) ||
      state.contacts[0] ||
      null
    );
  }

  function passengerLabel(passenger) {
    return `${passenger.name} (${passenger.age}, ${passenger.gender})`;
  }

  function pageLabel() {
    if (!pageStatus) return 'Checking page…';
    if (!pageStatus.connected) {
      return pageStatus.error ? 'Reload IRCTC tab' : 'Not on IRCTC';
    }
    return pageStatus.page.label;
  }

  function pageKind() {
    return pageStatus && pageStatus.page ? pageStatus.page.kind : 'not-irctc';
  }

  function pageConnected() {
    return !!(pageStatus && pageStatus.connected);
  }

  function summaryText(summary) {
    if (!summary) return 'No changes';
    const parts = [];
    if (summary.filled) parts.push(`${summary.filled} filled`);
    if (summary.skipped) parts.push(`${summary.skipped} skipped`);
    if (summary.failed) parts.push(`${summary.failed} failed`);
    if (summary.unsupported) parts.push(`${summary.unsupported} unsupported`);
    return parts.length ? parts.join(', ') : 'No changes';
  }

  function summaryChips(summary) {
    if (!summary) return '';
    const chips = [];
    if (summary.filled) chips.push(`<span class="badge badge-success">${summary.filled} filled</span>`);
    if (summary.skipped) chips.push(`<span class="badge badge-warning">${summary.skipped} skipped</span>`);
    if (summary.failed) chips.push(`<span class="badge" style="background:var(--danger-soft);color:var(--danger)">${summary.failed} failed</span>`);
    if (summary.unsupported) chips.push(`<span class="badge">${summary.unsupported} unsupported</span>`);
    return chips.join('');
  }

  function showToast(message, type) {
    const node = $('#toast');
    if (!node) return;
    node.textContent = message;
    node.className = `toast${type ? ` is-${type}` : ''}`;
    node.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      node.hidden = true;
    }, type === 'error' ? 6500 : 3200);
  }

  function setBusy(value) {
    busy = value;
    $$('.action-card').forEach((button) => {
      button.disabled = value || button.dataset.wasDisabled === 'true';
    });
    if (value) showToast('Working… this can take a few seconds.');
  }

  /* ------------------------------------------------------------------ */
  /* State                                                               */
  /* ------------------------------------------------------------------ */

  async function loadState() {
    state = await storage.getState();
  }

  async function refresh() {
    await loadState();
    renderAll();
  }

  function scheduleStateRefresh() {
    if (stateRefreshTimer) clearTimeout(stateRefreshTimer);
    stateRefreshTimer = setTimeout(() => {
      loadState()
        .then(renderAll)
        .catch(() => {});
    }, 120);
  }

  /* ------------------------------------------------------------------ */
  /* Page status                                                         */
  /* ------------------------------------------------------------------ */

  async function refreshPageStatus(options) {
    const opts = options || {};
    try {
      const tabs = await api.tabs.query({ active: true, currentWindow: true });
      activeTabInfo = tabs && tabs.length ? tabs[0] : null;
    } catch (_err) {
      activeTabInfo = null;
    }

    if (!activeTabInfo || !api.isIRCTCUrl(activeTabInfo.url)) {
      pageStatus = {
        connected: false,
        page: { kind: 'not-irctc', label: 'Not an IRCTC page', platform: 'none' },
        supports: {}
      };
      updatePagePill();
      renderDashboard();
      renderAutofill();
      return;
    }

    try {
      const ping = await api.tabs.sendMessage(activeTabInfo.id, { type: 'IRCTC_PING' });
      if (!ping || !ping.ok) throw new Error('No response from the content script.');
      const response = await api.tabs.sendMessage(activeTabInfo.id, {
        type: 'IRCTC_GET_STATUS'
      });
      if (!response || !response.ok) {
        throw new Error((response && response.error) || 'The page status could not be read.');
      }
      pageStatus = Object.assign({ connected: true }, response.status);
    } catch (err) {
      pageStatus = {
        connected: false,
        error:
          'The extension is installed but this IRCTC tab was opened before it. Reload the IRCTC page, then press Refresh status.',
        page: { kind: 'unknown', label: 'IRCTC tab needs a reload', platform: 'none' },
        supports: {}
      };
    }

    updatePagePill();
    renderDashboard();
    renderAutofill();
    if (!opts.quiet && pageStatus.connected) {
      showToast(`Connected to ${pageStatus.page.label}.`, 'success');
    }
  }

  function updatePagePill() {
    const pill = $('#page-pill');
    if (!pill) return;
    let label = 'Checking page…';
    let className = 'pill pill-muted';

    if (!pageStatus) {
      label = 'Checking page…';
    } else if (!pageStatus.connected) {
      if (pageStatus.error) {
        label = 'Reload IRCTC tab';
        className = 'pill pill-danger';
      } else {
        label = 'Not on IRCTC';
        className = 'pill pill-muted';
      }
    } else if (pageStatus.page.kind === 'login') {
      label = 'Sign in required';
      className = 'pill pill-warning';
    } else if (pageStatus.page.kind === 'not-irctc') {
      label = 'Not on IRCTC';
      className = 'pill pill-muted';
    } else {
      label = pageStatus.page.label;
      className = 'pill pill-success';
    }

    pill.className = className;
    pill.textContent = label;
  }

  async function sendToPage(message) {
    if (!activeTabInfo || !api.isIRCTCUrl(activeTabInfo.url)) {
      throw new Error('Open an IRCTC tab first.');
    }
    let response;
    try {
      response = await api.tabs.sendMessage(activeTabInfo.id, message);
    } catch (_err) {
      throw new Error(
        'The extension could not reach this IRCTC tab. Reload the IRCTC page and try again.'
      );
    }
    if (!response) {
      throw new Error('The IRCTC page did not respond. Reload it and try again.');
    }
    if (!response.ok) {
      throw new Error(response.error || 'The request failed.');
    }
    return response;
  }

  async function runFill(scope) {
    if (busy) return;
    setBusy(true);
    try {
      let response;
      try {
        response = await api.tabs.sendMessage(activeTabInfo.id, {
          type: 'IRCTC_FILL',
          scope
        });
      } catch (_err) {
        throw new Error(
          'The extension could not reach this IRCTC tab. Reload the IRCTC page and try again.'
        );
      }
      if (response && response.cancelled) {
        showToast('Autofill cancelled.', 'error');
        return;
      }
      if (!response || !response.ok) {
        throw new Error((response && response.error) || 'Autofill failed.');
      }
      lastResult = response.result;
      activateTab('autofill');
      renderAutofill();
      renderDashboard();
      showToast(
        summaryText(lastResult && lastResult.summary),
        lastResult && lastResult.summary && lastResult.summary.failed ? 'error' : 'success'
      );
      await refreshPageStatus({ quiet: true });
    } catch (err) {
      showToast(err.message || String(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function scanTrains() {
    if (busy) return;
    setBusy(true);
    try {
      const response = await sendToPage({ type: 'IRCTC_SCAN_TRAINS' });
      lastScan = response.result;
      activateTab('autofill');
      renderAutofill();
      showToast(
        lastScan && lastScan.trains ? `${lastScan.trains.length} train(s) found.` : 'Scan complete.',
        'success'
      );
    } catch (err) {
      showToast(err.message || String(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Render: dashboard                                                   */
  /* ------------------------------------------------------------------ */

  function renderDashboard() {
    const wrap = $('#dashboard-content');
    if (!wrap || !state) return;

    const journey = selectedJourney();
    const passengers = selectedPassengers();
    const contact = selectedContact();
    const checks = [
      { ok: !!journey, label: 'Journey profile selected' },
      { ok: passengers.length > 0, label: 'At least one passenger selected' },
      {
        ok: !!contact && /^\d{10}$/.test(contact.mobile),
        label: 'Contact with a valid 10-digit mobile'
      },
      {
        ok: pageConnected() && pageKind() !== 'login' && pageKind() !== 'not-irctc',
        label: 'IRCTC page open and signed in'
      }
    ];
    const ready = checks.every((item) => item.ok);

    const hero = `
      <div class="hero">
        <h2>${ready ? 'Ready to fill the page' : 'Finish your profile setup'}</h2>
        <p>${
          ready
            ? 'Everything needed for the current page is selected. Review the live IRCTC page before continuing.'
            : 'Save a journey, select passengers and a contact, then open the IRCTC booking flow.'
        }</p>
        <div class="hero-actions">
          <button type="button" class="btn btn-small" data-action="fill-page" ${
            pageConnected() ? '' : 'disabled'
          }>⚡ Fill current page</button>
          <button type="button" class="btn btn-small" data-action="goto-autofill">Open autofill controls</button>
          <button type="button" class="btn btn-small" data-action="add-journey">Add journey</button>
        </div>
      </div>
    `;

    const stats = `
      <div class="stat-grid">
        <div class="stat"><strong>${state.journeys.length}</strong><span>Journeys</span></div>
        <div class="stat"><strong>${state.passengers.length}</strong><span>Passengers</span></div>
        <div class="stat"><strong>${passengers.length}</strong><span>Selected</span></div>
        <div class="stat"><strong>${state.contacts.length}</strong><span>Contacts</span></div>
      </div>
    `;

    const readiness = checks
      .map(
        (item) => `
        <div class="status-line">
          <span>${item.ok ? '✓' : '○'}</span>
          <span style="color:${item.ok ? 'var(--success)' : 'var(--muted)'}">${esc(
            item.label
          )}</span>
        </div>`
      )
      .join('');

    const selection = `
      <div class="card">
        <div class="card-head">
          <div><h3>Current selection</h3><p class="muted">Used by every autofill action.</p></div>
          <span class="pill ${ready ? 'pill-success' : 'pill-warning'} pill-plain">${
            ready ? 'Complete' : 'Incomplete'
          }</span>
        </div>
        <div class="status-line"><span>Journey</span><span>${
          journey
            ? `${esc(journey.label)} — ${esc(stationShort(journey.from))} → ${esc(
                stationShort(journey.to)
              )}, ${esc(formatDate(journey.date))}`
            : '<span class="muted">None selected</span>'
        }</span></div>
        <div class="status-line"><span>Passengers</span><span>${
          passengers.length
            ? `${passengers.length} selected: ${esc(
                passengers.map((item) => item.name).join(', ')
              )}`
            : '<span class="muted">None selected</span>'
        }</span></div>
        <div class="status-line"><span>Contact</span><span>${
          contact
            ? `${esc(contact.label)} — ${esc(contact.mobile || 'no mobile')}`
            : '<span class="muted">None selected</span>'
        }</span></div>
        <div class="card-actions">
          <button type="button" class="btn btn-small" data-tab="journeys">Journeys</button>
          <button type="button" class="btn btn-small" data-tab="passengers">Passengers</button>
          <button type="button" class="btn btn-small" data-tab="contacts">Contacts</button>
        </div>
      </div>
    `;

    const readinessCard = `
      <div class="card">
        <div class="card-head">
          <div><h3>Readiness</h3><p class="muted">All four checks must pass for a full fill.</p></div>
        </div>
        ${readiness}
      </div>
    `;

    const pageCard = `
      <div class="card">
        <div class="card-head">
          <div><h3>IRCTC page</h3><p class="muted">${esc(pageLabel())}</p></div>
          <span class="pill ${
            pageConnected() ? 'pill-success' : pageStatus && pageStatus.error ? 'pill-danger' : 'pill-muted'
          } pill-plain">${pageConnected() ? 'Connected' : 'Not connected'}</span>
        </div>
        ${
          pageStatus && pageStatus.context && pageStatus.context.routeText
            ? `<div class="status-line"><span>On screen</span><span>${esc(
                pageStatus.context.routeText
              )}</span></div>`
            : ''
        }
        ${
          pageStatus && pageStatus.error
            ? `<div class="form-error" style="margin-top:8px">${esc(pageStatus.error)}</div>`
            : ''
        }
        <div class="card-actions">
          <button type="button" class="btn btn-small" data-action="refresh-status">Refresh status</button>
          <button type="button" class="btn btn-small" data-action="goto-autofill">Autofill controls</button>
        </div>
      </div>
    `;

    wrap.innerHTML = `
      ${hero}
      ${stats}
      <div class="overview-grid">
        <div class="stack">${selection}${readinessCard}</div>
        <div class="stack">${pageCard}</div>
      </div>
    `;
  }

  /* ------------------------------------------------------------------ */
  /* Render: journeys                                                    */
  /* ------------------------------------------------------------------ */

  function renderJourneys() {
    const wrap = $('#journey-list');
    if (!wrap || !state) return;

    if (!state.journeys.length) {
      wrap.innerHTML = `
        <div class="empty-state">
          <strong>No journey profiles yet</strong>
          Add your route, date, class and quota once, then reuse it.
          <div style="margin-top:10px"><button type="button" class="btn btn-primary" data-action="add-journey">Add your first journey</button></div>
        </div>`;
      return;
    }

    wrap.innerHTML = state.journeys
      .map((journey) => {
        const selected = state.selection.journeyId === journey.id;
        const train =
          journey.trainNumber || journey.trainName
            ? `${journey.trainNumber || ''} ${journey.trainName || ''}`.trim()
            : 'Any train';
        return `
          <article class="card ${selected ? 'is-selected' : ''}">
            <div class="card-head">
              <div>
                <h3>${esc(journey.label)}</h3>
                <p class="muted">${esc(stationText(journey.from))} → ${esc(
                  stationText(journey.to)
                )}</p>
              </div>
              <span class="pill ${selected ? 'pill-success' : 'pill-muted'} pill-plain">${
                selected ? 'Selected' : 'Saved'
              }</span>
            </div>
            <div class="meta-grid">
              <div><span>Date</span><strong>${esc(formatDate(journey.date))}</strong></div>
              <div><span>Class</span><strong>${esc(classLabel(journey.travelClass))}</strong></div>
              <div><span>Quota</span><strong>${esc(journey.quota)}</strong></div>
              <div><span>Train</span><strong>${esc(train)}</strong></div>
              <div><span>Boarding</span><strong>${esc(
                journey.boarding && (journey.boarding.code || journey.boarding.name)
                  ? stationText(journey.boarding)
                  : 'Not set'
              )}</strong></div>
              <div><span>Concession</span><strong>${esc(journey.concession || 'None')}</strong></div>
            </div>
            <div class="card-actions">
              <button type="button" class="btn btn-small ${
                selected ? 'btn-success' : 'btn-primary'
              }" data-action="use-journey" data-id="${esc(journey.id)}">${
                selected ? 'Selected' : 'Use this journey'
              }</button>
              <button type="button" class="btn btn-small" data-action="edit-journey" data-id="${esc(
                journey.id
              )}">Edit</button>
              <button type="button" class="btn btn-small" data-action="duplicate-journey" data-id="${esc(
                journey.id
              )}">Duplicate</button>
              <button type="button" class="btn btn-small btn-danger" data-action="delete-journey" data-id="${esc(
                journey.id
              )}">Delete</button>
            </div>
          </article>`;
      })
      .join('');
  }

  /* ------------------------------------------------------------------ */
  /* Render: passengers and groups                                       */
  /* ------------------------------------------------------------------ */

  function renderGroups() {
    const wrap = $('#group-list');
    if (!wrap || !state) return;

    if (!state.groups.length) {
      wrap.innerHTML = '';
      return;
    }

    wrap.innerHTML = state.groups
      .map((group) => {
        const names = group.passengerIds
          .map((id) => state.passengers.find((item) => item.id === id))
          .filter(Boolean)
          .map((item) => item.name);
        return `
          <div class="group-card">
            <div class="grow">
              <strong>${esc(group.name)}</strong>
              <div class="muted">${names.length ? esc(names.join(', ')) : 'No members'}</div>
            </div>
            <div class="group-actions">
              <button type="button" class="btn btn-small" data-action="use-group" data-id="${esc(
                group.id
              )}" ${names.length ? '' : 'disabled'}>Use</button>
              <button type="button" class="btn btn-small btn-danger" data-action="delete-group" data-id="${esc(
                group.id
              )}">Delete</button>
            </div>
          </div>`;
      })
      .join('');
  }

  function renderPassengers() {
    const wrap = $('#passenger-list');
    const count = $('#passenger-count');
    if (!wrap || !state) return;

    if (count) {
      count.textContent = `${state.selection.passengerIds.length} of ${state.passengers.length} selected`;
    }
    renderGroups();

    if (!state.passengers.length) {
      wrap.innerHTML = `
        <div class="empty-state">
          <strong>No passenger profiles yet</strong>
          Add each traveller once; select the ones travelling on this booking.
          <div style="margin-top:10px"><button type="button" class="btn btn-primary" data-action="add-passenger">Add your first passenger</button></div>
        </div>`;
      return;
    }

    wrap.innerHTML = state.passengers
      .map((passenger) => {
        const order = state.selection.passengerIds.indexOf(passenger.id);
        const selected = order !== -1;
        const badges = [
          `<span class="badge">${esc(passenger.gender)}</span>`,
          `<span class="badge">Age ${esc(passenger.age)}</span>`,
          `<span class="badge">Berth: ${esc(passenger.berth)}</span>`
        ];
        if (passenger.nationality && passenger.nationality !== 'India') {
          badges.push(`<span class="badge badge-accent">${esc(passenger.nationality)}</span>`);
        }
        if (passenger.food && passenger.food !== 'No Preference') {
          badges.push(`<span class="badge">${esc(passenger.food)}</span>`);
        }
        if (passenger.seniorCitizen) badges.push('<span class="badge badge-warning">Senior</span>');
        if (passenger.child) badges.push('<span class="badge badge-accent">Child</span>');
        if (passenger.child && passenger.childBerth) {
          badges.push('<span class="badge badge-success">Child berth</span>');
        }

        return `
          <article class="card passenger-card ${selected ? 'is-selected' : ''}">
            <input type="checkbox" data-action="toggle-passenger" data-id="${esc(
              passenger.id
            )}" ${selected ? 'checked' : ''} aria-label="Select ${esc(passenger.name)}" />
            <div>
              <div class="card-head">
                <div>
                  <div class="passenger-name">${esc(passenger.name)}</div>
                  <div class="badge-row">${
                    selected
                      ? `<span class="badge badge-success">Selection #${order + 1}</span>`
                      : ''
                  }${badges.join('')}</div>
                </div>
              </div>
              <div class="card-actions">
                <button type="button" class="btn btn-small" data-action="edit-passenger" data-id="${esc(
                  passenger.id
                )}">Edit</button>
                <button type="button" class="btn btn-small btn-danger" data-action="delete-passenger" data-id="${esc(
                  passenger.id
                )}">Delete</button>
              </div>
            </div>
          </article>`;
      })
      .join('');
  }

  /* ------------------------------------------------------------------ */
  /* Render: contacts                                                    */
  /* ------------------------------------------------------------------ */

  function renderContacts() {
    const wrap = $('#contact-list');
    if (!wrap || !state) return;

    if (!state.contacts.length) {
      wrap.innerHTML = `
        <div class="empty-state">
          <strong>No contact profiles yet</strong>
          Save the mobile number and e-mail used for bookings.
          <div style="margin-top:10px"><button type="button" class="btn btn-primary" data-action="add-contact">Add your first contact</button></div>
        </div>`;
      return;
    }

    wrap.innerHTML = state.contacts
      .map((contact) => {
        const selected = state.selection.contactId === contact.id;
        return `
          <article class="card ${selected ? 'is-selected' : ''}">
            <div class="card-head">
              <div>
                <h3>${esc(contact.label)}</h3>
                <p class="muted">${esc(contact.mobile || 'No mobile')}${
                  contact.email ? ` · ${esc(contact.email)}` : ''
                }</p>
              </div>
              <div class="badge-row">
                ${contact.isDefault ? '<span class="badge badge-success">Default</span>' : ''}
                ${selected ? '<span class="badge badge-accent">Selected</span>' : ''}
              </div>
            </div>
            <div class="card-actions">
              <button type="button" class="btn btn-small ${
                selected ? 'btn-success' : 'btn-primary'
              }" data-action="use-contact" data-id="${esc(contact.id)}">${
                selected ? 'Selected' : 'Use this contact'
              }</button>
              ${
                contact.isDefault
                  ? ''
                  : `<button type="button" class="btn btn-small" data-action="default-contact" data-id="${esc(
                      contact.id
                    )}">Make default</button>`
              }
              <button type="button" class="btn btn-small" data-action="edit-contact" data-id="${esc(
                contact.id
              )}">Edit</button>
              <button type="button" class="btn btn-small btn-danger" data-action="delete-contact" data-id="${esc(
                contact.id
              )}">Delete</button>
            </div>
          </article>`;
      })
      .join('');
  }

  /* ------------------------------------------------------------------ */
  /* Render: preferences                                                 */
  /* ------------------------------------------------------------------ */

  function renderPreferences() {
    const wrap = $('#preferences-form-wrap');
    if (!wrap || !state || dirty.preferences) return;
    const prefs = state.preferences;

    wrap.innerHTML = `
      <form class="form" data-form="preferences" autocomplete="off">
        <div class="form-section">
          <h3>Coach and reservation</h3>
          <div class="field-grid">
            <label class="field">
              <span>Preferred coach</span>
              <input name="preferredCoach" maxlength="3" value="${esc(
                prefs.preferredCoach
              )}" placeholder="e.g. S4 or B2" />
              <small>1–3 letters or digits. IRCTC only accepts this when coach selection is offered.</small>
            </label>
            <label class="field">
              <span>Reservation choice</span>
              <select name="reservationChoice" disabled>
                <option value="NO_CHOICE" selected>No Choice</option>
              </select>
              <small>Mapped to IRCTC's "reservation choice" dropdown when it exists.</small>
            </label>
          </div>
        </div>

        <div class="form-section">
          <h3>Berth and upgrades</h3>
          <div class="check-grid">
            <label class="check">
              <input type="checkbox" name="bookOnlyIfConfirmed" ${
                prefs.bookOnlyIfConfirmed ? 'checked' : ''
              } />
              <span>Book only if confirmed berths are allotted
                <small>Maps to IRCTC's "Book only if confirm berths allotted" checkbox.</small>
              </span>
            </label>
            <label class="check">
              <input type="checkbox" name="autoUpgrade" ${
                prefs.autoUpgrade ? 'checked' : ''
              } />
              <span>Allow automatic up-gradation
                <small>Maps to IRCTC's auto-upgradation option. IRCTC decides eligibility.</small>
              </span>
            </label>
            <label class="check">
              <input type="checkbox" name="travelInsurance" disabled />
              <span>Travel insurance: opt out
                <small>Always off. IRCTC may show this option only on eligible bookings.</small>
              </span>
            </label>
            <label class="check">
              <input type="checkbox" name="useSeniorCitizenQuota" ${
                prefs.useSeniorCitizenQuota ? 'checked' : ''
              } />
              <span>Prefer the senior-citizen quota
                <small>IRCTC decides whether this quota is available; the extension never forces it.</small>
              </span>
            </label>
          </div>
        </div>

        <div class="form-section">
          <h3>Payment preference</h3>
          <label class="field">
            <span>Preferred payment method</span>
            <select name="paymentMethod">
              <option value="BHIM_UPI" ${
                prefs.paymentMethod === 'BHIM_UPI' ? 'selected' : ''
              }>BHIM / UPI</option>
              <option value="CARDS_BANKING_WALLET_UPI" ${
                prefs.paymentMethod === 'CARDS_BANKING_WALLET_UPI' ? 'selected' : ''
              }>Credit / Debit Cards / Net Banking / Wallets / EMI / UPI / Rewards</option>
            </select>
            <small>This preference is saved only. IRCTC payment option, bank, UPI ID, OTP and final Pay action stay manual.</small>
          </label>
        </div>

        <div class="form-section">
          <h3>Not automatically changed</h3>
          <p class="muted">GST details, payment options, CAPTCHA, OTP and the final "Continue" / "Pay" actions always stay manual. Preferences that IRCTC does not show on the current page are reported as unsupported.</p>
        </div>

        <div class="form-actions">
          <button type="submit" class="btn btn-primary">Save preferences</button>
        </div>
      </form>
    `;
  }

  /* ------------------------------------------------------------------ */
  /* Render: settings                                                    */
  /* ------------------------------------------------------------------ */

  function renderSettings() {
    const wrap = $('#settings-form-wrap');
    if (!wrap || !state || dirty.settings) return;
    const settings = state.settings;
    let bytes = 0;
    try {
      bytes = new TextEncoder().encode(JSON.stringify(state)).length;
    } catch (_err) {
      bytes = 0;
    }

    wrap.innerHTML = `
      <form class="form" data-form="settings" autocomplete="off">
        <div class="form-section">
          <h3>Safety</h3>
          <div class="check-grid">
            <label class="check">
              <input type="checkbox" name="overwriteExisting" ${
                settings.overwriteExisting ? 'checked' : ''
              } />
              <span>Overwrite fields that already contain values
                <small>Off by default. Existing passengers are never duplicated.</small>
              </span>
            </label>
            <label class="check">
              <input type="checkbox" name="confirmBeforeFill" ${
                settings.confirmBeforeFill ? 'checked' : ''
              } />
              <span>Ask before filling a page
                <small>Shows a confirmation in the IRCTC tab.</small>
              </span>
            </label>
            <label class="check">
              <input type="checkbox" name="showOverlay" ${
                settings.showOverlay ? 'checked' : ''
              } />
              <span>Show the result overlay in the IRCTC tab
                <small>A small panel with filled / skipped / failed counts.</small>
              </span>
            </label>
            <label class="check">
              <input type="checkbox" name="debug" ${settings.debug ? 'checked' : ''} />
              <span>Verbose console logging
                <small>Useful when debugging selectors on a new IRCTC build.</small>
              </span>
            </label>
          </div>
        </div>

        <div class="form-section">
          <h3>Automatic behaviour</h3>
          <div class="check-grid">
            <label class="check">
              <input type="checkbox" name="autoFillJourneyOnLoad" ${
                settings.autoFillJourneyOnLoad ? 'checked' : ''
              } />
              <span>Fill the journey search when it loads
                <small>Runs once per page URL. Still never submits the search.</small>
              </span>
            </label>
            <label class="check">
              <input type="checkbox" name="autoSearchAfterJourneyFill" ${
                settings.autoSearchAfterJourneyFill ? 'checked' : ''
              } />
              <span>Search trains after a successful journey fill
                <small>Clicks IRCTC's Search Trains button only when source, destination, date and quota are successfully filled.</small>
              </span>
            </label>
            <label class="check">
              <input type="checkbox" name="autoFillPassengersOnLoad" ${
                settings.autoFillPassengersOnLoad ? 'checked' : ''
              } />
              <span>Fill passengers when the passenger page loads
                <small>Also fills contact and preferences on that page. Never submits.</small>
              </span>
            </label>
            <label class="check">
              <input type="checkbox" name="autoSelectTrain" ${
                settings.autoSelectTrain ? 'checked' : ''
              } />
              <span>Select the saved train when the train list loads
                <small>Matches the train number/name in the selected journey and highlights the class. Never books.</small>
              </span>
            </label>
            <label class="check">
              <input type="checkbox" name="autoOpenBooking" ${
                settings.autoOpenBooking ? 'checked' : ''
              } />
              <span>Open the booking page after matching a train
                <small>Only clicks IRCTC's BOOK button. Login, CAPTCHA and payment stay manual.</small>
              </span>
            </label>
          </div>
          <div class="field-grid" style="margin-top:10px">
            <label class="field">
              <span>Delay between sections (ms)</span>
              <input type="number" name="fillDelayMs" min="100" max="3000" step="50" value="${esc(
                settings.fillDelayMs
              )}" />
              <small>Lets Angular finish rendering between sections.</small>
            </label>
          </div>
        </div>

        <div class="form-section">
          <h3>Local data</h3>
          <p class="muted">${bytes ? `${(bytes / 1024).toFixed(1)} KB stored in browser.storage.local.` : 'Stored only in this browser profile.'} No passwords, OTPs, CAPTCHA answers or payment details are stored.</p>
          <div class="data-actions" style="margin-top:10px">
            <button type="button" class="btn" data-action="export-data">Export JSON backup</button>
            <button type="button" class="btn" data-action="import-data">Import JSON backup</button>
            <button type="button" class="btn btn-danger" data-action="reset-data">Reset all data</button>
            <input type="file" id="import-file" class="file-input" accept="application/json,.json" />
          </div>
        </div>

        <div class="form-actions">
          <button type="submit" class="btn btn-primary">Save settings</button>
        </div>
      </form>
    `;
  }

  /* ------------------------------------------------------------------ */
  /* Render: autofill                                                    */
  /* ------------------------------------------------------------------ */

  function actionEnabled(action) {
    if (!pageConnected()) return false;
    const kind = pageKind();
    if (kind === 'login' || kind === 'not-irctc') return false;
    if (action === 'fill-journey') return kind === 'home';
    if (action === 'scan-trains' || action === 'select-train') return kind === 'train-list';
    if (
      action === 'fill-passengers' ||
      action === 'fill-contact' ||
      action === 'fill-preferences'
    ) {
      return kind === 'passenger' || kind === 'review' || kind === 'payment';
    }
    return true;
  }

  function renderAutofillStatus() {
    const wrap = $('#autofill-status');
    if (!wrap) return;
    const journey = selectedJourney();
    const passengers = selectedPassengers();
    const contact = selectedContact();

    wrap.innerHTML = `
      <div class="status-card">
        <div class="status-head">
          <h3>${esc(pageLabel())}</h3>
          <span class="pill ${
            pageConnected() ? 'pill-success' : pageStatus && pageStatus.error ? 'pill-danger' : 'pill-muted'
          } pill-plain">${pageConnected() ? 'Content script connected' : 'Not connected'}</span>
        </div>
        <div class="status-line"><span>Platform</span><span>${esc(
          pageStatus && pageStatus.page ? pageStatus.page.platform : '—'
        )}</span></div>
        <div class="status-line"><span>Journey</span><span>${
          journey
            ? `${esc(journey.label)} — ${esc(stationShort(journey.from))} → ${esc(
                stationShort(journey.to)
              )}, ${esc(formatDate(journey.date))}, ${esc(journey.quota)}`
            : '<span class="muted">None selected</span>'
        }</span></div>
        <div class="status-line"><span>Passengers</span><span>${
          passengers.length
            ? `${passengers.length} selected — ${esc(passengers.map((item) => item.name).join(', '))}`
            : '<span class="muted">None selected</span>'
        }</span></div>
        <div class="status-line"><span>Contact</span><span>${
          contact
            ? `${esc(contact.mobile || 'no mobile')}${contact.email ? ` · ${esc(contact.email)}` : ''}`
            : '<span class="muted">None selected</span>'
        }</span></div>
        ${
          pageStatus && pageStatus.context && pageStatus.context.routeText
            ? `<div class="status-line"><span>On screen</span><span>${esc(
                pageStatus.context.routeText
              )}</span></div>`
            : ''
        }
        ${
          pageStatus && pageStatus.error
            ? `<div class="form-error" style="margin-top:8px">${esc(pageStatus.error)}</div>`
            : ''
        }
      </div>
    `;
  }

  function renderAutofillActions() {
    const wrap = $('#autofill-actions');
    if (!wrap) return;

    const actions = [
      {
        action: 'fill-page',
        title: 'Fill this page',
        hint: 'Runs every section that applies to the current IRCTC page.'
      },
      {
        action: 'fill-journey',
        title: 'Fill journey search',
        hint: 'Source, destination, date, quota and concession.'
      },
      {
        action: 'fill-passengers',
        title: 'Fill passengers',
        hint: 'Adds each selected passenger through IRCTC\'s dialog.'
      },
      {
        action: 'fill-contact',
        title: 'Fill contact',
        hint: 'Mobile number; e-mail only if IRCTC exposes an editable field.'
      },
      {
        action: 'fill-preferences',
        title: 'Fill preferences',
        hint: 'Coach, insurance, reservation choice and berth options.'
      },
      {
        action: 'scan-trains',
        title: 'Scan train list',
        hint: 'Reads train numbers, classes, live status and prices.'
      },
      {
        action: 'select-train',
        title: 'Select matched train',
        hint: 'Expands availability and highlights the preferred class.'
      }
    ];

    wrap.innerHTML = actions
      .map((item) => {
        const enabled = actionEnabled(item.action);
        return `
          <button type="button" class="action-card" data-action="${item.action}" ${
            enabled ? '' : 'disabled'
          } data-was-disabled="${enabled ? 'false' : 'true'}">
            <strong>${esc(item.title)}</strong>
            <small>${esc(item.hint)}</small>
          </button>`;
      })
      .join('');
  }

  function resultsRows(results) {
    if (!results || !results.length) {
      return '<div class="muted">No fields were reported.</div>';
    }
    return results
      .map(
        (item) => `
        <div class="result-row">
          <span class="result-dot" style="background:${STATUS_COLORS[item.status] || 'var(--muted)'}"></span>
          <div>
            <div class="result-field">${esc(item.field || item.section || 'Field')} <span class="muted">· ${esc(
              STATUS_LABELS[item.status] || item.status
            )}</span></div>
            <div class="result-msg">${esc(item.message || '')}</div>
          </div>
        </div>`
      )
      .join('');
  }

  function renderAutofillResults() {
    const wrap = $('#autofill-results');
    if (!wrap) return;

    if (!lastResult && !lastScan) {
      wrap.innerHTML = `
        <div class="empty-state">
          <strong>No autofill run yet</strong>
          Choose an action above. Results appear here and in a small overlay on the IRCTC page.
        </div>`;
      return;
    }

    let html = '';

    if (lastResult) {
      const sections = lastResult.sections || [];
      html += `
        <div class="results-card">
          <div class="results-head">
            <h3>Last autofill · ${esc(lastResult.page ? lastResult.page.label : '')}</h3>
            <span class="muted">${esc(formatTime(lastResult.timestamp))}</span>
          </div>
          <div class="summary-chips">${summaryChips(lastResult.summary)}</div>
          ${sections
            .map(
              (section) => `
              <div class="results-section">
                <strong>${esc(section.name)}</strong>
                ${resultsRows(section.results)}
              </div>`
            )
            .join('')}
        </div>`;
    }

    if (lastScan) {
      const trains = lastScan.trains || [];
      const journey = selectedJourney();
      const wantedNumber = journey ? String(journey.trainNumber || '').toUpperCase() : '';
      const wantedName = journey ? String(journey.trainName || '').toLowerCase() : '';
      html += `
        <div class="results-card">
          <div class="results-head">
            <h3>Train scan · ${trains.length} train(s)</h3>
            <span class="muted">${esc(formatTime(new Date().toISOString()))}</span>
          </div>
          ${
            trains.length
              ? trains
                  .map((train) => {
                    const matches =
                      (wantedNumber && train.number === wantedNumber) ||
                      (wantedName && String(train.name || '').toLowerCase().includes(wantedName));
                    const classes = (train.classDetails || [])
                      .map(
                        (item) =>
                          `<span class="badge ${
                            matches ? 'badge-accent' : ''
                          }">${esc(item.label || item.code || 'Class')}${
                            item.status ? `: ${esc(item.status)}` : ''
                          }${item.price ? ` · ${esc(item.price)}` : ''}</span>`
                      )
                      .join('');
                    return `
                      <div class="train-card">
                        <div class="train-title">
                          <strong>${esc(train.number || '—')}</strong>
                          <span>${esc(train.name || '')}</span>
                          ${matches ? '<span class="badge badge-success">Matches profile</span>' : ''}
                        </div>
                        <div class="badge-row">${
                          classes || '<span class="badge">Availability not expanded</span>'
                        }</div>
                      </div>`;
                  })
                  .join('')
              : '<div class="muted">No train cards were found on this page.</div>'
          }
          <div class="muted" style="margin-top:8px">Live availability is read from IRCTC; nothing is assumed or auto-booked.</div>
        </div>`;
    }

    wrap.innerHTML = html;
  }

  function renderAutofill() {
    renderAutofillStatus();
    renderAutofillActions();
    renderAutofillResults();
  }

  /* ------------------------------------------------------------------ */
  /* Render all / tabs                                                   */
  /* ------------------------------------------------------------------ */

  function renderAll() {
    if (!state) return;
    renderDashboard();
    renderJourneys();
    renderPassengers();
    renderContacts();
    renderPreferences();
    renderSettings();
    renderAutofill();
  }

  function activateTab(name) {
    currentTab = name;
    $$('.tab').forEach((tab) => {
      const active = tab.dataset.tab === name;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $$('[data-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.panel !== name;
    });
    const main = $('#main');
    if (main) main.scrollTop = 0;

    if (name === 'preferences') renderPreferences();
    if (name === 'settings') renderSettings();
    if (name === 'autofill') renderAutofill();
    if (name === 'dashboard') renderDashboard();
    if (name === 'journeys') renderJourneys();
    if (name === 'passengers') renderPassengers();
    if (name === 'contacts') renderContacts();
  }

  /* ------------------------------------------------------------------ */
  /* Modal                                                               */
  /* ------------------------------------------------------------------ */

  function closeModal() {
    const root = $('#modal-root');
    if (!root) return;
    root.hidden = true;
    root.innerHTML = '';
  }

  function modalError(message) {
    const node = $('[data-role="error"]', $('#modal-root'));
    if (!node) return;
    node.hidden = false;
    node.textContent = message;
  }

  function openModal(options) {
    const root = $('#modal-root');
    if (!root) return;
    const opts = options || {};
    root.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(opts.title || 'Dialog')}">
        <div class="modal-head">
          <h2>${esc(opts.title || 'Dialog')}</h2>
          <button type="button" class="icon-btn" data-action="close-modal" aria-label="Close">×</button>
        </div>
        <form class="form" data-form="modal" autocomplete="off">
          <div class="modal-body">
            ${opts.body || ''}
            <div class="form-error" data-role="error" hidden></div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" data-action="close-modal">Cancel</button>
            <button type="submit" class="btn ${opts.danger ? 'btn-danger' : 'btn-primary'}">${esc(
              opts.submitLabel || 'Save'
            )}</button>
          </div>
        </form>
      </div>
    `;
    root.hidden = false;

    const form = $('form', root);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const errorNode = $('[data-role="error"]', root);
      if (errorNode) errorNode.hidden = true;
      const submit = $('button[type="submit"]', form);
      if (submit) {
        submit.disabled = true;
        submit.dataset.label = submit.textContent;
        submit.textContent = 'Saving…';
      }
      try {
        await opts.onSubmit(form);
        closeModal();
      } catch (err) {
        modalError(err && err.message ? err.message : String(err));
      } finally {
        if (submit && submit.isConnected) {
          submit.disabled = false;
          submit.textContent = submit.dataset.label || 'Save';
        }
      }
    });

    const first = $('input:not([type="hidden"]), select, textarea', form);
    if (first) {
      try {
        first.focus();
      } catch (_err) {
        /* ignore */
      }
    }
  }

  function confirmAction(message, onConfirm) {
    openModal({
      title: 'Please confirm',
      body: `<p>${esc(message)}</p>`,
      submitLabel: 'Confirm',
      danger: true,
      onSubmit: async () => {
        await onConfirm();
      }
    });
  }

  function formValue(form, name) {
    const field = form.elements.namedItem(name);
    return field ? String(field.value || '').trim() : '';
  }

  function formChecked(form, name) {
    const field = form.elements.namedItem(name);
    return !!(field && field.checked);
  }

  /* ------------------------------------------------------------------ */
  /* Journey modal                                                       */
  /* ------------------------------------------------------------------ */

  function stationFields(prefix, label, station) {
    const value = station || { name: '', code: '' };
    return `
      <div class="form-section">
        <h3>${esc(label)}</h3>
        <div class="field-grid">
          <label class="field">
            <span>Station name</span>
            <input name="${prefix}Name" value="${esc(value.name)}" placeholder="e.g. Chennai Central" />
          </label>
          <label class="field">
            <span>Station code</span>
            <input name="${prefix}Code" value="${esc(value.code)}" maxlength="5" placeholder="e.g. MAS" />
          </label>
        </div>
      </div>
    `;
  }

  function openJourneyModal(journey) {
    const value = journey || {
      label: '',
      from: { name: '', code: '' },
      to: { name: '', code: '' },
      date: '',
      travelClass: 'SL',
      quota: 'GENERAL',
      trainName: '',
      trainNumber: '',
      boarding: { name: '', code: '' },
      concession: 'None',
      preferredCoach: '',
      notes: ''
    };

    const classOptions = constants.TRAVEL_CLASSES.map(
      (item) =>
        `<option value="${esc(item.code)}" ${
          item.code === value.travelClass ? 'selected' : ''
        }>${esc(item.label)}</option>`
    ).join('');
    const quotaOptions = constants.QUOTAS.map(
      (quota) =>
        `<option value="${esc(quota)}" ${quota === value.quota ? 'selected' : ''}>${esc(
          quota
        )}</option>`
    ).join('');

    openModal({
      title: journey ? 'Edit journey' : 'Add journey',
      submitLabel: 'Save journey',
      body: `
        <div class="form-section">
          <div class="field-grid">
            <label class="field field-full">
              <span>Profile name</span>
              <input name="label" value="${esc(value.label)}" placeholder="e.g. Home → Chennai, Friday" />
            </label>
          </div>
        </div>
        ${stationFields('from', 'Source station', value.from)}
        ${stationFields('to', 'Destination station', value.to)}
        <div class="form-section">
          <h3>Journey</h3>
          <div class="field-grid">
            <label class="field">
              <span>Journey date</span>
              <input type="date" name="date" value="${esc(value.date)}" />
            </label>
            <label class="field">
              <span>Travel class</span>
              <select name="travelClass">${classOptions}</select>
            </label>
            <label class="field">
              <span>Quota</span>
              <select name="quota">${quotaOptions}</select>
            </label>
            <label class="field">
              <span>Concession</span>
              <input name="concession" value="${esc(value.concession || 'None')}" placeholder="None" />
              <small>Only applied if IRCTC offers the same concession.</small>
            </label>
            <label class="field">
              <span>Train number (optional)</span>
              <input name="trainNumber" value="${esc(value.trainNumber)}" placeholder="e.g. 12642" />
            </label>
            <label class="field">
              <span>Train name (optional)</span>
              <input name="trainName" value="${esc(value.trainName)}" placeholder="e.g. NZM CAPE SF EXP" />
            </label>
          </div>
        </div>
        ${stationFields('boarding', 'Boarding station (optional)', value.boarding)}
        <div class="form-section">
          <h3>Extras</h3>
          <div class="field-grid">
            <label class="field">
              <span>Preferred coach (optional)</span>
              <input name="preferredCoach" maxlength="3" value="${esc(
                value.preferredCoach
              )}" placeholder="e.g. S4" />
            </label>
            <label class="field field-full">
              <span>Notes</span>
              <textarea name="notes" placeholder="Anything you want to remember">${esc(
                value.notes
              )}</textarea>
            </label>
          </div>
        </div>
        <div class="form-note">The extension fills the search form. It does not press Search, BOOK, Continue or Pay for you.</div>
      `,
      onSubmit: async (form) => {
        const next = {
          id: value.id,
          label:
            formValue(form, 'label') ||
            `${formValue(form, 'fromCode') || formValue(form, 'fromName')} → ${
              formValue(form, 'toCode') || formValue(form, 'toName')
            }`,
          from: {
            name: formValue(form, 'fromName'),
            code: formValue(form, 'fromCode').toUpperCase()
          },
          to: {
            name: formValue(form, 'toName'),
            code: formValue(form, 'toCode').toUpperCase()
          },
          date: formValue(form, 'date'),
          travelClass: formValue(form, 'travelClass'),
          quota: formValue(form, 'quota'),
          concession: formValue(form, 'concession') || 'None',
          trainNumber: formValue(form, 'trainNumber'),
          trainName: formValue(form, 'trainName'),
          boarding: {
            name: formValue(form, 'boardingName'),
            code: formValue(form, 'boardingCode').toUpperCase()
          },
          preferredCoach: formValue(form, 'preferredCoach').toUpperCase(),
          notes: formValue(form, 'notes')
        };
        const errors = storage.validateJourney(next);
        if (errors.length) throw new Error(errors.join(' '));
        await storage.upsertJourney(next);
        await refresh();
        showToast('Journey saved.', 'success');
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Passenger modal                                                     */
  /* ------------------------------------------------------------------ */

  function openPassengerModal(passenger) {
    const value = passenger || {
      name: '',
      age: '',
      gender: 'Male',
      berth: 'No Preference',
      nationality: 'India',
      food: 'No Preference',
      seniorCitizen: false,
      child: false,
      childBerth: false
    };

    const optionList = (items, selected) =>
      items
        .map(
          (item) =>
            `<option value="${esc(item)}" ${item === selected ? 'selected' : ''}>${esc(
              item
            )}</option>`
        )
        .join('');

    openModal({
      title: passenger ? 'Edit passenger' : 'Add passenger',
      submitLabel: 'Save passenger',
      body: `
        <div class="form-section">
          <div class="field-grid">
            <label class="field field-full">
              <span>Full name (as on the ticket)</span>
              <input name="name" value="${esc(value.name)}" placeholder="e.g. Ramesh Kumar" />
            </label>
            <label class="field">
              <span>Age</span>
              <input type="number" name="age" min="1" max="120" value="${esc(value.age)}" />
            </label>
            <label class="field">
              <span>Gender</span>
              <select name="gender">${optionList(constants.GENDERS, value.gender)}</select>
            </label>
            <label class="field">
              <span>Berth preference</span>
              <select name="berth">${optionList(
                constants.BERTH_PREFERENCES,
                value.berth
              )}</select>
            </label>
            <label class="field">
              <span>Nationality</span>
              <select name="nationality">${optionList(
                constants.NATIONALITIES,
                value.nationality
              )}</select>
            </label>
            <label class="field">
              <span>Food preference</span>
              <select name="food">${optionList(
                constants.FOOD_PREFERENCES,
                value.food
              )}</select>
            </label>
          </div>
        </div>
        <div class="form-section">
          <h3>Special cases</h3>
          <label class="check">
            <input type="checkbox" name="seniorCitizen" ${
              value.seniorCitizen ? 'checked' : ''
            } />
            <span>Senior citizen
              <small>IRCTC decides whether a senior-citizen concession or quota applies.</small>
            </span>
          </label>
          <label class="check">
            <input type="checkbox" name="child" ${value.child ? 'checked' : ''} />
            <span>Child passenger
              <small>Child age rules and berth rules are enforced by IRCTC.</small>
            </span>
          </label>
          <label class="check">
            <input type="checkbox" name="childBerth" ${
              value.childBerth ? 'checked' : ''
            } />
            <span>Request a separate berth for the child
              <small>Only applied when IRCTC shows the child-berth option.</small>
            </span>
          </label>
        </div>
      `,
      onSubmit: async (form) => {
        const next = {
          id: value.id,
          name: formValue(form, 'name'),
          age: Number(formValue(form, 'age')),
          gender: formValue(form, 'gender'),
          berth: formValue(form, 'berth'),
          nationality: formValue(form, 'nationality'),
          food: formValue(form, 'food'),
          seniorCitizen: formChecked(form, 'seniorCitizen'),
          child: formChecked(form, 'child'),
          childBerth: formChecked(form, 'childBerth')
        };
        const errors = storage.validatePassenger(next);
        if (errors.length) throw new Error(errors.join(' '));
        await storage.upsertPassenger(next);
        await refresh();
        showToast('Passenger saved.', 'success');
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Contact modal                                                       */
  /* ------------------------------------------------------------------ */

  function openContactModal(contact) {
    const value = contact || {
      label: 'Primary contact',
      mobile: '',
      email: '',
      isDefault: state.contacts.length === 0
    };

    openModal({
      title: contact ? 'Edit contact' : 'Add contact',
      submitLabel: 'Save contact',
      body: `
        <div class="form-section">
          <div class="field-grid">
            <label class="field field-full">
              <span>Label</span>
              <input name="label" value="${esc(value.label)}" placeholder="e.g. My mobile" />
            </label>
            <label class="field">
              <span>Mobile number</span>
              <input name="mobile" inputmode="numeric" maxlength="10" value="${esc(
                value.mobile
              )}" placeholder="10 digits" />
            </label>
            <label class="field">
              <span>E-mail (optional)</span>
              <input type="email" name="email" value="${esc(value.email)}" placeholder="name@example.com" />
              <small>The beta site normally uses your IRCTC account e-mail.</small>
            </label>
          </div>
          <label class="check">
            <input type="checkbox" name="isDefault" ${
              value.isDefault ? 'checked' : ''
            } />
            <span>Use this contact by default</span>
          </label>
        </div>
      `,
      onSubmit: async (form) => {
        const next = {
          id: value.id,
          label: formValue(form, 'label') || 'Contact',
          mobile: formValue(form, 'mobile').replace(/\D/g, ''),
          email: formValue(form, 'email'),
          isDefault: formChecked(form, 'isDefault')
        };
        const errors = storage.validateContact(next);
        if (errors.length) throw new Error(errors.join(' '));
        await storage.upsertContact(next);
        await refresh();
        showToast('Contact saved.', 'success');
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Group modal                                                         */
  /* ------------------------------------------------------------------ */

  function openGroupModal() {
    if (!state.passengers.length) {
      showToast('Add passengers before creating a group.', 'error');
      return;
    }
    const selectedIds = new Set(state.selection.passengerIds);
    openModal({
      title: 'Save selection as group',
      submitLabel: 'Save group',
      body: `
        <div class="form-section">
          <label class="field">
            <span>Group name</span>
            <input name="name" placeholder="e.g. Family" />
          </label>
        </div>
        <div class="form-section">
          <h3>Passengers</h3>
          ${state.passengers
            .map(
              (passenger) => `
              <label class="check">
                <input type="checkbox" name="passenger" value="${esc(passenger.id)}" ${
                  selectedIds.has(passenger.id) ? 'checked' : ''
                } />
                <span>${esc(passenger.name)}<small>${esc(passengerLabel(passenger))}</small></span>
              </label>`
            )
            .join('')}
        </div>
      `,
      onSubmit: async (form) => {
        const name = formValue(form, 'name');
        if (!name) throw new Error('Give the group a name.');
        const passengerIds = $$('input[name="passenger"]:checked', form).map(
          (input) => input.value
        );
        if (!passengerIds.length) throw new Error('Select at least one passenger.');
        await storage.upsertGroup({ name, passengerIds });
        await storage.setSelection({ passengerIds });
        await refresh();
        showToast('Group saved and selected.', 'success');
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Preferences / settings save                                         */
  /* ------------------------------------------------------------------ */

  async function savePreferences(form) {
    const reservationChoice = 'NO_CHOICE';
    await storage.setPreferences({
      preferredCoach: formValue(form, 'preferredCoach').toUpperCase(),
      reservationChoice,
      bookOnlyIfConfirmed: formChecked(form, 'bookOnlyIfConfirmed'),
      autoUpgrade: formChecked(form, 'autoUpgrade'),
      travelInsurance: false,
      useSeniorCitizenQuota: formChecked(form, 'useSeniorCitizenQuota'),
      paymentMethod: formValue(form, 'paymentMethod') || 'BHIM_UPI'
    });
    dirty.preferences = false;
    await refresh();
    showToast('Preferences saved.', 'success');
  }

  async function saveSettings(form) {
    const delay = Number(formValue(form, 'fillDelayMs'));
    await storage.setSettings({
      overwriteExisting: formChecked(form, 'overwriteExisting'),
      confirmBeforeFill: formChecked(form, 'confirmBeforeFill'),
      autoFillJourneyOnLoad: formChecked(form, 'autoFillJourneyOnLoad'),
      autoSearchAfterJourneyFill: formChecked(form, 'autoSearchAfterJourneyFill'),
      autoFillPassengersOnLoad: formChecked(form, 'autoFillPassengersOnLoad'),
      autoSelectTrain: formChecked(form, 'autoSelectTrain'),
      autoOpenBooking: formChecked(form, 'autoOpenBooking'),
      fillDelayMs: Number.isFinite(delay) ? delay : 450,
      showOverlay: formChecked(form, 'showOverlay'),
      debug: formChecked(form, 'debug')
    });
    dirty.settings = false;
    await refresh();
    showToast('Settings saved.', 'success');
  }

  /* ------------------------------------------------------------------ */
  /* Data management                                                     */
  /* ------------------------------------------------------------------ */

  function exportData() {
    try {
      const json = storage.exportState(state);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      anchor.href = url;
      anchor.download = `irctc-autofill-backup-${stamp}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast('Backup exported.', 'success');
    } catch (err) {
      showToast(err.message || String(err), 'error');
    }
  }

  async function importData(file) {
    if (!file) return;
    const text = await file.text();
    let imported;
    try {
      imported = storage.importState(text);
    } catch (err) {
      showToast(err.message || String(err), 'error');
      return;
    }
    confirmAction(
      `Replace all saved profiles with the backup from ${file.name}? This cannot be undone.`,
      async () => {
        await storage.saveState(imported);
        await refresh();
        showToast('Backup imported.', 'success');
      }
    );
  }

  /* ------------------------------------------------------------------ */
  /* Event delegation                                                    */
  /* ------------------------------------------------------------------ */

  document.addEventListener('click', async (event) => {
    const tabButton = event.target.closest('[data-tab]');
    if (tabButton && !event.target.closest('[data-action]')) {
      activateTab(tabButton.dataset.tab);
      return;
    }

    const actionButton = event.target.closest('[data-action]');
    if (!actionButton) {
      if (event.target.id === 'modal-root') closeModal();
      return;
    }

    const action = actionButton.dataset.action;
    const id = actionButton.dataset.id;

    if (action === 'close-modal') {
      closeModal();
      return;
    }
    if (action === 'open-dashboard') {
      try {
        await api.runtime.sendMessage({ type: 'IRCTC_BG_OPEN_DASHBOARD' });
      } catch (_err) {
        try {
          await api.runtime.openOptionsPage();
        } catch (_err2) {
          showToast('Could not open the dashboard.', 'error');
        }
      }
      return;
    }
    if (action === 'goto-autofill') {
      activateTab('autofill');
      return;
    }
    if (action === 'refresh-status') {
      await refreshPageStatus();
      showToast('Page status refreshed.', 'success');
      return;
    }

    if (action === 'add-journey') return openJourneyModal(null);
    if (action === 'edit-journey') {
      return openJourneyModal(state.journeys.find((item) => item.id === id) || null);
    }
    if (action === 'use-journey') {
      await storage.setSelection({ journeyId: id });
      await refresh();
      showToast('Journey selected.', 'success');
      return;
    }
    if (action === 'duplicate-journey') {
      await storage.duplicateJourney(id);
      await refresh();
      showToast('Journey duplicated.', 'success');
      return;
    }
    if (action === 'delete-journey') {
      const journey = state.journeys.find((item) => item.id === id);
      confirmAction(
        `Delete journey "${journey ? journey.label : id}"? This cannot be undone.`,
        async () => {
          await storage.deleteJourney(id);
          await refresh();
          showToast('Journey deleted.', 'success');
        }
      );
      return;
    }

    if (action === 'add-passenger') return openPassengerModal(null);
    if (action === 'edit-passenger') {
      return openPassengerModal(state.passengers.find((item) => item.id === id) || null);
    }
    if (action === 'delete-passenger') {
      const passenger = state.passengers.find((item) => item.id === id);
      confirmAction(
        `Delete passenger "${passenger ? passenger.name : id}"? This cannot be undone.`,
        async () => {
          await storage.deletePassenger(id);
          await refresh();
          showToast('Passenger deleted.', 'success');
        }
      );
      return;
    }
    if (action === 'select-all-passengers') {
      await storage.setSelection({
        passengerIds: state.passengers.map((item) => item.id)
      });
      await refresh();
      return;
    }
    if (action === 'clear-passengers') {
      await storage.setSelection({ passengerIds: [] });
      await refresh();
      return;
    }
    if (action === 'save-group') return openGroupModal();
    if (action === 'use-group') {
      const group = state.groups.find((item) => item.id === id);
      if (!group) return;
      await storage.setSelection({ passengerIds: group.passengerIds });
      await refresh();
      showToast(`Group "${group.name}" selected.`, 'success');
      return;
    }
    if (action === 'delete-group') {
      const group = state.groups.find((item) => item.id === id);
      confirmAction(`Delete group "${group ? group.name : id}"?`, async () => {
        await storage.deleteGroup(id);
        await refresh();
        showToast('Group deleted.', 'success');
      });
      return;
    }

    if (action === 'add-contact') return openContactModal(null);
    if (action === 'edit-contact') {
      return openContactModal(state.contacts.find((item) => item.id === id) || null);
    }
    if (action === 'use-contact') {
      await storage.setSelection({ contactId: id });
      await refresh();
      showToast('Contact selected.', 'success');
      return;
    }
    if (action === 'default-contact') {
      await storage.setDefaultContact(id);
      await refresh();
      showToast('Default contact updated.', 'success');
      return;
    }
    if (action === 'delete-contact') {
      const contact = state.contacts.find((item) => item.id === id);
      confirmAction(`Delete contact "${contact ? contact.label : id}"?`, async () => {
        await storage.deleteContact(id);
        await refresh();
        showToast('Contact deleted.', 'success');
      });
      return;
    }

    if (action === 'fill-page') return runFill('page');
    if (action === 'fill-journey') return runFill('journey');
    if (action === 'fill-passengers') return runFill('passengers');
    if (action === 'fill-contact') return runFill('contact');
    if (action === 'fill-preferences') return runFill('preferences');
    if (action === 'select-train') return runFill('train');
    if (action === 'scan-trains') return scanTrains();

    if (action === 'export-data') return exportData();
    if (action === 'import-data') {
      const input = $('#import-file');
      if (input) input.click();
      return;
    }
    if (action === 'reset-data') {
      confirmAction(
        'Delete every saved journey, passenger, contact, preference and setting? Export a backup first if you need one.',
        async () => {
          await storage.saveState(storage.defaultState());
          lastResult = null;
          lastScan = null;
          await refresh();
          showToast('All local data was reset.', 'success');
        }
      );
      return;
    }
  });

  document.addEventListener('change', async (event) => {
    const checkbox = event.target.closest('input[data-action="toggle-passenger"]');
    if (checkbox) {
      await storage.togglePassengerSelection(checkbox.dataset.id);
      await refresh();
      return;
    }
    if (event.target.id === 'import-file') {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (file) await importData(file);
    }
  });

  document.addEventListener('input', (event) => {
    const form = event.target.closest('form[data-form]');
    if (!form) return;
    if (form.dataset.form === 'preferences') dirty.preferences = true;
    if (form.dataset.form === 'settings') dirty.settings = true;
  });

  document.addEventListener('submit', async (event) => {
    const form = event.target.closest('form[data-form]');
    if (!form || form.dataset.form === 'modal') return;
    event.preventDefault();
    try {
      if (form.dataset.form === 'preferences') await savePreferences(form);
      else if (form.dataset.form === 'settings') await saveSettings(form);
    } catch (err) {
      showToast(err.message || String(err), 'error');
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeModal();
  });

  if (api.raw.storage && api.raw.storage.onChanged) {
    api.raw.storage.onChanged.addListener((changes, areaName) => {
      if (areaName && areaName !== 'local') return;
      if (changes && changes[constants.STORAGE_KEY]) scheduleStateRefresh();
    });
  }

  /* ------------------------------------------------------------------ */
  /* Start                                                               */
  /* ------------------------------------------------------------------ */

  async function init() {
    try {
      await loadState();
      renderAll();
      activateTab('dashboard');
      await refreshPageStatus({ quiet: true });
      statusTimer = setInterval(() => {
        if (!busy) refreshPageStatus({ quiet: true });
      }, 6000);
    } catch (err) {
      showToast(err.message || String(err), 'error');
    }
  }

  window.addEventListener('unload', () => {
    if (statusTimer) clearInterval(statusTimer);
    if (stateRefreshTimer) clearTimeout(stateRefreshTimer);
  });

  init();
})();
