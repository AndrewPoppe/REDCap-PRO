<?php

namespace YaleREDCap\REDCapPRO;

/**
 * Keeps survey submissions in a REDCapPRO project to logged-in participants
 *
 * REDCap saves a survey submission before redcap_survey_page_top runs, so the login check
 * made there only protects the rendering of the survey. This class checks submissions, in
 * redcap_every_page_before_render, from the participant's REDCapPRO session, and refuses them
 * the way redcap_survey_page_top refuses the survey page.
 *
 * It also checks requests for a record's survey queue, which REDCap answers without running
 * redcap_survey_page_top (see checkSurveyQueue()).
 */
class SurveySubmissionGuard
{
    /** The participant may submit */
    const ALLOWED = "allowed";
    /** No participant is logged in */
    const NOT_LOGGED_IN = "not_logged_in";
    /** The participant has entered the password but not yet the second factor (MFA) */
    const MFA_PENDING = "mfa_pending";
    /** The participant is not enrolled in the project, and cannot be enrolled automatically */
    const NOT_ENROLLED = "not_enrolled";
    /** The participant could have been enrolled automatically, but the enrollment failed */
    const ENROLLMENT_FAILED = "enrollment_failed";
    /** The submission is for a record in a Data Access Group other than the participant's */
    const WRONG_DAG = "wrong_dag";

    public REDCapPRO $module;
    public int $project_id;

    function __construct(REDCapPRO $module, int $project_id)
    {
        $this->module     = $module;
        $this->project_id = $project_id;
    }

    /**
     * Whether this request sends data to a survey (a form submission, a file upload, ...)
     *
     * PAGE is "surveys/index.php" for the survey endpoint, and "Surveys/index.php" when the
     * same script is called inside the REDCap version directory, which REDCap does not
     * always prevent.
     *
     * @param mixed $project_id The project ID REDCap passed to the hook
     *
     * @return bool
     */
    public static function isSurveySubmission($project_id) : bool
    {
        return isset($project_id)
            && defined("PAGE") && strtolower(PAGE) === "surveys/index.php"
            && isset($_GET["s"])
            && ($_SERVER["REQUEST_METHOD"] ?? "") === "POST";
    }

    /**
     * Whether this request is for a record's survey queue (?sq=), with or without the rendered page
     *
     * Requests for the module's own AJAX endpoint (__passthru=ExternalModules) also carry the
     * survey queue hash, but REDCap answers them before it gets to the survey queue.
     *
     * @param mixed $project_id The project ID REDCap passed to the hook
     *
     * @return bool
     */
    public static function isSurveyQueueRequest($project_id) : bool
    {
        return isset($project_id)
            && defined("PAGE") && strtolower(PAGE) === "surveys/index.php"
            && isset($_GET["sq"])
            && ($_GET["__passthru"] ?? null) !== "ExternalModules";
    }

    /**
     * The survey queue hash of this request, as REDCap reads it (Survey::checkSurveyQueueHash())
     *
     * @return string
     */
    public static function getSurveyQueueHash() : string
    {
        $hash = $_GET["sq"] ?? "";
        return is_string($hash) ? substr(trim($hash), 0, 10) : "";
    }

    /**
     * Checks whether the participant of this browser's REDCapPRO session may submit this project's surveys
     *
     * @return array{status: string, username: ?string, rcpro_participant_id: ?int, needs_enrollment: bool, record_dag: ?int}
     */
    public function check() : array
    {
        $auth   = new Auth($this->module->APPTITLE);
        $result = $this->checkSession($auth->get_session_values_without_starting());
        if ( $result["status"] === self::ALLOWED ) {
            $result = $this->checkRecordDag($result, $this->getSubmittedRecordDags());
        }
        return $result;
    }

