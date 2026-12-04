'use strict';

/** Feature flag of js-controller 8+, which keeps the used resources (ports, serial ports, ...) per host */
const USED_RESOURCES_FEATURE = 'CONTROLLER_USED_RESOURCES';

/**
 * The methods of js-controller 8+ used here, which older type definitions do not know yet
 *
 * @typedef {object} ResourceAdapter
 * @property {(type: string, data: Record<string, unknown>) => Promise<void>} [registerUsedResource] registers a used resource
 * @property {(feature: string) => boolean} [supportsFeature] checks a feature of js-controller
 */

/**
 * Report a resource this instance uses to js-controller, which lists it per host and warns when it is used twice.
 * Does nothing on a js-controller without the registry.
 *
 * @param {ioBroker.Adapter} adapter the adapter instance
 * @param {'tcpPort' | 'udpPort' | 'serialPort'} type the resource type
 * @param {Record<string, string | number>} data the resource, e.g. { port: 8080, bind: '0.0.0.0' } or { port: '/dev/ttyUSB0' }
 * @returns {Promise<boolean>} true if js-controller registered it
 */
async function registerUsedResource(adapter, type, data) {
    const resourceAdapter = /** @type {ResourceAdapter} */ (/** @type {unknown} */ (adapter));
    if (
        typeof resourceAdapter.registerUsedResource !== 'function' ||
        typeof resourceAdapter.supportsFeature !== 'function' ||
        !resourceAdapter.supportsFeature.call(adapter, USED_RESOURCES_FEATURE)
    ) {
        return false;
    }
    try {
        await resourceAdapter.registerUsedResource.call(adapter, type, data);
        return true;
    } catch (err) {
        adapter.log.warn(
            `Cannot report the used ${type} ${JSON.stringify(data)} to js-controller: ${/** @type {Error} */ (err).message}`,
        );
        return false;
    }
}

module.exports = { registerUsedResource };
