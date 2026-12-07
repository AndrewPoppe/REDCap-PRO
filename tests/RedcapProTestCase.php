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
}
