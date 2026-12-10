// @ts-check
/**
 * The REDCap-PRO module API (src/api.php): registering and enrolling participants over HTTP
 * with a REDCap project API token, with no REDCap session. Covers when the API answers
 * (system and project switches, module enabled), who may use it (token, API Import right,
 * REDCap-PRO role), the register and enroll actions with their validation and DAG rules,
 * and malformed requests. Effects are checked where a study team would see them: the
 * account email in Mailpit, the Manage Participants and Enroll pages, and the project's
 * REDCap-PRO Logs.
 */
const { test, expect } = require('../fixtures/test');
const { config } = require('../fixtures/config');
const {
    moduleUrl,
    csrfToken,
    createApiToken,
    saveModuleSettings,
    getModuleSettings,
    disableModuleOnProject,
    asAdmin,
} = require('../fixtures/redcap');
const {
    ROLE,
    SUBJECT,
    USERNAME_PATTERN,
    unique,
    uniqueEmail,
    createTestProject,
    registerParticipant,
    setPassword,
    loginOnSurvey,
    moduleLogRows,
} = require('../fixtures/rcpro');

/** @typedef {import('@playwright/test').Page} Page */

const API_URL = `${config.redcapUrl}/api/?type=module&prefix=${config.modulePrefix}&page=src%2Fapi&NOAUTH`;

/** Messages of src/api.php (lang/English.ini api_error1-4) and of the API classes */
const TEXT = {
    invalidAction: 'Invalid API action',
    notEnabled: 'API is not enabled for this project',
    invalidPayload: 'Invalid API payload',
    noRole: 'You do not have permission to use the REDCapPRO API',
    invalidToken: 'Invalid API token',
    noImportRight: 'You do not have API Import privileges in this project',
    expired: 'Your privileges have expired for this project',
    noData: 'No import data provided',
    notAnArray: 'The data must be a JSON array of participant objects',
    noValidUsers: 'There were no valid users in the json payload',
    missingNames: 'All users must have first name, last name, and email address',
    noUsernameOrEmail: 'All users must have either a username or email address',
    bothUsernameAndEmail: 'Users must not have both a username or email address defined',
    apiUrlInfo: 'The API URL for this system is',
};

const STAFF = {
    manager: config.users.alice.username,
    /** a Normal User who is in DAG 1 */
    dagUser: config.users.bob.username,
    monitor: config.users.carol.username,
    noRole: config.users.dan.username,
};

/** @type {import('../fixtures/rcpro').TestProject} the project the API is turned on in */
let project;
/** @type {import('../fixtures/rcpro').TestProject} a project with the module on but its API off */
let otherProject;
/** API tokens for `project` */
const tokens = /** @type {Record<string, string>} */ ({});
/** alice's token for `otherProject`, created without API Import */
let exportOnlyToken = '';
/** bob's token for `otherProject`, where his rights have expired */
let expiredToken = '';
/** @type {any} system setting api-enabled-system before this file ran */
let previousApiSystemSetting;

/**
 * @typedef {Object} ApiResult
 * @property {number} status HTTP status
 * @property {string} text   raw body
 * @property {any} value     the body's JSON value
 */

/**
 * Parse an API response body, which is always one JSON document
 * @param {string} text
 * @returns {{value: any}}
 */
function parseBody(text) {
    try {
        return { value: JSON.parse(text) };
    } catch (error) {
        throw new Error(`The API response is not JSON: ${text}`);
    }
}

/**
 * Call the module API with no cookies, the way an external program does, and attach the
 * exchange (without the token) to the test report.
 * @param {Record<string, string>} form posted fields
 * @param {{method?: string, label?: string}} [options]
 * @returns {Promise<ApiResult>}
 */
async function callApi(form, { method = 'POST', label = form.action || 'request' } = {}) {
    const response = await fetch(API_URL, method === 'POST' ? { method, body: new URLSearchParams(form) } : { method });
    const text = (await response.text()).trim();
    const { token, ...shown } = form;
    await test.info().attach(`api ${label}`, {
        body: `${method} ${API_URL}\n${JSON.stringify({ ...shown, token: token ? '(set)' : '(none)' }, null, 2)}\n\nHTTP ${response.status}\n${text}`,
        contentType: 'text/plain',
    });
    return { status: response.status, text, ...parseBody(text) };
}

/**
 * @param {string} token
 * @param {'register'|'enroll'} action
 * @param {Record<string, any>[]} participants
 */
