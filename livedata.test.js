'use strict';

const { expect } = require('chai');
const sinon = require('sinon');
const proxyquire = require('proxyquire');

const { DATAFIELDS } = require('./lib/constants');
const { FieldFilter } = require('./lib/fieldfilter');
const { parseLiveData, MAPPING } = require('./lib/livedata');

// GW2000A V3.3.2 with WS90 (#378)
const GW2000A = {
    common_list: [
        { id: '0x02', val: '8.8', unit: 'C' },
        { id: '0x07', val: '93%' },
        { id: '3', val: '8.8', unit: 'C' },
        { id: '5', val: '0.079 kPa' },
        { id: '0x03', val: '7.7', unit: 'C' },
        { id: '0x0B', val: '2.52 km/h' },
        { id: '0x0C', val: '3.60 km/h' },
        { id: '0x19', val: '12.24 km/h' },
        { id: '0x15', val: '0.00 W/m2' },
        { id: '0x17', val: '0' },
        { id: '0x0A', val: '96' },
        { id: '0x6D', val: '93' },
    ],
    piezoRain: [
        { id: 'srain_piezo', val: '1' },
        { id: '0x0D', val: '0.3 mm' },
        { id: '0x0E', val: '0.0 mm/Hr' },
        { id: '0x7D', val: '0.2 mm' },
        { id: '0x7C', val: '0.3 mm' },
        { id: '0x10', val: '0.3 mm' },
        { id: '0x11', val: '0.3 mm' },
        { id: '0x12', val: '0.3 mm' },
        { id: '0x13', val: '461.8 mm', battery: '5', voltage: '3.28', ws90cap_volt: '2.5', ws90_ver: '143' },
    ],
    wh25: [{ intemp: '20.5', unit: 'C', inhumi: '61%', abs: '1022.5 hPa', rel: '1031.1 hPa' }],
    debug: [{ heap: '83900', runtime: '8661592', usr_interval: '60', is_cnip: false }],
};

const EXPECTED = {
    'weather.current.outdoortemp': 8.8,
    'weather.current.outdoorhumidity': 93,
    'weather.current.feelsliketemp': 8.8,
    'weather.current.vpd': 0.79,
    'weather.current.dewpointtemp': 7.7,
    'weather.current.windspeed': 2.52,
    'weather.current.windgustspeed': 3.6,
    'weather.current.maxdailygust': 12.24,
    'weather.current.solarradiation': 0,
    'weather.current.uvi': 0,
    'weather.current.winddir': 96,
    'weather.current.winddir_avg10m': 93,
    'weather.current.startrain_piezo': 1,
    'weather.current.eventrain_piezo': 0.3,
    'weather.current.rain_piezo': 0,
    'weather.current.hourlyrain_piezo': 0.2,
    'weather.daily.last24hrain_piezo': 0.3,
    'weather.current.dailyrain_piezo': 0.3,
    'weather.current.weeklyrain_piezo': 0.3,
    'weather.current.monthlyrain_piezo': 0.3,
    'weather.current.yearlyrain_piezo': 461.8,
    'info.wh90batt': 3.28,
    'info.ws90cap_volt': 2.5,
    'info.ws90_ver': 143,
    'weather.current.indoortemp': 20.5,
    'weather.current.indoorhumidity': 61,
    'weather.current.pressureabs': 1022.5,
    'weather.current.pressurerel': 1031.1,
    'info.heap': 83900,
    'info.runtime': 8661592,
};

function createAdapter(config = {}) {
    const log = { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() };
    return {
        log,
        setStates: sinon.stub(),
        getObject: sinon.stub(),
        fieldRegistry: { record: sinon.stub() },
        fieldFilter: new FieldFilter(config),
        watchdog: { feed: sinon.stub() },
    };
}

function valueOf(livedata, key) {
    return parseLiveData(livedata).find(entry => entry.key === key);
}

