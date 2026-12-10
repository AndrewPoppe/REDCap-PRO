// @ts-check
/**
 * Multi-factor authentication with a security code sent by email: the settings that switch
 * it on, the 2-Step Login page, the code email, wrong and malformed codes, resending,
 * throttling, and how long a passed check lasts.
 *
 * Authenticator apps are not allowed system-wide in this file, so the email code is the
 * only method (07-mfa-authenticator.spec.js covers authenticator apps).
 */
const { test, expect } = require('../fixtures/test');
const {
    ROLE,
    SUBJECT,
    createTestProject,
    createParticipant,
    enrollParticipant,
    loginOnSurvey,
    submitLogin,
    setProjectMfa,
    waitForMfaCode,
    submitMfaCode,
    participantSessionCookie,
    cookieAttributes,
    moduleLogRows,
    unique,
} = require('../fixtures/rcpro');
const { moduleUrl, getModuleSettings, saveModuleSettings, asAdmin } = require('../fixtures/redcap');
const { config } = require('../fixtures/config');

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('../fixtures/rcpro').Participant} Participant */
/** @typedef {import('../fixtures/rcpro').TestProject} TestProject */

const TEXT = {
    mfaTitle: '2-Step Login',
    emailHeading: 'Check your email for the security code',
    codeSent: 'A 6-digit security code has been sent to the email address:',
    newCodeSent: 'A new security code has been sent to the email address:',
    enterBelow: 'Please enter it below to continue.',
    invalid: 'The security code you entered is invalid.',
    tooMuch: 'You are doing that too much.',
    mustBe6Digits: 'Code must be 6 digits (with no spaces)',
    mfaCard: 'Multi-Factor Authentication (MFA)',
    mfaCheckbox: 'Checking this will require MFA.',
    resetRequested: 'If a user account exists with the supplied username, a password reset email was sent to the email address associated with that account.',
};

const SYSTEM_SETTINGS = ['mfa-system', 'mfa-authenticator-app-system', 'mfa-require-admin'];

/** @type {TestProject} MFA switched on in beforeAll; alice is a REDCap-PRO manager */
let project;
/** @type {Record<string, any>} the values of SYSTEM_SETTINGS before this file ran */
let originalSystemSettings;

/** The settings every test in this file starts from: MFA allowed, authenticator apps not */
const BASELINE = { 'mfa-system': true, 'mfa-authenticator-app-system': false, 'mfa-require-admin': false };

test.beforeAll(async ({ browser }) => {
    await asAdmin(browser, async (adminPage) => {
        const saved = await getModuleSettings(adminPage, null);
        // An empty value removes a setting again that was not set before
        originalSystemSettings = Object.fromEntries(SYSTEM_SETTINGS.map((key) => [key, saved[key] ?? '']));
        await saveModuleSettings(adminPage, null, BASELINE);
        project = await createTestProject(adminPage, { title: 'MFA email', staff: { alice: ROLE.MANAGER } });
        await setProjectMfa(adminPage, project.pid, { mfa: true });
    });
});

test.afterAll(async ({ browser }) => {
    // Unset only when beforeAll failed before it changed anything
    if (!originalSystemSettings) return;
    await asAdmin(browser, (adminPage) => saveModuleSettings(adminPage, null, originalSystemSettings));
});

/** @param {Page} page */
const emailPanel = (page) => page.locator('#emailMFAContainer');

/** @param {Page} page */
const feedback = (page) => emailPanel(page).locator('.invalid-feedback');

/**
 * Log in on the survey and arrive on the 2-Step Login page, which emails a code.
 * @param {Page} page
 * @param {Participant} participant
 * @param {string} [surveyUrl]
 * @returns {Promise<string>} the emailed code
 */
async function loginToMfaPage(page, participant, surveyUrl = project.surveyUrl) {
    const since = Date.now();
    await loginOnSurvey(page, surveyUrl, participant);
    await expect(page).toHaveURL(/page=src%2Fmfa/);
    await expect(emailPanel(page)).toBeVisible();
    return (await waitForMfaCode(participant.email, since)).code;
}

/**
 * @param {Page} page
 * @param {Participant} participant
 * @param {string} [surveyUrl]
 */