function api(token, action, participants) {
    return callApi({ token, action, data: JSON.stringify(participants) });
}

/**
 * Assert that the API refused a payload with exactly these validation messages
 * @param {ApiResult} result
 * @param {string[]} messages
 */
function expectRefusedPayload(result, messages) {
    expect(result.value).toEqual({ error: TEXT.invalidPayload, messages });
}

/**
 * A new participant object for action=register
 * @param {string} label readable part of the email address
 * @param {Record<string, any>} [fields]
 */
function newParticipant(label, fields = {}) {
    return { fname: 'Api', lname: label.replace(/[^a-z]/gi, ''), email: uniqueEmail(`api.${label}`), ...fields };
}

/**
 * The REDCap-PRO username from the account email a participant received
 * @param {import('../fixtures/mailpit').Mailpit} mail
 * @param {string} email
 * @param {number} since
 */
async function usernameFromAccountEmail(mail, email, since) {
    const message = await mail.waitForEmail({ to: email, subject: SUBJECT.ACCOUNT, since });
    const match = message.html.match(USERNAME_PATTERN);
    if (!match) throw new Error(`The account email to ${email} has no username:\n${message.html}`);
    return { username: match[0], message };
}

/**
 * Register participants through the API as the administrator and return their usernames
 * @param {import('../fixtures/mailpit').Mailpit} mail
 * @param {Record<string, any>[]} participants
 * @returns {Promise<string[]>}
 */
async function registerViaApi(mail, participants) {
    const since = Date.now();
    expect((await api(project.token, 'register', participants)).value).toBe(true);
    const usernames = [];
    for (const participant of participants) usernames.push((await usernameFromAccountEmail(mail, participant.email, since)).username);
    return usernames;
}

/**
 * Open the project's Manage Participants page, search the table, and return the
 * participants the page's own data call lists (username, dag_name, email, ...)
 * @param {Page} page logged in as a REDCap-PRO Normal User or above
 * @param {string} search
 * @returns {Promise<Record<string, any>[]>}
 */
async function openManagePage(page, search) {
    await page.goto(moduleUrl('src/manage', { pid: project.pid }));
    await expect(page.locator('#RCPRO_TABLE tbody tr').first()).not.toHaveText('Loading...');
    await page.getByPlaceholder('Search...').fill(search);
    return page.evaluate(() => /** @type {any} */ (window).RCPRO_module.ajax('getParticipants', {}));
}

/**
 * The Manage Participants entry of an enrolled participant, or undefined
 * @param {Record<string, any>[]} participants
 * @param {string} username
 */
function entryOf(participants, username) {
    return participants.find((p) => p.username === username);
}

/**
 * REDCap-PRO's id of a participant, as the Control Center Participants page reports it
 * @param {Page} adminPage
 * @param {string} email
 * @returns {Promise<number>}
 */
async function participantId(adminPage, email) {
    await adminPage.goto(moduleUrl('src/cc_participants'));
    const rows = await adminPage.evaluate(() => /** @type {any} */ (window).ExternalModules.YaleREDCap.REDCapPRO.ajax('getParticipantsCC', {}));
    const row = rows.find((/** @type {any} */ r) => r.email === email);
    if (!row) throw new Error(`${email} is not on the Control Center Participants page`);
    return row.rcpro_participant_id;
}

/**
 * Deactivate a participant the way the Control Center Participants page does
 * @param {Page} adminPage
 * @param {string} email
 */
async function deactivate(adminPage, email) {
    const id = await participantId(adminPage, email);
    const response = await adminPage.request.post(moduleUrl('src/cc_participants'), {
        form: { toUpdateActivity: String(id), statusAction: 'deactivate', redcap_csrf_token: await csrfToken(adminPage) },
    });
    expect(response.ok()).toBe(true);
}

/**
 * Disenroll a participant from the project the way the Manage Participants page does
 * @param {Page} adminPage
 * @param {string} username
 */
async function disenroll(adminPage, username) {
    const entry = entryOf(await openManagePage(adminPage, username), username);
    if (!entry) throw new Error(`${username} is not enrolled`);
    const response = await adminPage.request.post(moduleUrl('src/manage', { pid: project.pid }), {
        form: { toDisenroll: String(entry.rcpro_participant_id), redcap_csrf_token: await csrfToken(adminPage) },
    });
    expect(response.ok()).toBe(true);
}