describe('Gateway live data (#378)', () => {
    it('maps to existing datapoints only', () => {
        for (const { id } of Object.values(MAPPING)) {
            expect(
                DATAFIELDS.some(def => def.id === id && def.channels?.length),
                id,
            ).to.equal(true);
        }
    });

    it('converts imperial and other units of the gateway', () => {
        const livedata = {
            common_list: [
                { id: '0x02', val: '50.0', unit: 'F' },
                { id: '0x0B', val: '10.00 mph' },
                { id: '0x0C', val: '10.00 m/s' },
                { id: '0x19', val: '10.00 knots' },
                { id: '0x15', val: '1.50 Klux' },
                { id: '5', val: '0.100 inHg' },
            ],
            rain: [
                { id: '0x0E', val: '0.10 in/Hr' },
                { id: '0x14', val: '2.00 in' },
            ],
            wh25: [{ intemp: '68.0', unit: 'F', inhumi: '40%', abs: '29.53 inHg', rel: '750.0 mmHg' }],
        };
        const values = Object.fromEntries(parseLiveData(livedata).map(({ datafield, value }) => [datafield, value]));
        expect(values).to.deep.equal({
            outdoortemp: 10,
            windspeed: 16.1,
            windgustspeed: 36,
            maxdailygust: 18.5,
            solarradiation: 1500,
            vpd: 3.4,
            rain: 2.5,
            totalrainin: 50.8,
            indoortemp: 20,
            indoorhumidity: 40,
            pressureabs: 999.9,
            pressurerel: 999.9,
        });
    });

    it('keeps negative values and skips missing values and unsupported units', () => {
        const livedata = {
            common_list: [
                { id: '0x02', val: '-5.3', unit: 'C' },
                { id: '0x07', val: '--%' },
                { id: '0x03', val: '--.-', unit: 'C' },
                { id: '0x0B', val: '3 BFT' },
            ],
        };
        expect(valueOf(livedata, 'common_list.0x02')?.value).to.equal(-5.3);
        expect(valueOf(livedata, 'common_list.0x07')?.value).to.equal(null);
        expect(valueOf(livedata, 'common_list.0x03')?.value).to.equal(null);
        expect(valueOf(livedata, 'common_list.0x0B')).to.include({
            value: null,
            problem: 'unit "BFT" is not supported',
        });
    });

    it('lists sensors with channels as unknown keys', () => {
        const livedata = { ch_soil: [{ channel: '2', name: 'Garden', battery: '4', humidity: '35%' }] };
        expect(parseLiveData(livedata).map(({ key, target }) => ({ key, target }))).to.deep.equal([
            { key: 'ch_soil.2.battery', target: null },
            { key: 'ch_soil.2.humidity', target: null },
        ]);
    });

    it('uses the voltage as WS90 battery only together with the WS90 version', () => {
        const livedata = { piezoRain: [{ id: '0x13', val: '1.0 mm', voltage: '3.1' }] };
        expect(valueOf(livedata, 'piezoRain.voltage')?.target).to.equal(null);
    });

    it('ignores invalid responses', () => {
        for (const invalid of [null, 'text', [], {}, { common_list: null }, { common_list: [null, 'x'] }]) {
            expect(parseLiveData(invalid)).to.deep.equal([]);
        }
    });

    describe('Gateway', () => {
        /**
         * @param {(url: string) => Promise<{ body: string }>} respond answers by URL path
         */
        function createGateway(respond, adapter, readLiveData) {
            const got = sinon.stub().callsFake(url => respond(url.pathname));
            const Gateway = proxyquire('./lib/gateway', { '@esm2cjs/got': { default: got } });
            return { gateway: new Gateway('192.168.1.50', adapter, readLiveData), got };
        }

        it('writes the values of a GW2000A with WS90', async () => {
            const adapter = createAdapter();
            const { gateway } = createGateway(async () => ({ body: JSON.stringify(GW2000A) }), adapter, true);
            await gateway.fetchLiveData();

            expect(adapter.setStates).to.have.been.calledOnce;
            expect(adapter.setStates.firstCall.args[1]).to.deep.equal(EXPECTED);
            expect(adapter.watchdog.feed).to.have.been.calledOnceWithExactly('gateway');

            const unmapped = adapter.fieldRegistry.record
                .getCalls()
                .filter(call => !call.args[2].datafield && !call.args[2].protocolKey)
                .map(call => call.args[1]);
            expect(unmapped).to.deep.equal([]);
        });

        it('respects the field settings', () => {
            const adapter = createAdapter({
                field_table: [{ enabled: false, source: 'gateway', key: 'common_list.0x02' }],
            });
            const { gateway } = createGateway(async () => ({ body: '' }), adapter, true);
            gateway.updateLiveData(GW2000A);
            const states = adapter.setStates.firstCall.args[1];
            expect(states).to.not.have.property('weather.current.outdoortemp');
            expect(states).to.have.property('weather.current.outdoorhumidity', 93);
        });

        it('only requests the live data if it is switched on', () => {
            const respond = () => Promise.reject(new Error('offline'));
            const paths = got => got.getCalls().map(call => call.args[0].pathname);

            const off = createGateway(respond, createAdapter(), false);
            off.gateway.run();
            expect(paths(off.got)).to.deep.equal(['/get_iot_device_list']);

            const on = createGateway(respond, createAdapter(), true);
            on.gateway.run();
            expect(paths(on.got)).to.deep.equal(['/get_livedata_info', '/get_iot_device_list']);
        });

        it('does not count as data if the live data fails', async () => {
            const adapter = createAdapter();
            const { gateway } = createGateway(
                async path => ({ body: path === '/get_livedata_info' ? '<html>404</html>' : '{"command":[]}' }),
                adapter,
                true,
            );
            gateway.run();
            await new Promise(resolve => setImmediate(resolve));
            expect(adapter.watchdog.feed).to.not.have.been.called;
            expect(adapter.setStates).to.not.have.been.called;
            expect(adapter.log.info).to.have.been.calledOnce;
        });
    });
});
