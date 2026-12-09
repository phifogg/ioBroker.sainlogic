'use strict';

const { expect } = require('chai');
const sinon = require('sinon');
const proxyquire = require('proxyquire');

const { PROT_WU, PROT_EW } = require('./lib/constants');
const { FieldFilter, mergeFieldTable, CHANNEL_GROUPS } = require('./lib/fieldfilter');
const FieldRegistry = require('./lib/fieldregistry');
const Listener = require('./lib/listener');
const Scheduler = require('./lib/scheduler');
const Gateway = require('./lib/gateway');

// absolute maxima recorded from an EasyWeatherV1.7.6 station (2026-11-28)
const FRAME_GET_MAX =
    'ffff0b00450501013c02018d0301010501b7064007630827a70927a70b008a0c00d10e000005e8100000051f110000074a1200000dfb1300004edb15002dc6c016ffff170f4dea';

function createLog() {
    return { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() };
}

/**
 * @param {Record<string, unknown>} config field settings
 */
function createAdapter(config) {
    const adapter = {
        log: createLog(),
        getStateAsync: sinon.stub().resolves(null),
        setStateAsync: sinon.stub().resolves(),
        setTimeout: sinon.stub(),
        clearTimeout: sinon.stub(),
        setInterval: sinon.stub(),
        setStates: sinon.stub(),
        verify_datapoint: sinon.stub().resolves(),
        getObject: sinon.stub(),
        setObjectNotExists: sinon.stub(),
        fieldFilter: new FieldFilter(config),
    };
    adapter.fieldRegistry = new FieldRegistry(adapter);
    return adapter;
}

describe('FieldFilter', () => {
    it('writes every field in mode "all" unless its row is switched off', () => {
        const filter = new FieldFilter({
            field_mode: 'all',
            field_table: [{ source: PROT_WU, key: 'tempf', enabled: false }],
        });
        expect(filter.isEnabled(PROT_WU, 'tempf', 'weather.current.outdoortemp')).to.equal(false);
        expect(filter.isEnabled(PROT_WU, 'humidity', 'weather.current.outdoorhumidity')).to.equal(true);
        // rows are per source: the same key of another source is not affected
        expect(filter.isEnabled(PROT_EW, 'tempf', 'weather.current.outdoortemp')).to.equal(true);
    });

    it('writes only enabled rows in mode "table"', () => {
        const filter = new FieldFilter({
            field_mode: 'table',
            field_table: [
                { source: PROT_WU, key: 'tempf', enabled: true },
                { source: PROT_WU, key: 'humidity', enabled: false },
            ],
        });
        expect(filter.isEnabled(PROT_WU, 'tempf', 'weather.current.outdoortemp')).to.equal(true);
        expect(filter.isEnabled(PROT_WU, 'humidity', 'weather.current.outdoorhumidity')).to.equal(false);
        expect(filter.isEnabled(PROT_WU, 'dewptf', 'weather.current.dewpoint')).to.equal(false);
        expect(filter.enabledRows).to.equal(1);
    });

    it('lets a switched off group win over an enabled row, including indexed channels', () => {
        const filter = new FieldFilter({
            fields_current: false,
            fields_sensorinfo: false,
            field_table: [{ source: PROT_WU, key: 'tempf', enabled: true }],
        });
        expect(filter.isEnabled(PROT_WU, 'tempf', 'weather.current.outdoortemp')).to.equal(false);
        expect(filter.isEnabled(PROT_WU, 'soilmoisture3', 'weather.current.3.soilmoisture')).to.equal(false);
        expect(filter.isEnabled(PROT_WU, 'wh65batt', 'weather.info.wh65batt')).to.equal(false);
        expect(filter.isEnabled(PROT_WU, 'dailyrainin', 'weather.daily.dailyrain')).to.equal(true);
        // the info channel has no group switch, max/min channels are switched by the scheduler commands
        expect(filter.isEnabled(PROT_WU, 'softwaretype', 'info.softwaretype')).to.equal(true);
        expect(filter.isEnabled('scheduler', 'intemp', 'weather.maxvalues.absolut.indoortemp')).to.equal(true);
    });

    it('treats configs of earlier versions (no field settings) like today', () => {
        const filter = new FieldFilter({});
        for (const group of CHANNEL_GROUPS) {
            expect(filter.isEnabled(PROT_WU, 'x', `${group.prefix}x`)).to.equal(true);
        }
        expect(filter.mode).to.equal('all');
    });

    it('ignores broken rows and uses the first of duplicate rows', () => {
        const filter = new FieldFilter({
            field_mode: 'table',
            field_table: [
                null,
                { key: 'tempf', enabled: true },
                { source: PROT_WU, key: '', enabled: true },
                { source: PROT_WU, key: 'tempf', enabled: false },
                { source: PROT_WU, key: 'tempf', enabled: true },
            ],
        });
        expect(filter.isEnabled(PROT_WU, 'tempf', 'weather.current.outdoortemp')).to.equal(false);
        expect(filter.rows.size).to.equal(1);
    });
});