/**
 * Search the project's Enroll page for an email address; the result list shows registered participants
 * @param {Page} page
 * @param {string} email
 */
async function searchEnrollPage(page, email) {
    await page.goto(moduleUrl('src/enroll', { pid: project.pid }));
    await page.locator('#REDCapPRO_Search').fill(email);
    // The page enables the Search button on keydown, click or blur of the field, not on input
    await page.locator('#REDCapPRO_Search').blur();
    await page.locator('#emailSearchButton').click();
    return page.locator('#searchResults');
}

test.beforeAll(async ({ browser }) => {
    test.setTimeout(240000);
    await asAdmin(browser, async (adminPage) => {
        previousApiSystemSetting = (await getModuleSettings(adminPage, null))['api-enabled-system'];
        await saveModuleSettings(adminPage, null, { 'api-enabled-system': true });

        project = await createTestProject(adminPage, {
            title: 'Module API',
            staff: {
                [STAFF.manager]: ROLE.MANAGER,
                [STAFF.dagUser]: ROLE.USER,
                [STAFF.monitor]: ROLE.MONITOR,
                [STAFF.noRole]: ROLE.NONE,
            },
            userDags: { [STAFF.dagUser]: 'dag_1' },
        });
        await saveModuleSettings(adminPage, project.pid, { api: true });
        for (const username of Object.values(STAFF)) tokens[username] = await createApiToken(adminPage, project.pid, username);

        const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
        otherProject = await createTestProject(adminPage, {
            title: 'Module API off',
            staff: { [STAFF.manager]: ROLE.MANAGER, [STAFF.dagUser]: ROLE.MANAGER },
            rights: { [STAFF.dagUser]: { expiration: yesterday } },
        });
        exportOnlyToken = await createApiToken(adminPage, otherProject.pid, STAFF.manager, { api_export: 1, api_import: 0 });
        expiredToken = await createApiToken(adminPage, otherProject.pid, STAFF.dagUser);
    });
});

test.afterAll(async ({ browser }) => {
    await asAdmin(browser, (adminPage) => saveModuleSettings(adminPage, null, { 'api-enabled-system': previousApiSystemSetting ?? false }));
});

test.describe('enabling the API', () => {
    test('the project Settings page shows the API switched on and the API URL to call', async ({ adminPage, snap }) => {
        await adminPage.goto(moduleUrl('src/settings', { pid: project.pid }));
        await expect(adminPage.locator('#api-check')).toBeChecked();
        const info = adminPage.locator('div', { hasText: TEXT.apiUrlInfo }).last();
        await expect(info.locator('code')).toHaveText(/\/api\/\?type=module&prefix=redcap_pro&page=src%2Fapi&NOAUTH$/);
        await info.scrollIntoViewIfNeeded();
        await snap(adminPage, 'api settings card');
    });

    test('with the system-wide switch off, a valid request is refused and nobody is registered', async ({ adminPage, mail }) => {
        const participant = newParticipant('systemoff');
        const since = Date.now();
        await saveModuleSettings(adminPage, null, { 'api-enabled-system': false });
        try {
            // Not the administrator's token: the module drops a log identical to one written in the
            // last 2 seconds, which would hide the refusal log that the next test looks for
            const result = await api(tokens[STAFF.manager], 'register', [participant]);
            expect(result.value).toEqual({ error: TEXT.notEnabled });
        } finally {
            await saveModuleSettings(adminPage, null, { 'api-enabled-system': true });
        }
        await mail.expectNoEmail({ to: participant.email, since }, 1000);
    });

    test('in a project where the API setting is off, a valid request is refused and the refusal is logged', async ({ adminPage, mail, snap }) => {
        const participant = newParticipant('projectoff');
        const since = Date.now();
        const result = await api(otherProject.token, 'register', [participant]);
        expect(result.value).toEqual({ error: TEXT.notEnabled });
        await mail.expectNoEmail({ to: participant.email, since }, 1000);

        await expect((await moduleLogRows(adminPage, otherProject.pid, TEXT.notEnabled, 'Error using API')).first()).toBeVisible();
        await snap(adminPage, 'refusal in the project logs');
    });

    test('after the module is disabled on a project, its API is refused even though the API setting is still on', async ({ adminPage, snap }) => {
        const disabled = await createTestProject(adminPage, { title: 'Module API disabled' });
        await saveModuleSettings(adminPage, disabled.pid, { api: true });
        const participant = newParticipant('moduleon');
        expect((await api(disabled.token, 'register', [participant])).value).toBe(true);

        await disableModuleOnProject(adminPage, disabled.pid);
        await snap(adminPage, 'module disabled on the project');
        const result = await api(disabled.token, 'register', [newParticipant('moduleoff')]);
        expect(result.value).toEqual({ error: TEXT.notEnabled });
    });
});

