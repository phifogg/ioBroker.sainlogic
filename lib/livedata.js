'use strict';

const { DATAFIELDS } = require('./constants');
const {
    F_to_C,
    inch_to_mm,
    inHg_to_hPA,
    mmHg_to_hPa,
    ms_to_kmh,
    mph_to_kmh,
    knots_to_kmh,
    wm2_to_lx,
    roundTo,
} = require('./conversions');

/** @type {import('./conversions').Conversion} */
const same = x => Number(x);

// The gateway sends values in the units selected in its own settings. Every unit (lower case) is converted to
// the main unit of the adapter; BFT is missing on purpose, it cannot be converted back to a speed.
/** @type {Record<string, Record<string, import('./conversions').Conversion>>} */
const UNITS = {
    temperature: { c: same, f: F_to_C },
    wind: {
        'km/h': same,
        'm/s': ms_to_kmh,
        mph: mph_to_kmh,
        knots: knots_to_kmh,
        'ft/s': x => roundTo(Number(x) * 1.09728, 1),
    },
    rain: { mm: same, in: inch_to_mm },
    rainrate: { 'mm/hr': same, 'in/hr': inch_to_mm },
    pressure: { hpa: same, kpa: x => roundTo(Number(x) * 10, 2), inhg: inHg_to_hPA, mmhg: mmHg_to_hPa },
    solar: {
        'w/m2': wm2_to_lx,
        klux: x => roundTo(Number(x) * 1000, 2),
        kfc: x => roundTo(Number(x) * 10763.91, 2),
    },
};

/**
 * @typedef {object} LiveDataMapping
 * @property {string} id DATAFIELDS id
 * @property {string} [kind] key of UNITS, missing for values without conversion
 */

// raw key (`<group>.<item id or property>`) → datapoint; IDs as in Ecowitt's own library (wittiot)
/** @type {Record<string, LiveDataMapping>} */
const MAPPING = {
    'common_list.0x02': { id: 'outdoortemp', kind: 'temperature' },
    'common_list.0x03': { id: 'dewpointtemp', kind: 'temperature' },
    'common_list.3': { id: 'feelsliketemp', kind: 'temperature' },
    'common_list.4': { id: 'apparenttemp', kind: 'temperature' },
    'common_list.5': { id: 'vpd', kind: 'pressure' },
    'common_list.0x07': { id: 'outdoorhumidity' },
    'common_list.0x0A': { id: 'winddir' },
    'common_list.0x6D': { id: 'winddir_avg10m' },
    'common_list.0x0B': { id: 'windspeed', kind: 'wind' },
    'common_list.0x0C': { id: 'windgustspeed', kind: 'wind' },
    'common_list.0x19': { id: 'maxdailygust', kind: 'wind' },
    'common_list.0x15': { id: 'solarradiation', kind: 'solar' },
    'common_list.0x17': { id: 'uvi' },
    'common_list.0xA1': { id: 'bgt', kind: 'temperature' },
    'common_list.0xA2': { id: 'wbgt', kind: 'temperature' },

    'rain.0x0D': { id: 'eventrain', kind: 'rain' },
    'rain.0x0E': { id: 'rain', kind: 'rainrate' },
    'rain.0x7D': { id: 'hourlyrain', kind: 'rain' },
    'rain.0x7C': { id: 'last24hrain', kind: 'rain' },
    'rain.0x10': { id: 'dailyrain', kind: 'rain' },
    'rain.0x11': { id: 'weeklyrain', kind: 'rain' },
    'rain.0x12': { id: 'monthlyrain', kind: 'rain' },
    'rain.0x13': { id: 'yearlyrain', kind: 'rain' },
    'rain.0x14': { id: 'totalrainin', kind: 'rain' },

    'piezoRain.srain_piezo': { id: 'startrain_piezo' },
    'piezoRain.0x0D': { id: 'eventrain_piezo', kind: 'rain' },
    'piezoRain.0x0E': { id: 'rain_piezo', kind: 'rainrate' },
    'piezoRain.0x7D': { id: 'hourlyrain_piezo', kind: 'rain' },
    'piezoRain.0x7C': { id: 'last24hrain_piezo', kind: 'rain' },
    'piezoRain.0x10': { id: 'dailyrain_piezo', kind: 'rain' },
    'piezoRain.0x11': { id: 'weeklyrain_piezo', kind: 'rain' },
    'piezoRain.0x12': { id: 'monthlyrain_piezo', kind: 'rain' },
    'piezoRain.0x13': { id: 'yearlyrain_piezo', kind: 'rain' },
    'piezoRain.ws90cap_volt': { id: 'ws90cap_volt' },
    'piezoRain.ws90_ver': { id: 'ws90_ver' },

    'wh25.intemp': { id: 'indoortemp', kind: 'temperature' },
    'wh25.inhumi': { id: 'indoorhumidity' },
    'wh25.abs': { id: 'pressureabs', kind: 'pressure' },
    'wh25.rel': { id: 'pressurerel', kind: 'pressure' },

    'debug.heap': { id: 'heap' },
    'debug.runtime': { id: 'runtime' },
};
// the voltage has no sensor name of its own: it only belongs to a WS90 if the entry has its version, too
const WS90_VOLTAGE = { id: 'wh90batt' };

