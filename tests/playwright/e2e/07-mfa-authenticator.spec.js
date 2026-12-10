// @ts-check
/**
 * Multi-factor authentication with an authenticator app: the settings that allow it, the
 * choice between app and email, first-time setup (secret and QR code, only after the email
 * code), codes from the app, the emailed setup instructions, switching between the two
 * methods, and projects that allow only the email code (GHSA-7w53-j8g4-595v).
 *
 * Codes are generated with fixtures/totp.js from the secret the module shows, as an
 * authenticator app would.
 */
const jsQR = require('jsqr');
const { PNG } = require('pngjs');
const { test, expect } = require('../fixtures/test');
const {
    SUBJECT,
    createTestProject,
    createParticipant,
    enrollParticipant,
    loginOnSurvey,
    setProjectMfa,
    waitForMfaCode,
    submitMfaCode,
    moduleLogRows,
} = require('../fixtures/rcpro');
const { moduleUrl, getModuleSettings, saveModuleSettings, asAdmin } = require('../fixtures/redcap');
const { Mailpit } = require('../fixtures/mailpit');
const { totp, secondsLeftInStep } = require('../fixtures/totp');

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('../fixtures/rcpro').Participant} Participant */
/** @typedef {import('../fixtures/rcpro').TestProject} TestProject */

const TEXT = {
    intro: 'For security purposes, you are being asked to provide a security code in addition to your username and password.',
    choose: 'Choose the method you would like to use to obtain the security code.',
    appOption: 'Authenticator App',
    appOptionHint: 'Use an app on your mobile device to generate a security code. Instructions will be provided.',
    emailOption: 'Email',
    emailOptionHint: 'Have a security code sent to your email address.',
    appHeading: 'Enter the code from your Authenticator App',
    appExamples: 'Examples of authenticator apps are Google Authenticator and Microsoft Authenticator',
    emailHeading: 'Check your email for the security code',
    emailFirst: 'Before you set up an authenticator app, enter the security code sent to your email address.',
    setupLink: 'How do I set up my authenticator app?',
    sendInstructions: 'Send instructions to my email address',
    continueWithoutApp: 'Continue without setting up an authenticator app',
    resendCode: 'Resend Code',
    instructionsTitle: 'Authenticator App Instructions',
    shownOnce: 'Please Note: These instructions will only be displayed once.',
    step2: 'Step 2: Scan the QR code below with your authenticator app',
    instructionsSent: 'Sent email with Authenticator info',
    linkInvalid: 'Something went wrong. Try requesting another email.',
    invalid: 'The security code you entered is invalid.',
    appCheckbox: 'Allow MFA Authenticator App',
    mfaCheckbox: 'Checking this will require MFA.',
};

const SYSTEM_SETTINGS = ['mfa-system', 'mfa-authenticator-app-system', 'mfa-require-admin'];

/** The settings every test in this file starts from: MFA and authenticator apps allowed */
const BASELINE = { 'mfa-system': true, 'mfa-authenticator-app-system': true, 'mfa-require-admin': false };

/** @type {TestProject} MFA with authenticator apps switched on in beforeAll */
let project;
/** @type {Record<string, any>} the values of SYSTEM_SETTINGS before this file ran */
let originalSystemSettings;

test.beforeAll(async ({ browser }) => {
    await asAdmin(browser, async (adminPage) => {
        const saved = await getModuleSettings(adminPage, null);
        // An empty value removes a setting again that was not set before
        originalSystemSettings = Object.fromEntries(SYSTEM_SETTINGS.map((key) => [key, saved[key] ?? '']));
        await saveModuleSettings(adminPage, null, BASELINE);
        project = await createTestProject(adminPage, { title: 'MFA authenticator' });
        await setProjectMfa(adminPage, project.pid, { mfa: true, authenticatorApp: true });
    });
});

test.afterAll(async ({ browser }) => {
    // Unset only when beforeAll failed before it changed anything
    if (!originalSystemSettings) return;
    await asAdmin(browser, (adminPage) => saveModuleSettings(adminPage, null, originalSystemSettings));
});

