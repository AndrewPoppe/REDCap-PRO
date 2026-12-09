<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * REDCap-PRO projects (PROJECT log rows, one per REDCap project) and enrollments (LINK rows
 * between a participant and a project), through ProjectHelper, the participant-side
 * enrollment queries of ParticipantHelper, and the Project class.
 */
class ProjectHelperTest extends RedcapProTestCase
{
    private const UNKNOWN_ID = PHP_INT_MAX;

    private ProjectHelper $projects;
    private ParticipantHelper $participants;

    public function setUp() : void
    {
        parent::setUp();
        $this->projects     = new ProjectHelper($this->module);
        $this->participants = new ParticipantHelper($this->module);
    }

    /** Number of PROJECT rows for a REDCap project. */
    private function countProjectRows(int $pid) : int
    {
        return (int) $this->module->countLogsValidated(
            "message = 'PROJECT' AND pid = ? AND (project_id IS NULL OR project_id IS NOT NULL)",
            [ $pid ]
        );
    }

    /** Number of LINK rows between a participant and a REDCap-PRO project, active or not. */
    private function countLinkRows(int $participantId, int $rcproProjectId) : int
    {
        return (int) $this->module->countLogsValidated(
            "message = 'LINK' AND rcpro_participant_id = ? AND rcpro_project_id = ? AND (project_id IS NULL OR project_id IS NOT NULL)",
            [ $participantId, $rcproProjectId ]
        );
    }

    // Projects

    public function testAddProjectStoresAnActiveProject()
    {
        $pid = $this->createRedcapProject();

        $rcproProjectId = $this->projects->addProject($pid);

        $this->assertGreaterThan(0, $rcproProjectId);
        $this->assertSame((string) $pid, $this->getLogParameter($rcproProjectId, 'pid'));
        $this->assertSame('1', $this->getLogParameter($rcproProjectId, 'active'));
        $this->assertSame($this->module->getModuleToken(), $this->getLogParameter($rcproProjectId, 'module_token'));
        $this->assertTrue($this->projects->checkProject($pid));
        $this->assertTrue($this->projects->checkProject($pid, true));
    }

    public function testUnknownProjectIsNotFound()
    {
        $pid = $this->createRedcapProject();

        $this->assertFalse($this->projects->checkProject($pid));
        $this->assertFalse($this->projects->checkProject($pid, true));
        $this->assertNull($this->projects->getProjectIdFromPID($pid));
        $this->assertNull($this->projects->getPidFromProjectId(self::UNKNOWN_ID));
    }

    public function testEnsureProjectCreatesTheMissingEntryOnce()
    {
        // The module may be enabled in all projects at system level, without the project enable hook
        $pid = $this->createRedcapProject();

        $rcproProjectId = $this->projects->ensureProject($pid);

        $this->assertIsInt($rcproProjectId);
        $this->assertSame($rcproProjectId, $this->projects->ensureProject($pid));
        $this->assertSame($rcproProjectId, (int) $this->projects->getProjectIdFromPID($pid));
        $this->assertSame(1, $this->countProjectRows($pid));
    }

    public function testPidAndProjectIdMapToEachOther()
    {
        $pidA = $this->createRedcapProject();
        $pidB = $this->createRedcapProject();
        $a    = $this->projects->addProject($pidA);
        $b    = $this->projects->addProject($pidB);

        $this->assertEquals($a, $this->projects->getProjectIdFromPID($pidA));
        $this->assertEquals($b, $this->projects->getProjectIdFromPID($pidB));
        $this->assertEquals($pidA, $this->projects->getPidFromProjectId($a));
        $this->assertEquals($pidB, $this->projects->getPidFromProjectId($b));
    }

    public function testPidOfAnotherKindOfRowIsNotFound()
    {
        $p = $this->createParticipant();

        $this->assertNull($this->projects->getPidFromProjectId($p['id']));
    }

    public function testDeactivatedProjectStillExists()
    {
        $pid            = $this->createRedcapProject();
        $rcproProjectId = $this->projects->addProject($pid);

        $this->projects->setProjectActive($pid, 0);

        $this->assertTrue($this->projects->checkProject($pid));
        $this->assertFalse($this->projects->checkProject($pid, true));
        $this->assertSame('0', $this->getLogParameter($rcproProjectId, 'active'));

        $this->projects->setProjectActive($pid, 1);

        $this->assertTrue($this->projects->checkProject($pid, true));
    }

