'use strict';

const { expect } = require('chai');
const sinon = require('sinon');
const { OLD_NAMES, getInfoDefinition, updateInfoStates } = require('./lib/infostates');
const { instanceObjects } = require('./io-package.json');

/**
 * @param {Record<string, object>} objects common of the existing objects by ID
 */
function createAdapter(objects) {
    return {
        log: { debug: sinon.stub(), warn: sinon.stub() },
        getObjectAsync: sinon.stub().callsFake(async id => (objects[id] ? { _id: id, common: objects[id] } : null)),
        extendObjectAsync: sinon.stub().resolves(),
    };
}

describe('info states', () => {
    it('have a new name for every replaced one', () => {
        for (const [id, oldNames] of Object.entries(OLD_NAMES)) {
            const definition = getInfoDefinition(id, instanceObjects);
            expect(definition?.name, id).to.be.a('string').and.not.equal('');
            expect(oldNames, id).to.not.include(definition?.name);
        }
    });

    it('get the new name and description', async () => {
        const adapter = createAdapter({ 'info.interval': { name: 'Upload interval' } });
        await updateInfoStates(adapter, instanceObjects);

        const { name, desc } = getInfoDefinition('info.interval', instanceObjects) ?? {};
        expect(name).to.contain('listener only');
        expect(adapter.extendObjectAsync).to.have.been.calledOnceWithExactly('info.interval', {
            common: { name, desc },
        });
    });

    it('keep names and descriptions of the user', async () => {
        const adapter = createAdapter({ 'info.interval': { name: 'Mein Intervall', desc: 'eigener Text' } });
        await updateInfoStates(adapter, instanceObjects);

        expect(adapter.extendObjectAsync).to.not.have.been.called;
    });

    it('are not written again once they are up to date', async () => {
        const current = Object.keys(OLD_NAMES).map(id => {
            const { name, desc } = getInfoDefinition(id, instanceObjects) ?? {};
            return [id, { name, desc }];
        });
        const adapter = createAdapter(Object.fromEntries(current));
        await updateInfoStates(adapter, instanceObjects);

        expect(adapter.extendObjectAsync).to.not.have.been.called;
    });

    it('do not stop the start on errors', async () => {
        const adapter = createAdapter({});
        adapter.getObjectAsync.rejects(new Error('db closed'));
        await updateInfoStates(adapter, instanceObjects);

        expect(adapter.log.warn).to.have.been.called;
    });
});
