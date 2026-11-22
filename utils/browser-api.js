/*
 * IRCTC Autofill - cross-browser WebExtensions wrapper.
 *
 * Firefox exposes promise-based `browser.*` APIs. Chromium exposes
 * callback/promise hybrids under `chrome.*`. Every module in this extension
 * talks to the browser only through this file.
 */
(function (global) {
  'use strict';

  const IRCTC = (global.IRCTC = global.IRCTC || {});
  if (IRCTC.browserApi) return;

  const raw =
    global.browser && global.browser.runtime
      ? global.browser
      : global.chrome && global.chrome.runtime
        ? global.chrome
        : null;

  const isFirefox = !!(global.browser && global.browser.runtime);

  function lastError() {
    try {
      return raw && raw.runtime && raw.runtime.lastError
        ? new Error(raw.runtime.lastError.message)
        : null;
    } catch (_err) {
      return null;
    }
  }

  /**
   * Call an extension API using the callback form on Chromium and the
   * promise form on Firefox. Some Chromium APIs also return a promise, so
   * both completion paths are observed and only the first one wins.
   */
  function call(fn, thisArg, args) {
    if (!raw) {
      return Promise.reject(
        new Error('WebExtension APIs are not available in this context.')
      );
    }
    if (isFirefox) {
      try {
        return Promise.resolve(fn.apply(thisArg, args));
      } catch (err) {
        return Promise.reject(err);
      }
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fnName, value) => {
        if (settled) return;
        settled = true;
        const err = lastError();
        if (err) reject(err);
        else fnName(value);
      };

      let returned;
      try {
        returned = fn.apply(thisArg, [
          ...args,
          (value) => finish(resolve, value)
        ]);
      } catch (err) {
        reject(err);
        return;
      }

      if (returned && typeof returned.then === 'function') {
        returned.then(
          (value) => finish(resolve, value),
          (err) => finish(reject, err)
        );
      }
    });
  }

  function storageGet(keys) {
    return call(raw.storage.local.get, raw.storage.local, [keys]).then(
      (result) => result || {}
    );
  }

  function storageSet(values) {
    return call(raw.storage.local.set, raw.storage.local, [values]);
  }

  function storageRemove(keys) {
    return call(raw.storage.local.remove, raw.storage.local, [keys]);
  }

  function storageClear() {
    return call(raw.storage.local.clear, raw.storage.local, []);
  }

  function sendMessage(message) {
    return call(raw.runtime.sendMessage, raw.runtime, [message]);
  }

  function tabsQuery(queryInfo) {
    return call(raw.tabs.query, raw.tabs, [queryInfo || {}]).then(
      (tabs) => tabs || []
    );
  }

  function tabsSendMessage(tabId, message) {
    return call(raw.tabs.sendMessage, raw.tabs, [tabId, message]);
  }

  function tabsCreate(createProperties) {
    return call(raw.tabs.create, raw.tabs, [createProperties]);
  }

  function tabsUpdate(tabId, updateProperties) {
    return call(raw.tabs.update, raw.tabs, [tabId, updateProperties]);
  }

  function openOptionsPage() {
    if (!raw) return Promise.resolve(false);
    if (raw.runtime.openOptionsPage) {
      if (isFirefox) return Promise.resolve(raw.runtime.openOptionsPage());
      return new Promise((resolve) => {
        try {
          raw.runtime.openOptionsPage(() => resolve());
        } catch (_err) {
          resolve();
        }
      });
    }
    return tabsCreate({ url: raw.runtime.getURL('dashboard/dashboard.html') });
  }

  /**
   * Register a message listener that may return a value or a promise.
   * Chromium needs `return true` when the response is asynchronous.
   */
  function onMessage(handler) {
    if (!raw) return () => {};
    raw.runtime.onMessage.addListener((message, sender, sendResponse) => {
      let result;
      try {
        result = handler(message, sender);
      } catch (err) {
        sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
        return false;
      }

      if (result && typeof result.then === 'function') {
        result.then(
          (value) => sendResponse(value === undefined ? { ok: true } : value),
          (err) =>
            sendResponse({
              ok: false,
              error: err && err.message ? err.message : String(err)
            })
        );
        return true;
      }

      if (result !== undefined) sendResponse(result);
      return false;
    });
  }

  function isIRCTCUrl(url) {
    return /^https:\/\/www\.irctc\.co\.in\//i.test(String(url || ''));
  }

  IRCTC.browserApi = {
    raw,
    isFirefox,
    storage: {
      get: storageGet,
      set: storageSet,
      remove: storageRemove,
      clear: storageClear
    },
    runtime: {
      sendMessage,
      onMessage,
      getURL: (path) => (raw ? raw.runtime.getURL(path) : path),
      openOptionsPage,
      id: raw ? raw.runtime.id : null
    },
    tabs: {
      query: tabsQuery,
      sendMessage: tabsSendMessage,
      create: tabsCreate,
      update: tabsUpdate
    },
    isIRCTCUrl
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
