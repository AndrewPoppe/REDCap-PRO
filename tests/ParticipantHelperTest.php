<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * Participants as stored by ParticipantHelper (a PARTICIPANT row in the module's log
 * tables). Password and authenticator tokens are covered in PasswordTokenTest.
 */
class ParticipantHelperTest extends RedcapProTestCase
{
    // createParticipant() never generates a username starting with 0.
    private const UNUSED_USERNAME = '000-00-000';
    private const UNKNOWN_ID      = PHP_INT_MAX;

    private ParticipantHelper $helper;

    public function setUp() : void
    {
        parent::setUp();
        $this->helper = new ParticipantHelper($this->module);
    }

    /** A real password hash at the lowest cost: these tests are about storage, not hashing strength. */
    private function hashPassword(string $password) : string
    {
        return password_hash($password, PASSWORD_BCRYPT, [ 'cost' => 4 ]);
    }

    private function fetchRows($result) : array
    {
        $rows = [];
        while ( $row = $result->fetch_assoc() ) {
            $rows[] = $row;
        }
        return $rows;
    }

    public function testCreateParticipantReturnsUsernameOfTheDocumentedFormat()
    {
        $username = $this->helper->createParticipant('format@example.org', 'Ann', 'Lee');

        $this->assertMatchesRegularExpression('/^[1-9]\d{2}-\d{2}-\d{3}$/', $username);
        $this->assertTrue($this->helper->usernameIsTaken($username));
    }

    public function testCreateParticipantStoresTheInitialAccountState()
    {
        $before = time();
        $p      = $this->createParticipant('initial.state@example.org', 'Ann', 'Lee');
        $after  = time();

        $expected = [
            'rcpro_username'  => $p['username'],
            'email'           => 'initial.state@example.org',
            'fname'           => 'Ann',
            'lname'           => 'Lee',
            'pw'              => '',
            'failed_attempts' => '0',
            'token'           => '',
            'token_valid'     => '0',
            'active'          => '1',
            'redcap_user'     => $this->module->safeGetUsername(),
            'module_token'    => $this->module->getModuleToken(),
        ];
        foreach ( $expected as $name => $value ) {
            $this->assertSame($value, $this->getLogParameter($p['id'], $name), "parameter '{$name}'");
        }
        foreach ( [ 'last_modified_ts', 'lockout_ts', 'token_ts' ] as $name ) {
            $timestamp = (int) $this->getLogParameter($p['id'], $name);
            $this->assertGreaterThanOrEqual($before, $timestamp, "parameter '{$name}'");
            $this->assertLessThanOrEqual($after, $timestamp, "parameter '{$name}'");
        }
    }

    public function testCreateParticipantLogsTheCreation()
    {
        $p = $this->createParticipant();

        $logs = $this->findLogs('Participant Created', [ 'rcpro_user_id', 'rcpro_username' ]);

        $this->assertCount(1, $logs);
        $this->assertEquals($p['id'], $logs[0]['rcpro_user_id']);
        $this->assertSame($p['username'], $logs[0]['rcpro_username']);
    }

    public function testEveryParticipantGetsADifferentUsername()
    {
        $usernames = [];
        for ( $i = 0; $i < 5; $i++ ) {
            $usernames[] = $this->createParticipant()['username'];
        }

        $this->assertCount(5, array_unique($usernames));
    }

    public static function htmlInput() : array
    {
        return [
            'apostrophe'      => [ "O'Brien", 'O&#039;Brien' ],
            'markup'          => [ '<b>Ann</b>', '&lt;b&gt;Ann&lt;/b&gt;' ],
            'ampersand'       => [ 'Ann & Bob', 'Ann &amp; Bob' ],
            'double quote'    => [ 'Ann "Annie"', 'Ann &quot;Annie&quot;' ],
            'already escaped' => [ 'O&#039;Brien', 'O&#039;Brien' ],
            'plain'           => [ 'Zoë', 'Zoë' ],
        ];
    }

    /** @dataProvider htmlInput */
    public function testCreateParticipantStoresNamesAndEmailHtmlEscaped(string $input, string $stored)
    {
        $username = $this->helper->createParticipant($input . '@example.org', $input, $input);

        $participant = $this->helper->getParticipant($username);
        $this->assertSame($stored, $participant['fname']);
        $this->assertSame($stored, $participant['lname']);
        $this->assertSame($stored . '@example.org', $participant['email']);
    }

