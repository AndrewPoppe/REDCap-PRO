<?php

namespace YaleREDCap\REDCapPRO;

/** @var REDCapPRO $module */

$recaptcha = new Recaptcha($module);
if ( $recaptcha->isEnabled() ) {
    echo '<script src="' . $recaptcha->getScriptUrl() . '" async defer></script>';
    echo '<script type="text/javascript">function onSubmit(token) {document.querySelector("#createAccountForm").submit();}</script>';
}

// Initialize Authentication
$auth = new Auth($module->APPTITLE);
$auth->init();

// Language Helper
$language = new Language($module);
$language->handleLanguageChangeRequest();

// UI Helper
$ui = new UI($module);

// Check if the user is already logged in, if yes then redirect then to the login page (MFA handled there)
if ( $auth->is_logged_in() ) {
    header("location: " . $module->getUrl("src/login.php", true));
    return;
}

// Check to make sure a project survey led them here
$project_id = $auth->get_redcap_project_id();
if ( !$auth->is_survey_url_set() || empty($project_id) ) {
    echo $module->tt("create_account_error");
    return;
}


// Project Settings
$settings = new ProjectSettings($module);

// Self-registration must be allowed in the system and in this project: the setting does not
// only hide the link on the login page (GHSA-fwpv-wrwj-j3wr)
if ( !$settings->shouldAllowSelfRegistration((int) $project_id) ) {
    echo $module->tt("create_account_error");
    return;
}

// Processing form data when form is submitted
if ( $_SERVER["REQUEST_METHOD"] == "POST" ) {

    $any_errors = false;

    // Check reCAPTCHA if enabled
    if ( $recaptcha->isEnabled() ) {
        $recaptcha_response = trim(filter_input(INPUT_POST, 'g-recaptcha-response', FILTER_VALIDATE_REGEXP, array(
            "options" => array(
                "regexp" => "/^[a-zA-Z0-9_-]+$/"
            )
        )) ?? '');

        if ( empty($recaptcha_response) ) {
            $any_errors    = true;
            $recaptcha_err = $module->tt("create_account_recaptcha_error1");
        } elseif ( !$recaptcha->verify($recaptcha_response) ) {
            $any_errors    = true;
            $recaptcha_err = $module->tt("create_account_recaptcha_error2");
        }
    }

    // Check if any fields are empty or invalid
    // Show error message if so
    $fname = trim(filter_input(INPUT_POST, 'fname'));
    $lname = trim(filter_input(INPUT_POST, 'lname'));
    $email = trim(filter_input(INPUT_POST, 'email', FILTER_VALIDATE_EMAIL));

    if ( empty($fname) ) {
        $any_errors = true;
        $fname_err  = $module->tt("create_account_fname_error");
    }
    if ( empty($lname) ) {
        $any_errors = true;
        $lname_err  = $module->tt("create_account_lname_error");
    }
    if ( empty($email) ) {
        $any_errors = true;
        $email_err  = $module->tt("create_account_email_error");
    }

    // Check that account does not already exist
    if ( !$any_errors ) {
        try {
            $participantHelper = new ParticipantHelper($module);
            $emailExists       = $participantHelper->checkEmailExists($email);
            if ( $emailExists ) {
                // Send email to user with link to reset password
                $rcpro_participant_id = $participantHelper->getParticipantIdFromEmail($email);
                $rcpro_username       = $participantHelper->getUserName($rcpro_participant_id);
                if ( $module->logReminderEmailIfAllowed("Password Reset Email Sent", [
                    "rcpro_participant_id" => $rcpro_participant_id,
                    "rcpro_username"       => $rcpro_username
                ]) ) {
                    $module->sendPasswordResetEmail($rcpro_participant_id, true);
                }
            } else {
                // Create the account
                $rcpro_username       = $participantHelper->createParticipant($email, $fname, $lname);
                $rcpro_participant_id = $participantHelper->getParticipantIdFromUsername($rcpro_username);
                $module->sendNewParticipantEmail($rcpro_username, $email, $fname, $lname, $auth->get_survey_hash());
            }

            // Enroll the user in the project if that setting is enabled. Deactivated participants
            // are not enrolled in new projects, as on the survey page (GHSA-74v2-vgww-4gf5)
            if (
                $settings->shouldEnrollUponRegistration((int) $project_id)
                && $participantHelper->isParticipantActive($rcpro_participant_id)
            ) {
                $data_access_group = $auth->get_data_access_group_id();
                $projectHelper     = new ProjectHelper($module);
                $projectHelper->enrollParticipant($rcpro_participant_id, $project_id, $data_access_group, $rcpro_username);
                $emailToNotify = $settings->getAutoEnrollNotificationEmail((int) $project_id);
                if ( !empty($emailToNotify) ) {
                    $module->sendAutoEnrollNotificationEmail($emailToNotify, $project_id);
                }
            }

            // Give confirmation message
            $ui->ShowParticipantHeader($module->tt("account_created_title"));
            ?>
            <div style="text-align: center;">
                <p>
                    <?= $module->tt("create_account_confirmation_message"); ?>
                </p>
            </div>
            <?php
            $ui->EndParticipantPage();
            return;
        } catch ( \Throwable $e ) {
            $any_errors = true;
            echo $module->tt("project_error_general");
            return;
        }
    }
}

