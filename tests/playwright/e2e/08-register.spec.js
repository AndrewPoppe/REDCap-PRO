// @ts-check
/**
 * The staff Register page (src/register.php): registering one participant with the form,
 * "Register" versus "Register and Enroll" and the Data Access Group rules that come with
 * enrolling, registering many participants from a CSV file, and who may use the page.
 */
const { test, expect } = require('../fixtures/test');
const {
    ROLE,
    SUBJECT,
    USERNAME_PATTERN,
    createTestProject,
    registerParticipant,
    setStaffRoles,
    swal,
    unique,
    uniqueEmail,
    moduleLogRows,
} = require('../fixtures/rcpro');
const { moduleUrl, storageStatePath, csrfToken, versionUrl } = require('../fixtures/redcap');

/** @typedef {import('@playwright/test').Page} Page */

/** Project with the two DAGs of the test project and staff in every REDCap-PRO role */
/** @type {import('../fixtures/rcpro').TestProject} */
let project;
/** Project without DAGs, where only the administrator works */
/** @type {import('../fixtures/rcpro').TestProject} */
let noDagProject;

const STAFF = { alice: ROLE.USER, bob: ROLE.USER, carol: ROLE.MONITOR, dan: ROLE.NONE };

const UNUSUAL_NAME = { first: 'Zoë-Ångström', last: `O'Brien & <b>Sons</b> "Jr"` };

test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: storageStatePath('admin') });
    const adminPage = await context.newPage();
    project = await createTestProject(adminPage, { title: 'Register', staff: STAFF, userDags: { bob: 'dag_1' } });
    noDagProject = await createTestProject(adminPage, { title: 'Register without DAGs' });
    await noDagProject.api.text({ content: 'dag', action: 'delete', 'dags[0]': 'dag_1', 'dags[1]': 'dag_2' });
    await context.close();
});

/**
 * Open the Register page of a project
 * @param {Page} page
 * @param {number} pid
 */
async function openRegisterPage(page, pid) {
    await page.goto(moduleUrl('src/register', { pid }));
    await expect(page.getByRole('heading', { name: 'Register a Participant' })).toBeVisible();
}

/**
 * Fill in the registration form (the fields that are given)
 * @param {Page} page
 * @param {{firstName?: string, lastName?: string, email?: string}} values
 */
async function fillForm(page, values) {
    const form = page.locator('form.register-form');
    if (values.firstName !== undefined) await form.locator('input[name="REDCapPRO_FName"]').fill(values.firstName);
    if (values.lastName !== undefined) await form.locator('input[name="REDCapPRO_LName"]').fill(values.lastName);
    if (values.email !== undefined) await form.locator('input[name="REDCapPRO_Email"]').fill(values.email);
}

/** @param {Page} page */
function registerButton(page) {
    return page.locator('form.register-form').getByRole('button', { name: 'Register', exact: true });
}

/** @param {Page} page */
function registerAndEnrollButton(page) {
    return page.locator('form.register-form').getByRole('button', { name: 'Register and Enroll', exact: true });
}

/**
 * The error message shown under a form field after the server rejected the form
 * @param {Page} page
 * @param {'REDCapPRO_FName'|'REDCapPRO_LName'|'REDCapPRO_Email'} field
 */
function fieldError(page, field) {
    return page.locator(`input[name="${field}"].is-invalid + .invalid-feedback`);
}

/**
 * Search for an email address on the project's Enroll page and return the search results
 * element. The search covers every registered participant, enrolled anywhere or not at all.
 * @param {Page} page
 * @param {number} pid
 * @param {string} email
 */
async function enrollSearch(page, pid, email) {
    await page.goto(moduleUrl('src/enroll', { pid }));
    const search = page.locator('#REDCapPRO_Search');
    await search.fill(email);
    // The page enables the Search button on keydown, click or blur of the field, not on input
    await search.blur();
    await page.locator('#emailSearchButton').click();
    const results = page.locator('#searchResults');
    await expect(results).not.toBeEmpty();
    return results;
}

/**
 * Assert that an address has received exactly `count` account emails, after giving a
 * further email time to arrive (the elapsed time is the point: nothing may turn up)
 * @param {import('../fixtures/mailpit').Mailpit} mail
 * @param {string} address
 * @param {number} count
 */
async function expectAccountEmailCount(mail, address, count) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(await mail.list({ to: address, subject: SUBJECT.ACCOUNT })).toHaveLength(count);
}

/**
 * The REDCap-PRO username in a participant's account email
 * @param {import('../fixtures/mailpit').Mailpit} mail
 * @param {string} address
 * @param {number} since
 */
async function usernameFromEmail(mail, address, since) {
    const message = await mail.waitForEmail({ to: address, subject: SUBJECT.ACCOUNT, since });
    const username = message.text.match(USERNAME_PATTERN)?.[0];
    if (!username) throw new Error(`No username in the account email to ${address}`);
    return username;
}

/**
 * Open the Manage Participants page, search the table, and return the rows that match
 * @param {Page} page
 * @param {number} pid
 * @param {string} search
 */
