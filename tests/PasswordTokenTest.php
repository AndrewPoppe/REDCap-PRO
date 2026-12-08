<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * The two kinds of single-participant tokens kept by ParticipantHelper: the token behind
 * the "create/reset your password" links, and the token behind the "authenticator app
 * information" link.
 */
class PasswordTokenTest extends RedcapProTestCase
{
    private const HOUR = 3600;

    private ParticipantHelper $helper;

    public function setUp() : void
    {
        parent::setUp();
        $this->helper = new ParticipantHelper($this->module);
    }

    private function assertVerifies(array $participant, string $token) : void
    {
        $reason = 'overwritten by the call';
        $this->assertEquals(
            [ 'log_id' => $participant['id'], 'rcpro_username' => $participant['username'] ],
            $this->helper->verifyPasswordResetToken($token, $reason)
        );
        $this->assertNull($reason);
    }

    private function assertRejected(string $expectedReason, ?string $token) : void
    {
        $reason = null;
        $this->assertNull($this->helper->verifyPasswordResetToken($token, $reason));
        $this->assertSame($expectedReason, $reason);
    }

    private function expireIn(array $participant, string $parameter, int $seconds) : void
    {
        $this->setLogParameter($participant['id'], $parameter, (string) (time() + $seconds));
    }

    // Password reset tokens: creation

