// @ts-check
/**
 * The staff Enroll page (src/enroll.php): searching for a registered participant by email
 * address, enrolling the chosen participant (and the Data Access Group rules that come with
 * it), enrolling many participants from a CSV file, and who may use the page.
 */
const { test, expect } = require('../fixtures/test');
const { config } = require('../fixtures/config');
const { moduleUrl, storageStatePath, csrfToken, versionUrl } = require('../fixtures/redcap');
const {
    ROLE,
    unique,
    uniqueEmail,
    createTestProject,
    setStaffRoles,
    registerParticipant,
    createParticipant,
    enrollParticipant,
    loginOnSurvey,
    moduleLogRows,
    swal,
} = require('../fixtures/rcpro');

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('../fixtures/rcpro').Participant} Participant */

/** Messages of the Enroll page (lang/English.ini, and the hard-coded English of AjaxHandler.php) */
const TEXT = {
    notAnEmail: 'Search term is not an email address',
    notValidOnServer: 'Search term is not a valid email address',
    noneFound: 'No Participants Found',
    inactiveResult: 'The user associated with this email is not currently active in REDCapPRO.Contact your REDCap Administrator with questions.',
    success: 'The participant was successfully enrolled in this project',
    alreadyEnrolled: 'This participant is already enrolled in this project',
    notActive: 'This participant is not currently active in REDCapPRO',
    contactAdmin: 'Contact your REDCap Administrator with questions.',
    enrollError: 'There was a problem enrolling this participant in this project',
    csvSuccess: 'Successfully enrolled participants',
    noValidRows: 'There were no valid rows in the import file',
};

const STAFF = {
    /** a Normal User who is not in a DAG */
    user: config.users.bob.username,
    /** a Normal User who is in DAG 1 */
    dagUser: config.users.dan.username,
    monitor: config.users.carol.username,
    /** a project user without a REDCap-PRO role */
    noRole: config.users.alice.username,
};

const ROLES = {
    [STAFF.user]: ROLE.USER,
    [STAFF.dagUser]: ROLE.USER,
    [STAFF.monitor]: ROLE.MONITOR,
    [STAFF.noRole]: ROLE.NONE,
};

/** The project whose Enroll page is tested, with DAGs and staff in every role */
/** @type {import('../fixtures/rcpro').TestProject} */
let project;
/** A second project, where participants are registered before they are enrolled in `project` */
/** @type {import('../fixtures/rcpro').TestProject} */
let otherProject;

test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: storageStatePath(config.users.admin.username) });
    const adminPage = await context.newPage();
    project = await createTestProject(adminPage, { title: 'Enroll', staff: ROLES, userDags: { [STAFF.dagUser]: 'dag_1' } });
    otherProject = await createTestProject(adminPage, { title: 'Enroll, other project' });
    await context.close();
});

/**
 * Open the Enroll page of a project
 * @param {Page} page
 * @param {number} [pid]
 */
async function openEnrollPage(page, pid = project.pid) {
    await page.goto(moduleUrl('src/enroll', { pid }));
    await expect(page.getByRole('heading', { name: 'Enroll a Participant' })).toBeVisible();
}

/**
 * Type a search term and press Search. Returns the search results element.
 * @param {Page} page a page with the Enroll page open
 * @param {string} term
 */
async function search(page, term) {
    const field = page.locator('#REDCapPRO_Search');
    await field.fill(term);
    // The page enables the Search button on keydown, click or blur of the field, not on input
    await field.blur();
    await page.locator('#emailSearchButton').click();
    const results = page.locator('#searchResults');
    await expect(results).not.toBeEmpty();
    return results;
}

/**
 * Search for a participant and choose them from the results, which shows the confirmation form
 * @param {Page} page a page with the Enroll page open
 * @param {Participant} participant
 */
async function choose(page, participant) {
    const results = await search(page, participant.email);
    await results.locator('div.searchResult', { hasText: participant.username }).click();
    await expect(page.locator('#confirm-form')).toBeVisible();
}

/**
 * Submit the confirmation form and assert the title of the dialog the reloaded page shows
 * @param {Page} page
 * @param {string} title
 */
