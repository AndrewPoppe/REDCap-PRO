// @ts-check
/**
 * The data-entry action tags @RCPRO-USERNAME, @RCPRO-EMAIL, @RCPRO-FNAME and @RCPRO-LNAME
 * (src/classes/Instrument.php, hook redcap_data_entry_form): on the staff_form instrument the
 * username field becomes a list of the project's enrolled participants, and choosing one fills
 * the email, first and last name fields.
 */
const { test, expect } = require('../fixtures/test');
const { config } = require('../fixtures/config');
const { versionUrl, moduleUrl, asAdmin } = require('../fixtures/redcap');
const { ROLE, unique, createTestProject, registerParticipant, swal } = require('../fixtures/rcpro');

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('../fixtures/rcpro').Participant} Participant */
/** @typedef {import('../fixtures/rcpro').TestProject} TestProject */

const STAFF = {
    manager: config.users.alice.username,
    user: config.users.bob.username,
    monitor: config.users.carol.username,
    /** a Normal User who is in DAG 1 */
    dagUser: config.users.dan.username,
};

/** lang/English.ini action_tag_* */
const TAG_DESCRIPTIONS = {
    '@RCPRO-USERNAME': "This transforms a text field into a dropdown selector. The user can select an enrolled participant and populate the field with that participant's username",
    '@RCPRO-EMAIL': "If @RCPRO-USERNAME is present on the instrument, then when the participant is selected the email field with the @RCPRO-EMAIL tag will be populated with the participant's email address",
    '@RCPRO-FNAME': "If @RCPRO-USERNAME is present on the instrument, then when the participant is selected the text field with the @RCPRO-FNAME tag will be populated with the participant's first name",
    '@RCPRO-LNAME': "If @RCPRO-USERNAME is present on the instrument, then when the participant is selected the text field with the @RCPRO-LNAME tag will be populated with the participant's last name",
};

/** @type {TestProject} */
let project;
/** @type {Participant} */
let inDag1;
/** @type {Participant} */
let inDag2;
/** @type {Participant} */
let unassigned;
/** @type {Participant} registered, never enrolled in the project */
let notEnrolled;
/** @type {Participant} enrolled, then disenrolled */
let disenrolled;

/**
 * Give the @RCPRO-EMAIL field email validation. The module fills an @RCPRO-EMAIL field only when it
 * has email validation (Instrument.php:51-55), which the field in the test project XML does not have.
 * @param {TestProject} target
 */
async function validateStaffEmailField(target) {
    const metadata = await target.api.json({ content: 'metadata' });
    const field = metadata.find((/** @type {any} */ f) => f.field_name === 'staff_email');
    field.text_validation_type_or_show_slider_number = 'email';
    await target.api.text({ content: 'metadata', data: JSON.stringify(metadata) });
}

/**
 * Disenroll a participant on the Manage Participants page
 * @param {Page} adminPage
 * @param {Participant} participant
 */
async function disenroll(adminPage, participant) {
    await adminPage.goto(moduleUrl('src/manage', { pid: project.pid }));
    await adminPage.getByPlaceholder('Search...').fill(participant.username);
    await adminPage.locator('#RCPRO_TABLE tbody tr', { hasText: participant.username }).locator('td').first().click();
    await adminPage.getByRole('button', { name: 'Disenroll', exact: true }).click();
    await swal(adminPage).getByRole('button', { name: 'Disenroll' }).click();
    await expect(swal(adminPage)).toContainText('Successfully disenrolled participant from project.');
}

/**
 * Open the Staff Form of a record (a new record when it does not exist yet)
 * @param {Page} page
 * @param {string} record
 * @param {TestProject} [target]
 */
async function openStaffForm(page, record, target = project) {
    await page.goto(versionUrl(`DataEntry/index.php?pid=${target.pid}&id=${encodeURIComponent(record)}&page=staff_form`));
    await expect(page.locator('#questiontable')).toBeVisible();
}

