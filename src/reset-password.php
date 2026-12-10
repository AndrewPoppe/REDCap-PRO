<?php

namespace YaleREDCap\REDCapPRO;

/** @var REDCapPRO $module */

// Initialize authentication session on page
$auth = new Auth($module->APPTITLE);
$auth->init();

// Language Helper
$language = new Language($module);
$language->handleLanguageChangeRequest();

// UI
$ui = new UI($module);

// Parse query string to grab token.
parse_str($_SERVER['QUERY_STRING'], $qstring);

// Redirect to login page if we shouldn't be here
if ( !isset($qstring["t"]) && $_SERVER["REQUEST_METHOD"] !== "POST" ) {
    header("location: " . $module->getUrl("src/login.php", true));
    return;
}

// Define variables and initialize with empty values
$new_password     = $confirm_password = "";
$new_password_err = $confirm_password_err = "";


// Verify password reset token
$participantHelper    = new ParticipantHelper($module);
$verified_participant = $participantHelper->verifyPasswordResetToken($qstring["t"] ?? null, $token_rejection_reason);

// Processing form data when form is submitted (only allowed with a valid token)
if ( $verified_participant && $_SERVER["REQUEST_METHOD"] === "POST" ) {

    // Validate password
    if ( empty(trim($_POST["new_password"])) ) {
        $new_password_err = $module->tt("reset_password_err1");
        $any_error        = TRUE;
    } else {
        $new_password = trim($_POST["new_password"]);
        // Validate password strength
        $settings     = new ProjectSettings($module);
        $pw_len_req   = $settings->getPasswordLength();
        $uppercase    = preg_match('@[A-Z]@', $new_password);
        $lowercase    = preg_match('@[a-z]@', $new_password);
        $number       = preg_match('@[0-9]@', $new_password);
        $specialChars = preg_match('@[^\w]@', $new_password);
        $goodLength   = strlen($new_password) >= $pw_len_req;

        if ( !$uppercase || !$lowercase || !$number || !$specialChars || !$goodLength ) {
            $new_password_err = implode("<br>- ", [
                $module->tt("reset_password_err2", $pw_len_req),
                $module->tt("create_password_upper"),
                $module->tt("create_password_lower"),
                $module->tt("create_password_number"),
                $module->tt("create_password_special")
            ]);
            $any_error        = TRUE;
        }
    }

    // Validate confirm password
    if ( empty(trim($_POST["confirm_password"])) ) {
        $confirm_password_err = $module->tt("reset_password_err3");
        $any_error            = TRUE;
    } else {
        $confirm_password = trim($_POST["confirm_password"]);
        if ( empty($new_password_err) && ($new_password !== $confirm_password) ) {
            $confirm_password_err = $module->tt("reset_password_err4");
            $any_error            = TRUE;
        }
    }

    // Check input errors before updating the database
    if ( !$any_error ) {

        // Grab all user details for the participant the token belongs to
        $participant = $participantHelper->getParticipant($verified_participant["rcpro_username"]);

        // Update password
        $password_hash = password_hash($new_password, PASSWORD_DEFAULT);
        $result        = $participantHelper->storeHash($password_hash, $participant["log_id"]);
        if ( empty($result) || $result === FALSE ) {
            echo $module->tt("error_generic1");
            echo "<br>";
            echo $module->tt("error_generic2");
            return;
        }

        // Password was successfully set. Expire the token.
        $participantHelper->expirePasswordResetToken($participant["log_id"]);

        // Store data in session variables
        $auth->set_login_values($participant);

        if ( $auth->is_survey_url_set() ) {
            header("location: " . $auth->get_survey_url());
        } else {
            $ui->ShowParticipantHeader($module->tt("reset_password_title2"));
            echo "<div style='text-align:center;'><p>" . $module->tt("ui_close_tab") . "</p></div>";
            $ui->EndParticipantPage();
        }
        return;
    }
}

if ( $verified_participant ) {
    // They have a valid token, which was emailed to them: that counts as the email code.
    // Before any output, because the session gets a new ID, sent in a cookie (GHSA-g8c6-3wxm-2hpj).
    $auth->set_login_values($verified_participant);
    $auth->set_mfa_verified(Auth::MFA_METHOD_EMAIL);
}

$ui->ShowParticipantHeader($module->tt("reset_password_title"));

if ( $verified_participant ) {
    ?>
    <div style="text-align: center;">
        <p>
            <?= $module->tt("reset_password_message1") ?>
        </p>
    </div>
    <form action="<?= $module->getUrl("src/reset-password.php", true) . "&t=" . $qstring["t"]; ?>" method="post">
        <div class="form-group">
            <span>
                <?= $module->tt("reset_password_username_label") ?><span style="color: #900000; font-weight: bold;">
                    <?= $verified_participant["rcpro_username"]; ?>
                </span>
            </span>
        </div>
        <div class="form-group">
            <label>
                <?= $module->tt("reset_password_password_label") ?>
            </label>
            <input type="password" name="new_password"
                class="form-control <?php echo (!empty($new_password_err)) ? 'is-invalid' : ''; ?>" autocomplete="new-password">
            <span class="invalid-feedback">
                <?php echo $new_password_err; ?>
            </span>
        </div>
        <div class="form-group">
            <label>
                <?= $module->tt("reset_password_confirm_password_label") ?>
            </label>
            <input type="password" name="confirm_password"
                class="form-control <?php echo (!empty($confirm_password_err)) ? 'is-invalid' : ''; ?>" autocomplete="new-password">
            <span class="invalid-feedback">
                <?php echo $confirm_password_err; ?>
            </span>
        </div>
        <div class="form-group d-grid">
            <input type="submit" class="btn btn-primary" value="<?= $module->tt("ui_button_submit") ?>">
        </div>
        <input type="hidden" name="redcap_csrf_token" value="<?= $module->framework->getCSRFToken() ?>">
    </form>
<?php } else {
    $ui->ShowPasswordTokenError($token_rejection_reason);
} ?>
<?php $ui->EndParticipantPage(); ?>