async function submitAndExpect(page, title) {
    await page.locator('#confirm-form').getByRole('button', { name: 'Enroll Participant' }).click();
    await expect(swal(page).locator('.swal2-title')).toHaveText(title, { timeout: 45000 });
}

/**
 * REDCap-PRO's participant ID, as the confirmation form holds it once the participant is chosen
 * @param {Page} page logged in as staff who may enroll
 * @param {Participant} participant
 */
async function participantIdOf(page, participant) {
    await openEnrollPage(page);
    await choose(page, participant);
    return page.locator('#confirm-form #id').inputValue();
}

/**
 * Post the confirmation form with hand-picked values, the way a crafted request would.
 * Returns the response, after redirects.
 * @param {Page} page logged in to REDCap
 * @param {Record<string, string>} fields
 */
async function postEnrollForm(page, fields) {
    await page.goto(versionUrl(`index.php?pid=${project.pid}`));
    return page.request.post(moduleUrl('src/enroll', { pid: project.pid }), {
        multipart: { ...fields, redcap_csrf_token: await csrfToken(page) },
    });
}

/**
 * Open the Manage Participants page, search the table, and return the participant's row
 * @param {Page} page
 * @param {Participant} participant
 * @param {number} [pid]
 */
async function manageRow(page, participant, pid = project.pid) {
    await page.goto(moduleUrl('src/manage', { pid }));
    await expect(page.locator('#RCPRO_TABLE tbody tr').first()).not.toHaveText('Loading...');
    await page.getByPlaceholder('Search...').fill(participant.username);
    return page.locator('#RCPRO_TABLE tbody tr', { hasText: participant.username });
}

/**
 * Assert that the Manage Participants page does not list the participant
 * @param {Page} page
 * @param {Participant} participant
 */
async function expectNotEnrolled(page, participant) {
    await manageRow(page, participant);
    await expect(page.locator('#RCPRO_TABLE tbody tr')).toHaveText([/No matching results found|No results found in this project/]);
}

/**
 * Disenroll a participant on the Manage Participants page
 * @param {Page} adminPage
 * @param {Participant} participant
 */
async function disenroll(adminPage, participant) {
    const row = await manageRow(adminPage, participant);
    await row.locator('td').first().click();
    await adminPage.getByRole('button', { name: 'Disenroll', exact: true }).click();
    await swal(adminPage).getByRole('button', { name: 'Disenroll' }).click();
    await expect(swal(adminPage).locator('.swal2-title')).toHaveText('Successfully disenrolled participant from project.', { timeout: 45000 });
}

/**
 * Deactivate a participant on the Control Center's REDCapPRO Participants page
 * @param {Page} adminPage
 * @param {Participant} participant
 */
async function deactivate(adminPage, participant) {
    await adminPage.goto(moduleUrl('src/cc_participants'));
    await adminPage.locator('div.dt-search input').fill(participant.email);
    const row = adminPage.locator('#RCPRO_TABLE tbody tr', { hasText: participant.email });
    await row.locator('a[title="Deactivate Participant"]').click();
    await swal(adminPage).getByRole('button', { name: 'Deactivate' }).click();
    await expect(adminPage.locator('.swal2-popup.swal2-icon-success')).toContainText('Successfully deactivated this participant.');
}

/**
 * Choose a CSV file with the page's hidden file input, as the Import CSV button does
 * @param {Page} page
 * @param {string} contents
 */
async function chooseCsv(page, contents) {
    await page.locator('#csvFile').setInputFiles({ name: 'enroll.csv', mimeType: 'text/csv', buffer: Buffer.from(contents) });
}

/** The import preview dialog @param {Page} page */
function previewDialog(page) {
    return page.locator('.modal.show', { has: page.locator('.modal-title', { hasText: 'Confirm Participants to Enroll' }) });
}

/**
 * Choose a CSV file that the page rejects and return the lines of the error dialog's message
 * @param {Page} page
 * @param {string} contents
 * @returns {Promise<string[]>}
 */
async function importErrors(page, contents) {
    await chooseCsv(page, contents);
    await expect(swal(page).locator('.swal2-title')).toHaveText('Error');
    await expect(swal(page).locator('.swal2-icon-error, .swal2-error').first()).toBeVisible();
    return (await swal(page).locator('.swal2-html-container').innerHTML()).split('<br>');
}

