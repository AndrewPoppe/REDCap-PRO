// @ts-check
/**
 * How long a participant's session lasts and how it ends: the inactivity timeout and its
 * warning dialog on survey pages (src/rcpro_base.js) and the settings that feed them, the
 * logout page (src/logout.php), the session check the survey page polls
 * (src/session_check.php), the new session ID a participant gets at login, and the rule
 * that a REDCap user session and a participant session never live side by side in one browser.
 */
const { test, expect } = require('../fixtures/test');
const { createTestProject, createParticipant, loginOnSurvey, submitLogin, participantSessionCookie, cookieAttributes, swal, newParticipantContext, closeSettingsDialog } = require('../fixtures/rcpro');
const { moduleUrl, versionUrl, storageStatePath, getModuleSettings, saveModuleSettings, login } = require('../fixtures/redcap');
const { config } = require('../fixtures/config');

/** System-wide settings that tests in this file change */
const SYSTEM_SETTINGS = ['timeout-time', 'warning-time', 'allow-project-timeout-time-override', 'timeout-time-maximum'];

/** lang/English.ini */
const TEXT = {
    warningCountdown: /^Due to inactivity, you will be logged out in (\d+):(\d\d)$/,
    warningContinue: 'Click the button below to continue on this page.',
    warningButton: 'Continue on this page',
    loggedOutTitle: 'Logged Out',
    loggedOutMessage: 'You have been logged out due to inactivity.',
    closeTab: 'You may now close this tab.',
    settingsSaved: 'Settings saved',
    timeoutNotPositive: 'Timeout time must be a positive number',
    timeoutAboveMaximum: (/** @type {number} */ max) => `Timeout time must be no more than ${max} minutes`,
};

/** @type {import('../fixtures/rcpro').TestProject} */
let project;
/** @type {import('../fixtures/rcpro').Participant} */
let participant;
/** @type {Record<string, any>} the values of SYSTEM_SETTINGS before this file ran */
let originalSystemSettings;

test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: storageStatePath('admin') });
    const adminPage = await context.newPage();
    project = await createTestProject(adminPage, { title: 'Session and timeout' });
    participant = await createParticipant(adminPage, project.pid, { firstName: 'Tim', lastName: 'Out' });
    const saved = await getModuleSettings(adminPage, null);
    // An empty value removes a setting again that was not set before
    originalSystemSettings = Object.fromEntries(SYSTEM_SETTINGS.map((key) => [key, saved[key] ?? '']));
    await context.close();
});

/** @param {Record<string, string|number>} [params] */
function logoutUrl(params) {
    return moduleUrl('src/logout', { pid: project.pid, noAuth: true, params });
}

/**
 * What src/session_check.php reports for the cookies of the page's browser context
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{redcap_session_active: boolean, redcappro_logged_in: boolean}>}
 */
async function sessionCheck(page) {
    const response = await page.request.get(moduleUrl('src/session_check', { pid: project.pid, noAuth: true }));
    expect(response.ok()).toBe(true);
    return response.json();
}

/**
 * Log the participant in on the public survey and wait until the survey page has started
 * its inactivity timer.
 * @param {import('@playwright/test').Page} page a participant's page
 */
async function openSurvey(page) {
    await loginOnSurvey(page, project.surveyUrl, participant);
    await expect(page).toHaveURL(project.surveyUrl);
    await expect(page.locator('input[name="favorite_color"]')).toBeVisible();
    await expect.poll(() => page.evaluate(() => typeof (/** @type {any} */ (window).rcpro?.timeout_minutes))).toBe('number');
}

/**
 * The timeout and warning times (minutes) the survey page received from the server
 * @param {import('@playwright/test').Page} page
 */
function surveyTimers(page) {
    return page.evaluate(() => {
        const rcpro = /** @type {any} */ (window).rcpro;
        return { timeout: rcpro.timeout_minutes, warning: rcpro.warning_minutes };
    });
}