async function manageRows(page, pid, search) {
    await page.goto(moduleUrl('src/manage', { pid }));
    await page.getByPlaceholder('Search...').fill(search);
    await expect(page.locator('#RCPRO_TABLE tbody tr').first()).toBeVisible();
    return page.locator('#RCPRO_TABLE tbody tr', { hasText: search });
}

/**
 * Assert that the Manage Participants page does not list anybody matching the search
 * @param {Page} page
 * @param {number} pid
 * @param {string} search
 */
async function expectNotOnManagePage(page, pid, search) {
    await manageRows(page, pid, search);
    await expect(page.locator('#RCPRO_TABLE tbody tr')).toHaveText([/No matching results found|No results found in this project/]);
}

/**
 * Choose a CSV file with the page's hidden file input, as the Import CSV button does
 * @param {Page} page
 * @param {string} contents
 * @param {string} [name]
 */
async function chooseCsv(page, contents, name = 'participants.csv') {
    await page.locator('#csvFile').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(contents) });
}

/** The import preview dialog @param {Page} page */
function previewDialog(page) {
    return page.locator('.modal.show', { has: page.locator('.modal-title', { hasText: 'Confirm Participants to Import' }) });
}

/**
 * Choose a CSV file that the page rejects and return the error dialog's message
 * @param {Page} page
 * @param {string} contents
 */
async function importErrors(page, contents) {
    await chooseCsv(page, contents);
    await expect(swal(page).locator('.swal2-title')).toHaveText('Error');
    await expect(swal(page).locator('.swal2-icon-error, .swal2-error').first()).toBeVisible();
    return swal(page).locator('.swal2-html-container');
}

/**
 * Run REDCap-PRO's CSV registration import through the module's AJAX endpoint, the way
 * the Register page does, from a page that has the module's JavaScript object
 * @param {Page} page
 * @param {string} contents
 */
function ajaxImport(page, contents) {
    return page.evaluate((data) => /** @type {any} */ (window).ExternalModules.YaleREDCap.REDCapPRO.ajax('importCsvRegister', { data, confirm: true }), contents);
}

test.describe('the Register page', () => {
    test('shows the registration form with a Register and a Register and Enroll button', async ({ adminPage: page, snap }) => {
        await openRegisterPage(page, project.pid);

        await expect(page.locator('ul.rcpro-nav a.nav-link.active')).toHaveText('Register');
        await expect(page.getByText('Submit this form to create a new account for this participant.')).toBeVisible();
        await expect(page.getByText('If the participant already has an account, you can enroll them in this project in the Enroll tab.')).toBeVisible();
        await expect(page.locator('form.register-form label')).toHaveText(['First Name', 'Last Name', 'Email']);
        await expect(page.locator('input[name="REDCapPRO_Email"]')).toHaveAttribute('type', 'email');
        await expect(registerButton(page)).toHaveAttribute('title', 'Register the participant but do not enroll');
        await expect(registerAndEnrollButton(page)).toHaveAttribute('title', 'Automatically enroll this participant in the study once they are registered');
        await expect(page.getByRole('button', { name: 'Import CSV' })).toBeVisible();
        await snap(page, 'register page');
    });

    test('the CSV help explains the columns and offers a template with the column names', async ({ adminPage: page, snap }) => {
        await openRegisterPage(page, project.pid);
        await page.locator('span.fa-stack').click();
        const help = page.locator('#infoModal');
        await expect(help).toBeVisible();
        await expect(help.locator('#infoModalTitle')).toHaveText('Import Participants via CSV');
        await expect(help.locator('caption')).toHaveText('Registration Import File Format');
        await expect(help.locator('tbody td:first-child')).toHaveText(['fname', 'lname', 'email', 'enroll', 'dag']);
        await expect(help.locator('tbody td:nth-child(4)')).toHaveText(['Required', 'Required', 'Required', 'Optional', 'Optional']);
        await snap(page, 'csv help');

        const downloadPromise = page.waitForEvent('download');
        await help.getByText('Click here to download an import template.').click();
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toBe('register_template.csv');
        const stream = await download.createReadStream();
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        expect(Buffer.concat(chunks).toString()).toBe('fname,lname,email,enroll,dag\n');
    });
});

