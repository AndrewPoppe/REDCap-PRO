// @ts-check
/**
 * System-level configuration: REDCap-PRO in the Control Center module list, the External
 * Modules "Configure" dialog and its validation (REDCapPRO::validateSettings), the effect of
 * a few system settings, enabling and disabling the module on a project, and what a
 * non-admin project user can do with the module through the External Modules pages.
 *
 * Every test that changes a system setting puts the previous value back, even when it fails.
 */
const fs = require('fs');
const path = require('path');
const { test, expect } = require('../fixtures/test');
const { config } = require('../fixtures/config');
const { readZip, writeZip } = require('../fixtures/zip');
const {
    versionUrl,
    moduleUrl,
    csrfToken,
    saveModuleSettings,
    getModuleSettings,
    enableModuleOnProject,
    disableModuleOnProject,
    asAdmin,
} = require('../fixtures/redcap');
const {
    ROLE,
    SUBJECT,
    createTestProject,
    registerParticipant,
    createParticipant,
    loginOnSurvey,
    setStaffRoles,
    unique,
} = require('../fixtures/rcpro');

/** @typedef {import('@playwright/test').Page} Page */

const MODULE_DIR = path.join(__dirname, '..', '..', '..');
const MODULE_CONFIG = JSON.parse(fs.readFileSync(path.join(MODULE_DIR, 'config.json'), 'utf8'));

/** @type {Record<string, string>} lang/English.ini, key -> string */
const EN = {};
for (const match of fs.readFileSync(path.join(MODULE_DIR, 'lang', 'English.ini'), 'utf8').matchAll(/^\s*([\w.-]+)\s*=\s*"(.*)"\s*$/gm)) {
    EN[match[1]] = match[2];
}

/**
 * The visible title of a Configure-dialog label: the setting labels are HTML whose first
 * <strong> holds the title, e.g. "Email From Address"
 * @param {string} langKey
 */
function settingTitle(langKey) {
    const strong = EN[langKey].match(/<strong>(.*?)<\/strong>/);
    if (!strong) throw new Error(`The label ${langKey} has no <strong> title`);
    return strong[1].replace(/<[^>]+>/g, '');
}

/** Every system setting in config.json, sub-settings included */
const SYSTEM_SETTINGS = MODULE_CONFIG['system-settings'].flatMap((/** @type {any} */ setting) => [setting, ...(setting.sub_settings || [])]);

/** The settings the Configure dialog saves: all of them except the headings */
const SAVED_SETTINGS = SYSTEM_SETTINGS.filter((/** @type {any} */ setting) => setting.type !== 'descriptive').map((/** @type {any} */ setting) => setting.key);

/** Settings hidden by config.json branching logic until the setting they depend on is set */
const BRANCHING_SETTINGS = SYSTEM_SETTINGS.filter((/** @type {any} */ setting) => setting.branchingLogic).map((/** @type {any} */ setting) => setting.key);

/**
 * POST settings to the External Modules save endpoint (what the Configure dialog does) and
 * return the response text. Unlike saveModuleSettings() this does not throw when the module
 * refuses the settings: the refusal message is the response.
 * @param {Page} page logged in to REDCap, with any REDCap page loaded
 * @param {number|null} pid null for system settings
 * @param {Record<string, any>} settings
 */
async function postModuleSettings(page, pid, settings) {
    if (!/\/redcap_v/.test(page.url())) await page.goto(versionUrl('ExternalModules/manager/control_center.php'));
    const response = await page.request.post(
        versionUrl(`ExternalModules/manager/ajax/save-settings.php?pid=${pid ?? ''}&moduleDirectoryPrefix=${config.modulePrefix}`),
        { form: { settings: JSON.stringify(settings), redcap_csrf_token: await csrfToken(page) } }
    );
    return (await response.text()).trim();
}

/** The top-level setting keys a save request touches ("language-code____0" -> "language-code") */
function settingKeys(/** @type {Record<string, any>} */ settings) {
    return [...new Set(Object.keys(settings).map((key) => key.split('____')[0]))];
}

/**
 * The current values of some system settings, in a form that saveModuleSettings() can put
 * back: an empty value removes a setting again that was not set before
 * @param {Page} adminPage
 * @param {string[]} keys
 */
async function snapshotSystemSettings(adminPage, keys) {
    const saved = await getModuleSettings(adminPage, null);
    return Object.fromEntries(keys.map((key) => [key, saved[key] ?? '']));
}

