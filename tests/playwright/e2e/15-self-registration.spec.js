// @ts-check
/**
 * Participant self-registration (src/create-account.php): the system and project switches,
 * the form and its validation, the account email and its way back to the survey,
 * auto-enrollment (at registration and at survey access), the staff notification email,
 * and reCAPTCHA as far as it can be tested without Google keys.
 */
const { test, expect } = require('../fixtures/test');
const {
    createTestProject,
    createParticipant,
    enrollParticipant,
    setPassword,
    submitLogin,
    loginOnSurvey,
    moduleLogRows,
    uniqueEmail,
    swal,
    SUBJECT,
    USERNAME_PATTERN,
} = require('../fixtures/rcpro');
const { moduleUrl, saveModuleSettings, getModuleSettings, storageStatePath } = require('../fixtures/redcap');
const { Mailpit } = require('../fixtures/mailpit');
const { config } = require('../fixtures/config');

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('../fixtures/rcpro').TestProject} TestProject */

/** lang/English.ini */
const TEXT = {
    createAccountTitle: 'Create Account',
    subtitle: 'Please supply the information below to create a new REDCapPRO account',
    noAccount: "Don't have an account?",
    createOne: 'Create one',
    alreadyHaveAccount: 'Already have an account?',
    fnameError: 'Please enter your first name',
    lnameError: 'Please enter your last name',
    emailError: 'Please enter a valid email address',
    noSurvey: 'You must access this page from a REDCap survey link.',
    accountCreatedTitle: 'Account Created',
    confirmation: 'Please check your email for a link to set your password. If you already have an account, you will be sent a password reset email.',
    newAccountMessage: 'An account has been created for you in order to take part in a research study.',
    resetMessage: 'We have received a request to reset your account password.',
    notEnrolledTitle: 'Not Enrolled',
    notEnrolledMessage: 'You are not currently enrolled in this study.',
    recaptchaMissing: 'Please check the reCAPTCHA box',
    recaptchaFailed: 'reCAPTCHA failed',
};

/** Hard-coded in REDCapPRO::sendAutoEnrollNotificationEmail() */
const NOTIFICATION = {
    subject: 'REDCapPRO Auto-Enrollment',
    message: 'This is a notification that a participant has been automatically enrolled in your project.',
};

/** System settings every test here starts from; afterEach puts the previous values back */
const SYSTEM_SETTINGS = {
    'allow-self-registration-system': true,
    'allow-auto-enroll-upon-self-registration-system': true,
    'self-registration-require-admin': false,
    'recaptcha-site-key': '',
    'recaptcha-secret-key': '',
    'recaptcha-project-id': '',
    'recaptcha-api-key': '',
};

/** @type {TestProject} self-registration on, auto-enrollment off */
let selfRegProject;
/** @type {TestProject} self-registration and auto-enrollment on, with a notification address */
let autoEnrollProject;
/** @type {TestProject} a second project with self-registration and auto-enrollment on, with a notification address */
let secondAutoEnrollProject;
/** @type {TestProject} self-registration off in the project */
let closedProject;
/** @type {Record<string, any>} */
let previousSystemSettings;

/**
 * Open the project's survey as a participant who is not logged in, and follow "Create one"
 * from the login page to the create-account form.
 * @param {Page} page
 * @param {TestProject} project
 */
async function openCreateAccount(page, project) {
    await page.goto(project.surveyUrl);
    await expect(page).toHaveURL(/page=src%2Flogin/);
    await page.getByRole('link', { name: TEXT.createOne }).click();
    await expect(page.locator('h2.title')).toHaveText(TEXT.createAccountTitle);
}

/**
 * Fill in and submit the create-account form
 * @param {Page} page
 * @param {{firstName?: string, lastName?: string, email?: string}} person
 */
async function submitCreateAccount(page, { firstName = '', lastName = '', email = '' }) {
    const form = page.locator('#createAccountForm');
    await form.locator('input[name="fname"]').fill(firstName);
    await form.locator('input[name="lname"]').fill(lastName);
    await form.locator('input[name="email"]').fill(email);
    await form.getByRole('button', { name: TEXT.createAccountTitle }).click();
}

