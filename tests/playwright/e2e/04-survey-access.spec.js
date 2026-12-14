// @ts-check
/**
 * What REDCap-PRO does on REDCap survey pages: every survey of a REDCap-PRO project needs a
 * participant login, the participant must be enrolled (and in the record's DAG), responses
 * are attributed to the participant in REDCap's audit trail, and @RCPRO-SURVEY-USERNAME
 * fields hold the participant's username. Also multi-page surveys, Save & Return, one
 * participant session across surveys and projects, and REDCap's survey queue.
 */
const { test, expect } = require('../fixtures/test');
const {
    createTestProject,
    createParticipant,
    enrollParticipant,
    submitLogin,
    loginOnSurvey,
    swal,
    unique,
    uniqueEmail,
    moduleLogRows,
} = require('../fixtures/rcpro');
const { moduleUrl, versionUrl, saveModuleSettings, asAdmin, login } = require('../fixtures/redcap');
const { config } = require('../fixtures/config');

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('../fixtures/rcpro').TestProject} TestProject */
/** @typedef {import('../fixtures/rcpro').Participant} Participant */

const CONTACT = { 'pc-name': 'Robin Coordinator', 'pc-email': 'robin.coordinator@example.org', 'pc-phone': '555-0199' };
const GREY = 'rgb(238, 238, 238)';

/** @type {TestProject} the project most tests use; it has study contact details */
let project;
/** @type {TestProject} a second REDCap-PRO project */
let otherProject;
/** @type {Participant} enrolled without a DAG, in `project` and in `otherProject` */
let alpha;
/** @type {Participant} enrolled in DAG 1 of `project` only */
let bravo;
/** @type {Participant} registered, with a password, but enrolled nowhere */
let outsider;

/**
 * Create a record through the API and return its participant-specific survey link.
 * @param {TestProject} target
 * @param {string} instrument
 * @param {string} [dag] unique name of the DAG the record belongs to
 */
async function newRecordLink(target, instrument, dag) {
    const record = unique('rec');
    await target.api.importRecords([{ record_id: record, ...(dag ? { redcap_data_access_group: dag } : {}) }]);
    return { record, link: (await target.api.surveyLink(record, instrument)).trim() };
}

/**
 * Fill favorite_color on the open form_1 survey with a value nobody else uses, submit, and
 * return the saved record.
 * @param {Page} page
 * @param {TestProject} target
 * @returns {Promise<Record<string, string>>}
 */
async function completeForm1(page, target) {
    const color = unique('color');
    await page.locator('input[name="favorite_color"]').fill(color);
    await page.locator('button[name="submit-btn-saverecord"]').click();
    await expect(page.getByText('Thank you for taking the survey.')).toBeVisible();
    const record = (await target.api.exportRecords()).find((r) => r.favorite_color === color);
    expect(record, `a record with favorite_color ${color}`).toBeTruthy();
    return record;
}

/**
 * Assert that the REDCap log attributes every survey data change of a record to the
 * participant, and return the record's log. Entries of the administrator, who created the
 * record through the API, are left out.
 * @param {TestProject} target
 * @param {string} record
 * @param {Participant} participant
 */
async function expectDataAttributedTo(target, record, participant) {
    const log = await target.api.exportLogging({ record });
    const surveyEntries = log.filter((entry) =>
        /^(Create|Update) (record|Response)/.test(entry.action) && entry.username !== config.users.admin.username);
    expect(surveyEntries.length, `survey data entries in the log of record ${record}`).toBeGreaterThan(0);
    expect(surveyEntries.map((entry) => entry.username)).toEqual(surveyEntries.map(() => participant.username));
    return log;
}

/**
 * Disenroll a participant on the Manage Participants page
 * @param {Page} adminPage
 * @param {number} pid
 * @param {Participant} participant
 */
async function disenroll(adminPage, pid, participant) {
    await adminPage.goto(moduleUrl('src/manage', { pid }));
    await adminPage.locator('#RCPRO_TABLE tbody tr', { hasText: participant.username }).click();
    await adminPage.getByRole('button', { name: 'Disenroll', exact: true }).click();
    await swal(adminPage).getByRole('button', { name: 'Disenroll' }).click();
    await expect(swal(adminPage)).toContainText('Successfully disenrolled participant from project.');
}

/**
 * The survey hash (s parameter) of a survey link
 * @param {string} link
 */
function surveyHash(link) {
    return /** @type {string} */ (new URL(link).searchParams.get('s'));
}

/**
 * Assert the page REDCap-PRO shows instead of the survey ("Not Enrolled", "Problem with
 * Enrollment"), with the project's study contact.
 * @param {Page} page
 * @param {Participant} participant
 * @param {{title: string, message: string, subject: string}} expected
 */
