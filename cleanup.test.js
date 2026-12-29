'use strict';

const { expect } = require('chai');
const sinon = require('sinon');
const proxyquire = require('proxyquire');

const { PROT_WU } = require('./lib/constants');
const { FieldFilter } = require('./lib/fieldfilter');
const {
    findObsoleteStates,
    normalizeCleanupDays,
    setSelection,
    REASON_SWITCHED_OFF,
    REASON_STALE,
    REASON_NEVER_UPDATED,
    REASON_UNKNOWN,
} = require('./lib/cleanup');

const NS = 'sainlogic.0';
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 11, 6, 12, 0).getTime();
const PROTECTED = new Set(['info.last_update', 'info.fields']);

/**
 * @param {Record<string, { ts?: number | null, custom?: object, type?: string }>} defs relative IDs → state age etc.
 */
function tree(defs) {
    /** @type {Record<string, any>} */
    const objects = {};
    /** @type {Record<string, any>} */
    const states = {};
    for (const [id, def] of Object.entries(defs)) {
        objects[`${NS}.${id}`] = {
            _id: `${NS}.${id}`,
            type: def.type ?? 'state',
            common: { custom: def.custom },
            native: {},
        };
        if (def.ts !== undefined) {
            states[`${NS}.${id}`] = def.ts === null ? null : { val: 1, ack: true, ts: def.ts };
        }
    }
    return { objects, states };
}

/**
 * @param {Record<string, { ts?: number | null, custom?: object, type?: string }>} defs states
 * @param {Record<string, unknown>} [config] adapter config
 * @param {import('./lib/fieldregistry').FieldRegistryEntry[]} [fields] registry entries
 * @param {number} [days] threshold
 */
function find(defs, config = {}, fields = [], days = 30) {
    return findObsoleteStates({
        namespace: NS,
        ...tree(defs),
        protectedIds: PROTECTED,
        config,
        filter: new FieldFilter(config),
        fields,
        days,
        now: NOW,
    });
}

