// @ts-check
/**
 * The participant login page (src/login.php): what it shows, logging in with a username
 * or an email address, every way a login is refused, and the lockouts that follow
 * repeated failures (per username and per IP address).
 */
const { test, expect } = require('../fixtures/test');
const {
    createTestProject,
    createParticipant,
    registerParticipant,
    submitLogin,
    loginOnSurvey,
    swal,
    unique,
    newParticipantContext,
} = require('../fixtures/rcpro');
const { moduleUrl, storageStatePath, getModuleSettings, saveModuleSettings } = require('../fixtures/redcap');

/** System-wide settings that tests in this file change */
const SYSTEM_SETTINGS = ['login-attempts', 'lockout-seconds', 'prevent-email-login-system'];

/** Messages of the login page (lang/English.ini: login_err3 to login_err7) */
const invalidLogin = (/** @type {number} */ attemptsLeft) =>
    `Invalid username or password. You have ${attemptsLeft} attempts remaining before being locked out.`;
const invalidLoginLockedFor = (/** @type {number} */ seconds) =>
    `Invalid username or password. You have been locked out for ${seconds} seconds.`;
const LOCKED_OUT = /^You have been temporarily locked out\.\s+You have (\d+) seconds left\.$/;

/** @type {import('../fixtures/rcpro').TestProject} */
let project;
/**
 * A participant with a password, whom no test locks out or deactivates
 * @type {import('../fixtures/rcpro').Participant}
 */
let regular;
/** @type {Record<string, any>} the values of SYSTEM_SETTINGS before this file ran */
let originalSystemSettings;

test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: storageStatePath('admin') });
    const adminPage = await context.newPage();
    project = await createTestProject(adminPage, { title: 'Participant login' });
    regular = await createParticipant(adminPage, project.pid);
    const saved = await getModuleSettings(adminPage, null);
    // An empty value removes a setting again that was not set before
    originalSystemSettings = Object.fromEntries(SYSTEM_SETTINGS.map((key) => [key, saved[key] ?? '']));
    await context.close();
});

/**
 * @param {import('@playwright/test').Page} adminPage
 */
async function restoreSystemSettings(adminPage) {
    await saveModuleSettings(adminPage, null, originalSystemSettings);
}

/**
 * The login page of the test project, without a survey to return to
 */
function loginUrl() {
    return moduleUrl('src/login', { pid: project.pid, noAuth: true });
}

/**
 * The IP address REDCap-PRO sees for a participant page
 * @param {import('@playwright/test').Page} page
 * @returns {string}
 */
function clientIp(page) {
    return /** @type {any} */ (page.context()).clientIp;
}

/**
 * Submit the login form and wait for the page that answers it. Without the wait, an
 * assertion could be satisfied by the message of the previous attempt.
 * @param {import('@playwright/test').Page} page
 * @param {string} usernameOrEmail
 * @param {string} password
 */
async function attemptLogin(page, usernameOrEmail, password) {
    const answered = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame());
    await submitLogin(page, usernameOrEmail, password);
    await answered;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string|RegExp} message
 */
async function expectLoginError(page, message) {
    await expect(page.locator('div.alert.alert-danger')).toHaveText(message, { useInnerText: true });
}

/**
 * Assert that the project's Logs page lists these events for a client IP address.
 * (Identical events within two seconds are logged once, so there is no point in counting rows.)
 * @param {import('@playwright/test').Page} adminPage
 * @param {string} ip
 * @param {{message: string, username?: string}[]} events
 */
async function expectLoginEvents(adminPage, ip, events) {
    await adminPage.goto(moduleUrl('src/logs', { pid: project.pid }));
    await adminPage.locator('div.dt-search input').fill(ip);
    // The table searches on the server, a second after typing stops
    await expect(adminPage.locator('div.dt-info')).toContainText('filtered from');
    const rows = adminPage.locator('#RCPRO_TABLE tbody tr');
    for (const event of events) {
        const row = rows
            .filter({ has: adminPage.getByRole('cell', { name: event.message, exact: true }) })
            .filter({ hasText: event.username || '' });
        await expect(row.first(), `module log "${event.message}"`).toBeVisible();
    }
}