/**
 * Register through the survey's login page and return what the account email says
 * @param {Page} page a participant's page
 * @param {TestProject} project
 * @param {{firstName: string, lastName: string, email?: string}} person
 */
async function selfRegister(page, project, person) {
    const email = person.email || uniqueEmail('self.registered');
    const since = Date.now();
    await openCreateAccount(page, project);
    await submitCreateAccount(page, { ...person, email });
    await expect(page.locator('h2.title')).toHaveText(TEXT.accountCreatedTitle);
    const message = await new Mailpit().waitForEmail({ to: email, subject: SUBJECT.ACCOUNT, since });
    const username = message.html.match(USERNAME_PATTERN);
    const createPasswordUrl = message.links.find((href) => href.includes('create-password'));
    if (!username || !createPasswordUrl) throw new Error(`The account email has no username or create-password link:\n${message.html}`);
    return { ...person, email, username: username[0], createPasswordUrl, message };
}

/**
 * The project's Manage Participants table row of a participant
 * @param {Page} staffPage
 * @param {TestProject} project
 * @param {string} username
 */
async function manageRow(staffPage, project, username) {
    await staffPage.goto(moduleUrl('src/manage', { pid: project.pid }));
    await expect(staffPage.locator('#RCPRO_TABLE tbody tr').first()).not.toHaveText('Loading...');
    return staffPage.locator('#RCPRO_TABLE tbody tr', { hasText: username });
}

/**
 * Deactivate a participant on the Control Center's REDCapPRO Participants page
 * @param {Page} adminPage
 * @param {string} email
 */
async function deactivate(adminPage, email) {
    await adminPage.goto(moduleUrl('src/cc_participants'));
    await adminPage.locator('div.dt-search input').fill(email);
    const row = adminPage.locator('#RCPRO_TABLE tbody tr', { hasText: email });
    await row.locator('a[title="Deactivate Participant"]').click();
    await swal(adminPage).getByRole('button', { name: 'Deactivate' }).click();
    await expect(adminPage.locator('.swal2-popup.swal2-icon-success')).toContainText('Successfully deactivated this participant.');
}

/** @param {string} link */
function surveyHash(link) {
    return new URL(link).searchParams.get('s');
}

test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: storageStatePath(config.users.admin.username) });
    const adminPage = await context.newPage();
    try {
        selfRegProject = await createTestProject(adminPage, { title: 'Self-registration' });
        autoEnrollProject = await createTestProject(adminPage, { title: 'Self-registration auto-enroll' });
        secondAutoEnrollProject = await createTestProject(adminPage, { title: 'Self-registration second auto-enroll' });
        closedProject = await createTestProject(adminPage, { title: 'Self-registration closed' });
        await saveModuleSettings(adminPage, selfRegProject.pid, { 'allow-self-registration': true, 'auto-enroll-upon-self-registration': false });
        for (const project of [autoEnrollProject, secondAutoEnrollProject]) {
            await saveModuleSettings(adminPage, project.pid, {
                'allow-self-registration': true,
                'auto-enroll-upon-self-registration': true,
                'auto-enroll-notification-email': uniqueEmail('study.team'),
            });
        }
        await saveModuleSettings(adminPage, closedProject.pid, { 'allow-self-registration': false, 'auto-enroll-upon-self-registration': false });
    } finally {
        await context.close();
    }
});

test.beforeEach(async ({ adminPage }) => {
    const current = await getModuleSettings(adminPage, null);
    // An empty value removes a setting again that was not set before
    previousSystemSettings = Object.fromEntries(Object.keys(SYSTEM_SETTINGS).map((key) => [key, current[key] ?? '']));
    await saveModuleSettings(adminPage, null, SYSTEM_SETTINGS);
});

test.afterEach(async ({ adminPage }) => {
    if (previousSystemSettings) await saveModuleSettings(adminPage, null, previousSystemSettings);
});

/**
 * The notification address saved for a project
 * @param {Page} adminPage
 * @param {TestProject} project
 * @returns {Promise<string>}
 */
async function notificationAddress(adminPage, project) {
    return (await getModuleSettings(adminPage, project.pid))['auto-enroll-notification-email'];
}

