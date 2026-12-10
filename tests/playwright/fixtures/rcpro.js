// @ts-check
/**
 * Helpers for REDCap-PRO itself: building a test project, and the steps most tests need
 * before they can start (register a participant, enroll them, give them a password,
 * log them in on a survey).
 *
 * These helpers drive the same pages a study team and a participant use. Tests of a
 * page's own behaviour (validation messages, dialogs, ...) should work with the page
 * directly instead of going through a helper.
 */
const path = require('path');
const { expect } = require('@playwright/test');
const { config } = require('./config');
const { Mailpit } = require('./mailpit');
const {
    RedcapApi,
    DEFAULT_USER_RIGHTS,
    moduleUrl,
    enableModuleOnProject,
    saveModuleSettings,
    publicSurveyUrl,
} = require('./redcap');

/** REDCap-PRO role numbers, as used on the Study Staff page */
const ROLE = { NONE: 0, MONITOR: 1, USER: 2, MANAGER: 3 };

/** Subjects of the emails REDCap-PRO sends (lang/English.ini) */
const SUBJECT = {
    ACCOUNT: 'REDCapPRO - Account Management', // new participant and password reset
    USERNAME: 'REDCapPRO - Username',
    MFA_CODE: 'REDCapPRO Security Code',
    AUTHENTICATOR_INFO: 'REDCapPRO - Authenticator App Information',
};

const USERNAME_PATTERN = /\b\d{3}-\d{2}-\d{3}\b/;

let uniqueCounter = 0;

/**
 * A string that is unique across the whole run (and across re-runs against the same server)
 * @param {string} [prefix]
 */
function unique(prefix = '') {
    uniqueCounter += 1;
    return `${prefix}${Date.now().toString(36)}${process.pid.toString(36)}${uniqueCounter}`;
}

/**
 * An email address nobody else uses. REDCap-PRO allows one participant per address.
 * @param {string} [label] readable prefix, e.g. the test's subject
 */
function uniqueEmail(label = 'participant') {
    return `${label.replace(/[^a-z0-9]+/gi, '.').toLowerCase()}.${unique()}@example.org`;
}

/**
 * REDCap's survey queue settings (as in a project XML export) that put form_1 in the queue of every record
 */
const SURVEY_QUEUE_XML = `\t<redcap:SurveysQueueGroup>
\t\t<redcap:SurveysQueue survey_id="form_1" event_id="event_1_arm_1" active="1" auto_start="0" condition_andor="AND" condition_logic="[record_id] != ''"/>
\t</redcap:SurveysQueueGroup>`;

/**
 * @typedef {Object} TestProject
 * @property {number} pid
 * @property {string} title
 * @property {string} token   API token of the administrator for this project
 * @property {RedcapApi} api  REDCap API client for this project
 * @property {Record<string, number>} dags unique DAG name (dag_1, dag_2) -> DAG ID
 * @property {string} surveyUrl public survey link of the first instrument (form_1)
 */

/**
 * Create a REDCap project from data_files/REDCapPRO_TestProject.xml and prepare it for
 * REDCap-PRO tests. The project has:
 *   - form_1 "Form 1": public survey with a @RCPRO-SURVEY-USERNAME field (survey_username)
 *   - form_2 "Follow-up": two-page survey with Save & Return and a @RCPRO-SURVEY-USERNAME field
 *   - staff_form "Staff Form": data entry form with @RCPRO-USERNAME/-EMAIL/-FNAME/-LNAME fields
 *   - two data access groups, "DAG 1" (dag_1) and "DAG 2" (dag_2)
 *
 * @param {import('@playwright/test').Page} adminPage page logged in as the administrator
 * @param {Object} [options]
 * @param {string} [options.title] project title (made unique automatically)
 * @param {boolean} [options.enableModule] enable REDCap-PRO on the project (default true)
 * @param {Record<string, number>} [options.staff] REDCap users to add to the project, with their
 *        REDCap-PRO role, e.g. { alice: ROLE.MANAGER, bob: ROLE.USER, carol: ROLE.MONITOR, dan: ROLE.NONE }
 * @param {Record<string, Record<string, any>>} [options.rights] REDCap user rights that differ from
 *        DEFAULT_USER_RIGHTS, per username, e.g. { alice: { user_rights: 1 } }
 * @param {Record<string, string>} [options.userDags] username -> unique DAG name, e.g. { bob: 'dag_1' }
 * @param {boolean} [options.surveyQueue] turn on REDCap's survey queue, which then lists form_1
 *        for every record (default false)
 * @returns {Promise<TestProject>}
 */
