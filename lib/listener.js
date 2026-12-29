/* jslint node: true */

'use strict';

const http = require('node:http');
const got = require('@esm2cjs/got').default;

const { parse } = require('node:querystring');

const { PROT_WU, PROT_EW, DATAFIELDS } = require('./constants');
const { registerUsedResource } = require('./usedResources');
const { SOURCE_LISTENER } = require('./watchdog');

const MAX_POST_BODY_BYTES = 1024 * 1024;
// placeholder the station firmware sends for sensors that are not connected, e.g. "-9999" or "-9999.0"
const MISSING_SENSOR_VALUE = /^-9999(\.0*)?$/;
// raw payload added by the listener itself, not a key sent by the station
const INTERNAL_RAW_PAYLOAD = 'last_listener_update';
// upload protocol parameters, not sensor values: recorded in the field registry, but not reported as unmapped
const PROTOCOL_KEYS = {
    [PROT_WU]: new Set(['ID', 'PASSWORD', 'action', 'realtime', 'rtfreq']),
    [PROT_EW]: new Set(['PASSKEY']),
};

/**
 * Listener class
 *
 * @param {string} address IP Address to listen on
 * @param {number} port Port to listen on
 * @param {string} path URL / Path whrer updates come in
 * @param {object} adapter web adapter object
 * @returns {object} object instance
 */
class Listener {
    /**
     * @param {string} address IP Address to listen on
     * @param {number} port Port to listen on
     * @param {string} path URL / Path whrer updates come in
     * @param {string} protocol Protocol used (WU or EW)
     * @param {string} fwd_url Forward URL (if any)
     * @param {object} adapter web adapter object
     */
    constructor(address, port, path, protocol, fwd_url, adapter) {
        this.address = address === 'listenOnAllPorts' ? '' : address;
        this.port = port;
        this.path = path;
        this.protocol = protocol;
        this.forward_url = fwd_url;
        this.adapter = adapter;
        this.webServer = null;

        this.adapter.log.debug(`Listener IP: ${this.address}`);
        this.adapter.log.debug(`Listener port: ${this.port}`);
        this.adapter.log.debug(`Listener path: ${this.path}`);
        this.adapter.log.debug(`Listener protocol: ${this.protocol}`);
        this.adapter.log.debug(`Forward URL: ${this.forward_url}`);
    }

