// @ts-check
/**
 * The project Logs page (src/logs.php) and the module log as an audit trail: who may open
 * it, the server-side table (columns, order, paging, search, project scope), the entries
 * that staff and participant actions leave behind, the row dialog, column visibility,
 * CSV/Excel export, and that secrets and script-like values are never shown.
 */
const fs = require('fs');
const { test, expect } = require('../fixtures/test');
const { config } = require('../fixtures/config');
const { moduleUrl, asAdmin } = require('../fixtures/redcap');
const {
    ROLE,
    SUBJECT,
    unique,
    createTestProject,
    registerParticipant,
    enrollParticipant,
    createParticipant,
    setPassword,
    submitLogin,
    loginOnSurvey,
    swal,
} = require('../fixtures/rcpro');

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Locator} Locator */
/** @typedef {import('../fixtures/rcpro').Participant} Participant */

/** REDCapPRO::$logColumns, in table order */
const LOG_COLUMNS = [
    'timestamp', 'message', 'rcpro_username', 'redcap_user', 'redcap_user_acted_upon', 'initiating_project_id',
    'ui_id', 'ip', 'record', 'fname', 'lname', 'email', 'project_dag', 'group_id', 'event', 'instrument',
    'repeat_instance', 'response_id', 'survey_hash', 'rcpro_ip', 'rcpro_participant_id', 'rcpro_email',
    'new_email', 'old_email', 'new_name', 'old_name', 'new_role', 'old_role', 'error_code', 'error_file',
    'error_line', 'error_message', 'error_string', 'active', 'active_status', 'pid', 'rcpro_project_id',
    'failed_attempts', 'last_modified_ts', 'lockout_ts', 'token_ts', 'token_valid', 'search',
];

/** The header the page prints for a column: underscores to spaces, words capitalised */
const headerOf = (/** @type {string} */ column) => column.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

const TEXT = {
    title: 'Project Logs',
    subtitle: 'This shows logs initiated from this project only.',
    caption: 'REDCapPRO Study Logs',
    noMatch: 'No matching results found',
    restoreDefault: 'Restore Default',
    resetSent: 'Successfully sent password reset email to participant.',
    nameChanged: "Successfully updated participant's name.",
    disenrolled: 'Successfully disenrolled participant from project.',
    rolesChanged: 'Roles successfully changed',
    invalidLogin: 'Invalid username or password.',
};

const STAFF = {
    admin: config.users.admin.username,
    manager: config.users.alice.username,
    user: config.users.bob.username,
    monitor: config.users.carol.username,
    none: config.users.dan.username,
};

/** @type {import('../fixtures/rcpro').TestProject} */
let project;
/** A second project, whose entries must never show up on the first project's Logs page */
/** @type {import('../fixtures/rcpro').TestProject} */
let otherProject;
/** Registered and enrolled in `project` by the administrator; no test changes them */
/** @type {Participant[]} */
let seeded;
/** Registered in `otherProject` only */
/** @type {Participant} */
let foreign;

/**
 * Wait for the page's next `getLogs` call that matches, and return its JSON body
 * @param {Page} page
 * @param {(payload: any) => boolean} [matches] test on the request's payload
 * @returns {Promise<any>}
 */
async function nextGetLogs(page, matches = () => true) {
    const response = await page.waitForResponse((r) => {
        const body = r.request().postData() || '';
        const payload = body.match(/name="payload"\r\n\r\n(.*)\r\n/);
        return body.includes('\r\ngetLogs\r\n') && !!payload && matches(JSON.parse(payload[1]));
    });
    return response.json();
}

/**
 * Open a project's Logs page and wait until the table shows its first page
 * @param {Page} page
 * @param {number} [pid]
 */
async function openLogs(page, pid = project.pid) {
    await page.goto(moduleUrl('src/logs', { pid }));
    await expect(page.locator('h2', { hasText: TEXT.title })).toBeVisible();
    await expect(page.locator('div.dt-info')).toContainText('Showing');
}

