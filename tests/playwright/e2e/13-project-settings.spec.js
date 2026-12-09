// @ts-check
/**
 * The project Settings page (src/settings.php): who may use it, how it saves, every card
 * and control, the cards that system settings hide, and the visible effect of the contact
 * person and the timeout override. The behaviour behind MFA, self-registration and the
 * Language Manager has its own spec files; here only their controls are saved.
 */
const zlib = require('zlib');
const { test, expect } = require('../fixtures/test');
const {
    createTestProject,
    createParticipant,
    registerParticipant,
    setPassword,
    loginOnSurvey,
    submitLogin,
    ROLE,
    SUBJECT,
    closeSettingsDialog,
} = require('../fixtures/rcpro');
const { moduleUrl, versionUrl, getModuleSettings, saveModuleSettings, csrfToken, asAdmin } = require('../fixtures/redcap');
const { config } = require('../fixtures/config');

/** @typedef {import('@playwright/test').Page} Page */

/** English strings (lang/English.ini) */
const TEXT = {
    heading: 'Settings',
    subtitle: 'Project-level configuration',
    save: 'Save Settings',
    saved: 'Settings saved',
    noPermission: 'You do not have permission to access this page.',
    languagesCard: 'Languages and Translation',
    languageManagerInfo: 'Set the languages that participants can choose from.',
    preventEmailCard: 'Prevent Email Login',
    preventEmailCheckbox: 'Checking this will require that they login using their participant username only.',
    timeoutCard: 'Timeout Time',
    timeoutLabel: 'Enter the number of minutes of inactivity before participant is logged out',
    timeoutErrPositive: 'Timeout time must be a positive number',
    timeoutErrMax: (/** @type {number} */ max) => `Timeout time must be no more than ${max} minutes`,
    mfaCard: 'Multi-Factor Authentication (MFA)',
    mfaCheckbox: 'Checking this will require MFA.',
    appCheckbox: 'Allow MFA Authenticator App',
    apiCard: 'API',
    apiCheckbox: 'Checking this will allow users to use the API.',
    selfRegCard: 'Participant Self-Registration',
    selfRegCheckbox: 'Allow Participant Self-Registration',
    autoEnrollCheckbox: 'Auto-Enroll Upon Self-Registration',
    autoEnrollEmail: 'Email address to notify when new participants are auto-enrolled',
    logoCard: 'Header Logo',
    logoClear: 'Remove custom logo and restore the default',
    logoTypeErr: 'Invalid file type. Please upload a JPG, PNG, GIF, SVG, or WebP image.',
    logoSizeErr: 'Image file is too large. Maximum allowed size is 2 MB.',
    contactCard: 'Primary Contact Person',
    emailErr: 'Invalid email format',
    contactUs: 'Please contact your study coordinator',
    notEnrolledTitle: 'Not Enrolled',
    notEnrolledMessage: 'You are not currently enrolled in this study.',
    loginUsernameOrEmail: 'Username or Email Address',
    loginUsernameOnly: 'Username',
    invalidLogin: 'Invalid username or password.',
    configOnlyOnPages: 'REDCapPRO project settings can only be changed on the REDCapPRO Settings and Study Staff pages.',
    importOnlyAdmin: 'REDCapPRO settings can only be imported by a REDCap administrator.',
};

/** System-wide settings that tests in this file change, and their value during this file */
const BASELINE = {
    'prevent-email-login-system': false,
    'allow-project-timeout-time-override': false,
    'timeout-time': '',
    'timeout-time-maximum': '',
    'mfa-system': false,
    'mfa-authenticator-app-system': false,
    'mfa-require-admin': false,
    'api-enabled-system': false,
    'api-require-admin': false,
    'allow-self-registration-system': false,
    'allow-auto-enroll-upon-self-registration-system': false,
    'self-registration-require-admin': false,
    'allow-custom-logo-system': false,
    'allow-project-language-manager': false,
};

/** A 1x1 transparent PNG */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

/** @type {import('../fixtures/rcpro').TestProject} */
let project;
/** @type {Record<string, any>} */
let originalSystemSettings;

test.beforeAll(async ({ browser }) => {
    await asAdmin(browser, async (adminPage) => {
        const saved = await getModuleSettings(adminPage, null);
        // An empty value removes a setting again that was not set before
        originalSystemSettings = Object.fromEntries(Object.keys(BASELINE).map((key) => [key, saved[key] ?? '']));
        await saveModuleSettings(adminPage, null, BASELINE);
        project = await createTestProject(adminPage, {
            title: 'Project settings',
            staff: { alice: ROLE.MANAGER, bob: ROLE.USER, carol: ROLE.MONITOR, dan: ROLE.NONE },
            // Design rights give alice the project's External Modules page
            rights: { alice: { design: 1 } },
        });
    });
});

test.afterAll(async ({ browser }) => {
    // Nothing to restore when beforeAll failed before it changed anything
    if (!originalSystemSettings) return;
    await asAdmin(browser, (adminPage) => saveModuleSettings(adminPage, null, originalSystemSettings));
});

/**
 * Change system settings for the duration of `action`, then put the file's baseline back.
 * @param {Page} adminPage
 * @param {Record<string, any>} settings
 * @param {() => Promise<void>} action
 */
async function withSystemSettings(adminPage, settings, action) {
    await saveModuleSettings(adminPage, null, settings);
    try {
        await action();
    } finally {
        const baseline = /** @type {Record<string, any>} */ (BASELINE);
        await saveModuleSettings(adminPage, null, Object.fromEntries(Object.keys(settings).map((key) => [key, baseline[key]])));
    }
}

/**
 * Open the Settings page and wait until its script has revealed the form
 * @param {Page} page
 * @param {number} [pid]
 */
async function openSettings(page, pid = project.pid) {
    await page.goto(moduleUrl('src/settings', { pid }));
    await expect(page.locator('#settings-form')).toBeVisible();
}

/**
 * Click "Save Settings" and wait for the page the POST returns
 * @param {Page} page
 * @param {{ keepDialog?: boolean }} [options] keepDialog: leave the "Settings saved" dialog open
 */