describe('findObsoleteStates', () => {
    const OLD_TS = NOW - 40 * DAY;

    it('finds outdated, never updated and undefined states, but not recently updated or protected ones', () => {
        const rows = find({
            'weather.current.outdoortemp': { ts: NOW - DAY },
            'weather.current.co2': { ts: NOW - 900 * DAY },
            'weather.info.wh80batt': { ts: null },
            'info.battery_status': { ts: NOW - 900 * DAY },
            // no field definition, but updated recently
            'weather.current.someday': { ts: NOW - DAY },
            'info.last_update': { ts: NOW - 900 * DAY },
            weather: { type: 'channel' },
        });
        expect(rows.map(r => [r.id, r.reason])).to.deep.equal([
            ['info.battery_status', REASON_UNKNOWN],
            ['weather.current.co2', REASON_STALE],
            ['weather.info.wh80batt', REASON_NEVER_UPDATED],
        ]);
        expect(rows.find(r => r.id === 'weather.current.co2')).to.include({ delete: true, usedBy: '' });
        expect(rows.find(r => r.id === 'weather.info.wh80batt')?.lastUpdate).to.equal('');
    });

    it('uses the given number of days and falls back to 30 for invalid input', () => {
        const defs = { 'weather.current.tf_co2': { ts: NOW - 7 * DAY } };
        expect(find(defs, {}, [], 30)).to.deep.equal([]);
        expect(find(defs, {}, [], 5).map(r => r.reason)).to.deep.equal([REASON_STALE]);
        expect(find(defs, {}, [], Number('abc'))).to.deep.equal([]);
        expect(find({ 'weather.current.co2': { ts: NOW - 31 * DAY } }, {}, [], 0)).to.have.length(1);
    });

    it('reports states of switched off channel groups', () => {
        const rows = find(
            {
                'weather.info.wh65batt': { ts: OLD_TS },
                'weather.current.3.soilmoisture': { ts: OLD_TS },
                'weather.daily.co2_24h': { ts: NOW },
            },
            { fields_sensorinfo: false, fields_current: false },
        );
        expect(rows.map(r => [r.id, r.reason])).to.deep.equal([
            ['weather.current.3.soilmoisture', REASON_SWITCHED_OFF],
            ['weather.info.wh65batt', REASON_SWITCHED_OFF],
        ]);
    });

    it('reports max/min states whose scheduler command is switched off', () => {
        const defs = {
            'weather.maxvalues.absolut.outdoortemp': { ts: OLD_TS },
            'weather.minvalues.daily.outdoortemp': { ts: OLD_TS },
            'weather.current.outdoortemp': { ts: NOW },
        };
        // scheduler off: all max/min channels, but not weather.current (also written by the listener)
        expect(find(defs, { scheduler_active: false, ws_getmax: true }).map(r => r.id)).to.deep.equal([
            'weather.maxvalues.absolut.outdoortemp',
            'weather.minvalues.daily.outdoortemp',
        ]);
        // scheduler on: only the switched off command, the old max value is just outdated
        expect(
            find(defs, { scheduler_active: true, ws_getmax: true, ws_getmindaily: false }).map(r => [r.id, r.reason]),
        ).to.deep.equal([
            ['weather.maxvalues.absolut.outdoortemp', REASON_STALE],
            ['weather.minvalues.daily.outdoortemp', REASON_SWITCHED_OFF],
        ]);
    });

    it('reports states of fields switched off in the field table or by the table mode', () => {
        /** @type {import('./lib/fieldregistry').FieldRegistryEntry[]} */
        const fields = [
            {
                source: PROT_WU,
                key: 'tempf',
                datafield: 'outdoortemp',
                targets: ['weather.current.outdoortemp'],
                sample: '1',
                firstSeen: 1,
                lastSeen: NOW,
            },
            {
                source: PROT_WU,
                key: 'humidity',
                datafield: 'outdoorhumidity',
                targets: ['weather.current.outdoorhumidity'],
                sample: '1',
                firstSeen: 1,
                lastSeen: NOW,
            },
        ];
        const defs = {
            'weather.current.outdoortemp': { ts: OLD_TS },
            'weather.current.outdoorhumidity': { ts: OLD_TS },
            'weather.current.windheading': { ts: OLD_TS },
        };
        const switchedOff = (/** @type {Record<string, unknown>} */ config) =>
            find(defs, config, fields)
                .filter(r => r.reason === REASON_SWITCHED_OFF)
                .map(r => r.id);
        expect(switchedOff({ field_table: [{ enabled: false, source: PROT_WU, key: 'tempf' }] })).to.deep.equal([
            'weather.current.outdoortemp',
        ]);
        expect(
            switchedOff({ field_mode: 'table', field_table: [{ enabled: true, source: PROT_WU, key: 'tempf' }] }),
        ).to.deep.equal(['weather.current.outdoorhumidity']);
        // no registry entry: only the age decides
        expect(find(defs, {}, fields).map(r => [r.id, r.reason])).to.deep.include([
            'weather.current.windheading',
            REASON_STALE,
        ]);
    });

    it('applies the number of days to every reason', () => {
        const defs = {
            'weather.info.wh65batt': { ts: NOW - 10 * DAY },
            'weather.maxvalues.absolut.outdoortemp': { ts: NOW - 40 * DAY },
            'info.battery_status': { ts: NOW - 10 * DAY },
            'weather.current.co2': { ts: NOW - 40 * DAY },
            'weather.info.wh80batt': { ts: null },
        };
        const config = { fields_sensorinfo: false, scheduler_active: false };
        expect(find(defs, config, [], 30).map(r => [r.id, r.reason])).to.deep.equal([
            ['weather.current.co2', REASON_STALE],
            ['weather.info.wh80batt', REASON_SWITCHED_OFF],
            ['weather.maxvalues.absolut.outdoortemp', REASON_SWITCHED_OFF],
        ]);
        expect(find(defs, config, [], 5).map(r => [r.id, r.reason])).to.deep.equal([
            ['info.battery_status', REASON_UNKNOWN],
            ['weather.current.co2', REASON_STALE],
            ['weather.info.wh65batt', REASON_SWITCHED_OFF],
            ['weather.info.wh80batt', REASON_SWITCHED_OFF],
            ['weather.maxvalues.absolut.outdoortemp', REASON_SWITCHED_OFF],
        ]);
    });

    it('does not preselect states with settings of other adapters', () => {
        const rows = find({ 'weather.current.co2': { ts: NOW - 900 * DAY, custom: { 'sql.0': {}, 'history.0': {} } } });
        expect(rows[0]).to.include({ delete: false, usedBy: 'history.0, sql.0' });
    });

    it('sorts indexed channels numerically', () => {
        const rows = find({
            'weather.current.10.soilmoisture': { ts: null },
            'weather.current.2.soilmoisture': { ts: null },
        });
        expect(rows.map(r => r.id)).to.deep.equal([
            'weather.current.2.soilmoisture',
            'weather.current.10.soilmoisture',
        ]);
    });
});

