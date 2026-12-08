// @ts-check
/**
 * REDCap-PRO's staff role model (No Access / Monitor / Normal User / Manager, and REDCap
 * administrators, who are always managers): the project menu link, the Home page and its
 * tabs, which module pages and AJAX actions each role gets, and the Study Staff page
 * (src/manage-users.php) where managers assign the roles.
 */
const { test, expect } = require('../fixtures/test');
const { config } = require('../fixtures/config');
const { DEFAULT_USER_RIGHTS, moduleUrl, versionUrl, storageStatePath, getModuleSettings } = require('../fixtures/redcap');
const { ROLE, uniqueEmail, createTestProject, setStaffRoles, moduleLogRows, swal } = require('../fixtures/rcpro');

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('../fixtures/rcpro').TestProject} TestProject */

const STAFF = {
    admin: config.users.admin.username,
    manager: config.users.alice.username,
    user: config.users.bob.username,
    monitor: config.users.carol.username,
    /** a project user without a REDCap-PRO role (but with REDCap's Project Design rights) */
    none: config.users.dan.username,
};

const TEXT = {
    // REDCap's External Module framework, for a module page whose menu link the module hides
    noPermission: 'You do not have permission to access this page.',
    rolesChanged: 'Roles successfully changed',
    changedRoleLog: 'Changed user role',
    roleOptions: ['No Access', 'Monitor', 'Normal User', 'Manager'],
    staffColumns: ['Username', 'Name', 'Email', 'User Role'],
};

/** Role levels for the matrices: REDCap administrators get everything a manager gets, plus the Control Center */
const ADMIN = 4;

const ROLE_MATRIX = [
    { who: 'a monitor', username: STAFF.monitor, level: ROLE.MONITOR },
    { who: 'a normal user', username: STAFF.user, level: ROLE.USER },
    { who: 'a manager', username: STAFF.manager, level: ROLE.MANAGER },
    { who: 'a REDCap administrator', username: STAFF.admin, level: ADMIN },
];

/**
 * The module's project pages in the order of the tabs, with the lowest role level each
 * needs. Each role's tabs are exactly the pages that role may open.
 */
const PAGES = [
    { page: 'src/home', tab: 'Home', heading: 'Overview', minLevel: ROLE.MONITOR },
    { page: 'src/manage', tab: 'Manage Participants', heading: 'Manage Study Participants', minLevel: ROLE.MONITOR },
    { page: 'src/enroll', tab: 'Enroll', heading: 'Enroll a Participant', minLevel: ROLE.USER },
    { page: 'src/register', tab: 'Register', heading: 'Register a Participant', minLevel: ROLE.USER },
    { page: 'src/manage-users', tab: 'Study Staff', heading: 'Manage Study Staff', minLevel: ROLE.MANAGER },
    { page: 'src/settings', tab: 'Settings', heading: 'Settings', minLevel: ROLE.MANAGER },
    { page: 'src/logs', tab: 'Logs', heading: 'Project Logs', minLevel: ROLE.MANAGER },
];

/**
 * A representative AJAX action for each gate in src/classes/AjaxHandler.php, with what a
 * role that is too low gets back and a check of what an allowed role gets.
 * @type {{action: string, payload: () => Record<string, any>, minLevel: number, refused: any, allowed: (value: any) => void}[]}
 */
