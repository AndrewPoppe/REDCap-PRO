<?php
namespace YaleREDCap\REDCapPRO;

// For now, the path to "redcap_connect.php" has to be hard coded
// (see the External Module Framework's unit testing documentation).
require_once __DIR__ . '/../../../redcap_connect.php';

/**
 * Base class of REDCap-PRO's unit tests.
 *
 * ModuleBaseTest gives every test a fresh module instance in $this->module and keeps
 * module settings in memory. REDCap-PRO additionally stores participants, projects and
 * enrollments as rows of the External Module log tables, in the real database. To keep
 * tests from leaving data behind (or seeing each other's data), each test runs inside
 * a database transaction that is rolled back afterwards.
 *
 * Test classes must sit directly in the module's "tests" directory: ModuleBaseTest
 * works out which module to load from the location of the test class file.
 */
abstract class RedcapProTestCase extends \ExternalModules\ModuleBaseTest
{
    /** @var REDCapPRO */
    public $module;

    private array $serverBackup = [];
    private int $participantCounter = 0;
    /** @var string[] files written by createEdoc(), deleted in tearDown() */
    private array $edocFiles = [];

    public function setUp() : void
    {
        parent::setUp();

        // The framework creates the module's row in redcap_external_modules the first time
        // it is needed and remembers the ID for the rest of the process. That must happen
        // before the transaction starts: otherwise the rollback removes the row while the
        // remembered ID lives on, and every later test logs against a module that is gone.
        \ExternalModules\ExternalModules::getIdForPrefix($this->module->PREFIX);

        $this->serverBackup = $_SERVER;
        $_GET     = [];
        $_POST    = [];
        $_SESSION = [];
        db_query('START TRANSACTION');
    }

    public function tearDown() : void
    {
        db_query('ROLLBACK');
        foreach ( $this->edocFiles as $file ) {
            @unlink($file);
        }
        $this->edocFiles = [];
        \ExternalModules\ExternalModules::setUsername(null);
        \ExternalModules\ExternalModules::setSuperUser(null);
        $_SERVER  = $this->serverBackup;
        $_GET     = [];
        $_POST    = [];
        $_SESSION = [];
        parent::tearDown();
    }

    /**
     * Create a REDCap-PRO participant.
     *
     * @return array{id: int, username: string, email: string, fname: string, lname: string}
     */
    protected function createParticipant(?string $email = null, string $fname = 'Test', string $lname = 'Participant') : array
    {
        $this->participantCounter++;
        $email ??= 'unit.test.' . bin2hex(random_bytes(6)) . '.' . $this->participantCounter . '@example.org';
        $helper   = new ParticipantHelper($this->module);
        $username = $helper->createParticipant($email, $fname, $lname);
        $this->assertNotEmpty($username, 'createParticipant() should return the new username');

        return [
            'id'       => (int) $helper->getParticipantIdFromUsername($username),
            'username' => $username,
            'email'    => $email,
            'fname'    => $fname,
            'lname'    => $lname,
        ];
    }

    /**
     * Create an empty REDCap project and return its project ID. The project disappears
     * when the test's transaction is rolled back.
     */
    protected function createRedcapProject(string $title = 'REDCapPRO unit test project') : int
    {
        $name = 'rcpro_unit_test_' . bin2hex(random_bytes(8));
        $this->module->query(
            'INSERT INTO redcap_projects (project_name, app_title, status, creation_time) VALUES (?, ?, 0, NOW())',
            [ $name, $title ]
        );
        $result = $this->module->query('SELECT project_id FROM redcap_projects WHERE project_name = ?', [ $name ]);
        return (int) $result->fetch_assoc()['project_id'];
    }

    /**
     * Make the code under test believe it runs in the context of a project,
     * the way a page request with ?pid=N does.
     */
    protected function setProjectContext(int $pid) : void
    {
        $_GET['pid'] = (string) $pid;
    }

