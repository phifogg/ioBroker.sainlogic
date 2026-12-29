/* jslint node: true */

'use strict';

const { COMMANDS } = require('./constants');

const CHECK_INTERVAL_MS = 60 * 1000;
const DEFAULT_TIMEOUT_MINUTES = 15;
// a polled source may miss this many intervals before it counts as lost
const MISSED_INTERVALS = 3;

const SOURCE_LISTENER = 'listener';
const SOURCE_SCHEDULER = 'scheduler';
const SOURCE_GATEWAY = 'gateway';

const SOURCE_LABELS = {
    [SOURCE_LISTENER]: 'Listener',
    [SOURCE_SCHEDULER]: 'Scheduler (weather station)',
    [SOURCE_GATEWAY]: 'Scheduler (gateway)',
};

/**
 * Normalizes the configured timeout. 0 switches the monitoring off, invalid values fall back to the default.
 *
 * @param {unknown} value configured timeout in minutes
 * @returns {number} timeout in minutes
 */
function normalizeTimeout(value) {
    if (value == null || value === '') {
        return DEFAULT_TIMEOUT_MINUTES;
    }
    const minutes = Number(value);
    return Number.isFinite(minutes) && minutes >= 0 ? minutes : DEFAULT_TIMEOUT_MINUTES;
}

/**
 * Watches when each active source (listener, weather station, gateway) delivered data last,
 * writes info.connection and logs outages.
 */
class Watchdog {
    /**
     * @param {object} config configuration object
     * @param {object} adapter adapter object
     */
    constructor(config, adapter) {
        this.adapter = adapter;
        this.timer = null;
        /** @type {boolean | null} */
        this.connected = null;
        /** @type {Map<string, { timeout: number, last: number, received: boolean, lost: boolean }>} */
        this.sources = new Map();

        const timeout = normalizeTimeout(config.watchdog_timeout) * 60 * 1000;

        if (config.listener_active) {
            this.addSource(SOURCE_LISTENER, timeout);
        }
        if (config.scheduler_active) {
            // never shorter than some polling intervals, otherwise long intervals cause false alarms
            const polling = timeout && Math.max(timeout, MISSED_INTERVALS * (Number(config.ws_freq) || 0) * 1000);
            if (config.ws_address && COMMANDS.some(cmd => cmd.configurable && config[cmd.config_variable ?? ''])) {
                this.addSource(SOURCE_SCHEDULER, polling);
            }
            if (config.gw_address) {
                this.addSource(SOURCE_GATEWAY, polling);
            }
        }
    }

    /**
     * @param {string} source source to watch
     * @param {number} timeout timeout in ms, 0 = never report an outage
     */
    addSource(source, timeout) {
        this.sources.set(source, { timeout, last: Date.now(), received: false, lost: false });
    }

    /**
     * starts the monitoring
     */
    start() {
        this.updateConnection();
        if ([...this.sources.values()].some(entry => entry.timeout > 0)) {
            this.timer = this.adapter.setInterval(() => this.check(), CHECK_INTERVAL_MS);
        }
    }

    /**
     * stops the monitoring and resets info.connection
     *
     * @returns {Promise<void>} resolves when the state is written
     */
    async stop() {
        if (this.timer) {
            this.adapter.clearInterval(this.timer);
            this.timer = null;
        }
        // late data must not set the connection again
        this.sources.clear();
        await this.adapter.setStateAsync('info.connection', { val: false, ack: true });
    }

    /**
     * Has to be called whenever a source delivered data.
     *
     * @param {string} source source of the data
     */
    feed(source) {
        const entry = this.sources.get(source);
        if (!entry) {
            return;
        }
        entry.last = Date.now();
        entry.received = true;
        if (entry.lost) {
            entry.lost = false;
            this.adapter.log.info(`${SOURCE_LABELS[source]}: receiving data again`);
        }
        this.updateConnection();
    }

    /**
     * Reports every source without data for longer than its timeout, once per outage.
     */
    check() {
        const now = Date.now();
        for (const [source, entry] of this.sources) {
            if (entry.lost || !entry.timeout || now - entry.last < entry.timeout) {
                continue;
            }
            entry.lost = true;
            const minutes = Math.round((now - entry.last) / 60000);
            this.adapter.log.warn(
                `${SOURCE_LABELS[source]}: no data received for ${minutes} minutes, please check the connection`,
            );
        }
        this.updateConnection();
    }

    /**
     * Writes info.connection if it changed: true if all active sources deliver data.
     */
    updateConnection() {
        const entries = [...this.sources.values()];
        const connected = entries.length > 0 && entries.every(entry => entry.received && !entry.lost);
        if (connected === this.connected) {
            return;
        }
        this.connected = connected;
        this.adapter.setStateAsync('info.connection', { val: connected, ack: true }).catch(err => {
            this.adapter.log.error(`Error updating info.connection: ${err}`);
        });
    }
}

module.exports = {
    Watchdog,
    normalizeTimeout,
    DEFAULT_TIMEOUT_MINUTES,
    SOURCE_LISTENER,
    SOURCE_SCHEDULER,
    SOURCE_GATEWAY,
};