const AJAX_ACTIONS = [
    {
        action: 'getParticipants',
        payload: () => ({}),
        minLevel: ROLE.MONITOR,
        refused: 'You must be at least a monitor to view this page.',
        allowed: (value) => expect(Array.isArray(value)).toBe(true),
    },
    {
        action: 'searchParticipantByEmail',
        payload: () => ({ searchTerm: uniqueEmail('nobody') }),
        minLevel: ROLE.USER,
        refused: null,
        allowed: (value) => expect(value).toBe('No Participants Found'),
    },
    {
        // Without `confirm` the import only previews the CSV; nobody is registered
        action: 'importCsvRegister',
        payload: () => ({ data: `fname,lname,email\nAjax,Preview,${uniqueEmail('ajax.preview')}` }),
        minLevel: ROLE.USER,
        refused: null,
        allowed: (value) => expect(JSON.parse(value)).toMatchObject({ status: 'ok', table: expect.stringContaining('Ajax') }),
    },
    {
        action: 'getStaff',
        payload: () => ({}),
        minLevel: ROLE.MANAGER,
        refused: 'You must be a manager to view this page.',
        allowed: (value) => expect(value.map((/** @type {any} */ row) => row.username)).toContain(STAFF.manager),
    },
    {
        action: 'getLogs',
        payload: () => ({
            draw: 1,
            start: 0,
            length: 10,
            search: { value: '', regex: false },
            order: [{ column: 0, dir: 'desc' }],
            columns: ['timestamp', 'message'].map((data) => ({ data, search: { value: '', regex: false } })),
            cc: false,
        }),
        minLevel: ROLE.MANAGER,
        refused: null,
        allowed: (value) => expect(value.recordsTotal).toBeGreaterThan(0),
    },
    {
        action: 'getParticipantsCC',
        payload: () => ({}),
        minLevel: ADMIN,
        refused: 'You must be an admin to view this page',
        allowed: (value) => expect(Array.isArray(value)).toBe(true),
    },
];

/**
 * Call every action of AJAX_ACTIONS through the module's JavaScript module object on the
 * page that is loaded, and return action -> result.
 * @param {Page} page a REDCap-PRO page that initialises the JSMO (e.g. Manage Participants)
 */
async function callAjaxActions(page) {
    const calls = AJAX_ACTIONS.map(({ action, payload }) => ({ action, payload: payload() }));
    return page.evaluate(async (list) => {
        const module = /** @type {any} */ (window).ExternalModules.YaleREDCap.REDCapPRO;
        /** @type {Record<string, any>} */
        const results = {};
        for (const { action, payload } of list) results[action] = await module.ajax(action, payload);
        return results;
    }, calls);
}

/** @param {Page} page */
function tabs(page) {
    return page.locator('ul.rcpro-nav a.nav-link');
}

/** @param {Page} page */
function menuLink(page) {
    return page.locator(`a[data-link-key="${config.modulePrefix}-redcappro"]`);
}

/**
 * Open the Study Staff page and wait for the table to be filled
 * @param {Page} page
 * @param {number} pid
 */
async function openStudyStaff(page, pid) {
    await page.goto(moduleUrl('src/manage-users', { pid }));
    await expect(page.getByRole('heading', { name: 'Manage Study Staff' })).toBeVisible();
    await expect(page.locator('select.role_select').first()).toBeVisible();
}

/**
 * @param {Page} page
 * @param {string} username
 */
function roleSelect(page, username) {
    return page.locator(`#role_select_${username}`);
}

/**
 * Choose roles on the Study Staff page that is open and save them
 * @param {Page} page
 * @param {Record<string, number>} roles username -> ROLE.*
 */
async function saveRoles(page, roles) {
    for (const [username, role] of Object.entries(roles)) await roleSelect(page, username).selectOption(String(role));
    await page.locator('#role_select_submit').click();
    await expect(swal(page).locator('.swal2-title')).toHaveText(TEXT.rolesChanged);
}

/** Project with every role. The tests that use it change no role; those that do make their own project. */
/** @type {TestProject} */
let project;

test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: storageStatePath(STAFF.admin) });
    project = await createTestProject(await context.newPage(), {
        title: 'Study staff roles',
        staff: {
            [STAFF.manager]: ROLE.MANAGER,
            [STAFF.user]: ROLE.USER,
            [STAFF.monitor]: ROLE.MONITOR,
            [STAFF.none]: ROLE.NONE,
        },
        // Without the module's own check, REDCap shows module links to users with Project Design rights
        rights: { [STAFF.none]: { design: 1 } },
    });
    await context.close();
});