async function expectRefusal(page, participant, expected) {
    await expect(page.locator('h2.title')).toHaveText(expected.title);
    const text = page.locator('p', { hasText: expected.message });
    await expect(text).toContainText('Please contact your study coordinator');
    await expect(text).toContainText(`Name: ${CONTACT['pc-name']}`);
    await expect(text).toContainText(`Email: ${CONTACT['pc-email']}`);
    await expect(text).toContainText(`Phone: ${CONTACT['pc-phone']}`);
    const href = decodeURIComponent(await text.getByRole('link', { name: CONTACT['pc-email'] }).getAttribute('href') || '');
    expect(href).toContain(`mailto:${CONTACT['pc-email']}?subject=${expected.subject}&body=`);
    expect(href).toContain(`REDCapPRO Username: ${participant.username}`);
    await expect(page.locator('#questiontable')).toHaveCount(0);
    // REDCap 17.5.4+ prints the survey title bar (title, text-size buttons) before the hook that shows this page
    await expect(page.locator('#surveytitlelogo')).toBeHidden();
}

const NOT_ENROLLED = {
    title: 'Not Enrolled',
    message: 'You are not currently enrolled in this study.',
    subject: 'REDCapPRO - Not Enrolled',
};
const WRONG_DAG = {
    title: 'Problem with Enrollment',
    message: 'There was a problem with your enrollment in this study.',
    subject: 'REDCapPRO - Enrollment Problem',
};

test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    await asAdmin(browser, async (adminPage) => {
        project = await createTestProject(adminPage, { title: 'Survey access' });
        otherProject = await createTestProject(adminPage, { title: 'Survey access, second project' });
        await saveModuleSettings(adminPage, project.pid, CONTACT);
        alpha = await createParticipant(adminPage, project.pid, { firstName: 'Alpha', dag: 'Unassigned' });
        await enrollParticipant(adminPage, otherProject.pid, alpha.email);
        bravo = await createParticipant(adminPage, project.pid, { firstName: 'Bravo', dag: 'DAG 1' });
        outsider = await createParticipant(adminPage, project.pid, { firstName: 'Outsider', enroll: false });
    });
});

test.describe('login is required', () => {
    test('the public survey link sends the participant to the login page and back to the survey', async ({ participantPage: page, snap }) => {
        await page.goto(project.surveyUrl);
        await expect(page).toHaveURL(new RegExp(`page=src%2Flogin&pid=${project.pid}&NOAUTH&s=${surveyHash(project.surveyUrl)}$`));
        await expect(page.locator('h2.title')).toHaveText('Login');
        await expect(page.locator('#questiontable')).toHaveCount(0);
        await snap(page, 'login instead of the survey');

        await submitLogin(page, alpha.username, /** @type {string} */ (alpha.password));
        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="favorite_color"]')).toBeVisible();
        await snap(page, 'survey after login');
    });

    test('a participant-specific survey link sends the participant to the login page and back to that record', async ({ participantPage: page, snap }) => {
        const { record, link } = await newRecordLink(project, 'form_1');
        await page.goto(link);
        await expect(page).toHaveURL(new RegExp(`page=src%2Flogin&pid=${project.pid}&NOAUTH&s=${surveyHash(link)}$`));
        await snap(page, 'login instead of the survey');

        await submitLogin(page, alpha.username, /** @type {string} */ (alpha.password));
        await expect(page).toHaveURL(link);
        await snap(page, 'survey of the record');
        const color = unique('color');
        await page.locator('input[name="favorite_color"]').fill(color);
        await page.locator('button[name="submit-btn-saverecord"]').click();
        await expect(page.getByText('Thank you for taking the survey.')).toBeVisible();

        const [saved] = await project.api.exportRecords({ records: record });
        expect(saved.favorite_color).toBe(color);
        expect(saved.form_1_complete).toBe('2');
    });

    test('a project without REDCap-PRO shows its survey without a login', async ({ adminPage, participantPage: page, snap }) => {
        const plain = await createTestProject(adminPage, { title: 'Survey access, no module', enableModule: false });
        await page.goto(plain.surveyUrl);

        await expect(page).toHaveURL(plain.surveyUrl);
        const username = page.locator('input[name="survey_username"]');
        await expect(username).toBeEditable();
        await expect(username).toBeEmpty();
        await snap(page, 'plain survey');

        await username.fill('typed-by-respondent');
        const saved = await completeForm1(page, plain);
        expect(saved.survey_username).toBe('typed-by-respondent');
        const log = await plain.api.exportLogging({ record: saved.record_id });
        expect(log.some((entry) => entry.action.includes('REDCapPRO Survey Accessed'))).toBe(false);
    });

    test('pre-filled values in the survey URL survive the login', async ({ participantPage: page }) => {
        const url = `${project.surveyUrl}&favorite_color=prefilled`;
        await page.goto(url);
        await submitLogin(page, alpha.username, /** @type {string} */ (alpha.password));
        await expect(page.locator('input[name="favorite_color"]')).toHaveValue('prefilled');
    });
});

