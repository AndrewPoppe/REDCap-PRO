<?php

namespace YaleREDCap\REDCapPRO;

class LoginHelper
{

    public $module;
    public $settings;
    function __construct($module)
    {
        $this->module   = $module;
        $this->settings = new ProjectSettings($module);
    }


    /**
     * Increments the number of failed attempts at login for the provided id
     * 
     * @param int $rcpro_participant_id ID key for participant
     * @param null|string $rcpro_username RCPRO Username    
     * 
     * @return BOOL|NULL whether increment succeeded
     */
    public function incrementFailedLogin(int $rcpro_participant_id, ?string $rcpro_username = NULL)
    {
        $SQL = "UPDATE redcap_external_modules_log_parameters SET value = value+1 WHERE log_id = ? AND name = 'failed_attempts'";
        try {
            // A lockout that has run out gives the participant the full number of attempts again (issue #125).
            // Its time is cleared, so that it only counts once.
            $lockout_ts = $this->getUsernameLockoutTs($rcpro_participant_id);
            if ( $lockout_ts > 0 && $lockout_ts <= time() ) {
                $this->resetFailedLogin($rcpro_participant_id);
                $this->module->query(
                    "UPDATE redcap_external_modules_log_parameters SET value = 0 WHERE log_id = ? AND name = 'lockout_ts'",
                    [ $rcpro_participant_id ]
                );
            }
            $res = $this->module->query($SQL, [ $rcpro_participant_id ]);

            // Lockout username if necessary
            $this->lockoutLogin($rcpro_participant_id, $rcpro_username);
            return $res;
        } catch ( \Exception $e ) {
            $this->module->logError("Error incrementing failed login", $e);
        }
    }

    /**
     * This both tests whether a user should be locked out based on the number
     * of failed login attempts and does the locking out.
     * 
     * @param int $rcpro_participant_id id key for participant
     * @param string|NULL $rcpro_username RCPRO Username
     * 
     * @return BOOL|NULL
     */
    private function lockoutLogin(int $rcpro_participant_id, ?string $rcpro_username = NULL)
    {
        try {
            $attempts = $this->checkUsernameAttempts($rcpro_participant_id);
            if ( $attempts >= $this->settings->getLoginAttempts() ) {
                $lockout_ts = time() + $this->settings->getLockoutDurationSeconds();
                $SQL        = "UPDATE redcap_external_modules_log_parameters SET value = ? WHERE log_id = ? AND name = 'lockout_ts';";
                $res        = $this->module->query($SQL, [ $lockout_ts, $rcpro_participant_id ]);
                $status     = $res ? "Successful" : "Failed";
                $this->module->logEvent("Login Lockout {$status}", [
                    "rcpro_participant_id" => $rcpro_participant_id,
                    "rcpro_username"       => $rcpro_username
                ]);
                return $res;
            } else {
                return TRUE;
            }
        } catch ( \Exception $e ) {
            $this->module->logError("Error doing login lockout", $e);
            return FALSE;
        }
    }

    /**
     * Resets the count of failed login attempts for the given id
     * 
     * @param int $rcpro_participant_id - id key for participant
     * 
     * @return BOOL|NULL
     */
    public function resetFailedLogin(int $rcpro_participant_id)
    {
        $SQL = "UPDATE redcap_external_modules_log_parameters SET value=0 WHERE log_id=? AND name='failed_attempts';";
        try {
            return $this->module->query($SQL, [ $rcpro_participant_id ]);
        } catch ( \Exception $e ) {
            $this->module->logError("Error resetting failed login count", $e);
            return NULL;
        }
    }

