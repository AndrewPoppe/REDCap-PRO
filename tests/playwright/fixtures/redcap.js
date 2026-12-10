// @ts-check
/**
 * Helpers for REDCap itself (not REDCap-PRO): logging in, the REDCap API, creating
 * projects, user rights, and enabling/configuring external modules.
 *
 * Wherever REDCap offers an API, the helpers use it instead of the UI. That keeps test
 * setup fast and independent of markup changes between REDCap versions, and leaves the
 * browser for the thing under test: REDCap-PRO.
 */
const fs = require('fs');
const path = require('path');
const { config } = require('./config');

/** REDCap version (e.g. "17.6.7"); global-setup.js fills in REDCAP_VERSION when it was not given */
function redcapVersion() {
    const version = (process.env.REDCAP_VERSION || config.redcapVersion).replace(/^redcap_v/, '');
    if (!version) throw new Error('REDCAP_VERSION is not known yet: global-setup.js has not run');
    return version;
}

/**
 * Absolute URL of a file in the REDCap version directory
 * @param {string} [relativePath] e.g. "ProjectSetup/index.php?pid=3"
 */
function versionUrl(relativePath = '') {
    return `${config.redcapUrl}/redcap_v${redcapVersion()}/${relativePath.replace(/^\//, '')}`;
}

/**
 * Absolute URL of a REDCap-PRO page.
 * @param {string} page module page without extension, e.g. "src/manage"
 * @param {Object} [options]
 * @param {number|string} [options.pid] project ID (omit for Control Center pages)
 * @param {boolean} [options.noAuth] build the NOAUTH (participant-facing) form of the URL
 * @param {Record<string, string|number>} [options.params] extra query parameters
 */
function moduleUrl(page, options = {}) {
    const query = new URLSearchParams({ prefix: config.modulePrefix, page });
    if (options.pid !== undefined) query.set('pid', String(options.pid));
    for (const [key, value] of Object.entries(options.params || {})) query.set(key, String(value));
    let url = `${config.redcapUrl}/redcap_v${redcapVersion()}/ExternalModules/?${query.toString()}`;
    if (options.noAuth) url += '&NOAUTH';
    return url;
}

/** Path of the saved browser login state of a REDCap user (written by global-setup.js) */
function storageStatePath(/** @type {string} */ username) {
    return path.join(config.authDir, `${username}.json`);
}

/**
 * Log in to REDCap through the login form.
 * @param {import('@playwright/test').Page} page
 * @param {string} username
 * @param {string} password
 */
async function login(page, username, password) {
    await page.goto(`${config.redcapUrl}/`);
    await page.locator('#username').fill(username);
    await page.locator('#password').fill(password);
    await page.locator('#login_btn').click();
    await page.locator('#username-reference, a[href*="logout=1"]').first().waitFor({ state: 'attached', timeout: 30000 });
}

/**
 * Open a browser context with a REDCap user's saved login state (see global-setup.js).
 * REDCap ends a session after `autologout_timer` idle minutes, and a user may not have
 * been used since global setup. If the saved session has expired, the user is logged
 * in again and the new state is saved for the next context.
 * @param {import('@playwright/test').Browser} browser
 * @param {string} username
 * @returns {Promise<import('@playwright/test').BrowserContext>}
 */
