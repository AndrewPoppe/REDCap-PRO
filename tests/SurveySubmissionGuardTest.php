<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * Which REDCapPRO sessions may submit a project's surveys (GHSA-p8qr-xqwp-5fjp), and which
 * requests count as survey submissions.
 */
class SurveySubmissionGuardTest extends RedcapProTestCase
{
    private int $pid;
    private SurveySubmissionGuard $guard;
    private array $participant;

    public function setUp() : void
    {
        parent::setUp();
        $this->pid         = $this->createRedcapProject();
        $this->guard       = new SurveySubmissionGuard($this->module, $this->pid);
        $this->participant = $this->createParticipant();
        $this->enrollParticipant($this->participant['id'], $this->pid);
    }

    /**
     * The values Auth::set_login_values() and the MFA page write to a REDCapPRO session
     */
    private function session(array $overrides = []) : array
    {
        return array_merge([
            'username'                   => $this->participant['username'],
            'REDCapPRO_participant_id'   => $this->participant['id'],
            'REDCapPRO_username'         => $this->participant['username'],
            'REDCapPRO_loggedin'         => true,
        ], $overrides);
    }

    private function turnOnMfa() : void
    {
        $this->module->setSystemSetting('mfa-system', true);
        $this->module->setProjectSetting('mfa', true, $this->pid);
    }

    // --- getParticipantFromSession() ---

    public function testLoggedInEnrolledParticipantMaySubmit()
    {
        $this->assertSame($this->participant['username'], $this->guard->getParticipantFromSession($this->session()));
    }

    public function testEmptySessionMayNotSubmit()
    {
        $this->assertNull($this->guard->getParticipantFromSession([]));
    }

    /**
     * @dataProvider notLoggedInProvider
     */
    public function testSessionThatIsNotLoggedInMayNotSubmit($loggedIn)
    {
        $this->assertNull($this->guard->getParticipantFromSession($this->session([ 'REDCapPRO_loggedin' => $loggedIn ])));
    }

    public static function notLoggedInProvider() : array
    {
        return [
            'false'           => [ false ],
            'missing'         => [ null ],
            'the string true' => [ 'true' ],
            'one'             => [ 1 ],
        ];
    }

    public function testSessionWithoutUsernameMayNotSubmit()
    {
        $session = $this->session();
        unset($session['REDCapPRO_username']);
        $this->assertNull($this->guard->getParticipantFromSession($session));
    }

    public function testSessionOfSomeoneWhoIsNotAParticipantMayNotSubmit()
    {
        $this->assertNull($this->guard->getParticipantFromSession($this->session([ 'REDCapPRO_username' => 'not-a-participant' ])));
    }

    public function testParticipantNotEnrolledInThisProjectMayNotSubmit()
    {
        $other = $this->createParticipant();
        $this->enrollParticipant($other['id'], $this->createRedcapProject());
        $this->assertNull($this->guard->getParticipantFromSession($this->session([ 'REDCapPRO_username' => $other['username'] ])));
    }

    public function testDisenrolledParticipantMayNotSubmit()
    {
        $projectHelper = new ProjectHelper($this->module);
        $rcproProject  = (int) $projectHelper->getProjectIdFromPID($this->pid);
        $projectHelper->disenrollParticipant($this->participant['id'], $rcproProject, $this->participant['username']);
        $this->assertNull($this->guard->getParticipantFromSession($this->session()));
    }

    public function testProjectThatIsNotAREDCapProProjectAcceptsNoSubmission()
    {
        $guard = new SurveySubmissionGuard($this->module, $this->createRedcapProject());
        $this->assertNull($guard->getParticipantFromSession($this->session()));
    }

    public function testWithMfaOnlyAParticipantPastTheSecondStepMaySubmit()
    {
        $this->turnOnMfa();
        $this->assertNull($this->guard->getParticipantFromSession($this->session()), 'password only');
        $this->assertNull($this->guard->getParticipantFromSession($this->session([ 'REDCapPRO_mfa_code_verified' => false ])), 'code not yet entered');
        $this->assertSame(
            $this->participant['username'],
            $this->guard->getParticipantFromSession($this->session([ 'REDCapPRO_mfa_code_verified' => true ]))
        );
    }