/** The participant picker the module puts in place of the username field */
function picker(/** @type {Page} */ page) {
    return page.locator('#username_selector + .select2-container');
}

/**
 * Open the picker's list
 * @param {Page} page
 */
async function openPicker(page) {
    await picker(page).locator('.select2-selection').click();
    await expect(page.locator('.select2-results__options')).toBeVisible();
}

/** The entries of the open picker list */
function pickerEntries(/** @type {Page} */ page) {
    return page.locator('.select2-results__option');
}

/**
 * How a participant is listed in the picker
 * @param {Participant} participant
 */
function entryText(participant) {
    return `${participant.username} - ${participant.firstName} ${participant.lastName} - ${participant.email}`;
}

/**
 * Choose a participant in the picker
 * @param {Page} page
 * @param {Participant} participant
 */
async function choose(page, participant) {
    await openPicker(page);
    await pickerEntries(page).filter({ hasText: participant.username }).click();
    await expect(picker(page).locator('.select2-selection__rendered')).toContainText(entryText(participant));
}

/**
 * The values of the four tagged fields on the form
 * @param {Page} page
 */
function taggedFields(page) {
    return {
        username: page.locator('input[name="staff_username"]'),
        email: page.locator('input[name="staff_email"]'),
        fname: page.locator('input[name="staff_fname"]'),
        lname: page.locator('input[name="staff_lname"]'),
    };
}

/**
 * Save the form with "Save & Exit Form"
 * @param {Page} page
 */
async function saveAndExit(page) {
    // The form has the button at the top and at the bottom
    await page.locator('#submit-btn-saverecord').first().click();
    await expect(page).toHaveURL(/DataEntry\/record_home\.php/);
}

/**
 * The saved values of the Staff Form of a record, from the REDCap API
 * @param {string} record
 * @param {TestProject} [target]
 */
async function savedValues(record, target = project) {
    const [row] = await target.api.exportRecords({ records: record, fields: 'record_id,staff_username,staff_email,staff_fname,staff_lname' });
    return { username: row.staff_username, email: row.staff_email, fname: row.staff_fname, lname: row.staff_lname };
}

test.beforeAll(async ({ browser }) => {
    test.setTimeout(300000);
    await asAdmin(browser, async (adminPage) => {
        project = await createTestProject(adminPage, {
            title: 'Data entry action tags',
            staff: {
                [STAFF.manager]: ROLE.MANAGER,
                [STAFF.user]: ROLE.USER,
                [STAFF.monitor]: ROLE.MONITOR,
                [STAFF.dagUser]: ROLE.USER,
            },
            userDags: { [STAFF.dagUser]: 'dag_1' },
        });
        await validateStaffEmailField(project);
        inDag1 = await registerParticipant(adminPage, project.pid, { firstName: 'Ada', lastName: `One${unique()}`, enroll: true, dag: 'DAG 1' });
        inDag2 = await registerParticipant(adminPage, project.pid, { firstName: 'Ben', lastName: `Two${unique()}`, enroll: true, dag: 'DAG 2' });
        unassigned = await registerParticipant(adminPage, project.pid, { firstName: 'Cy', lastName: `None${unique()}`, enroll: true, dag: 'Unassigned' });
        notEnrolled = await registerParticipant(adminPage, project.pid, { firstName: 'Dee', lastName: `Out${unique()}` });
        disenrolled = await registerParticipant(adminPage, project.pid, { firstName: 'Eve', lastName: `Gone${unique()}`, enroll: true, dag: 'DAG 1' });
        await disenroll(adminPage, disenrolled);
    });
});

