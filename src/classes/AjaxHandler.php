<?php
namespace YaleREDCap\REDCapPRO;

class AjaxHandler
{
    private REDCapPRO $module;
    public string $method;
    public array $params;
    private $project_id;
    public $args;
    private $methods = [
        "deleteLanguage",
        "downloadLanguageFile",
        "exportLogs",
        "getLanguage",
        "getLogs",
        "getParticipants",
        "getParticipantsCC",
        "getProjectsCC",
        "getStaff",
        "getStaffCC",
        "importCsvEnroll",
        "importCsvRegister",
        "searchParticipantByEmail",
        "sendMfaTokenEmail",
        "showMFAInfo",
        "sendMFAInfo",
        "setLanguage",
        "setLanguageActiveStatus"
    ];
    public function __construct(REDCapPRO $module, string $method, array $params, $project_id, $args = null)
    {
        $this->method     = $method;
        $this->params     = $params ?? [];
        $this->module     = $module;
        $this->project_id = $project_id;
        $this->args       = $args;
    }

    public function handleAjax()
    {
        if ( !in_array($this->method, $this->methods, true) ) {
            throw new REDCapProException("Invalid ajax method");
        }
        try {
            return $this->{$this->method}();
        } catch ( \Throwable $e ) {
            $this->module->logError($e->getMessage() ?? 'Error', $e);
            return $this->module->escape($e->rcpro ?? 'Error');
        }
    }