    /**
     * Checks whether the participant of this browser's REDCapPRO session may see this request's
     * survey queue: the same checks as for the survey page, for the record the queue belongs to
     * (GHSA-p2h9-f9p5-h65p)
     *
     * @return array{status: string, username: ?string, rcpro_participant_id: ?int, needs_enrollment: bool, record_dag: ?int}
     */
    public function checkSurveyQueue() : array
    {
        $auth   = new Auth($this->module->APPTITLE);
        $result = $this->checkSession($auth->get_session_values_without_starting());
        if ( $result["status"] === self::ALLOWED ) {
            $result = $this->checkRecordDag($result, $this->getSurveyQueueRecordDags(self::getSurveyQueueHash()));
        }
        return $result;
    }

    /**
     * Gets the DAG of the record a survey queue hash belongs to
     *
     * @param string $survey_queue_hash
     *
     * @return string[] The DAG ID, or none if the record has no DAG or the hash is not one of this project's
     */
    public function getSurveyQueueRecordDags(string $survey_queue_hash) : array
    {
        if ( $survey_queue_hash === "" ) {
            return [];
        }
        [ $project_id, $record ] = \Survey::checkSurveyQueueHash($survey_queue_hash, false);
        if ( (int) $project_id !== $this->project_id || (string) $record === "" ) {
            return [];
        }
        $group_id = \Records::getRecordGroupId($this->project_id, (string) $record);
        return is_numeric($group_id) ? [ (string) $group_id ] : [];
    }

    /**
     * Checks whether the participant of a REDCapPRO session may submit this project's surveys:
     * logged in, past the second login step if the project uses MFA, and enrolled in the project.
     *
     * A participant who is not enrolled yet but would be enrolled automatically on opening the
     * survey (self-registration with enrollment on registration) may submit as well, once enrolled
     * (needs_enrollment, see enroll()): forms such as REDCap's CAPTCHA come before
     * redcap_survey_page_top, which does that enrollment for the survey page.
     *
     * @param array $session Values of the REDCapPRO session
     *
     * @return array{status: string, username: ?string, rcpro_participant_id: ?int, needs_enrollment: bool, record_dag: ?int}
     */
    public function checkSession(array $session) : array
    {
        $result = [ "status" => self::NOT_LOGGED_IN, "username" => null, "rcpro_participant_id" => null, "needs_enrollment" => false, "record_dag" => null ];
        $prefix = $this->module->APPTITLE;

        $username = $session[$prefix . "_username"] ?? null;
        if ( ($session[$prefix . "_loggedin"] ?? null) !== true || !is_string($username) || $username === "" ) {
            return $result;
        }
        $participantHelper    = new ParticipantHelper($this->module);
        $rcpro_participant_id = $participantHelper->getParticipantIdFromUsername($username);
        if ( empty($rcpro_participant_id) ) {
            return $result;
        }
        $result["username"]             = $username;
        $result["rcpro_participant_id"] = (int) $rcpro_participant_id;

        // The second factor must be one this project accepts (GHSA-7w53-j8g4-595v)
        $settings = new ProjectSettings($this->module);
        $auth     = new Auth($prefix);
        if ( $settings->mfaEnabled($this->project_id) && !$auth->is_mfa_verified_for_project($this->project_id, $settings, $session) ) {
            $result["status"] = self::MFA_PENDING;
            return $result;
        }

        $projectHelper    = new ProjectHelper($this->module);
        $rcpro_project_id = $projectHelper->getProjectIdFromPID($this->project_id);
        $enrolled         = !empty($rcpro_project_id)
            && $participantHelper->enrolledInProject((int) $rcpro_participant_id, (int) $rcpro_project_id);
        if ( !$enrolled ) {
            $autoEnrollAllowed = $settings->shouldAllowSelfRegistration($this->project_id)
                && $settings->shouldEnrollUponRegistration($this->project_id);
            if ( !$autoEnrollAllowed || !$participantHelper->isParticipantActive((int) $rcpro_participant_id) ) {
                $result["status"] = self::NOT_ENROLLED;
                return $result;
            }
            $result["needs_enrollment"] = true;
        }

        $result["status"] = self::ALLOWED;
        return $result;
    }

