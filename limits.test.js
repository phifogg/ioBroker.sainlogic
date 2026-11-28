'use strict';

const { expect } = require('chai');
const sinon = require('sinon');
const proxyquire = require('proxyquire');

const { DATAFIELDS } = require('./lib/constants');
const Scheduler = require('./lib/scheduler');

// Frames recorded from an EasyWeatherV1.7.6 station (2026-11-28)
const FRAME_GET_CURRENT =
    'ffff0b0050040100f502fffa03ffe804fffa05fffa062307580825eb0925eb0a012f0b00060c000a0e00000000100000001c1100000248120000058e1300002971140000ea6015000021e816000917008d75';
// absolute maxima: solarradiation 0x002dc6c0 (300000 lx), UVraw 0xffff, uvi 15
const FRAME_GET_MAX =
    'ffff0b00450501013c02018d0301010501b7064007630827a70927a70b008a0c00d10e000005e8100000051f110000074a1200000dfb1300004edb15002dc6c016ffff170f4dea';

/**
 * Returns the DATAFIELDS entry with the given id or fails the test.
 *
 * @param {string} id Datapoint ID
 */
function fieldById(id) {
    const definition = DATAFIELDS.find(df => df.id === id);
    if (!definition) {
        throw new Error(`DATAFIELDS entry ${id} not found`);
    }
    return definition;
}

function createLog() {
    return { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() };
}

/**
 * Feeds a recorded station frame through the scheduler and returns the values passed to setStates.
 *
 * @param {string} configVariable scheduler command to activate
 * @param {string} hex recorded frame
 */
function parseFrame(configVariable, hex) {
    const adapter = { log: createLog(), setInterval: sinon.stub(), setStates: sinon.stub() };
    const scheduler = new Scheduler(
        { ws_address: '127.0.0.1', ws_port: 45000, ws_freq: 15, [configVariable]: true },
        adapter,
    );
    scheduler.fwClient.destroy = sinon.stub();
    scheduler.parse_response(Buffer.from(hex, 'hex'));
    expect(adapter.setStates).to.have.been.calledOnce;
    return adapter.setStates.firstCall.args[1];
}

function createSainlogicInstance(config = {}) {
    class MockAdapter {
        constructor(options) {
            this.config = {
                unit_rain: 'mm',
                unit_temperature: '°C',
                unit_pressure: 'hPa',
                unit_windspeed: 'km/h',
                unit_solar: 'lx',
                ...config,
            };
            this.log = createLog();
            Object.assign(this, options);
        }
        on() {}
    }
    const createAdapter = proxyquire.noCallThru().load('./main', {
        '@iobroker/adapter-core': { Adapter: MockAdapter },
    });
    const adapter = createAdapter({ name: 'sainlogic' });
    adapter.getObjectAsync = sinon.stub().resolves(null);
    adapter.setObjectNotExistsAsync = sinon.stub().resolves();
    adapter.extendObjectAsync = sinon.stub().resolves();
    adapter.setStateAsync = sinon.stub().resolves();
    return adapter;
}

describe('Scheduler binary frames', () => {
    it('parses a recorded Get Current Data frame', () => {
        const values = parseFrame('ws_getcurrent', FRAME_GET_CURRENT);

        expect(values).to.include({
            'weather.current.indoortemp': 24.5,
            'weather.current.outdoortemp': -0.6,
            'weather.current.indoorhumidity': 35,
            'weather.current.outdoorhumidity': 88,
            'weather.current.pressurerel': 970.7,
            'weather.current.winddir': 303,
            'weather.current.windspeed': 2.2,
            'weather.current.windgustspeed': 3.6,
            'weather.current.dailyrain': 2.8,
            'weather.current.yearlyrain': 1060.9,
            'weather.current.solarradiation': 868,
            'weather.current.UVraw': 9,
            'weather.current.uvi': 0,
        });
    });

    it('skips "no value" placeholders (all bits set) reported by the station', () => {
        const values = parseFrame('ws_getmax', FRAME_GET_MAX);

        expect(values).to.not.have.property('weather.maxvalues.absolut.UVraw');
        expect(values['weather.maxvalues.absolut.dailyrain']).to.equal(131.1);
    });
});

