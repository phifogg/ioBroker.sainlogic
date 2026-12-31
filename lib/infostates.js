'use strict';

const { DATAFIELDS } = require('./constants');

/**
 * Default names of earlier versions (up to 2.4.0). js-controller keeps the name of existing objects,
 * so they have to be replaced here.
 *
 * @type {Record<string, string[]>}
 */
const OLD_NAMES = {
    'info.last_update': ['Timestamp of last update received from weather station'],
    'info.last_listener_update': [
        'Content of last update recieved', // typo of earlier versions
        'Content of last update received',
        'Last data received from Listener (raw)',
    ],
    'info.fields': ['Fields received from the weather station'],
    'info.model': ['Model name of weather station'],
    'info.freq': ['Communication frequency of weather station'],
    'info.interval': ['Upload interval'],
    'info.runtime': ['seconds since weather station reset'],
    'info.dateutc': ['date and time'],
    'info.ws90cap_volt': ['voltage of the super cap'],
    'info.ws90_ver': ['ws90 version'],
    'info.wh90batt': ['voltage of the two AA cells'],
};

/**
 * Current name and description of a state in `info`.
 *
 * @param {string} id state ID without namespace
 * @param {Array<{ _id: string, common: { name: string, desc?: string } }>} instanceObjects objects of io-package.json
 * @returns {{ name: string, desc?: string } | undefined} definition, undefined if the state is unknown
 */
function getInfoDefinition(id, instanceObjects) {
    const instanceObject = instanceObjects.find(obj => obj._id === id);
    if (instanceObject) {
        return instanceObject.common;
    }
    return DATAFIELDS.flatMap(def => (def.channels ?? []).map(c => ({ ...c, id: `${c.channel}.${def.id}` }))).find(
        c => c.id === id,
    );
}

/**
 * Updates names and descriptions of existing states in `info`. Names changed by the user are kept.
 *
 * @param {object} adapter adapter instance (log, getObjectAsync, extendObjectAsync)
 * @param {Array<{ _id: string, common: { name: string, desc?: string } }>} instanceObjects objects of io-package.json
 */
async function updateInfoStates(adapter, instanceObjects) {
    for (const [id, oldNames] of Object.entries(OLD_NAMES)) {
        try {
            const definition = getInfoDefinition(id, instanceObjects);
            const obj = await adapter.getObjectAsync(id);
            if (!definition || !obj?.common) {
                continue;
            }
            /** @type {{ name?: string, desc?: string }} */
            const common = {};
            if (oldNames.includes(obj.common.name)) {
                common.name = definition.name;
            }
            if (definition.desc && !obj.common.desc) {
                common.desc = definition.desc;
            }
            if (Object.keys(common).length) {
                await adapter.extendObjectAsync(id, { common });
                adapter.log.debug(`Updated name and description of ${id}`);
            }
        } catch (error) {
            // only cosmetic, must not prevent the start
            adapter.log.warn(`Could not update the description of ${id}: ${error}`);
        }
    }
}

module.exports = { OLD_NAMES, getInfoDefinition, updateInfoStates };
