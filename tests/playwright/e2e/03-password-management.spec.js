// @ts-check
/**
 * Creating, resetting and recovering credentials: the create-password link of the account
 * email, "Forgot Password?", the reset link, "Forgot Username?", and the emails behind them.
 */
const crypto = require('crypto');
const { test, expect } = require('../fixtures/test');
const { config } = require('../fixtures/config');
const { moduleUrl, saveModuleSettings, getModuleSettings, asAdmin } = require('../fixtures/redcap');
const {
    SUBJECT,
    uniqueEmail,
    createTestProject,
    registerParticipant,
    createParticipant,
    submitLogin,
    loginOnSurvey,
    swal,
    moduleLogRows,
} = require('../fixtures/rcpro');

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('../fixtures/rcpro').Participant} Participant */
/** @typedef {import('../fixtures/mailpit').Email} Email */
/** @typedef {import('../fixtures/mailpit').Mailpit} Mailpit */

const NEW_PASSWORD = 'An0ther!Passw0rd#2';

/** REDCap hands an email to the mail server before it answers the request, so a short watch is enough */
const NO_EMAIL_WATCH = 1500;

const LINK_INVALID = 'This link is no longer valid. A newer email may have been sent to you, so please use the link in the most recent email.';
const LINK_USED = 'This link has already been used to set your password. You can log in with your username and password.';
const RESET_REQUESTED = 'If a user account exists with the supplied username, a password reset email was sent to the email address associated with that account.';
const USERNAME_REQUESTED = "If a user account associated with the supplied email address exists, an email with the account's username was sent to that email address.";

/** Each breaks exactly one of the password rules */
const WEAK_PASSWORDS = [
    { fault: 'no upper-case letter', password: 'password1!' },
    { fault: 'no lower-case letter', password: 'PASSWORD1!' },
    { fault: 'no number', password: 'Password!!' },
    { fault: 'no special character', password: 'Password12' },
    { fault: 'an underscore as its only special character', password: 'Pass_word12' },
    { fault: 'fewer than 8 characters', password: 'Pw1!xyz' },
];

/** @type {import('../fixtures/rcpro').TestProject} */
let project;
/**
 * A participant with a password, for the tests that only request or open reset links.
 * No test may change this password or use up one of these links.
 * @type {Participant}
 */
let member;

/**
 * Change system-wide module settings for the duration of `run`, then put the old values back.
 * @template T
 * @param {Page} adminPage
 * @param {Record<string, any>} settings
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
async function withSystemSettings(adminPage, settings, run) {
    const previous = await getModuleSettings(adminPage, null);
    await saveModuleSettings(adminPage, null, settings);
    try {
        return await run();
    } finally {
        const restore = Object.fromEntries(Object.keys(settings).map((key) => [key, previous[key] ?? '']));
        await saveModuleSettings(adminPage, null, restore);
    }
}

/** @param {string} page @param {Record<string, string>} [params] */
const participantUrl = (page, params) => moduleUrl(page, { pid: project.pid, noAuth: true, params });

/** @param {Participant} participant */
const createPasswordLink = (participant) => /** @type {string} */ (participant.createPasswordUrl);

/** @param {string} link a create-password or reset-password link */
const tokenOf = (link) => new URL(link).searchParams.get('t');

/**
 * An emailed link is the address of the participant page plus a 64-digit token.
 * @param {string} link
 * @param {string} page e.g. "src/reset-password"
 */
function expectTokenLink(link, page) {
    const [address, token] = link.split('&t=');
    expect(address).toBe(participantUrl(page));
    expect(token).toMatch(/^[0-9a-f]{64}$/);
}

/** @param {Page} page */
const title = (page) => page.locator('h2.title');

/** The validation message under a form field. @param {Page} page @param {string} field */
const feedback = (page, field) => page.locator(`input[name="${field}"] + span.invalid-feedback`);

/** The whole rule list is shown whichever rule was broken. @param {number} [length] */
const passwordRules = (length = 8) => new RegExp(
    `^\\s*Password should be at least ${length} characters in length and should include at least one of each of the following:` +
    '\\s*- upper-case letter\\s*- lower-case letter\\s*- number\\s*- special character \\(non-alphanumeric\\)\\s*$'
);

/**
 * Submit the form that is shown and wait for the page that answers it, so that the
 * assertions that follow cannot run against the page that was submitted.
 * @param {Page} page
 */
async function submitForm(page) {
    await Promise.all([
        page.waitForEvent('domcontentloaded'),
        page.locator('input[type="submit"]').click(),
    ]);
}

/**
 * Fill in and submit the create-password or reset-password form.
 * @param {Page} page
 * @param {string} newPassword
 * @param {string} [confirmation] default: the same password
 */
async function submitPasswords(page, newPassword, confirmation = newPassword) {
    await page.locator('input[name="new_password"]').fill(newPassword);
    await page.locator('input[name="confirm_password"]').fill(confirmation);
    await submitForm(page);
}