async function createTestProject(adminPage, options = {}) {
    const superToken = process.env.REDCAP_SUPER_TOKEN;
    if (!superToken) throw new Error('REDCAP_SUPER_TOKEN is not set: global-setup.js has not run');

    const title = `${options.title || 'REDCapPRO Test'} ${unique()}`;
    const token = await new RedcapApi(superToken).createProject(
        title,
        path.join(config.dataDir, 'REDCapPRO_TestProject.xml'),
        options.surveyQueue ? (xml) => xml.replace('</redcap:SurveysGroup>', `</redcap:SurveysGroup>\n${SURVEY_QUEUE_XML}`) : undefined
    );
    const api = new RedcapApi(token);
    const pid = (await api.projectInfo()).project_id;

    /** @type {Record<string, number>} */
    const dags = {};
    for (const dag of await api.exportDags()) dags[dag.unique_group_name] = dag.data_access_group_id;

    const staff = options.staff || {};
    const usernames = Object.keys(staff);
    if (usernames.length > 0) {
        await api.importUsers(usernames.map((username) => ({
            username,
            ...DEFAULT_USER_RIGHTS,
            forms: { form_1: 1, form_2: 1, staff_form: 1 },
            ...(options.rights?.[username] || {}),
        })));
    }
    const userDags = Object.entries(options.userDags || {});
    if (userDags.length > 0) {
        await api.importUserDagMappings(userDags.map(([username, dag]) => ({ username, redcap_data_access_group: dag })));
    }

    if (options.enableModule !== false) {
        await enableModuleOnProject(adminPage, pid);
        if (usernames.length > 0) await setStaffRoles(adminPage, pid, staff);
    }

    const surveyUrl = await publicSurveyUrl(adminPage, pid);
    return { pid, title, token, api, dags, surveyUrl };
}

/**
 * Set the REDCap-PRO roles of REDCap users directly in the module's project settings
 * (what the Study Staff page stores). Replaces all existing role assignments.
 * @param {import('@playwright/test').Page} adminPage
 * @param {number} pid
 * @param {Record<string, number>} roles username -> ROLE.*
 */
async function setStaffRoles(adminPage, pid, roles) {
    const names = (/** @type {number} */ role) => Object.keys(roles).filter((username) => roles[username] === role);
    await saveModuleSettings(adminPage, pid, {
        managers: names(ROLE.MANAGER),
        users: names(ROLE.USER),
        monitors: names(ROLE.MONITOR),
    });
}

/**
 * The SweetAlert dialog that is currently shown
 * @param {import('@playwright/test').Page} page
 */
function swal(page) {
    return page.locator('.swal2-popup.swal2-show');
}

/**
 * @typedef {Object} Participant
 * @property {string} firstName
 * @property {string} lastName
 * @property {string} email
 * @property {string} username  REDCap-PRO username, e.g. 123-45-678
 * @property {string} [password]
 * @property {string} [createPasswordUrl] link from the account-creation email
 */

/**
 * Register a participant on the project's Register page and read the account-creation
 * email. With `enroll`, uses the "Register and Enroll" button instead of "Register".
 *
 * @param {import('@playwright/test').Page} staffPage page logged in as a REDCap user who may register
 * @param {number} pid
 * @param {Object} [options]
 * @param {string} [options.firstName]
 * @param {string} [options.lastName]
 * @param {string} [options.email] default: a unique @example.org address
 * @param {boolean} [options.enroll] also enroll the participant in the project (default false)
 * @param {string} [options.dag] label of the DAG to enroll into ("DAG 1", "DAG 2" or "Unassigned").
 *        Only asked for when the project has DAGs and the staff user is not in one. Default "Unassigned".
 * @returns {Promise<Participant>}
 */
