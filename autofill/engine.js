/*
 * IRCTC Autofill - orchestration engine.
 *
 * The engine decides which modules may run on the detected page, validates
 * the selected profile first, then merges every module result into one
 * report. It never clicks BOOK, never submits the passenger form and never
 * touches CAPTCHA, OTP or payment.
 */
(function (global) {
  'use strict';

  const IRCTC = (global.IRCTC = global.IRCTC || {});
  const detection = IRCTC.detection;
  const storage = IRCTC.storage;
  if (!detection) {
    throw new Error('IRCTC.detection must load before autofill/engine.js');
  }

  const STATUS_WEIGHT = { failed: 4, unsupported: 3, filled: 2, skipped: 1 };

  function log() {
    if (IRCTC.log) IRCTC.log.apply(null, arguments);
  }

  function result(field, status, message) {
    return { field, status, message };
  }

  function summarize(results) {
    const summary = { filled: 0, skipped: 0, failed: 0, unsupported: 0, total: results.length };
    results.forEach((item) => {
      if (Object.prototype.hasOwnProperty.call(summary, item.status)) {
        summary[item.status] += 1;
      }
    });
    return summary;
  }

  function mergeStatus(current, next) {
    if (!current) return next;
    return STATUS_WEIGHT[next] > STATUS_WEIGHT[current] ? next : current;
  }

  function section(name, results) {
    const normalized = (results || []).map((item) =>
      Object.assign({ section: name }, item)
    );
    return {
      name,
      status: normalized.reduce((acc, item) => mergeStatus(acc, item.status), ''),
      results: normalized,
      summary: summarize(normalized)
    };
  }

  function assertPayload(payload) {
    if (!payload || typeof payload !== 'object') {
      throw new Error('No profile data was available. Save a journey and at least one passenger first.');
    }
    return payload;
  }

  async function loadPayload(payload) {
    if (payload && typeof payload === 'object' && payload.journey !== undefined) {
      return payload;
    }
    if (!storage || !storage.getFillPayload) {
      throw new Error('Profile storage is not available in this context.');
    }
    return storage.getFillPayload();
  }

  function validate(payload, needs) {
    const results = [];
    if (needs.journey) {
      const errors = storage
        ? storage.validateJourney(payload.journey)
        : payload.journey
          ? []
          : ['No journey profile is selected.'];
      errors.forEach((message) => results.push(result('Journey profile', 'failed', message)));
    }
    if (needs.passengers) {
      if (!payload.passengers || !payload.passengers.length) {
        results.push(
          result('Passengers', 'failed', 'No passengers are selected in the extension.')
        );
      } else {
        payload.passengers.forEach((passenger, index) => {
          const errors = storage
            ? storage.validatePassenger(passenger)
            : [];
          errors.forEach((message) =>
            results.push(
              result(`Passenger ${index + 1} (${passenger.name || 'unnamed'})`, 'failed', message)
            )
          );
        });
      }
    }
    if (needs.contact) {
      const errors = storage
        ? storage.validateContact(payload.contact)
        : payload.contact
          ? []
          : ['No contact profile is selected.'];
      errors.forEach((message) => results.push(result('Contact details', 'failed', message)));
    }
    return results;
  }

  async function runJourney(payload) {
    if (!IRCTC.journeyAutofill) {
      return [result('Journey search', 'failed', 'Journey module did not load.')];
    }
    const output = await IRCTC.journeyAutofill.fill(payload);
    return output.results;
  }

  async function runTrain(payload) {
    if (!IRCTC.trainAutofill) {
      return [result('Train selection', 'failed', 'Train module did not load.')];
    }
    const output = await IRCTC.trainAutofill.select(payload);
    return output.results;
  }

  async function runBoarding(payload) {
    if (!IRCTC.journeyAutofill || !IRCTC.journeyAutofill.fillBoarding) {
      return [result('Boarding station', 'unsupported', 'Boarding module did not load.')];
    }
    const options = {
      overwrite: !!(payload.settings && payload.settings.overwriteExisting)
    };
    return [await IRCTC.journeyAutofill.fillBoarding(payload.journey, options)];
  }

  async function runPassengers(payload) {
    if (!IRCTC.passengersAutofill) {
      return [result('Passengers', 'failed', 'Passenger module did not load.')];
    }
    const output = await IRCTC.passengersAutofill.fill(payload);
    return output.results;
  }

  async function runContact(payload) {
    if (!IRCTC.contactAutofill) {
      return [result('Contact details', 'failed', 'Contact module did not load.')];
    }
    const output = await IRCTC.contactAutofill.fill(payload);
    return output.results;
  }

  async function runPreferences(payload) {
    if (!IRCTC.preferencesAutofill) {
      return [result('Booking preferences', 'failed', 'Preferences module did not load.')];
    }
    const output = await IRCTC.preferencesAutofill.fill(payload);
    return output.results;
  }

  function needsFor(scope, page) {
    if (scope === 'journey') return { journey: true };
    if (scope === 'train') return { journey: true };
    if (scope === 'passengers') return { passengers: true };
    if (scope === 'contact') return { contact: true };
    if (scope === 'preferences') return {};

    if (page.kind === detection.PAGES.HOME) return { journey: true };
    if (page.kind === detection.PAGES.TRAIN_LIST) return { journey: true };
    if (
      page.kind === detection.PAGES.PASSENGER ||
      page.kind === detection.PAGES.REVIEW ||
      page.kind === detection.PAGES.PAYMENT
    ) {
      return { passengers: true, contact: true };
    }
    return {};
  }

  function scopesFor(scope, page) {
    if (scope && scope !== 'page') return [scope];

    if (page.kind === detection.PAGES.HOME) return ['journey'];
    if (page.kind === detection.PAGES.TRAIN_LIST) return ['train'];
    if (
      page.kind === detection.PAGES.PASSENGER ||
      page.kind === detection.PAGES.REVIEW ||
      page.kind === detection.PAGES.PAYMENT
    ) {
      return ['boarding', 'passengers', 'contact', 'preferences'];
    }
    return [];
  }

  async function fillPage(payloadInput, options) {
    const opts = options || {};
    const page = detection.detect();
    const scope = opts.scope || 'page';

    if (page.kind === detection.PAGES.NOT_IRCTC) {
      return {
        ok: false,
        page,
        sections: [],
        results: [
          result('Page', 'unsupported', 'Open an IRCTC page before running autofill.')
        ],
        summary: summarize([]),
        timestamp: new Date().toISOString()
      };
    }

    if (page.kind === detection.PAGES.LOGIN) {
      return {
        ok: false,
        page,
        sections: [],
        results: [
          result(
            'IRCTC login',
            'unsupported',
            'The IRCTC login dialog is open. Sign in manually, then run autofill again. The extension never handles credentials or OTP.'
          )
        ],
        summary: summarize([]),
        timestamp: new Date().toISOString()
      };
    }

    const scopes = scopesFor(scope, page);
    if (!scopes.length) {
      return {
        ok: false,
        page,
        sections: [],
        results: [
          result(
            'Page',
            'unsupported',
            `Autofill is not available on this page (${page.label}). Open the train search, train list or passenger details page.`
          )
        ],
        summary: summarize([]),
        timestamp: new Date().toISOString()
      };
    }

    let payload;
    try {
      payload = assertPayload(await loadPayload(payloadInput));
    } catch (err) {
      return {
        ok: false,
        page,
        sections: [],
        results: [result('Profile data', 'failed', err.message || String(err))],
        summary: summarize([]),
        timestamp: new Date().toISOString()
      };
    }

    const validationResults = validate(payload, needsFor(scope, page));
    if (validationResults.length) {
      return {
        ok: false,
        page,
        sections: [section('Profile validation', validationResults)],
        results: section('Profile validation', validationResults).results,
        summary: summarize(validationResults),
        timestamp: new Date().toISOString()
      };
    }

    const sections = [];
    for (const name of scopes) {
      let results = [];
      try {
        if (name === 'journey') results = await runJourney(payload);
        else if (name === 'train') results = await runTrain(payload);
        else if (name === 'boarding') results = await runBoarding(payload);
        else if (name === 'passengers') results = await runPassengers(payload);
        else if (name === 'contact') results = await runContact(payload);
        else if (name === 'preferences') results = await runPreferences(payload);
      } catch (err) {
        results = [result(name, 'failed', err.message || String(err))];
      }
      sections.push(section(name, results));
      if (opts.delayMs) {
        await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
      }
    }

    const flat = sections.reduce((all, item) => all.concat(item.results), []);
    const summary = summarize(flat);
    const output = {
      ok: summary.failed === 0 && summary.filled + summary.skipped > 0,
      page,
      sections,
      results: flat,
      summary,
      timestamp: new Date().toISOString()
    };
    log('Autofill finished', output);
    return output;
  }

  function status() {
    const page = detection.detect();
    return {
      ok: page.kind !== detection.PAGES.NOT_IRCTC,
      page,
      supports: detection.supports(page),
      context: detection.readJourneyContext(page),
      loginDialogOpen: detection.isLoginDialogOpen(),
      url: global.location.href
    };
  }

  function scanTrains() {
    if (!IRCTC.trainAutofill) {
      return { ok: false, trains: [], results: [result('Train list', 'failed', 'Train module did not load.')] };
    }
    return IRCTC.trainAutofill.scan();
  }

  async function selectTrain(payloadInput) {
    const payload = assertPayload(await loadPayload(payloadInput));
    const output = await IRCTC.trainAutofill.select(payload);
    return output;
  }

  IRCTC.engine = {
    fillPage,
    status,
    scanTrains,
    selectTrain,
    summarize,
    section
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
