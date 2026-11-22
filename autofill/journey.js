/*
 * IRCTC Autofill - journey search fields.
 *
 * Beta site: custom div-based station picker, PrimeNG calendar and custom
 * quota/concession dropdowns.
 * Legacy site: PrimeNG autocomplete, text date input and p-dropdown widgets.
 */
(function (global) {
  'use strict';

  const IRCTC = (global.IRCTC = global.IRCTC || {});
  const dom = IRCTC.dom;
  const detection = IRCTC.detection;
  if (!dom || !detection) {
    throw new Error('IRCTC.dom and IRCTC.detection must load before autofill/journey.js');
  }

  function makeResult(field, status, message, extra) {
    return Object.assign({ field, status, message }, extra || {});
  }

  function log() {
    if (IRCTC.log) IRCTC.log.apply(null, arguments);
  }

  function journeyLabel(journey) {
    return journey && journey.label ? journey.label : 'journey';
  }

  function stationDisplay(station) {
    if (!station) return '';
    if (station.code && station.name) return `${station.name} - ${station.code}`;
    return station.code || station.name || '';
  }

  function stationMatches(station, value) {
    const text = dom.lower(value);
    if (!text) return false;
    const code = dom.lower(station && station.code);
    const name = dom.lower(station && station.name);
    if (code && text.includes(code)) return true;
    if (name && text.includes(name)) return true;
    return false;
  }

  function optionMatches(option, station) {
    const code = dom.normalizeText(
      option.querySelector('.option-code') ? option.querySelector('.option-code').innerText : ''
    ).toUpperCase();
    const name = dom.lower(
      option.querySelector('.option-name') ? option.querySelector('.option-name').innerText : option.innerText
    );
    const wantedCode = String((station && station.code) || '').toUpperCase();
    const wantedName = dom.lower(station && station.name);
    if (wantedCode && code === wantedCode) return 100;
    if (wantedName && name === wantedName) return 90;
    if (wantedName && name.includes(wantedName)) return 70;
    if (wantedCode && code.startsWith(wantedCode)) return 50;
    return 0;
  }

  async function closeOpenPickers() {
    dom.pressKey(document.body, 'Escape');
    await dom.sleep(120);
    const openFields = dom.visibleElements(
      dom.$$('[aria-expanded="true"][role="combobox"], [aria-expanded="true"][aria-haspopup="listbox"]')
    );
    openFields.forEach((field) => {
      try {
        field.click();
      } catch (_err) {
        /* ignore */
      }
    });
    await dom.sleep(120);
  }

  function findBetaStationField(kind) {
    if (kind === 'from') {
      return (
        document.querySelector('#home-from-station') ||
        document.querySelector('[aria-label="From station"]') ||
        null
      );
    }
    return (
      document.querySelector('#home-to-station') ||
      document.querySelector('[aria-label="To station"]') ||
      null
    );
  }

  async function waitForBetaStationOption(field, station, timeout) {
    return dom.waitFor(
      () => {
        const options = dom.visibleElements(
          dom.$$('.custom-option', field)
        );
        if (!options.length) return null;
        let best = null;
        let bestScore = 0;
        options.forEach((option) => {
          const score = optionMatches(option, station);
          if (score > bestScore) {
            best = option;
            bestScore = score;
          }
        });
        return best;
      },
      { timeout: timeout || 4000, interval: 120, message: 'Station not found' }
    );
  }

  async function fillBetaStation(kind, station, options) {
    const label = kind === 'from' ? 'Source station' : 'Destination station';
    const field = findBetaStationField(kind);
    if (!field) {
      return makeResult(label, 'failed', `${label} field was not found on this page.`);
    }

    const current = dom.safeText(field.querySelector('.select-placeholder'));
    if (stationMatches(station, current) && !(options && options.overwrite)) {
      return makeResult(label, 'skipped', `${label} already shows ${current}.`, {
        value: current
      });
    }

    if (!station || (!station.code && !station.name)) {
      return makeResult(label, 'failed', `${label} is not configured in this profile.`);
    }

    try {
      await closeOpenPickers();
      dom.clickElement(field);

      const input = await dom.waitFor(
        () => field.querySelector('input.station-search-input, input[type="text"]'),
        { timeout: 3000, message: `${label} search box did not open` }
      );

      const primary = station.code || station.name;
      await dom.typeInto(input, primary, { delayMs: 250 });

      let option = null;
      try {
        option = await waitForBetaStationOption(field, station, 3500);
      } catch (_err) {
        option = null;
      }

      if (!option && station.name && station.name !== primary) {
        await dom.typeInto(input, station.name, { delayMs: 250 });
        try {
          option = await waitForBetaStationOption(field, station, 3500);
        } catch (_err) {
          option = null;
        }
      }

      if (!option) {
        const sample = dom
          .visibleElements(dom.$$('.custom-option', field))
          .slice(0, 5)
          .map((item) => dom.normalizeText(item.innerText))
          .join(' | ');
        return makeResult(
          label,
          'failed',
          `Station "${stationDisplay(station)}" was not found in the IRCTC suggestions.${
            sample ? ` Suggestions shown: ${sample}` : ''
          }`
        );
      }

      const chosenText = dom.normalizeText(option.innerText);
      dom.clickElement(option);
      await dom.sleep(350);

      const updated = dom.safeText(field.querySelector('.select-placeholder'));
      if (!stationMatches(station, updated)) {
        return makeResult(
          label,
          'failed',
          `Clicked "${chosenText}" but ${label.toLowerCase()} did not update.`,
          { value: updated }
        );
      }

      dom.highlight(field, { color: '#1a7f37' });
      return makeResult(label, 'filled', `${label} set to ${updated}.`, {
        value: updated
      });
    } catch (err) {
      return makeResult(label, 'failed', err.message || String(err));
    }
  }

  function findVisibleDatepicker() {
    const candidates = dom
      .visibleElements(dom.$$('.ui-datepicker, p-datepicker .ui-datepicker'))
      .filter((picker) => picker.querySelector('.ui-datepicker-calendar'));
    return candidates[candidates.length - 1] || null;
  }

  async function navigateBetaCalendar(date) {
    let picker = findVisibleDatepicker();
    if (!picker) throw new Error('Date picker did not open.');

    for (let attempt = 0; attempt < 36; attempt += 1) {
      const monthNode = picker.querySelector('.ui-datepicker-month');
      const yearNode = picker.querySelector('.ui-datepicker-year');
      const monthName = dom.normalizeText(monthNode ? monthNode.innerText : '');
      const year = Number(dom.normalizeText(yearNode ? yearNode.innerText : ''));
      const monthIndex = dom.MONTHS_LONG.findIndex(
        (name) => name.toLowerCase() === monthName.toLowerCase()
      );

      if (monthIndex === date.getMonth() && year === date.getFullYear()) {
        const cells = dom.$$(
          'td:not(.ui-datepicker-other-month) a.ui-state-default',
          picker
        );
        const dayCell = cells.find(
          (cell) => Number(dom.normalizeText(cell.innerText)) === date.getDate()
        );
        if (!dayCell) {
          throw new Error(
            `Day ${date.getDate()} is not selectable in the IRCTC calendar.`
          );
        }
        dom.clickElement(dayCell);
        await dom.sleep(300);
        return;
      }

      const targetIndex = date.getFullYear() * 12 + date.getMonth();
      const currentIndex =
        (Number.isFinite(year) ? year : date.getFullYear()) * 12 + Math.max(monthIndex, 0);
      const direction = targetIndex > currentIndex ? 'next' : 'prev';
      const control = picker.querySelector(
        direction === 'next' ? '.ui-datepicker-next' : '.ui-datepicker-prev'
      );
      if (!control || dom.isDisabled(control)) {
        throw new Error('Cannot navigate to the requested month in the IRCTC calendar.');
      }
      dom.clickElement(control);
      await dom.sleep(220);
      picker = findVisibleDatepicker();
      if (!picker) throw new Error('Date picker closed while navigating months.');
    }

    throw new Error('Could not reach the requested month in the IRCTC calendar.');
  }

  async function fillBetaDate(dateString, options) {
    const label = 'Journey date';
    const field =
      document.querySelector('#home-travel-date') ||
      document.querySelector('[aria-label="Select travel date"]');
    if (!field) return makeResult(label, 'failed', 'Travel date field was not found.');

    const date = dom.parseISODate(dateString);
    if (!date) return makeResult(label, 'failed', 'Journey date is not configured correctly.');

    const current = dom.safeText(field.querySelector('.select-placeholder'));
    if (dom.dateMatchesText(date, current) && !(options && options.overwrite)) {
      return makeResult(label, 'skipped', `Journey date already shows ${current}.`, {
        value: current
      });
    }

    try {
      await closeOpenPickers();
      dom.clickElement(field);
      await dom.waitFor(() => findVisibleDatepicker(), {
        timeout: 4000,
        message: 'IRCTC date picker did not open'
      });
      await navigateBetaCalendar(date);

      const updated = dom.safeText(field.querySelector('.select-placeholder'));
      if (!dom.dateMatchesText(date, updated)) {
        return makeResult(
          label,
          'failed',
          `Selected ${dom.formatDisplayDate(date)} but the field shows "${updated}".`
        );
      }

      dom.highlight(field, { color: '#1a7f37' });
      return makeResult(label, 'filled', `Journey date set to ${updated}.`, {
        value: updated
      });
    } catch (err) {
      return makeResult(label, 'failed', err.message || String(err));
    }
  }

  function findBetaDropdown(label) {
    return (
      document.querySelector(`[aria-label="${label}"]`) ||
      document.querySelector(`[aria-label="${label.toLowerCase()}"]`) ||
      null
    );
  }

  async function fillBetaDropdown(label, desired, options) {
    const field = findBetaDropdown(label);
    if (!field) return makeResult(label, 'failed', `${label} field was not found.`);
    const wanted = dom.normalizeText(desired);
    if (!wanted) return makeResult(label, 'skipped', `${label} is not configured.`);

    const current = dom.normalizeText(
      dom.safeText(field.querySelector('.select-placeholder'))
    );
    if (dom.lower(current).includes(dom.lower(wanted)) && !(options && options.overwrite)) {
      return makeResult(label, 'skipped', `${label} already set to ${current}.`, {
        value: current
      });
    }

    try {
      await closeOpenPickers();
      dom.clickElement(field);

      const panel = await dom.waitFor(
        () =>
          field.querySelector('.custom-dropdown-panel, .custom-dropdown-panel-quota') ||
          dom.$$('.custom-dropdown-panel, .custom-dropdown-panel-quota').find(
            (item) => dom.isVisible(item) && dom.$$('.custom-option', item).length > 0
          ),
        { timeout: 3000, message: `${label} options did not open` }
      );

      const optionsList = dom.visibleElements(dom.$$('.custom-option', panel));
      const normalizedWanted = dom.lower(wanted);
      const optionText = (item) => dom.lower(dom.normalizeText(dom.safeText(item)));
      const option =
        optionsList.find((item) => optionText(item) === normalizedWanted) ||
        optionsList.find((item) => optionText(item).includes(normalizedWanted)) ||
        optionsList.find((item) => normalizedWanted.includes(optionText(item)));

      if (!option) {
        const available = optionsList
          .map((item) => dom.normalizeText(dom.safeText(item)))
          .join(' | ');
        return makeResult(
          label,
          'unsupported',
          `IRCTC does not offer "${desired}" for ${label}. Available: ${available || 'none'}.`
        );
      }

      dom.clickElement(option);
      await dom.sleep(250);
      const updated = dom.normalizeText(
        dom.safeText(field.querySelector('.select-placeholder'))
      );
      if (!dom.lower(updated).includes(dom.lower(wanted))) {
        return makeResult(
          label,
          'failed',
          `${label} did not update to ${desired} (shows "${updated}").`
        );
      }

      dom.highlight(field, { color: '#1a7f37' });
      return makeResult(label, 'filled', `${label} set to ${updated}.`, { value: updated });
    } catch (err) {
      return makeResult(label, 'failed', err.message || String(err));
    }
  }

  async function fillBeta(journey, options) {
    const results = [];
    results.push(await fillBetaStation('from', journey.from, options));
    results.push(await fillBetaStation('to', journey.to, options));
    results.push(await fillBetaDate(journey.date, options));

    const quotaResult = await fillBetaDropdown('Quota', journey.quota, options);
    results.push(quotaResult);

    const concession = journey.concession || 'None';
    results.push(await fillBetaDropdown('Concession', concession, options));

    results.push(
      makeResult(
        'Travel class',
        'skipped',
        `The beta search page has no class field. ${journey.travelClass} will be highlighted on the train list.`
      )
    );

    return results;
  }

  function findLegacyAutocompleteItem(code, name) {
    const panels = dom.visibleElements(
      dom.$$('.ui-autocomplete-panel, .ui-autocomplete-items, .ui-autocomplete-list')
    );
    const items = panels.reduce(
      (list, panel) => list.concat(dom.visibleElements(dom.$$('li', panel))),
      []
    );
    const wantedCode = String(code || '').toUpperCase();
    const wantedName = dom.lower(name);
    return (
      items.find((item) => {
        const text = dom.normalizeText(item.innerText).toUpperCase();
        return wantedCode && (text.startsWith(wantedCode) || text.includes(wantedCode));
      }) ||
      items.find((item) => wantedName && dom.lower(item.innerText).includes(wantedName)) ||
      null
    );
  }

  async function fillLegacyStation(kind, station, options) {
    const label = kind === 'from' ? 'Source station' : 'Destination station';
    const selector = kind === 'from' ? '#origin' : '#destination';
    const input = document.querySelector(selector);
    if (!input) return makeResult(label, 'failed', `${label} field was not found.`);
    if (!station || (!station.code && !station.name)) {
      return makeResult(label, 'failed', `${label} is not configured.`);
    }

    const current = dom.normalizeText(input.value);
    if (stationMatches(station, current) && !(options && options.overwrite)) {
      return makeResult(label, 'skipped', `${label} already shows ${current}.`);
    }

    try {
      await dom.typeInto(input, station.code || station.name, { delayMs: 300 });
      let item = null;
      try {
        item = await dom.waitFor(
          () => findLegacyAutocompleteItem(station.code, station.name),
          { timeout: 3500, interval: 120, message: 'Station not found' }
        );
      } catch (_err) {
        item = null;
      }

      if (!item && station.name && station.name !== station.code) {
        await dom.typeInto(input, station.name, { delayMs: 300 });
        try {
          item = await dom.waitFor(
            () => findLegacyAutocompleteItem(station.code, station.name),
            { timeout: 3500, interval: 120, message: 'Station not found' }
          );
        } catch (_err) {
          item = null;
        }
      }

      if (!item) {
        return makeResult(
          label,
          'failed',
          `Station "${stationDisplay(station)}" was not found in the IRCTC suggestions.`
        );
      }

      dom.clickElement(item);
      await dom.sleep(250);
      const updated = dom.normalizeText(input.value);
      if (!stationMatches(station, updated)) {
        return makeResult(
          label,
          'failed',
          `${label} did not update after selecting a suggestion (shows "${updated}").`
        );
      }
      dom.highlight(input.closest('.ui-autocomplete, .form-group') || input);
      return makeResult(label, 'filled', `${label} set to ${updated}.`, { value: updated });
    } catch (err) {
      return makeResult(label, 'failed', err.message || String(err));
    }
  }

  async function fillLegacyDate(dateString, options) {
    const label = 'Journey date';
    const input = document.querySelector('#jDate');
    if (!input) return makeResult(label, 'failed', 'Journey date field was not found.');
    const date = dom.parseISODate(dateString);
    if (!date) return makeResult(label, 'failed', 'Journey date is not configured correctly.');

    const current = dom.normalizeText(input.value);
    if (dom.dateMatchesText(date, current) && !(options && options.overwrite)) {
      return makeResult(label, 'skipped', `Journey date already shows ${current}.`);
    }

    try {
      dom.clickElement(input);
      await dom.sleep(150);
      await dom.typeInto(input, dom.formatDMY(date), { delayMs: 200, blur: true });
      await dom.sleep(300);
      if (!dom.dateMatchesText(date, input.value)) {
        const picker = findVisibleDatepicker();
        if (picker) {
          await navigateBetaCalendar(date);
        }
      }
      if (!dom.dateMatchesText(date, input.value)) {
        return makeResult(
          label,
          'failed',
          `Journey date did not update (field shows "${input.value}").`
        );
      }
      dom.highlight(input);
      return makeResult(label, 'filled', `Journey date set to ${dom.formatDMY(date)}.`);
    } catch (err) {
      return makeResult(label, 'failed', err.message || String(err));
    }
  }

  async function fillPrimeDropdown(host, desired, label, options) {
    if (!host) return makeResult(label, 'failed', `${label} field was not found.`);
    const display = host.querySelector('.ui-dropdown-label');
    const current = dom.normalizeText(display ? display.innerText : host.innerText);
    const wanted = dom.lower(desired);

    if (wanted && dom.lower(current).includes(wanted) && !(options && options.overwrite)) {
      return makeResult(label, 'skipped', `${label} already set to ${current}.`);
    }

    try {
      const trigger = host.querySelector('.ui-dropdown-trigger') || host;
      dom.clickElement(trigger);
      const item = await dom.waitFor(
        () => {
          const panels = dom.visibleElements(
            dom.$$('.ui-dropdown-panel, .ui-dropdown-items-wrapper')
          );
          for (const panel of panels) {
            const items = dom.visibleElements(dom.$$('li.ui-dropdown-item', panel));
            const match =
              items.find((entry) => dom.lower(dom.normalizeText(entry.innerText)) === wanted) ||
              items.find((entry) => dom.lower(dom.normalizeText(entry.innerText)).includes(wanted)) ||
              items.find((entry) =>
                wanted.includes(`(${dom.lower(dom.normalizeText(entry.innerText))})`)
              );
            if (match) return match;
          }
          return null;
        },
        { timeout: 3000, interval: 120, message: `${label} options not found` }
      );
      dom.clickElement(item);
      await dom.sleep(250);
      const updated = dom.normalizeText(
        host.querySelector('.ui-dropdown-label')
          ? host.querySelector('.ui-dropdown-label').innerText
          : host.innerText
      );
      dom.highlight(host);
      return makeResult(label, 'filled', `${label} set to ${updated}.`);
    } catch (err) {
      return makeResult(label, 'failed', err.message || String(err));
    }
  }

  async function fillLegacy(journey, options) {
    const results = [];
    results.push(await fillLegacyStation('from', journey.from, options));
    results.push(await fillLegacyStation('to', journey.to, options));
    results.push(await fillLegacyDate(journey.date, options));

    const classHost =
      document.querySelector('p-dropdown#journeyClass') ||
      document.querySelector('[formcontrolname="journeyClass"]');
    const classLabel =
      (IRCTC.constants &&
        IRCTC.constants.TRAVEL_CLASSES.find(
          (item) => item.code === String(journey.travelClass).toUpperCase()
        ) &&
        IRCTC.constants.TRAVEL_CLASSES.find(
          (item) => item.code === String(journey.travelClass).toUpperCase()
        ).label) ||
      journey.travelClass;
    results.push(await fillPrimeDropdown(classHost, classLabel, 'Travel class', options));

    const quotaHost =
      document.querySelector('p-dropdown#journeyQuota') ||
      document.querySelector('[formcontrolname="journeyQuota"]');
    results.push(await fillPrimeDropdown(quotaHost, journey.quota, 'Quota', options));

    if (journey.concession && journey.concession !== 'None') {
      const concessionHost =
        document.querySelector('p-dropdown#journeyConcession') ||
        document.querySelector('[formcontrolname="journeyConcession"]');
      if (concessionHost) {
        results.push(
          await fillPrimeDropdown(concessionHost, journey.concession, 'Concession', options)
        );
      }
    }

    return results;
  }

  /**
   * Boarding station is only available after a train/class is chosen.
   * The beta passenger page renders a custom dropdown whose entries show the
   * station name (not the numeric code), so the name is matched loosely.
   */
  function boardingName(text) {
    return dom.normalizeText(String(text || '').split('|')[0]);
  }

  function boardingMatches(text, station) {
    const name = boardingName(text).toLowerCase();
    if (!name) return false;
    const wanted = dom.lower(station && station.name);
    const code = dom.lower(station && station.code);
    if (wanted && name === wanted) return true;
    if (wanted && name.indexOf(wanted) === 0) return true;
    if (wanted && name.includes(wanted)) return true;
    if (wanted && wanted.includes(name) && name.length >= 4) return true;
    if (code && name.includes(code)) return true;
    return false;
  }

  async function fillBoarding(journey, options) {
    const label = 'Boarding station';
    const station = journey && journey.boarding;
    if (!station || (!station.code && !station.name)) {
      return makeResult(label, 'skipped', 'No boarding station is configured.');
    }

    const betaTrigger =
      document.querySelector('app-boarding-station button.dropdown-trigger') ||
      document.querySelector('.custom-dropdown button.dropdown-trigger');
    if (betaTrigger) {
      const current = dom.normalizeText(betaTrigger.innerText);
      if (boardingMatches(current, station) && !(options && options.overwrite)) {
        return makeResult(label, 'skipped', `${label} already shows ${boardingName(current) || current}.`);
      }
      try {
        await closeOpenPickers();
        dom.clickElement(betaTrigger);

        const option = await dom.waitFor(
          () => {
            const panels = dom.visibleElements(dom.$$('.dropdown-panel'));
            const buttons = panels.reduce(
              (list, panel) =>
                list.concat(
                  dom.visibleElements(dom.$$('button.dropdown-item-row', panel))
                ),
              []
            );
            return buttons.find((entry) => boardingMatches(entry.innerText, station)) || null;
          },
          { timeout: 4000, interval: 120, message: 'Boarding station not found' }
        );

        dom.clickElement(option);
        await dom.sleep(400);
        const updated = dom.normalizeText(betaTrigger.innerText);
        if (!boardingMatches(updated, station)) {
          return makeResult(
            label,
            'failed',
            `Boarding station did not update (shows "${updated}").`
          );
        }
        dom.highlight(betaTrigger);
        return makeResult(label, 'filled', `${label} set to ${boardingName(updated)}.`);
      } catch (err) {
        return makeResult(label, 'failed', err.message || String(err));
      }
    }

    const legacySelect =
      document.querySelector('select#boardingStation') ||
      document.querySelector('select[formcontrolname="boardingStation"]');
    if (legacySelect) {
      const wanted = station.code || station.name;
      if (dom.selectNativeOption(legacySelect, wanted)) {
        return makeResult(label, 'filled', `${label} set to ${wanted}.`);
      }
      return makeResult(label, 'failed', `Boarding station "${wanted}" is not offered.`);
    }

    return makeResult(label, 'unsupported', 'Boarding station is not editable on this page.');
  }

  async function fill(payload, options) {
    const journey = payload && payload.journey;
    if (!journey) {
      return {
        ok: false,
        page: detection.detect(),
        results: [makeResult('Journey profile', 'failed', 'No journey profile is selected.')]
      };
    }

    const page = detection.detect();
    const opts = Object.assign(
      {
        overwrite: !!(payload.settings && payload.settings.overwriteExisting),
        autoSearchAfterJourneyFill: !!(
          payload.settings && payload.settings.autoSearchAfterJourneyFill
        )
      },
      options || {}
    );
    let results;

    if (page.platform === 'beta' && page.kind === detection.PAGES.HOME) {
      results = await fillBeta(journey, opts);
    } else if (page.platform === 'legacy' && page.kind === detection.PAGES.HOME) {
      results = await fillLegacy(journey, opts);
    } else {
      results = [
        makeResult(
          'Journey search',
          'unsupported',
          `Journey fields are not available on the current page (${page.label}). Open the IRCTC train search page.`
        )
      ];
    }

    const requiredLabels = ['Source station', 'Destination station', 'Journey date', 'Quota'];
    const requiredResults = results.filter((item) => requiredLabels.includes(item.field));
    const successfulRequired =
      requiredResults.length === requiredLabels.length &&
      requiredResults.every((item) => item.status === 'filled' || item.status === 'skipped');

    if (opts.autoSearchAfterJourneyFill && successfulRequired) {
      const searchButton =
        document.querySelector('button.search-btn') ||
        dom.findClickableByText(document, 'Search Trains', 'button, [role="button"]');

      if (!searchButton) {
        results.push(makeResult('Search trains', 'failed', 'The IRCTC Search Trains button was not found.'));
      } else if (dom.isDisabled(searchButton)) {
        results.push(makeResult('Search trains', 'unsupported', 'The IRCTC Search Trains button is disabled.'));
      } else {
        await dom.sleep(350);
        if (dom.isDisabled(searchButton)) {
          results.push(makeResult('Search trains', 'unsupported', 'The IRCTC Search Trains button is still disabled after the fields filled.'));
        } else {
          dom.clickElement(searchButton);
          results.push(makeResult('Search trains', 'filled', 'Search Trains clicked after the journey fields filled successfully.'));
        }
      }
    }

    log('Journey autofill finished', results);
    return {
      ok:
        requiredResults.length === requiredLabels.length &&
        requiredResults.every((item) => item.status === 'filled' || item.status === 'skipped'),
      page,
      results
    };
  }

  IRCTC.journeyAutofill = {
    fill,
    fillBoarding,
    fillBetaStation,
    fillBetaDate,
    fillBetaDropdown
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