async function registerParticipant(staffPage, pid, options = {}) {
    const mail = new Mailpit();
    const participant = {
        firstName: options.firstName || 'Test',
        lastName: options.lastName || `Participant${unique()}`,
        email: options.email || uniqueEmail(),
        username: '',
    };
    const since = Date.now();

    await staffPage.goto(moduleUrl('src/register', { pid }));
    const form = staffPage.locator('form.register-form');
    await form.locator('input[name="REDCapPRO_FName"]').fill(participant.firstName);
    await form.locator('input[name="REDCapPRO_LName"]').fill(participant.lastName);
    await form.locator('input[name="REDCapPRO_Email"]').fill(participant.email);

    if (options.enroll) {
        await form.locator('button.btn-primary').click();
        // Staff without a DAG in a project with DAGs are asked which DAG to enroll into
        const dagSelect = swal(staffPage).locator('select.swal2-select');
        const result = staffPage.locator('.swal2-popup.swal2-icon-success, .swal2-popup.swal2-icon-error');
        await expect(dagSelect.or(result).first()).toBeVisible();
        if (await dagSelect.isVisible()) {
            await dagSelect.selectOption({ label: options.dag || 'Unassigned' });
            await swal(staffPage).locator('button.swal2-confirm').click();
        }
    } else {
        await form.locator('button[name="action"][value="register"]').click();
    }
    await expect(staffPage.locator('.swal2-popup.swal2-icon-success')).toBeVisible();

    const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT, since });
    const username = email.html.match(USERNAME_PATTERN);
    const link = email.links.find((href) => href.includes('create-password'));
    if (!username || !link) {
        throw new Error(`The account-creation email has no username or create-password link:\n${email.html}`);
    }
    return { ...participant, username: username[0], createPasswordUrl: link };
}

/**
 * Enroll an already registered participant on the project's Enroll page.
 * @param {import('@playwright/test').Page} staffPage
 * @param {number} pid
 * @param {string} email the participant's email address
 * @param {string} [dag] label of the DAG ("DAG 1", ...), when the page offers a choice
 */
async function enrollParticipant(staffPage, pid, email, dag) {
    await staffPage.goto(moduleUrl('src/enroll', { pid }));
    await staffPage.locator('#REDCapPRO_Search').fill(email);
    // The page enables the Search button on keydown, click or blur of the field, not on input
    await staffPage.locator('#REDCapPRO_Search').blur();
    await staffPage.locator('#emailSearchButton').click();
    await staffPage.locator('#searchResults').getByText(email).click();
    const confirmForm = staffPage.locator('#confirm-form');
    await expect(confirmForm.locator('#email')).toHaveValue(email);
    if (dag) await confirmForm.locator('select#dag').selectOption({ label: dag });
    await confirmForm.locator('button[type="submit"]').click();
    await expect(staffPage.locator('.swal2-popup.swal2-icon-success')).toBeVisible();
}

/**
 * Open a create-password or reset-password link and set the password.
 * The page logs the participant in, so afterwards `page` holds a participant session.
 * @param {import('@playwright/test').Page} page a participant's page (never one logged in to REDCap)
 * @param {string} link
 * @param {string} [password]
 */
async function setPassword(page, link, password = config.participantPassword) {
    await page.goto(link);
    await page.locator('input[name="new_password"]').fill(password);
    await page.locator('input[name="confirm_password"]').fill(password);
    await page.locator('input[type="submit"]').click();
    await expect(page.locator('h2.title')).toHaveText(/Password Successfully (Set|Reset)/);
}

/**
 * Register a participant and set their password, in one step: the usual starting point
 * of a test that needs a participant who can log in. The password is set in a
 * throwaway browser context, so no participant session is left behind.
 *
 * @param {import('@playwright/test').Page} staffPage page logged in as a REDCap user who may register
 * @param {number} pid
 * @param {Object} [options] the options of registerParticipant(), plus:
 * @param {string} [options.firstName]
 * @param {string} [options.lastName]
 * @param {string} [options.email]
 * @param {boolean} [options.enroll] default TRUE here (unlike registerParticipant)
 * @param {string} [options.dag]
 * @param {string} [options.password]
 * @returns {Promise<Participant>}
 */
async function createParticipant(staffPage, pid, options = {}) {
    const participant = await registerParticipant(staffPage, pid, { ...options, enroll: options.enroll !== false });
    const password = options.password || config.participantPassword;
    const browser = staffPage.context().browser();
    if (!browser) throw new Error('createParticipant() needs a page that belongs to a browser');
    const context = await newParticipantContext(browser);
    try {
        await setPassword(await context.newPage(), /** @type {string} */ (participant.createPasswordUrl), password);
    } finally {
        await context.close();
    }
    return { ...participant, password };
}

