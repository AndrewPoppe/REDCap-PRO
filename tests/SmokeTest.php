<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

class SmokeTest extends RedcapProTestCase
{
    /** Log ID of the participant created by testParticipantFixtureIsRolledBack */
    private static int $rolledBackLogId = 0;
    /** Project ID of the project created by testProjectFixture */
    private static int $rolledBackPid = 0;

    public function testModuleLoads()
    {
        $this->assertInstanceOf(REDCapPRO::class, $this->module);
    }

    public function testParticipantFixtureIsRolledBack()
    {
        $helper = new ParticipantHelper($this->module);
        $p = $this->createParticipant('rollback.check@example.org');
        $this->assertMatchesRegularExpression('/^\d{3}-\d{2}-\d{3}$/', $p['username']);
        $this->assertTrue($helper->checkEmailExists('rollback.check@example.org'));
        $this->assertSame('rollback.check@example.org', $this->getLogParameter($p['id'], 'email'));
        self::$rolledBackLogId = $p['id'];
    }

    /**
     * Counted straight from the tables: the module's own lookups only see logs with the
     * current module token, and every test gets a new token.
     *
     * @depends testParticipantFixtureIsRolledBack
     */
    public function testPreviousParticipantIsGone()
    {
        $this->assertSame(0, $this->countRows(
            "SELECT COUNT(*) AS n FROM redcap_external_modules_log_parameters WHERE name = 'email' AND value = ?",
            [ 'rollback.check@example.org' ]
        ));
        $this->assertSame(0, $this->countRows(
            'SELECT COUNT(*) AS n FROM redcap_external_modules_log WHERE log_id = ?',
            [ self::$rolledBackLogId ]
        ));
    }

    public function testProjectFixture()
    {
        $pid = $this->createRedcapProject();
        $this->assertGreaterThan(0, $pid);
        $this->setProjectContext($pid);
        $this->assertEquals($pid, $this->module->getProjectId());
        self::$rolledBackPid = $pid;
    }

    /** @depends testProjectFixture */
    public function testPreviousProjectIsGone()
    {
        $this->assertSame(0, $this->countRows(
            'SELECT COUNT(*) AS n FROM redcap_projects WHERE project_id = ?',
            [ self::$rolledBackPid ]
        ));
    }

    private function countRows(string $sql, array $params) : int
    {
        return (int) $this->module->query($sql, $params)->fetch_assoc()['n'];
    }
}
