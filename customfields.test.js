'use strict';

const { expect } = require('chai');
const sinon = require('sinon');

const { DATAFIELDS, PROT_WU, PROT_EW } = require('./lib/constants');
const proxyquire = require('proxyquire');
const {
    CUSTOM_CHANNEL,
    CUSTOM_FIELD_KINDS,
    CUSTOM_NUMBER_UNITS,
    CustomFields,
    mergeCustomFields,
    sanitizeKey,
    suggestCustomField,
} = require('./lib/customfields');
const FieldRegistry = require('./lib/fieldregistry');
const Listener = require('./lib/listener');
const { FieldFilter } = require('./lib/fieldfilter');
const { findObsoleteStates, REASON_STALE, REASON_SWITCHED_OFF, REASON_UNKNOWN } = require('./lib/cleanup');

/**
 * @param {Partial<import('./lib/fieldregistry').FieldRegistryEntry>} entry registry entry
 * @returns {import('./lib/fieldregistry').FieldRegistryEntry} complete entry
 */
function field(entry) {
    return {
        source: PROT_EW,
        key: '',
        datafield: null,
        targets: [],
        sample: null,
        firstSeen: 1,
        lastSeen: 1,
        ...entry,
    };
}

describe('suggestCustomField', () => {
    /**
     * @param {string} key raw key
     * @param {unknown} sample received value
     */
    const kind = (key, sample = '1') => {
        const suggestion = suggestCustomField(key, sample);
        return suggestion.unit ? `${suggestion.kind} ${suggestion.unit}` : suggestion.kind;
    };

    it('stores every field in the own channel with a valid ID', () => {
        expect(suggestCustomField('pm25_ch1', '12').id).to.equal('weather.custom.pm25_ch1');
        expect(suggestCustomField('AqPM2.5', '8').id).to.equal('weather.custom.AqPM2_5');
        expect(sanitizeKey('a b/c*d')).to.equal('a_b_c_d');
    });

    it('derives the kind from the imperial key suffix', () => {
        expect(kind('soiltempf')).to.equal('temperature');
        expect(kind('temp9f')).to.equal('temperature');
        expect(kind('dewptf')).to.equal('temperature');
        expect(kind('feelslikef')).to.equal('temperature');
        expect(kind('srain_piezo')).to.equal('rain');
        expect(kind('rainratein')).to.equal('rain');
        expect(kind('baromrelin')).to.equal('pressure');
        expect(kind('windgustmph')).to.equal('wind');
        expect(kind('solarradiation')).to.equal('solar');
        expect(kind('humidity3')).to.equal('humidity');
    });

    it('suggests units for plain numbers where the key tells them', () => {
        expect(kind('pm25_ch1')).to.equal('number µg/m³');
        expect(kind('pm25_avg_24h_ch1')).to.equal('number µg/m³');
        expect(kind('AqPM10')).to.equal('number µg/m³');
        expect(kind('co2')).to.equal('number ppm');
        expect(kind('leafwetness_ch1')).to.equal('number %');
        expect(kind('ws90cap_volt')).to.equal('number V');
    });

    it('treats batteries as plain numbers, not as the measured value', () => {
        expect(kind('pm25batt1')).to.equal('number');
        expect(kind('leaf_batt1')).to.equal('number');
        expect(kind('lowbatt')).to.equal('number');
    });

    it('uses the sample for text and unknown names', () => {
        expect(kind('model', 'GW1100A')).to.equal('text');
        expect(kind('tempf', 'n/a')).to.equal('text');
        expect(kind('visibility', '10')).to.equal('number');
        // no value yet: number until a sample tells otherwise
        expect(kind('lightning', null)).to.equal('number');
        expect(kind('lightning', '')).to.equal('number');
    });

    it('only suggests existing kinds, converted like the built-in fields', () => {
        for (const def of Object.values(CUSTOM_FIELD_KINDS)) {
            if (def.unit_config) {
                const builtIn = DATAFIELDS.find(field => field.unit_config === def.unit_config);
                expect(def.units, def.label).to.equal(builtIn?.units);
                expect(def.unit, def.label).to.equal(builtIn?.unit);
            }
        }
        expect(CUSTOM_CHANNEL).to.equal('weather.custom');
        expect(DATAFIELDS.some(def => def.channels?.some(c => c.channel.startsWith(CUSTOM_CHANNEL)))).to.equal(false);
    });
});

