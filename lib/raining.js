'use strict';

const { DATAFIELDS } = require('./constants');

const RAINING_ID = 'weather.current.raining';

// rain gauge and piezo sensor (e.g. WS90): stations may report one or both
const RATE_FIELDS = ['rain', 'rain_piezo'].map(id => ({
    target: `weather.current.${id}`,
    max: DATAFIELDS.find(def => def.id === id)?.max ?? Infinity,
}));

/**
 * Decides from the current rain rates whether it is raining.
 *
 * @param {Record<string, unknown>} values received values by state ID, rain rates in mm/h
 * @param {unknown} threshold rate in mm/h that has to be exceeded, invalid values count as 0
 * @returns {boolean | null} null if the values contain no valid current rain rate
 */
function isRaining(values, threshold) {
    const rates = RATE_FIELDS.filter(({ target }) => values[target] != null)
        .map(({ target, max }) => ({ rate: parseFloat(String(values[target])), max }))
        // the same values are rejected for the rain rate itself
        .filter(({ rate, max }) => rate >= 0 && rate <= max)
        .map(({ rate }) => rate);
    if (!rates.length) {
        return null;
    }
    const limit = Number(threshold);
    return Math.max(...rates) > (limit > 0 ? limit : 0);
}

module.exports = { isRaining, RAINING_ID };
