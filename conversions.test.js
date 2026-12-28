'use strict';

const { expect } = require('chai');

const { lx_to_wm2, wm2_to_lx } = require('./lib/conversions');
const { DATAFIELDS } = require('./lib/constants');

/**
 * Returns the DATAFIELDS entry with the given id or fails the test.
 *
 * @param {string} id Datapoint ID
 */
function fieldById(id) {
    const definition = DATAFIELDS.find(field => field.id === id);
    if (!definition) {
        throw new Error(`DATAFIELDS entry ${id} not found`);
    }
    return definition;
}

// The listener stores solar radiation in lux, while the display unit may be W/m².
// Rounding the stored value to integer lux used to destroy low-light values:
// 0.05 W/m² became 6 lx, which displayed as 0.0 W/m² again (#281).
describe('solar radiation conversions (lx <-> W/m²)', () => {
    it('keeps two decimals when storing W/m² as lux', () => {
        expect(wm2_to_lx('0.05')).to.equal(6.34);
        expect(wm2_to_lx(386.9)).to.equal(49020.23);
    });

    it('preserves low-light values through the store/display round trip (#281)', () => {
        // dusk value as reported in #281: the station sends 0.05 W/m²
        const stored = wm2_to_lx('0.05');
        expect(stored).to.not.equal(6); // no longer quantized to integer lux
        expect(lx_to_wm2(stored)).to.equal(0.05);
    });

    it('preserves daylight values through the store/display round trip (#281)', () => {
        // midday value as reported in #281
        expect(lx_to_wm2(wm2_to_lx(386.9))).to.equal(386.9);
    });

    for (const wm2 of [0.02, 0.05, 0.1, 1, 12.5, 386.9, 1000]) {
        it(`round trips ${wm2} W/m² losslessly`, () => {
            expect(lx_to_wm2(wm2_to_lx(wm2))).to.equal(wm2);
        });
    }

    it('still displays 126.7 lx as 1 W/m²', () => {
        expect(lx_to_wm2(126.7)).to.equal(1);
    });

    it('keeps the listener and display conversions of solarradiation symmetric', () => {
        const definition = fieldById('solarradiation');

        expect(definition.listener_conversion).to.equal(wm2_to_lx);
        expect(definition.unit_config).to.equal('unit_solar');
    });
});
