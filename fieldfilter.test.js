'use strict';

const { expect } = require('chai');
const sinon = require('sinon');

const { PROT_WU, PROT_EW } = require('./lib/constants');
const { FieldFilter, CHANNEL_GROUPS } = require('./lib/fieldfilter');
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
});