async function saveSettings(page, { keepDialog = false } = {}) {
    await Promise.all([
        page.waitForResponse((response) => response.request().method() === 'POST' && response.url().includes('src%2Fsettings')),
        // By id: the button's text follows the project's language
        page.locator('#rcpro-submit-button').click(),
    ]);
    await page.waitForLoadState('load');
    if (!keepDialog) await closeSettingsDialog(page);
    await expect(page.locator('#settings-form')).toBeVisible();
}

/**
 * Fill a text field and fire the change event that enables the Save button
 * (fill() alone only fires `input`; `change` would wait for the field to lose focus)
 * @param {import('@playwright/test').Locator} input
 * @param {string} value
 */
async function fillField(input, value) {
    await input.fill(value);
    await input.dispatchEvent('change');
}

/**
 * A card of the Settings page, found by its title
 * @param {Page} page
 * @param {string} title
 */
function card(page, title) {
    return page.locator('#settings-form div.card').filter({
        has: page.locator('div.card-header strong').getByText(title, { exact: true }),
    });
}

/**
 * The validation message shown under a field
 * @param {Page} page
 * @param {string} name the field's name attribute
 */
function fieldError(page, name) {
    return page.locator(`[name="${name}"].is-invalid ~ .invalid-feedback`);
}

/**
 * A field of the Primary Contact Person card
 * @param {Page} page
 * @param {'name'|'email'|'phone'} field
 */
function contactInput(page, field) {
    return card(page, TEXT.contactCard).locator(`input[name="pc-${field}"]`);
}

/**
 * Save the contact person on the Settings page
 * @param {Page} page logged in as a manager or administrator
 * @param {{name: string, email: string, phone: string}} contact
 */
async function saveContact(page, contact) {
    await openSettings(page);
    await fillField(contactInput(page, 'name'), contact.name);
    await fillField(contactInput(page, 'email'), contact.email);
    await fillField(contactInput(page, 'phone'), contact.phone);
    await saveSettings(page);
}

/**
 * Add hidden fields to the Settings form, the way a hand-crafted POST would send them
 * @param {Page} page
 * @param {Record<string, string>} fields
 */
async function addHiddenFields(page, fields) {
    await page.locator('#settings-form').evaluate((form, entries) => {
        for (const [name, value] of Object.entries(entries)) {
            const input = document.createElement('input');
            input.type = 'hidden';
            input.name = name;
            input.value = value;
            form.appendChild(input);
        }
    }, fields);
}

/**
 * The login page of the project without a survey to return to
 */
function loginUrl() {
    return moduleUrl('src/login', { pid: project.pid, noAuth: true });
}

/**
 * Log in and wait for the page the login form returns
 * @param {Page} page
 * @param {string} usernameOrEmail
 * @param {string} password
 */
async function attemptLogin(page, usernameOrEmail, password) {
    const answered = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame());
    await submitLogin(page, usernameOrEmail, password);
    await answered;
}

/**
 * The inactivity timeout (minutes) a survey page received from the server
 * @param {Page} page a participant's page that is logged in
 * @param {string} surveyUrl
 */
async function surveyTimeoutMinutes(page, surveyUrl) {
    await page.goto(surveyUrl);
    await expect.poll(() => page.evaluate(() => typeof (/** @type {any} */ (window).rcpro?.timeout_minutes))).toBe('number');
    return page.evaluate(() => /** @type {any} */ (window).rcpro.timeout_minutes);
}

/**
 * A zip archive (no compression) holding the given files
 * @param {Record<string, string>} files path -> content
 */
function zipArchive(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const nameBytes = Buffer.from(name);
        const data = Buffer.from(content);
        const crc = zlib.crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBytes.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, nameBytes, data);
        centrals.push(central, nameBytes);
        offset += local.length + nameBytes.length + data.length;
    }
    const centralSize = centrals.reduce((sum, buffer) => sum + buffer.length, 0);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(files).length, 8);
    end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, ...centrals, end]);
}

test.describe('who may use the Settings page', () => {
    test('a REDCap-PRO manager opens the Settings page from its tab', async ({ userPage, snap }) => {
        const alice = await userPage('alice');
        await alice.goto(moduleUrl('src/home', { pid: project.pid }));
        await alice.getByRole('link', { name: 'Settings', exact: true }).click();
        await expect(alice).toHaveURL(/page=src%2Fsettings/);
        await expect(alice.locator('.settingsContainer h2')).toHaveText(TEXT.heading);
        await expect(alice.getByText(TEXT.subtitle)).toBeVisible();
        await expect(alice.locator('#settings-form')).toBeVisible();
        await snap(alice, 'settings page of a manager');
    });

    test('staff with a lower REDCap-PRO role are sent to the home page instead', async ({ userPage, snap }) => {
        for (const username of ['bob', 'carol']) {
            const page = await userPage(username);
            await page.goto(moduleUrl('src/settings', { pid: project.pid }));
            await expect(page).toHaveURL(/page=src%2Fhome/);
            await expect(page.locator('#settings-form')).toHaveCount(0);
            await snap(page, `${username} sent to home`);
        }
        const dan = await userPage('dan');
        await dan.goto(moduleUrl('src/settings', { pid: project.pid }));
        await expect(dan).toHaveURL(/page=src%2Fhome/);
        await expect(dan.locator('body')).toHaveText(TEXT.noPermission);
        await snap(dan, 'dan without a role');
    });

    test('a settings form posted by a REDCap-PRO user changes nothing', async ({ adminPage, userPage }) => {
        const before = await getModuleSettings(adminPage, project.pid);
        const bob = await userPage('bob');
        await bob.goto(moduleUrl('src/home', { pid: project.pid }));
        const response = await bob.request.post(moduleUrl('src/settings', { pid: project.pid }), {
            form: {
                'reserved-language-project': 'English',
                'prevent-email-login': 'true',
                'pc-name': 'Bob Was Here',
                'pc-email': 'bob@example.org',
                'pc-phone': '555-0000',
                redcap_csrf_token: await csrfToken(bob),
            },
            maxRedirects: 0,
        });
        expect(response.status()).toBe(302);

        const after = await getModuleSettings(adminPage, project.pid);
        expect(after['pc-name']).toEqual(before['pc-name']);
        expect(after['pc-email']).toEqual(before['pc-email']);
        expect(after['prevent-email-login']).toEqual(before['prevent-email-login']);
    });
});