describe('mergeFieldTable', () => {
    /** @type {import('./lib/fieldregistry').FieldRegistryEntry[]} */
    const fields = [
        {
            source: PROT_WU,
            key: 'tempf',
            datafield: 'outdoortemp',
            targets: ['weather.current.outdoortemp'],
            sample: '68',
            firstSeen: 1,
            lastSeen: new Date(2026, 11, 5, 21, 45).getTime(),
        },
        {
            source: PROT_WU,
            key: 'temp10f',
            datafield: 'outdoortemp',
            targets: ['weather.current.10.outdoortemp'],
            sample: null,
            firstSeen: 1,
            lastSeen: 2,
        },
        { source: PROT_WU, key: 'newsensor', datafield: null, targets: [], sample: '7', firstSeen: 1, lastSeen: 2 },
        {
            source: 'scheduler',
            key: 'intemp',
            datafield: 'indoortemp',
            targets: ['weather.current.indoortemp', 'weather.maxvalues.absolut.indoortemp'],
            sample: 215,
            firstSeen: 1,
            lastSeen: 2,
        },
    ];

    it('keeps existing switches and manual rows, adds new fields and refreshes the info columns', () => {
        const table = [
            // saved with the first version of the tab, which also stored sample / lastSeen
            { enabled: false, source: PROT_WU, key: 'tempf', sample: 'old', lastSeen: '2026-12-05 21:00' },
            { enabled: true, source: PROT_EW, key: 'manual', datafield: '', sample: '1', lastSeen: '2026-12-05 21:00' },
        ];
        const merged = mergeFieldTable(table, fields, 'all');

        expect(merged.map(r => `${r.source}/${r.key}`)).to.deep.equal([
            'ecowitt/manual',
            'scheduler/intemp',
            'wunderground/newsensor',
            'wunderground/temp10f',
            'wunderground/tempf',
        ]);
        expect(merged.find(r => r.key === 'tempf')).to.deep.equal({
            enabled: false,
            source: PROT_WU,
            key: 'tempf',
            datafield: 'outdoortemp',
            targets: 'weather.current.outdoortemp',
        });
        expect(merged.find(r => r.key === 'manual')).to.deep.equal({
            enabled: true,
            source: PROT_EW,
            key: 'manual',
            datafield: '',
            targets: '',
        });
        expect(merged.find(r => r.key === 'intemp')).to.deep.equal({
            enabled: true,
            source: 'scheduler',
            key: 'intemp',
            datafield: 'indoortemp',
            targets: 'weather.current.indoortemp, weather.maxvalues.absolut.indoortemp',
        });
        expect(merged.find(r => r.key === 'newsensor')?.datafield).to.equal('');
    });

    it('adds new fields switched off in mode "table" and does not modify the given table', () => {
        const table = [{ enabled: true, source: PROT_WU, key: 'tempf' }];
        const merged = mergeFieldTable(table, fields, 'table');

        expect(merged.find(r => r.key === 'tempf')?.enabled).to.equal(true);
        expect(merged.filter(r => r.key !== 'tempf').every(r => r.enabled === false)).to.equal(true);
        expect(table).to.deep.equal([{ enabled: true, source: PROT_WU, key: 'tempf' }]);
    });

    it('leaves out upload protocol parameters', () => {
        const withProtocolKey = [
            ...fields,
            {
                source: PROT_WU,
                key: 'PASSWORD',
                datafield: null,
                targets: [],
                sample: '***',
                firstSeen: 1,
                lastSeen: 2,
                protocolKey: true,
            },
        ];
        expect(mergeFieldTable([], withProtocolKey, 'all').map(r => r.key)).to.not.include('PASSWORD');
        // rows of protocol parameters in an existing table are removed as well
        const table = [{ enabled: true, source: PROT_WU, key: 'PASSWORD' }];
        expect(mergeFieldTable(table, withProtocolKey, 'all').map(r => r.key)).to.not.include('PASSWORD');
    });

    it('starts from an empty table', () => {
        expect(mergeFieldTable(undefined, fields, 'all')).to.have.length(4);
    });
});