/**
 * Confirm the import preview and wait for the result
 * @param {Page} page
 */
async function confirmImport(page) {
    await previewDialog(page).getByRole('button', { name: 'Confirm' }).click();
    await expect(swal(page).locator('.swal2-html-container')).toHaveText(TEXT.csvSuccess);
}

/**
 * Call one of the module's AJAX actions the way the Enroll page does, from a page that has
 * the module's JavaScript object
 * @param {Page} page
 * @param {string} action
 * @param {Record<string, any>} payload
 */
function ajax(page, action, payload) {
    return page.evaluate(([name, data]) => /** @type {any} */ (window).ExternalModules.YaleREDCap.REDCapPRO.ajax(name, data), /** @type {const} */ ([action, payload]));
}

test.describe('searching for a participant', () => {
    test('the page explains itself, and Search stays disabled until something is typed', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);

        await expect(page.locator('ul.rcpro-nav a.nav-link.active')).toHaveText('Enroll');
        await expect(page.getByText('Search for a participant by their email address and enroll the selected participant in this project.')).toBeVisible();
        await expect(page.getByText('If the participant does not have an account, you can register them by clicking the Register link above.')).toBeVisible();
        await expect(page.locator('#REDCapPRO_Search')).toHaveAttribute('placeholder', "Enter the participant's email address...");
        await expect(page.getByRole('button', { name: 'Import CSV' })).toBeVisible();
        await expect(page.locator('#emailSearchButton')).toBeDisabled();
        await expect(page.locator('#confirm-form')).toBeHidden();
        await snap(page, 'enroll page');

        await page.locator('#REDCapPRO_Search').pressSequentially('x');
        await expect(page.locator('#emailSearchButton')).toBeEnabled();
    });

    test('input that is not an email address is refused in the browser, however short', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);

        for (const term of ['ab', 'not-an-email', 'name@']) {
            await expect(await search(page, term)).toHaveText(TEXT.notAnEmail);
        }
        await expect(page.locator('#searchResults font')).toHaveCSS('color', 'rgb(255, 0, 0)');
        await snap(page, 'not an email address');
    });

    test('an address that the browser accepts but the server does not is refused by the server', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        // HTML5 accepts an address without a dot in the domain; PHP's FILTER_VALIDATE_EMAIL does not
        await expect(await search(page, 'someone@localhost')).toHaveText(TEXT.notValidOnServer);
        await snap(page, 'refused by the server');
    });

    test('an address that no participant has finds nothing', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        await expect(await search(page, uniqueEmail('nobody'))).toHaveText(TEXT.noneFound);
        await snap(page, 'no participants found');
    });

    test('finds a participant by the exact email address, including one registered in another project and enrolled nowhere', async ({ userPage, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Elsewhere', lastName: `Registered${unique()}` });
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);

        // The search covers every REDCap-PRO participant on the server (README, "Enroll"), so it
        // shows the name and address of someone this project has never had anything to do with
        const results = await search(page, participant.email);
        await expect(results.locator('div.searchResult')).toHaveText(`${participant.username} - Elsewhere ${participant.lastName} - ${participant.email}`);
        await expect(results.locator('div.searchResult strong')).toHaveText(participant.username);
        await snap(page, 'participant found');

        // Only the whole address matches
        await expect(await search(page, participant.email.replace('@', 'x@'))).toHaveText(TEXT.noneFound);

        const logRows = await moduleLogRows(adminPage, project.pid, participant.email, 'Searching for participant by email');
        await expect(logRows).toHaveCount(1);
    });

    test('choosing a result fills the confirmation form, and Cancel returns to an empty search', async ({ userPage, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Chosen', lastName: `One${unique()}` });
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        await choose(page, participant);

        const form = page.locator('#confirm-form');
        await expect(page.locator('#enroll-form')).toBeHidden();
        await expect(form.locator('label')).toHaveText(['Username:', 'First Name:', 'Last Name:', 'Email:', 'Data Access Group:']);
        await expect(form.locator('#username')).toHaveValue(participant.username);
        await expect(form.locator('#fname')).toHaveValue('Chosen');
        await expect(form.locator('#lname')).toHaveValue(participant.lastName);
        await expect(form.locator('#email')).toHaveValue(participant.email);
        for (const id of ['#username', '#fname', '#lname', '#email']) await expect(form.locator(id)).not.toBeEditable();
        await snap(page, 'confirmation form');

        await form.getByRole('button', { name: 'Cancel' }).click();
        await expect(form).toBeHidden();
        await expect(page.locator('#enroll-form')).toBeVisible();
        await expect(page.locator('#REDCapPRO_Search')).toHaveValue('');
        await expect(page.locator('#searchResults')).toBeEmpty();
        await snap(page, 'back to the search');
        await expectNotEnrolled(page, participant);
    });

    test('a name with quotes in a search result is shown as typed and does not run as script', async ({ adminPage: page, snap }) => {
        // The search result used to pass the escaped name to an inline onclick handler, which the
        // browser decodes before running it, so a quote in the name ended the script's string
        const firstName = `Quote");window.__rcproInjected=1;//`;
        const participant = await registerParticipant(page, project.pid, { firstName, lastName: `O'Brien & Sons` });
        await openEnrollPage(page);
        await choose(page, participant);
        await snap(page, 'crafted name chosen');

        expect(await page.evaluate(() => window.__rcproInjected)).toBeUndefined();
        await expect(page.locator('#fname')).toHaveValue(firstName);
        await expect(page.locator('#lname')).toHaveValue(`O'Brien & Sons`);
        await expect(page.locator('#username')).toHaveValue(participant.username);
    });
});