    /**
     * starts the listener
     */
    start() {
        this.adapter.log.info('Starting Listener');
        try {
            /**
             * @param {import('node:http').IncomingMessage} request
             * @param {import('node:http').ServerResponse} response
             */
            this.webServer = http.createServer((request, response) => {
                let my_body;
                let json_response;

                const my_url = new URL(request.url || '/', 'http://localhost');
                const my_path = my_url.pathname;

                // Wunderground
                switch (this.protocol) {
                    case PROT_WU:
                        json_response = Object.fromEntries(my_url.searchParams.entries());

                        if (my_path == this.path) {
                            const rawPayload = JSON.stringify(json_response);
                            this.adapter.log.debug(`Listener received WU update: ${rawPayload}`);

                            response.writeHead(200, { 'Content-Type': 'text/html' });
                            response.end();
                            this.adapter.watchdog?.feed(SOURCE_LISTENER);
                            this.adapter.setStates(
                                new Date(),
                                this.extract_values({ ...json_response, last_listener_update: rawPayload }),
                            );

                            this.forwardRequest({ searchParams: json_response, method: 'GET' });
                        } else {
                            this.adapter.log.warn(`Listener received illegal request: ${request.url}`);
                            response.writeHead(400, { 'Content-Type': 'text/html' });
                            response.end();
                        }
                        break;
                    case PROT_EW:
                        if (request.method == 'POST' && my_path == this.path) {
                            my_body = '';
                            let bodyBytes = 0;
                            let bodyExceeded = false;

                            request.on('data', chunk => {
                                if (bodyExceeded) {
                                    return;
                                }
                                bodyBytes += chunk.length;
                                if (bodyBytes > MAX_POST_BODY_BYTES) {
                                    bodyExceeded = true;
                                    this.adapter.log.warn(
                                        `Listener rejected oversized POST body (> ${MAX_POST_BODY_BYTES} bytes)`,
                                    );
                                    response.writeHead(413, { 'Content-Type': 'text/plain' });
                                    response.end('Payload Too Large');
                                    request.destroy();
                                    return;
                                }
                                my_body += chunk.toString();
                            });
                            request.on('end', () => {
                                if (bodyExceeded) {
                                    return;
                                }
                                this.adapter.log.debug(`Listener body is ${my_body}`);
                                json_response = parse(my_body);
                                const rawPayload = JSON.stringify(json_response);
                                this.adapter.log.debug(`Listener received EW update: ${rawPayload}`);
                                response.end('ok');
                                this.adapter.watchdog?.feed(SOURCE_LISTENER);
                                this.adapter.setStates(
                                    new Date(),
                                    this.extract_values({ ...json_response, last_listener_update: rawPayload }),
                                );

                                // forwarding needs to happen when request is complete, otherwise we send empty payload
                                this.forwardRequest({ method: 'POST', body: my_body });
                            });
                        } else {
                            this.adapter.log.warn(
                                `Listener received illegal request: (${request.method}) ${request.url}`,
                            );
                            response.writeHead(400, { 'Content-Type': 'text/html' });
                            response.end();
                        }
                        break;
                }
            });

            this.webServer.on('error', this.server_error.bind(this));
            this.webServer.listen(this.port, this.address, () => {
                registerUsedResource(
                    this.adapter,
                    'tcpPort',
                    this.address ? { port: Number(this.port), bind: this.address } : { port: Number(this.port) },
                ).catch(() => {});
            });
        } catch (e) {
            this.adapter.log.error(`Something else went wrong on starting our Listener: ${e}`);
        }
    }

    /**
     * Forwards the received payload to the configured forward URL, if any.
     *
     * @param {object} requestOptions Options passed to `got` (method, searchParams or body)
     */
    forwardRequest(requestOptions) {
        if (!this.forward_url) {
            return;
        }

        let fwd_url;
        try {
            fwd_url = new URL(this.forward_url);
        } catch (error) {
            this.adapter.log.error(`Invalid forward URL "${this.forward_url}": ${error}`);
            return;
        }

        got(fwd_url, { ...requestOptions, retry: { limit: 0 } })
            .then(got_response => {
                this.adapter.log.debug(`Forward URL: + ${got_response.requestUrl}`);
                this.adapter.log.debug(`Forward response body: ${got_response.body}`);
            })
            .catch(error => {
                this.adapter.log.info(error);
            });
    }

    /**
     * stops the listener
     *
     * @returns {Promise<void>} resolves when the HTTP server has closed
     */
    stop() {
        return new Promise(resolve => {
            if (this.webServer) {
                this.webServer.close(() => {
                    this.adapter.log.info('Listener closed.');
                    resolve();
                });
                // drop idle keep-alive connections so close() does not hang on shutdown
                this.webServer.closeAllConnections();
            } else {
                resolve();
            }
        });
    }

    /**
     * error handler for server
     *
     * @param e Error object
     */
    server_error(e) {
        if (e.toString().includes('EACCES') && this.port <= 1024) {
            this.adapter.log.error(
                `node.js process has no rights to start server on the port ${this.port}.\n` +
                    `Do you know that on linux you need special permissions for ports under 1024?\n` +
                    `You can call in shell following scrip to allow it for node.js: "iobroker fix"`,
            );
        } else {
            this.adapter.log.error(`Cannot start server on ${this.address || '0.0.0.0'}:${this.port}: ${e}`);
        }
    }

