<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * REDCap-PRO roles of REDCap users (3 manager, 2 user, 1 monitor, 0 none) and the decisions
 * REDCapPRO.php bases on them.
 */
class StaffRolesTest extends RedcapProTestCase
{
    private int $pid;

    public function setUp() : void
    {
        parent::setUp();
        $this->pid = $this->createRedcapProject();
        $this->setProjectContext($this->pid);
    }

    public function roleListProvider() : array
    {
        return [
            'manager' => [ 3, 3 ],
            'user'    => [ 2, 2 ],
            'monitor' => [ 1, 1 ],
        ];
    }

    /** @dataProvider roleListProvider */
    public function testUserRoleComesFromTheRoleListTheUserIsIn(int $assigned, int $expected)
    {
        $this->actAs('rcpro_unit_staff');
        $this->assignRole('rcpro_unit_staff', $assigned, $this->pid);

        $this->assertSame($expected, $this->module->getUserRole('rcpro_unit_staff'));
    }

    public function testUserInNoRoleListHasNoRole()
    {
        $this->actAs('rcpro_unit_staff');
        $this->assignRole('rcpro_unit_other', 3, $this->pid);

        $this->assertSame(0, $this->module->getUserRole('rcpro_unit_staff'));
    }

    public function testEmptyUsernameHasNoRoleEvenWhenTheListsContainThePlaceholder()
    {
        // The role lists are stored with a '' placeholder entry.
        $this->module->setProjectSetting('managers', [ '' ], $this->pid);

        $this->assertSame(0, $this->module->getUserRole(''));
    }

    public function testSuperUserIsAManagerWithoutBeingListed()
    {
        $this->actAs('rcpro_unit_admin', true);

        $this->assertSame(3, $this->module->getUserRole('rcpro_unit_admin'));
    }

    public function testSuperUserIsAManagerEvenOutsideAProject()
    {
        $this->actAs('rcpro_unit_admin', true);
        $_GET = [];

        $this->assertSame(3, $this->module->getUserRole('rcpro_unit_admin'));
    }

    public function testSuperUserSpoofedOnlyInTheFrameworkIsNotAManager()
    {
        // getUserRole() asks redcap_user_information, not the framework's session flag.
        $this->actAs('rcpro_unit_staff');
        \ExternalModules\ExternalModules::setSuperUser(true);

        $this->assertSame(0, $this->module->getUserRole('rcpro_unit_staff'));
    }

    public function testUserWithoutAnAccountRowKeepsTheRoleAssignedToThem()
    {
        $this->assignRole('rcpro_unit_never_logged_in', 2, $this->pid);

        $this->assertSame(2, $this->module->getUserRole('rcpro_unit_never_logged_in'));
    }

    public function testHighestListWinsWhenAUserIsInSeveralLists()
    {
        $this->assignRole('rcpro_unit_staff', 1, $this->pid);
        $this->assignRole('rcpro_unit_staff', 3, $this->pid);

        $this->assertSame(3, $this->module->getUserRole('rcpro_unit_staff'));
    }

    public function testRoleIsPerProject()
    {
        $otherPid = $this->createRedcapProject();
        $this->assignRole('rcpro_unit_staff', 3, $otherPid);

        $this->assertSame(0, $this->module->getUserRole('rcpro_unit_staff'));
        $this->setProjectContext($otherPid);
        $this->assertSame(3, $this->module->getUserRole('rcpro_unit_staff'));
    }

    public function testRoleOfANonAdminCannotBeLookedUpOutsideAProject()
    {
        // Every page that asks for a role runs with a pid; without one the framework refuses.
        $_GET = [];
        $this->expectException(\Exception::class);
        $this->module->getUserRole('rcpro_unit_staff');
    }

    public function testRoleLookupIgnoresCase()
    {
        // Issue #144: REDCap usernames are not case-sensitive
        $this->assignRole('rcpro_unit_staff', 3, $this->pid);

        $this->assertSame(3, $this->module->getUserRole('RCPRO_UNIT_STAFF'));
    }

    public function testRolesOfSeveralUsersAreLookedUpTogether()
    {
        // The staff table and the staff form look up every project user at once
        $this->assignRole('rcpro_unit_m', 3, $this->pid);
        $this->assignRole('rcpro_unit_u', 2, $this->pid);
        $this->assignRole('rcpro_unit_x', 1, $this->pid);

        $this->assertSame(
            [ 'RCPRO_UNIT_M' => 3, 'rcpro_unit_u' => 2, 'rcpro_unit_x' => 1, 'rcpro_unit_none' => 0, '' => 0 ],
            $this->module->getUserRoles([ 'RCPRO_UNIT_M', 'rcpro_unit_u', 'rcpro_unit_x', 'rcpro_unit_none', '' ])
        );
    }

    public function testSeveralSuperUsersAreManagersEvenOutsideAProject()
    {
        // The staff lists are only read for a user who is not a superuser
        $this->createRedcapUser('rcpro_unit_admin', true);
        $this->createRedcapUser('rcpro_unit_admin2', true);
        $_GET = [];

        $this->assertSame(
            [ 'rcpro_unit_admin' => 3, 'rcpro_unit_admin2' => 3 ],
            $this->module->getUserRoles([ 'rcpro_unit_admin', 'rcpro_unit_admin2' ])
        );
    }

