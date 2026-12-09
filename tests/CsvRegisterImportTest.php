<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * Registering participants from a CSV file (Register page, "Import Participants via CSV").
 * Files with a dag column for enrolled rows need REDCap's PROJECT_ID constant and are left
 * to the end-to-end suite.
 */
class CsvRegisterImportTest extends RedcapProTestCase
{
    private int $pid;

    public function setUp() : void
    {
        parent::setUp();
        $this->pid = $this->createRedcapProject();
        $this->setProjectContext($this->pid);
        $this->actAs('rcpro_unit_staff');
        $this->assignRole('rcpro_unit_staff', 2, $this->pid);
    }

    private function newEmail(string $label = 'csv') : string
    {
        return $label . '.' . bin2hex(random_bytes(6)) . '@example.org';
    }

    private function validate(string $csv) : CsvRegisterImport
    {
        $import = new CsvRegisterImport($this->module, $csv);
        $import->parseCsvString();
        $import->contentsValid();
        return $import;
    }

    private function assertRejected(string $csv, array $errors) : void
    {
        $import = new CsvRegisterImport($this->module, $csv);
        $import->parseCsvString();
        $this->assertFalse($import->contentsValid());
        $this->assertSame($errors, $import->errorMessages);
    }

    // ---------------------------------------------------------------- header

    public function badHeaderProvider() : array
    {
        return [
            'no first name column'  => [ "lname,email\nB,a@example.org" ],
            'no last name column'   => [ "fname,email\nA,a@example.org" ],
            'no email column'       => [ "fname,lname\nA,B" ],
            'capitalised name'      => [ "fname,lname,Email\nA,B,a@example.org" ],
            'spaces after commas'   => [ "fname, lname, email\nA,B,a@example.org" ],
            'empty file'            => [ '' ],
        ];
    }

    /** @dataProvider badHeaderProvider */
    public function testFileWithoutTheRequiredColumnsIsRejected(string $csv)
    {
        $this->assertRejected($csv, [ 'You must include each of these columns in the import file: fname, lname, email' ]);
    }

    public function testColumnsMayComeInAnyOrderWithExtraColumns()
    {
        $email  = $this->newEmail();
        $import = $this->validate("notes,email,lname,fname\nhello,{$email},Lovelace,Ada");

        $this->assertSame([], $import->errorMessages);
        $this->assertSame([ [ 'fname' => 'Ada', 'lname' => 'Lovelace', 'email' => $email, 'enroll' => false, 'dag' => null ] ], $import->cleanContents);
    }

    public function testHeaderOnlyFileHasNoValidRows()
    {
        $this->assertRejected("fname,lname,email\n", [ 'There were no valid rows in the import file' ]);
    }

    // ---------------------------------------------------------------- rows

    public function testValuesAreTrimmed()
    {
        $email  = $this->newEmail();
        $import = $this->validate("fname,lname,email\n  Ada , Lovelace ,  {$email} ");

        $this->assertSame([ 'Ada', 'Lovelace', $email ], array_values(array_slice($import->cleanContents[0], 0, 3)));
    }

    public function testNamesAreHtmlEscaped()
    {
        $import = $this->validate("fname,lname,email\n<b>Ada</b>,O'Hara," . $this->newEmail());

        $this->assertSame('&lt;b&gt;Ada&lt;/b&gt;', $import->cleanContents[0]['fname']);
        $this->assertSame('O&#039;Hara', $import->cleanContents[0]['lname']);
    }

    public function invalidEmailProvider() : array
    {
        return [
            'no at sign'     => [ 'not-an-address' ],
            'no domain'      => [ 'someone@' ],
            'space inside'   => [ 'some one@example.org' ],
            'empty'          => [ '' ],
        ];
    }

    /** @dataProvider invalidEmailProvider */
    public function testRowWithAnInvalidEmailAddressMakesTheFileInvalid(string $email)
    {
        $valid = $this->newEmail();

        $this->assertRejected("fname,lname,email\nA,B,{$valid}\nC,D,{$email}", [ "Invalid email address: {$email}" ]);
    }