test.describe('authentication', () => {
    const valid = () => [newParticipant('auth')];

    test('a request without a token is refused as an invalid token', async () => {
        const result = await callApi({ action: 'register', data: JSON.stringify(valid()) });
        expect(result.value).toEqual({ error: TEXT.invalidToken });
    });

    test('a malformed, a lower-cased and an unknown token are refused as invalid tokens', async () => {
        for (const token of ['not a token', project.token.toLowerCase(), 'A'.repeat(32)]) {
            const result = await api(token, 'register', valid());
            expect(result.value, `token ${token}`).toEqual({ error: TEXT.invalidToken });
        }
    });

    test('a super API token is refused: the API needs a project token', async () => {
        const result = await api(/** @type {string} */ (process.env.REDCAP_SUPER_TOKEN), 'register', valid());
        expect(result.value).toEqual({ error: TEXT.invalidToken });
    });

    test('a token without the API Import right is refused, even for a REDCap-PRO manager', async ({ mail }) => {
        const participants = valid();
        const since = Date.now();
        const result = await api(exportOnlyToken, 'register', participants);
        expect(result.value).toEqual({ error: TEXT.noImportRight });
        await mail.expectNoEmail({ to: participants[0].email, since }, 1000);
    });

    test('a token whose owner\'s project rights have expired is refused', async () => {
        const result = await api(expiredToken, 'register', valid());
        expect(result.value).toEqual({ error: TEXT.expired });
    });

    test('tokens of a Monitor and of a user without a REDCap-PRO role are refused and nobody is registered', async ({ mail }) => {
        for (const username of [STAFF.monitor, STAFF.noRole]) {
            const participants = valid();
            const since = Date.now();
            const result = await api(tokens[username], 'register', participants);
            expect(result.value, username).toEqual({ error: TEXT.noRole });
            await mail.expectNoEmail({ to: participants[0].email, since }, 1000);
        }
    });

    test('a Monitor\'s token gets only the permission error, not the validation result of the payload', async ({ mail }) => {
        // The role check comes first, so a token holder who may not use the API learns nothing
        // about the participants in the system (GHSA-x338-m559-w3h2)
        const registered = newParticipant('disclosed');
        await registerViaApi(mail, [registered]);
        const result = await api(tokens[STAFF.monitor], 'register', [{ ...newParticipant('probe'), email: registered.email }]);
        expect(result.value).toEqual({ error: TEXT.noRole });
    });
});