    public function testParticipantCanBeLookedUpByUsernameEmailAndId()
    {
        $this->createParticipant();
        $p = $this->createParticipant('lookup@example.org', 'Ann', 'Lee');
        $expected = [
            'log_id'         => $p['id'],
            'rcpro_username' => $p['username'],
            'email'          => 'lookup@example.org',
            'fname'          => 'Ann',
            'lname'          => 'Lee',
            'active'         => '1',
        ];

        $this->assertEquals($expected, $this->helper->getParticipant($p['username']));
        $this->assertEquals($expected, $this->helper->getParticipantFromEmail('lookup@example.org'));
        $this->assertEquals($p['id'], $this->helper->getParticipantIdFromUsername($p['username']));
        $this->assertEquals($p['id'], $this->helper->getParticipantIdFromEmail('lookup@example.org'));
        $this->assertSame('lookup@example.org', $this->helper->getEmail($p['id']));
        $this->assertSame($p['username'], $this->helper->getUserName($p['id']));
        $this->assertTrue($this->helper->checkParticipantExists($p['id']));
        $this->assertTrue($this->helper->usernameIsTaken($p['username']));
        $this->assertTrue($this->helper->checkEmailExists('lookup@example.org'));
    }

    public function testLookupsOfUnknownValuesFindNothing()
    {
        $this->createParticipant();

        $this->assertNull($this->helper->getParticipant(self::UNUSED_USERNAME));
        $this->assertNull($this->helper->getParticipantFromEmail('nobody@example.org'));
        $this->assertNull($this->helper->getParticipantIdFromUsername(self::UNUSED_USERNAME));
        $this->assertNull($this->helper->getParticipantIdFromEmail('nobody@example.org'));
        $this->assertNull($this->helper->getEmail(self::UNKNOWN_ID));
        $this->assertNull($this->helper->getUserName(self::UNKNOWN_ID));
        $this->assertNull($this->helper->getParticipantInfo(self::UNKNOWN_ID));
        $this->assertFalse($this->helper->checkParticipantExists(self::UNKNOWN_ID));
        $this->assertFalse($this->helper->usernameIsTaken(self::UNUSED_USERNAME));
        $this->assertFalse($this->helper->checkEmailExists('nobody@example.org'));
    }

    public function testOnlyParticipantRowsCountAsParticipants()
    {
        $this->createParticipant();
        $creationLogId = (int) $this->findLogs('Participant Created')[0]['log_id'];

        $this->assertFalse($this->helper->checkParticipantExists($creationLogId));
        $this->assertNull($this->helper->getUserName($creationLogId));
    }

    public function testEmailLookupsIgnoreCase()
    {
        $p = $this->createParticipant('Mixed.Case@Example.org');

        $this->assertTrue($this->helper->checkEmailExists('mixed.case@example.org'));
        $this->assertEquals($p['id'], $this->helper->getParticipantIdFromEmail('MIXED.CASE@EXAMPLE.ORG'));
        $this->assertFalse($this->helper->checkEmailExists('mixed.case@example.com'));
    }

    public function testGetParticipantInfoReportsRegistration()
    {
        $p = $this->createParticipant();

        $info = $this->helper->getParticipantInfo($p['id']);

        $this->assertSame([ 'User_ID', 'Username', 'Registered At', 'Registered By' ], array_keys($info));
        $this->assertEquals($p['id'], $info['User_ID']);
        $this->assertSame($p['username'], $info['Username']);
        $this->assertSame($this->module->safeGetUsername(), $info['Registered By']);
        $this->assertEqualsWithDelta(time(), strtotime($info['Registered At']), 5);
    }

    public function testGetAllParticipantsListsParticipantsWithoutTheirPasswordHash()
    {
        $withPassword    = $this->createParticipant('with.password@example.org', 'Ann', 'Lee');
        $withoutPassword = $this->createParticipant();
        $this->helper->storeHash($this->hashPassword('Correct-Horse-1'), $withPassword['id']);

        $all = $this->helper->getAllParticipants();

        $this->assertArrayHasKey($withPassword['id'], $all);
        $this->assertArrayHasKey($withoutPassword['id'], $all);
        $row = $all[$withPassword['id']];
        $this->assertSame(
            [ 'log_id', 'rcpro_username', 'email', 'fname', 'lname', 'lockout_ts', 'active', 'timestamp', 'redcap_user', 'pw_set' ],
            array_keys($row)
        );
        $this->assertEquals($withPassword['id'], $row['log_id']);
        $this->assertSame($withPassword['username'], $row['rcpro_username']);
        $this->assertSame('with.password@example.org', $row['email']);
        $this->assertSame('Ann', $row['fname']);
        $this->assertSame('Lee', $row['lname']);
        $this->assertSame('1', $row['active']);
        $this->assertSame('True', $row['pw_set']);
        $this->assertSame('False', $all[$withoutPassword['id']]['pw_set']);
    }

