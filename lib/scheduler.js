/* jslint node: true */

'use strict';

const { COMMANDS, DATAFIELDS } = require('./constants');
const Gateway = require('./gateway');
const { SOURCE_SCHEDULER } = require('./watchdog');

const net = require('node:net');

const SOCKET_TIMEOUT_MS = 10000;

/**
 * @typedef {object} ParserNode
 * @property {string} [varName] Field name
 * @property {string} [type] Field type, e.g. uint16be
 * @property {ParserNode} [next] Next field in the chain
 */

/** @type {WeakMap<object, Map<string, number>>} */
const sentinelCache = new WeakMap();

/**
 * Collects the "no value" placeholder of every unsigned field of a binary parser.
 * The station reports missing/uninitialised readings as all bits set (e.g. 0xffff for uint16).
 *
 * @param {ParserNode | undefined} parser binary-parser instance of a scheduler command
 * @returns {Map<string, number>} field name -> placeholder value
 */
function getNoValueSentinels(parser) {
    let sentinels = parser ? sentinelCache.get(parser) : undefined;
    if (sentinels) {
        return sentinels;
    }
    sentinels = new Map();
    for (let node = parser; node; node = node.next) {
        const bits = /^uint(8|16|32)/.exec(node.type ?? '')?.[1];
        if (node.varName && bits) {
            sentinels.set(node.varName, 2 ** Number(bits) - 1);
        }
    }
    if (parser) {
        sentinelCache.set(parser, sentinels);
    }
    return sentinels;
}

/**
 * Scheduler class
 */
class Scheduler {
    /**
     * @param {object} config configuration object
     * @param {object} adapter web adapter object
     * @returns object instance
     */
    constructor(config, adapter) {
        this.ws_address = config.ws_address;
        this.port = config.ws_port;
        this.interval = config.ws_freq;
        this.gw_address = config.gw_address;
        this.gw_getlivedata = config.gw_getlivedata === true;
        /** @type {Gateway | null} */
        this.gateway = null;
        this.adapter = adapter;

        this.activeCalls = [];

        // select activated calls
        for (const cmd of COMMANDS) {
            if (cmd.configurable) {
                const cfg = cmd.config_variable;

                if (cfg && config[cfg]) {
                    adapter.log.info(`Scheduler call ${cmd.config_variable} activated`);
                    this.activeCalls.push(cmd);
                }
            }
        }

        this.fwClient = new net.Socket();
        // firmware
        this.fwClient.on('data', this.parse_response.bind(this));
        this.fwClient.on('close', this.fwClient_close.bind(this));
        this.fwClient.on('error', this.server_error.bind(this));
        this.fwClient.on('timeout', () => {
            this.adapter.log.warn(`Connection timeout on ${this.ws_address || '0.0.0.0'}:${this.port}`);
            this.fwClient.destroy();
        });
        this.fwClientConnected = false;
        this.rxBuffer = Buffer.alloc(0);

        this.schedule_timer = null;
        this.run = 0;

        this.adapter.log.debug(`Weatherstation IP: ${this.ws_address}`);
        this.adapter.log.debug(`Weatherstation port: ${this.port}`);
        this.adapter.log.debug(`Scheduler Interval: ${this.interval}`);
    }

    /**
     * Clears the interval.
     * Falls back to the global timer functions for non-adapter use.
     *
     * @param {NodeJS.Timeout | number} timer The timer to clear
     */
    clearInterval(timer) {
        if (this.adapter && typeof this.adapter.clearInterval === 'function') {
            return this.adapter.clearInterval(timer);
        }
        return clearInterval(timer);
    }

    /**
     *  starts the scheduler
     */
    start() {
        if (this.interval > 0) {
            this.schedule_timer = this.adapter.setInterval(() => this.getUpdateFromWS(), this.interval * 1000);
        } else {
            this.adapter.log.error('Configuration error, interval cannot be 0');
        }
    }

    /**
     *  stops the scheduler
     */
    stop() {
        if (this.schedule_timer) {
            this.clearInterval(this.schedule_timer);
        }
        this.fwClient.destroy();
    }

    /**
     *  gets update from weather station
     */
    getUpdateFromWS() {
        if (this.fwClientConnected) {
            this.adapter.log.info(
                'Scheduler was not finished getting data from former run, check details or increase interval',
            );
            // We are still connected, so last request was somehow timed out?
            this.fwClient.destroy();
        }
        this.adapter.log.debug('Scheduler pulling for new data');

        this.run = 0;
        this.rxBuffer = Buffer.alloc(0);

        if (this.ws_address && this.activeCalls.length > 0) {
            this.fwClient.connect(this.port, this.ws_address, () => {
                this.fwClientConnected = true;
                this.client_connect();
            });
            // after connect(): it would fire on an idle socket and is ignored on a destroyed one
            this.fwClient.setTimeout(SOCKET_TIMEOUT_MS);
        }

        // IoT devices (WFC01) and, if switched on, weather data of an Ecowitt gateway
        if (this.gw_address) {
            this.gateway ??= new Gateway(this.gw_address, this.adapter, this.gw_getlivedata);
            this.gateway.run();
        }
    }