/**
 * Change system settings for the duration of `action`, then put back what was there
 * @param {Page} adminPage
 * @param {Record<string, any>} settings
 * @param {() => Promise<void>} action
 */
async function withSystemSettings(adminPage, settings, action) {
    const original = await snapshotSystemSettings(adminPage, Object.keys(settings));
    await saveModuleSettings(adminPage, null, settings);
    try {
        await action();
    } finally {
        await saveModuleSettings(adminPage, null, original);
    }
}

/**
 * Run `action`, which saves settings through the Configure dialog, and afterwards put back
 * every setting the dialog saves (it saves all of them, also the untouched ones)
 * @param {Page} adminPage
 * @param {() => Promise<void>} action
 */
async function restoringDialogSettings(adminPage, action) {
    const original = await snapshotSystemSettings(adminPage, SAVED_SETTINGS);
    try {
        await action();
    } finally {
        await saveModuleSettings(adminPage, null, original);
    }
}

/** @param {Page} page */
function moduleRow(page) {
    return page.locator(`#external-modules-enabled tr[data-module="${config.modulePrefix}"]`);
}

/**
 * Open Control Center > External Modules > Manage > REDCap-PRO > Configure
 * @param {Page} adminPage
 */
async function openConfigureDialog(adminPage) {
    await adminPage.goto(versionUrl('ExternalModules/manager/control_center.php'));
    await moduleRow(adminPage).locator('button.external-modules-configure-button').click();
    const dialog = adminPage.locator('#external-modules-configure-modal');
    await expect(dialog.locator('tr[field="email-from-address"]')).toBeVisible();
    return dialog;
}

/**
 * Click Save in the Configure dialog when the module is expected to refuse the settings.
 * The External Modules page shows the refusal in a browser alert.
 * @param {import('@playwright/test').Locator} dialog
 * @returns {Promise<string>} the alert's text
 */
async function saveDialogExpectingAlert(dialog) {
    const alertShown = dialog.page().waitForEvent('dialog');
    await dialog.locator('button.save').click();
    const alert = await alertShown;
    const message = alert.message();
    await alert.accept();
    return message;
}

test.describe('Control Center', () => {
    test('REDCap-PRO is listed among the enabled modules with its name, description and documentation link', async ({ adminPage, snap }) => {
        await adminPage.goto(versionUrl('ExternalModules/manager/control_center.php'));
        const row = moduleRow(adminPage);
        await expect(row.locator('.module-name')).toHaveText(EN.module_name);
        await expect(row.locator('.external-modules-description')).toContainText('Patient Reported Outcomes in REDCap');
        await expect(row.locator('.external-modules-description')).toContainText(
            'This module provides a means of identifying and authenticating study participants when collecting survey data.'
        );
        await expect(row.getByRole('link', { name: 'See full documentation here.' }))
            .toHaveAttribute('href', 'https://github.com/AndrewPoppe/REDCap-PRO#readme');
        await expect(row.locator('button.external-modules-configure-button')).toBeVisible();
        await row.scrollIntoViewIfNeeded();
        await snap(adminPage, 'module list');
    });

    test('the Control Center menu has a REDCapPRO link that opens the list of REDCap-PRO projects', async ({ adminPage, snap }) => {
        await adminPage.goto(versionUrl('ControlCenter/index.php'));
        const link = adminPage.locator('.cc_menu_section-external_modules a[data-link-key$="-redcappro"]');
        await expect(link).toHaveText('REDCapPRO');
        await snap(adminPage, 'control center menu');

        await link.click();
        await expect(adminPage).toHaveURL(/page=src%2Fcc_projects/);
        await expect(adminPage.locator('h2').filter({ hasText: EN.cc_projects })).toBeVisible();
        await expect(adminPage.getByText(EN.cc_projects_description)).toBeVisible();
        await expect(adminPage.locator('caption')).toHaveText(EN.cc_projects_table_caption);
        await snap(adminPage, 'REDCap-PRO projects page');
    });
});

