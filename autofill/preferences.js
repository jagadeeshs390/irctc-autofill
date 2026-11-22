/*
 * IRCTC Autofill - booking preferences.
 *
 * Beta selectors (from the site's own component template):
 *   #autoUpgradationSelected              checkbox  autoUpgradationSelected
 *   #confirmBerth                         checkbox  bookOnlyIfCnf
 *   input[formControlName="coachId"]      text      preferred coach (max 3)
 *   input[formControlName="travelInsuranceOpted"]   insurance switch
 *   p-dropdown[formControlName="reservationChoice"] reservation choice
 *
 * Only options that actually exist on the page are touched. Anything the
 * site does not expose is reported as unsupported instead of being faked.
 */
(function (global) {
  'use strict';

  const IRCTC = (global.IRCTC = global.IRCTC || {});
  const dom = IRCTC.dom;
  const detection = IRCTC.detection;
  if (!dom || !detection) {
    throw new Error('IRCTC.dom and IRCTC.detection must load before autofill/preferences.js');
  }

  function result(field, status, message, extra) {
    return Object.assign({ field, status, message }, extra || {});
  }

  function log() {
    if (IRCTC.log) IRCTC.log.apply(null, arguments);
  }

  function preferenceBody() {
    return document.querySelector('#bookingPreferencesBody');
  }

  async function ensurePreferencesOpen() {
    if (preferenceBody()) return preferenceBody();
    const toggle =
      document.querySelector('[aria-label="Other Preferences"]') ||
      document.querySelector('.preferences-heading button, .preferences-heading [role="button"]');
    if (!toggle) return null;
    dom.clickElement(toggle);
    try {
      return await dom.waitFor(() => preferenceBody(), {
        timeout: 3500,
        interval: 120,
        message: 'The IRCTC preferences section did not open.'
      });
    } catch (_err) {
      return null;
    }
  }

  function findInBody(selector) {
    const body = preferenceBody() || document;
    return body.querySelector(selector);
  }

  function checkboxState(input) {
    if (!input) return null;
    if (input.type === 'checkbox' || input.type === 'radio') return !!input.checked;
    return null;
  }

  function setBooleanControl(input, checked, label) {
    if (!input) return result(label, 'unsupported', `${label} is not available on this page.`);
    if (input.disabled || input.getAttribute('aria-disabled') === 'true') {
      return result(label, 'unsupported', `${label} is disabled for this booking.`);
    }
    const current = checkboxState(input);
    if (current === null) {
      return result(label, 'unsupported', `${label} is not a checkbox on this page.`);
    }
    if (current === !!checked) {
      return result(
        label,
        'skipped',
        `${label} is already ${checked ? 'enabled' : 'disabled'}.`
      );
    }
    const ok = dom.setCheckbox(input, !!checked);
    if (!ok) {
      return result(label, 'failed', `${label} did not change.`);
    }
    dom.highlight(input.closest('label') || input, { color: '#1a7f37' });
    return result(label, 'filled', `${label} ${checked ? 'enabled' : 'disabled'}.`);
  }

  async function setCoach(preferences, options) {
    const label = 'Preferred coach';
    const input = findInBody('input[formcontrolname="coachId"]') ||
      document.querySelector('#preferredCoach') ||
      document.querySelector('input[formcontrolname="preferredCoach"]');
    if (!input) {
      return result(label, 'unsupported', 'A preferred-coach field is not available on this page.');
    }

    const wanted = dom.normalizeText(preferences && preferences.preferredCoach).toUpperCase();
    if (!wanted) {
      return result(label, 'skipped', 'No preferred coach is configured.');
    }
    if (!/^[A-Z0-9]{1,3}$/.test(wanted)) {
      return result(
        label,
        'failed',
        'Preferred coach must be 1-3 letters or digits (for example S4 or B2).'
      );
    }

    const current = dom.normalizeText(input.value).toUpperCase();
    if (current === wanted && !(options && options.overwrite)) {
      return result(label, 'skipped', `Preferred coach is already ${wanted}.`);
    }
    if (input.readOnly || input.disabled) {
      return result(
        label,
        'unsupported',
        'The preferred-coach field is read-only for this booking.'
      );
    }

    try {
      await dom.typeInto(input, wanted, { delayMs: 100, blur: true });
      await dom.sleep(120);
      if (dom.normalizeText(input.value).toUpperCase() !== wanted) {
        return result(
          label,
          'failed',
          `The coach field did not accept "${wanted}" (it shows "${input.value}").`
        );
      }
      dom.highlight(input, { color: '#1a7f37' });
      return result(label, 'filled', `Preferred coach set to ${wanted}.`);
    } catch (err) {
      return result(label, 'failed', err.message || String(err));
    }
  }

  function reservationMatcher(mode) {
    const wanted = String(mode || 'NO_CHOICE').toUpperCase();
    return (text) => {
      if (wanted === 'NO_CHOICE') {
        return /no choice|no preference|none/i.test(text);
      }
      if (wanted === 'BOOK_ONLY_CONFIRMED') {
        return /confirm|cnf/i.test(text);
      }
      return /book|ticket/i.test(text) && !/confirm|cnf/i.test(text);
    };
  }

  async function setReservationChoice(preferences, options) {
    const label = 'Reservation choice';
    const host =
      dom.findPrimeDropdown('reservationChoice') ||
      (document.querySelector('#reservationChoice')
        ? document.querySelector('#reservationChoice').closest('p-dropdown, .ui-dropdown')
        : null);
    if (!host) {
      return result(label, 'unsupported', 'A reservation-choice control is not available on this page.');
    }

    const mode = 'NO_CHOICE';
    const display = host.querySelector('.p-dropdown-label, .ui-dropdown-label');
    const current = dom.normalizeText(display ? dom.safeText(display) : dom.safeText(host));
    if (mode === 'NO_CHOICE') {
      return result(
        label,
        'skipped',
        current
          ? `Reservation choice left unchanged (IRCTC shows "${current}").`
          : 'Reservation choice left unchanged.'
      );
    }
    return result(label, 'skipped', 'Reservation choice left unchanged.');
  }

  function insuranceSwitch() {
    const control = findInBody('[formcontrolname="travelInsuranceOpted"]');
    if (!control) return null;
    if (control.matches('input[type="checkbox"], input[type="radio"]')) return control;
    return control.closest('p-inputswitch, .p-inputswitch, .ui-inputswitch') || control;
  }

  function insuranceState(control) {
    if (!control) return null;
    if (control.matches('input[type="checkbox"], input[type="radio"]')) return !!control.checked;
    const aria = control.getAttribute('aria-checked');
    if (aria === 'true' || aria === 'false') return aria === 'true';
    return /p-inputswitch-checked|ui-inputswitch-checked/.test(String(control.className || ''));
  }

  async function setInsurance(preferences) {
    const label = 'Travel insurance';
    const control = insuranceSwitch();
    if (!control) {
      return result(
        label,
        'unsupported',
        'Travel insurance is not offered for this booking.'
      );
    }
    if (control.disabled || control.getAttribute('aria-disabled') === 'true') {
      return result(label, 'unsupported', 'The travel-insurance switch is disabled.');
    }

    const wanted = false;
    const current = insuranceState(control);
    if (current === wanted) {
      return result(
        label,
        'skipped',
        `Travel insurance is already ${wanted ? 'opted in' : 'opted out'}.`
      );
    }

    try {
      dom.clickElement(control.matches('input') ? control : control.querySelector('.p-inputswitch, .ui-inputswitch') || control);
      await dom.sleep(200);
      if (insuranceState(insuranceSwitch()) !== wanted) {
        return result(label, 'failed', 'The travel-insurance switch did not change.');
      }
      dom.highlight(control, { color: '#1a7f37' });
      return result(
        label,
        'filled',
        `Travel insurance ${wanted ? 'opted in' : 'opted out'}.`
      );
    } catch (err) {
      return result(label, 'failed', err.message || String(err));
    }
  }

  function setBhimUpiPreference(preferences) {
    const label = 'Payment method';
    const radio = document.querySelector('#payment-option-1');
    if (!radio) {
      return result(label, 'unsupported', 'Payment options are not available on this page.');
    }
    if (radio.disabled || radio.getAttribute('aria-disabled') === 'true') {
      return result(label, 'unsupported', 'The BHIM/UPI payment option is disabled.');
    }

    const wanted = String(preferences && preferences.paymentMethod || 'BHIM_UPI').toUpperCase() === 'BHIM_UPI';
    if (!wanted) {
      return result(label, 'skipped', 'Payment method preference is not BHIM/UPI.');
    }

    const primeRadio = radio.closest('p-radiobutton') || radio.parentElement;
    const box = primeRadio && primeRadio.querySelector('[role="radio"]');
    const current = radio.checked || (!!box && box.getAttribute('aria-checked') === 'true');

    if (current) {
      return result(label, 'skipped', 'BHIM/UPI is already selected.');
    }

    dom.clickElement(box || radio);
    dom.sleep(200);
    const updated = radio.checked || (
      box && box.getAttribute('aria-checked') === 'true'
    );
    if (!updated) {
      return result(label, 'failed', 'BHIM/UPI did not become selected.');
    }

    dom.highlight(box || radio, { color: '#1a7f37' });
    return result(label, 'filled', 'BHIM/UPI selected. No payment or submission was performed.');
  }

  async function fillBeta(preferences, options) {
    const results = [];
    const body = await ensurePreferencesOpen();
    if (!body) {
      return [
        result(
          'Booking preferences',
          'unsupported',
          'The IRCTC "Other Preferences" section could not be opened.'
        )
      ];
    }

    results.push(
      await setBooleanControl(
        body.querySelector('#autoUpgradationSelected'),
        !!(preferences && preferences.autoUpgrade),
        'Auto up-gradation'
      )
    );
    results.push(
      await setBooleanControl(
        body.querySelector('#confirmBerth'),
        !!(preferences && preferences.bookOnlyIfConfirmed),
        'Book only if confirmed'
      )
    );
    results.push(await setCoach(preferences, options));
    results.push(await setReservationChoice(preferences, options));
    results.push(await setInsurance(preferences));
    results.push(setBhimUpiPreference(preferences));
    return results;
  }

  async function fillLegacy(preferences, options) {
    const results = [];
    results.push(
      await setBooleanControl(
        document.querySelector('#autoUpgradation, input[formcontrolname="autoUpgradationSelected"]'),
        !!(preferences && preferences.autoUpgrade),
        'Auto up-gradation'
      )
    );
    results.push(
      await setBooleanControl(
        document.querySelector('#confirmBerth, input[formcontrolname="bookOnlyIfCnf"]'),
        !!(preferences && preferences.bookOnlyIfConfirmed),
        'Book only if confirmed'
      )
    );
    results.push(await setCoach(preferences, options));
    results.push(await setReservationChoice(preferences, options));
    results.push(await setInsurance(preferences));
    return results;
  }

  async function fill(payload) {
    const page = detection.detect();
    const preferences = (payload && payload.preferences) || {};
    const options = {
      overwrite: !!(payload && payload.settings && payload.settings.overwriteExisting)
    };

    const supported =
      page.kind === detection.PAGES.PASSENGER ||
      page.kind === detection.PAGES.REVIEW ||
      page.kind === detection.PAGES.PAYMENT;

    if (!supported) {
      return {
        ok: false,
        page,
        results: [
          result(
            'Booking preferences',
            'unsupported',
            `Booking preferences are not available on this page (${page.label}).`
          )
        ]
      };
    }

    const results =
      page.platform === 'legacy'
        ? await fillLegacy(preferences, options)
        : await fillBeta(preferences, options);

    log('Preference autofill finished', results);
    return {
      ok: results.some((item) => item.status === 'filled'),
      page,
      results
    };
  }

  IRCTC.preferencesAutofill = {
    fill,
    ensurePreferencesOpen
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
