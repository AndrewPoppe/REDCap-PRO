<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * Enrolling registered participants from a CSV file (Enroll page, "Import Participants via CSV").
 * Files with a dag column need REDCap's PROJECT_ID constant and are left to the end-to-end suite.
 */
class CsvEnrollImportTest extends RedcapProTestCase
{
    private int $pid;

    public function setUp() : void
    {
        parent::setUp();
        $this->pid = $this->createRedcapProject();
        $this->actAs('rcpro_unit_staff');
        $this->assignRole('rcpro_unit_staff', 2, $this->pid);
    }

    private function validate(string $csv) : CsvEnrollImport
    {
        $this->setProjectContext($this->pid);
        $import = new CsvEnrollImport($this->module, $csv);
        $import->parseCsvString();
        $import->contentsValid();
        return $import;
    }

    private function assertRejected(string $csv, array $errors) : void
    {
        $this->setProjectContext($this->pid);
        $import = new CsvEnrollImport($this->module, $csv);
        $import->parseCsvString();
        $this->assertFalse($import->contentsValid());
        $this->assertSame($errors, $import->errorMessages);
    }

    private function deactivate(array $participant) : void
    {
        // The active flag lookup is scoped to the current project; participants are created without one.
        unset($_GET['pid']);
        (new ParticipantHelper($this->module))->deactivateParticipant($participant['id']);
    }

    private function isEnrolled(array $participant) : bool
    {
        $this->setProjectContext($this->pid);
        $projectHelper = new ProjectHelper($this->module);
        $rcproProjectId = $projectHelper->getProjectIdFromPID($this->pid);
        return $rcproProjectId !== null && $projectHelper->participantEnrolled($participant['id'], (int) $rcproProjectId);
    }

    // ---------------------------------------------------------------- header

    public function badHeaderProvider() : array
    {
        return [
            'neither column'            => [ "fname,lname\nA,B", 'You must include either of these columns in the import file: username, email' ],
            'capitalised column'        => [ "Username\n123-45-678", 'You must include either of these columns in the import file: username, email' ],
            'empty file'                => [ '', 'You must include either of these columns in the import file: username, email' ],
            'both identifier columns'   => [ "username,email\n123-45-678,a@example.org", 'You must only include one of these columns in the import file: username, email' ],
        ];
    }

    /** @dataProvider badHeaderProvider */
    public function testFileWithoutExactlyOneIdentifierColumnIsRejected(string $csv, string $error)
    {
        $this->assertRejected($csv, [ $error ]);
    }

    public function testHeaderOnlyFileHasNoValidRows()
    {
        $this->assertRejected("username\n", [ 'There were no valid rows in the import file' ]);
    }

    // ---------------------------------------------------------------- rows identified by username

    public function testParticipantsAreFoundByUsername()
    {
        $first  = $this->createParticipant();
        $second = $this->createParticipant();

        $import = $this->validate("username,notes\n{$first['username']},x\n {$second['username']} ,y");

        $this->assertSame([], $import->errorMessages);
        $this->assertSame([
            [ 'username' => $first['username'], 'email' => $first['email'], 'dag' => null ],
            [ 'username' => $second['username'], 'email' => $second['email'], 'dag' => null ],
        ], $import->cleanContents);
    }

    public function testUnknownUsernameIsRejected()
    {
        $this->assertRejected("username\n000-00-000", [
            'Username is not associated with a REDCapPRO participant: 000-00-000',
            'There were no valid rows in the import file',
        ]);
    }

    public function testInactiveParticipantIsRejectedByUsername()
    {
        $participant = $this->createParticipant();
        $this->deactivate($participant);

        $this->assertRejected("username\n{$participant['username']}", [
            "Participant is not currently active in REDCapPRO: {$participant['username']}",
            'There were no valid rows in the import file',
        ]);
    }

    public function testUsernameRepeatedInTheFileIsRejected()
    {
        $participant = $this->createParticipant();

        $this->assertRejected("username\n{$participant['username']}\n{$participant['username']}", [
            "Duplicate username: {$participant['username']}",
        ]);
    }

    public function testOneBadRowMakesTheWholeFileInvalid()
    {
        $participant = $this->createParticipant();
        $this->setProjectContext($this->pid);
        $import = new CsvEnrollImport($this->module, "username\n{$participant['username']}\n000-00-000");
        $import->parseCsvString();

        $this->assertFalse($import->contentsValid());
        $this->assertSame([ $participant['username'] ], array_column($import->cleanContents, 'username'));
    }