test.describe('register', () => {
    test('a participant is registered, gets the account email and can be found on the Enroll page, without being enrolled', async ({ userPage, mail, snap }) => {
        const participant = { fname: 'Regina', lname: 'Apiregister', email: uniqueEmail('api.register') };
        const since = Date.now();
        const result = await api(tokens[STAFF.manager], 'register', [participant]);
        expect(result.status).toBe(200);
        expect(result.value).toBe(true);

        const { username, message } = await usernameFromAccountEmail(mail, participant.email, since);
        expect(message.text).toContain('Hello Regina Apiregister');
        expect(message.links.some((href) => href.includes('create-password'))).toBe(true);

        const alicePage = await userPage(STAFF.manager);
        const results = await searchEnrollPage(alicePage, participant.email);
        await expect(results).toContainText(participant.email);
        await snap(alicePage, 'found on the enroll page');
        expect(entryOf(await openManagePage(alicePage, username), username)).toBeUndefined();

        const created = await moduleLogRows(alicePage, project.pid, username, 'Participant Created');
        await expect(created).toHaveCount(1);
        await expect(created).toContainText(STAFF.manager);
        await snap(alicePage, 'participant created by alice in the logs');
    });

    test('several participants are registered and enrolled in one request, into the DAG given for each', async ({ adminPage, mail, snap }) => {
        const inDag2 = newParticipant('dagtwo', { enroll: 'Y', dag: project.dags.dag_2 });
        const unassigned = newParticipant('nodag', { enroll: 'y', dag: '' });
        const notEnrolled = newParticipant('notenrolled', { enroll: 'N', dag: project.dags.dag_1 });
        const [dag2Username, unassignedUsername, notEnrolledUsername] = await registerViaApi(mail, [inDag2, unassigned, notEnrolled]);

        const listed = await openManagePage(adminPage, 'Api');
        expect(entryOf(listed, dag2Username)?.dag_name).toBe('DAG 2');
        expect(entryOf(listed, unassignedUsername)?.dag_name).toBe('Unassigned');
        expect(entryOf(listed, notEnrolledUsername)).toBeUndefined();
        await adminPage.getByPlaceholder('Search...').fill(dag2Username);
        await expect(adminPage.locator('#RCPRO_TABLE tbody tr', { hasText: dag2Username })).toContainText('DAG 2');
        await snap(adminPage, 'enrolled into DAG 2');

        const enrolled = await moduleLogRows(adminPage, project.pid, dag2Username, 'Enrolled Participant');
        await expect(enrolled).toHaveCount(1);
        await snap(adminPage, 'enrollment in the logs');
    });

    test('a participant registered and enrolled through the API sets a password from the email and takes the survey', async ({ newParticipantPage, mail, snap }) => {
        const participant = newParticipant('survey', { enroll: 'Y' });
        const since = Date.now();
        expect((await api(tokens[STAFF.manager], 'register', [participant])).value).toBe(true);
        const { username, message } = await usernameFromAccountEmail(mail, participant.email, since);
        const link = /** @type {string} */ (message.links.find((href) => href.includes('create-password')));

        const passwordPage = await newParticipantPage();
        await setPassword(passwordPage, link);
        await snap(passwordPage, 'password set');

        const surveyPage = await newParticipantPage();
        await loginOnSurvey(surveyPage, project.surveyUrl, { username });
        await expect(surveyPage.locator('input[name="survey_username"]')).toHaveValue(username);
        await snap(surveyPage, 'survey opened for the participant');
    });

    test('an email address that is already registered refuses the whole request', async ({ mail }) => {
        const existing = newParticipant('existing');
        await registerViaApi(mail, [existing]);

        const fresh = newParticipant('fresh');
        const since = Date.now();
        const result = await api(project.token, 'register', [fresh, { ...newParticipant('again'), email: existing.email }]);
        expectRefusedPayload(result, [`Email address already exists: ${existing.email}`]);
        await mail.expectNoEmail({ to: fresh.email, since }, 1000);
    });

    test('the same email twice in one request, in different case, is refused', async ({ mail }) => {
        const first = newParticipant('dupcase');
        const second = { ...newParticipant('dupcase2'), email: first.email.toUpperCase() };
        const since = Date.now();
        const result = await api(project.token, 'register', [first, second]);
        expectRefusedPayload(result, [`Duplicate email address: ${second.email}`]);
        await mail.expectNoEmail({ to: first.email, since }, 1000);
    });

    test('the same email twice in one request is refused', async () => {
        const participant = newParticipant('twice');
        const result = await api(project.token, 'register', [participant, { ...participant, fname: 'Other' }]);
        expectRefusedPayload(result, [`Duplicate email address: ${participant.email}`]);
    });

    test('an invalid email address and a missing name are refused with their messages', async () => {
        const result = await api(project.token, 'register', [
            newParticipant('bademail', { email: 'not-an-email' }),
            newParticipant('noname', { lname: '' }),
        ]);
        expectRefusedPayload(result, ['Invalid email address: not-an-email', TEXT.missingNames, TEXT.noValidUsers]);
    });

    test('a participant without an email address is refused', async () => {
        const result = await api(project.token, 'register', [{ fname: 'No', lname: 'Email', email: '' }]);
        expectRefusedPayload(result, ['Invalid email address: ', TEXT.missingNames, TEXT.noValidUsers]);
    });

    test('a DAG id that is not a DAG of the project is refused when enrolling', async () => {
        const result = await api(project.token, 'register', [newParticipant('baddag', { enroll: 'Y', dag: 999999 })]);
        expectRefusedPayload(result, ['Invalid DAG: 999999', TEXT.noValidUsers]);
    });

    test('a DAG given by name or as a non-integer is refused, not enrolled unassigned', async ({ mail }) => {
        const result = await api(project.token, 'register', [newParticipant('namedag', { enroll: 'Y', dag: 'DAG 1' })]);
        expectRefusedPayload(result, ['Invalid DAG: DAG 1', TEXT.noValidUsers]);
        const [username] = await registerViaApi(mail, [newParticipant('namedagenroll')]);
        const enroll = await api(project.token, 'enroll', [{ username, dag: '1.5' }]);
        expectRefusedPayload(enroll, ['Invalid DAG: 1.5', TEXT.noValidUsers]);
    });

    test('a Normal User in a DAG may register and enroll only into their own DAG', async ({ userPage, mail, snap }) => {
        const dag2 = project.dags.dag_2;
        let result = await api(tokens[STAFF.dagUser], 'register', [newParticipant('otherdag', { enroll: 'Y', dag: dag2 })]);
        expectRefusedPayload(result, [`You cannot enroll a participant in a DAG you are not in: ${dag2} (DAG 2)`, TEXT.noValidUsers]);
        result = await api(tokens[STAFF.dagUser], 'register', [newParticipant('nodagforbob', { enroll: 'Y' })]);
        expectRefusedPayload(result, ['You cannot enroll a participant in a DAG you are not in: [No Assignment]', TEXT.noValidUsers]);

        const own = newParticipant('owndag', { enroll: 'Y', dag: project.dags.dag_1 });
        const since = Date.now();
        expect((await api(tokens[STAFF.dagUser], 'register', [own])).value).toBe(true);
        const { username } = await usernameFromAccountEmail(mail, own.email, since);

        const bobPage = await userPage(STAFF.dagUser);
        expect(entryOf(await openManagePage(bobPage, username), username)?.dag_name).toBe('DAG 1');
        await expect(bobPage.locator('#RCPRO_TABLE tbody tr', { hasText: username })).toBeVisible();
        await snap(bobPage, 'bob sees the participant in DAG 1');
    });
});

