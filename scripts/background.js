/*
 * IRCTC Autofill - background script / service worker.
 *
 * Keeps profile storage initialised, routes the keyboard shortcut and lets
 * the popup ask for a fill without duplicating tab logic.
 */
(function (global) {
  'use strict';

  // Chrome loads only this file as a service worker, so pull in the shared
  // modules explicitly. Firefox already lists them in manifest background
  // scripts, and importScripts is absent there.
  if (typeof global.IRCTC === 'undefined' || !global.IRCTC.browserApi) {
    try {
      if (typeof global.importScripts === 'function') {
        global.importScripts('/utils/browser-api.js', '/utils/storage.js');
      }
    } catch (err) {
      console.error('[IRCTC Autofill] Could not load shared modules', err);
    }
  }

  const IRCTC = (global.IRCTC = global.IRCTC || {});
  const api = IRCTC.browserApi;
  const storage = IRCTC.storage;
  if (!api || !storage) {
    console.error('[IRCTC Autofill] Background started without browser API or storage.');
    return;
  }

  function log() {
    try {
      console.log.apply(console, ['[IRCTC Autofill background]'].concat(Array.prototype.slice.call(arguments)));
    } catch (_err) {
      /* ignore */
    }
  }

  async function ensureState() {
    try {
      const state = await storage.getState();
      await storage.saveState(state);
      log('Storage ready, schema version', state.version);
    } catch (err) {
      console.error('[IRCTC Autofill] Could not initialise storage', err);
    }
  }

  async function activeTab() {
    const tabs = await api.tabs.query({ active: true, currentWindow: true });
    return tabs && tabs.length ? tabs[0] : null;
  }

  async function fillActiveTab(options) {
    const tab = await activeTab();
    if (!tab) {
      return { ok: false, error: 'No active browser tab was found.' };
    }
    if (!api.isIRCTCUrl(tab.url)) {
      return {
        ok: false,
        error: 'The active tab is not an IRCTC page. Open https://www.irctc.co.in/ first.'
      };
    }
    try {
      const response = await api.tabs.sendMessage(tab.id, {
        type: 'IRCTC_FILL',
        scope: (options && options.scope) || 'page',
        confirmed: false
      });
      return response || { ok: false, error: 'The IRCTC page did not respond.' };
    } catch (err) {
      return {
        ok: false,
        error:
          'The extension could not reach this IRCTC tab. Reload the IRCTC page after installing or updating the extension, then try again.'
      };
    }
  }

  api.runtime.onMessage((message) => {
    const type = message && message.type;
    if (type === 'IRCTC_BG_OPEN_DASHBOARD') {
      return api.runtime.openOptionsPage().then(() => ({ ok: true }));
    }
    if (type === 'IRCTC_BG_FILL_ACTIVE_TAB') {
      return fillActiveTab(message);
    }
    if (type === 'IRCTC_BG_ACTIVE_TAB') {
      return activeTab().then((tab) => ({
        ok: true,
        tab: tab ? { id: tab.id, url: tab.url, title: tab.title } : null
      }));
    }
    if (type === 'IRCTC_BG_ENSURE_STATE') {
      return ensureState().then(() => ({ ok: true }));
    }
    return undefined;
  });

  if (api.raw.commands && api.raw.commands.onCommand) {
    api.raw.commands.onCommand.addListener((command) => {
      if (command !== 'fill-current-page') return;
      fillActiveTab({ scope: 'page' }).then((response) => {
        if (!response || !response.ok) {
          log('Shortcut fill failed', response && response.error);
        }
      });
    });
  }

  if (api.raw.runtime.onInstalled) {
    api.raw.runtime.onInstalled.addListener(() => {
      ensureState();
    });
  }

  if (api.raw.runtime.onStartup) {
    api.raw.runtime.onStartup.addListener(() => {
      ensureState();
    });
  }

  ensureState();
})(typeof globalThis !== 'undefined' ? globalThis : self);