describe('setSelection', () => {
    it('sets delete on every row and keeps the other columns', () => {
        const list = [
            { delete: false, id: 'weather.current.co2', reason: REASON_STALE, usedBy: 'history.0' },
            { delete: true, id: 'weather.info.co2_batt', reason: REASON_UNKNOWN, usedBy: '' },
        ];
        expect(setSelection(list, true).map(r => r.delete)).to.deep.equal([true, true]);
        expect(setSelection(list, false)).to.deep.equal([
            { delete: false, id: 'weather.current.co2', reason: REASON_STALE, usedBy: 'history.0' },
            { delete: false, id: 'weather.info.co2_batt', reason: REASON_UNKNOWN, usedBy: '' },
        ]);
        expect(list[0].delete).to.equal(false);
    });

    it('ignores invalid input', () => {
        expect(setSelection(undefined, true)).to.deep.equal([]);
        expect(setSelection([null, 'x', { id: 'a' }], true)).to.deep.equal([{ id: 'a', delete: true }]);
    });
});

describe('normalizeCleanupDays', () => {
    it('keeps positive numbers and falls back to 30', () => {
        expect(normalizeCleanupDays(7)).to.equal(7);
        expect(normalizeCleanupDays('3')).to.equal(3);
        expect(normalizeCleanupDays(0)).to.equal(30);
        expect(normalizeCleanupDays('')).to.equal(30);
        expect(normalizeCleanupDays(undefined)).to.equal(30);
    });
});

