<?php

namespace YaleREDCap\REDCapPRO;

use Exception;

/**
 * Authorization class
 */
class Auth
{
    // Second factor (MFA) methods
    const MFA_METHOD_EMAIL             = "email";
    const MFA_METHOD_AUTHENTICATOR_APP = "authenticator-app";

    public $APPTITLE;
    public $SESSION_NAME = "REDCapPRO_SESSID";
    private $mfa_duration = 300; // seconds
    /** @var string|null ID of a REDCapPRO session that this server made in this request */
    private $issued_session_id = null;

    /**
     * constructor
     * 
     * @param mixed|null $title Title of EM
     * @return void 
     */
    function __construct($title = null)
    {
        $this->APPTITLE = $title;
    }

    /**
     *
     * @param bool $isSurveyPage Whether this is called from a REDCap survey page
     * @return void
     * @throws Exception
     */
    public function init(bool $isSurveyPage = false)
    {
        // On a survey page, the active session is REDCap's own survey session.
        // Note its ID before switching to the REDCapPRO session, so that we can
        // write to it later without having to work out REDCap's cookie name.
        $redcap_survey_session_id = $isSurveyPage ? $this->get_active_redcap_survey_session_id() : null;

        // To ensure any REDCap user is logged out
        $redcapSessionCookieName = $this->get_redcap_session_cookie_name();
        $redcap_session_id = $_COOKIE[$redcapSessionCookieName];
        if ( isset($redcap_session_id) ) {
            \Session::destroy($redcap_session_id);
            \Session::deletecookie($redcapSessionCookieName);
            $this->close_active_session($redcap_survey_session_id);
        }

        // If we already have a session, use it.
        // Otherwise, create a new session.
        $session_id = $_COOKIE[$this->SESSION_NAME];
        if ( !empty($session_id) ) {
            if ( $session_id !== session_id() ) {
                $this->close_active_session($redcap_survey_session_id);
            }
            session_id($session_id);
        } else {
            $this->close_active_session($redcap_survey_session_id);
            $this->createSession();
        }

        session_name($this->SESSION_NAME);
        session_start();

        if ( isset($redcap_survey_session_id) ) {
            $_SESSION[$this->APPTITLE . "_redcap_survey_session_id"] = $redcap_survey_session_id;
        }

        $this->set_survey_username($_SESSION["username"]);
        $this->set_survey_record();
    }

    /**
     * Ends the active session so the REDCapPRO session can be started in its place.
     *
     * REDCap's survey session is only closed, never destroyed: REDCap keeps survey state there
     * between requests (e.g. the Save & Return email authorization added in REDCap 17.5.7).
     * Any other session is destroyed, as before (see issue #61).
     *
     * @param string|null $redcap_survey_session_id ID of REDCap's survey session, if this is a survey page
     * @return void
     */
    private function close_active_session(?string $redcap_survey_session_id)
    {
        if ( session_id() === '' ) {
            return;
        }
        if ( isset($redcap_survey_session_id) && session_id() === $redcap_survey_session_id ) {
            if ( session_status() === PHP_SESSION_ACTIVE ) {
                session_write_close();
            }
            // Forget the ID too, or the REDCapPRO session would reuse REDCap's survey session ID
            session_id('');
            return;
        }
        \Session::destroy(session_id());
        session_destroy();
    }

    public function createSession()
    {
        // An ID that REDCap reuses after a redirect-as-POST, or that PHP takes from a cookie
        // (init() only calls this for an empty one, but PHP may still accept e.g. "0"), is not
        // new; it is renewed at login like any other ID from the browser (GHSA-g8c6-3wxm-2hpj)
        $reusedId = $GLOBALS[\System::POST_REDIRECT_SESSION_ID] ?? null;
        $cookieId = $_COOKIE[$this->SESSION_NAME] ?? null;
        \Session::init($this->SESSION_NAME);
        $newId = session_id();
        if ( session_status() === PHP_SESSION_ACTIVE && $newId !== "" && $reusedId === null && $newId !== $cookieId ) {
            $this->issued_session_id = $newId;
        }
    }

