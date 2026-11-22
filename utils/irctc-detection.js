/*
 * IRCTC Autofill - page and booking-step detection.
 *
 * The beta site lives under /eticket and uses a new Angular component tree.
 * The older site under /nget is still detected as a fallback. Detection is
 * deliberately based on visible page structure as well as URLs, because the
 * beta app updates the URL lazily and renders several steps inside dialogs.
 */
(function (global) {
  'use strict';

  const IRCTC = (global.IRCTC = global.IRCTC || {});
  const dom = IRCTC.dom;
  if (!dom) throw new Error('IRCTC.dom must load before utils/irctc-detection.js');

  const PAGES = {
    HOME: 'home',
    TRAIN_LIST: 'train-list',
    PASSENGER: 'passenger',
    REVIEW: 'review',
    PAYMENT: 'payment',
    LOGIN: 'login',
    UNKNOWN: 'unknown',
    NOT_IRCTC: 'not-irctc'
  };

  const LABELS = {
    [PAGES.HOME]: 'Journey search',
    [PAGES.TRAIN_LIST]: 'Train list',
    [PAGES.PASSENGER]: 'Passenger details',
    [PAGES.REVIEW]: 'Review journey',
    [PAGES.PAYMENT]: 'Payment',
    [PAGES.LOGIN]: 'IRCTC login',
    [PAGES.UNKNOWN]: 'Unrecognised IRCTC page',
    [PAGES.NOT_IRCTC]: 'Not an IRCTC page'
  };

  function pathOf(url) {
    try {
      return new URL(url || global.location.href).pathname.toLowerCase();
    } catch (_err) {
      return String(global.location.pathname || '').toLowerCase();
    }
  }

  function bodyText() {
    return dom.lower(document.body ? document.body.innerText : '');
  }

  function isLoginDialogOpen() {
    const dialogs = dom.visibleElements(
      dom.$$('#newLogin, .login-dialog, [role="dialog"]')
    );
    return dialogs.some((dialog) => {
      if (!dom.isVisible(dialog)) return false;
      const text = dom.lower(dialog.innerText);
      return (
        (text.includes('username') && text.includes('password')) ||
        !!dialog.querySelector('input[type="password"]')
      );
    });
  }

  /**
   * Headings that identify the current booking step.
   *
   * The beta passenger page also contains a "Payment Options" section (the
   * payment *preferences* block inside `app-booking-payment-preferences`), so a
   * plain body-text search for "payment options" mislabels the passenger page
   * as the payment step. Only a real page heading is trusted here.
   */
  function visibleStepHeading() {
    const headings = dom.visibleElements(
      dom.$$('h1, h2, h3, .page-title, .screen-title, .form-title, .step-title')
    );
    return headings
      .map((node) => dom.lower(dom.normalizeText(node.innerText)))
      .filter(Boolean);
  }

  function stepFromHeading() {
    const headings = visibleStepHeading();
    const payment = headings.find(
      (text) =>
        text === 'payment' ||
        text === 'payment options' ||
        text === 'choose payment method' ||
        text === 'select payment method'
    );
    if (payment) return PAGES.PAYMENT;
    const review = headings.find(
      (text) =>
        text === 'review' ||
        text === 'review journey' ||
        text === 'review your booking' ||
        text === 'review details'
    );
    if (review) return PAGES.REVIEW;
    return '';
  }

  /**
   * The passenger page widgets IRCTC actually renders for editing.
   */
  function hasPassengerWidgets() {
    return !!document.querySelector(
      '#bdo-passengerName, #bdo-passengerAge, #additionalMobileNumber, app-boarding-station, .btn-new-passenger'
    );
  }

  function detect() {
    const url = global.location.href;
    const path = pathOf(url);
    const text = bodyText();
    const onIRCTC = /(^|\.)irctc\.co\.in$/i.test(global.location.hostname);

    if (!onIRCTC) {
      return {
        kind: PAGES.NOT_IRCTC,
        label: LABELS[PAGES.NOT_IRCTC],
        platform: 'none',
        url,
        path
      };
    }

    const beta = path.startsWith('/eticket');
    const legacy = path.startsWith('/nget');
    const platform = beta ? 'beta' : legacy ? 'legacy' : 'unknown';

    if (isLoginDialogOpen() || /\/login\b/.test(path)) {
      return {
        kind: PAGES.LOGIN,
        label: LABELS[PAGES.LOGIN],
        platform,
        url,
        path,
        loginDialog: isLoginDialogOpen()
      };
    }

    // 1. Explicit booking-step URLs are the strongest signal.
    if (/\/payment\b/.test(path)) {
      return { kind: PAGES.PAYMENT, label: LABELS[PAGES.PAYMENT], platform, url, path };
    }
    if (/\/review\b/.test(path)) {
      return { kind: PAGES.REVIEW, label: LABELS[PAGES.REVIEW], platform, url, path };
    }

    // 2. Passenger pages. The beta route plus the passenger widgets are
    //    checked before any text marker, because the passenger page embeds a
    //    payment-preferences block of its own.
    const hasBetaPassengerForm = !!document.querySelector(
      '#bdo-passengerName, #bdo-passengerAge, #additionalMobileNumber, app-boarding-station, .btn-new-passenger'
    );
    const hasBetaPassengerList = !!document.querySelector(
      '.passenger-card, .passenger-list, app-passenger-list, .psgn-details, [formcontrolname*="passenger" i]'
    );

    const betaPassengerPath =
      path.includes('/booking/psgninput') ||
      path.includes('/booking/passenger') ||
      path.includes('/booking/passengerdetails');

    const hasLegacyPassengerFields =
      !!document.querySelector('#psgn-name, .psgn-details, app-passenger, #addPassengerForm') ||
      (text.includes('passenger details') && text.includes('contact details'));

    if (beta && (betaPassengerPath || hasBetaPassengerForm)) {
      return {
        kind: PAGES.PASSENGER,
        label: LABELS[PAGES.PASSENGER],
        platform: 'beta',
        url,
        path
      };
    }

    if (legacy && hasLegacyPassengerFields) {
      return {
        kind: PAGES.PASSENGER,
        label: LABELS[PAGES.PASSENGER],
        platform: 'legacy',
        url,
        path
      };
    }

    // 3. Text markers. The legacy site labels its steps in body text; the
    //    beta site only counts when a real heading says so.
    if (legacy) {
      if (text.includes('payment options') || text.includes('choose payment method')) {
        return { kind: PAGES.PAYMENT, label: LABELS[PAGES.PAYMENT], platform, url, path };
      }
      if (text.includes('review journey') || text.includes('review your booking')) {
        return { kind: PAGES.REVIEW, label: LABELS[PAGES.REVIEW], platform, url, path };
      }
    } else if (beta && !hasPassengerWidgets()) {
      const step = stepFromHeading();
      if (step === PAGES.PAYMENT) {
        return { kind: PAGES.PAYMENT, label: LABELS[PAGES.PAYMENT], platform, url, path };
      }
      if (step === PAGES.REVIEW) {
        return { kind: PAGES.REVIEW, label: LABELS[PAGES.REVIEW], platform, url, path };
      }
    }

    if (beta && hasBetaPassengerList) {
      return {
        kind: PAGES.PASSENGER,
        label: LABELS[PAGES.PASSENGER],
        platform: 'beta',
        url,
        path
      };
    }

    if (
      beta &&
      (path.includes('/booking/train-list') ||
        !!document.querySelector('.train-listing, .train-card, .train-card__main'))
    ) {
      return {
        kind: PAGES.TRAIN_LIST,
        label: LABELS[PAGES.TRAIN_LIST],
        platform: 'beta',
        url,
        path
      };
    }

    if (
      legacy &&
      !!document.querySelector(
        'app-train-avl-enq, .train-heading, .train-avl-enq, .bull-back'
      )
    ) {
      return {
        kind: PAGES.TRAIN_LIST,
        label: LABELS[PAGES.TRAIN_LIST],
        platform: 'legacy',
        url,
        path
      };
    }

    if (
      (beta && (path.includes('/train-search') || document.querySelector('#home-from-station'))) ||
      (legacy && document.querySelector('#origin'))
    ) {
      return {
        kind: PAGES.HOME,
        label: LABELS[PAGES.HOME],
        platform,
        url,
        path
      };
    }

    return {
      kind: PAGES.UNKNOWN,
      label: LABELS[PAGES.UNKNOWN],
      platform,
      url,
      path
    };
  }

  function supports(page) {
    const detected = page || detect();
    return {
      journey: detected.kind === PAGES.HOME,
      trains: detected.kind === PAGES.TRAIN_LIST,
      passengers:
        detected.kind === PAGES.PASSENGER ||
        detected.kind === PAGES.REVIEW ||
        detected.kind === PAGES.PAYMENT,
      contact:
        detected.kind === PAGES.PASSENGER ||
        detected.kind === PAGES.REVIEW ||
        detected.kind === PAGES.PAYMENT,
      preferences:
        detected.kind === PAGES.PASSENGER ||
        detected.kind === PAGES.REVIEW ||
        detected.kind === PAGES.PAYMENT
    };
  }

  /**
   * Best-effort summary of the journey currently visible in the IRCTC UI.
   * Used only to show context in the extension popup, never to make booking
   * decisions.
   */
  function readJourneyContext(page) {
    const detected = page || detect();
    const result = {
      trainName: '',
      trainNumber: '',
      dateText: '',
      classText: '',
      quotaText: '',
      routeText: ''
    };
    if (!document.body) return result;

    const text = dom.normalizeText(document.body.innerText);

    if (detected.kind === PAGES.TRAIN_LIST) {
      const header = document.querySelector(
        '.journey-header, .train-list-header, .route-header, .booking-header, app-journey-details'
      );
      if (header) result.routeText = dom.normalizeText(header.innerText).slice(0, 180);
    }

    if (detected.kind !== PAGES.TRAIN_LIST) {
      // The journey summary (train name + number) is shown on the passenger,
      // review and payment pages. It is read wherever it is present so the
      // popup can always show which train is on screen.
      const heading = document.querySelector(
        'app-journey-details h3.train-name, h3.train-name, .train-heading, .journey-summary, .booking-summary, .train-info, .review-train'
      );
      if (heading) {
        const headingText = dom.normalizeText(heading.innerText);
        result.routeText = headingText.slice(0, 240);
        const numberMatch = /\b(\d{4,5})\b/.exec(headingText);
        if (numberMatch) {
          result.trainNumber = numberMatch[1];
          result.trainName = dom.normalizeText(
            headingText.replace(/\(?\b\d{4,5}\b\)?/g, ' ').replace(/[()\[\]]/g, ' ')
          );
        }
      }
    }

    const dateMatch = /(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4})/i.exec(
      text
    );
    if (dateMatch) result.dateText = dateMatch[1];

    const classMatch = /\b(1A|2A|3A|3E|CC|EC|2S|SL|FC)\b/.exec(text);
    if (classMatch) result.classText = classMatch[1];

    return result;
  }

  IRCTC.detection = {
    PAGES,
    LABELS,
    detect,
    supports,
    isLoginDialogOpen,
    readJourneyContext
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