    /**
     * Checks that the record a submission is for is in the participant's Data Access Group, as
     * redcap_survey_page_top does for the survey page: a record with no DAG may be submitted by any
     * enrolled participant, and a record in a DAG only by a participant in that DAG.
     *
     * A participant who is to be enrolled automatically (needs_enrollment) gets the record's DAG
     * on enrollment, as on the survey page, so only record_dag is set for them.
     *
     * @param array $result What checkSession() returned, with status ALLOWED
     * @param string[] $recordDags DAGs of the records the submission may be saved to (see getSubmittedRecordDags())
     *
     * @return array The result, with record_dag set, or with status WRONG_DAG
     */
    public function checkRecordDag(array $result, array $recordDags) : array
    {
        if ( $recordDags === [] ) {
            return $result;
        }
        if ( count($recordDags) > 1 ) {
            // Only a crafted request can point at records in two DAGs
            $result["status"] = self::WRONG_DAG;
            return $result;
        }
        $result["record_dag"] = (int) $recordDags[0];
        if ( $result["needs_enrollment"] ) {
            return $result;
        }

        $projectHelper    = new ProjectHelper($this->module);
        $rcpro_project_id = $projectHelper->getProjectIdFromPID($this->project_id);
        $rcpro_link_id    = $projectHelper->getLinkId((int) $result["rcpro_participant_id"], (int) $rcpro_project_id);
        $dag              = new DAG($this->module);
        $participantDag   = empty($rcpro_link_id) ? null : $dag->getParticipantDag((int) $rcpro_link_id);
        if ( (string) $participantDag !== (string) $result["record_dag"] ) {
            $result["status"] = self::WRONG_DAG;
        }
        return $result;
    }

    /**
     * Gets the DAGs of the existing records this submission may be saved to, the way REDCap finds
     * the record when it saves a survey submission (Surveys/index.php):
     *   - a private survey link belongs to one record, once that record exists;
     *   - otherwise, the response hash the survey page posts back names the response, and so the record.
     * A submission for a new record has no DAG yet.
     *
     * Both the posted response hash and the one inside answers held back by REDCap's Survey Login
     * (__survey_admission_pending) are looked at, since REDCap may use either.
     *
     * @return string[] Distinct DAG IDs (none if the project has no DAGs or the records have no DAG)
     */
    public function getSubmittedRecordDags() : array
    {
        $records = $this->getSubmittedRecords();
        if ( $records === [] ) {
            return [];
        }
        $dags = [];
        foreach ( $records as $record ) {
            $group_id = \Records::getRecordGroupId($this->project_id, $record);
            if ( is_numeric($group_id) ) {
                $dags[(string) $group_id] = true;
            }
        }
        return array_map("strval", array_keys($dags));
    }

