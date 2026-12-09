// @ts-check
/**
 * Languages: the built-in translations in lang/, the language chooser on participant pages,
 * the project and system default languages, the emails and survey strings that follow the
 * chosen language, and the custom languages created, imported, exported and deleted in the
 * Language Manager on the project Settings page (src/settings.php, src/classes/Language.php).
 */
const fs = require('fs');
const path = require('path');
const { test, expect } = require('../fixtures/test');
const { createTestProject, createParticipant, uniqueEmail, unique, swal, USERNAME_PATTERN, closeSettingsDialog } = require('../fixtures/rcpro');
const { moduleUrl, versionUrl, getModuleSettings, saveModuleSettings, csrfToken, asAdmin } = require('../fixtures/redcap');
const { config } = require('../fixtures/config');

/** @typedef {import('@playwright/test').Page} Page */

const BUILT_IN = ['Chinese', 'Deutsch', 'English', 'Español', 'Français'];

/**
 * The strings of a language file in lang/, read the way PHP's parse_ini_file reads them
 * (for a key that appears twice the last value wins)
 * @param {string} code
 * @returns {Record<string, string>}
 */
function readLanguageFile(code) {
    const text = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'lang', `${code}.ini`), 'utf8');
    /** @type {Record<string, string>} */
    const strings = {};
    for (const match of text.matchAll(/^\s*([\w.-]+)\s*=\s*"(.*)"\s*$/gm)) strings[match[1]] = match[2];
    return strings;
}

const EN = readLanguageFile('English');
const DE = readLanguageFile('Deutsch');
const FR = readLanguageFile('Français');

/**
 * System settings this file depends on, and their value during this file.
 * Custom logos are allowed, which adds the logo field to the Settings page; the Language
 * Manager test "while custom logos are not allowed" covers the page without it.
 */
const BASELINE = {
    'allow-custom-logo-system': true,
};

/**
 * The repeatable "custom system language" settings. No spec needs one to exist, so they
 * are cleared before this file runs: a run that stopped halfway can leave one behind,
 * pointing at an uploaded file that no longer exists, and every later save of the system
 * settings then fails.
 */
const NO_CUSTOM_SYSTEM_LANGUAGE = Object.fromEntries(
    ['add-language', 'language-code', 'language-file', 'language-direction', 'language-active'].map((key) => [key, ''])
);

/** @type {Record<string, any>} */
let originalSystemSettings;

test.beforeAll(async ({ browser }) => {
    await asAdmin(browser, async (adminPage) => {
        const saved = await getModuleSettings(adminPage, null);
        // An empty value removes a setting again that was not set before
        originalSystemSettings = Object.fromEntries(Object.keys(BASELINE).map((key) => [key, saved[key] ?? '']));
        await saveModuleSettings(adminPage, null, { ...BASELINE, ...NO_CUSTOM_SYSTEM_LANGUAGE });
    });
});

test.afterAll(async ({ browser }) => {
    if (!originalSystemSettings) return;
    await asAdmin(browser, (adminPage) => saveModuleSettings(adminPage, null, originalSystemSettings));
});

/**
 * Create a project for one group of tests
 * @param {import('@playwright/test').Browser} browser
 * @param {string} title
 * @returns {Promise<import('../fixtures/rcpro').TestProject>}
 */
function newProject(browser, title) {
    return asAdmin(browser, (adminPage) => createTestProject(adminPage, { title }));
}

/**
 * Switch the given built-in languages on for a project (and every other built-in off),
 * by writing the project setting the Language Manager keeps them in
 * @param {Page} adminPage
 * @param {number} pid
 * @param {string[]} active
 */
async function setBuiltInLanguages(adminPage, pid, active) {
    const languages = Object.fromEntries(BUILT_IN.map((code) => [code, { code, active: active.includes(code), built_in: true }]));
    await saveModuleSettings(adminPage, pid, { languages: JSON.stringify(languages) });
}

/**
 * The participant login page of a project
 * @param {number} pid
 * @param {string} [language] value of the language parameter
 */
function loginUrl(pid, language) {
    return moduleUrl('src/login', { pid, noAuth: true, params: language ? { language } : {} });
}

/** @param {Page} page */
function languageChoices(page) {
    return page.locator('#languageDropdownMenu a.languageSelect');
}

/**
 * The language codes the chooser offers, sorted
 * @param {Page} page
 */
async function offeredLanguages(page) {
    return (await languageChoices(page).allTextContents()).map((text) => text.trim()).sort();
}

/**
 * Close the SweetAlert message that is shown (the module's messages have no button)
 * by clicking next to it
 * @param {Page} page
 */
async function closeSwal(page) {
    await page.locator('.swal2-container').click({ position: { x: 5, y: 5 } });
    await expect(swal(page)).toHaveCount(0);
}

/**
 * Pick a language in the chooser at the top of a participant or staff page
 * @param {Page} page
 * @param {string} code
 */
async function chooseLanguage(page, code) {
    await page.locator('.langOptions button.dropdown-toggle').click();
    await expect(page.locator('#languageDropdownMenu')).toBeVisible();
    await Promise.all([
        page.waitForURL((url) => url.searchParams.get('language') === code),
        languageChoices(page).filter({ hasText: new RegExp(`^${code}$`) }).click(),
    ]);
}

/**
 * The language cookie REDCap-PRO keeps for a project
 * @param {Page} page
 * @param {number} pid
 */
async function languageCookie(page, pid) {
    const cookies = await page.context().cookies();
    const cookie = cookies.find((candidate) => candidate.name === `REDCapPRO_language_${pid}`);
    return cookie && { ...cookie, value: decodeURIComponent(cookie.value) };
}

/**
 * Expect the participant login page to be shown in a language
 * @param {Page} page
 * @param {Record<string, string>} strings
 */
async function expectLoginPageIn(page, strings) {
    await expect(page.locator('h2.title')).toHaveText(strings.login_title);
    await expect(page.locator('form label').first()).toHaveText(strings.login_username_label2);
    await expect(page.locator('input[type="submit"]')).toHaveValue(strings.login_button_text);
}

/**
 * Open the project Settings page and wait until its script has revealed the form
 * @param {Page} page
 * @param {number} pid
 * @param {string} [language]
 */
async function openSettings(page, pid, language) {
    await page.goto(moduleUrl('src/settings', { pid, params: language ? { language } : {} }));
    await expect(page.locator('#settings-form')).toBeVisible();
}

/**
 * Click "Save Settings" and wait for the page the POST returns
 * @param {Page} page
 */