test.describe('Configure dialog', () => {
    test('shows every system setting of config.json with its label', async ({ adminPage, snap }) => {
        const dialog = await openConfigureDialog(adminPage);
        for (const setting of SYSTEM_SETTINGS) {
            const row = dialog.locator(`tr[field="${setting.key}"]`).first();
            await expect(row, `row of ${setting.key}`).toContainText(settingTitle(setting.name));
            if (!BRANCHING_SETTINGS.includes(setting.key)) await expect(row, `row of ${setting.key}`).toBeVisible();
        }
        await snap(adminPage, 'configure dialog');

        // The authenticator-app option only appears once MFA is switched on
        const authenticatorRow = dialog.locator('tr[field="mfa-authenticator-app-system"]');
        const mfa = dialog.locator('input[name="mfa-system"]');
        await mfa.setChecked(!(await mfa.isChecked()));
        await expect(authenticatorRow).toBeVisible({ visible: await mfa.isChecked() });
        await authenticatorRow.scrollIntoViewIfNeeded();
        await snap(adminPage, 'MFA switched in the dialog (not saved)');
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).toBeHidden();
    });

    test('a valid change saved in the dialog is kept and shown again when the dialog is reopened', async ({ adminPage, snap }) => {
        const changes = {
            'email-from-address': `rcpro.dialog.${unique()}@example.org`,
            'warning-time': '2',
            'timeout-time': '7',
            'timeout-time-maximum': '20',
            'password-length': '10',
            'login-attempts': '4',
            'lockout-seconds': '120',
        };
        await restoringDialogSettings(adminPage, async () => {
            const dialog = await openConfigureDialog(adminPage);
            for (const [key, value] of Object.entries(changes)) await dialog.locator(`input[name="${key}"]`).fill(value);
            await dialog.locator('input[name="allow-project-timeout-time-override"]').setChecked(true);
            await dialog.locator('tr[field="password-length"]').scrollIntoViewIfNeeded();
            await snap(adminPage, 'changed values before saving');
            // After a successful save the External Modules page reloads itself
            await Promise.all([adminPage.waitForEvent('load'), dialog.locator('button.save').click()]);

            const reopened = await openConfigureDialog(adminPage);
            for (const [key, value] of Object.entries(changes)) await expect(reopened.locator(`input[name="${key}"]`)).toHaveValue(value);
            await expect(reopened.locator('input[name="allow-project-timeout-time-override"]')).toBeChecked();
            await reopened.locator('tr[field="password-length"]').scrollIntoViewIfNeeded();
            await snap(adminPage, 'reopened dialog shows the saved values');

            const saved = await getModuleSettings(adminPage, null);
            for (const [key, value] of Object.entries(changes)) expect(String(saved[key]), key).toBe(value);
            expect(saved['allow-project-timeout-time-override']).toBe(true);
        });
    });

    test('the dialog refuses a warning time of 0 with the module message and saves nothing', async ({ adminPage, snap }) => {
        const before = await getModuleSettings(adminPage, null);
        await restoringDialogSettings(adminPage, async () => {
            const dialog = await openConfigureDialog(adminPage);
            await dialog.locator('input[name="warning-time"]').fill('0');
            await dialog.locator('input[name="email-from-address"]').fill(`rcpro.refused.${unique()}@example.org`);
            await dialog.locator('tr[field="warning-time"]').scrollIntoViewIfNeeded();
            await snap(adminPage, 'warning time 0');
            const message = await saveDialogExpectingAlert(dialog);
            expect(message).toContain('The warning time must be a positive number.');
            await expect(dialog).toBeVisible();
            await snap(adminPage, 'dialog still open after the refusal');

            const after = await getModuleSettings(adminPage, null);
            expect(after['warning-time'] ?? null).toEqual(before['warning-time'] ?? null);
            expect(after['email-from-address'] ?? null).toEqual(before['email-from-address'] ?? null);
        });
    });

    test('the dialog refuses a minimum password length below 8 and saves nothing', async ({ adminPage, snap }) => {
        const before = await getModuleSettings(adminPage, null);
        await restoringDialogSettings(adminPage, async () => {
            const dialog = await openConfigureDialog(adminPage);
            await dialog.locator('input[name="password-length"]').fill('7');
            await snap(adminPage, 'password length 7');
            const message = await saveDialogExpectingAlert(dialog);
            expect(message).toContain('The minimum password length must be a positive integer greater than or equal to 8.');
            await snap(adminPage, 'dialog still open after the refusal');

            const after = await getModuleSettings(adminPage, null);
            expect(after['password-length'] ?? null).toEqual(before['password-length'] ?? null);
        });
    });
});