test.describe('the login page', () => {
    test('a survey link sends a participant who is not logged in to the login form', async ({ participantPage: page, snap }) => {
        await page.goto(project.surveyUrl);

        await expect(page).toHaveURL(/page=src%2Flogin/);
        await expect(page).toHaveTitle('REDCapPRO Login');
        await expect(page.locator('h2.title')).toHaveText('Login');
        await expect(page.getByText('Please fill in your credentials to login.')).toBeVisible();
        await expect(page.locator('form label')).toHaveText(['Username or Email Address', 'Password']);
        await expect(page.locator('input[name="username"]')).toBeEmpty();
        await expect(page.locator('input[name="password"]')).toHaveAttribute('type', 'password');
        await expect(page.locator('input[type="submit"]')).toHaveValue('Login');
        await expect(page.locator('div.alert')).toHaveCount(0);
        await expect(page.locator('div.wrapper')).toHaveText(/Forgot\s+Username\s+or\s+Password\s*\?/);
        // Self-registration is off for this project, so there is nothing to create an account with
        await expect(page.getByText("Don't have an account?")).toHaveCount(0);
        await expect(page.locator('a[href*="create-account"]')).toHaveCount(0);
        await snap(page, 'login page');
    });

    test('the "Forgot Username or Password?" links open the forgot-username and forgot-password pages', async ({ participantPage: page, snap }) => {
        await page.goto(project.surveyUrl);
        const forgotUsername = page.locator('a[href*="forgot-username"]');
        const forgotPassword = page.locator('a[href*="forgot-password"]');
        await expect(forgotUsername).toHaveText('Username');
        await expect(forgotPassword).toHaveText('Password');

        await forgotUsername.click();
        await expect(page.locator('h2.title')).toHaveText('Forgot Username?');
        await snap(page, 'forgot username');

        await page.goBack();
        await forgotPassword.click();
        await expect(page.locator('h2.title')).toHaveText('Forgot Password?');
        await snap(page, 'forgot password');
    });
});

test.describe('logging in', () => {
    test('with the username returns the participant to the survey and is written to the module log', async ({ participantPage: page, adminPage, snap }) => {
        await page.goto(project.surveyUrl);
        await submitLogin(page, regular.username, /** @type {string} */ (regular.password));

        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(regular.username);
        await snap(page, 'survey after login');

        await expectLoginEvents(adminPage, clientIp(page), [{ message: 'Login Successful', username: regular.username }]);
        await snap(adminPage, 'module log');
    });

    test('with the email address instead of the username works', async ({ participantPage: page, snap }) => {
        await page.goto(project.surveyUrl);
        await submitLogin(page, regular.email, /** @type {string} */ (regular.password));

        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(regular.username);
        await snap(page, 'survey after login by email');
    });

    test('an email address with an apostrophe works for the login', async ({ participantPage: page, adminPage }) => {
        // Issue #177: addresses are stored HTML-escaped, and the login used to look up the typed address
        const apostrophe = await createParticipant(adminPage, project.pid, { email: `o'brien.${unique()}@example.org` });
        await page.goto(project.surveyUrl);
        await submitLogin(page, apostrophe.email, /** @type {string} */ (apostrophe.password));

        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(apostrophe.username);
    });

    test('the email address is not case-sensitive', async ({ participantPage: page }) => {
        await page.goto(project.surveyUrl);
        await submitLogin(page, regular.email.toUpperCase(), /** @type {string} */ (regular.password));

        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(regular.username);
    });

    test('spaces around the username and the password are ignored', async ({ participantPage: page }) => {
        await page.goto(project.surveyUrl);
        await submitLogin(page, `  ${regular.username}  `, `  ${regular.password}  `);

        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(regular.username);
    });

    test('on a login page opened with the survey hash returns the participant to that survey', async ({ participantPage: page }) => {
        const hash = /** @type {string} */ (new URL(project.surveyUrl).searchParams.get('s'));
        await page.goto(moduleUrl('src/login', { pid: project.pid, noAuth: true, params: { s: hash } }));
        await submitLogin(page, regular.username, /** @type {string} */ (regular.password));

        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(regular.username);
    });

    test('without a survey to return to shows the study contact, and the participant is logged in', async ({ participantPage: page, newParticipantPage, adminPage, snap }) => {
        await page.goto(loginUrl());
        await attemptLogin(page, regular.username, /** @type {string} */ (regular.password));
        await expect(page.locator('body')).toHaveText('Please contact your study coordinator');
        await snap(page, 'no survey no contact');

        await page.goto(project.surveyUrl);
        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(regular.username);
        await snap(page, 'survey without second login');

        await saveModuleSettings(adminPage, project.pid, {
            'pc-name': 'Casey Coordinator',
            'pc-email': 'coordinator@example.org',
            'pc-phone': '555-0100',
        });
        const other = await newParticipantPage();
        await other.goto(loginUrl());
        await attemptLogin(other, regular.username, /** @type {string} */ (regular.password));
        await expect(other.locator('body')).toHaveText(
            'Please contact your study coordinator: Name: Casey Coordinator Email: coordinator@example.org Phone: 555-0100',
            { useInnerText: true }
        );
        await expect(other.getByRole('link', { name: 'coordinator@example.org' })).toHaveAttribute('href', /^mailto:coordinator@example\.org\?subject=/);
        await snap(other, 'no survey with contact');
    });

    test('opening the login page while logged in returns the participant to the survey', async ({ participantPage: page, snap }) => {
        await loginOnSurvey(page, project.surveyUrl, regular);
        await page.goto(loginUrl());

        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(regular.username);
        await snap(page, 'back on the survey');
    });

    test('opening the login page a second time while logged in returns the participant to the survey again', async ({ participantPage: page }) => {
        await loginOnSurvey(page, project.surveyUrl, regular);
        await page.goto(loginUrl());
        await expect(page).toHaveURL(project.surveyUrl);

        await page.goto(loginUrl());
        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(regular.username);
    });

    test('opening the login page while logged in without a survey shows the study contact message', async ({ participantPage: page, snap }) => {
        await page.goto(loginUrl());
        await attemptLogin(page, regular.username, /** @type {string} */ (regular.password));
        // An earlier test may have set the study contact, which is shown after the message
        await expect(page.locator('body')).toContainText('Please contact your study coordinator');

        await page.goto(loginUrl());
        await expect(page.getByText('Please contact your study coordinator', { exact: false })).toBeVisible();
        await expect(page.locator('input[name="username"]')).toHaveCount(0);
        await snap(page, 'logged in, no survey');
    });
});