    /**
     * Ends this browser's REDCapPRO session, leaving any REDCap session alone
     *
     * The session is deleted by its ID from the cookie, so no session has to be started
     *
     * @return void
     */
    public function destroySession()
    {
        $session_id = $_COOKIE[$this->SESSION_NAME] ?? null;
        if ( is_string($session_id) && $session_id !== "" ) {
            \Session::destroy($session_id);
        }
        \Session::deletecookie($this->SESSION_NAME);
    }

    /**
     * Gives this browser's REDCapPRO session a new ID, keeping the session's values
     *
     * Called when the participant logs in and when the second factor is passed, so that a
     * session ID learned before then does not give access to the logged-in session
     * (GHSA-g8c6-3wxm-2hpj). The old ID stops working and the new one is sent in the
     * REDCapPRO_SESSID cookie, with the same cookie parameters as when the session started.
     *
     * The REDCapPRO session must be the active session (as it is after init()). An ID that this
     * server made in this request (a new session, or one already renewed) is not renewed again:
     * nobody else can know it. With no session at all and no REDCapPRO cookie there is nothing
     * to renew.
     *
     * @return void
     * @throws REDCapProException if the ID cannot be renewed; the caller must then not log the participant in
     */
    public function regenerate_session_id()
    {
        $active_session_name = $this->active_session_name();
        if ( $active_session_name === $this->SESSION_NAME ) {
            if ( $this->active_session_id() === $this->issued_session_id ) {
                return;
            }
        } elseif ( $active_session_name !== null ) {
            // Login values would otherwise be written to another session, such as REDCap's survey session
            throw new REDCapProException("The REDCapPRO session is not the active session");
        } else {
            $session_id = $_COOKIE[$this->SESSION_NAME] ?? null;
            if ( !is_string($session_id) || $session_id === "" ) {
                return;
            }
        }
        // The new ID could not reach the browser in a cookie
        if ( $this->headers_already_sent() ) {
            throw new REDCapProException("The session ID cannot be renewed after output has started");
        }
        $this->renew_session_id();
        $this->issued_session_id = $this->active_session_id();
    }

    protected function headers_already_sent() : bool
    {
        return headers_sent();
    }

    /**
     * @return string|null The name of the active PHP session, or null if no session is active
     */
    protected function active_session_name() : ?string
    {
        return session_status() === PHP_SESSION_ACTIVE ? session_name() : null;
    }

    protected function active_session_id() : string
    {
        return session_id();
    }

    /**
     * Renews the ID of the active REDCapPRO session
     *
     * @return void
     * @throws REDCapProException if the REDCapPRO session is not active or its ID cannot be renewed
     */
    protected function renew_session_id()
    {
        if ( !$this->is_rcpro_session_active() ) {
            throw new REDCapProException("The REDCapPRO session is not active");
        }
        $this->renew_active_session_id();
    }

    /**
     * Gives the active REDCapPRO session a new ID and deletes the old one
     *
     * PHP keeps $_SESSION, writes it under the new ID when the session is closed and sends the
     * new ID in the session cookie.
     *
     * @return void
     * @throws REDCapProException
     */
    private function renew_active_session_id()
    {
        $old_id = session_id();
        try {
            if ( method_exists(\Session::class, 'rotateForAuthentication') ) {
                // REDCap 17.6.7+: the old ID is retired rather than deleted, so a late write from
                // another request that still uses it cannot bring it back
                \Session::rotateForAuthentication();
                $renewed = true;
            } else {
                // REDCap's session handler deletes the old session's row
                $renewed = session_regenerate_id(true);
            }
        } catch ( \Throwable $e ) {
            $renewed = false;
        }
        $new_id = session_id();
        if ( !$renewed || session_status() !== PHP_SESSION_ACTIVE || $new_id === "" || $new_id === $old_id ) {
            throw new REDCapProException("Could not renew the REDCapPRO session ID");
        }
        // Anything reading this browser's session by its cookie later in this request uses the new ID
        $_COOKIE[$this->SESSION_NAME] = $new_id;
    }

    private function is_rcpro_session_active() : bool
    {
        return session_status() === PHP_SESSION_ACTIVE && session_name() === $this->SESSION_NAME;
    }