/** @param {Page} page */
const appPanel = (page) => page.locator('#mfaAuthenticatorContainer');
/** @param {Page} page */
const emailPanel = (page) => page.locator('#emailMFAContainer');
/** @param {Page} page */
const choicePanel = (page) => page.locator('#mfaChoiceContainer');
/** @param {Page} page @param {string} name */
const option = (page, name) => choicePanel(page).locator('.mfa-option', { hasText: name });

/**
 * The code an authenticator app shows now (or `offset` 30-second steps away from now).
 * @param {string} secret
 * @param {number} [offset]
 */
async function appCode(secret, offset = 0) {
    // Elapsed time matters here: a code generated in the last seconds of its step could reach
    // the server in the next step, so wait for the next step to begin instead.
    if (secondsLeftInStep() < 5) {
        await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 250));
    }
    return totp(secret, { offset });
}

/**
 * A 6-digit code that no step within three of the current one produces.
 * @param {string} secret
 */
function wrongCode(secret) {
    const valid = [-3, -2, -1, 0, 1, 2, 3].map((offset) => totp(secret, { offset }));
    let code = 123456;
    while (valid.includes(String(code))) code += 1;
    return String(code);
}

/**
 * Log in on the survey and arrive on the 2-Step Login page.
 * @param {Page} page
 * @param {Participant} participant
 */
async function loginToMfaPage(page, participant) {
    await loginOnSurvey(page, project.surveyUrl, participant);
    await expect(page).toHaveURL(/page=src%2Fmfa/);
}

/**
 * @param {Page} page
 * @param {Participant} participant
 */
async function expectSurvey(page, participant) {
    await expect(page).toHaveURL(project.surveyUrl);
    await expect(page.locator('input[name="survey_username"]')).toHaveValue(participant.username);
}

/**
 * On the authenticator app form, ask for the setup instructions: the email code comes first,
 * then the instructions open. Leaves the instructions dialog open and returns the secret it shows.
 * @param {Page} page
 * @param {Participant} participant
 */
async function setUpAfterEmailCode(page, participant) {
    // A code emailed earlier (e.g. when the page opened) must not be taken for the new one
    await new Mailpit().deleteTo(participant.email);
    const since = Date.now();
    await appPanel(page).getByText(TEXT.setupLink).click();
    await expect(emailPanel(page)).toBeVisible();
    await expect(emailPanel(page).locator('#authenticatorAppSetupHint')).toBeVisible();
    await expect(emailPanel(page).locator('#authenticatorAppSetupHint')).toHaveText(TEXT.emailFirst);
    await expect(appPanel(page)).toBeHidden();
    const { code } = await waitForMfaCode(participant.email, since);
    await submitMfaCode(emailPanel(page), code);
    const modal = page.locator('#authAppInfoModal');
    await expect(modal).toBeVisible();
    await expect(appPanel(page)).toBeVisible();
    await expect(modal.locator('#authAppAccountKey')).toHaveText(/^[A-Z2-7]{16}$/);
    return /** @type {string} */ (await modal.locator('#authAppAccountKey').textContent());
}

/**
 * The first-time route through the MFA page: choose the authenticator app, ask for the setup
 * instructions and enter the email code. Leaves the instructions dialog open and returns the
 * secret it shows.
 * @param {Page} page
 * @param {Participant} participant
 */
async function openSetupInstructions(page, participant) {
    await loginToMfaPage(page, participant);
    await option(page, TEXT.appOption).click();
    return setUpAfterEmailCode(page, participant);
}

/**
 * A participant who has set up the authenticator app and used it once.
 * @param {import('@playwright/test').Page} adminPage
 * @param {() => Promise<Page>} newParticipantPage
 * @returns {Promise<Participant & {secret: string}>}
 */