    /**
     * Read one parameter of a module log row (participants, projects and enrollments
     * are log rows whose data are log parameters).
     */
    protected function getLogParameter(int $logId, string $name) : ?string
    {
        $result = $this->module->query(
            'SELECT value FROM redcap_external_modules_log_parameters WHERE log_id = ? AND name = ?',
            [ $logId, $name ]
        );
        $row = $result->fetch_assoc();
        return $row === null ? null : (string) $row['value'];
    }

    /**
     * Overwrite one parameter of a module log row, e.g. to move a token's expiry time into the past.
     */
    protected function setLogParameter(int $logId, string $name, string $value) : void
    {
        $this->module->query(
            'UPDATE redcap_external_modules_log_parameters SET value = ? WHERE log_id = ? AND name = ?',
            [ $value, $logId, $name ]
        );
    }

    /**
     * Enroll a participant in a REDCap project the way the Enroll page does: with that
     * project as the project context. The context stays set afterwards, because several
     * of the module's enrollment queries only find rows written under the current project.
     *
     * @return array{rcpro_project_id: int, link_id: int} IDs of the PROJECT and LINK log rows
     */
    protected function enrollParticipant(int $participantId, int $pid, ?int $dag = null) : array
    {
        $this->setProjectContext($pid);
        $projectHelper = new ProjectHelper($this->module);
        $username      = (new ParticipantHelper($this->module))->getUserName($participantId);
        $this->assertTrue(
            $projectHelper->enrollParticipant($participantId, $pid, $dag, $username),
            'enrollParticipant() should report success'
        );
        $rcproProjectId = (int) $projectHelper->getProjectIdFromPID($pid);

        return [
            'rcpro_project_id' => $rcproProjectId,
            'link_id'          => (int) $projectHelper->getLinkId($participantId, $rcproProjectId),
        ];
    }

    /**
     * The module's log rows with the given message, oldest first. Only rows written during
     * the current test are found, because every test gets a new module token.
     *
     * @param string[] $parameters log parameters to return in addition to log_id and project_id
     * @return array<int, array<string, mixed>>
     */
    protected function findLogs(string $message, array $parameters = []) : array
    {
        $columns = implode(', ', array_merge([ 'log_id', 'project_id' ], $parameters));
        $result  = $this->module->selectLogs(
            "SELECT {$columns} WHERE message = ? AND (project_id IS NULL OR project_id IS NOT NULL)",
            [ $message ]
        );
        $rows = [];
        while ( $row = $result->fetch_assoc() ) {
            $rows[] = $row;
        }
        usort($rows, fn ($a, $b) => $a['log_id'] <=> $b['log_id']);
        return $rows;
    }

    /**
     * Make the code under test see a logged-in REDCap user. The user gets a redcap_user_information
     * row inside the test's transaction, because the framework's getUser() needs one.
     */
    protected function actAs(string $username, bool $superUser = false) : void
    {
        $this->createRedcapUser($username, $superUser);
        \ExternalModules\ExternalModules::setUsername($username);
        $this->assertSame($username, $this->module->safeGetUsername());
    }

    /**
     * Create a REDCap user (a redcap_user_information row inside the test's transaction)
     * without logging in as that user.
     */
    protected function createRedcapUser(string $username, bool $superUser = false) : void
    {
        $this->module->query(
            'INSERT INTO redcap_user_information (username, user_email, user_firstname, user_lastname, super_user)
             VALUES (?, ?, ?, ?, ?)',
            [ $username, $username . '@example.org', 'Unit', 'Tester', $superUser ? 1 : 0 ]
        );
    }