test.describe('Switches', () => {
    test('with self-registration on in the system and the project, the login page offers "Create one", which opens the form', async ({ participantPage: page, snap }) => {
        await page.goto(selfRegProject.surveyUrl);
        await expect(page).toHaveURL(/page=src%2Flogin/);
        await expect(page.getByText(TEXT.noAccount)).toBeVisible();
        await snap(page, 'login page with create one');

        await page.getByRole('link', { name: TEXT.createOne }).click();
        await expect(page).toHaveURL(/page=src%2Fcreate-account/);
        await expect(page.locator('h2.title')).toHaveText(TEXT.createAccountTitle);
        await expect(page.getByText(TEXT.subtitle)).toBeVisible();
        const form = page.locator('#createAccountForm');
        await expect(form.locator('label')).toHaveText(['First name', 'Last name', 'Email address']);
        await expect(form.locator('input[name="fname"]')).toHaveAttribute('type', 'text');
        await expect(form.locator('input[name="lname"]')).toHaveAttribute('type', 'text');
        await expect(form.locator('input[name="email"]')).toHaveAttribute('type', 'email');
        await expect(form.getByRole('button', { name: TEXT.createAccountTitle })).toHaveAttribute('type', 'submit');
        await expect(page.getByText(TEXT.alreadyHaveAccount)).toBeVisible();
        await expect(page.getByRole('link', { name: 'Login' })).toHaveAttribute('href', /page=src%2Flogin/);
        await snap(page, 'create account form');

        await page.getByRole('link', { name: 'Login' }).click();
        await expect(page.locator('h2.title')).toHaveText('Login');
    });

    test('with self-registration off system-wide, the login page has no "Create one" link', async ({ adminPage, participantPage: page, snap }) => {
        await saveModuleSettings(adminPage, null, { 'allow-self-registration-system': false });
        await page.goto(selfRegProject.surveyUrl);
        await expect(page.locator('h2.title')).toHaveText('Login');
        await expect(page.getByText(TEXT.noAccount)).toHaveCount(0);
        await expect(page.locator('a[href*="create-account"]')).toHaveCount(0);
        await snap(page, 'login page without create one');
    });

    test('with self-registration off in the project, the login page has no "Create one" link', async ({ participantPage: page, snap }) => {
        await page.goto(closedProject.surveyUrl);
        await expect(page.locator('h2.title')).toHaveText('Login');
        await expect(page.getByText(TEXT.noAccount)).toHaveCount(0);
        await expect(page.locator('a[href*="create-account"]')).toHaveCount(0);
        await snap(page, 'login page without create one');
    });

    // Module bug: src/login.php:264
    // Expected: with self-registration off, the create-account page refuses to create an account
    // (as the login page hides the link). Actual: src/create-account.php never calls
    // shouldAllowSelfRegistration() (the only check is the link at src/login.php:264), so a
    // participant who opens the URL after visiting a survey gets the form and an account.
    test.fixme('with self-registration off, opening the create-account page directly is refused', async ({ adminPage, participantPage: page, snap }) => {
        await saveModuleSettings(adminPage, null, { 'allow-self-registration-system': false });
        await page.goto(closedProject.surveyUrl);
        await expect(page.locator('h2.title')).toHaveText('Login');
        await page.goto(moduleUrl('src/create-account', { pid: closedProject.pid, noAuth: true }));
        await snap(page, 'create account page opened directly');
        await expect(page.locator('#createAccountForm')).toHaveCount(0);
    });

    test('opened without coming from a survey, the page says it must be accessed from a survey link', async ({ participantPage: page, snap }) => {
        await page.goto(moduleUrl('src/create-account', { pid: selfRegProject.pid, noAuth: true }));
        await expect(page.locator('body')).toHaveText(TEXT.noSurvey);
        await expect(page.locator('#createAccountForm')).toHaveCount(0);
        await snap(page, 'no survey');
    });
});