async function saveSettings(page) {
    await Promise.all([
        page.waitForResponse((response) => response.request().method() === 'POST' && response.url().includes('src%2Fsettings')),
        page.locator('#rcpro-submit-button').click(),
    ]);
    await page.waitForLoadState('load');
    await closeSettingsDialog(page);
    await expect(page.locator('#settings-form')).toBeVisible();
}

/**
 * A row of the Language Manager table
 * @param {Page} page
 * @param {string} code
 */
function languageRow(page, code) {
    return page.locator('#settings-form table tbody tr').filter({ has: page.getByRole('rowheader', { name: code, exact: true }) });
}

/**
 * The language codes listed in the Language Manager, sorted
 * @param {Page} page
 */
async function listedLanguages(page) {
    return (await page.locator('#settings-form table tbody th').allTextContents()).map((text) => text.trim()).sort();
}

/**
 * The project's languages as the module stores them (project setting "languages")
 * @param {Page} adminPage
 * @param {number} pid
 * @returns {Promise<Record<string, {code: string, active?: boolean, built_in?: boolean, direction?: string}>>}
 */
async function storedLanguages(adminPage, pid) {
    return JSON.parse((await getModuleSettings(adminPage, pid)).languages || '{}');
}

/**
 * Create a custom language through the Language Manager's own AJAX actions, for tests whose
 * subject is what happens to an existing language. Leaves the page on the reloaded Settings page.
 * @param {Page} page an administrator's page
 * @param {number} pid
 * @param {string} code
 * @param {Record<string, string>} strings
 * @param {boolean} [active]
 */
async function createLanguage(page, pid, code, strings, active = true) {
    await openSettings(page, pid);
    await page.evaluate(async ({ code, strings, active }) => {
        const module = /** @type {any} */ (window).rcpro_module;
        const result = await module.ajax('setLanguage', { code, strings, direction: 'ltr' });
        if (result.error) throw new Error(result.error);
        if (active) await module.ajax('setLanguageActiveStatus', { languageCode: code, active: true });
    }, { code, strings, active });
    await openSettings(page, pid);
}

/**
 * Open the language editor from "Add Language" > "Manual Entry"
 * @param {Page} page on the Settings page
 */
async function openManualEntry(page) {
    await page.locator('#add-language-btn').click();
    await page.locator('#add-language-manually-btn').click();
    await expect(editor(page)).toBeVisible();
}

/** @param {Page} page */
function editor(page) {
    return page.locator('#createLanguageModal');
}

/**
 * Type a translation into the editor, on the tab its string belongs to
 * @param {Page} page
 * @param {'Participant-Facing'|'Project-Pages'} tab
 * @param {string} key
 * @param {string} value
 */
async function fillTranslation(page, tab, key, value) {
    await page.locator(`#${tab}-tab`).click();
    await editor(page).locator(`input[name="${key}"]`).fill(value);
}

/**
 * Submit the editor and close the success message, after which the page reloads
 * @param {Page} page
 */
async function submitEditor(page) {
    await editor(page).getByRole('button', { name: EN.project_submit }).click();
    await expect(swal(page)).toContainText(EN.project_settings_language_created_success);
    await expect(swal(page).locator('.swal2-title')).toHaveText(EN.project_success);
    await Promise.all([
        page.waitForEvent('load'),
        closeSwal(page),
    ]);
    await expect(page.locator('#settings-form')).toBeVisible();
}

/**
 * Switch a language on or off in the Language Manager and wait until the change is stored
 * @param {Page} page on the Settings page
 * @param {number} pid
 * @param {string} code
 * @param {boolean} active
 */
async function setActiveInManager(page, pid, code, active) {
    await languageRow(page, code).locator('input.languageChoiceActivityCheckbox').setChecked(active);
    await expect.poll(async () => (await storedLanguages(page, pid))[code]?.active).toBe(active);
}

