/*
 * IRCTC Autofill - local profile storage and validation.
 *
 * Everything is kept in browser.storage.local. No network calls are made by
 * this module. The storage schema is intentionally versioned so a future
 * release can migrate data without losing saved profiles.
 */
(function (global) {
  'use strict';

  const IRCTC = (global.IRCTC = global.IRCTC || {});
  const api = IRCTC.browserApi;
  if (!api) throw new Error('IRCTC.browserApi must load before utils/storage.js');

  const STORAGE_KEY = 'irctcAutofillState';
  const SCHEMA_VERSION = 1;

  const GENDERS = ['Male', 'Female', 'Transgender'];
  const BERTH_PREFERENCES = [
    'No Preference',
    'Lower',
    'Middle',
    'Upper',
    'Side Lower',
    'Side Upper',
    'Window',
    'Aisle'
  ];
  const NATIONALITIES = [
    'India',
    'Bangladesh',
    'Bhutan',
    'Nepal',
    'Sri Lanka',
    'Other'
  ];
  const FOOD_PREFERENCES = [
    'No Preference',
    'Veg',
    'Non Veg',
    'Jain',
    'Vegan'
  ];
  const QUOTAS = [
    'GENERAL',
    'TATKAL',
    'PREMIUM TATKAL',
    'LADIES',
    'LOWER BERTH/SR.CITIZEN',
    'PERSON WITH DISABILITY',
    'DUTY PASS'
  ];
  const TRAVEL_CLASSES = [
    { code: 'SL', label: 'Sleeper (SL)' },
    { code: '3A', label: 'AC 3 Tier (3A)' },
    { code: '2A', label: 'AC 2 Tier (2A)' },
    { code: '1A', label: 'AC First Class (1A)' },
    { code: '3E', label: 'AC 3 Economy (3E)' },
    { code: 'CC', label: 'AC Chair Car (CC)' },
    { code: 'EC', label: 'Executive Chair Car (EC)' },
    { code: '2S', label: 'Second Sitting (2S)' },
    { code: 'FC', label: 'First Class (FC)' },
    { code: 'ALL', label: 'All Classes' }
  ];

  function deepClone(value) {
    if (typeof structuredClone === 'function') return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
  }

  function newId(prefix) {
    let random;
    try {
      random =
        global.crypto && typeof global.crypto.randomUUID === 'function'
          ? global.crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    } catch (_err) {
      random = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }
    return `${prefix}_${random}`;
  }

  function text(value, fallback) {
    return typeof value === 'string' ? value.trim() : fallback || '';
  }

  function bool(value, fallback) {
    return typeof value === 'boolean' ? value : !!fallback;
  }

  function oneOf(value, allowed, fallback) {
    return allowed.includes(value) ? value : fallback;
  }

  function number(value, fallback) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function defaultState() {
    return {
      version: SCHEMA_VERSION,
      journeys: [],
      passengers: [],
      groups: [],
      contacts: [],
      preferences: {
        preferredCoach: '',
        reservationChoice: 'NO_CHOICE',
        bookOnlyIfConfirmed: false,
        autoUpgrade: false,
        travelInsurance: false,
        useSeniorCitizenQuota: false,
        flexibleWithDate: false,
        paymentMethod: 'BHIM_UPI'
      },
      selection: {
        journeyId: null,
        passengerIds: [],
        contactId: null
      },
      settings: {
        overwriteExisting: false,
        confirmBeforeFill: true,
        autoFillJourneyOnLoad: false,
        autoSearchAfterJourneyFill: false,
        autoFillPassengersOnLoad: false,
        autoSelectTrain: false,
        autoOpenBooking: false,
        fillDelayMs: 450,
        showOverlay: true,
        debug: false
      },
      meta: {
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }
    };
  }

  function normalizeStation(value) {
    if (typeof value === 'string') {
      return { name: value.trim(), code: '' };
    }
    const source = value && typeof value === 'object' ? value : {};
    return {
      name: text(source.name),
      code: text(source.code).toUpperCase()
    };
  }

  function normalizeJourney(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      id: text(source.id) || newId('journey'),
      label: text(source.label) || 'Untitled journey',
      from: normalizeStation(source.from),
      to: normalizeStation(source.to),
      date: text(source.date),
      travelClass: oneOf(
        text(source.travelClass).toUpperCase(),
        TRAVEL_CLASSES.map((item) => item.code),
        'SL'
      ),
      trainName: text(source.trainName),
      trainNumber: text(source.trainNumber),
      boarding: normalizeStation(source.boarding),
      quota: oneOf(
        text(source.quota).toUpperCase(),
        QUOTAS,
        'GENERAL'
      ),
      concession: text(source.concession) || 'None',
      preferredCoach: text(source.preferredCoach),
      notes: text(source.notes)
    };
  }

  function normalizePassenger(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const age = Math.round(number(source.age, 0));
    return {
      id: text(source.id) || newId('passenger'),
      name: text(source.name),
      age: age >= 1 && age <= 120 ? age : 0,
      gender: oneOf(source.gender, GENDERS, 'Male'),
      berth: oneOf(source.berth, BERTH_PREFERENCES, 'No Preference'),
      nationality: oneOf(source.nationality, NATIONALITIES, 'India'),
      food: oneOf(source.food, FOOD_PREFERENCES, 'No Preference'),
      seniorCitizen: bool(source.seniorCitizen, false),
      child: bool(source.child, false),
      childBerth: bool(source.childBerth, false)
    };
  }

  function normalizeGroup(raw, passengerIds) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const ids = Array.isArray(source.passengerIds)
      ? source.passengerIds.filter((id) => passengerIds.has(id))
      : [];
    return {
      id: text(source.id) || newId('group'),
      name: text(source.name) || 'Passenger group',
      passengerIds: Array.from(new Set(ids))
    };
  }

  function normalizeContact(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      id: text(source.id) || newId('contact'),
      label: text(source.label) || 'Primary contact',
      mobile: text(source.mobile).replace(/\D/g, '').slice(0, 10),
      email: text(source.email),
      isDefault: bool(source.isDefault, false)
    };
  }

  function normalizeState(raw) {
    const base = defaultState();
    if (!raw || typeof raw !== 'object') return base;

    const journeys = Array.isArray(raw.journeys)
      ? raw.journeys.map(normalizeJourney)
      : [];
    const passengers = Array.isArray(raw.passengers)
      ? raw.passengers.map(normalizePassenger)
      : [];
    const passengerIds = new Set(passengers.map((item) => item.id));
    const groups = Array.isArray(raw.groups)
      ? raw.groups.map((group) => normalizeGroup(group, passengerIds))
      : [];
    const contacts = Array.isArray(raw.contacts)
      ? raw.contacts.map(normalizeContact)
      : [];

    if (contacts.length > 0 && !contacts.some((contact) => contact.isDefault)) {
      contacts[0].isDefault = true;
    }
    let foundDefault = false;
    contacts.forEach((contact) => {
      if (contact.isDefault && !foundDefault) foundDefault = true;
      else contact.isDefault = false;
    });

    const preferences = Object.assign({}, base.preferences, raw.preferences || {});
    preferences.preferredCoach = text(preferences.preferredCoach);
    preferences.reservationChoice = 'NO_CHOICE';
    preferences.travelInsurance = false;
    preferences.paymentMethod = 'BHIM_UPI';
    preferences.bookOnlyIfConfirmed = bool(preferences.bookOnlyIfConfirmed, false);
    preferences.autoUpgrade = bool(preferences.autoUpgrade, false);
    preferences.travelInsurance = bool(preferences.travelInsurance, false);
    preferences.useSeniorCitizenQuota = bool(
      preferences.useSeniorCitizenQuota,
      false
    );
    preferences.flexibleWithDate = bool(preferences.flexibleWithDate, false);
    preferences.paymentMethod = 'BHIM_UPI';

    const settings = Object.assign({}, base.settings, raw.settings || {});
    settings.overwriteExisting = bool(settings.overwriteExisting, false);
    settings.confirmBeforeFill = bool(settings.confirmBeforeFill, true);
    settings.autoFillJourneyOnLoad = bool(settings.autoFillJourneyOnLoad, false);
    settings.autoSearchAfterJourneyFill = bool(settings.autoSearchAfterJourneyFill, false);
    settings.autoFillPassengersOnLoad = bool(settings.autoFillPassengersOnLoad, false);
    settings.autoSelectTrain = bool(settings.autoSelectTrain, false);
    settings.autoOpenBooking = bool(settings.autoOpenBooking, false);
    settings.fillDelayMs = Math.min(3000, Math.max(100, number(settings.fillDelayMs, 450)));
    settings.showOverlay = bool(settings.showOverlay, true);
    settings.debug = bool(settings.debug, false);

    const journeyIds = new Set(journeys.map((item) => item.id));
    const contactIds = new Set(contacts.map((item) => item.id));
    const selectionSource =
      raw.selection && typeof raw.selection === 'object' ? raw.selection : {};
    const selectedPassengers = Array.isArray(selectionSource.passengerIds)
      ? Array.from(new Set(selectionSource.passengerIds.filter((id) => passengerIds.has(id))))
      : [];
    const defaultContact = contacts.find((contact) => contact.isDefault);

    return {
      version: SCHEMA_VERSION,
      journeys,
      passengers,
      groups,
      contacts,
      preferences,
      selection: {
        journeyId: journeyIds.has(selectionSource.journeyId)
          ? selectionSource.journeyId
          : null,
        passengerIds: selectedPassengers,
        contactId: contactIds.has(selectionSource.contactId)
          ? selectionSource.contactId
          : defaultContact
            ? defaultContact.id
            : null
      },
      settings,
      meta: {
        createdAt: text(raw.meta && raw.meta.createdAt) || base.meta.createdAt,
        updatedAt: text(raw.meta && raw.meta.updatedAt) || base.meta.updatedAt
      }
    };
  }

  async function getState() {
    const result = await api.storage.get(STORAGE_KEY);
    return normalizeState(result[STORAGE_KEY]);
  }

  async function saveState(state) {
    const normalized = normalizeState(state);
    normalized.meta.updatedAt = new Date().toISOString();
    await api.storage.set({ [STORAGE_KEY]: normalized });
    return normalized;
  }

  async function updateState(mutator) {
    const state = await getState();
    const result = await mutator(state);
    return saveState(result && result.journeys ? result : state);
  }

  async function upsertJourney(journey) {
    return updateState((state) => {
      const normalized = normalizeJourney(journey);
      const index = state.journeys.findIndex((item) => item.id === normalized.id);
      if (index === -1) state.journeys.push(normalized);
      else state.journeys[index] = normalized;
      if (!state.selection.journeyId) state.selection.journeyId = normalized.id;
      return state;
    });
  }

  async function deleteJourney(id) {
    return updateState((state) => {
      state.journeys = state.journeys.filter((item) => item.id !== id);
      if (state.selection.journeyId === id) {
        state.selection.journeyId = state.journeys.length ? state.journeys[0].id : null;
      }
      return state;
    });
  }

  async function duplicateJourney(id) {
    return updateState((state) => {
      const original = state.journeys.find((item) => item.id === id);
      if (!original) throw new Error('Journey profile not found');
      const copy = deepClone(original);
      copy.id = newId('journey');
      copy.label = `${original.label} (copy)`;
      state.journeys.push(copy);
      return state;
    });
  }

  async function upsertPassenger(passenger) {
    return updateState((state) => {
      const normalized = normalizePassenger(passenger);
      const index = state.passengers.findIndex((item) => item.id === normalized.id);
      if (index === -1) state.passengers.push(normalized);
      else state.passengers[index] = normalized;
      return state;
    });
  }

  async function deletePassenger(id) {
    return updateState((state) => {
      state.passengers = state.passengers.filter((item) => item.id !== id);
      state.selection.passengerIds = state.selection.passengerIds.filter(
        (passengerId) => passengerId !== id
      );
      state.groups.forEach((group) => {
        group.passengerIds = group.passengerIds.filter(
          (passengerId) => passengerId !== id
        );
      });
      return state;
    });
  }

  async function upsertGroup(group) {
    return updateState((state) => {
      const source = group && typeof group === 'object' ? group : {};
      const ids = new Set(state.passengers.map((item) => item.id));
      const normalized = {
        id: text(source.id) || newId('group'),
        name: text(source.name) || 'Passenger group',
        passengerIds: Array.isArray(source.passengerIds)
          ? Array.from(new Set(source.passengerIds.filter((id) => ids.has(id))))
          : []
      };
      const index = state.groups.findIndex((item) => item.id === normalized.id);
      if (index === -1) state.groups.push(normalized);
      else state.groups[index] = normalized;
      return state;
    });
  }

  async function deleteGroup(id) {
    return updateState((state) => {
      state.groups = state.groups.filter((item) => item.id !== id);
      return state;
    });
  }

  async function upsertContact(contact) {
    return updateState((state) => {
      const normalized = normalizeContact(contact);
      const index = state.contacts.findIndex((item) => item.id === normalized.id);
      if (index === -1) state.contacts.push(normalized);
      else state.contacts[index] = normalized;

      if (normalized.isDefault || state.contacts.length === 1) {
        state.contacts.forEach((item) => {
          item.isDefault = item.id === normalized.id;
        });
        state.selection.contactId = normalized.id;
      }
      return state;
    });
  }

  async function deleteContact(id) {
    return updateState((state) => {
      const wasDefault = state.contacts.some(
        (item) => item.id === id && item.isDefault
      );
      state.contacts = state.contacts.filter((item) => item.id !== id);
      if (wasDefault && state.contacts.length) state.contacts[0].isDefault = true;
      if (state.selection.contactId === id) {
        const fallback = state.contacts.find((item) => item.isDefault) || state.contacts[0];
        state.selection.contactId = fallback ? fallback.id : null;
      }
      return state;
    });
  }

  async function setDefaultContact(id) {
    return updateState((state) => {
      const contact = state.contacts.find((item) => item.id === id);
      if (!contact) throw new Error('Contact profile not found');
      state.contacts.forEach((item) => {
        item.isDefault = item.id === id;
      });
      state.selection.contactId = id;
      return state;
    });
  }

  async function setSelection(selection) {
    return updateState((state) => {
      if (!selection || typeof selection !== 'object') return state;
      if (Object.prototype.hasOwnProperty.call(selection, 'journeyId')) {
        state.selection.journeyId = state.journeys.some(
          (item) => item.id === selection.journeyId
        )
          ? selection.journeyId
          : null;
      }
      if (Object.prototype.hasOwnProperty.call(selection, 'contactId')) {
        state.selection.contactId = state.contacts.some(
          (item) => item.id === selection.contactId
        )
          ? selection.contactId
          : state.selection.contactId;
      }
      if (Array.isArray(selection.passengerIds)) {
        const existing = new Set(state.passengers.map((item) => item.id));
        state.selection.passengerIds = Array.from(
          new Set(selection.passengerIds.filter((id) => existing.has(id)))
        );
      }
      return state;
    });
  }

  async function togglePassengerSelection(id) {
    return updateState((state) => {
      if (!state.passengers.some((item) => item.id === id)) return state;
      const index = state.selection.passengerIds.indexOf(id);
      if (index === -1) state.selection.passengerIds.push(id);
      else state.selection.passengerIds.splice(index, 1);
      return state;
    });
  }

  async function setPreferences(preferences) {
    return updateState((state) => {
      state.preferences = Object.assign({}, state.preferences, preferences || {});
      return normalizeState(state);
    });
  }

  async function setSettings(settings) {
    return updateState((state) => {
      state.settings = Object.assign({}, state.settings, settings || {});
      return normalizeState(state);
    });
  }

  async function getFillPayload() {
    const state = await getState();
    const journey = state.journeys.find(
      (item) => item.id === state.selection.journeyId
    ) || null;
    const passengerMap = new Map(state.passengers.map((item) => [item.id, item]));
    const passengers = state.selection.passengerIds
      .map((id) => passengerMap.get(id))
      .filter(Boolean);
    const contact = state.contacts.find(
      (item) => item.id === state.selection.contactId
    ) || state.contacts.find((item) => item.isDefault) || state.contacts[0] || null;

    return {
      ok: true,
      journey: journey ? deepClone(journey) : null,
      passengers: passengers.map(deepClone),
      contact: contact ? deepClone(contact) : null,
      preferences: deepClone(state.preferences),
      settings: deepClone(state.settings)
    };
  }

  function validateJourney(journey) {
    const errors = [];
    if (!journey) return ['No journey profile is selected.'];
    if (!journey.from || (!journey.from.code && !journey.from.name)) {
      errors.push('Source station is required.');
    }
    if (!journey.to || (!journey.to.code && !journey.to.name)) {
      errors.push('Destination station is required.');
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(journey.date || '')) {
      errors.push('Journey date must be a valid date.');
    }
    if (!journey.travelClass) errors.push('Travel class is required.');
    if (!journey.quota) errors.push('Quota is required.');
    return errors;
  }

  function validatePassenger(passenger) {
    const errors = [];
    if (!passenger) return ['Passenger is empty.'];
    if (!passenger.name || passenger.name.trim().length < 2) {
      errors.push('Passenger name must contain at least two characters.');
    }
    if (!Number.isInteger(passenger.age) || passenger.age < 1 || passenger.age > 120) {
      errors.push('Passenger age must be between 1 and 120.');
    }
    if (!GENDERS.includes(passenger.gender)) {
      errors.push('Passenger gender is invalid.');
    }
    return errors;
  }

  function validateContact(contact) {
    const errors = [];
    if (!contact) return ['No contact profile is selected.'];
    if (!/^\d{10}$/.test(contact.mobile || '')) {
      errors.push('Mobile number must be exactly 10 digits.');
    }
    if (contact.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email)) {
      errors.push('Email address is not valid.');
    }
    return errors;
  }

  function exportState(state) {
    const normalized = normalizeState(state);
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        application: 'IRCTC Booking Autofill',
        schemaVersion: SCHEMA_VERSION,
        state: normalized
      },
      null,
      2
    );
  }

  function importState(jsonText) {
    let parsed;
    try {
      parsed = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
    } catch (_err) {
      throw new Error('The selected file is not valid JSON.');
    }
    const source = parsed && parsed.state ? parsed.state : parsed;
    if (!source || typeof source !== 'object' || !Array.isArray(source.journeys)) {
      throw new Error('The file does not look like an IRCTC Autofill backup.');
    }
    return normalizeState(source);
  }

  IRCTC.constants = {
    STORAGE_KEY,
    SCHEMA_VERSION,
    GENDERS,
    BERTH_PREFERENCES,
    NATIONALITIES,
    FOOD_PREFERENCES,
    QUOTAS,
    TRAVEL_CLASSES
  };

  IRCTC.storage = {
    getState,
    saveState,
    updateState,
    getFillPayload,
    upsertJourney,
    deleteJourney,
    duplicateJourney,
    upsertPassenger,
    deletePassenger,
    upsertGroup,
    deleteGroup,
    upsertContact,
    deleteContact,
    setDefaultContact,
    setSelection,
    togglePassengerSelection,
    setPreferences,
    setSettings,
    validateJourney,
    validatePassenger,
    validateContact,
    exportState,
    importState,
    normalizeState,
    defaultState,
    newId,
    deepClone
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
