/*
 * IRCTC Autofill - DOM helpers for Angular-controlled forms.
 *
 * IRCTC (both the current beta UI and the older Angular UI) keeps form state
 * in Angular, not in the DOM. Setting `input.value` alone does not update the
 * application model, so every write goes through the native value setter and
 * dispatches the events Angular listens for.
 */
(function (global) {
  'use strict';

  const IRCTC = (global.IRCTC = global.IRCTC || {});
  if (IRCTC.dom) return;

  const MONTHS_SHORT = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
  ];
  const MONTHS_LONG = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function debounce(fn, wait) {
    let timer = null;
    return function debounced() {
      const args = arguments;
      const context = this;
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(context, args), wait);
    };
  }

  function $(selector, root) {
    return (root || document).querySelector(selector);
  }

  function $$(selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector));
  }

  function safeText(element) {
    if (!element) return '';
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      return String(element.value || '');
    }
    return String(element.innerText || element.textContent || '');
  }

  function normalizeText(value) {
    return String(value || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function lower(value) {
    return normalizeText(value).toLowerCase();
  }

  function isVisible(element) {
    if (!element || !(element instanceof Element)) return false;
    if (element.hidden) return false;
    const style = global.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function visibleElements(elements) {
    return elements.filter(isVisible);
  }

  function firstVisible(selector, root) {
    return visibleElements($$(selector, root))[0] || null;
  }

  function isDisabled(element) {
    if (!element) return true;
    if (element.disabled) return true;
    if (element.getAttribute('aria-disabled') === 'true') return true;
    return /(^|\s)(disabled|ui-state-disabled|p-disabled)(\s|$)/.test(
      String(element.className || '')
    );
  }

  async function waitFor(predicate, options) {
    const opts = Object.assign(
      { timeout: 8000, interval: 100, message: 'Timed out waiting for the page' },
      options || {}
    );
    const deadline = Date.now() + opts.timeout;
    let lastError = null;

    while (Date.now() < deadline) {
      try {
        const value = typeof predicate === 'function' ? predicate() : $(predicate);
        if (value) return value;
      } catch (err) {
        lastError = err;
      }
      await sleep(opts.interval);
    }

    const error = new Error(opts.message);
    error.code = 'TIMEOUT';
    if (lastError) error.cause = lastError;
    throw error;
  }

  function waitForSelector(selector, options) {
    return waitFor(() => firstVisible(selector), Object.assign({
      message: `Timed out waiting for ${selector}`
    }, options || {}));
  }

  function waitForText(text, options) {
    const needle = lower(text);
    return waitFor(
      () => {
        if (lower(document.body && document.body.innerText).includes(needle)) {
          return document.body;
        }
        return null;
      },
      Object.assign({ message: `Timed out waiting for text "${text}"` }, options || {})
    );
  }

  function nativeValueSetter(element) {
    if (element instanceof HTMLTextAreaElement) {
      return Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    }
    if (element instanceof HTMLSelectElement) {
      return Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    }
    return Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  }

  function dispatchInputEvents(element, value, options) {
    const opts = options || {};
    try {
      element.focus({ preventScroll: false });
    } catch (_err) {
      try {
        element.focus();
      } catch (_err2) {
        /* ignore */
      }
    }

    try {
      const setter = nativeValueSetter(element);
      setter.call(element, value);
    } catch (_err) {
      element.value = value;
    }

    try {
      element.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          cancelable: false,
          inputType: 'insertText',
          data: String(value)
        })
      );
    } catch (_err) {
      element.dispatchEvent(new Event('input', { bubbles: true }));
    }

    element.dispatchEvent(new Event('change', { bubbles: true }));
    element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Unidentified' }));

    if (opts.blur) {
      try {
        element.blur();
      } catch (_err) {
        /* ignore */
      }
      element.dispatchEvent(new Event('blur', { bubbles: false }));
    }
  }

  function setInputValue(element, value, options) {
    if (!element) throw new Error('Cannot set a value on a missing input');
    const stringValue = value === null || value === undefined ? '' : String(value);
    dispatchInputEvents(element, stringValue, options);
    return element.value === stringValue;
  }

  /**
   * Type a value the way an autocomplete expects. Some Angular widgets
   * ignore a single bulk input event, so this dispatches a keydown/input/keyup
   * sequence as well as the final change event.
   */
  async function typeInto(element, value, options) {
    if (!element) throw new Error('Cannot type into a missing input');
    const opts = options || {};
    const stringValue = String(value === null || value === undefined ? '' : value);

    try {
      element.focus();
    } catch (_err) {
      /* ignore */
    }

    const setter = nativeValueSetter(element);
    setter.call(element, '');
    element.dispatchEvent(new Event('input', { bubbles: true }));

    element.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, key: stringValue.slice(-1) || 'a' })
    );

    setter.call(element, stringValue);
    try {
      element.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          inputType: 'insertText',
          data: stringValue
        })
      );
    } catch (_err) {
      element.dispatchEvent(new Event('input', { bubbles: true }));
    }

    element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Unidentified' }));
    element.dispatchEvent(new Event('change', { bubbles: true }));

    if (opts.delayMs) await sleep(opts.delayMs);
    return element.value === stringValue;
  }

  function pressKey(element, key) {
    const target = element || document.activeElement || document.body;
    const code = key.length === 1 ? `Key${key.toUpperCase()}` : key;
    ['keydown', 'keypress', 'keyup'].forEach((type) => {
      target.dispatchEvent(
        new KeyboardEvent(type, {
          bubbles: true,
          cancelable: true,
          key,
          code
        })
      );
    });
  }

  function clickElement(element, options) {
    if (!element) throw new Error('Cannot click a missing element');
    const opts = options || {};
    try {
      element.scrollIntoView({ block: 'center', inline: 'nearest' });
    } catch (_err) {
      /* ignore */
    }

    const rect = element.getBoundingClientRect();
    const clientX = rect.left + rect.width / 2;
    const clientY = rect.top + rect.height / 2;
    const pointerInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX,
      clientY,
      button: 0
    };

    if (typeof PointerEvent === 'function') {
      element.dispatchEvent(new PointerEvent('pointerdown', pointerInit));
    }
    element.dispatchEvent(new MouseEvent('mousedown', pointerInit));
    if (typeof PointerEvent === 'function') {
      element.dispatchEvent(new PointerEvent('pointerup', pointerInit));
    }
    element.dispatchEvent(new MouseEvent('mouseup', pointerInit));

    // Exactly one click event must reach the page. Dispatching a synthetic
    // click *and* calling the native click() would fire the handler twice and
    // toggle widgets such as PrimeNG dropdowns straight back off.
    if (opts.noNativeClick) {
      element.dispatchEvent(new MouseEvent('click', pointerInit));
    } else {
      try {
        element.click();
      } catch (_err) {
        element.dispatchEvent(new MouseEvent('click', pointerInit));
      }
    }
    return true;
  }

  function findByLabel(root, labels, selectors) {
    const container = root || document;
    const hints = (Array.isArray(labels) ? labels : [labels]).map(lower);
    const controls = visibleElements(
      $$(selectors || 'input, select, textarea', container)
    );

    for (const control of controls) {
      const haystack = lower(
        [
          control.id,
          control.name,
          control.getAttribute('formcontrolname'),
          control.getAttribute('aria-label'),
          control.getAttribute('placeholder'),
          control.getAttribute('data-placeholder')
        ].join(' ')
      );
      if (hints.some((hint) => haystack.includes(hint))) return control;

      const label =
        (control.id && container.querySelector(`label[for="${CSS.escape(control.id)}"]`)) ||
        control.closest('label');
      if (label && hints.some((hint) => lower(safeText(label)).includes(hint))) {
        return control;
      }
    }

    const labelNodes = visibleElements($$('label, .field-label, .form-label, span, div', container));
    for (const node of labelNodes) {
      const nodeText = lower(safeText(node));
      if (!hints.some((hint) => nodeText === hint || nodeText.includes(hint))) continue;
      const wrapper = node.closest(
        '.field-box, .form-group, .psgn-details, .passenger-card, .input-group, td, li, div'
      );
      if (!wrapper) continue;
      const control = firstVisible(selectors || 'input, select, textarea', wrapper);
      if (control) return control;
    }

    return null;
  }

  function findClickableByText(root, text, selectors) {
    const needle = lower(text);
    const candidates = visibleElements(
      $$(selectors || 'button, a, [role="button"], [role="option"], li, .custom-option', root)
    );
    return (
      candidates.find((element) => lower(safeText(element)) === needle) ||
      candidates.find((element) => lower(safeText(element)).includes(needle)) ||
      null
    );
  }

  function highlight(element, options) {
    if (!element) return () => {};
    const opts = Object.assign({ color: '#1a73e8', duration: 2600 }, options || {});
    const previousOutline = element.style.outline;
    const previousOffset = element.style.outlineOffset;
    const previousShadow = element.style.boxShadow;
    element.style.outline = `3px solid ${opts.color}`;
    element.style.outlineOffset = '2px';
    element.style.boxShadow = `0 0 0 4px ${opts.color}22`;
    const timer = setTimeout(() => {
      element.style.outline = previousOutline;
      element.style.outlineOffset = previousOffset;
      element.style.boxShadow = previousShadow;
    }, opts.duration);
    return () => {
      clearTimeout(timer);
      element.style.outline = previousOutline;
      element.style.outlineOffset = previousOffset;
      element.style.boxShadow = previousShadow;
    };
  }

  function selectNativeOption(select, desired) {
    if (!select || select.tagName !== 'SELECT') return false;
    const needle = lower(desired);
    const options = Array.prototype.slice.call(select.options);
    const option =
      options.find((item) => lower(item.value) === needle) ||
      options.find((item) => lower(item.textContent) === needle) ||
      options.find((item) => lower(item.textContent).includes(needle));
    if (!option) return false;
    select.value = option.value;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return select.value === option.value;
  }

  function parseISODate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    if (!match) return null;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function toISODate(date) {
    if (!date || Number.isNaN(date.getTime())) return '';
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function formatDisplayDate(date) {
    if (!date) return '';
    return `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]} ${date.getFullYear()}`;
  }

  function formatDMY(date) {
    if (!date) return '';
    return `${String(date.getDate()).padStart(2, '0')}/${String(
      date.getMonth() + 1
    ).padStart(2, '0')}/${date.getFullYear()}`;
  }

  function parseLooseDate(value) {
    const source = normalizeText(value);
    let match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(source);
    if (match) {
      return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    }
    match = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/.exec(source);
    if (match) {
      return new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
    }
    match = /^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/.exec(source);
    if (match) {
      const month = MONTHS_SHORT.findIndex(
        (name) => name.toLowerCase() === match[2].slice(0, 3).toLowerCase()
      );
      if (month !== -1) {
        return new Date(Number(match[3]), month, Number(match[1]));
      }
    }
    return null;
  }

  function dateMatchesText(date, value) {
    const parsed = parseLooseDate(value);
    if (!parsed) return false;
    return (
      parsed.getFullYear() === date.getFullYear() &&
      parsed.getMonth() === date.getMonth() &&
      parsed.getDate() === date.getDate()
    );
  }

  function closest(element, selector) {
    return element && element.closest ? element.closest(selector) : null;
  }

  /**
   * Find a control by its Angular formControlName. Attribute names are
   * lower-cased by the HTML parser, so both spellings are attempted.
   */
  function findControl(name) {
    const value = String(name || '');
    return (
      document.querySelector(`[formcontrolname="${value}"]`) ||
      document.querySelector(`[formControlName="${value}"]`) ||
      null
    );
  }

  function findPrimeDropdown(name) {
    const control = findControl(name);
    if (!control) return null;
    return control.matches('p-dropdown, .ui-dropdown, .p-dropdown')
      ? control
      : control.closest('p-dropdown, .ui-dropdown, .p-dropdown') || control;
  }

  function visiblePrimePanels() {
    return visibleElements(
      $$(
        '.ui-dropdown-panel, .p-dropdown-panel, .ap-dropdown-panel, .ui-dropdown-items-wrapper, .p-dropdown-items-wrapper'
      )
    );
  }

  async function choosePrimeOption(host, desired, options) {
    if (!host) throw new Error('Dropdown was not found');
    const opts = options || {};
    const wanted = lower(desired);
    const display = host.querySelector('.ui-dropdown-label, .p-dropdown-label');
    const current = normalizeText(display ? display.innerText : host.innerText);

    if (wanted && lower(current) === wanted && !opts.overwrite) {
      return { changed: false, value: current };
    }

    const trigger = host.querySelector('.ui-dropdown-trigger, .p-dropdown-trigger') || host;
    clickElement(trigger);

    const item = await waitFor(
      () => {
        // PrimeNG renders the panel inside the widget unless appendTo="body"
        // is used, so prefer the host's own panel to avoid mixing options
        // from another dropdown that happens to be open.
        const local = host.querySelector(
          '.ui-dropdown-panel, .p-dropdown-panel, .ap-dropdown-panel'
        );
        const panels = [];
        if (local) {
          const rect = local.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) panels.push(local);
        }
        visiblePrimePanels().forEach((panel) => {
          if (panels.indexOf(panel) === -1) panels.push(panel);
        });
        const items = panels.reduce(
          (list, panel) =>
            list.concat(
              visibleElements(
                $$(
                  'li.ui-dropdown-item, li.p-dropdown-item, .ui-dropdown-item, .p-dropdown-item',
                  panel
                )
              )
            ),
          []
        );
        const matched = opts.match
          ? items.find((entry) => opts.match(lower(normalizeText(entry.innerText))))
          : null;
        if (opts.match) return matched || null;
        return (
          items.find((entry) => lower(normalizeText(entry.innerText)) === wanted) ||
          items.find((entry) => lower(normalizeText(entry.innerText)).includes(wanted)) ||
          items.find((entry) => wanted.includes(lower(normalizeText(entry.innerText)))) ||
          null
        );
      },
      {
        timeout: opts.timeout || 3500,
        interval: 100,
        message: opts.message || `Option "${desired}" was not found`
      }
    );

    const chosenText = normalizeText(item.innerText);
    clickElement(item);
    await sleep(220);
    const updated = normalizeText(
      host.querySelector('.ui-dropdown-label, .p-dropdown-label')
        ? host.querySelector('.ui-dropdown-label, .p-dropdown-label').innerText
        : host.innerText
    );
    return { changed: true, value: updated, chosenText };
  }

  function setCheckbox(input, checked) {
    if (!input) return false;
    if (!!input.checked === !!checked) return true;
    clickElement(input.closest('label') || input, { noNativeClick: true });
    if (!!input.checked !== !!checked) {
      try {
        input.click();
      } catch (_err) {
        /* ignore */
      }
    }
    if (!!input.checked !== !!checked) {
      input.checked = !!checked;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return !!input.checked === !!checked;
  }

  function describe(element) {
    if (!element) return 'missing element';
    return `<${element.tagName.toLowerCase()}${
      element.id ? `#${element.id}` : ''
    }${element.className ? `.${String(element.className).trim().replace(/\s+/g, '.')}` : ''}>`;
  }

  IRCTC.dom = {
    MONTHS_SHORT,
    MONTHS_LONG,
    $,
    $$,
    sleep,
    debounce,
    safeText,
    normalizeText,
    lower,
    isVisible,
    visibleElements,
    firstVisible,
    isDisabled,
    waitFor,
    waitForSelector,
    waitForText,
    setInputValue,
    typeInto,
    pressKey,
    clickElement,
    findByLabel,
    findClickableByText,
    highlight,
    selectNativeOption,
    parseISODate,
    toISODate,
    formatDisplayDate,
    formatDMY,
    parseLooseDate,
    dateMatchesText,
    closest,
    findControl,
    findPrimeDropdown,
    choosePrimeOption,
    setCheckbox,
    describe
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
