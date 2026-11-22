/*
 * IRCTC Autofill - train selection assistance.
 *
 * This module never books a ticket. It can expand a matching train's
 * availability, highlight the preferred class and report live availability.
 * Clicking BOOK is opt-in (settings.autoOpenBooking) and still leaves login,
 * passenger review, CAPTCHA, payment and final submission to the user.
 */
(function (global) {
  'use strict';

  const IRCTC = (global.IRCTC = global.IRCTC || {});
  const dom = IRCTC.dom;
  const detection = IRCTC.detection;
  if (!dom || !detection) {
    throw new Error('IRCTC.dom and IRCTC.detection must load before autofill/train.js');
  }

  function log() {
    if (IRCTC.log) IRCTC.log.apply(null, arguments);
  }

  function result(field, status, message, extra) {
    return Object.assign({ field, status, message }, extra || {});
  }

  function normalizeClassCode(value) {
    const match = /\b(1A|2A|3A|3E|CC|EC|2S|SL|FC)\b/i.exec(String(value || ''));
    return match ? match[1].toUpperCase() : '';
  }

  function classCardMatches(card, travelClass) {
    const wanted = normalizeClassCode(travelClass);
    const text = dom.normalizeText(card.innerText);
    if (!wanted || wanted === 'ALL') return true;
    return new RegExp(`\\(${wanted}\\)`, 'i').test(text) || new RegExp(`\\b${wanted}\\b`, 'i').test(text);
  }

  function readBetaTrain(card) {
    const numberNode = card.querySelector('.train-number');
    const nameNode = card.querySelector('.train-name');
    const classes = dom
      .$$('.date-badge', card)
      .map((node) => dom.normalizeText(node.innerText))
      .filter(Boolean);
    const availabilityButton = card.querySelector('.btn-availability');
    const expanded = !!card.querySelector('.available-classes');

    const classDetails = dom.$$('.available-classes .class-card', card).map((classCard) => ({
      code: normalizeClassCode(classCard.querySelector('.class-code')?.innerText),
      label: dom.normalizeText(classCard.querySelector('.class-code')?.innerText),
      status: dom.normalizeText(classCard.querySelector('.class-status')?.innerText),
      price: dom.normalizeText(classCard.querySelector('.class-price')?.innerText),
      bookable: !!classCard.querySelector('.btn-book')
    }));

    return {
      platform: 'beta',
      number: dom.normalizeText(numberNode ? numberNode.innerText : ''),
      name: dom.normalizeText(nameNode ? nameNode.innerText : ''),
      classes,
      expanded,
      canExpand: !!availabilityButton,
      classDetails,
      element: card
    };
  }

  function readLegacyTrain(card) {
    const text = dom.normalizeText(card.innerText);
    const numberMatch = /\b(\d{4,5})\b/.exec(text);
    const heading = card.querySelector('.train-heading, .train-name, h3, h2');
    const nameText = dom.normalizeText(heading ? heading.innerText : text)
      .replace(/\b\d{4,5}\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const expandButton =
      card.querySelector('.btn-available, .btn-availability') ||
      dom.findClickableByText(card, 'Check Availability', 'button, a, [role="button"]');
    return {
      platform: 'legacy',
      number: numberMatch ? numberMatch[1] : '',
      name: nameText,
      classes: [],
      expanded: !!card.querySelector('.class-avl, .class-availability, .pre-avl'),
      canExpand: !!expandButton,
      classDetails: [],
      element: card
    };
  }

  /**
   * Read the train cards from the current page. The returned objects keep a
   * reference to the DOM node so they can be expanded and highlighted; use
   * `serializeTrain` before sending them across a message boundary.
   */
  function scanCards() {
    const page = detection.detect();
    let trains = [];

    if (page.kind === detection.PAGES.TRAIN_LIST) {
      const betaCards = dom.$$('.train-listing');
      if (betaCards.length) {
        trains = betaCards.map(readBetaTrain);
      } else {
        const legacyCards = dom.$$('app-train-avl-enq, .train-avl-enq');
        trains = legacyCards.map(readLegacyTrain);
      }
    }

    return { page, trains };
  }

  function serializeTrain(train) {
    return {
      platform: train.platform,
      number: train.number,
      name: train.name,
      classes: train.classes,
      expanded: train.expanded,
      canExpand: train.canExpand,
      classDetails: train.classDetails
    };
  }

  function scan() {
    const scanned = scanCards();
    return {
      ok: scanned.trains.length > 0,
      page: scanned.page,
      trains: scanned.trains.map(serializeTrain)
    };
  }

  function matchTrains(trains, journey) {
    if (!journey) return [];
    const wantedNumber = dom.normalizeText(journey.trainNumber).toUpperCase();
    const wantedName = dom.lower(journey.trainName);

    if (wantedNumber) {
      const exact = trains.filter((train) => train.number === wantedNumber);
      if (exact.length) return exact;
    }
    if (wantedName) {
      const byName = trains.filter((train) => dom.lower(train.name).includes(wantedName));
      if (byName.length) return byName;
    }
    if (wantedNumber) {
      const partial = trains.filter((train) => train.number.includes(wantedNumber));
      if (partial.length) return partial;
    }
    return [];
  }

  async function expandTrain(train) {
    if (train.expanded) return true;
    const card = train.element;
    if (!card) return false;

    const button =
      card.querySelector('.btn-availability') ||
      dom.findClickableByText(card, 'Check Availability', 'button, a, [role="button"]');
    if (!button) return false;

    dom.clickElement(button);
    try {
      await dom.waitFor(
        () =>
          card.querySelector('.available-classes, .class-card, .class-avl') ||
          dom.lower(card.innerText).includes('available classes'),
        { timeout: 9000, interval: 200, message: 'Availability did not load' }
      );
      return true;
    } catch (_err) {
      return false;
    }
  }

  async function select(payload) {
    const journey = payload && payload.journey;
    const settings = (payload && payload.settings) || {};
    const page = detection.detect();

    if (page.kind !== detection.PAGES.TRAIN_LIST) {
      return {
        ok: false,
        page,
        results: [
          result(
            'Train selection',
            'unsupported',
            `Train selection is only available on the train list page (current: ${page.label}).`
          )
        ]
      };
    }

    const scanned = scanCards();
    if (!scanned.trains.length) {
      return {
        ok: false,
        page,
        results: [result('Train selection', 'failed', 'No train cards were found on this page.')]
      };
    }

    const matches = matchTrains(scanned.trains, journey);
    if (!matches.length) {
      const wanted = [
        journey && journey.trainNumber ? `number ${journey.trainNumber}` : '',
        journey && journey.trainName ? `name "${journey.trainName}"` : ''
      ]
        .filter(Boolean)
        .join(' or ');
      return {
        ok: false,
        page,
        ambiguous: false,
        trains: scanned.trains.map(serializeTrain),
        results: [
          result(
            'Train selection',
            'failed',
            wanted
              ? `No train matching ${wanted} was found. ${scanned.trains.length} train(s) are listed.`
              : 'No train number or name is configured in this journey profile.'
          )
        ]
      };
    }

    if (matches.length > 1) {
      return {
        ok: true,
        page,
        ambiguous: true,
        matches: matches.map((train) => ({
          number: train.number,
          name: train.name,
          classes: train.classes
        })),
        results: [
          result(
            'Train selection',
            'skipped',
            `${matches.length} trains match this profile. Choose the exact train before booking.`
          )
        ]
      };
    }

    const train = matches[0];
    const results = [];
    const expanded = await expandTrain(train);
    if (!expanded) {
      results.push(
        result(
          'Train selection',
          'failed',
          `Matched ${train.number} ${train.name}, but live availability did not load.`
        )
      );
      return { ok: false, page, train: { number: train.number, name: train.name }, results };
    }

    const card = train.element;
    const refreshed = train.platform === 'beta' ? readBetaTrain(card) : readLegacyTrain(card);
    results.push(
      result(
        'Train selection',
        'filled',
        `Matched ${refreshed.number} ${refreshed.name}. Live availability is shown on IRCTC.`
      )
    );

    const wantedClass = normalizeClassCode(journey.travelClass) || 'ALL';
    let classCard = null;
    if (refreshed.platform === 'beta') {
      classCard = dom
        .$$('.available-classes .class-card', card)
        .find((candidate) => classCardMatches(candidate, wantedClass));
    }

    if (!classCard) {
      results.push(
        result(
          'Travel class',
          'unsupported',
          wantedClass === 'ALL'
            ? 'No class-specific selection was requested.'
            : `Class ${wantedClass} was not offered for this train. Available: ${refreshed.classDetails
                .map((item) => item.code)
                .filter(Boolean)
                .join(', ') || refreshed.classes.join(', ') || 'none reported'}.`
        )
      );
      return {
        ok: true,
        page,
        train: {
          number: refreshed.number,
          name: refreshed.name,
          classes: refreshed.classDetails
        },
        results
      };
    }

    dom.highlight(classCard, { color: '#d97706', duration: 6000 });
    try {
      classCard.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch (_err) {
      /* ignore */
    }

    const status = dom.normalizeText(classCard.querySelector('.class-status')?.innerText);
    const price = dom.normalizeText(classCard.querySelector('.class-price')?.innerText);
    const label = dom.normalizeText(classCard.querySelector('.class-code')?.innerText);
    results.push(
      result(
        'Travel class',
        'filled',
        `${label || wantedClass} highlighted${status ? ` — live status ${status}` : ''}${
          price ? `, ${price} per adult` : ''
        }. Availability is read from IRCTC, not assumed.`
      )
    );

    if (settings.autoOpenBooking) {
      const bookButton = classCard.querySelector('.btn-book');
      if (bookButton) {
        dom.clickElement(bookButton);
        results.push(
          result(
            'Booking page',
            'filled',
            'Opened the IRCTC booking page. Sign in, then run Autofill on the passenger form.'
          )
        );
      }
    } else {
      results.push(
        result(
          'Booking page',
          'skipped',
          'Review the live availability, then press BOOK yourself when ready.'
        )
      );
    }

    log('Train selection finished', results);
    return {
      ok: true,
      page,
      train: {
        number: refreshed.number,
        name: refreshed.name,
        classCode: wantedClass,
        status,
        price,
        classes: refreshed.classDetails
      },
      results
    };
  }

  IRCTC.trainAutofill = {
    scan,
    select,
    matchTrains
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
