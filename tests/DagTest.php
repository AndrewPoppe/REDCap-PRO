<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * Data access groups: the DAG stored on an enrollment (the "project_dag" parameter of a LINK
 * row) and the DAG lookups for REDCap users. getProjectDags() and getPossibleDags() need
 * REDCap's PROJECT_ID constant and are left to the end-to-end suite.
 */
class DagTest extends RedcapProTestCase
{
    private DAG $dag;

    public function setUp() : void
    {
        parent::setUp();
        $this->dag = new DAG($this->module);
    }

    private function uniqueUsername() : string
    {
        return 'rcpro_unit_' . bin2hex(random_bytes(6));
    }

    public function testGetDagNameReturnsTheGroupName()
    {
        $pid   = $this->createRedcapProject();
        $dagId = $this->createDag($pid, 'Site North');

        $this->assertSame('Site North', $this->dag->getDagName($dagId));
        $this->assertSame('Site North', $this->dag->getDagName((string) $dagId));
    }

    public static function apiDagValues() : array
    {
        return [
            'empty'           => [ '', 0 ],
            'missing'         => [ null, 0 ],
            'spaces'          => [ '  ', 0 ],
            'number'          => [ 12, 12 ],
            'numeric string'  => [ ' 12 ', 12 ],
            'name'            => [ 'Site A', null ],
            'number and text' => [ '12abc', null ],
            'decimal'         => [ '3.7', null ],
            'zero'            => [ '0', null ],
            'negative'        => [ '-4', null ],
            'array'           => [ [ 12 ], null ],
        ];
    }

    /** @dataProvider apiDagValues */
    public function testApiDagIdsMustBeWholeNumbers($value, ?int $expected)
    {
        $this->assertSame($expected, DAG::parseDagId($value));
    }

    public function testEachDagIsLookedUpOncePerHelper()
    {
        // getParticipants() asks for every participant's DAG name
        $pid   = $this->createRedcapProject();
        $dagId = $this->createDag($pid, 'Site North');
        $this->assertSame('Site North', $this->dag->getDagName($dagId));

        $this->module->query("UPDATE redcap_data_access_groups SET group_name = 'Renamed' WHERE group_id = ?", [ $dagId ]);

        $this->assertSame('Site North', $this->dag->getDagName($dagId));
        $this->assertSame('Renamed', (new DAG($this->module))->getDagName($dagId));
    }

    public static function notADag() : array
    {
        return [
            'null'         => [ null ],
            'zero'         => [ 0 ],
            'empty string' => [ '' ],
            'not numeric'  => [ 'abc' ],
            'unknown id'   => [ PHP_INT_MAX ],
        ];
    }

    /** @dataProvider notADag */
    public function testGetDagNameReturnsNullForAnythingButAnExistingDag($dagId)
    {
        $this->assertNull($this->dag->getDagName($dagId));
    }

    public function testCurrentDagIsTheDagOfTheUsersProjectRights()
    {
        $pid      = $this->createRedcapProject();
        $dagId    = $this->createDag($pid, 'Site North');
        $username = $this->uniqueUsername();
        $this->createRedcapUser($username);
        $this->addProjectUser($pid, $username, $dagId);

        $this->assertEquals($dagId, $this->dag->getCurrentDag($username, $pid));
    }

    public function testUserWithoutDagHasNoCurrentDag()
    {
        $pid      = $this->createRedcapProject();
        $username = $this->uniqueUsername();
        $this->createRedcapUser($username);
        $this->addProjectUser($pid, $username);

        $this->assertNull($this->dag->getCurrentDag($username, $pid));
    }

    public function testCurrentDagIsLimitedToTheGivenProject()
    {
        $pidA     = $this->createRedcapProject();
        $pidB     = $this->createRedcapProject();
        $username = $this->uniqueUsername();
        $this->createRedcapUser($username);
        $this->addProjectUser($pidA, $username, $this->createDag($pidA, 'Site North'));

        $this->assertNull($this->dag->getCurrentDag($username, $pidB));
    }

    public function testAdministratorHasNoCurrentDagEvenWhenAssignedToOne()
    {
        $pid      = $this->createRedcapProject();
        $username = $this->uniqueUsername();
        $this->createRedcapUser($username, true);
        $this->addProjectUser($pid, $username, $this->createDag($pid, 'Site North'));

        $this->assertNull($this->dag->getCurrentDag($username, $pid));
    }

    public function testEnrollmentWithDagStoresTheDag()
    {
        $pid   = $this->createRedcapProject();
        $dagId = $this->createDag($pid, 'Site North');
        $p     = $this->createParticipant();

        $linkId = $this->enrollParticipant($p['id'], $pid, $dagId)['link_id'];

        $this->assertSame((string) $dagId, $this->dag->getParticipantDag($linkId));
    }