test.describe('Language Manager', () => {
    /** @type {import('../fixtures/rcpro').TestProject} */
    let project;

    test.beforeAll(async ({ browser }) => {
        project = await newProject(browser, 'Languages manager');
    });

    test('lists the five built-in languages, with only the default language English switched on', async ({ adminPage, snap }) => {
        await openSettings(adminPage, project.pid);
        await expect(adminPage.getByText(EN.project_settings_languages_and_translation_info)).toBeVisible();
        expect(await listedLanguages(adminPage)).toEqual(BUILT_IN);

        const select = adminPage.locator('select[name="reserved-language-project"]');
        await expect(select).toHaveValue('English');
        expect((await select.locator('option').allTextContents()).map((text) => text.trim()).sort()).toEqual(BUILT_IN);

        for (const code of BUILT_IN) {
            const row = languageRow(adminPage, code);
            const toggle = row.locator('input.languageChoiceActivityCheckbox');
            if (code === 'English') {
                // The default language is always offered, so it cannot be switched off
                await expect(toggle).toBeChecked();
                await expect(toggle).toBeDisabled();
            } else {
                await expect(toggle).not.toBeChecked();
                await expect(toggle).toBeEnabled();
            }
            await expect(row.locator('button.edit-language-btn')).toBeDisabled();
            await expect(row.locator('button.delete-language-btn')).toBeDisabled();
            await expect(row.locator('button.copy-language-btn')).toBeEnabled();
        }
        await expect(languageRow(adminPage, 'Deutsch').locator(`[data-bs-title="${EN.project_settings_lang_edit_builtin}"]`)).toHaveCount(1);
        await snap(adminPage, 'Language Manager with the built-in languages');
    });

    test('switching a language on offers it to participants at once, and switching it off withdraws it', async ({ adminPage, participantPage, snap }) => {
        await participantPage.goto(loginUrl(project.pid));
        await expectLoginPageIn(participantPage, EN);
        // Only one language is active: no chooser
        await expect(participantPage.locator('.langOptions')).toHaveCount(0);
        await snap(participantPage, 'login page with one language and no chooser');

        await openSettings(adminPage, project.pid);
        await setActiveInManager(adminPage, project.pid, 'Deutsch', true);
        await snap(adminPage, 'German switched on');
        try {
            await participantPage.reload();
            await expect.poll(() => offeredLanguages(participantPage)).toEqual(['Deutsch', 'English']);
            await snap(participantPage, 'login page with a chooser');

            await openSettings(adminPage, project.pid);
            await expect(languageRow(adminPage, 'Deutsch').locator('input.languageChoiceActivityCheckbox')).toBeChecked();
        } finally {
            await setActiveInManager(adminPage, project.pid, 'Deutsch', false);
        }
        await participantPage.reload();
        await expect(participantPage.locator('h2.title')).toHaveText(EN.login_title);
        await expect(participantPage.locator('.langOptions')).toHaveCount(0);
    });

    test('the editor for a new language opens from "Add Language" with the participant and project strings', async ({ adminPage, snap }) => {
        await openSettings(adminPage, project.pid);
        await adminPage.locator('#add-language-btn').click();
        await expect(adminPage.locator('#add-language-from-file-btn')).toHaveText(EN.project_settings_lang_from_file);
        await expect(adminPage.locator('#add-language-manually-btn')).toHaveText(EN.project_settings_lang_manual_entry);
        await snap(adminPage, 'Add Language menu');
        await adminPage.locator('#add-language-manually-btn').click();

        const modal = editor(adminPage);
        await expect(modal).toBeVisible();
        await expect(modal.locator('#createLanguageLabel')).toHaveText(EN.project_settings_create_language);
        await expect(modal.locator('#languageTab button')).toHaveText([
            EN.project_settings_title, 'Participant Facing', 'Project Pages',
        ].map((label) => new RegExp(label)));
        await expect(modal.locator('#new-language-code')).toHaveAttribute('placeholder', EN.project_settings_language_code_placeholder);
        await expect(modal.locator('#language-direction-select option')).toHaveText([
            EN.project_settings_language_direction_ltr, EN.project_settings_language_direction_rtl,
        ]);
        await snap(adminPage, 'editor settings tab');

        await modal.locator('#Participant-Facing-tab').click();
        const filter = modal.locator('#Participant-Facing-tab-pane input.translation-filter');
        await filter.fill('login_title');
        const entry = modal.locator('#Participant-Facing-tab-pane .translation-entry').filter({ has: adminPage.locator('input[name="login_title"]') });
        await expect(entry).toBeVisible();
        await expect(entry).toContainText(`${EN.project_settings_language_default_text} ${EN.login_title}`);
        await expect(entry.locator('input')).toHaveValue('');
        await expect(modal.locator('#Participant-Facing-tab-pane input[name="login_message1"]')).toBeHidden();
        await snap(adminPage, 'editor filtered to one string');

        await modal.getByRole('button', { name: EN.project_cancel }).click();
        await expect(modal).toBeHidden();
    });

    test('a new language needs a code, and cannot take the code of a built-in language', async ({ adminPage, snap }) => {
        await openSettings(adminPage, project.pid);
        await openManualEntry(adminPage);
        await fillTranslation(adminPage, 'Participant-Facing', 'login_title', 'Nameless');
        await editor(adminPage).getByRole('button', { name: EN.project_submit }).click();
        await expect(swal(adminPage)).toContainText(EN.project_settings_language_code_required);
        await snap(adminPage, 'code required');
        await closeSwal(adminPage);

        await adminPage.locator('#language-settings-tab').click();
        await editor(adminPage).locator('#new-language-code').fill('English');
        await editor(adminPage).getByRole('button', { name: EN.project_submit }).click();
        await expect(swal(adminPage)).toContainText('Cannot overwrite built-in language: English');
        await snap(adminPage, 'built-in code refused');

        expect(Object.keys(await storedLanguages(adminPage, project.pid)).sort()).toEqual(BUILT_IN);
        expect((await getModuleSettings(adminPage, project.pid))['language_strings_English']).toBeFalsy();
    });

    test('the Language Manager works while custom logos are not allowed', async ({ adminPage }) => {
        await saveModuleSettings(adminPage, null, { 'allow-custom-logo-system': false });
        try {
            await openSettings(adminPage, project.pid);
            await setActiveInManager(adminPage, project.pid, 'Français', true);
        } finally {
            await saveModuleSettings(adminPage, null, { 'allow-custom-logo-system': true });
        }
    });
});