/**
 * Type into the search box and wait until the table shows the result of that search
 * @param {Page} page on which the Logs page is open
 * @param {string} term
 */
async function searchLogs(page, term) {
    const searched = nextGetLogs(page, (payload) => payload.search.value === term);
    await page.locator('div.dt-search input').fill(term);
    const body = await searched;
    if (body.payload.recordsFiltered === 0) await expect(logRows(page)).toHaveText(TEXT.noMatch);
    else await expect(page.locator('div.dt-info')).toContainText(`of ${body.payload.recordsFiltered} results`);
}

/**
 * The rows among `rows` whose cell in a column is exactly `text`
 * @param {Page} page
 * @param {Locator} rows
 * @param {string} column
 * @param {string} text
 */
function withCell(page, rows, column, text) {
    return rows.filter({ has: page.locator(`td:nth-child(${LOG_COLUMNS.indexOf(column) + 1})`).getByText(text, { exact: true }) });
}

/**
 * Show up to 100 entries per page
 * @param {Page} page on which the Logs page is open
 */
async function showHundred(page) {
    const loaded = nextGetLogs(page, (payload) => payload.length === 100);
    await page.locator('div.dt-length select').selectOption('100');
    await loaded;
}

/** @param {Page} page */
function logRows(page) {
    return page.locator('#RCPRO_TABLE tbody tr');
}

/**
 * The table rows whose Message is exactly `message`
 * @param {Page} page
 * @param {string} message
 */
function rowsWithMessage(page, message) {
    return withCell(page, logRows(page), 'message', message);
}

/**
 * A cell of a row, by log column name. Only valid while every column is visible.
 * @param {Locator} row
 * @param {string} column
 */
function cell(row, column) {
    return row.locator('td').nth(LOG_COLUMNS.indexOf(column));
}

/**
 * Assert the values of a row's cells
 * @param {Locator} row
 * @param {Record<string, string|RegExp>} values column -> expected text ('' for an empty cell)
 */
async function expectCells(row, values) {
    for (const [column, value] of Object.entries(values)) {
        await expect(cell(row, column), `${column} column`).toHaveText(value);
    }
}

/** @param {Page} page */
function visibleHeaders(page) {
    return page.locator('.dt-scroll-head th:visible');
}

/**
 * Open the Manage Participants page and select a participant's row
 * @param {Page} page
 * @param {Participant} participant
 */
async function selectOnManagePage(page, participant) {
    await page.goto(moduleUrl('src/manage', { pid: project.pid }));
    await page.getByPlaceholder('Search...').fill(participant.username);
    const row = page.locator('#RCPRO_TABLE tbody tr', { hasText: participant.username });
    await row.locator('td').first().click();
    await expect(row).toHaveClass(/selected/);
}

/**
 * Assert the title of the dialog that a Manage Participants / Study Staff form submission shows, and close it
 * @param {Page} page
 * @param {string} title
 */
async function expectResult(page, title) {
    await expect(swal(page).locator('.swal2-title')).toHaveText(title, { timeout: 45000 });
    await page.keyboard.press('Escape');
    await expect(page.locator('.swal2-container')).toHaveCount(0);
}

/**
 * Click an export button and return the downloaded file's path and name
 * @param {Page} page on which the Logs page is open
 * @param {'csv'|'excel'} type
 */
async function exportLogs(page, type) {
    const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.locator(`button.buttons-${type}`).click(),
    ]);
    return { path: await download.path(), name: download.suggestedFilename() };
}

/**
 * Split a CSV export into rows of fields (the export quotes every field)
 * @param {string} text
 * @returns {string[][]}
 */
