/*
 * IRCTC Autofill - passenger details.
 *
 * Beta site flow:
 *   1. Press "Add Passenger" (button.btn-new-passenger).
 *   2. A p-dialog (add-passenger-dialog) opens with:
 *        #bdo-passengerName  (p-autocomplete)
 *        #bdo-passengerAge   (number input)
 *        p-dropdown[formcontrolname="passengerGender"]
 *        p-dropdown[formcontrolname="passengerNationality"]
 *        p-dropdown[formcontrolname="passengerBerthChoice"]
 *        p-dropdown[formcontrolname="passengerFoodChoice"]
 *   3. Press the dialog's .ap-add-btn, then repeat.
 *
 * Legacy site flow: fill the psgn-* row fields directly and press the
 * "Add Passenger" link when more rows are needed.
 */
(function (global) {
  'use strict';

  const IRCTC = (global.IRCTC = global.IRCTC || {});
  const dom = IRCTC.dom;
  const detection = IRCTC.detection;
  if (!dom || !detection) {
    throw new Error('IRCTC.dom and IRCTC.detection must load before autofill/passengers.js');
  }

  const BERTH_CODES = {
    'No Preference': ['NP', 'NO PREFERENCE', 'NO PREF'],
    Lower: ['LB', 'LOWER'],
    Middle: ['MB', 'MIDDLE'],
    Upper: ['UB', 'UPPER'],
    'Side Lower': ['SL', 'SIDE LOWER'],
    'Side Upper': ['SU', 'SIDE UPPER'],
    Window: ['WS', 'WINDOW'],
    Aisle: ['AS', 'AISLE']
  };

  function result(field, status, message, extra) {
    return Object.assign({ field, status, message }, extra || {});
  }

  function log() {
    if (IRCTC.log) IRCTC.log.apply(null, arguments);
  }

  function maxPassengers(journey) {
    const quota = String((journey && journey.quota) || '').toUpperCase();
    return quota.includes('TATKAL') ? 4 : 6;
  }

  function visibleDialog() {
    return dom
      .visibleElements(dom.$$('.add-passenger-dialog, [role="dialog"]'))
      .find(
        (dialog) =>
          !!dialog.querySelector('#bdo-passengerName') ||
          dom.lower(dialog.innerText).includes('passenger details')
      ) || null;
  }

  async function openPassengerDialog() {
    if (visibleDialog()) return visibleDialog();

    const addButton =
      document.querySelector('.btn-new-passenger') ||
      dom.findClickableByText(
        document,
        'Add Passenger',
        'button, a, [role="button"], .btn'
      );
    if (!addButton) {
      throw new Error(
        'The "Add Passenger" button was not found. Make sure the IRCTC passenger page is open.'
      );
    }

    dom.clickElement(addButton);
    return dom.waitFor(
      () => {
        const dialog = visibleDialog();
        const input = document.querySelector('#bdo-passengerName');
        return dialog && input && dom.isVisible(input) ? dialog : null;
      },
      { timeout: 6000, interval: 150, message: 'The passenger dialog did not open.' }
    );
  }

  function readDialogErrors(dialog) {
    if (!dialog) return '';
    return dom
      .$$(
        '.ap-validation-messages, [role="alert"], .ui-message-error, .ui-message, .error-message',
        dialog
      )
      .map((node) => dom.normalizeText(node.innerText))
      .filter((text) => text && !/^passenger details$/i.test(text))
      .join(' | ');
  }

  function berthMatches(desired) {
    const wanted = dom.lower(desired);
    const codes = BERTH_CODES[desired] || [];
    return (text) => {
      if (!wanted) return false;
      if (wanted === 'no preference') {
        return text.includes('no preference') || text === 'np';
      }
      if (text === wanted) return true;
      return codes.some((code) => {
        const lowerCode = code.toLowerCase();
        if (lowerCode.length === 2) {
          return new RegExp(`\\b${lowerCode}\\b`, 'i').test(text);
        }
        return text.includes(lowerCode);
      });
    };
  }

  function foodMatches(desired) {
    const wanted = dom.lower(desired);
    if (!wanted || wanted === 'no preference') return null;
    if (wanted === 'veg') {
      return (text) => text === 'veg' || text === 'vegetarian' || /^v\b/.test(text);
    }
    if (wanted === 'non veg') {
      return (text) => text.includes('non veg') || text.includes('non-veg') || /^n\b/.test(text);
    }
    return (text) => text === wanted || text.includes(wanted);
  }

  async function fillDropdown(name, desired, label, options) {
    const host = dom.findPrimeDropdown(name);
    if (!host) return result(label, 'unsupported', `${label} is not available in this dialog.`);
    if (!desired) return result(label, 'skipped', `${label} is not configured.`);

    const display = host.querySelector('.ui-dropdown-label, .p-dropdown-label');
    const current = dom.normalizeText(display ? display.innerText : host.innerText);
    if (dom.lower(current) === dom.lower(desired) && !(options && options.overwrite)) {
      return result(label, 'skipped', `${label} already set to ${current}.`);
    }

    if (
      host.getAttribute('aria-disabled') === 'true' ||
      host.classList.contains('ui-state-disabled') ||
      host.classList.contains('p-disabled')
    ) {
      return result(
        label,
        'unsupported',
        `${label} is read-only for this passenger (shows "${current}").`
      );
    }

    try {
      const chosen = await dom.choosePrimeOption(host, desired, {
        overwrite: !!(options && options.overwrite),
        match: name === 'passengerBerthChoice' ? berthMatches(desired) : name === 'passengerFoodChoice' ? foodMatches(desired) : null,
        message: `${label} option "${desired}" was not offered`
      });
      dom.highlight(host, { color: '#1a7f37' });
      return result(
        label,
        chosen.changed ? 'filled' : 'skipped',
        chosen.changed
          ? `${label} set to ${chosen.value}.`
          : `${label} already set to ${chosen.value}.`,
        { value: chosen.value }
      );
    } catch (err) {
      // IRCTC offers no explicit "no preference" entry for berth and food.
      if (/^no preference$/i.test(desired)) {
        return result(
          label,
          'skipped',
          `IRCTC does not offer a "${desired}" option; the field was left unchanged.`
        );
      }
      return result(label, 'unsupported', `${label}: ${err.message || String(err)}`);
    }
  }

  async function fillPassengerDialog(passenger, options) {
    const results = [];
    const dialog = visibleDialog();
    if (!dialog) {
      results.push(result('Passenger', 'failed', 'The passenger dialog is not open.'));
      return results;
    }

    const nameInput = dialog.querySelector('#bdo-passengerName');
    if (!nameInput) {
      results.push(result('Passenger name', 'failed', 'Passenger name field was not found.'));
      return results;
    }

    const existingName = dom.normalizeText(nameInput.value);
    if (existingName && !(options && options.overwrite)) {
      results.push(
        result('Passenger name', 'skipped', `The dialog already contains "${existingName}".`, {
          value: existingName
        })
      );
    } else {
      try {
        await dom.typeInto(nameInput, passenger.name, { delayMs: 200 });
        // Blur by focusing the age field instead of pressing Escape: Escape
        // also closes the surrounding PrimeNG dialog.
        const ageForBlur = dialog.querySelector('#bdo-passengerAge');
        if (ageForBlur) {
          try {
            ageForBlur.focus();
          } catch (_err) {
            /* ignore */
          }
        }
        await dom.sleep(150);
        if (dom.lower(nameInput.value) !== dom.lower(passenger.name)) {
          results.push(
            result(
              'Passenger name',
              'failed',
              `Name did not stick (field shows "${nameInput.value}").`
            )
          );
        } else {
          dom.highlight(nameInput, { color: '#1a7f37' });
          results.push(result('Passenger name', 'filled', `Name set to ${passenger.name}.`));
        }
      } catch (err) {
        results.push(result('Passenger name', 'failed', err.message || String(err)));
      }
    }

    const ageInput = dialog.querySelector('#bdo-passengerAge');
    if (!ageInput) {
      results.push(result('Passenger age', 'failed', 'Passenger age field was not found.'));
    } else if (dom.normalizeText(ageInput.value) && !(options && options.overwrite)) {
      results.push(
        result('Passenger age', 'skipped', `Age already set to ${ageInput.value}.`)
      );
    } else {
      try {
        await dom.typeInto(ageInput, String(passenger.age), { delayMs: 120, blur: true });
        await dom.sleep(120);
        if (String(ageInput.value).trim() !== String(passenger.age)) {
          results.push(
            result(
              'Passenger age',
              'failed',
              `Age did not update (field shows "${ageInput.value}").`
            )
          );
        } else {
          dom.highlight(ageInput, { color: '#1a7f37' });
          results.push(result('Passenger age', 'filled', `Age set to ${passenger.age}.`));
        }
      } catch (err) {
        results.push(result('Passenger age', 'failed', err.message || String(err)));
      }
    }

    results.push(
      await fillDropdown('passengerGender', passenger.gender, 'Gender', options)
    );

    if (passenger.nationality && passenger.nationality !== 'India') {
      results.push(
        await fillDropdown(
          'passengerNationality',
          passenger.nationality,
          'Nationality',
          options
        )
      );
    } else {
      results.push(
        result('Nationality', 'skipped', 'Indian nationality is the IRCTC default.')
      );
    }

    results.push(
      await fillDropdown(
        'passengerBerthChoice',
        passenger.berth,
        'Berth preference',
        options
      )
    );

    if (passenger.food && passenger.food !== 'No Preference') {
      results.push(
        await fillDropdown('passengerFoodChoice', passenger.food, 'Food preference', options)
      );
    } else {
      results.push(
        result('Food preference', 'skipped', 'No food preference was configured.')
      );
    }

    if (passenger.child && passenger.childBerth) {
      results.push(
        await fillDropdown('childBerthFlag', 'Yes', 'Child berth', options)
      );
    }

    if (passenger.seniorCitizen) {
      const seniorHost = dom.findPrimeDropdown('passengerSrCtznConcession');
      if (seniorHost) {
        results.push(
          await fillDropdown(
            'passengerSrCtznConcession',
            'Yes',
            'Senior citizen concession',
            options
          )
        );
      } else {
        results.push(
          result(
            'Senior citizen',
            'unsupported',
            'IRCTC does not show a senior-citizen control for this passenger.'
          )
        );
      }
    }

    return results;
  }

  async function addDialogPassenger(passenger, options) {
    const dialog = visibleDialog();
    if (!dialog) return result('Passenger', 'failed', 'Passenger dialog disappeared.');

    const addButton =
      dialog.querySelector('.ap-add-btn') ||
      dom.findClickableByText(dialog, 'Add', 'button, [role="button"]');
    if (!addButton) {
      return result('Passenger', 'failed', 'The dialog Add button was not found.');
    }

    const beforeCount = dom.$$('.passenger-card').length;
    dom.clickElement(addButton);

    try {
      await dom.waitFor(
        () => {
          const stillOpen = visibleDialog();
          if (!stillOpen) return true;
          return !document.querySelector('#bdo-passengerName') ||
            !dom.isVisible(document.querySelector('#bdo-passengerName'));
        },
        { timeout: 9000, interval: 150, message: 'The passenger was not added.' }
      );
    } catch (_err) {
      const errors = readDialogErrors(visibleDialog() || dialog);
      const close = (visibleDialog() || dialog).querySelector('.ap-close-btn, .pnr-modal-close');
      if (close) dom.clickElement(close);
      return result(
        'Passenger',
        'failed',
        errors
          ? `IRCTC rejected the passenger: ${errors}`
          : 'The passenger dialog stayed open. Check the IRCTC validation messages.'
      );
    }

    try {
      await dom.waitFor(
        () => {
          const cards = dom.$$('.passenger-card');
          if (cards.length > beforeCount) return true;
          return cards.some((card) =>
            dom.lower(card.innerText).includes(dom.lower(passenger.name))
          );
        },
        { timeout: 10000, interval: 150, message: 'Passenger card not found' }
      );
    } catch (_err) {
      return result(
        'Passenger',
        'failed',
        `IRCTC did not show a passenger card for ${passenger.name}.`
      );
    }

    return result(
      'Passenger',
      'filled',
      `${passenger.name} (${passenger.age}, ${passenger.gender}) added.`
    );
  }

  function existingPassengerNames() {
    return dom
      .$$('.passenger-card .passenger-name, .passenger-card .ep-passenger-name')
      .map((node) => dom.normalizeText(node.innerText))
      .filter(Boolean);
  }

  async function fillBeta(payload) {
    const passengers = payload.passengers || [];
    const options = {
      overwrite: !!(payload.settings && payload.settings.overwriteExisting)
    };
    const journey = payload.journey;
    const limit = maxPassengers(journey);
    const results = [];

    if (!passengers.length) {
      return [result('Passengers', 'skipped', 'No passengers are selected in the extension.')];
    }

    if (passengers.length > limit) {
      results.push(
        result(
          'Passengers',
          'failed',
          `This booking allows at most ${limit} passengers, but ${passengers.length} are selected.`
        )
      );
    }

    const selected = passengers.slice(0, limit);
    const existing = existingPassengerNames().map((name) => dom.lower(name));

    for (let index = 0; index < selected.length; index += 1) {
      const passenger = selected[index];
      const label = `Passenger ${index + 1}`;
      const alreadyPresent = existing.some(
        (name) =>
          name === dom.lower(passenger.name) ||
          name.includes(dom.lower(passenger.name)) ||
          dom.lower(passenger.name).includes(name)
      );

      if (alreadyPresent) {
        results.push(
          result(
            label,
            'skipped',
            `${passenger.name} is already on the IRCTC passenger list. Edit it on IRCTC if the details changed.`
          )
        );
        continue;
      }

      const currentCount = dom.$$('.passenger-card').length;
      if (currentCount >= limit) {
        results.push(
          result(
            label,
            'failed',
            `Passenger limit reached (${limit}). Remove a passenger on IRCTC before adding ${passenger.name}.`
          )
        );
        continue;
      }

      try {
        await openPassengerDialog();
        const fieldResults = await fillPassengerDialog(passenger, options);
        const addResult = await addDialogPassenger(passenger, options);
        results.push(...fieldResults, addResult);
        if (addResult.status !== 'filled') {
          // Do not keep trying to add more passengers if IRCTC rejected one.
          break;
        }
      } catch (err) {
        const openDialog = visibleDialog();
        if (openDialog) {
          const close = openDialog.querySelector('.ap-close-btn, .pnr-modal-close');
          if (close) dom.clickElement(close);
        }
        results.push(result(label, 'failed', err.message || String(err)));
        break;
      }
    }

    return results;
  }

  function findLegacyRows() {
    return dom.visibleElements(dom.$$('.psgn-details, .passenger-details, app-passenger .psgn-details'));
  }

  async function fillLegacy(payload) {
    const passengers = payload.passengers || [];
    const options = {
      overwrite: !!(payload.settings && payload.settings.overwriteExisting)
    };
    const results = [];
    if (!passengers.length) {
      return [result('Passengers', 'skipped', 'No passengers are selected.')];
    }

    const addButton =
      document.querySelector('#addPassenger, .add-passenger, a[ng-click*="addPassenger" i]') ||
      dom.findClickableByText(document, 'Add Passenger', 'a, button, [role="button"]');

    for (let index = 0; index < passengers.length; index += 1) {
      const passenger = passengers[index];
      let rows = findLegacyRows();
      if (rows.length <= index) {
        if (!addButton) {
          results.push(
            result(
              `Passenger ${index + 1}`,
              'failed',
              'Could not find the legacy "Add Passenger" control.'
            )
          );
          break;
        }
        dom.clickElement(addButton);
        try {
          await dom.waitFor(() => findLegacyRows().length > rows.length, {
            timeout: 4000,
            message: 'A new passenger row did not appear.'
          });
        } catch (err) {
          results.push(result(`Passenger ${index + 1}`, 'failed', err.message));
          break;
        }
        rows = findLegacyRows();
      }

      const row = rows[index];
      if (!row) {
        results.push(result(`Passenger ${index + 1}`, 'failed', 'Passenger row not found.'));
        continue;
      }

      const nameInput =
        row.querySelector('#psgn-name, input[formcontrolname="passengerName"], input[name*="name" i]') ||
        dom.findByLabel(row, ['name', 'passenger name'], 'input');
      const ageInput =
        row.querySelector('#psgn-age, input[formcontrolname="passengerAge"], input[name*="age" i]') ||
        dom.findByLabel(row, ['age'], 'input');
      const genderSelect =
        row.querySelector('#psgn-gender, select[formcontrolname="passengerGender"], select[name*="gender" i]') ||
        dom.findByLabel(row, ['gender'], 'select');

      if (nameInput && (!nameInput.value || options.overwrite)) {
        dom.setInputValue(nameInput, passenger.name, { blur: true });
        results.push(
          result(
            `Passenger ${index + 1} name`,
            nameInput.value ? 'filled' : 'failed',
            nameInput.value
              ? `Name set to ${passenger.name}.`
              : 'Name field did not accept the value.'
          )
        );
      } else {
        results.push(
          result(`Passenger ${index + 1} name`, 'skipped', 'Name already filled.')
        );
      }

      if (ageInput && (!ageInput.value || options.overwrite)) {
        dom.setInputValue(ageInput, String(passenger.age), { blur: true });
        results.push(
          result(
            `Passenger ${index + 1} age`,
            ageInput.value ? 'filled' : 'failed',
            ageInput.value ? `Age set to ${passenger.age}.` : 'Age field did not accept the value.'
          )
        );
      }

      if (genderSelect) {
        const ok = dom.selectNativeOption(genderSelect, passenger.gender);
        results.push(
          result(
            `Passenger ${index + 1} gender`,
            ok ? 'filled' : 'failed',
            ok ? `Gender set to ${passenger.gender}.` : 'Gender option was not offered.'
          )
        );
      }

      const berthSelect =
        row.querySelector('#psgn-berth-choice, select[formcontrolname="passengerBerthChoice"]') ||
        dom.findByLabel(row, ['berth'], 'select');
      if (berthSelect) {
        const berth = passenger.berth === 'No Preference' ? 'No Preference' : passenger.berth;
        const ok = dom.selectNativeOption(berthSelect, berth);
        results.push(
          result(
            `Passenger ${index + 1} berth`,
            ok ? 'filled' : 'unsupported',
            ok ? `Berth preference set to ${berth}.` : `Berth preference "${berth}" was not offered.`
          )
        );
      }

      const nationalitySelect =
        row.querySelector('#psgn-nationality, select[formcontrolname="passengerNationality"]') ||
        dom.findByLabel(row, ['nationality'], 'select');
      if (nationalitySelect && passenger.nationality && passenger.nationality !== 'India') {
        const ok = dom.selectNativeOption(nationalitySelect, passenger.nationality);
        results.push(
          result(
            `Passenger ${index + 1} nationality`,
            ok ? 'filled' : 'unsupported',
            ok ? `Nationality set to ${passenger.nationality}.` : 'Nationality option was not offered.'
          )
        );
      }
    }

    return results;
  }

  async function fill(payload) {
    const page = detection.detect();
    const results =
      page.platform === 'beta' ? await fillBeta(payload) : await fillLegacy(payload);
    log('Passenger autofill finished', results);
    return { ok: results.some((item) => item.status === 'filled'), page, results };
  }

  IRCTC.passengersAutofill = {
    fill,
    openPassengerDialog,
    existingPassengerNames
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