describe('Sainlogic cleanup messages', () => {
    afterEach(() => sinon.restore());

    /**
     * @param {Record<string, { ts?: number | null, custom?: object, type?: string }>} defs states of the instance
     */
    function createSainlogicInstance(defs) {
        class MockAdapter {
            constructor(options) {
                this.config = { scheduler_active: false };
                this.log = { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() };
                this.namespace = NS;
                Object.assign(this, options);
            }
            on() {}
        }
        const create = proxyquire.noCallThru().load('./main', {
            '@iobroker/adapter-core': { Adapter: MockAdapter },
        });
        const adapter = create({ name: 'sainlogic' });
        const { objects, states } = tree(defs);
        adapter.getAdapterObjectsAsync = sinon.stub().callsFake(async () => objects);
        adapter.getStatesAsync = sinon.stub().callsFake(async () => states);
        adapter.delObjectAsync = sinon.stub().callsFake(async id => {
            delete objects[`${NS}.${id}`];
            delete states[`${NS}.${id}`];
        });
        adapter.sendTo = sinon.stub();
        adapter.setTimeout = sinon.stub();
        return adapter;
    }

    const OLD = Date.now() - 900 * DAY;

    it('answers findObsoleteStates with the list for the cleanup table', async () => {
        const adapter = createSainlogicInstance({
            'weather.current.co2': { ts: OLD },
            'weather.current.outdoortemp': { ts: Date.now() },
            'info.last_update': { ts: OLD },
        });
        await adapter.onMessage({
            command: 'findObsoleteStates',
            message: { days: 30 },
            from: 'system.adapter.admin.0',
            callback: { id: 1 },
        });

        const response = adapter.sendTo.firstCall.args[2];
        expect(response.native.cleanup_list.map(r => r.id)).to.deep.equal(['weather.current.co2']);
        expect(adapter.log.info).to.have.been.calledWithMatch(/more than 30 days\): 1 \{"stale":1\}/);
    });

    it('uses the days sent by the admin', async () => {
        const adapter = createSainlogicInstance({
            'weather.current.co2': { ts: Date.now() - 10 * DAY },
        });
        for (const days of [30, 7]) {
            await adapter.onMessage({
                command: 'findObsoleteStates',
                message: { days },
                from: 'system.adapter.admin.0',
                callback: { id: days },
            });
        }
        expect(adapter.sendTo.firstCall.args[2].native.cleanup_list).to.deep.equal([]);
        expect(adapter.sendTo.secondCall.args[2].native.cleanup_list.map(r => r.id)).to.deep.equal([
            'weather.current.co2',
        ]);
    });

    it('answers selectObsoleteStates with the list, all rows selected or deselected', async () => {
        const adapter = createSainlogicInstance({});
        const list = [
            { delete: false, id: 'weather.current.co2' },
            { delete: true, id: 'weather.current.pm25_co2' },
        ];
        for (const select of [true, false]) {
            await adapter.onMessage({
                command: 'selectObsoleteStates',
                message: { list, select },
                from: 'system.adapter.admin.0',
                callback: { id: 1 },
            });
        }
        expect(adapter.sendTo.firstCall.args[2].native.cleanup_list.map(r => r.delete)).to.deep.equal([true, true]);
        expect(adapter.sendTo.secondCall.args[2].native.cleanup_list.map(r => r.delete)).to.deep.equal([false, false]);
        expect(adapter.getAdapterObjectsAsync).to.not.have.been.called;
    });

    it('deletes only selected states that are still obsolete and keeps the rest of the list', async () => {
        const adapter = createSainlogicInstance({
            'weather.current.co2': { ts: OLD },
            'weather.current.pm25_co2': { ts: OLD },
            'weather.info.co2_batt': { ts: OLD },
            // was obsolete when the list was created, updated since
            'weather.current.outdoortemp': { ts: Date.now() },
            // protected instance object, sent by a manipulated list
            'info.last_update': { ts: OLD },
        });
        adapter.knownDatapoints.add('weather.current.co2');

        const list = [
            { delete: true, id: 'weather.current.co2' },
            { delete: false, id: 'weather.current.pm25_co2' },
            { delete: true, id: 'weather.info.co2_batt' },
            { delete: true, id: 'weather.current.outdoortemp' },
            { delete: true, id: 'info.last_update' },
        ];
        await adapter.onMessage({
            command: 'deleteObsoleteStates',
            message: { list, days: 30 },
            from: 'system.adapter.admin.0',
            callback: { id: 1 },
        });

        expect(adapter.delObjectAsync.args.map(args => args[0])).to.deep.equal([
            'weather.current.co2',
            'weather.info.co2_batt',
        ]);
        expect(adapter.knownDatapoints.has('weather.current.co2')).to.equal(false);
        const response = adapter.sendTo.firstCall.args[2];
        expect(response.native.cleanup_list.map(r => [r.id, r.delete])).to.deep.equal([
            ['weather.current.pm25_co2', false],
        ]);
    });

    it('keeps states that could not be deleted in the list and reports errors as response', async () => {
        const adapter = createSainlogicInstance({ 'weather.current.co2': { ts: OLD } });
        adapter.delObjectAsync = sinon.stub().rejects(new Error('permission denied'));

        await adapter.onMessage({
            command: 'deleteObsoleteStates',
            message: { list: [{ delete: true, id: 'weather.current.co2' }], days: 30 },
            from: 'system.adapter.admin.0',
            callback: { id: 1 },
        });
        expect(adapter.sendTo.firstCall.args[2].native.cleanup_list).to.deep.include({
            delete: true,
            id: 'weather.current.co2',
            reason: REASON_STALE,
            lastUpdate: adapter.sendTo.firstCall.args[2].native.cleanup_list[0].lastUpdate,
            usedBy: '',
        });
        expect(adapter.log.error).to.have.been.calledWithMatch(/Could not delete weather.current.co2/);

        adapter.getAdapterObjectsAsync = sinon.stub().rejects(new Error('db offline'));
        await adapter.onMessage({
            command: 'findObsoleteStates',
            message: {},
            from: 'system.adapter.admin.0',
            callback: { id: 2 },
        });
        expect(adapter.sendTo.secondCall.args[2]).to.deep.equal({ error: 'Error: db offline' });
    });
});