describe('FieldRegistry suggestions', () => {
    function createAdapter() {
        return {
            log: { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() },
            getStateAsync: sinon.stub().resolves(null),
            setStateAsync: sinon.stub().resolves(),
            setTimeout: sinon.stub().returns({ timer: true }),
            clearTimeout: sinon.stub(),
        };
    }

    it('adds a suggestion to unmapped sensor keys only', () => {
        const registry = new FieldRegistry(createAdapter());
        registry.record(PROT_EW, 'pm25_ch1', { sample: '12' });
        registry.record(PROT_EW, 'PASSKEY', { sample: 'x', protocolKey: true });
        registry.record(PROT_WU, 'tempf', { datafield: 'outdoortemp', target: 'weather.current.outdoortemp' });

        const [, pm25, tempf] = registry.list();
        expect(pm25.suggestion).to.deep.equal({ id: 'weather.custom.pm25_ch1', kind: 'number', unit: 'µg/m³' });
        expect(registry.list().find(e => e.key === 'PASSKEY')).to.not.have.property('suggestion');
        expect(tempf).to.not.have.property('suggestion');
    });

    it('updates the suggestion with the sample and drops it once the key is mapped', () => {
        const registry = new FieldRegistry(createAdapter());
        registry.record(PROT_EW, 'lightning_time', { sample: null });
        expect(registry.list()[0].suggestion?.kind).to.equal('number');
        registry.record(PROT_EW, 'lightning_time', { sample: '2026-12-06 10:00' });
        expect(registry.list()[0].suggestion?.kind).to.equal('text');
        registry.record(PROT_EW, 'lightning_time', { datafield: 'x', target: 'weather.current.x', sample: '1' });
        expect(registry.list()[0]).to.not.have.property('suggestion');
    });

    it('computes suggestions again for stored entries', async () => {
        const adapter = createAdapter();
        adapter.getStateAsync.resolves({
            val: JSON.stringify([
                {
                    source: PROT_WU,
                    key: 'soiltempf',
                    datafield: null,
                    targets: [],
                    sample: '45.3',
                    suggestion: { id: 'old', kind: 'text' },
                },
                { source: PROT_WU, key: 'ID', datafield: null, sample: '***', protocolKey: true },
            ]),
        });
        const registry = new FieldRegistry(adapter);
        await registry.load();
        const [id, soiltempf] = registry.list();
        expect(soiltempf.suggestion).to.deep.equal({ id: 'weather.custom.soiltempf', kind: 'temperature' });
        expect(id).to.not.have.property('suggestion');
    });
});

describe('mergeCustomFields', () => {
    it('adds unknown listener keys switched off with the suggestion', () => {
        const rows = mergeCustomFields(
            [],
            [
                field({ key: 'pm25_ch1', sample: '12' }),
                field({ source: PROT_WU, key: 'soiltempf', sample: '45.3' }),
                field({ key: 'tempf', datafield: 'outdoortemp', sample: '50' }),
                field({ key: 'PASSKEY', sample: '***', protocolKey: true }),
                field({ source: 'gateway', key: 'unknown_gw', sample: '1' }),
            ],
        );
        expect(rows).to.deep.equal([
            {
                enabled: false,
                source: PROT_EW,
                key: 'pm25_ch1',
                id: 'weather.custom.pm25_ch1',
                kind: 'number',
                unit: 'µg/m³',
                sample: '12',
            },
            {
                enabled: false,
                source: PROT_WU,
                key: 'soiltempf',
                id: 'weather.custom.soiltempf',
                kind: 'temperature',
                unit: '',
                sample: '45.3',
            },
        ]);
    });

    it('keeps switch, kind and unit of existing rows and removes keys the adapter knows by now', () => {
        const table = [
            {
                enabled: true,
                source: PROT_EW,
                key: 'pm25_ch1',
                id: 'manipulated',
                kind: 'text',
                unit: 'x',
                sample: '1',
            },
            { enabled: true, source: PROT_EW, key: 'newbuiltin', kind: 'number', unit: '', sample: '1' },
            { enabled: true, source: PROT_EW, key: 'gone', kind: 'nonsense', unit: '', sample: '7' },
            { enabled: true, source: 'gateway', key: 'x' },
            null,
        ];
        const rows = mergeCustomFields(table, [
            field({ key: 'pm25_ch1', sample: '13' }),
            field({ key: 'newbuiltin', datafield: 'co2', sample: '400' }),
        ]);
        expect(rows.map(r => [r.key, r.enabled, r.id, r.kind, r.unit, r.sample])).to.deep.equal([
            // not received any more (e.g. registry cleared): kept, invalid kind replaced by the suggestion
            ['gone', true, 'weather.custom.gone', 'number', '', '7'],
            ['pm25_ch1', true, 'weather.custom.pm25_ch1', 'text', 'x', '13'],
        ]);
    });
});