    public function testChangeEmailAddressReplacesTheEmailAndInvalidatesAPendingPasswordLink()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id']);
        $new   = 'changed.' . $p['email'];

        $this->helper->changeEmailAddress($p['id'], $new);

        $this->assertSame($new, $this->helper->getEmail($p['id']));
        $this->assertEquals($p['id'], $this->helper->getParticipantIdFromEmail($new));
        $this->assertFalse($this->helper->checkEmailExists($p['email']));

        $this->assertNull($this->helper->verifyPasswordResetToken($token, $reason));
        $this->assertSame(ParticipantHelper::TOKEN_UNKNOWN_OR_REPLACED, $reason);

        $logs = $this->findLogs('Changed Email Address', [ 'rcpro_participant_id', 'rcpro_username', 'old_email', 'new_email', 'initiating_project_id' ]);
        $this->assertCount(1, $logs);
        $this->assertEquals($p['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame($p['username'], $logs[0]['rcpro_username']);
        $this->assertSame($p['email'], $logs[0]['old_email']);
        $this->assertSame($new, $logs[0]['new_email']);
        $this->assertSame('system', $logs[0]['initiating_project_id']);
    }

    public function testChangeEmailAddressRefusesSomethingThatIsNotAnEmailAddress()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id']);

        $this->assertFalse($this->helper->changeEmailAddress($p['id'], 'not-an-address'));

        $this->assertSame($p['email'], $this->helper->getEmail($p['id']));
        $this->assertNotNull($this->helper->verifyPasswordResetToken($token, $reason));
        $this->assertSame([], $this->findLogs('Changed Email Address'));
        $this->assertCount(1, $this->findLogs('Refused invalid email address change'));
    }

    public function testAnAddressWithAnApostropheIsFoundAsTyped()
    {
        // Issue #177: addresses are stored escaped, and lookups used to compare the typed address
        $email    = "o'brien." . uniqid() . "@example.org";
        $username = $this->helper->createParticipant($email, 'Ann', 'Lee');
        $id       = $this->helper->getParticipantIdFromUsername($username);

        $this->assertTrue($this->helper->checkEmailExists($email));
        $this->assertEquals($id, $this->helper->getParticipantIdFromEmail($email));
        $this->assertSame($username, $this->helper->getParticipantFromEmail($email)['rcpro_username']);
        $this->assertSame($username, $this->helper->searchParticipants($email)->fetch_assoc()['rcpro_username']);
        $this->assertSame($email, $this->module->asEmailAddress($this->helper->getEmail($id)));
    }

    public function testAChangedAddressIsStoredLikeANewOneAndFoundAsTyped()
    {
        $p     = $this->createParticipant();
        $email = "o'brien." . uniqid() . "@example.org";

        $this->helper->changeEmailAddress($p['id'], $email);

        $this->assertSame(\REDCap::escapeHtml($email), $this->helper->getEmail($p['id']));
        $this->assertTrue($this->helper->checkEmailExists($email));
        $this->assertEquals($p['id'], $this->helper->getParticipantIdFromEmail($email));
    }

    public function testAnAddressStoredAsTypedByAnEarlierVersionIsStillFound()
    {
        $p     = $this->createParticipant();
        $email = "o'brien." . uniqid() . "@example.org";
        $this->module->query("UPDATE redcap_external_modules_log_parameters SET value = ? WHERE log_id = ? AND name = 'email'", [ $email, $p['id'] ]);

        $this->assertTrue($this->helper->checkEmailExists($email));
        $this->assertEquals($p['id'], $this->helper->getParticipantIdFromEmail(\REDCap::escapeHtml($email)));
    }

    public function testChangeEmailAddressDoesNotCheckWhetherTheAddressIsInUse()
    {
        $first  = $this->createParticipant();
        $second = $this->createParticipant();

        $this->helper->changeEmailAddress($second['id'], $first['email']);

        // The helper leaves the uniqueness check to its callers (checkEmailExists() in the pages).
        $this->assertSame($first['email'], $this->helper->getEmail($first['id']));
        $this->assertSame($first['email'], $this->helper->getEmail($second['id']));
    }

