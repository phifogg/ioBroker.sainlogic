'use strict';

const { expect } = require('chai');
const sinon = require('sinon');

const { Watchdog, normalizeTimeout, DEFAULT_TIMEOUT_MINUTES } = require('./lib/watchdog');
const Scheduler = require('./lib/scheduler');

const MINUTE = 60 * 1000;

describe('watchdog', () => {
    /** @type {sinon.SinonFakeTimers} */
    let clock;
    /** @type {any} */
    let adapter;

    beforeEach(() => {
        clock = sinon.useFakeTimers({ now: new Date(2026, 11, 29).getTime() });
        adapter = {
            log: { debug: sinon.stub(), info: sinon.stub(), warn: sinon.stub(), error: sinon.stub() },
            setInterval: (/** @type {() => void} */ cb, /** @type {number} */ ms) => setInterval(cb, ms),
            clearInterval: (/** @type {NodeJS.Timeout} */ timer) => clearInterval(timer),
            setStateAsync: sinon.stub().resolves(),
        };
    });

    afterEach(() => {
        clock.restore();
        sinon.restore();
    });

    /**
     * @param {object} config adapter config
     */
    function create(config) {
        const watchdog = new Watchdog({ watchdog_timeout: 10, ...config }, adapter);
        watchdog.start();
        return watchdog;
    }

    const written = () => adapter.setStateAsync.args.map((/** @type {any[]} */ args) => args[1].val);

    it('normalizes the timeout', () => {
        expect(normalizeTimeout(undefined)).to.equal(DEFAULT_TIMEOUT_MINUTES);
        expect(normalizeTimeout('')).to.equal(DEFAULT_TIMEOUT_MINUTES);
        expect(normalizeTimeout('abc')).to.equal(DEFAULT_TIMEOUT_MINUTES);
        expect(normalizeTimeout(-1)).to.equal(DEFAULT_TIMEOUT_MINUTES);
        expect(normalizeTimeout('5')).to.equal(5);
        expect(normalizeTimeout(0)).to.equal(0);
    });

    it('connects with the first data, warns once per outage and reports the return', () => {
        const watchdog = create({ listener_active: true });
        expect(written()).to.deep.equal([false]);

        watchdog.feed('listener');
        watchdog.feed('listener');
        expect(written()).to.deep.equal([false, true]);

        clock.tick(9 * MINUTE);
        expect(adapter.log.warn.called).to.equal(false);
        clock.tick(30 * MINUTE);
        expect(adapter.log.warn.callCount).to.equal(1);
        expect(adapter.log.warn.firstCall.args[0]).to.include('Listener: no data received for 10 minutes');
        expect(written()).to.deep.equal([false, true, false]);

        watchdog.feed('listener');
        expect(adapter.log.info.callCount).to.equal(1);
        expect(written()).to.deep.equal([false, true, false, true]);
    });

    it('warns if no data arrives after the start', () => {
        create({ listener_active: true });
        clock.tick(11 * MINUTE);
        expect(adapter.log.warn.callCount).to.equal(1);
        expect(written()).to.deep.equal([false]);
    });

    it('is not connected while one of several sources is missing', () => {
        const watchdog = create({ listener_active: true, scheduler_active: true, ws_freq: 15, gw_address: 'gw' });
        watchdog.feed('listener');
        expect(written()).to.deep.equal([false]);
        watchdog.feed('gateway');
        expect(written()).to.deep.equal([false, true]);

        for (let i = 0; i < 12; i++) {
            clock.tick(MINUTE);
            watchdog.feed('listener');
        }
        expect(adapter.log.warn.callCount).to.equal(1);
        expect(adapter.log.warn.firstCall.args[0]).to.include('gateway');
        expect(written()).to.deep.equal([false, true, false]);
    });

    it('watches the weather station only with an address and an active command', () => {
        const base = { scheduler_active: true, ws_freq: 15 };
        expect([...create({ ...base, ws_getcurrent: true }).sources.keys()]).to.deep.equal([]);
        expect([...create({ ...base, ws_address: 'ws' }).sources.keys()]).to.deep.equal([]);
        expect([...create({ ...base, ws_address: 'ws', ws_getcurrent: true }).sources.keys()]).to.deep.equal([
            'scheduler',
        ]);
    });

    it('extends the timeout for long polling intervals', () => {
        create({ scheduler_active: true, ws_address: 'ws', ws_getcurrent: true, ws_freq: 600 });
        clock.tick(29 * MINUTE);
        expect(adapter.log.warn.called).to.equal(false);
        clock.tick(2 * MINUTE);
        expect(adapter.log.warn.callCount).to.equal(1);
    });

    it('never reports an outage with timeout 0', () => {
        const watchdog = create({
            watchdog_timeout: 0,
            listener_active: true,
            scheduler_active: true,
            gw_address: 'gw',
            ws_freq: 15,
        });
        watchdog.feed('listener');
        watchdog.feed('gateway');
        clock.tick(600 * MINUTE);
        expect(adapter.log.warn.called).to.equal(false);
        expect(written()).to.deep.equal([false, true]);
    });

    it('resets the connection on stop and ignores late data', async () => {
        const watchdog = create({ listener_active: true });
        watchdog.feed('listener');
        await watchdog.stop();
        watchdog.feed('listener');
        clock.tick(60 * MINUTE);
        expect(written()).to.deep.equal([false, true, false]);
        expect(adapter.log.warn.called).to.equal(false);
    });

    it('is fed by scheduler answers, but not by unknown ones', () => {
        adapter.setStates = sinon.stub();
        adapter.watchdog = { feed: sinon.stub() };
        const scheduler = new Scheduler({ ws_address: 'ws', ws_port: 45000, ws_freq: 15 }, adapter);
        sinon.stub(scheduler, 'updateIODataStore');
        const frame = Buffer.from([0xff, 0xff, 0x0b, 0x00, 0x06, 0x04, 0x00, 0x00]);

        scheduler.parse_response(frame);
        expect(adapter.watchdog.feed.called).to.equal(false);

        scheduler.activeCalls = /** @type {any} */ ([
            { command_int: 0x0b, subcommand_int: 0x04, channel: 'c', parser: { parse: () => ({}) }, command: [] },
        ]);
        scheduler.parse_response(frame);
        expect(adapter.watchdog.feed.args).to.deep.equal([['scheduler']]);
        scheduler.stop();
    });
});