test.describe('saving', () => {
    test('Save stays disabled until something changes, and saved values come back after a reload', async ({ adminPage, snap }) => {
        await openSettings(adminPage);
        const save = adminPage.getByRole('button', { name: TEXT.save });
        await expect(save).toBeDisabled();
        await snap(adminPage, 'settings page unchanged');

        const contact = { name: `Sam O'Neil & Co ${Date.now()}`, email: 'sam.oneil@example.org', phone: '+1 (555) 010-0199 ext. 7' };
        await fillField(contactInput(adminPage, 'name'), contact.name);
        await expect(save).toBeEnabled();
        await fillField(contactInput(adminPage, 'email'), contact.email);
        await fillField(contactInput(adminPage, 'phone'), contact.phone);
        await snap(adminPage, 'contact filled in');
        await saveSettings(adminPage);

        // Open the page again rather than reload it: a reload would send the save again
        await openSettings(adminPage);
        await expect(contactInput(adminPage, 'name')).toHaveValue(contact.name);
        await expect(contactInput(adminPage, 'email')).toHaveValue(contact.email);
        // The phone number is free text: there is no format check
        await expect(contactInput(adminPage, 'phone')).toHaveValue(contact.phone);
        await expect(save).toBeDisabled();
        await snap(adminPage, 'saved values after reload');

        const settings = await getModuleSettings(adminPage, project.pid);
        // Stored HTML-escaped, so that they can go into emails and pages as they are
        expect(settings['pc-name']).toBe(contact.name.replace('&', '&amp;').replace("'", '&#039;'));
        expect(settings['pc-email']).toBe(contact.email);
        expect(settings['pc-phone']).toBe(contact.phone);
    });

    test('saving shows the "Settings saved" dialog', async ({ adminPage }) => {
        await openSettings(adminPage);
        await fillField(contactInput(adminPage, 'phone'), `555-${Date.now() % 10000}`);
        await saveSettings(adminPage, { keepDialog: true });
        await expect(adminPage.locator('.swal2-popup.swal2-icon-success')).toContainText(TEXT.saved);
    });

    test('the page loads without script errors while custom logos are not allowed', async ({ adminPage }) => {
        /** @type {string[]} */
        const errors = [];
        adminPage.on('pageerror', (error) => errors.push(error.message));
        await openSettings(adminPage);
        await adminPage.waitForLoadState('load');
        expect(errors).toEqual([]);
    });

    test('Cancel throws away changes that were not saved', async ({ adminPage, snap }) => {
        await openSettings(adminPage);
        const name = contactInput(adminPage, 'name');
        const saved = await name.inputValue();
        await fillField(name, 'Never Saved');
        await snap(adminPage, 'unsaved change');
        await Promise.all([
            adminPage.waitForEvent('load'),
            adminPage.getByRole('button', { name: 'Cancel' }).click(),
        ]);
        await expect(adminPage.locator('#settings-form')).toBeVisible();
        await expect(name).toHaveValue(saved);
        expect((await getModuleSettings(adminPage, project.pid))['pc-name'] ?? '').not.toBe('Never Saved');
    });

    test('with every system option off only the language, email login and contact cards are shown', async ({ adminPage, userPage, snap }) => {
        const titles = [TEXT.languagesCard, TEXT.preventEmailCard, TEXT.contactCard];
        await openSettings(adminPage);
        await expect(adminPage.locator('#settings-form div.card-header strong')).toHaveText(titles);
        // Administrators always get the Language Manager
        await expect(adminPage.getByText(TEXT.languageManagerInfo)).toBeVisible();
        await snap(adminPage, 'cards for an administrator');

        const alice = await userPage('alice');
        await openSettings(alice);
        await expect(alice.locator('#settings-form div.card-header strong')).toHaveText(titles);
        await expect(alice.getByText(TEXT.languageManagerInfo)).toHaveCount(0);
        await snap(alice, 'cards for a manager');
    });
});