test.describe('form validation', () => {
    test('empty and blank fields are each reported and nobody is registered', async ({ adminPage: page, mail, snap }) => {
        const since = Date.now();
        await openRegisterPage(page, project.pid);
        await fillForm(page, { firstName: '   ', lastName: '' });
        await registerButton(page).click();

        await expect(fieldError(page, 'REDCapPRO_FName')).toHaveText('Please enter a first name for this participant.');
        await expect(fieldError(page, 'REDCapPRO_LName')).toHaveText('Please enter a last name for this participant.');
        await expect(fieldError(page, 'REDCapPRO_Email')).toHaveText('Please enter a valid email address.');
        await expect(swal(page)).toHaveCount(0);
        await snap(page, 'empty fields reported');
        await mail.expectNoEmail({ subject: SUBJECT.ACCOUNT, since }, 2000);
    });

    test('the browser refuses a malformed email address before the form is sent', async ({ adminPage: page, snap }) => {
        await openRegisterPage(page, project.pid);
        await fillForm(page, { firstName: 'Mal', lastName: 'Formed', email: 'not-an-email' });
        const url = page.url();
        await registerButton(page).click();

        const email = page.locator('input[name="REDCapPRO_Email"]');
        expect(await email.evaluate((input) => /** @type {HTMLInputElement} */ (input).validity.typeMismatch)).toBe(true);
        await expect(email).not.toHaveClass(/is-invalid/);
        expect(page.url()).toBe(url);
        await snap(page, 'browser validation');
    });

    test('Register and Enroll skips browser validation, and the server refuses a malformed email, keeping the names', async ({ adminPage: page, mail, snap }) => {
        const since = Date.now();
        await openRegisterPage(page, noDagProject.pid);
        await fillForm(page, { firstName: 'Mal', lastName: 'Formed', email: 'not-an-email@' });
        await registerAndEnrollButton(page).click();

        await expect(fieldError(page, 'REDCapPRO_Email')).toHaveText('Please enter a valid email address.');
        await expect(page.locator('input[name="REDCapPRO_FName"]')).toHaveValue('Mal');
        await expect(page.locator('input[name="REDCapPRO_LName"]')).toHaveValue('Formed');
        await expect(fieldError(page, 'REDCapPRO_FName')).toHaveCount(0);
        await snap(page, 'server rejected the email');
        await mail.expectNoEmail({ subject: SUBJECT.ACCOUNT, since }, 2000);
    });

    test('names with apostrophes, accents and HTML-looking text are shown as typed in the result dialog, and never as markup on Manage', async ({ adminPage: page, snap }) => {
        const email = uniqueEmail('unusual.names');
        await openRegisterPage(page, noDagProject.pid);
        await fillForm(page, { firstName: UNUSUAL_NAME.first, lastName: UNUSUAL_NAME.last, email });
        await registerAndEnrollButton(page).click();

        const dialog = swal(page);
        await expect(dialog.locator('.swal2-title')).toHaveText('The participant was successfully registered and enrolled in this project');
        await expect(dialog.locator('.swal2-html-container')).toContainText(`First Name:: ${UNUSUAL_NAME.first}`);
        await expect(dialog.locator('.swal2-html-container')).toContainText(`Last Name:: ${UNUSUAL_NAME.last}`);
        await expect(dialog.locator('.swal2-html-container b')).toHaveCount(0);
        await snap(page, 'result dialog');

        const row = await manageRows(page, noDagProject.pid, email);
        await expect(row.locator('td').nth(1)).toHaveText(UNUSUAL_NAME.first);
        await expect(row.locator('b')).toHaveCount(0);
        await snap(page, 'manage page');
    });

    // Module bug: src/register.php:75
    // Expected: the account email greets "Hello Zoë-Ångström O'Brien & <b>Sons</b> "Jr"," and Manage
    // shows that last name. Actual: both show "O&#039;Brien &amp; &lt;b&gt;Sons&lt;/b&gt; &quot;Jr&quot;".
    // register.php:75,81 store the names HTML-escaped; the email escapes them again in tt()
    // (sendNewParticipantEmail, REDCapPRO.php:847) and Manage escapes them again in
    // getParticipants (src/classes/AjaxHandler.php:411).
    test.fixme('names with apostrophes and HTML-looking text appear as typed in the account email and on Manage', async ({ adminPage: page, mail, snap }) => {
        const email = uniqueEmail('unusual.names');
        const since = Date.now();
        await openRegisterPage(page, noDagProject.pid);
        await fillForm(page, { firstName: UNUSUAL_NAME.first, lastName: UNUSUAL_NAME.last, email });
        await registerAndEnrollButton(page).click();
        await expect(swal(page).locator('.swal2-title')).toHaveText('The participant was successfully registered and enrolled in this project');

        const message = await mail.waitForEmail({ to: email, subject: SUBJECT.ACCOUNT, since });
        await page.setContent(message.html);
        await expect(page.locator('body')).toContainText(`Hello ${UNUSUAL_NAME.first} ${UNUSUAL_NAME.last},`);
        await snap(page, 'email');

        const row = await manageRows(page, noDagProject.pid, email);
        await expect(row.locator('td').nth(2)).toHaveText(UNUSUAL_NAME.last);
    });

    test('a very long name is accepted and kept in full', async ({ adminPage: page }) => {
        const lastName = `Long${'a'.repeat(250)}`;
        const participant = await registerParticipant(page, noDagProject.pid, { lastName });
        const results = await enrollSearch(page, noDagProject.pid, participant.email);
        await expect(results).toHaveText(`${participant.username} - Test ${lastName} - ${participant.email}`);
    });
});