    /**
     * Gets the existing records this submission may be saved to (see getSubmittedRecordDags())
     *
     * @return string[] Record names
     */
    public function getSubmittedRecords() : array
    {
        $survey_hash = $_GET["s"] ?? null;
        if ( !is_string($survey_hash) || $survey_hash === "" ) {
            return [];
        }
        $context = \Survey::getSurveyContextFromSurveyHash($survey_hash);
        if ( empty($context) || (int) $context["project_id"] !== $this->project_id ) {
            return [];
        }
        $participant_id = \Survey::getParticipantIdFromHash($survey_hash);
        if ( !isinteger($participant_id) ) {
            return [];
        }
        $participant_id = (int) $participant_id;

        $records = [];
        $proj    = new \Project($this->project_id);
        if ( empty($proj->getGroups()) ) {
            return [];
        }
        $public_survey = $context["participant_email"] === null
            && $context["form_name"] == $proj->firstForm
            && $proj->isFirstEventIdInArm($context["event_id"]);
        if ( !$public_survey ) {
            $byParticipant = \Survey::getRecordFromPartId([ $participant_id ]);
            if ( isset($byParticipant[$participant_id]) ) {
                $records[] = (string) $byParticipant[$participant_id];
            }
        }

        $pending      = $_POST["__survey_admission_pending"] ?? [];
        // As REDCap: held-back answers count only if they are a submission
        $pending      = is_array($pending) && isset($pending["submit-action"]) ? $pending : [];
        $response_ids = [];
        foreach ( [ $_POST["__response_hash__"] ?? null, $pending["__response_hash__"] ?? null ] as $response_hash ) {
            if ( is_string($response_hash) && $response_hash !== "" ) {
                $response_ids[] = \Survey::decryptResponseHash($response_hash, $participant_id);
            }
        }
        // REDCap takes a response ID found in held-back answers as it is
        $response_ids[] = $pending["__response_id__"] ?? null;
        foreach ( $response_ids as $response_id ) {
            if ( !isinteger($response_id) ) {
                continue;
            }
            $q = $this->module->query(
                "SELECT record FROM redcap_surveys_response WHERE response_id = ? AND participant_id = ?",
                [ (int) $response_id, $participant_id ]
            );
            if ( $row = $q->fetch_assoc() ) {
                $records[] = (string) $row["record"];
            }
        }
        return array_values(array_unique(array_filter($records, fn($record) => $record !== "")));
    }

    /**
     * Enrolls a participant whom check() allowed on condition of automatic enrollment, as
     * redcap_survey_page_top does. REDCap finishes a survey without running that hook, so
     * otherwise a completed survey could be saved for a participant who was never enrolled.
     *
     * The participant is enrolled in the DAG of the record the submission is for, if that record
     * exists and is in a DAG (record_dag), as redcap_survey_page_top does.
     *
     * @param array $result What check() returned
     *
     * @return array The result, with status ENROLLMENT_FAILED if the enrollment failed
     */
    public function enroll(array $result) : array
    {
        $projectHelper = new ProjectHelper($this->module);
        try {
            $enrolled = $projectHelper->enrollParticipant(
                $result["rcpro_participant_id"],
                $this->project_id,
                $result["record_dag"],
                $result["username"]
            );
            $error = $enrolled ? null : "enrollParticipant() returned false";
        } catch ( \Throwable $e ) {
            $enrolled = false;
            $error    = $e->getMessage();
        }
        if ( !$enrolled ) {
            $parameters = [
                "rcpro_participant_id" => $result["rcpro_participant_id"],
                "rcpro_project_id"     => $projectHelper->getProjectIdFromPID($this->project_id),
                "error_message"        => $error
            ];
            // The survey, or the survey queue, the participant was enrolled from
            if ( isset($_GET["s"]) ) {
                $parameters["survey_hash"] = (string) $_GET["s"];
            } else {
                $parameters["survey_queue_hash"] = self::getSurveyQueueHash();
            }
            $this->module->logEvent("Auto-enrollment failed", $parameters);
            $result["status"] = self::ENROLLMENT_FAILED;
        } elseif ( $enrolled !== -1 ) {
            $this->module->notifyAutoEnrollment($this->project_id);
        }
        $result["needs_enrollment"] = false;
        return $result;
    }

    /**
     * Gets the participant of a REDCapPRO session if that participant may submit this project's surveys
     *
     * @param array $session Values of the REDCapPRO session
     *
     * @return string|null REDCapPRO username
     */
    public function getParticipantFromSession(array $session) : ?string
    {
        $result = $this->checkSession($session);
        return $result["status"] === self::ALLOWED ? $result["username"] : null;
    }

