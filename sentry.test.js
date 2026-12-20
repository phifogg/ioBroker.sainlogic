'use strict';

const { expect } = require('chai');
const sinon = require('sinon');

const { reportError } = require('./lib/sentry');

function createSentry() {
    const scope = { setExtras: sinon.stub() };
    return {
        scope,
        captureException: sinon.stub(),
        withScope: sinon.spy(callback => callback(scope)),
    };
}

/**
 * @param {object | undefined} sentry the object returned by getSentryObject()
 * @param {{ plugins?: boolean }} [options] whether js-controller supports plugins
 */
function createAdapter(sentry, { plugins = true } = {}) {
    return {
        log: { debug: sinon.stub() },
        supportsFeature: sinon.stub().withArgs('PLUGINS').returns(plugins),
        getPluginInstance: sinon.stub().withArgs('sentry').returns(sentry && { getSentryObject: () => sentry }),
    };
}

describe('lib/sentry => reportError', () => {
    it('reports the error with its context', () => {
        const sentry = createSentry();
        const error = new Error('boom');

        reportError(/** @type {any} */ (createAdapter(sentry)), error, { stateId: 'weather.current.temp' });

        expect(sentry.captureException).to.have.been.calledOnceWithExactly(error);
        expect(sentry.scope.setExtras).to.have.been.calledOnceWithExactly({ stateId: 'weather.current.temp' });
    });

    it('wraps a non-Error value in an Error', () => {
        const sentry = createSentry();

        reportError(/** @type {any} */ (createAdapter(sentry)), 'plain text');

        const reported = sentry.captureException.firstCall.args[0];
        expect(reported).to.be.instanceOf(Error);
        expect(reported.message).to.equal('plain text');
        expect(sentry.scope.setExtras).not.to.have.been.called;
    });

    it('does nothing when the Sentry plugin is not active', () => {
        const adapter = createAdapter(undefined);
        expect(() => reportError(/** @type {any} */ (adapter), new Error('boom'))).not.to.throw();
    });

    it('does nothing when js-controller does not support plugins', () => {
        const sentry = createSentry();

        reportError(/** @type {any} */ (createAdapter(sentry, { plugins: false })), new Error('boom'));

        expect(sentry.captureException).not.to.have.been.called;
    });

    it('does nothing for an adapter without plugin API (unit test mocks)', () => {
        const adapter = { log: { debug: sinon.stub() } };
        expect(() => reportError(/** @type {any} */ (adapter), new Error('boom'))).not.to.throw();
    });

    it('never throws when reporting fails', () => {
        const sentry = { withScope: sinon.stub().throws(new Error('sentry down')) };
        const adapter = createAdapter(sentry);

        expect(() => reportError(/** @type {any} */ (adapter), new Error('boom'))).not.to.throw();
        expect(adapter.log.debug).to.have.been.calledOnce;
    });
});