    /**
     *  error handler for server
     *
     * @param e Error object
     */
    server_error(e) {
        this.adapter.log.error(`Connection error on ${this.ws_address || '0.0.0.0'}:${this.port}: ${e}`);
    }

    /**
     * connects to the weather station client
     */
    client_connect() {
        const current_call = this.activeCalls[this.run];
        if (!current_call) {
            this.adapter.log.warn('No active scheduler calls configured');
            this.fwClient.destroy();
            return;
        }

        this.adapter.log.debug(`Scheduler connected to weather station run ${current_call.command}`);
        this.fwClient.write(new Uint8Array(current_call.command));
    }

    /**
     * parses the response from the weather station
     *
     * @param data Data buffer received from the weather station
     */
    parse_response(data) {
        this.adapter.log.debug(`FW Scheduler Received data string: ${data.toString('hex')}`);

        this.rxBuffer = Buffer.concat([this.rxBuffer, data]);
        if (this.rxBuffer.length < 6) {
            return;
        }

        let objData;
        try {
            objData = COMMANDS[0].parser.parse(this.rxBuffer);
        } catch {
            return;
        }

        this.adapter.log.debug(`Data Command received: ${objData.command} subcommand ${objData.subcommand}`);
        let dataparser, channel;

        for (const cmd of this.activeCalls) {
            if (
                Number(cmd.command_int) === Number(objData.command) &&
                Number(cmd.subcommand_int) === Number(objData.subcommand)
            ) {
                dataparser = cmd.parser;
                channel = cmd.channel;

                // Wait for more TCP chunks if the buffer is shorter than expected
                if (cmd.expectedBytes && this.rxBuffer.length < cmd.expectedBytes) {
                    return;
                }
                break;
            }
        }

        if (dataparser) {
            try {
                objData = dataparser.parse(this.rxBuffer);
            } catch {
                // Wait for additional TCP chunks if the frame is not complete yet
                return;
            }
            this.rxBuffer = Buffer.alloc(0);
            this.adapter.log.debug(`Data object: ${JSON.stringify(objData)}`);
            this.adapter.watchdog?.feed(SOURCE_SCHEDULER);
            this.updateIODataStore(channel, objData, dataparser);
        } else {
            this.rxBuffer = Buffer.alloc(0);
            this.adapter.log.error(
                `Scheduler received data for unkown command ${objData.command} subcommand ${objData.subcommand}`,
            );
        }

        this.run++;

        if (this.run < this.activeCalls.length) {
            this.client_connect();
        } else {
            this.fwClient.destroy();
        }
    }

    /**
     *  updates the IOBroker data store with the received JSON data
     *
     * @param channel Channel to update
     * @param json_data JSON data received from the weather station
     * @param [parser] binary parser the data was decoded with (used to detect "no value" placeholders)
     */
    updateIODataStore(channel, json_data, parser) {
        this.adapter.log.debug('Scheduler updating IOBroker states');

        const myobj = {};
        const sentinels = getNoValueSentinels(parser);

        for (const attr in DATAFIELDS) {
            // check if this has a mapping to the a data point
            const c_id = `${channel}.${DATAFIELDS[attr].id}`;
            const field = DATAFIELDS[attr].scheduler;

            if (field != null && json_data[field] != null) {
                const noValue = sentinels.get(field) === json_data[field];
                this.adapter.fieldRegistry?.record('scheduler', field, {
                    datafield: DATAFIELDS[attr].id,
                    target: c_id,
                    sample: noValue ? null : json_data[field],
                });
                if (this.adapter.fieldFilter?.isEnabled('scheduler', field, c_id) === false) {
                    this.adapter.log.debug(`Skipping ${c_id}: switched off in field settings`);
                    continue;
                }
                if (noValue) {
                    this.adapter.log.debug(`Skipping ${c_id}: station reported no value (${json_data[field]})`);
                    continue;
                }
                myobj[c_id] = json_data[field];

                if (DATAFIELDS[attr].scheduler_conversion != null) {
                    myobj[c_id] = DATAFIELDS[attr].scheduler_conversion(myobj[c_id]);
                }
            }
        }

        this.adapter.setStates(new Date(), myobj);
    }

    /**
     *  closes the weather station client connection
     */
    fwClient_close() {
        this.adapter.log.debug('FW Scheduler Connection closed');
        this.fwClientConnected = false;
        this.rxBuffer = Buffer.alloc(0);
    }
}

module.exports = Scheduler;