    public function testChangeUserRoleStoresTheLowerCaseNameAndReplacesAnyOtherCase()
    {
        $this->assignRole('RCPro_Unit_Staff', 1, $this->pid);

        $this->module->changeUserRole('RCPRO_UNIT_STAFF', '1', '3');

        $this->assertSame([ '' ], $this->module->getProjectSetting('monitors'));
        $this->assertSame([ '', 'rcpro_unit_staff' ], $this->module->getProjectSetting('managers'));
        $this->assertSame(3, $this->module->getUserRole('RCPro_Unit_Staff'));
    }

    public function testRoleSavedFromTheStaffListAppliesToAUsernameWithCapitals()
    {
        $this->actAs('RCPro_Unit_Mixed');
        $this->addProjectUser($this->pid, 'RCPro_Unit_Mixed');
        $listedName = $this->module->getProjectUsers()[0]['username'];
        $this->module->changeUserRole($listedName, '0', '3');

        $this->assertSame(3, $this->module->getUserRole($this->module->safeGetUsername()));
    }

    public function testChangeUserRoleMovesTheUserToTheNewList()
    {
        $this->assignRole('rcpro_unit_staff', 1, $this->pid);
        $this->assignRole('rcpro_unit_other', 1, $this->pid);

        $this->module->changeUserRole('rcpro_unit_staff', '1', '3');

        $this->assertSame([ '', 'rcpro_unit_staff' ], $this->module->getProjectSetting('managers'));
        $this->assertSame([ '', 'rcpro_unit_other' ], $this->module->getProjectSetting('monitors'));
        $this->assertSame([ '' ], $this->module->getProjectSetting('users'));
        $this->assertSame(3, $this->module->getUserRole('rcpro_unit_staff'));
        $this->assertSame(1, $this->module->getUserRole('rcpro_unit_other'));
    }

    public function testChangeUserRoleToZeroRemovesTheUserFromEveryList()
    {
        $this->assignRole('rcpro_unit_staff', 2, $this->pid);

        $this->module->changeUserRole('rcpro_unit_staff', '2', '0');

        $this->assertSame(0, $this->module->getUserRole('rcpro_unit_staff'));
        foreach ( [ 'managers', 'users', 'monitors' ] as $key ) {
            $this->assertNotContains('rcpro_unit_staff', $this->module->getProjectSetting($key), $key);
        }
    }

    public function testChangeUserRoleToAnUnknownRoleRemovesTheUser()
    {
        $this->assignRole('rcpro_unit_staff', 2, $this->pid);

        $this->module->changeUserRole('rcpro_unit_staff', '2', '7');

        $this->assertSame(0, $this->module->getUserRole('rcpro_unit_staff'));
    }

    public function testChangeUserRoleOnAProjectWithoutRoleListsCreatesThem()
    {
        $this->module->changeUserRole('rcpro_unit_staff', null, '2');

        $this->assertSame([ '', 'rcpro_unit_staff' ], $this->module->getProjectSetting('users'));
        $this->assertSame([ '' ], $this->module->getProjectSetting('managers'));
    }

    public function testChangeUserRoleLogsWhoChangedWhom()
    {
        $this->actAs('rcpro_unit_manager');

        $this->module->changeUserRole('rcpro_unit_staff', '1', '2');

        $logs = $this->findLogs('Changed user role', [ 'redcap_user', 'redcap_user_acted_upon', 'old_role', 'new_role' ]);
        $this->assertCount(1, $logs);
        $this->assertEquals($this->pid, $logs[0]['project_id']);
        $this->assertSame('rcpro_unit_manager', $logs[0]['redcap_user']);
        $this->assertSame('rcpro_unit_staff', $logs[0]['redcap_user_acted_upon']);
        $this->assertSame('1', $logs[0]['old_role']);
        $this->assertSame('2', $logs[0]['new_role']);
    }

    public function testChangeUserRoleOutsideAProjectChangesNothingAndLogsAnError()
    {
        $_GET = [];

        $this->module->changeUserRole('rcpro_unit_staff', null, '3');

        $this->assertCount(0, $this->findLogs('Changed user role'));
        $this->assertCount(1, $this->findLogs('Error changing user role'));
        $this->assertNull($this->module->getProjectSetting('managers', $this->pid));
    }

    public function testEnablingTheModuleInAProjectMakesTheEnablingUserAManager()
    {
        $this->actAs('rcpro_unit_staff');

        $this->module->redcap_module_project_enable('v9.9.9', $this->pid);

        $this->assertSame(3, $this->module->getUserRole('rcpro_unit_staff'));
        $this->assertTrue((new ProjectHelper($this->module))->checkProject($this->pid, true));
        $logs = $this->findLogs('Module Enabled', [ 'redcap_user', 'version' ]);
        $this->assertCount(1, $logs);
        $this->assertSame('rcpro_unit_staff', $logs[0]['redcap_user']);
        $this->assertSame('v9.9.9', $logs[0]['version']);
    }

