'use strict';

const { DATAFIELDS } = require('./constants');

// placeholders for "not registered" and "switched off"
const UNUSED_IDS = new Set(['FFFFFFFF', 'FFFFFFFE']);
// sensors that only report whether the battery is low (0/1), all others report a level; as in Ecowitt's own
// library (wittiot): WH69, WH25, WH26, WH31 CH1-8, WQT01
const BINARY_BATTERY_TYPES = new Set([0, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 72]);
// 0 - 5, 6 = external power; 9 is sent if there is no battery information
const MAX_BATTERY_LEVEL = 6;

/**
 * @param {unknown} raw received value
 * @returns {number | null} number, null for placeholders like `--`
 */
function toNumber(raw) {
    const text = String(raw ?? '').trim();
    return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : null;
}

/**
 * Lists battery and signal of all sensors registered at an Ecowitt gateway.
 *
 * @param {unknown} sensors entries of the `get_sensors_info` pages
 * @returns {import('./livedata').LiveDataValue[]} values with their target states
 */
function parseSensorInfo(sensors) {
    /** @type {import('./livedata').LiveDataValue[]} */
    const values = [];

    for (const sensor of Array.isArray(sensors) ? sensors : []) {
        if (!sensor || typeof sensor !== 'object' || !sensor.id || UNUSED_IDS.has(String(sensor.id).toUpperCase())) {
            continue;
        }
        const model = String(sensor.img ?? '')
            .toLowerCase()
            .replace(/[^a-z0-9_-]/g, '');
        // e.g. "Soil moisture CH12"
        const channel = /\bCH(\d+)$/i.exec(String(sensor.name ?? '').trim())?.[1];
        const path = `${model || `type${toNumber(sensor.type) ?? ''}`}${channel ? `.${channel}` : ''}`;

        /**
         * @param {string} property property of the sensor entry
         * @param {string} id DATAFIELDS id
         * @param {number | boolean | null} value value to write
         */
        const add = (property, id, value) => {
            const def = DATAFIELDS.find(field => field.id === id);
            if (sensor[property] == null || !def?.channels) {
                return;
            }
            values.push({
                key: `sensors.${path}.${property}`,
                raw: sensor[property],
                datafield: id,
                target: `${def.channels[0].channel}.${path}.${id}`,
                value,
                ...(value == null ? { problem: `no value (${sensor[property]})` } : {}),
                ignored: false,
            });
        };

        const battery = toNumber(sensor.batt);
        if (BINARY_BATTERY_TYPES.has(toNumber(sensor.type) ?? -1)) {
            add('batt', 'battery_low', battery === 0 || battery === 1 ? battery === 1 : null);
        } else {
            add('batt', 'battery_level', battery != null && battery <= MAX_BATTERY_LEVEL ? battery : null);
        }
        add('signal', 'signal', toNumber(sensor.signal));
        add('rssi', 'signal_rssi', toNumber(sensor.rssi));
    }
    return values;
}

module.exports = { parseSensorInfo };