test.describe('duplicate email addresses', () => {
    test('an email address already registered in another project is refused and no email is sent', async ({ adminPage: page, mail, snap }) => {
        const existing = await registerParticipant(page, noDagProject.pid);
        await openRegisterPage(page, project.pid);
        await fillForm(page, { firstName: 'Second', lastName: 'Attempt', email: existing.email });
        await registerButton(page).click();

        await expect(fieldError(page, 'REDCapPRO_Email')).toHaveText('This email is already associated with an account.');
        await expect(page.locator('input[name="REDCapPRO_FName"]')).toHaveValue('Second');
        await snap(page, 'already registered');
        await expectAccountEmailCount(mail, existing.email, 1);
    });

    test('surrounding spaces do not make an email address new', async ({ adminPage: page, snap }) => {
        const existing = await registerParticipant(page, noDagProject.pid);
        await openRegisterPage(page, noDagProject.pid);
        await fillForm(page, { firstName: 'Second', lastName: 'Attempt', email: `  ${existing.email}  ` });
        await registerButton(page).click();

        await expect(fieldError(page, 'REDCapPRO_Email')).toHaveText('This email is already associated with an account.');
        await snap(page, 'spaces around the address');
    });

    test('an email address that differs only in letter case is refused', async ({ adminPage: page, mail, snap }) => {
        const existing = await registerParticipant(page, noDagProject.pid);
        await openRegisterPage(page, noDagProject.pid);
        await fillForm(page, { firstName: 'Second', lastName: 'Attempt', email: existing.email.toUpperCase() });
        await registerButton(page).click();

        await expect(fieldError(page, 'REDCapPRO_Email')).toHaveText('This email is already associated with an account.');
        await snap(page, 'upper-case address');
        await expectAccountEmailCount(mail, existing.email, 1);
    });
});

test.describe('Register', () => {
    test('creates the account and emails the participant, without enrolling them', async ({ adminPage: page, mail, snap }) => {
        const email = uniqueEmail('register.only');
        const lastName = `Only${unique()}`;
        const since = Date.now();
        await openRegisterPage(page, project.pid);
        await fillForm(page, { firstName: 'Regina', lastName, email });
        await snap(page, 'form filled in');
        await registerButton(page).click();

        // Staff outside a DAG are only asked for one when enrolling
        await expect(swal(page).locator('.swal2-title')).toHaveText('Participant Registered');
        await expect(swal(page).locator('.swal2-success')).toBeVisible();
        await expect(swal(page).locator('.swal2-confirm')).toBeHidden();
        await snap(page, 'registered dialog');
        await page.keyboard.press('Escape');
        await expect(page.locator('input[name="REDCapPRO_Email"]')).toHaveValue('');

        const message = await mail.waitForEmail({ to: email, subject: SUBJECT.ACCOUNT, since });
        const username = message.text.match(USERNAME_PATTERN)?.[0];
        expect(message.from).toBe('noreply@REDCapPRO.com');
        expect(message.text).toContain(`Hello Regina ${lastName},`);
        expect(message.text).toContain('An account has been created for you in order to take part in a research study.');
        expect(message.text).toContain('That link will only work for the next 24 hours.');
        const link = message.links.find((href) => href.includes('create-password'));
        expect(link).toContain(`pid=${project.pid}`);
        expect(link).toMatch(/[?&]t=[0-9a-f]{64}$/);

        const results = await enrollSearch(page, project.pid, email);
        await expect(results).toHaveText(`${username} - Regina ${lastName} - ${email}`);
        await expectNotOnManagePage(page, project.pid, email);

        const logRows = await moduleLogRows(page, project.pid, /** @type {string} */ (username), 'Participant Registered');
        await expect(logRows).toHaveCount(1);
        await expect(logRows).toContainText('admin');
        await expect(await moduleLogRows(page, project.pid, /** @type {string} */ (username), 'Enrolled Participant')).toHaveCount(0);
        await snap(page, 'module log');
    });

    test('a normal user (role 2) can register participants', async ({ userPage, mail, snap }) => {
        const page = await userPage('alice');
        const email = uniqueEmail('registered.by.alice');
        const since = Date.now();
        await openRegisterPage(page, project.pid);
        await fillForm(page, { firstName: 'Alicia', lastName: 'Byuser', email });
        await registerButton(page).click();

        await expect(swal(page).locator('.swal2-title')).toHaveText('Participant Registered');
        await snap(page, 'registered by a normal user');
        await mail.waitForEmail({ to: email, subject: SUBJECT.ACCOUNT, since });
    });
});