test.describe('project menu link', () => {
    for (const { who, username } of ROLE_MATRIX) {
        test(`${who} sees the REDCapPRO link in the project menu, and it opens the Home page`, async ({ userPage, snap }) => {
            const page = await userPage(username);
            await page.goto(versionUrl(`index.php?pid=${project.pid}`));
            await expect(menuLink(page)).toHaveText('REDCapPRO');
            await snap(page, 'project home with menu link');

            await menuLink(page).click();
            await expect(page).toHaveURL(/page=src%2Fhome/);
            await expect(page.locator('.home-form h4')).toHaveText('Overview');
        });
    }

    test('a project user without a REDCapPRO role does not see the link, even with Project Design rights', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.none);
        await page.goto(versionUrl(`index.php?pid=${project.pid}`));
        await expect(page.locator('#west')).toContainText('Project Home');
        await expect(menuLink(page)).toHaveCount(0);
        await snap(page, 'project home without menu link');
    });
});

test.describe('Home page', () => {
    test('the Home page gives an overview of REDCapPRO and links to its documentation', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.monitor);
        await page.goto(moduleUrl('src/home', { pid: project.pid }));
        const home = page.locator('.home-form');
        await expect(home.locator('h4')).toHaveText('Overview');
        await expect(home.locator('li')).toHaveText([
            'REDCapPRO allows participants/patients to directly report study data (i.e., ePRO).',
            "Its primary purpose is to allow the identification of a survey participant and to log that information in a REDCap project's audit trail in a manner compliant with regulatory stipulations (primarily FDA's 21 CFR Part 11).",
            'To achieve this, project users must first register a participant with REDCapPRO and then enroll that participant in the REDCap project.',
        ]);
        await expect(home).toContainText('Click here for more information');
        const docs = home.getByRole('link', { name: 'here', exact: true });
        await expect(docs).toHaveAttribute('href', 'https://github.com/AndrewPoppe/REDCap-PRO#readme');
        await expect(docs).toHaveAttribute('target', '_blank');
        await expect(page.locator('img[src*="RCPro_Logo.svg"]')).toBeVisible();
        await expect(tabs(page).and(page.locator('.active'))).toHaveText('Home');
        await snap(page, 'home page');
    });
});

test.describe('pages each role may open', () => {
    for (const { who, username, level } of ROLE_MATRIX) {
        const allowed = PAGES.filter(({ minLevel }) => level >= minLevel);
        const refused = PAGES.filter((page) => !allowed.includes(page));
        const summary = refused.length ? `is sent to Home from ${refused.map(({ tab }) => tab).join(', ')}` : 'opens every page';
        test(`${who} has the tabs ${allowed.map(({ tab }) => tab).join(', ')} and ${summary}`, async ({ userPage, snap }) => {
            const page = await userPage(username);
            await page.goto(moduleUrl('src/home', { pid: project.pid }));
            await expect(tabs(page)).toHaveText(allowed.map(({ tab }) => tab));
            await snap(page, 'home tabs');

            // Home, the first allowed page, is open already
            for (const { page: pageName, tab, heading } of allowed.slice(1)) {
                await page.goto(moduleUrl(pageName, { pid: project.pid }));
                await expect(page, `${tab} opens`).toHaveURL(new RegExp(`page=${encodeURIComponent(pageName)}&`));
                await expect(page.getByRole('heading', { level: 2, name: heading, exact: true })).toBeVisible();
                await expect(tabs(page).and(page.locator('.active'))).toHaveText(tab);
            }
            await snap(page, `last allowed page ${allowed[allowed.length - 1].tab}`);

            for (const { page: pageName, tab, heading } of refused) {
                await page.goto(moduleUrl(pageName, { pid: project.pid }));
                await expect(page, `${tab} redirects to Home`).toHaveURL(/page=src%2Fhome&/);
                await expect(page.locator('.home-form h4')).toHaveText('Overview');
                await expect(page.getByRole('heading', { level: 2, name: heading, exact: true })).toHaveCount(0);
            }
            if (refused.length) await snap(page, `redirected from ${refused[refused.length - 1].tab}`);
        });
    }

    test('a project user without a REDCapPRO role is refused every page, Home included', async ({ userPage, snap }) => {
        // README.md says the Home tab is open to anyone, but Home is the page of the menu link,
        // and REDCap's module framework refuses a page whose link the module hides for role 0.
        const page = await userPage(STAFF.none);
        for (const { page: pageName, tab } of PAGES) {
            await page.goto(moduleUrl(pageName, { pid: project.pid }));
            await expect(page, `${tab} redirects to Home`).toHaveURL(/page=src%2Fhome&/);
            await expect(page.locator('body')).toHaveText(TEXT.noPermission);
        }
        await snap(page, 'no permission');
    });
});