async function participantWithApp(adminPage, newParticipantPage) {
    const participant = await createParticipant(adminPage, project.pid);
    const page = await newParticipantPage();
    const secret = await openSetupInstructions(page, participant);
    await page.locator('#authAppInfoModal button.btn-close').click();
    await submitMfaCode(appPanel(page), await appCode(secret));
    await expectSurvey(page, participant);
    return { ...participant, secret };
}

test.describe('project settings', () => {
    test('the authenticator app can be allowed only while the system allows it and MFA is ticked', async ({ adminPage, participantPage, snap }) => {
        const settingsProject = await createTestProject(adminPage, { title: 'MFA authenticator settings' });
        const openSettings = async () => {
            await adminPage.goto(moduleUrl('src/settings', { pid: settingsProject.pid }));
            await expect(adminPage.locator('#settings-form')).toBeVisible();
        };
        const mfaCheckbox = adminPage.getByLabel(TEXT.mfaCheckbox);
        const appCheckbox = adminPage.getByLabel(TEXT.appCheckbox);

        await openSettings();
        await mfaCheckbox.check();
        await expect(appCheckbox).toBeEnabled();
        await snap(adminPage, 'authenticator setting enabled by ticking MFA');
        await mfaCheckbox.uncheck();
        await expect(appCheckbox).toBeDisabled();

        await setProjectMfa(adminPage, settingsProject.pid, { mfa: true, authenticatorApp: true });
        await openSettings();
        await expect(mfaCheckbox).toBeChecked();
        await expect(appCheckbox).toBeChecked();
        // Unticking MFA disables the authenticator checkbox, so saving drops that setting too
        await setProjectMfa(adminPage, settingsProject.pid, { mfa: false });
        await openSettings();
        await mfaCheckbox.check();
        await expect(appCheckbox).not.toBeChecked();

        await saveModuleSettings(adminPage, null, { 'mfa-authenticator-app-system': false });
        try {
            await adminPage.goto(moduleUrl('src/settings', { pid: settingsProject.pid }));
            await expect(adminPage.locator('#settings-form')).toBeVisible();
            await expect(adminPage.getByLabel(TEXT.mfaCheckbox)).toBeVisible();
            await expect(adminPage.locator('#mfa-authenticator-app')).toHaveCount(0);
            await snap(adminPage, 'no authenticator setting while the system does not allow it');
        } finally {
            await saveModuleSettings(adminPage, null, BASELINE);
        }

        await setProjectMfa(adminPage, settingsProject.pid, { mfa: true, authenticatorApp: false });
        const participant = await createParticipant(adminPage, settingsProject.pid);
        await loginOnSurvey(participantPage, settingsProject.surveyUrl, participant);
        await expect(participantPage).toHaveURL(/page=src%2Fmfa/);
        await expect(emailPanel(participantPage).locator('h4')).toHaveText(TEXT.emailHeading);
        await expect(choicePanel(participantPage)).toBeHidden();
        await expect(participantPage.getByRole('button', { name: 'Change method' })).toHaveCount(0);
        await snap(participantPage, 'email only in a project without the authenticator app');
    });

    test('the authenticator-app checkbox starts disabled on a project without MFA', async ({ adminPage }) => {
        const settingsProject = await createTestProject(adminPage, { title: 'MFA authenticator checkbox' });
        await adminPage.goto(moduleUrl('src/settings', { pid: settingsProject.pid }));
        await expect(adminPage.locator('#settings-form')).toBeVisible();
        await expect(adminPage.getByLabel(TEXT.mfaCheckbox)).not.toBeChecked();
        await expect(adminPage.getByLabel(TEXT.appCheckbox)).toBeDisabled();
    });
});