/**
 * Shorten the timers of a loaded survey page. The page's 1-second loop reads both values
 * afresh on every tick, so this takes effect at once, counted from the last activity.
 * @param {import('@playwright/test').Page} page
 * @param {number} warningSeconds
 * @param {number} timeoutSeconds
 */
async function shortenTimers(page, warningSeconds, timeoutSeconds) {
    await page.evaluate(([warning, timeout]) => {
        const rcpro = /** @type {any} */ (window).rcpro;
        rcpro.warning_minutes = warning / 60;
        rcpro.timeout_minutes = timeout / 60;
    }, [warningSeconds, timeoutSeconds]);
}

/**
 * Load the survey again in the participant's session and return the timers it received.
 * The server computes them on every survey page load.
 * @param {import('@playwright/test').Page} page a participant's page that is logged in
 */
async function reloadedSurveyTimers(page) {
    await page.goto(project.surveyUrl);
    await expect.poll(() => page.evaluate(() => typeof (/** @type {any} */ (window).rcpro?.timeout_minutes))).toBe('number');
    return surveyTimers(page);
}

/**
 * Save the project's timeout on the REDCap-PRO Settings page
 * @param {import('@playwright/test').Page} adminPage
 * @param {string} value
 * @param {{ keepDialog?: boolean }} [options] keepDialog: leave the "Settings saved" dialog open
 */
async function submitProjectTimeout(adminPage, value, { keepDialog = false } = {}) {
    await adminPage.goto(moduleUrl('src/settings', { pid: project.pid }));
    const input = adminPage.locator('input[name="timeout-time"]');
    await input.fill(value);
    await input.dispatchEvent('change');
    await Promise.all([
        adminPage.waitForResponse((response) => response.request().method() === 'POST' && response.url().includes('src%2Fsettings')),
        adminPage.locator('#rcpro-submit-button').click(),
    ]);
    await adminPage.waitForLoadState('load');
    if (!keepDialog) await closeSettingsDialog(adminPage);
    return input;
}

/**
 * The logout page as it looks after any logout
 * @param {import('@playwright/test').Page} page
 */
async function expectLoggedOutPage(page) {
    await expect(page).toHaveURL(/page=src%2Flogout/);
    await expect(page.locator('h2.title')).toHaveText(TEXT.loggedOutTitle);
    await expect(page.getByText(TEXT.closeTab)).toBeVisible();
}