    public function testEmailAddressOfARegisteredParticipantIsRejected()
    {
        $participant = $this->createParticipant();

        $this->assertRejected(
            "fname,lname,email\nA,B,{$participant['email']}",
            [ "Email address already exists: {$participant['email']}", 'There were no valid rows in the import file' ]
        );
    }

    public function testEmailAddressWithAnApostropheIsAccepted()
    {
        // Issue #177: the escaped form (o&#039;brien@...) is not a valid address
        $email  = "o'brien." . bin2hex(random_bytes(6)) . '@example.org';
        $import = $this->validate("fname,lname,email\nA,B,{$email}");

        $this->assertSame([], $import->errorMessages);
        $this->assertCount(1, $import->cleanContents);
    }

    public function testRegisteredAddressWithAnApostropheIsRejected()
    {
        $participant = $this->createParticipant("o'hara." . bin2hex(random_bytes(6)) . '@example.org');
        $escaped     = \REDCap::escapeHtml($participant['email']);

        $this->assertRejected(
            "fname,lname,email\nA,B,{$participant['email']}",
            [ "Email address already exists: {$escaped}", 'There were no valid rows in the import file' ]
        );
    }

    public function testEmailAddressRepeatedInTheFileIsRejected()
    {
        $email = $this->newEmail();

        $this->assertRejected("fname,lname,email\nA,B,{$email}\nC,D,{$email}", [ "Duplicate email address: {$email}" ]);
    }

    public function testBlankLineInTheMiddleOfTheFileIsAnInvalidRow()
    {
        $this->assertRejected("fname,lname,email\nA,B,{$this->newEmail()}\n\nC,D,{$this->newEmail()}", [ 'Invalid email address: ' ]);
    }

    public function testTrailingNewlineDoesNotAddARow()
    {
        $this->assertCount(1, $this->validate("fname,lname,email\nA,B,{$this->newEmail()}\n")->cleanContents);
    }

    public function testQuotedValuesWithoutCommasAreUnquoted()
    {
        $email  = $this->newEmail();
        $import = $this->validate("\"fname\",\"lname\",\"email\"\n\"Ada\",\"Lovelace\",\"{$email}\"");

        $this->assertSame([], $import->errorMessages);
        $this->assertSame([ 'Ada', 'Lovelace', $email ], array_values(array_slice($import->cleanContents[0], 0, 3)));
    }

    public function testRowWithoutNamesIsRejected()
    {
        $email = $this->newEmail();
        $this->assertRejected("fname,lname,email\n,,{$email}", [
            "First name and last name are required: {$email}",
            'There were no valid rows in the import file',
        ]);
    }

    public function testRowWithOnlyAFirstNameIsRejected()
    {
        $email = $this->newEmail();
        $this->assertRejected("fname,lname,email\nAda, ,{$email}", [
            "First name and last name are required: {$email}",
            'There were no valid rows in the import file',
        ]);
    }

    public function testFileWithOldMacLineEndingsIsAccepted()
    {
        $email  = $this->newEmail();
        $import = $this->validate("fname,lname,email\rAda,Lovelace,{$email}\r");

        $this->assertSame([ 'Ada', 'Lovelace', $email ], array_values(array_slice($import->cleanContents[0], 0, 3)));
    }

    public function testQuotedValueMayContainALineBreak()
    {
        // A CRLF inside quotes stays in the value (as a line feed)
        $email  = $this->newEmail();
        $import = $this->validate("fname,lname,email\r\nAda,\"Love\r\nlace\",{$email}\r\n");

        $this->assertSame("Love\nlace", $import->cleanContents[0]['lname']);
    }

    // ---------------------------------------------------------------- file format edge cases

    public function testFileWithWindowsLineEndingsIsAccepted()
    {
        $email  = $this->newEmail();
        $import = $this->validate("fname,lname,email\r\nAda,Lovelace,{$email}\r\n");

        $this->assertSame([ 'Ada', 'Lovelace', $email ], array_values(array_slice($import->cleanContents[0], 0, 3)));
    }

    public function testQuotedValueMayContainAComma()
    {
        $email  = $this->newEmail();
        $import = $this->validate("fname,lname,email\nAda,\"Smith, Jr\",{$email}");

        $this->assertSame([ 'Ada', 'Smith, Jr', $email ], array_values(array_slice($import->cleanContents[0], 0, 3)));
    }