    public function testChangesOfProjectStatusAreLogged()
    {
        $pid            = $this->createRedcapProject();
        $rcproProjectId = $this->projects->addProject($pid);

        $this->projects->setProjectActive($pid, 0);
        $this->projects->setProjectActive($pid, 1);

        $logs = $this->findLogs('Project Status Set', [ 'rcpro_project_id', 'active_status' ]);
        $this->assertSame([ '0', '1' ], array_column($logs, 'active_status'));
        $this->assertEquals([ $rcproProjectId, $rcproProjectId ], array_column($logs, 'rcpro_project_id'));
    }

    public function testDeactivatingOneProjectLeavesOthersActive()
    {
        $pid   = $this->createRedcapProject();
        $other = $this->createRedcapProject();
        $this->projects->addProject($pid);
        $this->projects->addProject($other);

        $this->projects->setProjectActive($pid, 0);

        $this->assertTrue($this->projects->checkProject($other, true));
    }

    // Enrollment

    public function testFirstEnrollmentCreatesTheProjectAndAnActiveLink()
    {
        $pid = $this->createRedcapProject();
        $p   = $this->createParticipant();
        $this->setProjectContext($pid);

        $this->assertTrue($this->projects->enrollParticipant($p['id'], $pid, null, $p['username']));

        $rcproProjectId = (int) $this->projects->getProjectIdFromPID($pid);
        $this->assertTrue($this->projects->checkProject($pid, true));
        $linkId = (int) $this->projects->getLinkId($p['id'], $rcproProjectId);
        $this->assertGreaterThan(0, $linkId);
        $this->assertSame((string) $rcproProjectId, $this->getLogParameter($linkId, 'rcpro_project_id'));
        $this->assertSame((string) $p['id'], $this->getLogParameter($linkId, 'rcpro_participant_id'));
        $this->assertSame('1', $this->getLogParameter($linkId, 'active'));
        $this->assertNull($this->getLogParameter($linkId, 'project_dag'));
        $this->assertTrue($this->projects->participantEnrolled($p['id'], $rcproProjectId));
        $this->assertTrue($this->participants->enrolledInProject($p['id'], $rcproProjectId));
    }