test.describe('enroll', () => {
    test('registered participants are enrolled by username and by email, without another email', async ({ adminPage, mail, snap }) => {
        const byUsername = newParticipant('byusername');
        const byEmail = newParticipant('byemail');
        const [username1, username2] = await registerViaApi(mail, [byUsername, byEmail]);

        const result = await api(tokens[STAFF.manager], 'enroll', [
            { username: username1, dag: project.dags.dag_1 },
            { email: byEmail.email },
        ]);
        expect(result.value).toBe(true);

        const listed = await openManagePage(adminPage, 'Api');
        expect(entryOf(listed, username1)?.dag_name).toBe('DAG 1');
        expect(entryOf(listed, username2)?.dag_name).toBe('Unassigned');
        await adminPage.getByPlaceholder('Search...').fill(username1);
        await expect(adminPage.locator('#RCPRO_TABLE tbody tr', { hasText: username1 })).toBeVisible();
        await snap(adminPage, 'enrolled by username');
        // Emails are sent while the request is handled, so all of them are there by now
        expect(await mail.list({ to: byEmail.email })).toHaveLength(1);
    });

    test('a participant who is already enrolled is refused', async ({ mail }) => {
        const participant = newParticipant('alreadyin', { enroll: 'Y' });
        const [username] = await registerViaApi(mail, [participant]);
        const result = await api(project.token, 'enroll', [{ username }]);
        expectRefusedPayload(result, [`Participant already enrolled in project: ${participant.email}`, TEXT.noValidUsers]);
    });

    test('an already enrolled participant found by username is named by their email as stored, in a JSON response', async ({ adminPage }) => {
        // Addresses are stored HTML-escaped; the payload's own values are escaped too, so all
        // the messages name addresses the same way
        const participant = await registerParticipant(adminPage, project.pid, { email: `o'brien.${unique()}@example.org`, enroll: true });
        const response = await fetch(API_URL, { method: 'POST', body: new URLSearchParams({ token: project.token, action: 'enroll', data: JSON.stringify([{ username: participant.username }]) }) });
        expect(response.headers.get('content-type')).toMatch(/^application\/json/);
        expectRefusedPayload(parseBody(await response.text()), [
            `Participant already enrolled in project: ${participant.email.replaceAll("'", '&#039;')}`,
            TEXT.noValidUsers,
        ]);
    });

    test('a disenrolled participant can be enrolled again', async ({ adminPage, mail, snap }) => {
        const participant = newParticipant('reenroll', { enroll: 'Y' });
        const [username] = await registerViaApi(mail, [participant]);
        await disenroll(adminPage, username);
        expect(entryOf(await openManagePage(adminPage, username), username)).toBeUndefined();

        expect((await api(project.token, 'enroll', [{ username, dag: project.dags.dag_2 }])).value).toBe(true);
        expect(entryOf(await openManagePage(adminPage, username), username)?.dag_name).toBe('DAG 2');
        await expect(adminPage.locator('#RCPRO_TABLE tbody tr', { hasText: username })).toBeVisible();
        await snap(adminPage, 'enrolled again');
    });

    test('an unknown username or email is refused when it is the only participant', async () => {
        let result = await api(project.token, 'enroll', [{ username: '000-00-000' }]);
        expectRefusedPayload(result, ['Username is not associated with a REDCapPRO participant: 000-00-000', TEXT.noValidUsers]);
        const email = uniqueEmail('api.unknown');
        result = await api(project.token, 'enroll', [{ email }]);
        expectRefusedPayload(result, [`Email is not associated with a REDCapPRO participant: ${email}`, TEXT.noValidUsers]);
    });

    test('an unknown username next to a valid one refuses the whole request', async ({ adminPage, mail }) => {
        const participant = newParticipant('mixed');
        const [username] = await registerViaApi(mail, [participant]);
        let result = await api(project.token, 'enroll', [{ username }, { username: '000-00-000' }]);
        expectRefusedPayload(result, ['Username is not associated with a REDCapPRO participant: 000-00-000']);
        const email = uniqueEmail('api.unknown');
        result = await api(project.token, 'enroll', [{ username }, { email }]);
        expectRefusedPayload(result, [`Email is not associated with a REDCapPRO participant: ${email}`]);
        expect(entryOf(await openManagePage(adminPage, username), username)).toBeUndefined();
    });

    test('a deactivated participant is refused, by username and by email', async ({ adminPage, mail }) => {
        const participant = newParticipant('inactive');
        const [username] = await registerViaApi(mail, [participant]);
        await deactivate(adminPage, participant.email);

        let result = await api(project.token, 'enroll', [{ username }]);
        expectRefusedPayload(result, [
            `Participant is not currently active in REDCapPRO: ${username}`,
            `Participant is not active: ${participant.email}`,
            TEXT.noValidUsers,
        ]);
        result = await api(project.token, 'enroll', [{ email: participant.email }]);
        expectRefusedPayload(result, [`Participant is not active: ${participant.email}`, TEXT.noValidUsers]);
    });

    test('a participant given by both username and email, or by neither, is refused', async ({ mail }) => {
        const participant = newParticipant('both');
        const [username] = await registerViaApi(mail, [participant]);
        let result = await api(project.token, 'enroll', [{ username, email: participant.email }]);
        expectRefusedPayload(result, [TEXT.bothUsernameAndEmail, TEXT.noValidUsers]);
        result = await api(project.token, 'enroll', [{ dag: '' }]);
        expectRefusedPayload(result, [TEXT.noUsernameOrEmail, 'Email is not associated with a REDCapPRO participant: ', TEXT.noValidUsers]);
    });

    test('the same participant twice in one request is refused', async ({ mail }) => {
        const participant = newParticipant('dupenroll');
        const [username] = await registerViaApi(mail, [participant]);
        let result = await api(project.token, 'enroll', [{ username }, { username }]);
        expectRefusedPayload(result, [`Duplicate username: ${username}`]);
        result = await api(project.token, 'enroll', [{ email: participant.email }, { email: participant.email }]);
        expectRefusedPayload(result, [`Duplicate email address: ${participant.email}`]);
    });

    test('the same participant once by username and once by email is refused', async ({ adminPage, mail }) => {
        const participant = newParticipant('twoways');
        const [username] = await registerViaApi(mail, [participant]);
        const result = await api(project.token, 'enroll', [{ username }, { email: participant.email }]);
        expectRefusedPayload(result, [`Duplicate participant: ${username}`]);
        expect(entryOf(await openManagePage(adminPage, username), username)).toBeUndefined();
    });

    test('a Normal User in a DAG may enroll only into their own DAG', async ({ userPage, mail, snap }) => {
        const participant = newParticipant('bobenroll');
        const [username] = await registerViaApi(mail, [participant]);
        const dag2 = project.dags.dag_2;

        let result = await api(tokens[STAFF.dagUser], 'enroll', [{ username, dag: dag2 }]);
        expectRefusedPayload(result, [`You cannot enroll a participant in a DAG you are not in: ${dag2} (DAG 2)`, TEXT.noValidUsers]);
        result = await api(tokens[STAFF.dagUser], 'enroll', [{ username, dag: 999999 }]);
        expectRefusedPayload(result, ['Invalid DAG: 999999', TEXT.noValidUsers]);

        expect((await api(tokens[STAFF.dagUser], 'enroll', [{ username, dag: project.dags.dag_1 }])).value).toBe(true);
        const bobPage = await userPage(STAFF.dagUser);
        expect(entryOf(await openManagePage(bobPage, username), username)?.dag_name).toBe('DAG 1');
        await expect(bobPage.locator('#RCPRO_TABLE tbody tr', { hasText: username })).toBeVisible();
        await snap(bobPage, 'bob enrolled the participant into DAG 1');
    });

    test('each enrollment of a multi-participant request is logged with that participant\'s username', async ({ adminPage, mail, snap }) => {
        const first = newParticipant('logfirst');
        const second = newParticipant('logsecond');
        const [username1, username2] = await registerViaApi(mail, [first, second]);
        expect((await api(project.token, 'enroll', [{ username: username1 }, { username: username2 }])).value).toBe(true);

        await expect(await moduleLogRows(adminPage, project.pid, username1, 'Enrolled Participant')).toHaveCount(1);
        await expect(await moduleLogRows(adminPage, project.pid, username2, 'Enrolled Participant')).toHaveCount(1);
        await snap(adminPage, 'enrollment log of the second participant');
    });
});