test.describe('a login is refused', () => {
    test('when the username or the password is left empty, without counting as a failed attempt', async ({ participantPage: page, snap }) => {
        const username = page.locator('input[name="username"]');
        const password = page.locator('input[name="password"]');
        const usernameError = page.locator('input[name="username"] + span.invalid-feedback');
        const passwordError = page.locator('input[name="password"] + span.invalid-feedback');
        await page.goto(project.surveyUrl);

        await attemptLogin(page, '', '');
        await expect(usernameError).toHaveText('Please enter username.');
        await expect(passwordError).toHaveText('Please enter your password.');
        await expect(username).toHaveClass(/is-invalid/);
        await expect(password).toHaveClass(/is-invalid/);
        await snap(page, 'both empty');

        await attemptLogin(page, regular.username, '   ');
        await expect(usernameError).toBeEmpty();
        await expect(passwordError).toHaveText('Please enter your password.');
        await expect(username).toHaveValue(regular.username);
        await expect(username).not.toHaveClass(/is-invalid/);

        await attemptLogin(page, '   ', 'some password');
        await expect(usernameError).toHaveText('Please enter username.');
        await expect(passwordError).toBeEmpty();
        await expect(page.locator('div.alert')).toHaveCount(0);
        await snap(page, 'username empty');

        // Three incomplete attempts later the participant still has all three attempts
        await attemptLogin(page, regular.username, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(2));
        await attemptLogin(page, regular.username, /** @type {string} */ (regular.password));
        await expect(page).toHaveURL(project.surveyUrl);
    });

    test('when the username does not exist, with the number of attempts that are left', async ({ participantPage: page, snap }) => {
        const unknown = `nobody-${unique()}`;
        await page.goto(project.surveyUrl);
        await attemptLogin(page, unknown, 'Wr0ng!Passw0rd');

        await expect(page.locator('h2.title')).toHaveText('Login');
        await expectLoginError(page, invalidLogin(2));
        await expect(page.locator('input[name="username"]')).toHaveValue(unknown);
        await expect(page.locator('input[name="password"]')).toBeEmpty();
        await snap(page, 'unknown username');
    });

    test('and HTML typed into the username field is shown back as plain text', async ({ participantPage: page, snap }) => {
        const markup = '"><img src=x onerror="window.injected=true">';
        await page.goto(project.surveyUrl);
        await attemptLogin(page, markup, 'Wr0ng!Passw0rd');

        await expectLoginError(page, invalidLogin(2));
        await expect(page.locator('input[name="username"]')).toHaveValue(markup);
        await expect(page.locator('form img')).toHaveCount(0);
        expect(await page.evaluate(() => 'injected' in window)).toBe(false);
        await snap(page, 'markup in username');
    });

    test('when the password is wrong: the attempts count down, then the participant is locked out even with the right password', async ({ participantPage: page, adminPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        const password = /** @type {string} */ (participant.password);
        await page.goto(project.surveyUrl);

        await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(2));
        await snap(page, 'first wrong password');

        // The password is case-sensitive. ("1 attempts" is the module's wording.)
        await attemptLogin(page, participant.username, password.toLowerCase());
        await expectLoginError(page, invalidLogin(1));

        await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLoginLockedFor(300));
        await snap(page, 'third wrong password');

        await attemptLogin(page, participant.username, password);
        await expectLoginError(page, LOCKED_OUT);
        const secondsLeft = Number((await page.locator('div.alert.alert-danger').innerText()).match(LOCKED_OUT)?.[1]);
        expect(secondsLeft).toBeGreaterThan(270);
        expect(secondsLeft).toBeLessThanOrEqual(300);
        await expect(page).toHaveURL(/page=src%2Flogin/);
        await snap(page, 'right password during lockout');

        await expectLoginEvents(adminPage, clientIp(page), [
            { message: 'Login Unsuccessful - Incorrect Password', username: participant.username },
            { message: 'USERNAME LOCKOUT', username: participant.username },
            { message: 'Locked out IP address' },
            { message: 'Login Attempted - IP Locked Out', username: participant.username },
        ]);
        await snap(adminPage, 'module log');
    });

    // GHSA-xqm3-cmr7-jpp9: the answer does not show whether the account exists
    test('when the participant has not created a password yet, with the answer an unknown account gets', async ({ participantPage: page, adminPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { enroll: true });
        await page.goto(project.surveyUrl);

        await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(2));
        await snap(page, 'no password yet');
        await attemptLogin(page, participant.email, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(1));
        await attemptLogin(page, `nobody-${unique()}@example.org`, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLoginLockedFor(300));

        await expectLoginEvents(adminPage, clientIp(page), [
            { message: 'No password hash stored.', username: participant.username },
            { message: 'Login Attempted - Username/Email does not exist' },
            { message: 'Locked out IP address' },
        ]);
    });

    test('but a successful login gives the participant all attempts back', async ({ participantPage: page, adminPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await page.goto(project.surveyUrl);
        await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(1));

        await attemptLogin(page, participant.username, /** @type {string} */ (participant.password));
        await expect(page).toHaveURL(project.surveyUrl);

        // Log out, then fail again from the same IP address with the same username
        await page.goto(moduleUrl('src/logout', { pid: project.pid, noAuth: true, params: { cancelPopup: 'true' } }));
        await expect(page.locator('h2.title')).toHaveText('Logged Out');
        await page.goto(project.surveyUrl);
        await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(2));
        await snap(page, 'attempts start again');
    });
});