test.describe('language chooser for participants', () => {
    /** @type {import('../fixtures/rcpro').TestProject} */
    let project;
    /** @type {import('../fixtures/rcpro').TestProject} */
    let otherProject;

    test.beforeAll(async ({ browser }) => {
        project = await newProject(browser, 'Languages chooser');
        otherProject = await newProject(browser, 'Languages other');
        await asAdmin(browser, async (adminPage) => {
            await setBuiltInLanguages(adminPage, project.pid, ['Deutsch', 'Français']);
            await setBuiltInLanguages(adminPage, otherProject.pid, ['Deutsch', 'Français']);
        });
    });

    test('offers the default language and the languages switched on, and nothing else', async ({ participantPage: page, snap }) => {
        await page.goto(loginUrl(project.pid));
        await expectLoginPageIn(page, EN);
        await expect(page.locator('.langOptions [data-bs-toggle="tooltip"]')).toHaveAttribute('data-bs-title', EN.ui_language_selection_label);
        expect(await offeredLanguages(page)).toEqual(['Deutsch', 'English', 'Français']);
        await page.locator('.langOptions button.dropdown-toggle').click();
        await expect(page.locator('#languageDropdownMenu')).toBeVisible();
        await snap(page, 'chooser open');
    });

    test('choosing a language translates the page, and the choice is remembered on other pages and later visits', async ({ participantPage: page, snap }) => {
        await page.goto(loginUrl(project.pid));
        await chooseLanguage(page, 'Deutsch');
        await expectLoginPageIn(page, DE);
        await snap(page, 'login page in German');

        const cookie = await languageCookie(page, project.pid);
        expect(cookie?.value).toBe('Deutsch');
        // Kept for a year
        expect(/** @type {number} */ (cookie?.expires) * 1000).toBeGreaterThan(Date.now() + 360 * 24 * 3600 * 1000);

        await Promise.all([
            page.waitForURL(/forgot-password/),
            page.getByRole('link', { name: DE.login_password }).click(),
        ]);
        await expect(page).not.toHaveURL(/language=/);
        await expect(page.locator('h2.title')).toHaveText(DE.forgot_password_title);
        await snap(page, 'forgot password page in German');

        const laterVisit = await page.context().newPage();
        await laterVisit.goto(loginUrl(project.pid));
        await expectLoginPageIn(laterVisit, DE);

        await chooseLanguage(laterVisit, 'English');
        await expectLoginPageIn(laterVisit, EN);
        expect((await languageCookie(laterVisit, project.pid))?.value).toBe('English');
    });

    test('the choice is remembered for each project separately', async ({ participantPage: page, snap }) => {
        await page.goto(loginUrl(project.pid, 'Français'));
        await expectLoginPageIn(page, FR);

        await page.goto(loginUrl(otherProject.pid));
        await expectLoginPageIn(page, EN);
        await snap(page, 'other project still in English');
        await chooseLanguage(page, 'Deutsch');
        await expectLoginPageIn(page, DE);

        await page.goto(loginUrl(project.pid));
        await expectLoginPageIn(page, FR);
        await snap(page, 'first project still in French');
        expect((await languageCookie(page, project.pid))?.value).toBe('Français');
        expect((await languageCookie(page, otherProject.pid))?.value).toBe('Deutsch');
    });

    test('a requested language that is switched off or does not exist is ignored', async ({ participantPage: page, snap }) => {
        await page.goto(loginUrl(project.pid, 'Español'));
        await expectLoginPageIn(page, EN);
        await page.goto(loginUrl(project.pid, 'Klingon'));
        await expectLoginPageIn(page, EN);
        expect(await languageCookie(page, project.pid)).toBeUndefined();
        await snap(page, 'unknown language ignored');

        await page.goto(loginUrl(project.pid, 'Deutsch'));
        await page.goto(loginUrl(project.pid, 'Español'));
        // The earlier choice stays
        await expectLoginPageIn(page, DE);
        expect((await languageCookie(page, project.pid))?.value).toBe('Deutsch');
    });

    test('participants who chose a language that is later switched off see the default language', async ({ adminPage, participantPage: page, snap }) => {
        await page.goto(loginUrl(otherProject.pid, 'Français'));
        await expectLoginPageIn(page, FR);

        await setBuiltInLanguages(adminPage, otherProject.pid, ['Deutsch']);
        try {
            await page.reload();
            await expectLoginPageIn(page, EN);
            expect(await offeredLanguages(page)).toEqual(['Deutsch', 'English']);
            await snap(page, 'French withdrawn');
        } finally {
            await setBuiltInLanguages(adminPage, otherProject.pid, ['Deutsch', 'Français']);
        }
    });

    /**
     * Log a new participant in on the survey after choosing a language on the login page,
     * and return the inactivity-warning texts the survey page hands to its script
     * @param {Page} adminPage
     * @param {Page} page
     * @param {string} language
     * @param {(page: Page, label: string) => Promise<void>} snap
     */
    async function surveyWarningIn(adminPage, page, language, snap) {
        const participant = await createParticipant(adminPage, project.pid);
        await page.goto(project.surveyUrl);
        await expect(page).toHaveURL(/page=src%2Flogin/);
        await chooseLanguage(page, language);
        await snap(page, `survey login in ${language}`);
        await page.locator('input[name="username"]').fill(participant.username);
        await page.locator('input[name="password"]').fill(/** @type {string} */ (participant.password));
        await page.locator('input[type="submit"]').click();
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(page, 'survey');
        return page.evaluate(() => {
            const rcpro = /** @type {any} */ (window).rcpro;
            return { message1: rcpro.timeout_message1, message2: rcpro.timeout_message2, button: rcpro.timeout_button_text };
        });
    }

    /** @param {Record<string, string>} strings */
    const warningTexts = (strings) => ({
        message1: strings.timeout_message1.replace(/\{0:[^}]*\}/, '{SECONDS}'),
        message2: strings.timeout_message2,
        button: strings.timeout_button_text,
    });

    test('a logged-in participant\'s survey gets the inactivity warning in the chosen language', async ({ adminPage, participantPage, snap }) => {
        expect(await surveyWarningIn(adminPage, participantPage, 'Deutsch', snap)).toEqual(warningTexts(DE));
    });

    // Issue #120: the timeout texts used to be written into single-quoted JavaScript strings
    test('a logged-in participant\'s survey gets the inactivity warning in French', async ({ adminPage, participantPage, snap }) => {
        /** @type {string[]} */
        const errors = [];
        participantPage.on('pageerror', (error) => errors.push(error.message));
        const texts = await surveyWarningIn(adminPage, participantPage, 'Français', snap);
        expect(errors).toEqual([]);
        expect(texts).toEqual(warningTexts(FR));
    });
});

test.describe('staff pages in a language with apostrophes', () => {
    /** @type {import('../fixtures/rcpro').TestProject} */
    let project;

    test.beforeAll(async ({ browser }) => {
        project = await newProject(browser, 'Languages French default');
        await asAdmin(browser, (adminPage) => saveModuleSettings(adminPage, project.pid, { 'reserved-language-project': 'Français' }));
    });

    // Issue #120: translated texts used to be written into single-quoted JavaScript strings on
    // these pages too, and the French texts have apostrophes ("Groupe d'accès aux données")
    for (const [page, check] of [
        ['src/manage', (/** @type {import('@playwright/test').Page} */ p) => expect(p.locator('#RCPRO_TABLE thead')).toContainText(FR.project_dag)],
        ['src/manage-users', (/** @type {import('@playwright/test').Page} */ p) => expect(p.locator('#RCPRO_TABLE thead')).toContainText(FR.project_username)],
        ['src/enroll', null],
        ['src/logs', null],
    ]) {
        test(`${page} runs its scripts in French`, async ({ adminPage }) => {
            /** @type {string[]} */
            const errors = [];
            adminPage.on('pageerror', (error) => errors.push(error.message));
            await adminPage.goto(moduleUrl(page, { pid: project.pid }));
            await adminPage.waitForLoadState('networkidle');
            if (check) await check(adminPage);
            expect(errors).toEqual([]);
        });
    }

    test('the inline handlers of the participant buttons compile in French', async ({ adminPage }) => {
        // "Changer d'adresse e-mail" used to end the Change Email button's single-quoted onclick attribute
        await adminPage.goto(moduleUrl('src/manage', { pid: project.pid }));
        await expect(adminPage.locator('#RCPRO_TABLE thead')).toContainText(FR.project_dag);
        const handlers = await adminPage.locator('button[onclick]').evaluateAll((buttons) => buttons.map((button) => {
            try {
                new Function(button.getAttribute('onclick') ?? '');
                return 'ok';
            } catch (error) {
                return `${button.textContent?.trim()}: ${/** @type {Error} */ (error).message}`;
            }
        }));
        expect(handlers.length).toBeGreaterThan(3);
        expect(handlers.filter((result) => result !== 'ok')).toEqual([]);
    });

    test('the inactivity logout message shows in French', async ({ participantPage: page }) => {
        // logout.php wrote "Vous avez été déconnecté pour cause d'inactivité." into a single-quoted string
        /** @type {string[]} */
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.goto(moduleUrl('src/logout', { pid: project.pid, noAuth: true }));
        await expect(swal(page).locator('.swal2-html-container')).toHaveText(FR.logout_message1);
        expect(errors).toEqual([]);
    });
});