test.describe('Register and Enroll', () => {
    test('staff outside any DAG choose the DAG, and the participant is listed on Manage in it', async ({ adminPage: page, mail, snap }) => {
        const email = uniqueEmail('enroll.dag2');
        const since = Date.now();
        await openRegisterPage(page, project.pid);
        await fillForm(page, { firstName: 'Dagny', lastName: 'Two', email });
        await registerAndEnrollButton(page).click();

        const prompt = swal(page);
        await expect(prompt.locator('.swal2-title')).toHaveText('Select a Data Access Group');
        const select = prompt.locator('select.swal2-select');
        await expect(select.locator('option')).toHaveText(['DAG 1', 'DAG 2', 'Unassigned']);
        await select.selectOption({ label: 'DAG 2' });
        await snap(page, 'dag prompt');
        await prompt.locator('button.swal2-confirm').click();

        const result = swal(page);
        await expect(result.locator('.swal2-title')).toHaveText('The participant was successfully registered and enrolled in this project');
        await expect(result.locator('.swal2-html-container')).toHaveText(
            `First Name:: DagnyLast Name:: TwoEmail:: ${email}Data Access Group:: DAG 2`
        );
        await snap(page, 'registered and enrolled');
        await mail.waitForEmail({ to: email, subject: SUBJECT.ACCOUNT, since });

        const row = await manageRows(page, project.pid, email);
        await expect(row).toHaveCount(1);
        await expect(row.locator('select.dag_select')).toHaveValue(String(project.dags.dag_2));
        await snap(page, 'listed on manage in DAG 2');
    });

    // Module bug: src/register.php:424
    // Expected: the prompt starts on "Unassigned", as register.php:424 asks with inputValue ''.
    // Actual: SweetAlert ignores the empty inputValue and the first DAG ("DAG 1") is preselected,
    // so a staff user who just clicks OK enrolls the participant into DAG 1.
    test.fixme('the DAG prompt starts on Unassigned', async ({ adminPage: page }) => {
        await openRegisterPage(page, project.pid);
        await fillForm(page, { firstName: 'Default', lastName: 'Dag', email: uniqueEmail('default.dag') });
        await registerAndEnrollButton(page).click();
        await expect(swal(page).locator('select.swal2-select')).toHaveValue('');
    });

    test('a normal user outside any DAG can choose Unassigned', async ({ userPage, snap }) => {
        const page = await userPage('alice');
        const email = uniqueEmail('enroll.unassigned');
        await openRegisterPage(page, project.pid);
        await fillForm(page, { firstName: 'Una', lastName: 'Signed', email });
        await registerAndEnrollButton(page).click();
        await expect(swal(page).locator('.swal2-title')).toHaveText('Select a Data Access Group');
        await swal(page).locator('select.swal2-select').selectOption({ label: 'Unassigned' });
        await swal(page).locator('button.swal2-confirm').click();

        await expect(swal(page).locator('.swal2-html-container')).toContainText('Data Access Group:: Unassigned');
        await snap(page, 'enrolled unassigned');

        const row = await manageRows(page, project.pid, email);
        await expect(row).toHaveCount(1);
        await expect(row.locator('select.dag_select')).toHaveValue('');
    });

    test('cancelling the DAG prompt registers nobody', async ({ adminPage: page, mail, snap }) => {
        const email = uniqueEmail('enroll.cancelled');
        const since = Date.now();
        await openRegisterPage(page, project.pid);
        await fillForm(page, { firstName: 'Can', lastName: 'Celled', email });
        await registerAndEnrollButton(page).click();
        await expect(swal(page).locator('.swal2-title')).toHaveText('Select a Data Access Group');
        await swal(page).locator('button.swal2-cancel').click();

        await expect(swal(page)).toHaveCount(0);
        await expect(page.locator('input[name="REDCapPRO_Email"]')).toHaveValue(email);
        await snap(page, 'prompt cancelled');
        await mail.expectNoEmail({ to: email, since }, 2000);
        await expect(await enrollSearch(page, project.pid, email)).toHaveText('No Participants Found');
    });

    test('staff in a DAG are not asked, and the participant is enrolled in their DAG', async ({ userPage, snap }) => {
        const page = await userPage('bob');
        const email = uniqueEmail('enroll.by.bob');
        await openRegisterPage(page, project.pid);
        await fillForm(page, { firstName: 'Bobbie', lastName: 'Dagone', email });
        await registerAndEnrollButton(page).click();

        await expect(swal(page).locator('.swal2-title')).toHaveText('The participant was successfully registered and enrolled in this project');
        await expect(swal(page).locator('.swal2-html-container')).toContainText('Data Access Group:: DAG 1');
        await snap(page, 'enrolled without a prompt');

        const row = await manageRows(page, project.pid, email);
        await expect(row).toHaveCount(1);
        await expect(row.locator('td').last()).toHaveText('DAG 1');
        await snap(page, 'listed on manage in DAG 1');
    });

    test('staff in a DAG cannot register and enroll into another DAG, or into none, with a crafted request', async ({ userPage, adminPage, mail }) => {
        // As on the Enroll page (GHSA-g862-pv95-2rgw, GHSA-m2pq-vp37-qp4w)
        const page = await userPage('bob');
        await page.goto(versionUrl(`index.php?pid=${project.pid}`));
        for (const dag of [String(project.dags.dag_2), '']) {
            const email = uniqueEmail('crafted.by.bob');
            const since = Date.now();
            await page.request.post(moduleUrl('src/register', { pid: project.pid }), {
                multipart: {
                    REDCapPRO_FName: 'Crafted',
                    REDCapPRO_LName: 'Bybob',
                    REDCapPRO_Email: email,
                    action: 'register_and_enroll',
                    dag,
                    redcap_csrf_token: await csrfToken(page),
                },
            });
            await mail.expectNoEmail({ to: email, since }, 2000);
            await expect(await enrollSearch(adminPage, project.pid, email), `dag "${dag}"`).toHaveText('No Participants Found');
        }
    });

    test('staff in a DAG can still register a participant without enrolling them', async ({ userPage, mail }) => {
        const page = await userPage('bob');
        const email = uniqueEmail('register.only.by.bob');
        await openRegisterPage(page, project.pid);
        await fillForm(page, { firstName: 'Reggie', lastName: 'Only', email });
        await registerButton(page).click();
        await expect(swal(page).locator('.swal2-title')).toHaveText('Participant Registered');
        await mail.waitForEmail({ to: email, subject: SUBJECT.ACCOUNT });
    });

    test('in a project without DAGs nobody is asked and the result has no DAG line', async ({ adminPage: page, mail, snap }) => {
        const email = uniqueEmail('enroll.no.dags');
        const since = Date.now();
        await openRegisterPage(page, noDagProject.pid);
        await fillForm(page, { firstName: 'Nodag', lastName: 'Project', email });
        await registerAndEnrollButton(page).click();

        await expect(swal(page).locator('.swal2-title')).toHaveText('The participant was successfully registered and enrolled in this project');
        await expect(swal(page).locator('.swal2-html-container')).toHaveText(`First Name:: NodagLast Name:: ProjectEmail:: ${email}`);
        await snap(page, 'enrolled in a project without DAGs');

        const username = await usernameFromEmail(mail, email, since);
        const logRows = await moduleLogRows(page, noDagProject.pid, username, 'Enrolled Participant');
        await expect(logRows).toHaveCount(1);
        await expect(logRows).toContainText('admin');
        await snap(page, 'enrollment in the module log');
        const row = await manageRows(page, noDagProject.pid, email);
        await expect(row).toHaveCount(1);
        await expect(page.locator('select.dag_select')).toHaveCount(0);
    });
});