async function expectSurvey(page, participant, surveyUrl = project.surveyUrl) {
    await expect(page).toHaveURL(surveyUrl);
    await expect(page.locator('input[name="survey_username"]')).toHaveValue(participant.username);
}

/** A 6-digit code that is not `code`. @param {string} code */
const otherCode = (code) => String(code === '999999' ? 100000 : Number(code) + 1);

test.describe('switching MFA on', () => {
    test('MFA is asked for only while both the system setting and the project setting are on', async ({ adminPage, newParticipantPage, mail, snap }) => {
        const switchProject = await createTestProject(adminPage, { title: 'MFA switch' });
        const participant = await createParticipant(adminPage, switchProject.pid);

        await adminPage.goto(moduleUrl('src/settings', { pid: switchProject.pid }));
        await expect(adminPage.locator('#settings-form')).toBeVisible();
        await expect(adminPage.getByText(TEXT.mfaCard, { exact: true })).toBeVisible();
        await expect(adminPage.getByLabel(TEXT.mfaCheckbox)).not.toBeChecked();
        // Authenticator apps are not allowed system-wide, so the project cannot allow them either
        await expect(adminPage.locator('#mfa-authenticator-app')).toHaveCount(0);
        await snap(adminPage, 'project settings with MFA off');

        const off = await newParticipantPage();
        await loginOnSurvey(off, switchProject.surveyUrl, participant);
        await expectSurvey(off, participant, switchProject.surveyUrl);

        await setProjectMfa(adminPage, switchProject.pid, { mfa: true });
        await expect(adminPage.getByLabel(TEXT.mfaCheckbox)).toBeChecked();
        await snap(adminPage, 'project settings with MFA on');
        const on = await newParticipantPage();
        await loginOnSurvey(on, switchProject.surveyUrl, participant);
        await expect(on).toHaveURL(/page=src%2Fmfa/);
        await expect(on.locator('h2.title')).toHaveText(TEXT.mfaTitle);

        await saveModuleSettings(adminPage, null, { 'mfa-system': false });
        try {
            await adminPage.goto(moduleUrl('src/settings', { pid: switchProject.pid }));
            await expect(adminPage.locator('#settings-form')).toBeVisible();
            await expect(adminPage.getByText(TEXT.mfaCard, { exact: true })).toHaveCount(0);
            await snap(adminPage, 'project settings with MFA off system-wide');

            await mail.deleteTo(participant.email);
            const systemOff = await newParticipantPage();
            await loginOnSurvey(systemOff, switchProject.surveyUrl, participant);
            await expectSurvey(systemOff, participant, switchProject.surveyUrl);
            await snap(systemOff, 'survey without MFA while MFA is off system-wide');
            await mail.expectNoEmail({ to: participant.email, subject: SUBJECT.MFA_CODE }, 1000);
        } finally {
            await saveModuleSettings(adminPage, null, BASELINE);
        }

        await setProjectMfa(adminPage, switchProject.pid, { mfa: false });
        await expect(adminPage.getByLabel(TEXT.mfaCheckbox)).not.toBeChecked();
        const projectOff = await newParticipantPage();
        await loginOnSurvey(projectOff, switchProject.surveyUrl, participant);
        await expectSurvey(projectOff, participant, switchProject.surveyUrl);
    });

    test('"Restrict MFA project settings to REDCap administrators" hides the MFA setting from study managers', async ({ adminPage, userPage, snap }) => {
        const alice = await userPage('alice');
        await alice.goto(moduleUrl('src/settings', { pid: project.pid }));
        await expect(alice.locator('#settings-form')).toBeVisible();
        await expect(alice.getByLabel(TEXT.mfaCheckbox)).toBeVisible();
        await snap(alice, 'manager sees the MFA setting');

        await saveModuleSettings(adminPage, null, { 'mfa-require-admin': true });
        try {
            await alice.reload();
            await expect(alice.locator('#settings-form')).toBeVisible();
            await expect(alice.getByText(TEXT.mfaCard, { exact: true })).toHaveCount(0);
            await snap(alice, 'manager without the MFA setting');

            await adminPage.goto(moduleUrl('src/settings', { pid: project.pid }));
            await expect(adminPage.getByLabel(TEXT.mfaCheckbox)).toBeVisible();
        } finally {
            await saveModuleSettings(adminPage, null, BASELINE);
        }
    });
});

