<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * Failed-login counting and lockouts. Username lockouts live on the PARTICIPANT row
 * (failed_attempts, lockout_ts); IP lockouts in the "ip_lockouts" system setting, which,
 * like "login-attempts" and "lockout-seconds", is kept in memory during unit tests.
 */
class LoginHelperTest extends RedcapProTestCase
{
    private const DEFAULT_LOCKOUT_SECONDS = 300;
    // Documentation addresses (RFC 5737). ip_lockouts starts empty in every test.
    private const IP       = '192.0.2.10';
    private const OTHER_IP = '192.0.2.11';

    private LoginHelper $login;

    public function setUp() : void
    {
        parent::setUp();
        $this->login = new LoginHelper($this->module);
    }

    private function configureLockout(int $attempts, ?int $seconds = null) : void
    {
        $this->module->setSystemSetting('login-attempts', (string) $attempts);
        if ( $seconds !== null ) {
            $this->module->setSystemSetting('lockout-seconds', (string) $seconds);
        }
    }

    private function failLogins(array $participant, int $times) : void
    {
        for ( $i = 0; $i < $times; $i++ ) {
            $this->assertTrue($this->login->incrementFailedLogin($participant['id'], $participant['username']));
        }
    }

    /** @return int[] the attempt counts returned by incrementFailedIp() */
    private function failFromIp(string $ip, int $times) : array
    {
        $counts = [];
        for ( $i = 0; $i < $times; $i++ ) {
            $counts[] = $this->login->incrementFailedIp($ip);
        }
        return $counts;
    }

    private function assertLockedOutFor(int $maxSeconds, $remaining) : void
    {
        $this->assertIsInt($remaining);
        $this->assertGreaterThan($maxSeconds - 5, $remaining);
        $this->assertLessThanOrEqual($maxSeconds, $remaining);
    }

    // IP address

    // GHSA-266g-45ww-cgmq: headers the client sends are not its address
    public static function ipHeaders() : array
    {
        return [
            'client ip header is ignored'      => [ [ 'HTTP_CLIENT_IP' => '198.51.100.1', 'HTTP_X_FORWARDED_FOR' => '198.51.100.2', 'REMOTE_ADDR' => '198.51.100.3' ], '198.51.100.3' ],
            'forwarded for header is ignored'  => [ [ 'HTTP_X_FORWARDED_FOR' => '198.51.100.2', 'REMOTE_ADDR' => '198.51.100.3' ], '198.51.100.3' ],
            'remote address only'              => [ [ 'REMOTE_ADDR' => '198.51.100.3' ], '198.51.100.3' ],
            'IPv6 remote address'              => [ [ 'REMOTE_ADDR' => '2001:db8::1' ], '2001:db8::1' ],
            'no remote address'                => [ [ 'HTTP_CLIENT_IP' => '198.51.100.1' ], '' ],
            'remote address that is not an IP' => [ [ 'REMOTE_ADDR' => 'not an ip' ], '' ],
        ];
    }

    /** @dataProvider ipHeaders */
    public function testGetIpAddressUsesTheConnectingAddress(array $headers, string $expected)
    {
        unset($_SERVER['HTTP_CLIENT_IP'], $_SERVER['HTTP_X_FORWARDED_FOR'], $_SERVER['REMOTE_ADDR']);
        $_SERVER = array_merge($_SERVER, $headers);

        $this->assertSame($expected, $this->login->getIPAddress());
    }

    // Username lockout

    public function testNewParticipantIsNotLockedOut()
    {
        $p = $this->createParticipant();

        $this->assertNull($this->login->getUsernameLockoutDuration($p['id']));
        // The username count is read back as a string.
        $this->assertEquals(0, $this->login->checkAttempts($p['id'], self::IP));
    }

    public function testFailedLoginsAreCounted()
    {
        $this->configureLockout(5);
        $p = $this->createParticipant();

        $this->failLogins($p, 2);

        $this->assertSame('2', $this->getLogParameter($p['id'], 'failed_attempts'));
        $this->assertEquals(2, $this->login->checkAttempts($p['id'], self::IP));
    }

