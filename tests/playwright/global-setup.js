// @ts-check
/**
 * Runs once before the test run:
 *   1. works out the REDCap version when REDCAP_VERSION was not given,
 *   2. logs each REDCap test user in and saves the browser state, so tests start logged in,
 *   3. creates a super API token for the administrator (used to create test projects),
 *   4. enables REDCap-PRO system-wide,
 *   5. lets REDCap read participant browsers' client addresses from X-Forwarded-For.
 * Values discovered here reach the test workers through environment variables.
 */
const fs = require('fs');
const { chromium } = require('@playwright/test');
const { config } = require('./fixtures/config');
const { login, storageStatePath, getSuperToken, enableModuleSystemWide, trustTestProxies } = require('./fixtures/redcap');

async function waitForRedcap() {
    const deadline = Date.now() + 180000;
    let lastError = '';
    while (Date.now() < deadline) {
        try {
            const response = await fetch(`${config.redcapUrl}/`);
            const html = await response.text();
            if (response.ok && /name=['"]username['"]/.test(html)) return html;
            lastError = `HTTP ${response.status}`;
        } catch (error) {
            lastError = String(error);
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    throw new Error(`REDCap did not show its login page at ${config.redcapUrl}/ within 3 minutes (${lastError})`);
}

module.exports = async () => {
    const html = await waitForRedcap();
    if (!process.env.REDCAP_VERSION) {
        const match = html.match(/redcap_v(\d+\.\d+\.\d+)/);
        if (!match) throw new Error(`Could not find the REDCap version on ${config.redcapUrl}/; set REDCAP_VERSION`);
        process.env.REDCAP_VERSION = match[1];
    }
    process.env.REDCAP_VERSION = process.env.REDCAP_VERSION.replace(/^redcap_v/, '');
    console.log(`REDCap ${process.env.REDCAP_VERSION} at ${config.redcapUrl}, Mailpit at ${config.mailpitUrl}`);

    try {
        const mailpit = await fetch(`${config.mailpitUrl}/api/v1/info`);
        if (!mailpit.ok) throw new Error(`HTTP ${mailpit.status}`);
    } catch (error) {
        throw new Error(`Mailpit is not reachable at ${config.mailpitUrl} (${error}). The tests read REDCap-PRO's emails from it.`);
    }

    fs.mkdirSync(config.authDir, { recursive: true });
    const browser = await chromium.launch();
    try {
        for (const user of Object.values(config.users)) {
            const context = await browser.newContext();
            const page = await context.newPage();
            await login(page, user.username, user.password);
            if (user.username === config.users.admin.username) {
                process.env.REDCAP_SUPER_TOKEN = await getSuperToken(page, user.username);
                await enableModuleSystemWide(page);
                await trustTestProxies(page);
            }
            await context.storageState({ path: storageStatePath(user.username) });
            await context.close();
        }
    } finally {
        await browser.close();
    }
};
