'use strict';

/**
 * @typedef {(x: number | string) => number | string} Conversion
 */

/**
 * Rounds a value to the given number of decimals (same algorithm as expr-eval's roundTo,
 * which shifts via the exponent to avoid floating point artifacts like 1.005 -> 1.00).
 *
 * @param {number | string} value Value to round
 * @param {number} [decimals] Number of decimals, 0 or undefined rounds to an integer
 * @returns {number} rounded value
 */
function roundTo(value, decimals) {
    if (decimals === undefined || +decimals === 0) {
        return Math.round(Number(value));
    }
    const num = +value;
    const exp = -decimals;
    if (isNaN(num) || exp % 1 !== 0) {
        return NaN;
    }
    // shift
    let parts = num.toString().split('e');
    const shifted = Math.round(+`${parts[0]}e${parts[1] ? +parts[1] - exp : -exp}`);
    // shift back
    parts = shifted.toString().split('e');
    return +`${parts[0]}e${parts[1] ? +parts[1] + exp : exp}`;
}

/**
 * Converts a scheduler timestamp (hours in the high byte, minutes in the low byte) to "HH:MM".
 *
 * @param {number | string} timestamp Encoded timestamp
 * @returns {string} time as HH:MM
 */
function timestamp_convert(timestamp) {
    const hex = `0000${parseInt(String(timestamp), 10).toString(16)}`.slice(-4);
    const hours = `0${parseInt(hex.substring(0, 2), 16)}`.slice(-2);
    const minutes = `0${parseInt(hex.substring(2), 16)}`.slice(-2);
    return `${hours}:${minutes}`;
}

// Listener values arrive as strings, so every conversion coerces its input with Number().

/** @type {Conversion} */
const div10 = x => Number(x) / 10;
/** @type {Conversion} */
const dms_to_kmh = x => roundTo((Number(x) / 10) * 3.6, 1);

/** @type {Conversion} */
const inch_to_mm = x => roundTo(Number(x) * 25.4, 1);
/** @type {Conversion} */
const mm_to_inch = x => roundTo(Number(x) / 25.4, 2);
/** @type {Conversion} */
const F_to_C = x => roundTo((Number(x) - 32) * (5 / 9), 1);
/** @type {Conversion} */
const C_to_F = x => roundTo(Number(x) * (9 / 5) + 32, 1);
/** @type {Conversion} */
const inHg_to_hPA = x => roundTo(Number(x) * 33.86, 1);
/** @type {Conversion} */
const hPA_to_inHg = x => roundTo(Number(x) * 0.02952998751, 2);
/** @type {Conversion} */
const mmHg_to_hPa = x => roundTo(Number(x) * 1.33322, 1);
/** @type {Conversion} */
const hPA_to_mmHg = x => roundTo(Number(x) * 0.750062, 1);
/** @type {Conversion} */
const kmh_to_ms = x => roundTo(Number(x) / 3.6, 1);
/** @type {Conversion} */
const ms_to_kmh = x => roundTo(Number(x) * 3.6, 1);
/** @type {Conversion} */
const kmh_to_mph = x => roundTo(Number(x) / 1.60934, 1);
/** @type {Conversion} */
const mph_to_kmh = x => roundTo(Number(x) * 1.60934, 1);
/** @type {Conversion} */
const kmh_to_knots = x => roundTo(Number(x) / 1.852, 1);
/** @type {Conversion} */
const knots_to_kmh = x => roundTo(Number(x) * 1.852, 1);
/** @type {Conversion} */
const kmh_to_fpm = x => roundTo(Number(x) * 54.681, 1);
/** @type {Conversion} */
const fpm_to_kmh = x => roundTo(Number(x) / 54.681, 1);
// W/m² and lux round-trip through the stored state (listener stores lux, display may be W/m²),
// so both directions keep 2 decimals: rounding the stored value to integer lux destroys
// low-light values, e.g. 0.05 W/m² -> 6 lx -> 0.0 W/m² (#281)
/** @type {Conversion} */
const lx_to_wm2 = x => roundTo(Number(x) / 126.7, 2);
/** @type {Conversion} */
const wm2_to_lx = x => roundTo(Number(x) * 126.7, 2);

module.exports = {
    roundTo,
    timestamp_convert,
    div10,
    dms_to_kmh,
    inch_to_mm,
    mm_to_inch,
    F_to_C,
    C_to_F,
    inHg_to_hPA,
    hPA_to_inHg,
    mmHg_to_hPa,
    hPA_to_mmHg,
    kmh_to_ms,
    ms_to_kmh,
    kmh_to_mph,
    mph_to_kmh,
    kmh_to_knots,
    knots_to_kmh,
    kmh_to_fpm,
    fpm_to_kmh,
    lx_to_wm2,
    wm2_to_lx,
};