function parseCsv(text) {
    return text.replace(/^﻿/, '').split('\r\n').filter((line) => line !== '').map((line) =>
        [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"')));
}

test.beforeAll(async ({ browser }) => {
    test.setTimeout(240000);
    await asAdmin(browser, async (adminPage) => {
        project = await createTestProject(adminPage, {
            title: 'Logs',
            staff: {
                [STAFF.manager]: ROLE.MANAGER,
                [STAFF.user]: ROLE.USER,
                [STAFF.monitor]: ROLE.MONITOR,
                [STAFF.none]: ROLE.NONE,
            },
        });
        seeded = [];
        for (const firstName of ['Ada', 'Ben', 'Cy']) {
            seeded.push(await registerParticipant(adminPage, project.pid, { firstName, enroll: true }));
        }
        otherProject = await createTestProject(adminPage, { title: 'Logs, other project' });
        foreign = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Faraway' });
    });
});

test.describe('access', () => {
    for (const who of [STAFF.admin, STAFF.manager]) {
        test(`${who === STAFF.admin ? 'an administrator' : 'a REDCap-PRO manager'} opens the Logs tab and sees the project's log table`, async ({ userPage, snap }) => {
            const page = await userPage(who);
            await page.goto(moduleUrl('src/home', { pid: project.pid }));
            await page.locator('ul.rcpro-nav a.nav-link', { hasText: 'Logs' }).click();
            await expect(page).toHaveURL(/page=src%2Flogs/);
            await expect(page.locator('ul.rcpro-nav a.nav-link.active')).toHaveText('Logs');
            await expect(page.locator('h2', { hasText: TEXT.title })).toBeVisible();
            await expect(page.getByText(TEXT.subtitle)).toBeVisible();
            await expect(page.locator('#logs caption')).toHaveText(TEXT.caption);
            await expect(logRows(page)).toHaveCount(10);
            await snap(page, 'logs page');
        });
    }

    for (const { who, username } of [
        { who: 'a normal user', username: STAFF.user },
        { who: 'a monitor', username: STAFF.monitor },
    ]) {
        test(`${who} is sent to the Home page, and the page's log data call returns nothing to them`, async ({ userPage, snap }) => {
            const page = await userPage(username);
            await page.goto(moduleUrl('src/logs', { pid: project.pid }));
            await expect(page).toHaveURL(/page=src%2Fhome/);
            await expect(page.locator('h2', { hasText: TEXT.title })).toHaveCount(0);
            await expect(page.locator('ul.rcpro-nav a.nav-link', { hasText: 'Logs' })).toHaveCount(0);
            await snap(page, 'redirected to home');

            // A hand-made call from a page that loads the module's JavaScript object
            await page.goto(moduleUrl('src/manage', { pid: project.pid }));
            const result = await page.evaluate(() => /** @type {any} */ (window).RCPRO_module.ajax('getLogs', {
                draw: 1, start: 0, length: 10, search: { value: '' }, order: [], columns: [], cc: false,
            }));
            expect(result).toBeNull();
        });
    }
});

test.describe('the table', () => {
    test('has one column per log field, none for password hashes or tokens, and shows the newest entries first', async ({ adminPage, snap }) => {
        await openLogs(adminPage);
        await snap(adminPage, 'log table');

        expect(await visibleHeaders(adminPage).allInnerTexts()).toEqual(LOG_COLUMNS.map(headerOf));
        await expect(visibleHeaders(adminPage).getByText('Pw', { exact: true })).toHaveCount(0);
        await expect(visibleHeaders(adminPage).getByText('Token', { exact: true })).toHaveCount(0);
        await expect(visibleHeaders(adminPage).first()).toHaveAttribute('aria-sort', 'descending');

        const timestamps = await logRows(adminPage).locator('td:first-child').allInnerTexts();
        expect(timestamps.length).toBe(10);
        expect([...timestamps].sort().reverse()).toEqual(timestamps);
    });

    test('pages through the log on the server, ten entries at a time by default', async ({ adminPage, snap }) => {
        await openLogs(adminPage);
        const info = adminPage.locator('div.dt-info');
        await expect(info).toHaveText(/^Showing 1 to 10 of \d+ results$/);
        const total = Number((await info.innerText()).match(/of (\d+) results/)?.[1]);
        expect(total, 'three registrations leave more than 20 entries').toBeGreaterThan(20);
        const firstPage = await logRows(adminPage).allInnerTexts();

        const secondPage = nextGetLogs(adminPage, (payload) => payload.start === 10 && payload.length === 10);
        await adminPage.locator('div.dt-paging .dt-paging-button.next').click();
        expect((await secondPage).payload.data).toHaveLength(10);
        await expect(info).toHaveText(`Showing 11 to 20 of ${total} results`);
        await expect(logRows(adminPage)).toHaveCount(10);
        expect(await logRows(adminPage).allInnerTexts()).not.toEqual(firstPage);
        await snap(adminPage, 'second page');

        const longer = nextGetLogs(adminPage, (payload) => payload.length === 25);
        await adminPage.locator('div.dt-length select').selectOption('25');
        expect((await longer).payload.data.length).toBe(Math.min(25, total));
        await expect(logRows(adminPage)).toHaveCount(Math.min(25, total));
        await snap(adminPage, '25 per page');
    });

    test('the search finds entries by message and by participant username, a second after typing stops', async ({ adminPage, snap }) => {
        await openLogs(adminPage);

        const typedAt = Date.now();
        const searched = nextGetLogs(adminPage, (payload) => payload.search.value === 'Participant Registered');
        await adminPage.locator('div.dt-search input').fill('Participant Registered');
        await searched;
        // The page waits a second (searchDelay: 1000) before it asks the server
        expect(Date.now() - typedAt).toBeGreaterThanOrEqual(900);
        await expect(adminPage.locator('div.dt-info')).toContainText('filtered from');
        const registered = rowsWithMessage(adminPage, 'Participant Registered');
        await expect(logRows(adminPage)).toHaveCount(await registered.count());
        for (const participant of seeded) {
            await expect(registered.filter({ hasText: participant.username })).toHaveCount(1);
        }
        await snap(adminPage, 'search by message');

        await searchLogs(adminPage, seeded[0].username);
        await expect(logRows(adminPage).filter({ hasNotText: seeded[0].username })).toHaveCount(0);
        for (const message of ['PARTICIPANT', 'Participant Created', 'Participant Registered', 'Enrolled Participant']) {
            await expect(rowsWithMessage(adminPage, message), message).toHaveCount(1);
        }
        await expect(logRows(adminPage).filter({ hasText: seeded[1].username })).toHaveCount(0);
        await snap(adminPage, 'search by username');

        await searchLogs(adminPage, `nothing-${unique()}`);
        await expect(logRows(adminPage)).toHaveText(TEXT.noMatch);
        await snap(adminPage, 'no match');
    });

    test('shows only the entries of its own project', async ({ adminPage, snap }) => {
        await openLogs(adminPage);
        await searchLogs(adminPage, foreign.username);
        await expect(logRows(adminPage)).toHaveText(TEXT.noMatch);
        await snap(adminPage, 'other project participant not found here');

        // The table saves its state (search included) under one browser key for every project, so the
        // other project's Logs page opens with the same search already applied
        await openLogs(adminPage, otherProject.pid);
        await expect(adminPage.locator('div.dt-search input')).toHaveValue(foreign.username);
        await expect(rowsWithMessage(adminPage, 'Participant Registered')).toHaveCount(1);
        await expect(logRows(adminPage).filter({ hasNotText: foreign.username })).toHaveCount(0);
        await searchLogs(adminPage, seeded[0].username);
        await expect(logRows(adminPage)).toHaveText(TEXT.noMatch);
        await snap(adminPage, 'other project logs');
    });
});

test('each staff and participant action leaves its log entry, attributed to whoever did it', async ({ userPage, adminPage, participantPage, newParticipantPage, mail, snap }) => {
    test.setTimeout(180000);
    const manager = await userPage(STAFF.manager);
    const newLastName = `Renamed${unique()}`;

    const participant = await registerParticipant(manager, project.pid, { firstName: 'Story' });
    await enrollParticipant(manager, project.pid, participant.email);

    await selectOnManagePage(manager, participant);
    await manager.getByRole('button', { name: 'Change Name' }).click();
    await swal(manager).locator('#swal-lname').fill(newLastName);
    await swal(manager).getByRole('button', { name: 'Change Name' }).click();
    await expectResult(manager, TEXT.nameChanged);

    const resetSince = Date.now();
    await selectOnManagePage(manager, participant);
    await manager.getByRole('button', { name: 'Reset Password' }).click();
    await expectResult(manager, TEXT.resetSent);
    const resetEmail = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT, since: resetSince });
    await setPassword(participantPage, /** @type {string} */ (resetEmail.links.find((href) => href.includes('reset-password'))));

    const loginPage = await newParticipantPage();
    const participantIp = /** @type {any} */ (loginPage.context()).clientIp;
    await loginPage.goto(project.surveyUrl);
    await submitLogin(loginPage, participant.username, 'Wr0ng!Passw0rd#0');
    await expect(loginPage.getByText(TEXT.invalidLogin)).toBeVisible();
    await loginOnSurvey(loginPage, project.surveyUrl, participant);
    await expect(loginPage.locator('input[name="survey_username"]')).toHaveValue(participant.username);
    await snap(loginPage, 'participant on the survey');

    await selectOnManagePage(manager, participant);
    await manager.getByRole('button', { name: 'Disenroll', exact: true }).click();
    await swal(manager).getByRole('button', { name: 'Disenroll' }).click();
    await expectResult(manager, TEXT.disenrolled);

    await manager.goto(moduleUrl('src/manage-users', { pid: project.pid }));
    await manager.locator(`#role_select_${STAFF.none}`).selectOption(String(ROLE.MONITOR));
    await manager.locator('#role_select_submit').click();
    await expectResult(manager, TEXT.rolesChanged);

    await manager.goto(moduleUrl('src/settings', { pid: project.pid }));
    const contactName = manager.locator('input[name="pc-name"]');
    await contactName.fill(`Logs Contact ${unique()}`);
    await contactName.dispatchEvent('change');
    // Wait for the POST: the logs are read on another page
    await Promise.all([
        manager.waitForResponse((response) => response.request().method() === 'POST' && response.url().includes('src%2Fsettings')),
        manager.locator('#rcpro-submit-button').click(),
    ]);

    await openLogs(adminPage);
    await showHundred(adminPage);
    await searchLogs(adminPage, participant.username);
    await snap(adminPage, 'the participant\'s entries');

    const byManager = { rcpro_username: participant.username, redcap_user: STAFF.manager };
    const byParticipant = { rcpro_username: participant.username, redcap_user: '' };
    /** @type {[string, Record<string, string|RegExp>][]} */
    const expected = [
        ['Participant Created', byManager],
        ['Participant Registered', byManager],
        ['Enrolled Participant', byManager],
        ['Updated Participant Name', { ...byManager, old_name: `Story ${participant.lastName}`, new_name: `Story ${newLastName}` }],
        ['Password Reset Email - Sent', { ...byManager, rcpro_email: participant.email, initiating_project_id: String(project.pid) }],
        ['Password Token Verified', byParticipant],
        ['Password Hash Stored', byParticipant],
        ['Login Unsuccessful - Incorrect Password', { ...byParticipant, rcpro_ip: participantIp }],
        ['Login Successful', { ...byParticipant, rcpro_ip: participantIp }],
        ['REDCapPRO Survey Accessed', { ...byParticipant, instrument: 'form_1', survey_hash: /^\w+$/ }],
        ['Disenrolled Participant', byManager],
    ];
    for (const [message, values] of expected) {
        const rows = rowsWithMessage(adminPage, message);
        await expect(rows.first(), message).toBeVisible();
        await expectCells(rows.first(), values);
    }
    for (const message of ['Participant Registered', 'Updated Participant Name', 'Password Reset Email - Sent', 'Login Successful', 'Disenrolled Participant']) {
        await expect(rowsWithMessage(adminPage, message), `exactly one "${message}"`).toHaveCount(1);
    }

    await searchLogs(adminPage, 'Changed user role');
    const roleChange = withCell(adminPage, rowsWithMessage(adminPage, 'Changed user role'), 'redcap_user_acted_upon', STAFF.none);
    await expect(roleChange).toHaveCount(1);
    await expectCells(roleChange, { redcap_user: STAFF.manager, old_role: String(ROLE.NONE), new_role: String(ROLE.MONITOR) });
    await snap(adminPage, 'role change entry');

    await searchLogs(adminPage, 'Submitted Settings Form');
    const settingsSaved = rowsWithMessage(adminPage, 'Submitted Settings Form');
    await expect(settingsSaved).toHaveCount(1);
    await expectCells(settingsSaved, { redcap_user: STAFF.manager });
});