describe('CustomFields', () => {
    const table = [
        { enabled: true, source: PROT_EW, key: 'soiltempf', kind: 'temperature', unit: 'ignored' },
        { enabled: true, source: PROT_EW, key: 'co2', kind: 'number', unit: 'ppm' },
        { enabled: true, source: PROT_EW, key: 'model', kind: 'text' },
        { enabled: false, source: PROT_EW, key: 'lowbatt', kind: 'number' },
        { enabled: true, source: PROT_WU, key: 'AqPM2.5', kind: 'invalid' },
    ];

    it('builds field definitions for active rows only', () => {
        const custom = new CustomFields(table);
        expect(custom.size).to.equal(4);
        expect(custom.get(PROT_EW, 'lowbatt')).to.equal(undefined);
        expect(custom.get(PROT_WU, 'soiltempf')).to.equal(undefined);
        expect([...custom.disabledTargets]).to.deep.equal(['weather.custom.lowbatt']);

        const temp = custom.get(PROT_EW, 'soiltempf');
        expect(temp?.id).to.equal('weather.custom.soiltempf');
        expect(temp?.def).to.include({ id: 'soiltempf', type: 'number', unit: '°C', unit_config: 'unit_temperature' });
        expect(temp?.def.channels).to.deep.equal([{ channel: 'weather.custom', name: 'soiltempf' }]);
        expect(custom.get(PROT_EW, 'co2')?.def).to.include({ type: 'number', unit: 'ppm', role: 'value' });
        expect(custom.get(PROT_EW, 'model')?.def).to.include({ type: 'string', unit: '', role: 'text' });
        expect(custom.get(PROT_WU, 'AqPM2.5')?.def).to.include({ id: 'AqPM2_5', type: 'number' });
        expect(custom.byTarget.get('weather.custom.co2')?.unit).to.equal('ppm');
    });

    it('ignores invalid configurations', () => {
        expect(new CustomFields(undefined).size).to.equal(0);
        expect(new CustomFields([{ enabled: true, source: 'gateway', key: 'x' }, { enabled: true }]).size).to.equal(0);
    });
});

describe('Listener with custom fields', () => {
    /**
     * @param {string} protocol listener protocol
     * @param {unknown} table custom field table
     */
    function createListener(protocol, table) {
        const adapter = {
            log: { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() },
            getStateAsync: sinon.stub().resolves(null),
            setStateAsync: sinon.stub().resolves(),
            setTimeout: sinon.stub().returns({ timer: true }),
            clearTimeout: sinon.stub(),
            fieldFilter: new FieldFilter({ field_mode: 'table', field_table: [] }),
            customFields: new CustomFields(table),
        };
        adapter.fieldRegistry = new FieldRegistry(adapter);
        return { adapter, listener: new Listener('', 45000, '/data/report', protocol, '', adapter) };
    }

    it('writes active unknown keys converted to the main unit, independent of the field table', () => {
        const { adapter, listener } = createListener(PROT_EW, [
            { enabled: true, source: PROT_EW, key: 'soiltempf', kind: 'temperature' },
            { enabled: true, source: PROT_EW, key: 'pm25_ch1', kind: 'number', unit: 'µg/m³' },
            { enabled: true, source: PROT_EW, key: 'xrain_piezo', kind: 'rain' },
            { enabled: true, source: PROT_EW, key: 'sensor_name', kind: 'text' },
            { enabled: true, source: PROT_EW, key: 'leaf_batt1', kind: 'number' },
            { enabled: true, source: PROT_EW, key: 'lowbatt', kind: 'number' },
            { enabled: false, source: PROT_EW, key: 'xheap', kind: 'number' },
        ]);
        const values = listener.extract_values({
            soiltempf: '50',
            pm25_ch1: ' 12.5 ',
            xrain_piezo: '1',
            sensor_name: 'GW1100A',
            leaf_batt1: '-9999',
            lowbatt: 'n/a',
            xheap: '120000',
        });
        expect(values).to.deep.equal({
            'weather.custom.soiltempf': 10,
            'weather.custom.pm25_ch1': 12.5,
            'weather.custom.xrain_piezo': 25.4,
            'weather.custom.sensor_name': 'GW1100A',
        });

        const registry = adapter.fieldRegistry.list();
        const soil = registry.find(e => e.key === 'soiltempf');
        expect(soil).to.include({ datafield: null, sample: '50' });
        expect(soil?.targets).to.deep.equal(['weather.custom.soiltempf']);
        expect(soil?.suggestion?.kind).to.equal('temperature');
        expect(registry.find(e => e.key === 'leaf_batt1')?.sample).to.equal(null);
        expect(registry.find(e => e.key === 'xheap')?.targets).to.deep.equal([]);
    });

    it('never applies a custom field of the other protocol or to known keys', () => {
        const { listener } = createListener(PROT_WU, [
            { enabled: true, source: PROT_EW, key: 'soiltempf', kind: 'temperature' },
            { enabled: true, source: PROT_WU, key: 'tempf', kind: 'text' },
        ]);
        const values = listener.extract_values({ soiltempf: '50', tempf: '50' });
        expect(Object.keys(values)).to.deep.equal([]);
    });
});