    public function testMfaIsNotNeededWhenOnlyTheProjectSettingIsOn()
    {
        $this->module->setProjectSetting('mfa', true, $this->pid);
        $this->assertSame($this->participant['username'], $this->guard->getParticipantFromSession($this->session()));
    }

    public function testDeactivatedParticipantMayStillSubmitInAProjectTheyAreEnrolledIn()
    {
        // The active flag lookup is scoped to the current project (issue #147)
        unset($_GET['pid']);
        (new ParticipantHelper($this->module))->deactivateParticipant($this->participant['id']);
        $this->assertFalse((new ParticipantHelper($this->module))->isParticipantActive($this->participant['id']));
        $this->assertSame($this->participant['username'], $this->guard->getParticipantFromSession($this->session()));
    }

    // --- checkSession(): the reason a submission is refused ---

    private function status(array $session) : string
    {
        return $this->guard->checkSession($session)['status'];
    }

    private function allowAutoEnrollment(int $pid) : void
    {
        $this->module->setSystemSetting('allow-self-registration-system', true);
        $this->module->setSystemSetting('allow-auto-enroll-upon-self-registration-system', true);
        $this->module->setProjectSetting('allow-self-registration', true, $pid);
        $this->module->setProjectSetting('auto-enroll-upon-self-registration', true, $pid);
    }

    public function testStatusOfAnAllowedSessionNamesTheParticipant()
    {
        $this->assertSame(
            [ 'status' => SurveySubmissionGuard::ALLOWED, 'username' => $this->participant['username'], 'rcpro_participant_id' => $this->participant['id'], 'needs_enrollment' => false ],
            $this->guard->checkSession($this->session())
        );
    }

    public function testSessionThatIsNotLoggedInIsRefusedAsNotLoggedIn()
    {
        $this->assertSame(SurveySubmissionGuard::NOT_LOGGED_IN, $this->status([]));
        $this->assertSame(SurveySubmissionGuard::NOT_LOGGED_IN, $this->status($this->session([ 'REDCapPRO_loggedin' => false ])));
        $this->assertSame(SurveySubmissionGuard::NOT_LOGGED_IN, $this->status($this->session([ 'REDCapPRO_username' => 'not-a-participant' ])));
    }

    public function testPasswordOnlySessionInAnMfaProjectIsRefusedAsMfaPending()
    {
        $this->turnOnMfa();
        $this->assertSame(SurveySubmissionGuard::MFA_PENDING, $this->status($this->session()));
    }

    public function testParticipantOfAnotherProjectIsRefusedAsNotEnrolled()
    {
        $guard = new SurveySubmissionGuard($this->module, $this->createRedcapProject());
        $this->assertSame(SurveySubmissionGuard::NOT_ENROLLED, $guard->checkSession($this->session())['status']);
    }

    public function testParticipantWhoWouldBeEnrolledAutomaticallyMaySubmitOnceEnrolled()
    {
        // redcap_survey_page_top enrolls such a participant on the survey page, which may come after
        // a form shown before it (e.g. REDCap's CAPTCHA)
        $pid = $this->createRedcapProject();
        $this->allowAutoEnrollment($pid);
        $guard  = new SurveySubmissionGuard($this->module, $pid);
        $result = $guard->checkSession($this->session());
        $this->assertSame(SurveySubmissionGuard::ALLOWED, $result['status']);
        $this->assertTrue($result['needs_enrollment']);

        $_GET['s'] = 'unittesthash';
        $result    = $guard->enroll($result);

        $this->assertSame(SurveySubmissionGuard::ALLOWED, $result['status']);
        $this->assertFalse($result['needs_enrollment']);
        $projectHelper = new ProjectHelper($this->module);
        $this->assertTrue((new ParticipantHelper($this->module))->enrolledInProject(
            $this->participant['id'],
            (int) $projectHelper->getProjectIdFromPID($pid)
        ));
        $this->assertFalse($guard->checkSession($this->session())['needs_enrollment'], 'enrolled now');
    }

