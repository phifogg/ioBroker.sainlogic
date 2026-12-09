'use strict';

const { DATAFIELDS, UNIT_PRESETS, PROT_WU, PROT_EW } = require('./constants');
const { F_to_C, inch_to_mm, inHg_to_hPA, mph_to_kmh, wm2_to_lx } = require('./conversions');

// own channel for fields mapped by the user: can never collide with a field built into a later release
const CUSTOM_CHANNEL = 'weather.custom';

/**
 * Kind of a custom field: how the received value is converted and stored. Kinds with `unit_config`
 * convert from the imperial unit sent by the station to the main unit and follow the display unit
 * chosen in the tab "Units", like the built-in fields.
 *
 * @typedef {object} CustomFieldKind
 * @property {string} label label in the admin
 * @property {'number' | 'string'} type state type
 * @property {string} unit main unit (stored without display conversion)
 * @property {string} role state role
 * @property {import('./conversions').Conversion | null} listener_conversion conversion of the received value
 * @property {string} [unit_config] adapter setting with the display unit
 * @property {import('./constants').UnitDefinition[]} [units] selectable display units
 */

/** @type {Record<string, CustomFieldKind>} */
const CUSTOM_FIELD_KINDS = Object.freeze({
    temperature: {
        label: 'Temperature (°F)',
        type: 'number',
        unit: '°C',
        role: 'value.temperature',
        listener_conversion: F_to_C,
        unit_config: 'unit_temperature',
        units: UNIT_PRESETS.TEMPERATURE_UNITS,
    },
    rain: {
        label: 'Rain (in)',
        type: 'number',
        unit: 'mm',
        role: 'value',
        listener_conversion: inch_to_mm,
        unit_config: 'unit_rain',
        units: UNIT_PRESETS.RAIN_UNITS,
    },
    pressure: {
        label: 'Pressure (inHg)',
        type: 'number',
        unit: 'hPa',
        role: 'value.pressure',
        listener_conversion: inHg_to_hPA,
        unit_config: 'unit_pressure',
        units: UNIT_PRESETS.PRESSURE_UNITS,
    },
    wind: {
        label: 'Wind speed (mph)',
        type: 'number',
        unit: 'km/h',
        role: 'value.speed',
        listener_conversion: mph_to_kmh,
        unit_config: 'unit_windspeed',
        units: UNIT_PRESETS.WINDSPEED_UNITS,
    },
    solar: {
        label: 'Solar radiation (W/m²)',
        type: 'number',
        unit: 'lx',
        role: 'value.brightness',
        listener_conversion: wm2_to_lx,
        unit_config: 'unit_solar',
        units: UNIT_PRESETS.SOLAR_UNITS,
    },
    humidity: {
        label: 'Humidity (%)',
        type: 'number',
        unit: '%',
        role: 'value.humidity',
        listener_conversion: null,
    },
    number: {
        label: 'Number',
        type: 'number',
        unit: '',
        role: 'value',
        listener_conversion: null,
    },
    text: {
        label: 'Text',
        type: 'string',
        unit: '',
        role: 'text',
        listener_conversion: null,
    },
});

// units offered for the kind `number`: the fixed units of the built-in fields, so both use the same spelling
const CUSTOM_NUMBER_UNITS = Object.freeze(
    [...new Set(DATAFIELDS.filter(def => !def.unit_config && def.unit).map(def => String(def.unit)))].sort((a, b) =>
        a.localeCompare(b, 'en'),
    ),
);

/**
 * @typedef {object} CustomFieldSuggestion
 * @property {string} id suggested state ID relative to the adapter namespace
 * @property {string} kind key of CUSTOM_FIELD_KINDS
 * @property {string} [unit] unit for the kind `number`, if it can be derived from the key
 */

// rules on the key without channel index, first match wins
/** @type {{ test: RegExp, kind: string, unit?: string }[]} */
const KIND_RULES = [
    { test: /batt/, kind: 'number' },
    { test: /(temp|dewpt|dewpoint|chill|heat|feels).*f$|^tf$/, kind: 'temperature' },
    { test: /rain/, kind: 'rain' },
    { test: /baro/, kind: 'pressure' },
    { test: /mph$|windspeed|gust/, kind: 'wind' },
    { test: /solar/, kind: 'solar' },
    { test: /humi/, kind: 'humidity' },
    { test: /^(aq)?pm(25|2\.5|10)/, kind: 'number', unit: 'µg/m³' },
    { test: /co2/, kind: 'number', unit: 'ppm' },
    { test: /wetness|moisture/, kind: 'number', unit: '%' },
    { test: /volt/, kind: 'number', unit: 'V' },
];

/**
 * @param {string} key raw key
 * @returns {string} key usable as last segment of a state ID, e.g. `AqPM2.5` → `AqPM2_5`
 */
function sanitizeKey(key) {
    return key.replace(/[^A-Za-z0-9_-]/g, '_');
}

/**
 * Suggests how an unknown key could be stored. The user confirms the suggestion before a state is created.
 *
 * @param {string} key raw key as sent by the station, e.g. `pm25_ch1`, `soiltempf`
 * @param {unknown} sample last received value, `null` if the station reported "no value"
 * @returns {CustomFieldSuggestion} suggestion
 */
function suggestCustomField(key, sample) {
    const id = `${CUSTOM_CHANNEL}.${sanitizeKey(key)}`;
    const text = sample == null ? '' : String(sample).trim();
    if (text !== '' && !Number.isFinite(Number(text))) {
        return { id, kind: 'text' };
    }

    // a channel suffix (`tf_ch1`, `pm25_ch1`) does not change the kind; rules allow other indexes (`temp2f`)
    const base = key.toLowerCase().replace(/_?ch\d+$/, '');
    const rule = KIND_RULES.find(r => r.test.test(base));
    if (!rule) {
        return { id, kind: 'number' };
    }
    return { id, kind: rule.kind, ...(rule.unit ? { unit: rule.unit } : {}) };
}

