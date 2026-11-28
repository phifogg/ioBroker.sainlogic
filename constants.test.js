const { expect } = require('chai');
const { DATAFIELDS } = require('./lib/constants');

/**
 * Returns the DATAFIELDS entry with the given id or fails the test.
 *
 * @param {string} id Datapoint ID
 */
function fieldById(id) {
    const definition = DATAFIELDS.find(field => field.id === id);
    if (!definition) {
        throw new Error(`DATAFIELDS entry ${id} not found`);
    }
    return definition;
}

// Payload fields observed with a WS3900A running firmware V1.4.7.
describe('WS3900A V1.4.7 Ecowitt listener fields', () => {
    const expectedFields = [
        ['heap', 'heap'],
        ['interval', 'interval'],
        ['last24hrain', 'last24hrainin'],
        ['vpd', 'vpd'],
        ['console_batt', 'console_batt'],
    ];

    for (const [id, payloadField] of expectedFields) {
        it(`maps ${payloadField} to ${id}`, () => {
            const definition = fieldById(id);

            expect(definition.ecowitt).to.be.a('string');
            expect(payloadField).to.match(new RegExp(String(definition.ecowitt)));
        });
    }

    it('converts last24hrainin from inches to millimeters', () => {
        const definition = fieldById('last24hrain');

        expect(definition.unit).to.equal('mm');
        expect(definition.listener_conversion).to.equal('roundTo(x * 25.4, 1)');
    });

    it('converts VPD from inHg to hPa', () => {
        const definition = fieldById('vpd');

        expect(definition.unit).to.equal('hPa');
        expect(definition.listener_conversion).to.equal('roundTo(x * 33.86, 1)');
    });

    it('treats the console battery value as voltage', () => {
        const definition = fieldById('console_batt');

        expect(definition.unit).to.equal('V');
        expect(definition.role).to.equal('value.voltage');
    });
});