test.describe('timeout settings', () => {
    test.afterEach(async ({ adminPage }) => {
        await saveModuleSettings(adminPage, null, originalSystemSettings);
    });

    test('without timeout settings the survey page warns after 1 minute and logs out after 5', async ({ adminPage, participantPage, snap }) => {
        await saveModuleSettings(adminPage, null, Object.fromEntries(SYSTEM_SETTINGS.map((key) => [key, ''])));

        await openSurvey(participantPage);
        expect(await surveyTimers(participantPage)).toEqual({ timeout: 5, warning: 1 });
        await snap(participantPage, 'survey with default timers');
    });

    test('the system timeout and warning times reach the survey page, and a warning not shorter than the timeout comes 30 seconds before it', async ({ adminPage, participantPage }) => {
        await saveModuleSettings(adminPage, null, { 'timeout-time': 3, 'warning-time': 2 });
        await openSurvey(participantPage);
        expect(await surveyTimers(participantPage)).toEqual({ timeout: 3, warning: 2 });

        await saveModuleSettings(adminPage, null, { 'timeout-time': 2, 'warning-time': 4 });
        expect(await reloadedSurveyTimers(participantPage)).toEqual({ timeout: 2, warning: 1.5 });

        await saveModuleSettings(adminPage, null, { 'timeout-time': 2, 'warning-time': 2 });
        expect(await reloadedSurveyTimers(participantPage)).toEqual({ timeout: 2, warning: 1.5 });
    });

    test('the system configuration refuses a timeout that is not positive or below the maximum', async ({ adminPage }) => {
        await expect(saveModuleSettings(adminPage, null, { 'timeout-time': 0 }))
            .rejects.toThrow('The timeout time must be a positive number.');
        await expect(saveModuleSettings(adminPage, null, { 'warning-time': -1 }))
            .rejects.toThrow('The warning time must be a positive number.');
        await expect(saveModuleSettings(adminPage, null, { 'timeout-time': 10, 'timeout-time-maximum': 8 }))
            .rejects.toThrow('The timeout time maximum must be greater than or equal to the timeout time.');
    });

    test('with the project override allowed, the Settings page validates and saves a project timeout that the survey uses', async ({ adminPage, participantPage, snap }) => {
        await saveModuleSettings(adminPage, null, {
            'allow-project-timeout-time-override': true,
            'timeout-time': 4,
            'warning-time': '',
            'timeout-time-maximum': 10,
        });

        await adminPage.goto(moduleUrl('src/settings', { pid: project.pid }));
        const card = adminPage.locator('.card').filter({ has: adminPage.locator('input[name="timeout-time"]') });
        await expect(card.locator('.card-header')).toHaveText('Timeout Time');
        await expect(card).toContainText('Leave this value blank to set to the system default of 4 minutes.');
        await expect(card).toContainText('The maximum timeout time allowed on this system is 10 minutes.');
        await snap(adminPage, 'timeout card on the settings page');

        let input = await submitProjectTimeout(adminPage, '11');
        await expect(input).toHaveClass(/is-invalid/);
        await expect(card.locator('.invalid-feedback')).toHaveText(TEXT.timeoutAboveMaximum(10));
        await snap(adminPage, 'timeout above the maximum refused');

        input = await submitProjectTimeout(adminPage, '-2');
        await expect(input).toHaveClass(/is-invalid/);
        await expect(card.locator('.invalid-feedback')).toHaveText(TEXT.timeoutNotPositive);

        input = await submitProjectTimeout(adminPage, '7');
        await expect(input).not.toHaveClass(/is-invalid/);
        await expect(input).toHaveValue('7');
        await snap(adminPage, 'project timeout saved');

        await openSurvey(participantPage);
        expect(await surveyTimers(participantPage)).toEqual({ timeout: 7, warning: 1 });
        await snap(participantPage, 'survey with the project timeout');
    });

    test('saving the Settings page confirms with "Settings saved"', async ({ adminPage }) => {
        await saveModuleSettings(adminPage, null, { 'allow-project-timeout-time-override': true, 'timeout-time': 4, 'timeout-time-maximum': 10 });
        await submitProjectTimeout(adminPage, '6', { keepDialog: true });
        await expect(swal(adminPage).locator('.swal2-title')).toHaveText(TEXT.settingsSaved);
    });

    test('the system maximum caps a project timeout, and without the override a saved project timeout is ignored', async ({ adminPage, participantPage }) => {
        await saveModuleSettings(adminPage, null, {
            'allow-project-timeout-time-override': true,
            'timeout-time': 4,
            'warning-time': '',
            'timeout-time-maximum': 10,
        });
        await expect(await submitProjectTimeout(adminPage, '8')).toHaveValue('8');
        await openSurvey(participantPage);
        expect(await surveyTimers(participantPage)).toEqual({ timeout: 8, warning: 1 });

        await saveModuleSettings(adminPage, null, { 'timeout-time': 4, 'timeout-time-maximum': 6 });
        expect(await reloadedSurveyTimers(participantPage)).toEqual({ timeout: 6, warning: 1 });

        await saveModuleSettings(adminPage, null, { 'allow-project-timeout-time-override': false });
        expect(await reloadedSurveyTimers(participantPage)).toEqual({ timeout: 4, warning: 1 });
        await adminPage.goto(moduleUrl('src/settings', { pid: project.pid }));
        await expect(adminPage.locator('#settings-form')).toBeAttached();
        await expect(adminPage.locator('input[name="timeout-time"]')).toHaveCount(0);
    });

    test('a participant who stays idle is warned and then logged out after the system timeout', async ({ adminPage, participantPage, snap }) => {
        // Fractions of a minute are accepted: warning after 3 s, logout after 6 s
        await saveModuleSettings(adminPage, null, { 'timeout-time': 0.1, 'warning-time': 0.05 });
        const page = participantPage;
        await openSurvey(page);
        expect(await surveyTimers(page)).toEqual({ timeout: 0.1, warning: 0.05 });

        await expect(swal(page).locator('.swal2-html-container strong')).toHaveText(TEXT.warningCountdown);
        await snap(page, 'inactivity warning');

        await page.waitForURL(/page=src%2Flogout/);
        expect(page.url()).not.toContain('cancelPopup');
        await expectLoggedOutPage(page);
        const dialog = swal(page);
        await expect(dialog.locator('.swal2-html-container strong')).toHaveText(TEXT.loggedOutMessage);
        await expect(dialog.locator('img.swal2-image')).toHaveAttribute('src', /RCPro_Favicon\.svg/);
        await snap(page, 'logged out due to inactivity');
        await dialog.locator('button.swal2-confirm', { hasText: 'OK' }).click();
        await expect(dialog).toBeHidden();

        expect(await sessionCheck(page)).toEqual({ redcap_session_active: false, redcappro_logged_in: false });
        await page.goto(project.surveyUrl);
        await expect(page).toHaveURL(/page=src%2Flogin/);
        await expect(page.locator('h2.title')).toHaveText('Login');
        await snap(page, 'survey asks for login again');
    });
});

