'use strict';

const { expect } = require('chai');
const sinon = require('sinon');
const proxyquire = require('proxyquire');

const { PROT_WU, PROT_EW } = require('./lib/constants');
const FieldRegistry = require('./lib/fieldregistry');
const Listener = require('./lib/listener');
const Scheduler = require('./lib/scheduler');
const Gateway = require('./lib/gateway');

// absolute maxima recorded from an EasyWeatherV1.7.6 station (2026-11-28): UVraw is 0xffff ("no value")
const FRAME_GET_MAX =
    'ffff0b00450501013c02018d0301010501b7064007630827a70927a70b008a0c00d10e000005e8100000051f110000074a1200000dfb1300004edb15002dc6c016ffff170f4dea';

function createLog() {
    return { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() };
}

/**
 * Minimal adapter with a real FieldRegistry; timers run only when the test calls them.
 *
 * @param {object} [overrides] adapter properties
 */
function createAdapter(overrides = {}) {
    const adapter = {
        log: createLog(),
        getStateAsync: sinon.stub().resolves(null),
        setStateAsync: sinon.stub().resolves(),
        setTimeout: sinon.stub().returns({ timer: true }),
        clearTimeout: sinon.stub(),
        setInterval: sinon.stub(),
        setStates: sinon.stub(),
        verify_datapoint: sinon.stub().resolves(),
        getObject: sinon.stub(),
        setObjectNotExists: sinon.stub(),
        ...overrides,
    };
    adapter.fieldRegistry = new FieldRegistry(adapter);
    return adapter;
}

/**
 * @param {FieldRegistry} registry registry
 * @param {string} source data source
 * @param {string} key raw key
 */
function entry(registry, source, key) {
    return registry.list().find(e => e.source === source && e.key === key);
}

describe('FieldRegistry', () => {
    afterEach(() => sinon.restore());

    it('records new keys and updates sample, lastSeen and targets of known keys', () => {
        const adapter = createAdapter();
        const registry = adapter.fieldRegistry;

        registry.record('scheduler', 'intemp', {
            datafield: 'indoortemp',
            target: 'weather.current.indoortemp',
            sample: 21.5,
            now: 1000,
        });
        registry.record('scheduler', 'intemp', {
            datafield: 'indoortemp',
            target: 'weather.maxvalues.absolut.indoortemp',
            sample: 25,
            now: 2000,
        });
        registry.record('scheduler', 'intemp', {
            datafield: 'indoortemp',
            target: 'weather.current.indoortemp',
            sample: 22,
            now: 3000,
        });

        expect(registry.list()).to.deep.equal([
            {
                source: 'scheduler',
                key: 'intemp',
                datafield: 'indoortemp',
                targets: ['weather.current.indoortemp', 'weather.maxvalues.absolut.indoortemp'],
                sample: 22,
                firstSeen: 1000,
                lastSeen: 3000,
            },
        ]);
    });

    it('logs unmapped keys once and never stores credential values', () => {
        const adapter = createAdapter();
        const registry = adapter.fieldRegistry;

        registry.record(PROT_WU, 'PASSWORD', { sample: 'secret' });
        registry.record(PROT_WU, 'ID', { sample: 'IMYSTATION1' });
        registry.record(PROT_EW, 'PASSKEY', { sample: 'ABCDEF0123456789' });
        registry.record(PROT_WU, 'newsensor', { sample: '7' });
        registry.record(PROT_WU, 'newsensor', { sample: '8' });

        const saved = JSON.stringify(registry.list());
        expect(saved).to.not.include('secret');
        expect(saved).to.not.include('IMYSTATION1');
        expect(saved).to.not.include('ABCDEF0123456789');
        expect(entry(registry, PROT_WU, 'PASSWORD')?.sample).to.equal('***');

        const loggedValues = adapter.log.info.getCalls().map(call => String(call.args[0]));
        expect(loggedValues.join('\n')).to.not.include('secret');
        expect(loggedValues.filter(msg => msg.includes('"newsensor"'))).to.have.length(1);
    });

    it('sorts by source and key with numeric channel order', () => {
        const registry = createAdapter().fieldRegistry;
        for (const key of ['temp10f', 'temp2f', 'tempf']) {
            registry.record(PROT_WU, key, { sample: '1' });
        }
        registry.record(PROT_EW, 'tempinf', { sample: '1' });

        expect(registry.list().map(e => `${e.source}/${e.key}`)).to.deep.equal([
            'ecowitt/tempinf',
            'wunderground/temp2f',
            'wunderground/temp10f',
            'wunderground/tempf',
        ]);
    });

    it('debounces writes into one info.fields update', async () => {
        const adapter = createAdapter();
        const registry = adapter.fieldRegistry;

        registry.record(PROT_WU, 'tempf', { sample: '68' });
        registry.record(PROT_WU, 'humidity', { sample: '50' });
        expect(adapter.setTimeout).to.have.been.calledOnce;
        expect(adapter.setStateAsync).to.not.have.been.called;

        // timer fires
        await adapter.setTimeout.firstCall.args[0]();
        expect(adapter.setStateAsync).to.have.been.calledOnceWith('info.fields');
        const written = JSON.parse(adapter.setStateAsync.firstCall.args[1].val);
        expect(written.map(e => e.key)).to.deep.equal(['humidity', 'tempf']);

        // nothing changed since: no second write
        await registry.save();
        expect(adapter.setStateAsync).to.have.been.calledOnce;
    });

    it('restores entries from info.fields and ignores broken content', async () => {
        const stored = [
            {
                source: PROT_WU,
                key: 'tempf',
                datafield: 'outdoortemp',
                targets: ['weather.current.outdoortemp'],
                sample: '68',
                firstSeen: 1,
                lastSeen: 2,
            },
            {
                source: PROT_WU,
                key: 'rtfreq',
                datafield: null,
                targets: [],
                sample: '5',
                firstSeen: 1,
                lastSeen: 2,
                protocolKey: true,
            },
            { key: 'no source' },
        ];
        const adapter = createAdapter({ getStateAsync: sinon.stub().resolves({ val: JSON.stringify(stored) }) });
        await adapter.fieldRegistry.load();
        expect(adapter.fieldRegistry.list()).to.deep.equal([stored[1], stored[0]]);

        const broken = createAdapter({ getStateAsync: sinon.stub().resolves({ val: '{not json' }) });
        await broken.fieldRegistry.load();
        expect(broken.fieldRegistry.list()).to.deep.equal([]);
        expect(broken.log.warn).to.have.been.calledOnce;
    });
});