test('password hashes and reset tokens are never sent to the page, shown, or findable by search', async ({ adminPage, mail, snap }) => {
    const participant = await createParticipant(adminPage, project.pid, { firstName: 'Secret' });
    const since = Date.now();
    await selectOnManagePage(adminPage, participant);
    await adminPage.getByRole('button', { name: 'Reset Password' }).click();
    await expectResult(adminPage, TEXT.resetSent);
    const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT, since });
    const token = new URL(/** @type {string} */ (email.links.find((href) => href.includes('reset-password')))).searchParams.get('t');
    expect(token, 'a token in the reset link').toBeTruthy();
    const secrets = [/** @type {string} */ (token), '$2y$'];

    /** @type {string[]} */
    const bodies = [];
    adminPage.on('response', async (response) => {
        if ((response.request().postData() || '').includes('\r\ngetLogs\r\n')) bodies.push(await response.text());
    });
    await openLogs(adminPage);
    await searchLogs(adminPage, participant.username);
    const participantRow = rowsWithMessage(adminPage, 'PARTICIPANT');
    await expect(participantRow).toHaveCount(1);
    // The data row of the participant: its state is visible, its secrets are not
    await expectCells(participantRow, { email: participant.email, token_valid: '1' });
    await participantRow.locator('td').first().click();
    await expect(swal(adminPage).locator('.swal2-html-container')).toContainText(`rcpro_username: ${participant.username}`);
    await snap(adminPage, 'participant entry details');
    for (const secret of secrets) {
        await expect(adminPage.locator('#RCPRO_TABLE')).not.toContainText(secret);
        await expect(swal(adminPage)).not.toContainText(secret);
    }
    await adminPage.keyboard.press('Escape');

    for (const secret of secrets) {
        await searchLogs(adminPage, secret);
        await expect(logRows(adminPage)).toHaveText(TEXT.noMatch);
    }
    await snap(adminPage, 'token search finds nothing');
    expect(bodies.length).toBeGreaterThanOrEqual(3);
    for (const body of bodies) {
        for (const secret of secrets) expect(body).not.toContain(secret);
    }
});