    public function testNewResetTokenIs64HexCharactersAndValidForOneHourByDefault()
    {
        $p = $this->createParticipant();

        $token = $this->helper->getOrCreateResetToken($p['id']);

        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $token);
        $this->assertSame($token, $this->getLogParameter($p['id'], 'token'));
        $this->assertSame('1', $this->getLogParameter($p['id'], 'token_valid'));
        $this->assertEqualsWithDelta(time() + self::HOUR, (int) $this->getLogParameter($p['id'], 'token_ts'), 5);
    }

    public function testResetTokenLifetimeCanBeGivenInHours()
    {
        $p = $this->createParticipant();

        $this->helper->getOrCreateResetToken($p['id'], 24);

        $this->assertEqualsWithDelta(time() + 24 * self::HOUR, (int) $this->getLogParameter($p['id'], 'token_ts'), 5);
    }

    public function testEveryParticipantGetsTheirOwnResetToken()
    {
        $first  = $this->createParticipant();
        $second = $this->createParticipant();

        $firstToken  = $this->helper->getOrCreateResetToken($first['id']);
        $secondToken = $this->helper->getOrCreateResetToken($second['id']);

        $this->assertNotSame($firstToken, $secondToken);
        $this->assertVerifies($first, $firstToken);
        $this->assertVerifies($second, $secondToken);
    }

    public function testRequestingATokenAgainReusesTheActiveOne()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id']);

        $this->assertSame($token, $this->helper->getOrCreateResetToken($p['id']));
        $this->assertVerifies($p, $token);
    }

    public function testReusingATokenExtendsItsLifetimeWhenTheNewRequestLastsLonger()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id'], 1);

        $this->assertSame($token, $this->helper->getOrCreateResetToken($p['id'], 24));

        $this->assertEqualsWithDelta(time() + 24 * self::HOUR, (int) $this->getLogParameter($p['id'], 'token_ts'), 5);
    }

    public function testReusingATokenNeverShortensItsLifetime()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id'], 24);

        $this->assertSame($token, $this->helper->getOrCreateResetToken($p['id'], 1));

        $this->assertEqualsWithDelta(time() + 24 * self::HOUR, (int) $this->getLogParameter($p['id'], 'token_ts'), 5);
    }

    public function testUsedTokenIsReplacedByANewOne()
    {
        $p   = $this->createParticipant();
        $old = $this->helper->getOrCreateResetToken($p['id']);
        $this->helper->expirePasswordResetToken($p['id']);

        $new = $this->helper->getOrCreateResetToken($p['id']);

        $this->assertNotSame($old, $new);
        $this->assertVerifies($p, $new);
        $this->assertRejected(ParticipantHelper::TOKEN_UNKNOWN_OR_REPLACED, $old);
    }

    public function testExpiredTokenIsReplacedByANewOneWithAFreshLifetime()
    {
        $p   = $this->createParticipant();
        $old = $this->helper->getOrCreateResetToken($p['id'], 24);
        $this->expireIn($p, 'token_ts', -10);

        $new = $this->helper->getOrCreateResetToken($p['id']);

        $this->assertNotSame($old, $new);
        $this->assertEqualsWithDelta(time() + self::HOUR, (int) $this->getLogParameter($p['id'], 'token_ts'), 5);
        $this->assertVerifies($p, $new);
        $this->assertRejected(ParticipantHelper::TOKEN_UNKNOWN_OR_REPLACED, $old);
    }

    public function testClearedTokenIsReplacedByANewOne()
    {
        $p   = $this->createParticipant();
        $old = $this->helper->getOrCreateResetToken($p['id']);
        $this->helper->clearPasswordResetToken($p['id']);

        $new = $this->helper->getOrCreateResetToken($p['id']);

        $this->assertNotSame($old, $new);
        $this->assertVerifies($p, $new);
    }

    public function testTokenRequestedForAnUnknownParticipantNeverVerifies()
    {
        // Quirk: a token is returned although there is no participant to store it with.
        $token = $this->helper->getOrCreateResetToken(PHP_INT_MAX);

        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $token);
        $this->assertRejected(ParticipantHelper::TOKEN_UNKNOWN_OR_REPLACED, $token);
    }

    // Password reset tokens: verification

    public function testValidTokenIdentifiesTheParticipantAndIsNotConsumedByVerification()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id']);

        $this->assertVerifies($p, $token);
        $this->assertVerifies($p, $token);
        $this->assertSame('1', $this->getLogParameter($p['id'], 'token_valid'));
    }

    public function testSuccessfulVerificationIsLogged()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id']);

        $this->helper->verifyPasswordResetToken($token);

        $logs = $this->findLogs('Password Token Verified', [ 'rcpro_participant_id', 'rcpro_username' ]);
        $this->assertCount(1, $logs);
        $this->assertEquals($p['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame($p['username'], $logs[0]['rcpro_username']);
        $this->assertSame([], $this->findLogs('Password Token Rejected'));
    }

    public static function missingTokens() : array
    {
        return [
            'null'         => [ null ],
            'empty string' => [ '' ],
            'zero'         => [ '0' ],
        ];
    }

    /** @dataProvider missingTokens */
    public function testMissingTokenIsRejected(?string $token)
    {
        $p = $this->createParticipant();
        $this->helper->getOrCreateResetToken($p['id']);

        $this->assertRejected(ParticipantHelper::TOKEN_MISSING, $token);
    }

    public function testParticipantWithoutTokenIsNotMatchedByAnEmptyToken()
    {
        // A new participant's stored token is the empty string.
        $p = $this->createParticipant();
        $this->assertSame('', $this->getLogParameter($p['id'], 'token'));

        $this->assertRejected(ParticipantHelper::TOKEN_MISSING, '');
    }

    public function testUnknownTokenIsRejected()
    {
        $p = $this->createParticipant();
        $this->helper->getOrCreateResetToken($p['id']);

        $this->assertRejected(ParticipantHelper::TOKEN_UNKNOWN_OR_REPLACED, bin2hex(random_bytes(32)));
    }

    public function testUsedTokenIsRejected()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id']);

        $this->assertTrue($this->helper->expirePasswordResetToken($p['id']));

        $this->assertRejected(ParticipantHelper::TOKEN_ALREADY_USED, $token);
    }

    public function testExpiredTokenIsRejected()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id']);
        $this->expireIn($p, 'token_ts', -1);

        $this->assertRejected(ParticipantHelper::TOKEN_EXPIRED, $token);
    }

    public function testTokenExpiresAtItsExpiryTimeNotAfterIt()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id']);
        $this->expireIn($p, 'token_ts', 0);

        $this->assertRejected(ParticipantHelper::TOKEN_EXPIRED, $token);
    }

    public function testTokenIsValidUntilShortlyBeforeItsExpiryTime()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id']);
        $this->expireIn($p, 'token_ts', 30);

        $this->assertVerifies($p, $token);
    }

    public function testUsedAndExpiredTokenIsReportedAsUsed()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id']);
        $this->helper->expirePasswordResetToken($p['id']);
        $this->expireIn($p, 'token_ts', -10);

        $this->assertRejected(ParticipantHelper::TOKEN_ALREADY_USED, $token);
    }

    public function testClearedTokenIsRejectedAsUnknown()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id']);

        $this->assertTrue($this->helper->clearPasswordResetToken($p['id']));

        $this->assertSame('', $this->getLogParameter($p['id'], 'token'));
        $this->assertSame('0', $this->getLogParameter($p['id'], 'token_valid'));
        $this->assertRejected(ParticipantHelper::TOKEN_UNKNOWN_OR_REPLACED, $token);
    }

    public function testInvalidatingOneParticipantsTokenLeavesOtherTokensValid()
    {
        $used       = $this->createParticipant();
        $cleared    = $this->createParticipant();
        $untouched  = $this->createParticipant();
        $this->helper->getOrCreateResetToken($used['id']);
        $this->helper->getOrCreateResetToken($cleared['id']);
        $token = $this->helper->getOrCreateResetToken($untouched['id']);

        $this->helper->expirePasswordResetToken($used['id']);
        $this->helper->clearPasswordResetToken($cleared['id']);

        $this->assertVerifies($untouched, $token);
    }

    public function testRejectionOfAKnownTokenIsLoggedWithReasonPrefixAndParticipant()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->getOrCreateResetToken($p['id']);
        $this->helper->expirePasswordResetToken($p['id']);

        $this->helper->verifyPasswordResetToken($token);

        $logs = $this->findLogs('Password Token Rejected', [ 'rejection_reason', 'token_prefix', 'rcpro_participant_id', 'rcpro_username' ]);
        $this->assertCount(1, $logs);
        $this->assertSame(ParticipantHelper::TOKEN_ALREADY_USED, $logs[0]['rejection_reason']);
        $this->assertSame(substr($token, 0, 8), $logs[0]['token_prefix']);
        $this->assertEquals($p['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame($p['username'], $logs[0]['rcpro_username']);
    }

    public function testRejectionOfAnUnknownTokenLogsOnlyTheHexDigitsOfItsStart()
    {
        $this->helper->verifyPasswordResetToken('zz12-34ab<script>cdef99');

        $logs = $this->findLogs('Password Token Rejected', [ 'rejection_reason', 'token_prefix', 'rcpro_participant_id', 'rcpro_username' ]);
        $this->assertCount(1, $logs);
        $this->assertSame(ParticipantHelper::TOKEN_UNKNOWN_OR_REPLACED, $logs[0]['rejection_reason']);
        $this->assertSame('1234abcc', $logs[0]['token_prefix']);
        $this->assertNull($logs[0]['rcpro_participant_id']);
        $this->assertNull($logs[0]['rcpro_username']);
    }

    // Authenticator app information tokens

    public function testParticipantHasNoAuthenticatorAppInfoTokenByDefault()
    {
        $p = $this->createParticipant();

        $this->assertNull($this->helper->getAuthenticatorAppInfoToken($p['id']));
    }

    public function testNewAuthenticatorAppInfoTokenIsStoredAndValidForOneHourByDefault()
    {
        $p = $this->createParticipant();

        $token = $this->helper->createAuthenticatorAppInfoToken($p['id']);

        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $token);
        $this->assertSame($token, $this->helper->getAuthenticatorAppInfoToken($p['id']));
        $this->assertSame('1', $this->getLogParameter($p['id'], 'aa_mfa_token_valid'));
        $this->assertEqualsWithDelta(time() + self::HOUR, (int) $this->getLogParameter($p['id'], 'aa_mfa_token_ts'), 5);
    }

    public function testAuthenticatorAppInfoTokenLifetimeCanBeGivenInHours()
    {
        $p = $this->createParticipant();

        $this->helper->createAuthenticatorAppInfoToken($p['id'], 3);

        $this->assertEqualsWithDelta(time() + 3 * self::HOUR, (int) $this->getLogParameter($p['id'], 'aa_mfa_token_ts'), 5);
    }

    public function testAuthenticatorAppInfoTokenIdentifiesTheParticipantOnce()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->createAuthenticatorAppInfoToken($p['id']);

        $this->assertEquals(
            [ 'rcpro_participant_id' => $p['id'], 'rcpro_username' => $p['username'] ],
            $this->helper->verifyAuthenticatorAppInfoToken($token)
        );

        $this->assertNull($this->helper->verifyAuthenticatorAppInfoToken($token));
        $this->assertSame('0', $this->getLogParameter($p['id'], 'aa_mfa_token_valid'));

        $logs = $this->findLogs('Authenticator App Info Token Verified', [ 'rcpro_participant_id', 'rcpro_username' ]);
        $this->assertCount(1, $logs);
        $this->assertEquals($p['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame($p['username'], $logs[0]['rcpro_username']);
    }

    public function testCreatingAnAuthenticatorAppInfoTokenAgainReplacesThePreviousOne()
    {
        $p   = $this->createParticipant();
        $old = $this->helper->createAuthenticatorAppInfoToken($p['id']);

        $new = $this->helper->createAuthenticatorAppInfoToken($p['id']);

        $this->assertNotSame($old, $new);
        $this->assertSame($new, $this->helper->getAuthenticatorAppInfoToken($p['id']));
        $this->assertNull($this->helper->verifyAuthenticatorAppInfoToken($old));
        $this->assertEquals($p['id'], $this->helper->verifyAuthenticatorAppInfoToken($new)['rcpro_participant_id']);
    }

    public function testNewAuthenticatorAppInfoTokenCanBeCreatedAfterTheFirstWasUsed()
    {
        $p = $this->createParticipant();
        $this->helper->verifyAuthenticatorAppInfoToken($this->helper->createAuthenticatorAppInfoToken($p['id']));

        $new = $this->helper->createAuthenticatorAppInfoToken($p['id'], 2);

        $this->assertEqualsWithDelta(time() + 2 * self::HOUR, (int) $this->getLogParameter($p['id'], 'aa_mfa_token_ts'), 5);
        $this->assertEquals($p['id'], $this->helper->verifyAuthenticatorAppInfoToken($new)['rcpro_participant_id']);
    }

    public function testExpiringAnAuthenticatorAppInfoTokenMakesItUnusable()
    {
        $p     = $this->createParticipant();
        $token = $this->helper->createAuthenticatorAppInfoToken($p['id']);

        $this->assertTrue($this->helper->expireAuthenticatorAppInfoToken($p['id']));

        $this->assertNull($this->helper->verifyAuthenticatorAppInfoToken($token));
        $this->assertSame([], $this->findLogs('Authenticator App Info Token Verified'));
    }

    public static function authenticatorTokenExpiry() : array
    {
        return [
            'expired a while ago' => [ -600, false ],
            'expires right now'   => [ 0, false ],
            'expires soon'        => [ 30, true ],
        ];
    }

    /** @dataProvider authenticatorTokenExpiry */
    public function testAuthenticatorAppInfoTokenIsOnlyAcceptedBeforeItsExpiryTime(int $secondsFromNow, bool $accepted)
    {
        $p     = $this->createParticipant();
        $token = $this->helper->createAuthenticatorAppInfoToken($p['id']);
        $this->expireIn($p, 'aa_mfa_token_ts', $secondsFromNow);

        $this->assertSame($accepted, $this->helper->verifyAuthenticatorAppInfoToken($token) !== null);
    }

    public function testUnknownAuthenticatorAppInfoTokenIsRejected()
    {
        $p = $this->createParticipant();
        $this->helper->createAuthenticatorAppInfoToken($p['id']);

        $this->assertNull($this->helper->verifyAuthenticatorAppInfoToken(bin2hex(random_bytes(32))));
        $this->assertNull($this->helper->verifyAuthenticatorAppInfoToken(''));
        $this->assertSame('1', $this->getLogParameter($p['id'], 'aa_mfa_token_valid'));
    }

    public function testPasswordAndAuthenticatorAppInfoTokensAreNotInterchangeable()
    {
        $p                  = $this->createParticipant();
        $passwordToken      = $this->helper->getOrCreateResetToken($p['id']);
        $authenticatorToken = $this->helper->createAuthenticatorAppInfoToken($p['id']);

        $this->assertNull($this->helper->verifyAuthenticatorAppInfoToken($passwordToken));
        $this->assertRejected(ParticipantHelper::TOKEN_UNKNOWN_OR_REPLACED, $authenticatorToken);

        $this->helper->expirePasswordResetToken($p['id']);
        $this->assertEquals($p['id'], $this->helper->verifyAuthenticatorAppInfoToken($authenticatorToken)['rcpro_participant_id']);
    }
}
