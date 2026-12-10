<?php

namespace YaleREDCap\REDCapPRO;

use ExternalModules\AbstractExternalModule;
use ExternalModules\Framework;

require_once "src/classes/AjaxHandler.php";
require_once "src/classes/APIHandler.php";
require_once "src/classes/APIParticipantEnroll.php";
require_once "src/classes/APIParticipantRegister.php";
require_once "src/classes/Auth.php";
require_once "src/classes/CsvEnrollImport.php";
require_once "src/classes/CsvParser.php";
require_once "src/classes/CsvRegisterImport.php";
require_once "src/classes/DAG.php";
require_once "src/classes/Instrument.php";
require_once "src/classes/Language.php";
require_once "src/classes/LoginHelper.php";
require_once "src/classes/ParticipantHelper.php";
require_once "src/classes/Project.php";
require_once "src/classes/ProjectHelper.php";
require_once "src/classes/ProjectSettings.php";
require_once "src/classes/Recaptcha.php";
require_once "src/classes/REDCapProException.php";
require_once "src/classes/SurveySubmissionGuard.php";
require_once "src/classes/SurveyUsernameTag.php";
require_once "src/classes/UI.php";
/**
 * @property Framework $framework
 * @see Framework
 */
class REDCapPRO extends AbstractExternalModule
{
    const DEFAULT_TIMEOUT_MINUTES = 5;
    // Header logos, as the setting descriptions say: JPG, PNG, GIF, SVG or WebP, up to 2 MB
    const HEADER_LOGO_TYPES      = [ "image/jpeg", "image/png", "image/gif", "image/svg+xml", "image/webp" ];
    const HEADER_LOGO_MAX_BYTES  = 2 * 1024 * 1024;
    const HEADER_LOGO_UNREADABLE = "The header logo file could not be read.";

    /** Password reset and username emails a participant can ask for without logging in, per period */
    const REMINDER_EMAIL_LIMIT          = 3;
    const REMINDER_EMAIL_PERIOD_SECONDS = 900;

    // Read-only ajax actions that are safe to send a second time (see initializeJavascriptModuleObject)
    const AJAX_RETRY_ACTIONS = [
        "downloadLanguageFile",
        "exportLogs",
        "getLanguage",
        "getLogs",
        "getParticipants",
        "getParticipantsCC",
        "getProjectsCC",
        "getStaff",
        "getStaffCC",
        "searchParticipantByEmail"
    ];

    public $APPTITLE = "REDCapPRO";
    public $AUTH;
    public $UI;
    public $PARTICIPANT;
    public $PROJECT;
    public $DAG;
    static $COLORS = [
        "primary"           => "#900000",
        "secondary"         => "#17a2b8",
        "primaryHighlight"  => "#c91616",
        "primaryDark"       => "#7a0000",
        "primaryLight"      => "#ffadad",
        "primaryExtraLight" => "#fff0f0",
        "lightGrey"         => "#f9f9f9",
        "mediumGrey"        => "#dddddd",
        "darkGrey"          => "#6c757d",
        "blue"              => "#000090",
        "green"             => "#009000",
        "ban"               => "tomato",
        "highlight"         => "#ffff66"
    ];

    static $logColumnsCC = [
        "log_id",
        "timestamp",
        "message",
        "rcpro_username",
        "redcap_user",
        "redcap_user_acted_upon",
        "initiating_project_id",
        "project_id",
        "ui_id",
        "ip",
        "record",
        "fname",
        "lname",
        "email",
        "pw",
        "event",
        "instrument",
        "repeat_instance",
        "response_id",
        "project_dag",
        "group_id",
        "survey_hash",
        "rcpro_ip",
        "rcpro_participant_id",
        "rcpro_email",
        "new_email",
        "old_email",
        "new_name",
        "old_name",
        "new_role",
        "old_role",
        "error_code",
        "error_file",
        "error_line",
        "error_message",
        "error_string",
        "active",
        "active_status",
        "pid",
        "rcpro_project_id",
        "failed_attempts",
        "last_modified_ts",
        "lockout_ts",
        "token",
        "token_ts",
        "token_valid",
        "search"
    ];

    static $logColumns = [
        "timestamp",
        "message",
        "rcpro_username",
        "redcap_user",
        "redcap_user_acted_upon",
        "initiating_project_id",
        "ui_id",
        "ip",
        "record",
        "fname",
        "lname",
        "email",
        "project_dag",
        "group_id",
        "event",
        "instrument",
        "repeat_instance",
        "response_id",
        "survey_hash",
        "rcpro_ip",
        "rcpro_participant_id",
        "rcpro_email",
        "new_email",
        "old_email",
        "new_name",
        "old_name",
        "new_role",
        "old_role",
        "error_code",
        "error_file",
        "error_line",
        "error_message",
        "error_string",
        "active",
        "active_status",
        "pid",
        "rcpro_project_id",
        "failed_attempts",
        "last_modified_ts",
        "lockout_ts",
        "token_ts",
        "token_valid",
        "search"
    ];

    //////////////\\\\\\\\\\\\\\       
    /////   REDCAP HOOKS   \\\\\ 
    //////////////\\\\\\\\\\\\\\

    public function redcap_module_ajax($action, $payload, $project_id, $record, $instrument, $event_id, $repeat_instance, $survey_hash, $response_id, $survey_queue_hash, $page, $page_full, $user_id, $group_id)
    {
        $other       = [
            "record"            => $record,
            "instrument"        => $instrument,
            "event_id"          => $event_id,
            "repeat_instance"   => $repeat_instance,
            "survey_hash"       => $survey_hash,
            "response_id"       => $response_id,
            "survey_queue_hash" => $survey_queue_hash,
            "page"              => $page,
            "page_full"         => $page_full,
            "user_id"           => $user_id,
            "group_id"          => $group_id
        ];
        $ajaxHandler = new AjaxHandler($this, $action, $payload, $project_id, $other);
        return $ajaxHandler->handleAjax();
    }

    public function redcap_survey_complete() {
        // This is to prevent the default REDCap behavior of killing sessions from messing things up.
        // This should only be a problem when Survey Queue is enabled
        session_regenerate_id();
        session_start();
    }

    public function redcap_survey_acknowledgement_page() {
        // This is to prevent the default REDCap behavior of killing sessions from messing things up.
        // This should only be a problem when Survey Queue is enabled
        if (isset($_COOKIE[$this->APPTITLE . '_SESSID'])) {
            session_id($_COOKIE[$this->APPTITLE . '_SESSID']);
            session_start();
        }
    }

    public function redcap_every_page_before_render($project_id)
    {
        // Survey queue - the same checks as for a survey page, made before REDCap answers any
        // request for the queue (GHSA-p2h9-f9p5-h65p)
        if ( SurveySubmissionGuard::isSurveyQueueRequest($project_id) ) {
            try {
                $guard  = new SurveySubmissionGuard($this, (int) $project_id);
                $result = $guard->checkSurveyQueue();
                if ( $result["status"] === SurveySubmissionGuard::ALLOWED && $result["needs_enrollment"] ) {
                    $result = $guard->enroll($result);
                }
                if ( $result["status"] !== SurveySubmissionGuard::ALLOWED ) {
                    $guard->refuseSurveyQueue($result);
                    return;
                }
            } catch ( \Throwable $e ) {
                // Never show a survey queue that could not be checked
                $this->logError("Error checking a survey queue request", $e);
                $this->exitAfterHook();
                return;
            }
        }

        // A participant returning to a saved response is asked for the return code before
        // redcap_survey_page_top runs. Asking for the REDCapPRO login first means the code is only
        // entered once, after the login (issue #138).
        // The same requests may also be answered without redcap_survey_page_top, with the record's
        // survey queue, so the enrollment and the record's DAG are checked here too (GHSA-p2h9-f9p5-h65p).
        if ( $this->mayShowReturnCodePrompt($project_id) ) {
            try {
                $guard  = new SurveySubmissionGuard($this, (int) $project_id);
                $result = $guard->check();
                // Automatic enrollment is left to redcap_survey_page_top
                $refused = [
                    SurveySubmissionGuard::NOT_LOGGED_IN,
                    SurveySubmissionGuard::MFA_PENDING,
                    SurveySubmissionGuard::NOT_ENROLLED,
                    SurveySubmissionGuard::WRONG_DAG
                ];
                if ( in_array($result["status"], $refused, true) ) {
                    $guard->refuse($result, false);
                    return;
                }
            } catch ( \Throwable $e ) {
                $this->logError("Error checking a survey link", $e);
            }
        }

        // Survey submission - only a logged-in participant may submit, and @RCPRO-SURVEY-USERNAME
        // fields must get that participant's username. REDCap saves the submission before
        // redcap_survey_page_top, so it has to be checked here.
        if ( SurveySubmissionGuard::isSurveySubmission($project_id) ) {
            try {
                $guard  = new SurveySubmissionGuard($this, (int) $project_id);
                $result = $guard->check();
                if ( $result["status"] === SurveySubmissionGuard::ALLOWED && $result["needs_enrollment"] ) {
                    $result = $guard->enroll($result);
                }
                if ( $result["status"] !== SurveySubmissionGuard::ALLOWED ) {
                    $guard->refuse($result);
                    return;
                }
                $surveyUsernameTag = new SurveyUsernameTag($this, $project_id);
                $surveyUsernameTag->enforceSubmittedValues($result["username"]);
            } catch ( \Throwable $e ) {
                // Never let REDCap save a submission that could not be checked
                $this->logError("Error checking a survey submission", $e);
                $this->exitAfterHook();
                return;
            }
        }

        // The External Modules "Import Settings" feature only needs Design rights and replaces all of this
        // module's project settings (staff roles, MFA, API, languages), skipping the REDCapPRO role checks.
        if ( isset($project_id) && $this->isSettingsImportForThisModule() && !$this->currentUserIsAdmin() ) {
            exit(json_encode([ "message" => "REDCapPRO settings can only be imported by a REDCap administrator." ]));
        }
    }