    /**
     * Gets the client's IP address for the login lockout and the logs
     *
     * Headers sent by the client (Client-IP, X-Forwarded-For) are not trusted on their own
     * (GHSA-266g-45ww-cgmq). From REDCap 17.6.7, REDCap's own client address is used: it reads
     * X-Forwarded-For only from the trusted proxies configured in the Control Center.
     *
     * Older versions of REDCap read the header from anyone. There the connecting address is used,
     * unless the administrator has turned on "Use X-Forwarded-For" (REDCap is behind a proxy).
     * Then the right-most address in the header is used: the one the proxy in front of REDCap
     * added, which the client cannot choose.
     *
     * @return string - the ip address, or "" if there is none
     */
    public function getIPAddress()
    {
        if ( method_exists(\System::class, 'isValidTrustedProxyList') ) {
            try {
                return (string) \System::clientIpAddress();
            } catch ( \Throwable $e ) {
                $this->module->logError("Error getting the client IP address", $e);
            }
        }
        $remote = $_SERVER['REMOTE_ADDR'] ?? '';
        $remote = is_string($remote) && filter_var($remote, FILTER_VALIDATE_IP) ? $remote : '';
        $header = $_SERVER['HTTP_X_FORWARDED_FOR'] ?? '';
        if ( $remote !== '' && (string) ($GLOBALS['use_xforwardedfor_ip'] ?? '0') === '1' && is_string($header) && $header !== '' ) {
            $entries = explode(',', $header);
            $last    = trim((string) end($entries));
            if ( filter_var($last, FILTER_VALIDATE_IP) ) {
                return $last;
            }
        }
        return $remote;
    }

    /**
     * Reads the ip_lockouts system setting, leaving out entries that no longer matter: no
     * lockout running and no failed attempt within the lockout duration
     *
     * @return array<string, array> entries by IP address
     */
    private function getIpLockouts() : array
    {
        $ipLockouts = json_decode((string) $this->module->getSystemSetting('ip_lockouts'), true);
        if ( !is_array($ipLockouts) ) {
            return [];
        }
        $since = time() - $this->settings->getLockoutDurationSeconds();
        return array_filter($ipLockouts, function ($ipStat) use ($since) {
            return is_array($ipStat)
                && ($this->isIpStatLockedOut($ipStat) || (int) ($ipStat["last_attempt_ts"] ?? 0) > $since);
        });
    }

    /**
     * Increments the number of failed login attempts for the given ip address
     * 
     * It also detects whether the ip should be locked out based on the number
     * of failed attempts and then does the locking.
     * 
     * @param string $ip Client IP address
     * 
     * @return int number of attempts INCLUDING current attempt
     */
    public function incrementFailedIp(string $ip)
    {
        $ipLockouts = $this->getIpLockouts();
        if ( isset($ipLockouts[$ip]) ) {
            $ipStat = $ipLockouts[$ip];
        } else {
            $ipStat = array();
        }
        $loginAttempts = $this->settings->getLoginAttempts();
        $attempts      = (int) ($ipStat["attempts"] ?? 0);

        // A lockout that has run out gives the address the full number of attempts again (issue #125)
        if ( isset($ipStat["lockout_ts"]) && !$this->isIpStatLockedOut($ipStat) ) {
            $attempts             = 0;
            $ipStat["lockout_ts"] = null;
        }

        // The first failure from an address counts as well (issue #126)
        $ipStat["attempts"]        = $attempts + 1;
        $ipStat["last_attempt_ts"] = time();
        if ( $ipStat["attempts"] >= $loginAttempts ) {
            $ipStat["lockout_ts"] = time() + $this->settings->getLockoutDurationSeconds();
            $this->module->logEvent("Locked out IP address", [
                "rcpro_ip"   => $ip,
                "lockout_ts" => $ipStat["lockout_ts"]
            ]);
        }
        $ipLockouts[$ip] = $ipStat;
        $this->module->setSystemSetting('ip_lockouts', json_encode($ipLockouts));
        return $ipStat["attempts"];
    }

    /**
     * Resets the failed login attempt count for the given ip address
     * 
     * @param string $ip Client IP address
     * 
     * @return bool Whether or not the reset succeeded
     */
    public function resetFailedIp(string $ip)
    {
        try {
            $ipLockouts = $this->getIpLockouts();
            unset($ipLockouts[$ip]);
            $this->module->setSystemSetting('ip_lockouts', json_encode($ipLockouts));
            return TRUE;
        } catch ( \Exception $e ) {
            $this->module->logError("IP Login Attempt Reset Failed", $e);
            return FALSE;
        }
    }

    /**
     * Checks the number of failed login attempts for the given ip address
     * 
     * @param string $ip Client IP address
     * 
     * @return int number of failed login attempts for the given ip
     */
    private function checkIpAttempts(string $ip)
    {
        $ipLockouts = $this->getIpLockouts();
        if ( isset($ipLockouts[$ip]) ) {
            $ipStat = $ipLockouts[$ip];
            if ( isset($ipStat["attempts"]) ) {
                return $ipStat["attempts"];
            }
        }
        return 0;
    }

