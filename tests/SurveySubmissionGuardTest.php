<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * Which REDCapPRO sessions may submit a project's surveys (GHSA-p8qr-xqwp-5fjp) or see a record's
 * survey queue (GHSA-p2h9-f9p5-h65p), and which requests count as survey submissions.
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

    public function tearDown() : void
    {
        // Set by useSession()
        unset($_COOKIE['REDCapPRO_SESSID']);
        parent::tearDown();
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
        $this->assertNull($this->guard->getParticipantFromSession($this->session([ 'REDCapPRO_mfa_verified_methods' => [] ])), 'code not yet entered');
        $this->assertSame(
            $this->participant['username'],
            $this->guard->getParticipantFromSession($this->session([ 'REDCapPRO_mfa_verified_methods' => [ 'email' => true ] ]))
        );
    }

    public function testSessionFlagFromBeforeMfaMethodsWereRecordedDoesNotCount()
    {
        $this->turnOnMfa();
        $this->assertNull($this->guard->getParticipantFromSession($this->session([ 'REDCapPRO_mfa_code_verified' => true ])));
    }

    public function testAuthenticatorAppCodeCountsOnlyWhereTheProjectAllowsAuthenticatorApps()
    {
        // GHSA-7w53-j8g4-595v: a code from an app must not open a project that asks for the email code
        $this->turnOnMfa();
        $session = $this->session([ 'REDCapPRO_mfa_verified_methods' => [ 'authenticator-app' => true ] ]);
        $this->assertSame(SurveySubmissionGuard::MFA_PENDING, $this->status($session), 'email-only project');

        $this->module->setSystemSetting('mfa-authenticator-app-system', true);
        $this->assertSame(SurveySubmissionGuard::MFA_PENDING, $this->status($session), 'not allowed in the project');

        $this->module->setProjectSetting('mfa-authenticator-app', true, $this->pid);
        $this->assertSame(SurveySubmissionGuard::ALLOWED, $this->status($session));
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
            [ 'status' => SurveySubmissionGuard::ALLOWED, 'username' => $this->participant['username'], 'rcpro_participant_id' => $this->participant['id'], 'needs_enrollment' => false, 'record_dag' => null ],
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

    // --- checkRecordDag(): the DAG of the record a submission is for ---

    /**
     * A guard for a new project with DAGs North and South, in which the participant is enrolled in $dag
     *
     * @return array{0: SurveySubmissionGuard, 1: int, 2: int} The guard, and the IDs of North and South
     */
    private function guardForProjectWithDags(?string $dag) : array
    {
        $pid   = $this->createRedcapProject();
        $north = $this->createDag($pid, 'Site North');
        $south = $this->createDag($pid, 'Site South');
        $this->enrollParticipant($this->participant['id'], $pid, $dag === 'north' ? $north : ($dag === 'south' ? $south : null));
        return [ new SurveySubmissionGuard($this->module, $pid), $north, $south ];
    }

    public function testSubmissionForARecordInTheParticipantsDagIsAllowed()
    {
        [ $guard, $north ] = $this->guardForProjectWithDags('north');
        $result = $guard->checkRecordDag($guard->checkSession($this->session()), [ (string) $north ]);
        $this->assertSame(SurveySubmissionGuard::ALLOWED, $result['status']);
        $this->assertSame($north, $result['record_dag']);
    }

    public function testSubmissionForARecordInAnotherDagIsRefused()
    {
        [ $guard, , $south ] = $this->guardForProjectWithDags('north');
        $result = $guard->checkRecordDag($guard->checkSession($this->session()), [ (string) $south ]);
        $this->assertSame(SurveySubmissionGuard::WRONG_DAG, $result['status']);
    }

    public function testParticipantWithoutADagMayNotSubmitForARecordInADag()
    {
        // As on the survey page (redcap_survey_page_top)
        [ $guard, $north ] = $this->guardForProjectWithDags(null);
        $result = $guard->checkRecordDag($guard->checkSession($this->session()), [ (string) $north ]);
        $this->assertSame(SurveySubmissionGuard::WRONG_DAG, $result['status']);
    }

    public function testSubmissionForANewRecordOrARecordWithoutADagIsAllowed()
    {
        [ $guard ] = $this->guardForProjectWithDags('north');
        $result = $guard->checkRecordDag($guard->checkSession($this->session()), []);
        $this->assertSame(SurveySubmissionGuard::ALLOWED, $result['status']);
        $this->assertNull($result['record_dag']);
    }

    public function testSubmissionPointingAtRecordsInTwoDagsIsRefused()
    {
        [ $guard, $north, $south ] = $this->guardForProjectWithDags('north');
        $result = $guard->checkRecordDag($guard->checkSession($this->session()), [ (string) $north, (string) $south ]);
        $this->assertSame(SurveySubmissionGuard::WRONG_DAG, $result['status']);
    }

    public function testParticipantEnrolledAutomaticallyGetsTheRecordsDag()
    {
        // As on the survey page, where redcap_survey_page_top enrolls with the record's DAG
        $pid   = $this->createRedcapProject();
        $north = $this->createDag($pid, 'Site North');
        $this->allowAutoEnrollment($pid);
        $guard  = new SurveySubmissionGuard($this->module, $pid);
        $result = $guard->checkRecordDag($guard->checkSession($this->session()), [ (string) $north ]);
        $this->assertSame(SurveySubmissionGuard::ALLOWED, $result['status']);
        $this->assertTrue($result['needs_enrollment']);

        $_GET['s'] = 'unittesthash';
        $result    = $guard->enroll($result);

        $this->assertSame(SurveySubmissionGuard::ALLOWED, $result['status']);
        $projectHelper = new ProjectHelper($this->module);
        $linkId        = $projectHelper->getLinkId($this->participant['id'], (int) $projectHelper->getProjectIdFromPID($pid));
        $this->assertSame((string) $north, (string) (new DAG($this->module))->getParticipantDag((int) $linkId));
    }

    public function testNoRecordIsFoundForASurveyHashThatDoesNotExist()
    {
        $_GET['s'] = 'nosuchsurveyhash';
        $this->assertSame([], $this->guard->getSubmittedRecords());
        $this->assertSame([], $this->guard->getSubmittedRecordDags());
    }

    // --- getSubmittedRecordDags(): which record REDCap would save the submission to ---

    /**
     * A project with one survey (form_1, on the first event) and two DAGs, built in the database
     *
     * @return array{pid: int, survey_id: int, event_id: int, public_hash: string, public_participant_id: int, north: int, south: int}
     */
    private function createSurveyProject() : array
    {
        $pid = $this->createRedcapProject();
        $this->module->query('INSERT INTO redcap_events_arms (project_id, arm_num, arm_name) VALUES (?, 1, ?)', [ $pid, 'Arm 1' ]);
        $armId = (int) db_insert_id();
        $this->module->query('INSERT INTO redcap_events_metadata (arm_id, day_offset, descrip) VALUES (?, 0, ?)', [ $armId, 'Event 1' ]);
        $eventId = (int) db_insert_id();
        foreach ( [ 'record_id' => 1, 'favorite_color' => 2, 'form_1_complete' => 3 ] as $field => $order ) {
            $this->module->query(
                'INSERT INTO redcap_metadata (project_id, field_name, form_name, form_menu_description, field_order, element_type, element_label)
                 VALUES (?, ?, ?, ?, ?, ?, ?)',
                [ $pid, $field, 'form_1', $order === 1 ? 'Form 1' : null, $order, $field === 'form_1_complete' ? 'select' : 'text', $field ]
            );
        }
        $this->module->query('INSERT INTO redcap_surveys (project_id, form_name, title) VALUES (?, ?, ?)', [ $pid, 'form_1', 'Form 1' ]);
        $surveyId = (int) db_insert_id();
        $publicHash = $this->surveyLink($surveyId, $eventId, null);
        return [
            'pid'                   => $pid,
            'survey_id'             => $surveyId,
            'event_id'              => $eventId,
            'public_hash'           => $publicHash,
            'public_participant_id' => (int) \Survey::getParticipantIdFromHash($publicHash),
            'north'                 => $this->createDag($pid, 'Site North'),
            'south'                 => $this->createDag($pid, 'Site South'),
        ];
    }

    /**
     * A survey link: public with a null e-mail address, participant-specific otherwise
     */
    private function surveyLink(int $surveyId, int $eventId, ?string $email) : string
    {
        $hash = 'ut' . bin2hex(random_bytes(4));
        $this->module->query(
            'INSERT INTO redcap_surveys_participants (survey_id, event_id, hash, participant_email) VALUES (?, ?, ?, ?)',
            [ $surveyId, $eventId, $hash, $email ]
        );
        return $hash;
    }

    /**
     * A record, in a DAG or not, with a response to form_1 through the given survey link
     *
     * @return int The response ID
     */
    private function recordWithResponse(array $survey, string $hash, string $record, ?int $dag) : int
    {
        $dataTable = \Records::getDataTable($survey['pid']);
        $this->module->query(
            "INSERT INTO $dataTable (project_id, event_id, record, field_name, value) VALUES (?, ?, ?, 'record_id', ?)",
            [ $survey['pid'], $survey['event_id'], $record, $record ]
        );
        if ( $dag !== null ) {
            $this->module->query(
                "INSERT INTO $dataTable (project_id, event_id, record, field_name, value) VALUES (?, ?, ?, '__GROUPID__', ?)",
                [ $survey['pid'], $survey['event_id'], $record, (string) $dag ]
            );
        }
        $this->module->query(
            'INSERT INTO redcap_surveys_response (participant_id, record, instance, first_submit_time) VALUES (?, ?, 1, NOW())',
            [ (int) \Survey::getParticipantIdFromHash($hash), $record ]
        );
        return (int) db_insert_id();
    }

    public function testPrivateLinkOfARecordGivesThatRecordsDag()
    {
        $survey = $this->createSurveyProject();
        $hash   = $this->surveyLink($survey['survey_id'], $survey['event_id'], '');
        $this->recordWithResponse($survey, $hash, 'r1', $survey['south']);
        $_GET['s'] = $hash;

        $guard = new SurveySubmissionGuard($this->module, $survey['pid']);
        $this->assertSame([ 'r1' ], $guard->getSubmittedRecords());
        $this->assertSame([ (string) $survey['south'] ], $guard->getSubmittedRecordDags());
    }

    public function testPrivateLinkOfARecordWithoutADagGivesNoDag()
    {
        $survey = $this->createSurveyProject();
        $hash   = $this->surveyLink($survey['survey_id'], $survey['event_id'], '');
        $this->recordWithResponse($survey, $hash, 'r1', null);
        $_GET['s'] = $hash;

        $this->assertSame([], (new SurveySubmissionGuard($this->module, $survey['pid']))->getSubmittedRecordDags());
    }

    public function testPublicLinkWithAResponseHashGivesTheDagOfThatResponsesRecord()
    {
        $survey = $this->createSurveyProject();
        $this->recordWithResponse($survey, $survey['public_hash'], 'r1', $survey['north']);
        $response = $this->recordWithResponse($survey, $survey['public_hash'], 'r2', $survey['south']);
        $_GET['s'] = $survey['public_hash'];
        $_POST['__response_hash__'] = \Survey::encryptResponseHash($response, $survey['public_participant_id']);

        $guard = new SurveySubmissionGuard($this->module, $survey['pid']);
        $this->assertSame([ 'r2' ], $guard->getSubmittedRecords());
        $this->assertSame([ (string) $survey['south'] ], $guard->getSubmittedRecordDags());
    }

    public function testPublicLinkWithoutAResponseHashIsForANewRecord()
    {
        // The public link's responses belong to many records, none of which this submission is for
        $survey = $this->createSurveyProject();
        $this->recordWithResponse($survey, $survey['public_hash'], 'r1', $survey['south']);
        $_GET['s'] = $survey['public_hash'];

        $this->assertSame([], (new SurveySubmissionGuard($this->module, $survey['pid']))->getSubmittedRecords());
    }

    public function testResponseHashMadeForAnotherLinkIsIgnored()
    {
        // REDCap does not accept it either (Survey::decryptResponseHash())
        $survey  = $this->createSurveyProject();
        $private = $this->surveyLink($survey['survey_id'], $survey['event_id'], '');
        $response = $this->recordWithResponse($survey, $private, 'r1', $survey['south']);
        $_GET['s'] = $survey['public_hash'];
        $_POST['__response_hash__'] = \Survey::encryptResponseHash($response, (int) \Survey::getParticipantIdFromHash($private));

        $this->assertSame([], (new SurveySubmissionGuard($this->module, $survey['pid']))->getSubmittedRecords());
    }

    public function testResponseHashInsideHeldBackAnswersIsUsedToo()
    {
        $survey   = $this->createSurveyProject();
        $response = $this->recordWithResponse($survey, $survey['public_hash'], 'r1', $survey['south']);
        $_GET['s'] = $survey['public_hash'];
        $_POST['__survey_admission_pending'] = [
            'submit-action'     => 'submit-btn-saverecord',
            '__response_hash__' => \Survey::encryptResponseHash($response, $survey['public_participant_id']),
        ];

        $this->assertSame([ (string) $survey['south'] ], (new SurveySubmissionGuard($this->module, $survey['pid']))->getSubmittedRecordDags());
    }

    public function testHeldBackAnswersThatAreNotASubmissionAreIgnored()
    {
        // REDCap ignores them too (Surveys/index.php)
        $survey   = $this->createSurveyProject();
        $response = $this->recordWithResponse($survey, $survey['public_hash'], 'r1', $survey['south']);
        $_GET['s'] = $survey['public_hash'];
        $_POST['__survey_admission_pending'] = [
            '__response_hash__' => \Survey::encryptResponseHash($response, $survey['public_participant_id']),
        ];

        $this->assertSame([], (new SurveySubmissionGuard($this->module, $survey['pid']))->getSubmittedRecords());
    }

    public function testSurveyLinkOfAnotherProjectGivesNoRecord()
    {
        $survey = $this->createSurveyProject();
        $hash   = $this->surveyLink($survey['survey_id'], $survey['event_id'], '');
        $this->recordWithResponse($survey, $hash, 'r1', $survey['south']);
        $_GET['s'] = $hash;

        $this->assertSame([], (new SurveySubmissionGuard($this->module, $this->pid))->getSubmittedRecords());
    }

    // --- The survey queue (GHSA-p2h9-f9p5-h65p) ---

    /**
     * A record of a survey project (see createSurveyProject()), in a DAG or not, with a survey queue hash
     *
     * @return string The survey queue hash
     */
    private function recordWithSurveyQueueHash(array $survey, string $record, ?int $dag) : string
    {
        $dataTable = \Records::getDataTable($survey['pid']);
        $this->module->query(
            "INSERT INTO $dataTable (project_id, event_id, record, field_name, value) VALUES (?, ?, ?, 'record_id', ?)",
            [ $survey['pid'], $survey['event_id'], $record, $record ]
        );
        if ( $dag !== null ) {
            $this->module->query(
                "INSERT INTO $dataTable (project_id, event_id, record, field_name, value) VALUES (?, ?, ?, '__GROUPID__', ?)",
                [ $survey['pid'], $survey['event_id'], $record, (string) $dag ]
            );
        }
        $hash = substr('q' . bin2hex(random_bytes(5)), 0, 10);
        $this->module->query(
            'INSERT INTO redcap_surveys_queue_hashes (project_id, record, hash) VALUES (?, ?, ?)',
            [ $survey['pid'], $record, $hash ]
        );
        return $hash;
    }

    /**
     * Give this browser a REDCapPRO session, stored in the session table, with these values
     */
    private function useSession(array $values) : void
    {
        $sessionId = bin2hex(random_bytes(16));
        $data      = '';
        foreach ( $values as $key => $value ) {
            $data .= $key . '|' . serialize($value);
        }
        $this->module->query(
            'INSERT INTO redcap_sessions (session_id, session_data, session_expiration) VALUES (?, ?, ?)',
            [ $sessionId, $data, date('Y-m-d H:i:s', time() + 3600) ]
        );
        $_COOKIE['REDCapPRO_SESSID'] = $sessionId;
    }

    public function testSurveyQueueHashIsReadAsREDCapReadsIt()
    {
        $_GET['sq'] = ' abcdefghijEXTRA';
        $this->assertSame('abcdefghij', SurveySubmissionGuard::getSurveyQueueHash());
        $_GET['sq'] = [ 'abcdefghij' ];
        $this->assertSame('', SurveySubmissionGuard::getSurveyQueueHash());
        unset($_GET['sq']);
        $this->assertSame('', SurveySubmissionGuard::getSurveyQueueHash());
    }

    public function testSurveyQueueOfARecordInADagGivesThatDag()
    {
        $survey = $this->createSurveyProject();
        $hash   = $this->recordWithSurveyQueueHash($survey, 'r1', $survey['south']);

        $guard = new SurveySubmissionGuard($this->module, $survey['pid']);
        $this->assertSame([ (string) $survey['south'] ], $guard->getSurveyQueueRecordDags($hash));
    }

    public function testSurveyQueueOfARecordWithoutADagGivesNoDag()
    {
        $survey = $this->createSurveyProject();
        $hash   = $this->recordWithSurveyQueueHash($survey, 'r1', null);

        $this->assertSame([], (new SurveySubmissionGuard($this->module, $survey['pid']))->getSurveyQueueRecordDags($hash));
    }

    public function testSurveyQueueHashOfAnotherProjectOrNoHashGivesNoDag()
    {
        $survey = $this->createSurveyProject();
        $hash   = $this->recordWithSurveyQueueHash($survey, 'r1', $survey['south']);

        $this->assertSame([], $this->guard->getSurveyQueueRecordDags($hash));
        $this->assertSame([], $this->guard->getSurveyQueueRecordDags('nosuchhash'));
        $this->assertSame([], $this->guard->getSurveyQueueRecordDags(''));
    }

    /**
     * A survey project in which the participant is enrolled in DAG North, and the survey queue
     * hash of a record in $recordDag ('north', 'south' or null), set as this request's ?sq=
     */
    private function surveyQueueGuard(?string $recordDag) : SurveySubmissionGuard
    {
        $survey = $this->createSurveyProject();
        $this->enrollParticipant($this->participant['id'], $survey['pid'], $survey['north']);
        $_GET['sq'] = $this->recordWithSurveyQueueHash($survey, 'r1', $recordDag === null ? null : $survey[$recordDag]);
        return new SurveySubmissionGuard($this->module, $survey['pid']);
    }

    public function testSurveyQueueIsAllowedForALoggedInEnrolledParticipant()
    {
        $guard = $this->surveyQueueGuard('north');
        $this->useSession($this->session());
        $this->assertSame(SurveySubmissionGuard::ALLOWED, $guard->checkSurveyQueue()['status']);
    }

    public function testSurveyQueueIsRefusedWithoutALogin()
    {
        $guard = $this->surveyQueueGuard(null);
        $this->assertSame(SurveySubmissionGuard::NOT_LOGGED_IN, $guard->checkSurveyQueue()['status'], 'no session');
        $this->useSession($this->session([ 'REDCapPRO_loggedin' => false ]));
        $this->assertSame(SurveySubmissionGuard::NOT_LOGGED_IN, $guard->checkSurveyQueue()['status'], 'not logged in');
    }

    public function testSurveyQueueOfAnMfaProjectNeedsTheSecondLoginStep()
    {
        $guard = $this->surveyQueueGuard(null);
        $this->module->setSystemSetting('mfa-system', true);
        $this->module->setProjectSetting('mfa', true, $guard->project_id);

        $this->useSession($this->session());
        $this->assertSame(SurveySubmissionGuard::MFA_PENDING, $guard->checkSurveyQueue()['status'], 'password only');
        $this->useSession($this->session([ 'REDCapPRO_mfa_verified_methods' => [ 'email' => true ] ]));
        $this->assertSame(SurveySubmissionGuard::ALLOWED, $guard->checkSurveyQueue()['status'], 'after the second step');
    }

    public function testSurveyQueueIsRefusedToAParticipantOfAnotherProject()
    {
        $survey = $this->createSurveyProject();
        $_GET['sq'] = $this->recordWithSurveyQueueHash($survey, 'r1', null);
        $this->useSession($this->session());
        $guard = new SurveySubmissionGuard($this->module, $survey['pid']);
        $this->assertSame(SurveySubmissionGuard::NOT_ENROLLED, $guard->checkSurveyQueue()['status']);
    }

    public function testSurveyQueueOfARecordInAnotherDagIsRefused()
    {
        $guard = $this->surveyQueueGuard('south');
        $this->useSession($this->session());
        $this->assertSame(SurveySubmissionGuard::WRONG_DAG, $guard->checkSurveyQueue()['status']);
    }

    public function testParticipantEnrolledAutomaticallyFromTheSurveyQueueGetsTheRecordsDag()
    {
        $survey = $this->createSurveyProject();
        $this->allowAutoEnrollment($survey['pid']);
        $_GET['sq'] = $this->recordWithSurveyQueueHash($survey, 'r1', $survey['south']);
        $this->useSession($this->session());
        $guard  = new SurveySubmissionGuard($this->module, $survey['pid']);
        $result = $guard->checkSurveyQueue();
        $this->assertSame(SurveySubmissionGuard::ALLOWED, $result['status']);
        $this->assertTrue($result['needs_enrollment']);

        $result = $guard->enroll($result);

        $this->assertSame(SurveySubmissionGuard::ALLOWED, $result['status']);
        $projectHelper = new ProjectHelper($this->module);
        $linkId        = $projectHelper->getLinkId($this->participant['id'], (int) $projectHelper->getProjectIdFromPID($survey['pid']));
        $this->assertSame((string) $survey['south'], (string) (new DAG($this->module))->getParticipantDag((int) $linkId));
    }

    public function testRequestsOutsideTheSurveyPageAreNotSurveyQueueRequests()
    {
        if ( defined('PAGE') && strtolower(PAGE) === 'surveys/index.php' ) {
            $this->markTestSkipped('PAGE is the survey page in this test run.');
        }
        $_GET['sq'] = 'abcdefghij';
        $this->assertFalse(SurveySubmissionGuard::isSurveyQueueRequest($this->pid));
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
