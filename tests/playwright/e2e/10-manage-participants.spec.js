// @ts-check
/**
 * The Manage Participants page (src/manage.php): the table of enrolled participants and
 * what each REDCap-PRO role sees in it, and the actions on a selected participant
 * (Reset Password, Change Name, Change Email, Disenroll, switching the Data Access Group),
 * with the role and DAG checks the page's form handler makes.
 */
const { test, expect } = require('../fixtures/test');
const { config } = require('../fixtures/config');
const { moduleUrl, storageStatePath } = require('../fixtures/redcap');
const {
    ROLE,
    SUBJECT,
    unique,
    uniqueEmail,
    createTestProject,
    registerParticipant,
    createParticipant,
    setPassword,
    submitLogin,
    loginOnSurvey,
    moduleLogRows,
    swal,
} = require('../fixtures/rcpro');

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('../fixtures/rcpro').Participant} Participant */

const TEXT = {
    noPermission: 'You do not have the required role to do that.',
    wrongDag: 'Wrong Data Access Group',
    notEnrolled: 'Participant is Not Enrolled',
    noParticipant: 'No participant was chosen',
    resetSent: 'Successfully sent password reset email to participant.',
    nameChanged: "Successfully updated participant's name.",
    emailChanged: "Successfully changed participant's email address.",
    emailExists: 'The provided email address is already associated with a REDCapPRO account.',
    disenrolled: 'Successfully disenrolled participant from project.',
    dagChanged: "Successfully changed participant's Data Access Group.",
    mustEnterName: 'You must provide a first and last name',
    invalidLogin: 'Invalid username or password.',
};

const EMAIL_CHANGED_SUBJECT = 'REDCapPRO - Email Address Changed';

const STAFF = {
    manager: config.users.alice.username,
    user: config.users.bob.username,
    monitor: config.users.carol.username,
    /** a Normal User who is in DAG 1 */
    dagUser: config.users.dan.username,
};

/** @type {import('../fixtures/rcpro').TestProject} */
let project;
/** Participants for the read-only table tests; no test changes them */
/** @type {Participant} */
let inDag1;
/** @type {Participant} */
let inDag2;
/** @type {Participant} */
let unassigned;

/**
 * Run setup steps as the REDCap administrator outside a test (in beforeAll)
 * @template T
 * @param {import('@playwright/test').Browser} browser
 * @param {(adminPage: Page) => Promise<T>} run
 * @returns {Promise<T>}
 */
async function asAdmin(browser, run) {
    const context = await browser.newContext({ storageState: storageStatePath(config.users.admin.username) });
    try {
        return await run(await context.newPage());
    } finally {
        await context.close();
    }
}

/**
 * Open the Manage Participants page and wait until the table has been filled
 * @param {Page} page
 * @param {number} [pid]
 */
async function openManagePage(page, pid = project.pid) {
    await page.goto(moduleUrl('src/manage', { pid }));
    await expect(page.locator('h2', { hasText: 'Manage Study Participants' })).toBeVisible();
    await expect(page.locator('#RCPRO_TABLE tbody tr').first()).not.toHaveText('Loading...');
}

/**
 * The table row of a participant
 * @param {Page} page
 * @param {Participant} participant
 */
function rowOf(page, participant) {
    return page.locator('#RCPRO_TABLE tbody tr', { hasText: participant.username });
}

/**
 * Open the Manage Participants page and search for a participant (the table shows ten
 * participants per page, and the project gains participants with every test)
 * @param {Page} page
 * @param {Participant} participant
 */
async function showParticipant(page, participant) {
    await openManagePage(page);
    await page.getByPlaceholder('Search...').fill(participant.username);
}

/**
 * Open the Manage Participants page and select a participant's row
 * @param {Page} page
 * @param {Participant} participant
 */
async function selectParticipant(page, participant) {
    await showParticipant(page, participant);
    const row = rowOf(page, participant);
    await row.locator('td').first().click();
    await expect(row).toHaveClass(/selected/);
}

