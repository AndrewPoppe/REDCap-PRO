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
$ui->ShowHeader("Logs");
$module->initializeJavascriptModuleObject();
$module->tt_transferToJavascriptModuleObject();
?>

<title>
    <?= $module->APPTITLE ?>
</title>
<link rel="stylesheet" href="//code.jquery.com/ui/1.12.1/themes/base/jquery-ui.css">
<link href="https://cdn.datatables.net/v/dt/jszip-3.10.1/dt-2.1.3/b-3.1.1/b-colvis-3.1.1/b-html5-3.1.1/sr-1.4.1/datatables.min.css" rel="stylesheet">
<script src="https://cdn.datatables.net/v/dt/jszip-3.10.1/dt-2.1.3/b-3.1.1/b-colvis-3.1.1/b-html5-3.1.1/sr-1.4.1/datatables.min.js" integrity="sha512-rel6rKMl1P/jzxDBBLAg4+i3r3sbvTfHJlp/BdGU00s7Zn8HHj1Yb4XYDo4sKuM5WVz1ldkqJgx2+gue608VHg==" crossorigin="anonymous"></script>
<script src="https://code.jquery.com/ui/1.14.0/jquery-ui.js" integrity="sha512-cxRn/7O+JWSqvBOGeODaC+v9wr7RFllEwd6SBAub5ZuBPEzBtYZXTx46KNnlzvEfG42CzbwfscbBYZYcgrXKNA==" crossorigin="anonymous" defer></script>
<link rel="stylesheet" type="text/css" href="<?= $module->getUrl("src/css/rcpro.php") ?>" />

<div class="manageContainer wrapper log-wrapper" style="display: none;">
    <h2><?= $module->tt("project_logs_page_title") ?></h2>
    <p><?= $module->tt("project_logs_page_subtitle") ?></p>
    <div id="loading-container" class="loader-container">
        <div id="loading" class="loader"></div>
    </div>
    <div id="logs" class="dataTableParentHidden rcpro-form">
        <table class="rcpro-datatable compact hover" id="RCPRO_TABLE" style="width:100%;">
            <caption><?= $module->tt("project_logs_caption") ?></caption>
            <thead>
                <tr>
                    <?php
                    foreach ( REDCapPRO::$logColumns as $column ) {
                        echo "<th id='rcpro_{$column}' class='dt-center'>" . ucwords(str_replace("_", " ", $column)) . "</th>";
                    }
                    ?>
                </tr>
            </thead>
            <tbody>
            </tbody>
        </table>
    </div>
</div>
<script>
    (function ($, window, document) {

        const RCPRO_module = <?= $module->getJavascriptModuleObjectName() ?>;
        const columns = ["<?= implode('", "', REDCapPRO::$logColumns) ?>"];

        function logExport(type) {
            RCPRO_module.ajax('exportLogs', { cc: false, export_type: type });
        }

        $(document).ready(function () {
            $('#RCPRO_TABLE').DataTable({
                deferRender: true,
                serverSide: true,
                processing: true,
                searchDelay: 1000,
                order: [[0, 'desc']],
                ajax: function (data, callback, settings) {
                    const payload = {
                        draw: data.draw,
                        search: data.search,
                        start: data.start,
                        length: data.length,
                        order: data.order,
                        columns: data.columns,
                        cc: false
                    }
                    RCPRO_module.ajax('getLogs', payload)
                        .then(response => {
                            callback(response);
                        })
                        .catch(error => {
                            console.error(error);
                            callback({ data: [] });
                        });
                },
                columns: columns.map(column => {
                    return {
                        data: column,
                        defaultContent: ""
                    }
                }),
                createdRow: function (row, data, dataIndex, cells) {
                    let allData = "<div style=\"display: block; text-align:left;\"><ul>";
                    for (column of columns) {
                        const value = data[column];
                        if (value && value != "") {
                            allData += "<li><strong>" + column + "</strong>: " + value + "</li>";
                        }
                    }
                    allData += "</ul></div>";
                    $(row).addClass('hover pointer');
                    $(row).on('click', function () {
                        Swal.fire({
                            confirmButtonColor: "<?= $module::$COLORS["primary"] ?>",
                            allowEnterKey: false,
                            html: allData
                        });
                    });
                },
                layout: {
                    topStart: ['pageLength', 'buttons'],
                    topEnd: 'search'
                },
                stateSave: true,
                stateSaveCallback: function (settings, data) {
                    localStorage.setItem('DataTables_logs_' + settings.sInstance, JSON.stringify(data))
                },
                stateLoadCallback: function (settings) {
                    return JSON.parse(localStorage.getItem('DataTables_logs_' + settings.sInstance))
                },
                colReorder: false,
                buttons: [
                    'colvis',
                {
                    text: <?= $module->toJavascriptString($module->tt("project_logs_restore_default")) ?>,
                    action: function (e, dt, node, config) {
                        dt.state.clear();
                        window.location.reload();
                    }
                },
                {
                    extend: 'csv',
                    exportOptions: {
                        columns: ':visible',
                        format: {
                            // A spreadsheet runs a value that starts with = + - @ (or a tab or carriage
                            // return) as a formula: export such values as text (GHSA-x248-5h7m-9wqx)
                            body: function (data) {
                                // First what the CSV button does by default: strip HTML, trim, decode entities
                                const stripped = $.fn.dataTable.Buttons.stripData(data, null);
                                const text = stripped === null || stripped === undefined ? '' : String(stripped);
                                return /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
                            }
                        }
                    },
                    customize: function (csv) {
                        logExport("csv");
                        return csv;
                    }
                },
                {
                    extend: 'excel',
                    exportOptions: {
                        columns: ':visible'
                    },
                    customize: function (excel) {
                        logExport("excel");
                        return excel;
                    }
                },
                ],
                scrollX: true,
                scrollY: '50vh',
                scrollCollapse: true,
                initComplete: function() {
                    $('#RCPRO_TABLE').DataTable().columns.adjust();  
                },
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

            $('#logs').removeClass('dataTableParentHidden');
            $('#loading-container').hide();
            $('.wrapper').show();

            $('#RCPRO_TABLE').DataTable().on('buttons-action', function (e, buttonApi, dataTable, node, config) {
                const text = buttonApi.text();
                if (text.search(/Panes|Builder/)) {
                    $('.dt-button-collection').draggable();
                }
            });
        });
    }(window.jQuery, window, document));
</script>
<?php
include APP_PATH_DOCROOT . 'ProjectGeneral/footer.php';
?>