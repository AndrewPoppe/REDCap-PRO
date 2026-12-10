<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * The parts of Auth that only read and write the $_SESSION array, plus the MFA helpers.
 * Nothing here starts a PHP session: init(), createSession(), destroySession() and the
 * renewal of the session ID need real sessions and cookies and are covered by the
 * end-to-end suite.
 */
class AuthTest extends RedcapProTestCase
{
    private const TOTP_STEP_SECONDS = 30;
    private const EMAIL_CODE_LIFETIME_SECONDS = 300;

    private Auth $auth;
    private array $cookieBackup = [];

    public function setUp() : void
    {
        parent::setUp();
        // With a REDCap survey cookie present, set_login_values() would switch PHP sessions
        $this->cookieBackup = $_COOKIE;
        $_COOKIE            = [];
        $this->auth         = new Auth($this->module->APPTITLE);
    }

    public function tearDown() : void
    {
        $_COOKIE = $this->cookieBackup;
        parent::tearDown();
    }

    private function participantRow(array $overrides = []) : array
    {
        return array_merge([
            'log_id'         => '4711',
            'rcpro_username' => '123-45-678',
            'email'          => 'auth.test@example.org',
            'fname'          => 'Ada',
            'lname'          => 'Lovelace',
        ], $overrides);
    }

    // --- Login state ---

    public function testNobodyIsLoggedInOnAnEmptySession()
    {
        $this->assertFalse($this->auth->is_logged_in());
        $this->assertSame(0, $this->auth->get_participant_id());
        $this->assertNull($this->auth->get_username());
    }

    public function testSetLoginValuesLogsTheParticipantIn()
    {
        $this->auth->set_login_values($this->participantRow());

        $this->assertTrue($this->auth->is_logged_in());
        $this->assertSame(4711, $this->auth->get_participant_id());
        $this->assertSame('123-45-678', $this->auth->get_username());
        $this->assertSame('auth.test@example.org', $_SESSION['REDCapPRO_email']);
        $this->assertSame('Ada', $_SESSION['REDCapPRO_fname']);
        $this->assertSame('Lovelace', $_SESSION['REDCapPRO_lname']);
    }

    public function testSetLoginValuesAlsoSetsTheUsernameKeyThatRedcapReads()
    {
        $this->auth->set_login_values($this->participantRow());

        $this->assertSame('123-45-678', $_SESSION['username']);
    }

    public function testSetLoginValuesFallsBackToTheParticipantIdColumn()
    {
        $participant = $this->participantRow([ 'rcpro_participant_id' => '99' ]);
        unset($participant['log_id']);

        $this->auth->set_login_values($participant);

        $this->assertSame(99, $this->auth->get_participant_id());
    }

    public function testSetLoginValuesPrefersLogIdOverTheParticipantIdColumn()
    {
        $this->auth->set_login_values($this->participantRow([ 'rcpro_participant_id' => '99' ]));

        $this->assertSame(4711, $this->auth->get_participant_id());
    }

    public function testSessionKeysArePrefixedWithTheTitleGivenToTheConstructor()
    {
        $other = new Auth('OtherApp');
        $other->set_login_values($this->participantRow());

        $this->assertTrue($other->is_logged_in());
        $this->assertFalse($this->auth->is_logged_in());
        $this->assertSame(0, $this->auth->get_participant_id());
    }

    /**
     * @dataProvider loggedInFlagProvider
     */
    public function testIsLoggedInOnlyAcceptsBooleanTrue($flag, bool $expected)
    {
        $_SESSION['REDCapPRO_loggedin'] = $flag;

        $this->assertSame($expected, $this->auth->is_logged_in());
    }

    public function loggedInFlagProvider() : array
    {
        return [
            'true'          => [ true, true ],
            'false'         => [ false, false ],
            'integer 1'     => [ 1, false ],
            'string "1"'    => [ '1', false ],
            'string "true"' => [ 'true', false ],
            'null'          => [ null, false ],
        ];
    }

    // --- New session ID at login and after the second factor (GHSA-g8c6-3wxm-2hpj) ---