test.describe('first-time setup and later logins', () => {
    test.describe.configure({ mode: 'serial' });

    /** @type {Participant} */
    let participant;
    /** @type {string} */
    let secret;

    test('a new participant chooses the app, passes the email code, sets up the app from the secret and QR code, and a code from it opens the survey', async ({ adminPage, participantPage, mail, snap }) => {
        participant = await createParticipant(adminPage, project.pid);
        const since = Date.now();
        await loginToMfaPage(participantPage, participant);

        const choice = choicePanel(participantPage);
        await expect(choice).toBeVisible();
        await expect(choice).toContainText(TEXT.intro);
        await expect(choice).toContainText(TEXT.choose);
        await expect(option(participantPage, TEXT.appOption)).toContainText(TEXT.appOptionHint);
        await expect(option(participantPage, TEXT.emailOptionHint)).toContainText(TEXT.emailOption);
        await expect(appPanel(participantPage)).toBeHidden();
        await expect(emailPanel(participantPage)).toBeHidden();
        await snap(participantPage, 'choice of method');

        await option(participantPage, TEXT.appOption).click();
        await expect(appPanel(participantPage).locator('h4')).toHaveText(TEXT.appHeading);
        await expect(appPanel(participantPage)).toContainText(TEXT.appExamples);
        await expect(appPanel(participantPage).locator('input[name="mfa_token"]')).toHaveAttribute('placeholder', 'Enter the security code');
        await expect(appPanel(participantPage)).toContainText(`Need help? ${TEXT.setupLink}`);
        await snap(participantPage, 'authenticator app form');
        // Choosing the app sends no email code; asking for the setup instructions does
        await mail.expectNoEmail({ to: participant.email, subject: SUBJECT.MFA_CODE, since }, 1000);

        // GHSA-7w53-j8g4-595v: the secret is shown only after the email code
        await appPanel(participantPage).getByText(TEXT.setupLink).click();
        await expect(emailPanel(participantPage).locator('#authenticatorAppSetupHint')).toBeVisible();
        await expect(emailPanel(participantPage).locator('#authenticatorAppSetupHint')).toHaveText(TEXT.emailFirst);
        await expect(participantPage.locator('#authAppInfoModal')).toBeHidden();
        await snap(participantPage, 'email code before the setup instructions');
        const { code } = await waitForMfaCode(participant.email, since);
        await submitMfaCode(emailPanel(participantPage), code);
        const modal = participantPage.locator('#authAppInfoModal');
        await expect(modal).toBeVisible();
        await expect(modal.locator('#authAppInfoLabel')).toHaveText(TEXT.instructionsTitle);
        await expect(modal).toContainText(TEXT.shownOnce);
        await modal.getByRole('button', { name: TEXT.step2 }).click();
        await expect(modal.locator('#authAppAccountName')).toHaveText(participant.username);
        await expect(modal.locator('#authAppAccountKey')).toHaveText(/^[A-Z2-7]{16}$/);
        await expect(modal.getByText('Time-based')).toBeVisible();
        await expect(modal.locator('#authenticatorAppQr')).toBeVisible();
        await snap(participantPage, 'setup instructions with QR code');
        secret = /** @type {string} */ (await modal.locator('#authAppAccountKey').textContent());

        const qrUrl = /** @type {string} */ (await modal.locator('#authenticatorAppQr').getAttribute('src'));
        await expect(modal.locator('#authenticatorAppUrl')).toHaveAttribute('href', qrUrl);
        const otpauth = /** @type {string} */ (new URL(qrUrl).searchParams.get('otpauth'));
        const label = `otpauth://totp/REDCapPRO \\((.+)\\):${participant.username}`;
        expect(otpauth).toMatch(new RegExp(`^${label}\\?secret=${secret}&issuer=REDCapPRO \\(\\1\\)$`));

        const image = await participantPage.request.get(qrUrl);
        expect(image.headers()['content-type']).toBe('image/png');
        const png = PNG.sync.read(await image.body());
        expect(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data).toBe(otpauth);

        // The QR page only draws the participant's own secret
        const forged = new URL(qrUrl);
        forged.searchParams.set('otpauth', otpauth.replace(secret, 'AAAAAAAAAAAAAAAA'));
        const refused = await participantPage.request.get(forged.toString(), { maxRedirects: 0 });
        expect(refused.status()).toBe(302);
        expect(refused.headers().location).toContain('page=src%2Flogin');

        await modal.locator('button.btn-close').click();
        await expect(modal).toBeHidden();
        await submitMfaCode(appPanel(participantPage), await appCode(secret));
        await expectSurvey(participantPage, participant);
        await snap(participantPage, 'survey after the app code');

        await expect(await moduleLogRows(adminPage, project.pid, participant.username, 'MFA Secret Stored')).toHaveCount(1);
        await expect(await moduleLogRows(adminPage, project.pid, participant.username, 'MFA Secret Confirmed')).toHaveCount(1);
        // Once for the email code, once for the app
        await expect(await moduleLogRows(adminPage, project.pid, participant.username, 'MFA Method Preference Stored')).toHaveCount(2);
        await snap(adminPage, 'module log');
    });

    test('at the next login only the app code is asked for and the secret is no longer shown', async ({ participantPage, mail, snap }) => {
        await mail.deleteTo(participant.email);
        await loginToMfaPage(participantPage, participant);
        await expect(appPanel(participantPage)).toBeVisible();
        await expect(choicePanel(participantPage)).toBeHidden();
        await expect(appPanel(participantPage)).toContainText(`Need help? ${TEXT.sendInstructions}`);
        await expect(participantPage.getByText(TEXT.setupLink)).toHaveCount(0);
        await snap(participantPage, 'returning participant');

        const instructions = await participantPage.evaluate(() => /** @type {any} */ (window).rcpro.ajax('showMFAInfo', []));
        expect(instructions).toBeNull();

        await submitMfaCode(appPanel(participantPage), await appCode(secret));
        await expectSurvey(participantPage, participant);
        await mail.expectNoEmail({ to: participant.email, subject: SUBJECT.MFA_CODE }, 1000);
    });

    test('wrong codes and codes from more than two steps ago are rejected; a code from the step before, typed with a dash, is accepted', async ({ participantPage, snap }) => {
        await loginToMfaPage(participantPage, participant);
        const feedback = appPanel(participantPage).locator('.invalid-feedback');

        await submitMfaCode(appPanel(participantPage), wrongCode(secret));
        await expect(feedback).toHaveText(TEXT.invalid);
        await expect(appPanel(participantPage)).toBeVisible();
        await snap(participantPage, 'wrong code');

        await submitMfaCode(appPanel(participantPage), await appCode(secret, -3));
        await expect(feedback).toHaveText(TEXT.invalid);
        await snap(participantPage, 'code from three steps ago');

        const code = await appCode(secret, -1);
        await submitMfaCode(appPanel(participantPage), `${code.slice(0, 3)}-${code.slice(3)}`);
        await expectSurvey(participantPage, participant);
    });

    test('"Change method" leads to the email code, which then becomes the method offered first', async ({ participantPage, newParticipantPage, mail, snap }) => {
        await loginToMfaPage(participantPage, participant);
        await appPanel(participantPage).getByRole('button', { name: 'Change method' }).click();
        await expect(choicePanel(participantPage)).toBeVisible();
        const since = Date.now();
        await option(participantPage, TEXT.emailOption).click();
        await expect(emailPanel(participantPage).locator('h4')).toHaveText(TEXT.emailHeading);
        await snap(participantPage, 'email chosen instead');
        const { code } = await waitForMfaCode(participant.email, since);
        await submitMfaCode(emailPanel(participantPage), code);
        await expectSurvey(participantPage, participant);

        const next = await newParticipantPage();
        const nextSince = Date.now();
        await loginToMfaPage(next, participant);
        await expect(emailPanel(next)).toBeVisible();
        await expect(choicePanel(next)).toBeHidden();
        await waitForMfaCode(participant.email, nextSince);
        await snap(next, 'email offered first');

        // The app still works from the email page, and makes the app the first choice again
        await emailPanel(next).getByRole('button', { name: 'Change method' }).click();
        await option(next, TEXT.appOption).click();
        await submitMfaCode(appPanel(next), await appCode(secret));
        await expectSurvey(next, participant);

        // The code email of the previous login has arrived (waitForMfaCode above); clear it
        // so that a code sent for this login cannot be confused with it
        await mail.deleteTo(participant.email);
        const third = await newParticipantPage();
        await loginToMfaPage(third, participant);
        await expect(appPanel(third)).toBeVisible();
        await mail.expectNoEmail({ to: participant.email, subject: SUBJECT.MFA_CODE }, 1000);
    });
});