    /**
     * Reads this browser's REDCapPRO session without starting it
     *
     * On a survey page, REDCap's survey session has to stay the active session until REDCap
     * has processed the request, so the REDCapPRO session is read from REDCap's session table.
     *
     * @return array The session's values, or an empty array if there is no session or it cannot be read
     */
    public function get_session_values_without_starting() : array
    {
        $session_id = $_COOKIE[$this->SESSION_NAME] ?? null;
        if ( !is_string($session_id) || $session_id === "" ) {
            return [];
        }
        try {
            $data   = \Session::getData($session_id);
            $values = is_string($data) && $data !== "" ? \Session::unserialize($data) : [];
        } catch ( \Throwable $e ) {
            return [];
        }
        return is_array($values) ? $values : [];
    }

    // --- THESE DEAL WITH SESSION VALUES --- \\

    // REDCap Session

    public function get_redcap_session_cookie_name($isSurveyPage=false)
    {
        if (method_exists(\Session::class, 'getCookieName')) {
            return \Session::getCookieName($isSurveyPage);
        } else {
            return $isSurveyPage ? "survey" : "PHPSESSID";
        }
    }

    public function get_redcap_session_id($isSurveyPage=false)
    {
        // Prefer the survey session ID noted on the survey page itself (see init)
        $redcap_survey_session_id = $_SESSION[$this->APPTITLE . "_redcap_survey_session_id"] ?? null;
        if ( $isSurveyPage && !empty($redcap_survey_session_id) ) {
            return $redcap_survey_session_id;
        }
        return $_COOKIE[$this->get_redcap_session_cookie_name($isSurveyPage)];
    }

    /**
     * Gets the ID of the active session, but only if it is REDCap's survey session
     *
     * @return string|null
     */
    private function get_active_redcap_survey_session_id()
    {
        if ( session_status() !== PHP_SESSION_ACTIVE || !self::is_redcap_survey_session_name(session_name()) ) {
            return null;
        }
        return session_id();
    }

    public static function is_redcap_survey_session_name($name) : bool
    {
        // Before REDCap 15.5.1, the survey session was simply named "survey"
        if ( $name === "survey" ) {
            return true;
        }
        return defined("Session::cookie_name_survey_prefix") && strpos($name, \Session::cookie_name_survey_prefix) === 0;
    }

    // TESTS
    public function is_logged_in()
    {
        return isset($_SESSION[$this->APPTITLE . "_loggedin"]) && $_SESSION[$this->APPTITLE . "_loggedin"] === true;
    }

    public function is_survey_url_set()
    {
        return isset($_SESSION[$this->APPTITLE . "_survey_url"]);
    }

    public function is_survey_link_active()
    {
        return ($_SESSION[$this->APPTITLE . "_survey_link_active"] ?? false) === true;
    }

    // GETS

    public function get_survey_url()
    {
        return $_SESSION[$this->APPTITLE . "_survey_url"];
    }

    public function get_survey_hash()
    {
        return $_SESSION[$this->APPTITLE . "_survey_hash"];
    }

    public function get_participant_id()
    {
        return (int) $_SESSION[$this->APPTITLE . "_participant_id"];
    }

    public function get_username()
    {
        return $_SESSION[$this->APPTITLE . "_username"];
    }

    public function get_redcap_project_id()
    {
        return $_SESSION[$this->APPTITLE . "_redcap_project_id"];
    }

    public function get_data_access_group_id()
    {
        return $_SESSION[$this->APPTITLE . "_data_access_group_id"];
    }

    // SETS

    public function deactivate_survey_link()
    {
        unset($_SESSION[$this->APPTITLE . "_survey_link_active"]);
    }

    public function set_redcap_project_id($project_id)
    {
        $_SESSION[$this->APPTITLE . "_redcap_project_id"] = $project_id;
    }

    public function set_data_access_group_id($dag_id)
    {
        $_SESSION[$this->APPTITLE . "_data_access_group_id"] = $dag_id;
    }

    /**
     * 
     * @param mixed $url 
     * @return void 
     */
    public function set_survey_url($url)
    {
        $surveyHash = $this->get_survey_hash_from_url($url);
        $this->set_survey_hash($surveyHash);

        $_SESSION[$this->APPTITLE . "_survey_url"] = $url;
    }

    private function get_survey_hash_from_url($url) : string
    {
        $queryString = parse_url($url, PHP_URL_QUERY);
        parse_str($queryString, $values);
        return $values['s'] ?? "";
    }

    public function set_survey_hash(string $survey_hash)
    {
        if ( empty($survey_hash) ) {
            return;
        }
        $_SESSION[$this->APPTITLE . "_survey_hash"] = $survey_hash;
    }