test.describe('inactivity warning', () => {
    test('the warning counts down and "Continue on this page" keeps the participant on the survey', async ({ participantPage, snap }) => {
        const page = participantPage;
        await openSurvey(page);
        await shortenTimers(page, 2, 90);

        const dialog = swal(page);
        const countdown = dialog.locator('.swal2-html-container strong');
        await expect(countdown).toHaveText(TEXT.warningCountdown);
        await expect(dialog.locator('.swal2-html-container')).toContainText(TEXT.warningContinue);
        await expect(dialog.locator('img.swal2-image')).toHaveAttribute('src', /RCPro_Favicon\.svg/);
        const secondsLeft = async () => {
            const [, minutes, seconds] = /** @type {RegExpMatchArray} */ ((await countdown.innerText()).match(TEXT.warningCountdown));
            return Number(minutes) * 60 + Number(seconds);
        };
        const first = await secondsLeft();
        expect(first).toBeGreaterThan(0);
        expect(first).toBeLessThanOrEqual(88);
        await snap(page, 'warning dialog');
        await expect.poll(secondsLeft).toBeLessThan(first);
        await snap(page, 'warning counting down');

        await dialog.locator('button.swal2-confirm').filter({ hasText: TEXT.warningButton }).click();
        await expect(dialog).toBeHidden();
        expect(await page.evaluate(() => /** @type {any} */ (window).rcpro.seconds)).toBeLessThan(2);
        await expect(page).toHaveURL(project.surveyUrl);
        expect(await sessionCheck(page)).toEqual({ redcap_session_active: false, redcappro_logged_in: true });
        await snap(page, 'still on the survey');
    });

    // Issue #157: the countdown used to be formatted through a Date in the local time zone
    test('the countdown is right in a time zone that is not a whole number of hours from UTC', async ({ browser }) => {
        const context = await newParticipantContext(browser, { contextOptions: { timezoneId: 'Asia/Kolkata' } });
        try {
            const page = await context.newPage();
            await openSurvey(page);
            await shortenTimers(page, 2, 90);
            const countdown = swal(page).locator('.swal2-html-container strong');
            await expect(countdown).toHaveText(TEXT.warningCountdown);
            const [, minutes, seconds] = /** @type {RegExpMatchArray} */ ((await countdown.innerText()).match(TEXT.warningCountdown));
            expect(Number(minutes) * 60 + Number(seconds)).toBeLessThanOrEqual(88);
        } finally {
            await context.close();
        }
    });

    test('typing on the survey resets the inactivity timer', async ({ participantPage, snap }) => {
        const page = participantPage;
        await openSurvey(page);
        await page.locator('input[name="favorite_color"]').focus();
        await shortenTimers(page, 3, 60);

        // Six seconds of typing, one key a second: twice the warning time, so without the
        // resets the warning would have appeared
        for (let i = 0; i < 6; i += 1) {
            await page.keyboard.press('a');
            await page.waitForTimeout(1000);
            await expect(swal(page)).toHaveCount(0);
        }
        await snap(page, 'no warning while typing');

        await expect(swal(page).locator('.swal2-html-container strong')).toHaveText(TEXT.warningCountdown);
        await snap(page, 'warning once idle');
    });
});