test.describe('project default language', () => {
    /** @type {import('../fixtures/rcpro').TestProject} */
    let project;

    test.beforeAll(async ({ browser }) => {
        project = await newProject(browser, 'Languages German default');
        await asAdmin(browser, (adminPage) => saveModuleSettings(adminPage, project.pid, { 'reserved-language-project': 'Deutsch' }));
    });

    test('the project\'s pages are in the default language, which cannot be switched off', async ({ adminPage, snap }) => {
        await openSettings(adminPage, project.pid);
        await expect(adminPage.locator('.settingsContainer h2')).toHaveText(DE.project_settings_page_title);
        await expect(adminPage.locator('select[name="reserved-language-project"]')).toHaveValue('Deutsch');
        const german = languageRow(adminPage, 'Deutsch').locator('input.languageChoiceActivityCheckbox');
        await expect(german).toBeChecked();
        await expect(german).toBeDisabled();
        await expect(languageRow(adminPage, 'English').locator('input.languageChoiceActivityCheckbox')).not.toBeChecked();
        await snap(adminPage, 'Settings page in German');
    });

    test('participants see the default language, without a chooser', async ({ participantPage: page, snap }) => {
        await page.goto(loginUrl(project.pid));
        await expectLoginPageIn(page, DE);
        await expect(page.locator('.langOptions')).toHaveCount(0);
        // English is not switched on in this project
        await page.goto(loginUrl(project.pid, 'English'));
        await expectLoginPageIn(page, DE);
        await snap(page, 'login page in German');
    });

    test('a participant registered by staff gets the account email in the project\'s language', async ({ adminPage, participantPage, mail, snap }) => {
        const email = uniqueEmail('german');
        const since = Date.now();
        await adminPage.goto(moduleUrl('src/register', { pid: project.pid }));
        const form = adminPage.locator('form.register-form');
        await form.locator('input[name="REDCapPRO_FName"]').fill('Greta');
        await form.locator('input[name="REDCapPRO_LName"]').fill('Sprache');
        await form.locator('input[name="REDCapPRO_Email"]').fill(email);
        await snap(adminPage, 'Register page in German');
        await form.locator('button[name="action"][value="register"]').click();
        await expect(adminPage.locator('.swal2-popup.swal2-icon-success')).toBeVisible();

        const message = await mail.waitForEmail({ to: email, subject: DE.email_new_participant_subject, since });
        expect(message.text).toContain(DE.email_new_participant_message1);
        expect(message.text).toContain(DE.email_new_participant_message2);
        expect(message.text).toMatch(USERNAME_PATTERN);
        const link = message.links.find((href) => href.includes('create-password'));
        expect(link, 'a create-password link').toBeTruthy();

        await participantPage.goto(/** @type {string} */ (link));
        await expect(participantPage.locator('h2.title')).toHaveText(DE.create_password_title);
        await snap(participantPage, 'create password page in German');
    });
});