test.describe('AJAX actions each role may call', () => {
    for (const { who, username, level } of ROLE_MATRIX) {
        test(`${who} gets data only from the actions of their role`, async ({ userPage, snap }) => {
            const page = await userPage(username);
            await page.goto(moduleUrl('src/manage', { pid: project.pid }));
            await expect(page.getByRole('heading', { name: 'Manage Study Participants' })).toBeVisible();
            const results = await callAjaxActions(page);
            for (const { action, minLevel, refused, allowed } of AJAX_ACTIONS) {
                if (level >= minLevel) {
                    allowed(results[action]);
                } else {
                    expect(results[action], `${action} is refused`).toEqual(refused);
                }
            }
            await snap(page, 'page the calls were made from');
        });
    }

    test('a user whose role is revoked while a module page is open is refused every action', async ({ adminPage, userPage, snap }) => {
        const own = await createTestProject(adminPage, { title: 'Revoked role', staff: { [STAFF.none]: ROLE.MONITOR } });
        const page = await userPage(STAFF.none);
        await page.goto(moduleUrl('src/manage', { pid: own.pid }));
        await expect(page.getByRole('heading', { name: 'Manage Study Participants' })).toBeVisible();
        await snap(page, 'page opened as a monitor');

        await setStaffRoles(adminPage, own.pid, { [STAFF.none]: ROLE.NONE });
        const results = await callAjaxActions(page);
        for (const { action, refused } of AJAX_ACTIONS) {
            expect(results[action], `${action} is refused`).toEqual(refused);
        }
    });
});

test.describe('Control Center pages', () => {
    test('REDCapPRO Control Center pages are refused to every non-administrator, whatever their project role', async ({ userPage, adminPage, snap }) => {
        for (const username of [STAFF.manager, STAFF.monitor]) {
            const page = await userPage(username);
            // The Control Center menu link's page: REDCap sends non-administrators to its home page
            await page.goto(moduleUrl('src/cc_projects'));
            await expect(page, `${username} is sent away from the Projects page`).toHaveURL(`${config.redcapUrl}/`);
            await expect(page.locator('img[src*="RCPro_Logo.svg"]')).toHaveCount(0);
            await snap(page, `${username} sent to the REDCap home page`);

            // The other pages stop before writing anything
            for (const ccPage of ['src/cc_participants', 'src/cc_staff', 'src/cc_logs']) {
                await page.goto(moduleUrl(ccPage));
                await expect(page.locator('body'), `${username} gets an empty ${ccPage}`).toHaveText('');
            }
        }

        await adminPage.goto(moduleUrl('src/cc_projects'));
        await expect(adminPage.getByRole('heading', { level: 2, name: 'Projects', exact: true })).toBeVisible();
        await snap(adminPage, 'administrator on the Control Center page');
    });
});