/**
 * The visible column headers of the table (DataTables keeps a hidden copy of the header)
 * @param {Page} page
 */
async function columnHeaders(page) {
    return page.locator('.dataTables_scrollHead th:visible, .dt-scroll-head th:visible').allInnerTexts();
}

/**
 * The participants the page's own data call returns to the logged-in staff user
 * @param {Page} page a page on which the Manage Participants page is open
 * @returns {Promise<Record<string, any>[]>}
 */
function participantData(page) {
    return page.evaluate(() => /** @type {any} */ (window).RCPRO_module.ajax('getParticipants', {}));
}

/**
 * REDCap-PRO's participant ID (what the page's form posts) of a participant
 * @param {Page} page a page on which the Manage Participants page is open
 * @param {Participant} participant
 */
async function participantIdOf(page, participant) {
    const entry = (await participantData(page)).find((p) => p.username === participant.username);
    if (!entry) throw new Error(`${participant.username} is not in the Manage Participants data`);
    return String(entry.rcpro_participant_id);
}

/**
 * Submit the page's form with hand-picked values, the way a crafted request would,
 * bypassing the buttons a role does not get. Returns once the result page is shown.
 * @param {Page} page a page on which the Manage Participants page is open
 * @param {Record<string, string>} fields hidden input id -> value, e.g. { toDisenroll: '12' }
 */
async function submitManageForm(page, fields) {
    const posted = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes('src%2Fmanage'));
    await page.evaluate((values) => {
        /** @type {any} */ (window).clearForm();
        for (const [id, value] of Object.entries(values)) {
            /** @type {HTMLInputElement} */ (document.getElementById(id)).value = value;
        }
        /** @type {HTMLFormElement} */ (document.getElementById('manage-form')).submit();
    }, fields);
    await posted;
}

/**
 * Assert the title of the result dialog the page shows after a form submission. The dialog
 * belongs to the page that the submission loads, so allow as long as a page load may take.
 * @param {Page} page
 * @param {string} title
 * @param {string} [message] shown when the assertion fails
 */
async function expectResult(page, title, message) {
    await expect(swal(page).locator('.swal2-title'), message).toHaveText(title, { timeout: 45000 });
}

/**
 * Close the result dialog. The page behind it is the Manage Participants page again, with
 * the table reloaded (and the previous search still applied: the table saves its state).
 * @param {Page} page
 */
async function closeResult(page) {
    await page.keyboard.press('Escape');
    await expect(page.locator('.swal2-container')).toHaveCount(0);
}

/**
 * The Cc addresses of an email
 * @param {import('../fixtures/mailpit').Mailpit} mail
 * @param {import('../fixtures/mailpit').Email} email
 * @returns {Promise<string[]>}
 */
async function copiedTo(mail, email) {
    const message = await (await mail.request(`/api/v1/message/${email.id}`)).json();
    return (message.Cc || []).map((/** @type {any} */ cc) => cc.Address);
}

/**
 * Try to log in with a username or email address on the project's survey
 * @param {Page} page a participant's page
 * @param {string} usernameOrEmail
 */
async function tryLogin(page, usernameOrEmail) {
    await page.goto(project.surveyUrl);
    await submitLogin(page, usernameOrEmail, config.participantPassword);
}

test.beforeAll(async ({ browser }) => {
    test.setTimeout(300000);
    await asAdmin(browser, async (adminPage) => {
        project = await createTestProject(adminPage, {
            title: 'Manage participants',
            staff: {
                [STAFF.manager]: ROLE.MANAGER,
                [STAFF.user]: ROLE.USER,
                [STAFF.monitor]: ROLE.MONITOR,
                [STAFF.dagUser]: ROLE.USER,
            },
            userDags: { [STAFF.dagUser]: 'dag_1' },
        });
        inDag1 = await createParticipant(adminPage, project.pid, { firstName: 'Dora', lastName: `One${unique()}`, dag: 'DAG 1' });
        inDag2 = await registerParticipant(adminPage, project.pid, { firstName: 'Dev', lastName: `Two${unique()}`, enroll: true, dag: 'DAG 2' });
        unassigned = await registerParticipant(adminPage, project.pid, { firstName: 'Una', lastName: `None${unique()}`, enroll: true, dag: 'Unassigned' });
    });
});