    public function testEnrolledParticipantNeedsNoEnrollment()
    {
        $this->assertFalse($this->guard->checkSession($this->session())['needs_enrollment']);
    }

    public function testAutoEnrollmentNeedsBothTheSystemAndTheProjectSettings()
    {
        $pid = $this->createRedcapProject();
        $this->allowAutoEnrollment($pid);
        $this->module->setSystemSetting('allow-auto-enroll-upon-self-registration-system', false);
        $guard = new SurveySubmissionGuard($this->module, $pid);
        $this->assertSame(SurveySubmissionGuard::NOT_ENROLLED, $guard->checkSession($this->session())['status']);
    }

    public function testDeactivatedParticipantIsNotTreatedAsEnrolledAutomatically()
    {
        $pid = $this->createRedcapProject();
        $this->allowAutoEnrollment($pid);
        unset($_GET['pid']);
        (new ParticipantHelper($this->module))->deactivateParticipant($this->participant['id']);
        $guard = new SurveySubmissionGuard($this->module, $pid);
        $this->assertSame(SurveySubmissionGuard::NOT_ENROLLED, $guard->checkSession($this->session())['status']);
    }

    // --- check(): reading the session of this browser ---

    public function testBrowserWithoutAREDCapProSessionCookieMayNotSubmit()
    {
        unset($_COOKIE['REDCapPRO_SESSID']);
        $this->assertSame(SurveySubmissionGuard::NOT_LOGGED_IN, $this->guard->check()['status']);
    }

    public function testBrowserWithAnUnknownSessionCookieMayNotSubmit()
    {
        $_COOKIE['REDCapPRO_SESSID'] = 'unknownsession' . bin2hex(random_bytes(8));
        try {
            $this->assertSame(SurveySubmissionGuard::NOT_LOGGED_IN, $this->guard->check()['status']);
        } finally {
            unset($_COOKIE['REDCapPRO_SESSID']);
        }
    }

    public function testSessionIsReadFromTheSessionTable()
    {
        $sessionId = bin2hex(random_bytes(16));
        $data      = 'REDCapPRO_loggedin|' . serialize(true)
            . 'REDCapPRO_username|' . serialize($this->participant['username']);
        $this->module->query(
            'INSERT INTO redcap_sessions (session_id, session_data, session_expiration) VALUES (?, ?, ?)',
            [ $sessionId, $data, date('Y-m-d H:i:s', time() + 3600) ]
        );
        $_COOKIE['REDCapPRO_SESSID'] = $sessionId;
        try {
            $this->assertSame(SurveySubmissionGuard::ALLOWED, $this->guard->check()['status']);
        } finally {
            unset($_COOKIE['REDCapPRO_SESSID']);
        }
    }

    public function testExpiredSessionMayNotSubmit()
    {
        $sessionId = bin2hex(random_bytes(16));
        $data      = 'REDCapPRO_loggedin|' . serialize(true)
            . 'REDCapPRO_username|' . serialize($this->participant['username']);
        $this->module->query(
            'INSERT INTO redcap_sessions (session_id, session_data, session_expiration) VALUES (?, ?, ?)',
            [ $sessionId, $data, date('Y-m-d H:i:s', time() - 60) ]
        );
        $_COOKIE['REDCapPRO_SESSID'] = $sessionId;
        try {
            $this->assertSame(SurveySubmissionGuard::NOT_LOGGED_IN, $this->guard->check()['status']);
        } finally {
            unset($_COOKIE['REDCapPRO_SESSID']);
        }
    }

    // --- isSurveySubmission() ---

    public function testRequestsOutsideTheSurveyPageAreNotSubmissions()
    {
        if ( defined('PAGE') && PAGE === 'surveys/index.php' ) {
            $this->markTestSkipped('PAGE is the survey page in this test run.');
        }
        $_SERVER['REQUEST_METHOD'] = 'POST';
        $_GET['s']                 = 'abcdefghij';
        $this->assertFalse(SurveySubmissionGuard::isSurveySubmission($this->pid));
    }
}