test.describe('Validation of system settings saved through the External Modules endpoint', () => {
    const RECAPTCHA_BOTH = 'You must enter either a Google Cloud project ID and API key (reCAPTCHA Enterprise) or a secret key (legacy) if you enter a site key.';
    const rules = [
        { name: 'a warning time of 0', settings: { 'warning-time': '0' }, message: 'The warning time must be a positive number.' },
        { name: 'a negative timeout time', settings: { 'timeout-time': '-1' }, message: 'The timeout time must be a positive number.' },
        {
            name: 'a maximum timeout below the timeout',
            settings: { 'timeout-time': '10', 'timeout-time-maximum': '9' },
            message: 'The timeout time maximum must be greater than or equal to the timeout time.',
        },
        {
            name: 'a minimum password length of 7',
            settings: { 'password-length': '7' },
            message: 'The minimum password length must be a positive integer greater than or equal to 8.',
        },
        { name: '0 login attempts', settings: { 'login-attempts': '0' }, message: 'The minimum setting for login attempts is 1.' },
        { name: 'a negative lockout duration', settings: { 'lockout-seconds': '-1' }, message: 'The minimum lockout duration is 0 seconds.' },
        { name: 'a reCAPTCHA site key without any secret', settings: { 'recaptcha-site-key': 'site-key' }, message: RECAPTCHA_BOTH },
        {
            name: 'a reCAPTCHA Enterprise project ID without an API key',
            settings: { 'recaptcha-site-key': 'site-key', 'recaptcha-project-id': 'project-id' },
            message: 'You must enter both a Google Cloud project ID and an API key to use reCAPTCHA Enterprise.',
        },
        {
            name: 'a reCAPTCHA secret key without a site key',
            settings: { 'recaptcha-secret-key': 'secret-key' },
            message: 'You must enter a site key to use reCAPTCHA.',
        },
        {
            name: 'a reCAPTCHA score threshold above 1',
            settings: { 'recaptcha-site-key': 'site-key', 'recaptcha-secret-key': 'secret-key', 'recaptcha-score-threshold': '1.5' },
            message: 'The reCAPTCHA score threshold must be a number between 0 and 1.',
        },
        {
            name: 'two custom languages with the same name',
            settings: {
                'add-language____0': true, 'language-code____0': 'Klingon', 'language-file____0': '', 'language-direction____0': 'ltr', 'language-active____0': false,
                'add-language____1': true, 'language-code____1': 'Klingon', 'language-file____1': '', 'language-direction____1': 'ltr', 'language-active____1': false,
            },
            message: 'Duplicate custom language code: {Klingon}.',
        },
    ];

    for (const rule of rules) {
        test(`${rule.name} is refused with "${rule.message}" and nothing is saved`, async ({ adminPage }) => {
            const keys = settingKeys(rule.settings);
            const before = await snapshotSystemSettings(adminPage, keys);
            const response = await postModuleSettings(adminPage, null, rule.settings);
            try {
                expect(response).toBe(rule.message);
                expect(await snapshotSystemSettings(adminPage, keys)).toEqual(before);
            } finally {
                // Only when the module wrongly accepted the settings: do not leave them behind
                if (response.includes('"success"')) await saveModuleSettings(adminPage, null, before);
            }
        });
    }

    test('a refused save keeps the valid settings of the same request from being saved too', async ({ adminPage }) => {
        const before = await snapshotSystemSettings(adminPage, ['email-from-address', 'login-attempts']);
        const settings = { 'email-from-address': `rcpro.partial.${unique()}@example.org`, 'login-attempts': '0' };
        const response = await postModuleSettings(adminPage, null, settings);
        try {
            expect(response).toBe('The minimum setting for login attempts is 1.');
            expect(await snapshotSystemSettings(adminPage, Object.keys(settings))).toEqual(before);
        } finally {
            if (response.includes('"success"')) await saveModuleSettings(adminPage, null, before);
        }
    });

    test('the smallest allowed values are accepted', async ({ adminPage }) => {
        // A lockout duration of 0 is accepted, although the login code then uses the default of 300 s
        const settings = { 'password-length': '8', 'login-attempts': '1', 'lockout-seconds': '0', 'recaptcha-score-threshold': '0' };
        const before = await snapshotSystemSettings(adminPage, Object.keys(settings));
        try {
            expect(await postModuleSettings(adminPage, null, settings)).toContain('"status":"success"');
            const saved = await getModuleSettings(adminPage, null);
            for (const [key, value] of Object.entries(settings)) expect(String(saved[key]), key).toBe(value);
        } finally {
            await saveModuleSettings(adminPage, null, before);
        }
    });
});

