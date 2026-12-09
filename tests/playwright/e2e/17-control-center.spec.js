// @ts-check
/**
 * The REDCap-PRO pages in the Control Center: Projects, Participants (with its Reset Password,
 * Update Name, Change Email and Deactivate/Reactivate actions), Staff and Logs. They are for
 * REDCap administrators only, and they show and change data across every project.
 * The tables hold the data of the whole server, so every assertion searches for this
 * spec's own project, participants or users first.
 */
const { test, expect } = require('../fixtures/test');
const { config } = require('../fixtures/config');
const { moduleUrl, versionUrl, csrfToken, asAdmin } = require('../fixtures/redcap');
const {
    ROLE,
    SUBJECT,
    uniqueEmail,
    createTestProject,
    registerParticipant,
    createParticipant,
    setPassword,
    loginOnSurvey,
    swal,
} = require('../fixtures/rcpro');

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('../fixtures/rcpro').Participant} Participant */

const TEXT = {
    adminOnly: 'You must be an admin to view this page',
    resetSent: 'Successfully reset password for participant.',
    nameChanged: "Successfully updated participant's name.",
    mustProvideName: 'You must provide a first and last name',
    emailChanged: "Successfully changed participant's email address.",
    emailExists: 'The provided email address is already associated with a REDCapPRO account.',
    deactivated: 'Successfully deactivated this participant.',
    reactivated: 'Successfully reactivated this participant.',
    notExist: 'The provided participant does not exist in the system.',
    notActive: 'The user associated with this email is not currently active in REDCapPRO.',
};

const EMAIL_CHANGED_SUBJECT = 'REDCapPRO - Email Address Changed';

/** Columns of the Participants table, in order */
const COL = { UID: 0, USERNAME: 1, ACTIVE: 2, PW_SET: 3, FNAME: 4, LNAME: 5, EMAIL: 6, PROJECTS: 7, ACTIONS: 8 };

/** The module's JavaScript object, which every Control Center page and most project pages initialise */
const JSMO = 'ExternalModules.YaleREDCap.REDCapPRO';

/** @type {import('../fixtures/rcpro').TestProject} */
let project;
/** A second project used for the Projects and Staff tables and as a project the participants are not in */
/** @type {import('../fixtures/rcpro').TestProject} */
let otherProject;
/** Participants enrolled in otherProject, without a password; no test changes them */
/** @type {Participant[]} */
let otherEnrolled;

/**
 * Call one of the module's AJAX actions through the JavaScript module object of the loaded page
 * @param {Page} page
 * @param {string} action
 * @param {Record<string, any>} [payload]
 */
function ajax(page, action, payload = {}) {
    return page.evaluate(({ jsmo, action, payload }) => eval(jsmo).ajax(action, payload), { jsmo: JSMO, action, payload });
}

/**
 * Open a Control Center DataTable page and type a search into its search box
 * @param {Page} page
 * @param {string} modulePage e.g. "src/cc_participants"
 * @param {string} search
 */
async function openAndSearch(page, modulePage, search) {
    await page.goto(moduleUrl(modulePage));
    await expect(page.locator('div.wrapper')).toBeVisible();
    await page.locator('div.dt-search input').fill(search);
    await expect(page.locator('div.dt-info')).toContainText('filtered from');
}

/**
 * The Participants page, searched for one participant; returns that participant's row
 * @param {Page} page
 * @param {string} email
 */
async function participantRow(page, email) {
    await openAndSearch(page, 'src/cc_participants', email);
    const row = page.locator('#RCPRO_TABLE tbody tr', { hasText: email });
    await expect(row).toHaveCount(1);
    return row;
}

/**
 * Wait for the result dialog that the Participants page shows after one of its actions, and close it
 * @param {Page} page
 * @param {'success'|'error'} icon
 * @param {string} title
 */
async function expectResult(page, icon, title) {
    const dialog = page.locator(`.swal2-popup.swal2-show.swal2-icon-${icon}`);
    await expect(dialog.locator('.swal2-title')).toHaveText(title);
}