test.describe('CSV import', () => {
    test('a valid file is previewed, then the participants are registered, emailed and enrolled as the file says', async ({ adminPage: page, mail, snap }) => {
        const notEnrolled = uniqueEmail('csv.not.enrolled');
        const inDag1 = uniqueEmail('csv.dag1');
        const unassigned = uniqueEmail('csv.unassigned');
        const dag1 = project.dags.dag_1;
        const since = Date.now();
        await openRegisterPage(page, project.pid);
        await chooseCsv(page, [
            'fname,lname,email,enroll,dag',
            `Nora,Notenrolled,${notEnrolled},,`,
            `Dana,Dagone,${inDag1},Y,${dag1}`,
            `Ursula,Unassigned,${unassigned},Y,`,
            '',
        ].join('\n'));

        const preview = previewDialog(page);
        await expect(preview).toBeVisible();
        await expect(preview.getByText('Examine the table of proposed changes below to verify it is correct.')).toBeVisible();
        await expect(preview.locator('thead th')).toHaveText(['First Name', 'Last Name', 'Email', 'Enroll', 'DAG ID']);
        await expect(preview.locator('tbody tr').nth(0).locator('td')).toHaveText(['Nora', 'Notenrolled', notEnrolled, 'No', '-']);
        await expect(preview.locator('tbody tr').nth(1).locator('td')).toHaveText(['Dana', 'Dagone', inDag1, 'Yes', `${dag1} (DAG 1)`]);
        await expect(preview.locator('tbody tr').nth(2).locator('td')).toHaveText(['Ursula', 'Unassigned', unassigned, 'Yes', '[No Assignment]']);
        await snap(page, 'import preview');
        await preview.getByRole('button', { name: 'Confirm' }).click();

        await expect(swal(page).locator('.swal2-html-container')).toHaveText('Successfully registered participants');
        await expect(swal(page).locator('.swal2-success')).toBeVisible();
        await snap(page, 'import succeeded');
        await swal(page).getByRole('button', { name: 'OK' }).click();

        for (const address of [notEnrolled, inDag1, unassigned]) {
            const message = await mail.waitForEmail({ to: address, subject: SUBJECT.ACCOUNT, since });
            expect(message.links.some((href) => href.includes('create-password'))).toBe(true);
        }

        await expect((await manageRows(page, project.pid, inDag1)).locator('select.dag_select')).toHaveValue(String(dag1));
        await expect((await manageRows(page, project.pid, unassigned)).locator('select.dag_select')).toHaveValue('');
        await expectNotOnManagePage(page, project.pid, notEnrolled);
        await expect(await enrollSearch(page, project.pid, notEnrolled)).toContainText(`Nora Notenrolled - ${notEnrolled}`);

        const username = await usernameFromEmail(mail, inDag1, since);
        await expect(await moduleLogRows(page, project.pid, username, 'Participant Created')).toHaveCount(1);
        await expect(await moduleLogRows(page, project.pid, username, 'Enrolled Participant')).toHaveCount(1);
        await snap(page, 'import in the module log');
    });

    test('a file with only the required columns registers without enrolling and has no DAG column in the preview', async ({ adminPage: page, mail }) => {
        const email = uniqueEmail('csv.required.only');
        const since = Date.now();
        await openRegisterPage(page, project.pid);
        await chooseCsv(page, `email,lname,fname\n${email},Columns,Reordered\n`);

        const preview = previewDialog(page);
        await expect(preview.locator('thead th')).toHaveText(['First Name', 'Last Name', 'Email', 'Enroll']);
        await expect(preview.locator('tbody tr td')).toHaveText(['Reordered', 'Columns', email, 'No']);
        await preview.getByRole('button', { name: 'Confirm' }).click();
        await expect(swal(page).locator('.swal2-html-container')).toHaveText('Successfully registered participants');

        await mail.waitForEmail({ to: email, subject: SUBJECT.ACCOUNT, since });
        await expectNotOnManagePage(page, project.pid, email);
    });

    test('cancelling the preview registers nobody', async ({ adminPage: page, mail, snap }) => {
        const email = uniqueEmail('csv.cancelled');
        const since = Date.now();
        await openRegisterPage(page, project.pid);
        await chooseCsv(page, `fname,lname,email\nCan,Celled,${email}\n`);
        const preview = previewDialog(page);
        await expect(preview).toBeVisible();
        await preview.getByRole('button', { name: 'Cancel' }).click();

        await expect(preview).toBeHidden();
        await expect(swal(page)).toHaveCount(0);
        await snap(page, 'preview cancelled');
        await mail.expectNoEmail({ to: email, since }, 2000);
        await expect(await enrollSearch(page, project.pid, email)).toHaveText('No Participants Found');
    });

    test('a file without the required columns is rejected', async ({ adminPage: page, snap }) => {
        await openRegisterPage(page, project.pid);
        const errors = await importErrors(page, `first,last,email\nA,B,${uniqueEmail('csv.bad.header')}\n`);
        await expect(errors).toHaveText('You must include each of these columns in the import file: fname, lname, email');
        await snap(page, 'missing columns');
    });

    test('an empty file is rejected', async ({ adminPage: page }) => {
        await openRegisterPage(page, project.pid);
        const errors = await importErrors(page, '');
        await expect(errors).toHaveText('You must include each of these columns in the import file: fname, lname, email');
    });

    test('the untouched template is rejected for having no rows', async ({ adminPage: page, snap }) => {
        await openRegisterPage(page, project.pid);
        const errors = await importErrors(page, 'fname,lname,email,enroll,dag\n');
        await expect(errors).toHaveText('There were no valid rows in the import file');
        await snap(page, 'no rows');
    });

    test('bad, existing and repeated email addresses are all reported, and no row of the file is imported', async ({ adminPage: page, mail, snap }) => {
        const existing = await registerParticipant(page, noDagProject.pid);
        const valid = uniqueEmail('csv.valid.row');
        const repeated = uniqueEmail('csv.repeated');
        const since = Date.now();
        await openRegisterPage(page, project.pid);
        const errors = await importErrors(page, [
            'fname,lname,email',
            `Val,Id,${valid}`,
            'Bad,Address,not-an-email',
            `Al,Ready,${existing.email}`,
            `Re,Peated,${repeated}`,
            `Re,Peated,${repeated}`,
            '',
        ].join('\n'));

        const html = await errors.innerHTML();
        expect(html.split('<br>')).toEqual([
            'Invalid email address: not-an-email',
            `Email address already exists: ${existing.email}`,
            `Duplicate email address: ${repeated}`,
        ]);
        await snap(page, 'email errors');
        await mail.expectNoEmail({ to: valid, since }, 2000);
        await expect(await enrollSearch(page, project.pid, valid)).toHaveText('No Participants Found');
        await expect(await enrollSearch(page, project.pid, repeated)).toHaveText('No Participants Found');
    });

    test('a DAG ID that is not one of the project\'s DAGs is rejected', async ({ adminPage: page, snap }) => {
        await openRegisterPage(page, project.pid);
        const errors = await importErrors(page, `fname,lname,email,enroll,dag\nWrong,Dag,${uniqueEmail('csv.wrong.dag')},Y,999999\n`);
        expect((await errors.innerHTML()).split('<br>')).toEqual(['Invalid DAG: 999999', 'There were no valid rows in the import file']);
        await snap(page, 'invalid dag');
    });

    test('staff in a DAG cannot import participants into another DAG', async ({ userPage, snap }) => {
        const page = await userPage('bob');
        const email = uniqueEmail('csv.other.dag');
        await openRegisterPage(page, project.pid);
        const errors = await importErrors(page, `fname,lname,email,enroll,dag\nOther,Dag,${email},Y,${project.dags.dag_2}\n`);
        expect((await errors.innerHTML()).split('<br>')).toEqual([
            `You cannot enroll a participant in a DAG you are not in: ${project.dags.dag_2} (DAG 2)`,
            'There were no valid rows in the import file',
        ]);
        await snap(page, 'other dag refused');
    });

    test('staff in a DAG can import participants into their own DAG', async ({ userPage, snap }) => {
        const page = await userPage('bob');
        const email = uniqueEmail('csv.own.dag');
        await openRegisterPage(page, project.pid);
        await chooseCsv(page, `fname,lname,email,enroll,dag\nOwn,Dag,${email},Y,${project.dags.dag_1}\n`);
        await previewDialog(page).getByRole('button', { name: 'Confirm' }).click();
        await expect(swal(page).locator('.swal2-html-container')).toHaveText('Successfully registered participants');

        const row = await manageRows(page, project.pid, email);
        await expect(row.locator('td').last()).toHaveText('DAG 1');
        await snap(page, 'imported into own dag');
    });

    // Module bug: src/classes/CsvRegisterImport.php:31-32
    // Expected: Excel's CRLF line endings work like LF. Actual: nothing happens at all, no preview and
    // no error. CsvRegisterImport::parseCsvString() (src/classes/CsvRegisterImport.php:31-32) passes
    // "\r\n" as the str_getcsv() separator, which PHP 8 rejects with a ValueError ("Argument #2
    // ($separator) must be a single character", found in the module log); the AJAX call returns
    // null and register.php:387 fails in JSON.parse.
    test.fixme('a file saved with Windows line endings is previewed like any other', async ({ adminPage: page }) => {
        await openRegisterPage(page, project.pid);
        await chooseCsv(page, `fname,lname,email\r\nWin,Dows,${uniqueEmail('csv.crlf')}\r\n`);
        await expect(previewDialog(page).locator('tbody tr td')).toHaveText(['Win', 'Dows', /csv\.crlf/, 'No']);
    });

    test('a file saved as UTF-8 with a byte order mark is previewed like any other', async ({ adminPage: page }) => {
        await openRegisterPage(page, project.pid);
        await chooseCsv(page, `﻿fname,lname,email\nBom,Mark,${uniqueEmail('csv.bom')}\n`);
        await expect(previewDialog(page).locator('tbody tr td')).toHaveText(['Bom', 'Mark', /csv\.bom/, 'No']);
    });

    test('a quoted name containing a comma stays in one column', async ({ adminPage: page }) => {
        const email = uniqueEmail('csv.quoted');
        await openRegisterPage(page, project.pid);
        await chooseCsv(page, `fname,lname,email\nQuinn,"Smith, Jr",${email}\n`);
        await expect(previewDialog(page).locator('tbody tr td')).toHaveText(['Quinn', 'Smith, Jr', email, 'No']);
    });
});