test.describe('the participant table', () => {
    test('a manager sees every enrolled participant with name, email, DAG and password state, and all actions', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.manager);
        await openManagePage(page);
        await snap(page, 'manage page as manager');

        expect(await columnHeaders(page)).toEqual(['Username', 'First Name', 'Last Name', 'Email', 'Data Access Group']);
        for (const participant of [inDag1, inDag2, unassigned]) {
            const row = rowOf(page, participant);
            await expect(row).toContainText(participant.firstName);
            await expect(row).toContainText(participant.lastName);
            await expect(row).toContainText(participant.email);
        }
        await expect(rowOf(page, inDag1).locator('select.dag_select option:checked')).toHaveText('DAG 1');
        await expect(rowOf(page, inDag2).locator('select.dag_select option:checked')).toHaveText('DAG 2');
        await expect(rowOf(page, unassigned).locator('select.dag_select option:checked')).toHaveText('Unassigned');
        await expect(rowOf(page, inDag1).locator('i[title="Password Set"]')).toBeVisible();
        await expect(rowOf(page, inDag2).locator('i[title="Password Not Set"]')).toBeVisible();

        const buttons = page.locator('button.rcpro-form-button');
        await expect(buttons).toHaveText(['Reset Password', 'Change Name', 'Change Email', 'Disenroll']);
        for (const button of await buttons.all()) await expect(button).toBeDisabled();
        await rowOf(page, inDag1).locator('td').first().click();
        for (const button of await buttons.all()) await expect(button).toBeEnabled();
        await snap(page, 'row selected, actions enabled');
    });

    test('a normal user sees names and email addresses but cannot change them', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.user);
        await openManagePage(page);

        expect(await columnHeaders(page)).toEqual(['Username', 'First Name', 'Last Name', 'Email', 'Data Access Group']);
        await expect(rowOf(page, inDag2)).toContainText(inDag2.email);
        await expect(page.locator('button.rcpro-form-button')).toHaveText(['Reset Password', 'Disenroll']);
        await snap(page, 'manage page as normal user');
    });

    test('a monitor sees only usernames, and the page data holds no names or email addresses', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.monitor);
        await openManagePage(page);
        await snap(page, 'manage page as monitor');

        expect(await columnHeaders(page)).toEqual(['Username']);
        await expect(rowOf(page, inDag1)).toBeVisible();
        await expect(page.locator('#RCPRO_TABLE')).not.toContainText(inDag1.email);
        await expect(page.locator('#RCPRO_TABLE')).not.toContainText(inDag1.lastName);
        await expect(page.locator('button.rcpro-form-button')).toHaveText(['Reset Password']);

        const data = await participantData(page);
        expect(data.map((p) => p.username)).toEqual(expect.arrayContaining([inDag1.username, inDag2.username, unassigned.username]));
        for (const entry of data) {
            expect(Object.keys(entry)).not.toEqual(expect.arrayContaining(['fname']));
            expect(Object.keys(entry)).not.toEqual(expect.arrayContaining(['lname']));
            expect(Object.keys(entry)).not.toEqual(expect.arrayContaining(['email']));
        }
    });

    test('a staff user in DAG 1 sees only the participants enrolled in DAG 1, with the DAG as plain text', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.dagUser);
        await openManagePage(page);
        await snap(page, 'manage page as DAG 1 user');

        await expect(rowOf(page, inDag1)).toContainText('DAG 1');
        await expect(rowOf(page, inDag2)).toHaveCount(0);
        await expect(rowOf(page, unassigned)).toHaveCount(0);
        await expect(page.locator('select.dag_select')).toHaveCount(0);
        const data = await participantData(page);
        expect(data.map((p) => p.username)).toEqual([inDag1.username]);
    });

    test('the search box filters the table and says when nothing matches', async ({ adminPage, snap }) => {
        await openManagePage(adminPage);
        const search = adminPage.getByPlaceholder('Search...');

        await search.fill(inDag2.lastName);
        await expect(adminPage.locator('#RCPRO_TABLE tbody tr')).toHaveCount(1);
        await expect(rowOf(adminPage, inDag2)).toBeVisible();
        await expect(adminPage.locator('.dataTables_info, .dt-info')).toContainText('filtered from');
        await snap(adminPage, 'search by last name');

        await search.fill(inDag1.email);
        await expect(adminPage.locator('#RCPRO_TABLE tbody tr')).toHaveCount(1);
        await expect(rowOf(adminPage, inDag1)).toBeVisible();

        await search.fill(`nobody-${unique()}`);
        await expect(adminPage.locator('#RCPRO_TABLE tbody tr')).toHaveText('No matching results found');
        await snap(adminPage, 'no match');
    });

    test('a project without enrolled participants shows the empty-table message', async ({ adminPage, snap }) => {
        const empty = await createTestProject(adminPage, { title: 'Manage participants, empty' });
        // Registered but not enrolled: still not a participant of this project
        await registerParticipant(adminPage, empty.pid);

        await openManagePage(adminPage, empty.pid);
        await expect(adminPage.locator('#RCPRO_TABLE tbody tr')).toHaveText('No results found in this project');
        await expect(adminPage.locator('.dataTables_info, .dt-info')).toHaveText('Showing 0 to 0 of 0 results');
        await snap(adminPage, 'empty table');
    });
});