test.describe('Primary Contact Person', () => {
    test('an invalid email address is refused by the browser and by the server, and nothing is saved', async ({ adminPage, snap }) => {
        await openSettings(adminPage);
        const before = await getModuleSettings(adminPage, project.pid);
        const shownName = await contactInput(adminPage, 'name').inputValue();
        await fillField(contactInput(adminPage, 'name'), 'Should Not Be Saved');
        await fillField(contactInput(adminPage, 'email'), 'not-an-email');
        await adminPage.getByRole('button', { name: TEXT.save }).click();
        expect(await contactInput(adminPage, 'email').evaluate((input) => /** @type {HTMLInputElement} */ (input).validity.typeMismatch)).toBe(true);
        await expect(adminPage).toHaveURL(/page=src%2Fsettings/);
        await snap(adminPage, 'browser refuses the address');

        // Past the browser's check, the server refuses it too
        await adminPage.locator('#settings-form').evaluate((form) => { /** @type {HTMLFormElement} */ (form).noValidate = true; });
        await saveSettings(adminPage);
        await expect(fieldError(adminPage, 'pc-email')).toHaveText(TEXT.emailErr);
        await snap(adminPage, 'server refuses the address');

        const after = await getModuleSettings(adminPage, project.pid);
        expect(after['pc-name']).toEqual(before['pc-name']);
        expect(after['pc-email']).toEqual(before['pc-email']);
        await expect(contactInput(adminPage, 'name')).toHaveValue(shownName);
    });

    test('an address with an apostrophe is accepted and shown as typed (#177)', async ({ adminPage }) => {
        const before = await getModuleSettings(adminPage, project.pid);
        await openSettings(adminPage);
        await fillField(contactInput(adminPage, 'email'), "o'brien.contact@example.org");
        await saveSettings(adminPage);
        await expect(fieldError(adminPage, 'pc-email')).toHaveCount(0);
        await expect(contactInput(adminPage, 'email')).toHaveValue("o'brien.contact@example.org");
        await saveModuleSettings(adminPage, project.pid, { 'pc-email': before['pc-email'] ?? '' });
    });

    test('the contact appears in the account email, on the Not Enrolled page and after a login without a survey', async ({ adminPage, participantPage, newParticipantPage, mail, snap }) => {
        const contact = { name: 'Robin Contact', email: 'robin.contact@example.org', phone: '555-0142' };
        await saveContact(adminPage, contact);

        // Registered but not enrolled
        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Nora', lastName: 'Contact' });
        const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
        expect(email.text).toContain(`Name: ${contact.name}`);
        expect(email.text).toContain(`Email: ${contact.email}`);
        expect(email.text).toContain(`Phone: ${contact.phone}`);
        const mailto = decodeURIComponent(email.links.find((href) => href.startsWith('mailto:')) || '');
        expect(mailto).toContain(`mailto:${contact.email}?subject=${SUBJECT.ACCOUNT}&body=`);
        expect(mailto).toContain(`Project ID: ${project.pid}`);
        expect(mailto).toContain(`Project Title: ${project.title}`);

        await setPassword(participantPage, /** @type {string} */ (participant.createPasswordUrl));
        await participantPage.goto(project.surveyUrl);
        await expect(participantPage.locator('h2.title')).toHaveText(TEXT.notEnrolledTitle);
        const message = participantPage.locator('p', { hasText: TEXT.notEnrolledMessage });
        await expect(message).toContainText(TEXT.contactUs);
        await expect(message).toContainText(`Name: ${contact.name}`);
        await expect(message).toContainText(`Phone: ${contact.phone}`);
        const link = message.getByRole('link', { name: contact.email });
        const href = decodeURIComponent(await link.getAttribute('href') || '');
        expect(href).toContain(`mailto:${contact.email}?subject=REDCapPRO - Not Enrolled&body=`);
        expect(href).toContain(`REDCapPRO Username: ${participant.username}`);
        await snap(participantPage, 'not enrolled page with contact');

        const bare = await newParticipantPage();
        await bare.goto(loginUrl());
        await attemptLogin(bare, participant.username, config.participantPassword);
        await expect(bare.locator('body')).toHaveText(
            `${TEXT.contactUs}: Name: ${contact.name} Email: ${contact.email} Phone: ${contact.phone}`,
            { useInnerText: true }
        );
        await expect(bare.getByRole('link', { name: contact.email })).toHaveAttribute('href', /^mailto:robin\.contact@example\.org\?subject=/);
        await snap(bare, 'login without a survey with contact');
    });

    test('without a contact the email and the Not Enrolled page show no contact details', async ({ adminPage, participantPage, mail, snap }) => {
        await saveContact(adminPage, { name: '', email: '', phone: '' });

        const participant = await registerParticipant(adminPage, project.pid, { firstName: 'Nina', lastName: 'Nocontact' });
        const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
        expect(email.text).toContain('If you have any questions, contact a member of the study team.');
        expect(email.text).not.toContain('Name:');
        expect(email.text).not.toContain('Phone:');
        expect(email.links.some((href) => href.startsWith('mailto:'))).toBe(false);

        await setPassword(participantPage, /** @type {string} */ (participant.createPasswordUrl));
        await participantPage.goto(project.surveyUrl);
        await expect(participantPage.locator('h2.title')).toHaveText(TEXT.notEnrolledTitle);
        const message = participantPage.locator('p', { hasText: TEXT.notEnrolledMessage });
        await expect(message).toHaveText(`${TEXT.notEnrolledMessage} ${TEXT.contactUs}`, { useInnerText: true });
        await expect(message.getByRole('link')).toHaveCount(0);
        await snap(participantPage, 'not enrolled page without contact');
    });

    test('after the contact is cleared, a login without a survey shows the plain message', async ({ adminPage, participantPage }) => {
        await saveContact(adminPage, { name: '', email: '', phone: '' });
        const participant = await createParticipant(adminPage, project.pid, { firstName: 'Clara', lastName: 'Cleared' });
        await participantPage.goto(loginUrl());
        await attemptLogin(participantPage, participant.username, config.participantPassword);
        await expect(participantPage.locator('body')).toHaveText(TEXT.contactUs);
    });
});