test.describe('custom languages', () => {
    /** @type {import('../fixtures/rcpro').TestProject} */
    let project;

    test.beforeAll(async ({ browser }) => {
        project = await newProject(browser, 'Languages custom');
    });

    test('a language entered by hand starts switched off; once on, participants get its strings and English for the rest', async ({ adminPage, participantPage, snap }) => {
        const code = unique('Testish');
        await openSettings(adminPage, project.pid);
        await openManualEntry(adminPage);
        await editor(adminPage).locator('#new-language-code').fill(code);
        await fillTranslation(adminPage, 'Participant-Facing', 'login_title', 'Zz Login');
        await fillTranslation(adminPage, 'Project-Pages', 'project_home_title', 'Zz Home');
        await snap(adminPage, 'translations entered');
        await submitEditor(adminPage);

        const row = languageRow(adminPage, code);
        await expect(row.locator('input.languageChoiceActivityCheckbox')).not.toBeChecked();
        await expect(row.locator('button.edit-language-btn')).toBeEnabled();
        await expect(row.locator('button.delete-language-btn')).toBeEnabled();
        await expect(adminPage.locator(`select[name="reserved-language-project"] option[value="${code}"]`)).toHaveCount(1);
        await snap(adminPage, 'new language listed');
        const strings = JSON.parse((await getModuleSettings(adminPage, project.pid))[`language_strings_${code}`]);
        expect(strings.login_title).toBe('Zz Login');
        expect(strings.project_home_title).toBe('Zz Home');

        await participantPage.goto(loginUrl(project.pid, code));
        await expectLoginPageIn(participantPage, EN);

        await setActiveInManager(adminPage, project.pid, code, true);
        await participantPage.goto(loginUrl(project.pid, code));
        await expect(participantPage.locator('h2.title')).toHaveText('Zz Login');
        // Strings the language leaves empty fall back to English
        await expect(participantPage.locator('form label').first()).toHaveText(EN.login_username_label2);
        expect(await offeredLanguages(participantPage)).toContain(code);
        await snap(participantPage, 'login page in the new language');

        await adminPage.goto(moduleUrl('src/home', { pid: project.pid, params: { language: code } }));
        await expect(adminPage.locator('.rcpro-nav a.nav-link').first()).toHaveText('Zz Home');
        await snap(adminPage, 'staff Home tab in the new language');
    });

    test('editing a custom language changes what participants see', async ({ adminPage, participantPage, snap }) => {
        const code = unique('Editish');
        await createLanguage(adminPage, project.pid, code, { login_title: 'Before Edit' });
        await participantPage.goto(loginUrl(project.pid, code));
        await expect(participantPage.locator('h2.title')).toHaveText('Before Edit');

        await languageRow(adminPage, code).locator('button.edit-language-btn').click();
        const modal = editor(adminPage);
        await expect(modal.locator('#createLanguageLabel')).toHaveText(EN.project_settings_edit_language);
        await expect(modal.locator('#new-language-code')).toHaveValue(code);
        await expect(modal.locator('#new-language-code')).toBeDisabled();
        await adminPage.locator('#Participant-Facing-tab').click();
        await expect(modal.locator('input[name="login_title"]')).toHaveValue('Before Edit');
        await modal.locator('input[name="login_title"]').fill('After Edit');
        await snap(adminPage, 'editing a string');
        await submitEditor(adminPage);

        await participantPage.reload();
        await expect(participantPage.locator('h2.title')).toHaveText('After Edit');
        await snap(participantPage, 'edited string on the login page');
    });

    test('copying a built-in language gives an editable language with all of its strings', async ({ adminPage, participantPage, snap }) => {
        await openSettings(adminPage, project.pid);
        await languageRow(adminPage, 'Deutsch').locator('button.copy-language-btn').click();
        const modal = editor(adminPage);
        await expect(modal.locator('#createLanguageLabel')).toHaveText(EN.project_settings_create_language);
        const code = `Deutsch ${EN.project_copy}`;
        await expect(modal.locator('#new-language-code')).toHaveValue(code);
        await adminPage.locator('#Participant-Facing-tab').click();
        await expect(modal.locator('input[name="login_title"]')).toHaveValue(DE.login_title);
        await modal.locator('input[name="login_title"]').fill('Anmeldung (Studie)');
        await snap(adminPage, 'copy of German');
        await submitEditor(adminPage);

        await setActiveInManager(adminPage, project.pid, code, true);
        await participantPage.goto(loginUrl(project.pid, code));
        await expect(participantPage.locator('h2.title')).toHaveText('Anmeldung (Studie)');
        await expect(participantPage.locator('form label').first()).toHaveText(DE.login_username_label2);
        await expect(participantPage.locator('input[type="submit"]')).toHaveValue(DE.login_button_text);
        await snap(participantPage, 'login page in the copy');
    });

    test('a language downloads as a .json and as an .ini file', async ({ adminPage, snap }) => {
        const code = unique('Exportish');
        const strings = { login_title: 'Export Login', login_message1: 'Exportierte Nachricht' };
        await createLanguage(adminPage, project.pid, code, strings, false);
        const row = languageRow(adminPage, code);

        /** @param {'json'|'ini'} format */
        const download = async (format) => {
            await row.locator('button[data-bs-toggle="dropdown"]').click();
            await snap(adminPage, `download menu (${format})`);
            const [file] = await Promise.all([
                adminPage.waitForEvent('download'),
                row.locator(`a.download-language-btn[data-format="${format}"]`).click(),
            ]);
            expect(file.suggestedFilename()).toBe(`REDCapPRO-${code}.${format}`);
            return fs.readFileSync(await file.path(), 'utf8');
        };
        expect(JSON.parse(await download('json'))).toEqual(strings);
        expect((await download('ini')).trim().split(/\r?\n/)).toEqual([
            'login_title = "Export Login"',
            'login_message1 = "Exportierte Nachricht"',
        ]);
    });

    test('the upload dialog offers the English template files', async ({ adminPage, snap }) => {
        await openSettings(adminPage, project.pid);
        await adminPage.locator('#add-language-btn').click();
        await adminPage.locator('#add-language-from-file-btn').click();
        await expect(swal(adminPage).locator('.swal2-title')).toHaveText(EN.project_settings_upload_language_file);
        await snap(adminPage, 'upload dialog');

        const [json] = await Promise.all([adminPage.waitForEvent('download'), adminPage.locator('#download-english-json').click()]);
        expect(json.suggestedFilename()).toBe('REDCapPRO-English.json');
        const template = JSON.parse(fs.readFileSync(await json.path(), 'utf8'));
        expect(template.login_title).toBe(EN.login_title);
        expect(Object.keys(template)).toHaveLength(Object.keys(EN).length);

        const [ini] = await Promise.all([adminPage.waitForEvent('download'), adminPage.locator('#download-english-ini').click()]);
        expect(ini.suggestedFilename()).toBe('REDCapPRO-English.ini');
        expect(fs.readFileSync(await ini.path(), 'utf8')).toContain(`login_title = "${EN.login_title}"`);
    });

    test('a .json file with some of the strings imports as a new language', async ({ adminPage, participantPage, snap }) => {
        const code = unique('Importish');
        await openSettings(adminPage, project.pid);
        await adminPage.locator('#add-language-btn').click();
        await adminPage.locator('#add-language-from-file-btn').click();
        await adminPage.locator('#language-file-input').setInputFiles({
            name: 'import.json',
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify({ login_title: 'Imported Login', project_home_title: 'Imported Home' })),
        });
        await swal(adminPage).getByRole('button', { name: EN.project_submit }).click();

        const modal = editor(adminPage);
        await expect(modal.locator('#createLanguageLabel')).toHaveText(EN.project_settings_create_language);
        await expect(modal.locator('#new-language-code')).toHaveValue('');
        await adminPage.locator('#Participant-Facing-tab').click();
        await expect(modal.locator('input[name="login_title"]')).toHaveValue('Imported Login');
        await expect(modal.locator('input[name="login_message1"]')).toHaveValue('');
        await snap(adminPage, 'editor filled from the file');
        await adminPage.locator('#language-settings-tab').click();
        await modal.locator('#new-language-code').fill(code);
        await submitEditor(adminPage);

        await setActiveInManager(adminPage, project.pid, code, true);
        await participantPage.goto(loginUrl(project.pid, code));
        await expect(participantPage.locator('h2.title')).toHaveText('Imported Login');
        await expect(participantPage.locator('form label').first()).toHaveText(EN.login_username_label2);
        await snap(participantPage, 'login page in the imported language');
    });

    // Issue #151: the parser used to keep the quotes around each .ini value
    test('a .ini file in the format of the module\'s own downloads imports with its strings', async ({ adminPage }) => {
        await openSettings(adminPage, project.pid);
        await adminPage.locator('#add-language-btn').click();
        await adminPage.locator('#add-language-from-file-btn').click();
        await adminPage.locator('#language-file-input').setInputFiles({
            name: 'import.ini',
            mimeType: 'text/plain',
            buffer: Buffer.from('login_title = "Ini Login"\n'),
        });
        await swal(adminPage).getByRole('button', { name: EN.project_submit }).click();
        await adminPage.locator('#Participant-Facing-tab').click();
        await expect(editor(adminPage).locator('input[name="login_title"]')).toHaveValue('Ini Login');
    });

    /**
     * Open "Add Language" > "From File" on the Settings page
     * @param {Page} page
     */
    async function openUploadDialog(page) {
        await openSettings(page, project.pid);
        await page.locator('#add-language-btn').click();
        await page.locator('#add-language-from-file-btn').click();
        await expect(swal(page).locator('.swal2-title')).toHaveText(EN.project_settings_upload_language_file);
    }

    test('the upload dialog asks for a file when none is chosen', async ({ adminPage, snap }) => {
        await openUploadDialog(adminPage);
        await swal(adminPage).getByRole('button', { name: EN.project_submit }).click();
        await expect(swal(adminPage).locator('.swal2-validation-message')).toHaveText(EN.project_settings_language_upload_error1);
        await expect(editor(adminPage)).toBeHidden();
        await snap(adminPage, 'no file chosen');
    });

    for (const { label, file, message } of [
        {
            label: 'a file that is neither .json nor .ini',
            file: { name: 'strings.txt', mimeType: 'text/plain', buffer: Buffer.from('login_title = "Text"') },
            message: EN.project_settings_language_upload_error2,
        },
        {
            label: 'a .json file that is not valid JSON',
            file: { name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{"login_title": ') },
            message: new RegExp(`^${EN.project_settings_language_upload_error3.replace(/\./g, '\\.')} `),
        },
    ]) {
        // Issue #152: preConfirm used to reject, which left the dialog without a message
        test(`the upload dialog refuses ${label} with a message`, async ({ adminPage, snap }) => {
            await openUploadDialog(adminPage);
            await adminPage.locator('#language-file-input').setInputFiles(file);
            await swal(adminPage).getByRole('button', { name: EN.project_submit }).click();
            await snap(adminPage, 'after submit');
            await expect(swal(adminPage).locator('.swal2-validation-message')).toHaveText(message);
            await expect(swal(adminPage).getByRole('button', { name: EN.project_cancel })).toBeEnabled();
        });
    }

    test('deleting a custom language removes it from the project and from participants', async ({ adminPage, participantPage, snap }) => {
        const code = unique('Deleteish');
        await createLanguage(adminPage, project.pid, code, { login_title: 'Doomed Login' });
        await participantPage.goto(loginUrl(project.pid, code));
        await expect(participantPage.locator('h2.title')).toHaveText('Doomed Login');

        await languageRow(adminPage, code).locator('button.delete-language-btn').click();
        await expect(swal(adminPage).locator('.swal2-title')).toHaveText(EN.project_are_you_sure);
        await expect(swal(adminPage).locator('.swal2-html-container')).toHaveText(
            EN.project_settings_delete_warning.replace(/<\/?strong>/g, '').replace(/\{0:[^}]*\}/, code)
        );
        await snap(adminPage, 'delete confirmation');
        await swal(adminPage).getByRole('button', { name: EN.project_delete }).click();
        await expect(swal(adminPage).locator('.swal2-title')).toHaveText(EN.project_deleted);
        await expect(swal(adminPage).locator('.swal2-html-container')).toHaveText(EN.project_settings_delete_language_success);
        await snap(adminPage, 'deleted');
        await Promise.all([adminPage.waitForEvent('load'), swal(adminPage).locator('button.swal2-confirm').click()]);

        await expect(adminPage.locator('#settings-form')).toBeVisible();
        await expect(languageRow(adminPage, code)).toHaveCount(0);
        await expect(adminPage.locator(`select[name="reserved-language-project"] option[value="${code}"]`)).toHaveCount(0);
        const settings = await getModuleSettings(adminPage, project.pid);
        expect(settings[`language_strings_${code}`] ?? null).toBeNull();
        expect(Object.keys(JSON.parse(settings.languages))).not.toContain(code);

        // The participant's saved choice no longer applies
        await participantPage.reload();
        await expectLoginPageIn(participantPage, EN);
        expect(await offeredLanguages(participantPage)).not.toContain(code);
    });

    test('a custom language can be the project\'s default language', async ({ adminPage, participantPage, snap }) => {
        const code = unique('Defaultish');
        await createLanguage(adminPage, project.pid, code, { login_title: 'Default Login' }, false);
        try {
            await adminPage.locator('select[name="reserved-language-project"]').selectOption(code);
            await saveSettings(adminPage);
            expect((await getModuleSettings(adminPage, project.pid))['reserved-language-project']).toBe(code);
            await expect(languageRow(adminPage, code).locator('input.languageChoiceActivityCheckbox')).toBeDisabled();
            await snap(adminPage, 'custom language as the default');

            await participantPage.goto(loginUrl(project.pid));
            await expect(participantPage.locator('h2.title')).toHaveText('Default Login');
            await snap(participantPage, 'login page in the default custom language');
        } finally {
            await openSettings(adminPage, project.pid);
            await adminPage.locator('select[name="reserved-language-project"]').selectOption('English');
            await saveSettings(adminPage);
        }
    });

    // Issue #122: Language.php used a class name outside the module's namespace
    test('after the custom language that is the default is deleted, the project\'s pages still open', async ({ browser, adminPage, participantPage }) => {
        // A project of its own: the module may leave it unusable
        const own = await newProject(browser, 'Languages deleted default');
        const code = unique('Gone');
        await createLanguage(adminPage, own.pid, code, { login_title: 'Gone Login' }, false);
        await saveModuleSettings(adminPage, own.pid, { 'reserved-language-project': code });
        await adminPage.evaluate((languageCode) => /** @type {any} */ (window).rcpro_module.ajax('deleteLanguage', { languageCode }), code);
        await setBuiltInLanguages(adminPage, own.pid, ['Deutsch']);

        await participantPage.goto(loginUrl(own.pid));
        await expect(participantPage.locator('h2.title')).toHaveText(new RegExp(`^(${EN.login_title}|${DE.login_title})$`));
    });
});