// describe other properties of the same entry, not values of their own
const META_PROPERTIES = new Set(['id', 'val', 'unit', 'channel', 'name']);
// settings of the gateway, not sensor values
const SETTINGS = new Set(['debug.usr_interval', 'debug.is_cnip']);
// the battery of every sensor is read with get_sensors_info (lib/sensorinfo.js)
const BATTERY = /\.battery$/;

/**
 * @typedef {object} LiveDataValue
 * @property {string} key raw key, e.g. `common_list.0x02` or `ch_soil.1.humidity`
 * @property {unknown} raw value as received, including its unit
 * @property {string | null} datafield mapped DATAFIELDS id, null if unknown
 * @property {string | null} target target state, null if unknown
 * @property {number | string | boolean | null} value value in the main unit of the adapter, null if it cannot be written
 * @property {string} [problem] why a value of a known key cannot be written
 * @property {boolean} ignored not reported as unknown: gateway setting or battery level known from another request
 */

/**
 * Converts a value to the main unit of the adapter.
 *
 * @param {unknown} raw received value, e.g. `2.52 km/h`
 * @param {string | undefined} kind key of UNITS
 * @param {unknown} unit unit sent as separate property, e.g. `C`
 * @returns {{ value: number | null, problem?: string }} converted value, or the reason why there is none
 */
function convertValue(raw, kind, unit) {
    const match = /^(-?\d+(?:\.\d+)?)\s*(.*)$/.exec(String(raw).trim());
    if (!match) {
        // e.g. "--" or "--.-" while the sensor is not received
        return { value: null, problem: `no value (${raw})` };
    }
    if (!kind) {
        return { value: Number(match[1]) };
    }
    const name = (match[2] || String(unit ?? '')).trim();
    const conversion = Object.hasOwn(UNITS[kind], name.toLowerCase()) ? UNITS[kind][name.toLowerCase()] : null;
    if (!conversion) {
        return { value: null, problem: `unit "${name}" is not supported` };
    }
    return { value: Number(conversion(match[1])) };
}

/**
 * Lists all values of a `get_livedata_info` response of an Ecowitt gateway.
 *
 * @param {unknown} livedata parsed response
 * @returns {LiveDataValue[]} values in the order of the response, also of unknown keys
 */
function parseLiveData(livedata) {
    /** @type {LiveDataValue[]} */
    const values = [];

    /**
     * @param {string} key raw key
     * @param {unknown} raw received value
     * @param {unknown} unit unit of the entry
     * @param {LiveDataMapping | undefined} mapping datapoint of the key
     */
    const add = (key, raw, unit, mapping) => {
        const def = mapping && DATAFIELDS.find(field => field.id === mapping.id && field.channels?.length);
        if (!mapping || !def?.channels) {
            const ignored = SETTINGS.has(key) || BATTERY.test(key);
            values.push({ key, raw, datafield: null, target: null, value: null, ignored });
            return;
        }
        values.push({
            key,
            raw,
            datafield: def.id,
            target: `${def.channels[0].channel}.${def.id}`,
            ignored: false,
            ...convertValue(raw, mapping.kind, unit),
        });
    };

    if (!livedata || typeof livedata !== 'object') {
        return values;
    }
    for (const [group, entries] of Object.entries(livedata)) {
        for (const entry of Array.isArray(entries) ? entries : []) {
            if (!entry || typeof entry !== 'object') {
                continue;
            }
            if (entry.id != null && entry.val != null) {
                const key = `${group}.${entry.id}`;
                add(key, entry.val, entry.unit, MAPPING[key]);
            }
            const prefix = entry.channel != null ? `${group}.${entry.channel}` : group;
            for (const [property, raw] of Object.entries(entry)) {
                if (META_PROPERTIES.has(property)) {
                    continue;
                }
                const key = `${prefix}.${property}`;
                const isWs90Voltage = key === 'piezoRain.voltage' && entry.ws90_ver != null;
                add(key, raw, entry.unit, isWs90Voltage ? WS90_VOLTAGE : MAPPING[key]);
            }
        }
    }
    return values;
}

module.exports = { parseLiveData, MAPPING };