test.describe('malformed requests', () => {
    // The module never sets an HTTP status: refusals are HTTP 200 with an error object
    test('an unknown action, a GET and an empty POST are refused as an invalid action, before the token is looked at', async () => {
        for (const [label, form, method] of /** @type {[string, Record<string, string>, string][]} */ ([
            ['unknown action', { token: project.token, action: 'delete', data: '[]' }, 'POST'],
            ['no token', { action: 'export' }, 'POST'],
            ['empty POST', {}, 'POST'],
            ['GET', {}, 'GET'],
        ])) {
            const result = await callApi(form, { method, label });
            expect(result.status, label).toBe(200);
            expect(result.value, label).toEqual({ error: TEXT.invalidAction });
        }
    });

    test('missing, empty, non-JSON and empty-array data are refused as no import data', async () => {
        for (const [label, data] of [['missing', undefined], ['empty', ''], ['not JSON', 'fname=Ann'], ['empty array', '[]'], ['empty object', '{}']]) {
            const form = /** @type {Record<string, string>} */ ({ token: project.token, action: 'register' });
            if (data !== undefined) form.data = data;
            const result = await callApi(form, { label: `register, data ${label}` });
            expect(result.value, `data ${label}`).toEqual({ error: TEXT.noData });
        }
    });

    test('a single participant object instead of an array is refused and nobody is registered', async ({ mail }) => {
        const participant = newParticipant('notarray');
        const since = Date.now();
        let result = await callApi({ token: project.token, action: 'register', data: JSON.stringify(participant) });
        expect(result.value).toEqual({ error: TEXT.notAnArray });
        result = await callApi({ token: project.token, action: 'enroll', data: JSON.stringify({ email: participant.email }) });
        expect(result.value).toEqual({ error: TEXT.notAnArray });
        result = await callApi({ token: project.token, action: 'register', data: JSON.stringify(['not a participant']) });
        expect(result.value).toEqual({ error: TEXT.notAnArray });
        await mail.expectNoEmail({ to: participant.email, since }, 1000);
    });

    test('a participant field holding a list or an object is refused with a clear message and nobody is registered', async ({ mail }) => {
        const participant = newParticipant('nested');
        const since = Date.now();
        for (const data of [
            [{ ...participant, email: [participant.email] }],
            [{ ...participant, fname: { first: 'Api' } }],
            [['Api', 'nested', participant.email]],
        ]) {
            const result = await api(project.token, 'register', /** @type {any} */ (data));
            expect(result.value, JSON.stringify(data)).toEqual({ error: TEXT.notAnArray });
        }
        await mail.expectNoEmail({ to: participant.email, since }, 1000);
    });

    test('a refused payload is answered with a single JSON document', async () => {
        const result = await api(project.token, 'register', [newParticipant('onejson', { enroll: 'Y', dag: 999999 })]);
        expect(JSON.parse(result.text)).toEqual({ error: TEXT.invalidPayload, messages: expect.arrayContaining(['Invalid DAG: 999999']) });
    });
});