test.describe('Reset Password', () => {
    test('a monitor sends a password reset email whose link sets a new password', async ({ userPage, adminPage, participantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid, { dag: 'DAG 2' });
        await mail.deleteTo(participant.email);
        const page = await userPage(STAFF.monitor);

        await selectParticipant(page, participant);
        await page.getByRole('button', { name: 'Reset Password' }).click();
        await expectResult(page, TEXT.resetSent);
        await snap(page, 'reset email sent');

        const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
        expect(email.text).toContain('We have received a request to reset your account password.');
        expect(email.text).toContain(participant.username);
        const link = email.links.find((href) => href.includes('reset-password'));
        expect(link, 'a reset-password link').toBeTruthy();
        await setPassword(participantPage, /** @type {string} */ (link), 'N3w!Passw0rd#9');
        await expect(participantPage.locator('h2.title')).toHaveText('Password Successfully Reset');
        await snap(participantPage, 'password reset by participant');

        const logRows = await moduleLogRows(adminPage, project.pid, participant.username, 'Password Reset Email - Sent');
        await expect(logRows).toHaveCount(1);
        await expect(logRows).toContainText(STAFF.monitor);
    });
});

test.describe('Change Name', () => {
    test('a manager changes a participant\'s name, which the table and the module log show', async ({ userPage, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Old', lastName: `Name${unique()}`, enroll: true, dag: 'DAG 1' });
        const newLast = `Renamed${unique()}`;
        const page = await userPage(STAFF.manager);

        await selectParticipant(page, participant);
        await page.getByRole('button', { name: 'Change Name' }).click();
        await expect(swal(page).locator('.swal2-title')).toHaveText('Enter the new name for this participant');
        await expect(swal(page).locator('#swal-fname')).toHaveValue('Old');
        await expect(swal(page).locator('#swal-lname')).toHaveValue(participant.lastName);
        await swal(page).locator('#swal-fname').fill('  New ');
        await swal(page).locator('#swal-lname').fill(newLast);
        await snap(page, 'change name dialog');
        await swal(page).getByRole('button', { name: 'Change Name' }).click();
        await expectResult(page, TEXT.nameChanged);

        await closeResult(page);
        await expect(rowOf(page, participant).locator('td').nth(1)).toHaveText('New');
        await expect(rowOf(page, participant).locator('td').nth(2)).toHaveText(newLast);
        await snap(page, 'new name in the table');

        const logRows = await moduleLogRows(adminPage, project.pid, participant.username, 'Updated Participant Name');
        await expect(logRows).toHaveCount(1);
        await expect(logRows).toContainText(`Old ${participant.lastName}`);
        await expect(logRows).toContainText(`New ${newLast}`);
        await expect(logRows).toContainText(STAFF.manager);
    });

    test('an empty name is refused, and Cancel leaves the name unchanged', async ({ adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Kept', enroll: true, dag: 'DAG 1' });

        await selectParticipant(adminPage, participant);
        await adminPage.getByRole('button', { name: 'Change Name' }).click();
        await swal(adminPage).locator('#swal-fname').fill('   ');
        await swal(adminPage).getByRole('button', { name: 'Change Name' }).click();
        await expect(swal(adminPage).locator('.swal2-title')).toHaveText(TEXT.mustEnterName);
        await snap(adminPage, 'empty name refused');
        await adminPage.keyboard.press('Escape');
        await expect(swal(adminPage)).toHaveCount(0);

        await adminPage.getByRole('button', { name: 'Change Name' }).click();
        await swal(adminPage).locator('#swal-fname').fill('Discarded');
        await swal(adminPage).getByRole('button', { name: 'Cancel' }).click();

        await expect(swal(adminPage)).toHaveCount(0);
        await expect(rowOf(adminPage, participant).locator('td').nth(1)).toHaveText('Kept');
    });
});

test.describe('Change Email', () => {
    test('a manager changes the address: both addresses are told, the old one no longer logs in, the new one does', async ({ userPage, adminPage, newParticipantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid, { firstName: 'Mover', dag: 'DAG 1' });
        const newAddress = uniqueEmail('moved');
        const page = await userPage(STAFF.manager);

        await selectParticipant(page, participant);
        await page.getByRole('button', { name: 'Change Email' }).click();
        await expect(swal(page).locator('.swal2-title')).toHaveText(`Enter the new email address for Mover ${participant.lastName}`);
        await expect(swal(page).locator('input.swal2-input')).toHaveAttribute('placeholder', participant.email);
        await swal(page).locator('input.swal2-input').fill(newAddress);
        await snap(page, 'change email dialog');
        const since = Date.now();
        await swal(page).getByRole('button', { name: 'Change Email' }).click();
        await expectResult(page, TEXT.emailChanged);

        await closeResult(page);
        await expect(rowOf(page, participant)).toContainText(newAddress);
        await snap(page, 'new address in the table');

        const notice = await mail.waitForEmail({ to: newAddress, subject: EMAIL_CHANGED_SUBJECT, since });
        expect(notice.text).toContain(`Your email was just changed for username: ${participant.username}`);
        expect(notice.text).toContain(`Old email: ${participant.email}`);
        expect(notice.text).toContain(`New email: ${newAddress}`);
        expect(await copiedTo(mail, notice), 'the notice is copied to the old address').toEqual([participant.email]);

        const oldLogin = await newParticipantPage();
        await tryLogin(oldLogin, participant.email);
        await expect(oldLogin.locator('.alert-danger')).toContainText(TEXT.invalidLogin);
        await snap(oldLogin, 'old address refused');

        const newLogin = await newParticipantPage();
        await tryLogin(newLogin, newAddress);
        await expect(newLogin.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(newLogin, 'new address logs in');

        const logRows = await moduleLogRows(adminPage, project.pid, participant.username, 'Changed Email Address');
        await expect(logRows).toHaveCount(1);
        await expect(logRows).toContainText(newAddress);
        await expect(logRows).toContainText(participant.email);
    });

    test('changing the address invalidates a reset link sent to the old address', async ({ adminPage, participantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid, { dag: 'DAG 1' });
        await mail.deleteTo(participant.email);
        await selectParticipant(adminPage, participant);
        await adminPage.getByRole('button', { name: 'Reset Password' }).click();
        await expectResult(adminPage, TEXT.resetSent);
        const resetEmail = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
        const link = /** @type {string} */ (resetEmail.links.find((href) => href.includes('reset-password')));

        await selectParticipant(adminPage, participant);
        await adminPage.getByRole('button', { name: 'Change Email' }).click();
        await swal(adminPage).locator('input.swal2-input').fill(uniqueEmail('relinked'));
        await swal(adminPage).getByRole('button', { name: 'Change Email' }).click();
        await expectResult(adminPage, TEXT.emailChanged);

        await participantPage.goto(link);
        await expect(participantPage.locator('input[name="new_password"]')).toHaveCount(0);
        await expect(participantPage.locator('body')).toContainText('This link is no longer valid.');
        await snap(participantPage, 'old reset link refused');
    });

    test('an address that is not an email address, or that another participant has, is refused', async ({ adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { enroll: true, dag: 'DAG 1' });

        await selectParticipant(adminPage, participant);
        await adminPage.getByRole('button', { name: 'Change Email' }).click();
        await swal(adminPage).locator('input.swal2-input').fill('not-an-address');
        await swal(adminPage).getByRole('button', { name: 'Change Email' }).click();
        // SweetAlert's own validation of an email input
        await expect(swal(adminPage).locator('.swal2-validation-message')).toHaveText('Invalid email address');
        await snap(adminPage, 'malformed address refused');

        await swal(adminPage).locator('input.swal2-input').fill(inDag1.email);
        await swal(adminPage).getByRole('button', { name: 'Change Email' }).click();
        await expectResult(adminPage, TEXT.emailExists);
        await snap(adminPage, 'address in use refused');

        await closeResult(adminPage);
        await expect(rowOf(adminPage, participant)).toContainText(participant.email);
    });
});

test.describe('Disenroll', () => {
    test('a normal user disenrolls a participant after confirming; they leave the table and lose survey access', async ({ userPage, adminPage, participantPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid, { firstName: 'Leaver', dag: 'DAG 2' });
        const page = await userPage(STAFF.user);

        await selectParticipant(page, participant);
        const participantId = await participantIdOf(page, participant);
        await page.getByRole('button', { name: 'Disenroll', exact: true }).click();
        await expect(swal(page).locator('.swal2-title')).toHaveText(`Are you sure you want to remove Leaver ${participant.lastName} from this project?`);
        await snap(page, 'disenroll confirmation');
        await swal(page).getByRole('button', { name: 'Cancel' }).click();
        await expect(swal(page)).toHaveCount(0);
        await expect(rowOf(page, participant)).toBeVisible();

        await page.getByRole('button', { name: 'Disenroll', exact: true }).click();
        await swal(page).getByRole('button', { name: 'Disenroll' }).click();
        await expectResult(page, TEXT.disenrolled);
        await snap(page, 'disenrolled');

        await closeResult(page);
        await expect(page.locator('#RCPRO_TABLE tbody tr')).toHaveText('No matching results found');

        // The form refuses further actions on a participant who has left the project
        await submitManageForm(page, { toReset: participantId });
        await expectResult(page, TEXT.notEnrolled);

        await loginOnSurvey(participantPage, project.surveyUrl, participant);
        await expect(participantPage.locator('h2.title')).toHaveText('Not Enrolled');
        await expect(participantPage.getByText('You are not currently enrolled in this study.')).toBeVisible();
        await snap(participantPage, 'survey refused');

        const logRows = await moduleLogRows(adminPage, project.pid, participant.username, 'Disenrolled Participant');
        await expect(logRows).toHaveCount(1);
        await expect(logRows).toContainText(STAFF.user);
    });
});

test.describe('switching the Data Access Group', () => {
    test('a manager moves a participant to another DAG after confirming, and Cancel puts the choice back', async ({ userPage, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Shifter', enroll: true, dag: 'DAG 1' });
        const page = await userPage(STAFF.manager);
        await showParticipant(page, participant);
        const select = rowOf(page, participant).locator('select.dag_select');

        await select.selectOption({ label: 'DAG 2' });
        await expect(swal(page).locator('.swal2-title')).toHaveText(`Switch Data Access Group for Shifter ${participant.lastName}?`);
        await expect(swal(page).locator('.swal2-html-container')).toHaveText('From DAG 1 to DAG 2');
        await snap(page, 'switch DAG confirmation');
        await swal(page).getByRole('button', { name: 'Cancel' }).click();
        await expect(select.locator('option:checked')).toHaveText('DAG 1');

        await select.selectOption({ label: 'DAG 2' });
        await swal(page).getByRole('button', { name: 'Switch DAG' }).click();
        await expectResult(page, TEXT.dagChanged);

        await closeResult(page);
        await expect(rowOf(page, participant).locator('select.dag_select option:checked')).toHaveText('DAG 2');
        await snap(page, 'now in DAG 2');

        const dagUserPage = await userPage(STAFF.dagUser);
        await openManagePage(dagUserPage);
        const visibleToDagUser = (await participantData(dagUserPage)).map((p) => p.username);
        expect(visibleToDagUser).toContain(inDag1.username);
        expect(visibleToDagUser).not.toContain(participant.username);

        const logRows = await moduleLogRows(adminPage, project.pid, participant.username, 'Participant DAG Switched');
        await expect(logRows).toHaveCount(1);
        await expect(logRows).toContainText(String(project.dags.dag_2));
    });

    test('a participant can be moved out of every DAG to Unassigned', async ({ adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { enroll: true, dag: 'DAG 2' });
        await showParticipant(adminPage, participant);

        await rowOf(adminPage, participant).locator('select.dag_select').selectOption({ label: 'Unassigned' });
        await expect(swal(adminPage).locator('.swal2-html-container')).toHaveText('From DAG 2 to Unassigned');
        await swal(adminPage).getByRole('button', { name: 'Switch DAG' }).click();
        await expectResult(adminPage, TEXT.dagChanged);

        await closeResult(adminPage);
        await expect(rowOf(adminPage, participant).locator('select.dag_select option:checked')).toHaveText('Unassigned');
        await snap(adminPage, 'now unassigned');
    });
});

test.describe('role and DAG checks of the form handler', () => {
    test('a monitor\'s crafted requests to disenroll, rename, change the email or switch the DAG are refused', async ({ userPage, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Guarded', enroll: true, dag: 'DAG 1' });
        const page = await userPage(STAFF.monitor);
        await openManagePage(page);
        const id = await participantIdOf(page, participant);

        const attempts = [
            { toDisenroll: id },
            { toChangeName: id, newFirstName: 'Hacked', newLastName: 'Name' },
            { toChangeEmail: id, newEmail: uniqueEmail('hijack') },
            { toSwitchDag: id, newDag: String(project.dags.dag_2) },
        ];
        for (const fields of attempts) {
            await submitManageForm(page, fields);
            await expectResult(page, TEXT.noPermission, JSON.stringify(fields));
        }
        await snap(page, 'monitor refused');

        await showParticipant(adminPage, participant);
        const row = rowOf(adminPage, participant);
        await expect(row).toContainText('Guarded');
        await expect(row).toContainText(participant.email);
        await expect(row.locator('select.dag_select option:checked')).toHaveText('DAG 1');
    });

    test('a normal user\'s crafted requests to rename or change the email are refused', async ({ userPage, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Fixed', enroll: true, dag: 'DAG 1' });
        const page = await userPage(STAFF.user);
        await openManagePage(page);
        const id = await participantIdOf(page, participant);

        await submitManageForm(page, { toChangeName: id, newFirstName: 'Hacked', newLastName: 'Name' });
        await expectResult(page, TEXT.noPermission);
        await submitManageForm(page, { toChangeEmail: id, newEmail: uniqueEmail('hijack') });
        await expectResult(page, TEXT.noPermission);
        await snap(page, 'normal user refused');

        await showParticipant(adminPage, participant);
        await expect(rowOf(adminPage, participant)).toContainText('Fixed');
        await expect(rowOf(adminPage, participant)).toContainText(participant.email);
    });

    test('a staff user in DAG 1 cannot act on a participant of another DAG', async ({ userPage, adminPage, mail, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { enroll: true, dag: 'DAG 2' });
        await openManagePage(adminPage);
        const id = await participantIdOf(adminPage, participant);
        await mail.deleteTo(participant.email);
        const page = await userPage(STAFF.dagUser);
        await openManagePage(page);

        await submitManageForm(page, { toReset: id });
        await expectResult(page, TEXT.wrongDag);
        await submitManageForm(page, { toDisenroll: id });
        await expectResult(page, TEXT.wrongDag);
        await snap(page, 'wrong DAG');

        await mail.expectNoEmail({ to: participant.email }, 1500);
        await showParticipant(adminPage, participant);
        await expect(rowOf(adminPage, participant)).toBeVisible();
    });

    test('a staff user in DAG 1 can act on a participant of DAG 1', async ({ userPage, mail, snap }) => {
        await mail.deleteTo(inDag1.email);
        const page = await userPage(STAFF.dagUser);

        await selectParticipant(page, inDag1);
        await page.getByRole('button', { name: 'Reset Password' }).click();
        await expectResult(page, TEXT.resetSent);
        await snap(page, 'reset sent by DAG 1 user');
        await mail.waitForEmail({ to: inDag1.email, subject: SUBJECT.ACCOUNT });
    });

    test.fixme('a staff user in DAG 1 cannot move a participant out of DAG 1 with a crafted request', async ({ userPage, adminPage, snap }) => {
        // Expected: a staff user restricted to DAG 1 (who gets no DAG selector) is refused when
        // posting toSwitchDag, as for every other action. Actual: switchDAG() in src/manage.php:161-197
        // checks only role >= 2, so the participant is moved to DAG 2 and leaves the user's own view.
        const participant = await registerParticipant(adminPage, project.pid, { enroll: true, dag: 'DAG 1' });
        const page = await userPage(STAFF.dagUser);
        await openManagePage(page);
        const id = await participantIdOf(page, participant);

        await submitManageForm(page, { toSwitchDag: id, newDag: String(project.dags.dag_2) });
        await expectResult(page, TEXT.noPermission);
        await snap(page, 'switch refused');

        await showParticipant(adminPage, participant);
        await expect(rowOf(adminPage, participant).locator('select.dag_select option:checked')).toHaveText('DAG 1');
    });

    test.fixme('a crafted request to change the email address to something that is not an email address is refused', async ({ adminPage, snap }) => {
        // Expected: the server checks the address, as the dialog does. Actual: changeEmail() in
        // src/manage.php:130-159 only checks that no participant has the address yet, so
        // "not-an-address" is stored and the participant can no longer receive any email.
        const participant = await registerParticipant(adminPage, project.pid, { enroll: true, dag: 'DAG 1' });
        await openManagePage(adminPage);
        const id = await participantIdOf(adminPage, participant);

        await submitManageForm(adminPage, { toChangeEmail: id, newEmail: `not-an-address-${unique()}` });
        await expect(adminPage.locator('.swal2-popup.swal2-icon-error')).toBeVisible({ timeout: 45000 });
        await snap(adminPage, 'malformed address refused');

        await closeResult(adminPage);
        await adminPage.getByPlaceholder('Search...').fill(participant.username);
        await expect(rowOf(adminPage, participant)).toContainText(participant.email);
    });

    test('a request without a participant is refused', async ({ adminPage, snap }) => {
        await openManagePage(adminPage);
        await submitManageForm(adminPage, { toReset: '' });
        await expectResult(adminPage, TEXT.noParticipant);
        await snap(adminPage, 'no participant chosen');
    });
});