test.describe('setup instructions by email', () => {
    test('the emailed link shows the same secret once, a newer email replaces it, and opening it counts as the second factor', async ({ adminPage, participantPage, newParticipantPage, mail, snap }) => {
        const participant = await participantWithApp(adminPage, newParticipantPage);
        await loginToMfaPage(participantPage, participant);

        /** @returns {Promise<string>} the link in the email */
        const requestInstructions = async () => {
            await mail.deleteTo(participant.email);
            await appPanel(participantPage).getByText(TEXT.sendInstructions).click();
            await expect(participantPage.locator('#successToast .message')).toHaveText(TEXT.instructionsSent);
            const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.AUTHENTICATOR_INFO });
            const body = email.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
            expect(body).toContain('You have requested information about setting up an authenticator app for REDCapPRO.');
            expect(body).toContain('To set up your authenticator app, click here');
            return /** @type {string} */ (email.links.find((href) => href.includes('authenticator-app-info')));
        };
        const firstLink = await requestInstructions();
        await snap(participantPage, 'instructions sent');
        const secondLink = await requestInstructions();
        expect(new URL(secondLink).searchParams.get('t')).toMatch(/^[0-9a-f]{64}$/);

        const replaced = await newParticipantPage();
        await replaced.goto(firstLink);
        await expect(replaced.locator('h2.title')).toHaveText(TEXT.instructionsTitle);
        await expect(replaced.getByText(TEXT.linkInvalid)).toBeVisible();
        await snap(replaced, 'replaced link');

        const info = await newParticipantPage();
        await info.goto(secondLink);
        await expect(info.locator('h2.title')).toHaveText(TEXT.instructionsTitle);
        await info.getByRole('button', { name: TEXT.step2 }).click();
        await expect(info.locator('#authAppAccountName')).toHaveText(participant.username);
        await expect(info.locator('#authAppAccountKey')).toHaveText(participant.secret);
        await expect(info.locator('#authenticatorAppQr')).toBeVisible();
        const qrUrl = /** @type {string} */ (await info.locator('#authenticatorAppQr').getAttribute('src'));
        expect(new URL(qrUrl).searchParams.get('otpauth')).toContain(`secret=${participant.secret}&`);
        await snap(info, 'instructions page');

        // Deliberate (src/authenticator-app-info.php): the link proves access to the
        // participant's email, so the session it opens needs no further code
        await info.goto(project.surveyUrl);
        await expectSurvey(info, participant);

        const reused = await newParticipantPage();
        await reused.goto(secondLink);
        await expect(reused.getByText(TEXT.linkInvalid)).toBeVisible();
    });

    // GHSA-7w53-j8g4-595v
    test('the emailed link shows no secret, and creates none, while the participant has no confirmed app', async ({ adminPage, participantPage, newParticipantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await loginToMfaPage(participantPage, participant);
        await mail.deleteTo(participant.email);
        await participantPage.waitForFunction(() => typeof (/** @type {any} */ (window).rcpro?.ajax) === 'function');
        const sent = await participantPage.evaluate(() => /** @type {any} */ (window).rcpro.ajax('sendMFAInfo', []));
        expect(sent).toBeTruthy();
        const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.AUTHENTICATOR_INFO });
        const link = /** @type {string} */ (email.links.find((href) => href.includes('authenticator-app-info')));

        const info = await newParticipantPage();
        await info.goto(link);
        await expect(info.locator('h2.title')).toHaveText(TEXT.instructionsTitle);
        await expect(info.getByText(TEXT.linkInvalid)).toBeVisible();
        await expect(info.locator('#authAppAccountKey')).toHaveCount(0);
        await snap(info, 'instructions link without an app');
        await expect(await moduleLogRows(adminPage, project.pid, participant.username, 'MFA Secret Stored')).toHaveCount(0);
    });
});