test.describe('Prevent Email Login', () => {
    test('when checked, participants can log in with their username only', async ({ adminPage, participantPage, newParticipantPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid, { firstName: 'Ursula', lastName: 'Username' });
        const checkbox = card(adminPage, TEXT.preventEmailCard).getByLabel(TEXT.preventEmailCheckbox);
        await openSettings(adminPage);
        await checkbox.check();
        await saveSettings(adminPage);
        try {
            await openSettings(adminPage);
            await expect(checkbox).toBeChecked();
            expect((await getModuleSettings(adminPage, project.pid))['prevent-email-login']).toBe(true);
            await snap(adminPage, 'email login prevented');

            await participantPage.goto(project.surveyUrl);
            await expect(participantPage.locator('form .form-group label').first()).toHaveText(TEXT.loginUsernameOnly);
            await attemptLogin(participantPage, participant.email, config.participantPassword);
            await expect(participantPage.locator('div.alert.alert-danger')).toContainText(TEXT.invalidLogin);
            await snap(participantPage, 'login with email address refused');

            const byUsername = await newParticipantPage();
            await loginOnSurvey(byUsername, project.surveyUrl, participant);
            await expect(byUsername.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        } finally {
            await openSettings(adminPage);
            await checkbox.uncheck();
            await saveSettings(adminPage);
        }
        await expect(checkbox).not.toBeChecked();
        const other = await newParticipantPage();
        await other.goto(project.surveyUrl);
        await expect(other.locator('form .form-group label').first()).toHaveText(TEXT.loginUsernameOrEmail);
    });

    test('the card is not shown while email login is prevented system-wide', async ({ adminPage, snap }) => {
        await withSystemSettings(adminPage, { 'prevent-email-login-system': true }, async () => {
            await openSettings(adminPage);
            await expect(card(adminPage, TEXT.preventEmailCard)).toHaveCount(0);
            await snap(adminPage, 'no Prevent Email Login card');
        });
        await openSettings(adminPage);
        await expect(card(adminPage, TEXT.preventEmailCard)).toBeVisible();
    });

    test('a project\'s own email-login setting survives a save made while the system setting hides it', async ({ adminPage }) => {
        await saveModuleSettings(adminPage, project.pid, { 'prevent-email-login': true });
        await withSystemSettings(adminPage, { 'prevent-email-login-system': true }, async () => {
            await openSettings(adminPage);
            await fillField(contactInput(adminPage, 'phone'), '555-0158');
            await saveSettings(adminPage);
        });
        expect((await getModuleSettings(adminPage, project.pid))['prevent-email-login']).toBe(true);
    });
});

test.describe('Timeout Time', () => {
    const TIMEOUT_SYSTEM = { 'allow-project-timeout-time-override': true, 'timeout-time': '5', 'timeout-time-maximum': '10' };

    test('when the system allows an override, the project timeout is validated and saved', async ({ adminPage, participantPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid, { firstName: 'Dee', lastName: 'Fault' });
        await loginOnSurvey(participantPage, project.surveyUrl, participant);
        /** The project's own timeout, null when it follows the system default */
        const storedTimeout = async () => (await getModuleSettings(adminPage, project.pid))['timeout-time'] ?? null;
        await withSystemSettings(adminPage, TIMEOUT_SYSTEM, async () => {
            await openSettings(adminPage);
            const timeoutCard = card(adminPage, TEXT.timeoutCard);
            const input = timeoutCard.locator('input[name="timeout-time"]');
            await expect(timeoutCard.getByText(TEXT.timeoutLabel)).toBeVisible();
            await expect(timeoutCard).toContainText('Leave this value blank to set to the system default of 5 minutes.');
            await expect(timeoutCard).toContainText('The maximum timeout time allowed on this system is 10 minutes.');
            await snap(adminPage, 'timeout card');

            await fillField(input, '8');
            await saveSettings(adminPage);
            await expect(input).toHaveValue('8');
            expect(await storedTimeout()).toBe(8);

            for (const [value, message] of [['-3', TEXT.timeoutErrPositive], ['0', TEXT.timeoutErrPositive], ['abc', TEXT.timeoutErrPositive], ['11', TEXT.timeoutErrMax(10)]]) {
                await fillField(input, value);
                await saveSettings(adminPage);
                await expect(fieldError(adminPage, 'timeout-time')).toHaveText(message);
                await expect(input).toHaveValue('8');
            }
            await snap(adminPage, 'timeout above the maximum refused');
            expect(await storedTimeout()).toBe(8);

            // Decimals are kept, as on the system settings page. They used to be cut to whole minutes.
            await fillField(input, '6.9');
            await saveSettings(adminPage);
            await expect(input).toHaveValue('6.9');
            expect(await storedTimeout()).toBe(6.9);
            expect(await surveyTimeoutMinutes(participantPage, project.surveyUrl)).toBe(6.9);

            // A stored value above a maximum lowered since is shown, and sending it back unchanged
            // does not stop the rest of the page from saving. A new value above it is still refused.
            await fillField(input, '8');
            await saveSettings(adminPage);
            await saveModuleSettings(adminPage, null, { 'timeout-time-maximum': '6' });
            await openSettings(adminPage);
            await expect(input).toHaveValue('8');
            await fillField(contactInput(adminPage, 'phone'), '555-0186');
            await saveSettings(adminPage, { keepDialog: true });
            await expect(adminPage.locator('.swal2-popup.swal2-icon-success')).toContainText(TEXT.saved);
            await closeSettingsDialog(adminPage);
            expect(await storedTimeout()).toBe(8);
            await fillField(input, '7');
            await saveSettings(adminPage);
            await expect(fieldError(adminPage, 'timeout-time')).toHaveText(TEXT.timeoutErrMax(6));
            expect(await storedTimeout()).toBe(8);
            await saveModuleSettings(adminPage, null, { 'timeout-time-maximum': '10' });
            await openSettings(adminPage);

            // The system value, written in any way, follows the system default too
            await fillField(input, '5.0');
            await saveSettings(adminPage);
            await expect(input).toHaveValue('');
            expect(await storedTimeout()).toBeNull();

            // Blank follows the system default. It used to store the current system timeout as the
            // project's own value, so a later change of the system timeout did not reach the project.
            await fillField(input, '8');
            await saveSettings(adminPage);
            expect(await storedTimeout()).toBe(8);
            await fillField(input, '');
            await saveSettings(adminPage);
            await expect(input).toHaveValue('');
            expect(await storedTimeout()).toBeNull();
        });
        await withSystemSettings(adminPage, { ...TIMEOUT_SYSTEM, 'timeout-time': '7' }, async () => {
            await openSettings(adminPage);
            const timeoutCard = card(adminPage, TEXT.timeoutCard);
            await expect(timeoutCard.locator('input[name="timeout-time"]')).toHaveValue('');
            await expect(timeoutCard).toContainText('Leave this value blank to set to the system default of 7 minutes.');
            expect(await surveyTimeoutMinutes(participantPage, project.surveyUrl)).toBe(7);
        });
    });

    test('a system timeout under a minute does not stop the page from saving', async ({ adminPage }) => {
        await saveModuleSettings(adminPage, project.pid, { 'timeout-time': null });
        await withSystemSettings(adminPage, { 'allow-project-timeout-time-override': true, 'timeout-time': '0.5', 'timeout-time-maximum': '' }, async () => {
            await openSettings(adminPage);
            const timeoutCard = card(adminPage, TEXT.timeoutCard);
            await expect(timeoutCard.locator('input[name="timeout-time"]')).toHaveValue('');
            await expect(timeoutCard).toContainText('Leave this value blank to set to the system default of 0.5 minutes.');
            await fillField(contactInput(adminPage, 'phone'), '555-0105');
            await saveSettings(adminPage, { keepDialog: true });
            await expect(adminPage.locator('.swal2-popup.swal2-icon-success')).toContainText(TEXT.saved);
            await closeSettingsDialog(adminPage);
            const settings = await getModuleSettings(adminPage, project.pid);
            expect(settings['pc-phone']).toBe('555-0105');
            expect(settings['timeout-time'] ?? null).toBeNull();
        });
    });

    test('the survey page receives the project timeout, capped by the system maximum, only while overrides are allowed', async ({ adminPage, participantPage }) => {
        const participant = await createParticipant(adminPage, project.pid, { firstName: 'Tim', lastName: 'Eout' });
        await loginOnSurvey(participantPage, project.surveyUrl, participant);
        await withSystemSettings(adminPage, TIMEOUT_SYSTEM, async () => {
            await saveModuleSettings(adminPage, project.pid, { 'timeout-time': 8 });
            expect(await surveyTimeoutMinutes(participantPage, project.surveyUrl)).toBe(8);

            await saveModuleSettings(adminPage, null, { 'timeout-time-maximum': '6' });
            expect(await surveyTimeoutMinutes(participantPage, project.surveyUrl)).toBe(6);

            await saveModuleSettings(adminPage, null, { 'allow-project-timeout-time-override': false });
            expect(await surveyTimeoutMinutes(participantPage, project.surveyUrl)).toBe(5);
        });
    });
});

test.describe('Multi-Factor Authentication', () => {
    test('the MFA card appears with the system setting, and its switches save', async ({ adminPage, snap }) => {
        await saveModuleSettings(adminPage, project.pid, { mfa: false, 'mfa-authenticator-app': false });
        await withSystemSettings(adminPage, { 'mfa-system': true, 'mfa-authenticator-app-system': false }, async () => {
            await openSettings(adminPage);
            const mfaCard = card(adminPage, TEXT.mfaCard);
            const mfa = mfaCard.getByLabel(TEXT.mfaCheckbox);
            const app = mfaCard.getByLabel(TEXT.appCheckbox);
            await expect(mfa).not.toBeChecked();
            await expect(app).toHaveCount(0);
            await mfa.check();
            await saveSettings(adminPage);
            await expect(mfa).toBeChecked();
            expect(await getModuleSettings(adminPage, project.pid)).toMatchObject({ mfa: true, 'mfa-authenticator-app': false });
            await snap(adminPage, 'MFA on, no authenticator app option');

            await saveModuleSettings(adminPage, null, { 'mfa-authenticator-app-system': true });
            await openSettings(adminPage);
            await expect(app).toBeEnabled();
            await app.check();
            await saveSettings(adminPage);
            await expect(app).toBeChecked();
            expect(await getModuleSettings(adminPage, project.pid)).toMatchObject({ mfa: true, 'mfa-authenticator-app': true });
            await snap(adminPage, 'MFA and authenticator app on');

            // Switching MFA off disables the app option, which is then saved as off too
            await mfa.uncheck();
            await expect(app).toBeDisabled();
            await saveSettings(adminPage);
            await expect(mfa).not.toBeChecked();
            await expect(app).not.toBeChecked();
            expect(await getModuleSettings(adminPage, project.pid)).toMatchObject({ mfa: false, 'mfa-authenticator-app': false });
        });
    });
});

test.describe('API', () => {
    test('the API card appears with the system setting, shows the API URL, and its switch saves', async ({ adminPage, snap }) => {
        await saveModuleSettings(adminPage, project.pid, { api: false });
        await withSystemSettings(adminPage, { 'api-enabled-system': true }, async () => {
            await openSettings(adminPage);
            const apiCard = card(adminPage, TEXT.apiCard);
            await expect(apiCard).toContainText(`The API URL for this system is ${config.redcapUrl}/api/?type=module&prefix=${config.modulePrefix}&page=src%2Fapi&NOAUTH`);
            await expect(apiCard.getByRole('link', { name: 'More information' })).toHaveAttribute('href', 'https://github.com/AndrewPoppe/REDCap-PRO#api');
            const checkbox = apiCard.getByLabel(TEXT.apiCheckbox);
            await checkbox.check();
            await saveSettings(adminPage);
            await expect(checkbox).toBeChecked();
            expect((await getModuleSettings(adminPage, project.pid)).api).toBe(true);
            await snap(adminPage, 'API on');

            await checkbox.uncheck();
            await saveSettings(adminPage);
            await expect(checkbox).not.toBeChecked();
            expect((await getModuleSettings(adminPage, project.pid)).api).toBe(false);
        });
    });
});

test.describe('Participant Self-Registration', () => {
    test('the card appears with the system setting, auto-enrollment only when the system allows it, and the switches save', async ({ adminPage, snap }) => {
        await saveModuleSettings(adminPage, project.pid, { 'allow-self-registration': false, 'auto-enroll-upon-self-registration': false, 'auto-enroll-notification-email': '' });
        await withSystemSettings(adminPage, { 'allow-self-registration-system': true, 'allow-auto-enroll-upon-self-registration-system': false }, async () => {
            await openSettings(adminPage);
            const selfRegCard = card(adminPage, TEXT.selfRegCard);
            const selfReg = selfRegCard.getByLabel(TEXT.selfRegCheckbox);
            const autoEnroll = selfRegCard.getByLabel(TEXT.autoEnrollCheckbox);
            const notify = selfRegCard.locator('#auto-enroll-notification-email');
            await expect(autoEnroll).toHaveCount(0);
            await selfReg.check();
            await saveSettings(adminPage);
            await expect(selfReg).toBeChecked();
            expect((await getModuleSettings(adminPage, project.pid))['allow-self-registration']).toBe(true);
            await snap(adminPage, 'self-registration on');

            await saveModuleSettings(adminPage, null, { 'allow-auto-enroll-upon-self-registration-system': true });
            await openSettings(adminPage);
            await expect(selfRegCard.getByText(TEXT.autoEnrollEmail)).toBeVisible();
            await autoEnroll.check();
            await expect(notify).toBeEnabled();
            await fillField(notify, 'study.team@example.org');
            await saveSettings(adminPage);
            await expect(autoEnroll).toBeChecked();
            await expect(notify).toHaveValue('study.team@example.org');
            expect(await getModuleSettings(adminPage, project.pid)).toMatchObject({
                'allow-self-registration': true,
                'auto-enroll-upon-self-registration': true,
                'auto-enroll-notification-email': 'study.team@example.org',
            });
            await snap(adminPage, 'auto-enrollment on');

            // Switching self-registration off clears and disables the auto-enrollment options;
            // the disabled notification address is not sent and is saved as empty
            await selfReg.uncheck();
            await expect(autoEnroll).not.toBeChecked();
            await expect(autoEnroll).toBeDisabled();
            await expect(notify).toBeDisabled();
            await saveSettings(adminPage);
            expect(await getModuleSettings(adminPage, project.pid)).toMatchObject({
                'allow-self-registration': false,
                'auto-enroll-upon-self-registration': false,
                'auto-enroll-notification-email': '',
            });
        });
    });
});

test.describe('Auto-enroll notification address', () => {
    // GHSA-wwhm-c4qp-596h: FILTER_VALIDATE_EMAIL accepts quoted local parts with markup in them
    const payload = '"><img src=x onerror="window.__rcproXss = 1">"@example.org';

    test('an address with quotes or markup is refused, and a stored one is shown as text', async ({ adminPage, snap }) => {
        await saveModuleSettings(adminPage, project.pid, { 'allow-self-registration': true, 'auto-enroll-upon-self-registration': true, 'auto-enroll-notification-email': '' });
        await withSystemSettings(adminPage, { 'allow-self-registration-system': true, 'allow-auto-enroll-upon-self-registration-system': true }, async () => {
            await openSettings(adminPage);
            const notify = card(adminPage, TEXT.selfRegCard).locator('#auto-enroll-notification-email');
            await adminPage.locator('#settings-form').evaluate((form) => { /** @type {HTMLFormElement} */ (form).noValidate = true; });
            await fillField(notify, payload);
            await saveSettings(adminPage);
            await expect(fieldError(adminPage, 'auto-enroll-notification-email')).toHaveText(TEXT.emailErr);
            expect((await getModuleSettings(adminPage, project.pid))['auto-enroll-notification-email'] ?? '').toBe('');
            await snap(adminPage, 'server refuses the address');

            // A value stored by an earlier version stays inside the input
            await saveModuleSettings(adminPage, project.pid, { 'auto-enroll-notification-email': payload });
            await openSettings(adminPage);
            await expect(notify).toHaveValue(payload);
            await expect(adminPage.locator('#settings-form img[src="x"]')).toHaveCount(0);
            expect(await adminPage.evaluate(() => /** @type {any} */ (window).__rcproXss)).toBeUndefined();
        });
        await saveModuleSettings(adminPage, project.pid, { 'allow-self-registration': false, 'auto-enroll-upon-self-registration': false, 'auto-enroll-notification-email': '' });
    });
});

test.describe('Header Logo', () => {
    test('with custom logos allowed, an uploaded image becomes the participant page logo until it is removed', async ({ adminPage, participantPage, snap }) => {
        await withSystemSettings(adminPage, { 'allow-custom-logo-system': true }, async () => {
            await openSettings(adminPage);
            const logoCard = card(adminPage, TEXT.logoCard);
            const fileInput = logoCard.locator('input[name="project-header-logo-file"]');
            await fileInput.setInputFiles({ name: 'logo.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') });
            await saveSettings(adminPage);
            await expect(fieldError(adminPage, 'project-header-logo-file')).toHaveText(TEXT.logoTypeErr);
            await snap(adminPage, 'text file refused');

            await fileInput.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
            await expect(logoCard.locator('#logo-preview')).toBeVisible();
            await saveSettings(adminPage);
            const dataUri = `data:image/png;base64,${PNG.toString('base64')}`;
            await expect(logoCard.getByRole('img', { name: 'Current Logo' })).toHaveAttribute('src', dataUri);
            await snap(adminPage, 'logo saved');

            await participantPage.goto(loginUrl());
            await expect(participantPage.locator('#rcpro-logo')).toHaveAttribute('src', dataUri);
            await snap(participantPage, 'participant page with the project logo');

            await logoCard.getByLabel(TEXT.logoClear).check();
            await saveSettings(adminPage);
            await expect(logoCard.getByRole('img', { name: 'Current Logo' })).toHaveCount(0);
            await participantPage.reload();
            await expect(participantPage.locator('#rcpro-logo')).toHaveAttribute('src', /RCPro_Logo_Alternate\.svg/);
        });
    });

    test('a logo that PHP refuses as too large is reported, and nothing on the page is saved', async ({ adminPage }) => {
        await withSystemSettings(adminPage, { 'allow-custom-logo-system': true }, async () => {
            await openSettings(adminPage);
            const before = await getModuleSettings(adminPage, project.pid);
            // PHP refuses a file larger than a MAX_FILE_SIZE field sent before it (UPLOAD_ERR_FORM_SIZE)
            // without the module seeing the file, as it does one over upload_max_filesize (UPLOAD_ERR_INI_SIZE)
            await adminPage.locator('#project-header-logo-file').evaluate((fileInput) => {
                const limit = document.createElement('input');
                limit.type = 'hidden';
                limit.name = 'MAX_FILE_SIZE';
                limit.value = '10';
                fileInput.before(limit);
            });
            await card(adminPage, TEXT.logoCard).locator('input[name="project-header-logo-file"]')
                .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
            const phone = `555-${String(Date.now()).slice(-4)}`;
            await fillField(contactInput(adminPage, 'phone'), phone);
            await saveSettings(adminPage, { keepDialog: true });
            await expect(fieldError(adminPage, 'project-header-logo-file')).toHaveText(TEXT.logoSizeErr);
            // It used to be skipped, and the page said "Settings saved"
            await expect(adminPage.locator('.swal2-popup')).toHaveCount(0);
            const after = await getModuleSettings(adminPage, project.pid);
            expect(after['project-header-logo'] ?? null).toBe(before['project-header-logo'] ?? null);
            expect(after['pc-phone']).toBe(before['pc-phone']);
            expect(after['pc-phone']).not.toBe(phone);
        });
    });

    test('with custom logos allowed, a participant page opened without a project shows the default logo', async ({ adminPage, participantPage, snap }) => {
        await withSystemSettings(adminPage, { 'allow-custom-logo-system': true }, async () => {
            // Like the password reset link that the Control Center's Participants page emails
            await participantPage.goto(moduleUrl('src/forgot-password', { noAuth: true }));
            await expect(participantPage.locator('h2.title')).toBeVisible();
            await expect(participantPage.locator('#rcpro-logo')).toHaveAttribute('src', /RCPro_Logo_Alternate\.svg/);
            await snap(participantPage, 'page without a project');
        });
    });
});