test.describe('enrollment', () => {
    test('a participant who is registered but not enrolled sees the Not Enrolled page with the study contact', async ({ participantPage: page, adminPage, snap }) => {
        await loginOnSurvey(page, project.surveyUrl, outsider);

        await expect(page).toHaveURL(project.surveyUrl);
        await expectRefusal(page, outsider, NOT_ENROLLED);
        await snap(page, 'not enrolled');

        const rows = await moduleLogRows(adminPage, project.pid, 'Participant not enrolled', 'Participant not enrolled');
        await expect(rows.filter({ hasText: surveyHash(project.surveyUrl) }).first()).toBeVisible();
        await snap(adminPage, 'module log');
    });

    test('a disenrolled participant sees the Not Enrolled page', async ({ participantPage: page, adminPage, snap }) => {
        const leaver = await createParticipant(adminPage, project.pid, { firstName: 'Leaver', dag: 'Unassigned' });
        await loginOnSurvey(page, project.surveyUrl, leaver);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(leaver.username);
        await snap(page, 'survey while enrolled');

        await disenroll(adminPage, project.pid, leaver);
        await snap(adminPage, 'disenrolled');

        await page.goto(project.surveyUrl);
        await expectRefusal(page, leaver, NOT_ENROLLED);
        await snap(page, 'not enrolled after disenrollment');
    });
});

test.describe('data access groups', () => {
    test('a participant in DAG 1 cannot open the survey of a record in DAG 2', async ({ participantPage: page, adminPage, snap }) => {
        const { link } = await newRecordLink(project, 'form_1', 'dag_2');
        await loginOnSurvey(page, link, bravo);

        await expect(page).toHaveURL(link);
        await expectRefusal(page, bravo, WRONG_DAG);
        await snap(page, 'problem with enrollment');

        const rows = await moduleLogRows(adminPage, project.pid, surveyHash(link), 'Participant wrong DAG');
        await expect(rows).toHaveCount(1);
        await expect(rows).toContainText(String(project.dags.dag_2));
        await snap(adminPage, 'module log');
    });

    test('a participant in DAG 1 can open the survey of a record in DAG 1', async ({ participantPage: page, snap }) => {
        const { record, link } = await newRecordLink(project, 'form_1', 'dag_1');
        await loginOnSurvey(page, link, bravo);

        await expect(page.locator('input[name="survey_username"]')).toHaveValue(bravo.username);
        await snap(page, 'survey in the same DAG');
        await completeForm1(page, project);
        const [saved] = await project.api.exportRecords({ records: record });
        expect(saved.survey_username).toBe(bravo.username);
    });

    test('a participant in DAG 1 can open the survey of a record without a DAG', async ({ participantPage: page, snap }) => {
        const { link } = await newRecordLink(project, 'form_1');
        await loginOnSurvey(page, link, bravo);

        await expect(page.locator('input[name="survey_username"]')).toHaveValue(bravo.username);
        await snap(page, 'survey of a record without a DAG');
    });

    test('a participant without a DAG cannot open the survey of a record in a DAG', async ({ participantPage: page, snap }) => {
        const { link } = await newRecordLink(project, 'form_1', 'dag_1');
        await loginOnSurvey(page, link, alpha);

        await expectRefusal(page, alpha, WRONG_DAG);
        await snap(page, 'problem with enrollment');
    });

    // REDCap saves a submission before redcap_survey_page_top, which shows the page above
    test('a participant in DAG 1 cannot submit the survey of a record in DAG 2', async ({ participantPage: page, adminPage, snap }) => {
        const { record, link } = await newRecordLink(project, 'form_1', 'dag_2');
        await loginOnSurvey(page, project.surveyUrl, bravo);
        const color = unique('other-dag');
        const response = await page.context().request.post(link, {
            form: {
                favorite_color: color,
                survey_username: bravo.username,
                form_1_complete: '2',
                __page__: '1',
                'submit-action': 'submit-btn-saverecord',
            },
            maxRedirects: 0,
        });
        // Answered with the same page as the survey itself
        expect(await response.text()).toContain(WRONG_DAG.message);
        const [saved] = await project.api.exportRecords({ records: record });
        expect(saved.favorite_color).toBe('');
        expect(saved.form_1_complete).not.toBe('2');

        const rows = await moduleLogRows(adminPage, project.pid, surveyHash(link), 'Survey submission refused');
        await expect(rows).toHaveCount(1);
        await expect(rows).toContainText(String(project.dags.dag_2));
        await snap(adminPage, 'module log');
    });

    test('a participant without a DAG cannot submit the survey of a record in a DAG', async ({ participantPage: page }) => {
        const { record, link } = await newRecordLink(project, 'form_1', 'dag_1');
        await loginOnSurvey(page, project.surveyUrl, alpha);
        const color = unique('no-dag');
        await page.context().request.post(link, {
            form: { favorite_color: color, form_1_complete: '2', __page__: '1', 'submit-action': 'submit-btn-saverecord' },
            maxRedirects: 0,
        });
        const [saved] = await project.api.exportRecords({ records: record });
        expect(saved.favorite_color).toBe('');
    });

    test('a participant in DAG 1 can submit the survey of a record without a DAG', async ({ participantPage: page }) => {
        const { record, link } = await newRecordLink(project, 'form_1');
        await loginOnSurvey(page, link, bravo);
        await completeForm1(page, project);
        const [saved] = await project.api.exportRecords({ records: record });
        expect(saved.survey_username).toBe(bravo.username);
        expect(saved.form_1_complete).toBe('2');
    });
});

