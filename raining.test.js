'use strict';

const { expect } = require('chai');

const { isRaining } = require('./lib/raining');

const RAIN = 'weather.current.rain';
const PIEZO = 'weather.current.rain_piezo';

describe('raining', () => {
    it('counts any rain by default', () => {
        for (const threshold of [0, undefined, null, '', 'abc', -1]) {
            expect(isRaining({ [RAIN]: 0.1 }, threshold)).to.equal(true);
            expect(isRaining({ [RAIN]: 0 }, threshold)).to.equal(false);
        }
    });

    it('has to exceed the threshold', () => {
        expect(isRaining({ [RAIN]: 1 }, 1)).to.equal(false);
        expect(isRaining({ [RAIN]: '1.1' }, '1')).to.equal(true);
    });

    it('uses the higher rate of rain gauge and piezo sensor', () => {
        expect(isRaining({ [RAIN]: 0, [PIEZO]: 0.5 }, 0)).to.equal(true);
        expect(isRaining({ [PIEZO]: 0 }, 0)).to.equal(false);
    });

    it('decides nothing without a valid current rain rate', () => {
        expect(isRaining({}, 0)).to.equal(null);
        expect(isRaining({ 'weather.maxvalues.daily.rain': 5, 'weather.current.dailyrain': 5 }, 0)).to.equal(null);
        for (const rate of [-9999, 'abc', '', NaN, 99999]) {
            expect(isRaining({ [RAIN]: rate }, 0)).to.equal(null);
        }
    });
});