/** @param {Page} page */
async function closeDialog(page) {
    await swal(page).locator('button.swal2-confirm').click();
    await expect(swal(page)).toBeHidden();
}

/**
 * The Control Center Logs page, searched; returns the rows with the given message
 * @param {Page} page
 * @param {string} search
 * @param {string} message
 */
async function ccLogRows(page, search, message) {
    await openAndSearch(page, 'src/cc_logs', search);
    return page.locator('#RCPRO_TABLE tbody tr').filter({ has: page.getByRole('cell', { name: message, exact: true }) });
}

/**
 * The REDCap-PRO participant id (User_ID) of a participant, as the Participants page reports it
 * @param {Page} adminPage
 * @param {string} email
 * @returns {Promise<number>}
 */
async function participantId(adminPage, email) {
    await adminPage.goto(moduleUrl('src/cc_participants'));
    const rows = /** @type {any[]} */ (await ajax(adminPage, 'getParticipantsCC'));
    const row = rows.find((r) => r.email === email);
    if (!row) throw new Error(`${email} is not on the Control Center Participants page`);
    return row.rcpro_participant_id;
}

/**
 * The newest module log entry that the Control Center log search finds, read through the
 * Logs page's own AJAX action
 * @param {Page} adminPage on a Control Center page
 * @param {string} search
 * @returns {Promise<Record<string, string>|undefined>}
 */
async function newestLog(adminPage, search) {
    const result = await ajax(adminPage, 'getLogs', {
        draw: 1, search: { value: search }, start: 0, length: 1,
        order: [{ column: 0, dir: 'desc' }], columns: [{ data: 'log_id', search: { value: '' } }],
        minDate: '', maxDate: '', cc: true,
    });
    return result.data[0];
}

test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    await asAdmin(browser, async (adminPage) => {
        project = await createTestProject(adminPage, { title: 'Control Center', staff: { alice: ROLE.MANAGER } });
        otherProject = await createTestProject(adminPage, {
            title: 'Control Center counts',
            staff: { alice: ROLE.MANAGER, bob: ROLE.USER, carol: ROLE.MONITOR, dan: ROLE.NONE },
        });
        otherEnrolled = [];
        for (const firstName of ['Olive', 'Otto']) {
            otherEnrolled.push(await registerParticipant(adminPage, otherProject.pid, { firstName, enroll: true }));
        }
        // Registered only: must not count as a participant of the project
        await registerParticipant(adminPage, otherProject.pid, { firstName: 'Nora' });
    });
});