test('clicking an entry opens a dialog listing each of its non-empty fields', async ({ adminPage, snap }) => {
    const participant = seeded[1];
    await openLogs(adminPage);
    await searchLogs(adminPage, participant.username);
    const row = rowsWithMessage(adminPage, 'Participant Registered');
    const timestamp = await cell(row, 'timestamp').innerText();
    const ip = await cell(row, 'ip').innerText();
    const uiId = await cell(row, 'ui_id').innerText();

    await row.click();
    const items = swal(adminPage).locator('.swal2-html-container li');
    await expect(items).toHaveText([
        `timestamp: ${timestamp}`,
        'message: Participant Registered',
        `rcpro_username: ${participant.username}`,
        `redcap_user: ${STAFF.admin}`,
        `ui_id: ${uiId}`,
        `ip: ${ip}`,
    ]);
    await expect(items.locator('strong')).toHaveText(['timestamp', 'message', 'rcpro_username', 'redcap_user', 'ui_id', 'ip']);
    await snap(adminPage, 'entry dialog');

    await swal(adminPage).getByRole('button', { name: 'OK' }).click();
    await expect(adminPage.locator('.swal2-container')).toHaveCount(0);
});

test('hidden columns stay hidden after a reload until Restore Default', async ({ adminPage, snap }) => {
    await openLogs(adminPage);
    await adminPage.locator('button.buttons-colvis').click();
    const ipToggle = adminPage.locator('.dt-button-collection button').filter({ hasText: /^Ip$/ });
    await expect(ipToggle).toHaveClass(/dt-button-active/);
    await ipToggle.click();
    await expect(ipToggle).not.toHaveClass(/dt-button-active/);
    await adminPage.locator('.dt-button-collection button').filter({ hasText: /^Ui Id$/ }).click();
    await snap(adminPage, 'column visibility menu');
    await adminPage.keyboard.press('Escape');

    const hidden = LOG_COLUMNS.map(headerOf).filter((header) => !['Ip', 'Ui Id'].includes(header));
    expect(await visibleHeaders(adminPage).allInnerTexts()).toEqual(hidden);

    await adminPage.reload();
    await expect(adminPage.locator('div.dt-info')).toContainText('Showing');
    expect(await visibleHeaders(adminPage).allInnerTexts()).toEqual(hidden);
    await expect(logRows(adminPage).first().locator('td')).toHaveCount(hidden.length);
    await snap(adminPage, 'columns still hidden after reload');

    await Promise.all([
        adminPage.waitForEvent('load'),
        adminPage.locator('div.dt-buttons button', { hasText: TEXT.restoreDefault }).click(),
    ]);
    await expect(adminPage.locator('div.dt-info')).toContainText('Showing');
    expect(await visibleHeaders(adminPage).allInnerTexts()).toEqual(LOG_COLUMNS.map(headerOf));
    await snap(adminPage, 'restored');
});

