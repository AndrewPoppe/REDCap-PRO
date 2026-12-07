// @ts-check
/**
 * The path every REDCap-PRO study depends on, from start to finish: staff register and
 * enroll a participant, the participant receives the email, creates a password, logs in
 * on a survey, and the response is attributed to the participant in REDCap's audit trail.
 */
const { test, expect } = require('../fixtures/test');
const { createTestProject, registerParticipant, setPassword, loginOnSurvey, SUBJECT } = require('../fixtures/rcpro');
const { config } = require('../fixtures/config');

test.describe.configure({ mode: 'serial' });

/** @type {import('../fixtures/rcpro').TestProject} */
let project;
/** @type {import('../fixtures/rcpro').Participant} */
let participant;

test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: require('../fixtures/redcap').storageStatePath('admin') });
    project = await createTestProject(await context.newPage(), { title: 'Core journey' });
    await context.close();
});

test('staff register and enroll a participant, who receives an account email', async ({ adminPage, mail, snap }) => {
    participant = await registerParticipant(adminPage, project.pid, {
        firstName: 'Corey',
        lastName: 'Journey',
        enroll: true,
        dag: 'Unassigned',
    });
    await snap(adminPage, 'registered and enrolled');

    expect(participant.username).toMatch(/^\d{3}-\d{2}-\d{3}$/);
    const email = await mail.waitForEmail({ to: participant.email, subject: SUBJECT.ACCOUNT });
    expect(email.from).toBe('noreply@REDCapPRO.com');
    expect(email.text).toContain('Hello Corey Journey');
    expect(email.text).toContain(participant.username);
});

test('the participant creates a password from the emailed link', async ({ participantPage, snap }) => {
    await participantPage.goto(/** @type {string} */ (participant.createPasswordUrl));
    await expect(participantPage.locator('h2.title')).toHaveText('Create Password');
    await expect(participantPage.getByText(participant.username)).toBeVisible();
    await snap(participantPage, 'create password form');

    await setPassword(participantPage, /** @type {string} */ (participant.createPasswordUrl));
    await expect(participantPage.locator('h2.title')).toHaveText('Password Successfully Set');
    await snap(participantPage, 'password set');
});

test('the participant logs in on the survey and the response is attributed to them', async ({ participantPage, snap }) => {
    await participantPage.goto(project.surveyUrl);
    await expect(participantPage).toHaveURL(/page=src%2Flogin/);
    await expect(participantPage.locator('h2.title')).toHaveText('Login');
    await snap(participantPage, 'login page');

    await loginOnSurvey(participantPage, project.surveyUrl, participant);
    await expect(participantPage).toHaveURL(project.surveyUrl);
    await expect(participantPage.locator('input[name="survey_username"]')).toHaveValue(participant.username);
    await participantPage.locator('input[name="favorite_color"]').fill('teal');
    await snap(participantPage, 'survey');

    await participantPage.locator('button[name="submit-btn-saverecord"]').click();
    await expect(participantPage.getByText('Thank you for taking the survey.')).toBeVisible();
    await snap(participantPage, 'survey completed');

    const records = await project.api.exportRecords();
    expect(records).toHaveLength(1);
    expect(records[0].favorite_color).toBe('teal');
    expect(records[0].survey_username).toBe(participant.username);

    const log = await project.api.exportLogging();
    const dataEntry = log.find((entry) => /record/i.test(entry.action) && entry.details.includes("favorite_color = 'teal'"));
    expect(dataEntry, 'a logging entry for the saved response').toBeTruthy();
    expect(dataEntry?.username).toBe(participant.username);
    expect(log.some((entry) => entry.username === participant.username && entry.action.includes('REDCapPRO Survey Accessed'))).toBe(true);
});