/**
 * Ask for a password reset on the Forgot Password page and return the email it sends.
 * The address's earlier emails are deleted first: the account email and the reset email
 * have the same subject.
 * @param {Page} page a participant's page
 * @param {Mailpit} mail
 * @param {string} usernameOrEmail what the participant types
 * @param {string} address where the email is expected
 * @returns {Promise<Email>}
 */
async function requestPasswordReset(page, mail, usernameOrEmail, address) {
    await mail.deleteTo(address);
    await page.goto(participantUrl('src/forgot-password'));
    await page.locator('input[name="username"]').fill(usernameOrEmail);
    await submitForm(page);
    await expect(page.getByText(RESET_REQUESTED)).toBeVisible();
    return mail.waitForEmail({ to: address, subject: SUBJECT.ACCOUNT });
}

/** @param {Email} email */
const resetLinkOf = (email) => /** @type {string} */ (email.links.find((href) => href.includes('reset-password')));

/**
 * ID of the newest email with this subject: unchanged later means that no further one was sent.
 * @param {Mailpit} mail
 * @param {string} subject
 * @returns {Promise<string | undefined>}
 */
const newestEmailId = async (mail, subject) => (await mail.list({ subject }))[0]?.ID;

/** The email body as its reader sees it: no markup, single spaces. @param {Email} email */
const bodyText = (email) => email.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Show an email in the browser (Mailpit's rendering of its HTML body) for a screenshot.
 * @param {Page} page
 * @param {Email} email
 */
async function showEmail(page, email) {
    await page.goto(`${config.mailpitUrl}/view/${email.id}.html`);
}

/**
 * Select a participant on the Manage Participants page.
 * @param {Page} staffPage
 * @param {Participant} participant
 */
async function selectOnManagePage(staffPage, participant) {
    await staffPage.goto(moduleUrl('src/manage', { pid: project.pid }));
    await staffPage.getByPlaceholder('Search...').fill(participant.username);
    const row = staffPage.locator('#RCPRO_TABLE tbody tr', { hasText: participant.username });
    await row.locator('td').first().click();
    await expect(row).toHaveClass(/selected/);
}

test.beforeAll(async ({ browser }) => {
    await asAdmin(browser, async (adminPage) => {
        project = await createTestProject(adminPage, { title: 'Password management' });
        member = await createParticipant(adminPage, project.pid, { enroll: false });
    });
});

test.describe('Create password', () => {
    test.describe('the form', () => {
        /** @type {Participant} A participant whose link is never used up: every submission here is rejected */
        let participant;

        test.beforeAll(async ({ browser }) => {
            participant = await asAdmin(browser, (adminPage) => registerParticipant(adminPage, project.pid));
        });

        test.beforeEach(async ({ participantPage }) => {
            await participantPage.goto(createPasswordLink(participant));
        });

        test('the link in the account email opens a form that names the participant', async ({ participantPage, snap }) => {
            await expect(participantPage).toHaveTitle('REDCapPRO Create Password');
            await expect(title(participantPage)).toHaveText('Create Password');
            await expect(participantPage.getByText('Please fill out this form to create your password.')).toBeVisible();
            const form = participantPage.locator('form');
            await expect(form).toContainText(`Username: ${participant.username}`);
            await expect(form.locator('label')).toHaveText(['New Password', 'Confirm Password']);
            await expect(form.locator('input[name="new_password"]')).toHaveAttribute('type', 'password');
            await expect(form.locator('input[name="confirm_password"]')).toHaveAttribute('type', 'password');
            await expect(form.locator('input[type="submit"]')).toHaveValue('Submit');
            await snap(participantPage, 'create password form');
        });

        test('an empty form asks for the password and its confirmation', async ({ participantPage, snap }) => {
            await submitForm(participantPage);
            await expect(feedback(participantPage, 'new_password')).toHaveText('Please enter your new password.');
            await expect(participantPage.locator('input[name="new_password"]')).toHaveClass(/is-invalid/);
            await expect(feedback(participantPage, 'confirm_password')).toHaveText('Please confirm the password.');
            await expect(participantPage.locator('input[name="confirm_password"]')).toHaveClass(/is-invalid/);
            await snap(participantPage, 'both fields required');
        });

        test('a password that breaks any rule is rejected with the full list of rules', async ({ participantPage, newParticipantPage, adminPage, snap }) => {
            for (const { fault, password } of WEAK_PASSWORDS) {
                await test.step(`a password with ${fault}`, async () => {
                    await submitPasswords(participantPage, password);
                    await expect(title(participantPage)).toHaveText('Create Password');
                    await expect(feedback(participantPage, 'new_password')).toHaveText(passwordRules());
                    await expect(participantPage.locator('input[name="new_password"]')).toHaveClass(/is-invalid/);
                    await expect(feedback(participantPage, 'confirm_password')).toBeEmpty();
                });
            }
            await snap(participantPage, 'password rules');

            // None of the rejected passwords was stored
            const loginPage = await newParticipantPage();
            await loginPage.goto(project.surveyUrl);
            await submitLogin(loginPage, participant.username, WEAK_PASSWORDS[0].password);
            await expect(loginPage.locator('.alert-danger')).toContainText('Invalid username or password.');
            await expect((await moduleLogRows(adminPage, project.pid, participant.username, 'No password hash stored.')).first()).toBeVisible();
            await snap(loginPage, 'no password was stored');
        });

        test('a missing or different confirmation is rejected', async ({ participantPage, snap }) => {
            await submitPasswords(participantPage, config.participantPassword, '');
            await expect(feedback(participantPage, 'confirm_password')).toHaveText('Please confirm the password.');
            await expect(feedback(participantPage, 'new_password')).toBeEmpty();
            await snap(participantPage, 'confirmation missing');

            await submitPasswords(participantPage, config.participantPassword, NEW_PASSWORD);
            await expect(feedback(participantPage, 'confirm_password')).toHaveText('Password did not match.');
            await expect(participantPage.locator('input[name="confirm_password"]')).toHaveClass(/is-invalid/);
            await expect(feedback(participantPage, 'new_password')).toBeEmpty();
            await snap(participantPage, 'confirmation different');
        });
    });

    test('the system "Password Length" setting raises the minimum length', async ({ adminPage, participantPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid);

        await withSystemSettings(adminPage, { 'password-length': 12 }, async () => {
            await participantPage.goto(createPasswordLink(participant));
            // 10 characters: long enough for the default rule of 8
            await submitPasswords(participantPage, 'Sh0rt!Pass');
            await expect(feedback(participantPage, 'new_password')).toHaveText(passwordRules(12));
            await snap(participantPage, 'twelve characters required');

            await submitPasswords(participantPage, 'L0nger!Passw');
            await expect(title(participantPage)).toHaveText('Password Successfully Set');
        });
    });

    test('a valid password is accepted and the participant is logged in straight away', async ({ adminPage, participantPage, newParticipantPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { enroll: true });

        await participantPage.goto(createPasswordLink(participant));
        await submitPasswords(participantPage, config.participantPassword);
        await expect(title(participantPage)).toHaveText('Password Successfully Set');
        await expect(participantPage.getByText('You may now close this tab.')).toBeVisible();
        await snap(participantPage, 'password set');

        // Already logged in: the survey opens without the login page
        await participantPage.goto(project.surveyUrl);
        await expect(participantPage).toHaveURL(project.surveyUrl);
        await expect(participantPage.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(participantPage, 'survey without logging in');

        const anotherBrowser = await newParticipantPage();
        await loginOnSurvey(anotherBrowser, project.surveyUrl, { username: participant.username, password: config.participantPassword });
        await expect(anotherBrowser).toHaveURL(project.surveyUrl);
        await expect(anotherBrowser.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(anotherBrowser, 'login with the new password');
    });

    test('a link that carries a survey offers "Continue", which leads to that survey', async ({ adminPage, participantPage, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { enroll: true });
        const surveyHash = new URL(project.surveyUrl).searchParams.get('s');

        // The form of the link that self-registration from a survey sends
        await participantPage.goto(`${createPasswordLink(participant)}&s=${surveyHash}`);
        await submitPasswords(participantPage, config.participantPassword);
        await expect(title(participantPage)).toHaveText('Password Successfully Set');
        const continueButton = participantPage.getByRole('button', { name: 'Continue' });
        await expect(continueButton).toHaveAttribute('href', project.surveyUrl);
        await expect(participantPage.getByText('You may now close this tab.')).toHaveCount(0);
        await snap(participantPage, 'password set with continue');

        await continueButton.click();
        await expect(participantPage).toHaveURL(project.surveyUrl);
        await expect(participantPage.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(participantPage, 'survey');
    });

    test('a link that was already used says so and offers to request a new one', async ({ adminPage, participantPage, snap }) => {
        const participant = await createParticipant(adminPage, project.pid, { enroll: false });

        await participantPage.goto(createPasswordLink(participant));
        await expect(title(participantPage)).toHaveText('Create Password');
        await expect(participantPage.locator('div.red')).toContainText(LINK_USED);
        await expect(participantPage.locator('input[name="new_password"]')).toHaveCount(0);
        await snap(participantPage, 'link already used');

        // The used link did not log anyone in
        await participantPage.goto(project.surveyUrl);
        await expect(participantPage).toHaveURL(/page=src%2Flogin/);

        await participantPage.goto(createPasswordLink(participant));
        await participantPage.getByRole('link', { name: 'Request a new link' }).click();
        await expect(participantPage).toHaveURL(participantUrl('src/forgot-password'));
        await expect(title(participantPage)).toHaveText('Forgot Password?');
        await snap(participantPage, 'request a new link');

        await expect((await moduleLogRows(adminPage, project.pid, participant.username, 'Password Token Rejected')).first()).toBeVisible();
        await snap(adminPage, 'rejection in the module log');
    });
});

for (const { modulePage, heading } of [
    { modulePage: 'src/create-password', heading: 'Create Password' },
    { modulePage: 'src/reset-password', heading: 'Reset Password' },
]) {
    test.describe(`${heading} link without a usable token`, () => {
        test('an unknown token is rejected and logs nobody in', async ({ participantPage, snap }) => {
            await participantPage.goto(participantUrl(modulePage, { t: crypto.randomBytes(32).toString('hex') }));
            await expect(title(participantPage)).toHaveText(heading);
            await expect(participantPage.locator('div.red')).toContainText(LINK_INVALID);
            await expect(participantPage.getByRole('link', { name: 'Request a new link' })).toHaveAttribute('href', participantUrl('src/forgot-password'));
            await expect(participantPage.locator('input[name="new_password"]')).toHaveCount(0);
            await snap(participantPage, 'link not valid');

            await participantPage.goto(project.surveyUrl);
            await expect(participantPage).toHaveURL(/page=src%2Flogin/);
        });

        test('without a token the visitor is sent to the login page', async ({ participantPage, snap }) => {
            await participantPage.goto(participantUrl(modulePage));
            await expect(participantPage).toHaveURL(participantUrl('src/login'));
            await expect(title(participantPage)).toHaveText('Login');
            await snap(participantPage, 'login page');
        });
    });
}

test.describe('Account email', () => {
    test('comes from the default sender and gives the username and a create-password link', async ({ adminPage, participantPage, mail, snap }) => {
        const participant = await withSystemSettings(adminPage, { 'email-from-address': '' }, () =>
            registerParticipant(adminPage, project.pid, { firstName: 'Erin', lastName: 'Mailer' }));

        const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
        expect(email.subject).toBe('REDCapPRO - Account Management');
        expect(email.from).toBe('noreply@REDCapPRO.com');
        expect(email.to).toEqual([participant.email]);
        expect(bodyText(email)).toBe(
            'Hello Erin Mailer, ' +
            'An account has been created for you in order to take part in a research study. ' +
            `This is your username: ${participant.username} ` +
            'Write it down someplace safe, because you will need to know your username to take part in the study. ' +
            'To use your account, first you will need to create a password. ' +
            'Click the link to create your password: here ' +
            'That link will only work for the next 24 hours. ' +
            'If you have any questions, contact a member of the study team.'
        );
        expect(email.links).toHaveLength(1);
        expectTokenLink(email.links[0], 'src/create-password');

        await showEmail(participantPage, email);
        await snap(participantPage, 'account email');
        await participantPage.getByRole('link', { name: 'here' }).click();
        await expect(title(participantPage)).toHaveText('Create Password');
        await expect(participantPage.locator('form')).toContainText(`Username: ${participant.username}`);
    });

    test('is sent from the system "Email From Address" when one is set', async ({ adminPage, mail }) => {
        const participant = await withSystemSettings(adminPage, { 'email-from-address': 'study-team@example.org' }, () =>
            registerParticipant(adminPage, project.pid));

        const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
        expect(email.from).toBe('study-team@example.org');
    });

    test('the account, reset and username emails end with the study contact of the project settings', async ({ adminPage, participantPage, mail, snap }) => {
        const contact = { 'pc-name': 'Dr. Casey Contact', 'pc-email': 'casey.contact@example.org', 'pc-phone': '555-0100' };
        const contactText = 'If you have any questions, contact a member of the study team. Name: Dr. Casey Contact Email: casey.contact@example.org Phone: 555-0100';
        /** @param {Email} email */
        const expectContact = (email) => {
            expect(bodyText(email)).toContain(contactText);
            const mailto = email.links.find((href) => href.startsWith('mailto:'));
            expect(mailto).toContain(`mailto:casey.contact@example.org?subject=${encodeURIComponent(email.subject)}&body=`);
            expect(decodeURIComponent(/** @type {string} */ (mailto))).toContain(`Project ID: ${project.pid}\nProject Title: ${project.title}`);
        };

        await saveModuleSettings(adminPage, project.pid, contact);
        try {
            const participant = await registerParticipant(adminPage, project.pid);
            const accountEmail = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
            expectContact(accountEmail);
            await showEmail(participantPage, accountEmail);
            await snap(participantPage, 'account email with contact');

            const resetEmail = await requestPasswordReset(participantPage, mail, participant.username, participant.email);
            expectContact(resetEmail);
            await showEmail(participantPage, resetEmail);
            await snap(participantPage, 'reset email with contact');

            await participantPage.goto(participantUrl('src/forgot-username'));
            await participantPage.locator('input[name="email"]').fill(participant.email);
            await submitForm(participantPage);
            const usernameEmail = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.USERNAME });
            expectContact(usernameEmail);
            await showEmail(participantPage, usernameEmail);
            await snap(participantPage, 'username email with contact');
        } finally {
            // The other tests of this file expect emails without contact details
            await saveModuleSettings(adminPage, project.pid, { 'pc-name': '', 'pc-email': '', 'pc-phone': '' });
        }
    });
});

test.describe('Forgot password', () => {
    test('is reached from the login page and links to Forgot Username', async ({ participantPage, snap }) => {
        await participantPage.goto(project.surveyUrl);
        await expect(title(participantPage)).toHaveText('Login');
        await participantPage.locator('a[href*="forgot-password"]').click();

        await expect(participantPage).toHaveURL(participantUrl('src/forgot-password'));
        await expect(participantPage).toHaveTitle('REDCapPRO Forgot Password?');
        await expect(title(participantPage)).toHaveText('Forgot Password?');
        await expect(participantPage.getByText('Provide the username or email address associated with your account.')).toBeVisible();
        const form = participantPage.locator('form');
        await expect(form.locator('label')).toHaveText('Username or Email Address');
        await expect(form.locator('input[name="username"]')).toHaveAttribute('type', 'text');
        await expect(form.locator('input[type="submit"]')).toHaveValue('Submit');
        await snap(participantPage, 'forgot password form');

        await participantPage.getByRole('link', { name: 'Forgot Username?' }).click();
        await expect(participantPage).toHaveURL(participantUrl('src/forgot-username'));
        await expect(participantPage.locator('input[name="email"]')).toBeVisible();
    });

    test('an empty submission asks for the username', async ({ participantPage, snap }) => {
        await participantPage.goto(participantUrl('src/forgot-password'));
        await submitForm(participantPage);
        await expect(feedback(participantPage, 'username')).toHaveText('Please enter your username.');
        await expect(participantPage.locator('input[name="username"]')).toHaveClass(/is-invalid/);
        await snap(participantPage, 'username required');
    });

    test('a request by username sends a reset email and shows a neutral confirmation', async ({ participantPage, mail, snap }) => {
        await mail.deleteTo(member.email);

        await participantPage.goto(participantUrl('src/forgot-password'));
        await participantPage.locator('input[name="username"]').fill(member.username);
        await submitForm(participantPage);
        await expect(title(participantPage)).toHaveText('Forgot Password?');
        await expect(participantPage.getByText(RESET_REQUESTED)).toBeVisible();
        await expect(participantPage.locator('input[name="username"]')).toHaveCount(0);
        await snap(participantPage, 'confirmation');

        const email = await mail.waitForEmail({ to: member.email, subject: SUBJECT.ACCOUNT });
        expect(email.subject).toBe('REDCapPRO - Account Management');
        expect(email.from).toBe('noreply@REDCapPRO.com');
        expect(email.to).toEqual([member.email]);
        expect(bodyText(email)).toBe(
            'Hello, ' +
            'We have received a request to reset your account password. If you did not make this request, you can ignore this email. ' +
            'To reset your password, click the link below. ' +
            `This is your username: ${member.username} ` +
            'To reset your password, click here ' +
            'That link is only valid for the next hour. If it no longer works: Request a new link ' +
            'If you have any questions, contact a member of the study team.'
        );
        expect(email.links).toHaveLength(2);
        expectTokenLink(email.links[0], 'src/reset-password');
        expect(email.links[1]).toBe(participantUrl('src/forgot-password'));

        await showEmail(participantPage, email);
        await snap(participantPage, 'reset email');
        await participantPage.getByRole('link', { name: 'here' }).click();
        await expect(title(participantPage)).toHaveText('Reset Password');
        await expect(participantPage.locator('form')).toContainText(`Username: ${member.username}`);
        await snap(participantPage, 'reset form from the email link');
    });

    test('a request by email address, in any letter case, sends the reset email to the account\'s address', async ({ participantPage, mail, snap }) => {
        const email = await requestPasswordReset(participantPage, mail, member.email.toUpperCase(), member.email);
        await snap(participantPage, 'confirmation');
        expect(email.to).toEqual([member.email]);
        expect(bodyText(email)).toContain(`This is your username: ${member.username}`);

        await participantPage.goto(resetLinkOf(email));
        await expect(title(participantPage)).toHaveText('Reset Password');
        await expect(participantPage.locator('form')).toContainText(`Username: ${member.username}`);
    });

    test('an unknown username or address gets the same confirmation and no email', async ({ participantPage, mail, snap }) => {
        const unknownAddress = uniqueEmail('nobody');
        const newestBefore = await newestEmailId(mail, SUBJECT.ACCOUNT);

        for (const unknown of ['000-00-000', unknownAddress]) {
            await participantPage.goto(participantUrl('src/forgot-password'));
            await participantPage.locator('input[name="username"]').fill(unknown);
            await submitForm(participantPage);
            await expect(title(participantPage)).toHaveText('Forgot Password?');
            await expect(participantPage.getByText(RESET_REQUESTED)).toBeVisible();
            await expect(participantPage.locator('input[name="username"]')).toHaveCount(0);
        }
        await snap(participantPage, 'same confirmation');

        await mail.expectNoEmail({ to: unknownAddress }, NO_EMAIL_WATCH);
        // An unknown username has no address to watch: no reset email went to anybody
        expect(await newestEmailId(mail, SUBJECT.ACCOUNT)).toBe(newestBefore);
    });

    test('the reset email reuses the token of an unused account email, and using it retires both links', async ({ adminPage, participantPage, mail, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid);
        const createLink = createPasswordLink(participant);

        const firstReset = resetLinkOf(await requestPasswordReset(participantPage, mail, participant.username, participant.email));
        expect(tokenOf(firstReset)).toBe(tokenOf(createLink));

        // The link of the earlier email still works after the newer email was sent
        await participantPage.goto(createLink);
        await expect(title(participantPage)).toHaveText('Create Password');
        await expect(participantPage.locator('input[name="new_password"]')).toBeVisible();

        await participantPage.goto(firstReset);
        await submitPasswords(participantPage, config.participantPassword);
        await expect(title(participantPage)).toHaveText('Password Successfully Reset');

        await participantPage.goto(createLink);
        await expect(participantPage.locator('div.red')).toContainText(LINK_USED);
        await snap(participantPage, 'account email link after the reset');

        // Once a token is used, the next request issues a new one, which replaces the old one
        const secondReset = resetLinkOf(await requestPasswordReset(participantPage, mail, participant.username, participant.email));
        expect(tokenOf(secondReset)).not.toBe(tokenOf(firstReset));
        await participantPage.goto(firstReset);
        await expect(title(participantPage)).toHaveText('Reset Password');
        await expect(participantPage.locator('div.red')).toContainText(LINK_INVALID);
        await snap(participantPage, 'replaced link');

        await participantPage.goto(secondReset);
        await expect(participantPage.locator('input[name="new_password"]')).toBeVisible();
    });
    // GHSA-54q5-pv48-6vqh
    test('a participant is sent at most three reset emails in a row, and the page says the same each time', async ({ adminPage, participantPage, mail }) => {
        const participant = await registerParticipant(adminPage, project.pid);
        // The account email comes first; only the emails after it are counted
        await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
        await mail.deleteTo(participant.email);
        await participantPage.waitForTimeout(1500);
        const since = Date.now();
        for (let i = 0; i < 4; i++) {
            await participantPage.goto(participantUrl('src/forgot-password'));
            await participantPage.locator('input[name="username"]').fill(i % 2 ? participant.email : participant.username);
            await submitForm(participantPage);
            await expect(participantPage.getByText(RESET_REQUESTED), `request ${i + 1}`).toBeVisible();
        }
        await expect.poll(async () => (await mail.list({ to: participant.email, subject: SUBJECT.ACCOUNT, since })).length).toBe(3);
        // Still three a while later: the fourth request sent nothing. (Not expectNoEmail from now:
        // its second of clock slack can count the third email if it arrived just before.)
        await participantPage.waitForTimeout(3000);
        expect((await mail.list({ to: participant.email, subject: SUBJECT.ACCOUNT, since })).length).toBe(3);
    });
});

test.describe('Reset password', () => {
    test('the form applies the same password rules as Create Password', async ({ participantPage, mail, snap }) => {
        const email = await requestPasswordReset(participantPage, mail, member.username, member.email);

        await participantPage.goto(resetLinkOf(email));
        await expect(participantPage).toHaveTitle('REDCapPRO Reset Password');
        await expect(title(participantPage)).toHaveText('Reset Password');
        await expect(participantPage.getByText('Please fill out this form to reset your password.')).toBeVisible();
        const form = participantPage.locator('form');
        await expect(form).toContainText(`Username: ${member.username}`);
        await expect(form.locator('label')).toHaveText(['New Password', 'Confirm Password']);
        await snap(participantPage, 'reset password form');

        await submitForm(participantPage);
        await expect(feedback(participantPage, 'new_password')).toHaveText('Please enter your new password.');
        await expect(feedback(participantPage, 'confirm_password')).toHaveText('Please confirm the password.');
        await snap(participantPage, 'both fields required');

        for (const { fault, password } of WEAK_PASSWORDS) {
            await test.step(`a password with ${fault}`, async () => {
                await submitPasswords(participantPage, password);
                await expect(title(participantPage)).toHaveText('Reset Password');
                await expect(feedback(participantPage, 'new_password')).toHaveText(passwordRules());
                await expect(participantPage.locator('input[name="new_password"]')).toHaveClass(/is-invalid/);
            });
        }
        await snap(participantPage, 'password rules');

        await submitPasswords(participantPage, NEW_PASSWORD, '');
        await expect(feedback(participantPage, 'confirm_password')).toHaveText('Please confirm the password.');
        await expect(feedback(participantPage, 'new_password')).toBeEmpty();

        await submitPasswords(participantPage, NEW_PASSWORD, config.participantPassword);
        await expect(feedback(participantPage, 'confirm_password')).toHaveText('Password did not match.');
        await expect(feedback(participantPage, 'new_password')).toBeEmpty();
        await snap(participantPage, 'confirmation different');
    });

    test('the new password replaces the old one and the link cannot be used twice', async ({ adminPage, participantPage, newParticipantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        const resetLink = resetLinkOf(await requestPasswordReset(participantPage, mail, participant.username, participant.email));

        await participantPage.goto(resetLink);
        await submitPasswords(participantPage, NEW_PASSWORD);
        await expect(participantPage).toHaveTitle('REDCapPRO Password Successfully Reset');
        await expect(title(participantPage)).toHaveText('Password Successfully Reset');
        await expect(participantPage.getByText('You may now close this tab.')).toBeVisible();
        await snap(participantPage, 'password reset');

        const loginPage = await newParticipantPage();
        await loginPage.goto(project.surveyUrl);
        await submitLogin(loginPage, participant.username, config.participantPassword);
        await expect(loginPage.locator('.alert-danger')).toContainText('Invalid username or password.');
        await snap(loginPage, 'old password refused');
        await submitLogin(loginPage, participant.username, NEW_PASSWORD);
        await expect(loginPage).toHaveURL(project.surveyUrl);
        await expect(loginPage.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(loginPage, 'new password accepted');

        const laterVisit = await newParticipantPage();
        await laterVisit.goto(resetLink);
        await expect(title(laterVisit)).toHaveText('Reset Password');
        await expect(laterVisit.locator('div.red')).toContainText(LINK_USED);
        await expect(laterVisit.getByRole('link', { name: 'Request a new link' })).toHaveAttribute('href', participantUrl('src/forgot-password'));
        await expect(laterVisit.locator('input[name="new_password"]')).toHaveCount(0);
        await snap(laterVisit, 'used reset link');
    });

    test('a participant who came from a survey is returned to it after the reset', async ({ adminPage, participantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await mail.deleteTo(participant.email);

        await participantPage.goto(project.surveyUrl);
        await expect(title(participantPage)).toHaveText('Login');
        await participantPage.locator('a[href*="forgot-password"]').click();
        await participantPage.locator('input[name="username"]').fill(participant.username);
        await submitForm(participantPage);
        await expect(participantPage.getByText(RESET_REQUESTED)).toBeVisible();
        const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });

        await participantPage.goto(resetLinkOf(email));
        await snap(participantPage, 'reset form');
        await submitPasswords(participantPage, NEW_PASSWORD);
        await expect(participantPage).toHaveURL(project.surveyUrl);
        await expect(participantPage.locator('input[name="survey_username"]')).toHaveValue(participant.username);
        await snap(participantPage, 'back on the survey');
    });
});

test.describe('Password reset started by study staff', () => {
    test('"Reset Password" on the Manage Participants page sends the reset email, and its link works', async ({ adminPage, participantPage, mail, snap }) => {
        const participant = await createParticipant(adminPage, project.pid);
        await mail.deleteTo(participant.email);

        await selectOnManagePage(adminPage, participant);
        await adminPage.getByRole('button', { name: 'Reset Password' }).click();
        await expect(swal(adminPage)).toContainText('Successfully sent password reset email to participant.');
        await snap(adminPage, 'reset email sent');

        const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
        expect(email.from).toBe('noreply@REDCapPRO.com');
        expect(bodyText(email)).toContain('We have received a request to reset your account password.');
        expect(bodyText(email)).toContain(`This is your username: ${participant.username}`);
        expectTokenLink(email.links[0], 'src/reset-password');
        expect(email.links[1]).toBe(participantUrl('src/forgot-password'));

        await participantPage.goto(resetLinkOf(email));
        await expect(participantPage.locator('form')).toContainText(`Username: ${participant.username}`);
        await submitPasswords(participantPage, NEW_PASSWORD);
        await expect(title(participantPage)).toHaveText('Password Successfully Reset');
        await snap(participantPage, 'password reset');

        const logRow = await moduleLogRows(adminPage, project.pid, participant.username, 'Password Reset Email - Sent');
        await expect(logRow).toHaveCount(1);
        await expect(logRow).toContainText(config.users.admin.username);
        await snap(adminPage, 'reset in the module log');
    });

    test('changing the email address on the Manage Participants page invalidates an outstanding link', async ({ adminPage, participantPage, mail, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { enroll: true });
        const newAddress = uniqueEmail('changed');

        await selectOnManagePage(adminPage, participant);
        await adminPage.getByRole('button', { name: 'Change Email' }).click();
        await swal(adminPage).locator('input.swal2-input').fill(newAddress);
        await snap(adminPage, 'new email address');
        await swal(adminPage).locator('button.swal2-confirm').click();
        await expect(swal(adminPage)).toContainText("Successfully changed participant's email address.");

        await participantPage.goto(createPasswordLink(participant));
        await expect(title(participantPage)).toHaveText('Create Password');
        await expect(participantPage.locator('div.red')).toContainText(LINK_INVALID);
        await expect(participantPage.locator('input[name="new_password"]')).toHaveCount(0);
        await snap(participantPage, 'link sent to the old address');

        // A new link goes to the new address only, and works
        await mail.deleteTo(participant.email);
        const email = await requestPasswordReset(participantPage, mail, participant.username, newAddress);
        expect(email.to).toEqual([newAddress]);
        expect(tokenOf(resetLinkOf(email))).not.toBe(tokenOf(createPasswordLink(participant)));
        expect(await mail.list({ to: participant.email, subject: SUBJECT.ACCOUNT })).toHaveLength(0);
        await participantPage.goto(resetLinkOf(email));
        await submitPasswords(participantPage, config.participantPassword);
        await expect(title(participantPage)).toHaveText('Password Successfully Reset');
        await snap(participantPage, 'password set with the new link');
    });
});

test.describe('Forgot username', () => {
    test('is reached from the login page and links to Forgot Password', async ({ participantPage, snap }) => {
        await participantPage.goto(project.surveyUrl);
        await expect(title(participantPage)).toHaveText('Login');
        await participantPage.locator('a[href*="forgot-username"]').click();

        await expect(participantPage).toHaveURL(participantUrl('src/forgot-username'));
        await expect(participantPage).toHaveTitle('REDCapPRO Forgot Username?');
        await expect(title(participantPage)).toHaveText('Forgot Username?');
        await expect(participantPage.getByText('Provide the email address associated with your account.')).toBeVisible();
        const form = participantPage.locator('form');
        await expect(form.locator('label')).toHaveText('Email Address');
        await expect(form.locator('input[name="email"]')).toHaveAttribute('type', 'email');
        await expect(form.locator('input[type="submit"]')).toHaveValue('Submit');
        await snap(participantPage, 'forgot username form');

        await participantPage.getByRole('link', { name: 'Forgot Password?' }).click();
        await expect(participantPage).toHaveURL(participantUrl('src/forgot-password'));
        await expect(participantPage.locator('input[name="username"]')).toBeVisible();
    });

    test('the browser does not submit something that is not an email address', async ({ participantPage, snap }) => {
        await participantPage.goto(participantUrl('src/forgot-username'));
        let submitted = false;
        participantPage.on('request', (request) => {
            if (request.method() === 'POST') submitted = true;
        });

        await participantPage.locator('input[name="email"]').fill('not-an-address');
        await participantPage.locator('input[type="submit"]').click();
        await expect(participantPage.locator('input[name="email"]:invalid')).toHaveValue('not-an-address');
        await expect(participantPage.getByText(USERNAME_REQUESTED)).toHaveCount(0);
        expect(submitted).toBe(false);
        await snap(participantPage, 'browser validation');
    });

    test('an empty submission asks for the email address', async ({ participantPage, snap }) => {
        await participantPage.goto(participantUrl('src/forgot-username'));
        await submitForm(participantPage);
        await expect(feedback(participantPage, 'email')).toHaveText('Please enter your email address.');
        await expect(participantPage.locator('input[name="email"]')).toHaveClass(/is-invalid/);
        await snap(participantPage, 'email required');
    });

    test('a known address is sent its username and sees a neutral confirmation', async ({ participantPage, mail, snap }) => {
        await participantPage.goto(participantUrl('src/forgot-username'));
        await participantPage.locator('input[name="email"]').fill(member.email);
        await submitForm(participantPage);
        await expect(title(participantPage)).toHaveText('Forgot Username?');
        await expect(participantPage.getByText(USERNAME_REQUESTED)).toBeVisible();
        await expect(participantPage.locator('input[name="email"]')).toHaveCount(0);
        await snap(participantPage, 'confirmation');

        const email = await mail.waitForEmail({ to: member.email, subject: SUBJECT.USERNAME });
        expect(email.subject).toBe('REDCapPRO - Username');
        expect(email.from).toBe('noreply@REDCapPRO.com');
        expect(email.to).toEqual([member.email]);
        expect(bodyText(email)).toBe(
            'Hello, ' +
            `This is your username: ${member.username} ` +
            'Write it down someplace safe. ' +
            'If you did not request this email, please disregard. ' +
            'If you have any questions, contact a member of the study team.'
        );
        expect(email.links).toHaveLength(0);
        await showEmail(participantPage, email);
        await snap(participantPage, 'username email');
    });

    // A username is only ever sent to the address stored for the account. The lookup ignores
    // accents as well as letter case (the log table's collation is utf8mb4_unicode_ci), so an
    // address nobody registered can match one that is (GHSA-p86r-v7qv-4c2m)
    test('an address that only resembles a registered one is not sent the username', async ({ adminPage, participantPage, mail, snap }) => {
        const participant = await registerParticipant(adminPage, project.pid, { email: uniqueEmail('lookalike') });
        const lookAlike = participant.email.replace('lookalike', 'lookalik\u00e9');

        await participantPage.goto(participantUrl('src/forgot-username'));
        // Browsers refuse accented letters in an email field; other HTTP clients do not
        await participantPage.locator('input[name="email"]').evaluate((input) => input.setAttribute('type', 'text'));
        await participantPage.locator('input[name="email"]').fill(lookAlike);
        await submitForm(participantPage);
        await expect(participantPage.getByText(USERNAME_REQUESTED)).toBeVisible();
        await snap(participantPage, 'same confirmation');

        await mail.expectNoEmail({ to: lookAlike }, NO_EMAIL_WATCH);
    });

    test('an unknown address gets the same confirmation and no email', async ({ participantPage, mail, snap }) => {
        const unknownAddress = uniqueEmail('nobody');
        const newestBefore = await newestEmailId(mail, SUBJECT.USERNAME);

        await participantPage.goto(participantUrl('src/forgot-username'));
        await participantPage.locator('input[name="email"]').fill(unknownAddress);
        await submitForm(participantPage);
        await expect(title(participantPage)).toHaveText('Forgot Username?');
        await expect(participantPage.getByText(USERNAME_REQUESTED)).toBeVisible();
        await snap(participantPage, 'same confirmation');

        await mail.expectNoEmail({ to: unknownAddress }, NO_EMAIL_WATCH);
        expect(await newestEmailId(mail, SUBJECT.USERNAME)).toBe(newestBefore);
    });
});