describe('Cleanup admin config', () => {
    const jsonConfig = require('./admin/jsonConfig.json');
    const ioPackage = require('./io-package.json');
    const items = jsonConfig.items.cleanup.items;

    /**
     * Evaluates a jsonConfig pattern like admin does.
     *
     * @param {string} template pattern with ${...}
     * @param {object} data form data
     */
    function evaluate(template, data) {
        return new Function('data', `return \`${template}\``)(data);
    }

    it('has native defaults and offers every reason', () => {
        expect(ioPackage.native.cleanup_days).to.equal(30);
        expect(ioPackage.native.cleanup_list).to.deep.equal([]);
        const reasonColumn = items.cleanup_list.items.find(column => column.attr === 'reason');
        expect(reasonColumn?.options?.map(o => o.value)).to.have.members([
            REASON_SWITCHED_OFF,
            REASON_STALE,
            REASON_NEVER_UPDATED,
            REASON_UNKNOWN,
        ]);
    });

    it('sends valid JSON with the buttons and only enables delete with a selection', () => {
        const list = [{ delete: true, id: 'weather.current.co2', usedBy: 'a"b' }];
        expect(JSON.parse(evaluate(items.findObsoleteStates.jsonData, { cleanup_days: '' }))).to.deep.equal({
            days: 30,
        });
        expect(
            JSON.parse(evaluate(items.deleteObsoleteStates.jsonData, { cleanup_list: list, cleanup_days: 7 })),
        ).to.deep.equal({
            list,
            days: 7,
        });

        const disabled = data => new Function('data', `return ${items.deleteObsoleteStates.disabled}`)(data);
        expect(disabled({})).to.equal(true);
        expect(disabled({ cleanup_list: [{ delete: false }] })).to.equal(true);
        expect(disabled({ cleanup_list: list })).to.equal(false);
        expect(items.deleteObsoleteStates.confirm.type).to.equal('warning');
    });

    it('selects and deselects all rows with the list from the form, only with a list', () => {
        const list = [{ delete: false, id: 'weather.current.co2', usedBy: 'a"b' }];
        for (const [key, select] of /** @type {[string, boolean][]} */ ([
            ['selectAllObsoleteStates', true],
            ['deselectAllObsoleteStates', false],
        ])) {
            const button = items[key];
            expect(button.command).to.equal('selectObsoleteStates');
            expect(button.useNative).to.equal(true);
            expect(JSON.parse(evaluate(button.jsonData, { cleanup_list: list }))).to.deep.equal({ list, select });
            expect(JSON.parse(evaluate(button.jsonData, {}))).to.deep.equal({ list: [], select });
            const disabled = data => new Function('data', `return ${button.disabled}`)(data);
            expect(disabled({})).to.equal(true);
            expect(disabled({ cleanup_list: [] })).to.equal(true);
            expect(disabled({ cleanup_list: list })).to.equal(false);
        }
    });
});