    // GHSA-xw7c-653m-mp6m
    public function testReEnablingTheModuleKeepsTheStoredStaffRoles()
    {
        $this->assignRole('rcpro_unit_m', 3, $this->pid);
        $this->assignRole('rcpro_unit_staff', 1, $this->pid);
        (new ProjectHelper($this->module))->addProject($this->pid);
        $this->actAs('rcpro_unit_staff');

        $this->module->redcap_module_project_enable('v9.9.9', $this->pid);

        $this->assertSame(1, $this->module->getUserRole('rcpro_unit_staff'));
        $this->assertSame(3, $this->module->getUserRole('rcpro_unit_m'));
        $this->assertCount(0, $this->findLogs('Changed user role'));
        $this->assertSame('0', $this->findLogs('Module Enabled', [ 'made_manager' ])[0]['made_manager']);
    }

    public function testEnablingTheModuleInAProjectWhoseManagersListIsEmptyMakesTheEnablingUserAManager()
    {
        $this->module->setProjectSetting('managers', [ '', ' ' ], $this->pid);
        $this->assignRole('rcpro_unit_staff', 2, $this->pid);
        (new ProjectHelper($this->module))->addProject($this->pid);
        $this->actAs('rcpro_unit_staff');

        $this->module->redcap_module_project_enable('v9.9.9', $this->pid);

        $this->assertSame(3, $this->module->getUserRole('rcpro_unit_staff'));
        $this->assertSame('1', $this->findLogs('Module Enabled', [ 'made_manager' ])[0]['made_manager']);
    }

    public function testEnablingTheModuleWithoutAUsernameAddsNoManager()
    {
        \ExternalModules\ExternalModules::setUsername(null);
        $this->assertSame('', $this->module->safeGetUsername());

        $this->module->redcap_module_project_enable('v9.9.9', $this->pid);

        $this->assertNull($this->module->getProjectSetting('managers', $this->pid));
        $this->assertCount(0, $this->findLogs('Changed user role'));
    }

    public function linkVisibilityProvider() : array
    {
        return [
            'manager' => [ 3, true ],
            'user'    => [ 2, true ],
            'monitor' => [ 1, true ],
            'no role' => [ 0, false ],
        ];
    }

    /** @dataProvider linkVisibilityProvider */
    public function testProjectMenuLinkIsShownOnlyToStaffWithARole(int $role, bool $shown)
    {
        $this->actAs('rcpro_unit_staff');
        if ( $role > 0 ) {
            $this->assignRole('rcpro_unit_staff', $role, $this->pid);
        }
        $link = [ 'name' => 'REDCapPRO', 'url' => 'src/home.php' ];

        $this->assertSame($shown ? $link : null, $this->module->redcap_module_link_check_display($this->pid, $link));
    }

    public function testControlCenterLinkIsShownWithoutARole()
    {
        $_GET = [];
        $link = [ 'name' => 'REDCapPRO', 'url' => 'src/cc_status.php' ];

        $this->assertSame($link, $this->module->redcap_module_link_check_display(null, $link));
    }

    public function testDataEntryFormIsLeftAloneForMonitors()
    {
        $this->actAs('rcpro_unit_staff');
        $this->assignRole('rcpro_unit_staff', 1, $this->pid);

        $output = $this->captureOutput(fn () => $this->module->redcap_data_entry_form($this->pid, '1', 'form_1', 1, null));

        $this->assertSame('', $output);
    }

    public function testProjectUsersAreListedWithNameAndEmail()
    {
        $this->actAs('rcpro_unit_b');
        $this->addProjectUser($this->pid, 'rcpro_unit_b');
        $this->addProjectUser($this->pid, 'rcpro_unit_a_no_account');

        $this->assertSame([
            [ 'username' => 'rcpro_unit_a_no_account', 'fullname' => '', 'email' => '' ],
            [ 'username' => 'rcpro_unit_b', 'fullname' => 'Unit Tester', 'email' => 'rcpro_unit_b@example.org' ],
        ], $this->module->getProjectUsers());
    }

    public function testUserFullnameComesFromTheAccountRow()
    {
        $this->actAs('rcpro_unit_staff');

        $this->assertSame('Unit Tester', $this->module->getUserFullname('rcpro_unit_staff'));
        $this->assertNull($this->module->getUserFullname('rcpro_unit_nobody'));
    }

    public function testStaffOfEveryProjectIsReadFromTheStoredRoleLists()
    {
        $this->storeSettingInDatabase('managers', [ '', 'rcpro_unit_m' ], $this->pid);
        $this->storeSettingInDatabase('monitors', [ '', 'rcpro_unit_x' ], $this->pid);

        $staff = $this->module->getStaff()[$this->pid];

        $this->assertSame([ '', 'rcpro_unit_m' ], $staff['managers']);
        $this->assertSame([ '', 'rcpro_unit_x' ], $staff['monitors']);
        $this->assertEqualsCanonicalizing([ '', 'rcpro_unit_m', '', 'rcpro_unit_x' ], $staff['allStaff']);
    }
}
