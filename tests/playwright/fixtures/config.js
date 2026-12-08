// @ts-check
/**
 * Test configuration. Everything that differs between environments comes from
 * environment variables, so nothing in this file has to be edited to run the suite
 * locally or in GitHub Actions.
 *
 *   REDCAP_URL      Base URL of the REDCap webroot            (default http://localhost)
 *   REDCAP_VERSION  REDCap version, e.g. 17.6.7. When it is not set, global-setup.js
 *                   reads it from the REDCap home page.
 *   MAILPIT_URL     Base URL of the Mailpit instance that captures REDCap's outgoing
 *                   email                                      (default http://localhost:8025)
 *   MODULE_PREFIX   External module prefix                    (default redcap_pro)
 *   RUN_NAME        Optional label. When set, login states, test results and the report go
 *                   to ".auth-<label>", "test-results-<label>" and "playwright-report-<label>",
 *                   so that runs against different REDCap servers can go on at the same time.
 */
const path = require('path');

const trimSlash = (/** @type {string} */ s) => s.replace(/\/+$/, '');

const runSuffix = process.env.RUN_NAME ? `-${process.env.RUN_NAME.replace(/[^a-z0-9_.-]/gi, '_')}` : '';

const config = {
    redcapUrl: trimSlash(process.env.REDCAP_URL || 'http://localhost'),
    redcapVersion: (process.env.REDCAP_VERSION || '').replace(/^redcap_v/, ''),
    mailpitUrl: trimSlash(process.env.MAILPIT_URL || 'http://localhost:8025'),
    modulePrefix: process.env.MODULE_PREFIX || 'redcap_pro',

    /** Where global-setup.js keeps login states and values discovered at run time */
    authDir: path.join(__dirname, '..', `.auth${runSuffix}`),
    outputDir: `test-results${runSuffix}`,
    reportDir: `playwright-report${runSuffix}`,
    dataDir: path.join(__dirname, '..', 'data_files'),

    /** REDCap users created by the redcap-docker testing container */
    users: {
        admin: { username: 'admin', password: 'password' },
        alice: { username: 'alice', password: 'password' },
        bob: { username: 'bob', password: 'password' },
        carol: { username: 'carol', password: 'password' },
        dan: { username: 'dan', password: 'password' },
    },

    /** A password that satisfies REDCap-PRO's default password rules */
    participantPassword: 'Str0ng!Passw0rd#1',
};

module.exports = { config };
