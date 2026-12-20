'use strict';

/**
 * Reports a caught error that points to a bug in the adapter to Sentry.
 *
 * Uncaught exceptions and unhandled rejections are reported by the ioBroker Sentry plugin itself; this is only for
 * errors the adapter catches and logs. Do not use it for expected errors such as an unreachable station, a wrong
 * configuration or a port already in use. Does nothing when the plugin is not active (disabled by the user, no
 * js-controller plugin support, unit tests).
 *
 * @param {ioBroker.Adapter} adapter the adapter instance
 * @param {unknown} error the caught error
 * @param {Record<string, unknown>} [context] additional data shown with the event, e.g. the state ID
 */
function reportError(adapter, error, context) {
    try {
        if (typeof adapter.getPluginInstance !== 'function') {
            return;
        }
        if (typeof adapter.supportsFeature === 'function' && !adapter.supportsFeature('PLUGINS')) {
            return;
        }
        const sentry = adapter.getPluginInstance('sentry')?.getSentryObject?.();
        if (!sentry) {
            return;
        }
        const exception = error instanceof Error ? error : new Error(String(error));
        sentry.withScope(scope => {
            if (context) {
                scope.setExtras(context);
            }
            sentry.captureException(exception);
        });
    } catch (reportFailure) {
        // reporting must never break the adapter
        adapter.log.debug(`Could not report error to Sentry: ${reportFailure}`);
    }
}

module.exports = { reportError };