test.describe('Effects of system settings', () => {
    /** @type {import('../fixtures/rcpro').TestProject} */
    let project;

    test.beforeAll(async ({ browser }) => {
        project = await asAdmin(browser, (adminPage) => createTestProject(adminPage, { title: 'System configuration effects' }));
    });

    test('the Email From Address becomes the sender of the module emails', async ({ adminPage, mail, snap }) => {
        const from = `rcpro.sender.${unique()}@example.org`;
        await withSystemSettings(adminPage, { 'email-from-address': from }, async () => {
            const participant = await registerParticipant(adminPage, project.pid);
            await snap(adminPage, 'participant registered');
            const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
            expect(email.from).toBe(from);
        });
    });

    test('the minimum password length is enforced and named on the create-password page', async ({ adminPage, participantPage, snap }) => {
        await withSystemSettings(adminPage, { 'password-length': '12' }, async () => {
            const participant = await registerParticipant(adminPage, project.pid);
            await participantPage.goto(/** @type {string} */ (participant.createPasswordUrl));
            // 10 characters with every required kind of character: only the length is wrong
            await participantPage.locator('input[name="new_password"]').fill('Abcdef1!gh');
            await participantPage.locator('input[name="confirm_password"]').fill('Abcdef1!gh');
            await participantPage.locator('input[type="submit"]').click();
            await expect(participantPage.locator('.invalid-feedback').first()).toContainText(
                'Password should be at least 12 characters in length and should include at least one of each of the following:'
            );
            await snap(participantPage, 'password too short for a 12-character minimum');

            await participantPage.locator('input[name="new_password"]').fill('Abcdef1!ghij');
            await participantPage.locator('input[name="confirm_password"]').fill('Abcdef1!ghij');
            await participantPage.locator('input[type="submit"]').click();
            await expect(participantPage.locator('h2.title')).toHaveText('Password Successfully Set');
            await snap(participantPage, '12-character password accepted');
        });
    });
});