test.describe('Languages and Translation', () => {
    test('the default language saves, and the system default is stored as no project choice', async ({ adminPage, snap }) => {
        const select = adminPage.locator('select[name="reserved-language-project"]');
        await openSettings(adminPage);
        await expect(select).toHaveValue('English');
        try {
            await select.selectOption('Deutsch');
            await saveSettings(adminPage);
            await expect(select).toHaveValue('Deutsch');
            expect((await getModuleSettings(adminPage, project.pid))['reserved-language-project']).toBe('Deutsch');
            await snap(adminPage, 'German chosen as the default language');
        } finally {
            await select.selectOption('English');
            await saveSettings(adminPage);
        }
        await expect(select).toHaveValue('English');
        expect((await getModuleSettings(adminPage, project.pid))['reserved-language-project'] ?? null).toBeNull();
    });

    test('managers get the Language Manager only when the system allows it', async ({ adminPage, userPage, snap }) => {
        const alice = await userPage('alice');
        await withSystemSettings(adminPage, { 'allow-project-language-manager': true }, async () => {
            await openSettings(alice);
            await expect(card(alice, TEXT.languagesCard).getByText(TEXT.languageManagerInfo)).toBeVisible();
            await expect(card(alice, TEXT.languagesCard).locator('table')).toBeVisible();
            await snap(alice, 'manager with the Language Manager');
        });
        await openSettings(alice);
        await expect(card(alice, TEXT.languagesCard).locator('table')).toHaveCount(0);
    });
});