    /**
     * Whether this survey page request may show REDCap's return-code prompt: the "returning" link
     * of a survey, or a participant's private link
     *
     * @param mixed $project_id
     * @return bool
     */
    private function mayShowReturnCodePrompt($project_id) : bool
    {
        if (
            !isset($project_id)
            || !defined("PAGE") || strtolower(PAGE) !== "surveys/index.php"
            || !isset($_GET["s"]) || !is_string($_GET["s"])
            || ($_SERVER["REQUEST_METHOD"] ?? "") !== "GET"
        ) {
            return false;
        }
        if ( isset($_GET["__return"]) ) {
            return true;
        }
        try {
            $result = $this->query(
                "SELECT 1 FROM redcap_surveys_participants p
                    JOIN redcap_surveys s ON s.survey_id = p.survey_id
                    WHERE p.hash = ? AND s.project_id = ? AND p.participant_email IS NOT NULL
                    LIMIT 1",
                [ $_GET["s"], (int) $project_id ]
            );
            return $result->num_rows > 0;
        } catch ( \Throwable $e ) {
            $this->logError("Error checking a survey link", $e);
            return false;
        }
    }

    /**
     * Whether this request is an External Modules settings import that includes this module's settings
     *
     * @return bool
     */
    private function isSettingsImportForThisModule() : bool
    {
        $importScript = "/manager/ajax/import-settings.php";
        $script       = $_SERVER["SCRIPT_NAME"] ?? "";
        $zipPath      = $_FILES["file"]["tmp_name"] ?? "";
        if ( substr($script, -strlen($importScript)) !== $importScript || empty($zipPath) ) {
            return false;
        }
        $zip = new \ZipArchive();
        if ( $zip->open($zipPath) !== true ) {
            return false;
        }
        $modulePath = "modules/" . $this->PREFIX . "/";
        $found      = false;
        for ( $i = 0; $i < $zip->numFiles; $i++ ) {
            $name = ltrim(str_replace("\\", "/", (string) $zip->getNameIndex($i)), "./");
            if ( stripos($name, $modulePath) === 0 ) {
                $found = true;
                break;
            }
        }
        // Entry names such as modules//redcap_pro/settings.json or modules/x/../redcap_pro/settings.json
        // only become this module's folder when the zip is extracted (GHSA-3jmf-2fcm-qgj6), so also
        // extract it as the framework does and look at the module folders it would import
        if ( !$found ) {
            $found = $this->zipExtractsToThisModule($zip);
        }
        $zip->close();
        return $found;
    }

    /**
     * Whether extracting the zip the way the External Modules settings import does
     * (ExternalModules::extractExcludingExtensions(), then the folders in modules/) gives a folder
     * for this module. When that cannot be checked, the answer is yes.
     *
     * @param \ZipArchive $zip
     * @return bool
     */
    private function zipExtractsToThisModule(\ZipArchive $zip) : bool
    {
        $extractionPath = null;
        try {
            $extractionPath = \ExternalModules\ExternalModules::createTempDir();
            \ExternalModules\ExternalModules::extractExcludingExtensions($zip, [ 'php', 'htaccess' ], $extractionPath);
            foreach ( glob($extractionPath . "/modules/*") ?: [] as $prefixPath ) {
                if ( strcasecmp(basename($prefixPath), $this->PREFIX) === 0 ) {
                    return true;
                }
            }
            return false;
        } catch ( \Throwable $e ) {
            $this->logError("Error checking a settings import", $e);
            return true;
        } finally {
            if ( $extractionPath !== null ) {
                \ExternalModules\ExternalModules::rrmdir($extractionPath);
            }
        }
    }

    /**
     * Whether the current user is a REDCap administrator, decided the same way as in getUserRole()
     *
     * @return bool
     */
    private function currentUserIsAdmin() : bool
    {
        try {
            return $this->framework->getUser()->isSuperUser();
        } catch ( \Throwable $e ) {
            return false;
        }
    }

    /**
     * Whether this request is for REDCap's survey endpoint (surveys/index.php)
     *
     * PAGE is "surveys/index.php" for the survey endpoint, and "Surveys/index.php" when the
     * same script is called inside the REDCap version directory. Pages on the ExternalModules
     * endpoint have PAGE "ExternalModules/index.php".
     *
     * @return bool
     */
    public static function isSurveyEndpoint() : bool
    {
        return defined("PAGE") && is_string(PAGE) && strtolower(PAGE) === "surveys/index.php";
    }

    public function redcap_every_page_top($project_id)
    {
    	// Survey Queue - Treat like a survey to an extent
        // Only on the survey endpoint: other pages ignore sq, so the REDCap user session is left
        // alone there (GHSA-3949-2p2w-5jx2)
        if ( isset($_GET['sq']) && self::isSurveyEndpoint() ) {
            $hash = $_GET['sq'];
            $auth = new Auth($this->APPTITLE);
            $auth->init(true);

            // Participant is logged in to their account
            if ( $auth->is_logged_in() ) {
                // Settings
                $settings = new ProjectSettings($this);

                // Language helper
                $language = new Language($this);
                $language->handleLanguageChangeRequest();

                // Add inline style
                echo "<style>
                    .swal2-timer-progress-bar {
                        background: " . $this::$COLORS["primary"] . " !important;
                    }
                    button.swal2-confirm:focus {
                        box-shadow: 0 0 0 3px rgb(144 0 0 / 50%) !important;
                    }
                    body.swal2-shown > [aria-hidden='true'] {
                        filter: blur(10px);
                    }
                    body > * {
                        transition: 0.1s filter linear;
                    }
                    .swal2-styled.swal2-confirm {
                        background-color: " . $this::$COLORS["primary"] . " !important;
                        border-color: " . $this::$COLORS["primary"] . " !important;
                        color: white !important;
                    }
                </style>";

                // Initialize Javascript module object
                $this->initializeJavascriptModuleObject();

                // // Transfer language translation keys to Javascript object
                // $this->tt_transferToJavascriptModuleObject([
                //     "timeout_message1",
                //     "timeout_message2",
                //     "timeout_button_text"
                // ]);

                // Add script to control logout of form
                echo "<script src='" . $this->getUrl("src/rcpro_base.js", true) . "'></script>";
                echo "<script>
                    window.rcpro.module = " . $this->getJavascriptModuleObjectName() . ";
                    window.rcpro.logo = '" . $this->getUrl("images/RCPro_Favicon.svg") . "';
                    window.rcpro.logoutPage = '" . $this->getUrl("src/logout.php", true) . "';
                    window.rcpro.sessionCheckPage = '" . $this->getUrl("src/session_check.php", true) . "';
                    window.rcpro.timeout_minutes = " . $settings->getTimeoutMinutes() . ";
                    window.rcpro.warning_minutes = " . $settings->getTimeoutWarningMinutes() . ";
                    window.rcpro.timeout_message1 = " . $this->toJavascriptString($this->tt("timeout_message1", ['{SECONDS}'])) . ";
                    window.rcpro.timeout_message2 = " . $this->toJavascriptString($this->tt("timeout_message2")) . ";
                    window.rcpro.timeout_button_text = " . $this->toJavascriptString($this->tt("timeout_button_text")) . ";
                    window.rcpro.initTimeout();
                    window.rcpro.initSessionCheck();
                </script>";
                return;
            }

            // Participant is not logged in to their account
            $auth->set_survey_url(APP_PATH_SURVEY_FULL . "?sq=". $hash);
            $auth->set_redcap_project_id($project_id);
            \Session::savecookie($this->APPTITLE . "_survey_url", APP_PATH_SURVEY_FULL . "?sq=". $hash, 0, TRUE);
            $auth->set_survey_active_state(TRUE);
            header("location: " . $this->getUrl("src/login.php?sq=".$hash, true));
            $this->exitAfterHook();
            return;
        }

        if ( strpos($_SERVER["PHP_SELF"], "surveys") !== false || isset($_GET['s']) ) {
            return;
        }
        $auth = new Auth($this->APPTITLE);
        $auth->destroySession();
    }