    /**
     * Refuses the submission, so that nothing is saved, and answers the way redcap_survey_page_top
     * answers a request for the survey page: the login, the second login step, the Not Enrolled page
     * or the wrong DAG page
     *
     * Not by sending the browser back to the survey: forms that REDCap shows before
     * redcap_survey_page_top, such as the return code page or the CAPTCHA, would be shown again and again.
     *
     * It is also used for survey page requests that would show REDCap's return-code prompt before
     * redcap_survey_page_top runs, so that the participant logs in first (issue #138), or the
     * record's survey queue without running it.
     *
     * @param array $result What check() returned
     * @param bool $isSubmission False for a survey page request: it is not logged as a refused
     *                           submission but as redcap_survey_page_top logs it, and the second
     *                           login step leads back to this survey
     *
     * @return void
     */
    public function refuse(array $result, bool $isSubmission = true) : void
    {
        $survey_hash = (string) $_GET["s"];

        // REDCap will not handle this request any further, so the REDCapPRO session can now be
        // made the active session, as on the survey page
        $auth = new Auth($this->module->APPTITLE);
        $auth->init(true);
        $language = new Language($this->module);
        $language->handleLanguageChangeRequest();

        if ( $isSubmission && !in_array($result["status"], [ self::NOT_LOGGED_IN, self::ENROLLMENT_FAILED ], true) ) {
            // Not logged for anonymous requests, which anyone could send in great numbers (a failed
            // enrollment has been logged already)
            $parameters = [
                "rcpro_participant_id" => $result["rcpro_participant_id"],
                "rcpro_username"       => $result["username"],
                "reason"               => $result["status"],
                "survey_hash"          => $survey_hash
            ];
            // Only when known: logEvent() throttles by comparing every parameter, which never matches a null
            if ( isset($result["record_dag"]) ) {
                $parameters["group_id"] = $result["record_dag"];
            }
            $this->module->logEvent("Survey submission refused", $parameters);
        }
        if ( !$isSubmission && in_array($result["status"], [ self::NOT_ENROLLED, self::WRONG_DAG ], true) ) {
            // Logged as redcap_survey_page_top logs it, as this request does not get there
            $parameters = [
                "rcpro_participant_id" => $result["rcpro_participant_id"],
                "survey_hash"          => $survey_hash
            ];
            if ( isset($result["record_dag"]) ) {
                $parameters["group_id"] = $result["record_dag"];
            }
            $this->module->logEvent($result["status"] === self::NOT_ENROLLED ? "Participant not enrolled" : "Participant wrong DAG", $parameters);
        }

        if ( $result["status"] === self::MFA_PENDING ) {
            if ( !$isSubmission ) {
                $auth->set_survey_url($this->module->getSurveyReturnUrl($survey_hash));
            }
            $this->module->redirectAfterHook($this->module->getUrl("src/mfa.php", true));
            return;
        }

        if ( $this->showRefusalPage($result["status"], $auth) ) {
            return;
        }

        // Not logged in: the same as redcap_survey_page_top, so that the login (or a new account)
        // leads back to this survey
        $auth->set_survey_url($this->module->getSurveyReturnUrl($survey_hash));
        $auth->set_redcap_project_id($this->project_id);
        $auth->set_data_access_group_id(null);
        // Only the survey itself: the rest of the query string, such as pre-fill values, stays in the session
        \Session::savecookie($this->module->APPTITLE . "_survey_url", APP_PATH_SURVEY_FULL . "?s=" . rawurlencode($survey_hash), 0, true);
        $auth->set_survey_active_state(true);
        $this->module->redirectAfterHook($this->module->getUrl("src/login.php", true) . "&s=" . rawurlencode($survey_hash));
    }