test('CSV and Excel exports download the rows on screen and are themselves logged', async ({ userPage, adminPage, snap }) => {
    const participant = await registerParticipant(adminPage, project.pid, { firstName: '=1+1', lastName: `Formula${unique()}` });
    const manager = await userPage(STAFF.manager);
    await openLogs(manager);
    await searchLogs(manager, participant.username);
    await expect(rowsWithMessage(manager, 'PARTICIPANT')).toHaveCount(1);
    await snap(manager, 'rows to export');

    const csv = await exportLogs(manager, 'csv');
    expect(csv.name).toMatch(/\.csv$/);
    const rows = parseCsv(fs.readFileSync(csv.path, 'utf8'));
    expect(rows[0]).toEqual(LOG_COLUMNS.map(headerOf));
    const exported = rows.slice(1);
    expect(exported.map((r) => r[1]).sort()).toEqual(['PARTICIPANT', 'Participant Created', 'Participant Registered']);
    const participantLine = exported.find((r) => r[1] === 'PARTICIPANT');
    expect(participantLine?.[LOG_COLUMNS.indexOf('rcpro_username')]).toBe(participant.username);
    expect(participantLine?.[LOG_COLUMNS.indexOf('lname')]).toBe(participant.lastName);

    const excel = await exportLogs(manager, 'excel');
    expect(excel.name).toMatch(/\.xlsx$/);
    // The page carries JSZip for the Excel export; use it to read the workbook back
    const sheet = await manager.evaluate(async (base64) => {
        const zip = await /** @type {any} */ (window).JSZip.loadAsync(base64, { base64: true });
        return zip.file('xl/worksheets/sheet1.xml').async('string');
    }, fs.readFileSync(excel.path).toString('base64'));
    expect(sheet).toContain(participant.username);
    expect(sheet).toContain('PARTICIPANT');
    // A value that looks like a formula is written as text, not as a formula
    expect(sheet).toContain('=1+1');
    expect(sheet).not.toMatch(/<f>/);

    await openLogs(adminPage);
    await searchLogs(adminPage, 'Exported logs');
    const exports = withCell(adminPage, rowsWithMessage(adminPage, 'Exported logs'), 'redcap_user', STAFF.manager);
    await expect(exports).toHaveCount(2);
    await snap(adminPage, 'export entries');
});