test.describe('the setup after the email code', () => {
    test('a resent or mistyped email code still leads to the setup, and the participant may go on without finishing it', async ({ adminPage, participantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await loginToMfaPage(participantPage, participant);
        await option(participantPage, TEXT.appOption).click();
        await mail.deleteTo(participant.email);
        await appPanel(participantPage).getByText(TEXT.setupLink).click();
        const hint = emailPanel(participantPage).locator('#authenticatorAppSetupHint');
        await expect(hint).toBeVisible();
        await waitForMfaCode(participant.email);

        await mail.deleteTo(participant.email);
        await Promise.all([
            participantPage.waitForEvent('domcontentloaded'),
            emailPanel(participantPage).getByRole('link', { name: TEXT.resendCode }).click(),
        ]);
        await expect(hint).toBeVisible();
        await snap(participantPage, 'code resent during the setup');
        const { code } = await waitForMfaCode(participant.email);

        await submitMfaCode(emailPanel(participantPage), String((Number(code) + 1) % 1000000).padStart(6, '0'));
        await expect(emailPanel(participantPage).locator('.invalid-feedback')).toHaveText(TEXT.invalid);
        await expect(hint).toBeVisible();

        await submitMfaCode(emailPanel(participantPage), code);
        const modal = participantPage.locator('#authAppInfoModal');
        await expect(modal).toBeVisible();
        await modal.locator('button.btn-close').click();
        await expect(modal).toBeHidden();
        await expect(appPanel(participantPage)).toBeVisible();
        await snap(participantPage, 'setup left unfinished');
        await appPanel(participantPage).getByRole('link', { name: TEXT.continueWithoutApp }).click();
        await expectSurvey(participantPage, participant);
    });
});

// GHSA-7w53-j8g4-595v
test.describe('a participant who has passed only the password', () => {
    test('cannot get a secret, and no code passes without a confirmed app', async ({ adminPage, participantPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await loginToMfaPage(participantPage, participant);

        await participantPage.waitForFunction(() => typeof (/** @type {any} */ (window).rcpro?.ajax) === 'function');
        const instructions = await participantPage.evaluate(() => /** @type {any} */ (window).rcpro.ajax('showMFAInfo', []));
        expect(instructions).toBeNull();

        await option(participantPage, TEXT.appOption).click();
        await submitMfaCode(appPanel(participantPage), '123456');
        await expect(appPanel(participantPage).locator('.invalid-feedback')).toHaveText(TEXT.invalid);
        await snap(participantPage, 'app code without an app');

        const survey = await participantPage.request.get(project.surveyUrl, { maxRedirects: 0 });
        expect(survey.status()).toBe(302);
        expect(survey.headers().location).toContain('page=src%2Fmfa');
        await expect(await moduleLogRows(adminPage, project.pid, participant.username, 'MFA Secret Stored')).toHaveCount(0);
    });

    test('a secret shown after the email code counts only once a code from it was entered in such a session', async ({ adminPage, participantPage, newParticipantPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        const secret = await openSetupInstructions(participantPage, participant);
        // The participant leaves without entering a code from the app; the email code opened the survey
        await participantPage.goto(project.surveyUrl);
        await expectSurvey(participantPage, participant);

        const next = await newParticipantPage();
        await loginToMfaPage(next, participant);
        // The email code was the last method used, so it is offered first
        await expect(emailPanel(next)).toBeVisible();
        await emailPanel(next).getByRole('button', { name: 'Change method' }).click();
        await option(next, TEXT.appOption).click();
        await submitMfaCode(appPanel(next), await appCode(secret));
        await expect(appPanel(next).locator('.invalid-feedback')).toHaveText(TEXT.invalid);
        await expect(next).toHaveURL(/page=src%2Fmfa/);
        await snap(next, 'code from an app that was not confirmed');

        // After the email code the same secret is shown again, and a code from it confirms it
        await expect(await setUpAfterEmailCode(next, participant)).toBe(secret);
        await next.locator('#authAppInfoModal button.btn-close').click();
        await submitMfaCode(appPanel(next), await appCode(secret));
        await expectSurvey(next, participant);

        const third = await newParticipantPage();
        await loginToMfaPage(third, participant);
        await expect(appPanel(third)).toBeVisible();
        await submitMfaCode(appPanel(third), await appCode(secret));
        await expectSurvey(third, participant);
    });
});

// GHSA-7w53-j8g4-595v
test.describe('a project that allows only the email code', () => {
    test('is not opened by a code from the app, and refuses app codes on its own 2-Step Login page', async ({ adminPage, participantPage, newParticipantPage, snap }) => {
        const emailOnly = await createTestProject(adminPage, { title: 'MFA authenticator email only' });
        await setProjectMfa(adminPage, emailOnly.pid, { mfa: true, authenticatorApp: false });
        const participant = await participantWithApp(adminPage, newParticipantPage);
        await enrollParticipant(adminPage, emailOnly.pid, participant.email);

        await loginToMfaPage(participantPage, participant);
        await submitMfaCode(appPanel(participantPage), await appCode(participant.secret));
        await expectSurvey(participantPage, participant);

        const survey = await participantPage.request.get(emailOnly.surveyUrl, { maxRedirects: 0 });
        expect(survey.status()).toBe(302);
        expect(survey.headers().location).toContain('page=src%2Fmfa');
        await participantPage.goto(emailOnly.surveyUrl);
        await expect(participantPage).toHaveURL(/page=src%2Fmfa/);
        await expect(emailPanel(participantPage).locator('h4')).toHaveText(TEXT.emailHeading);
        await snap(participantPage, 'email code asked for in the email-only project');

        // An app code posted to this project's 2-Step Login page does not count either
        const csrf = await emailPanel(participantPage).locator('input[name="redcap_csrf_token"]').inputValue();
        const posted = await participantPage.request.post(participantPage.url(), {
            form: { mfa_token: await appCode(participant.secret), authApp: 'true', redcap_csrf_token: csrf },
            maxRedirects: 0,
        });
        expect(posted.status()).toBe(200);
        expect(await posted.text()).toContain(TEXT.invalid);
        const stillRefused = await participantPage.request.get(emailOnly.surveyUrl, { maxRedirects: 0 });
        expect(stillRefused.status()).toBe(302);

        // The request above was given a new CSRF token, so the page's form needs a fresh one. Loading
        // the page again sends a new code (after the email helper's second of clock slack).
        await participantPage.waitForTimeout(1500);
        const resent = Date.now();
        await participantPage.goto(participantPage.url());
        const { code } = await waitForMfaCode(participant.email, resent);
        await submitMfaCode(emailPanel(participantPage), code);
        // The 2-Step Login page goes on to this project's survey, not the one the participant logged in on
        await expect(participantPage).toHaveURL(emailOnly.surveyUrl);
        await expect(participantPage.locator('input[name="survey_username"]')).toHaveValue(participant.username);
    });
});

test.describe('the secret on screen', () => {
    // Issue #139: the setup dialog used to log its data, including the secret
    test('the setup instructions do not write the secret to the browser console', async ({ adminPage, participantPage }) => {
        const participant = await createParticipant(adminPage, project.pid);
        /** @type {string[]} */
        const messages = [];
        participantPage.on('console', (message) => messages.push(message.text()));
        const secret = await openSetupInstructions(participantPage, participant);
        expect(messages.join('\n')).not.toContain(secret);
    });
});