test.describe('access', () => {
    test('alice, a REDCap-PRO manager who is not an administrator, gets none of the Control Center pages', async ({ userPage, snap }) => {
        const alicePage = await userPage(config.users.alice.username);
        for (const modulePage of ['src/cc_projects', 'src/cc_participants', 'src/cc_staff', 'src/cc_logs']) {
            const response = await alicePage.goto(moduleUrl(modulePage));
            expect(response?.ok(), `${modulePage} responds`).toBe(true);
            await expect(alicePage.locator('#RCPRO_TABLE'), modulePage).toHaveCount(0);
            await expect(alicePage.locator('ul.rcpro-nav'), modulePage).toHaveCount(0);
            await snap(alicePage, `alice on ${modulePage}`);
        }
    });

    test("the Control Center's AJAX actions and the Participants form refuse alice", async ({ adminPage, userPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Ada', enroll: true });
        const id = await participantId(adminPage, participant.email);

        const alicePage = await userPage(config.users.alice.username);
        await alicePage.goto(moduleUrl('src/manage', { pid: project.pid }));
        expect(await ajax(alicePage, 'getProjectsCC')).toBe(TEXT.adminOnly);
        expect(await ajax(alicePage, 'getParticipantsCC')).toBe(TEXT.adminOnly);
        expect(await ajax(alicePage, 'getStaffCC')).toBe(TEXT.adminOnly);
        const logs = await ajax(alicePage, 'getLogs', {
            draw: 1, search: { value: participant.email }, start: 0, length: 10,
            order: [{ column: 0, dir: 'desc' }], columns: [{ data: 'log_id', search: { value: '' } }],
            minDate: '', maxDate: '', cc: true,
        });
        expect(logs).toBeNull();

        await adminPage.goto(moduleUrl('src/cc_logs'));
        const exportBefore = await newestLog(adminPage, 'Exported logs');
        await ajax(alicePage, 'exportLogs', { cc: true, export_type: 'csv' });
        expect(await newestLog(adminPage, 'Exported logs'), 'no "Exported logs" entry for alice').toEqual(exportBefore);

        const response = await alicePage.request.post(moduleUrl('src/cc_participants'), {
            form: { toUpdateActivity: String(id), statusAction: 'deactivate', redcap_csrf_token: await csrfToken(alicePage) },
        });
        expect((await response.text()).trim()).toBe('');

        const row = await participantRow(adminPage, participant.email);
        await expect(row.locator('td').nth(COL.ACTIVE).locator('i')).toHaveAttribute('title', 'Active');
        await snap(adminPage, 'participant still active after alice posted the form');
    });
});

test.describe('Projects page', () => {
    test('lists a project using the module with its PID, title, status and counts', async ({ adminPage, snap }) => {
        await openAndSearch(adminPage, 'src/cc_projects', otherProject.title);
        await expect(adminPage.locator('h2')).toHaveText('Projects');
        await expect(adminPage.getByText('All projects currently utilizing REDCapPRO')).toBeVisible();
        await expect(adminPage.locator('ul.rcpro-nav a.nav-link.active')).toHaveText('Projects');
        const headers = adminPage.locator('.dt-scroll-head th');
        await expect(headers).toHaveText(['Project ID', 'REDCap PID', 'Title', 'Status', '# Participants', '# Staff Members', '# Records']);

        const row = adminPage.locator('#RCPRO_TABLE tbody tr', { hasText: otherProject.title });
        await expect(row).toHaveCount(1);
        const cells = row.locator('td');
        await expect(cells.nth(0)).toHaveText(/^\d+$/);
        await expect(cells.nth(1)).toHaveText(String(otherProject.pid));
        await expect(cells.nth(2)).toHaveText(otherProject.title);
        await expect(cells.nth(3)).toHaveText('Development');
        // Two enrolled participants; the third was only registered
        await expect(cells.nth(4)).toHaveText('2');
        // alice, bob and carol hold roles; dan has "No Access"
        await expect(cells.nth(5)).toHaveText('3');
        await expect(cells.nth(6)).toHaveText('0');
        await snap(adminPage, 'projects table searched for the project');
    });

    test("the project's cells open its REDCap-PRO home, participants, staff and record pages in a new tab", async ({ adminPage, snap }) => {
        await openAndSearch(adminPage, 'src/cc_projects', otherProject.title);
        const row = adminPage.locator('#RCPRO_TABLE tbody tr', { hasText: otherProject.title });
        const targets = [
            { column: 0, url: `page=src%2Fhome&pid=${otherProject.pid}` },
            { column: 4, url: `page=src%2Fmanage&pid=${otherProject.pid}` },
            { column: 5, url: `page=src%2Fmanage-users&pid=${otherProject.pid}` },
            { column: 6, url: `DataEntry/record_status_dashboard.php?pid=${otherProject.pid}` },
        ];
        for (const { column, url } of targets) {
            const [tab] = await Promise.all([
                adminPage.context().waitForEvent('page'),
                row.locator('td').nth(column).locator('div').click(),
            ]);
            await tab.waitForLoadState('domcontentloaded');
            expect(tab.url()).toContain(url);
            await snap(tab, `opened from column ${column}`);
            await tab.close();
        }
    });
});

test.describe('Staff page', () => {
    test('lists the REDCap users who hold a REDCap-PRO role in the project, with their name and email', async ({ adminPage, snap }) => {
        const users = /** @type {any[]} */ (await otherProject.api.exportUsers());
        const profile = (/** @type {string} */ username) => users.find((u) => u.username === username);

        await adminPage.goto(moduleUrl('src/cc_staff'));
        await expect(adminPage.locator('h2')).toHaveText('Staff Members');
        await expect(adminPage.getByText('All users across studies')).toBeVisible();
        await expect(adminPage.locator('.dt-scroll-head th')).toHaveText(['Username', 'Name', 'Email', 'Projects']);

        for (const username of ['alice', 'bob', 'carol']) {
            await adminPage.locator('div.dt-search input').fill(username);
            const row = adminPage.locator('#RCPRO_TABLE tbody tr').filter({ has: adminPage.getByRole('cell', { name: username, exact: true }) });
            await expect(row).toHaveCount(1);
            await expect(row.locator('td').nth(1)).toHaveText(`${profile(username).firstname} ${profile(username).lastname}`);
            await expect(row.locator('td').nth(2)).toHaveText(profile(username).email);
            const link = row.getByRole('link', { name: `PID ${otherProject.pid}`, exact: true });
            await expect(link).toHaveAttribute('href', new RegExp(`page=src%2Fmanage-users&pid=${otherProject.pid}$`));
            await link.scrollIntoViewIfNeeded();
            await snap(adminPage, `staff row of ${username}`);
        }

        // dan is a REDCap user of the project but has no REDCap-PRO role
        await adminPage.locator('div.dt-search input').fill('dan');
        await expect(adminPage.locator('div.dt-info')).toContainText('filtered from');
        await expect(adminPage.locator('#RCPRO_TABLE tbody').getByRole('link', { name: `PID ${otherProject.pid}`, exact: true })).toHaveCount(0);
    });

    test("clicking a username opens that user in REDCap's Browse Users page", async ({ adminPage, snap }) => {
        await openAndSearch(adminPage, 'src/cc_staff', 'carol');
        await adminPage.locator('#RCPRO_TABLE tbody td', { hasText: /^carol$/ }).click();
        await expect(adminPage).toHaveURL(versionUrl('ControlCenter/view_users.php?username=carol'));
        await snap(adminPage, 'browse users page for carol');
    });
});

test.describe('Participants page', () => {
    test("lists a participant's username, status, password state, name, email and enrolled projects", async ({ adminPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid, { firstName: 'Lena', lastName: `Listed${Date.now()}` });

        const row = await participantRow(adminPage, participant.email);
        await expect(adminPage.locator('h2')).toHaveText('Manage Participants');
        await expect(adminPage.getByText('All participants across studies')).toBeVisible();
        await expect(adminPage.locator('.dt-scroll-head th')).toHaveText(
            ['User_ID', 'Username', 'Active', 'Password Set', 'First Name', 'Last Name', 'Email', 'Enrolled Projects', 'Actions']);
        const cells = row.locator('td');
        await expect(cells.nth(COL.UID)).toHaveText(/^\d+$/);
        await expect(cells.nth(COL.USERNAME)).toHaveText(participant.username);
        await expect(cells.nth(COL.ACTIVE).locator('i')).toHaveAttribute('title', 'Active');
        await expect(cells.nth(COL.PW_SET).locator('i')).toHaveAttribute('title', 'Password Set');
        await expect(cells.nth(COL.FNAME)).toHaveText(participant.firstName);
        await expect(cells.nth(COL.LNAME)).toHaveText(participant.lastName);
        await expect(cells.nth(COL.EMAIL)).toHaveText(participant.email);
        const projectLink = cells.nth(COL.PROJECTS).getByRole('link', { name: `PID ${project.pid}`, exact: true });
        await expect(projectLink).toHaveAttribute('href', new RegExp(`page=src%2Fmanage&pid=${project.pid}$`));
        await expect(cells.nth(COL.ACTIONS).locator('a[title]')).toHaveCount(4);
        for (const title of ['Reset Password', 'Update Participant Name', 'Change Email Address', 'Deactivate Participant']) {
            await expect(cells.nth(COL.ACTIONS).locator(`a[title="${title}"]`)).toBeVisible();
        }
        await snap(adminPage, 'participant with a password');

        const noPassword = otherEnrolled[0];
        const otherRow = await participantRow(adminPage, noPassword.email);
        await expect(otherRow.locator('td').nth(COL.PW_SET).locator('i')).toHaveAttribute('title', 'Password Not Set');
        await expect(otherRow.locator('td').nth(COL.PROJECTS)).toHaveText(`PID ${otherProject.pid}`);
        await snap(adminPage, 'participant without a password');

        await otherRow.getByRole('link', { name: `PID ${otherProject.pid}`, exact: true }).click();
        await expect(adminPage).toHaveURL(new RegExp(`page=src%2Fmanage&pid=${otherProject.pid}`));
    });

    test('the User_ID cell opens the registration details of the participant', async ({ adminPage, snap }) => {
        const participant = otherEnrolled[1];
        const row = await participantRow(adminPage, participant.email);
        const id = await row.locator('td').nth(COL.UID).innerText();
        await row.locator('td').nth(COL.UID).click();

        const details = swal(adminPage).locator('.swal2-html-container li');
        await expect(details).toHaveText([
            `User_ID: ${id}`,
            `Username: ${participant.username}`,
            /^Registered At: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
            `Registered By: ${config.users.admin.username}`,
        ]);
        await snap(adminPage, 'registration details');
    });

    test("Update Participant Name refuses a blank name, then saves and logs the new name", async ({ adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Nina', lastName: `Before${Date.now()}`, enroll: true });
        const row = await participantRow(adminPage, participant.email);

        await row.locator('a[title="Update Participant Name"]').click();
        await expect(swal(adminPage).locator('.swal2-title')).toHaveText('Enter the new name for this participant');
        await expect(adminPage.locator('#swal-fname')).toHaveValue(participant.firstName);
        await expect(adminPage.locator('#swal-lname')).toHaveValue(participant.lastName);
        await adminPage.locator('#swal-fname').fill('   ');
        await snap(adminPage, 'blank first name');
        await swal(adminPage).getByRole('button', { name: 'Change Participant Name' }).click();
        await expect(adminPage.locator('.swal2-popup.swal2-show.swal2-icon-error .swal2-title')).toHaveText(TEXT.mustProvideName);
        await snap(adminPage, 'blank name refused');

        const newLastName = `After${Date.now()}`;
        await adminPage.goto(moduleUrl('src/cc_participants'));
        await row.locator('a[title="Update Participant Name"]').click();
        await adminPage.locator('#swal-fname').fill('Nadia');
        await adminPage.locator('#swal-lname').fill(newLastName);
        await swal(adminPage).getByRole('button', { name: 'Change Participant Name' }).click();
        await expectResult(adminPage, 'success', TEXT.nameChanged);
        await snap(adminPage, 'name changed');
        await closeDialog(adminPage);
        await expect(row.locator('td').nth(COL.FNAME)).toHaveText('Nadia');
        await expect(row.locator('td').nth(COL.LNAME)).toHaveText(newLastName);

        const logs = await ccLogRows(adminPage, participant.username, 'Updated Participant Name');
        await expect(logs).toHaveCount(1);
        await expect(logs).toContainText(`${participant.firstName} ${participant.lastName}`);
        await expect(logs).toContainText(`Nadia ${newLastName}`);
        await snap(adminPage, 'name change in the logs');
    });

    test('names that look like script or HTML reach the action dialogs as text, without running anything', async ({ adminPage, snap }) => {
        // GHSA-w92x-3r3x-r647: the actions used to be inline onclick scripts built from the names,
        // and the dialogs put the names into HTML
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Quinn', lastName: `Q${Date.now()}` });
        const row = await participantRow(adminPage, participant.email);
        const craftedFirst = '<img src=x onerror="window.__rcproXss=2">';
        const craftedLast = "x');window.__rcproXss=1;('";
        await row.locator('a[title="Update Participant Name"]').click();
        await adminPage.locator('#swal-fname').fill(craftedFirst);
        await adminPage.locator('#swal-lname').fill(craftedLast);
        await swal(adminPage).getByRole('button', { name: 'Change Participant Name' }).click();
        await expectResult(adminPage, 'success', TEXT.nameChanged);
        await closeDialog(adminPage);

        await adminPage.goto(moduleUrl('src/cc_participants'));
        for (const title of ['Update Participant Name', 'Change Email Address', 'Deactivate Participant']) {
            await row.locator(`a[title="${title}"]`).click();
            await expect(swal(adminPage)).toBeVisible();
            await expect(swal(adminPage).locator('img:not(.swal2-image)')).toHaveCount(0);
            await expect(swal(adminPage)).not.toContainText('&#039;');
            await swal(adminPage).locator('.swal2-cancel').click();
            await expect(swal(adminPage)).toBeHidden();
        }
        await row.locator('a[title="Change Email Address"]').click();
        await expect(swal(adminPage).locator('.swal2-title')).toContainText(`${craftedFirst} ${craftedLast}`);
        await swal(adminPage).locator('.swal2-cancel').click();
        await row.locator('a[title="Update Participant Name"]').click();
        await expect(adminPage.locator('#swal-fname')).toHaveValue(craftedFirst);
        await expect(adminPage.locator('#swal-lname')).toHaveValue(craftedLast);
        await snap(adminPage, 'crafted name in the dialog');
        expect(await adminPage.evaluate(() => /** @type {any} */ (window).__rcproXss)).toBeUndefined();

        // The log entry has the names as typed
        const logs = await ccLogRows(adminPage, participant.username, 'Updated Participant Name');
        await expect(logs).toContainText(`${craftedFirst} ${craftedLast}`);
    });

    test('Change Email Address refuses a malformed or taken address, then changes, emails and logs the new one', async ({ adminPage, mail, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Emil', enroll: true });
        const takenEmail = otherEnrolled[0].email;
        const row = await participantRow(adminPage, participant.email);
        const emailInput = swal(adminPage).locator('input.swal2-input[type="email"]');
        const confirm = swal(adminPage).getByRole('button', { name: 'Change Email', exact: true });

        await row.locator('a[title="Change Email Address"]').click();
        await expect(swal(adminPage).locator('.swal2-title')).toHaveText(`Enter the new email address for ${participant.firstName} ${participant.lastName}`);
        await expect(emailInput).toHaveAttribute('placeholder', participant.email);
        await emailInput.fill('not-an-email');
        await confirm.click();
        await expect(swal(adminPage).locator('.swal2-validation-message')).toHaveText('Invalid email address');
        await snap(adminPage, 'malformed address refused');

        await emailInput.fill(takenEmail);
        await confirm.click();
        await expectResult(adminPage, 'error', TEXT.emailExists);
        await snap(adminPage, 'taken address refused');
        await closeDialog(adminPage);
        await expect(row.locator('td').nth(COL.EMAIL)).toHaveText(participant.email);

        const newEmail = uniqueEmail('changed');
        const since = Date.now();
        await row.locator('a[title="Change Email Address"]').click();
        await emailInput.fill(newEmail);
        await confirm.click();
        await expectResult(adminPage, 'success', TEXT.emailChanged);
        await closeDialog(adminPage);
        await adminPage.locator('div.dt-search input').fill(participant.username);
        const changedRow = adminPage.locator('#RCPRO_TABLE tbody tr', { hasText: participant.username });
        await expect(changedRow.locator('td').nth(COL.EMAIL)).toHaveText(newEmail);
        await snap(adminPage, 'address changed');

        const notice = await mail.waitForEmail({ to: newEmail, subject: EMAIL_CHANGED_SUBJECT, since });
        expect(notice.text).toContain(participant.username);
        expect(notice.text).toContain(participant.email);

        const logs = await ccLogRows(adminPage, participant.username, 'Changed Email Address');
        await expect(logs).toHaveCount(1);
        await expect(logs).toContainText(newEmail);
        await snap(adminPage, 'email change in the logs');
    });

    test('Reset Password emails a reset link without a project, which lets the participant set a new password', async ({ adminPage, mail, participantPage, newParticipantPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid, { firstName: 'Rhea' });
        const row = await participantRow(adminPage, participant.email);
        const since = Date.now();

        await row.locator('a[title="Reset Password"]').click();
        await expectResult(adminPage, 'success', TEXT.resetSent);
        await snap(adminPage, 'reset email sent');

        const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT, since });
        expect(email.text).toContain(participant.username);
        const link = email.links.find((href) => href.includes('reset-password'));
        expect(link).toMatch(/page=src%2Freset-password&NOAUTH&t=[0-9a-f]{64}$/);
        expect(link).not.toContain('pid=');

        const newPassword = 'N3w!Reset#Passw0rd';
        await setPassword(participantPage, /** @type {string} */ (link), newPassword);
        await expect(participantPage.locator('h2.title')).toHaveText('Password Successfully Reset');
        await snap(participantPage, 'password reset by the participant');

        const surveyPage = await newParticipantPage();
        await loginOnSurvey(surveyPage, project.surveyUrl, { username: participant.username, password: newPassword });
        await expect(surveyPage.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(surveyPage, 'logged in with the new password');

        const logs = await ccLogRows(adminPage, participant.username, 'Password Reset Email - Sent');
        await expect(logs).toHaveCount(1);
        await expect(logs.first()).toContainText('system');
    });

    test.describe('deactivating a participant', () => {
        test('the participant is shown inactive, cannot be enrolled in another project but can still take surveys of their project, until reactivated', async ({ adminPage, newParticipantPage, snap }) => {
            const participant = await createParticipant(adminPage, project.pid, { firstName: 'Dana' });
            const row = await participantRow(adminPage, participant.email);

            await row.locator('a[title="Deactivate Participant"]').click();
            await expect(swal(adminPage).locator('.swal2-icon.swal2-warning')).toBeVisible();
            await snap(adminPage, 'deactivate confirmation');
            await swal(adminPage).getByRole('button', { name: 'Deactivate', exact: true }).click();
            await expectResult(adminPage, 'success', TEXT.deactivated);
            await closeDialog(adminPage);
            await expect(row.locator('td').nth(COL.ACTIVE).locator('i')).toHaveAttribute('title', 'Inactive');
            await expect(row.locator('a[title="Reactivate Participant"]')).toBeVisible();
            // Deactivation does not end existing enrollments
            await expect(row.locator('td').nth(COL.PROJECTS)).toHaveText(`PID ${project.pid}`);
            await snap(adminPage, 'participant inactive');

            const searchOnEnrollPage = async () => {
                await adminPage.goto(moduleUrl('src/enroll', { pid: otherProject.pid }));
                await adminPage.locator('#REDCapPRO_Search').fill(participant.email);
                await adminPage.locator('#REDCapPRO_Search').blur();
                await adminPage.locator('#emailSearchButton').click();
            };
            await searchOnEnrollPage();
            await expect(adminPage.locator('#searchResults')).toContainText(TEXT.notActive);
            await snap(adminPage, 'inactive participant cannot be enrolled');

            const surveyPage = await newParticipantPage();
            await loginOnSurvey(surveyPage, project.surveyUrl, participant);
            await expect(surveyPage.locator('input[name="survey_username"]')).toHaveValue(participant.username);
            await snap(surveyPage, 'inactive participant still reaches the survey of their project');

            const reactivateRow = await participantRow(adminPage, participant.email);
            await reactivateRow.locator('a[title="Reactivate Participant"]').click();
            await swal(adminPage).getByRole('button', { name: 'Reactivate', exact: true }).click();
            await expectResult(adminPage, 'success', TEXT.reactivated);
            await closeDialog(adminPage);
            await expect(reactivateRow.locator('td').nth(COL.ACTIVE).locator('i')).toHaveAttribute('title', 'Active');
            await expect(reactivateRow.locator('a[title="Deactivate Participant"]')).toBeVisible();

            await searchOnEnrollPage();
            await expect(adminPage.locator('#searchResults')).toContainText(participant.username);
            await expect(adminPage.locator('#searchResults')).not.toContainText(TEXT.notActive);
            await snap(adminPage, 'reactivated participant can be enrolled again');

            const logs = await ccLogRows(adminPage, participant.username, 'Set participant active status');
            await expect(logs).toHaveCount(2);
        });

        // Module bug: src/cc_participants.php:257
        // Expected: the confirmation asks "Are you sure you want to deactivate Fay ...?" (cc_participants_confirm).
        // Actual: the title is empty, because cc_participants.php:257 asks for the language key
        // cc_participants_toggle_active_status, which no lang/*.ini file defines.
        test.fixme('the confirmation dialog asks whether to deactivate the participant by name', async ({ adminPage }) => {
            const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Fay' });
            const row = await participantRow(adminPage, participant.email);
            await row.locator('a[title="Deactivate Participant"]').click();
            await expect(swal(adminPage).locator('.swal2-title'))
                .toHaveText(`Are you sure you want to deactivate ${participant.firstName} ${participant.lastName}?`);
        });

        test('changing the status of a participant who does not exist is refused', async ({ adminPage, snap }) => {
            await adminPage.goto(moduleUrl('src/cc_participants'));
            const response = await adminPage.request.post(moduleUrl('src/cc_participants'), {
                form: { toUpdateActivity: '999999999', statusAction: 'deactivate', redcap_csrf_token: await csrfToken(adminPage) },
            });
            await adminPage.setContent(await response.text(), { waitUntil: 'domcontentloaded' });
            await expectResult(adminPage, 'error', TEXT.notExist);
            await snap(adminPage, 'unknown participant refused');
        });
    });
});

test.describe('Logs page', () => {
    test("shows every module log with the Control Center's extra columns, finds this spec's entries and opens a row's details", async ({ adminPage, snap }) => {
        const participant = otherEnrolled[0];
        const rows = await ccLogRows(adminPage, participant.username, 'Participant Created');
        await expect(adminPage.locator('ul.rcpro-nav a.nav-link.active')).toHaveText('Logs');
        const headers = adminPage.locator('.dt-scroll-head th');
        for (const header of ['Log Id', 'Timestamp', 'Message', 'Rcpro Username', 'Redcap User', 'Project Id', 'Pw', 'Token', 'Rcpro Participant Id']) {
            await expect(headers.filter({ hasText: new RegExp(`^${header}$`) })).toHaveCount(1);
        }
        await expect(rows).toHaveCount(1);
        await snap(adminPage, 'logs searched for a participant');

        await rows.first().click();
        const details = swal(adminPage).locator('.swal2-html-container');
        await expect(details.locator('li', { hasText: /^message: / })).toHaveText('message: Participant Created');
        await expect(details.locator('li', { hasText: /^rcpro_username: / })).toHaveText(`rcpro_username: ${participant.username}`);
        await expect(details.locator('li', { hasText: /^redcap_user: / })).toHaveText(`redcap_user: ${config.users.admin.username}`);
        await snap(adminPage, 'log row details');
    });

    test('the CSV button downloads the shown logs and records the export in the logs', async ({ adminPage, snap }) => {
        const participant = otherEnrolled[1];
        await openAndSearch(adminPage, 'src/cc_logs', participant.username);
        const lastLogId = Number((await newestLog(adminPage, 'Exported logs'))?.log_id ?? 0);

        const [download] = await Promise.all([
            adminPage.waitForEvent('download'),
            // The page reports the export with a separate request, which must finish before the page is left
            adminPage.waitForResponse((response) => (response.request().postData() || '').includes('exportLogs')),
            adminPage.locator('button.buttons-csv').click(),
        ]);
        expect(download.suggestedFilename()).toMatch(/\.csv$/);
        const csv = await (await download.createReadStream()).toArray();
        expect(Buffer.concat(csv).toString('utf8')).toContain(participant.username);

        const exports = await ccLogRows(adminPage, 'Exported logs', 'Exported logs');
        const newest = exports.first();
        await expect(newest.locator('td').first()).toHaveText(/^\d+$/);
        expect(Number(await newest.locator('td').first().innerText())).toBeGreaterThan(lastLogId);
        await expect(newest).toContainText(config.users.admin.username);
        await snap(adminPage, 'export recorded in the logs');
    });
});