test.describe('lockouts', () => {
    test('a locked-out username is refused from every IP address with the answer an unknown account gets, while others can still log in from there', async ({ participantPage: page, newParticipantPage, adminPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await page.goto(project.surveyUrl);
        for (let attempt = 1; attempt <= 3; attempt++) {
            await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        }
        await expectLoginError(page, invalidLoginLockedFor(300));

        const elsewhere = await newParticipantPage();
        await elsewhere.goto(project.surveyUrl);
        await attemptLogin(elsewhere, participant.username, /** @type {string} */ (participant.password));
        await expectLoginError(elsewhere, invalidLogin(2));
        await expect(elsewhere).toHaveURL(/page=src%2Flogin/);
        await snap(elsewhere, 'username locked from another address');

        // The address the locked-out participant just tried from is not locked itself
        await attemptLogin(elsewhere, regular.username, /** @type {string} */ (regular.password));
        await expect(elsewhere).toHaveURL(project.surveyUrl);

        await expectLoginEvents(adminPage, clientIp(elsewhere), [
            { message: 'Login Attempted - Username Locked Out', username: participant.username },
            { message: 'Login Successful', username: regular.username },
        ]);
    });

    test('three failed logins from one IP address lock that address for every participant', async ({ participantPage: page, newParticipantPage, adminPage, snap }) => {
        await page.goto(project.surveyUrl);
        await attemptLogin(page, `nobody-${unique()}`, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(2));
        await attemptLogin(page, `nobody-${unique()}`, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(1));
        await attemptLogin(page, `nobody-${unique()}`, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLoginLockedFor(300));
        await snap(page, 'address locked');

        await attemptLogin(page, regular.username, /** @type {string} */ (regular.password));
        await expectLoginError(page, LOCKED_OUT);
        await expect(page).toHaveURL(/page=src%2Flogin/);
        await snap(page, 'right credentials from the locked address');

        const elsewhere = await newParticipantPage();
        await loginOnSurvey(elsewhere, project.surveyUrl, regular);
        await expect(elsewhere).toHaveURL(project.surveyUrl);
        await snap(elsewhere, 'same participant from another address');

        await expectLoginEvents(adminPage, clientIp(page), [
            { message: 'Login Attempted - Username/Email does not exist' },
            { message: 'Locked out IP address' },
            { message: 'IP LOCKOUT' },
            { message: 'Login Attempted - IP Locked Out', username: regular.username },
        ]);
    });

    // GHSA-266g-45ww-cgmq: the address comes from REDCap, not from headers the browser sends
    test('a Client-IP header with a new address for each attempt does not get around the address lockout', async ({ browser, participantPage: page, adminPage }) => {
        const origin = new URL(project.surveyUrl).origin;
        let attempt = 0;
        await page.route((url) => url.origin === origin, (route) => route.continue({
            headers: { ...route.request().headers(), 'X-Forwarded-For': clientIp(page), 'Client-IP': `203.0.113.${++attempt}` },
        }));
        await page.goto(project.surveyUrl);
        await attemptLogin(page, `nobody-${unique()}`, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(2));
        await attemptLogin(page, `nobody-${unique()}`, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(1));
        await attemptLogin(page, `nobody-${unique()}`, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLoginLockedFor(300));
        await attemptLogin(page, regular.username, /** @type {string} */ (regular.password));
        await expectLoginError(page, LOCKED_OUT);

        // The addresses the header named are not locked out
        const namedContext = await newParticipantContext(browser, { clientIp: '203.0.113.1' });
        const named = await namedContext.newPage();
        await loginOnSurvey(named, project.surveyUrl, regular);
        await expect(named).toHaveURL(project.surveyUrl);
        await namedContext.close();
        await expectLoginEvents(adminPage, clientIp(page), [{ message: 'Locked out IP address' }]);
    });

    // GHSA-xqm3-cmr7-jpp9: the attempts left are those of the address, whether or not the account exists
    test('the attempts left shown are those of the IP address, whoever the username belongs to', async ({ participantPage: page, newParticipantPage, adminPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await page.goto(project.surveyUrl);
        await attemptLogin(page, `nobody-${unique()}`, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(2));
        // Second failure of this address, first one of this username
        await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(1));
        await snap(page, 'second failure of the address');

        // First failure of another address, second one of the username
        const elsewhere = await newParticipantPage();
        await elsewhere.goto(project.surveyUrl);
        await attemptLogin(elsewhere, participant.username, 'Wr0ng!Passw0rd');
        await expectLoginError(elsewhere, invalidLogin(2));
        await attemptLogin(elsewhere, `nobody-${unique()}`, 'Wr0ng!Passw0rd');
        await expectLoginError(elsewhere, invalidLogin(1));
        await snap(elsewhere, 'second failure of the username');
    });
});

test.describe('the "Login Attempts" and "Lockout Duration" system settings', () => {
    test.afterEach(async ({ adminPage }) => {
        await restoreSystemSettings(adminPage);
    });

    test('set how many failures lock a participant out and for how long; afterwards the right password works again', async ({ participantPage: page, adminPage, snap }) => {
        // Long enough for one more request to arrive while the lockout still lasts
        const lockoutSeconds = 6;
        const participant = await createParticipant(adminPage, project.pid);
        await saveModuleSettings(adminPage, null, { 'login-attempts': 2, 'lockout-seconds': lockoutSeconds });
        await page.goto(project.surveyUrl);

        await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(1));
        await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLoginLockedFor(lockoutSeconds));
        const lockedAt = Date.now();
        await snap(page, 'locked after two attempts');

        await attemptLogin(page, participant.username, /** @type {string} */ (participant.password));
        await expectLoginError(page, LOCKED_OUT);
        await snap(page, 'refused during the lockout');

        // The lockout has to run out before the next step: elapsed time is the behaviour under test
        await page.waitForTimeout(Math.max(0, lockedAt + (lockoutSeconds + 1.5) * 1000 - Date.now()));
        await attemptLogin(page, participant.username, /** @type {string} */ (participant.password));
        await expect(page).toHaveURL(project.surveyUrl);
        await snap(page, 'logged in after the lockout');
    });

    test('once a lockout has expired the participant has the full number of attempts again', async ({ participantPage: page, adminPage }) => {
        const lockoutSeconds = 2;
        const participant = await createParticipant(adminPage, project.pid);
        await saveModuleSettings(adminPage, null, { 'login-attempts': 2, 'lockout-seconds': lockoutSeconds });
        await page.goto(project.surveyUrl);
        await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLoginLockedFor(lockoutSeconds));

        // The lockout has to run out before the next step: elapsed time is the behaviour under test
        await page.waitForTimeout((lockoutSeconds + 1.5) * 1000);
        await attemptLogin(page, participant.username, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLogin(1));
    });

    test('with one login attempt allowed, the first failure from a new IP address locks that address', async ({ participantPage: page, adminPage }) => {
        await saveModuleSettings(adminPage, null, { 'login-attempts': 1 });
        await page.goto(project.surveyUrl);
        await attemptLogin(page, `nobody-${unique()}`, 'Wr0ng!Passw0rd');
        await expectLoginError(page, invalidLoginLockedFor(300));

        await attemptLogin(page, regular.username, /** @type {string} */ (regular.password));
        await expectLoginError(page, LOCKED_OUT);
    });
});