    public function testChangeNameUpdatesFirstAndLastName()
    {
        $p = $this->createParticipant(null, 'Ann', 'Lee');

        $this->assertTrue($this->helper->changeName($p['id'], 'Anna', 'Leigh'));

        $participant = $this->helper->getParticipant($p['username']);
        $this->assertSame('Anna', $participant['fname']);
        $this->assertSame('Leigh', $participant['lname']);
        $this->assertSame($p['email'], $participant['email']);

        $logs = $this->findLogs('Updated Participant Name', [ 'rcpro_participant_id', 'rcpro_username', 'old_name', 'new_name', 'initiating_project_id' ]);
        $this->assertCount(1, $logs);
        $this->assertEquals($p['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame($p['username'], $logs[0]['rcpro_username']);
        $this->assertSame('Ann Lee', $logs[0]['old_name']);
        $this->assertSame('Anna Leigh', $logs[0]['new_name']);
        $this->assertSame('system', $logs[0]['initiating_project_id']);
        $this->assertNull($logs[0]['project_id']);
    }

    public function testChangeNameLeavesOtherParticipantsAlone()
    {
        $p     = $this->createParticipant(null, 'Ann', 'Lee');
        $other = $this->createParticipant(null, 'Bob', 'Ray');

        $this->helper->changeName($p['id'], 'Anna', 'Leigh');

        $participant = $this->helper->getParticipant($other['username']);
        $this->assertSame('Bob', $participant['fname']);
        $this->assertSame('Ray', $participant['lname']);
    }

    public function testChangeNameIsLoggedInEveryProjectOfTheParticipant()
    {
        $p    = $this->createParticipant(null, 'Ann', 'Lee');
        $pidA = $this->createRedcapProject();
        $pidB = $this->createRedcapProject();
        $this->enrollParticipant($p['id'], $pidA);
        $this->enrollParticipant($p['id'], $pidB);

        $this->setProjectContext($pidA);
        $this->helper->changeName($p['id'], 'Anna', 'Leigh');

        $logs = $this->findLogs('Updated Participant Name', [ 'initiating_project_id' ]);
        $this->assertEqualsCanonicalizing([ $pidA, $pidB ], array_column($logs, 'project_id'));
        $this->assertEquals([ $pidA, $pidA ], array_column($logs, 'initiating_project_id'));
    }

    public function testChangeNameStoresNamesEscapedLikeCreateParticipant()
    {
        $p = $this->createParticipant(null, 'Ann', 'Lee');

        $this->helper->changeName($p['id'], '<b>Ann</b>', "O'Brien");

        $participant = $this->helper->getParticipant($p['username']);
        $this->assertSame('&lt;b&gt;Ann&lt;/b&gt;', $participant['fname']);
        $this->assertSame('O&#039;Brien', $participant['lname']);
    }

    public function testChangeNameOfUnknownParticipantFailsGracefully()
    {
        $this->assertEmpty($this->helper->changeName(self::UNKNOWN_ID, 'Ann', 'Lee'));
    }

    public function testNewParticipantIsActive()
    {
        $p = $this->createParticipant();

        $this->assertTrue($this->helper->isParticipantActive($p['id']));
    }

    public function testDeactivatedParticipantCanBeReactivated()
    {
        $p     = $this->createParticipant();
        $other = $this->createParticipant();

        $this->assertTrue($this->helper->deactivateParticipant($p['id']));

        $this->assertFalse($this->helper->isParticipantActive($p['id']));
        $this->assertSame('0', $this->helper->getParticipant($p['username'])['active']);
        $this->assertSame('0', $this->helper->getAllParticipants()[$p['id']]['active']);
        $this->assertTrue($this->helper->isParticipantActive($other['id']));

        $this->assertTrue($this->helper->reactivateParticipant($p['id']));

        $this->assertTrue($this->helper->isParticipantActive($p['id']));
        $this->assertSame('1', $this->helper->getParticipant($p['username'])['active']);
    }

    public function testChangesOfActiveStatusAreLogged()
    {
        $p = $this->createParticipant();

        $this->helper->deactivateParticipant($p['id']);
        $this->helper->reactivateParticipant($p['id']);

        $logs = $this->findLogs('Set participant active status', [ 'rcpro_participant_id', 'rcpro_username', 'active' ]);
        $this->assertSame([ '0', '1' ], array_column($logs, 'active'));
        foreach ( $logs as $log ) {
            $this->assertEquals($p['id'], $log['rcpro_participant_id']);
            $this->assertSame($p['username'], $log['rcpro_username']);
        }
    }

    public function testParticipantWithoutActiveFlagIsActiveAndCanBeDeactivated()
    {
        // Participants registered before the flag was introduced have no "active" parameter.
        $p = $this->createParticipant();
        $this->module->query(
            "DELETE FROM redcap_external_modules_log_parameters WHERE log_id = ? AND name = 'active'",
            [ $p['id'] ]
        );

        $this->assertTrue($this->helper->isParticipantActive($p['id']));

        $this->assertTrue($this->helper->deactivateParticipant($p['id']));

        $this->assertFalse($this->helper->isParticipantActive($p['id']));
        $this->assertSame('0', $this->getLogParameter($p['id'], 'active'));
    }

    public function testUnknownParticipantIdIsReportedAsActive()
    {
        // Quirk: "no active flag" means active (see the previous test), and that includes IDs
        // that do not exist. Callers check that the participant exists first.
        $this->assertTrue($this->helper->isParticipantActive(self::UNKNOWN_ID));
    }

    public function testParticipantRegisteredOutsideAProjectCanBeDeactivatedFromAProjectPage()
    {
        $p = $this->createParticipant();
        $this->setProjectContext($this->createRedcapProject());

        $this->assertTrue($this->helper->deactivateParticipant($p['id']));
        $this->assertFalse($this->helper->isParticipantActive($p['id']));
    }

    public function testStoredPasswordHashCanBeReadBackAndVerified()
    {
        $p    = $this->createParticipant();
        $hash = $this->hashPassword('Correct-Horse-1');

        $this->assertTrue($this->helper->storeHash($hash, $p['id']));

        $stored = (new LoginHelper($this->module))->getHash($p['id']);
        $this->assertSame($hash, $stored);
        $this->assertTrue(password_verify('Correct-Horse-1', $stored));
        $this->assertFalse(password_verify('correct-horse-1', $stored));

        $logs = $this->findLogs('Password Hash Stored', [ 'rcpro_participant_id', 'rcpro_username' ]);
        $this->assertCount(1, $logs);
        $this->assertEquals($p['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame($p['username'], $logs[0]['rcpro_username']);
    }

    public function testStoringANewHashReplacesTheOldPassword()
    {
        $p     = $this->createParticipant();
        $other = $this->createParticipant();
        $login = new LoginHelper($this->module);
        $this->helper->storeHash($this->hashPassword('Old-Password-1'), $p['id']);

        $this->helper->storeHash($this->hashPassword('New-Password-2'), $p['id']);

        $this->assertTrue(password_verify('New-Password-2', $login->getHash($p['id'])));
        $this->assertFalse(password_verify('Old-Password-1', $login->getHash($p['id'])));
        $this->assertSame('', $login->getHash($other['id']));
    }

    public function testSearchParticipantsFindsAnExactEmailAddressOnly()
    {
        $p = $this->createParticipant('search.me@example.org', 'Ann', 'Lee');
        $this->createParticipant('search.me.too@example.org');

        $rows = $this->fetchRows($this->helper->searchParticipants('search.me@example.org'));

        $this->assertCount(1, $rows);
        $this->assertEquals(
            [
                'fname'          => 'Ann',
                'lname'          => 'Lee',
                'email'          => 'search.me@example.org',
                'log_id'         => $p['id'],
                'rcpro_username' => $p['username'],
                'active'         => '1',
            ],
            $rows[0]
        );
        $this->assertSame(0, $this->helper->searchParticipants('search.me')->num_rows);
        $this->assertSame(0, $this->helper->searchParticipants($p['username'])->num_rows);
        $this->assertSame(0, $this->helper->searchParticipants('Ann')->num_rows);
    }

    public function testSearchParticipantsAlsoFindsDeactivatedParticipants()
    {
        $p = $this->createParticipant('search.inactive@example.org');
        $this->helper->deactivateParticipant($p['id']);

        $rows = $this->fetchRows($this->helper->searchParticipants('search.inactive@example.org'));

        $this->assertCount(1, $rows);
        $this->assertSame('0', $rows[0]['active']);
    }

    public function testSearchesAreLoggedWithTheEscapedSearchTerm()
    {
        $this->helper->searchParticipants('<i>someone</i>@example.org');

        $logs = $this->findLogs('Searched on Enroll Tab', [ 'search' ]);
        $this->assertCount(1, $logs);
        $this->assertSame('&lt;i&gt;someone&lt;/i&gt;@example.org', $logs[0]['search']);
    }

    public function testGetProjectParticipantsListsActiveEnrollmentsOnly()
    {
        $pid         = $this->createRedcapProject();
        $enrolled    = $this->createParticipant('enrolled@example.org', 'Ann', 'Lee');
        $disenrolled = $this->createParticipant();
        $this->createParticipant();
        $rcproProjectId = $this->enrollParticipant($enrolled['id'], $pid)['rcpro_project_id'];
        $this->enrollParticipant($disenrolled['id'], $pid);
        (new ProjectHelper($this->module))->disenrollParticipant($disenrolled['id'], $rcproProjectId, $disenrolled['username']);
        $this->helper->storeHash($this->hashPassword('Correct-Horse-1'), $enrolled['id']);

        $participants = $this->helper->getProjectParticipants((string) $rcproProjectId);

        $this->assertSame([ $enrolled['id'] ], array_keys($participants));
        $this->assertEquals(
            [
                'log_id'         => $enrolled['id'],
                'rcpro_username' => $enrolled['username'],
                'email'          => 'enrolled@example.org',
                'fname'          => 'Ann',
                'lname'          => 'Lee',
                'lockout_ts'     => $this->getLogParameter($enrolled['id'], 'lockout_ts'),
                'pw_set'         => 'True',
            ],
            $participants[$enrolled['id']]
        );
    }

    public function testGetProjectParticipantsOnlyListsTheGivenProject()
    {
        $inA = $this->createParticipant();
        $inB = $this->createParticipant();
        $a   = $this->enrollParticipant($inA['id'], $this->createRedcapProject())['rcpro_project_id'];
        $b   = $this->enrollParticipant($inB['id'], $this->createRedcapProject())['rcpro_project_id'];

        $this->assertSame([ $inA['id'] ], array_keys($this->helper->getProjectParticipants((string) $a)));
        $this->assertSame([ $inB['id'] ], array_keys($this->helper->getProjectParticipants((string) $b)));
    }

    public function testGetProjectParticipantsCanBeLimitedToOneDag()
    {
        $pid     = $this->createRedcapProject();
        $inDag11 = $this->createParticipant();
        $inDag12 = $this->createParticipant();
        $noDag   = $this->createParticipant();
        $rcproProjectId = (string) $this->enrollParticipant($inDag11['id'], $pid, 11)['rcpro_project_id'];
        $this->enrollParticipant($inDag12['id'], $pid, 12);
        $this->enrollParticipant($noDag['id'], $pid);

        $this->assertEqualsCanonicalizing(
            [ $inDag11['id'], $inDag12['id'], $noDag['id'] ],
            array_keys($this->helper->getProjectParticipants($rcproProjectId))
        );
        $this->assertSame([ $inDag11['id'] ], array_keys($this->helper->getProjectParticipants($rcproProjectId, 11)));
        $this->assertSame([ $inDag12['id'] ], array_keys($this->helper->getProjectParticipants($rcproProjectId, 12)));
        $this->assertSame([], $this->helper->getProjectParticipants($rcproProjectId, 13));
    }

    public function testParticipantProjectListingsIncludeActiveAndInactiveEnrollments()
    {
        $p    = $this->createParticipant();
        $pidA = $this->createRedcapProject();
        $pidB = $this->createRedcapProject();
        $a    = $this->enrollParticipant($p['id'], $pidA)['rcpro_project_id'];
        $b    = $this->enrollParticipant($p['id'], $pidB)['rcpro_project_id'];
        (new ProjectHelper($this->module))->disenrollParticipant($p['id'], $b, $p['username']);
        $expected = [
            [ 'rcpro_project_id' => $a, 'active' => '1', 'redcap_pid' => $pidA ],
            [ 'rcpro_project_id' => $b, 'active' => '0', 'redcap_pid' => $pidB ],
        ];

        $this->assertEqualsCanonicalizing($expected, $this->helper->getParticipantProjects($p['id']));
        $this->assertEqualsCanonicalizing($expected, $this->helper->getAllParticipantProjects()[$p['id']]);
    }

    public function testParticipantWithoutEnrollmentsHasNoProjects()
    {
        $p = $this->createParticipant();

        $this->assertSame([], $this->helper->getParticipantProjects($p['id']));
        $this->assertArrayNotHasKey($p['id'], $this->helper->getAllParticipantProjects());
    }

    // --- Authenticator app secret (GHSA-7w53-j8g4-595v) ---

    /** A secret as versions before GHSA-7w53-j8g4-595v stored it: without a status */
    private function storeSecretWithoutStatus(int $participantId, string $secret) : void
    {
        $this->module->query(
            "INSERT INTO redcap_external_modules_log_parameters (log_id, name, value) VALUES (?, 'mfa_secret', ?)",
            [ $participantId, $secret ]
        );
    }

    public function testParticipantHasNoMfaSecretByDefault()
    {
        $p = $this->createParticipant();

        $this->assertSame([ 'secret' => null, 'status' => null ], $this->helper->getMfaSecretState($p['id']));
        $this->assertNull($this->helper->getMfaSecret($p['id']));
        $this->assertNull($this->helper->getConfirmedMfaSecret($p['id']));
        $this->assertNull($this->helper->getPendingMfaSecret($p['id']));
    }

    public function testSetupStoresOnePendingSecretPerParticipantAndUsesItAgain()
    {
        $p     = $this->createParticipant();
        $other = $this->createParticipant();

        $secret = $this->helper->getMfaSecretForSetup($p['id']);

        $this->assertMatchesRegularExpression('/^[A-Z2-7]{16}$/', $secret);
        $this->assertSame([ 'secret' => $secret, 'status' => 'pending' ], $this->helper->getMfaSecretState($p['id']));
        $this->assertSame($secret, $this->helper->getPendingMfaSecret($p['id']));
        $this->assertNull($this->helper->getConfirmedMfaSecret($p['id']), 'a pending secret is not an authenticator app yet');
        $this->assertSame($secret, $this->helper->getMfaSecretForSetup($p['id']), 'opening the instructions again shows the same secret');
        $this->assertNull($this->helper->getMfaSecret($other['id']));

        $logs = $this->findLogs('MFA Secret Stored', [ 'rcpro_participant_id', 'rcpro_username' ]);
        $this->assertCount(1, $logs);
        $this->assertEquals($p['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame($p['username'], $logs[0]['rcpro_username']);
    }

    public function testSetupReleasesItsLock()
    {
        $p = $this->createParticipant();

        $this->assertNotNull($this->helper->getMfaSecretForSetup($p['id']));
        $this->assertNotNull($this->helper->getMfaSecretForSetup($p['id']));

        $free = $this->module->query("SELECT IS_FREE_LOCK(?)", [ 'redcap_pro_mfa_' . $p['id'] ])->fetch_row()[0];
        $this->assertSame(1, (int) $free);
    }

    public function testConfirmedSecretIsTheAuthenticatorAppAndIsNotShownForSetupAgain()
    {
        $p      = $this->createParticipant();
        $secret = $this->helper->getMfaSecretForSetup($p['id']);

        $this->assertTrue($this->helper->confirmMfaSecret($p['id'], $secret));

        $this->assertSame($secret, $this->helper->getConfirmedMfaSecret($p['id']));
        $this->assertNull($this->helper->getPendingMfaSecret($p['id']));
        $this->assertNull($this->helper->getMfaSecretForSetup($p['id']));
        $this->assertSame($secret, $this->helper->getMfaSecret($p['id']));
        $this->assertCount(1, $this->findLogs('MFA Secret Stored'));
        $this->assertCount(1, $this->findLogs('MFA Secret Confirmed'));
    }

    public function testOnlyThePendingSecretCanBeConfirmed()
    {
        $p = $this->createParticipant();
        $this->assertFalse($this->helper->confirmMfaSecret($p['id'], 'JBSWY3DPEHPK3PXP'), 'no secret');

        $secret = $this->helper->getMfaSecretForSetup($p['id']);
        $this->assertFalse($this->helper->confirmMfaSecret($p['id'], $secret === 'JBSWY3DPEHPK3PXP' ? 'GEZDGNBVGY3TQOJQ' : 'JBSWY3DPEHPK3PXP'));
        $this->assertFalse($this->helper->confirmMfaSecret($p['id'], ''));
        $this->assertSame($secret, $this->helper->getPendingMfaSecret($p['id']));
        $this->assertCount(0, $this->findLogs('MFA Secret Confirmed'));
    }

    public function testOldSecretOfAParticipantWhoNeverUsedTheAppIsNotAnAuthenticatorApp()
    {
        $p = $this->createParticipant();
        $this->storeSecretWithoutStatus($p['id'], 'JBSWY3DPEHPK3PXP');
        $email = $this->createParticipant();
        $this->storeSecretWithoutStatus($email['id'], 'GEZDGNBVGY3TQOJQ');
        $this->helper->setMfaMethodPreference($email['id'], 'email');

        foreach ( [ $p, $email ] as $participant ) {
            $this->assertNull($this->helper->getMfaSecretState($participant['id'])['status']);
            $this->assertNull($this->helper->getConfirmedMfaSecret($participant['id']));
            $this->assertNull($this->helper->getPendingMfaSecret($participant['id']));
        }
    }

    public function testSetupReplacesAnOldSecretThatIsNotConfirmed()
    {
        // It may not have been set up by the participant
        $p = $this->createParticipant();
        $this->storeSecretWithoutStatus($p['id'], 'JBSWY3DPEHPK3PXP');

        $secret = $this->helper->getMfaSecretForSetup($p['id']);

        $this->assertNotSame('JBSWY3DPEHPK3PXP', $secret);
        $this->assertSame($secret, $this->helper->getMfaSecret($p['id']));
        $this->assertSame($secret, $this->helper->getPendingMfaSecret($p['id']));
    }

    public function testOldSecretOfAParticipantWhoLogsInWithTheAppIsKeptAsConfirmed()
    {
        $p = $this->createParticipant();
        $this->storeSecretWithoutStatus($p['id'], 'JBSWY3DPEHPK3PXP');
        $this->helper->setMfaMethodPreference($p['id'], 'authenticator-app');

        $this->assertSame('JBSWY3DPEHPK3PXP', $this->helper->getConfirmedMfaSecret($p['id']));
        $this->assertSame('confirmed', $this->getLogParameter($p['id'], 'mfa_secret_status'));

        // Marked once, so it stays an authenticator app after the participant uses the email code
        $this->helper->setMfaMethodPreference($p['id'], 'email');
        $this->assertSame('JBSWY3DPEHPK3PXP', $this->helper->getConfirmedMfaSecret($p['id']));
        $this->assertNull($this->helper->getMfaSecretForSetup($p['id']));
    }

    public function testParticipantHasNoMfaMethodPreferenceByDefault()
    {
        $p = $this->createParticipant();

        $this->assertNull($this->helper->getMfaMethodPreference($p['id']));
    }

    public static function validMfaMethods() : array
    {
        return [ [ 'authenticator-app' ], [ 'email' ] ];
    }

    /** @dataProvider validMfaMethods */
    public function testValidMfaMethodPreferenceIsStored(string $method)
    {
        $p     = $this->createParticipant();
        $other = $this->createParticipant();

        $this->assertTrue($this->helper->setMfaMethodPreference($p['id'], $method));

        $this->assertSame($method, $this->helper->getMfaMethodPreference($p['id']));
        $this->assertNull($this->helper->getMfaMethodPreference($other['id']));

        $logs = $this->findLogs('MFA Method Preference Stored', [ 'rcpro_participant_id', 'mfa_method_preference' ]);
        $this->assertCount(1, $logs);
        $this->assertEquals($p['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame($method, $logs[0]['mfa_method_preference']);
    }

    public static function invalidMfaMethods() : array
    {
        return [
            'unsupported method' => [ 'sms' ],
            'empty'              => [ '' ],
            'wrong case'         => [ 'Email' ],
            'surrounding space'  => [ ' email' ],
            'label, not value'   => [ 'authenticator app' ],
        ];
    }

    /** @dataProvider invalidMfaMethods */
    public function testInvalidMfaMethodPreferenceIsRejected(string $method)
    {
        $p = $this->createParticipant();
        $this->helper->setMfaMethodPreference($p['id'], 'email');

        $this->assertNull($this->helper->setMfaMethodPreference($p['id'], $method));

        $this->assertSame('email', $this->helper->getMfaMethodPreference($p['id']));
        $this->assertCount(1, $this->findLogs('Error storing MFA method preference'));
    }

    public function testMfaMethodPreferenceCanBeChanged()
    {
        $p = $this->createParticipant();
        $this->helper->setMfaMethodPreference($p['id'], 'email');

        $this->assertTrue($this->helper->setMfaMethodPreference($p['id'], 'authenticator-app'));
        $this->assertSame('authenticator-app', $this->helper->getMfaMethodPreference($p['id']));

        $this->assertTrue($this->helper->setMfaMethodPreference($p['id'], 'authenticator-app'));
        $this->assertSame('authenticator-app', $this->helper->getMfaMethodPreference($p['id']));
    }

    public function testAnAddressStoredForTwoParticipantsAlwaysFindsTheEscapedOne()
    {
        // Before #177 was fixed, a changed address was stored as typed, so one address could end up
        // stored for two participants (escaped and as typed). Every lookup must pick the same one.
        $email  = "o'malley." . bin2hex(random_bytes(6)) . '@example.org';
        $first  = $this->createParticipant($email);
        $second = $this->createParticipant();
        $helper = new ParticipantHelper($this->module);
        // Store the typed form for the second participant, as changeEmailAddress() used to
        $this->module->query(
            "UPDATE redcap_external_modules_log_parameters SET value = ? WHERE log_id = ? AND name = 'email'",
            [ $email, $second['id'] ]
        );

        $this->assertSame($first['id'], (int) $helper->getParticipantIdFromEmail($email));
        $this->assertSame($first['username'], $helper->getParticipantFromEmail($email)['rcpro_username']);
        $this->assertSame($first['id'], (int) $helper->getParticipantIdFromEmail(\REDCap::escapeHtml($email)));
    }
}
