<?php

namespace YaleREDCap\REDCapPRO;

/** @var REDCapPRO $module */

$role = $module->getUserRole($module->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
if ( $role < 3 ) {
    header("location:" . $module->getUrl("src/home.php"));
    return;
}
$module->includeFont();
$language = new Language($module);
$language->handleLanguageChangeRequest();

require_once APP_PATH_DOCROOT . 'ProjectGeneral/header.php';
$ui = new UI($module);
$ui->ShowHeader("Users");
echo "<title>" . $module->APPTITLE . " - Staff</title>
<link rel='stylesheet' type='text/css' href='" . $module->getUrl('src/css/rcpro.php') . "'/>";

// Check for errors
if ( isset($_GET["error"]) ) {
    ?>
    <script>
        Swal.fire({
            icon: "error",
            title: <?= $module->toJavascriptString($module->tt("project_error")) ?>,
            text: <?= $module->toJavascriptString($module->tt("project_error_general")) ?>,
            showConfirmButton: false
        });
    </script>
    <?php
}

$module->initializeJavascriptModuleObject();
$module->tt_transferToJavascriptModuleObject();

// Update roles if requested
if ( $_SERVER["REQUEST_METHOD"] == "POST" ) {

    // Log submission
    $module->logForm("Submitted Manage Staff Form", $_POST);

    try {
        // Read before any change: changing one user's role leaves the others' roles alone
        $projectUsers = $module->getProjectUsers();
        $oldRoles     = $module->getUserRoles(array_column($projectUsers, "username"));
        foreach ( $projectUsers as $user ) {
            $username = $user["username"];
            parse_str($username, $username_temp);
            $username_clean = array_key_first($username_temp);
            $newRole        = strval($_POST["role_select_{$username_clean}"]);
            $oldRole        = strval($oldRoles[(string) $username]);
            if ( isset($newRole) && $newRole !== '' && $newRole !== $oldRole ) {
                $module->changeUserRole($username, $oldRole, $newRole);
            }
        }
        ?>
        <script>
            Swal.fire({
                icon: "success",
                title: <?= $module->toJavascriptString($module->tt("project_staff_success_title")) ?>,
                showConfirmButton: false
            });
        </script>
        <?php
    } catch ( \Exception $e ) {
        ?>
        <script>
            Swal.fire({
                icon: "error",
                title: <?= $module->toJavascriptString($module->tt("project_error")) ?>,
                text: "<?php echo $e->getMessage(); ?>",
                showConfirmButton: false
            });
        </script>
        <?php
    }
}


?>

<div class="manageContainer wrapper" style="display: none;">
    <h2><?= $module->tt('project_staff_title') ?></h2>
    <p><?= $module->tt('project_staff_set') ?> <span id="infotext"><?= $module->tt('project_staff_instructions5') ?></span></p>
    <script>
        // A script rather than an inline handler, so that translations can hold quotes (issue #120)
        document.getElementById("infotext").addEventListener("click", function () {
            Swal.fire({
                icon: 'info',
                iconColor: 'black',
                title: <?= $module->toJavascriptString($module->tt("project_staff_roles")) ?>,
                confirmButtonText: <?= $module->toJavascriptString($module->tt("project_staff_got_it")) ?>,
                confirmButtonColor: '<?php echo $module::$COLORS["secondary"]; ?>',
                html: <?= $module->toJavascriptString(
                    $module->tt("project_staff_instructions1") . "<br><br><div style='text-align:left;'><ul>"
                    . "<li>" . $module->tt("project_staff_instructions2") . "</li>"
                    . "<li>" . $module->tt("project_staff_instructions3") . "</li>"
                    . "<li>" . $module->tt("project_staff_instructions4") . "</li>"
                    . "</ul><br></div>"
                ) ?>
            });
        });
    </script>
    <div id="loading-container" class="loader-container">
        <div id="loading" class="loader"></div>
    </div>
    <div id="parent" class="dataTableParentHidden">
        <form class="rcpro-form" id="manage-users-form" action="<?php echo $module->getUrl("src/manage-users.php"); ?>"
            method="POST" enctype="multipart/form-data" target="_self">
            <div class="form-group">
                <table class="rcpro-datatable" id="RCPRO_TABLE">
                    <caption></caption>
                    <thead>
                        <tr>
                            <th id="rcpro_username"><?= $module->tt('project_username'); ?></th>
                            <th id="rcpro_name"><?= $module->tt('project_name'); ?></th>
                            <th id="rcpro_email"><?= $module->tt('project_email'); ?></th>
                            <th id="rcpro_role"><?= $module->tt('project_role'); ?></th>
                        </tr>
                    </thead>
                    <tbody>
                    </tbody>
                </table>
                <button class="btn btn-rcpro rcpro-form-button role_select_button" id="role_select_submit" type="submit"
                    disabled><?= $module->tt('project_save_changes') ?></button>
                <button class="btn btn-secondary rcpro-form-button role_select_button" id="role_select_reset"
                    disabled><?= $module->tt('project_reset') ?></button>
            </div>
            <input type="hidden" name="redcap_csrf_token" value="<?= $module->framework->getCSRFToken() ?>">
        </form>
    </div>
</div>
<script>
    const RCPRO_module = <?= $module->framework->getJavascriptModuleObjectName() ?>;
    (function ($, window, document) {
        $(document).ready(function () {
            function checkRoleChanges() {
                let changed = false;
                $('.role_select').each(function (i, el) {
                    let val = $(el).val();
                    let orig_val = $(el).attr('orig_value');
                    if (val !== orig_val) {
                        changed = true;
                    }
                });
                return changed;
            }

            function handleButtons() {
                let changed = checkRoleChanges();
                if (changed) {
                    $('#role_select_submit').removeAttr("disabled");
                    $('#role_select_reset').removeAttr("disabled");
                } else {
                    $('#role_select_submit').attr("disabled", true);
                    $('#role_select_reset').attr("disabled", true);
                }
            }

            $('#role_select_reset').on('click', function (evt) {
                evt.preventDefault();
                $('.role_select').each(function (i, el) {
                    $(el).val($(el).attr('orig_value'));
                    $('#role_select_submit').attr("disabled", true);
                    $('#role_select_reset').attr("disabled", true);
                });
            });

            const dt = $('#RCPRO_TABLE').DataTable({
                deferRender: true,
                processing: true,
                ajax: function (data, callback, settings) {
                    RCPRO_module.ajax('getStaff', {})
                        .then(response => {
                            // A refusal (such as after a manager demotes themselves) is a message,
                            // not rows (issue #148)
                            if (!Array.isArray(response)) {
                                console.warn(response);
                                callback({ data: [] });
                                return;
                            }
                            callback({ data: response });
                        })
                        .catch(error => {
                            console.error(error);
                            callback({ data: [] });
                        });
                },
                columns: [
                    {
                        title: <?= $module->toJavascriptString($module->tt("project_username")) ?>,
                        data: 'username'
                    },
                    {
                        title: <?= $module->toJavascriptString($module->tt("project_name")) ?>,
                        data: 'fullname'
                    },
                    {
                        title: <?= $module->toJavascriptString($module->tt("project_email")) ?>,
                        data: 'email'
                    },
                    {
                        title: <?= $module->toJavascriptString($module->tt("project_user_role")) ?>,
                        data: function (row, type, val, meta) {
                            if (type === 'display') {
                                const select = document.createElement('select');
                                select.name = `role_select_${row.username}`;
                                select.id = `role_select_${row.username}`;
                                $(select).addClass('role_select');
                                $(select).attr('orig_value', row.role);
                                $(select).attr('form', 'manage-users-form');
                                select.add(new Option(<?= $module->toJavascriptString($module->tt("project_staff_no_access")) ?>, 0, row.role == 0 ? 'selected' : ''));
                                select.add(new Option(<?= $module->toJavascriptString($module->tt("project_staff_monitor")) ?>, 1, row.role == 1 ? 'selected' : ''));
                                select.add(new Option(<?= $module->toJavascriptString($module->tt("project_staff_user")) ?>, 2, row.role == 2 ? 'selected' : ''));
                                select.add(new Option(<?= $module->toJavascriptString($module->tt("project_staff_manager")) ?>, 3, row.role == 3 ? 'selected' : ''));

                                return select.outerHTML;
                            }
                            return row.role;
                        }
                    }
                ],
                stateSave: true,
                stateSaveCallback: function (settings, data) {
                    localStorage.setItem('DataTables_staff_' + settings.sInstance, JSON.stringify(data))
                },
                stateLoadCallback: function (settings) {
                    return JSON.parse(localStorage.getItem('DataTables_staff_' + settings.sInstance))
                },
                drawCallback: function (settings) {
                    document.querySelectorAll('.role_select').forEach((el) => el.onchange = handleButtons);
                },
                scrollY: '50vh',
                scrollCollapse: true,
                language: {
                    search: "_INPUT_",
                    searchPlaceholder: RCPRO_module.tt('project_dt_search_placeholder'),
                    infoFiltered: " - " + RCPRO_module.tt('project_dt_info_filtered', '_MAX_'),
                    emptyTable: RCPRO_module.tt('project_dt_empty_table'),
                    info: RCPRO_module.tt('project_dt_info', { start: '_START_', end: '_END_', total: '_TOTAL_' }),
                    infoEmpty: RCPRO_module.tt('project_dt_info_empty'),
                    lengthMenu: RCPRO_module.tt('project_dt_length_menu', '_MENU_'),
                    loadingRecords: RCPRO_module.tt('project_dt_loading_records'),
                    zeroRecords: RCPRO_module.tt('project_dt_zero_records'),
                    decimal: RCPRO_module.tt('project_dt_decimal'),
                    thousands: RCPRO_module.tt('project_dt_thousands'),
                    select: {
                        rows: {
                            _: RCPRO_module.tt('project_dt_select_rows_other'),
                            0: RCPRO_module.tt('project_dt_select_rows_zero'),
                            1: RCPRO_module.tt('project_dt_select_rows_one')
                        }
                    },
                    paginate: {
                        first: RCPRO_module.tt('project_dt_paginate_first'),
                        last: RCPRO_module.tt('project_dt_paginate_last'),
                        next: RCPRO_module.tt('project_dt_paginate_next'),
                        previous: RCPRO_module.tt('project_dt_paginate_previous')
                    },
                    aria: {
                        sortAscending: RCPRO_module.tt('project_dt_aria_sort_ascending'),
                        sortDescending: RCPRO_module.tt('project_dt_aria_sort_descending')
                    }
                } 
            });
            $('#parent').removeClass('dataTableParentHidden');
            $('.wrapper').show();
            $('#loading-container').hide();
            dt.columns.adjust().draw();
        });
    })(window.jQuery, window, document);
</script>

<?php
include_once APP_PATH_DOCROOT . 'ProjectGeneral/footer.php';