test.describe('logout page and session check', () => {
    test('the session check reports no session before login, a participant session after it, and none after logout', async ({ participantPage }) => {
        const page = participantPage;
        expect(await sessionCheck(page)).toEqual({ redcap_session_active: false, redcappro_logged_in: false });

        await openSurvey(page);
        expect(await sessionCheck(page)).toEqual({ redcap_session_active: false, redcappro_logged_in: true });

        await page.goto(logoutUrl({ cancelPopup: 'true' }));
        expect(await sessionCheck(page)).toEqual({ redcap_session_active: false, redcappro_logged_in: false });
    });

    test('opening the logout page ends the session and shows the inactivity message', async ({ participantPage, snap }) => {
        const page = participantPage;
        await openSurvey(page);

        await page.goto(logoutUrl());
        await expectLoggedOutPage(page);
        await expect(swal(page).locator('.swal2-html-container strong')).toHaveText(TEXT.loggedOutMessage);
        await snap(page, 'logout page with dialog');

        await page.goto(project.surveyUrl);
        await expect(page).toHaveURL(/page=src%2Flogin/);
        await snap(page, 'survey asks for login again');
    });

    test('the logout page with cancelPopup ends the session without a dialog', async ({ participantPage, snap }) => {
        const page = participantPage;
        await openSurvey(page);

        await page.goto(logoutUrl({ cancelPopup: 'true' }));
        await expectLoggedOutPage(page);
        await expect(page.locator('.swal2-popup')).toHaveCount(0);
        await snap(page, 'logout page without dialog');

        await page.goto(project.surveyUrl);
        await expect(page).toHaveURL(/page=src%2Flogin/);
    });

    test('a participant logged out in one tab is logged out in their other tab within moments', async ({ participantPage, snap }) => {
        const surveyTab = participantPage;
        await openSurvey(surveyTab);

        const otherTab = await surveyTab.context().newPage();
        await otherTab.goto(logoutUrl({ cancelPopup: 'true' }));
        await expectLoggedOutPage(otherTab);

        await surveyTab.waitForURL(/page=src%2Flogout.*cancelPopup=true/, { timeout: 10000 });
        await expectLoggedOutPage(surveyTab);
        await expect(surveyTab.locator('.swal2-popup')).toHaveCount(0);
        await snap(surveyTab, 'survey tab logged out');
    });
});