// channels of the built-in fields and the instance states: a custom target state must not be placed there,
// it could collide with a field the adapter writes itself
const RESERVED_CHANNELS = Object.freeze(
    [...new Set(['info', ...DATAFIELDS.flatMap(def => (def.channels ?? []).map(c => c.channel))])].sort(),
);

// relative state ID: channel and name at least, segments of letters, digits, `_` and `-`
const CUSTOM_ID_PATTERN = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/;

/**
 * Checks a target state chosen for a custom field (relative to the adapter namespace).
 * The admin (src-admin/src/fieldStatus.ts) checks the same before saving.
 *
 * @param {unknown} id target state ID
 * @returns {'format' | 'reserved' | null} problem, `null` if the ID can be used
 */
function checkCustomFieldId(id) {
    if (typeof id !== 'string' || !CUSTOM_ID_PATTERN.test(id)) {
        return 'format';
    }
    if (RESERVED_CHANNELS.some(channel => id === channel || id.startsWith(`${channel}.`))) {
        return 'reserved';
    }
    return null;
}

/**
 * Target state of a custom field: the ID of its row if it can be used, else `weather.custom.<key>`.
 *
 * @param {{ key: string, id?: unknown }} row row of `native.custom_fields`
 * @returns {string} target state ID relative to the adapter namespace
 */
function customFieldTarget(row) {
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    return id && !checkCustomFieldId(id) ? id : suggestCustomField(row.key, null).id;
}

// only the listener protocols send keys by name; scheduler and gateway fields are fixed binary / JSON structures
const CUSTOM_FIELD_SOURCES = Object.freeze([PROT_WU, PROT_EW]);

/**
 * Row of `native.custom_fields`, edited in the field overview of the tab "Fields" (src-admin/).
 *
 * @typedef {object} CustomFieldRow
 * @property {boolean} enabled whether the adapter writes the field
 * @property {string} source wunderground | ecowitt
 * @property {string} key raw key as sent by the station
 * @property {string} id target state ID relative to the adapter namespace: `weather.custom.<key>` or chosen
 *   by the user (checkCustomFieldId); an unusable ID falls back to `weather.custom.<key>`
 * @property {string} kind key of CUSTOM_FIELD_KINDS
 * @property {string} unit unit for the kind `number`
 * @property {string} sample value received when the row was created (for choosing the kind)
 */

/**
 * @param {string} source data source
 * @param {string} key raw key
 * @returns {string} map key
 */
function rowKey(source, key) {
    return `${source}\u0000${key}`;
}

/**
 * Active custom fields of the configuration, with a field definition like DATAFIELDS for writing the state.
 */
class CustomFields {
    /**
     * @param {unknown} table `native.custom_fields`
     */
    constructor(table) {
        /** @type {Map<string, { id: string, def: import('./constants').DataField }>} */
        this.byKey = new Map();
        /** @type {Map<string, import('./constants').DataField>} */
        this.byTarget = new Map();
        /** @type {Set<string>} */
        this.disabledTargets = new Set();
        // target state → key writing it: two different keys must not share a state
        /** @type {Map<string, string>} */
        const owners = new Map();

        for (const row of Array.isArray(table) ? table : []) {
            if (!CUSTOM_FIELD_SOURCES.includes(row?.source) || typeof row?.key !== 'string' || !row.key) {
                continue;
            }
            let id = customFieldTarget(row);
            if (row.enabled === true && owners.has(id) && owners.get(id) !== row.key) {
                id = suggestCustomField(row.key, null).id;
            }
            if (row.enabled !== true) {
                this.disabledTargets.add(id);
                continue;
            }
            if (this.byKey.has(rowKey(row.source, row.key))) {
                continue;
            }
            const kind = CUSTOM_FIELD_KINDS[Object.hasOwn(CUSTOM_FIELD_KINDS, row.kind) ? row.kind : 'number'];
            /** @type {import('./constants').DataField} */
            const def = {
                id: id.slice(id.lastIndexOf('.') + 1),
                channels: [{ channel: id.slice(0, id.lastIndexOf('.')), name: row.key }],
                type: kind.type,
                unit: kind.unit_config ? kind.unit : row.kind === 'number' ? String(row.unit ?? '') : kind.unit,
                role: kind.role,
                listener_conversion: kind.listener_conversion,
                ...(kind.unit_config ? { unit_config: kind.unit_config, units: kind.units } : {}),
            };
            this.byKey.set(rowKey(row.source, row.key), { id, def });
            this.byTarget.set(id, def);
            owners.set(id, row.key);
        }
        for (const id of this.byTarget.keys()) {
            // the same key may be active for one protocol and switched off for the other
            this.disabledTargets.delete(id);
        }
    }

    /**
     * @param {string} source data source
     * @param {string} key raw key
     * @returns {{ id: string, def: import('./constants').DataField } | undefined} active custom field
     */
    get(source, key) {
        return this.byKey.get(rowKey(source, key));
    }

    /**
     * @returns {number} number of active custom fields
     */
    get size() {
        return this.byKey.size;
    }
}

module.exports = {
    CUSTOM_CHANNEL,
    CUSTOM_FIELD_KINDS,
    CUSTOM_FIELD_SOURCES,
    CUSTOM_NUMBER_UNITS,
    CustomFields,
    RESERVED_CHANNELS,
    checkCustomFieldId,
    customFieldTarget,
    sanitizeKey,
    suggestCustomField,
};