test.describe('the participant picker', () => {
    test('a normal user picks an enrolled participant, the tagged fields are filled, and the record keeps them', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.user);
        const record = unique('rec-');
        await openStaffForm(page, record);
        const fields = taggedFields(page);
        await expect(fields.username).toBeHidden();
        await expect(picker(page)).toBeVisible();
        await snap(page, 'new record with picker');

        await openPicker(page);
        const entries = await pickerEntries(page).allInnerTexts();
        expect(entries).toEqual(expect.arrayContaining([entryText(inDag1), entryText(inDag2), entryText(unassigned)]));
        expect(entries.join('\n')).not.toContain(notEnrolled.username);
        expect(entries.join('\n')).not.toContain(disenrolled.username);
        await snap(page, 'list of enrolled participants');
        await page.keyboard.press('Escape');

        await choose(page, inDag2);
        await expect(fields.username).toHaveValue(inDag2.username);
        await expect(fields.email).toHaveValue(inDag2.email);
        await expect(fields.fname).toHaveValue(inDag2.firstName);
        await expect(fields.lname).toHaveValue(inDag2.lastName);
        await snap(page, 'participant chosen');

        await saveAndExit(page);
        expect(await savedValues(record)).toEqual({
            username: inDag2.username,
            email: inDag2.email,
            fname: inDag2.firstName,
            lname: inDag2.lastName,
        });
    });

    test('a saved record shows its participant in the picker, and clearing the choice empties the fields', async ({ userPage, snap }) => {
        const record = unique('rec-');
        await project.api.importRecords([{
            record_id: record,
            staff_username: unassigned.username,
            staff_email: unassigned.email,
            staff_fname: unassigned.firstName,
            staff_lname: unassigned.lastName,
        }]);
        const page = await userPage(STAFF.manager);

        await openStaffForm(page, record);
        await expect(picker(page).locator('.select2-selection__rendered')).toContainText(entryText(unassigned));
        await snap(page, 'saved participant shown');

        await picker(page).locator('.select2-selection__clear').click();
        // Clearing opens the list again; close it to look at the fields
        await page.keyboard.press('Escape');
        const fields = taggedFields(page);
        await expect(fields.username).toHaveValue('');
        await expect(fields.email).toHaveValue('');
        await expect(fields.fname).toHaveValue('');
        await expect(fields.lname).toHaveValue('');
        await snap(page, 'choice cleared');

        await saveAndExit(page);
        expect(await savedValues(record)).toEqual({ username: '', email: '', fname: '', lname: '' });
    });

    test('a monitor gets the plain username field, and the page holds no participant details', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.monitor);
        await openStaffForm(page, unique('rec-'));

        await expect(taggedFields(page).username).toBeVisible();
        await expect(page.locator('#username_selector')).toHaveCount(0);
        const html = await page.content();
        expect(html).not.toContain(inDag1.email);
        expect(html).not.toContain(inDag1.username);
        await snap(page, 'monitor sees a text field');
    });

    test('a staff user in DAG 1 is offered only the participants enrolled in DAG 1', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.dagUser);
        await openStaffForm(page, unique('rec-'));

        await openPicker(page);
        const entries = await pickerEntries(page).allInnerTexts();
        expect(entries).toContain(entryText(inDag1));
        expect(entries.join('\n')).not.toContain(inDag2.username);
        expect(entries.join('\n')).not.toContain(unassigned.username);
        expect(entries.join('\n')).not.toContain(disenrolled.username);
        await snap(page, 'DAG 1 participants only');
        expect(await page.content()).not.toContain(inDag2.email);
    });
});