// GHSA-g8c6-3wxm-2hpj: a session ID learned before the login must not give access to the logged-in session
test.describe('session ID at login', () => {
    test('logging in gives the participant session a new ID, and the ID from before the login does not open the survey', async ({ participantPage, newParticipantPage, snap }) => {
        const page = participantPage;
        await page.goto(project.surveyUrl);
        await expect(page).toHaveURL(/page=src%2Flogin/);
        const before = await participantSessionCookie(page);

        await submitLogin(page, participant.username, config.participantPassword);
        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="favorite_color"]')).toBeVisible();
        const after = await participantSessionCookie(page);
        expect(after.value).not.toBe(before.value);
        // The new cookie is set like the old one
        expect(cookieAttributes(after)).toEqual(cookieAttributes(before));
        await snap(page, 'survey after login');

        // Another browser with the ID from before the login is not logged in
        const other = await newParticipantPage();
        await other.context().addCookies([before]);
        expect(await sessionCheck(other)).toEqual({ redcap_session_active: false, redcappro_logged_in: false });
        await other.goto(project.surveyUrl);
        await expect(other).toHaveURL(/page=src%2Flogin/);
        await expect(other.locator('h2.title')).toHaveText('Login');
        await snap(other, 'old session ID sent to the login page');

        // The participant's own session kept its values under the new ID
        expect(await sessionCheck(page)).toEqual({ redcap_session_active: false, redcappro_logged_in: true });
        await page.goto(project.surveyUrl);
        await expect(page.locator('input[name="favorite_color"]')).toBeVisible();
    });
});

test.describe('REDCap user and participant sessions exclude each other', () => {
    test('a REDCap user logging in in the same browser ends the participant session on the survey', async ({ participantPage, snap }) => {
        const surveyTab = participantPage;
        await openSurvey(surveyTab);
        await snap(surveyTab, 'participant on the survey');

        const staffTab = await surveyTab.context().newPage();
        await login(staffTab, config.users.dan.username, config.users.dan.password);

        await surveyTab.waitForURL(/page=src%2Flogout.*cancelPopup=true/, { timeout: 10000 });
        await expectLoggedOutPage(surveyTab);
        await expect(surveyTab.locator('.swal2-popup')).toHaveCount(0);
        await snap(surveyTab, 'survey tab logged out without dialog');

        await surveyTab.goto(project.surveyUrl);
        await expect(surveyTab).toHaveURL(/page=src%2Flogin/);
    });

    // The survey's session check sends the survey tab to src/logout.php, which ends only the
    // participant's session
    test('the REDCap user who ended the participant session stays logged in to REDCap', async ({ participantPage, snap }) => {
        const surveyTab = participantPage;
        await openSurvey(surveyTab);

        const staffTab = await surveyTab.context().newPage();
        await login(staffTab, config.users.dan.username, config.users.dan.password);
        await surveyTab.waitForURL(/page=src%2Flogout.*cancelPopup=true/, { timeout: 10000 });
        await expectLoggedOutPage(surveyTab);

        await staffTab.goto(versionUrl('index.php?action=myprojects'));
        await expect(staffTab.locator('#username-reference')).toBeAttached();
        await snap(staffTab, 'REDCap user still logged in');
    });

    test('opening a REDCap-PRO page in a browser where a REDCap user is logged in logs that user out', async ({ browser, snap }) => {
        // A fresh login of its own: the saved sessions of the userPage fixtures must survive
        const context = await browser.newContext();
        try {
            const staffTab = await context.newPage();
            await login(staffTab, config.users.dan.username, config.users.dan.password);
            await staffTab.goto(versionUrl('index.php?action=myprojects'));
            await expect(staffTab.locator('#username-reference')).toBeAttached();
            await snap(staffTab, 'REDCap user logged in');

            const participantTab = await context.newPage();
            await participantTab.goto(project.surveyUrl);
            await expect(participantTab).toHaveURL(/page=src%2Flogin/);
            await snap(participantTab, 'participant login page');

            await staffTab.reload();
            await expect(staffTab.locator('#login_btn')).toBeVisible();
            await expect(staffTab.locator('#username-reference')).toHaveCount(0);
            await snap(staffTab, 'REDCap user logged out');
        } finally {
            await context.close();
        }
    });
});