async function loggedInContext(browser, username) {
    const context = await browser.newContext({ storageState: storageStatePath(username) });
    const home = await context.request.get(`${config.redcapUrl}/`);
    if (/id=['"]username['"]/.test(await home.text())) {
        const user = Object.values(config.users).find((u) => u.username === username);
        if (!user) throw new Error(`No password known for REDCap user ${username}`);
        const page = await context.newPage();
        await login(page, user.username, user.password);
        await page.close();
        await context.storageState({ path: storageStatePath(username) });
    }
    return context;
}

/**
 * Run a callback with a page logged in as the administrator, in a context of its own
 * that is closed afterwards. For beforeAll/afterAll hooks, where adminPage is not available.
 * @template T
 * @param {import('@playwright/test').Browser} browser
 * @param {(page: import('@playwright/test').Page) => Promise<T>} run
 * @returns {Promise<T>}
 */
async function asAdmin(browser, run) {
    const context = await loggedInContext(browser, config.users.admin.username);
    try {
        return await run(await context.newPage());
    } finally {
        await context.close();
    }
}

/**
 * REDCap's CSRF token for the page that is currently loaded. Needed for POSTs made
 * with page.request to REDCap's own (non-module) endpoints.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string>}
 */
async function csrfToken(page) {
    const token = await page.evaluate(() => /** @type {any} */(window).redcap_csrf_token);
    if (!token) throw new Error(`No redcap_csrf_token on ${page.url()}`);
    return token;
}

/**
 * Client for the REDCap API of one project (or, with a super token, for creating projects).
 */
class RedcapApi {
    /**
     * @param {string} token
     */
    constructor(token) {
        this.token = token;
        this.url = `${config.redcapUrl}/api/`;
    }

    /**
     * POST to the API and return the raw response.
     * @param {Record<string, string>} params
     */
    async raw(params) {
        const body = new URLSearchParams({ token: this.token, format: 'json', returnFormat: 'json', ...params });
        return fetch(this.url, { method: 'POST', body });
    }

    /**
     * POST to the API, fail on an HTTP error, and return the body as text.
     * @param {Record<string, string>} params
     */
    async text(params) {
        const response = await this.raw(params);
        const text = await response.text();
        if (!response.ok) {
            throw new Error(`REDCap API ${params.content}${params.action ? '/' + params.action : ''} failed: ${response.status} ${text}`);
        }
        return text;
    }

    /**
     * POST to the API and parse the JSON response.
     * @param {Record<string, string>} params
     * @returns {Promise<any>}
     */
    async json(params) {
        return JSON.parse(await this.text(params));
    }

    projectInfo() {
        return this.json({ content: 'project' });
    }

    /** @param {Record<string, string>} [params] e.g. { records: '1' } */
    exportRecords(params = {}) {
        return this.json({ content: 'record', type: 'flat', ...params });
    }

    /** @param {Record<string, any>[]} records */
    importRecords(records) {
        return this.json({ content: 'record', type: 'flat', overwriteBehavior: 'normal', data: JSON.stringify(records) });
    }

    /**
     * The project's Logging page as data. Each entry has timestamp, username, action, details, record.
     * @param {Record<string, string>} [params] e.g. { record: '1' } or { user: 'alice' }
     * @returns {Promise<{timestamp: string, username: string, action: string, details: string, record?: string}[]>}
     */
    exportLogging(params = {}) {
        return this.json({ content: 'log', ...params });
    }

    exportUsers() {
        return this.json({ content: 'user' });
    }

    /**
     * Add users to the project or change their rights.
     * @param {Record<string, any>[]} users e.g. [{ username: 'alice', design: 1, user_rights: 1 }]
     */
    importUsers(users) {
        return this.text({ content: 'user', data: JSON.stringify(users) });
    }

    /** @param {string[]} usernames */
    deleteUsers(usernames) {
        const params = /** @type {Record<string, string>} */ ({ content: 'user', action: 'delete' });
        usernames.forEach((username, index) => { params[`users[${index}]`] = username; });
        return this.text(params);
    }

    /** @returns {Promise<{data_access_group_name: string, unique_group_name: string, data_access_group_id: number}[]>} */
    exportDags() {
        return this.json({ content: 'dag' });
    }

    /** @param {{data_access_group_name: string, unique_group_name: string}[]} dags unique_group_name "" creates a DAG */
    importDags(dags) {
        return this.text({ content: 'dag', action: 'import', data: JSON.stringify(dags) });
    }

    /** @param {{username: string, redcap_data_access_group: string}[]} mappings "" removes the user from their DAG */
    importUserDagMappings(mappings) {
        return this.text({ content: 'userDagMapping', action: 'import', data: JSON.stringify(mappings) });
    }

    /**
     * Survey link of one record (a participant-specific link, unlike the public survey link)
     * @param {string} record
     * @param {string} instrument
     */
    surveyLink(record, instrument) {
        return this.text({ content: 'surveyLink', record, instrument });
    }

    /**
     * Survey queue link of one record. The project's survey queue must be on.
     * @param {string} record
     */
    surveyQueueLink(record) {
        return this.text({ content: 'surveyQueueLink', record });
    }

    /**
     * Create a project from a REDCap XML (CDISC ODM) file. Requires a super API token.
     * @param {string} title
     * @param {string} [xmlFile] path of the project XML; without it the project is empty
     * @param {(xml: string) => string} [editXml] changes the project XML before it is sent
     * @returns {Promise<string>} the new project's API token (belonging to the super token's user)
     */
    async createProject(title, xmlFile, editXml) {
        const params = /** @type {Record<string, string>} */ ({
            content: 'project',
            data: JSON.stringify([{ project_title: title, purpose: 0 }]),
        });
        if (xmlFile) {
            const xml = fs.readFileSync(xmlFile, 'utf8');
            params.odm = editXml ? editXml(xml) : xml;
        }
        const token = (await this.text(params)).trim();
        if (!/^[A-F0-9]{32}$/.test(token)) throw new Error(`Project creation did not return a token: ${token}`);
        return token;
    }
}

/**
 * Default rights given to staff users that tests add to a project: everything a
 * typical coordinator has, including User Rights (which REDCap-PRO's Study Staff
 * page takes into account) but not project design.
 */
const DEFAULT_USER_RIGHTS = {
    design: 0,
    user_rights: 0,
    data_access_groups: 0,
    reports: 1,
    stats_and_charts: 1,
    manage_survey_participants: 1,
    logging: 1,
    record_create: 1,
    data_export: 1,
    forms: { form_1: 1 },
};

/**
 * Create a REDCap super API token for a user (or read the existing one). Must be called
 * with a page that is logged in as an administrator.
 * @param {import('@playwright/test').Page} page
 * @param {string} username
 * @returns {Promise<string>}
 */
async function getSuperToken(page, username) {
    await page.goto(versionUrl('ControlCenter/user_api_tokens.php'));
    const form = { redcap_csrf_token: await csrfToken(page) };
    const endpoint = (/** @type {string} */ action) =>
        versionUrl(`ControlCenter/user_api_ajax.php?action=${action}&api_username=${encodeURIComponent(username)}`);
    const read = async () => {
        const response = await page.request.post(endpoint('viewToken_s'), { form });
        const match = (await response.text()).match(/\b[A-F0-9]{64}\b/);
        return match ? match[0] : null;
    };
    let token = await read();
    if (!token) {
        await page.request.post(endpoint('createToken_s'), { form });
        token = await read();
    }
    if (!token) throw new Error(`Could not create a super API token for ${username}`);
    return token;
}

/**
 * Create a REDCap API token for a user of a project (or read the existing one), the way an
 * administrator does on Control Center > API Tokens. The user must already be a user of the
 * project. Creating the token also sets the user's API rights in the project; when the user
 * already has a token, it is returned and the rights are left as they are. Must be called
 * with a page that is logged in as an administrator. REDCap emails the user that their token
 * was viewed.
 * @param {import('@playwright/test').Page} page
 * @param {number|string} pid
 * @param {string} username
 * @param {Object} [rights]
 * @param {0|1} [rights.api_export] default 1
 * @param {0|1} [rights.api_import] default 1
 * @returns {Promise<string>}
 */
async function createApiToken(page, pid, username, rights = {}) {
    await page.goto(versionUrl('ControlCenter/user_api_tokens.php'));
    const form = { redcap_csrf_token: await csrfToken(page) };
    const endpoint = (/** @type {Record<string, string|number>} */ params) => {
        const query = new URLSearchParams({ api_username: username, api_pid: String(pid) });
        for (const [key, value] of Object.entries(params)) query.set(key, String(value));
        return versionUrl(`ControlCenter/user_api_ajax.php?${query.toString()}`);
    };
    await page.request.post(endpoint({
        action: 'createToken',
        api_export: rights.api_export ?? 1,
        api_import: rights.api_import ?? 1,
        api_modules: 0,
        mobile_app: 0,
    }), { form });
    const response = await page.request.post(endpoint({ action: 'viewToken' }), { form });
    const match = (await response.text()).match(/\b[A-F0-9]{32}\b/);
    if (!match) throw new Error(`Could not create an API token for ${username} in project ${pid}`);
    return match[0];
}

/**
 * Enable the module for the whole system in Control Center > External Modules > Manage.
 * Does nothing when it is already enabled.
 * @param {import('@playwright/test').Page} page logged in as an administrator
 */
async function enableModuleSystemWide(page) {
    await page.goto(versionUrl('ExternalModules/manager/control_center.php'));
    const enabledRow = page.locator(`#external-modules-enabled tr[data-module="${config.modulePrefix}"]`);
    await page.locator('#external-modules-enable-modules-button').waitFor({ state: 'visible' });
    if (await enabledRow.isVisible()) return;

    await page.locator('#external-modules-enable-modules-button').click();
    const enableButton = page.locator(`#external-modules-disabled-table tr[data-module="${config.modulePrefix}"] button.enable-button`);
    await enableButton.waitFor({ state: 'visible', timeout: 30000 });
    await enableButton.click();
    const confirmButton = page.locator('#external-modules-enable-modal .modal-footer button.enable-button');
    await confirmButton.waitFor({ state: 'visible' });
    await confirmButton.click();
    await enabledRow.waitFor({ state: 'visible', timeout: 60000 });
}

/**
 * The networks the tests reach REDCap from (Docker networks and this machine). REDCap trusts
 * the X-Forwarded-For header only from these addresses, so each participant browser can give
 * its own client address (see newParticipantContext in rcpro.js).
 */
const TEST_PROXIES = '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,127.0.0.1,::1';

/**
 * Turn on "Use X-Forwarded-For from trusted proxies" in the Control Center's Security &
 * Authentication page, with the test networks as trusted proxies. REDCap-PRO counts failed
 * logins per client address the way REDCap does (GHSA-266g-45ww-cgmq). The form is submitted
 * as a whole, as an administrator would, because the page also saves fields left out of a post.
 * Does nothing when it is already set.
 * @param {import('@playwright/test').Page} page logged in as an administrator
 */
async function trustTestProxies(page) {
    await page.goto(versionUrl('ControlCenter/security_settings.php'));
    const use = page.locator('select#use_xforwardedfor_ip');
    const proxies = page.locator('textarea#xforwardedfor_trusted_proxies');
    await use.waitFor({ state: 'attached' });
    if (await use.inputValue() === '1' && (await proxies.inputValue()).trim() === TEST_PROXIES) return;

    await use.selectOption('1');
    await proxies.fill(TEST_PROXIES);
    await Promise.all([
        page.waitForNavigation(),
        page.locator('#form input[type="submit"]').click(),
    ]);
    await page.goto(versionUrl('ControlCenter/security_settings.php'));
    if (await use.inputValue() !== '1' || (await proxies.inputValue()).trim() !== TEST_PROXIES) {
        throw new Error('Could not set the X-Forwarded-For trusted proxies on the Security & Authentication page');
    }
}

/**
 * Enable the module on a project in the project's External Modules > Manage page.
 * Does nothing when it is already enabled.
 * @param {import('@playwright/test').Page} page logged in as an administrator
 * @param {number|string} pid
 */
async function enableModuleOnProject(page, pid) {
    await page.goto(versionUrl(`ExternalModules/manager/project.php?pid=${pid}`));
    const enabledRow = page.locator(`#external-modules-enabled tr[data-module="${config.modulePrefix}"]`);
    await page.locator('#external-modules-enable-modules-button').waitFor({ state: 'visible' });
    if (await enabledRow.isVisible()) return;

    await page.locator('#external-modules-enable-modules-button').click();
    const enableButton = page.locator(`#external-modules-disabled-table tr[data-module="${config.modulePrefix}"] button.enable-button`);
    await enableButton.waitFor({ state: 'visible', timeout: 30000 });
    await enableButton.click();
    await enabledRow.waitFor({ state: 'visible', timeout: 60000 });
}

/**
 * Disable the module on a project in the project's External Modules > Manage page.
 * @param {import('@playwright/test').Page} page logged in as an administrator
 * @param {number|string} pid
 */
async function disableModuleOnProject(page, pid) {
    await page.goto(versionUrl(`ExternalModules/manager/project.php?pid=${pid}`));
    const enabledRow = page.locator(`#external-modules-enabled tr[data-module="${config.modulePrefix}"]`);
    await enabledRow.locator('button.external-modules-disable-button').click();
    await page.locator('#external-modules-disable-button-confirmed').click();
    await enabledRow.waitFor({ state: 'detached', timeout: 60000 });
}

/**
 * Save module settings the way the External Modules "Configure" dialog does, without
 * driving the dialog. Only the given keys change.
 * @param {import('@playwright/test').Page} page logged in as an administrator (any REDCap page loaded)
 * @param {number|string|null} pid project ID, or null for system settings
 * @param {Record<string, any>} settings setting key -> value (checkboxes: true/false)
 */
async function saveModuleSettings(page, pid, settings) {
    // The CSRF token is taken from a Control Center page of the same login, opened in a tab
    // of its own: module pages do not always carry a token that save-settings.php accepts,
    // and the caller's page stays where it is
    const managerPage = await page.context().newPage();
    let response;
    let text;
    try {
        await managerPage.goto(versionUrl('ExternalModules/manager/control_center.php'));
        response = await managerPage.request.post(
            versionUrl(`ExternalModules/manager/ajax/save-settings.php?pid=${pid ?? ''}&moduleDirectoryPrefix=${config.modulePrefix}`),
            { form: { settings: JSON.stringify(settings), redcap_csrf_token: await csrfToken(managerPage) } }
        );
        text = await response.text();
    } finally {
        await managerPage.close();
    }
    let status;
    try {
        status = JSON.parse(text).status;
    } catch (error) {
        status = null;
    }
    if (status !== 'success') {
        throw new Error(`Saving module settings ${JSON.stringify(settings)} failed (${response.status()}): ${text.slice(0, 500)}`);
    }
}

/**
 * Read the module's saved settings as the External Modules "Configure" dialog sees them.
 * @param {import('@playwright/test').Page} page logged in as an administrator (any REDCap page loaded)
 * @param {number|string|null} pid project ID, or null for system settings
 * @returns {Promise<Record<string, any>>} setting key -> value
 */
async function getModuleSettings(page, pid) {
    if (!/\/redcap_v/.test(page.url())) {
        await page.goto(versionUrl('ExternalModules/manager/control_center.php'));
    }
    const params = /** @type {Record<string, string>} */ ({ moduleDirectoryPrefix: config.modulePrefix });
    if (pid !== null) params.pid = String(pid);
    const response = await page.request.get(versionUrl('ExternalModules/manager/ajax/get-settings.php'), { params });
    const body = JSON.parse(await response.text());
    if (body.status !== 'success') throw new Error(`Reading module settings failed: ${JSON.stringify(body).slice(0, 500)}`);
    /** @type {Record<string, any>} */
    const result = {};
    for (const [key, entry] of Object.entries(body.settings || {})) {
        result[key] = /** @type {any} */ (entry).value;
    }
    return result;
}

/**
 * The public survey link of a project's first instrument.
 * @param {import('@playwright/test').Page} page logged in as a user with survey distribution rights
 * @param {number|string} pid
 * @returns {Promise<string>}
 */
async function publicSurveyUrl(page, pid) {
    await page.goto(versionUrl(`Surveys/invite_participants.php?pid=${pid}`));
    return page.locator('#longurl').inputValue();
}

module.exports = {
    RedcapApi,
    DEFAULT_USER_RIGHTS,
    redcapVersion,
    versionUrl,
    moduleUrl,
    storageStatePath,
    login,
    loggedInContext,
    asAdmin,
    csrfToken,
    getSuperToken,
    createApiToken,
    enableModuleSystemWide,
    trustTestProxies,
    enableModuleOnProject,
    disableModuleOnProject,
    saveModuleSettings,
    getModuleSettings,
    publicSurveyUrl,
};