/**
 * Fill in and submit the REDCap-PRO login form that is currently shown.
 * @param {import('@playwright/test').Page} page
 * @param {string} usernameOrEmail
 * @param {string} password
 */
async function submitLogin(page, usernameOrEmail, password) {
    await page.locator('input[name="username"]').fill(usernameOrEmail);
    await page.locator('input[name="password"]').fill(password);
    await page.locator('input[type="submit"]').click();
}

/**
 * Open a survey link as a participant who is not logged in yet, and log in.
 * Afterwards the page is on the survey (or on whatever REDCap-PRO shows instead:
 * the MFA page, "Not Enrolled", ...).
 * @param {import('@playwright/test').Page} page a participant's page
 * @param {string} surveyUrl
 * @param {{username: string, password?: string}} participant
 */
async function loginOnSurvey(page, surveyUrl, participant) {
    await page.goto(surveyUrl);
    await expect(page).toHaveURL(/page=src%2Flogin/);
    await submitLogin(page, participant.username, participant.password || config.participantPassword);
    await expect(page).not.toHaveURL(/page=src%2Flogin/);
}

/**
 * Switch multi-factor authentication for a project on the REDCap-PRO Settings page.
 * The page only offers MFA while the system setting `mfa-system` is on, and the
 * authenticator-app checkbox only while `mfa-authenticator-app-system` is on too.
 * @param {import('@playwright/test').Page} staffPage page logged in as an administrator or REDCap-PRO manager
 * @param {number} pid
 * @param {Object} options
 * @param {boolean} options.mfa "Checking this will require MFA."
 * @param {boolean} [options.authenticatorApp] "Allow MFA Authenticator App" (default false)
 */
async function setProjectMfa(staffPage, pid, { mfa, authenticatorApp = false }) {
    await staffPage.goto(moduleUrl('src/settings', { pid }));
    await expect(staffPage.locator('#settings-form')).toBeVisible();
    await staffPage.locator('#mfa-check').setChecked(mfa);
    const appCheckbox = staffPage.locator('#mfa-authenticator-app');
    if (mfa && (await appCheckbox.count()) > 0) await appCheckbox.setChecked(authenticatorApp);
    const submit = staffPage.locator('#rcpro-submit-button');
    // The button is enabled by the first change in the form: still disabled means nothing to save
    if (await submit.isDisabled()) return;
    await Promise.all([
        staffPage.waitForResponse((response) => response.request().method() === 'POST' && response.url().includes('src%2Fsettings')),
        submit.click(),
    ]);
    await staffPage.waitForLoadState('load');
    await closeSettingsDialog(staffPage);
}

/**
 * Close the dialog the Settings page opens after a save ("Settings saved"), if it opened one.
 * It has no button and stays until it is dismissed, hiding the page from role locators.
 * The page opens it while loading, so call this once the page has loaded.
 * @param {import('@playwright/test').Page} page
 */
