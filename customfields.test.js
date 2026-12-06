'use strict';

const { expect } = require('chai');
const sinon = require('sinon');

const { DATAFIELDS, PROT_WU, PROT_EW } = require('./lib/constants');
const { CUSTOM_CHANNEL, CUSTOM_FIELD_KINDS, sanitizeKey, suggestCustomField } = require('./lib/customfields');
const FieldRegistry = require('./lib/fieldregistry');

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
