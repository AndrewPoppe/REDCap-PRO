<?php
namespace YaleREDCap\REDCapPRO;

/** @var REDCapPRO $module */

// End the REDCapPRO session only. Auth::init() would also log out any REDCap user in this
// browser, and this page is opened when a REDCap user logs in while a survey is open (issue #127)
$auth = new Auth($module->APPTITLE);
$auth->destroySession();

// Language Helper
$language = new Language($module);
$language->handleLanguageChangeRequest();

// Whether to cancel showing the popup
$cancelPopup = $_GET['cancelPopup'];

// This method starts the html doc
$ui = new UI($module);
$ui->ShowParticipantHeader($module->tt("logout_title"));
?>
<style>
    .swal2-timer-progress-bar {
        background: #900000 !important;
    }

    button.swal2-confirm:focus {
        box-shadow: 0 0 0 3px rgb(144 0 0 / 50%) !important;
    }
</style>
<div style="text-align: center;">
    <p>
        <?= $module->tt("ui_close_tab") ?>
    </p>
</div>
<?php if ( !$cancelPopup ) { ?>
    <script src="<?= $module->getUrl("lib/sweetalert/sweetalert2.all.min.js"); ?>"></script>
    <script>
        Swal.fire({
            imageUrl: "<?= $module->getUrl("images/RCPro_Favicon.svg") ?>",
            imageWidth: '150px',
            // Translations may contain apostrophes (French), so not a hand-quoted string
            html: <?= $module->toJavascriptString("<strong>" . $module->tt("logout_message1") . "</strong>") ?>,
            allowOutsideClick: false,
            confirmButtonText: "OK",
            confirmButtonColor: "#900000"
        });
    </script>
<?php }
$ui->EndParticipantPage(); ?>