test.describe('when logging in with an email address is prevented', () => {
    test.afterEach(async ({ adminPage }) => {
        await saveModuleSettings(adminPage, project.pid, { 'prevent-email-login': false });
        await restoreSystemSettings(adminPage);
    });

    /**
     * @param {import('@playwright/test').Page} page
     * @param {(page: import('@playwright/test').Page, name: string) => Promise<void>} snap
     */
    async function expectUsernameOnlyLogin(page, snap) {
        await page.goto(project.surveyUrl);
        await expect(page.locator('form label')).toHaveText(['Username', 'Password']);

        // The address is treated like a username nobody has
        await attemptLogin(page, regular.email, /** @type {string} */ (regular.password));
        await expectLoginError(page, invalidLogin(2));
        await snap(page, 'email address refused');

        await attemptLogin(page, regular.username, /** @type {string} */ (regular.password));
        await expect(page).toHaveURL(project.surveyUrl);
    }

    test('by the project setting, the form asks for a username only and refuses the email address', async ({ participantPage: page, adminPage, snap }) => {
        await saveModuleSettings(adminPage, project.pid, { 'prevent-email-login': true });
        await expectUsernameOnlyLogin(page, snap);
    });

    test('by the system setting, the form asks for a username only and refuses the email address', async ({ participantPage: page, adminPage, snap }) => {
        await saveModuleSettings(adminPage, null, { 'prevent-email-login-system': true });
        await expectUsernameOnlyLogin(page, snap);
    });
});

test.describe('a participant deactivated in the Control Center', () => {
    // README, "Reactivate/Deactivate Account": a deactivated participant cannot be enrolled in
    // further projects, but keeps using the projects they are already enrolled in.
    test('can still log in and take the survey of a project they are enrolled in', async ({ participantPage: page, adminPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await adminPage.goto(moduleUrl('src/cc_participants'));
        await adminPage.locator('div.dt-search input').fill(participant.email);
        const row = adminPage.locator('#RCPRO_TABLE tbody tr', { hasText: participant.email });
        await row.locator('a[title="Deactivate Participant"]').click();
        await swal(adminPage).getByRole('button', { name: 'Deactivate' }).click();
        await expect(adminPage.locator('.swal2-popup.swal2-icon-success')).toContainText('Successfully deactivated this participant.');
        await swal(adminPage).locator('button.swal2-confirm').click();
        await adminPage.locator('div.dt-search input').fill(participant.email);
        await expect(row.locator('i[title="Inactive"]')).toBeVisible();
        await snap(adminPage, 'participant deactivated');

        await loginOnSurvey(page, project.surveyUrl, participant);
        await expect(page).toHaveURL(project.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(page, 'deactivated participant on the survey');
    });
});