test.describe('audit trail', () => {
    test('the response is logged under the participant username, together with REDCapPRO Survey Accessed', async ({ participantPage: page, snap }) => {
        // alpha has opened this survey in earlier tests, so only an entry beyond those counts
        const isAccessed = (/** @type {{action: string}} */ entry) => entry.action.startsWith('REDCapPRO Survey Accessed');
        const accessedBefore = (await project.api.exportLogging({ user: alpha.username })).filter(isAccessed).length;
        await loginOnSurvey(page, project.surveyUrl, alpha);
        const saved = await completeForm1(page, project);
        await snap(page, 'survey completed');

        const log = await expectDataAttributedTo(project, saved.record_id, alpha);
        expect(log.some((entry) => entry.username === '[survey respondent]')).toBe(false);
        const created = log.find((entry) => entry.action === `Create record ${saved.record_id}`);
        expect(created?.details).toContain(`favorite_color = '${saved.favorite_color}'`);

        const accessed = (await project.api.exportLogging({ user: alpha.username })).filter(isAccessed);
        expect(accessed.length).toBeGreaterThan(accessedBefore);
        expect(accessed[0].details).toContain(`REDCapPRO User: ${alpha.username}`);
        expect(accessed[0].details).toContain('Instrument: form_1');
    });

    test('the REDCap Logging page shows the participant as the user who entered the data', async ({ participantPage: page, adminPage, snap }) => {
        const { record, link } = await newRecordLink(project, 'form_1');
        await loginOnSurvey(page, link, bravo);
        await page.locator('input[name="favorite_color"]').fill('logged-in-browser');
        await page.locator('button[name="submit-btn-saverecord"]').click();
        await expect(page.getByText('Thank you for taking the survey.')).toBeVisible();

        await adminPage.goto(versionUrl(`Logging/index.php?pid=${project.pid}&record=${record}`));
        const userCell = (/** @type {string} */ name) => adminPage.getByRole('cell', { name, exact: true });
        const rows = adminPage.getByRole('row').filter({ has: userCell(bravo.username) });
        await expect(rows.filter({ hasText: 'REDCapPRO Survey Accessed' }).first()).toContainText(`Record ${record}`);
        await expect(rows.filter({ hasText: "favorite_color = 'logged-in-browser'" })).toContainText(new RegExp(`Update record\\s*${record}`));
        await expect(userCell('[survey respondent]')).toHaveCount(0);
        await snap(adminPage, 'logging page');
    });
});

test.describe('@RCPRO-SURVEY-USERNAME', () => {
    test('the field holds the participant username, read-only and grey', async ({ participantPage: page, snap }) => {
        await loginOnSurvey(page, project.surveyUrl, alpha);
        const field = page.locator('input[name="survey_username"]');

        await expect(field).toHaveValue(alpha.username);
        await expect(field).toHaveAttribute('readonly', '');
        await expect(field).not.toBeEditable();
        await expect(field).toHaveCSS('background-color', GREY);
        await snap(page, 'username field');

        const saved = await completeForm1(page, project);
        expect(saved.survey_username).toBe(alpha.username);
    });

    test('a value changed in the browser is replaced by the participant username on the server', async ({ participantPage: page, snap }) => {
        await loginOnSurvey(page, project.surveyUrl, alpha);
        const field = page.locator('input[name="survey_username"]');
        await expect(field).toHaveValue(alpha.username);
        await field.evaluate((input, value) => {
            input.removeAttribute('readonly');
            /** @type {HTMLInputElement} */ (input).value = value;
        }, bravo.username);
        await expect(field).toHaveValue(bravo.username);
        await snap(page, 'tampered value');

        const saved = await completeForm1(page, project);
        expect(saved.survey_username).toBe(alpha.username);
    });

    test('the field on the multi-page form_2 is filled and protected too', async ({ participantPage: page, snap }) => {
        const { record, link } = await newRecordLink(project, 'form_2');
        await loginOnSurvey(page, link, bravo);
        const field = page.locator('input[name="fu_username"]');

        await expect(field).toHaveValue(bravo.username);
        await expect(field).toHaveAttribute('readonly', '');
        await expect(field).toHaveCSS('background-color', GREY);
        await field.evaluate((input) => {
            input.removeAttribute('readonly');
            /** @type {HTMLInputElement} */ (input).value = 'someone-else';
        });
        await snap(page, 'tampered value on form_2');
        await page.locator('input[name="fu_mood"]').fill('calm');
        await page.locator('button[name="submit-btn-saverecord"]').click();
        await expect(page.locator('input[name="fu_notes"]')).toBeVisible();

        const [saved] = await project.api.exportRecords({ records: record });
        expect(saved.fu_username).toBe(bravo.username);
        expect(saved.fu_mood).toBe('calm');
    });
});

