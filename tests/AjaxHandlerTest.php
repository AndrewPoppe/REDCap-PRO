<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * The module's AJAX actions, called the way the framework calls them (redcap_module_ajax()),
 * with the acting REDCap user and their REDCap-PRO role set up per test.
 */
class AjaxHandlerTest extends RedcapProTestCase
{
    private const STAFF = 'rcpro_unit_staff';

    private int $pid;

    public function setUp() : void
    {
        parent::setUp();
        $this->pid = $this->createRedcapProject();
        $this->setProjectContext($this->pid);
    }

    /**
     * Call an action in the current project.
     *
     * @return mixed
     */
    private function ajax(string $action, array $payload = [])
    {
        return $this->module->redcap_module_ajax($action, $payload, $this->pid, null, null, null, null, null, null, null, null, null, null, null);
    }

    /**
     * Call an action from a Control Center page (no project).
     *
     * @return mixed
     */
    private function controlCenterAjax(string $action, array $payload = [])
    {
        unset($_GET['pid']);
        return $this->module->redcap_module_ajax($action, $payload, null, null, null, null, null, null, null, null, null, null, null, null);
    }

    private function actAsStaffWithRole(int $role) : void
    {
        $this->actAs(self::STAFF);
        if ( $role > 0 ) {
            $this->assignRole(self::STAFF, $role, $this->pid);
        }
    }

    // ---------------------------------------------------------------- dispatch

    public function unknownActionProvider() : array
    {
        return [
            'unknown name'                   => [ 'deleteEverything' ],
            'empty name'                     => [ '' ],
            'wrong case'                     => [ 'getparticipants' ],
            'handler method, not an action'  => [ 'handleAjax' ],
            'constructor'                    => [ '__construct' ],
        ];
    }

    /** @dataProvider unknownActionProvider */
    public function testUnknownActionIsRefused(string $action)
    {
        try {
            $this->ajax($action);
            $this->fail("Action '{$action}' was accepted");
        } catch ( REDCapProException $e ) {
            $this->assertSame('Invalid ajax method', $e->rcpro);
        }
    }

    public function testActionListMatchesTheActionsDeclaredInConfigJson()
    {
        $config   = json_decode(file_get_contents(__DIR__ . '/../config.json'), true);
        $declared = array_merge($config['auth-ajax-actions'], $config['no-auth-ajax-actions']);
        $handler  = new \ReflectionProperty(AjaxHandler::class, 'methods');
        $handler->setAccessible(true);

        $this->assertEqualsCanonicalizing($declared, $handler->getValue(new AjaxHandler($this->module, '', [], $this->pid)));
    }

    // ---------------------------------------------------------------- participants of a project

    public function testParticipantListRequiresAtLeastTheMonitorRole()
    {
        $this->actAsStaffWithRole(0);

        $this->assertSame('You must be at least a monitor to view this page.', $this->ajax('getParticipants'));
    }

    public function testMonitorSeesParticipantsWithoutNamesOrEmail()
    {
        $this->actAsStaffWithRole(1);
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);