test('a CSV export neutralises values that a spreadsheet would run as a formula', async ({ adminPage }) => {
    // A participant name such as "=1+1" is exported so that Excel or LibreOffice treat it as text,
    // prefixed with an apostrophe as OWASP recommends against CSV injection (GHSA-x248-5h7m-9wqx)
    const participant = await registerParticipant(adminPage, project.pid, { firstName: '=1+1', lastName: '@SUM(1+1)' });
    await openLogs(adminPage);
    await searchLogs(adminPage, participant.username);
    const csv = await exportLogs(adminPage, 'csv');
    const participantLine = parseCsv(fs.readFileSync(csv.path, 'utf8')).find((r) => r[1] === 'PARTICIPANT');
    expect(participantLine?.[LOG_COLUMNS.indexOf('fname')]).toBe("'=1+1");
    expect(participantLine?.[LOG_COLUMNS.indexOf('lname')]).toBe("'@SUM(1+1)");
    // Other values are exported unchanged
    expect(participantLine?.[LOG_COLUMNS.indexOf('rcpro_username')]).toBe(participant.username);
});

test('a CSV export writes the text the table shows, without escaping it again', async ({ adminPage }) => {
    // The Register page stores names HTML-escaped (#128) and the table shows them as typed (#178);
    // the export must not escape them ("O&#039;Brien" or "O&amp;#039;Brien")
    const participant = await registerParticipant(adminPage, project.pid, { firstName: "O'Brien", lastName: 'Smith & Jones' });
    await openLogs(adminPage);
    await searchLogs(adminPage, participant.username);
    const row = rowsWithMessage(adminPage, 'PARTICIPANT');
    const shown = { fname: await cell(row, 'fname').innerText(), lname: await cell(row, 'lname').innerText() };
    expect(shown.fname.trim()).toBe("O'Brien");
    expect(shown.lname.trim()).toBe('Smith & Jones');
    const csv = await exportLogs(adminPage, 'csv');
    const participantLine = parseCsv(fs.readFileSync(csv.path, 'utf8')).find((r) => r[1] === 'PARTICIPANT');
    expect(participantLine?.[LOG_COLUMNS.indexOf('fname')]).toBe(shown.fname.trim());
    expect(participantLine?.[LOG_COLUMNS.indexOf('lname')]).toBe(shown.lname.trim());
});