test.describe('The form', () => {
    test('an empty form is refused with a message under each field', async ({ participantPage: page, snap }) => {
        await openCreateAccount(page, selfRegProject);
        await submitCreateAccount(page, {});
        const form = page.locator('#createAccountForm');
        await expect(page.locator('h2.title')).toHaveText(TEXT.createAccountTitle);
        await expect(form.locator('input.is-invalid')).toHaveCount(3);
        await expect(form.locator('input[name="fname"] + .invalid-feedback')).toHaveText(TEXT.fnameError);
        await expect(form.locator('input[name="lname"] + .invalid-feedback')).toHaveText(TEXT.lnameError);
        await expect(form.locator('input[name="email"] + .invalid-feedback')).toHaveText(TEXT.emailError);
        await snap(page, 'empty form refused');
    });

    test('names made of spaces only are refused, and the email address is kept', async ({ participantPage: page, snap }) => {
        const email = uniqueEmail('blank.names');
        await openCreateAccount(page, selfRegProject);
        await submitCreateAccount(page, { firstName: '   ', lastName: '   ', email });
        const form = page.locator('#createAccountForm');
        await expect(form.locator('input[name="fname"] + .invalid-feedback')).toHaveText(TEXT.fnameError);
        await expect(form.locator('input[name="lname"] + .invalid-feedback')).toHaveText(TEXT.lnameError);
        await expect(form.locator('input[name="email"]')).not.toHaveClass(/is-invalid/);
        await expect(form.locator('input[name="email"]')).toHaveValue(email);
        await snap(page, 'blank names refused');
    });

    test('a malformed email address is stopped by the browser, and refused by the server when sent anyway', async ({ participantPage: page, mail, snap }) => {
        const since = Date.now();
        await openCreateAccount(page, selfRegProject);
        const form = page.locator('#createAccountForm');
        const emailInput = form.locator('input[name="email"]');
        await submitCreateAccount(page, { firstName: 'Mal', lastName: 'Formed', email: 'mal.formed.example.org' });
        expect(await emailInput.evaluate((input) => /** @type {HTMLInputElement} */ (input).validity.typeMismatch)).toBe(true);
        await expect(emailInput).not.toHaveClass(/is-invalid/);
        await snap(page, 'browser validation');

        await form.evaluate((element) => { /** @type {HTMLFormElement} */ (element).noValidate = true; });
        await form.getByRole('button', { name: TEXT.createAccountTitle }).click();
        await expect(emailInput).toHaveClass(/is-invalid/);
        await expect(form.locator('input[name="email"] + .invalid-feedback')).toHaveText(TEXT.emailError);
        // The names are kept, the rejected address is not
        await expect(form.locator('input[name="fname"]')).toHaveValue('Mal');
        await expect(form.locator('input[name="lname"]')).toHaveValue('Formed');
        await expect(emailInput).toHaveValue('');
        await snap(page, 'server validation');
        await mail.expectNoEmail({ to: 'mal.formed.example.org', since }, 1000);
    });
});