describe('FieldRegistry data sources', () => {
    afterEach(() => sinon.restore());

    it('records mapped, unmapped and not connected Wunderground keys, but not the internal raw payload', () => {
        const adapter = createAdapter();
        const listener = new Listener('', 45000, '/update', PROT_WU, '', adapter);

        listener.extract_values({
            tempf: '68',
            soilmoisture12: '42',
            temp3f: '-9999',
            brandnewsensor: '1.5',
            last_listener_update: '{"tempf":"68"}',
        });

        const registry = adapter.fieldRegistry;
        expect(registry.list().map(e => e.key)).to.deep.equal(['brandnewsensor', 'soilmoisture12', 'temp3f', 'tempf']);
        expect(entry(registry, PROT_WU, 'tempf')).to.include({ datafield: 'outdoortemp', sample: '68' });
        expect(entry(registry, PROT_WU, 'tempf')?.targets).to.deep.equal(['weather.current.outdoortemp']);
        expect(entry(registry, PROT_WU, 'soilmoisture12')?.targets).to.deep.equal(['weather.current.12.soilmoisture']);
        expect(entry(registry, PROT_WU, 'temp3f')).to.include({ datafield: 'outdoortemp', sample: null });
        expect(entry(registry, PROT_WU, 'brandnewsensor')).to.include({ datafield: null, sample: '1.5' });
        expect(entry(registry, PROT_WU, 'brandnewsensor')?.targets).to.deep.equal([]);
    });

    it('records upload protocol parameters without reporting them as unmapped, and maps WU dateutc', () => {
        const adapter = createAdapter();
        const listener = new Listener('', 45000, '/update', PROT_WU, '', adapter);

        // first update received from an EasyWeatherV1.7.6 station (2026-12-05)
        const extracted = listener.extract_values({
            ID: 'IMYSTATION1',
            PASSWORD: 'secret',
            action: 'updateraw',
            realtime: '1',
            rtfreq: '5',
            dateutc: '2026-12-05 21:53:06',
            tempf: '28.0',
        });

        const registry = adapter.fieldRegistry;
        for (const key of ['ID', 'PASSWORD', 'action', 'realtime', 'rtfreq']) {
            expect(entry(registry, PROT_WU, key), key).to.include({ datafield: null, protocolKey: true });
        }
        expect(entry(registry, PROT_WU, 'tempf')).to.not.have.property('protocolKey');
        expect(entry(registry, PROT_WU, 'dateutc')).to.include({ datafield: 'dateutc' });
        expect(extracted['info.dateutc']).to.equal('2026-12-05 21:53:06');
        expect(adapter.log.info).to.not.have.been.calledWithMatch(/unmapped/);
    });

    it('records Ecowitt keys under the ecowitt source', () => {
        const adapter = createAdapter();
        const listener = new Listener('', 45000, '/data/report', PROT_EW, '', adapter);

        listener.extract_values({ tempinf: '77', PASSKEY: 'ABCDEF' });

        expect(entry(adapter.fieldRegistry, PROT_EW, 'tempinf')).to.include({ datafield: 'indoortemp' });
        expect(entry(adapter.fieldRegistry, PROT_EW, 'PASSKEY')).to.include({
            datafield: null,
            sample: '***',
            protocolKey: true,
        });
    });

    it('records scheduler fields by binary field name, with null sample for "no value" placeholders', () => {
        const adapter = createAdapter();
        const scheduler = new Scheduler(
            { ws_address: '127.0.0.1', ws_port: 45000, ws_freq: 15, ws_getmax: true },
            adapter,
        );
        scheduler.fwClient.destroy = sinon.stub();
        scheduler.parse_response(Buffer.from(FRAME_GET_MAX, 'hex'));

        const registry = adapter.fieldRegistry;
        expect(registry.list().every(e => e.source === 'scheduler' && e.datafield)).to.equal(true);
        expect(entry(registry, 'scheduler', 'UVraw')).to.include({ datafield: 'UVraw', sample: null });
        expect(entry(registry, 'scheduler', 'UVraw')?.targets).to.deep.equal(['weather.maxvalues.absolut.UVraw']);
        // raw value before scheduler_conversion (div10 → 300000 lx)
        expect(entry(registry, 'scheduler', 'solarradiation')?.sample).to.equal(3000000);
    });

    it('records gateway keys including unmapped ones', () => {
        const adapter = createAdapter();
        const gateway = new Gateway('192.168.1.50', adapter);
        sinon
            .stub(gateway, 'findDataFieldByID')
            .callsFake(id =>
                id === 'water_temp' ? { id: 'water_temp', type: 'number', gateway: 'water_temp' } : undefined,
            );

        gateway.updateIODataStore('gateway.7', [{ water_temp: 19, rssi: -60 }]);

        expect(entry(adapter.fieldRegistry, 'gateway', 'water_temp')?.targets).to.deep.equal(['gateway.7.water_temp']);
        expect(entry(adapter.fieldRegistry, 'gateway', 'rssi')).to.include({ datafield: null, sample: -60 });
    });
});