async function closeSettingsDialog(page) {
    const popup = page.locator('.swal2-popup');
    if ((await popup.count()) === 0) return;
    // A failed save is not something to close and carry on from
    await expect(page.locator('.swal2-popup.swal2-icon-error')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
}

/**
 * Wait for the email with an MFA security code and return the code.
 * @param {string} address the participant's email address
 * @param {Date|number} since only emails received at or after this time
 * @returns {Promise<{code: string, email: import('./mailpit').Email}>}
 */
async function waitForMfaCode(address, since) {
    const email = await new Mailpit().waitForEmail({ to: address, subject: SUBJECT.MFA_CODE, since });
    const match = email.html.match(/Security code:\s*<strong>\s*(\d{6})\s*<\/strong>/);
    if (!match) throw new Error(`The security code email has no 6-digit code:\n${email.html}`);
    return { code: match[1], email };
}

/**
 * Type a security code into one of the MFA page's forms and submit it.
 * @param {import('@playwright/test').Locator} container `#emailMFAContainer` or `#mfaAuthenticatorContainer`
 * @param {string} code
 */
async function submitMfaCode(container, code) {
    await container.locator('input[name="mfa_token"]').fill(code);
    await Promise.all([
        container.page().waitForEvent('domcontentloaded'),
        container.locator('button[type="submit"]').click(),
    ]);
}

/**
 * The REDCapPRO_SESSID cookie of a participant's browser, which holds its REDCap-PRO session ID.
 * The cookie can be given to another browser context with `context.addCookies([cookie])`.
 * @param {import('@playwright/test').Page} page a participant's page
 * @returns {Promise<import('@playwright/test').Cookie>}
 */
async function participantSessionCookie(page) {
    const cookie = (await page.context().cookies()).find((candidate) => candidate.name === 'REDCapPRO_SESSID');
    if (!cookie) throw new Error('The participant\'s browser has no REDCapPRO_SESSID cookie');
    return cookie;
}

/**
 * The attributes of a cookie that the server sets, without its value, to check that a reissued
 * cookie is set like the one it replaces.
 * @param {import('@playwright/test').Cookie} cookie
 */
function cookieAttributes({ name, domain, path, expires, httpOnly, secure, sameSite }) {
    return { name, domain, path, expires, httpOnly, secure, sameSite };
}

/**
 * Open a project's REDCap-PRO Logs page, search it, and return the rows with the given message.
 * @param {import('@playwright/test').Page} staffPage page logged in as a REDCap user who may see the logs
 * @param {number} pid
 * @param {string} search text to search the log for, e.g. a participant's username
 * @param {string} message the log message the rows must have
 */
async function moduleLogRows(staffPage, pid, search, message) {
    await staffPage.goto(moduleUrl('src/logs', { pid }));
    await staffPage.locator('div.dt-search input').fill(search);
    // The search is sent to the server after a delay; the table says when it has been applied
    await expect(staffPage.locator('div.dt-info')).toContainText('filtered from');
    return staffPage.locator('#RCPRO_TABLE tbody tr').filter({ has: staffPage.getByRole('cell', { name: message, exact: true }) });
}

let ipCounter = 0;

/**
 * A client IP address that no other browser context of this run uses. It is in 198.18.0.0/15
 * (RFC 2544, for tests), outside the networks REDCap trusts as proxies in the tests.
 */
function uniqueClientIp() {
    ipCounter += 1;
    const n = (Date.now() + process.pid * 7919 + ipCounter * 104729) % (2 * 254 * 254);
    const octet = (/** @type {number} */ value) => (value % 254) + 1;
    return `198.${18 + Math.floor(n / (254 * 254))}.${octet(Math.floor(n / 254))}.${octet(n)}`;
}

/**
 * Open a browser context for a study participant: no REDCap login, no cookies, and its
 * own client IP address.
 *
 * REDCap-PRO counts failed logins per IP address and locks the address out. All tests
 * come from the same machine, so without separate addresses a lockout in one test would
 * block the logins of every later test. The address is sent in the X-Forwarded-For header,
 * which REDCap trusts from the test networks (see trustTestProxies in redcap.js); the header
 * is added to requests to REDCap only (sending it to the CDNs
 * that the participant pages load Bootstrap and fonts from would make those requests fail).
 *
 * @param {import('@playwright/test').Browser} browser
 * @param {Object} [options]
 * @param {string} [options.clientIp] use this address instead of a new unique one
 * @param {import('@playwright/test').BrowserContextOptions} [options.contextOptions]
 * @returns {Promise<import('@playwright/test').BrowserContext & {clientIp: string}>}
 */
async function newParticipantContext(browser, options = {}) {
    const clientIp = options.clientIp || uniqueClientIp();
    const context = await browser.newContext(options.contextOptions);
    const origin = new URL(config.redcapUrl).origin;
    await context.route(
        (url) => url.origin === origin,
        (route) => route.continue({ headers: { ...route.request().headers(), 'X-Forwarded-For': clientIp } })
    );
    return Object.assign(context, { clientIp });
}

module.exports = {
    ROLE,
    SUBJECT,
    USERNAME_PATTERN,
    unique,
    uniqueEmail,
    createTestProject,
    setStaffRoles,
    swal,
    registerParticipant,
    enrollParticipant,
    setPassword,
    createParticipant,
    submitLogin,
    loginOnSurvey,
    setProjectMfa,
    closeSettingsDialog,
    waitForMfaCode,
    submitMfaCode,
    participantSessionCookie,
    cookieAttributes,
    moduleLogRows,
    uniqueClientIp,
    newParticipantContext,
};
