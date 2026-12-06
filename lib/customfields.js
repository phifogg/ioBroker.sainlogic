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

// only the listener protocols send keys by name; scheduler and gateway fields are fixed binary / JSON structures
const CUSTOM_FIELD_SOURCES = Object.freeze([PROT_WU, PROT_EW]);

/**
 * Row of the table "Custom fields" (`native.custom_fields`).
 *
 * @typedef {object} CustomFieldRow
 * @property {boolean} enabled whether the adapter writes the field
 * @property {string} source wunderground | ecowitt
 * @property {string} key raw key as sent by the station
 * @property {string} id target state ID relative to the adapter namespace (always in CUSTOM_CHANNEL)
 * @property {string} kind key of CUSTOM_FIELD_KINDS
 * @property {string} unit unit for the kind `number`
 * @property {string} sample value received when the table was loaded (for choosing the kind)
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
 * @param {unknown} sample received value
 * @returns {string} sample as text for the table
 */
function sampleText(sample) {
    return sample == null ? '' : String(sample);
}

/**
 * Fills the table "Custom fields" with every unknown key received so far ("Load unknown fields" button).
 * New rows start switched off with the suggestion; existing rows keep switch, kind and unit.
 * Rows of keys the adapter knows by now are removed: a built-in field always wins.
 *
 * @param {unknown} table current (maybe unsaved) table from the admin
 * @param {import('./fieldregistry').FieldRegistryEntry[]} fields entries of the field registry
 * @returns {CustomFieldRow[]} merged table, sorted by source and key
 */
function mergeCustomFields(table, fields) {
    /** @type {Map<string, CustomFieldRow>} */
    const rows = new Map();
    for (const row of Array.isArray(table) ? table : []) {
        const valid = CUSTOM_FIELD_SOURCES.includes(row?.source) && typeof row?.key === 'string' && row.key !== '';
        if (!valid || rows.has(rowKey(row.source, row.key))) {
            continue;
        }
        const suggestion = suggestCustomField(row.key, row.sample);
        rows.set(rowKey(row.source, row.key), {
            enabled: row.enabled === true,
            source: row.source,
            key: row.key,
            id: suggestion.id,
            kind: Object.hasOwn(CUSTOM_FIELD_KINDS, row.kind) ? row.kind : suggestion.kind,
            unit: typeof row.unit === 'string' ? row.unit : '',
            sample: sampleText(row.sample),
        });
    }

    for (const field of fields) {
        if (!CUSTOM_FIELD_SOURCES.includes(field.source) || field.protocolKey) {
            continue;
        }
        const id = rowKey(field.source, field.key);
        if (field.datafield) {
            rows.delete(id);
            continue;
        }
        const existing = rows.get(id);
        if (existing) {
            existing.sample = sampleText(field.sample);
            continue;
        }
        const suggestion = field.suggestion ?? suggestCustomField(field.key, field.sample);
        rows.set(id, {
            enabled: false,
            source: field.source,
            key: field.key,
            id: suggestion.id,
            kind: suggestion.kind,
            unit: suggestion.unit ?? '',
            sample: sampleText(field.sample),
        });
    }

    return [...rows.values()].sort(
        (a, b) => a.source.localeCompare(b.source) || a.key.localeCompare(b.key, 'en', { numeric: true }),
    );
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

        for (const row of Array.isArray(table) ? table : []) {
            if (!CUSTOM_FIELD_SOURCES.includes(row?.source) || typeof row?.key !== 'string' || !row.key) {
                continue;
            }
            const id = suggestCustomField(row.key, null).id;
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
                id: id.slice(CUSTOM_CHANNEL.length + 1),
                channels: [{ channel: CUSTOM_CHANNEL, name: row.key }],
                type: kind.type,
                unit: kind.unit_config ? kind.unit : row.kind === 'number' ? String(row.unit ?? '') : kind.unit,
                role: kind.role,
                listener_conversion: kind.listener_conversion,
                ...(kind.unit_config ? { unit_config: kind.unit_config, units: kind.units } : {}),
            };
            this.byKey.set(rowKey(row.source, row.key), { id, def });
            this.byTarget.set(id, def);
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
    mergeCustomFields,
    sanitizeKey,
    suggestCustomField,
};
