'use strict';

const { expect } = require('chai');
const sinon = require('sinon');
const proxyquire = require('proxyquire');

const { FieldFilter } = require('./lib/fieldfilter');
const { parseSensorInfo } = require('./lib/sensorinfo');

const unused = { id: 'FFFFFFFF', batt: '9', rssi: '--', signal: '--', idst: '1' };
// shortened pages of a GW2000A V3.3.2 with WS90 (#378)
const PAGES = [
    [
        { ...unused, img: 'wh85', type: '49', name: 'Wind & Rain' },
        {
            img: 'wh90',
            type: '48',
            name: 'Temp & Humidity & Solar & Wind & Rain',
            version: '143',
            id: '7102',
            batt: '5',
            rssi: '-56',
            signal: '4',
            idst: '1',
        },
        { ...unused, img: 'wh25', type: '4', name: 'Temp & Humidity & Pressure', id: 'FFFFFFFE', idst: '0' },
    ],
    [{ ...unused, img: 'wh55', type: '27', name: 'Leak CH1' }],
];

const WS90_STATES = {
    'weather.info.wh90.battery_level': 5,
    'weather.info.wh90.signal': 4,
    'weather.info.wh90.signal_rssi': -56,
};

function statesOf(sensors) {
    return Object.fromEntries(parseSensorInfo(sensors).map(({ target, value }) => [target, value]));
}

describe('Gateway sensor information (#378)', () => {
    afterEach(() => sinon.restore());

    it('only lists registered sensors', () => {
        expect(statesOf(PAGES.flat())).to.deep.equal(WS90_STATES);
    });

    it('separates channels and sensors that only report a low battery', () => {
        const common = { rssi: '-70', signal: '3', idst: '1' };
        const states = statesOf([
            { ...common, img: 'wh31', type: '7', name: 'Temp & Humidity CH2', id: 'A1', batt: '1' },
            { ...common, img: 'wh31', type: '8', name: 'Temp & Humidity CH3', id: 'A2', batt: '0' },
            { ...common, img: 'wh51', type: '61', name: 'Soil moisture CH12', id: 'B1', batt: '1' },
        ]);
        expect(states).to.include({
            'weather.info.wh31.2.battery_low': true,
            'weather.info.wh31.3.battery_low': false,
            'weather.info.wh51.12.battery_level': 1,
        });
        expect(states).to.not.have.property('weather.info.wh51.12.battery_low');
    });

    it('has no value for placeholders', () => {
        const states = statesOf([
            { img: 'wh57', type: '26', name: 'Lightning', id: 'C1', batt: '9', rssi: '--', signal: '0' },
        ]);
        expect(states).to.deep.equal({
            'weather.info.wh57.battery_level': null,
            'weather.info.wh57.signal': 0,
            'weather.info.wh57.signal_rssi': null,
        });
    });

    it('ignores invalid responses', () => {
        for (const invalid of [null, 'text', {}, [], [null, 'x', {}]]) {
            expect(parseSensorInfo(invalid)).to.deep.equal([]);
        }
    });

    describe('Gateway', () => {
        /**
         * @param {(page: number) => unknown} respond content of a page, may throw
         * @param {object} [config] adapter config
         */
        function createGateway(respond, config = {}) {
            const adapter = {
                log: { debug: sinon.stub(), info: sinon.stub() },
                setStates: sinon.stub(),
                fieldFilter: new FieldFilter(config),
            };
            const got = sinon
                .stub()
                .callsFake(async url => ({ body: JSON.stringify(respond(Number(url.searchParams.get('page')))) }));
            const Gateway = proxyquire('./lib/gateway', { '@esm2cjs/got': { default: got } });
            return { gateway: new Gateway('192.168.1.50', adapter, true), adapter, got };
        }

        it('reads pages until the last one is repeated', async () => {
            const { gateway, adapter, got } = createGateway(page => PAGES[Math.min(page, PAGES.length) - 1]);
            await gateway.fetchSensorInfo();
            expect(got).to.have.been.calledThrice;
            expect(adapter.setStates).to.have.been.calledOnce;
            expect(adapter.setStates.firstCall.args[1]).to.deep.equal(WS90_STATES);
        });

        it('keeps the pages received before an error', async () => {
            const { gateway, adapter } = createGateway(page => {
                if (page > 1) {
                    throw new Error('404');
                }
                return PAGES[0];
            });
            await gateway.fetchSensorInfo();
            expect(adapter.setStates.firstCall.args[1]).to.deep.equal(WS90_STATES);
            expect(adapter.log.info).to.not.have.been.called;
        });

        it('reports an error of the first page', async () => {
            const { gateway, adapter } = createGateway(() => {
                throw new Error('offline');
            });
            await gateway.fetchSensorInfo();
            expect(adapter.setStates).to.not.have.been.called;
            expect(adapter.log.info).to.have.been.calledOnce;
        });

        it('asks again after 5 minutes only', async () => {
            const clock = sinon.useFakeTimers({ now: 1e12, toFake: ['Date'] });
            const { gateway, got } = createGateway(() => []);
            await gateway.fetchSensorInfo();
            clock.tick(4 * 60 * 1000);
            await gateway.fetchSensorInfo();
            expect(got).to.have.been.calledOnce;
            clock.tick(60 * 1000);
            await gateway.fetchSensorInfo();
            expect(got).to.have.been.calledTwice;
            clock.restore();
        });

        it('follows the switch of the channel group', async () => {
            const { gateway, adapter } = createGateway(() => PAGES[0], { fields_sensorinfo: false });
            await gateway.fetchSensorInfo();
            expect(adapter.setStates.firstCall.args[1]).to.deep.equal({});
        });
    });
});