// This method starts the html doc
$ui->ShowParticipantHeader($module->tt("create_account_title"));
?>

<div style="text-align: center;">
    <p>
        <?= $module->tt("create_account_subtitle"); ?>
    </p>
</div>

<form id="createAccountForm" action="<?= $module->getUrl("src/create-account.php", true); ?>" method="post">
    <div class="form-group">
        <label>
            <?= $module->tt("create_account_fname_label"); ?>
        </label>
        <input type="text" name="fname" class="form-control <?= (!empty($fname_err)) ? 'is-invalid' : ''; ?>"
            value="<?= htmlspecialchars($fname); ?>">
        <span class="invalid-feedback">
            <?= $fname_err; ?>
        </span>
    </div>
    <div class="form-group">
        <label>
            <?= $module->tt("create_account_lname_label"); ?>
        </label>
        <input type="text" name="lname" class="form-control <?= (!empty($lname_err)) ? 'is-invalid' : ''; ?>"
            value="<?= htmlspecialchars($lname); ?>">
        <span class="invalid-feedback">
            <?= $lname_err; ?>
        </span>
    </div>
    <div class="form-group">
        <label>
            <?= $module->tt("create_account_email_label"); ?>
        </label>
        <input type="email" name="email" class="form-control <?= (!empty($email_err)) ? 'is-invalid' : ''; ?>"
            value="<?= htmlspecialchars($email); ?>">
        <span class="invalid-feedback">
            <?= $email_err; ?>
        </span>
    </div>
    <div class="form-group d-grid">
        <?php if ( $recaptcha->isEnabled() ) { ?>
            <!-- Google reCAPTCHA trigger -->
            <button class="btn btn-primary g-recaptcha" data-sitekey="<?= htmlspecialchars($recaptcha->getSiteKey()) ?>" data-callback="onSubmit" data-action="<?= Recaptcha::ACTION ?>"><?= $module->tt("create_account_button"); ?></button>
            <?php if ( !empty($recaptcha_err) ) { ?>
                <input class="is-invalid" hidden>
                <span class="invalid-feedback">
                    <?= $recaptcha_err; ?>
                </span>
            <?php } ?>
        <?php } else { ?>
            <button type="submit" class="btn btn-primary"><?= $module->tt("create_account_button"); ?></button>
        <?php } ?>
    </div>
    <input type="hidden" name="redcap_csrf_token" value="<?= $module->framework->getCSRFToken() ?>">
</form>
<hr>
<div style="text-align: center;">
    <?= $module->tt("create_account_already_have_account"); ?>
    <a href="<?= $module->getUrl("src/login.php", true); ?>">
        <?= $module->tt("login_title"); ?>
    </a>
</div>
<style>
    a {
        text-decoration: none !important;
        color: #900000 !important;
        font-weight: bold !important;
    }

    a:hover {
        text-shadow: 0px 0px 5px #900000;
    }

    div.is-invalid {
        /* border: 1px solid #dc3545; */
    }
</style>
<?php $ui->EndParticipantPage(); ?>