describe('Sainlogic onMessage', () => {
    afterEach(() => sinon.restore());

    function createSainlogicInstance() {
        class MockAdapter {
            constructor(options) {
                this.config = {};
                this.log = createLog();
                Object.assign(this, options);
            }
            on() {}
        }
        const create = proxyquire.noCallThru().load('./main', {
            '@iobroker/adapter-core': { Adapter: MockAdapter },
        });
        const adapter = create({ name: 'sainlogic' });
        adapter.sendTo = sinon.stub();
        adapter.setTimeout = sinon.stub();
        return adapter;
    }

    it('answers getFields with the registry content', async () => {
        const adapter = createSainlogicInstance();
        adapter.fieldRegistry.record(PROT_WU, 'tempf', {
            datafield: 'outdoortemp',
            target: 'weather.current.outdoortemp',
            sample: '68',
            now: 5,
        });

        await adapter.onMessage({ command: 'getFields', from: 'system.adapter.admin.0', callback: { id: 1 } });

        expect(adapter.sendTo).to.have.been.calledOnce;
        const [to, command, response] = adapter.sendTo.firstCall.args;
        expect(to).to.equal('system.adapter.admin.0');
        expect(command).to.equal('getFields');
        expect(response.fields).to.have.length(1);
        expect(response.fields[0]).to.include({ source: PROT_WU, key: 'tempf', datafield: 'outdoortemp' });
    });

    it('answers unknown commands with an error', async () => {
        const adapter = createSainlogicInstance();
        await adapter.onMessage({ command: 'nope', from: 'system.adapter.admin.0', callback: { id: 1 } });
        expect(adapter.sendTo.firstCall.args[2]).to.have.property('error');
    });
});