        $this->assertSame([
            [
                'username'             => $participant['username'],
                'password_set'         => false,
                'rcpro_participant_id' => $participant['id'],
                'dag_name'             => 'Unassigned',
                'dag_id'               => null,
            ],
        ], $this->ajax('getParticipants'));
    }

    public function testUserSeesParticipantsWithNamesAndEmail()
    {
        $this->actAsStaffWithRole(2);
        $participant = $this->createParticipant(null, 'Ada', 'Lovelace');
        $this->enrollParticipant($participant['id'], $this->pid);

        $rows = $this->ajax('getParticipants');

        $this->assertCount(1, $rows);
        $this->assertSame('Ada', $rows[0]['fname']);
        $this->assertSame('Lovelace', $rows[0]['lname']);
        $this->assertSame($participant['email'], $rows[0]['email']);
    }

    public function testParticipantListOnlyContainsActiveEnrollmentsOfThisProject()
    {
        $this->actAsStaffWithRole(2);
        $enrolled  = $this->createParticipant();
        $elsewhere = $this->createParticipant();
        $removed   = $this->createParticipant();
        $this->enrollParticipant($elsewhere['id'], $this->createRedcapProject());
        $link = $this->enrollParticipant($removed['id'], $this->pid);
        $this->enrollParticipant($enrolled['id'], $this->pid);
        (new ProjectHelper($this->module))->disenrollParticipant($removed['id'], $link['rcpro_project_id'], $removed['username']);

        $this->assertSame([ $enrolled['username'] ], array_column($this->ajax('getParticipants'), 'username'));
    }

    public function testStaffInADagOnlySeeParticipantsOfThatDag()
    {
        $dagA = $this->createDag($this->pid, 'Site A');
        $dagB = $this->createDag($this->pid, 'Site B');
        $this->actAsStaffWithRole(2);
        $this->addProjectUser($this->pid, self::STAFF, $dagA);
        $inA = $this->createParticipant();
        $inB = $this->createParticipant();
        $this->enrollParticipant($inA['id'], $this->pid, $dagA);
        $this->enrollParticipant($inB['id'], $this->pid, $dagB);

        $rows = $this->ajax('getParticipants');

        $this->assertSame([ $inA['username'] ], array_column($rows, 'username'));
        $this->assertSame('Site A', $rows[0]['dag_name']);
        $this->assertEquals($dagA, $rows[0]['dag_id']);
    }

    public function testStaffWithoutADagSeeParticipantsOfEveryDag()
    {
        $dagA = $this->createDag($this->pid, 'Site A');
        $this->actAsStaffWithRole(2);
        $this->addProjectUser($this->pid, self::STAFF);
        $inA        = $this->createParticipant();
        $unassigned = $this->createParticipant();
        $this->enrollParticipant($inA['id'], $this->pid, $dagA);
        $this->enrollParticipant($unassigned['id'], $this->pid);

        $rows = $this->ajax('getParticipants');

        $this->assertEqualsCanonicalizing([ $inA['username'], $unassigned['username'] ], array_column($rows, 'username'));
    }

    public function testParticipantNamesAreHtmlEscaped()
    {
        $this->actAsStaffWithRole(2);
        $participant = $this->createParticipant(null, '<b>Bold</b>', 'Name');
        $this->enrollParticipant($participant['id'], $this->pid);

        $this->assertStringNotContainsString('<b>', $this->ajax('getParticipants')[0]['fname']);
    }

    // ---------------------------------------------------------------- Control Center lists

    public function controlCenterActionProvider() : array
    {
        return [
            'participants' => [ 'getParticipantsCC' ],
            'projects'     => [ 'getProjectsCC' ],
            'staff'        => [ 'getStaffCC' ],
        ];
    }

    /** @dataProvider controlCenterActionProvider */
    public function testControlCenterListsRequireAnAdmin(string $action)
    {
        // A project manager is not enough.
        $this->actAsStaffWithRole(3);

        $this->assertSame('You must be an admin to view this page', $this->controlCenterAjax($action));
    }

    public function testAdminSeesEveryParticipantWithProjectsAndRegistrationInfo()
    {
        \ExternalModules\ExternalModules::setSuperUser(true);
        $active   = $this->createParticipant(null, 'Act', 'Ive');
        $inactive = $this->createParticipant();
        $link     = $this->enrollParticipant($active['id'], $this->pid);
        unset($_GET['pid']);
        (new ParticipantHelper($this->module))->deactivateParticipant($inactive['id']);

        $rows = array_column($this->controlCenterAjax('getParticipantsCC'), null, 'username');

        $row = $rows[$active['username']];
        $this->assertSame($active['id'], $row['rcpro_participant_id']);
        $this->assertSame('Act', $row['fname']);
        $this->assertSame($active['email'], $row['email']);
        $this->assertFalse($row['password_set']);
        $this->assertTrue($row['isActive']);
        $this->assertSame($active['username'], $row['info']['Username']);
        $this->assertEquals($active['id'], $row['info']['User_ID']);
        $this->assertCount(1, $row['projects_array']);
        $this->assertEquals($link['rcpro_project_id'], array_values($row['projects_array'])[0]['rcpro_project_id']);
        $this->assertFalse($rows[$inactive['username']]['isActive']);
        $this->assertSame([], $rows[$inactive['username']]['projects_array']);
    }

    public function testAdminSeesProjectsWithTheModuleEnabled()
    {
        \ExternalModules\ExternalModules::setSuperUser(true);
        $this->storeSettingInDatabase('enabled', 'true', $this->pid);
        // getProjectsCC() reads the roles from the settings table
        $this->storeSettingInDatabase('managers', [ '', 'rcpro_unit_m' ], $this->pid);
        $this->storeSettingInDatabase('users', [ '', 'rcpro_unit_u' ], $this->pid);
        $participant = $this->createParticipant();
        $link        = $this->enrollParticipant($participant['id'], $this->pid);

        $projects = array_column($this->controlCenterAjax('getProjectsCC'), null, 'project_id');

        $this->assertArrayHasKey($this->pid, $projects);
        $project = $projects[$this->pid];
        $this->assertSame('REDCapPRO unit test project', $project['title']);
        $this->assertSame('Development', $project['status']);
        $this->assertEquals($link['rcpro_project_id'], $project['rcpro_project_id']);
        $this->assertSame(1, $project['participant_count']);
        $this->assertSame(2, $project['staff_count']);
        $this->assertStringContainsString("pid={$this->pid}", $project['project_rcpro_manage']);
    }

    public function testProjectCountsAreKeptApartForEachProject()
    {
        // The table is built with one query per kind of count for all projects
        \ExternalModules\ExternalModules::setSuperUser(true);
        $other = $this->createRedcapProject();
        $this->storeSettingInDatabase('enabled', 'true', $this->pid);
        $this->storeSettingInDatabase('enabled', 'true', $other);
        $this->storeSettingInDatabase('managers', [ '', 'rcpro_unit_m' ], $this->pid);
        $this->storeSettingInDatabase('managers', [ '', 'rcpro_unit_m' ], $other);
        $this->storeSettingInDatabase('users', [ 'rcpro_unit_u' ], $other);
        $this->storeSettingInDatabase('monitors', [ 'rcpro_unit_x' ], $other);
        $first  = $this->createParticipant();
        $second = $this->createParticipant();
        $this->enrollParticipant($first['id'], $this->pid);
        $this->enrollParticipant($second['id'], $this->pid);
        $otherLink = $this->enrollParticipant($first['id'], $other);

        $projects = array_column($this->controlCenterAjax('getProjectsCC'), null, 'project_id');

        $this->assertSame(2, $projects[$this->pid]['participant_count']);
        $this->assertSame(1, $projects[$this->pid]['staff_count']);
        $this->assertSame(0, $projects[$this->pid]['record_count']);
        $this->assertSame(1, $projects[$other]['participant_count']);
        $this->assertSame(3, $projects[$other]['staff_count']);
        $this->assertEquals($otherLink['rcpro_project_id'], $projects[$other]['rcpro_project_id']);
        $this->assertStringContainsString("pid={$other}", $projects[$other]['project_rcpro_home']);
    }

    public function testAdminSeesStaffOfEveryProjectWithTheModuleEnabled()
    {
        \ExternalModules\ExternalModules::setSuperUser(true);
        $this->actAs('rcpro_unit_m');
        $this->storeSettingInDatabase('enabled', 'true', $this->pid);
        $this->storeSettingInDatabase('managers', [ '', 'rcpro_unit_m' ], $this->pid);

        $staff = array_column($this->controlCenterAjax('getStaffCC'), null, 'username');

        $this->assertArrayNotHasKey('', $staff);
        $this->assertSame('Unit Tester', $staff['rcpro_unit_m']['name']);
        $this->assertSame('rcpro_unit_m@example.org', $staff['rcpro_unit_m']['email']);
        $this->assertEquals([ $this->pid ], $staff['rcpro_unit_m']['projects']);
        $this->assertStringEndsWith('ControlCenter/view_users.php?username=rcpro_unit_m', $staff['rcpro_unit_m']['userLink']);
    }

    // ---------------------------------------------------------------- project staff

    public function testStaffListRequiresTheManagerRole()
    {
        $this->actAsStaffWithRole(2);

        $this->assertSame('You must be a manager to view this page.', $this->ajax('getStaff'));
    }

    public function testManagerSeesProjectUsersWithTheirRoles()
    {
        $this->actAsStaffWithRole(3);
        $this->addProjectUser($this->pid, self::STAFF);
        $this->addProjectUser($this->pid, 'rcpro_unit_monitor');
        $this->assignRole('rcpro_unit_monitor', 1, $this->pid);

        $this->assertSame([
            [ 'username' => 'rcpro_unit_monitor', 'fullname' => '', 'email' => '', 'role' => 1 ],
            [ 'username' => self::STAFF, 'fullname' => 'Unit Tester', 'email' => self::STAFF . '@example.org', 'role' => 3 ],
        ], $this->ajax('getStaff'));
    }

    // ---------------------------------------------------------------- participant search

    public function testParticipantSearchIsSilentlyRefusedBelowTheUserRole()
    {
        $this->actAsStaffWithRole(1);
        $participant = $this->createParticipant();

        $this->assertNull($this->ajax('searchParticipantByEmail', [ 'searchTerm' => $participant['email'] ]));
        $this->assertCount(0, $this->findLogs('Searching for participant by email'));
    }

    public function testParticipantSearchRejectsATermThatIsNotAnEmailAddress()
    {
        $this->actAsStaffWithRole(2);

        $this->assertSame(
            "<font style='color: red;'>Search term is not a valid email address</font>",
            $this->ajax('searchParticipantByEmail', [ 'searchTerm' => 'unit.test' ])
        );
    }

    public function testParticipantSearchResultKeepsNamesOutOfScript()
    {
        $this->actAsStaffWithRole(2);
        $participant = $this->createParticipant(null, 'Quote");alert(1);//', "O'Brien");

        $result = $this->ajax('searchParticipantByEmail', [ 'searchTerm' => $participant['email'] ]);

        $this->assertStringNotContainsString('onclick', $result);
        $this->assertStringContainsString("data-fname='Quote&quot;);alert(1);//'", $result);
        $this->assertStringContainsString("data-lname='O&#039;Brien'", $result);
    }

    public function testParticipantListEscapesStoredNamesOnlyOnce()
    {
        $this->actAsStaffWithRole(2);
        $participant = $this->createParticipant(null, 'Ann', "O'Brien & <b>Sons</b>");
        $this->enrollParticipant($participant['id'], $this->pid);

        $rows = $this->ajax('getParticipants');

        $this->assertSame('O&#039;Brien &amp; &lt;b&gt;Sons&lt;/b&gt;', $rows[0]['lname']);
    }

    public function testParticipantSearchReportsAnUnknownEmailAddress()
    {
        $this->actAsStaffWithRole(2);

        $this->assertSame('No Participants Found', $this->ajax('searchParticipantByEmail', [ 'searchTerm' => 'nobody.' . uniqid() . '@example.org' ]));
    }

    public function testParticipantSearchFindsTheParticipantByExactEmailAddress()
    {
        $this->actAsStaffWithRole(2);
        $participant = $this->createParticipant(null, 'Grace', 'Hopper');

        $result = $this->ajax('searchParticipantByEmail', [ 'searchTerm' => $participant['email'] ]);

        $this->assertSame(
            "<div class='searchResult' data-fname='Grace' data-lname='Hopper' data-email='{$participant['email']}' data-id='{$participant['id']}' data-username='{$participant['username']}'>"
            . "<strong>{$participant['username']}</strong> - Grace Hopper - {$participant['email']}</div>",
            $result
        );
        $logs = $this->findLogs('Searching for participant by email', [ 'email' ]);
        $this->assertCount(1, $logs);
        $this->assertSame($participant['email'], $logs[0]['email']);
    }

    public function testParticipantSearchDoesNotMatchPartOfAnAddress()
    {
        $this->actAsStaffWithRole(2);
        $participant = $this->createParticipant();

        $this->assertSame('No Participants Found', $this->ajax('searchParticipantByEmail', [ 'searchTerm' => 'x' . $participant['email'] ]));
    }

    public function testParticipantSearchHidesAnInactiveParticipant()
    {
        $this->actAsStaffWithRole(2);
        $participant = $this->createParticipant();
        unset($_GET['pid']);
        (new ParticipantHelper($this->module))->deactivateParticipant($participant['id']);
        $this->setProjectContext($this->pid);

        $result = $this->ajax('searchParticipantByEmail', [ 'searchTerm' => $participant['email'] ]);

        $this->assertStringContainsString('not currently active in REDCapPRO', $result);
        $this->assertStringNotContainsString($participant['username'], $result);
    }

    // ---------------------------------------------------------------- authenticator app setup (GHSA-7w53-j8g4-595v)

    /**
     * A participant's session on the 2-Step Login page of a project with MFA, after the password
     *
     * @return array{0: Auth, 1: array} the session and the participant
     */
    private function participantSessionForSetup(bool $authenticatorAppAllowed = true) : array
    {
        $this->module->setSystemSetting('mfa-system', true);
        $this->module->setSystemSetting('mfa-authenticator-app-system', true);
        $this->module->setProjectSetting('mfa', true, $this->pid);
        $this->module->setProjectSetting('mfa-authenticator-app', $authenticatorAppAllowed, $this->pid);
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);
        $_SESSION['REDCapPRO_loggedin']       = true;
        $_SESSION['REDCapPRO_participant_id'] = $participant['id'];
        $_SESSION['REDCapPRO_username']       = $participant['username'];
        return [ new Auth($this->module->APPTITLE), $participant ];
    }

    private function setupInfo(Auth $auth) : ?array
    {
        return (new AjaxHandler($this->module, 'showMFAInfo', [], $this->pid))->getAuthenticatorAppSetupInfo($auth);
    }

    public function testSetupInstructionsAreRefusedToASessionWithOnlyThePassword()
    {
        [ $auth, $participant ] = $this->participantSessionForSetup();

        $this->assertNull($this->setupInfo($auth));
        $this->assertNull((new ParticipantHelper($this->module))->getMfaSecret($participant['id']), 'no secret is created');
        $this->assertCount(1, $this->findLogs('Authenticator App Info Request Refused'));
    }

    public function testSetupInstructionsAreRefusedToASessionThatPassedOnlyAnAuthenticatorAppCode()
    {
        [ $auth, $participant ] = $this->participantSessionForSetup();
        $auth->set_mfa_verified(Auth::MFA_METHOD_AUTHENTICATOR_APP);

        $this->assertNull($this->setupInfo($auth));
        $this->assertNull((new ParticipantHelper($this->module))->getMfaSecret($participant['id']));
    }

    public function testSetupInstructionsAreRefusedWhereAuthenticatorAppsAreNotAllowed()
    {
        [ $auth, $participant ] = $this->participantSessionForSetup(false);
        $auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);

        $this->assertNull($this->setupInfo($auth));
        $this->assertNull((new ParticipantHelper($this->module))->getMfaSecret($participant['id']));
    }

    public function testSetupInstructionsAreRefusedWithoutALogin()
    {
        [ $auth ] = $this->participantSessionForSetup();
        $auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);
        unset($_SESSION['REDCapPRO_loggedin']);

        $this->assertNull($this->setupInfo($auth));
    }

    public function testAfterTheEmailCodeTheSetupInstructionsShowAPendingSecret()
    {
        [ $auth, $participant ] = $this->participantSessionForSetup();
        $auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);
        $helper = new ParticipantHelper($this->module);

        $info = $this->setupInfo($auth);

        $this->assertMatchesRegularExpression('/^[A-Z2-7]{16}$/', $info['mfa_secret']);
        $this->assertSame($participant['username'], $info['username']);
        $this->assertStringContainsString('generate_qr_code', $info['url']);
        $this->assertStringContainsString($info['mfa_secret'], $info['url']);
        $this->assertSame($info['mfa_secret'], $helper->getPendingMfaSecret($participant['id']));
        $this->assertNull($helper->getConfirmedMfaSecret($participant['id']));
        $this->assertSame($info['mfa_secret'], $this->setupInfo($auth)['mfa_secret'], 'shown again until confirmed');
    }

    public function testConfirmedSecretIsNeverShownOnScreen()
    {
        [ $auth, $participant ] = $this->participantSessionForSetup();
        $auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);
        $helper = new ParticipantHelper($this->module);
        $helper->confirmMfaSecret($participant['id'], $this->setupInfo($auth)['mfa_secret']);

        $this->assertNull($this->setupInfo($auth));
    }

    // ---------------------------------------------------------------- CSV imports

    public function csvImportActionProvider() : array
    {
        return [
            'register' => [ 'importCsvRegister', "fname,lname,email\nA,B,%s", 'Importing CSV register' ],
            'enroll'   => [ 'importCsvEnroll', "email\n%s", 'Importing CSV enroll' ],
        ];
    }

    /** @dataProvider csvImportActionProvider */
    public function testCsvImportIsSilentlyRefusedForMonitors(string $action, string $csv, string $logMessage)
    {
        $this->actAsStaffWithRole(1);

        $this->assertNull($this->ajax($action, [ 'data' => sprintf($csv, 'monitor.' . uniqid() . '@example.org'), 'confirm' => true ]));
        $this->assertCount(0, $this->findLogs($logMessage));
    }

    /** @dataProvider csvImportActionProvider */
    public function testCsvImportReportsValidationErrorsAsJson(string $action, string $csv, string $logMessage)
    {
        $this->actAsStaffWithRole(2);

        $response = json_decode($this->ajax($action, [ 'data' => "nonsense\nrow" ]), true);

        $this->assertSame('error', $response['status']);
        $this->assertStringStartsWith('You must include', $response['message']);
        $this->assertCount(1, $this->findLogs($logMessage));
    }

    public function testCsvImportJoinsSeveralErrorsWithLineBreaks()
    {
        $this->actAsStaffWithRole(2);

        $response = json_decode($this->ajax('importCsvRegister', [ 'data' => "fname,lname,email\nA,B,bad1\nC,D,bad2" ]), true);

        $this->assertSame('Invalid email address: bad1<br>Invalid email address: bad2<br>There were no valid rows in the import file', $response['message']);
    }

    public function testCsvRegisterWithoutConfirmationReturnsThePreviewAndCreatesNobody()
    {
        $this->actAsStaffWithRole(2);
        $email = 'preview.' . uniqid() . '@example.org';

        $response = json_decode($this->ajax('importCsvRegister', [ 'data' => "fname,lname,email\nPre,View,{$email}", 'confirm' => 'false' ]), true);

        $this->assertSame('ok', $response['status']);
        $this->assertStringContainsString('Confirm Participants to Import', $response['table']);
        $this->assertStringContainsString($email, $response['table']);
        $this->assertFalse((new ParticipantHelper($this->module))->checkEmailExists($email));
    }

    public function testCsvRegisterWithConfirmationCreatesTheParticipant()
    {
        $this->actAsStaffWithRole(2);
        $email = 'confirmed.' . uniqid() . '@example.org';

        $response = json_decode($this->ajax('importCsvRegister', [ 'data' => "fname,lname,email\nCon,Firmed,{$email}", 'confirm' => 'true' ]), true);

        $this->assertSame([ 'status' => 'ok', 'result' => true ], $response);
        $this->assertTrue((new ParticipantHelper($this->module))->checkEmailExists($email));
    }

    public function testCsvEnrollWithConfirmationEnrollsTheParticipant()
    {
        $this->actAsStaffWithRole(2);
        $participant = $this->createParticipant();

        $response = json_decode($this->ajax('importCsvEnroll', [ 'data' => "username\n{$participant['username']}", 'confirm' => true ]), true);

        $this->assertSame([ 'status' => 'ok', 'result' => true ], $response);
        $projectHelper = new ProjectHelper($this->module);
        $this->assertTrue($projectHelper->participantEnrolled($participant['id'], $projectHelper->getProjectIdFromPID($this->pid)));
    }

    public function testCsvEnrollWithoutConfirmationReturnsThePreview()
    {
        $this->actAsStaffWithRole(2);
        $participant = $this->createParticipant(null, 'Pre', 'View');

        $response = json_decode($this->ajax('importCsvEnroll', [ 'data' => "email\n{$participant['email']}" ]), true);

        $this->assertSame('ok', $response['status']);
        $this->assertStringContainsString('Confirm Participants to Enroll', $response['table']);
        $this->assertStringContainsString($participant['username'], $response['table']);
        $this->assertFalse((new ProjectHelper($this->module))->checkProject($this->pid));
    }

    // ---------------------------------------------------------------- log export

    public function testLogExportIsLoggedForManagers()
    {
        $this->actAsStaffWithRole(3);

        $this->assertNull($this->ajax('exportLogs', [ 'cc' => false, 'export_type' => 'csv' ]));

        $logs = $this->findLogs('Exported logs', [ 'export_type', 'redcap_user', 'export_page' ]);
        $this->assertCount(1, $logs);
        $this->assertSame('csv', $logs[0]['export_type']);
        $this->assertSame(self::STAFF, $logs[0]['redcap_user']);
        $this->assertSame('src/logs', $logs[0]['export_page']);
    }

    public function testLogExportIsNotLoggedForUsers()
    {
        $this->actAsStaffWithRole(2);

        $this->ajax('exportLogs', [ 'cc' => false, 'export_type' => 'csv' ]);

        $this->assertCount(0, $this->findLogs('Exported logs'));
    }

    public function testControlCenterLogExportIsNotLoggedForNonAdmins()
    {
        $this->actAsStaffWithRole(3);

        $this->controlCenterAjax('exportLogs', [ 'cc' => true, 'export_type' => 'csv' ]);

        $this->assertCount(0, $this->findLogs('Exported logs'));
    }

    public function testControlCenterLogExportIsLoggedForAdmins()
    {
        $this->actAs('rcpro_unit_admin', true);
        \ExternalModules\ExternalModules::setSuperUser(true);

        $this->controlCenterAjax('exportLogs', [ 'cc' => true, 'export_type' => 'xlsx' ]);

        $logs = $this->findLogs('Exported logs', [ 'export_page' ]);
        $this->assertCount(1, $logs);
        $this->assertSame('src/cc_logs', $logs[0]['export_page']);
    }

    // ---------------------------------------------------------------- log listing

    /**
     * DataTables server-side request for the given columns, unfiltered and unsorted.
     */
    private function logRequest(array $overrides = [], array $columns = [ 'message', 'rcpro_username', 'timestamp' ]) : array
    {
        return array_replace([
            'cc'      => false,
            'draw'    => 7,
            'start'   => 0,
            'length'  => -1,
            'search'  => [ 'value' => '' ],
            'minDate' => '',
            'maxDate' => '',
            'columns' => array_map(fn ($c) => [ 'data' => $c, 'search' => [ 'value' => '', 'regex' => 'false' ] ], $columns),
            'order'   => [],
        ], $overrides);
    }

    private function writeLogs() : void
    {
        $this->module->logEvent('Unit log alpha', [ 'rcpro_username' => '111-11-111', 'token' => 'secret-token-alpha' ]);
        $this->module->logEvent('Unit log beta', [ 'rcpro_username' => '222-22-222', 'token' => 'secret-token-beta' ]);
    }

    public function testLogListingRequiresTheManagerRole()
    {
        $this->actAsStaffWithRole(2);
        $this->writeLogs();

        $this->assertNull($this->ajax('getLogs', $this->logRequest()));
    }

    public function testManagerSeesTheLogsOfThisProjectOnly()
    {
        $this->actAsStaffWithRole(3);
        $this->writeLogs();
        $this->setProjectContext($this->createRedcapProject());
        $this->module->logEvent('Unit log of another project', []);
        $this->setProjectContext($this->pid);

        $result = $this->ajax('getLogs', $this->logRequest());

        $this->assertSame(7, $result['draw']);
        $this->assertSame(2, $result['recordsTotal']);
        $this->assertSame(2, $result['recordsFiltered']);
        $this->assertEqualsCanonicalizing([ 'Unit log alpha', 'Unit log beta' ], array_column($result['data'], 'message'));
        $this->assertSame(REDCapPRO::$logColumns, array_keys($result['data'][0]));
    }

    public function testProjectLogsDoNotShowHiddenParameters()
    {
        $this->actAsStaffWithRole(3);
        $this->writeLogs();

        $row = $this->ajax('getLogs', $this->logRequest())['data'][0];

        $this->assertArrayNotHasKey('token', $row);
        $this->assertArrayNotHasKey('log_id', $row);
    }

    public function testGeneralSearchFiltersOnShownColumnsAndParameters()
    {
        $this->actAsStaffWithRole(3);
        $this->writeLogs();

        $byMessage   = $this->ajax('getLogs', $this->logRequest([ 'search' => [ 'value' => 'beta' ] ]));
        $byParameter = $this->ajax('getLogs', $this->logRequest([ 'search' => [ 'value' => '111-11' ] ]));

        $this->assertSame([ 'Unit log beta' ], array_column($byMessage['data'], 'message'));
        $this->assertSame(1, $byMessage['recordsFiltered']);
        $this->assertSame(2, $byMessage['recordsTotal']);
        $this->assertSame([ 'Unit log alpha' ], array_column($byParameter['data'], 'message'));
    }

    public function testGeneralSearchCannotProbeHiddenParameters()
    {
        $this->actAsStaffWithRole(3);
        $this->writeLogs();

        $result = $this->ajax('getLogs', $this->logRequest([ 'search' => [ 'value' => 'secret-token-alpha' ] ]));

        $this->assertSame([], $result['data']);
        $this->assertSame(0, $result['recordsFiltered']);
    }

    public function testColumnSearchFiltersOnThatColumn()
    {
        $this->actAsStaffWithRole(3);
        $this->writeLogs();
        $request = $this->logRequest();
        $request['columns'][1]['search']['value'] = '222';

        $this->assertSame([ 'Unit log beta' ], array_column($this->ajax('getLogs', $request)['data'], 'message'));
    }

    public function testColumnSearchWithRegexFlagUsesTheValueAsALikePattern()
    {
        $this->actAsStaffWithRole(3);
        $this->writeLogs();
        $request = $this->logRequest();
        $request['columns'][0]['search'] = [ 'value' => 'Unit log a%', 'regex' => 'true' ];

        $this->assertSame([ 'Unit log alpha' ], array_column($this->ajax('getLogs', $request)['data'], 'message'));
    }

    public function testColumnSearchOnAColumnThatIsNotShownIsIgnored()
    {
        $this->actAsStaffWithRole(3);
        $this->writeLogs();
        $request = $this->logRequest([], [ 'message', 'token' ]);
        $request['columns'][1]['search']['value'] = 'secret-token-alpha';

        $this->assertCount(2, $this->ajax('getLogs', $request)['data']);
    }

    public function testLogsAreSortedByTheRequestedColumnAndDirection()
    {
        $this->actAsStaffWithRole(3);
        $this->writeLogs();

        $desc = $this->ajax('getLogs', $this->logRequest([ 'order' => [ [ 'column' => 1, 'dir' => 'desc' ] ] ]));
        $asc  = $this->ajax('getLogs', $this->logRequest([ 'order' => [ [ 'column' => 1, 'dir' => 'asc' ] ] ]));

        $this->assertSame([ '222-22-222', '111-11-111' ], array_column($desc['data'], 'rcpro_username'));
        $this->assertSame([ '111-11-111', '222-22-222' ], array_column($asc['data'], 'rcpro_username'));
    }

    public function testSortingByAColumnThatIsNotAllowedIsIgnored()
    {
        $this->actAsStaffWithRole(3);
        $this->writeLogs();
        $request = $this->logRequest([ 'order' => [ [ 'column' => 1, 'dir' => 'asc' ] ] ], [ 'message', 'message; DROP TABLE x' ]);

        $result = $this->ajax('getLogs', $request);

        $this->assertIsArray($result);
        $this->assertCount(2, $result['data']);
    }

    public function testUnknownSortDirectionMeansDescending()
    {
        $this->actAsStaffWithRole(3);
        $this->writeLogs();

        $result = $this->ajax('getLogs', $this->logRequest([ 'order' => [ [ 'column' => 1, 'dir' => 'asc; DROP TABLE x' ] ] ]));

        $this->assertSame([ '222-22-222', '111-11-111' ], array_column($result['data'], 'rcpro_username'));
    }

    public function testLogsArePaged()
    {
        $this->actAsStaffWithRole(3);
        $this->writeLogs();

        $result = $this->ajax('getLogs', $this->logRequest([ 'start' => 1, 'length' => 1, 'order' => [ [ 'column' => 1, 'dir' => 'asc' ] ] ]));

        $this->assertSame([ '222-22-222' ], array_column($result['data'], 'rcpro_username'));
        $this->assertSame(2, $result['recordsFiltered']);
    }

    public function testLogsAreFilteredByDateRange()
    {
        $this->actAsStaffWithRole(3);
        $this->writeLogs();

        $past   = $this->ajax('getLogs', $this->logRequest([ 'maxDate' => '2000-01-01 00:00:00' ]));
        $recent = $this->ajax('getLogs', $this->logRequest([ 'minDate' => '2000-01-01 00:00:00' ]));

        $this->assertSame([], $past['data']);
        $this->assertCount(2, $recent['data']);
    }

    public function testLogValuesAreHtmlEscaped()
    {
        $this->actAsStaffWithRole(3);
        $this->module->logEvent('Unit log escaped', [ 'rcpro_username' => '<script>x</script>' ]);

        $row = $this->ajax('getLogs', $this->logRequest())['data'][0];

        $this->assertStringNotContainsString('<script>', $row['rcpro_username']);
    }

    public function testStoredEscapedLogValuesAreEscapedOnlyOnce()
    {
        // Issue #178: names are stored escaped, and the log table used to escape them again
        $this->actAsStaffWithRole(3);
        $this->module->logEvent('Unit log escaped once', [ 'rcpro_username' => \REDCap::escapeHtml("O'Brien & <b>Sons</b>") ]);

        $row = $this->ajax('getLogs', $this->logRequest())['data'][0];

        $this->assertSame('O&#039;Brien &amp; &lt;b&gt;Sons&lt;/b&gt;', $row['rcpro_username']);
    }

    public function testLogSearchFindsStoredEscapedValuesByTheTypedText()
    {
        // Issue #178: the table shows "O'Brien", so searching for that must find the escaped row
        $this->actAsStaffWithRole(3);
        $typed = "O'Brien & Sons " . bin2hex(random_bytes(4));
        $this->module->logEvent('Unit log search escaped', [ 'rcpro_username' => \REDCap::escapeHtml($typed) ]);

        $general = $this->ajax('getLogs', $this->logRequest([ 'search' => [ 'value' => $typed ] ]))['data'];
        $this->assertSame([ \REDCap::escapeHtml($typed) ], array_column($general, 'rcpro_username'));

        $request = $this->logRequest();
        $request['columns'][1]['search']['value'] = $typed;
        $byColumn = $this->ajax('getLogs', $request)['data'];
        $this->assertSame([ \REDCap::escapeHtml($typed) ], array_column($byColumn, 'rcpro_username'));
    }

    public function testControlCenterLogsRequireAnAdmin()
    {
        $this->actAsStaffWithRole(3);

        $this->assertNull($this->controlCenterAjax('getLogs', $this->logRequest([ 'cc' => true ])));
    }

    public function testCcFlagMustBeABooleanToSelectTheControlCenterLogs()
    {
        // A string "true" is not the Control Center flag, so the project gate applies.
        $this->actAsStaffWithRole(3);
        $this->writeLogs();

        $result = $this->ajax('getLogs', $this->logRequest([ 'cc' => 'true' ]));

        $this->assertSame(REDCapPRO::$logColumns, array_keys($result['data'][0]));
    }

    public function testAdminSeesTheLogsOfEveryProjectWithAllColumns()
    {
        \ExternalModules\ExternalModules::setSuperUser(true);
        $this->writeLogs();
        $this->setProjectContext($this->createRedcapProject());
        $this->module->logEvent('Unit log of another project', []);

        $result = $this->controlCenterAjax('getLogs', $this->logRequest([ 'cc' => true ], [ 'message', 'token' ]));

        $this->assertSame(3, $result['recordsFiltered']);
        $this->assertSame(REDCapPRO::$logColumnsCC, array_keys($result['data'][0]));
        $this->assertContains('secret-token-alpha', array_column($result['data'], 'token'));
    }

    // ---------------------------------------------------------------- project languages

    public function languageActionProvider() : array
    {
        return [
            'get'        => [ 'getLanguage', [ 'languageCode' => 'English' ], 'You must be a manager or admin to edit languages' ],
            'set'        => [ 'setLanguage', [ 'code' => 'Unit', 'strings' => [ 'a' => 'b' ] ], 'You must be a manager or admin to edit languages' ],
            'activate'   => [ 'setLanguageActiveStatus', [ 'languageCode' => 'English', 'active' => true ], 'You must be a manager or admin to edit languages' ],
            'delete'     => [ 'deleteLanguage', [ 'languageCode' => 'Unit' ], 'You must be a manager or admin to delete languages' ],
            'download'   => [ 'downloadLanguageFile', [ 'languageCode' => 'English' ], 'You must be a manager or admin to download language files' ],
        ];
    }

    /** @dataProvider languageActionProvider */
    public function testLanguageActionsAreRefusedWhenDisabledAtTheSystemLevel(string $action, array $payload)
    {
        $this->actAsStaffWithRole(3);

        $this->assertLanguageActionRefused($action, $payload, 'Project language editing is disabled at the system level');
    }

    /** @dataProvider languageActionProvider */
    public function testLanguageActionsRequireTheManagerRole(string $action, array $payload, string $message)
    {
        $this->module->setSystemSetting('allow-project-language-manager', true);
        $this->actAsStaffWithRole(2);

        $this->assertLanguageActionRefused($action, $payload, $message);
    }

    /** @dataProvider languageActionProvider */
    public function testAdminSessionBypassesTheSystemSwitchButNotTheRole(string $action, array $payload, string $message)
    {
        \ExternalModules\ExternalModules::setSuperUser(true);
        $this->actAsStaffWithRole(0);

        $this->assertLanguageActionRefused($action, $payload, $message);
    }

    private function assertLanguageActionRefused(string $action, array $payload, string $message) : void
    {
        $result = $this->captureOutput(function () use ($action, $payload, &$response) {
            $response = $this->ajax($action, $payload);
        });
        if ( $action === 'setLanguage' ) {
            $this->assertSame([ 'error' => $message ], $response);
        } elseif ( $action === 'downloadLanguageFile' ) {
            // This action echoes its error instead of returning it.
            $this->assertNull($response);
            $this->assertSame([ 'status' => 'error', 'message' => $message ], json_decode($result, true));
        } else {
            $this->assertSame($message, $response);
        }
    }

    public function testManagerCanStoreReadAndDeleteACustomLanguage()
    {
        $this->module->setSystemSetting('allow-project-language-manager', true);
        $this->actAsStaffWithRole(3);

        $this->assertSame([ 'status' => 'ok' ], $this->ajax('setLanguage', [ 'code' => 'Unitish', 'strings' => [ 'login_button' => 'Go' ], 'direction' => 'rtl' ]));
        $language = $this->ajax('getLanguage', [ 'languageCode' => 'Unitish' ]);
        $this->assertSame('Unitish', $language['code']);
        $this->assertSame('rtl', $language['direction']);
        $this->assertSame([ 'login_button' => 'Go' ], $language['strings']);
        // The English reference strings come grouped by section of English.ini.
        $this->assertSame('Create Password', $language['EnglishStrings']['Participant Facing - Create Password']['create_password_title']);

        $this->assertSame([ 'status' => 'ok' ], $this->ajax('setLanguageActiveStatus', [ 'languageCode' => 'Unitish', 'active' => true ]));
        $this->assertTrue((new Language($this->module))->getLanguages(true)['Unitish']['active']);

        $this->assertSame([ 'status' => 'ok' ], $this->ajax('deleteLanguage', [ 'languageCode' => 'Unitish' ]));
        $this->assertSame('Language not found', $this->ajax('getLanguage', [ 'languageCode' => 'Unitish' ]));
    }

    // GHSA-qj7g-f94m-53hx: the direction is printed into every REDCapPRO page of the project
    public function testLanguageDirectionOtherThanLtrOrRtlIsRefused()
    {
        $this->module->setSystemSetting('allow-project-language-manager', true);
        $this->actAsStaffWithRole(3);
        $refused = [ 'error' => 'Invalid language direction' ];

        $this->assertSame($refused, $this->ajax('setLanguage', [ 'code' => 'Unitish', 'strings' => [ 'a' => 'b' ], 'direction' => "ltr';alert(1);'" ]));
        $this->assertSame($refused, $this->ajax('setLanguage', [ 'code' => 'Unitish', 'strings' => [ 'a' => 'b' ], 'direction' => 'ltr"><script>alert(1)</script>' ]));
        $this->assertSame($refused, $this->ajax('setLanguage', [ 'code' => 'Unitish', 'strings' => [ 'a' => 'b' ], 'direction' => [ 'rtl' ] ]));
        $this->assertArrayNotHasKey('Unitish', (new Language($this->module))->getLanguages(false));

        $this->assertSame([ 'status' => 'ok' ], $this->ajax('setLanguage', [ 'code' => 'Unitish', 'strings' => [ 'a' => 'b' ] ]));
        $this->assertSame('ltr', $this->ajax('getLanguage', [ 'languageCode' => 'Unitish' ])['direction']);
    }

    public function testNewLanguageCodeWithMarkupIsRefused()
    {
        $this->module->setSystemSetting('allow-project-language-manager', true);
        $this->actAsStaffWithRole(3);
        $refused = [ 'error' => 'Language codes may only contain letters, digits, spaces and _ . - ( )' ];

        $this->assertSame($refused, $this->ajax('setLanguage', [ 'code' => 'Pirate" onmouseover="alert(1)', 'strings' => [ 'a' => 'b' ] ]));
        $this->assertSame($refused, $this->ajax('setLanguage', [ 'code' => '<img src=x>', 'strings' => [ 'a' => 'b' ] ]));
        $this->assertSame([ 'status' => 'ok' ], $this->ajax('setLanguage', [ 'code' => 'Português (Brasil)', 'strings' => [ 'a' => 'b' ] ]));
    }

    public function testBuiltInLanguagesCannotBeOverwrittenOrDeleted()
    {
        $this->module->setSystemSetting('allow-project-language-manager', true);
        $this->actAsStaffWithRole(3);

        $this->assertSame([ 'error' => 'Cannot overwrite built-in language: English' ], $this->ajax('setLanguage', [ 'code' => 'English', 'strings' => [ 'a' => 'b' ] ]));
        $this->assertSame('Cannot delete built-in language: English', $this->ajax('deleteLanguage', [ 'languageCode' => 'English' ]));
    }

    /**
     * Configure custom system languages the way the system settings page stores them
     *
     * @param array<int, array{0: string, 1: ?string, 2: bool}> $languages code, INI strings (no file if null), active
     */
    private function addCustomSystemLanguages(array $languages) : void
    {
        $files = array_map(fn ($l) => $l[1] === null ? null : (string) $this->createEdoc($l[1]), $languages);
        $this->storeSettingInDatabase('add-language', array_fill(0, count($languages), true));
        $this->storeSettingInDatabase('language-code', array_column($languages, 0));
        $this->storeSettingInDatabase('language-file', $files);
        $this->storeSettingInDatabase('language-direction', array_fill(0, count($languages), 'ltr'));
        $this->storeSettingInDatabase('language-active', array_column($languages, 2));
    }

    public function testProjectLanguageWithTheCodeOfALaterSystemLanguageCanBeEditedAndDeleted()
    {
        // Issue #189: the project's own language was hidden by the system language and could not be changed
        $this->module->setSystemSetting('allow-project-language-manager', true);
        $this->actAsStaffWithRole(3);
        $this->assertSame([ 'status' => 'ok' ], $this->ajax('setLanguage', [ 'code' => 'Klingon', 'strings' => [ 'login_button' => 'Go' ] ]));
        $this->addCustomSystemLanguages([ [ 'Klingon', "login_button = \"System go\"\n", true ] ]);

        $this->assertSame([ 'login_button' => 'Go' ], $this->ajax('getLanguage', [ 'languageCode' => 'Klingon' ])['strings']);
        $this->assertSame([ 'status' => 'ok' ], $this->ajax('setLanguage', [ 'code' => 'Klingon', 'strings' => [ 'login_button' => 'Go now' ] ]));
        $this->assertSame([ 'login_button' => 'Go now' ], $this->ajax('getLanguage', [ 'languageCode' => 'Klingon' ])['strings']);
        $download = $this->ajax('downloadLanguageFile', [ 'languageCode' => 'Klingon' ]);
        $this->assertSame([ 'login_button' => 'Go now' ], json_decode($download['fileContents'], true));

        $this->assertSame([ 'status' => 'ok' ], $this->ajax('deleteLanguage', [ 'languageCode' => 'Klingon' ]));
        // What is left is the system language, which the project cannot change
        $language = $this->ajax('getLanguage', [ 'languageCode' => 'Klingon' ]);
        $this->assertTrue($language['built_in']);
        $this->assertSame([ 'login_button' => 'System go' ], $language['strings']);
        $this->assertSame([ 'error' => 'Cannot overwrite built-in language: Klingon' ], $this->ajax('setLanguage', [ 'code' => 'Klingon', 'strings' => [ 'a' => 'b' ] ]));
        $this->assertSame('Cannot delete built-in language: Klingon', $this->ajax('deleteLanguage', [ 'languageCode' => 'Klingon' ]));
    }

    public function testNewLanguageCannotTakeTheCodeOfASystemLanguageThatIsSwitchedOff()
    {
        $this->module->setSystemSetting('allow-project-language-manager', true);
        $this->actAsStaffWithRole(3);
        $this->addCustomSystemLanguages([ [ 'Klingon', "login_button = \"System go\"\n", true ], [ 'Vulcan', null, false ] ]);

        $this->assertSame([ 'error' => 'This code is reserved for a system language: Vulcan' ], $this->ajax('setLanguage', [ 'code' => 'Vulcan', 'strings' => [ 'a' => 'b' ] ]));
        // Nor can the code be added by switching it on
        $this->assertSame('Language code not found: Vulcan', $this->ajax('setLanguageActiveStatus', [ 'languageCode' => 'Vulcan', 'active' => true ]));
        $this->assertSame([ 'error' => 'Cannot overwrite built-in language: Klingon' ], $this->ajax('setLanguage', [ 'code' => 'Klingon', 'strings' => [ 'a' => 'b' ] ]));
        $this->assertArrayNotHasKey('Vulcan', (new Language($this->module))->getLanguages(false));
        // Codes are case-sensitive, as everywhere else
        $this->assertSame([ 'status' => 'ok' ], $this->ajax('setLanguage', [ 'code' => 'vulcan', 'strings' => [ 'a' => 'b' ] ]));
    }

    public function invalidLanguagePayloadProvider() : array
    {
        return [
            'get without code'          => [ 'getLanguage', [], 'No language code provided' ],
            'set without code'          => [ 'setLanguage', [ 'strings' => [ 'a' => 'b' ] ], [ 'error' => 'No language code provided' ] ],
            'set without strings'       => [ 'setLanguage', [ 'code' => 'Unitish' ], [ 'error' => 'No language strings provided or invalid format' ] ],
            'set with string strings'   => [ 'setLanguage', [ 'code' => 'Unitish', 'strings' => 'a=b' ], [ 'error' => 'No language strings provided or invalid format' ] ],
            'activate without code'     => [ 'setLanguageActiveStatus', [ 'active' => true ], 'No language code provided' ],
            'delete without code'       => [ 'deleteLanguage', [], 'No language code provided' ],
        ];
    }

    /** @dataProvider invalidLanguagePayloadProvider */
    public function testInvalidLanguagePayloadsAreRejected(string $action, array $payload, $expected)
    {
        $this->module->setSystemSetting('allow-project-language-manager', true);
        $this->actAsStaffWithRole(3);

        $this->assertSame($expected, $this->ajax($action, $payload));
    }

    public function testLanguageFileIsDownloadedAsJsonOrIni()
    {
        $this->module->setSystemSetting('allow-project-language-manager', true);
        $this->actAsStaffWithRole(3);
        $this->ajax('setLanguage', [ 'code' => 'Unitish', 'strings' => [ 'login_button' => 'Go', 'logout' => 'Bye' ] ]);

        $json = $this->ajax('downloadLanguageFile', [ 'languageCode' => 'Unitish' ]);
        $ini  = $this->ajax('downloadLanguageFile', [ 'languageCode' => 'Unitish', 'format' => 'ini' ]);

        $this->assertSame([ 'login_button' => 'Go', 'logout' => 'Bye' ], json_decode($json['fileContents'], true));
        $this->assertSame([ 'login_button' => 'Go', 'logout' => 'Bye' ], parse_ini_string($ini['fileContents']));
    }

    public function testLanguageFileInAnUnknownFormatIsRefused()
    {
        $this->module->setSystemSetting('allow-project-language-manager', true);
        $this->actAsStaffWithRole(3);

        $output = $this->captureOutput(fn () => $this->ajax('downloadLanguageFile', [ 'languageCode' => 'English', 'format' => 'xml' ]));

        $this->assertSame([ 'status' => 'error', 'message' => 'Invalid format specified' ], json_decode($output, true));
    }
}
