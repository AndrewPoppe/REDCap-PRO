<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

class SmokeTest extends RedcapProTestCase
{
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
    }

    /** @depends testParticipantFixtureIsRolledBack */
    public function testPreviousParticipantIsGone()
    {
        $helper = new ParticipantHelper($this->module);
        $this->assertFalse($helper->checkEmailExists('rollback.check@example.org'));
    }

    public function testProjectFixture()
    {
        $pid = $this->createRedcapProject();
        $this->assertGreaterThan(0, $pid);
        $this->setProjectContext($pid);
        $this->assertEquals($pid, $this->module->getProjectId());
    }
}