    public function testDoubledQuotesInAQuotedValueStandForOneQuote()
    {
        $email  = $this->newEmail();
        $import = $this->validate("fname,lname,email\nAda,\"O\"\"Hara\",{$email}");

        $this->assertSame('O&quot;Hara', $import->cleanContents[0]['lname']);
    }

    public function testFileStartingWithAByteOrderMarkIsAccepted()
    {
        $import = $this->validate("\u{FEFF}fname,lname,email\nAda,Lovelace,{$this->newEmail()}");

        $this->assertSame([], $import->errorMessages);
    }

    public function testParsingProducesOneArrayPerLine()
    {
        $import = new CsvRegisterImport($this->module, "fname,lname,email\nA,B,a@example.org\nC,D,c@example.org");
        $import->parseCsvString();

        $this->assertSame([
            [ 'fname', 'lname', 'email' ],
            [ 'A', 'B', 'a@example.org' ],
            [ 'C', 'D', 'c@example.org' ],
        ], $import->csvContents);
    }

    // ---------------------------------------------------------------- enroll column

    public function enrollValueProvider() : array
    {
        return [
            'Y'               => [ 'Y', true ],
            'Y with spaces'   => [ ' Y ', true ],
            // The instructions only document an upper-case Y; anything else means "do not enroll".
            'lower-case y'    => [ 'y', false ],
            'yes'             => [ 'yes', false ],
            'N'               => [ 'N', false ],
            'blank'           => [ '', false ],
        ];
    }

    /** @dataProvider enrollValueProvider */
    public function testOnlyAnUpperCaseYEnrollsTheParticipant(string $value, bool $enroll)
    {
        $import = $this->validate("fname,lname,email,enroll\nA,B,{$this->newEmail()},{$value}");

        $this->assertSame($enroll, $import->cleanContents[0]['enroll']);
    }

    public function testDagColumnIsIgnoredForRowsThatAreNotEnrolled()
    {
        // The DAG checks (which need a full project context) only run for enrolled rows.
        $import = $this->validate("fname,lname,email,enroll,dag\nA,B,{$this->newEmail()},,999999");

        $this->assertSame([], $import->errorMessages);
        $this->assertFalse($import->cleanContents[0]['enroll']);
    }

    // ---------------------------------------------------------------- preview

    public function testPreviewListsEveryRowWithItsEnrollChoice()
    {
        $first  = $this->newEmail('first');
        $second = $this->newEmail('second');
        $import = $this->validate("fname,lname,email,enroll\nAda,Lovelace,{$first},Y\nGrace,Hopper,{$second},");

        $table = $import->getUpdateTable();

        $this->assertStringContainsString('Confirm Participants to Import', $table);
        $this->assertStringContainsString("<td class=\"text-center\">Ada</td><td class=\"text-center\">Lovelace</td><td class=\"text-center\">{$first}</td><td class=\"text-center\">Yes</td>", $table);
        $this->assertStringContainsString("<td class=\"text-center\">{$second}</td><td class=\"text-center\">No</td>", $table);
        $this->assertStringNotContainsString('DAG ID', $table);
    }

    // ---------------------------------------------------------------- import

    public function testImportRegistersEveryRowAndSendsEachTheNewAccountEmail()
    {
        $first  = $this->newEmail('first');
        $second = $this->newEmail('second');
        $import = $this->validate("fname,lname,email\nAda,Lovelace,{$first}\nGrace,Hopper,{$second}");

        $this->assertTrue($import->import());

        $helper = new ParticipantHelper($this->module);
        $ada    = $helper->getParticipantFromEmail($first);
        $this->assertSame('Ada', $ada['fname']);
        $this->assertSame('Lovelace', $ada['lname']);
        $this->assertMatchesRegularExpression('/^\d{3}-\d{2}-\d{3}$/', $ada['rcpro_username']);
        $this->assertSame('rcpro_unit_staff', $this->getLogParameter((int) $ada['log_id'], 'redcap_user'));
        $this->assertTrue($helper->checkEmailExists($second));
        foreach ( [ $first, $second ] as $email ) {
            $emails = $this->findSentEmails($email);
            $this->assertCount(1, $emails, $email);
            $this->assertSame('REDCapPRO - Account Management', $emails[0]['email_subject']);
        }
        $this->assertStringContainsString($ada['rcpro_username'], $this->findSentEmails($first)[0]['message_html']);
    }