describe('Admin translations', () => {
    const fs = require('node:fs');
    const jsonConfig = require('./admin/jsonConfig.json');
    const en = require('./admin/i18n/en.json');
    const languages = fs.readdirSync('./admin/i18n').map(file => file.replace(/\.json$/, ''));

    /**
     * @param {unknown} node part of jsonConfig
     * @param {Set<string>} texts collected texts
     * @returns {Set<string>} texts
     */
    function collect(node, texts = new Set()) {
        if (Array.isArray(node)) {
            node.forEach(child => collect(child, texts));
        } else if (node && typeof node === 'object') {
            const record = /** @type {Record<string, unknown>} */ (node);
            for (const key of ['label', 'text', 'help', 'title', 'ok', 'cancel']) {
                if (typeof record[key] === 'string') {
                    texts.add(record[key]);
                }
            }
            // texts of the error and result maps of sendTo buttons
            for (const key of ['error', 'result']) {
                const map = record[key];
                if (map && typeof map === 'object') {
                    Object.values(map).forEach(text => typeof text === 'string' && texts.add(text));
                }
            }
            Object.values(record).forEach(child => collect(child, texts));
        }
        return texts;
    }
    // unit symbols (hPa, W/m², ...) are shown as they are
    const unitSymbols = new Set(
        Object.values(jsonConfig.items.units.items).flatMap(item =>
            'options' in item ? item.options.map(option => option.label) : [],
        ),
    );
    const texts = new Set([...collect(jsonConfig)].filter(text => !unitSymbols.has(text)));

    it('has exactly the texts of the admin page in every language', () => {
        expect(Object.keys(en).sort()).to.deep.equal([...texts].sort());
        for (const lang of languages) {
            expect(Object.keys(require(`./admin/i18n/${lang}.json`)).sort(), lang).to.deep.equal(
                Object.keys(en).sort(),
            );
        }
    });

    it('keeps ioBroker IDs untranslated', () => {
        // machine translation turned e.g. weather.current into clima.actual and info.fields into info.pola
        const idPattern = /\b(?:weather|info)\.[a-z_]+\b/g;
        for (const [text] of Object.entries(en)) {
            const ids = text.match(idPattern) ?? [];
            for (const lang of languages) {
                const translated = require(`./admin/i18n/${lang}.json`)[text];
                for (const id of ids) {
                    expect(translated, `${lang}: ${text}`).to.include(id);
                }
            }
        }
    });
});

describe('Guide links', () => {
    const fs = require('node:fs');
    const jsonConfig = require('./admin/jsonConfig.json');

    it('link to existing anchors of the German and English guide, one visible per language', () => {
        for (const tab of ['fields', 'cleanup']) {
            const items = jsonConfig.items[tab].items;
            for (const lang of ['de', 'en']) {
                const link = items[`guide_${tab}_${lang}`];
                const match = /\/docs\/(de|en)\/README\.md#([a-z-]+)$/.exec(link.href);
                expect(match?.[1], link.href).to.equal(lang);
                const guide = fs.readFileSync(`./docs/${lang}/README.md`, 'utf8');
                expect(guide, `${lang} anchor ${match?.[2]}`).to.include(`<a id="${match?.[2]}"></a>`);

                const hidden = _system => new Function('_system', `return ${link.hidden}`)(_system);
                expect(hidden({ language: 'de' }), `${tab} ${lang} for de`).to.equal(lang !== 'de');
                expect(hidden({ language: 'fr' }), `${tab} ${lang} for fr`).to.equal(lang === 'de');
            }
        }
    });

    it('embeds only existing images', () => {
        for (const lang of ['de', 'en']) {
            const guide = fs.readFileSync(`./docs/${lang}/README.md`, 'utf8');
            const images = [...guide.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(m => m[1]);
            expect(images, lang).to.not.be.empty;
            for (const image of images) {
                expect(fs.existsSync(`./docs/${lang}/${image}`), `${lang}: ${image}`).to.equal(true);
            }
        }
    });

    it('uses only anchors that exist in the guides', () => {
        for (const lang of ['de', 'en']) {
            const guide = fs.readFileSync(`./docs/${lang}/README.md`, 'utf8');
            const anchors = new Set([...guide.matchAll(/<a id="([^"]+)"><\/a>/g)].map(m => m[1]));
            for (const [, target] of guide.matchAll(/\]\(#([^)]+)\)/g)) {
                expect(anchors, `${lang}: #${target}`).to.include(target);
            }
        }
    });
});