describe('Field settings in the data sources', () => {
    afterEach(() => sinon.restore());

    it('skips switched off listener fields but still records them, and always passes the raw payload', () => {
        const adapter = createAdapter({
            field_mode: 'table',
            field_table: [
                { source: PROT_WU, key: 'tempf', enabled: true },
                { source: PROT_WU, key: 'humidity', enabled: false },
            ],
        });
        const listener = new Listener('', 45000, '/update', PROT_WU, '', adapter);

        const extracted = listener.extract_values({
            tempf: '68',
            humidity: '50',
            dewptf: '50',
            last_listener_update: '{"tempf":"68"}',
        });

        expect(Object.keys(extracted).sort()).to.deep.equal([
            'info.last_listener_update',
            'weather.current.outdoortemp',
        ]);
        expect(adapter.fieldRegistry.list().map(e => e.key)).to.deep.equal(['dewptf', 'humidity', 'tempf']);
    });

    it('skips switched off scheduler fields', () => {
        const adapter = createAdapter({
            field_table: [{ source: 'scheduler', key: 'solarradiation', enabled: false }],
        });
        const scheduler = new Scheduler(
            { ws_address: '127.0.0.1', ws_port: 45000, ws_freq: 15, ws_getmax: true },
            adapter,
        );
        scheduler.fwClient.destroy = sinon.stub();
        scheduler.parse_response(Buffer.from(FRAME_GET_MAX, 'hex'));

        const values = adapter.setStates.firstCall.args[1];
        expect(values).to.not.have.property('weather.maxvalues.absolut.solarradiation');
        expect(values).to.have.property('weather.maxvalues.absolut.uvi');
    });

    it('skips switched off gateway fields', () => {
        const adapter = createAdapter({ field_table: [{ source: 'gateway', key: 'water_temp', enabled: false }] });
        const gateway = new Gateway('192.168.1.50', adapter);
        sinon
            .stub(gateway, 'findDataFieldByID')
            .callsFake(id => (['water_temp', 'flow'].includes(id) ? { id, type: 'number', gateway: id } : undefined));

        gateway.updateIODataStore('gateway.7', [{ water_temp: 19, flow: 2 }]);

        expect(adapter.verify_datapoint).to.have.been.calledOnce;
        expect(adapter.verify_datapoint.firstCall.args[0]).to.equal('gateway.7.flow');
    });
});

describe('Sainlogic field settings', () => {
    afterEach(() => sinon.restore());

    /**
     * @param {Record<string, unknown>} config adapter config
     */
    function createSainlogicInstance(config = {}) {
        class MockAdapter {
            constructor(options) {
                this.config = config;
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
        adapter.fieldRegistry.record(PROT_WU, 'tempf', {
            datafield: 'outdoortemp',
            target: 'weather.current.outdoortemp',
            sample: '68',
        });
        adapter.fieldRegistry.record(PROT_WU, 'humidity', {
            datafield: 'outdoorhumidity',
            target: 'weather.current.outdoorhumidity',
            sample: '50',
        });
        return adapter;
    }

    it('merges the table and mode sent by the admin in loadFields', async () => {
        const adapter = createSainlogicInstance({ field_mode: 'all', field_table: [] });
        await adapter.onMessage({
            command: 'loadFields',
            message: { table: [{ enabled: true, source: PROT_WU, key: 'tempf' }], mode: 'table' },
            from: 'system.adapter.admin.0',
            callback: { id: 1 },
        });

        const response = adapter.sendTo.firstCall.args[2];
        expect(response.native.field_table.map(r => [r.key, r.enabled])).to.deep.equal([
            ['humidity', false],
            ['tempf', true],
        ]);
    });

    it('falls back to the saved config if the admin sends no data', async () => {
        const adapter = createSainlogicInstance({
            field_mode: 'all',
            field_table: [{ enabled: false, source: PROT_WU, key: 'tempf' }],
        });
        await adapter.onMessage({
            command: 'loadFields',
            message: null,
            from: 'system.adapter.admin.0',
            callback: { id: 1 },
        });

        const response = adapter.sendTo.firstCall.args[2];
        expect(response.native.field_table.map(r => [r.key, r.enabled])).to.deep.equal([
            ['humidity', true],
            ['tempf', false],
        ]);
    });
});

describe('Field settings admin config', () => {
    const jsonConfig = require('./admin/jsonConfig.json');
    const ioPackage = require('./io-package.json');
    const fieldItems = jsonConfig.items.fields.items;

    it('has a native default for every field setting', () => {
        for (const [attr, item] of Object.entries(fieldItems)) {
            // custom: the field overview only reads, it stores nothing in native
            if (['header', 'staticText', 'staticLink', 'sendTo', 'custom'].includes(item.type)) {
                continue;
            }
            expect(ioPackage.native, attr).to.have.property(attr);
        }
        for (const group of CHANNEL_GROUPS) {
            expect(fieldItems, group.config).to.have.property(group.config);
            expect(ioPackage.native[group.config]).to.equal(true);
        }
    });

    it('shows a fixed table with only the switch editable, one column per merged attribute', () => {
        const table = fieldItems.field_table;
        expect(table.noDelete).to.equal(true);
        const merged = mergeFieldTable(
            [],
            [
                {
                    source: PROT_WU,
                    key: 'tempf',
                    datafield: 'outdoortemp',
                    targets: [],
                    sample: '1',
                    firstSeen: 1,
                    lastSeen: 1,
                },
            ],
            'all',
        );
        expect(table.items.map(column => column.attr)).to.have.members(Object.keys(merged[0]));
        for (const column of table.items) {
            expect(column.attr === 'enabled' ? !column.readOnly : column.readOnly === true, column.attr).to.equal(true);
        }
    });

    it('sends table and mode with the load button', () => {
        // admin evaluates jsonData as template; check the result is valid JSON for a table with quotes
        const data = { field_table: [{ key: 'a"b' }], field_mode: 'table' };
        const template = fieldItems.loadFields.jsonData;
        const text = new Function('data', `return \`${template}\``)(data);
        expect(JSON.parse(text)).to.deep.equal({ table: data.field_table, mode: 'table' });
    });
});