test.describe('settings reserved for administrators', () => {
    const ALL_ON = {
        'mfa-system': true,
        'api-enabled-system': true,
        'allow-self-registration-system': true,
        'allow-auto-enroll-upon-self-registration-system': true,
    };
    const REQUIRE_ADMIN = { 'mfa-require-admin': true, 'api-require-admin': true, 'self-registration-require-admin': true };

    test('the "require admin" system settings hide the MFA, API and self-registration cards from managers', async ({ adminPage, userPage, snap }) => {
        const alice = await userPage('alice');
        const titles = [TEXT.mfaCard, TEXT.apiCard, TEXT.selfRegCard];
        await withSystemSettings(adminPage, ALL_ON, async () => {
            await openSettings(alice);
            for (const title of titles) await expect(card(alice, title)).toBeVisible();
            await snap(alice, 'manager sees all cards');

            await withSystemSettings(adminPage, REQUIRE_ADMIN, async () => {
                await openSettings(alice);
                for (const title of titles) await expect(card(alice, title)).toHaveCount(0);
                await snap(alice, 'manager without the admin-only cards');

                await openSettings(adminPage);
                for (const title of titles) await expect(card(adminPage, title)).toBeVisible();
            });
        });
    });

    test('fields of hidden cards added to the form by hand do not take effect', async ({ adminPage, userPage }) => {
        await saveModuleSettings(adminPage, project.pid, {
            mfa: false, 'mfa-authenticator-app': false, api: false,
            'allow-self-registration': false, 'auto-enroll-upon-self-registration': false, 'auto-enroll-notification-email': '',
            'timeout-time': 4,
        });
        const alice = await userPage('alice');
        const phone = `555-${String(Date.now()).slice(-4)}`;
        // The timeout card is hidden for everyone: overrides are not allowed system-wide
        await withSystemSettings(adminPage, { ...ALL_ON, ...REQUIRE_ADMIN }, async () => {
            await openSettings(alice);
            await addHiddenFields(alice, {
                mfa: 'true',
                'mfa-authenticator-app': 'on',
                api: 'true',
                'allow-self-registration': 'on',
                'auto-enroll-upon-self-registration': 'on',
                'auto-enroll-notification-email': 'intruder@example.org',
                'timeout-time': '1',
            });
            await fillField(contactInput(alice, 'phone'), phone);
            await saveSettings(alice);
        });
        const settings = await getModuleSettings(adminPage, project.pid);
        expect(settings).toMatchObject({
            'pc-phone': phone,
            mfa: false,
            'mfa-authenticator-app': false,
            api: false,
            'allow-self-registration': false,
            'auto-enroll-upon-self-registration': false,
            'timeout-time': 4,
        });
        expect(settings['auto-enroll-notification-email'] ?? '').toBe('');
    });
});