    /**
     * Store a module setting as a row of redcap_external_module_settings (system setting when
     * $pid is null). Needed for the framework methods that read the table instead of the
     * in-memory test settings, e.g. getSubSettings().
     */
    protected function storeSettingInDatabase(string $key, $value, ?int $pid = null) : void
    {
        $moduleId = \ExternalModules\ExternalModules::getIdForPrefix($this->module->PREFIX);
        // Replace, not add to, a value the server already has (e.g. left by the e2e suite):
        // the framework reads only one of several rows with the same key.
        $this->module->query(
            'DELETE FROM redcap_external_module_settings WHERE external_module_id = ? AND project_id <=> ? AND `key` = ?',
            [ $moduleId, $pid, $key ]
        );
        $this->module->query(
            'INSERT INTO redcap_external_module_settings (external_module_id, project_id, `key`, type, value)
             VALUES (?, ?, ?, ?, ?)',
            [
                $moduleId,
                $pid,
                $key,
                is_array($value) ? 'json-array' : 'string',
                is_array($value) ? json_encode($value) : (string) $value,
            ]
        );
    }

    /**
     * Store a file the way REDCap stores uploaded files (local edoc storage) and return its doc_id.
     * The metadata row is rolled back and the file is deleted after the test.
     */
    protected function createEdoc(string $contents, string $docName = 'unit-test.ini', string $mimeType = 'text/plain') : int
    {
        $storedName = 'rcpro_unit_test_' . bin2hex(random_bytes(8)) . '_' . $docName;
        $path       = EDOC_PATH . \Files::getLocalStorageSubfolder(null, true) . $storedName;
        $this->assertNotFalse(file_put_contents($path, $contents), "Could not write {$path}");
        $this->edocFiles[] = $path;
        $this->module->query(
            'INSERT INTO redcap_edocs_metadata (stored_name, mime_type, doc_name, doc_size, file_extension, stored_date)
             VALUES (?, ?, ?, ?, ?, NOW())',
            [ $storedName, $mimeType, $docName, strlen($contents), pathinfo($docName, PATHINFO_EXTENSION) ]
        );
        $result = $this->module->query('SELECT doc_id FROM redcap_edocs_metadata WHERE stored_name = ?', [ $storedName ]);
        return (int) $result->fetch_assoc()['doc_id'];
    }

    /**
     * Give a REDCap user a REDCap-PRO role (3 manager, 2 user, 1 monitor) in a project by writing the
     * in-memory role lists directly, without the logging done by changeUserRole().
     */
    protected function assignRole(string $username, int $role, int $pid) : void
    {
        $key   = [ 3 => 'managers', 2 => 'users', 1 => 'monitors' ][$role];
        $users = $this->module->getProjectSetting($key, $pid) ?? [ '' ];
        $users[] = $username;
        $this->module->setProjectSetting($key, $users, $pid);
    }

    /**
     * Give a REDCap user rights in a project (a redcap_user_rights row), optionally assigned to a DAG.
     */
    protected function addProjectUser(int $pid, string $username, ?int $groupId = null) : void
    {
        $this->module->query(
            'INSERT INTO redcap_user_rights (project_id, username, group_id) VALUES (?, ?, ?)',
            [ $pid, $username, $groupId ]
        );
    }

    /**
     * Create a data access group in a project and return its group_id.
     */
    protected function createDag(int $pid, string $name) : int
    {
        $this->module->query('INSERT INTO redcap_data_access_groups (project_id, group_name) VALUES (?, ?)', [ $pid, $name ]);
        $result = $this->module->query('SELECT MAX(group_id) AS id FROM redcap_data_access_groups WHERE project_id = ?', [ $pid ]);
        return (int) $result->fetch_assoc()['id'];
    }

    /**
     * The e-mails REDCap logged in redcap_outgoing_email_sms_log for a recipient, oldest first.
     * Messages sent during the test are rolled back with it (the copy in the mail catcher is not).
     *
     * @return array<int, array<string, mixed>>
     */
    protected function findSentEmails(string $recipient) : array
    {
        $result = $this->module->query(
            'SELECT sender, recipients, email_cc, email_subject, message_html
             FROM redcap_outgoing_email_sms_log WHERE recipients = ? ORDER BY email_id',
            [ $recipient ]
        );
        $emails = [];
        while ( $row = $result->fetch_assoc() ) {
            $emails[] = $row;
        }
        return $emails;
    }
}