    /**
     * An Auth that notes when it would renew the session ID instead of renewing it, because these
     * tests cannot start PHP sessions. The renewal itself is covered by the end-to-end suite.
     */
    private function authNotingRenewals(bool $headersSent = false, bool $renewalFails = false) : Auth
    {
        return new class($this->module->APPTITLE, $headersSent, $renewalFails) extends Auth {
            /** @var array[] the session values at each renewal */
            public array $renewals = [];
            /** @var string|null name of the PHP session the test pretends is active */
            public ?string $activeSessionName = null;
            public string $activeSessionId = '';
            private bool $headersSent;
            private bool $renewalFails;

            public function __construct($title, bool $headersSent, bool $renewalFails)
            {
                parent::__construct($title);
                $this->headersSent  = $headersSent;
                $this->renewalFails = $renewalFails;
            }

            protected function headers_already_sent() : bool
            {
                return $this->headersSent;
            }

            protected function active_session_name() : ?string
            {
                return $this->activeSessionName;
            }

            protected function active_session_id() : string
            {
                return $this->activeSessionId;
            }

            protected function renew_session_id()
            {
                if ( $this->renewalFails ) {
                    throw new REDCapProException("Could not renew the REDCapPRO session ID");
                }
                $this->renewals[]      = $_SESSION;
                $this->activeSessionId = 'new-id-' . count($this->renewals);
            }
        };
    }

    public function testLoginRenewsTheSessionIdBeforeLoggingIn()
    {
        $_COOKIE['REDCapPRO_SESSID'] = 'id-known-before-login';
        $auth                        = $this->authNotingRenewals();

        $auth->set_login_values($this->participantRow());

        $this->assertCount(1, $auth->renewals);
        $this->assertArrayNotHasKey('REDCapPRO_loggedin', $auth->renewals[0], 'renewed before logging in');
        $this->assertTrue($auth->is_logged_in());
    }

    public function testPassingTheSecondFactorRenewsTheSessionIdBeforeRecordingIt()
    {
        $_COOKIE['REDCapPRO_SESSID'] = 'id-known-before-login';
        $auth                        = $this->authNotingRenewals();

        $auth->set_mfa_verified(Auth::MFA_METHOD_AUTHENTICATOR_APP);

        $this->assertCount(1, $auth->renewals);
        $this->assertArrayNotHasKey('REDCapPRO_mfa_verified_methods', $auth->renewals[0], 'renewed before recording the second factor');
        $this->assertTrue($auth->is_mfa_method_verified(Auth::MFA_METHOD_AUTHENTICATOR_APP));
    }

    public function testOnlyACorrectEmailCodeRenewsTheSessionId()
    {
        $_COOKIE['REDCapPRO_SESSID'] = 'id-known-before-login';
        $auth                        = $this->authNotingRenewals();
        $code                        = $auth->generate_email_mfa_code();

        $this->assertFalse($auth->check_email_mfa_code($this->differentCode($code)));
        $this->assertCount(0, $auth->renewals, 'wrong code');

        $this->assertTrue($auth->check_email_mfa_code($code));
        $this->assertCount(1, $auth->renewals, 'correct code');
    }

    public function testUnknownMfaMethodIsRefusedWithoutRenewingTheSessionId()
    {
        $_COOKIE['REDCapPRO_SESSID'] = 'id-known-before-login';
        $auth                        = $this->authNotingRenewals();

        try {
            $auth->set_mfa_verified('sms');
            $this->fail('An unknown MFA method should be refused');
        } catch ( REDCapProException $e ) {
            $this->assertCount(0, $auth->renewals);
        }
    }

    public function testParticipantIsNotLoggedInWhenTheSessionIdCannotBeRenewed()
    {
        $_COOKIE['REDCapPRO_SESSID'] = 'id-known-before-login';
        $auth                        = $this->authNotingRenewals(false, true);

        try {
            $auth->set_login_values($this->participantRow());
            $this->fail('The login should fail without a new session ID');
        } catch ( REDCapProException $e ) {
            $this->assertFalse($auth->is_logged_in());
            $this->assertArrayNotHasKey('username', $_SESSION);
        }
    }

    public function testSecondFactorIsNotRecordedWhenTheSessionIdCannotBeRenewed()
    {
        $_COOKIE['REDCapPRO_SESSID'] = 'id-known-before-login';
        $auth                        = $this->authNotingRenewals(false, true);

        try {
            $auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);
            $this->fail('The second factor should not be recorded without a new session ID');
        } catch ( REDCapProException $e ) {
            $this->assertFalse($auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
        }
    }