    public function redcap_survey_page_top(
        $project_id,
        $record,
        $instrument,
        $event_id,
        $group_id,
        $survey_hash,
        $response_id,
        $repeat_instance
    ) {

        // workaround for $group_id bug - Might cause other issues? Is $response_id ever not set in a condition when $group_id is set?
        $group_id = (isset($response_id) && $response_id !== "") ? $group_id : null;

        // Initialize Authentication
        if ( isset($record) ) {
            \Session::savecookie("record", $record, 0, true);
        }
        $auth = new Auth($this->APPTITLE);
        $auth->init(true);
        
        // Language helper
        $language = new Language($this);
        $language->handleLanguageChangeRequest();

        // Participant is logged in to their account
        if ( $auth->is_logged_in() ) {
            // Settings
            $settings = new ProjectSettings($this);

            // UI
            $ui = new UI($this);

            // Participant helper
            $participantHelper = new ParticipantHelper($this);

            // Check MFA Token: the second factor must be one this project accepts (GHSA-7w53-j8g4-595v)
            if ( $settings->mfaEnabled((int) $project_id) && !$auth->is_mfa_verified_for_project((int) $project_id, $settings) ) {
                // After the second factor, return to this survey rather than one opened earlier
                $auth->set_survey_url($this->getSurveyReturnUrl($survey_hash));
                $auth->set_redcap_project_id($project_id);
                header("location: " . $this->framework->getUrl("src/mfa.php", true));
                $this->exitAfterHook();
                return;
            }

            // Get RCPRO project ID
            $projectHelper    = new ProjectHelper($this);
            $rcpro_project_id = $projectHelper->ensureProject((int) $project_id);

            // Is auto-register and auto-enroll set?
            $autoEnrollAllowed = $settings->shouldAllowSelfRegistration($project_id) && $settings->shouldEnrollUponRegistration($project_id);

            // Determine whether participant is enrolled in the study.
            $rcpro_participant_id = $auth->get_participant_id();
            $participantIsEnrolled = $participantHelper->enrolledInProject($rcpro_participant_id, $rcpro_project_id);

            // Deactivated participants may keep using existing enrollments but may not be auto-enrolled in new projects
            $participantIsActive = $participantHelper->isParticipantActive($rcpro_participant_id);

            if ( !$participantIsEnrolled && (!$autoEnrollAllowed || !$participantIsActive) ) {
                $this->logEvent("Participant not enrolled", [
                    "rcpro_participant_id" => $rcpro_participant_id,
                    "rcpro_project_id"     => $rcpro_project_id,
                    "participant_active"   => $participantIsActive ? 1 : 0,
                    "instrument"           => $instrument,
                    "event"                => $event_id,
                    "group_id"             => $group_id,
                    "survey_hash"          => $survey_hash,
                    "response_id"          => $response_id,
                    "repeat_instance"      => $repeat_instance
                ]);
                $this->showNotEnrolledPage();
                $this->exitAfterHook();
                return;
            }

            // Enroll participant if auto-enroll is set and participant is not already enrolled
            if ( !$participantIsEnrolled ) {
                try {
                    $participantUsername = $participantHelper->getUserName($rcpro_participant_id);
                    $enrolled            = $projectHelper->enrollParticipant($rcpro_participant_id, $project_id, $group_id, $participantUsername);
                    // The study team is told about this automatic enrollment too, as for
                    // self-registration (issue #156)
                    if ( $enrolled && $enrolled !== -1 ) {
                        $this->notifyAutoEnrollment((int) $project_id);
                    }
                } catch (\Throwable $e) {
                    $this->logEvent("Auto-enrollment failed", [
                        "rcpro_participant_id" => $rcpro_participant_id,
                        "rcpro_project_id"     => $rcpro_project_id,
                        "instrument"           => $instrument,
                        "event"                => $event_id,
                        "group_id"             => $group_id,
                        "survey_hash"          => $survey_hash,
                        "response_id"          => $response_id,
                        "repeat_instance"      => $repeat_instance,
                        "error_code"           => $e->getCode(),
                        "error_message"        => $e->getMessage()
                    ]);
                    $this->showEnrollmentFailedPage();
                    $this->exitAfterHook();
                    return;
                }
             }



            // Determine whether participant is in the appropriate DAG
            if ( isset($group_id) ) {
                $rcpro_link_id = $projectHelper->getLinkId($rcpro_participant_id, $rcpro_project_id);
                $dag           = new DAG($this);
                $rcpro_dag     = $dag->getParticipantDag($rcpro_link_id);

                if ( $group_id !== $rcpro_dag ) {
                    $this->logEvent("Participant wrong DAG", [
                        "rcpro_participant_id" => $rcpro_participant_id,
                        "instrument"           => $instrument,
                        "event"                => $event_id,
                        "group_id"             => $group_id,
                        "project_dag"          => $rcpro_dag,
                        "survey_hash"          => $survey_hash,
                        "response_id"          => $response_id,
                        "repeat_instance"      => $repeat_instance
                    ]);
                    $this->showWrongDagPage();
                    $this->exitAfterHook();
                    return;
                }
            }

            // Log the event in REDCap's logs and the EM logs
            \Logging::logEvent(
                "",
                "",
                "OTHER",
                $record,
                "REDCapPRO User: " . $auth->get_username() . "\n" .
                "Instrument: " . $instrument . "\n",
                "REDCapPRO Survey Accessed",
                "",
                $auth->get_username(),
                $project_id,
                true,
                $event_id
            );
            $this->logEvent("REDCapPRO Survey Accessed", [
                "rcpro_username"  => $auth->get_username(),
                "rcpro_user_id"   => $auth->get_participant_id(),
                "record"          => $record,
                "event"           => $event_id,
                "instrument"      => $instrument,
                "survey_hash"     => $survey_hash,
                "response_id"     => $response_id,
                "repeat_instance" => $repeat_instance
            ]);

            // Add inline style
            echo "<style>
                .swal2-timer-progress-bar {
                    background: " . $this::$COLORS["primary"] . " !important;
                }
                button.swal2-confirm:focus {
                    box-shadow: 0 0 0 3px rgb(144 0 0 / 50%) !important;
                }
                body.swal2-shown > [aria-hidden='true'] {
                    filter: blur(10px);
                }
                body > * {
                    transition: 0.1s filter linear;
                }
                .swal2-styled.swal2-confirm {
                    background-color: " . $this::$COLORS["primary"] . " !important;
                    border-color: " . $this::$COLORS["primary"] . " !important;
                    color: white !important;
                }
            </style>";

            // Initialize Javascript module object
            $this->initializeJavascriptModuleObject();

            // // Transfer language translation keys to Javascript object
            // $this->tt_transferToJavascriptModuleObject([
            //     "timeout_message1",
            //     "timeout_message2",
            //     "timeout_button_text"
            // ]);

            // Add script to control logout of form
            echo "<script src='" . $this->getUrl("src/rcpro_base.js", true) . "'></script>";
            echo "<script>
                window.rcpro.module = " . $this->getJavascriptModuleObjectName() . ";
                window.rcpro.logo = '" . $this->getUrl("images/RCPro_Favicon.svg") . "';
                window.rcpro.logoutPage = '" . $this->getUrl("src/logout.php", true) . "';
                window.rcpro.sessionCheckPage = '" . $this->getUrl("src/session_check.php", true) . "';
                window.rcpro.timeout_minutes = " . $settings->getTimeoutMinutes() . ";
                window.rcpro.warning_minutes = " . $settings->getTimeoutWarningMinutes() . ";
                window.rcpro.timeout_message1 = " . $this->toJavascriptString($this->tt("timeout_message1", ['{SECONDS}'])) . ";
                window.rcpro.timeout_message2 = " . $this->toJavascriptString($this->tt("timeout_message2")) . ";
                window.rcpro.timeout_button_text = " . $this->toJavascriptString($this->tt("timeout_button_text")) . ";
                window.rcpro.initTimeout();
                window.rcpro.initSessionCheck();
            </script>";

            // Fill any @RCPRO-SURVEY-USERNAME fields with the participant's username
            $surveyUsernameTag = new SurveyUsernameTag($this, $project_id);
            $surveyUsernameTag->populateSurveyFields($instrument, $auth->get_username());

            // Participant is not logged into their account
            // Store cookie to return to survey
        } else {
            $survey_url = $this->getSurveyReturnUrl($survey_hash);
            $auth->set_survey_url($survey_url);
            $auth->set_redcap_project_id($project_id);
            $auth->set_data_access_group_id($group_id);
            // Only the survey itself: the rest of the query string, such as pre-fill values, stays in the session
            \Session::savecookie($this->APPTITLE . "_survey_url", APP_PATH_SURVEY_FULL . "?s=" . rawurlencode($survey_hash), 0, TRUE);
            $auth->set_survey_active_state(TRUE);
            header("location: " . $this->getUrl("src/login.php", true) . "&s=$survey_hash");
            $this->exitAfterHook();
            return;
        }
    }

    /**
     * The survey URL a participant returns to after logging in
     *
     * It keeps the rest of the survey URL's query string, such as values that pre-fill the survey
     * (issue #138). The path is always REDCap's survey page, so the URL cannot lead elsewhere.
     *
     * @param string $survey_hash The survey's hash
     * @return string
     */
    public function getSurveyReturnUrl(string $survey_hash) : string
    {
        // The request's own query string: REDCap adds values such as pid to $_GET on survey pages
        parse_str((string) ($_SERVER["QUERY_STRING"] ?? ""), $requested);
        $query      = array_merge([ "s" => $survey_hash ], $requested);
        $query["s"] = $survey_hash;
        return APP_PATH_SURVEY_FULL . "?" . http_build_query($query, "", "&", PHP_QUERY_RFC3986);
    }

    /**
     * Shows the page that tells a logged-in participant they are not enrolled in this study
     *
     * @return void
     */
    public function showNotEnrolledPage() : void
    {
        $ui = new UI($this);
        $ui->ShowParticipantHeader($this->tt("not_enrolled_title"));
        echo "<p style='text-align:center;'>" . $this->tt("not_enrolled_message1") . "<br>";
        $study_contact = $this->getContactPerson($this->tt("not_enrolled_subject"));
        echo $this->tt("not_enrolled_message2");
        if ( isset($study_contact["info"]) ) {
            echo "<br>" . $study_contact["info"];
        }
        echo "</p>";
        $ui->EndParticipantPage();
    }

