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

describe('Unit definitions', () => {
    const jsonConfig = require('./admin/jsonConfig.json');
    const ioPackage = require('./io-package.json');
    const { evaluateExpression } = require('./lib/expressions');
    const unitFields = DATAFIELDS.filter(field => field.unit_config);
    const unitConfigs = [...new Set(unitFields.map(field => String(field.unit_config)))];

    /**
     * @param {string} configKey adapter config key
     * @returns {string[]} option values offered in the admin UI
     */
    function adminOptions(configKey) {
        const item = jsonConfig.items.units.items[configKey];
        if (!item) {
            throw new Error(`admin/jsonConfig.json has no ${configKey}`);
        }
        return item.options.map(option => option.value);
    }

    it('offers exactly the defined units in the admin UI and has defaults in io-package.json', () => {
        for (const configKey of unitConfigs) {
            const units = unitFields.find(field => field.unit_config === configKey)?.units ?? [];
            const options = adminOptions(configKey);
            // a config value selects a unit by display_name or (legacy) value, see Sainlogic.getDisplayUnit
            const matches = option => units.filter(unit => unit.display_name === option || unit.value === option);

            for (const option of [...options, ioPackage.native[configKey]]) {
                expect(matches(option), `${configKey}: ${option}`).to.have.length(1);
            }
            for (const unit of units) {
                expect(
                    options.some(option => matches(option)[0] === unit),
                    `${configKey}: ${unit.display_name}`,
                ).to.be.true;
            }
        }
    });

    it('stores values in a main unit without conversion that matches the field unit', () => {
        for (const field of unitFields) {
            const mainUnits = (field.units ?? []).filter(unit => unit.display_conversion == null);
            expect(mainUnits, field.id).to.have.length(1);
            expect(mainUnits[0].display_name, field.id).to.equal(field.unit);
        }
    });

    it('uses the same unit list for all fields of a unit config', () => {
        for (const configKey of unitConfigs) {
            const lists = new Set(
                unitFields.filter(field => field.unit_config === configKey).map(field => field.units),
            );
            expect(lists.size, configKey).to.equal(1);
        }
    });

    it('converts to display units and back without relevant loss', () => {
        const samples = {
            unit_rain: 25.4,
            unit_temperature: 21.5,
            unit_pressure: 1013.2,
            unit_windspeed: 36,
            unit_solar: 50000,
        };
        for (const configKey of unitConfigs) {
            const units = unitFields.find(field => field.unit_config === configKey)?.units ?? [];
            const sample = samples[configKey];
            for (const unit of units.filter(u => u.display_conversion)) {
                const shown = evaluateExpression(String(unit.display_conversion), { x: sample });
                const back = Number(evaluateExpression(String(unit.main_unit_conversion), { x: shown }));
                expect(back, `${configKey} ${unit.display_name}`).to.be.closeTo(sample, sample * 0.01);
            }
        }
    });
});