    public function set_survey_active_state($state)
    {
        $_SESSION[$this->APPTITLE . "_survey_link_active"] = $state;
    }

    /**
     * Logs the participant in to this session
     *
     * @param array $participant
     * @return void
     * @throws REDCapProException if the session ID cannot be renewed (the participant is then not logged in)
     */
    public function set_login_values($participant)
    {
        // A new session ID before anything is written, so the participant is not logged in under
        // an ID that someone else may know (GHSA-g8c6-3wxm-2hpj)
        $this->regenerate_session_id();

        // Second factors passed for another participant do not count for this one
        $participant_id = $participant["log_id"] ?? $participant["rcpro_participant_id"];
        if ( (int) $participant_id !== (int) ($_SESSION[$this->APPTITLE . "_participant_id"] ?? 0) ) {
            $this->clear_mfa_verification();
            $this->clear_email_mfa_code();
        }

        $this->set_survey_username($participant["rcpro_username"]);
        $this->set_survey_record();
        $_SESSION["username"]                          = $participant["rcpro_username"];
        $_SESSION[$this->APPTITLE . "_participant_id"] = $participant_id;
        $_SESSION[$this->APPTITLE . "_username"]       = $participant["rcpro_username"];
        $_SESSION[$this->APPTITLE . "_email"]          = $participant["email"];
        $_SESSION[$this->APPTITLE . "_fname"]          = $participant["fname"];
        $_SESSION[$this->APPTITLE . "_lname"]          = $participant["lname"];
        $_SESSION[$this->APPTITLE . "_loggedin"]       = true;
    }

    public function set_survey_username($username)
    {
        $orig_id           = session_id();
        $survey_session_id = $this->get_redcap_session_id(true);
        if ( isset($survey_session_id) ) {
            session_write_close();
            session_name('survey');
            session_id($survey_session_id);
            session_start();
            $_SESSION['username'] = $username;
            session_write_close();
            session_name($this->SESSION_NAME);
            session_id($orig_id);
            session_start();
        }
    }

    public function set_survey_record()
    {
        $record = $_COOKIE["record"];
        if ( !isset($record) ) return;


        $orig_id           = session_id();
        $survey_session_id = $this->get_redcap_session_id(true);
        if ( isset($survey_session_id) ) {
            session_write_close();
            session_name('survey');
            session_id($survey_session_id);
            session_start();
            $_SESSION['record'] = $record;
            session_write_close();
            session_name($this->SESSION_NAME);
            session_id($orig_id);
            session_start();
        }
    }

    ///////////////////
    /////   MFA   /////
    ///////////////////


    // --- General MFA --- \\

    /**
     * Records that this session has passed the second factor with the given method
     *
     * The methods are kept rather than a single flag, so that each project's MFA settings can be
     * checked against them (see is_mfa_verified_for_project(), GHSA-7w53-j8g4-595v).
     *
     * The session gets a new ID first (GHSA-g8c6-3wxm-2hpj).
     *
     * @param string $method One of the MFA_METHOD_* constants
     * @return void
     * @throws REDCapProException for an unknown method, or if the session ID cannot be renewed
     */
    public function set_mfa_verified(string $method)
    {
        if ( !in_array($method, [ self::MFA_METHOD_EMAIL, self::MFA_METHOD_AUTHENTICATOR_APP ], true) ) {
            throw new REDCapProException("Invalid MFA method");
        }
        $this->regenerate_session_id();
        $methods          = $this->get_mfa_verified_methods($_SESSION);
        $methods[$method] = true;

        $_SESSION[$this->APPTITLE . "_mfa_verified_methods"] = $methods;
    }

    public function clear_mfa_verification()
    {
        unset($_SESSION[$this->APPTITLE . "_mfa_verified_methods"]);
    }

    /**
     * Whether this session (or the given session values) has passed the second factor with the given method
     *
     * @param string $method One of the MFA_METHOD_* constants
     * @param array|null $session Values of a REDCapPRO session, if not this request's session
     * @return bool
     */
    public function is_mfa_method_verified(string $method, ?array $session = null) : bool
    {
        return ($this->get_mfa_verified_methods($session ?? $_SESSION ?? [])[$method] ?? null) === true;
    }