test.describe('the security code email', () => {
    test('after the password the participant is sent a 6-digit code, and the code opens the survey', async ({ adminPage, participantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid, { firstName: 'Emma', lastName: 'Code' });
        const since = Date.now();
        await loginOnSurvey(participantPage, project.surveyUrl, participant);

        await expect(participantPage).toHaveURL(/page=src%2Fmfa/);
        await expect(participantPage.locator('h2.title')).toHaveText(TEXT.mfaTitle);
        const panel = emailPanel(participantPage);
        await expect(panel.locator('h4')).toHaveText(TEXT.emailHeading);
        await expect(panel).toContainText(`${TEXT.codeSent} ${participant.email} ${TEXT.enterBelow}`);
        await expect(panel.locator('input[name="mfa_token"]')).toHaveAttribute('placeholder', 'Enter 6-digit security code');
        // Email is the only method, so there is nothing to change to
        await expect(panel.getByRole('button', { name: 'Change method' })).toHaveCount(0);
        await expect(participantPage.locator('#mfaChoiceContainer')).toBeHidden();
        await snap(participantPage, 'email code page');

        const { code, email } = await waitForMfaCode(participant.email, since);
        expect(email.subject).toBe(SUBJECT.MFA_CODE);
        expect(email.from).toBe('noreply@REDCapPRO.com');
        expect(code).toMatch(/^[1-9]\d{5}$/);
        const body = email.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        expect(body).toContain('Please supply this security code in your survey login page.');
        expect(body).toContain('Note: This security code will expire after 5 minutes, but you can request a new code on the survey login page.');
        expect(body).toContain('If you did not request this security code, please contact a member of the study team.');
        expect((await mail.list({ to: participant.email, subject: SUBJECT.MFA_CODE, since })).length).toBe(1);

        await submitMfaCode(panel, code);
        await expectSurvey(participantPage, participant);
        await snap(participantPage, 'survey after the code');

        // The method that worked is remembered for the participant
        const rows = await moduleLogRows(adminPage, project.pid, participant.username, 'MFA Method Preference Stored');
        await expect(rows).toHaveCount(1);
        await snap(adminPage, 'module log');
    });

    test('a wrong code is rejected without a new email, and the right code still works afterwards', async ({ adminPage, participantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        const code = await loginToMfaPage(participantPage, participant);
        const sentAfterLogin = Date.now();

        await submitMfaCode(emailPanel(participantPage), otherCode(code));
        await expect(participantPage).toHaveURL(/page=src%2Fmfa/);
        await expect(feedback(participantPage)).toHaveText(TEXT.invalid);
        await expect(emailPanel(participantPage).locator('input[name="mfa_token"]')).toHaveClass(/is-invalid/);
        await snap(participantPage, 'wrong code');
        await mail.expectNoEmail({ to: participant.email, subject: SUBJECT.MFA_CODE, since: sentAfterLogin + 1000 }, 1000);

        await submitMfaCode(emailPanel(participantPage), code);
        await expectSurvey(participantPage, participant);
    });

    test('codes that are not 6 digits are stopped in the browser; spaces and dashes are ignored', async ({ adminPage, participantPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        const code = await loginToMfaPage(participantPage, participant);
        const panel = emailPanel(participantPage);
        const input = panel.locator('input[name="mfa_token"]');

        // The page sets the feedback text on every submit, so only the missing POST shows
        // that the browser stopped the form
        let posts = 0;
        const onRequest = (/** @type {import('@playwright/test').Request} */ request) => {
            if (request.method() === 'POST' && request.url().includes('src%2Fmfa')) posts++;
        };
        participantPage.on('request', onRequest);
        for (const value of ['12345', 'abcdef', '']) {
            await input.fill(value);
            await panel.locator('button[type="submit"]').click();
            expect(await input.evaluate((el) => /** @type {HTMLInputElement} */ (el).validity.valid)).toBe(false);
            await expect(panel.locator('form')).toHaveClass(/was-validated/);
            await expect(feedback(participantPage)).toHaveText(TEXT.mustBe6Digits);
            await expect(feedback(participantPage)).toBeVisible();
        }
        participantPage.off('request', onRequest);
        expect(posts).toBe(0);
        await snap(participantPage, 'malformed code blocked in the browser');

        // Sent without the page's own checks, the server treats a malformed code as a wrong one
        await input.fill('12ab56');
        await Promise.all([
            participantPage.waitForEvent('domcontentloaded'),
            panel.locator('form').evaluate((/** @type {HTMLFormElement} */ form) => form.submit()),
        ]);
        await expect(feedback(participantPage)).toHaveText(TEXT.invalid);
        await snap(participantPage, 'malformed code rejected by the server');

        await submitMfaCode(panel, `${code.slice(0, 3)} - ${code.slice(3)}`);
        await expectSurvey(participantPage, participant);
    });

    test('"Resend Code" emails a new code and the earlier code stops working', async ({ adminPage, participantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        const firstCode = await loginToMfaPage(participantPage, participant);
        await mail.deleteTo(participant.email);

        const since = Date.now();
        await expect(participantPage.getByText('Need a new security code?')).toBeVisible();
        await participantPage.getByRole('link', { name: 'Resend Code' }).click();
        await expect(participantPage).toHaveURL(/resend=true/);
        await expect(emailPanel(participantPage)).toContainText(`${TEXT.newCodeSent} ${participant.email}`);
        await snap(participantPage, 'new code sent');
        const { code: secondCode } = await waitForMfaCode(participant.email, since);

        await submitMfaCode(emailPanel(participantPage), firstCode);
        await expect(feedback(participantPage)).toHaveText(TEXT.invalid);
        await snap(participantPage, 'earlier code rejected');

        await submitMfaCode(emailPanel(participantPage), secondCode);
        await expectSurvey(participantPage, participant);
    });

    test('after ten code checks within a minute even the right code is refused', async ({ adminPage, participantPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        const code = await loginToMfaPage(participantPage, participant);

        for (let attempt = 1; attempt <= 10; attempt += 1) {
            await submitMfaCode(emailPanel(participantPage), otherCode(code));
            await expect(feedback(participantPage)).toHaveText(TEXT.invalid);
        }
        await snap(participantPage, 'tenth wrong code');

        await submitMfaCode(emailPanel(participantPage), code);
        await expect(participantPage).toHaveURL(/page=src%2Fmfa/);
        await expect(feedback(participantPage)).toHaveText(TEXT.tooMuch);
        await snap(participantPage, 'right code refused');
    });
});

// GHSA-g8c6-3wxm-2hpj: a session ID learned before the login or before the code must not open the survey
test.describe('session ID at login', () => {
    test('the session gets a new ID after the password and again after the code, and neither earlier ID opens the survey', async ({ adminPage, participantPage, newParticipantPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        const page = participantPage;
        await page.goto(project.surveyUrl);
        await expect(page).toHaveURL(/page=src%2Flogin/);
        const beforeLogin = await participantSessionCookie(page);

        const since = Date.now();
        await submitLogin(page, participant.username, config.participantPassword);
        await expect(page).toHaveURL(/page=src%2Fmfa/);
        await expect(emailPanel(page)).toBeVisible();
        const beforeCode = await participantSessionCookie(page);
        expect(beforeCode.value).not.toBe(beforeLogin.value);

        const { code } = await waitForMfaCode(participant.email, since);
        await submitMfaCode(emailPanel(page), code);
        await expectSurvey(page, participant);
        const afterCode = await participantSessionCookie(page);
        expect(afterCode.value).not.toBe(beforeCode.value);
        expect(afterCode.value).not.toBe(beforeLogin.value);
        // The new cookie is set like the old one
        expect(cookieAttributes(afterCode)).toEqual(cookieAttributes(beforeLogin));
        await snap(page, 'survey after the code');

        // Another browser with either earlier ID is not logged in: not even to the 2-Step Login page
        for (const { label, cookie } of [{ label: 'before the login', cookie: beforeLogin }, { label: 'before the code', cookie: beforeCode }]) {
            const other = await newParticipantPage();
            await other.context().addCookies([cookie]);
            await other.goto(project.surveyUrl);
            await expect(other, `session ID from ${label}`).toHaveURL(/page=src%2Flogin/);
            await expect(other.locator('h2.title')).toHaveText('Login');
        }

        // The participant's own session kept its values under the new ID
        await page.goto(project.surveyUrl);
        await expectSurvey(page, participant);
    });

    // Opening a reset link logs the participant in and passes the second factor with no other input
    test('opening a password reset link gives the session a new ID, and the ID from before does not open the survey', async ({ adminPage, participantPage, newParticipantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await mail.deleteTo(participant.email);
        const page = participantPage;
        await page.goto(project.surveyUrl);
        await expect(page).toHaveURL(/page=src%2Flogin/);
        const before = await participantSessionCookie(page);

        await page.goto(moduleUrl('src/forgot-password', { pid: project.pid, noAuth: true }));
        await page.locator('input[name="username"]').fill(participant.username);
        await page.locator('input[type="submit"]').click();
        await expect(page.getByText(TEXT.resetRequested)).toBeVisible();
        const resetEmail = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
        const link = /** @type {string} */ (resetEmail.links.find((href) => href.includes('reset-password')));
        expect((await participantSessionCookie(page)).value, 'the reset request does not log in').toBe(before.value);

        await page.goto(link);
        await expect(page.locator('input[name="new_password"]')).toBeVisible();
        const after = await participantSessionCookie(page);
        expect(after.value).not.toBe(before.value);
        expect(cookieAttributes(after)).toEqual(cookieAttributes(before));
        await snap(page, 'reset password page');

        const other = await newParticipantPage();
        await other.context().addCookies([before]);
        await other.goto(project.surveyUrl);
        await expect(other).toHaveURL(/page=src%2Flogin/);
        await expect(other.locator('h2.title')).toHaveText('Login');

        // The participant's own session is logged in and past the second factor under the new ID
        await page.goto(project.surveyUrl);
        await expectSurvey(page, participant);
    });
});

test.describe('how long a passed check lasts', () => {
    test('the check holds for the rest of the session, also in another MFA project, and is asked again in a new session', async ({ adminPage, participantPage, newParticipantPage, mail, snap }) => {
        const otherProject = await createTestProject(adminPage, { title: 'MFA email second project' });
        await setProjectMfa(adminPage, otherProject.pid, { mfa: true });
        const participant = await createParticipant(adminPage, project.pid);
        await enrollParticipant(adminPage, otherProject.pid, participant.email);

        const code = await loginToMfaPage(participantPage, participant);
        await submitMfaCode(emailPanel(participantPage), code);
        await expectSurvey(participantPage, participant);

        await mail.deleteTo(participant.email);
        await participantPage.goto(project.surveyUrl);
        await expectSurvey(participantPage, participant);
        await participantPage.goto(otherProject.surveyUrl);
        await expectSurvey(participantPage, participant, otherProject.surveyUrl);
        await snap(participantPage, 'second project survey without a new code');
        await mail.expectNoEmail({ to: participant.email, subject: SUBJECT.MFA_CODE }, 1000);

        const nextSession = await newParticipantPage();
        const nextCode = await loginToMfaPage(nextSession, participant);
        await snap(nextSession, 'new session asks again');
        await submitMfaCode(emailPanel(nextSession), nextCode);
        await expectSurvey(nextSession, participant);
    });

    // Deliberate: the reset link was emailed to the participant, which proves the same as an
    // emailed code (src/reset-password.php marks the session as MFA-verified).
    test('a session started from a password reset link reaches the survey without a code', async ({ adminPage, participantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await mail.deleteTo(participant.email);
        await participantPage.goto(moduleUrl('src/forgot-password', { pid: project.pid, noAuth: true }));
        await participantPage.locator('input[name="username"]').fill(participant.username);
        await participantPage.locator('input[type="submit"]').click();
        await expect(participantPage.getByText(TEXT.resetRequested)).toBeVisible();
        const resetEmail = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
        const link = /** @type {string} */ (resetEmail.links.find((href) => href.includes('reset-password')));

        await participantPage.goto(link);
        await participantPage.locator('input[name="new_password"]').fill(config.participantPassword);
        await participantPage.locator('input[name="confirm_password"]').fill(config.participantPassword);
        await participantPage.locator('input[type="submit"]').click();
        await expect(participantPage.locator('h2.title')).toHaveText('Password Successfully Reset');
        await snap(participantPage, 'password reset');

        await participantPage.goto(project.surveyUrl);
        await expectSurvey(participantPage, participant);
        await snap(participantPage, 'survey without a code');
        await mail.expectNoEmail({ to: participant.email, subject: SUBJECT.MFA_CODE }, 1000);
    });
});

test.describe('a participant who has passed only the password', () => {
    // The redirect to the 2-Step Login page must not carry the survey in its body (GHSA-rpwh-6cgw-886c)
    test('is redirected to the 2-Step Login page without being sent the survey', async ({ adminPage, participantPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await loginToMfaPage(participantPage, participant);
        await snap(participantPage, 'waiting for the code');

        const response = await participantPage.request.get(project.surveyUrl, { maxRedirects: 0 });
        expect(response.status()).toBe(302);
        expect(response.headers().location).toContain('page=src%2Fmfa');
        const body = await response.text();
        expect(body).not.toContain('favorite_color');
        expect(body).not.toContain('survey_username');
    });

    // GHSA-7w53-j8g4-595v: without authenticator apps in the project, only the email code counts
    test('cannot get an authenticator app secret or pass with an authenticator app code', async ({ adminPage, participantPage }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await loginToMfaPage(participantPage, participant);

        const instructions = await participantPage.evaluate(() => /** @type {any} */ (window).rcpro.ajax('showMFAInfo', []));
        expect(instructions).toBeNull();

        const csrf = await emailPanel(participantPage).locator('input[name="redcap_csrf_token"]').inputValue();
        const posted = await participantPage.request.post(participantPage.url(), {
            form: { mfa_token: '123456', authApp: 'true', redcap_csrf_token: csrf },
            maxRedirects: 0,
        });
        expect(posted.status()).toBe(200);
        expect(await posted.text()).toContain(TEXT.invalid);

        const survey = await participantPage.request.get(project.surveyUrl, { maxRedirects: 0 });
        expect(survey.status()).toBe(302);
        expect(survey.headers().location).toContain('page=src%2Fmfa');
        await expect(await moduleLogRows(adminPage, project.pid, participant.username, 'MFA Secret Stored')).toHaveCount(0);
    });

    test('cannot submit the survey', async ({ adminPage, participantPage }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await loginToMfaPage(participantPage, participant);

        const color = unique('password-only');
        const response = await participantPage.request.post(project.surveyUrl, {
            form: {
                favorite_color: color,
                survey_username: participant.username,
                form_1_complete: '2',
                __page__: '1',
                'submit-action': 'submit-btn-saverecord',
            },
            maxRedirects: 0,
        });
        // Sent to the 2-Step Login page, like a request for the survey page
        expect(response.status()).toBe(302);
        expect(response.headers().location).toContain('page=src%2Fmfa');
        const records = await project.api.exportRecords();
        expect(records.some((r) => r.favorite_color === color)).toBe(false);
    });

    // The survey queue needs the second login step too (GHSA-p2h9-f9p5-h65p)
    test('is sent from the survey queue to the 2-Step Login page, and the code leads back to the queue', async ({ adminPage, participantPage, snap }) => {
        const queueProject = await createTestProject(adminPage, { title: 'MFA email, survey queue', surveyQueue: true });
        await setProjectMfa(adminPage, queueProject.pid, { mfa: true });
        const participant = await createParticipant(adminPage, queueProject.pid);
        const record = unique('rec');
        await queueProject.api.importRecords([{ record_id: record }]);
        const link = (await queueProject.api.surveyQueueLink(record)).trim();

        const code = await loginToMfaPage(participantPage, participant, link);
        await expect(participantPage.locator('#table-survey_queue')).toHaveCount(0);
        await snap(participantPage, 'waiting for the code');

        const response = await participantPage.request.get(link, { maxRedirects: 0 });
        expect(response.status()).toBe(302);
        expect(response.headers().location).toContain('page=src%2Fmfa');
        expect(await response.text()).not.toContain('table-survey_queue');
        const queueAlone = await participantPage.request.get(link, { headers: { 'X-Requested-With': 'XMLHttpRequest' }, maxRedirects: 0 });
        expect(queueAlone.status()).toBe(403);
        expect(await queueAlone.text()).not.toContain('table-survey_queue');

        await submitMfaCode(emailPanel(participantPage), code);
        await expect(participantPage).toHaveURL(link);
        await expect(participantPage.locator('#table-survey_queue')).toContainText('Form 1');
        await snap(participantPage, 'survey queue after the code');
    });
});