test.describe('a project with the instrument as shipped', () => {
    test.describe.configure({ mode: 'serial' });

    /** @type {TestProject} */
    let shipped;

    test.beforeAll(async ({ browser }) => {
        await asAdmin(browser, async (adminPage) => {
            shipped = await createTestProject(adminPage, { title: 'Data entry action tags, no participants' });
        });
    });

    test('with no participant enrolled, the picker has nobody to offer', async ({ adminPage, snap }) => {
        await openStaffForm(adminPage, unique('rec-'), shipped);
        await expect(picker(adminPage)).toBeVisible();
        await openPicker(adminPage);
        await expect(pickerEntries(adminPage).filter({ hasText: / - / })).toHaveCount(0);
        await snap(adminPage, 'empty picker');
    });

    test('an @RCPRO-EMAIL field without email validation is not filled', async ({ adminPage, snap }) => {
        // Instrument.php:51-55 only fills an @RCPRO-EMAIL field that has email validation; the
        // staff_email field of the test project has none. The other fields are filled as usual.
        const participant = await registerParticipant(adminPage, shipped.pid, { firstName: 'Fay', enroll: true, dag: 'Unassigned' });
        const record = unique('rec-');
        await openStaffForm(adminPage, record, shipped);

        await choose(adminPage, participant);
        const fields = taggedFields(adminPage);
        await expect(fields.username).toHaveValue(participant.username);
        await expect(fields.fname).toHaveValue('Fay');
        await expect(fields.lname).toHaveValue(participant.lastName);
        await expect(fields.email).toHaveValue('');
        await snap(adminPage, 'email left empty');
    });
});

test.describe('the action tag list', () => {
    test('REDCap\'s list of action tags describes the four data-entry tags as provided by REDCap-PRO', async ({ adminPage, snap }) => {
        await adminPage.goto(versionUrl(`Design/action_tag_explain.php?pid=${project.pid}`));
        for (const [tag, description] of Object.entries(TAG_DESCRIPTIONS)) {
            const row = adminPage.locator('tr', { has: adminPage.locator('td[data-cell="name"]', { hasText: new RegExp(`^${tag}$`) }) });
            const cell = row.locator('td[data-cell="desc"]');
            await expect(cell, tag).toContainText(description);
            await expect(cell.locator('.module-action-tag'), tag).toContainText('REDCapPRO');
        }
        await adminPage.locator('td[data-cell="name"]', { hasText: '@RCPRO-USERNAME' }).scrollIntoViewIfNeeded();
        await snap(adminPage, 'action tag list');
    });
});

test.describe('participant names that need escaping', () => {
    test('a name with HTML or JavaScript escapes is listed as text and does not run as script', async ({ adminPage, snap }) => {
        // The picker used to be built as HTML inside a JavaScript string literal, where "\u003c"
        // in a name turned into "<" and became markup on the page
        const firstName = '\\u003cimg src=x onerror=window.__rcproInjected=1\\u003e';
        const lastName = `<b>Bold</b> & "Quoted"${unique()}`;
        const participant = await registerParticipant(adminPage, project.pid, { firstName, lastName, enroll: true, dag: 'Unassigned' });
        const record = unique('rec-');

        await openStaffForm(adminPage, record);
        expect(await adminPage.evaluate(() => window.__rcproInjected)).toBeUndefined();
        await openPicker(adminPage);
        await expect(pickerEntries(adminPage).filter({ hasText: participant.username })).toHaveText(entryText(participant));
        await pickerEntries(adminPage).filter({ hasText: participant.username }).click();
        await expect(taggedFields(adminPage).fname).toHaveValue(firstName);
        await expect(taggedFields(adminPage).lname).toHaveValue(lastName);
        await snap(adminPage, 'escaped name chosen');
        expect(await adminPage.evaluate(() => window.__rcproInjected)).toBeUndefined();
    });

    test('a participant with an apostrophe in the name is filled in as written', async ({ adminPage, snap }) => {
        // Issue #128: names are stored HTML-escaped, and the form used to copy the stored value
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Seamus', lastName: `O'Brien${unique()}`, enroll: true, dag: 'Unassigned' });
        const record = unique('rec-');

        await openStaffForm(adminPage, record);
        await choose(adminPage, participant);
        await expect(taggedFields(adminPage).lname).toHaveValue(participant.lastName);
        await snap(adminPage, 'apostrophe in the name');

        await saveAndExit(adminPage);
        expect((await savedValues(record)).lname).toBe(participant.lastName);
    });
});