    /**
     * Refuses a survey queue request (see checkSurveyQueue()) and answers the way
     * redcap_survey_page_top answers a request for a survey page: the login, the second login
     * step, the Not Enrolled page, the wrong DAG page or the failed enrollment page, each leading
     * back to the survey queue.
     *
     * A request for the queue without the page around it (an AJAX request) only gets an error status.
     *
     * @param array $result What checkSurveyQueue() returned
     *
     * @return void
     */
    public function refuseSurveyQueue(array $result) : void
    {
        // As REDCap decides whether to answer with the queue alone (System::init())
        $isAjax = ($GLOBALS["isAjax"] ?? false) === true
            || strtolower((string) ($_SERVER["HTTP_X_REQUESTED_WITH"] ?? "")) === "xmlhttprequest";
        if ( $isAjax ) {
            http_response_code(403);
            $this->module->exitAfterHook();
            return;
        }

        $survey_queue_hash = self::getSurveyQueueHash();
        $survey_queue_url  = APP_PATH_SURVEY_FULL . "?sq=" . rawurlencode($survey_queue_hash);

        // REDCap will not handle this request any further, so the REDCapPRO session can now be
        // made the active session, as on the survey page
        $auth = new Auth($this->module->APPTITLE);
        $auth->init(true);
        $language = new Language($this->module);
        $language->handleLanguageChangeRequest();

        if ( in_array($result["status"], [ self::NOT_ENROLLED, self::WRONG_DAG ], true) ) {
            $parameters = [
                "rcpro_participant_id" => $result["rcpro_participant_id"],
                "rcpro_username"       => $result["username"],
                "reason"               => $result["status"],
                "survey_queue_hash"    => $survey_queue_hash
            ];
            // Only when known: logEvent() throttles by comparing every parameter, which never matches a null
            if ( isset($result["record_dag"]) ) {
                $parameters["group_id"] = $result["record_dag"];
            }
            $this->module->logEvent("Survey queue refused", $parameters);
        }

        if ( $result["status"] === self::MFA_PENDING ) {
            $auth->set_survey_url($survey_queue_url);
            $this->module->redirectAfterHook($this->module->getUrl("src/mfa.php", true));
            return;
        }

        if ( $this->showRefusalPage($result["status"], $auth) ) {
            return;
        }

        // Not logged in: the login (or a new account) leads back to the survey queue
        $auth->set_survey_url($survey_queue_url);
        $auth->set_redcap_project_id($this->project_id);
        $auth->set_data_access_group_id(null);
        \Session::savecookie($this->module->APPTITLE . "_survey_url", $survey_queue_url, 0, true);
        $auth->set_survey_active_state(true);
        $this->module->redirectAfterHook($this->module->getUrl("src/login.php", true) . "&sq=" . rawurlencode($survey_queue_hash));
    }

    /**
     * Shows the page that tells a logged-in participant why they may not go on, as
     * redcap_survey_page_top does, and stops REDCap from handling the request any further
     *
     * A session that the active REDCapPRO session shows as logged in, but in which checkSession()
     * found no logged-in participant (its participant was not found, or the session could not be
     * read without starting it), gets an error page: the login page would send the browser
     * straight back here.
     *
     * @param string $status The status of the refused check
     * @param Auth $auth The active REDCapPRO session (see Auth::init())
     *
     * @return bool Whether a page was shown (false for the statuses that lead to a login step)
     */
    private function showRefusalPage(string $status, Auth $auth) : bool
    {
        if ( $status === self::NOT_ENROLLED ) {
            $this->module->showNotEnrolledPage();
        } elseif ( $status === self::WRONG_DAG ) {
            $this->module->showWrongDagPage();
        } elseif ( $status === self::ENROLLMENT_FAILED ) {
            $this->module->showEnrollmentFailedPage();
        } elseif ( $status === self::NOT_LOGGED_IN && $auth->is_logged_in() ) {
            $ui = new UI($this->module);
            $ui->ShowParticipantHeader($this->module->tt("error_title"));
            echo "<p style='text-align:center;'>" . $this->module->tt("error_generic1") . "<br>" . $this->module->tt("error_generic2") . "</p>";
            $ui->EndParticipantPage();
        } else {
            return false;
        }
        $this->module->exitAfterHook();
        return true;
    }
}