test.describe('enrolling a participant', () => {
    test('a normal user enrolls a registered participant, who then appears on Manage Participants; no email is sent', async ({ userPage, adminPage, mail, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Newly', lastName: `Enrolled${unique()}` });
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        await choose(page, participant);
        await submitAndExpect(page, TEXT.success);
        await expect(swal(page).locator('.swal2-success')).toBeVisible();
        await snap(page, 'enrolled');

        const row = await manageRow(page, participant);
        await expect(row).toContainText('Newly');
        await expect(row).toContainText(participant.email);
        await expect(row.locator('select.dag_select option:checked')).toHaveText('Unassigned');
        await snap(page, 'on manage participants');

        const logRows = await moduleLogRows(adminPage, project.pid, participant.username, 'Enrolled Participant');
        await expect(logRows).toHaveCount(1);
        await expect(logRows).toContainText(STAFF.user);
        await expect(await moduleLogRows(adminPage, project.pid, STAFF.user, 'Submitted Enroll Form')).not.toHaveCount(0);
        await snap(adminPage, 'enrollment in the module log');
        // Only the account email of the registration
        expect(await mail.list({ to: participant.email })).toHaveLength(1);
    });

    test('enrolling a participant who is already enrolled says so and changes nothing', async ({ userPage, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { enroll: true, dag: 'DAG 2' });
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        await choose(page, participant);
        await page.locator('#confirm-form select#dag').selectOption({ label: 'DAG 1' });
        await submitAndExpect(page, TEXT.alreadyEnrolled);
        await expect(swal(page).locator('.swal2-info')).toBeVisible();
        await snap(page, 'already enrolled');

        const row = await manageRow(page, participant);
        await expect(row.locator('select.dag_select option:checked')).toHaveText('DAG 2');
        await expect(await moduleLogRows(adminPage, project.pid, participant.username, 'Enrolled Participant')).toHaveCount(1);
    });

    test('a disenrolled participant can be enrolled again, into another DAG, and takes the survey again', async ({ userPage, adminPage, participantPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid, { firstName: 'Returning', dag: 'DAG 1' });
        await disenroll(adminPage, participant);

        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        await choose(page, participant);
        await page.locator('#confirm-form select#dag').selectOption({ label: 'DAG 2' });
        await submitAndExpect(page, TEXT.success);
        await snap(page, 're-enrolled');

        const row = await manageRow(page, participant);
        await expect(row.locator('select.dag_select option:checked')).toHaveText('DAG 2');
        await expect(await moduleLogRows(adminPage, project.pid, participant.username, 'Enrolled Participant')).toHaveCount(2);

        await loginOnSurvey(participantPage, project.surveyUrl, participant);
        await expect(participantPage).toHaveURL(project.surveyUrl);
        await expect(participantPage.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(participantPage, 'survey after re-enrollment');
    });

    test('a participant deactivated in the Control Center is shown as inactive and cannot be enrolled', async ({ userPage, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Deactivated' });
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        // Chosen while still active; deactivated before the form is submitted
        await choose(page, participant);
        await deactivate(adminPage, participant);

        await submitAndExpect(page, TEXT.notActive);
        await expect(swal(page).locator('.swal2-html-container')).toHaveText(TEXT.contactAdmin);
        await snap(page, 'enrollment refused');
        await page.keyboard.press('Escape');

        const results = await search(page, participant.email);
        await expect(results).toHaveText(TEXT.inactiveResult);
        await results.locator('div.searchResult').click();
        await expect(page.locator('#confirm-form')).toBeHidden();
        await snap(page, 'search shows inactive');

        await expect(await importErrors(page, `email\n${participant.email}\n`)).toEqual([
            `Participant is not currently active in REDCapPRO: ${participant.email}`,
            TEXT.noValidRows,
        ]);
        await expectNotEnrolled(page, participant);
    });

    // Module bug: src/enroll.php:44-66
    // Expected: a crafted form post with a participant ID that does not exist is refused (error
    // dialog, no enrollment). Actual: src/enroll.php:44-66 never checks that the ID belongs to a
    // participant; ParticipantHelper::isParticipantActive() returns true when no row is found
    // (src/classes/ParticipantHelper.php:659), so a LINK to a non-existent participant is created
    // and the success dialog is shown.
    test.fixme('a crafted enrollment of a participant ID that does not exist is refused', async ({ adminPage }) => {
        const response = await postEnrollForm(adminPage, { id: '2147483000', dag: '' });
        expect(await response.text()).toContain(TEXT.enrollError);
    });
});

test.describe('Data Access Groups', () => {
    test('staff outside a DAG choose the DAG, and the participant is enrolled in it', async ({ userPage, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Dagchoice' });
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        await choose(page, participant);

        const dag = page.locator('#confirm-form select#dag');
        await expect(dag.locator('option')).toHaveText(['No Assignment', 'DAG 1', 'DAG 2']);
        await expect(dag).toHaveValue('');
        await dag.selectOption({ label: 'DAG 2' });
        await snap(page, 'dag chosen');
        await submitAndExpect(page, TEXT.success);

        const row = await manageRow(page, participant);
        await expect(row.locator('select.dag_select')).toHaveValue(String(project.dags.dag_2));
        await snap(page, 'enrolled in dag 2');
    });

    test('staff in a DAG see their DAG fixed in the form and enroll into it, even when the post asks for another DAG', async ({ userPage, adminPage, snap }) => {
        const viaForm = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Ownform' });
        const viaPost = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Ownpost' });
        const page = await userPage(STAFF.dagUser);
        await openEnrollPage(page);
        await choose(page, viaForm);

        const dag = page.locator('#confirm-form input#dag');
        await expect(dag).toHaveValue('DAG 1');
        await expect(dag).toBeDisabled();
        await expect(page.locator('#confirm-form select#dag')).toHaveCount(0);
        await snap(page, 'dag fixed');
        await submitAndExpect(page, TEXT.success);

        const id = await participantIdOf(page, viaPost);
        const response = await postEnrollForm(page, { id, dag: String(project.dags.dag_2) });
        expect(await response.text()).toContain(TEXT.success);

        for (const participant of [viaForm, viaPost]) {
            await expect((await manageRow(page, participant)).locator('td').last()).toHaveText('DAG 1');
            await expect((await manageRow(adminPage, participant)).locator('select.dag_select option:checked')).toHaveText('DAG 1');
        }
        await snap(adminPage, 'both in dag 1');
    });
});

test.describe('enrolling a participant of another project', () => {
    test('a participant registered in another project is enrolled here and logs in to this project\'s survey with the same password', async ({ adminPage, participantPage, newParticipantPage, snap }) => {
        const participant = await createParticipant(adminPage, otherProject.pid, { firstName: 'Twoprojects' });

        await loginOnSurvey(participantPage, project.surveyUrl, participant);
        await expect(participantPage.locator('h2.title')).toHaveText('Not Enrolled');
        await snap(participantPage, 'not enrolled yet');

        await enrollParticipant(adminPage, project.pid, participant.email, 'No Assignment');
        await snap(adminPage, 'enrolled in this project');

        const page = await newParticipantPage();
        await loginOnSurvey(page, project.surveyUrl, participant);
        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(page, 'survey of this project');

        // Still enrolled in the project they registered in
        await expect(await manageRow(adminPage, participant, otherProject.pid)).toHaveCount(1);
    });
});

test.describe('CSV import', () => {
    test('the help explains the columns and offers a template', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        await page.locator('span.fa-stack').click();
        const help = page.locator('#infoModal');
        await expect(help).toBeVisible();
        await expect(help.locator('#infoModalTitle')).toHaveText('Import Participants via CSV');
        await expect(help.locator('tbody td:first-child')).toHaveText(['username', 'email', 'dag']);
        await expect(help.locator('tbody td:nth-child(4)')).toHaveText(['Required', 'Required', 'Optional']);
        // The help text, caption and template file name are the ones of the Register page (src/enroll.php:323, lang project_enroll_import_*)
        await expect(help.locator('caption')).toHaveText('Registration Import File Format');
        await snap(page, 'csv help');

        const downloadPromise = page.waitForEvent('download');
        await help.getByText('Click here to download an import template.').click();
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toBe('register_template.csv');
        const chunks = [];
        for await (const chunk of await download.createReadStream()) chunks.push(chunk);
        expect(Buffer.concat(chunks).toString()).toBe('email,dag\n');
    });

    test('a file of email addresses and DAGs is previewed, then the participants are enrolled as the file says', async ({ userPage, adminPage, snap }) => {
        const inDag1 = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Csvdag' });
        const unassigned = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Csvnone' });
        const dag1 = project.dags.dag_1;
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        await chooseCsv(page, `email,dag\n${inDag1.email},${dag1}\n${unassigned.email},\n`);

        const preview = previewDialog(page);
        await expect(preview).toBeVisible();
        await expect(preview.getByText('Examine the table of proposed changes below to verify it is correct.')).toBeVisible();
        await expect(preview.locator('thead th')).toHaveText(['Username', 'First Name', 'Last Name', 'Email', 'DAG ID']);
        await expect(preview.locator('tbody tr').nth(0).locator('td')).toHaveText([inDag1.username, 'Csvdag', inDag1.lastName, inDag1.email, `${dag1} (DAG 1)`]);
        await expect(preview.locator('tbody tr').nth(1).locator('td')).toHaveText([unassigned.username, 'Csvnone', unassigned.lastName, unassigned.email, '[No Assignment]']);
        await snap(page, 'import preview');

        await confirmImport(page);
        await expect(swal(page).locator('.swal2-success')).toBeVisible();
        await snap(page, 'import succeeded');
        await swal(page).getByRole('button', { name: 'OK' }).click();

        await expect((await manageRow(page, inDag1)).locator('select.dag_select')).toHaveValue(String(dag1));
        await expect((await manageRow(page, unassigned)).locator('select.dag_select')).toHaveValue('');
        await expect(await moduleLogRows(adminPage, project.pid, inDag1.username, 'Enrolled Participant')).toHaveCount(1);
        await snap(adminPage, 'import in the module log');
    });

    test('a file of usernames enrolls those participants, and without a dag column the preview has no DAG', async ({ userPage, adminPage }) => {
        const participant = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Byusername' });
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        await chooseCsv(page, `username\n${participant.username}\n`);

        const preview = previewDialog(page);
        await expect(preview.locator('thead th')).toHaveText(['Username', 'First Name', 'Last Name', 'Email']);
        await expect(preview.locator('tbody tr td')).toHaveText([participant.username, 'Byusername', participant.lastName, participant.email]);
        await confirmImport(page);

        await expect(await manageRow(page, participant)).toHaveCount(1);
    });

    test('cancelling the preview enrolls nobody', async ({ userPage, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Csvcancel' });
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        await chooseCsv(page, `email\n${participant.email}\n`);
        const preview = previewDialog(page);
        await expect(preview).toBeVisible();
        await preview.getByRole('button', { name: 'Cancel' }).click();

        await expect(preview).toBeHidden();
        await expect(swal(page)).toHaveCount(0);
        await snap(page, 'preview cancelled');
        await expectNotEnrolled(page, participant);
    });

    test('unknown, invalid and repeated addresses are all reported, and no row of the file is enrolled', async ({ userPage, adminPage, snap }) => {
        const valid = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Csvvalid' });
        const repeated = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Csvrepeated' });
        const unknown = uniqueEmail('csv.unknown');
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);

        expect(await importErrors(page, ['email', valid.email, 'not-an-email', unknown, repeated.email, repeated.email, ''].join('\n'))).toEqual([
            'Invalid email address: not-an-email',
            `Email address is not associated with a REDCapPRO participant: ${unknown}`,
            `Duplicate email address: ${repeated.email}`,
        ]);
        await snap(page, 'email errors');
        await expectNotEnrolled(page, valid);
        await expectNotEnrolled(page, repeated);
    });

    test('an unknown username is reported', async ({ userPage }) => {
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        expect(await importErrors(page, 'username\n000-00-000\n')).toEqual([
            'Username is not associated with a REDCapPRO participant: 000-00-000',
            TEXT.noValidRows,
        ]);
    });

    test('files without exactly one of the username and email columns are rejected', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        expect(await importErrors(page, `mail,dag\n${uniqueEmail('csv.bad.header')},\n`)).toEqual([
            'You must include either of these columns in the import file: username, email',
        ]);
        await snap(page, 'missing column');
        await page.keyboard.press('Escape');

        expect(await importErrors(page, `username,email\n000-00-000,${uniqueEmail('csv.both')}\n`)).toEqual([
            'You must only include one of these columns in the import file: username, email',
        ]);
    });

    test('an empty file and the untouched template are rejected', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        expect(await importErrors(page, '')).toEqual(['You must include either of these columns in the import file: username, email']);
        await page.keyboard.press('Escape');

        expect(await importErrors(page, 'email,dag\n')).toEqual([TEXT.noValidRows]);
        await snap(page, 'no rows');
    });

    test('a DAG ID that is not one of the project\'s DAGs is rejected', async ({ userPage, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, otherProject.pid);
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        expect(await importErrors(page, `email,dag\n${participant.email},999999\n`)).toEqual(['Invalid DAG: 999999', TEXT.noValidRows]);
        await snap(page, 'invalid dag');
    });

    test('staff in a DAG cannot import participants into another DAG, but can into their own', async ({ userPage, adminPage, snap }) => {
        const other = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Csvotherdag' });
        const own = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Csvowndag' });
        const page = await userPage(STAFF.dagUser);
        await openEnrollPage(page);

        expect(await importErrors(page, `email,dag\n${other.email},${project.dags.dag_2}\n`)).toEqual([
            `You cannot enroll a participant in a DAG you are not in: ${project.dags.dag_2} (DAG 2)`,
            TEXT.noValidRows,
        ]);
        await snap(page, 'other dag refused');
        await page.keyboard.press('Escape');

        await chooseCsv(page, `email,dag\n${own.email},${project.dags.dag_1}\n`);
        await confirmImport(page);
        await expect((await manageRow(page, own)).locator('td').last()).toHaveText('DAG 1');
        await snap(page, 'imported into own dag');
        await expectNotEnrolled(page, other);
    });

    // Like the Enroll form, an import by staff in a DAG enrolls into their DAG (README: "If you are
    // assigned to a DAG yourself, you can only assign participants to that DAG"; GHSA-g862-pv95-2rgw)
    test('staff in a DAG importing a file without a dag column enroll the participants into their own DAG', async ({ userPage, adminPage }) => {
        const participant = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Csvnodagcol' });
        const page = await userPage(STAFF.dagUser);
        await openEnrollPage(page);
        await chooseCsv(page, `email\n${participant.email}\n`);
        await confirmImport(page);
        await expect((await manageRow(page, participant)).locator('td').last()).toHaveText('DAG 1');
    });

    test('a file with a participant who is already enrolled is rejected at the preview', async ({ userPage, adminPage }) => {
        const participant = await registerParticipant(adminPage, project.pid, { enroll: true, dag: 'DAG 2' });
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        expect(await importErrors(page, `email,dag\n${participant.email},${project.dags.dag_1}\n`)).toEqual([
            `Participant already enrolled in project: ${participant.username}`,
            'There were no valid rows in the import file',
        ]);
        await expect((await manageRow(page, participant)).locator('select.dag_select option:checked')).toHaveText('DAG 2');
    });

    test('a participant enrolled after the preview is not enrolled again, and the page does not claim success', async ({ userPage, adminPage }) => {
        const participant = await registerParticipant(adminPage, project.pid);
        const page = await userPage(STAFF.user);
        await openEnrollPage(page);
        await chooseCsv(page, `email,dag\n${participant.email},${project.dags.dag_1}\n`);
        await expect(previewDialog(page)).toBeVisible();
        await enrollParticipant(adminPage, project.pid, participant.email, 'DAG 2');
        await previewDialog(page).getByRole('button', { name: 'Confirm' }).click();
        await expect(swal(page).locator('.swal2-title')).toHaveText('Error');
        await expect(swal(page).locator('.swal2-html-container')).toContainText(`Participant already enrolled in project: ${participant.username}`);
        await expect((await manageRow(page, participant)).locator('select.dag_select option:checked')).toHaveText('DAG 2');
    });
});

test.describe('who may enroll', () => {
    test('a monitor opening the Enroll page is sent to Home, and has no Enroll tab', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.monitor);
        await page.goto(moduleUrl('src/enroll', { pid: project.pid }));
        await expect(page).toHaveURL(/page=src%2Fhome/);
        await expect(page.locator('ul.rcpro-nav a.nav-link')).toHaveText(['Home', 'Manage Participants']);
        await expect(page.locator('#REDCapPRO_Search')).toHaveCount(0);
        await snap(page, 'monitor sent to home');
    });

    test('a monitor\'s direct search, CSV import and form post enroll nobody', async ({ userPage, adminPage }) => {
        const participant = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Monitored' });
        const id = await participantIdOf(adminPage, participant);
        const page = await userPage(STAFF.monitor);
        // A monitor cannot open the Enroll page; the Manage page loads the same module JavaScript object
        await page.goto(moduleUrl('src/manage', { pid: project.pid }));

        expect((await ajax(page, 'searchParticipantByEmail', { searchTerm: participant.email })) ?? null).toBeNull();
        expect((await ajax(page, 'importCsvEnroll', { data: `email\n${participant.email}\n`, confirm: true })) ?? null).toBeNull();
        const response = await postEnrollForm(page, { id, dag: '' });
        expect(response.url()).toContain('page=src%2Fhome');
        await expectNotEnrolled(adminPage, participant);
    });

    test('a user without a REDCapPRO role opening the Enroll page is refused', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.noRole);
        await page.goto(moduleUrl('src/enroll', { pid: project.pid }));
        await expect(page).toHaveURL(/page=src%2Fhome/);
        await expect(page.getByText('You do not have permission to access this page.')).toBeVisible();
        await expect(page.locator('#REDCapPRO_Search')).toHaveCount(0);
        await snap(page, 'no role refused');
    });

    test('a user whose REDCapPRO role was removed cannot search or import from an Enroll page opened earlier', async ({ userPage, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, otherProject.pid, { firstName: 'Lostrole' });
        const page = await userPage(STAFF.noRole);
        try {
            await setStaffRoles(adminPage, project.pid, { ...ROLES, [STAFF.noRole]: ROLE.USER });
            await openEnrollPage(page);
        } finally {
            await setStaffRoles(adminPage, project.pid, ROLES);
        }

        expect((await ajax(page, 'searchParticipantByEmail', { searchTerm: participant.email })) ?? null).toBeNull();
        expect((await ajax(page, 'importCsvEnroll', { data: `email\n${participant.email}\n`, confirm: true })) ?? null).toBeNull();
        await snap(page, 'page opened before the role was removed');
        await expectNotEnrolled(adminPage, participant);
    });
});