describe('Value limits', () => {
    it('rejects the saturated solar radiation maximum of 300000 lx', async () => {
        const adapter = createSainlogicInstance();
        await adapter.verify_datapoint(
            'weather.maxvalues.absolut.solarradiation',
            adapter,
            fieldById('solarradiation'),
            'Solar',
            300000,
        );

        expect(adapter.setStateAsync).to.not.have.been.called;
        expect(adapter.log.warn).to.have.been.calledWithMatch('greater than max 200000');
    });

    it('rejects implausible raw UV values', async () => {
        const adapter = createSainlogicInstance();
        await adapter.verify_datapoint('weather.current.UVraw', adapter, fieldById('UVraw'), 'UV', 65534);

        expect(adapter.setStateAsync).to.not.have.been.called;
    });

    it('checks limits in the configured display unit (°F)', async () => {
        const adapter = createSainlogicInstance({ unit_temperature: '°F' });
        // 95 °F = 35 °C, previously rejected because it was compared against max 80 (°C)
        await adapter.verify_datapoint('weather.current.outdoortemp', adapter, fieldById('outdoortemp'), 'Temp', 95);

        expect(adapter.setStateAsync).to.have.been.calledOnceWith('weather.current.outdoortemp', {
            val: 95,
            ack: true,
        });
        const common = adapter.setObjectNotExistsAsync.firstCall.args[1].common;
        expect(common).to.include({ unit: '°F', min: -40, max: 176 });
    });

    it('checks limits in the configured display unit (fpm)', async () => {
        const adapter = createSainlogicInstance({ unit_windspeed: 'fpm' });
        // 2000 fpm ≈ 36.6 km/h
        await adapter.verify_datapoint('weather.current.windspeed', adapter, fieldById('windspeed'), 'Wind', 2000);

        expect(adapter.setStateAsync).to.have.been.calledOnce;
    });

    it('converts limits together with the unit of idle datapoints at startup', async () => {
        const adapter = createSainlogicInstance({ unit_temperature: '°F' });
        adapter.getStateAsync = sinon.stub().resolves({ val: 35, ack: true });
        const obj = {
            _id: 'sainlogic.0.weather.maxvalues.absolut.outdoortemp',
            type: 'state',
            common: { unit: '°C', min: -40, max: 80 },
        };

        await adapter.checkUnit(fieldById('outdoortemp'), obj, true);

        expect(adapter.extendObjectAsync.firstCall.args[1].common).to.include({ unit: '°F', min: -40, max: 176 });
        expect(adapter.setStateAsync).to.have.been.calledOnceWith(obj._id, { val: 95, ack: true });
    });

    it('updates outdated limits of existing datapoints', async () => {
        const adapter = createSainlogicInstance();
        adapter.getObjectAsync = sinon.stub().resolves({
            _id: 'weather.current.solarradiation',
            type: 'state',
            common: { unit: 'lx', write: false, min: 0, max: 300000 },
        });

        await adapter.verify_datapoint(
            'weather.current.solarradiation',
            adapter,
            fieldById('solarradiation'),
            'Solar',
            868,
        );

        expect(adapter.extendObjectAsync).to.have.been.calledOnceWith('weather.current.solarradiation', {
            common: { max: 200000 },
        });
        expect(adapter.setStateAsync).to.have.been.calledOnce;
    });

    it('defines limits for rain, VPD and UV fields', () => {
        expect(fieldById('UVraw').max).to.equal(20000);
        expect(fieldById('solarradiation').max).to.equal(200000);
        expect(fieldById('last24hrain').max).to.equal(1500);
        expect(fieldById('yearlyrain_piezo').max).to.equal(20000);
        expect(fieldById('vpd').max).to.equal(100);
        expect(fieldById('totalrainin').max).to.equal(100000);
    });
});