test.describe('Registering', () => {
    test('a participant registers from a survey, sets a password from the email and continues to the survey, where they are already enrolled', async ({ adminPage, participantPage: page, mail, snap }) => {
        const team = await notificationAddress(adminPage, autoEnrollProject);
        const since = Date.now();
        await openCreateAccount(page, autoEnrollProject);
        await snap(page, 'create account form');
        const participant = await selfRegister(page, autoEnrollProject, { firstName: 'Sally', lastName: 'Registrant' });
        await expect(page.getByText(TEXT.confirmation)).toBeVisible();
        await snap(page, 'account created');

        const { message } = participant;
        expect(message.from).toBe('noreply@REDCapPRO.com');
        expect(message.text).toContain('Hello Sally Registrant,');
        expect(message.text).toContain(TEXT.newAccountMessage);
        expect(message.text).toContain('That link will only work for the next 24 hours.');
        const link = new URL(participant.createPasswordUrl);
        expect(link.searchParams.get('pid')).toBe(String(autoEnrollProject.pid));
        expect(link.searchParams.get('t')).toMatch(/^[0-9a-f]{64}$/);
        expect(link.searchParams.get('s')).toBe(surveyHash(autoEnrollProject.surveyUrl));

        // Auto-enrollment happens when the form is submitted, before the participant has a password
        const notification = await mail.waitForEmail({ to: team, subject: NOTIFICATION.subject, since });
        expect(notification.text).toContain(NOTIFICATION.message);
        expect(notification.text).toContain(`Project ID: ${autoEnrollProject.pid}`);
        expect(notification.text).toContain(`Project Title: ${autoEnrollProject.title}`);
        expect(notification.links.some((href) => href.includes('page=src%2Fmanage') && href.includes(`pid=${autoEnrollProject.pid}`))).toBe(true);
        await expect(await manageRow(adminPage, autoEnrollProject, participant.username)).toContainText(participant.email);
        await snap(adminPage, 'manage participants');

        await setPassword(page, participant.createPasswordUrl);
        await snap(page, 'password set');
        await page.getByRole('button', { name: 'Continue' }).click();
        await expect(page).toHaveURL(autoEnrollProject.surveyUrl);
        await expect(page.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(page, 'survey');

        // Self-registration has no REDCap user behind it
        const created = await moduleLogRows(adminPage, autoEnrollProject.pid, participant.username, 'Participant Created');
        await expect(created).toHaveCount(1);
        await expect(await moduleLogRows(adminPage, autoEnrollProject.pid, participant.username, 'Enrolled Participant')).toHaveCount(1);
        await snap(adminPage, 'module log');
    });

    test('with auto-enrollment off, a self-registered participant sees "Not Enrolled" until staff enroll them', async ({ adminPage, participantPage: page, newParticipantPage, snap }) => {
        const participant = await selfRegister(page, selfRegProject, { firstName: 'Nora', lastName: 'Waiting' });
        await setPassword(page, participant.createPasswordUrl);
        await page.getByRole('button', { name: 'Continue' }).click();
        await expect(page.locator('h2.title')).toHaveText(TEXT.notEnrolledTitle);
        await expect(page.getByText(TEXT.notEnrolledMessage)).toBeVisible();
        await snap(page, 'not enrolled');
        await expect(await manageRow(adminPage, selfRegProject, participant.username)).toHaveCount(0);

        await enrollParticipant(adminPage, selfRegProject.pid, participant.email);
        const later = await newParticipantPage();
        await loginOnSurvey(later, selfRegProject.surveyUrl, participant);
        await expect(later).toHaveURL(selfRegProject.surveyUrl);
        await expect(later.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(later, 'survey after staff enrolled');
        await expect(await moduleLogRows(adminPage, selfRegProject.pid, participant.username, 'Participant Created')).toHaveCount(1);
    });

    test('registering with an email address that already has an account shows the same confirmation and sends a password reset email instead', async ({ adminPage, participantPage: page, mail, snap }) => {
        const existing = await createParticipant(adminPage, selfRegProject.pid, { firstName: 'Ella', lastName: 'Existing' });
        // Clear the account email of the setup so that only the reply to the registration is counted
        await mail.waitForEmail({ to: existing.email, subject: SUBJECT.ACCOUNT });
        await mail.deleteTo(existing.email);
        const since = Date.now();
        await openCreateAccount(page, selfRegProject);
        await submitCreateAccount(page, { firstName: 'Someone', lastName: 'Else', email: existing.email });
        // Nothing on the page tells whether the address was known
        await expect(page.locator('h2.title')).toHaveText(TEXT.accountCreatedTitle);
        await expect(page.getByText(TEXT.confirmation)).toBeVisible();
        await expect(page.locator('body')).not.toContainText(existing.username);
        await snap(page, 'same confirmation');

        const message = await mail.waitForEmail({ to: existing.email, subject: SUBJECT.ACCOUNT, since });
        expect(message.text).toContain(TEXT.resetMessage);
        expect(message.text).toContain(existing.username);
        expect(message.text).not.toContain('Someone');
        expect(message.links.some((href) => href.includes('page=src%2Freset-password') && /[?&]t=[0-9a-f]+/.test(href))).toBe(true);
        expect(message.links.some((href) => href.includes('create-password'))).toBe(false);
        expect(await mail.list({ to: existing.email })).toHaveLength(1);

        // The existing account is unchanged: same name on Manage Participants, password still works
        await expect(await manageRow(adminPage, selfRegProject, existing.username)).toContainText('Existing');
        await snap(adminPage, 'manage participants');
        await page.goto(selfRegProject.surveyUrl);
        await submitLogin(page, existing.username, existing.password || config.participantPassword);
        await expect(page).toHaveURL(selfRegProject.surveyUrl);
    });
});

test.describe('Auto-enrollment in further projects', () => {
    test('a participant who registered in one project is auto-enrolled when they log in on the survey of a second auto-enroll project', async ({ adminPage, participantPage: page, newParticipantPage, snap }) => {
        const participant = await selfRegister(page, autoEnrollProject, { firstName: 'Tom', lastName: 'Traveller' });
        await setPassword(page, participant.createPasswordUrl);
        await expect(await manageRow(adminPage, secondAutoEnrollProject, participant.username)).toHaveCount(0);

        const second = await newParticipantPage();
        await loginOnSurvey(second, secondAutoEnrollProject.surveyUrl, participant);
        await expect(second).toHaveURL(secondAutoEnrollProject.surveyUrl);
        await expect(second.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(second, 'survey of second project');

        await expect(await manageRow(adminPage, secondAutoEnrollProject, participant.username)).toContainText(participant.email);
        await snap(adminPage, 'manage participants of second project');
        await expect(await moduleLogRows(adminPage, secondAutoEnrollProject.pid, participant.username, 'Enrolled Participant')).toHaveCount(1);
    });

    // Module bug: src/create-account.php:104-107
    // Expected: the study team is told about every automatic enrollment ("Email address to notify
    // when new participants are auto-enrolled"). Actual: only src/create-account.php:104-107 sends
    // the notification; the auto-enrollment at survey access (REDCapPRO.php:428-432) sends none.
    test.fixme('auto-enrollment at survey access notifies the study team too', async ({ adminPage, participantPage: page, newParticipantPage, mail }) => {
        const team = await notificationAddress(adminPage, secondAutoEnrollProject);
        const participant = await selfRegister(page, autoEnrollProject, { firstName: 'Nat', lastName: 'Notified' });
        await setPassword(page, participant.createPasswordUrl);
        const since = Date.now();
        await loginOnSurvey(await newParticipantPage(), secondAutoEnrollProject.surveyUrl, participant);
        await mail.waitForEmail({ to: team, subject: NOTIFICATION.subject, since });
    });

    test('an existing participant who registers again in an auto-enroll project is enrolled there and receives a password reset email', async ({ adminPage, participantPage: page, mail, snap }) => {
        const existing = await createParticipant(adminPage, selfRegProject.pid, { firstName: 'Rita', lastName: 'Returning' });
        const team = await notificationAddress(adminPage, secondAutoEnrollProject);
        const since = Date.now();
        await openCreateAccount(page, secondAutoEnrollProject);
        await submitCreateAccount(page, { firstName: 'Rita', lastName: 'Returning', email: existing.email });
        await expect(page.locator('h2.title')).toHaveText(TEXT.accountCreatedTitle);
        await snap(page, 'confirmation');

        const message = await mail.waitForEmail({ to: existing.email, subject: SUBJECT.ACCOUNT, since });
        expect(message.text).toContain(TEXT.resetMessage);
        await mail.waitForEmail({ to: team, subject: NOTIFICATION.subject, since });
        await expect(await manageRow(adminPage, secondAutoEnrollProject, existing.username)).toContainText(existing.email);
        await snap(adminPage, 'manage participants');
    });

    test('a deactivated participant is not auto-enrolled at survey access and sees "Not Enrolled"', async ({ adminPage, participantPage: page, snap }) => {
        const participant = await createParticipant(adminPage, selfRegProject.pid, { firstName: 'Dee', lastName: 'Activated' });
        await deactivate(adminPage, participant.email);

        await loginOnSurvey(page, secondAutoEnrollProject.surveyUrl, participant);
        await expect(page.locator('h2.title')).toHaveText(TEXT.notEnrolledTitle);
        await expect(page.getByText(TEXT.notEnrolledMessage)).toBeVisible();
        await snap(page, 'not enrolled');
        await expect(await manageRow(adminPage, secondAutoEnrollProject, participant.username)).toHaveCount(0);
        await expect(await moduleLogRows(adminPage, secondAutoEnrollProject.pid, 'Participant not enrolled', 'Participant not enrolled')).not.toHaveCount(0);
    });

    // Module bug: REDCapPRO.php:401-404
    // Expected: a deactivated participant is not enrolled through the self-registration form either,
    // as at survey access (REDCapPRO.php:401-404). Actual: src/create-account.php:87-103 enrolls the
    // existing participant whenever auto-enrollment is on, without checking that they are active.
    test.fixme('a deactivated participant who submits the self-registration form is not auto-enrolled', async ({ adminPage, participantPage: page }) => {
        const participant = await createParticipant(adminPage, selfRegProject.pid, { firstName: 'Dora', lastName: 'Deactivated' });
        await deactivate(adminPage, participant.email);
        await openCreateAccount(page, secondAutoEnrollProject);
        await submitCreateAccount(page, { firstName: 'Dora', lastName: 'Deactivated', email: participant.email });
        await expect(page.locator('h2.title')).toHaveText(TEXT.accountCreatedTitle);
        await expect(await manageRow(adminPage, secondAutoEnrollProject, participant.username)).toHaveCount(0);
    });
});

test.describe('reCAPTCHA', () => {
    test('without reCAPTCHA keys the form has no captcha', async ({ participantPage: page }) => {
        await openCreateAccount(page, selfRegProject);
        await expect(page.locator('script[src*="recaptcha"]')).toHaveCount(0);
        await expect(page.locator('.g-recaptcha')).toHaveCount(0);
    });

    test('with keys configured the form loads reCAPTCHA, and a submission without a valid token is refused', async ({ adminPage, participantPage: page, mail, snap }) => {
        await saveModuleSettings(adminPage, null, { 'recaptcha-site-key': 'e2e-dummy-site-key', 'recaptcha-secret-key': 'e2e-dummy-secret-key' });
        // Google's widget is not loaded, so the form is submitted the same way on every runner
        await page.route(/https:\/\/www\.(google|gstatic)\.com\/recaptcha\//, (route) => route.abort());
        const email = uniqueEmail('recaptcha');
        const since = Date.now();
        await openCreateAccount(page, selfRegProject);
        await expect(page.locator('script[src="https://www.google.com/recaptcha/api.js"]')).toHaveCount(1);
        const button = page.locator('#createAccountForm button.g-recaptcha');
        await expect(button).toHaveText(TEXT.createAccountTitle);
        await expect(button).toHaveAttribute('data-sitekey', 'e2e-dummy-site-key');
        await expect(button).toHaveAttribute('data-callback', 'onSubmit');
        await expect(button).toHaveAttribute('data-action', 'submit');
        await snap(page, 'form with recaptcha');

        const form = page.locator('#createAccountForm');
        await form.locator('input[name="fname"]').fill('Robo');
        await form.locator('input[name="lname"]').fill('Captcha');
        await form.locator('input[name="email"]').fill(email);
        await Promise.all([page.waitForEvent('load'), form.evaluate((element) => /** @type {HTMLFormElement} */ (element).submit())]);
        await expect(form.locator('.form-group.d-grid .invalid-feedback')).toHaveText(TEXT.recaptchaMissing);
        await snap(page, 'no token');

        // The server asks Google about the token; Google rejects it, or cannot be reached: both fail the same way
        await form.locator('input[name="fname"]').fill('Robo');
        await form.locator('input[name="lname"]').fill('Captcha');
        await form.locator('input[name="email"]').fill(email);
        await form.evaluate((element) => {
            const token = document.createElement('input');
            token.type = 'hidden';
            token.name = 'g-recaptcha-response';
            token.value = 'not-a-real-token';
            element.appendChild(token);
        });
        await Promise.all([page.waitForEvent('load'), form.evaluate((element) => /** @type {HTMLFormElement} */ (element).submit())]);
        await expect(form.locator('.form-group.d-grid .invalid-feedback')).toHaveText(TEXT.recaptchaFailed);
        await snap(page, 'invalid token');

        await mail.expectNoEmail({ to: email, since }, 1000);
        const rows = await moduleLogRows(adminPage, selfRegProject.pid, 'reCAPTCHA verification failed', 'reCAPTCHA verification failed');
        await expect(rows.first()).toBeVisible();
        await snap(adminPage, 'module log');
    });
});