    // ---------------------------------------------------------------- rows identified by email

    public function testParticipantsAreFoundByEmail()
    {
        $participant = $this->createParticipant();

        $import = $this->validate("email\n{$participant['email']}");

        $this->assertSame([], $import->errorMessages);
        $this->assertSame([ [ 'username' => $participant['username'], 'email' => $participant['email'], 'dag' => null ] ], $import->cleanContents);
    }

    public function testInvalidEmailAddressIsRejected()
    {
        $this->assertRejected("email\nnot-an-address", [
            'Invalid email address: not-an-address',
            'There were no valid rows in the import file',
        ]);
    }

    public function testEmailAddressOfNoParticipantIsRejected()
    {
        $email = 'nobody.' . bin2hex(random_bytes(6)) . '@example.org';

        $this->assertRejected("email\n{$email}", [
            "Email address is not associated with a REDCapPRO participant: {$email}",
            'There were no valid rows in the import file',
        ]);
    }

    public function testInactiveParticipantIsRejectedByEmail()
    {
        $participant = $this->createParticipant();
        $this->deactivate($participant);

        $this->assertRejected("email\n{$participant['email']}", [
            "Participant is not currently active in REDCapPRO: {$participant['email']}",
            'There were no valid rows in the import file',
        ]);
    }

    public function testEmailAddressRepeatedInTheFileIsRejected()
    {
        $participant = $this->createParticipant();

        $this->assertRejected("email\n{$participant['email']}\n{$participant['email']}", [ "Duplicate email address: {$participant['email']}" ]);
    }

    public function testBlankLinesAreSkipped()
    {
        $first  = $this->createParticipant();
        $second = $this->createParticipant();

        $this->setProjectContext($this->pid);
        $import = new CsvEnrollImport($this->module, "username\n{$first['username']}\n\n{$second['username']}");
        $import->parseCsvString();

        $this->assertTrue($import->contentsValid());
        $this->assertSame([ $first['username'], $second['username'] ], array_column($import->cleanContents, 'username'));
        // The skipped line still leaves a message behind; it is only shown when the file is invalid.
        $this->assertSame([ 'Username is not associated with a REDCapPRO participant: ' ], $import->errorMessages);
    }

    public function testParticipantAlreadyEnrolledInTheProjectIsRejected()
    {
        $this->markTestIncomplete(
            'Module bug: CsvEnrollImport::contentsValid() (CsvEnrollImport.php:57-97) has no "already enrolled" check, unlike the '
            . 'API ("Participant already enrolled in project: X"); the preview offers the row and confirming it fails with '
            . 'result false and "Error enrolling participant via CSV".'
        );
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);

