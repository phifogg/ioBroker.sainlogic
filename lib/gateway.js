/* jslint node: true */

'use strict';

const got = require('@esm2cjs/got').default;

const { DATAFIELDS } = require('./constants');
const { parseLiveData } = require('./livedata');
const { SOURCE_GATEWAY } = require('./watchdog');

const LIVEDATA_TIMEOUT_MS = 10 * 1000;

/**
 * Gateway class
 *
 */
class Gateway {
    /**
     * @param {string} gw_address IP Address of the gateway to query
     * @param {object} adapter web adapter object
     * @param {boolean} [readLiveData] also read the weather data of the gateway
     * @returns object instance
     */
    constructor(gw_address, adapter, readLiveData = false) {
        this.gateway_address = gw_address;
        this.readLiveData = readLiveData;
        this.adapter = adapter;
    }

    /**
     * execute fetching data from the gateway
     */
    run() {
        if (this.readLiveData) {
            this.fetchLiveData();
        }

        // create or update main gateway node in IOB states
        this.create_channel(this, 'gateway');

        // construt get_iot_device_list URL
        const gw_url = new URL(`http://${this.gateway_address}/get_iot_device_list`);

        got(gw_url, { method: 'GET', retry: { limit: 0 } })
            .then(got_response => {
                this.adapter.log.debug(`Gateway URL: + ${got_response.requestUrl}`);
                this.adapter.log.debug(`Gateway response body: ${got_response.body}`);

                // parse response and create states
                const device_list = JSON.parse(got_response.body).command;
                if (!this.readLiveData) {
                    // otherwise the weather data decides whether the gateway delivers data
                    this.adapter.watchdog?.feed(SOURCE_GATEWAY);
                }

                device_list.forEach(device => {
                    this.create_channel(this, `gateway.${device.id}`);

                    // fetch details for device
                    const device_url = new URL(`http://${this.gateway_address}/parse_quick_cmd_iot`);
                    const device_cmd = `{"command":[{"cmd":"read_device","id":${device.id},"model":${device.model}}]}`;
                    got(device_url, { method: 'POST', retry: { limit: 0 }, body: device_cmd })
                        .then(got_response => {
                            this.adapter.log.debug(`Gateway URL: + ${got_response.requestUrl}`);
                            this.adapter.log.debug(`Gateway response body: ${got_response.body}`);

                            const device_info = JSON.parse(got_response.body).command;
                            if (device_info) {
                                this.updateIODataStore(`gateway.${device.id}`, device_info);
                            }
                        })
                        .catch(error => {
                            this.adapter.log.info(`Gateway device ${device.id} request failed: ${error}`);
                        });
                });
            })
            .catch(error => {
                if (this.readLiveData) {
                    // not every gateway supports IoT devices
                    this.adapter.log.debug(`Gateway IoT device list not available: ${error}`);
                } else {
                    this.adapter.log.info(error);
                }
            });
    }

    /**
     * Reads the weather data from the local HTTP API of the gateway (GW1100, GW2000, GW3000, ...).
     *
     * @returns {Promise<void>} resolves when the data is processed, also after an error
     */
    async fetchLiveData() {
        try {
            const response = await got(new URL(`http://${this.gateway_address}/get_livedata_info`), {
                method: 'GET',
                retry: { limit: 0 },
                timeout: { request: LIVEDATA_TIMEOUT_MS },
            });
            this.adapter.log.debug(`Gateway live data: ${response.body}`);
            this.updateLiveData(JSON.parse(response.body));
        } catch (error) {
            this.adapter.log.info(`Reading weather data from gateway ${this.gateway_address} failed: ${error}`);
        }
    }

    /**
     * Writes the weather data of the gateway to the same states as listener and scheduler.
     *
     * @param {unknown} livedata parsed `get_livedata_info` response
     */
    updateLiveData(livedata) {
        const values = parseLiveData(livedata);
        if (!values.length) {
            this.adapter.log.info('Gateway sent no weather data');
            return;
        }
        this.adapter.watchdog?.feed(SOURCE_GATEWAY);

        /** @type {Record<string, string | number>} */
        const states = {};
        for (const { key, raw, datafield, target, value, problem, setting } of values) {
            this.adapter.fieldRegistry?.record('gateway', key, {
                datafield,
                target,
                // an unsupported unit stays visible in the overview of the received fields
                sample: raw,
                protocolKey: setting,
            });
            if (!target) {
                continue;
            }
            if (this.adapter.fieldFilter?.isEnabled('gateway', key, target) === false) {
                this.adapter.log.debug(`Skipping ${target}: switched off in field settings`);
            } else if (value == null) {
                this.adapter.log.debug(`Skipping ${target} (${key}): ${problem}`);
            } else {
                states[target] = value;
            }
        }
        this.adapter.setStates(new Date(), states);
    }

    /**
     * Funktion zum Suchen eines Elements nach zwei Attributen
     *
     * @param id ID des gesuchten Datenfeldes
     * @returns Das gefundene Datenfeld-Objekt oder undefined, wenn nicht gefunden
     */
    findDataFieldByID(id) {
        return DATAFIELDS.find(item => item['gateway'] === id);
    }

    /**
     * Update the IOBroker data store with the fetched data
     *
     * @param channel IO Broker chanel
     * @param json_data JSON data fetched from the gateway
     */
    updateIODataStore(channel, json_data) {
        const myobj = {};

        json_data = json_data[0];

        for (const name in json_data) {
            this.adapter.log.debug(`Found prop ${name} in json_data: ${json_data[name]}`);
            const datafield = this.findDataFieldByID(name);
            const c_id = datafield ? `${channel}.${datafield.id}` : null;
            this.adapter.fieldRegistry?.record('gateway', name, {
                datafield: datafield?.id ?? null,
                target: c_id,
                sample: json_data[name],
            });

            if (c_id && this.adapter.fieldFilter?.isEnabled('gateway', name, c_id) === false) {
                this.adapter.log.debug(`Skipping ${c_id}: switched off in field settings`);
            } else if (datafield) {
                this.adapter.log.debug(`DATAFIELD found for this property: ${JSON.stringify(datafield)}`);

                myobj[c_id] = json_data[name];

                if (datafield.gateway_conversion != null) {
                    myobj[c_id] = datafield.gateway_conversion(myobj[c_id]);
                }

                this.adapter.verify_datapoint(c_id, this.adapter, datafield, name, myobj[c_id]).catch(err => {
                    this.adapter.log.error(`Error updating datapoint ${c_id}: ${err}`);
                });
            }
        }

        //this.adapter.setStates(new Date(), myobj);
    }

    /**
     * creates a new channel in the iobroker object tree
     *
     * @param that adapter instance
     * @param obj_id object id to create
     */
    create_channel(that, obj_id) {
        that.adapter.getObject(obj_id, function (err, obj) {
            if (err || obj == null) {
                that.adapter.setObjectNotExists(obj_id, {
                    type: 'channel',
                    common: {
                        name: 'gateway',
                    },
                });
            }
        });
    }
}

module.exports = Gateway;