test.describe('system language settings', () => {
    /** @type {import('../fixtures/rcpro').TestProject} */
    let project;

    test.beforeAll(async ({ browser }) => {
        project = await newProject(browser, 'Languages system');
    });

    /**
     * Change system settings for the duration of `action`, then put back what was there
     * @param {Page} adminPage
     * @param {Record<string, any>} settings
     * @param {() => Promise<void>} action
     */
    async function withSystemSettings(adminPage, settings, action) {
        const saved = await getModuleSettings(adminPage, null);
        // An empty value removes a setting again that was not set before
        const original = Object.fromEntries(Object.keys(settings).map((key) => [key, saved[key] ?? '']));
        await saveModuleSettings(adminPage, null, settings);
        try {
            await action();
        } finally {
            await saveModuleSettings(adminPage, null, original).catch(async (error) => {
                // Do not leave a custom system language behind for the rest of the suite
                await saveModuleSettings(adminPage, null, NO_CUSTOM_SYSTEM_LANGUAGE);
                throw error;
            });
        }
    }

    /**
     * Upload a language file the way the module configuration dialog does, and return its edoc ID
     * @param {Page} adminPage
     * @param {string} code
     * @param {string} contents
     */
    async function uploadLanguageFile(adminPage, code, contents) {
        await adminPage.goto(versionUrl('ExternalModules/manager/control_center.php'));
        const upload = await adminPage.request.post(
            versionUrl(`ExternalModules/manager/ajax/save-file.php?pid=&moduleDirectoryPrefix=${config.modulePrefix}`),
            {
                multipart: {
                    redcap_csrf_token: await csrfToken(adminPage),
                    'language-file____0': { name: `${code}.ini`, mimeType: 'text/plain', buffer: Buffer.from(contents) },
                },
            }
        );
        const edoc = JSON.parse(JSON.parse(await upload.text()).myfiles)['language-file____0'];
        expect(edoc, 'the uploaded language file').toMatch(/^\d+$/);
        return edoc;
    }

    test('the system default language applies to projects without a default of their own', async ({ adminPage, participantPage, snap }) => {
        await withSystemSettings(adminPage, { 'reserved-language-system': 'Français' }, async () => {
            await participantPage.goto(loginUrl(project.pid));
            await expectLoginPageIn(participantPage, FR);
            await expect(participantPage.locator('.langOptions')).toHaveCount(0);
            await snap(participantPage, 'login page in the system default French');

            await openSettings(adminPage, project.pid);
            await expect(adminPage.locator('.settingsContainer h2')).toHaveText(FR.project_settings_page_title);
            await expect(adminPage.locator('select[name="reserved-language-project"]')).toHaveValue('Français');
            await snap(adminPage, 'Settings page in French');
        });
        await participantPage.reload();
        await expectLoginPageIn(participantPage, EN);
    });

    test('Control Center pages always offer every built-in language', async ({ adminPage, snap }) => {
        await adminPage.goto(moduleUrl('src/cc_projects'));
        await expect(adminPage.locator('.rcpro-nav a.nav-link').first()).toHaveText(EN.cc_projects);
        expect(await offeredLanguages(adminPage)).toEqual(BUILT_IN);
        await chooseLanguage(adminPage, 'Deutsch');
        await expect(adminPage.locator('.rcpro-nav a.nav-link').first()).toHaveText(DE.cc_projects);
        await snap(adminPage, 'Control Center in German');

        // Remembered for the Control Center as a whole
        await adminPage.goto(moduleUrl('src/cc_participants'));
        await expect(adminPage.locator('.rcpro-nav a.nav-link').first()).toHaveText(DE.cc_projects);
        const cookie = (await adminPage.context().cookies()).find((candidate) => candidate.name === 'REDCapPRO_language');
        expect(cookie?.value).toBe('Deutsch');
    });

    test('a custom system language from the module configuration is offered in every project as a built-in language', async ({ adminPage, participantPage, snap }) => {
        const code = unique('Pirate');
        const edoc = await uploadLanguageFile(adminPage, code, 'login_title = "Ahoy Login"\n');

        await withSystemSettings(adminPage, {
            'add-language': [true],
            'language-code': [code],
            'language-file': [edoc],
            'language-direction': ['rtl'],
            'language-active': [true],
        }, async () => {
            await openSettings(adminPage, project.pid);
            const row = languageRow(adminPage, code);
            await expect(row.locator('button.edit-language-btn')).toBeDisabled();
            await expect(row.locator('button.delete-language-btn')).toBeDisabled();
            await snap(adminPage, 'system language in the Language Manager');
            await setActiveInManager(adminPage, project.pid, code, true);

            await participantPage.goto(loginUrl(project.pid, code));
            await expect(participantPage.locator('h2.title')).toHaveText('Ahoy Login');
            await expect(participantPage.locator('form label').first()).toHaveText(EN.login_username_label2);
            await expect(participantPage.locator('body')).toHaveAttribute('dir', 'rtl');
            await expect(participantPage.locator('link[href*="bootstrap.rtl.min.css"]')).toHaveCount(1);
            await snap(participantPage, 'login page in the right-to-left system language');
        });
        await participantPage.reload();
        await expectLoginPageIn(participantPage, EN);
        await expect(participantPage.locator('body')).toHaveAttribute('dir', 'ltr');
    });

    // Issue #190: the posted code was HTML-escaped before it was compared with the known codes,
    // so no project setting could be saved while such a code was the system default
    test('the Settings page saves while the system default language has an apostrophe in its code', async ({ adminPage, participantPage, snap }) => {
        const code = unique("Hawai'i-");
        const edoc = await uploadLanguageFile(adminPage, code, 'login_title = "Aloha Login"\n');

        await withSystemSettings(adminPage, {
            'add-language': [true],
            'language-code': [code],
            'language-file': [edoc],
            'language-direction': ['ltr'],
            'language-active': [true],
            'reserved-language-system': code,
        }, async () => {
            await openSettings(adminPage, project.pid);
            const select = adminPage.locator('select[name="reserved-language-project"]');
            await expect(select).toHaveValue(code);
            const phone = adminPage.locator('input[name="pc-phone"]');
            const number = `555-${Date.now() % 10000}`;
            await phone.fill(number);
            await phone.dispatchEvent('change');
            await saveSettings(adminPage);

            await expect(select).not.toHaveClass(/is-invalid/);
            await expect(select).toHaveValue(code);
            await snap(adminPage, 'Settings saved with an apostrophe in the system default language');
            const settings = await getModuleSettings(adminPage, project.pid);
            expect(settings['pc-phone']).toBe(number);
            // The system default is not stored as the project's own choice
            expect(settings['reserved-language-project'] ?? null).toBeNull();

            await participantPage.goto(loginUrl(project.pid));
            await expect(participantPage.locator('h2.title')).toHaveText('Aloha Login');
        });
    });

    test('the module configuration refuses invalid custom languages', async ({ adminPage }) => {
        /** @param {Record<string, any>} entry */
        const save = (entry) => saveModuleSettings(adminPage, null, {
            'add-language': [true],
            'language-code': [entry.code],
            'language-file': [entry.file ?? ''],
            'language-direction': [entry.direction ?? 'ltr'],
            'language-active': [entry.active ?? false],
        });
        await expect(save({ code: 'Deutsch' })).rejects.toThrow('Custom language code {Deutsch} cannot be the same as a built-in REDCap language code.');
        await expect(save({ code: unique('Fileless'), active: true }))
            .rejects.toThrow('Each active custom language must have a language file. Please deactivate if you wish to delete the file.');
        await expect(save({ code: unique('Directionless'), direction: '' })).rejects.toThrow('Language direction must be specified.');
        const settings = await getModuleSettings(adminPage, null);
        expect(settings['language-code'] ?? []).not.toContain('Deutsch');
    });
});