test.describe('multi-page survey and Save & Return', () => {
    test('a participant completes the two pages of form_2', async ({ participantPage: page, snap }) => {
        const { record, link } = await newRecordLink(project, 'form_2');
        await loginOnSurvey(page, link, alpha);
        await expect(page.locator('input[name="fu_username"]')).toHaveValue(alpha.username);
        await page.locator('input[name="fu_mood"]').fill('cheerful');
        await snap(page, 'page 1');
        await page.getByRole('button', { name: 'Next Page >>' }).click();

        await expect(page.locator('input[name="fu_notes"]')).toBeVisible();
        await page.locator('input[name="fu_notes"]').fill('all good');
        await snap(page, 'page 2');
        await page.getByRole('button', { name: 'Submit' }).click();
        await expect(page.getByText('Thank you for taking the survey.')).toBeVisible();
        await snap(page, 'completed');

        const [saved] = await project.api.exportRecords({ records: record });
        expect(saved).toMatchObject({ fu_username: alpha.username, fu_mood: 'cheerful', fu_notes: 'all good', form_2_complete: '2' });
        const log = await expectDataAttributedTo(project, record, alpha);
        // One "Survey Accessed" entry per survey page shown
        const accessed = log.filter((entry) => entry.action.startsWith('REDCapPRO Survey Accessed'));
        expect(accessed.length).toBeGreaterThanOrEqual(2);
        expect(accessed.every((entry) => entry.username === alpha.username && entry.details.includes('Instrument: form_2'))).toBe(true);
    });

    test('Save & Return Later, then returning with the code in the same browser, finishes the response', async ({ participantPage: page, snap }) => {
        const { record, link } = await newRecordLink(project, 'form_2');
        await loginOnSurvey(page, link, alpha);
        await page.locator('input[name="fu_mood"]').fill('tired');
        await page.getByRole('button', { name: 'Next Page >>' }).click();
        await page.locator('input[name="fu_notes"]').fill('to be continued');
        await page.getByRole('button', { name: 'Save & Return Later' }).click();
        await expect(page.getByText('Your survey responses were saved!')).toBeVisible();
        const code = await page.locator('#survey-return-code').inputValue();
        expect(code).toMatch(/^\w{6,}$/);
        await snap(page, 'return code');

        await page.goto(link);
        await page.locator('input[name="__code"]').fill(code);
        await snap(page, 'entering the return code');
        await page.getByRole('button', { name: 'Submit' }).click();
        // REDCap reopens the page on which Save & Return Later was clicked
        await expect(page.locator('input[name="fu_notes"]')).toHaveValue('to be continued');
        await snap(page, 'back on page 2');
        await page.getByRole('button', { name: '<< Previous Page' }).click();
        await expect(page.locator('input[name="fu_mood"]')).toHaveValue('tired');
        await expect(page.locator('input[name="fu_username"]')).toHaveValue(alpha.username);
        await page.getByRole('button', { name: 'Next Page >>' }).click();
        await page.locator('input[name="fu_notes"]').fill('finished later');
        await page.getByRole('button', { name: 'Submit' }).click();
        await expect(page.getByText('Thank you for taking the survey.')).toBeVisible();
        await snap(page, 'completed');

        const [saved] = await project.api.exportRecords({ records: record });
        expect(saved).toMatchObject({ fu_username: alpha.username, fu_mood: 'tired', fu_notes: 'finished later', form_2_complete: '2' });
        await expectDataAttributedTo(project, record, alpha);
    });

    test('returning with the code in a new browser asks for a login, then for the code once, and continues the response', async ({ participantPage: page, newParticipantPage, snap }) => {
        const { record, link } = await newRecordLink(project, 'form_2');
        await loginOnSurvey(page, link, bravo);
        await page.locator('input[name="fu_mood"]').fill('restless');
        await page.getByRole('button', { name: 'Save & Return Later' }).click();
        await expect(page.getByText('Your survey responses were saved!')).toBeVisible();
        const code = await page.locator('#survey-return-code').inputValue();

        const later = await newParticipantPage();
        await later.goto(link);
        // Issue #138: the login comes before REDCap's return-code prompt, so the code is asked for
        // only once. It used to be asked for before the login and again after it.
        await expect(later).toHaveURL(/page=src%2Flogin/);
        await snap(later, 'login before the return code');
        await submitLogin(later, bravo.username, /** @type {string} */ (bravo.password));
        await later.locator('input[name="__code"]').fill(code);
        await snap(later, 'return code after the login');
        await later.getByRole('button', { name: 'Submit' }).click();
        await expect(later.locator('input[name="fu_mood"]')).toHaveValue('restless');
        await expect(later.locator('input[name="fu_username"]')).toHaveValue(bravo.username);
        await snap(later, 'answers restored');
        await later.getByRole('button', { name: 'Next Page >>' }).click();
        await later.locator('input[name="fu_notes"]').fill('done on another device');
        await later.getByRole('button', { name: 'Submit' }).click();
        await expect(later.getByText('Thank you for taking the survey.')).toBeVisible();

        const [saved] = await project.api.exportRecords({ records: record });
        expect(saved).toMatchObject({ fu_username: bravo.username, fu_mood: 'restless', fu_notes: 'done on another device', form_2_complete: '2' });
        await expectDataAttributedTo(project, record, bravo);
    });
});