test.describe('Study Staff page', () => {
    test('lists every REDCap user of the project with name, email and current role', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.manager);
        await openStudyStaff(page, project.pid);
        await expect(page.locator('.dataTables_scrollHead th:visible, .dt-scroll-head th:visible')).toHaveText(TEXT.staffColumns);

        const expectedRoles = {
            [STAFF.admin]: ROLE.MANAGER,
            [STAFF.manager]: ROLE.MANAGER,
            [STAFF.user]: ROLE.USER,
            [STAFF.monitor]: ROLE.MONITOR,
            [STAFF.none]: ROLE.NONE,
        };
        const users = await project.api.exportUsers();
        expect(users.map((/** @type {any} */ user) => user.username).sort()).toEqual(Object.keys(expectedRoles).sort());
        const rows = page.locator('#RCPRO_TABLE tbody tr');
        await expect(rows).toHaveCount(users.length);
        for (const user of users) {
            const row = rows.filter({ has: roleSelect(page, user.username) });
            await expect(row.locator('td')).toHaveText([user.username, `${user.firstname} ${user.lastname}`, user.email, /.*/]);
            await expect(roleSelect(page, user.username)).toHaveValue(String(expectedRoles[user.username]));
            await expect(roleSelect(page, user.username).locator('option')).toHaveText(TEXT.roleOptions);
        }
        await snap(page, 'study staff table');
    });

    test('the "staff permissions" link explains the three roles', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.manager);
        await openStudyStaff(page, project.pid);
        await expect(page.locator('.manageContainer p').first()).toHaveText('Set staff permissions');
        await page.locator('#infotext').click();
        const dialog = swal(page);
        await expect(dialog.locator('.swal2-title')).toHaveText('Staff Roles');
        await expect(dialog.locator('.swal2-html-container')).toContainText('Staff may have one of the following roles:');
        await expect(dialog.locator('.swal2-html-container li')).toHaveText([
            'Manager: Highest permissions. Has the ability to grant/revoke staff access. You are a manager if you are reading this.',
            'User: Able to view participant identifying information, register participants, enroll/disenroll participants in the study, and initiate password reset.',
            'Monitor: Basic access. Can only view usernames and initiate password resets.',
        ]);
        await snap(page, 'staff roles dialog');

        await dialog.locator('button.swal2-confirm', { hasText: 'Got it!' }).click();
        await expect(page.locator('.swal2-popup')).toHaveCount(0);
    });

    test('Save Changes and Reset stay disabled until a role is changed, and Reset puts the roles back', async ({ userPage, snap }) => {
        const page = await userPage(STAFF.manager);
        await openStudyStaff(page, project.pid);
        const save = page.locator('#role_select_submit');
        const reset = page.locator('#role_select_reset');
        await expect(save).toHaveText('Save Changes');
        await expect(reset).toHaveText('Reset');
        await expect(save).toBeDisabled();
        await expect(reset).toBeDisabled();

        await roleSelect(page, STAFF.monitor).selectOption(String(ROLE.MANAGER));
        await roleSelect(page, STAFF.none).selectOption(String(ROLE.USER));
        await expect(save).toBeEnabled();
        await expect(reset).toBeEnabled();
        await snap(page, 'two roles changed');

        // Changing one of them back still leaves a change to save
        await roleSelect(page, STAFF.monitor).selectOption(String(ROLE.MONITOR));
        await expect(save).toBeEnabled();

        await reset.click();
        await expect(roleSelect(page, STAFF.monitor)).toHaveValue(String(ROLE.MONITOR));
        await expect(roleSelect(page, STAFF.none)).toHaveValue(String(ROLE.NONE));
        await expect(save).toBeDisabled();
        await expect(reset).toBeDisabled();
        await snap(page, 'after reset');

        await page.reload();
        await expect(roleSelect(page, STAFF.none)).toHaveValue(String(ROLE.NONE));
    });

    test('a saved role change is confirmed, logged and takes effect for that user at once', async ({ adminPage, userPage, snap }) => {
        const own = await createTestProject(adminPage, { title: 'Role change', staff: { [STAFF.manager]: ROLE.MANAGER, [STAFF.monitor]: ROLE.MONITOR } });
        const monitorPage = await userPage(STAFF.monitor);
        await monitorPage.goto(moduleUrl('src/enroll', { pid: own.pid }));
        await expect(monitorPage).toHaveURL(/page=src%2Fhome&/);
        await expect(tabs(monitorPage)).toHaveText(['Home', 'Manage Participants']);
        await snap(monitorPage, 'monitor is sent to Home from Enroll');

        const managerPage = await userPage(STAFF.manager);
        await openStudyStaff(managerPage, own.pid);
        await saveRoles(managerPage, { [STAFF.monitor]: ROLE.USER });
        await snap(managerPage, 'roles successfully changed');
        await managerPage.keyboard.press('Escape');
        await expect(roleSelect(managerPage, STAFF.monitor)).toHaveValue(String(ROLE.USER));
        await expect(roleSelect(managerPage, STAFF.monitor)).toHaveAttribute('orig_value', String(ROLE.USER));
        await expect(managerPage.locator('#role_select_submit')).toBeDisabled();

        await monitorPage.goto(moduleUrl('src/enroll', { pid: own.pid }));
        await expect(monitorPage.getByRole('heading', { level: 2, name: 'Enroll a Participant' })).toBeVisible();
        await expect(tabs(monitorPage)).toHaveText(['Home', 'Manage Participants', 'Enroll', 'Register']);
        await snap(monitorPage, 'now a normal user on Enroll');

        const settings = await getModuleSettings(adminPage, own.pid);
        expect(settings.users).toEqual([STAFF.monitor]);
        expect(settings.monitors).toEqual([]);

        const logRows = await moduleLogRows(managerPage, own.pid, STAFF.monitor, TEXT.changedRoleLog);
        await expect(logRows).toHaveCount(1);
        await logRows.first().click();
        const details = swal(managerPage).locator('.swal2-html-container');
        await expect(details).toContainText(`redcap_user: ${STAFF.manager}`);
        await expect(details).toContainText(`redcap_user_acted_upon: ${STAFF.monitor}`);
        await expect(details).toContainText('old_role: 1');
        await expect(details).toContainText('new_role: 2');
        await snap(managerPage, 'changed user role log entry');
    });
});

