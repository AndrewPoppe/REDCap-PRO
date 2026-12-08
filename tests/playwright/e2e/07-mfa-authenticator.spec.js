// @ts-check
/**
 * Multi-factor authentication with an authenticator app: the settings that allow it, the
 * choice between app and email, first-time setup (secret and QR code), codes from the app,
 * the emailed setup instructions, and switching between the two methods.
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
    loginOnSurvey,
    setProjectMfa,
    waitForMfaCode,
    submitMfaCode,
    moduleLogRows,
} = require('../fixtures/rcpro');
const { moduleUrl, storageStatePath, getModuleSettings, saveModuleSettings } = require('../fixtures/redcap');
const { totp, secondsLeftInStep } = require('../fixtures/totp');
const { config } = require('../fixtures/config');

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
    setupLink: 'How do I set up my authenticator app?',
    sendInstructions: 'Send instructions to my email address',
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

/**
 * @template T
 * @param {import('@playwright/test').Browser} browser
 * @param {(adminPage: Page) => Promise<T>} run
 * @returns {Promise<T>}
 */
async function asAdmin(browser, run) {
    const context = await browser.newContext({ storageState: storageStatePath(config.users.admin.username) });
    try {
        return await run(await context.newPage());
    } finally {
        await context.close();
    }
}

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
 * The first-time route through the MFA page: choose the authenticator app and open the
 * setup instructions. Leaves the instructions dialog open and returns the secret it shows.
 * @param {Page} page
 * @param {Participant} participant
 */
async function openSetupInstructions(page, participant) {
    await loginToMfaPage(page, participant);
    await option(page, TEXT.appOption).click();
    await appPanel(page).getByText(TEXT.setupLink).click();
    const modal = page.locator('#authAppInfoModal');
    await expect(modal).toBeVisible();
    await expect(modal.locator('#authAppAccountKey')).toHaveText(/^[A-Z2-7]{16}$/);
    return /** @type {string} */ (await modal.locator('#authAppAccountKey').textContent());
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

    // Module bug: src/settings.php:719 adds a listener to #project-header-logo-file, which only
    // exists when custom logos are allowed system-wide (allow-custom-logo-system). Without it the
    // $(document).ready handler throws ("Cannot read properties of null") before it reaches
    // src/settings.php:747-751. Expected: "Allow MFA Authenticator App" starts disabled while MFA
    // is unticked. Actual: it starts enabled (the self-registration checkboxes are affected alike).
    test.fixme('the authenticator-app checkbox starts disabled on a project without MFA', async ({ adminPage }) => {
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

    test('a new participant chooses a method, sets up the app from the secret and QR code, and a code from it opens the survey', async ({ adminPage, participantPage, mail, snap }) => {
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

        await appPanel(participantPage).getByText(TEXT.setupLink).click();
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
        await mail.expectNoEmail({ to: participant.email, subject: SUBJECT.MFA_CODE, since }, 1000);

        await expect(await moduleLogRows(adminPage, project.pid, participant.username, 'MFA Secret Stored')).toHaveCount(1);
        await expect(await moduleLogRows(adminPage, project.pid, participant.username, 'MFA Method Preference Stored')).toHaveCount(1);
        await snap(adminPage, 'module log');
    });

    test('at the next login only the app code is asked for and the secret is no longer shown', async ({ participantPage, snap }) => {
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

        const third = await newParticipantPage();
        const thirdSince = Date.now();
        await loginToMfaPage(third, participant);
        await expect(appPanel(third)).toBeVisible();
        await mail.expectNoEmail({ to: participant.email, subject: SUBJECT.MFA_CODE, since: thirdSince }, 1000);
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

        // Deliberate (src/authenticator-app-info.php:42-44): the link proves access to the
        // participant's email, so the session it opens needs no further code
        await info.goto(project.surveyUrl);
        await expectSurvey(info, participant);

        const reused = await newParticipantPage();
        await reused.goto(secondLink);
        await expect(reused.getByText(TEXT.linkInvalid)).toBeVisible();
    });
});

test.describe('the secret on screen', () => {
    // Module bug: src/mfa.php:501 (window.rcpro.showModal) runs console.log(results), which
    // writes the participant's authenticator secret and QR link to the browser console.
    // Expected: the secret appears only in the dialog. Actual: it is also logged.
    test.fixme('the setup instructions do not write the secret to the browser console', async ({ adminPage, participantPage }) => {
        const participant = await createParticipant(adminPage, project.pid);
        /** @type {string[]} */
        const messages = [];
        participantPage.on('console', (message) => messages.push(message.text()));
        const secret = await openSetupInstructions(participantPage, participant);
        expect(messages.join('\n')).not.toContain(secret);
    });
});