    public function testImportWithoutEnrollColumnDoesNotEnroll()
    {
        $email = $this->newEmail();
        $this->validate("fname,lname,email\nAda,Lovelace,{$email}")->import();

        $id = (int) (new ParticipantHelper($this->module))->getParticipantIdFromEmail($email);
        $this->assertSame([ null ], (new ParticipantHelper($this->module))->getEnrolledProjects($id));
    }

    public function testImportEnrollsTheRowsMarkedYInTheCurrentProject()
    {
        $enrolled    = $this->newEmail('enrolled');
        $notEnrolled = $this->newEmail('registered');
        $import      = $this->validate("fname,lname,email,enroll\nAda,Lovelace,{$enrolled},Y\nGrace,Hopper,{$notEnrolled},");

        $this->assertTrue($import->import());

        $participantHelper = new ParticipantHelper($this->module);
        $projectHelper     = new ProjectHelper($this->module);
        $rcproProjectId    = (int) $projectHelper->getProjectIdFromPID($this->pid);
        $this->assertTrue($projectHelper->participantEnrolled((int) $participantHelper->getParticipantIdFromEmail($enrolled), $rcproProjectId));
        $this->assertFalse($projectHelper->participantEnrolled((int) $participantHelper->getParticipantIdFromEmail($notEnrolled), $rcproProjectId));
    }

    public function testParticipantEnrolledWithoutADagHasNoDag()
    {
        $email = $this->newEmail();
        $this->validate("fname,lname,email,enroll\nAda,Lovelace,{$email},Y")->import();

        $participantId = (int) (new ParticipantHelper($this->module))->getParticipantIdFromEmail($email);
        $projectHelper = new ProjectHelper($this->module);
        $linkId        = (int) $projectHelper->getLinkId($participantId, (int) $projectHelper->getProjectIdFromPID($this->pid));
        $this->assertNull($this->getLogParameter($linkId, 'project_dag'));
    }

    public function testImportLogsTheImportedRows()
    {
        $email = $this->newEmail();
        $import = $this->validate("fname,lname,email\nAda,Lovelace,{$email}");
        $import->import();

        $logs = $this->findLogs('Imported Participants from CSV', [ 'data' ]);
        $this->assertCount(1, $logs);
        $this->assertSame($import->cleanContents, json_decode($logs[0]['data'], true));
    }

    public function testStaffInADagImportingWithoutADagColumnEnrollIntoTheirOwnDag()
    {
        // As on the Enroll form (GHSA-g862-pv95-2rgw)
        $dag = $this->createDag($this->pid, 'DAG One');
        $this->addProjectUser($this->pid, 'rcpro_unit_staff', $dag);
        $email = $this->newEmail();

        $import = $this->validate("fname,lname,email,enroll\nAda,Lovelace,{$email},Y");
        $this->assertSame([], $import->errorMessages);
        $this->assertTrue($import->import());

        $participantId = (int) (new ParticipantHelper($this->module))->getParticipantIdFromEmail($email);
        $projectHelper = new ProjectHelper($this->module);
        $linkId        = (int) $projectHelper->getLinkId($participantId, (int) $projectHelper->getProjectIdFromPID($this->pid));
        $this->assertSame((string) $dag, $this->getLogParameter($linkId, 'project_dag'));
    }

    public function testRowsThatAreNotEnrolledGetNoDag()
    {
        $dag = $this->createDag($this->pid, 'DAG One');
        $this->addProjectUser($this->pid, 'rcpro_unit_staff', $dag);
        $import = $this->validate("fname,lname,email,enroll\nAda,Lovelace,{$this->newEmail()},");
        $this->assertNull($import->cleanContents[0]['dag']);
        $this->assertFalse($import->cleanContents[0]['enroll']);
    }
}