test.describe('Study Staff edge cases', () => {
    test('a manager can demote themselves, and loses the Study Staff page at once', async ({ adminPage, userPage, snap }) => {
        const own = await createTestProject(adminPage, { title: 'Self demotion', staff: { [STAFF.manager]: ROLE.MANAGER } });
        const page = await userPage(STAFF.manager);
        await openStudyStaff(page, own.pid);
        await saveRoles(page, { [STAFF.manager]: ROLE.MONITOR });
        await snap(page, 'saved own demotion');

        await page.goto(moduleUrl('src/manage-users', { pid: own.pid }));
        await expect(page).toHaveURL(/page=src%2Fhome&/);
        await expect(tabs(page)).toHaveText(['Home', 'Manage Participants']);
        await snap(page, 'demoted manager on Home');
        expect((await getModuleSettings(adminPage, own.pid)).monitors).toEqual([STAFF.manager]);
    });

    // Module bug: after the save, the page asks for the staff list again; getStaff now refuses
    // with the string "You must be a manager to view this page.", and manage-users.php:169-171
    // hands that string to DataTables as the row data. The table shows "Showing 1 to 10 of 40
    // results": one empty row with a "No Access" select per character of the message.
    test.fixme('a manager who has just demoted themselves is not shown a table of empty rows', async ({ adminPage, userPage, snap }) => {
        const own = await createTestProject(adminPage, { title: 'Self demotion table', staff: { [STAFF.manager]: ROLE.MANAGER } });
        const page = await userPage(STAFF.manager);
        await openStudyStaff(page, own.pid);
        await saveRoles(page, { [STAFF.manager]: ROLE.MONITOR });
        await page.keyboard.press('Escape');
        await snap(page, 'table after own demotion');
        await expect(page.locator('select.role_select')).toHaveCount(0);
    });

    test('an administrator\'s row always shows Manager, and choosing another role for it changes nothing', async ({ adminPage, snap }) => {
        const own = await createTestProject(adminPage, { title: 'Superuser row', staff: { [STAFF.user]: ROLE.USER } });
        await openStudyStaff(adminPage, own.pid);
        await expect(roleSelect(adminPage, STAFF.admin)).toHaveValue(String(ROLE.MANAGER));

        await saveRoles(adminPage, { [STAFF.admin]: ROLE.NONE });
        await snap(adminPage, 'saved No Access for the administrator');
        await openStudyStaff(adminPage, own.pid);
        await expect(roleSelect(adminPage, STAFF.admin)).toHaveValue(String(ROLE.MANAGER));
        await expect(tabs(adminPage)).toHaveText(PAGES.map(({ tab }) => tab));
        await snap(adminPage, 'administrator still a manager');
    });

    test('a user removed from the REDCap project loses access although their role is still stored', async ({ adminPage, userPage, snap }) => {
        const own = await createTestProject(adminPage, { title: 'Removed user', staff: { [STAFF.manager]: ROLE.MANAGER, [STAFF.user]: ROLE.USER } });
        const userTab = await userPage(STAFF.user);
        await userTab.goto(moduleUrl('src/register', { pid: own.pid }));
        await expect(userTab.getByRole('heading', { level: 2, name: 'Register a Participant' })).toBeVisible();

        await own.api.deleteUsers([STAFF.user]);
        expect((await getModuleSettings(adminPage, own.pid)).users).toEqual([STAFF.user]);

        // REDCap itself turns away users who are not in the project, before the module is asked
        await userTab.goto(moduleUrl('src/register', { pid: own.pid }));
        await expect(userTab.getByText('ACCESS DENIED!')).toBeVisible();
        await expect(userTab.locator('form.register-form')).toHaveCount(0);
        await snap(userTab, 'removed user opens Register');

        const managerPage = await userPage(STAFF.manager);
        await openStudyStaff(managerPage, own.pid);
        await expect(managerPage.locator('#RCPRO_TABLE tbody tr')).toHaveCount(2);
        await expect(roleSelect(managerPage, STAFF.user)).toHaveCount(0);
        await snap(managerPage, 'study staff without the removed user');
    });

    test('a user added to the project later is listed with No Access and gets no module page', async ({ adminPage, userPage, snap }) => {
        const own = await createTestProject(adminPage, { title: 'Added user', staff: { [STAFF.manager]: ROLE.MANAGER } });
        await own.api.importUsers([{ username: STAFF.none, ...DEFAULT_USER_RIGHTS }]);

        const managerPage = await userPage(STAFF.manager);
        await openStudyStaff(managerPage, own.pid);
        await expect(roleSelect(managerPage, STAFF.none)).toHaveValue(String(ROLE.NONE));
        await expect(roleSelect(managerPage, STAFF.none).locator('option:checked')).toHaveText('No Access');
        await snap(managerPage, 'new project user with No Access');

        const newUserPage = await userPage(STAFF.none);
        await newUserPage.goto(versionUrl(`index.php?pid=${own.pid}`));
        await expect(newUserPage.locator('#west')).toContainText('Project Home');
        await expect(menuLink(newUserPage)).toHaveCount(0);
        await newUserPage.goto(moduleUrl('src/manage', { pid: own.pid }));
        await expect(newUserPage.locator('body')).toHaveText(TEXT.noPermission);
        await snap(newUserPage, 'new project user refused');
    });
});