    /**
     * Shows the page that tells a logged-in participant that the survey is for a record in
     * another Data Access Group
     *
     * @return void
     */
    public function showWrongDagPage() : void
    {
        $ui = new UI($this);
        $ui->ShowParticipantHeader($this->tt("wrong_dag_title"));
        echo "<p style='text-align:center;'>" . $this->tt("wrong_dag_message1") . "<br>";
        $study_contact = $this->getContactPerson($this->tt("wrong_dag_subject"));
        echo $this->tt("not_enrolled_message2");
        if ( isset($study_contact["info"]) ) {
            echo "<br>" . $study_contact["info"];
        }
        echo "</p>";
        $ui->EndParticipantPage();
    }

    /**
     * Shows the page that tells a logged-in participant that their automatic enrollment failed
     *
     * @return void
     */
    public function showEnrollmentFailedPage() : void
    {
        $ui = new UI($this);
        $ui->ShowParticipantHeader($this->tt("enrollment_failed_title"));
        echo "<p style='text-align:center;'>" . $this->tt("enrollment_failed_message1") . "<br>";
        $study_contact = $this->getContactPerson($this->tt("wrong_dag_subject"));
        echo $this->tt("not_enrolled_message2");
        if ( isset($study_contact["info"]) ) {
            echo "<br>" . $study_contact["info"];
        }
        echo "</p>";
        $ui->EndParticipantPage();
    }