    public function testEnrollmentIsLogged()
    {
        $pid = $this->createRedcapProject();
        $p   = $this->createParticipant();

        $rcproProjectId = $this->enrollParticipant($p['id'], $pid)['rcpro_project_id'];

        $logs = $this->findLogs('Enrolled Participant', [ 'rcpro_participant_id', 'rcpro_username', 'rcpro_project_id', 'project_dag' ]);
        $this->assertCount(1, $logs);
        $this->assertEquals($p['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame($p['username'], $logs[0]['rcpro_username']);
        $this->assertEquals($rcproProjectId, $logs[0]['rcpro_project_id']);
        $this->assertEquals($pid, $logs[0]['project_id']);
        $this->assertNull($logs[0]['project_dag']);
    }

    public function testEnrollmentReusesAnExistingProject()
    {
        $pid            = $this->createRedcapProject();
        $rcproProjectId = $this->projects->addProject($pid);

        $enrollment = $this->enrollParticipant($this->createParticipant()['id'], $pid);
        $this->enrollParticipant($this->createParticipant()['id'], $pid);

        $this->assertEquals($rcproProjectId, $enrollment['rcpro_project_id']);
        $this->assertSame(1, $this->countProjectRows($pid));
    }

    public function testEnrollmentWithDagStoresTheDag()
    {
        $pid   = $this->createRedcapProject();
        $dagId = $this->createDag($pid, 'Site North');
        $p     = $this->createParticipant();

        $linkId = $this->enrollParticipant($p['id'], $pid, $dagId)['link_id'];

        $this->assertSame((string) $dagId, $this->getLogParameter($linkId, 'project_dag'));
        $logs = $this->findLogs('Enrolled Participant', [ 'project_dag' ]);
        $this->assertSame([ (string) $dagId ], array_column($logs, 'project_dag'));
    }

    public function testEnrollingTwiceReportsAlreadyEnrolled()
    {
        $pid        = $this->createRedcapProject();
        $p          = $this->createParticipant();
        $enrollment = $this->enrollParticipant($p['id'], $pid);

        $this->assertSame(-1, $this->projects->enrollParticipant($p['id'], $pid, null, $p['username']));

        $this->assertSame(1, $this->countLinkRows($p['id'], $enrollment['rcpro_project_id']));
        $this->assertCount(1, $this->findLogs('Enrolled Participant'));
    }

    public function testEnrollingTwiceDoesNotChangeTheDag()
    {
        $pid    = $this->createRedcapProject();
        $north  = $this->createDag($pid, 'Site North');
        $p      = $this->createParticipant();
        $linkId = $this->enrollParticipant($p['id'], $pid, $north)['link_id'];

        $this->projects->enrollParticipant($p['id'], $pid, $this->createDag($pid, 'Site South'), $p['username']);

        $this->assertSame((string) $north, $this->getLogParameter($linkId, 'project_dag'));
    }

    public function testParticipantCanBeEnrolledInSeveralProjects()
    {
        $p = $this->createParticipant();
        $a = $this->enrollParticipant($p['id'], $this->createRedcapProject());
        $b = $this->enrollParticipant($p['id'], $this->createRedcapProject());

        $this->assertNotEquals($a['link_id'], $b['link_id']);
        $this->assertTrue($this->projects->participantEnrolled($p['id'], $a['rcpro_project_id']));
        $this->assertTrue($this->projects->participantEnrolled($p['id'], $b['rcpro_project_id']));
    }

    public function testEnrollmentIsPerParticipantAndProject()
    {
        $pid            = $this->createRedcapProject();
        $enrolled       = $this->createParticipant();
        $notEnrolled    = $this->createParticipant();
        $rcproProjectId = $this->enrollParticipant($enrolled['id'], $pid)['rcpro_project_id'];
        $otherProjectId = (int) $this->projects->addProject($this->createRedcapProject());

        $this->assertFalse($this->projects->participantEnrolled($notEnrolled['id'], $rcproProjectId));
        $this->assertFalse($this->participants->enrolledInProject($notEnrolled['id'], $rcproProjectId));
        $this->assertFalse($this->projects->participantEnrolled($enrolled['id'], $otherProjectId));
        $this->assertFalse($this->participants->enrolledInProject($enrolled['id'], $otherProjectId));
        $this->assertNull($this->projects->getLinkId($notEnrolled['id'], $rcproProjectId));
    }

    public function testDisenrolledParticipantIsNoLongerEnrolled()
    {
        $pid        = $this->createRedcapProject();
        $p          = $this->createParticipant();
        $enrollment = $this->enrollParticipant($p['id'], $pid);

        $this->assertTrue($this->projects->disenrollParticipant($p['id'], $enrollment['rcpro_project_id'], $p['username']));

        $this->assertFalse($this->projects->participantEnrolled($p['id'], $enrollment['rcpro_project_id']));
        $this->assertFalse($this->participants->enrolledInProject($p['id'], $enrollment['rcpro_project_id']));
        $this->assertSame('0', $this->getLogParameter($enrollment['link_id'], 'active'));
        $this->assertEquals($enrollment['link_id'], $this->projects->getLinkId($p['id'], $enrollment['rcpro_project_id']));
        $this->assertTrue($this->participants->isParticipantActive($p['id']));
    }

    public function testDisenrollmentIsLogged()
    {
        $pid        = $this->createRedcapProject();
        $p          = $this->createParticipant();
        $enrollment = $this->enrollParticipant($p['id'], $pid);

        $this->projects->disenrollParticipant($p['id'], $enrollment['rcpro_project_id'], $p['username']);

        $logs = $this->findLogs('Disenrolled Participant', [ 'rcpro_participant_id', 'rcpro_username', 'rcpro_project_id' ]);
        $this->assertCount(1, $logs);
        $this->assertEquals($p['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame($p['username'], $logs[0]['rcpro_username']);
        $this->assertEquals($enrollment['rcpro_project_id'], $logs[0]['rcpro_project_id']);
    }

    public function testDisenrollingOneParticipantLeavesOthersEnrolled()
    {
        $pid     = $this->createRedcapProject();
        $leaving = $this->createParticipant();
        $staying = $this->createParticipant();
        $rcproProjectId = $this->enrollParticipant($leaving['id'], $pid)['rcpro_project_id'];
        $this->enrollParticipant($staying['id'], $pid);

        $this->projects->disenrollParticipant($leaving['id'], $rcproProjectId, $leaving['username']);

        $this->assertTrue($this->projects->participantEnrolled($staying['id'], $rcproProjectId));
    }

    public function testDisenrollmentClearsTheDag()
    {
        // The inactive link keeps the parameter, emptied; re-enrolling sets the new DAG.
        $pid        = $this->createRedcapProject();
        $p          = $this->createParticipant();
        $enrollment = $this->enrollParticipant($p['id'], $pid, $this->createDag($pid, 'Site North'));

        $this->projects->disenrollParticipant($p['id'], $enrollment['rcpro_project_id'], $p['username']);

        $this->assertSame('', $this->getLogParameter($enrollment['link_id'], 'project_dag'));
    }

    public function testDisenrollingAParticipantWhoWasNeverEnrolledReportsSuccess()
    {
        // Quirk: there is no link to deactivate, yet success is reported and logged.
        // The Manage page only offers participants who are enrolled.
        $rcproProjectId = (int) $this->projects->addProject($this->createRedcapProject());
        $p              = $this->createParticipant();

        $this->assertTrue($this->projects->disenrollParticipant($p['id'], $rcproProjectId, $p['username']));

        $this->assertNull($this->projects->getLinkId($p['id'], $rcproProjectId));
        $this->assertCount(1, $this->findLogs('Disenrolled Participant'));
    }

    public function testReEnrollmentReactivatesTheExistingLink()
    {
        $pid        = $this->createRedcapProject();
        $p          = $this->createParticipant();
        $enrollment = $this->enrollParticipant($p['id'], $pid);
        $this->projects->disenrollParticipant($p['id'], $enrollment['rcpro_project_id'], $p['username']);

        $this->assertTrue($this->projects->enrollParticipant($p['id'], $pid, null, $p['username']));

        $this->assertTrue($this->projects->participantEnrolled($p['id'], $enrollment['rcpro_project_id']));
        $this->assertEquals($enrollment['link_id'], $this->projects->getLinkId($p['id'], $enrollment['rcpro_project_id']));
        $this->assertSame(1, $this->countLinkRows($p['id'], $enrollment['rcpro_project_id']));
        $this->assertSame('1', $this->getLogParameter($enrollment['link_id'], 'active'));
        $this->assertCount(2, $this->findLogs('Enrolled Participant'));
    }

    public function testReEnrollmentCanPutTheParticipantInADag()
    {
        $pid        = $this->createRedcapProject();
        $dagId      = $this->createDag($pid, 'Site North');
        $p          = $this->createParticipant();
        $enrollment = $this->enrollParticipant($p['id'], $pid);
        $this->projects->disenrollParticipant($p['id'], $enrollment['rcpro_project_id'], $p['username']);

        $this->assertTrue($this->projects->enrollParticipant($p['id'], $pid, $dagId, $p['username']));

        $this->assertSame((string) $dagId, $this->getLogParameter($enrollment['link_id'], 'project_dag'));
    }

    public function testReEnrollmentWithADagWorksOutsideTheProjectOfTheEnrollment()
    {
        // Issue #147: the check for an existing DAG used to be limited to the current project
        $pid        = $this->createRedcapProject();
        $south      = $this->createDag($pid, 'Site South');
        $p          = $this->createParticipant();
        $enrollment = $this->enrollParticipant($p['id'], $pid, $this->createDag($pid, 'Site North'));
        $this->projects->disenrollParticipant($p['id'], $enrollment['rcpro_project_id'], $p['username']);
        $this->setProjectContext($this->createRedcapProject());

        $this->assertTrue($this->projects->enrollParticipant($p['id'], $pid, $south, $p['username']));

        $this->assertSame((string) $south, $this->getLogParameter($enrollment['link_id'], 'project_dag'));
    }

    public function testReEnrollmentCanMoveTheParticipantToAnotherDag()
    {
        $pid        = $this->createRedcapProject();
        $south      = $this->createDag($pid, 'Site South');
        $p          = $this->createParticipant();
        $enrollment = $this->enrollParticipant($p['id'], $pid, $this->createDag($pid, 'Site North'));
        $this->projects->disenrollParticipant($p['id'], $enrollment['rcpro_project_id'], $p['username']);

        $this->assertTrue($this->projects->enrollParticipant($p['id'], $pid, $south, $p['username']));

        $this->assertSame((string) $south, $this->getLogParameter($enrollment['link_id'], 'project_dag'));
        $this->assertSame(
            [ $p['id'] ],
            array_keys($this->participants->getProjectParticipants((string) $enrollment['rcpro_project_id'], $south))
        );
    }

    public function testGetAllLinksListsEnrollmentsByParticipantAndProject()
    {
        $pidA  = $this->createRedcapProject();
        $pidB  = $this->createRedcapProject();
        $dagId = $this->createDag($pidB, 'Site North');
        $p     = $this->createParticipant();
        $other = $this->createParticipant();
        $a     = $this->enrollParticipant($p['id'], $pidA);
        $b     = $this->enrollParticipant($p['id'], $pidB, $dagId);
        $this->projects->disenrollParticipant($p['id'], $a['rcpro_project_id'], $p['username']);

        $links = $this->projects->getAllLinks();

        $this->assertEquals(
            [
                $a['rcpro_project_id'] => [ 'log_id' => $a['link_id'], 'dag_id' => null ],
                $b['rcpro_project_id'] => [ 'log_id' => $b['link_id'], 'dag_id' => (string) $dagId ],
            ],
            $links[$p['id']]
        );
        $this->assertArrayNotHasKey($other['id'], $links);
    }

    // Enrollments seen from the participant

    public function testParticipantWithoutEnrollmentsHasNoEnrolledProjects()
    {
        $p = $this->createParticipant();

        // [null] rather than []: callers log one event per entry, here one without a project.
        $this->assertSame([ null ], $this->participants->getEnrolledProjects($p['id']));
    }

    public function testEnrolledProjectsAreTheRedcapProjectsOfAllEnrollments()
    {
        $p    = $this->createParticipant();
        $pidA = $this->createRedcapProject();
        $pidB = $this->createRedcapProject();
        $this->enrollParticipant($this->createParticipant()['id'], $this->createRedcapProject());
        $this->enrollParticipant($p['id'], $pidA);
        $b = $this->enrollParticipant($p['id'], $pidB);
        $this->projects->disenrollParticipant($p['id'], $b['rcpro_project_id'], $p['username']);

        // Projects the participant was disenrolled from are included.
        $this->assertEqualsCanonicalizing([ $pidA, $pidB ], $this->participants->getEnrolledProjects($p['id']));
    }

    // Project

    public function testProjectInfoIsTheRedcapProjectRow()
    {
        $pid = $this->createRedcapProject('Info test project');

        $project = new Project($this->module, $pid);

        $this->assertEquals($pid, $project->info['project_id']);
        $this->assertSame('Info test project', $project->info['app_title']);
    }

    public static function projectStatuses() : array
    {
        return [
            'development'      => [ 0, null, 'Development' ],
            'production'       => [ 1, null, 'Production' ],
            'analysis/cleanup' => [ 2, null, 'Analysis/Cleanup' ],
            'unknown status'   => [ 9, null, 'Unknown' ],
            'completed'        => [ 2, '2026-01-02 03:04:05', 'Completed' ],
        ];
    }

    /** @dataProvider projectStatuses */
    public function testProjectStatusIsDescribed(int $status, ?string $completedTime, string $expected)
    {
        $pid = $this->createRedcapProject();
        $this->module->query(
            'UPDATE redcap_projects SET status = ?, completed_time = ? WHERE project_id = ?',
            [ $status, $completedTime, $pid ]
        );

        $this->assertSame($expected, (new Project($this->module, $pid))->getStatus());
    }

    public function testProjectStaffComesFromTheRoleSettings()
    {
        $pid = $this->createRedcapProject();
        $this->module->setProjectSetting('managers', [ 'manager1' ], $pid);
        $this->module->setProjectSetting('monitors', [ 'monitor1', 'monitor2' ], $pid);

        $staff = (new Project($this->module, $pid))->staff;

        $this->assertSame(
            [
                'managers' => [ 'manager1' ],
                'users'    => [],
                'monitors' => [ 'monitor1', 'monitor2' ],
                'allStaff' => [ 'manager1', 'monitor1', 'monitor2' ],
            ],
            $staff
        );
    }

    public function testParticipantCountCountsActiveEnrollments()
    {
        $pid            = $this->createRedcapProject();
        $leaving        = $this->createParticipant();
        $rcproProjectId = $this->enrollParticipant($leaving['id'], $pid)['rcpro_project_id'];
        $this->enrollParticipant($this->createParticipant()['id'], $pid);
        $this->enrollParticipant($this->createParticipant()['id'], $pid);
        $this->enrollParticipant($this->createParticipant()['id'], $this->createRedcapProject());
        $this->setProjectContext($pid);
        $this->projects->disenrollParticipant($leaving['id'], $rcproProjectId, $leaving['username']);

        $this->assertSame(2, (new Project($this->module, $pid))->getParticipantCount($rcproProjectId));

        // The control center counts without a project context.
        unset($_GET['pid']);
        $this->assertSame(2, (new Project($this->module, $pid))->getParticipantCount($rcproProjectId));
    }

    public function testRecordCountCountsTheProjectsRecords()
    {
        $pid   = $this->createRedcapProject();
        $other = $this->createRedcapProject();
        foreach ( [ [ $pid, '1' ], [ $pid, '2' ], [ $other, '1' ] ] as [ $projectId, $record ] ) {
            $this->module->query('INSERT INTO redcap_record_list (project_id, arm, record) VALUES (?, 1, ?)', [ $projectId, $record ]);
        }

        $this->assertEquals(2, (new Project($this->module, $pid))->getRecordCount());
        $this->assertEquals(0, (new Project($this->module, $this->createRedcapProject()))->getRecordCount());
    }
}