test.describe('Enabling and disabling the module on a project', () => {
    test.describe.configure({ mode: 'serial' });

    /** @type {import('../fixtures/rcpro').TestProject} */
    let project;
    /** @type {import('../fixtures/rcpro').Participant} */
    let participant;

    test.beforeAll(async ({ browser }) => {
        project = await asAdmin(browser, (adminPage) => createTestProject(adminPage, { title: 'Enable and disable', enableModule: false }));
    });

    /** @param {Page} page */
    const menuLink = (page) => page.locator('a[data-link-key$="-redcappro"]');

    test('before the module is enabled, the project has no REDCapPRO link and its survey needs no login', async ({ adminPage, participantPage, snap }) => {
        await adminPage.goto(versionUrl(`ProjectSetup/index.php?pid=${project.pid}`));
        await expect(adminPage.locator('#west')).toBeVisible();
        await expect(menuLink(adminPage)).toHaveCount(0);
        await snap(adminPage, 'project without REDCap-PRO');

        await participantPage.goto(project.surveyUrl);
        await expect(participantPage.locator('input[name="favorite_color"]')).toBeVisible();
        await snap(participantPage, 'survey opens without a login');
    });

    test('enabling the module as an administrator adds the REDCapPRO link, a working Home page, and makes the administrator a manager', async ({ adminPage, snap }) => {
        await enableModuleOnProject(adminPage, project.pid);
        await adminPage.goto(versionUrl(`ProjectSetup/index.php?pid=${project.pid}`));
        await expect(menuLink(adminPage)).toHaveText('REDCapPRO');
        await snap(adminPage, 'project menu with the REDCapPRO link');

        await menuLink(adminPage).click();
        await expect(adminPage).toHaveURL(/page=src%2Fhome/);
        await expect(adminPage.locator('h4').filter({ hasText: EN.project_home_overview })).toBeVisible();
        await snap(adminPage, 'REDCap-PRO home');

        const settings = await getModuleSettings(adminPage, project.pid);
        expect(settings.managers).toContain(config.users.admin.username);

        await adminPage.goto(moduleUrl('src/cc_projects'));
        await adminPage.locator('div.dt-search input').fill(project.title);
        await expect(adminPage.locator('#RCPRO_TABLE tbody tr').filter({ hasText: project.title })).toBeVisible();
        await snap(adminPage, 'project listed in the Control Center');
    });

    test('an enrolled participant has to log in to the survey while the module is enabled', async ({ adminPage, participantPage, snap }) => {
        participant = await createParticipant(adminPage, project.pid);
        await loginOnSurvey(participantPage, project.surveyUrl, participant);
        await expect(participantPage.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(participantPage, 'survey after logging in');
    });

    test('disabling the module removes the REDCapPRO link and the survey no longer asks for a login', async ({ adminPage, participantPage, snap }) => {
        await disableModuleOnProject(adminPage, project.pid);
        await adminPage.goto(versionUrl(`ProjectSetup/index.php?pid=${project.pid}`));
        await expect(adminPage.locator('#west')).toBeVisible();
        await expect(menuLink(adminPage)).toHaveCount(0);
        await snap(adminPage, 'project menu without the link');

        await adminPage.goto(moduleUrl('src/home', { pid: project.pid }));
        await expect(adminPage.locator('body')).toContainText('not currently enabled');

        await participantPage.goto(project.surveyUrl);
        await expect(participantPage).not.toHaveURL(/page=src%2Flogin/);
        await expect(participantPage.locator('input[name="favorite_color"]')).toBeVisible();
        await expect(participantPage.locator('input[name="survey_username"]')).toHaveValue('');
        await snap(participantPage, 'survey without a login');
    });

    test('after re-enabling the module, the participant enrolled before can log in again', async ({ adminPage, participantPage, snap }) => {
        await enableModuleOnProject(adminPage, project.pid);
        await loginOnSurvey(participantPage, project.surveyUrl, participant);
        await expect(participantPage).toHaveURL(project.surveyUrl);
        await expect(participantPage.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(participantPage, 'survey after logging in again');

        await adminPage.goto(moduleUrl('src/manage', { pid: project.pid }));
        await expect(adminPage.getByText(participant.username)).toBeVisible();
        await snap(adminPage, 'participant still enrolled');
    });
});

test.describe('A non-admin project user and the External Modules pages', () => {
    /** @type {import('../fixtures/rcpro').TestProject} */
    let project;
    const alice = config.users.alice.username;

    test.beforeAll(async ({ browser }) => {
        project = await asAdmin(browser, (adminPage) => createTestProject(adminPage, {
            title: 'Non-admin configuration',
            staff: { alice: ROLE.MANAGER },
            rights: { alice: { design: 1 } },
        }));
    });

    test('the project External Modules page lists REDCap-PRO without a Configure button, for the administrator and a manager', async ({ adminPage, userPage, snap }) => {
        await adminPage.goto(versionUrl(`ExternalModules/manager/project.php?pid=${project.pid}`));
        await expect(moduleRow(adminPage).locator('.module-name')).toHaveText(EN.module_name);
        await expect(moduleRow(adminPage).locator('button.external-modules-disable-button')).toBeVisible();
        await expect(moduleRow(adminPage).locator('button.external-modules-configure-button')).toBeHidden();
        await snap(adminPage, 'administrator: project External Modules page');

        // A REDCap-PRO manager with Project Design rights sees the module, but can neither configure nor
        // disable it; REDCap still offers them the settings export and import (refused for REDCap-PRO, see below)
        const alicePage = await userPage(alice);
        await alicePage.goto(versionUrl(`ExternalModules/manager/project.php?pid=${project.pid}`));
        const row = moduleRow(alicePage);
        await expect(row.locator('.module-name')).toHaveText(EN.module_name);
        await expect(row.locator('button.external-modules-configure-button')).toBeHidden();
        await expect(row.locator('button.external-modules-disable-button')).toBeHidden();
        await expect(alicePage.getByRole('button', { name: 'Import Module Settings' })).toBeVisible();
        await snap(alicePage, 'manager: project External Modules page');
    });

    test('a non-admin cannot change REDCap-PRO project settings through the External Modules save endpoint', async ({ adminPage, userPage }) => {
        const alicePage = await userPage(alice);
        await alicePage.goto(versionUrl(`ProjectSetup/index.php?pid=${project.pid}`));
        const response = await postModuleSettings(alicePage, project.pid, { managers: [alice, config.users.dan.username] });
        expect(response).toBe('REDCapPRO project settings can only be changed on the REDCapPRO Settings and Study Staff pages.');

        const settings = await getModuleSettings(adminPage, project.pid);
        expect(settings.managers).not.toContain(config.users.dan.username);
    });

    test('a non-admin cannot import REDCap-PRO project settings, while an administrator can', async ({ adminPage, userPage }) => {
        const bob = config.users.bob.username;
        await adminPage.goto(versionUrl(`ExternalModules/manager/project.php?pid=${project.pid}`));
        const exported = await adminPage.request.post(versionUrl(`ExternalModules/manager/ajax/export-settings.php?pid=${project.pid}`), {
            form: { 'prefixes[]': config.modulePrefix, redcap_csrf_token: await csrfToken(adminPage) },
        });
        expect(await exported.json()).toHaveProperty('downloadUrl');
        const zip = await (await adminPage.request.get(versionUrl(`ExternalModules/manager/ajax/download-exported-settings.php?pid=${project.pid}`))).body();

        // After the export bob becomes a monitor: importing the export would remove him again
        await setStaffRoles(adminPage, project.pid, { [config.users.admin.username]: ROLE.MANAGER, alice: ROLE.MANAGER, bob: ROLE.MONITOR });

        /** @param {Page} page */
        const importZip = async (page) => {
            await page.goto(versionUrl(`ExternalModules/manager/project.php?pid=${project.pid}`));
            const response = await page.request.post(versionUrl(`ExternalModules/manager/ajax/import-settings.php?pid=${project.pid}`), {
                multipart: {
                    file: { name: 'settings.zip', mimeType: 'application/zip', buffer: zip },
                    redcap_csrf_token: await csrfToken(page),
                },
            });
            return response.text();
        };

        const alicePage = await userPage(alice);
        expect(JSON.parse(await importZip(alicePage))).toEqual({ message: 'REDCapPRO settings can only be imported by a REDCap administrator.' });
        expect((await getModuleSettings(adminPage, project.pid)).monitors).toContain(bob);

        await importZip(adminPage);
        expect((await getModuleSettings(adminPage, project.pid)).monitors ?? []).not.toContain(bob);
    });

    // GHSA-3jmf-2fcm-qgj6: entry names that only become modules/<prefix>/ when the zip is extracted
    test('a non-admin cannot import REDCap-PRO project settings by giving the zip entries unusual paths', async ({ adminPage, userPage }) => {
        const bob = config.users.bob.username;
        await adminPage.goto(versionUrl(`ExternalModules/manager/project.php?pid=${project.pid}`));
        const exported = await adminPage.request.post(versionUrl(`ExternalModules/manager/ajax/export-settings.php?pid=${project.pid}`), {
            form: { 'prefixes[]': config.modulePrefix, redcap_csrf_token: await csrfToken(adminPage) },
        });
        expect(await exported.json()).toHaveProperty('downloadUrl');
        const entries = readZip(await (await adminPage.request.get(versionUrl(`ExternalModules/manager/ajax/download-exported-settings.php?pid=${project.pid}`))).body());
        const moduleFolder = `modules/${config.modulePrefix}/`;
        expect(entries.map((entry) => entry.name)).toContain(`${moduleFolder}settings.json`);

        // After the export bob becomes a monitor: importing the export would remove him again
        await setStaffRoles(adminPage, project.pid, { [config.users.admin.username]: ROLE.MANAGER, alice: ROLE.MANAGER, bob: ROLE.MONITOR });

        const alicePage = await userPage(alice);
        await alicePage.goto(versionUrl(`ExternalModules/manager/project.php?pid=${project.pid}`));
        for (const folder of [`modules//${config.modulePrefix}/`, `modules/./${config.modulePrefix}/`, `modules/other_module/../${config.modulePrefix}/`]) {
            const zip = writeZip(entries.map(({ name, data }) => ({ name: name.startsWith(moduleFolder) ? folder + name.slice(moduleFolder.length) : name, data })));
            const response = await alicePage.request.post(versionUrl(`ExternalModules/manager/ajax/import-settings.php?pid=${project.pid}`), {
                multipart: {
                    file: { name: 'settings.zip', mimeType: 'application/zip', buffer: zip },
                    redcap_csrf_token: await csrfToken(alicePage),
                },
            });
            expect(JSON.parse(await response.text()), folder).toEqual({ message: 'REDCapPRO settings can only be imported by a REDCap administrator.' });
            expect((await getModuleSettings(adminPage, project.pid)).monitors, folder).toContain(bob);
        }
    });
});