    public function redcap_data_entry_form($project_id, $record, $instrument, $event_id, $group_id, $repeat_instance = 1)
    {
        $role = $this->getUserRole($this->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
        if ( $role < 2 ) {
            return;
        }
        echo '<link href="' . $this->getUrl("lib/select2/select2.min.css") . '" rel="stylesheet" />
        <script src="' . $this->getUrl("lib/select2/select2.min.js") . '"></script>';

        $dag        = new DAG($this);
        $rcpro_dag  = $dag->getCurrentDag($this->safeGetUsername(), $project_id);
        $instrument = new Instrument($this, $instrument, $rcpro_dag);
        $instrument->update_form();
    }

    /**
     * Hook that is triggered when a module is enabled in a Project
     * 
     * It creates/updates a LINK entry in the module log. It also makes the user
     * that enabled the EM a manager in the project.
     * 
     * @param mixed $version
     * @param mixed $pid
     * 
     * @return void
     */
    public function redcap_module_project_enable($version, $pid)
    {
        $projectHelper = new ProjectHelper($this);
        if ( !$projectHelper->checkProject($pid) ) {
            $projectHelper->addProject($pid);
        } else {
            $projectHelper->setProjectActive($pid, 1);
        }
        // The user who enables the module becomes a Manager only when the project has none yet:
        // re-enabling it keeps the stored staff roles (GHSA-xw7c-653m-mp6m)
        $username = $this->safeGetUsername();
        $managers = array_filter((array) ($this->getProjectSetting("managers", $pid) ?? []), function ($manager) {
            return trim((string) $manager) !== "";
        });
        $madeManager = $username !== "" && empty($managers);
        if ( $madeManager ) {
            $this->changeUserRole($username, NULL, 3);
        }
        $this->logEvent("Module Enabled", [
            "redcap_user"  => $username,
            "version"      => $version,
            "made_manager" => $madeManager ? 1 : 0
        ]);
    }

    /**
     * Hook that is triggered when a module is disabled in a Project
     * 
     * @param mixed $version
     * @param mixed $pid
     * 
     * @return void
     */
    public function redcap_module_project_disable($version, $project_id)
    {
        $projectHelper = new ProjectHelper($this);
        $projectHelper->setProjectActive($project_id, 0);
        $this->logEvent("Module Disabled", [
            "redcap_user" => $this->safeGetUsername(),
            "version"     => $version
        ]);
    }

    /**
     * Hook that is triggered when the module is enabled system-wide
     * 
     * @param mixed $version
     * 
     * @return void
     */
    public function redcap_module_system_enable($version)
    {
        $this->logEvent("Module Enabled - System", [
            "redcap_user" => $this->safeGetUsername(),
            "version"     => $version
        ]);
    }

    /**
     * Hook that is triggered when the module is disabled system-wide
     * 
     * @param mixed $version
     * 
     * @return void
     */
    public function redcap_module_system_disable($version)
    {
        $this->logEvent("Module Disabled - System", [
            "redcap_user" => $this->safeGetUsername(),
            "version"     => $version
        ]);
    }

    /**
     * This hook controls whether the configure button is displayed.
     * 
     * We want it shown in the control center, but not in projects.
     * 
     * @param mixed $project_id
     * 
     * @return bool
     */

    public function redcap_module_configure_button_display()
    {
        // Hide module configuration button in project context.
        return $this->getProjectId() === null;
    }


    public function redcap_module_link_check_display($project_id, $link)
    {
        if ( $project_id === null ) {
            return $link;
        }
        $role = $this->getUserRole($this->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
        if ( $role > 0 ) {
            return $link;
        }
        return null;
    }

    public function redcap_module_configuration_settings($project_id, $settings)
    {
        if (!empty($project_id)) {
            return $settings;
        }

        $customLanguages = $this->getSubSettings("add-language");
        foreach($settings as &$setting) {
            if ( $setting["key"] === "reserved-language-system" ) {
                foreach ($customLanguages as $language) {
                    if (empty($language["language-code"]) ) {
                        continue;
                    }
                    $setting["choices"][] = [
                        "value" => $language["language-code"],
                        "name" => $language["language-code"]
                    ];
                }
            }
        }

        return $settings;
    }


    //////////////////\\\\\\\\\\\\\\\\\\\       
    /////   EMAIL-RELATED METHODS   \\\\\ 
    //////////////////\\\\\\\\\\\\\\\\\\\


    /**
     * @param string $email
     * @param string|null $subject
     * 
     * @return [type]
     */
    public function createEmailLink(string $email, ?string $subject)
    {
        if ( !isset($subject) ) {
            $subject = $this->tt("email_inquiry_subject");
        }
        $body = "";
        $auth = new Auth($this->APPTITLE);
        if ( $auth->is_logged_in() ) {
            $username = $auth->get_username();
            $body .= $this->tt("email_inquiry_username", $username) . "\n";
        }
        if ( $this->framework->getProjectId() ) {
            $body .= $this->tt("email_inquiry_project_id", $this->framework->getProjectId()) . "\n";
            $body .= $this->tt("email_inquiry_project_title", \REDCap::getProjectTitle());
        }
        $link = "mailto:{$email}?subject=" . rawurlencode($subject) . "&body=" . rawurlencode($body);
        return "<br><strong>Email:</strong> <a href='{$link}'>{$email}</a>";
    }

    /**
     * Gets project contact person's details
     *
     * @param string|null $subject - subject for the email link (a generic subject is used if not provided)
     *
     * @return array of contact details
     */
    public function getContactPerson(?string $subject = null)
    {
        $name  = $this->getProjectSetting("pc-name");
        $email = $this->getProjectSetting("pc-email");
        $phone = $this->getProjectSetting("pc-phone");

        $name_string  = isset($name) && $name !== "" ? "<strong>" . $this->tt("email_contact_name_string") . "</strong>" . $name : "";
        $email_string = isset($email) && $email !== "" ? $this->createEmailLink($email, $subject) : "";
        $phone_string = isset($phone) && $phone !== "" ? "<br><strong>" . $this->tt("email_contact_phone_string") . "</strong>" . $phone : "";
        $info         = "{$name_string} {$email_string} {$phone_string}";

        return [
            "name"         => $name,
            "email"        => $email,
            "phone"        => $phone,
            "info"         => $info,
            // Whether any of name, email or phone is set: a cleared contact is stored as "" (issue #150)
            "has_info"     => $name_string !== "" || $email_string !== "" || $phone_string !== "",
            "name_string"  => $name_string,
            "email_string" => $email_string,
            "phone_string" => $phone_string
        ];
    }

    public function sendEmailUpdateEmail(string $username, string $new_email, string $old_email)
    {
        $settings        = new ProjectSettings($this);
        $subject         = $this->tt("email_update_subject");
        $from            = $settings->getEmailFromAddress();
        $old_email_clean = \REDCap::escapeHtml($old_email);
        $new_email_clean = \REDCap::escapeHtml($new_email);
        $body            = "<html><body><div>
        <p>" . $this->tt("email_update_greeting") . "</p>
        <p>" . $this->tt("email_update_message1") . "<strong> {$username}</strong><br>
            <ul>
                <li><strong>" . $this->tt("email_update_old_email") . "</strong> {$old_email_clean}</li>
                <li><strong>" . $this->tt("email_update_new_email") . "</strong> {$new_email_clean}</li>
            </ul>
        </p>";
        $body .= "<p><strong>" . $this->tt("email_update_message2") . "</strong>";
        if ( $this->framework->getProjectId() ) {
            $study_contact = $this->getContactPerson($this->tt("email_update_subject"));
            if ( isset($study_contact["info"]) ) {
                $body .= "<br>" . $study_contact["info"];
            }
        }
        $body .= "</p></div></body></html>";

        try {
            return \REDCap::email($this->asEmailAddress($new_email), $from, $subject, $body, $this->asEmailAddress($old_email));
        } catch ( \Exception $e ) {
            $this->logError("Error sending email reset email", $e);
        }
    }

    /**
     * A string as a JavaScript string literal, safe inside an inline script
     *
     * Translations can contain quotes and line breaks (issue #120). Bytes that are not valid
     * UTF-8 are replaced, so a badly encoded language file cannot stop the script
     *
     * @param string $value
     * @return string
     */
    public function toJavascriptString(string $value) : string
    {
        return json_encode($value, JSON_HEX_TAG | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_HEX_AMP | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    }

    /**
     * Send new participant email to set password
     * 
     * This acts as an email verification process as well
     * 
     * @param string $username
     * @param string $email
     * @param string $fname
     * @param string $lname
     * @param string $surveyHash
     * 
     * @return bool|NULL
     */
    public function sendNewParticipantEmail(string $username, string $email, string $fname, string $lname, string $surveyHash = "")
    {
        // generate token
        try {

            $settings = new ProjectSettings($this);

            $participantHelper    = new ParticipantHelper($this);
            $rcpro_participant_id = $participantHelper->getParticipantIdFromUsername($username);
            $hours_valid          = 24;
            $token                = $participantHelper->getOrCreateResetToken($rcpro_participant_id, $hours_valid);

            // create email
            $subject = $this->tt("email_new_participant_subject");
            $from    = $settings->getEmailFromAddress();
            $body    = "<html><body><div>
            <p>" . $this->tt("email_new_participant_greeting", [
                // tt() escapes the names, which some callers pass as stored, HTML-escaped (issue #128)
                html_entity_decode($fname, ENT_QUOTES),
                html_entity_decode($lname, ENT_QUOTES)
            ]) . "
            <br>" . $this->tt("email_new_participant_message1") . "
            <br>" . $this->tt("email_new_participant_message2") . " <strong>$username</strong>
            <br>" . $this->tt("email_new_participant_message3") . "</p>

            <p>" . $this->tt("email_new_participant_message4") . "
            <br>" . $this->tt("email_new_participant_message5") . " 
            <a href='" . $this->getUrl("src/create-password.php", true) . "&t=$token" . (!empty($surveyHash) ? "&s=$surveyHash" : "") . "'>" . $this->tt("email_new_participant_link_text") . "</a>
            <br>" . $this->tt("email_new_participant_message6", $hours_valid) . "</p>
            <br>";
            $body .= "<p>" . $this->tt("email_new_participant_message7");
            if ( $this->framework->getProjectId() ) {
                $study_contact = $this->getContactPerson($subject);
                if ( isset($study_contact["info"]) ) {
                    $body .= "<br>" . $study_contact["info"];
                }
            }
            $body .= "</p></div></body></html>";

            return \REDCap::email($this->asEmailAddress($email), $from, $subject, $body);
        } catch ( \Exception $e ) {
            $this->logError("Error sending new participant email", $e);
        }
    }

    /**
     * Send an email with a link for the participant to reset their email
     * 
     * @param mixed $rcpro_participant_id
     * @param bool $selfInitiated whether the participant initiated the password reset vs a staff member
     * 
     * @return mixed
     */
    public function sendPasswordResetEmail($rcpro_participant_id, $selfInitiated = false)
    {
        try {

            $settings          = new ProjectSettings($this);
            $participantHelper = new ParticipantHelper($this);

            // generate token
            $token          = $participantHelper->getOrCreateResetToken($rcpro_participant_id);
            $to             = $participantHelper->getEmail($rcpro_participant_id);
            $username       = $participantHelper->getUserName($rcpro_participant_id);
            $username_clean = \REDCap::escapeHtml($username);

            // create email
            $subject = $this->tt("email_password_reset_subject");
            $from    = $settings->getEmailFromAddress();
            $body    = "<html><body><div>
            <p>" . $this->tt("email_password_reset_greeting") . "
            <br>" . $this->tt("email_password_reset_message1") . "<br>
            <br>" . $this->tt("email_password_reset_message2") . "
            <br>" . $this->tt("email_password_reset_message3") . "<strong>{$username_clean}</strong>
            <br>
            <br>" . $this->tt("email_password_reset_message4") . "<a href='" . $this->getUrl("src/reset-password.php", true) . "&t={$token}'>" . $this->tt("email_password_reset_link_text") . "</a>
            <br><em>" . $this->tt("email_password_reset_message5") . "<a href='" . $this->getUrl("src/forgot-password.php", true) . "'>" . $this->tt("request_new_link") . "</a>
            </em></p><br>";
            $body .= "<p>" . $this->tt("email_password_reset_message6");
            if ( $this->framework->getProjectId() ) {
                $study_contact = $this->getContactPerson($subject);
                if ( isset($study_contact["info"]) ) {
                    $body .= "<br>" . $study_contact["info"];
                }
            }
            $body .= "</p></div></body></html>";

            $result = \REDCap::email($this->asEmailAddress($to), $from, $subject, $body);
            $status = $result ? "Sent" : "Failed to send";

            // Get current project (or "system" if initiated in the control center)
            $current_pid = $this->getProjectId() ?? "system";

            // Get REDCap User's username if not initiated by participant
            $redcap_user = $selfInitiated ? null : $this->safeGetUsername();

            // Get all projects to which participant is currently enrolled
            $project_ids = $participantHelper->getEnrolledProjects($rcpro_participant_id);
            foreach ( $project_ids as $project_id ) {
                $this->logEvent("Password Reset Email - {$status}", [
                    "rcpro_participant_id"  => $rcpro_participant_id,
                    "rcpro_username"        => $username_clean,
                    "rcpro_email"           => $to,
                    "redcap_user"           => $redcap_user,
                    "project_id"            => $project_id,
                    "initiating_project_id" => $current_pid
                ]);
            }
            return $result;
        } catch ( \Exception $e ) {
            $this->logEvent("Password Reset Failed", [
                "rcpro_participant_id" => $rcpro_participant_id,
                "redcap_user"          => $redcap_user
            ]);
            $this->logError("Error sending password reset email", $e);
        }
    }

    /**
     * Sends an email that just contains the participant's username.
     * 
     * @param string $email
     * @param string $username
     * 
     * @return bool|NULL success or failure
     */
    public function sendUsernameEmail(string $email, string $username)
    {

        $settings = new ProjectSettings($this);

        $subject = $this->tt("email_username_subject");
        $from    = $settings->getEmailFromAddress();
        $body    = "<html><body><div>
        <p>" . $this->tt("email_username_greeting") . "</p>
        <p>" . $this->tt("email_username_message1") . "<strong> {$username}</strong><br>
        " . $this->tt("email_username_message2") . "</p>

        <p>" . $this->tt("email_username_message3") . "<br><br>";

        $body .= $this->tt("email_username_message4");
        if ( $this->framework->getProjectId() ) {
            $study_contact = $this->getContactPerson($subject);
            if ( isset($study_contact["info"]) ) {
                $body .= "<br>" . $study_contact["info"];
            }
        }
        $body .= "</p></div></body></html>";

        try {
            return \REDCap::email($this->asEmailAddress($email), $from, $subject, $body);
        } catch ( \Exception $e ) {
            $this->logError("Error sending username email", $e);
        }
    }


    /**
     * Sends an email that contains the MFA token.
     * 
     * @param string $email
     * @param int $token
     * 
     * @return bool|NULL success or failure
     */
    public function sendMfaTokenEmail(string $email, int $token)
    {
        $settings = new ProjectSettings($this);

        $subject = $this->tt("mfa_email1");
        $from    = $settings->getEmailFromAddress();
        $body    = "<html><body><div>
        <p>" . $this->tt('mfa_email2') . "</p>
        <p>" . $this->tt('mfa_email3') . " <strong> {$token}</strong><br></p>
        <p><em>" . $this->tt('mfa_email4') . "</em></p><br><br>";

        $body .= '<p>' . $this->tt('mfa_email5') . '</p>';
        if ( $this->framework->getProjectId() ) {
            $study_contact = $this->getContactPerson($subject);
            if ( isset($study_contact["info"]) ) {
                $body .= "<br>" . $study_contact["info"];
            }
        }
        $body .= "</p></div></body></html>";

        try {
            return \REDCap::email($this->asEmailAddress($email), $from, $subject, $body);
        } catch ( \Exception $e ) {
            $this->logError("Error sending MFA token email", $e);
        }
    }

    /**
     * Send an email with a link for the participant to get Authenticator App information / QR code
     * 
     * @param mixed $rcpro_participant_id
     * 
     * @return mixed
     */
    public function sendAuthenticatorAppInfoEmail($rcpro_participant_id)
    {
        try {

            $settings          = new ProjectSettings($this);
            $participantHelper = new ParticipantHelper($this);

            // generate token
            $token = $participantHelper->createAuthenticatorAppInfoToken($rcpro_participant_id);
            $to    = $participantHelper->getEmail($rcpro_participant_id);

            // create email
            $subject = $this->tt("email_authenticator_app_mfa_info_subject");
            $from    = $settings->getEmailFromAddress();
            $body    = "<html><body><div>
            <p>" . $this->tt("email_authenticator_app_mfa_info_greeting") . "
            <br>" . $this->tt("email_authenticator_app_mfa_info_message1") . "<br>
            <br>" . $this->tt("email_authenticator_app_mfa_info_message2") . "
            <br>
            <br>" . $this->tt("email_authenticator_app_mfa_info_message5") . "<a href='" . $this->getUrl("src/authenticator-app-info.php", true) . "&t={$token}'>" . $this->tt("email_authenticator_app_mfa_info_link_text") . "</a>
            </p><br>";
            $body .= "<p>" . $this->tt("email_authenticator_app_mfa_info_message4");
            if ( $this->framework->getProjectId() ) {
                $study_contact = $this->getContactPerson($subject);
                if ( isset($study_contact["info"]) ) {
                    $body .= "<br>" . $study_contact["info"];
                }
            }
            $body .= "</p></div></body></html>";

            return \REDCap::email($this->asEmailAddress($to), $from, $subject, $body);
        } catch ( \Exception $e ) {
            $this->logError("Error sending Authenticator App information email", $e);
        }
    }


    /**
     * Tells the study team about an automatic enrollment at survey access, if the project has an
     * address for that (issue #156)
     *
     * @param int $project_id
     * @return void
     */
    public function notifyAutoEnrollment(int $project_id) : void
    {
        $settings      = new ProjectSettings($this);
        $emailToNotify = $settings->getAutoEnrollNotificationEmail($project_id);
        if ( !empty($emailToNotify) ) {
            $this->sendAutoEnrollNotificationEmail($emailToNotify, $project_id);
        }
    }

    /**
     * An email address as text, for sending: participants' addresses are stored HTML-escaped,
     * so an address with ' or & would otherwise be sent to as "&#039;" or "&amp;" (issue #177)
     *
     * @param string|null $address
     * @return string
     */
    public function asEmailAddress(?string $address) : string
    {
        return html_entity_decode((string) $address, ENT_QUOTES);
    }

    public function sendAutoEnrollNotificationEmail(string $email, $project_id)
    {
        $settings = new ProjectSettings($this);
        $subject  = "REDCapPRO Auto-Enrollment";
        $from     = $settings->getEmailFromAddress();
        $body     = "<html><body><div>
        <p>This is a notification that a participant has been automatically enrolled in your project.</p>
        <p><strong>Project ID</strong>: " . $project_id . "</p>
        <p><strong>Project Title</strong>: " . $this->framework->getProject($project_id)->getTitle() . "</p>
        <br>
        <a href='" . $this->framework->getUrl('src/manage.php?PID=' . $project_id) . "'>Click here to manage your REDCapPRO participants</a>
        </div></body></html>";

        try {
            return \REDCap::email($this->asEmailAddress($email), $from, $subject, $body);
        } catch ( \Exception $e ) {
            $this->logError("Error sending auto-enroll notificaiton email", $e);
        }
    }

    /////////////////////\\\\\\\\\\\\\\\\\\\\\\       
    /////   REDCAP USER-RELATED METHODS   \\\\\ 
    /////////////////////\\\\\\\\\\\\\\\\\\\\\\

    /**
     * Updates the role of the given REDCap user 
     * 
     * @param string $username
     * @param string|NULL $oldRole This is just for logging purposes
     * @param string $newRole
     * 
     * @return void
     */
    public function changeUserRole(string $username, ?string $oldRole, string $newRole)
    {
        // FIX: PHP 8 fix
        try {
            $roles = array(
                "3" => $this->getProjectSetting("managers") ?? array( '' ),
                "2" => $this->getProjectSetting("users") ?? array( '' ),
                "1" => $this->getProjectSetting("monitors") ?? array( '' )
            );

            $oldRole = strval($oldRole);
            $newRole = strval($newRole);

            // Roles are stored and looked up by the lower-case username (issue #144)
            $storedUsername = strtolower($username);
            foreach ( $roles as $role => $users ) {
                $roles[$role] = array_values(array_filter((array) $users, function ($user) use ($storedUsername) {
                    return strtolower((string) $user) !== $storedUsername;
                }));
            }
            if ( $newRole !== "0" ) {
                $roles[$newRole][] = $storedUsername;
            }

            $this->setProjectSetting("managers", $roles["3"]);
            $this->setProjectSetting("users", $roles["2"]);
            $this->setProjectSetting("monitors", $roles["1"]);

            $this->logEvent("Changed user role", [
                "redcap_user"            => $this->safeGetUsername(),
                "redcap_user_acted_upon" => $username,
                "old_role"               => $oldRole,
                "new_role"               => $newRole
            ]);
        } catch ( \Exception $e ) {
            $this->logError("Error changing user role", $e);
        }
    }

    /**
     * Gets the full name of REDCap user with given username
     * 
     * @param string $username
     * 
     * @return string|null Full Name
     */
    public function getUserFullname(string $username)
    {
        $SQL = 'SELECT CONCAT(user_firstname, " ", user_lastname) AS name FROM redcap_user_information WHERE username = ?';
        try {
            $result = $this->query($SQL, [ $username ]);
            return $result->fetch_assoc()["name"];
        } catch ( \Exception $e ) {
            $this->logError("Error getting user full name", $e);
        }
    }

    /**
     * Gets the REDCap users with rights in the current project
     *
     * The framework's $project->getUsers() throws if any user in the project
     * has no row in redcap_user_information (e.g., an LDAP/Shibboleth user who
     * was added to the project before ever logging in), so we query directly.
     *
     * @return array of [username, fullname, email]
     */
    public function getProjectUsers()
    {
        $SQL    = 'SELECT LOWER(r.username) AS username,
                COALESCE(CONCAT(i.user_firstname, " ", i.user_lastname), "") AS fullname,
                COALESCE(i.user_email, "") AS email
            FROM redcap_user_rights r
            LEFT JOIN redcap_user_information i ON i.username = r.username
            WHERE r.project_id = ?
            ORDER BY r.username';
        $result = $this->query($SQL, [ $this->framework->requireProjectId() ]);
        $users  = [];
        while ( $row = $result->fetch_assoc() ) {
            $users[] = $row;
        }
        return $users;
    }

    /**
     * Gets the REDCapPRO role for the given REDCap user
     * @param string $username REDCap username
     * 
     * @return int role
     */
    public function getUserRole(string $username)
    {
        return $this->getUserRoles([ $username ])[$username];
    }

    /**
     * Gets the REDCapPRO role of each of the given REDCap users in the current project
     *
     * The staff lists are read once, so a table of users costs one superuser check per user
     * instead of several queries each.
     *
     * @param string[] $usernames
     * @return array<string, int> role by username, as given (3=admin/manager, 2=user, 1=monitor, 0=none)
     */
    public function getUserRoles(array $usernames) : array
    {
        // Read only when a user is not a superuser: outside a project there are no lists to read
        $lists = null;
        $readLists = function () : array {
            // REDCap usernames are not case-sensitive, and the staff list stores them in lower case (issue #144)
            $lower = function ($list) : array {
                return array_flip(array_map(function ($user) {
                    return strtolower((string) $user);
                }, (array) $list));
            };
            // FIX: PHP 8 fix
            return [
                $lower($this->framework->getProjectSetting("managers") ?? array( '' )),
                $lower($this->framework->getProjectSetting("users") ?? array( '' )),
                $lower($this->framework->getProjectSetting("monitors") ?? array( '' )),
            ];
        };

        $roles = [];
        foreach ( $usernames as $username ) {
            $username = (string) $username;
            if ( empty($username) ) {
                $roles[$username] = 0;
                continue;
            }
            try {
                if ( $this->framework->getUser($username)->isSuperUser() ) {
                    $roles[$username] = 3;
                    continue;
                }
            } catch ( \Throwable $e ) {
                // No redcap_user_information row (e.g., a user added to the project
                // who has never logged in) - fall through to the project settings
            }
            $lists ??= $readLists();
            [ $managers, $users, $monitors ] = $lists;
            $key = strtolower($username);
            if ( isset($managers[$key]) ) {
                $roles[$username] = 3;
            } elseif ( isset($users[$key]) ) {
                $roles[$username] = 2;
            } elseif ( isset($monitors[$key]) ) {
                $roles[$username] = 1;
            } else {
                $roles[$username] = 0;
            }
        }
        return $roles;
    }


    //////////////////\\\\\\\\\\\\\\\\\\\       
    /////   MISCELLANEOUS METHODS   \\\\\ 
    //////////////////\\\\\\\\\\\\\\\\\\\

    /**
     * Returns all REDCap users of the module (all staff)
     * 
     * @return [array]
     */
    public function getAllUsers()
    {
        $projects = $this->framework->getProjectsWithModuleEnabled();
        $staff    = $this->getStaff();
        $allUsers = $this->getAllUserInfo();
        $users    = array();
        foreach ( $projects as $pid ) {
            $all_staff = $staff[$pid]["allStaff"];
            foreach ( (array) $all_staff as $user ) {
                // Roles are stored by the lower-case username (issue #144)
                $user = strtolower((string) $user);
                if ( isset($users[$user]) ) {
                    array_push($users[$user]['projects'], $pid);
                } else {
                    $newUser      = $allUsers[$user] ?? [ 'username' => $user, 'email' => '', 'name' => '' ];
                    $newUser['projects'] = [ $pid ];
                    $users[$user] = $newUser;
                }
            }
        }
        return $users;
    }

    public function getAllUserInfo() {
        $sql = 'SELECT username, user_email AS email, CONCAT(user_firstname, " ", user_lastname) AS name FROM redcap_user_information';
        $result = $this->framework->query($sql, []);
        $userInfo = [];
        while ($row = $result->fetch_assoc()) {
            $userInfo[strtolower($row['username'])] = $row;
        }
        return $userInfo;
    }

    public function getStaff()
    {
        try {
            $sql      = "SELECT * FROM redcap_external_module_settings 
                WHERE external_module_id = (SELECT external_module_id FROM redcap_external_modules WHERE directory_prefix = ?) 
                AND `key` in ('managers', 'users', 'monitors')";
            $result   = $this->framework->query($sql, [ $this->framework->getModuleInstance()->PREFIX ]);
            $staff    = [];
            while ($row = $result->fetch_assoc()) {
                $thisStaff                              = json_decode($row['value']);
                $staff[$row['project_id']][$row['key']] = $thisStaff;
                if (!isset($staff[$row['project_id']]['allStaff'])) {
                    $staff[$row['project_id']]['allStaff'] = [];
                }
                $staff[$row['project_id']]['allStaff'] = array_merge($staff[$row['project_id']]['allStaff'], $thisStaff);
            }
            
            return $staff;
        } catch (\Exception $e) {
            $this->module->logError("Error getting staff", $e);
        }
    }

    /**
     * Initializes the JSMO, and makes its ajax() retry read-only actions once
     * if the response could not be parsed as JSON.
     *
     * When REDCap is installed at the web root and a project's record list
     * cache has not been built, REDCap redirects the module's ajax request to
     * build the cache (Records::determineBuildRecordListCache), so the first
     * request in that project returns HTML instead of JSON. The cache exists
     * by then, so a second attempt succeeds.
     *
     * @return void
     */
    public function initializeJavascriptModuleObject()
    {
        parent::initializeJavascriptModuleObject();
        ?>
        <script>
            (function (module, retryActions) {
                const ajax = module.ajax;
                if (typeof ajax !== 'function' || ajax.rcproRetry) {
                    return;
                }
                module.ajax = function (action, payload) {
                    return ajax(action, payload).catch(function (error) {
                        if (error instanceof SyntaxError && retryActions.includes(action)) {
                            return ajax(action, payload);
                        }
                        throw error;
                    });
                };
                module.ajax.rcproRetry = true;
            })(<?= $this->getJavascriptModuleObjectName() ?>, <?= json_encode(self::AJAX_RETRY_ACTIONS) ?>);
        </script>
        <?php
    }

    public function safeGetUsername() : string
    {
        try {
            return $this->framework->getUser()->getUsername() ?? "";
        } catch ( \Throwable $e ) {
            return "";
        }
    }

    /**
     * Logs errors thrown during operation
     * 
     * @param string $message
     * @param \Throwable $e
     * 
     * @return void
     */
    public function logError(string $message, \Throwable $e)
    {
        if ( empty($message) ) {
            $message = 'Error';
        }
        $params = [
            "error_code"    => $e->getCode(),
            "error_message" => $e->getMessage(),
            "error_file"    => $e->getFile(),
            "error_line"    => $e->getLine(),
            "error_string"  => $e->__toString(),
            "redcap_user"   => $this->safeGetUsername(),
            "module_token"  => $this->getModuleToken()
        ];
        if ( isset($e->rcpro) ) {
            $params = array_merge($params, [ 'rcpro' => $e->rcpro ]);
        }
        $this->logEvent($message, $params);
    }

    /**
     * Logs form submission attempts by the user
     * 
     * @param string $message
     * @param array $parameters
     * 
     * @return void
     */
    public function logForm(string $message, $parameters)
    {
        $logParameters = array();
        foreach ( $parameters as $key => $value ) {
            $logParameters[$key] = \REDCap::escapeHtml($value);
        }
        $logParametersString = json_encode($logParameters);
        $this->logEvent($message, [
            "parameters"   => $logParametersString,
            "redcap_user"  => $this->safeGetUsername(),
            "module_token" => $this->getModuleToken()
        ]);
    }

    /**
     * Logs an event 
     * 
     * @param string $message
     * @param array $parameters
     * 
     * @return mixed
     */
    public function logEvent(string $message, array $parameters)
    {
        $parameters["module_token"] = $this->getModuleToken();
        $parameterNames             = array_keys($parameters) ?? [];
        $parameterNames[]           = "message";
        $throttleSQL                = implode(" = ? AND ", $parameterNames) . " = ? AND (project_id IS NULL OR project_id IS NOT NULL)";
        $throttleParams             = array_values($parameters) ?? [];
        $throttleParams[]           = $message;
        if ( !$this->framework->throttle($throttleSQL, $throttleParams, 2, 1) ) {
            return $this->log($message, $parameters);
        }
        return null;
    }

    /**
     * Logs a password reset or username email that someone asked for without logging in, unless
     * the participant has already been sent REMINDER_EMAIL_LIMIT of them within
     * REMINDER_EMAIL_PERIOD_SECONDS (GHSA-54q5-pv48-6vqh). The caller sends the email only when
     * this returns true, and shows the same message either way.
     *
     * The row is written with log(), not logEvent(), whose de-duplication would leave rows out.
     *
     * @param string $message e.g. "Password Reset Email Sent"
     * @param array $parameters must include rcpro_participant_id
     * @return bool whether the email may be sent
     */
    public function logReminderEmailIfAllowed(string $message, array $parameters) : bool
    {
        $rcpro_participant_id = (int) ($parameters["rcpro_participant_id"] ?? 0);
        try {
            $limited = $this->framework->throttle(
                "message = ? AND rcpro_participant_id = ? AND (project_id IS NULL OR project_id IS NOT NULL)",
                [ $message, $rcpro_participant_id ],
                self::REMINDER_EMAIL_PERIOD_SECONDS,
                self::REMINDER_EMAIL_LIMIT
            );
            if ( $limited ) {
                $this->logEvent("Email Not Sent - Limit Reached", [
                    "rcpro_participant_id" => $rcpro_participant_id,
                    "email_type"           => $message
                ]);
                return false;
            }
            $parameters["module_token"] = $this->getModuleToken();
            $this->log($message, $parameters);
            return true;
        } catch ( \Throwable $e ) {
            $this->logError("Error checking the email limit", $e);
            return false;
        }
    }

    /**
     * Retrieves token used to validate logs created by this module
     * 
     * @return string
     */
    public function getModuleToken()
    {
        $moduleToken = $this->getSystemSetting("module_token");
        if ( !isset($moduleToken) ) {
            $moduleToken = $this->createModuleToken();
            $this->saveModuleToken($moduleToken);
        }
        return $moduleToken;
    }

    private function saveModuleToken(string $moduleToken)
    {
        $this->setSystemSetting("module_token", $moduleToken);
    }

    /**
     * Creates token used by module to validate logs
     * 
     * @return string
     */
    private function createModuleToken()
    {
        return bin2hex(random_bytes(64));
    }

    /**
     * If moving from an early version of the module, need to update existing
     * logs with the module token
     * 
     * @return null
     */
    private function updateLogsWithToken()
    {
        $logs = $this->queryLogs("SELECT log_id WHERE module_token IS NULL");
        while ( $row = $logs->fetch_assoc() ) {
            $SQL = "INSERT INTO redcap_external_modules_log_parameters (log_id, name, value) VALUES (?, ?, ?)";
            $this->query($SQL, [ $row["log_id"], "module_token", $this->getModuleToken() ]);
        }
    }

    /**
     * Automatically include check for module token in any select query
     * 
     * @param string $select_statement
     * @param array $params
     * @param bool $use_querylogs - whether to use queryLogs() or query()
     * 
     * @return mixed
     */
    public function selectLogs(string $selectStatement, array $params, bool $use_querylogs = true)
    {
        $verb                     = stripos($selectStatement, " where ") === false ? " WHERE" : " AND";
        $selectStatementValidated = $selectStatement . $verb . " module_token = ?";
        array_push($params, $this->getModuleToken());
        if ( $use_querylogs ) {
            return $this->queryLogs($selectStatementValidated, $params);
        } else {
            return $this->query($selectStatementValidated, $params);
        }
    }

    public function countLogsValidated(string $whereClause, array $params)
    {
        $verb                 = (empty($whereClause) || trim($whereClause) === "") ? "" : " AND";
        $whereClauseValidated = $whereClause . $verb . " module_token = ?";
        array_push($params, $this->getModuleToken());
        return $this->countLogs($whereClauseValidated, $params);
    }

    public function validateIniFileFromEdocId($edocId, $processSections = false)
    {
        try {
            [$mimeType, $filename, $fileContent] = \REDCap::getFile($edocId);
            $result = parse_ini_string($fileContent, $processSections);
            return !empty($result);
        } catch ( \Throwable $e ) {
            $this->logError("Error parsing INI file from edoc ID: {$edocId}", $e);
            return false;
        }
    }

    private function validateCustomLanguageSettings($settings)
    {
        $language = new Language($this);
        $builtInLanguages = $language->getBuiltInLanguages(false);
        $existingCustomLanguages   = [];
        $customLanguageEntries = $settings["add-language"];
        $customLanguageCodes   = $settings["language-code"];
        $customLanguageFiles   = $settings["language-file"];
        $customLanguageDirections = $settings["language-direction"];
        $customLanguageActiveFlags = $settings["language-active"];
        foreach ( $customLanguageEntries as $index => $entry ) {
            $thisCode = $customLanguageCodes[$index];
            $thisFile = $customLanguageFiles[$index];
            $thisDirection = $customLanguageDirections[$index];
            $thisActive = $customLanguageActiveFlags[$index];
            if (empty($thisCode)) {
                continue;
            }
            if (in_array($thisCode, array_keys($builtInLanguages))) {
                return "Custom language code {".$this->escape($thisCode)."} cannot be the same as a built-in REDCap language code.";
            }
            if (in_array($thisCode, $existingCustomLanguages)) {
                return "Duplicate custom language code: {".$this->escape($thisCode)."}.";
            }
            if (empty($thisFile) && $thisActive) {
                return "Each active custom language must have a language file. Please deactivate if you wish to delete the file.";
            }
            if ( !empty($thisFile) && !$this->validateIniFileFromEdocId($thisFile) ) {
                return "Language file for language {".$this->escape($thisCode)."} is not a valid INI file.";
            }
            if ( empty($thisDirection) ) {
                return "Language direction must be specified.";
            }
            $existingCustomLanguages[] = $thisCode;
        }
        return null;
    }

    /**
     * Why a stored file cannot be used as the header logo
     *
     * @param mixed $file what \REDCap::getFile() returned: [mime type, name, contents], or false
     *                    (or nothing) when the file could not be found or read
     *
     * @return string|null the reason, or null when the file can be used
     */
    public static function headerLogoFileProblem($file) : ?string
    {
        $contents = is_array($file) ? (string) ($file[2] ?? "") : "";
        if ( $contents === "" ) {
            return self::HEADER_LOGO_UNREADABLE;
        }
        if ( !in_array($file[0] ?? null, self::HEADER_LOGO_TYPES, true) ) {
            return "The header logo must be a JPG, PNG, GIF, SVG or WebP image.";
        }
        if ( strlen($contents) > self::HEADER_LOGO_MAX_BYTES ) {
            return "The header logo must not be larger than 2 MB.";
        }
        return null;
    }

    /**
     * Make sure settings meet certain conditions.
     * 
     * This is called when a user clicks "Save" in either system or project
     * configuration.
     * 
     * @param array $settings Array of settings user is trying to set
     * 
     * @return string|null if not null, the error message to show to user
     */
    function validateSettings($settings)
    {

        $message = NULL;

        // System settings
        // Enforce limits on setting values
        if ( empty($this->getProjectId()) ) {
            // A value that is not a number (or, where one is needed, not a whole number) fails the
            // same check as one that is too small: compared with a number, "abc" is neither (issue #135)
            $isNumber      = function ($value) : bool {
                return is_numeric(is_string($value) ? trim($value) : $value);
            };
            // As REDCap's "integer" validation, which allows leading zeros such as "05"
            $isWholeNumber = function ($value) : bool {
                return is_int($value) || (is_string($value) && preg_match('/^[-+]?\d+$/', trim($value)) === 1);
            };
            if ( isset($settings["warning-time"]) && (!$isNumber($settings["warning-time"]) || $settings["warning-time"] <= 0) ) {
                $message = "The warning time must be a positive number.";
            }
            if ( isset($settings["timeout-time"]) && (!$isNumber($settings["timeout-time"]) || $settings["timeout-time"] <= 0) ) {
                $message = "The timeout time must be a positive number.";
            }
            $timeoutTime = $settings["timeout-time"] ?? REDCapPRO::DEFAULT_TIMEOUT_MINUTES; 
            if ( isset($settings['timeout-time-maximum'])
                && (!$isNumber($settings['timeout-time-maximum']) || ($isNumber($timeoutTime) && $settings['timeout-time-maximum'] < $timeoutTime)) ) {
                $message = "The timeout time maximum must be greater than or equal to the timeout time.";
            }
            if ( isset($settings["password-length"]) && (!$isWholeNumber($settings["password-length"]) || $settings["password-length"] < 8) ) {
                $message = "The minimum password length must be a positive integer greater than or equal to 8.";
            }
            if ( isset($settings["login-attempts"]) && (!$isWholeNumber($settings["login-attempts"]) || $settings["login-attempts"] < 1) ) {
                $message = "The minimum setting for login attempts is 1.";
            }
            if ( isset($settings["lockout-seconds"]) && (!$isWholeNumber($settings["lockout-seconds"]) || $settings["lockout-seconds"] < 0) ) {
                $message = "The minimum lockout duration is 0 seconds.";
            }
            $site_key   = trim($settings["recaptcha-site-key"] ?? '');
            $secret_key = trim($settings["recaptcha-secret-key"] ?? '');
            $project_id = trim($settings["recaptcha-project-id"] ?? '');
            $api_key    = trim($settings["recaptcha-api-key"] ?? '');
            $threshold  = trim($settings["recaptcha-score-threshold"] ?? '');
            if ( $site_key !== '' && $secret_key === '' && ($project_id === '' || $api_key === '') ) {
                $message = "You must enter either a Google Cloud project ID and API key (reCAPTCHA Enterprise) or a secret key (legacy) if you enter a site key.";
            }
            if ( ($project_id === '') !== ($api_key === '') ) {
                $message = "You must enter both a Google Cloud project ID and an API key to use reCAPTCHA Enterprise.";
            }
            if ( $site_key === '' && ($secret_key !== '' || $project_id !== '' || $api_key !== '') ) {
                $message = "You must enter a site key to use reCAPTCHA.";
            }
            if ( $threshold !== '' && (!is_numeric($threshold) || $threshold < 0 || $threshold > 1) ) {
                $message = "The reCAPTCHA score threshold must be a number between 0 and 1.";
            }

            // The system header logo is shown inline on every participant page
            if ( !empty($settings["system-header-logo-file"]) ) {
                try {
                    $logoMessage = self::headerLogoFileProblem(\REDCap::getFile($settings["system-header-logo-file"]));
                } catch ( \Throwable $e ) {
                    $logoMessage = self::HEADER_LOGO_UNREADABLE;
                }
                if ( $logoMessage !== null ) {
                    $message = $logoMessage;
                }
            }

            $customLanguageMessage = $this->validateCustomLanguageSettings($settings);
            if ($customLanguageMessage !== null) {
                $message = $customLanguageMessage;
            }

        } elseif ( !$this->currentUserIsAdmin() ) {
            // Project settings (staff roles, MFA, API, self-registration) are changed on the Settings and
            // Study Staff pages, which check REDCapPRO roles. Saving them through the External Module
            // configuration endpoint would skip those checks.
            $message = "REDCapPRO project settings can only be changed on the REDCapPRO Settings and Study Staff pages.";
        }

        // Log configuration save attempt
        $logParameters = [
            "parameters"  => json_encode($settings),
            "redcap_user" => $this->safeGetUsername(),
            "success"     => is_null($message)
        ];
        // Not "message": the framework takes that as the log's message and drops it (issue #136)
        if ( !is_null($message) ) {
            $logParameters["validation_message"] = $message;
        }
        $this->logEvent("Configuration Saved", $logParameters);

        return $message;
    }

    public function includeFont()
    {
        echo '<link rel="preconnect" href="https://fonts.googleapis.com">' .
            '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>' .
            '<link href="https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible:ital,wght@0,400;0,700;1,400;1,700&display=swap" rel="stylesheet">' .
            '<style> body, a, a:visited, a.nav-link { font-family: "Atkinson Hyperlegible", sans-serif !important; } </style>';
    }

    public function getProjectlessUrl(string $path, bool $noAuth, bool $useApiEndpoint)
    {
        $pid = $_GET['pid'];
        unset($_GET['pid']);
        $result      = $this->framework->getUrl($path, true, true);
        $_GET['pid'] = $pid;
        return $result;
    }

    /**
     * To create test logs in the database. Mostly for testing/debugging
     * @param int $numberToCreate number of logs to create
     * @return bool success
     */
    public function createTestLogs(int $numberToCreate) : bool
    {
        $message = "TEST";
        $projects = [ NULL, 51 ];
        $redcap_users = [ "test_user", "test" ];
        $fname        = "Test";
        $lname        = "Person";
        $rcpro_participant_ids = [ 1, 2, 3, 4, 5 ];
        $rcpro_usernames       = [ 'test1', 'test2' ];
        try {
            for ( $i = 0; $i < $numberToCreate; $i++ ) {
                $parameters = [
                    "project_id"           => $projects[array_rand($projects)],
                    "pid"                  => $projects[array_rand($projects)],
                    "redcap_user"          => $redcap_users[array_rand($redcap_users)],
                    "rcpro_participant_id" => $rcpro_participant_ids[array_rand($rcpro_participant_ids)],
                    "rcpro_username"       => $rcpro_usernames[array_rand($rcpro_usernames)],
                    "fname"                => $fname,
                    "lname"                => $lname
                ];
                $this->logEvent($message, $parameters);
            }
            return true;
        } catch (\Throwable $e) {
            $this->logError("Error Creating Test Logs", $e);
            return false;
        }
    }

    public function removeTestLogs() : bool
    {
        try {
            $token = $this->getModuleToken();
            $this->framework->removeLogs("module_token = ? AND message = 'TEST'", [ $token ]);
            return true;
        } catch (\Throwable $e) {
            $this->logError('Error Removing Test Logs', $e);
            return false;
        }
    }
}