describe('Sainlogic with custom fields', () => {
    afterEach(() => sinon.restore());

    /**
     * @param {Record<string, unknown>} config adapter config
     */
    function createSainlogicInstance(config) {
        class MockAdapter {
            constructor(options) {
                this.config = config;
                this.log = { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() };
                this.namespace = 'sainlogic.0';
                Object.assign(this, options);
            }
            on() {}
        }
        const create = proxyquire.noCallThru().load('./main', {
            '@iobroker/adapter-core': { Adapter: MockAdapter },
        });
        const adapter = create({ name: 'sainlogic' });
        adapter.customFields = new CustomFields(config.custom_fields);
        adapter.setStateAsync = sinon.stub().resolves();
        adapter.verify_datapoint = sinon.stub().resolves();
        adapter.sendTo = sinon.stub();
        adapter.setTimeout = sinon.stub();
        return adapter;
    }

    it('writes custom states with their own definition, also if the last ID segment is a built-in field', () => {
        const adapter = createSainlogicInstance({
            unit_temperature: '°F',
            custom_fields: [
                { enabled: true, source: PROT_EW, key: 'co2', kind: 'number', unit: 'ppm' },
                { enabled: true, source: PROT_EW, key: 'soiltempf', kind: 'temperature' },
                { enabled: true, source: PROT_EW, key: 'winddir', kind: 'number' },
            ],
        });
        adapter.setStates(new Date(), {
            'weather.custom.co2': 400,
            'weather.custom.soiltempf': 10,
            'weather.custom.winddir': 90,
        });
        const calls = adapter.verify_datapoint.getCalls().map(call => call.args);
        expect(calls.map(args => [args[0], args[2].channels[0].channel, args[3], args[4]])).to.deep.equal([
            ['weather.custom.co2', 'weather.custom', 'co2', 400],
            // display unit of the tab "Unit Settings"
            ['weather.custom.soiltempf', 'weather.custom', 'soiltempf', 50],
            // no wind heading for a custom field
            ['weather.custom.winddir', 'weather.custom', 'winddir', 90],
        ]);
    });

    it('answers loadCustomFields with the merged table', async () => {
        const adapter = createSainlogicInstance({ custom_fields: [] });
        adapter.fieldRegistry.record(PROT_EW, 'pm25_ch1', { sample: '12' });
        await adapter.onMessage({
            command: 'loadCustomFields',
            message: { table: [{ enabled: true, source: PROT_EW, key: 'model', kind: 'text', sample: 'x' }] },
            from: 'system.adapter.admin.0',
            callback: { id: 1 },
        });
        const rows = adapter.sendTo.firstCall.args[2].native.custom_fields;
        expect(rows.map(r => [r.key, r.enabled, r.kind])).to.deep.equal([
            ['model', true, 'text'],
            ['pm25_ch1', false, 'number'],
        ]);
    });
});