test.describe('who may register', () => {
    test('a monitor (role 1) opening the Register page is sent to Home, and has no Register tab', async ({ userPage, snap }) => {
        const page = await userPage('carol');
        await page.goto(moduleUrl('src/register', { pid: project.pid }));

        await expect(page).toHaveURL(/page=src%2Fhome/);
        await expect(page.locator('ul.rcpro-nav a.nav-link')).toHaveText(['Home', 'Manage Participants']);
        await expect(page.getByRole('heading', { name: 'Register a Participant' })).toHaveCount(0);
        await snap(page, 'monitor sent to home');
    });

    test('a user without a REDCapPRO role opening the Register page is refused', async ({ userPage, snap }) => {
        const page = await userPage('dan');
        await page.goto(moduleUrl('src/register', { pid: project.pid }));

        await expect(page).toHaveURL(/page=src%2Fhome/);
        await expect(page.getByText('You do not have permission to access this page.')).toBeVisible();
        await expect(page.locator('form.register-form')).toHaveCount(0);
        await snap(page, 'no role refused');
    });

    test('a monitor posting the registration form directly registers nobody', async ({ userPage, adminPage, mail }) => {
        const page = await userPage('carol');
        const email = uniqueEmail('posted.by.monitor');
        const since = Date.now();
        await page.goto(versionUrl(`index.php?pid=${project.pid}`));
        const response = await page.request.post(moduleUrl('src/register', { pid: project.pid }), {
            multipart: {
                REDCapPRO_FName: 'Posted',
                REDCapPRO_LName: 'Bymonitor',
                REDCapPRO_Email: email,
                action: 'register',
                dag: '',
                redcap_csrf_token: await csrfToken(page),
            },
        });

        expect(response.url()).toContain('page=src%2Fhome');
        await mail.expectNoEmail({ to: email, since }, 2000);
        await expect(await enrollSearch(adminPage, project.pid, email)).toHaveText('No Participants Found');
    });

    test('a monitor calling the CSV import directly registers nobody', async ({ userPage, adminPage, mail }) => {
        const page = await userPage('carol');
        const email = uniqueEmail('ajax.by.monitor');
        const since = Date.now();
        // A monitor cannot open the Register page; the Manage page loads the same module JavaScript object
        await page.goto(moduleUrl('src/manage', { pid: project.pid }));
        const result = await ajaxImport(page, `fname,lname,email\nAjax,Monitor,${email}\n`);

        expect(result ?? null).toBeNull();
        await mail.expectNoEmail({ to: email, since }, 2000);
        await expect(await enrollSearch(adminPage, project.pid, email)).toHaveText('No Participants Found');
    });

    test('a user whose REDCapPRO role was removed cannot use the CSV import from a page opened earlier', async ({ userPage, adminPage, mail }) => {
        const page = await userPage('dan');
        const email = uniqueEmail('ajax.by.no.role');
        const since = Date.now();
        try {
            await setStaffRoles(adminPage, project.pid, { ...STAFF, dan: ROLE.USER });
            await openRegisterPage(page, project.pid);
        } finally {
            await setStaffRoles(adminPage, project.pid, STAFF);
        }
        const result = await ajaxImport(page, `fname,lname,email\nAjax,Norole,${email}\n`);

        expect(result ?? null).toBeNull();
        await mail.expectNoEmail({ to: email, since }, 2000);
        await expect(await enrollSearch(adminPage, project.pid, email)).toHaveText('No Participants Found');
    });
});