test('a participant name that looks like HTML is shown as inert text in the table and the dialog', async ({ adminPage, snap }) => {
    const participant = await registerParticipant(adminPage, project.pid, {
        firstName: '<script>window.__rcproXss = 1</script>',
        lastName: '<img src=x onerror="window.__rcproXss = 2">',
    });
    await openLogs(adminPage);
    await searchLogs(adminPage, participant.username);
    const row = rowsWithMessage(adminPage, 'PARTICIPANT');
    await expect(row).toHaveCount(1);
    // The Register page stores names HTML-escaped and the table escapes them only once (#178),
    // so the name shows as typed and stays text
    await expect(cell(row, 'fname')).toHaveText('<script>window.__rcproXss = 1</script>');
    await expect(cell(row, 'lname')).toHaveText('<img src=x onerror="window.__rcproXss = 2">');
    await expect(adminPage.locator('#RCPRO_TABLE tbody img, #RCPRO_TABLE tbody script')).toHaveCount(0);
    await snap(adminPage, 'html-like name in the table');

    await row.click();
    const details = swal(adminPage).locator('.swal2-html-container');
    await expect(details).toContainText('fname: <script>window.__rcproXss = 1</script>');
    await expect(details).toContainText('lname: <img src=x onerror="window.__rcproXss = 2">');
    await expect(details.locator('img, script')).toHaveCount(0);
    await snap(adminPage, 'html-like name in the dialog');
    expect(await adminPage.evaluate(() => /** @type {any} */ (window).__rcproXss)).toBeUndefined();
});