describe('Cleanup of custom fields', () => {
    const NOW = Date.now();
    const DAY = 24 * 60 * 60 * 1000;

    it('treats states of active rows as known, of switched off rows as switched off, others as unknown', () => {
        const ids = ['co2', 'lowbatt', 'old', 'recent'];
        /** @type {Record<string, any>} */
        const objects = {};
        /** @type {Record<string, any>} */
        const states = {};
        for (const id of ids) {
            objects[`sainlogic.0.weather.custom.${id}`] = { type: 'state', common: {}, native: {} };
            states[`sainlogic.0.weather.custom.${id}`] = { val: 1, ts: id === 'recent' ? NOW : NOW - 40 * DAY };
        }
        const config = {
            custom_fields: [
                { enabled: true, source: PROT_EW, key: 'co2', kind: 'number' },
                { enabled: true, source: PROT_EW, key: 'recent', kind: 'number' },
                { enabled: false, source: PROT_EW, key: 'lowbatt', kind: 'number' },
            ],
        };
        const rows = findObsoleteStates({
            namespace: 'sainlogic.0',
            objects,
            states,
            protectedIds: new Set(),
            config,
            filter: new FieldFilter(config),
            fields: [],
            days: 30,
            now: NOW,
        });
        expect(rows.map(r => [r.id, r.reason])).to.deep.equal([
            ['weather.custom.co2', REASON_STALE],
            ['weather.custom.lowbatt', REASON_SWITCHED_OFF],
            ['weather.custom.old', REASON_UNKNOWN],
        ]);
    });
});

describe('Custom fields admin config', () => {
    const jsonConfig = require('./admin/jsonConfig.json');
    const ioPackage = require('./io-package.json');
    const items = jsonConfig.items.customFields.items;

    it('offers exactly the kinds of the adapter with their labels', () => {
        const kindColumn = items.custom_fields.items.find(column => column.attr === 'kind');
        expect(kindColumn?.options).to.deep.equal(
            Object.entries(CUSTOM_FIELD_KINDS).map(([value, kind]) => ({ label: kind.label, value })),
        );
        expect(ioPackage.native.custom_fields).to.deep.equal([]);
    });

    it('offers the fixed units of the built-in fields, free text allowed, only for the kind number', () => {
        const unitColumn = items.custom_fields.items.find(column => column.attr === 'unit');
        expect(unitColumn).to.include({ type: 'autocomplete', freeSolo: true });
        expect(unitColumn?.options).to.deep.equal([...CUSTOM_NUMBER_UNITS]);
        expect(CUSTOM_NUMBER_UNITS).to.include.members(['µg/m³', 'ppm', '%', 'V']);
        const disabled = (/** @type {object} */ data) => new Function('data', `return ${unitColumn?.disabled}`)(data);
        expect(disabled({ kind: 'number' })).to.equal(false);
        expect(disabled({ kind: 'temperature' })).to.equal(true);
        const widths = items.custom_fields.items.map(column => parseInt(column.width, 10));
        expect(widths.reduce((sum, width) => sum + width, 0)).to.equal(100);
    });

    it('uses the same spelling for particulate matter as the suggestions', () => {
        const pm = DATAFIELDS.filter(def => /^pm/.test(def.id));
        expect(pm.length).to.be.greaterThan(0);
        expect(pm.map(def => def.unit)).to.satisfy((/** @type {string[]} */ units) => units.every(u => u === 'µg/m³'));
        expect(suggestCustomField('pm25_ch1', '1').unit).to.equal('µg/m³');
    });

    it('links to the issue form for new fields', () => {
        const fs = require('node:fs');
        const match = /\/issues\/new\?template=([\w.-]+)$/.exec(items.reportField.href);
        expect(match, items.reportField.href).to.not.equal(null);
        expect(fs.existsSync(`./.github/ISSUE_TEMPLATE/${match?.[1]}`)).to.equal(true);
    });

    it('sends the current table with the load button', () => {
        const table = [{ enabled: true, source: PROT_EW, key: 'a"b' }];
        const evaluate = (/** @type {object} */ data) =>
            JSON.parse(new Function('data', `return \`${items.loadCustomFields.jsonData}\``)(data));
        expect(evaluate({ custom_fields: table })).to.deep.equal({ table });
        expect(evaluate({})).to.deep.equal({ table: [] });
        expect(items.loadCustomFields).to.include({ command: 'loadCustomFields', useNative: true });
    });
});
