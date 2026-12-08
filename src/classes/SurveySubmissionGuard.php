<?php

namespace YaleREDCap\REDCapPRO;

/**
 * Keeps survey submissions in a REDCapPRO project to logged-in participants
 *
 * REDCap saves a survey submission before redcap_survey_page_top runs, so the login check
 * made there only protects the rendering of the survey. This class checks submissions, in
 * redcap_every_page_before_render, from the participant's REDCapPRO session, and refuses them
 * the way redcap_survey_page_top refuses the survey page.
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
     * Checks whether the participant of this browser's REDCapPRO session may submit this project's surveys
     *
     * @return array{status: string, username: ?string, rcpro_participant_id: ?int, needs_enrollment: bool}
     */
    public function check() : array
    {
        $auth = new Auth($this->module->APPTITLE);
        return $this->checkSession($auth->get_session_values_without_starting());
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
     * @return array{status: string, username: ?string, rcpro_participant_id: ?int, needs_enrollment: bool}
     */
    public function checkSession(array $session) : array
    {
        $result = [ "status" => self::NOT_LOGGED_IN, "username" => null, "rcpro_participant_id" => null, "needs_enrollment" => false ];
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

        $settings = new ProjectSettings($this->module);
        if ( $settings->mfaEnabled($this->project_id) && ($session[$prefix . "_mfa_code_verified"] ?? null) !== true ) {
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
     * Enrolls a participant whom check() allowed on condition of automatic enrollment, as
     * redcap_survey_page_top does. REDCap finishes a survey without running that hook, so
     * otherwise a completed survey could be saved for a participant who was never enrolled.
     *
     * The enrollment has no DAG: before the submission is processed, the record's DAG is not known.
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
                null,
                $result["username"]
            );
            $error = $enrolled ? null : "enrollParticipant() returned false";
        } catch ( \Throwable $e ) {
            $enrolled = false;
            $error    = $e->getMessage();
        }
        if ( !$enrolled ) {
            $this->module->logEvent("Auto-enrollment failed", [
                "rcpro_participant_id" => $result["rcpro_participant_id"],
                "rcpro_project_id"     => $projectHelper->getProjectIdFromPID($this->project_id),
                "survey_hash"          => (string) $_GET["s"],
                "error_message"        => $error
            ]);
            $result["status"] = self::ENROLLMENT_FAILED;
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
     * answers a request for the survey page: the login, the second login step, or the Not Enrolled page
     *
     * Not by sending the browser back to the survey: forms that REDCap shows before
     * redcap_survey_page_top, such as the return code page or the CAPTCHA, would be shown again and again.
     *
     * @param array $result What check() returned
     *
     * @return void
     */
    public function refuse(array $result) : void
    {
        $survey_hash = (string) $_GET["s"];

        // REDCap will not handle this request any further, so the REDCapPRO session can now be
        // made the active session, as on the survey page
        $auth = new Auth($this->module->APPTITLE);
        $auth->init(true);
        $language = new Language($this->module);
        $language->handleLanguageChangeRequest();

        if ( !in_array($result["status"], [ self::NOT_LOGGED_IN, self::ENROLLMENT_FAILED ], true) ) {
            // Not logged for anonymous requests, which anyone could send in great numbers (a failed
            // enrollment has been logged already)
            $this->module->logEvent("Survey submission refused", [
                "rcpro_participant_id" => $result["rcpro_participant_id"],
                "rcpro_username"       => $result["username"],
                "reason"               => $result["status"],
                "survey_hash"          => $survey_hash
            ]);
        }

        if ( $result["status"] === self::MFA_PENDING ) {
            $this->module->redirectAfterHook($this->module->getUrl("src/mfa.php", true));
            return;
        }

        if ( $result["status"] === self::NOT_ENROLLED ) {
            $this->module->showNotEnrolledPage();
            $this->module->exitAfterHook();
            return;
        }

        if ( $result["status"] === self::ENROLLMENT_FAILED ) {
            $this->module->showEnrollmentFailedPage();
            $this->module->exitAfterHook();
            return;
        }

        // Not logged in: the same as redcap_survey_page_top, so that the login (or a new account)
        // leads back to this survey
        $survey_url = APP_PATH_SURVEY_FULL . "?s=" . rawurlencode($survey_hash);
        $auth->set_survey_url($survey_url);
        $auth->set_redcap_project_id($this->project_id);
        $auth->set_data_access_group_id(null);
        \Session::savecookie($this->module->APPTITLE . "_survey_url", $survey_url, 0, true);
        $auth->set_survey_active_state(true);
        $this->module->redirectAfterHook($this->module->getUrl("src/login.php", true) . "&s=" . rawurlencode($survey_hash));
    }
}
