'use strict';

const { expect } = require('chai');
const sinon = require('sinon');
const proxyquire = require('proxyquire');

const { PROT_WU, PROT_EW, DATAFIELDS, COMMANDS } = require('./lib/constants');
const Listener = require('./lib/listener');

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

function createMockAdapter(configOverrides = {}) {
    return {
        config: {
            unit_rain: 'mm',
            unit_temperature: '°C',
            unit_pressure: 'hPa',
            unit_windspeed: 'km/h',
            unit_solar: 'lx',
            ...configOverrides,
        },
        log: {
            debug: sinon.stub(),
            info: sinon.stub(),
            warn: sinon.stub(),
            error: sinon.stub(),
        },
        on: sinon.stub(),
        setInterval: sinon.stub(),
        clearInterval: sinon.stub(),
        setStates: sinon.stub(),
        verify_datapoint: sinon.stub().resolves(),
        getObject: sinon.stub(),
        setObjectNotExists: sinon.stub(),
        setStateAsync: sinon.stub().resolves(),
    };
}

describe('ioBroker.sainlogic', () => {
    afterEach(() => {
        sinon.restore();
    });

    describe('constants integrity', () => {
        it('maps every parsed COMMANDS field to a DATAFIELDS scheduler entry', () => {
            const schedulerFields = new Set(DATAFIELDS.filter(df => df.scheduler).map(df => df.scheduler));
            const missing = [];

            for (const cmd of COMMANDS) {
                if (!cmd.configurable || !cmd.parser) {
                    continue;
                }
                /** @type {any} */
                let node = cmd.parser;
                while (node) {
                    if (node.varName && !schedulerFields.has(node.varName)) {
                        missing.push(`${cmd.name}.${node.varName}`);
                    }
                    node = node.next;
                }
            }

            expect(missing).to.deep.equal([]);
        });

        it('has valid regexes for wunderground and ecowitt fields', () => {
            for (const df of DATAFIELDS) {
                const { wunderground, ecowitt } = df;
                if (wunderground) {
                    expect(() => new RegExp(wunderground)).to.not.throw();
                }
                if (ecowitt) {
                    expect(() => new RegExp(ecowitt)).to.not.throw();
                }
            }
        });

        it('uses correct units for depth_ch (mm) and ldsbatt (V)', () => {
            const depth = fieldById('depth_ch');
            const ldsbatt = fieldById('ldsbatt');

            expect(depth.unit).to.equal('mm');
            expect(ldsbatt.unit).to.equal('V');
            expect(ldsbatt.role).to.equal('value.voltage');
        });

        it('converts rain accurately between inches and mm', () => {
            const dailyrain = fieldById('dailyrain');
            const inUnit = dailyrain.units?.find(u => u.display_name === 'in');
            if (!inUnit) {
                throw new Error('dailyrain has no "in" unit');
            }
            expect(dailyrain.listener_conversion?.('1')).to.equal(25.4);
            expect(inUnit.display_conversion?.(25.4)).to.equal(1);
            expect(inUnit.display_conversion?.(1)).to.equal(0.04);
            expect(inUnit.main_unit_conversion?.(1)).to.equal(25.4);
        });
    });

    describe('Listener', () => {
        it('extracts and converts Wunderground values including multi-digit channels', () => {
            const adapter = createMockAdapter();
            const listener = new Listener('', 45000, '/update', PROT_WU, '', adapter);

            const extracted = listener.extract_values({
                tempf: '68',
                temp2f: '50',
                dailyrainin: '1',
                soilmoisture12: '42',
                soilad12: '210',
                wn20batt: '1.5',
                last_listener_update: '{"tempf":"68"}',
            });

            expect(extracted['weather.current.outdoortemp']).to.equal(20);
            expect(extracted['weather.current.2.outdoortemp']).to.equal(10);
            expect(extracted['weather.current.dailyrain']).to.equal(25.4);
            expect(extracted['weather.current.12.soilmoisture']).to.equal('42');
            expect(extracted['weather.current.12.soilad']).to.equal('210');
            expect(extracted['weather.info.wn20batt']).to.equal('1.5');
            expect(extracted['info.last_listener_update']).to.equal('{"tempf":"68"}');
        });

        it('skips -9999 values reported for sensors that are not connected (#171)', () => {
            const adapter = createMockAdapter();
            const listener = new Listener('', 45000, '/update', PROT_WU, '', adapter);

            const extracted = listener.extract_values({
                tempf: '-9999',
                winddir: '-9999',
                windspeedmph: '-9999.0',
                indoortempf: '77.00',
                temp2f: '-99.5',
            });

            expect(extracted).to.not.have.property('weather.current.outdoortemp');
            expect(extracted).to.not.have.property('weather.current.winddir');
            expect(extracted).to.not.have.property('weather.current.windspeed');
            expect(extracted['weather.current.indoortemp']).to.equal(25);
            expect(extracted).to.have.property('weather.current.2.outdoortemp');
        });

        it('extracts Ecowitt values including WH52 soil EC fields', () => {
            const adapter = createMockAdapter();
            const listener = new Listener('', 45000, '/data/report', PROT_EW, '', adapter);

            const extracted = listener.extract_values({
                stationtype: 'GW1100A_V2.2.3',
                tempinf: '77',
                humidityin: '55',
                soil_ec_temp3: '59',
                soil_ec3: '320',
                soil_ec_hum3: '38',
            });

            expect(extracted['info.softwaretype']).to.equal('GW1100A_V2.2.3');
            expect(extracted['weather.current.indoortemp']).to.equal(25);
            expect(extracted['weather.current.indoorhumidity']).to.equal('55');
            expect(extracted['weather.current.3.soil_ec_temp']).to.equal(15);
            expect(extracted['weather.current.3.soil_ec']).to.equal('320');
            expect(extracted['weather.current.3.soil_ec_hum']).to.equal('38');
        });

        it('keeps winddir and its 10 minute average apart (#291)', () => {
            for (const protocol of [PROT_WU, PROT_EW]) {
                const listener = new Listener('', 45000, '/update', protocol, '', createMockAdapter());
                const extracted = listener.extract_values({ winddir: '28', winddir_avg10m: '38' });

                expect(extracted['weather.current.winddir']).to.equal('28');
                expect(extracted['weather.current.winddir_avg10m']).to.equal('38');
            }
        });

        it('extracts WN38, WN35 and WH57 values (#291)', () => {
            for (const protocol of [PROT_WU, PROT_EW]) {
                const listener = new Listener('', 45000, '/update', protocol, '', createMockAdapter());
                const extracted = listener.extract_values({
                    bgt: '46.04',
                    wbgt: '45.14',
                    bgtbatt: '1.70',
                    leafwetness_ch1: '10',
                    leafwetness_ch2: '20',
                    leaf_batt1: '1.5',
                    leaf_batt2: '1.6',
                    wh57batt: '5',
                });

                expect(extracted).to.deep.equal({
                    'weather.current.bgt': 7.8,
                    'weather.current.wbgt': 7.3,
                    'weather.info.bgtbatt': '1.70',
                    'weather.current.1.leafwetness': '10',
                    'weather.current.2.leafwetness': '20',
                    'weather.info.1.leaf_batt': '1.5',
                    'weather.info.2.leaf_batt': '1.6',
                    'weather.info.wh57batt': '5',
                });
            }
        });

        it('keeps the state of leaf wetness without channel number', () => {
            const listener = new Listener('', 45000, '/update', PROT_WU, '', createMockAdapter());
            const extracted = listener.extract_values({ leafwetness: '10', leafwetness2: '20' });

            expect(extracted).to.deep.equal({
                'weather.current.leafwetness': '10',
                'weather.current.2.leafwetness': '20',
            });
        });

        it('forwards without leaking last_listener_update and handles invalid forward URLs safely', () => {
            const gotStub = sinon.stub().resolves({ requestUrl: 'https://example.com', body: 'ok' });
            const ProxyListener = proxyquire('./lib/listener', {
                '@esm2cjs/got': { default: gotStub },
            });
            const adapter = createMockAdapter();

            const listener = new ProxyListener('', 45000, '/update', PROT_WU, 'https://example.com/update?', adapter);
            const params = { tempf: '68' };
            listener.forwardRequest({ searchParams: params, method: 'GET' });

            expect(gotStub).to.have.been.calledOnce;
            expect(gotStub.firstCall.args[1].searchParams).to.not.have.property('last_listener_update');

            const badListener = new ProxyListener('', 45000, '/update', PROT_WU, 'not a valid url', adapter);
            expect(() => badListener.forwardRequest({ searchParams: params, method: 'GET' })).to.not.throw();
            expect(adapter.log.error).to.have.been.calledOnce;
        });
    });

    describe('Scheduler', () => {
        it('does not invoke Gateway when gw_address is undefined or empty', () => {
            const gatewaySpy = sinon.spy();
            const ProxyScheduler = proxyquire('./lib/scheduler', {
                './gateway': gatewaySpy,
            });
            const adapter = createMockAdapter();

            const scheduler = new ProxyScheduler(
                {
                    ws_address: '',
                    ws_port: 45000,
                    ws_freq: 15,
                    // gw_address intentionally omitted (undefined)
                },
                adapter,
            );

            scheduler.getUpdateFromWS();
            expect(gatewaySpy).to.not.have.been.called;
        });

        it('starts the connection timeout only when connecting to a station', () => {
            const Scheduler = require('./lib/scheduler');
            const create = ws_address => {
                const scheduler = new Scheduler(
                    { ws_address, ws_port: 45000, ws_freq: 15, ws_getcurrent: true },
                    createMockAdapter(),
                );
                sinon.stub(scheduler.fwClient, 'connect');
                return scheduler;
            };

            const idle = create('');
            expect(idle.fwClient.timeout).to.not.be.ok;
            idle.getUpdateFromWS();
            expect(idle.fwClient.timeout).to.not.be.ok;

            const polling = create('192.168.1.50');
            polling.getUpdateFromWS();
            expect(polling.fwClient.timeout).to.equal(10000);
            polling.fwClient.destroy();
        });

        it('handles empty activeCalls cleanly in client_connect', () => {
            const Scheduler = require('./lib/scheduler');
            const adapter = createMockAdapter();
            const scheduler = new Scheduler({ ws_address: '', ws_port: 45000, ws_freq: 15 }, adapter);
            scheduler.fwClient.destroy = sinon.stub();

            expect(() => scheduler.client_connect()).to.not.throw();
            expect(adapter.log.warn).to.have.been.calledOnce;
            expect(scheduler.fwClient.destroy).to.have.been.calledOnce;
        });

        it('converts scheduler timestamps and scaled values in updateIODataStore', () => {
            const Scheduler = require('./lib/scheduler');
            const adapter = createMockAdapter();
            const scheduler = new Scheduler({ ws_address: '', ws_port: 45000, ws_freq: 15 }, adapter);

            scheduler.updateIODataStore('weather.maxvalues.daily', {
                outdoortemp: 235,
                uvi_time: (14 << 8) | 5,
            });

            expect(adapter.setStates).to.have.been.calledOnce;
            const values = adapter.setStates.firstCall.args[1];
            expect(values['weather.maxvalues.daily.outdoortemp']).to.equal(23.5);
            expect(values['weather.maxvalues.daily.uvi_time']).to.equal('14:05');
        });
    });

    describe('Gateway', () => {
        it('does not attach stateChange listeners inside run() and passes converted values', () => {
            const gotStub = sinon.stub().rejects(new Error('offline'));
            const ProxyGateway = proxyquire('./lib/gateway', {
                '@esm2cjs/got': { default: gotStub },
            });
            const adapter = createMockAdapter();
            const gw = new ProxyGateway('192.168.1.50', adapter);

            gw.run();
            expect(adapter.on).to.not.have.been.called;

            const fakeField = {
                id: 'water_temp',
                type: 'number',
                gateway: 'water_temp',
                gateway_conversion: x => Number(x) + 1,
            };
            const origFind = gw.findDataFieldByID.bind(gw);
            sinon.stub(gw, 'findDataFieldByID').callsFake(id => (id === 'water_temp' ? fakeField : origFind(id)));

            gw.updateIODataStore('gateway.1', [{ water_temp: 19 }]);
            expect(adapter.verify_datapoint).to.have.been.calledOnce;
            expect(adapter.verify_datapoint.firstCall.args[4]).to.equal(20);
        });
    });

    describe('Sainlogic adapter helpers', () => {
        function createSainlogicInstance(configOverrides = {}) {
            const mock = createMockAdapter(configOverrides);
            class MockAdapter {
                constructor(options) {
                    this.config = mock.config;
                    this.log = mock.log;
                    Object.assign(this, options);
                }
                on() {}
            }
            const createAdapter = proxyquire.noCallThru().load('./main', {
                '@iobroker/adapter-core': { Adapter: MockAdapter },
            });
            return createAdapter({ name: 'sainlogic' });
        }

        it('skips unknown attributes in setStates without throwing and computes windheading', () => {
            const adapter = createSainlogicInstance();
            adapter.setStateAsync = sinon.stub().resolves();
            const verifyStub = sinon.stub(adapter, 'verify_datapoint').resolves();

            expect(() =>
                adapter.setStates(new Date('2026-01-01T00:00:00Z'), {
                    'weather.current.unknown_field': 123,
                    'weather.current.winddir': 90,
                }),
            ).to.not.throw();

            expect(adapter.log.warn).to.have.been.calledOnce;
            expect(verifyStub).to.have.been.calledTwice;
            expect(verifyStub.firstCall.args[0]).to.equal('weather.current.winddir');
            expect(verifyStub.secondCall.args[0]).to.equal('weather.current.windheading');
            expect(verifyStub.secondCall.args[4]).to.equal('O');
        });

        it('writes weather.current.raining from the unconverted rain rate (#92)', () => {
            const adapter = createSainlogicInstance({ unit_rain: 'in', rain_threshold: 1 });
            adapter.setStateAsync = sinon.stub().resolves();
            const verifyStub = sinon.stub(adapter, 'verify_datapoint').resolves();
            const written = () =>
                verifyStub.args.filter(args => args[0] === 'weather.current.raining').map(args => args[4]);

            // 2 mm/h are only 0.08 in/h
            adapter.setStates(new Date(), { 'weather.current.rain': 2 });
            adapter.setStates(new Date(), { 'weather.current.rain': 0 });
            adapter.setStates(new Date(), { 'weather.maxvalues.daily.rain': 5, 'weather.current.temp': 5 });
            expect(written()).to.deep.equal([true, false]);
        });

        it('creates boolean states with a boolean default', async () => {
            const adapter = createSainlogicInstance();
            adapter.getObjectAsync = sinon.stub().resolves(null);
            adapter.setObjectNotExistsAsync = sinon.stub().resolves();
            adapter.setStateAsync = sinon.stub().resolves();

            await adapter.verify_datapoint('weather.current.raining', adapter, fieldById('raining'), 'Raining', true);

            const { common } = adapter.setObjectNotExistsAsync.firstCall.args[1];
            expect(common).to.include({ type: 'boolean', role: 'sensor.rain', def: false, write: false });
            expect(adapter.setStateAsync.firstCall.args[1]).to.deep.equal({ val: true, ack: true });
        });

        it('converts display units accurately in toDisplayUnit', () => {
            const adapter = createSainlogicInstance({
                unit_temperature: '°F',
                unit_rain: 'in',
                unit_pressure: 'inHg',
                unit_windspeed: 'mph',
                unit_solar: 'W/m2',
            });

            const tempDef = DATAFIELDS.find(df => df.id === 'outdoortemp');
            const rainDef = DATAFIELDS.find(df => df.id === 'dailyrain');
            const pressDef = DATAFIELDS.find(df => df.id === 'pressureabs');
            const windDef = DATAFIELDS.find(df => df.id === 'windspeed');
            const solarDef = DATAFIELDS.find(df => df.id === 'solarradiation');

            expect(adapter.toDisplayUnit(tempDef, 20)).to.equal(68);
            expect(adapter.toDisplayUnit(rainDef, 25.4)).to.equal(1);
            expect(adapter.toDisplayUnit(pressDef, 1000)).to.equal(29.53);
            expect(adapter.toDisplayUnit(windDef, 16.09)).to.equal(10);
            expect(adapter.toDisplayUnit(solarDef, 126.7)).to.equal(1);
        });

        it('resets the write flag of formerly writable datapoints', async () => {
            const adapter = createSainlogicInstance();
            adapter.getObjectAsync = sinon
                .stub()
                .resolves({ _id: 'gateway.1.water_action', type: 'state', common: { unit: '', write: true } });
            adapter.extendObjectAsync = sinon.stub().resolves();
            adapter.setStateAsync = sinon.stub().resolves();

            const waterActionDef = DATAFIELDS.find(df => df.id === 'water_action');
            await adapter.verify_datapoint('gateway.1.water_action', adapter, waterActionDef, 'water_action', 1);

            expect(adapter.extendObjectAsync).to.have.been.calledOnceWith('gateway.1.water_action', {
                common: { write: false },
            });
        });

        it('corrects fixed units of existing datapoints (depth_ch V -> mm)', async () => {
            const adapter = createSainlogicInstance();
            adapter.getObjectAsync = sinon
                .stub()
                .resolves({ _id: 'weather.current.1.depth_ch', type: 'state', common: { unit: 'V', write: false, min: 0, max: 5000 } });
            adapter.extendObjectAsync = sinon.stub().resolves();
            adapter.setStateAsync = sinon.stub().resolves();

            const depthDef = DATAFIELDS.find(df => df.id === 'depth_ch');
            await adapter.verify_datapoint('weather.current.1.depth_ch', adapter, depthDef, 'Distance', 1200);

            expect(adapter.extendObjectAsync).to.have.been.calledOnceWith('weather.current.1.depth_ch', {
                common: { unit: 'mm' },
            });
        });

        it('leaves matching metadata of existing datapoints untouched', async () => {
            const adapter = createSainlogicInstance();
            const battLimits = fieldById('ldsbatt');
            adapter.getObjectAsync = sinon
                .stub()
                .resolves({
                _id: 'weather.current.1.ldsbatt',
                type: 'state',
                common: { unit: 'V', write: false, min: battLimits.min, max: battLimits.max },
            });
            adapter.extendObjectAsync = sinon.stub().resolves();
            adapter.setStateAsync = sinon.stub().resolves();

            const battDef = DATAFIELDS.find(df => df.id === 'ldsbatt');
            await adapter.verify_datapoint('weather.current.1.ldsbatt', adapter, battDef, 'Battery', 1.5);

            expect(adapter.extendObjectAsync).to.not.have.been.called;
        });

        it('removes stale null limits stored by 1.3.0 (#395)', async () => {
            const adapter = createSainlogicInstance();
            const staleObj = {
                _id: 'weather.current.5.soilad',
                type: 'state',
                common: { name: 'Soil Moisture AD Value', unit: '', write: false, min: 0, max: null },
                native: {},
            };
            adapter.getObjectAsync = sinon.stub().resolves(staleObj);
            adapter.setObjectAsync = sinon.stub().resolves();
            adapter.extendObjectAsync = sinon.stub().resolves();
            adapter.setStateAsync = sinon.stub().resolves();

            const soiladDef = DATAFIELDS.find(df => df.id === 'soilad');
            await adapter.verify_datapoint('weather.current.5.soilad', adapter, soiladDef, 'Soil Moisture AD Value', 60);

            expect(adapter.extendObjectAsync).to.not.have.been.called;
            expect(adapter.setObjectAsync).to.have.been.calledOnce;
            const written = adapter.setObjectAsync.firstCall.args[1];
            expect(written.common).to.not.have.property('max');
            expect(written.common.min).to.equal(0);
            expect(written.common.name).to.equal('Soil Moisture AD Value');
            expect(adapter.setStateAsync).to.have.been.called;
        });

        it('accepts solar radiation values above 200000 lx (#395)', async () => {
            const adapter = createSainlogicInstance();
            adapter.getObjectAsync = sinon.stub().resolves({
                _id: 'weather.maxvalues.absolut.solarradiation',
                type: 'state',
                common: { unit: 'lx', write: false, min: 0, max: 300000 },
            });
            adapter.extendObjectAsync = sinon.stub().resolves();
            adapter.setObjectAsync = sinon.stub().resolves();
            adapter.setStateAsync = sinon.stub().resolves();

            const solarDef = DATAFIELDS.find(df => df.id === 'solarradiation');
            await adapter.verify_datapoint(
                'weather.maxvalues.absolut.solarradiation',
                adapter,
                solarDef,
                'Solar Radiation',
                204472,
            );

            expect(adapter.log.warn).to.not.have.been.called;
            expect(adapter.setStateAsync).to.have.been.called;
        });

        it('migrates temperature units on indexed channels', async () => {
            const adapter = createSainlogicInstance({ unit_temperature: '°F' });
            adapter.getAdapterObjectsAsync = sinon.stub().resolves({
                'sainlogic.0.weather.current.1.outdoortemp': {
                    _id: 'sainlogic.0.weather.current.1.outdoortemp',
                    type: 'state',
                    common: { unit: '°C' },
                },
                'sainlogic.0.weather.current': { _id: 'sainlogic.0.weather.current', type: 'channel', common: {} },
            });
            const checkUnitStub = sinon.stub(adapter, 'checkUnit').resolves();

            await adapter.migrateTemperatureDatapoints();

            expect(checkUnitStub).to.have.been.calledOnce;
            expect(checkUnitStub.firstCall.args[1]._id).to.equal('sainlogic.0.weather.current.1.outdoortemp');
        });

        it('caches known datapoints and only looks them up once', async () => {
            const adapter = createSainlogicInstance();
            adapter.getObjectAsync = sinon
                .stub()
                .resolves({ _id: 'gateway.1.water_action', type: 'state', common: { unit: '' } });
            adapter.setObjectNotExistsAsync = sinon.stub().resolves();
            adapter.setStateAsync = sinon.stub().resolves();

            const waterActionDef = DATAFIELDS.find(df => df.id === 'water_action');

            await adapter.verify_datapoint('gateway.1.water_action', adapter, waterActionDef, 'water_action', 1);
            await adapter.verify_datapoint('gateway.1.water_action', adapter, waterActionDef, 'water_action', 2);

            expect(adapter.getObjectAsync).to.have.been.calledOnce;
            expect(adapter.setStateAsync).to.have.been.calledTwice;
        });

        it('updates unit metadata in verify_datapoint without overwriting new value with old state', async () => {
            const adapter = createSainlogicInstance({ unit_temperature: '°F' });
            adapter.getObjectAsync = sinon.stub().resolves({
                _id: 'weather.current.outdoortemp',
                type: 'state',
                // limits already in °F, so only the unit has to change
                common: { unit: '°C', min: -40, max: 176 },
            });
            adapter.extendObjectAsync = sinon.stub().resolves();
            adapter.getStateAsync = sinon.stub().resolves({ val: 10, ack: true });
            adapter.setStateAsync = sinon.stub().resolves();

            const tempDef = DATAFIELDS.find(df => df.id === 'outdoortemp');
            await adapter.verify_datapoint('weather.current.outdoortemp', adapter, tempDef, 'Outdoor temperature', 68);

            expect(adapter.extendObjectAsync).to.have.been.calledOnce;
            expect(adapter.getStateAsync).to.not.have.been.called;
            expect(adapter.setStateAsync).to.have.been.calledOnceWith('weather.current.outdoortemp', {
                val: 68,
                ack: true,
            });
        });
    });

    describe('P1 hardening', () => {
        it('normalizes listenOnAllPorts and ignores unanchored suffixes in Listener', () => {
            const adapter = createMockAdapter();
            const listener = new Listener('listenOnAllPorts', 45000, '/update', PROT_WU, '', adapter);
            expect(listener.address).to.equal('');

            const extracted = listener.extract_values({
                soilmoisture12extra: '99',
                soilmoisture12: '45',
            });
            expect(extracted).to.not.have.property('weather.current.12extra.soilmoisture');
            expect(extracted['weather.current.12.soilmoisture']).to.equal('45');
        });

        it('buffers fragmented TCP chunks in Scheduler.parse_response', () => {
            const Scheduler = require('./lib/scheduler');
            const adapter = createMockAdapter();
            const scheduler = new Scheduler(
                { ws_address: '127.0.0.1', ws_port: 45000, ws_freq: 15, ws_getfirmware: true },
                adapter,
            );
            scheduler.fwClient.destroy = sinon.stub();

            // Firmware response: 2 header bytes, cmd=80 (0x50), 2 bytes, subcmd=69 (0x45) + 17-char string
            // Note: COMMANDS[1].parser seeks 5 bytes then reads 17-char utf8 string (total 22 bytes)
            const frame = Buffer.concat([
                Buffer.from([0xff, 0xff, 80, 0x00, 0x00]),
                Buffer.from('EasyWeatherV1.6.4', 'utf8'),
            ]);
            // Put subcommand=69 at index 5? COMMANDS[0] seeks 2, reads uint8(cmd), seeks 2, reads uint8(subcmd) -> index 5
            frame[5] = 69;

            scheduler.parse_response(frame.subarray(0, 10));
            expect(adapter.setStates).to.not.have.been.called;

            scheduler.parse_response(frame.subarray(10));
            expect(adapter.setStates).to.have.been.calledOnce;
            expect(adapter.setStates.firstCall.args[1]['info.softwaretype']).to.equal('EasyWeatherV1.6.4');
        });

        it('rounds and converts like the former expression parser', () => {
            const { roundTo, timestamp_convert, C_to_F, div10, dms_to_kmh } = require('./lib/conversions');
            expect(roundTo(1.005, 2)).to.equal(1.01);
            expect(roundTo(2.675, 2)).to.equal(2.68);
            expect(roundTo('12.34', 1)).to.equal(12.3);
            expect(roundTo(12.5)).to.equal(13);
            expect(C_to_F(20)).to.equal(68);
            expect(C_to_F('-40')).to.equal(-40);
            expect(div10(123)).to.equal(12.3);
            expect(dms_to_kmh(55)).to.equal(19.8);
            expect(timestamp_convert(0x0b1e)).to.equal('11:30');
        });

        it('defines every conversion as a function', () => {
            for (const field of DATAFIELDS) {
                for (const key of ['listener_conversion', 'scheduler_conversion', 'gateway_conversion']) {
                    if (field[key] != null) {
                        expect(field[key], `${field.id}.${key}`).to.be.a('function');
                    }
                }
                for (const unit of field.units ?? []) {
                    for (const key of ['display_conversion', 'main_unit_conversion']) {
                        if (unit[key] != null) {
                            expect(unit[key], `${field.id}.${unit.display_name}.${key}`).to.be.a('function');
                        }
                    }
                }
            }
        });
    });
});