    public function testSessionIdIsNotRenewedAfterOutputHasStarted()
    {
        // The new ID could not be sent in a cookie, so the login fails instead
        $_COOKIE['REDCapPRO_SESSID'] = 'id-known-before-login';
        $auth                        = $this->authNotingRenewals(true);

        try {
            $auth->set_login_values($this->participantRow());
            $this->fail('The login should fail once output has started');
        } catch ( REDCapProException $e ) {
            $this->assertCount(0, $auth->renewals);
            $this->assertFalse($auth->is_logged_in());
        }
    }

    public function testSessionIdIsRenewedOnceWhenLoginAndSecondFactorHappenInOneRequest()
    {
        // As on a password reset link, or the email code (which records the factor twice)
        $auth                    = $this->authNotingRenewals();
        $auth->activeSessionName = 'REDCapPRO_SESSID';
        $auth->activeSessionId   = 'id-known-before-login';

        $auth->set_login_values($this->participantRow());
        $auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);
        $auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);

        $this->assertCount(1, $auth->renewals, 'the new ID is known only to this browser');
        $this->assertTrue($auth->is_logged_in());
        $this->assertTrue($auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
    }

    public function testParticipantIsNotLoggedInWhenAnotherSessionIsActive()
    {
        // The login values would go to REDCap's survey session instead of the REDCapPRO session
        $auth                    = $this->authNotingRenewals();
        $auth->activeSessionName = 'survey';
        $auth->activeSessionId   = 'redcap-survey-session-id';

        try {
            $auth->set_login_values($this->participantRow());
            $this->fail('The login should fail when the REDCapPRO session is not the active session');
        } catch ( REDCapProException $e ) {
            $this->assertCount(0, $auth->renewals);
            $this->assertFalse($auth->is_logged_in());
        }
    }

    public function testWithoutARedcapProSessionThereIsNoSessionIdToRenew()
    {
        $auth = $this->authNotingRenewals(true);

        $auth->set_login_values($this->participantRow());
        $auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);

        $this->assertCount(0, $auth->renewals);
        $this->assertTrue($auth->is_logged_in());
        $this->assertTrue($auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
    }

    // --- Survey URL, hash and link state ---

    public function testNoSurveyUrlIsSetOnAnEmptySession()
    {
        $this->assertFalse($this->auth->is_survey_url_set());
        $this->assertNull($this->auth->get_survey_url());
        $this->assertNull($this->auth->get_survey_hash());
    }

    public function testSetSurveyUrlStoresTheUrlAndItsHash()
    {
        $url = 'https://redcap.example.org/surveys/?s=ABCD1234EF';

        $this->auth->set_survey_url($url);

        $this->assertTrue($this->auth->is_survey_url_set());
        $this->assertSame($url, $this->auth->get_survey_url());
        $this->assertSame('ABCD1234EF', $this->auth->get_survey_hash());
    }

    public function testSurveyHashIsFoundAmongOtherQueryParameters()
    {
        $this->auth->set_survey_url('https://redcap.example.org/surveys/?__return=1&s=HASH42&lang=en');

        $this->assertSame('HASH42', $this->auth->get_survey_hash());
    }

    public function testSurveyUrlWithoutAHashKeepsTheHashOfTheEarlierUrl()
    {
        $queueUrl = 'https://redcap.example.org/surveys/?sq=QUEUEHASH';
        $this->auth->set_survey_url('https://redcap.example.org/surveys/?s=FIRSTHASH');

        $this->auth->set_survey_url($queueUrl);

        $this->assertSame($queueUrl, $this->auth->get_survey_url());
        $this->assertSame('FIRSTHASH', $this->auth->get_survey_hash());
    }

    public function testSetSurveyHashIgnoresAnEmptyHash()
    {
        $this->auth->set_survey_hash('KEEPME');

        $this->auth->set_survey_hash('');

        $this->assertSame('KEEPME', $this->auth->get_survey_hash());
    }

    public function testSurveyLinkIsActiveOnlyBetweenActivationAndDeactivation()
    {
        $this->assertFalse($this->auth->is_survey_link_active());

        $this->auth->set_survey_active_state(true);
        $this->assertTrue($this->auth->is_survey_link_active());

        $this->auth->deactivate_survey_link();
        $this->assertFalse($this->auth->is_survey_link_active());
    }

    public function testSettingTheSurveyActiveStateToFalseDeactivatesTheLink()
    {
        $this->auth->set_survey_active_state(true);

        $this->auth->set_survey_active_state(false);

        $this->assertFalse($this->auth->is_survey_link_active());
    }

    public function testRedcapProjectIdAndDataAccessGroupAreKeptInTheSession()
    {
        $this->assertNull($this->auth->get_redcap_project_id());
        $this->assertNull($this->auth->get_data_access_group_id());

        $this->auth->set_redcap_project_id(37);
        $this->auth->set_data_access_group_id(5);

        $this->assertSame(37, $this->auth->get_redcap_project_id());
        $this->assertSame(5, $this->auth->get_data_access_group_id());
    }

    // --- REDCap's own sessions ---

    /**
     * @dataProvider sessionNameProvider
     */
    public function testIsRedcapSurveySessionName($name, bool $expected)
    {
        $this->assertSame($expected, Auth::is_redcap_survey_session_name($name));
    }

    public function sessionNameProvider() : array
    {
        return [
            'name used before REDCap 15.5.1' => [ 'survey', true ],
            'prefixed survey session'        => [ \Session::cookie_name_survey_prefix . 'abc1234', true ],
            'the prefix on its own'          => [ \Session::cookie_name_survey_prefix, true ],
            'REDCapPRO session'              => [ 'REDCapPRO_SESSID', false ],
            'PHP default'                    => [ 'PHPSESSID', false ],
            'REDCap user session'            => [ 'redcap_session_abc1234', false ],
            'prefix not at the start'        => [ 'x' . \Session::cookie_name_survey_prefix . 'abc', false ],
            'upper case'                     => [ 'SURVEY', false ],
            'empty string'                   => [ '', false ],
        ];
    }

    public function testRedcapSurveySessionCookieNameIsRecognisedAsASurveySession()
    {
        $surveyCookie = $this->auth->get_redcap_session_cookie_name(true);
        $userCookie   = $this->auth->get_redcap_session_cookie_name();

        $this->assertNotSame($surveyCookie, $userCookie);
        $this->assertTrue(Auth::is_redcap_survey_session_name($surveyCookie));
        $this->assertFalse(Auth::is_redcap_survey_session_name($userCookie));
    }

    public function testRedcapSessionIdComesFromRedcapsCookies()
    {
        $_COOKIE[$this->auth->get_redcap_session_cookie_name()]     = 'user-session-id';
        $_COOKIE[$this->auth->get_redcap_session_cookie_name(true)] = 'survey-session-id';

        $this->assertSame('user-session-id', $this->auth->get_redcap_session_id());
        $this->assertSame('survey-session-id', $this->auth->get_redcap_session_id(true));
    }

    public function testSurveySessionIdNotedOnTheSurveyPageWinsOverTheCookie()
    {
        $_COOKIE[$this->auth->get_redcap_session_cookie_name()]     = 'user-session-id';
        $_COOKIE[$this->auth->get_redcap_session_cookie_name(true)] = 'survey-session-id';
        $_SESSION['REDCapPRO_redcap_survey_session_id']             = 'noted-session-id';

        $this->assertSame('noted-session-id', $this->auth->get_redcap_session_id(true));
        $this->assertSame('user-session-id', $this->auth->get_redcap_session_id());
    }

    public function testRedcapSessionIdIsNullWithoutCookies()
    {
        $this->assertNull($this->auth->get_redcap_session_id());
        $this->assertNull($this->auth->get_redcap_session_id(true));
    }

    // --- MFA verification state ---

    public function testMfaIsNotVerifiedOnAnEmptySession()
    {
        $this->assertFalse($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
        $this->assertFalse($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_AUTHENTICATOR_APP));
        $this->assertFalse($this->auth->is_mfa_verified_for_project($this->mfaProject(true), new ProjectSettings($this->module)));
    }

    public function testMfaVerificationIsKeptPerMethodAndCanBeCleared()
    {
        $this->auth->set_mfa_verified(Auth::MFA_METHOD_AUTHENTICATOR_APP);
        $this->assertTrue($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_AUTHENTICATOR_APP));
        $this->assertFalse($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));

        $this->auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);
        $this->assertTrue($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
        $this->assertTrue($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_AUTHENTICATOR_APP));

        $this->auth->clear_mfa_verification();
        $this->assertFalse($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
        $this->assertFalse($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_AUTHENTICATOR_APP));
    }

    public function testUnknownMfaMethodIsRefused()
    {
        $this->expectException(REDCapProException::class);
        $this->auth->set_mfa_verified('sms');
    }

    /** A project with MFA on, with or without authenticator apps (GHSA-7w53-j8g4-595v) */
    private function mfaProject(bool $authenticatorApp) : int
    {
        $pid = $this->createRedcapProject();
        $this->module->setSystemSetting('mfa-system', true);
        $this->module->setSystemSetting('mfa-authenticator-app-system', true);
        $this->module->setProjectSetting('mfa', true, $pid);
        $this->module->setProjectSetting('mfa-authenticator-app', $authenticatorApp, $pid);
        return $pid;
    }

    public function testEmailCodeCountsInEveryMfaProject()
    {
        $settings = new ProjectSettings($this->module);
        $this->auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);

        $this->assertTrue($this->auth->is_mfa_verified_for_project($this->mfaProject(true), $settings));
        $this->assertTrue($this->auth->is_mfa_verified_for_project($this->mfaProject(false), $settings));
    }

    public function testAuthenticatorAppCodeCountsOnlyInProjectsThatAllowAuthenticatorApps()
    {
        $settings  = new ProjectSettings($this->module);
        $withApp   = $this->mfaProject(true);
        $emailOnly = $this->mfaProject(false);
        $this->auth->set_mfa_verified(Auth::MFA_METHOD_AUTHENTICATOR_APP);

        $this->assertTrue($this->auth->is_mfa_verified_for_project($withApp, $settings));
        $this->assertFalse($this->auth->is_mfa_verified_for_project($emailOnly, $settings));

        // Read on every check: switching authenticator apps off takes effect in a running session
        $this->module->setProjectSetting('mfa-authenticator-app', false, $withApp);
        $this->assertFalse($this->auth->is_mfa_verified_for_project($withApp, $settings));
        $this->module->setProjectSetting('mfa-authenticator-app', true, $withApp);
        $this->module->setSystemSetting('mfa-authenticator-app-system', false);
        $this->assertFalse($this->auth->is_mfa_verified_for_project($withApp, $settings));
    }

    public function testMfaVerificationCanBeReadFromOtherSessionValues()
    {
        $settings = new ProjectSettings($this->module);
        $pid      = $this->mfaProject(false);
        $this->auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);
        $verified = $_SESSION;
        $_SESSION = [];

        $this->assertTrue($this->auth->is_mfa_verified_for_project($pid, $settings, $verified));
        $this->assertFalse($this->auth->is_mfa_verified_for_project($pid, $settings));
        $this->assertFalse($this->auth->is_mfa_verified_for_project($pid, $settings, []));
    }

    /**
     * @dataProvider malformedVerificationProvider
     */
    public function testMalformedMfaVerificationValuesDoNotCount(array $session)
    {
        $this->assertFalse($this->auth->is_mfa_verified_for_project($this->mfaProject(true), new ProjectSettings($this->module), $session));
    }

    public static function malformedVerificationProvider() : array
    {
        return [
            // The single flag sessions had before GHSA-7w53-j8g4-595v: such sessions are asked again
            'old session-wide flag' => [ [ 'REDCapPRO_mfa_code_verified' => true ] ],
            'not an array'          => [ [ 'REDCapPRO_mfa_verified_methods' => true ] ],
            'method as a value'     => [ [ 'REDCapPRO_mfa_verified_methods' => [ 'email' ] ] ],
            'one, not true'         => [ [ 'REDCapPRO_mfa_verified_methods' => [ 'email' => 1, 'authenticator-app' => 1 ] ] ],
        ];
    }

    public function testLoggingInAsAnotherParticipantDropsTheSecondFactor()
    {
        $this->auth->set_login_values($this->participantRow());
        $this->auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);
        $code = $this->auth->generate_email_mfa_code();

        // The same participant again (as reset-password.php does after the new password is saved)
        $this->auth->set_login_values($this->participantRow());
        $this->assertTrue($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
        $this->assertSame($code, $this->auth->get_email_mfa_code());

        $this->auth->set_login_values($this->participantRow([ 'log_id' => '4712', 'rcpro_username' => '123-45-679' ]));
        $this->assertFalse($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
        $this->assertArrayNotHasKey('REDCapPRO_email_mfa_code', $_SESSION);
    }

    // --- E-mail MFA code ---

    public function testGeneratedEmailCodeHasSixDigitsAndIsRemembered()
    {
        $before = time();
        $code   = $this->auth->generate_email_mfa_code();

        $this->assertIsInt($code);
        $this->assertGreaterThanOrEqual(100000, $code);
        $this->assertLessThanOrEqual(999999, $code);
        $this->assertSame($code, $this->auth->get_email_mfa_code());
        $this->assertGreaterThanOrEqual($before, $this->auth->get_email_mfa_code_time());
        $this->assertLessThanOrEqual(time(), $this->auth->get_email_mfa_code_time());
    }

    public function testReadingTheEmailCodeCreatesOneWhenThereIsNone()
    {
        // mfa.php relies on this: it clears the code and reads it again to get a fresh one
        $code = $this->auth->get_email_mfa_code();

        $this->assertGreaterThanOrEqual(100000, $code);
        $this->assertSame($code, $this->auth->get_email_mfa_code());
        $this->assertNotNull($this->auth->get_email_mfa_code_time());
    }

    public function testClearingTheEmailCodeRemovesCodeAndTime()
    {
        $this->auth->generate_email_mfa_code();

        $this->auth->clear_email_mfa_code();

        $this->assertArrayNotHasKey('REDCapPRO_email_mfa_code', $_SESSION);
        $this->assertArrayNotHasKey('REDCapPRO_email_mfa_code_time', $_SESSION);
        $this->assertNull($this->auth->get_email_mfa_code_time());
    }

    public function testCorrectEmailCodeIsAcceptedAndMarksMfaAsVerified()
    {
        $code = $this->auth->generate_email_mfa_code();

        $this->assertTrue($this->auth->check_email_mfa_code($code));
        $this->assertTrue($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
    }

    public function testWrongEmailCodeIsRejectedAndTheRealCodeStaysValid()
    {
        $code = $this->auth->generate_email_mfa_code();

        $this->assertFalse($this->auth->check_email_mfa_code($this->differentCode($code)));
        $this->assertFalse($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
        $this->assertSame($code, $this->auth->get_email_mfa_code());
        $this->assertTrue($this->auth->check_email_mfa_code($code));
    }

    public function testEmailCodeCheckFailsWhenNoCodeWasGenerated()
    {
        // 0 is what mfa.php passes for input that is not a 6 to 8 digit number
        $this->assertFalse($this->auth->check_email_mfa_code(0));
        $this->assertFalse($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
    }

    public function testEmailCodeIsStillAcceptedAtExactlyItsLifetime()
    {
        do {
            $now  = time();
            $code = $this->auth->generate_email_mfa_code();
            $this->backdateEmailCode(self::EMAIL_CODE_LIFETIME_SECONDS, $now);
            $accepted = $this->auth->check_email_mfa_code($code);
            // Repeat if the clock moved to the next second in between: the code was then one second older
        } while ( time() !== $now );

        $this->assertTrue($accepted);
        $this->assertTrue($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
    }

    public function testEmailCodeIsRejectedOneSecondAfterItsLifetime()
    {
        $code = $this->auth->generate_email_mfa_code();
        $this->backdateEmailCode(self::EMAIL_CODE_LIFETIME_SECONDS + 1);

        $this->assertFalse($this->auth->check_email_mfa_code($code));
        $this->assertFalse($this->auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL));
    }

    public function testExpiredEmailCodeIsClearedSoThatANewOneIsIssued()
    {
        $this->auth->generate_email_mfa_code();
        $this->backdateEmailCode(self::EMAIL_CODE_LIFETIME_SECONDS + 1);

        $this->auth->check_email_mfa_code(0);

        $this->assertArrayNotHasKey('REDCapPRO_email_mfa_code', $_SESSION);
        $this->assertArrayNotHasKey('REDCapPRO_email_mfa_code_time', $_SESSION);
        $newCode = $this->auth->get_email_mfa_code();
        $this->assertTrue($this->auth->check_email_mfa_code($newCode));
    }

    public function testWrongEmailCodeDoesNotExtendTheLifetime()
    {
        $code = $this->auth->generate_email_mfa_code();
        $this->backdateEmailCode(self::EMAIL_CODE_LIFETIME_SECONDS - 100);
        $issuedAt = $this->auth->get_email_mfa_code_time();

        $this->auth->check_email_mfa_code($this->differentCode($code));

        $this->assertSame($issuedAt, $this->auth->get_email_mfa_code_time());
    }

    private function differentCode(int $code) : int
    {
        return $code === 999999 ? 100000 : $code + 1;
    }

    private function backdateEmailCode(int $ageInSeconds, ?int $now = null) : void
    {
        $_SESSION['REDCapPRO_email_mfa_code_time'] = ($now ?? time()) - $ageInSeconds;
    }

    // --- Authenticator app (TOTP) ---

    public function testTotpSecretIsSixteenBase32Characters()
    {
        $secret = $this->auth->create_totp_mfa_secret();

        $this->assertMatchesRegularExpression('/^[A-Z2-7]{16}$/', $secret);
        $this->assertNotSame($secret, $this->auth->create_totp_mfa_secret());
    }

    public function testTotpCodesOfTheCurrentAndTheTwoNeighbouringStepsAreAccepted()
    {
        $results = $this->checkTotpCodesAroundNow([ -2, -1, 0, 1, 2 ]);

        $this->assertSame(
            [ -2 => true, -1 => true, 0 => true, 1 => true, 2 => true ],
            $results,
            'Codes up to two 30-second steps away from now should be accepted'
        );
    }

    public function testTotpCodesMoreThanTwoStepsAwayAreRejected()
    {
        $results = $this->checkTotpCodesAroundNow([ -20, -4, -3, 3, 4, 20 ]);

        $this->assertSame(
            [ -20 => false, -4 => false, -3 => false, 3 => false, 4 => false, 20 => false ],
            $results,
            'Codes three or more 30-second steps away from now should be rejected'
        );
    }

    public function testTotpCodeOfAnotherSecretIsRejected()
    {
        $ga = new \GoogleAuthenticator();
        do {
            $step        = $this->currentTotpStep();
            $secret      = $this->auth->create_totp_mfa_secret();
            $otherSecret = $this->auth->create_totp_mfa_secret();
            $otherCode   = $ga->getCode($otherSecret, $step);
            // Two secrets can share a code by chance: only use a pair that does not
            $collides = in_array($otherCode, $this->totpCodes($secret, $step, range(-2, 2)), true);
            $accepted = $this->auth->check_totp_mfa_code($otherCode, $secret);
        } while ( $collides || $this->currentTotpStep() !== $step );

        $this->assertFalse($accepted);
    }

    /**
     * @dataProvider malformedTotpCodeProvider
     */
    public function testMalformedTotpCodesAreRejected(callable $mangle)
    {
        do {
            $step     = $this->currentTotpStep();
            $secret   = $this->auth->create_totp_mfa_secret();
            $code     = (new \GoogleAuthenticator())->getCode($secret, $step);
            $valid    = $this->auth->check_totp_mfa_code($code, $secret);
            $accepted = $this->auth->check_totp_mfa_code($mangle($code), $secret);
        } while ( $this->currentTotpStep() !== $step );

        $this->assertTrue($valid, 'The unmodified code should be accepted');
        $this->assertFalse($accepted);
    }

    public function malformedTotpCodeProvider() : array
    {
        // mfa.php strips spaces and dashes before it calls check_totp_mfa_code(); the method itself is exact
        return [
            'empty string'            => [ fn(string $code) => '' ],
            'letters'                 => [ fn(string $code) => 'abcdef' ],
            'first five digits'       => [ fn(string $code) => substr($code, 0, 5) ],
            'a seventh digit'         => [ fn(string $code) => $code . '0' ],
            'leading zero added'      => [ fn(string $code) => '0' . $code ],
            'leading space'           => [ fn(string $code) => ' ' . $code ],
            'trailing newline'        => [ fn(string $code) => $code . "\n" ],
            'grouped as 123 456'      => [ fn(string $code) => substr($code, 0, 3) . ' ' . substr($code, 3) ],
            'the code repeated twice' => [ fn(string $code) => $code . $code ],
        ];
    }

    public function testTotpCodeWithLeadingZerosIsOnlyAcceptedWithItsZeros()
    {
        do {
            $step = $this->currentTotpStep();
            do {
                $secret = $this->auth->create_totp_mfa_secret();
                $code   = (new \GoogleAuthenticator())->getCode($secret, $step);
            } while ( $code[0] !== '0' );
            $acceptedWithZeros    = $this->auth->check_totp_mfa_code($code, $secret);
            $acceptedWithoutZeros = $this->auth->check_totp_mfa_code(ltrim($code, '0'), $secret);
        } while ( $this->currentTotpStep() !== $step );

        $this->assertTrue($acceptedWithZeros);
        $this->assertFalse($acceptedWithoutZeros);
    }

    public function testOtpauthUriNamesIssuerAccountAndSecret()
    {
        $issuer = 'REDCapPRO (' . SERVER_NAME . ')';

        $otpauth = $this->auth->create_totp_mfa_otpauth('123-45-678', 'JBSWY3DPEHPK3PXP');

        $this->assertSame(
            'otpauth://totp/' . $issuer . ':123-45-678?secret=JBSWY3DPEHPK3PXP&issuer=' . $issuer,
            urldecode($otpauth)
        );
    }

    public function testOtpauthUriIsReturnedUrlEncoded()
    {
        $otpauth = $this->auth->create_totp_mfa_otpauth('123-45-678', 'JBSWY3DPEHPK3PXP');

        $this->assertStringStartsWith('otpauth%3A%2F%2Ftotp%2FREDCapPRO', $otpauth);
        $this->assertSame($otpauth, urlencode(urldecode($otpauth)));
    }

    public function testSecretIsReadBackFromADecodedOtpauthUri()
    {
        $otpauth = urldecode($this->auth->create_totp_mfa_otpauth('123-45-678', 'JBSWY3DPEHPK3PXP'));

        $this->assertSame('JBSWY3DPEHPK3PXP', $this->auth->get_totp_mfa_secret_from_otpauth($otpauth));
    }

    /**
     * @dataProvider otpauthWithoutSecretProvider
     */
    public function testNoSecretIsReadFromAnOtpauthUriWithoutOne(string $otpauth)
    {
        $this->assertNull($this->auth->get_totp_mfa_secret_from_otpauth($otpauth));
    }

    public function otpauthWithoutSecretProvider() : array
    {
        return [
            'empty string'         => [ '' ],
            'no query string'      => [ 'otpauth://totp/REDCapPRO:123-45-678' ],
            'still url-encoded'    => [ 'otpauth%3A%2F%2Ftotp%2FREDCapPRO%3A123-45-678%3Fsecret%3DJBSWY3DPEHPK3PXP' ],
            'query without secret' => [ 'otpauth://totp/REDCapPRO:123-45-678?issuer=REDCapPRO' ],
        ];
    }

    public function testQrCodeUrlCarriesTheOtpauthUriToTheQrCodePage()
    {
        $otpauth = $this->auth->create_totp_mfa_otpauth('123-45-678', 'JBSWY3DPEHPK3PXP');

        $url = $this->auth->get_totp_mfa_qr_url($otpauth, $this->module);

        parse_str(parse_url($url, PHP_URL_QUERY), $query);
        $this->assertSame('redcap_pro', $query['prefix']);
        $this->assertSame('src/generate_qr_code', $query['page']);
        $this->assertArrayHasKey('NOAUTH', $query);
        // generate_qr_code.php compares the secret in this parameter with the participant's secret
        $this->assertSame('JBSWY3DPEHPK3PXP', $this->auth->get_totp_mfa_secret_from_otpauth($query['otpauth']));
    }

    private function currentTotpStep() : int
    {
        return intdiv(time(), self::TOTP_STEP_SECONDS);
    }

    /**
     * @param int[] $offsets steps relative to $step
     * @return array<int, string> offset => code
     */
    private function totpCodes(string $secret, int $step, array $offsets) : array
    {
        $ga    = new \GoogleAuthenticator();
        $codes = [];
        foreach ( $offsets as $offset ) {
            $codes[$offset] = $ga->getCode($secret, $step + $offset);
        }
        return $codes;
    }

    /**
     * Checks the codes of the time steps at the given offsets from the current one.
     *
     * Codes are six digits, so a code far from now can equal one near now by chance, and the
     * clock can move to the next step while the codes are being checked. Either would make
     * the result meaningless, so the check is repeated with a new secret until neither happened.
     *
     * @param int[] $offsets steps relative to now
     * @return array<int, bool> offset => whether the code was accepted
     */
    private function checkTotpCodesAroundNow(array $offsets) : array
    {
        do {
            $step     = $this->currentTotpStep();
            $secret   = $this->auth->create_totp_mfa_secret();
            $codes    = $this->totpCodes($secret, $step, array_unique(array_merge($offsets, range(-2, 2))));
            $distinct = count(array_unique($codes)) === count($codes);
            $results  = [];
            foreach ( $offsets as $offset ) {
                $results[$offset] = $this->auth->check_totp_mfa_code($codes[$offset], $secret);
            }
        } while ( !$distinct || $this->currentTotpStep() !== $step );

        return $results;
    }
}