test.describe('the participant session', () => {
    test('a participant stays logged in from one survey to the next', async ({ participantPage: page, snap }) => {
        await loginOnSurvey(page, project.surveyUrl, alpha);
        await completeForm1(page, project);
        await snap(page, 'first survey completed');

        const { record, link } = await newRecordLink(project, 'form_2');
        await page.goto(link);
        await expect(page).toHaveURL(link);
        await expect(page.locator('input[name="fu_username"]')).toHaveValue(alpha.username);
        await snap(page, 'second survey without a login');
        await page.locator('input[name="fu_mood"]').fill('still here');
        await page.getByRole('button', { name: 'Next Page >>' }).click();
        await expect(page.locator('input[name="fu_notes"]')).toBeVisible();
        await expectDataAttributedTo(project, record, alpha);
    });

    test('a participant-specific link does not make the next public survey change that record', async ({ participantPage: page }) => {
        const { record, link } = await newRecordLink(project, 'form_1');
        await loginOnSurvey(page, link, alpha);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(alpha.username);

        await page.goto(project.surveyUrl);
        const saved = await completeForm1(page, project);
        expect(saved.record_id).not.toBe(record);
        const [untouched] = await project.api.exportRecords({ records: record });
        expect(untouched.favorite_color).toBe('');
    });

    test('two participants in two browsers at the same time each get their own attribution', async ({ participantPage: first, newParticipantPage, snap }) => {
        const second = await newParticipantPage();
        await loginOnSurvey(first, project.surveyUrl, alpha);
        await loginOnSurvey(second, project.surveyUrl, bravo);
        await expect(first.locator('input[name="survey_username"]')).toHaveValue(alpha.username);
        await expect(second.locator('input[name="survey_username"]')).toHaveValue(bravo.username);
        await snap(first, 'first participant');
        await snap(second, 'second participant');

        // Submit in the opposite order to the logins
        const fromSecond = await completeForm1(second, project);
        const fromFirst = await completeForm1(first, project);

        expect(fromFirst.survey_username).toBe(alpha.username);
        expect(fromSecond.survey_username).toBe(bravo.username);
        await expectDataAttributedTo(project, fromFirst.record_id, alpha);
        await expectDataAttributedTo(project, fromSecond.record_id, bravo);
    });

    test('a participant enrolled in two projects is already logged in for the second one', async ({ participantPage: page, snap }) => {
        await loginOnSurvey(page, project.surveyUrl, alpha);
        await page.goto(otherProject.surveyUrl);

        await expect(page).toHaveURL(otherProject.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(alpha.username);
        await snap(page, 'second project without a login');
        const saved = await completeForm1(page, otherProject);
        expect(saved.survey_username).toBe(alpha.username);
        await expectDataAttributedTo(otherProject, saved.record_id, alpha);
    });

    test('a logged-in participant who is not enrolled in the other project is refused there', async ({ participantPage: page, snap }) => {
        await loginOnSurvey(page, project.surveyUrl, bravo);
        await page.goto(otherProject.surveyUrl);

        await expect(page.locator('h2.title')).toHaveText(NOT_ENROLLED.title);
        await expect(page.getByText(NOT_ENROLLED.message)).toBeVisible();
        await expect(page.locator('#questiontable')).toHaveCount(0);
        await snap(page, 'not enrolled in the second project');
    });
});

test.describe('without a REDCap-PRO session', () => {
    // REDCap saves a survey submission before redcap_survey_page_top runs, so the module
    // checks submissions separately (GHSA-p8qr-xqwp-5fjp)
    test('a survey submission without a login saves nothing', async ({ browser }) => {
        const context = await browser.newContext();
        try {
            const color = unique('anonymous');
            await context.request.post(project.surveyUrl, {
                form: {
                    favorite_color: color,
                    survey_username: 'not-a-participant',
                    form_1_complete: '2',
                    __page__: '1',
                    'submit-action': 'submit-btn-saverecord',
                },
                maxRedirects: 0,
            });
            const records = await project.api.exportRecords();
            expect(records.some((r) => r.favorite_color === color)).toBe(false);
        } finally {
            await context.close();
        }
    });

    test('a submission after the participant logged out in another tab saves nothing and asks for the login', async ({ participantPage: page, snap }) => {
        await loginOnSurvey(page, project.surveyUrl, alpha);
        const color = unique('after-logout');
        await page.locator('input[name="favorite_color"]').fill(color);
        // The page's session check (src/rcpro_base.js) would leave the survey within a second of
        // the logout, racing the click below. This test is about what the server does with the
        // submission, so the check is stopped from leaving the page.
        await page.evaluate(() => { /** @type {any} */ (window).rcpro.logout = () => {}; });

        const other = await page.context().newPage();
        await other.goto(moduleUrl('src/logout', { pid: project.pid, noAuth: true, params: { cancelPopup: 'true' } }));
        await expect(other.locator('h2.title')).toHaveText('Logged Out');
        await other.close();

        await page.getByRole('button', { name: 'Submit' }).click();
        await expect(page).toHaveURL(/page=src%2Flogin/);
        await snap(page, 'login after the refused submission');
        const records = await project.api.exportRecords();
        expect(records.some((r) => r.favorite_color === color)).toBe(false);

        // The login leads back to the survey
        await submitLogin(page, alpha.username, /** @type {string} */ (alpha.password));
        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(alpha.username);
    });

    test('a participant logged in for another project cannot submit a survey of a project they are not enrolled in', async ({ participantPage: page }) => {
        // bravo is enrolled in `project` only
        await loginOnSurvey(page, project.surveyUrl, bravo);
        const color = unique('wrong-project');
        const response = await page.context().request.post(otherProject.surveyUrl, {
            form: {
                favorite_color: color,
                survey_username: bravo.username,
                form_1_complete: '2',
                __page__: '1',
                'submit-action': 'submit-btn-saverecord',
            },
            maxRedirects: 0,
        });
        // Answered with the Not Enrolled page, like the survey page itself
        expect(await response.text()).toContain(NOT_ENROLLED.message);
        const records = await otherProject.api.exportRecords();
        expect(records.some((r) => r.favorite_color === color)).toBe(false);
    });

    test('a survey submission sent to the survey script inside the REDCap version directory saves nothing', async ({ browser }) => {
        const context = await browser.newContext();
        try {
            const hash = new URL(project.surveyUrl).searchParams.get('s');
            const color = unique('version-dir');
            const form = {
                favorite_color: color,
                survey_username: 'not-a-participant',
                form_1_complete: '2',
                __page__: '1',
                'submit-action': 'submit-btn-saverecord',
            };
            // Two forms of the URL that REDCap's own check against calls inside the version directory lets through
            await context.request.post(versionUrl(`Surveys/index.php?s=${hash}&x=/y`), { form, maxRedirects: 0 });
            await context.request.post(versionUrl(`Surveys/index.php/?s=${hash}`), { form, maxRedirects: 0 });
            const records = await project.api.exportRecords();
            expect(records.some((r) => r.favorite_color === color)).toBe(false);
        } finally {
            await context.close();
        }
    });
});

test.describe('the sq parameter on REDCap pages', () => {
    // Only the survey endpoint treats sq as a survey queue request (GHSA-3949-2p2w-5jx2)
    test('a project page with sq in its URL keeps the REDCap user logged in', async ({ browser }) => {
        // A REDCap session of its own, so the saved administrator login is not touched
        const context = await browser.newContext();
        try {
            const page = await context.newPage();
            await login(page, config.users.admin.username, config.users.admin.password);
            for (const path of [`index.php?pid=${project.pid}&sq=x`, `ProjectSetup/index.php?pid=${project.pid}&sq=x`]) {
                await page.goto(versionUrl(path));
                // The module page in the URL is encoded: page=src%2Flogin
                await expect(page, path).not.toHaveURL(/src(%2F|\/)login/);
                await expect(page.locator('#username-reference, a[href*="logout=1"]').first(), path).toBeAttached();
            }
            await page.goto(versionUrl(`index.php?pid=${project.pid}`));
            await expect(page.locator('#login_btn')).toHaveCount(0);
            await expect(page.locator('#username-reference, a[href*="logout=1"]').first()).toBeAttached();
        } finally {
            await context.close();
        }
    });
});

test.describe('survey queue', () => {
    // The survey queue lists the record's surveys, so it needs the same checks as a survey page,
    // also for requests for the queue without the page (GHSA-p2h9-f9p5-h65p)

    /** @type {TestProject} a REDCap-PRO project with the survey queue on; alpha is enrolled without a DAG */
    let queueProject;
    /** @type {Participant} enrolled in DAG 1 of `queueProject` only */
    let charlie;

    /** Header of a request for the survey queue without the page */
    const AJAX = { 'X-Requested-With': 'XMLHttpRequest' };

    test.beforeAll(async ({ browser }) => {
        test.setTimeout(180000);
        await asAdmin(browser, async (adminPage) => {
            queueProject = await createTestProject(adminPage, { title: 'Survey access, survey queue', surveyQueue: true });
            await saveModuleSettings(adminPage, queueProject.pid, CONTACT);
            await enrollParticipant(adminPage, queueProject.pid, alpha.email);
            charlie = await createParticipant(adminPage, queueProject.pid, { firstName: 'Charlie', dag: 'DAG 1' });
        });
    });

    /**
     * Create a record of `queueProject` through the API and return its survey queue link.
     * @param {string} [dag] unique name of the DAG the record belongs to
     */
    async function newQueueLink(dag) {
        const record = unique('rec');
        await queueProject.api.importRecords([{ record_id: record, ...(dag ? { redcap_data_access_group: dag } : {}) }]);
        return (await queueProject.api.surveyQueueLink(record)).trim();
    }

    test('the survey queue link sends the participant to the login page and back to the queue', async ({ participantPage: page, snap }) => {
        const link = await newQueueLink();
        await page.goto(link);
        await expect(page).toHaveURL(/page=src%2Flogin/);
        await expect(page.locator('h2.title')).toHaveText('Login');
        await expect(page.locator('#table-survey_queue')).toHaveCount(0);
        await snap(page, 'login instead of the survey queue');

        await submitLogin(page, alpha.username, /** @type {string} */ (alpha.password));
        await expect(page).toHaveURL(link);
        await expect(page.locator('#table-survey_queue')).toContainText('Form 1');
        // The module's scripts are still added to the queue page
        await expect.poll(() => page.evaluate(() => typeof /** @type {any} */ (window).rcpro?.module)).toBe('object');
        await snap(page, 'survey queue after login');

        // The queue alone, as REDCap sends it to the page's own requests
        const response = await page.context().request.get(link, { headers: AJAX, maxRedirects: 0 });
        expect(response.status()).toBe(200);
        expect(await response.text()).toContain('table-survey_queue');
    });

    test('a request for the survey queue alone without a login gets nothing', async ({ browser }) => {
        const link = await newQueueLink();
        const context = await browser.newContext();
        try {
            const response = await context.request.get(link, { headers: AJAX, maxRedirects: 0 });
            expect(response.status()).toBe(403);
            expect(await response.text()).not.toContain('table-survey_queue');

            // Nor may the queue link be emailed from there
            const email = await context.request.post(link, { headers: AJAX, form: { to: uniqueEmail('queue-link'), lang: '' }, maxRedirects: 0 });
            expect(email.status()).toBe(403);
            expect(await email.text()).not.toBe('1');

            // The module's own AJAX endpoint, which carries the queue hash on the queue page, is left
            // to the External Modules framework
            const ajax = await context.request.get(`${link}&__passthru=ExternalModules&prefix=${config.modulePrefix}&ajax=1`, { headers: AJAX, maxRedirects: 0 });
            expect(ajax.status()).not.toBe(403);
            expect(ajax.headers()['content-type']).toContain('application/json');
            expect(await ajax.text()).not.toContain('table-survey_queue');

            // The page itself sends to the login page
            const pageResponse = await context.request.get(link, { maxRedirects: 0 });
            expect(pageResponse.status()).toBe(302);
            expect(pageResponse.headers().location).toContain('page=src%2Flogin');
            expect(await pageResponse.text()).not.toContain('table-survey_queue');
        } finally {
            await context.close();
        }
    });

    test('a participant of another project sees the Not Enrolled page instead of the survey queue', async ({ participantPage: page, adminPage, snap }) => {
        // bravo is enrolled in `project` only
        const link = await newQueueLink();
        await loginOnSurvey(page, project.surveyUrl, bravo);
        await page.goto(link);

        await expect(page).toHaveURL(link);
        await expectRefusal(page, bravo, NOT_ENROLLED);
        await expect(page.locator('#table-survey_queue')).toHaveCount(0);
        await snap(page, 'not enrolled instead of the survey queue');

        const response = await page.context().request.get(link, { headers: AJAX, maxRedirects: 0 });
        expect(response.status()).toBe(403);
        expect(await response.text()).not.toContain('table-survey_queue');

        const rows = await moduleLogRows(adminPage, queueProject.pid, bravo.username, 'Survey queue refused');
        await expect(rows.first()).toBeVisible();
        await snap(adminPage, 'module log');
    });

    // REDCap shows the queue under a completed survey too, without redcap_survey_page_top
    test('a participant of another project does not see the survey queue under a completed survey', async ({ participantPage: page, newParticipantPage, adminPage, snap }) => {
        const record = unique('rec');
        await queueProject.api.importRecords([{ record_id: record }]);
        const link = (await queueProject.api.surveyLink(record, 'form_1')).trim();
        await loginOnSurvey(page, link, alpha);
        await completeForm1(page, queueProject);
        await page.goto(link);
        await expect(page.locator('#table-survey_queue')).toContainText('Form 1');
        await snap(page, 'completed survey with the survey queue');

        // bravo is enrolled in `project` only
        const other = await newParticipantPage();
        await loginOnSurvey(other, link, bravo);
        await expect(other).toHaveURL(link);
        await expectRefusal(other, bravo, NOT_ENROLLED);
        await expect(other.locator('#table-survey_queue')).toHaveCount(0);
        await snap(other, 'not enrolled instead of the completed survey');

        const rows = await moduleLogRows(adminPage, queueProject.pid, surveyHash(link), 'Participant not enrolled');
        await expect(rows.first()).toBeVisible();
    });

    test('a participant in DAG 1 cannot see the survey queue of a record in DAG 2', async ({ participantPage: page, snap }) => {
        const link = await newQueueLink('dag_2');
        await loginOnSurvey(page, link, charlie);

        await expect(page).toHaveURL(link);
        await expectRefusal(page, charlie, WRONG_DAG);
        await expect(page.locator('#table-survey_queue')).toHaveCount(0);
        await snap(page, 'problem with enrollment instead of the survey queue');
    });

    test('a participant in DAG 1 sees the survey queue of a record in DAG 1', async ({ participantPage: page, snap }) => {
        const link = await newQueueLink('dag_1');
        await loginOnSurvey(page, link, charlie);

        await expect(page).toHaveURL(link);
        await expect(page.locator('#table-survey_queue')).toContainText('Form 1');
        await snap(page, 'survey queue in the same DAG');
    });
});
