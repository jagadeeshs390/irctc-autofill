/*
 * IRCTC Autofill - booking contact details.
 *
 * Beta site: the booking contact block (.booking-contact-phone) contains a
 * single editable mobile field (#additionalMobileNumber, formControlName
 * "mobileNumber"). The e-mail address is taken from the signed-in IRCTC
 * account and is displayed read-only, so the extension never pretends to set
 * it.
 *
 * Legacy site: #email / #mobileNumber (or formControlName equivalents) are
 * ordinary editable inputs.
 */
(function (global) {
  'use strict';

  const IRCTC = (global.IRCTC = global.IRCTC || {});
  const dom = IRCTC.dom;
  const detection = IRCTC.detection;
  if (!dom || !detection) {
    throw new Error('IRCTC.dom and IRCTC.detection must load before autofill/contact.js');
  }

  function result(field, status, message, extra) {
    return Object.assign({ field, status, message }, extra || {});
  }

  function log() {
    if (IRCTC.log) IRCTC.log.apply(null, arguments);
  }

  function insideDialog(element) {
    return !!(element && element.closest('.add-passenger-dialog, [role="dialog"]'));
  }

  function visibleOutsideDialog(selector) {
    return (
      dom
        .visibleElements(dom.$$(selector))
        .filter((element) => !insideDialog(element))[0] || null
    );
  }

  function findBetaMobileInput() {
    const direct =
      visibleOutsideDialog('#additionalMobileNumber') ||
      visibleOutsideDialog('.booking-contact-phone input[type="tel"]') ||
      visibleOutsideDialog('.booking-contact-phone input[formcontrolname="mobileNumber"]') ||
      visibleOutsideDialog('input[formcontrolname="mobileNumber"]');
    if (direct) return direct;

    const container =
      document.querySelector('.booking-contact-phone, .booking-contact-summary') || document;
    return dom.findByLabel(container, ['mobile number', 'alternate mobile', 'mobile'], 'input');
  }

  function findEmailInput() {
    return (
      visibleOutsideDialog('#email') ||
      visibleOutsideDialog('input[formcontrolname="email"]') ||
      visibleOutsideDialog('input[formcontrolname="emailId"]') ||
      visibleOutsideDialog('input[type="email"]') ||
      visibleOutsideDialog('input[name="email"]') ||
      visibleOutsideDialog('input[name="emailId"]')
    );
  }

  function cleanMobile(value) {
    return String(value || '').replace(/\D/g, '').slice(-10);
  }

  function isReadOnly(input) {
    return (
      !input ||
      input.readOnly ||
      input.disabled ||
      input.getAttribute('aria-readonly') === 'true' ||
      input.getAttribute('aria-disabled') === 'true'
    );
  }

  async function fillMobile(contact, options) {
    const label = 'Mobile number';
    const input = findBetaMobileInput();
    if (!input) {
      return result(
        label,
        'unsupported',
        'The IRCTC contact mobile field was not found on this page.'
      );
    }

    const wanted = cleanMobile(contact && contact.mobile);
    if (!/^\d{10}$/.test(wanted)) {
      return result(
        label,
        'failed',
        'The selected contact profile does not contain a 10-digit mobile number.'
      );
    }

    if (isReadOnly(input)) {
      return result(
        label,
        'unsupported',
        'The contact mobile field is read-only. IRCTC is using the mobile number registered to your account.'
      );
    }

    const current = cleanMobile(input.value);
    if (current === wanted && !(options && options.overwrite)) {
      return result(label, 'skipped', `Mobile number is already ${wanted}.`, {
        value: wanted
      });
    }

    try {
      await dom.typeInto(input, wanted, { delayMs: 120, blur: true });
      await dom.sleep(180);
      const updated = cleanMobile(input.value);
      if (updated !== wanted) {
        return result(
          label,
          'failed',
          `The mobile field did not accept the number (it shows "${input.value}").`
        );
      }
      dom.highlight(input, { color: '#1a7f37' });
      return result(label, 'filled', `Mobile number set to ${wanted}.`, { value: wanted });
    } catch (err) {
      return result(label, 'failed', err.message || String(err));
    }
  }

  async function fillEmail(contact, options) {
    const label = 'E-mail address';
    const email = String((contact && contact.email) || '').trim();
    const input = findEmailInput();

    if (!input) {
      return result(
        label,
        'unsupported',
        'The beta site uses the e-mail registered to your IRCTC account and does not show an editable e-mail field. Change it in your IRCTC profile if needed.'
      );
    }

    if (isReadOnly(input)) {
      return result(
        label,
        'unsupported',
        'The e-mail field is read-only; IRCTC uses the address registered to your account.'
      );
    }

    if (!email) {
      return result(label, 'skipped', 'No e-mail address is configured in the contact profile.');
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return result(label, 'failed', 'The configured e-mail address is not valid.');
    }

    const current = dom.normalizeText(input.value);
    if (dom.lower(current) === dom.lower(email) && !(options && options.overwrite)) {
      return result(label, 'skipped', `E-mail address is already ${email}.`);
    }

    try {
      await dom.typeInto(input, email, { delayMs: 120, blur: true });
      await dom.sleep(150);
      if (dom.lower(input.value) !== dom.lower(email)) {
        return result(
          label,
          'failed',
          `The e-mail field did not accept the address (it shows "${input.value}").`
        );
      }
      dom.highlight(input, { color: '#1a7f37' });
      return result(label, 'filled', `E-mail address set to ${email}.`);
    } catch (err) {
      return result(label, 'failed', err.message || String(err));
    }
  }

  async function fill(payload) {
    const page = detection.detect();
    const contact = payload && payload.contact;
    const options = {
      overwrite: !!(payload && payload.settings && payload.settings.overwriteExisting)
    };
    const results = [];

    if (!contact) {
      results.push(
        result('Contact details', 'failed', 'No contact profile is selected in the extension.')
      );
      return { ok: false, page, results };
    }

    const supported =
      page.kind === detection.PAGES.PASSENGER ||
      page.kind === detection.PAGES.REVIEW ||
      page.kind === detection.PAGES.PAYMENT;

    if (!supported) {
      results.push(
        result(
          'Contact details',
          'unsupported',
          `Contact details are not available on this page (${page.label}). Open the passenger details page.`
        )
      );
      return { ok: false, page, results };
    }

    results.push(await fillMobile(contact, options));
    results.push(await fillEmail(contact, options));

    log('Contact autofill finished', results);
    return {
      ok: results.some((item) => item.status === 'filled'),
      page,
      results
    };
  }

  IRCTC.contactAutofill = {
    fill,
    fillMobile,
    fillEmail
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