        $this->assertRejected("username\n{$participant['username']}", [
            "Participant already enrolled in project: {$participant['username']}",
            'There were no valid rows in the import file',
        ]);
    }

    // ---------------------------------------------------------------- file format edge cases

    public function testFileWithWindowsLineEndingsIsAccepted()
    {
        $this->markTestIncomplete(
            'Module bug: parseCsvString() passes "\r\n" as the separator of str_getcsv() (CsvEnrollImport.php:32-33), which '
            . 'throws ValueError "Argument #2 ($separator) must be a single character" for every CRLF file.'
        );
        $participant = $this->createParticipant();

        $import = $this->validate("username\r\n{$participant['username']}\r\n");

        $this->assertSame([ $participant['username'] ], array_column($import->cleanContents, 'username'));
    }

    public function testFileStartingWithAByteOrderMarkIsAccepted()
    {
        $this->markTestIncomplete(
            'Module bug: a UTF-8 byte order mark stays in the first header cell, so "username" is not found '
            . '(CsvEnrollImport.php:44) and the file is rejected with "You must include either of these columns".'
        );
        $participant = $this->createParticipant();

        $import = $this->validate("\u{FEFF}username\n{$participant['username']}");

        $this->assertSame([], $import->errorMessages);
    }

    public function testQuotedValuesAreUnquoted()
    {
        $participant = $this->createParticipant();

        $import = $this->validate("\"email\"\n\"{$participant['email']}\"");

        $this->assertSame([ $participant['username'] ], array_column($import->cleanContents, 'username'));
    }

    // ---------------------------------------------------------------- preview

    public function testPreviewShowsTheParticipantsDetails()
    {
        $participant = $this->createParticipant(null, 'Ada', 'Lovelace');

        $table = $this->validate("username\n{$participant['username']}")->getUpdateTable();

        $this->assertStringContainsString('Confirm Participants to Enroll', $table);
        $this->assertStringContainsString(
            "<td class=\"text-center\">{$participant['username']}</td><td class=\"text-center\">Ada</td>"
            . "<td class=\"text-center\">Lovelace</td><td class=\"text-center\">{$participant['email']}</td>",
            $table
        );
        $this->assertStringNotContainsString('DAG ID', $table);
    }

    // ---------------------------------------------------------------- import

    public function testImportEnrollsEveryRowInTheCurrentProject()
    {
        $first  = $this->createParticipant();
        $second = $this->createParticipant();
        $other  = $this->createParticipant();

        $this->assertTrue($this->validate("email\n{$first['email']}\n{$second['email']}")->import());

        $this->assertTrue($this->isEnrolled($first));
        $this->assertTrue($this->isEnrolled($second));
        $this->assertFalse($this->isEnrolled($other));
    }

    public function testImportRecordsTheStaffMemberWhoEnrolled()
    {
        $participant = $this->createParticipant();
        $this->validate("username\n{$participant['username']}")->import();

        $logs = $this->findLogs('Enrolled Participant', [ 'rcpro_participant_id', 'redcap_user' ]);
        $this->assertCount(1, $logs);
        $this->assertEquals($participant['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame('rcpro_unit_staff', $logs[0]['redcap_user']);
        $this->assertEquals($this->pid, $logs[0]['project_id']);
    }

    public function testImportReenrollsADisenrolledParticipant()
    {
        $participant = $this->createParticipant();
        $link        = $this->enrollParticipant($participant['id'], $this->pid);
        (new ProjectHelper($this->module))->disenrollParticipant($participant['id'], $link['rcpro_project_id'], $participant['username']);

        $this->assertTrue($this->validate("username\n{$participant['username']}")->import());

        $this->assertTrue($this->isEnrolled($participant));
        $this->assertSame($link['link_id'], (int) (new ProjectHelper($this->module))->getLinkId($participant['id'], $link['rcpro_project_id']));
    }

    public function testImportOfAnAlreadyEnrolledParticipantReportsFailure()
    {
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);

        $this->assertFalse($this->validate("username\n{$participant['username']}")->import());

        $logs = $this->findLogs('Error enrolling participant via CSV', [ 'rcpro_username' ]);
        $this->assertCount(1, $logs);
        $this->assertSame($participant['username'], $logs[0]['rcpro_username']);
    }

    public function testImportLogsTheImportedRowsAndSendsNoEmail()
    {
        $participant = $this->createParticipant();
        $import      = $this->validate("username\n{$participant['username']}");
        $import->import();

        $logs = $this->findLogs('Imported Participants from CSV', [ 'data' ]);
        $this->assertCount(1, $logs);
        $this->assertSame($import->cleanContents, json_decode($logs[0]['data'], true));
        $this->assertSame([], $this->findSentEmails($participant['email']));
    }

    public function testParticipantEnrolledWithoutADagHasNoDag()
    {
        $participant = $this->createParticipant();
        $this->validate("username\n{$participant['username']}")->import();

        $projectHelper = new ProjectHelper($this->module);
        $linkId        = (int) $projectHelper->getLinkId($participant['id'], (int) $projectHelper->getProjectIdFromPID($this->pid));
        $this->assertNull($this->getLogParameter($linkId, 'project_dag'));
    }

    public function testStaffInADagImportingWithoutADagColumnEnrollIntoTheirOwnDag()
    {
        // As on the Enroll form (GHSA-g862-pv95-2rgw)
        $dag = $this->createDag($this->pid, 'DAG One');
        $this->addProjectUser($this->pid, 'rcpro_unit_staff', $dag);
        $participant = $this->createParticipant();

        $import = $this->validate("email\n{$participant['email']}");
        $this->assertSame([], $import->errorMessages);
        $this->assertSame($dag, (int) $import->cleanContents[0]['dag']);
        $this->assertTrue($import->import());

        $projectHelper = new ProjectHelper($this->module);
        $linkId        = (int) $projectHelper->getLinkId($participant['id'], (int) $projectHelper->getProjectIdFromPID($this->pid));
        $this->assertSame((string) $dag, $this->getLogParameter($linkId, 'project_dag'));
    }
}