    private function getLanguage()
    {
        try {
            $isAdmin = $this->module->framework->isSuperUser();
            $projectSettingAllowed = (bool) $this->module->framework->getSystemSetting("allow-project-language-manager");
            if ( !$isAdmin && !$projectSettingAllowed ) {
                throw new REDCapProException("Project language editing is disabled at the system level");
            }
            $role = $this->module->getUserRole($this->module->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
            if ( $role < 3 ) {
                throw new REDCapProException("You must be a manager or admin to edit languages");
            }

            $languageCode = $this->params['languageCode'] ?? null;
            if ( empty($languageCode) ) {
                throw new REDCapProException("No language code provided");
            }
            $language = new Language($this->module);

            $languages = $language->getLanguages(false);
            if (!isset($languages[$languageCode])) {
                throw new REDCapProException("Language not found");
            }
            $thisLanguage = $languages[$languageCode];
            $thisLanguage['strings'] = $language->getLanguageStrings($languageCode);
            $thisLanguage['EnglishStrings'] = $this->module->escape($language->getEnglishStrings());
            return $thisLanguage;
        } catch ( \Throwable $e ) {
            $this->module->logError($e->getMessage(), $e);
            return $this->module->escape($e->rcpro ?? 'Error');
        }
    }

    private function setLanguage()
    {
        try {
            $isAdmin = $this->module->framework->isSuperUser();
            $projectSettingAllowed = (bool) $this->module->framework->getSystemSetting("allow-project-language-manager");
            if ( !$isAdmin && !$projectSettingAllowed ) {
                throw new REDCapProException("Project language editing is disabled at the system level");
            }
            $role = $this->module->getUserRole($this->module->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
            if ( $role < 3 ) {
                throw new REDCapProException("You must be a manager or admin to edit languages");
            }
            $languageCode     = $this->params['code'];
            $languageStrings  = $this->params['strings'];
            if ( empty($languageCode) ) {
                throw new REDCapProException("No language code provided");
            }
            if ( empty($languageStrings) || !is_array($languageStrings) ) {
                throw new REDCapProException("No language strings provided or invalid format");
            }
            $direction = $this->params['direction'] ?? 'ltr';
            // The direction is printed into every page of the project (GHSA-qj7g-f94m-53hx)
            if ( !in_array($direction, [ 'ltr', 'rtl' ], true) ) {
                throw new REDCapProException("Invalid language direction");
            }
            $language = new Language($this->module);
            $builtInLanguages = $language->getBuiltInLanguages();
            // The project's own language can still be edited when a custom system language
            // has the same code (issue #189)
            $isProjectLanguage = is_string($languageCode) && $language->isProjectCustomLanguage($languageCode);
            if (isset($builtInLanguages[$languageCode]) && !$isProjectLanguage) {
                throw new REDCapProException("Cannot overwrite built-in language: " . $languageCode);
            }
            // A new code is shown on the settings page and in the language menus: letters, digits,
            // spaces and a few punctuation marks only. Existing languages can still be edited.
            $isExisting = is_string($languageCode) && array_key_exists($languageCode, $language->getLanguages(false));
            if ( !$isExisting && (!is_string($languageCode) || preg_match('/^[\p{L}\p{N}][\p{L}\p{N} _.()\-]{0,63}$/u', $languageCode) !== 1) ) {
                throw new REDCapProException("Language codes may only contain letters, digits, spaces and _ . - ( )");
            }
            // Nor can a new language take the code of a custom system language that is switched off,
            // so that a project language and a system language do not come to share a code (issue #189)
            if ( !$isExisting && in_array($languageCode, $language->getCustomSystemLanguageCodes(), true) ) {
                throw new REDCapProException("This code is reserved for a system language: " . $languageCode);
            }
            // $language->setLanguageActiveStatus($languageCode, false);
            $language->setLanguageStrings($languageCode, $languageStrings, $direction);
            return [ 'status' => 'ok' ];
        } catch ( \Throwable $e ) {
            $this->module->logError($e->getMessage(), $e);
            return ['error' => $this->module->escape($e->rcpro ?? 'Error')];
        }
    }

    private function setLanguageActiveStatus()
    {
        try {
            $isAdmin = $this->module->framework->isSuperUser();
            $projectSettingAllowed = (bool) $this->module->framework->getSystemSetting("allow-project-language-manager");
            if ( !$isAdmin && !$projectSettingAllowed ) {
                throw new REDCapProException("Project language editing is disabled at the system level");
            }
            $role = $this->module->getUserRole($this->module->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
            if ( $role < 3 ) {
                throw new REDCapProException("You must be a manager or admin to edit languages");
            }
            $languageCode = $this->params['languageCode'] ?? null;
            if ( empty($languageCode) ) {
                throw new REDCapProException("No language code provided");
            }
            $language = new Language($this->module);
            // Only languages the project already has can be switched on or off. Otherwise this
            // would add a language without the checks of setLanguage (issue #189)
            if ( !is_string($languageCode) || !array_key_exists($languageCode, $language->getLanguages(false)) ) {
                throw new REDCapProException("Language code not found: " . $languageCode);
            }
            $language->setLanguageActiveStatus($languageCode, $this->params['active']);
            return [ 'status' => 'ok' ];
        } catch ( \Throwable $e ) {
            $this->module->logError($e->getMessage(), $e);
            return $this->module->escape($e->rcpro ?? 'Error');
        }
    }

    private function deleteLanguage()
    {
        try {
            $isAdmin = $this->module->framework->isSuperUser();
            $projectSettingAllowed = (bool) $this->module->framework->getSystemSetting("allow-project-language-manager");
            if ( !$isAdmin && !$projectSettingAllowed ) {
                throw new REDCapProException("Project language editing is disabled at the system level");
            }
            $role = $this->module->getUserRole($this->module->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
            if ( $role < 3 ) {
                throw new REDCapProException("You must be a manager or admin to delete languages");
            }
            $languageCode = $this->params['languageCode'] ?? null;
            if ( empty($languageCode) ) {
                throw new REDCapProException("No language code provided");
            }
            $language = new Language($this->module);
            $builtInLanguages = $language->getBuiltInLanguages();
            // The project's own language can still be deleted when a custom system language
            // has the same code (issue #189)
            $isProjectLanguage = is_string($languageCode) && $language->isProjectCustomLanguage($languageCode);
            if (isset($builtInLanguages[$languageCode]) && !$isProjectLanguage) {
                throw new REDCapProException("Cannot delete built-in language: " . $languageCode);
            }
            $language->deleteLanguage($languageCode);
            return [ 'status' => 'ok' ];
        } catch ( \Throwable $e ) {
            $this->module->logError($e->getMessage(), $e);
            return $this->module->escape($e->rcpro ?? 'Error');
        }
    }

    private function downloadLanguageFile() 
    {
        try {
            $isAdmin = $this->module->framework->isSuperUser();
            $projectSettingAllowed = (bool) $this->module->framework->getSystemSetting("allow-project-language-manager");
            if ( !$isAdmin && !$projectSettingAllowed ) {
                throw new REDCapProException("Project language editing is disabled at the system level");
            }
            $role = $this->module->getUserRole($this->module->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
            if ( $role < 3 ) {
                throw new REDCapProException("You must be a manager or admin to download language files");
            }
            $languageCode = $this->params['languageCode'] ?? null;
            if ( empty($languageCode) ) {
                throw new REDCapProException("No language code provided");
            }
            $format = $this->params['format'] ?? 'json';
            if ( !in_array($format, ['json', 'ini'], true) ) {
                throw new REDCapProException("Invalid format specified");
            }
            $language = new Language($this->module);
            $strings = $language->getLanguageStrings($languageCode);
            if ($format === 'json') {
                return ["fileContents" => json_encode($strings, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE)];
            } else {
                $iniString = "";
                foreach ($strings as $key => $value) {
                    $iniString .= "$key = \"$value\"" . PHP_EOL;
                }
                return ["fileContents" => $iniString];  
            }
            
        } catch ( \Throwable $e ) {
            $this->module->logError($e->getMessage(), $e);
             echo json_encode([
                'status' => 'error',
                'message' => $e->rcpro ?? 'Error'
             ]);
        }
    }

    private function getLogs()
    {
        try {
            $isCC = $this->params["cc"] === TRUE;
            if ( $isCC && !$this->module->framework->isSuperUser() ) {
                throw new REDCapProException("You must be an admin to view Control Center logs");
            }
            if ( !$isCC ) {
                $role = $this->module->getUserRole($this->module->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
                if ( $role < 3 ) {
                    throw new REDCapProException("You must be a manager or admin to view logs");
                }
            }

            $baseColumns = [
                "log_id",
                "timestamp",
                "ui_id",
                "ip",
                "project_id",
                "record",
                "message"
            ];

            $start     = (int) $this->params["start"];
            $length    = (int) $this->params["length"];
            $limitTerm = ($length < 0) ? "" : " limit " . $start . "," . $length;

            if ($isCC) {
                $columns = REDCapPRO::$logColumnsCC;
                $projectClause = "";
            } else {
                $columns = REDCapPRO::$logColumns;
                $projectClause = " AND l.project_id = ?";
            }
            // Log parameters that are displayed. Searching is limited to these, so hidden
            // parameters (e.g. password reset tokens) can't be probed through search results.
            $parameterColumns = array_values(array_diff($columns, $baseColumns));

            $fastQueryParameters = [];
            $columnSearchParameters = [];

            $generalSearchTerm       = $this->params["search"]["value"] ?? "";
            $columnSearchText  = "";

            // Timestamp filtering
            $timestampFilterText       = "";
            $timestampFilterParameters = [];
            if ( $this->params["minDate"] != "" ) {
                $timestampFilterText .= " and timestamp >= ?";
                $timestampFilterParameters[] = $this->params["minDate"];
            }
            if ( $this->params["maxDate"] != "" ) {
                $timestampFilterText .= " and timestamp <= ?";
                $timestampFilterParameters[] = $this->params["maxDate"];
            }

            // Filtering
            foreach ( $this->params["columns"] ?? [] as $column ) {
                // Add any column-specific filtering
                $searchVal = $column["search"]["value"] ?? "";
                if ( $searchVal != "" && in_array($column["data"], $columns, true) ) {
                    $searchVal        = $column["search"]["regex"] == "true" ? $searchVal : sprintf("%%%s%%", $searchVal);
                    if (in_array($column["data"], $baseColumns, true)) {
                        $columnSearchText .= " and l." . $column["data"] . " like ?";
                        array_push($columnSearchParameters, $searchVal);
                    } else {
                        // Names and addresses are stored HTML-escaped, so match the term as typed or escaped (#178)
                        $columnSearchText .= " and l.log_id in (select distinct log_id from redcap_external_modules_log_parameters where name = ? and (value like ? or value like ?)) ";
                        array_push($columnSearchParameters, $column["data"], $searchVal, \REDCap::escapeHtml($searchVal));
                    }
                }
            }

            // Column names can't be bound as parameters, so only sort by columns we select
            $orderTerms = [];
            foreach ( $this->params["order"] ?? [] as $order ) {
                $column = $this->params["columns"][intval($order["column"])]["data"] ?? null;
                if ( !in_array($column, $columns, true) ) {
                    continue;
                }
                $direction    = $order["dir"] === "asc" ? "asc" : "desc";
                $orderTerms[] = $column . " " . $direction;
            }
            $orderTerm = empty($orderTerms) ? "" : " order by " . implode(", ", $orderTerms);

            // BUILD A FAST QUERY OF THE LOGS
            $sqlFull = "SELECT ";
            foreach ($columns as $key => $column) {
                if ( in_array( $column, $baseColumns, true) ) {
                    $sqlFull .= " l." . $column;
                } else {
                    $sqlFull .= " MAX(CASE WHEN p.name = '" . $column . "' THEN p.value END) AS $column ";
                }
                if ($key !== array_key_last($columns)) {
                    $sqlFull .= ", ";
                }
            }
            
            $sql = " from redcap_external_modules_log l 
                    left join redcap_external_modules_log_parameters p
                    ON p.log_id = l.log_id 
                    left join redcap_external_modules_log_parameters module_token
                    on module_token.log_id = l.log_id
                    and module_token.name = 'module_token'
                    WHERE l.external_module_id = (SELECT external_module_id FROM redcap_external_modules WHERE directory_prefix = ?)
                    and module_token.value = ? " . $projectClause;
            array_push($fastQueryParameters, $this->module->framework->getModuleInstance()->PREFIX, $this->module->getModuleToken());
            if (!$isCC) {
                array_push($fastQueryParameters, $this->project_id);
            }

            if ( $generalSearchTerm !== "" ) {
                $sql .= " and (";
                foreach ($baseColumns as $baseColumn) {
                    $sql .= "l.$baseColumn like ? or ";
                    array_push($fastQueryParameters, "%$generalSearchTerm%");
                }
                $namePlaceholders = implode(",", array_fill(0, count($parameterColumns), "?"));
                $sql .= " l.log_id in (select log_id from redcap_external_modules_log_parameters where name in ($namePlaceholders) and (value like ? or value like ?))) ";
                array_push($fastQueryParameters, ...$parameterColumns);
                array_push($fastQueryParameters, "%$generalSearchTerm%", "%" . \REDCap::escapeHtml($generalSearchTerm) . "%");
            }

            if ( $columnSearchText !== "" ) {
                $sql .= $columnSearchText;
                array_push($fastQueryParameters, ...$columnSearchParameters);
            }

            if ( $timestampFilterText !== "" ) {
                $sql .= $timestampFilterText;
                array_push($fastQueryParameters, ...$timestampFilterParameters);
            }

            $sql .= " group by l.log_id ";

            $queryResult = $this->module->framework->query($sqlFull . $sql . $orderTerm . $limitTerm, $fastQueryParameters);
            $countResult = $this->module->framework->query("SELECT * " . $sql, $fastQueryParameters)->num_rows;

            $totalCountResult = $this->module->countLogs("module_token = ?", [ $this->module->getModuleToken() ]);
            $logs        = array();
            while ( $row = $queryResult->fetch_assoc() ) {
                $logs[] = $row;
            }

            
            return [
                // Stored values such as names are escaped already: escape once (issue #178)
                "data"            => $this->escapeOnce($logs),
                "draw"            => (int) $this->params["draw"],
                "recordsTotal"    => $totalCountResult,
                "recordsFiltered" => $countResult
            ];

        } catch ( \Throwable $e ) {
            $this->module->logError('Error getting logs', $e);
        }
    }

    private function getParticipants()
    {
        $role = $this->module->getUserRole($this->module->safeGetUsername());
        if ( $role < 1 ) {
            throw new REDCapProException("You must be at least a monitor to view this page.");
        }

        $participants     = [];
        $projectHelper    = new ProjectHelper($this->module);
        $rcpro_project_id = $projectHelper->ensureProject((int) $this->project_id);
        $dagHelper        = new DAG($this->module);
        $rcpro_user_dag   = $dagHelper->getCurrentDag($this->module->safeGetUsername(), $this->project_id);
        try {
            $participantHelper = new ParticipantHelper($this->module);
            $participantList   = $participantHelper->getProjectParticipants($rcpro_project_id, $rcpro_user_dag);
            $links             = $projectHelper->getAllLinks();

            foreach ( $participantList as $participant ) {
                $rcpro_participant_id = (int) $participant["log_id"];
                $dag_id = $links[$rcpro_participant_id][$rcpro_project_id]['dag_id'];
                $dag_name             = $dagHelper->getDagName($dag_id) ?? "Unassigned";
                $thisParticipant      = [
                    'username'             => $participant["rcpro_username"] ?? "",
                    'password_set'         => $participant["pw_set"] === 'True',
                    'rcpro_participant_id' => $rcpro_participant_id,
                    'dag_name'             => $dag_name,
                    'dag_id'               => $dag_id
                ];
                if ( $role > 1 ) {
                    $thisParticipant['fname'] = $participant["fname"] ?? "";
                    $thisParticipant['lname'] = $participant["lname"] ?? "";
                    $thisParticipant['email'] = $participant["email"] ?? "";
                }
                $participants[] = $thisParticipant;
            }
        } catch ( \Throwable $e ) {
            $this->module->logError('Error fetching participant list', $e);
        } finally {
            return $this->escapeOnce($participants);
        }
    }

    /**
     * HTML-escape the strings in a list of rows exactly once
     *
     * Names and emails are stored HTML-escaped, so the framework's escape() would escape them a
     * second time and the tables would show the entities (issue #128). REDCap::escapeHtml()
     * decodes before it escapes, so stored and unescaped values both come out escaped once.
     *
     * @param array $rows
     * @return array
     */
    private function escapeOnce(array $rows) : array
    {
        array_walk_recursive($rows, function (&$value) {
            if ( is_string($value) ) {
                $value = \REDCap::escapeHtml($value);
            }
        });
        return $rows;
    }

    private function getParticipantsCC()
    {
        if ( !$this->module->framework->isSuperUser() ) {
            throw new REDCapProException("You must be an admin to view this page");
        }
        $participantHelper = new ParticipantHelper($this->module);
        $participants      = $participantHelper->getAllParticipants();
        $allProjects = $participantHelper->getAllParticipantProjects();
        $results           = [];
        foreach ( $participants as $participant ) {
            $participant_clean    = $this->escapeOnce([ $participant ])[0];
            $rcpro_participant_id = (int) $participant_clean["log_id"];
            $projects = $allProjects[$rcpro_participant_id] ?? [];
            $info_clean = [
                'User_ID'       => $participant_clean['log_id'] ?? "",
                'Username'      => $participant_clean['rcpro_username'] ?? "",
                'Registered At' => $participant_clean['timestamp'] ?? "",
                'Registered By' => $participant_clean['redcap_user'] ?? ""
            ];
            $active = !isset($participant_clean["active"]) || $participant_clean["active"] == 1;
            
            $results[]            = [
                'log_id'               => $participant_clean["log_id"],
                'rcpro_participant_id' => $rcpro_participant_id,
                'projects_array'       => $projects,
                'info'                 => $info_clean,
                'username'             => $participant_clean["rcpro_username"] ?? "",
                'password_set'         => $participant_clean["pw_set"] === 'True',
                'fname'                => $participant_clean["fname"] ?? "",
                'lname'                => $participant_clean["lname"] ?? "",
                'email'                => $participant_clean["email"] ?? "",
                'isActive'             => $active
            ];
        }
        return $results;
    }

    private function getProjectsCC()
    {
        if ( !$this->module->framework->isSuperUser() ) {
            throw new REDCapProException("You must be an admin to view this page");
        }

        $redcap_project_ids = array_values(array_unique(array_map('intval', $this->module->framework->getProjectsWithModuleEnabled())));
        if ( empty($redcap_project_ids) ) {
            return [];
        }

        // A few queries for all projects instead of several per project: large installs
        // timed out building this table one project at a time. The id lists are chunked to stay
        // well below MySQL's limit on placeholders. Roles are read from the settings table
        // directly, so unit tests must store them with storeSettingInDatabase().
        $info         = [];
        $recordCounts = [];
        $staffCounts  = [];
        foreach ( array_chunk($redcap_project_ids, 5000) as $chunk ) {
            $placeholders = implode(",", array_fill(0, count($chunk), "?"));

            $result = $this->module->query(
                "SELECT project_id, app_title, status, completed_time FROM redcap_projects WHERE project_id IN ($placeholders)",
                $chunk
            );
            while ( $row = $result->fetch_assoc() ) {
                $info[(int) $row["project_id"]] = $row;
            }

            $result = $this->module->query(
                "SELECT project_id, COUNT(record) AS num FROM redcap_record_list WHERE project_id IN ($placeholders) GROUP BY project_id",
                $chunk
            );
            while ( $row = $result->fetch_assoc() ) {
                $recordCounts[(int) $row["project_id"]] = (int) $row["num"];
            }

            $result = $this->module->query(
                "SELECT s.project_id, s.type, s.value FROM redcap_external_module_settings s
                    JOIN redcap_external_modules m ON m.external_module_id = s.external_module_id
                    WHERE m.directory_prefix = ? AND s.`key` IN ('managers', 'users', 'monitors') AND s.project_id IN ($placeholders)",
                array_merge([ $this->module->PREFIX ], $chunk)
            );
            while ( $row = $result->fetch_assoc() ) {
                $staff = in_array($row["type"], [ "json", "json-array" ], true) ? json_decode((string) $row["value"], true) : $row["value"];
                $staff = array_filter((array) $staff, fn($user) => $user !== "" && $user !== null);
                $pid   = (int) $row["project_id"];
                $staffCounts[$pid] = ($staffCounts[$pid] ?? 0) + count($staff);
            }
        }

        // The first PROJECT entry for a pid is its REDCapPRO project, as in ProjectHelper::getProjectIdFromPID()
        $rcproProjectIds = [];
        $result          = $this->module->selectLogs(
            "SELECT log_id, pid WHERE message = 'PROJECT' AND (project_id IS NULL OR project_id IS NOT NULL)",
            []
        );
        while ( $row = $result->fetch_assoc() ) {
            $pid   = (int) $row["pid"];
            $logId = (int) $row["log_id"];
            if ( !isset($rcproProjectIds[$pid]) || $logId < $rcproProjectIds[$pid] ) {
                $rcproProjectIds[$pid] = $logId;
            }
        }

        // Active links, counted as Project::getParticipantCount() does
        $participantCounts = [];
        $result            = $this->module->selectLogs(
            "SELECT rcpro_project_id WHERE message = 'LINK' AND active = 1 AND (project_id IS NULL OR project_id IS NOT NULL)",
            []
        );
        while ( $row = $result->fetch_assoc() ) {
            $rcproProjectId                     = (int) $row["rcpro_project_id"];
            $participantCounts[$rcproProjectId] = ($participantCounts[$rcproProjectId] ?? 0) + 1;
        }

        $results = [];
        foreach ( $redcap_project_ids as $id ) {
            $rcpro_project_id = $rcproProjectIds[$id] ?? null;
            $results[]        = [
                "project_id"                 => $id,
                "rcpro_project_id"           => $rcpro_project_id,
                "project_rcpro_home"         => $this->module->getUrl("src/home.php?pid={$id}"),
                "project_rcpro_manage"       => $this->module->getUrl("src/manage.php?pid={$id}"),
                "project_rcpro_manage_users" => $this->module->getUrl("src/manage-users.php?pid={$id}"),
                "project_records"            => APP_PATH_WEBROOT_FULL . APP_PATH_WEBROOT . "DataEntry/record_status_dashboard.php?pid={$id}",
                "title"                      => $info[$id]["app_title"] ?? "",
                "status"                     => Project::statusLabel($info[$id] ?? null),
                "participant_count"          => $participantCounts[$rcpro_project_id] ?? 0,
                "staff_count"                => $staffCounts[$id] ?? 0,
                "record_count"               => $recordCounts[$id] ?? 0
            ];
        }
        return $results;
    }

    private function getStaff()
    {
        $role = $this->module->getUserRole($this->module->safeGetUsername());
        if ( $role < 3 ) {
            throw new REDCapProException("You must be a manager to view this page.");
        }
        $users        = [];
        $projectUsers = $this->module->getProjectUsers();
        $roles        = $this->module->getUserRoles(array_column($projectUsers, "username"));
        foreach ( $projectUsers as $user ) {
            $users[] = [
                "username" => $user["username"],
                "fullname" => $user["fullname"],
                "email"    => $user["email"],
                "role"     => $roles[(string) $user["username"]]
            ];
        }
        return $this->module->framework->escape($users);

    }

    private function getStaffCC()
    {
        if ( !$this->module->framework->isSuperUser() ) {
            throw new REDCapProException("You must be an admin to view this page");
        }

        global $redcap_version;
        $baseUrlPath = APP_PATH_WEBROOT_FULL . 'redcap_v' . $redcap_version . '/';

        $users   = $this->module->getAllUsers();
        $results = [];
        foreach ( $users as $user ) {
            if ( $user["username"] == '' ) {
                continue; // skip blank users
            }
            $user      = $this->module->framework->escape($user);
            $results[] = [
                "username" => $user["username"],
                "name"     => $user["name"],
                "email"    => $user["email"],
                "projects" => $user["projects"],
                "userLink" => $baseUrlPath . "ControlCenter/view_users.php?username=" . $user["username"]
            ];
        }
        return $results;
    }

    private function exportLogs()
    {
        try {
            if ( $this->params["cc"] && !$this->module->framework->isSuperUser() ) {
                throw new REDCapProException("You must be an admin to view Control Center logs");
            }
            $role = $this->module->getUserRole($this->module->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
            if ( $role < 3 ) {
                return;
            }
            $this->module->logEvent("Exported logs", [
                "export_type" => $this->params["export_type"],
                "redcap_user" => $this->module->safeGetUsername(),
                "export_page" => $this->params["cc"] ? "src/cc_logs" : "src/logs"
            ]);
        } catch ( \Throwable $e ) {
            $this->module->logError($e->getMessage(), $e);
        }
    }

    private function importCsvRegister()
    {
        try {

            // Check that user has permission to register participants
            $role = $this->module->getUserRole($this->module->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
            if ( !$role || $role < 2 ) {
                return;
            }

            $this->module->logEvent("Importing CSV register", [ 'contents' => json_encode($this->params, JSON_PRETTY_PRINT) ]);
            $csvString         = $this->params['data'];
            $participantImport = new CsvRegisterImport($this->module, $csvString);
            $participantImport->parseCsvString();

            $contentsValid = $participantImport->contentsValid();
            if ( !$contentsValid ) {
                $message = json_encode([
                    'status'  => 'error',
                    'message' => implode('<br>', $participantImport->errorMessages)
                ]);
            } elseif ( filter_var($this->params['confirm'], FILTER_VALIDATE_BOOLEAN) ) {
                $result  = $participantImport->import();
                $message = json_encode($result ? [
                    'status' => 'ok',
                    'result' => $result
                ] : [
                    'status'  => 'error',
                    'message' => 'The import did not complete. Some participants may already have been registered and sent their account email: remove them from the file before importing it again.'
                ]);
            } else {
                $message = json_encode([
                    'status' => 'ok',
                    'table'  => $participantImport->getUpdateTable()
                ]);
            }
            return $message;
        } catch ( \Throwable $e ) {
            $this->module->logError($e->getMessage(), $e);
        }
    }

    private function importCsvEnroll()
    {
        try {

            // Check that user has permission to enroll participants
            $role = $this->module->getUserRole($this->module->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
            if ( !$role || $role < 2 ) {
                return;
            }

            $this->module->logEvent("Importing CSV enroll", [ 'contents' => json_encode($this->params, JSON_PRETTY_PRINT) ]);
            $csvString         = $this->params['data'];
            $participantImport = new CsvEnrollImport($this->module, $csvString);
            $participantImport->parseCsvString();

            $contentsValid = $participantImport->contentsValid();
            if ( !$contentsValid ) {
                $message = json_encode([
                    'status'  => 'error',
                    'message' => implode('<br>', $participantImport->errorMessages)
                ]);
            } elseif ( filter_var($this->params['confirm'], FILTER_VALIDATE_BOOLEAN) ) {
                $result  = $participantImport->import();
                $message = json_encode($result ? [
                    'status' => 'ok',
                    'result' => $result
                ] : [
                    'status'  => 'error',
                    'message' => 'The import did not complete. Some participants may already have been enrolled: check Manage Participants before importing the file again.'
                ]);
            } else {
                $message = json_encode([
                    'status' => 'ok',
                    'table'  => $participantImport->getUpdateTable()
                ]);
            }
            return $message;
        } catch ( \Throwable $e ) {
            $this->module->logError($e->getMessage(), $e);
        }
    }

    private function searchParticipantByEmail()
    {
        try {

            // Check that user has permission to search participants
            $role = $this->module->getUserRole($this->module->safeGetUsername()); // 3=admin/manager, 2=user, 1=monitor, 0=not found
            if ( !$role || $role < 2 ) {
                return;
            }

            $email = filter_var($this->params['searchTerm'], FILTER_VALIDATE_EMAIL);
            if ( empty($email) ) {
                return "<font style='color: red;'>Search term is not a valid email address</font>";
            }
            $this->module->logEvent("Searching for participant by email", [ 'email' => $email ]);
            $participantHelper    = new ParticipantHelper($this->module);
            $result               = $participantHelper->searchParticipants($email);
            $hint                 = "";
            $rcpro_participant_id = null;
            while ( $row = $result->fetch_assoc() ) {
                $fname                = \REDCap::escapeHtml($row["fname"]);
                $lname                = \REDCap::escapeHtml($row["lname"]);
                $email                = \REDCap::escapeHtml($row["email"]);
                $username             = \REDCap::escapeHtml($row["rcpro_username"]);
                $id                   = \REDCap::escapeHtml($row["log_id"]);
                $rcpro_participant_id = $id;
                // Values go in data attributes, not in an inline script: the browser decodes the
                // attribute before running it, so escaped quotes would end the script's strings
                $hint .= "<div class='searchResult' data-fname='{$fname}' data-lname='{$lname}' data-email='{$email}' data-id='{$id}' data-username='{$username}'><strong>{$username}</strong> - {$fname} {$lname} - {$email}</div>";
            }

            if ( $hint === "" ) {
                $response = "No Participants Found";
            } elseif ( isset($rcpro_participant_id) && !$participantHelper->isParticipantActive($rcpro_participant_id) ) {
                $response = "<div class='searchResult'>The user associated with this email is not currently active in REDCapPRO.<br>Contact your REDCap Administrator with questions.</div>";
            } else {
                $response = $hint;
            }
            return $response;

        } catch ( \Throwable $e ) {
            $this->module->logError($e->getMessage(), $e);
        }
    }

    private function sendMfaTokenEmail()
    {
        try {
            $auth = new Auth($this->module->APPTITLE);
            $auth->init();
            $participantHelper = new ParticipantHelper($this->module);
            $participantEmail  = $participantHelper->getEmail($auth->get_participant_id());
            $auth->clear_email_mfa_code();
            $code = $auth->get_email_mfa_code();
            return $this->module->sendMfaTokenEmail($participantEmail, $code);
        } catch ( \Throwable $e ) {
            $this->module->logError($e->getMessage(), $e);
        }
    }

    private function showMFAInfo()
    {
        try {
            $auth = new Auth($this->module->APPTITLE);
            $auth->init();
            return $this->getAuthenticatorAppSetupInfo($auth);
        } catch ( \Throwable $e ) {
            $this->module->logError('Error showing Authenticator App Info', $e);
        }
    }

    /**
     * The secret and QR code with which the participant of a session sets up an authenticator app on mfa.php
     *
     * This runs before MFA is complete, so the secret is only given to a session that has passed the
     * email code, and only while the participant has no confirmed authenticator app; the secret of a
     * confirmed one is only ever emailed (sendMFAInfo) (GHSA-7w53-j8g4-595v).
     *
     * @param Auth $auth The participant's session
     *
     * @return array{mfa_secret: string, url: string, username: string}|null
     */
    public function getAuthenticatorAppSetupInfo(Auth $auth) : ?array
    {
        $settings             = new ProjectSettings($this->module);
        $participantHelper    = new ParticipantHelper($this->module);
        $project_id           = (int) $this->project_id;
        $rcpro_participant_id = (int) $auth->get_participant_id();

        $mfa_secret = null;
        if (
            $auth->is_logged_in() &&
            $rcpro_participant_id > 0 &&
            $settings->mfaEnabled($project_id) &&
            $settings->mfaAuthenticatorAppEnabled($project_id) &&
            $auth->is_mfa_method_verified(Auth::MFA_METHOD_EMAIL)
        ) {
            $mfa_secret = $participantHelper->getMfaSecretForSetup($rcpro_participant_id);
        }
        if ( empty($mfa_secret) ) {
            $this->module->logEvent("Authenticator App Info Request Refused", [
                "rcpro_participant_id" => $rcpro_participant_id
            ]);
            return null;
        }

        $rcpro_username = $participantHelper->getUserName($rcpro_participant_id);
        $otpauth        = $auth->create_totp_mfa_otpauth($rcpro_username, $mfa_secret);
        $url            = $auth->get_totp_mfa_qr_url($otpauth, $this->module);

        return [
            'mfa_secret' => $mfa_secret,
            'url'        => $url,
            'username'   => $rcpro_username
        ];
    }

    private function sendMFAInfo()
    {
        try {
            $auth = new Auth($this->module->APPTITLE);
            $auth->init();
            $rcpro_participant_id = $auth->get_participant_id();
            if ( $rcpro_participant_id == 0 ) {
                throw new REDCapProException("No participant ID found");
            }
            return $this->module->sendAuthenticatorAppInfoEmail($rcpro_participant_id);
        } catch ( \Throwable $e ) {
            $this->module->logError('Error sending Authenticator App Info email', $e);
        }
    }
}