    public function testEnrollmentWithoutDagHasNoDag()
    {
        $p = $this->createParticipant();

        $linkId = $this->enrollParticipant($p['id'], $this->createRedcapProject())['link_id'];

        $this->assertNull($this->dag->getParticipantDag($linkId));
    }

    public function testParticipantDagCanBeReadOutsideAProject()
    {
        // The control center has no project context; the enrollment was written in one.
        $pid    = $this->createRedcapProject();
        $dagId  = $this->createDag($pid, 'Site North');
        $linkId = $this->enrollParticipant($this->createParticipant()['id'], $pid, $dagId)['link_id'];
        unset($_GET['pid']);

        $this->assertSame((string) $dagId, $this->dag->getParticipantDag($linkId));
    }

    public function testUnknownLinkHasNoDag()
    {
        $this->assertNull($this->dag->getParticipantDag(PHP_INT_MAX));
    }

    public function testUpdateDagMovesAnEnrollmentToAnotherDag()
    {
        $pid    = $this->createRedcapProject();
        $north  = $this->createDag($pid, 'Site North');
        $south  = $this->createDag($pid, 'Site South');
        $linkId = $this->enrollParticipant($this->createParticipant()['id'], $pid, $north)['link_id'];

        $this->assertTrue($this->dag->updateDag($linkId, $south));

        $this->assertSame((string) $south, $this->dag->getParticipantDag($linkId));
    }

    public function testUpdateDagAssignsADagToAnEnrollmentWithoutOne()
    {
        $pid    = $this->createRedcapProject();
        $dagId  = $this->createDag($pid, 'Site North');
        $linkId = $this->enrollParticipant($this->createParticipant()['id'], $pid)['link_id'];

        $this->assertTrue($this->dag->updateDag($linkId, $dagId));

        $this->assertSame((string) $dagId, $this->dag->getParticipantDag($linkId));
    }

    public function testUpdateDagWorksOutsideTheProjectOfTheEnrollment()
    {
        // Issue #147: the check for an existing DAG used to be limited to the current project
        $pid    = $this->createRedcapProject();
        $north  = $this->createDag($pid, 'Site North');
        $south  = $this->createDag($pid, 'Site South');
        $linkId = $this->enrollParticipant($this->createParticipant()['id'], $pid, $north)['link_id'];
        $this->setProjectContext($this->createRedcapProject());

        $this->assertTrue($this->dag->updateDag($linkId, $south));

        $this->assertSame((string) $south, $this->dag->getParticipantDag($linkId));
    }

    public function testUpdateDagOnlyChangesTheGivenEnrollment()
    {
        $pid    = $this->createRedcapProject();
        $north  = $this->createDag($pid, 'Site North');
        $south  = $this->createDag($pid, 'Site South');
        $moved  = $this->enrollParticipant($this->createParticipant()['id'], $pid, $north)['link_id'];
        $stayed = $this->enrollParticipant($this->createParticipant()['id'], $pid, $north)['link_id'];

        $this->dag->updateDag($moved, $south);

        $this->assertSame((string) $north, $this->dag->getParticipantDag($stayed));
    }

    public function testUpdatedDagIsUsedToFilterProjectParticipants()
    {
        $pid            = $this->createRedcapProject();
        $north          = $this->createDag($pid, 'Site North');
        $south          = $this->createDag($pid, 'Site South');
        $p              = $this->createParticipant();
        $enrollment     = $this->enrollParticipant($p['id'], $pid, $north);
        $rcproProjectId = (string) $enrollment['rcpro_project_id'];
        $helper         = new ParticipantHelper($this->module);

        $this->dag->updateDag($enrollment['link_id'], $south);

        $this->assertSame([], $helper->getProjectParticipants($rcproProjectId, $north));
        $this->assertSame([ $p['id'] ], array_keys($helper->getProjectParticipants($rcproProjectId, $south)));
    }

    public function testUpdateDagCanRemoveAnEnrollmentFromItsDag()
    {
        $pid    = $this->createRedcapProject();
        $linkId = $this->enrollParticipant($this->createParticipant()['id'], $pid, $this->createDag($pid, 'Site North'))['link_id'];

        // The Manage page passes NULL for "no DAG" (src/manage.php:176-179); it is stored as ''.
        $this->assertTrue($this->dag->updateDag($linkId, null));

        $this->assertSame('', $this->dag->getParticipantDag($linkId));
    }

    public function testUpdateDagToNoDagSucceedsForAnEnrollmentWithoutDag()
    {
        $pid    = $this->createRedcapProject();
        $linkId = $this->enrollParticipant($this->createParticipant()['id'], $pid)['link_id'];

        $this->assertNotEmpty($this->dag->updateDag($linkId, null));
        $this->assertEmpty($this->dag->getParticipantDag($linkId));
        $this->assertSame([], $this->findLogs("Error updating participant's DAG"));
    }
}