test.describe('External Modules project configuration', () => {
    test('a manager with Design rights cannot change or import REDCap-PRO settings through External Modules', async ({ adminPage, userPage, snap }) => {
        const before = await getModuleSettings(adminPage, project.pid);
        const alice = await userPage('alice');
        await alice.goto(versionUrl(`ExternalModules/manager/project.php?pid=${project.pid}`));
        const row = alice.locator(`#external-modules-enabled tr[data-module="${config.modulePrefix}"]`);
        await expect(row).toBeVisible();
        await expect(row.locator('.external-modules-configure-button')).toBeHidden();
        await snap(alice, 'no Configure button for REDCap-PRO');

        const token = await csrfToken(alice);
        const save = await alice.request.post(
            versionUrl(`ExternalModules/manager/ajax/save-settings.php?pid=${project.pid}&moduleDirectoryPrefix=${config.modulePrefix}`),
            { form: { settings: JSON.stringify({ managers: ['alice', 'bob'], 'pc-name': 'Changed Through EM' }), redcap_csrf_token: token } }
        );
        expect(await save.text()).toBe(TEXT.configOnlyOnPages);

        const settingsFile = JSON.stringify([{ key: 'managers', value: ['alice', 'bob'], type: 'array' }]);
        const importResponse = await alice.request.post(versionUrl(`ExternalModules/manager/ajax/import-settings.php?pid=${project.pid}`), {
            multipart: {
                redcap_csrf_token: token,
                file: { name: 'settings.zip', mimeType: 'application/zip', buffer: zipArchive({ [`modules/${config.modulePrefix}/settings.json`]: settingsFile }) },
            },
        });
        expect(await importResponse.json()).toEqual({ message: TEXT.importOnlyAdmin });

        const after = await getModuleSettings(adminPage, project.pid);
        expect(after.managers).toEqual(before.managers);
        expect(after.users).toEqual(before.users);
        expect(after['pc-name']).toEqual(before['pc-name']);
    });
});