    /**
     * Extracts the values from the received JSON response
     *
     * @param json_response JSON Object received from the listener
     * @returns array of extracted values
     */
    extract_values(json_response) {
        /** @type {Record<string, string | number>} */
        const myobj = {};
        const protocol = this.protocol;
        const registry = this.adapter.fieldRegistry;

        for (const dataelement in json_response) {
            let element_index = '';
            let target_data_point = null;

            for (const def of DATAFIELDS) {
                const pattern = def[protocol];
                if (!pattern) {
                    continue;
                }
                const retval = dataelement.match(pattern);
                if (retval) {
                    target_data_point = def;
                    if (retval.length == 2) {
                        element_index = retval[1];
                    }
                    break;
                }
            }

            // expecting only one target data point to store value
            if (target_data_point?.channels?.length) {
                // Select first channel entry of datapoint of channel for new datapoint
                let channel = `${target_data_point.channels[0].channel}.`;

                // add element index to channel if not empty
                if (element_index && element_index != '') {
                    channel = `${channel + element_index}.`;
                }
                const c_id = channel + target_data_point.id;
                const missing = MISSING_SENSOR_VALUE.test(String(json_response[dataelement]).trim());

                if (dataelement !== INTERNAL_RAW_PAYLOAD) {
                    registry?.record(protocol, dataelement, {
                        datafield: target_data_point.id,
                        target: c_id,
                        sample: missing ? null : json_response[dataelement],
                    });
                }

                if (
                    dataelement !== INTERNAL_RAW_PAYLOAD &&
                    this.adapter.fieldFilter?.isEnabled(protocol, dataelement, c_id) === false
                ) {
                    this.adapter.log.debug(`Skipping ${c_id}(${dataelement}): switched off in field settings`);
                    continue;
                }

                // the station firmware reports -9999 for sensors that are not connected
                if (missing) {
                    this.adapter.log.debug(`Skipping ${c_id}(${dataelement}): sensor not connected (-9999)`);
                    continue;
                }

                this.adapter.log.debug(`Extracting value for ${c_id}(${dataelement})`);

                myobj[c_id] = json_response[dataelement];

                if (target_data_point.listener_conversion != null) {
                    myobj[c_id] = target_data_point.listener_conversion(myobj[c_id]);
                }
            } else {
                const custom =
                    dataelement === INTERNAL_RAW_PAYLOAD
                        ? undefined
                        : this.adapter.customFields?.get(protocol, dataelement);
                if (custom) {
                    this.extract_custom_value(myobj, dataelement, json_response[dataelement], custom);
                    continue;
                }
                this.adapter.log.debug(`No mapping found for dataelement: ${dataelement}`);
                registry?.record(protocol, dataelement, {
                    sample: json_response[dataelement],
                    protocolKey: PROTOCOL_KEYS[protocol]?.has(dataelement) ?? false,
                });
            }
        }
        return myobj;
    }

    /**
     * Converts the value of an unknown key the user mapped in the tab "Custom fields".
     *
     * @param {Record<string, string | number>} myobj values to write, by state ID (changed in place)
     * @param {string} key raw key
     * @param {unknown} raw received value
     * @param {{ id: string, def: import('./constants').DataField }} custom active custom field
     */
    extract_custom_value(myobj, key, raw, custom) {
        const missing = MISSING_SENSOR_VALUE.test(String(raw).trim());
        // datafield stays null: the key is still unknown to the adapter and keeps its suggestion
        this.adapter.fieldRegistry?.record(this.protocol, key, { target: custom.id, sample: missing ? null : raw });
        if (missing) {
            this.adapter.log.debug(`Skipping ${custom.id}(${key}): sensor not connected (-9999)`);
            return;
        }
        if (custom.def.type !== 'number') {
            myobj[custom.id] = String(raw);
            return;
        }
        const text = String(raw).trim();
        const value = Number(text);
        if (text === '' || !Number.isFinite(value)) {
            this.adapter.log.debug(`Skipping ${custom.id}(${key}): "${raw}" is not a number`);
            return;
        }
        this.adapter.log.debug(`Extracting value for custom field ${custom.id}(${key})`);
        myobj[custom.id] = custom.def.listener_conversion ? custom.def.listener_conversion(value) : value;
    }
}

module.exports = Listener;