    /**
     * Whether this session (or the given session values) has passed a second factor that the project accepts
     *
     * Every project with MFA accepts the email code; a code from an authenticator app counts only in
     * projects that allow authenticator apps. The project's settings are read on every check, so a
     * second factor passed in one project does not open another project with stricter settings
     * (GHSA-7w53-j8g4-595v).
     *
     * @param int $project_id REDCap project ID
     * @param ProjectSettings $settings
     * @param array|null $session Values of a REDCapPRO session, if not this request's session
     * @return bool
     */
    public function is_mfa_verified_for_project(int $project_id, ProjectSettings $settings, ?array $session = null) : bool
    {
        if ( $this->is_mfa_method_verified(self::MFA_METHOD_EMAIL, $session) ) {
            return true;
        }
        return $this->is_mfa_method_verified(self::MFA_METHOD_AUTHENTICATOR_APP, $session)
            && $settings->mfaAuthenticatorAppEnabled($project_id);
    }

    private function get_mfa_verified_methods(array $session) : array
    {
        $methods = $session[$this->APPTITLE . "_mfa_verified_methods"] ?? [];
        return is_array($methods) ? $methods : [];
    }


    // --- Email MFA --- \\

    public function generate_email_mfa_code()
    {
        $code                                               = random_int(100000, 999999);
        $_SESSION[$this->APPTITLE . "_email_mfa_code"]      = $code;
        $_SESSION[$this->APPTITLE . "_email_mfa_code_time"] = time();
        return $code;
    }

    public function get_email_mfa_code()
    {
        return $_SESSION[$this->APPTITLE . "_email_mfa_code"] ?? $this->generate_email_mfa_code();
    }

    public function get_email_mfa_code_time()
    {
        return $_SESSION[$this->APPTITLE . "_email_mfa_code_time"];
    }

    public function clear_email_mfa_code()
    {
        unset($_SESSION[$this->APPTITLE . "_email_mfa_code"]);
        unset($_SESSION[$this->APPTITLE . "_email_mfa_code_time"]);
    }

    public function check_email_mfa_code(int $code)
    {
        $codeMatches = $code === $this->get_email_mfa_code();
        $codeExpired = time() - $this->get_email_mfa_code_time() > $this->mfa_duration;
        if ( $codeExpired ) {
            $this->clear_email_mfa_code();
        }
        $success = $codeMatches && !$codeExpired;
        if ( $success ) {
            $this->set_mfa_verified(self::MFA_METHOD_EMAIL);
        }
        return $success;
    }

    // --- TOTP Authenticator MFA --- \\

    public function get_totp_mfa_qr_url(string $otpauth, REDCapPRO $module)
    {
        return $module->framework->getUrl("src/generate_qr_code.php?otpauth=" . $otpauth, true);
    }

    public function create_totp_mfa_secret()
    {
        $ga     = new \GoogleAuthenticator();
        $secret = $ga->createSecret();
        return $secret;
    }

    /**
     * Summary of create_totp_mfa_otpauth
     *
     * This function generates the OTPAuth URL for TOTP-based Multi-Factor Authentication (MFA).
     * It returns the urlencoded OTPAuth URL string.
     * 
     * @param string $rcpro_username
     * @param string $secret
     * @return string The urlencoded OTPAuth URL string.
     */
    public function create_totp_mfa_otpauth(string $rcpro_username, string $secret)
    {
        $scheme      = 'otpauth';
        $type        = 'totp';
        $issuer      = $this->APPTITLE . ' (' . SERVER_NAME . ')';
        $accountName = $rcpro_username;
        $otpauth     = $scheme . '://' . $type . '/' . $issuer . ':' . $accountName . '?secret=' . $secret . '&issuer=' . $issuer;
        return urlencode($otpauth);
    }

    public function check_totp_mfa_code(string $code, string $secret)
    {
        $ga = new \GoogleAuthenticator();
        return $ga->verifyCode($secret, $code, 2);
    }

    public function get_totp_mfa_secret_from_otpauth(string $otpauth)
    {
        if ( empty($otpauth) ) {
            return null;
        }
        $qstring = parse_url($otpauth, PHP_URL_QUERY);
        if ( !$qstring ) {
            return null;
        }
        parse_str($qstring, $params);
        return $params['secret'];
    }
}