    public function testUsernameIsLockedOutAtTheConfiguredNumberOfAttempts()
    {
        $this->configureLockout(3);
        $p = $this->createParticipant();

        $this->failLogins($p, 2);
        $this->assertNull($this->login->getUsernameLockoutDuration($p['id']));
        $this->assertSame([], $this->findLogs('Login Lockout Successful'));

        $this->failLogins($p, 1);
        $this->assertLockedOutFor(self::DEFAULT_LOCKOUT_SECONDS, $this->login->getUsernameLockoutDuration($p['id']));

        $logs = $this->findLogs('Login Lockout Successful', [ 'rcpro_participant_id', 'rcpro_username' ]);
        $this->assertCount(1, $logs);
        $this->assertEquals($p['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame($p['username'], $logs[0]['rcpro_username']);
    }

    public function testUsernameLockoutUsesThreeAttemptsByDefault()
    {
        $p = $this->createParticipant();

        $this->failLogins($p, 2);
        $this->assertNull($this->login->getUsernameLockoutDuration($p['id']));

        $this->failLogins($p, 1);
        $this->assertNotNull($this->login->getUsernameLockoutDuration($p['id']));
    }

    public function testSingleAllowedAttemptLocksTheUsernameOnTheFirstFailure()
    {
        $this->configureLockout(1);
        $p = $this->createParticipant();

        $this->failLogins($p, 1);

        $this->assertNotNull($this->login->getUsernameLockoutDuration($p['id']));
    }

    public function testUsernameLockoutLastsTheConfiguredDuration()
    {
        $this->configureLockout(2, 60);
        $p = $this->createParticipant();

        $this->failLogins($p, 2);

        $this->assertLockedOutFor(60, $this->login->getUsernameLockoutDuration($p['id']));
    }

    public function testUsernameLockoutOnlyAffectsThatParticipant()
    {
        $this->configureLockout(2);
        $locked = $this->createParticipant();
        $other  = $this->createParticipant();

        $this->failLogins($locked, 2);

        $this->assertNull($this->login->getUsernameLockoutDuration($other['id']));
        $this->assertSame('0', $this->getLogParameter($other['id'], 'failed_attempts'));
    }

    public function testUsernameLockoutEndsWhenItsTimeHasPassed()
    {
        $this->configureLockout(2);
        $p = $this->createParticipant();
        $this->failLogins($p, 2);

        $this->setLogParameter($p['id'], 'lockout_ts', (string) (time() - 1));

        $this->assertNull($this->login->getUsernameLockoutDuration($p['id']));
    }

    public function testFailureAfterAnExpiredUsernameLockoutStartsTheCountAgain()
    {
        $this->configureLockout(3);
        $p = $this->createParticipant();
        $this->failLogins($p, 3);
        $this->setLogParameter($p['id'], 'lockout_ts', (string) (time() - 1));

        $this->failLogins($p, 1);

        $this->assertSame('1', $this->getLogParameter($p['id'], 'failed_attempts'));
        $this->assertNull($this->login->getUsernameLockoutDuration($p['id']));
        $this->assertSame(1, (int) $this->login->checkAttempts($p['id'], self::OTHER_IP));
    }

    public function testParticipantIsLockedOutAgainAfterTheFullNumberOfAttempts()
    {
        $this->configureLockout(2);
        $p = $this->createParticipant();
        $this->failLogins($p, 2);
        $this->setLogParameter($p['id'], 'lockout_ts', (string) (time() - 1));

        $this->failLogins($p, 2);

        $this->assertLockedOutFor(self::DEFAULT_LOCKOUT_SECONDS, $this->login->getUsernameLockoutDuration($p['id']));
        $this->assertSame('2', $this->getLogParameter($p['id'], 'failed_attempts'));
    }

    public function testRaisingTheLimitAfterALockoutStillGivesTheFullNumberOfAttempts()
    {
        $this->configureLockout(2);
        $p = $this->createParticipant();
        $this->failLogins($p, 2);
        $this->setLogParameter($p['id'], 'lockout_ts', (string) (time() - 1));
        $this->failFromIp(self::IP, 2);
        $this->expireIpLockout(self::IP);
        $this->configureLockout(5);

        $this->failLogins($p, 1);
        $this->failFromIp(self::IP, 1);

        $this->assertSame(1, (int) $this->login->checkAttempts($p['id'], self::IP));
    }

    public function testLoweringTheLimitWithoutALockoutDoesNotStartTheCountAgain()
    {
        $this->configureLockout(5);
        $p = $this->createParticipant();
        $this->failLogins($p, 2);
        $this->failFromIp(self::IP, 2);
        $this->configureLockout(2);

        $this->failLogins($p, 1);
        $this->failFromIp(self::IP, 1);

        $this->assertLockedOutFor(self::DEFAULT_LOCKOUT_SECONDS, $this->login->getUsernameLockoutDuration($p['id']));
        $this->assertNotFalse($this->login->checkIpLockedOut(self::IP));
    }

    public function testLockoutOfZeroSecondsDoesNotLockTheUsernameOut()
    {
        $this->configureLockout(1, 0);
        $p = $this->createParticipant();

        $this->failLogins($p, 1);

        $this->assertNull($this->login->getUsernameLockoutDuration($p['id']));
    }

    public function testResetFailedLoginStartsTheCountAgain()
    {
        $this->configureLockout(3);
        $p = $this->createParticipant();
        $this->failLogins($p, 2);

        $this->assertTrue($this->login->resetFailedLogin($p['id']));

        $this->assertSame('0', $this->getLogParameter($p['id'], 'failed_attempts'));
        $this->failLogins($p, 2);
        $this->assertNull($this->login->getUsernameLockoutDuration($p['id']));
    }

    public function testResetFailedLoginDoesNotLiftARunningLockout()
    {
        // The login page checks the lockout before the password, so a locked-out participant
        // cannot reach the reset that follows a successful login.
        $this->configureLockout(2);
        $p = $this->createParticipant();
        $this->failLogins($p, 2);

        $this->login->resetFailedLogin($p['id']);

        $this->assertNotNull($this->login->getUsernameLockoutDuration($p['id']));
    }

    // IP lockout

    public function testUnknownIpIsNotLockedOut()
    {
        $this->assertFalse($this->login->checkIpLockedOut(self::IP));
        $this->assertSame(0, $this->login->checkAttempts(null, self::IP));
    }

    public function testFailedAttemptsFromAnIpAreCounted()
    {
        $this->configureLockout(5);

        $this->assertSame([ 1, 2, 3 ], $this->failFromIp(self::IP, 3));

        $this->assertSame(3, $this->login->checkAttempts(null, self::IP));
        $this->assertFalse($this->login->checkIpLockedOut(self::IP));
    }

    public function testIpIsLockedOutAtTheConfiguredNumberOfAttempts()
    {
        $this->configureLockout(3);

        $this->failFromIp(self::IP, 2);
        $this->assertFalse($this->login->checkIpLockedOut(self::IP));

        $before = time();
        $this->failFromIp(self::IP, 1);

        $lockoutTs = $this->login->checkIpLockedOut(self::IP);
        $this->assertGreaterThanOrEqual($before + self::DEFAULT_LOCKOUT_SECONDS, $lockoutTs);
        $this->assertLessThanOrEqual(time() + self::DEFAULT_LOCKOUT_SECONDS, $lockoutTs);

        $logs = $this->findLogs('Locked out IP address', [ 'rcpro_ip', 'lockout_ts' ]);
        $this->assertCount(1, $logs);
        $this->assertSame(self::IP, $logs[0]['rcpro_ip']);
        $this->assertEquals($lockoutTs, $logs[0]['lockout_ts']);
    }

    public function testIpLockoutLastsTheConfiguredDuration()
    {
        $this->configureLockout(2, 60);

        $this->failFromIp(self::IP, 2);

        $this->assertLockedOutFor(60, $this->login->checkIpLockedOut(self::IP) - time());
    }

    public function testIpLockoutOnlyAffectsThatIp()
    {
        $this->configureLockout(2);
        $this->failFromIp(self::IP, 2);

        $this->assertFalse($this->login->checkIpLockedOut(self::OTHER_IP));
        $this->assertSame(0, $this->login->checkAttempts(null, self::OTHER_IP));
    }

    public function testIpLockoutEndsWhenItsTimeHasPassed()
    {
        $this->configureLockout(2);
        $this->failFromIp(self::IP, 2);
        $this->expireIpLockout(self::IP);

        $this->assertFalse($this->login->checkIpLockedOut(self::IP));
    }

    public function testFailureAfterAnExpiredIpLockoutStartsTheCountAgain()
    {
        $this->configureLockout(2);
        $this->failFromIp(self::IP, 2);
        $this->expireIpLockout(self::IP);

        $this->assertSame([ 1 ], $this->failFromIp(self::IP, 1));
        $this->assertFalse($this->login->checkIpLockedOut(self::IP));

        $this->assertSame([ 2 ], $this->failFromIp(self::IP, 1));
        $this->assertNotFalse($this->login->checkIpLockedOut(self::IP));
    }

    public function testLockoutOfZeroSecondsDoesNotLockTheIpOut()
    {
        $this->configureLockout(1, 0);

        $this->failFromIp(self::IP, 1);

        $this->assertFalse($this->login->checkIpLockedOut(self::IP));
    }

    private function expireIpLockout(string $ip) : void
    {
        $lockouts                   = json_decode($this->module->getSystemSetting('ip_lockouts'), true);
        $lockouts[$ip]['lockout_ts'] = time() - 1;
        $this->module->setSystemSetting('ip_lockouts', json_encode($lockouts));
    }

    public function testResetFailedIpLiftsTheLockoutAndTheCount()
    {
        $this->configureLockout(2);
        $this->failFromIp(self::IP, 2);

        $this->assertTrue($this->login->resetFailedIp(self::IP));

        $this->assertFalse($this->login->checkIpLockedOut(self::IP));
        $this->assertSame(0, $this->login->checkAttempts(null, self::IP));
        $this->assertSame([ 1 ], $this->failFromIp(self::IP, 1));
    }

    public function testResetOfAnUnknownIpSucceeds()
    {
        $this->assertTrue($this->login->resetFailedIp(self::IP));

        $this->assertFalse($this->login->checkIpLockedOut(self::IP));
        $this->assertSame(0, $this->login->checkAttempts(null, self::IP));
    }

    public function testSuccessfulLoginRemovesTheIpFromTheLockoutList()
    {
        $this->configureLockout(5);
        $this->failFromIp(self::IP, 2);
        $this->failFromIp(self::OTHER_IP, 1);

        $this->login->resetFailedIp(self::IP);

        $lockouts = json_decode($this->module->getSystemSetting('ip_lockouts'), true);
        $this->assertSame([ self::OTHER_IP ], array_keys($lockouts));
    }

    // GHSA-266g-45ww-cgmq: the list of addresses does not grow without end
    public function testAddressesWithoutRecentFailuresOrALockoutAreDropped()
    {
        $this->configureLockout(3, 60);
        $this->module->setSystemSetting('ip_lockouts', json_encode([
            '198.51.100.1' => [ 'attempts' => 1, 'lockout_ts' => null, 'last_attempt_ts' => time() - 61 ],
            '198.51.100.2' => [ 'attempts' => 2 ],
            '198.51.100.3' => [ 'attempts' => 3, 'lockout_ts' => time() - 1, 'last_attempt_ts' => time() - 120 ],
            '198.51.100.4' => [ 'attempts' => 3, 'lockout_ts' => time() + 30, 'last_attempt_ts' => time() - 120 ],
            '198.51.100.5' => [ 'attempts' => 1, 'lockout_ts' => null, 'last_attempt_ts' => time() - 10 ],
            '198.51.100.6' => 'not an entry',
        ]));

        $this->failFromIp(self::IP, 1);

        $lockouts = json_decode($this->module->getSystemSetting('ip_lockouts'), true);
        $this->assertEqualsCanonicalizing([ '198.51.100.4', '198.51.100.5', self::IP ], array_keys($lockouts));
        $this->assertNotFalse($this->login->checkIpLockedOut('198.51.100.4'));
        $this->assertSame(1, $this->login->checkAttempts(null, '198.51.100.5'));
        $this->assertSame(0, $this->login->checkAttempts(null, '198.51.100.1'));
    }

    public function testFailuresSpreadOverLessThanTheLockoutDurationStillAddUp()
    {
        $this->configureLockout(3, 60);
        $this->failFromIp(self::IP, 2);
        $lockouts = json_decode($this->module->getSystemSetting('ip_lockouts'), true);
        $lockouts[self::IP]['last_attempt_ts'] = time() - 50;
        $this->module->setSystemSetting('ip_lockouts', json_encode($lockouts));

        $this->failFromIp(self::IP, 1);

        $this->assertNotFalse($this->login->checkIpLockedOut(self::IP));
    }

    public function testSingleAllowedAttemptLocksTheIpOnTheFirstFailure()
    {
        $this->configureLockout(1);

        $this->failFromIp(self::IP, 1);

        $this->assertNotFalse($this->login->checkIpLockedOut(self::IP));
        $this->assertCount(1, $this->findLogs('Locked out IP address'));
    }

    public function testSingleAllowedAttemptLocksAnIpWithAResetCounterOnItsFirstFailure()
    {
        // Contrast with the previous test: once the IP has a counter, one failure is enough.
        $this->configureLockout(1);
        $this->login->resetFailedIp(self::IP);

        $this->failFromIp(self::IP, 1);

        $this->assertNotFalse($this->login->checkIpLockedOut(self::IP));
    }

    // Both counters

    public static function attemptCounts() : array
    {
        return [
            'username has more' => [ 2, 1, 2 ],
            'ip has more'       => [ 1, 3, 3 ],
            'equal'             => [ 2, 2, 2 ],
            'only the ip'       => [ 0, 2, 2 ],
            'only the username' => [ 2, 0, 2 ],
        ];
    }

    /** @dataProvider attemptCounts */
    public function testCheckAttemptsReportsTheLargerOfBothCounts(int $usernameFailures, int $ipFailures, int $expected)
    {
        $this->configureLockout(10);
        $p  = $this->createParticipant();
        $this->failLogins($p, $usernameFailures);
        $this->failFromIp(self::IP, $ipFailures);

        $this->assertEquals($expected, $this->login->checkAttempts($p['id'], self::IP));
    }

    public function testCheckAttemptsWithoutParticipantCountsTheIpOnly()
    {
        $this->configureLockout(10);
        $p  = $this->createParticipant();
        $this->failLogins($p, 4);
        $this->failFromIp(self::IP, 1);

        $this->assertSame(1, $this->login->checkAttempts(null, self::IP));
    }

    // Password hash

    public function testGetHashReturnsTheStoredPasswordHash()
    {
        $p    = $this->createParticipant();
        $hash = password_hash('Correct-Horse-1', PASSWORD_BCRYPT, [ 'cost' => 4 ]);
        $this->assertSame('', $this->login->getHash($p['id']));

        (new ParticipantHelper($this->module))->storeHash($hash, $p['id']);

        $this->assertSame($hash, $this->login->getHash($p['id']));
        $this->assertTrue(password_verify('Correct-Horse-1', $this->login->getHash($p['id'])));
    }

    public function testGetHashOfAnUnknownParticipantIsNull()
    {
        $this->assertNull($this->login->getHash(PHP_INT_MAX));
    }
}