    /**
     * Determines whether given ip is currently locked out
     * 
     * @param string $ip Client IP address
     * 
     * @return bool whether ip is locked out
     */
    public function checkIpLockedOut(string $ip)
    {
        $ipLockouts = $this->getIpLockouts();
        $ipStat     = $ipLockouts[$ip] ?? null;

        if ( is_array($ipStat) && $this->isIpStatLockedOut($ipStat) ) {
            return $ipStat["lockout_ts"];
        }
        return FALSE;
    }

    /**
     * Whether the lockout recorded for an IP address is still running
     *
     * Like a participant's lockout (see getUsernameLockoutDuration), it has run out once no
     * time is left, so a lockout of 0 seconds does not lock the address out at all.
     *
     * @param array $ipStat The address's entry in the ip_lockouts system setting
     *
     * @return bool
     */
    private function isIpStatLockedOut(array $ipStat) : bool
    {
        return isset($ipStat["lockout_ts"]) && (int) $ipStat["lockout_ts"] > time();
    }

    /**
     * Gets number of failed login attempts for the given user by id
     * 
     * @param int $rcpro_participant_id - id key for participant
     * 
     * @return int number of failed login attempts
     */
    private function checkUsernameAttempts(int $rcpro_participant_id)
    {
        $SQL = "SELECT failed_attempts WHERE message = 'PARTICIPANT' AND log_id = ? AND (project_id IS NULL OR project_id IS NOT NULL)";
        try {
            $res = $this->module->selectLogs($SQL, [ $rcpro_participant_id ]);
            return $res->fetch_assoc()["failed_attempts"];
        } catch ( \Exception $e ) {
            $this->module->logError("Failed to check username attempts", $e);
            return 0;
        }
    }

    /**
     * Checks whether given user (by id) is locked out
     * 
     * Returns the remaining lockout time in seconds for this participant
     * 
     * @param int $rcpro_participant_id - id key for participant
     * 
     * @return int number of seconds of lockout left
     */
    public function getUsernameLockoutDuration(int $rcpro_participant_id)
    {
        try {
            $time_remaining = $this->getUsernameLockoutTs($rcpro_participant_id) - time();
            if ( $time_remaining > 0 ) {
                return $time_remaining;
            }
        } catch ( \Exception $e ) {
            $this->module->logError("Failed to check username lockout", $e);
        }
    }

    /**
     * The time the participant's last lockout ends or ended
     *
     * A new participant's is the time they were created, which counts as a lockout that has
     * run out; 0 once a lockout that has run out has been counted.
     *
     * @param int $rcpro_participant_id - id key for participant
     *
     * @return int Unix timestamp, or 0
     */
    private function getUsernameLockoutTs(int $rcpro_participant_id) : int
    {
        $SQL = "SELECT lockout_ts WHERE message = 'PARTICIPANT' AND log_id = ? AND (project_id IS NULL OR project_id IS NOT NULL)";
        $res = $this->module->selectLogs($SQL, [ $rcpro_participant_id ]);
        $row = $res->fetch_assoc();
        return intval($row["lockout_ts"] ?? 0);
    }

    /**
     * Returns number of consecutive failed login attempts
     * 
     * This checks both by username and by ip, and returns the larger
     * 
     * @param int|null $rcpro_participant_id
     * @param mixed $ip
     * 
     * @return int number of consecutive attempts
     */
    public function checkAttempts($rcpro_participant_id, $ip)
    {
        if ( $rcpro_participant_id === null ) {
            $usernameAttempts = 0;
        } else {
            $usernameAttempts = $this->checkUsernameAttempts($rcpro_participant_id);
        }
        $ipAttempts = $this->checkIpAttempts($ip);
        return max($usernameAttempts, $ipAttempts);
    }

    /**
     * Get hashed password for participant.
     * 
     * @param int $rcpro_participant_id - id key for participant
     * 
     * @return string|NULL hashed password or null
     */
    public function getHash(int $rcpro_participant_id)
    {
        try {
            $SQL = "SELECT pw WHERE message = 'PARTICIPANT' AND log_id = ? AND (project_id IS NULL OR project_id IS NOT NULL)";
            $res = $this->module->selectLogs($SQL, [ $rcpro_participant_id ]);
            return $res->fetch_assoc()['pw'];
        } catch ( \Exception $e ) {
            $this->module->logError("Error fetching password hash", $e);
        }
    }
}