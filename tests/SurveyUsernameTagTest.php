<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * The @RCPRO-SURVEY-USERNAME action tag: which fields it applies to, the script that fills
 * them on a survey page, and the server-side enforcement of submitted values.
 *
 * Every test gets its own REDCap project whose data dictionary is built from
 * redcap_metadata rows inside the test's transaction.
 */
class SurveyUsernameTagTest extends RedcapProTestCase
{
    private const TAG = '@RCPRO-SURVEY-USERNAME';

    private int $pid;
    private SurveyUsernameTag $tag;
    private int $fieldOrder = 0;
    private ?string $sessionNameBackup = null;
    private ?string $sessionGcBackup = null;

    public function setUp() : void
    {
        parent::setUp();
        $this->fieldOrder = 0;
        $this->pid        = $this->createRedcapProject();
        $this->tag        = new SurveyUsernameTag($this->module, $this->pid);
        // The first field of a project is its record ID field
        $this->addField('record_id');
    }

    public function tearDown() : void
    {
        $this->endPhpSession();
        parent::tearDown();
    }

    /**
     * Add a field to the test project's data dictionary.
     *
     * @param string $elementType redcap_metadata.element_type: "text", "textarea" (Notes Box), "select", "calc", ...
     */
    private function addField(
        string $name,
        string $annotation = '',
        string $elementType = 'text',
        ?string $validation = null,
        string $form = 'survey_one'
    ) : void {
        $this->module->query(
            'INSERT INTO redcap_metadata
                (project_id, field_name, form_name, field_order, element_type, element_label, element_validation_type, misc)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [ $this->pid, $name, $form, ++$this->fieldOrder, $elementType, 'Label of ' . $name, $validation, $annotation ]
        );
    }

    /**
     * Start a PHP session the way REDCap has one open while it renders a survey page.
     * Nothing is written to redcap_sessions: the session is aborted in tearDown().
     */
    private function startPhpSession(string $name) : void
    {
        $this->sessionNameBackup ??= session_name();
        // Session garbage collection would delete other people's expired sessions
        $this->sessionGcBackup ??= (string) ini_set('session.gc_probability', '0');
        session_name($name);
        if ( !@session_start() ) {
            $this->markTestSkipped('A PHP session cannot be started in this environment.');
        }
    }

    private function endPhpSession() : void
    {
        if ( session_status() === PHP_SESSION_ACTIVE ) {
            session_abort();
        }
        if ( $this->sessionNameBackup !== null ) {
            session_id('');
            session_name($this->sessionNameBackup);
            ini_set('session.gc_probability', $this->sessionGcBackup);
            $this->sessionNameBackup = null;
            $this->sessionGcBackup   = null;
        }
    }

    private function startRedcapSurveySession(?string $username) : void
    {
        $this->startPhpSession(\Session::cookie_name_survey_prefix . 'unittest');
        if ( $username !== null ) {
            $_SESSION['username'] = $username;
        }
    }

    // --- getFields() ---

    public function testTaggedTextFieldIsFound()
    {
        $this->addField('participant_username', self::TAG);

        $this->assertSame([ 'participant_username' ], $this->tag->getFields());
    }

    public function testProjectWithoutTaggedFieldsHasNoFields()
    {
        $this->addField('first_name');
        $this->addField('hidden_field', '@HIDDEN');

        $this->assertSame([], $this->tag->getFields());
    }

    public function testTagIsFoundAmongOtherActionTags()
    {
        $this->addField('participant_username', '@HIDDEN-PDF ' . self::TAG . ' @READONLY');

        $this->assertSame([ 'participant_username' ], $this->tag->getFields());
    }

    /**
     * @dataProvider ineligibleFieldProvider
     */
    public function testIneligibleFieldIsIgnored(string $annotation, string $elementType, ?string $validation)
    {
        $this->addField('candidate', $annotation, $elementType, $validation);

        $this->assertSame([], $this->tag->getFields());
    }

    public function ineligibleFieldProvider() : array
    {
        return [
            'notes box'                        => [ self::TAG, 'textarea', null ],
            'dropdown'                         => [ self::TAG, 'select', null ],
            'calculated field'                 => [ self::TAG, 'calc', null ],
            'text field validated as email'    => [ self::TAG, 'text', 'email' ],
            'text field validated as integer'  => [ self::TAG, 'text', 'int' ],
            'text field validated as date'     => [ self::TAG, 'text', 'date_ymd' ],
            'tag in lower case'                => [ strtolower(self::TAG), 'text', null ],
            'tag without the @'                => [ ltrim(self::TAG, '@'), 'text', null ],
            'the data entry form username tag' => [ '@RCPRO-USERNAME', 'text', null ],
            'no annotation'                    => [ '', 'text', null ],
        ];
    }

    public function testRecordIdFieldIsIgnoredEvenWhenTagged()
    {
        $this->module->query(
            'UPDATE redcap_metadata SET misc = ? WHERE project_id = ? AND field_name = ?',
            [ self::TAG, $this->pid, 'record_id' ]
        );
        $this->addField('participant_username', self::TAG);

        $this->assertSame([ 'participant_username' ], $this->tag->getFields());
    }

    public function testAllTaggedFieldsAreReturnedInDataDictionaryOrder()
    {
        $this->addField('username_b', self::TAG, 'text', null, 'survey_one');
        $this->addField('age', '', 'text', 'int', 'survey_one');
        $this->addField('username_a', self::TAG, 'text', null, 'survey_two');

        $this->assertSame([ 'username_b', 'username_a' ], $this->tag->getFields());
    }

    public function testFieldsCanBeLimitedToInstruments()
    {
        $this->addField('username_one', self::TAG, 'text', null, 'survey_one');
        $this->addField('username_two', self::TAG, 'text', null, 'survey_two');
        $this->addField('username_three', self::TAG, 'text', null, 'survey_three');

        $this->assertSame([ 'username_two' ], $this->tag->getFields([ 'survey_two' ]));
        $this->assertSame([ 'username_one', 'username_three' ], $this->tag->getFields([ 'survey_one', 'survey_three' ]));
    }

    public function testFieldsOfAnotherProjectAreNotReturned()
    {
        $this->addField('participant_username', self::TAG);
        $otherPid = $this->createRedcapProject();
        $this->module->query(
            'INSERT INTO redcap_metadata (project_id, field_name, form_name, field_order, element_type, element_label)
             VALUES (?, ?, ?, ?, ?, ?)',
            [ $otherPid, 'record_id', 'form_1', 1, 'text', 'Record ID' ]
        );

        $this->assertSame([], (new SurveyUsernameTag($this->module, $otherPid))->getFields());
    }

    // --- populateSurveyFields() ---

    public function testNothingIsPrintedWithoutAUsername()
    {
        $this->addField('participant_username', self::TAG);

        $this->assertSame('', $this->captureOutput(fn() => $this->tag->populateSurveyFields('survey_one', null)));
        $this->assertSame('', $this->captureOutput(fn() => $this->tag->populateSurveyFields('survey_one', '')));
    }

    public function testNothingIsPrintedWhenTheInstrumentHasNoTaggedField()
    {
        $this->addField('participant_username', self::TAG, 'text', null, 'survey_two');

        $output = $this->captureOutput(fn() => $this->tag->populateSurveyFields('survey_one', '123-45-678'));

        $this->assertSame('', $output);
    }

    public function testScriptFillsTheTaggedFieldsOfTheInstrumentWithTheUsername()
    {
        $this->addField('username_one', self::TAG, 'text', null, 'survey_one');
        $this->addField('username_also', self::TAG, 'text', null, 'survey_one');
        $this->addField('username_two', self::TAG, 'text', null, 'survey_two');

        $output = $this->captureOutput(fn() => $this->tag->populateSurveyFields('survey_one', '123-45-678'));

        $this->assertStringContainsString('<script>', $output);
        $this->assertStringContainsString('const username = "123-45-678";', $output);
        $this->assertStringContainsString('const fields = ["username_one","username_also"];', $output);
        $this->assertStringContainsString("input.prop('readonly', true)", $output);
    }

    public function testUsernameCannotBreakOutOfTheScript()
    {
        $this->addField('participant_username', self::TAG);
        $username = '</script><img src=x onerror="alert(\'x\')">&';

        $output = $this->captureOutput(fn() => $this->tag->populateSurveyFields('survey_one', $username));

        $this->assertSame(1, substr_count($output, '</script>'), 'Only the closing tag of the script itself');
        $this->assertStringNotContainsString('<img', $output);
        $this->assertStringContainsString(
            'const username = ' . json_encode($username, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) . ';',
            $output
        );
    }

    // --- getSurveyParticipantUsername() ---

    public function testEnrolledParticipantOfTheSurveySessionIsReturned()
    {
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);
        $this->startRedcapSurveySession($participant['username']);

        $this->assertSame($participant['username'], $this->tag->getSurveyParticipantUsername());
    }

    public function testSurveySessionNamedSurveyIsAccepted()
    {
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);
        // REDCap's name for the survey session before version 15.5.1
        $this->startPhpSession('survey');
        $_SESSION['username'] = $participant['username'];

        $this->assertSame($participant['username'], $this->tag->getSurveyParticipantUsername());
    }

    public function testNoUsernameWithoutAnActiveSession()
    {
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);
        $_SESSION['username'] = $participant['username'];

        $this->assertNull($this->tag->getSurveyParticipantUsername());
    }

    public function testNoUsernameWhenTheActiveSessionIsNotRedcapsSurveySession()
    {
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);
        $this->startPhpSession((new Auth($this->module->APPTITLE))->SESSION_NAME);
        $_SESSION['username'] = $participant['username'];

        $this->assertNull($this->tag->getSurveyParticipantUsername());
    }

    public function testNoUsernameWhenTheSurveySessionHasNone()
    {
        $this->startRedcapSurveySession(null);

        $this->assertNull($this->tag->getSurveyParticipantUsername());
    }

    public function testNoUsernameForSomeoneWhoIsNotAParticipant()
    {
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);
        $this->startRedcapSurveySession('site_admin');

        $this->assertNull($this->tag->getSurveyParticipantUsername());
    }

    public function testNoUsernameForAParticipantWhoIsNotEnrolledInAnyProject()
    {
        $participant = $this->createParticipant();
        $this->startRedcapSurveySession($participant['username']);

        $this->assertNull($this->tag->getSurveyParticipantUsername());
    }

    public function testNoUsernameForAParticipantEnrolledInAnotherProjectOnly()
    {
        $enrolledHere      = $this->createParticipant();
        $enrolledElsewhere = $this->createParticipant();
        $this->enrollParticipant($enrolledElsewhere['id'], $this->createRedcapProject());
        $this->enrollParticipant($enrolledHere['id'], $this->pid);
        $this->startRedcapSurveySession($enrolledElsewhere['username']);

        $this->assertNull($this->tag->getSurveyParticipantUsername());
    }

    public function testNoUsernameForADisenrolledParticipant()
    {
        $participant = $this->createParticipant();
        $enrollment  = $this->enrollParticipant($participant['id'], $this->pid);
        (new ProjectHelper($this->module))->disenrollParticipant(
            $participant['id'],
            $enrollment['rcpro_project_id'],
            $participant['username']
        );
        $this->startRedcapSurveySession($participant['username']);

        $this->assertNull($this->tag->getSurveyParticipantUsername());
    }

    // --- enforceSubmittedValues() ---

    public function testSubmittedValuesOfTaggedFieldsAreReplacedWithTheParticipantsUsername()
    {
        $this->addField('username_one', self::TAG, 'text', null, 'survey_one');
        $this->addField('username_two', self::TAG, 'text', null, 'survey_two');
        $this->addField('comment');
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);
        $this->startRedcapSurveySession($participant['username']);
        $_POST = [ 'username_one' => '999-99-999', 'username_two' => '', 'comment' => '999-99-999' ];

        $this->tag->enforceSubmittedValues();

        $this->assertSame(
            [ 'username_one' => $participant['username'], 'username_two' => $participant['username'], 'comment' => '999-99-999' ],
            $_POST
        );
    }

    public function testGivenUsernameIsUsedInsteadOfTheSurveySession()
    {
        $this->addField('username_one', self::TAG);
        $_POST = [ 'username_one' => 'forged' ];

        $this->tag->enforceSubmittedValues('123-45-678');

        $this->assertSame([ 'username_one' => '123-45-678' ], $_POST);
    }

    public function testValuesWaitingForTheSurveyLoginStepAreReplacedToo()
    {
        // REDCap's Survey Login makes __survey_admission_pending the submission once the login passes
        $this->addField('username_one', self::TAG);
        $this->addField('comment');
        $_POST = [
            'survey-auth-submit'         => '1',
            '__survey_admission_pending' => [ 'username_one' => 'forged', 'comment' => 'kept', 'submit-action' => 'submit-btn-saverecord' ],
        ];

        $this->tag->enforceSubmittedValues('123-45-678');

        $this->assertSame(
            [ 'username_one' => '123-45-678', 'comment' => 'kept', 'submit-action' => 'submit-btn-saverecord' ],
            $_POST['__survey_admission_pending']
        );
        $this->assertArrayNotHasKey('username_one', $_POST);
    }

    public function testTaggedFieldsThatWereNotSubmittedAreNotAdded()
    {
        $this->addField('username_one', self::TAG, 'text', null, 'survey_one');
        $this->addField('username_two', self::TAG, 'text', null, 'survey_two');
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);
        $this->startRedcapSurveySession($participant['username']);
        $_POST = [ 'username_one' => 'forged' ];

        $this->tag->enforceSubmittedValues();

        $this->assertSame([ 'username_one' => $participant['username'] ], $_POST);
    }

    public function testIneligibleTaggedFieldsKeepTheirSubmittedValue()
    {
        $this->addField('tagged_notes', self::TAG, 'textarea');
        $this->addField('tagged_email', self::TAG, 'text', 'email');
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);
        $this->startRedcapSurveySession($participant['username']);
        $_POST = [ 'record_id' => '7', 'tagged_notes' => 'free text', 'tagged_email' => 'someone@example.org' ];

        $this->tag->enforceSubmittedValues();

        $this->assertSame(
            [ 'record_id' => '7', 'tagged_notes' => 'free text', 'tagged_email' => 'someone@example.org' ],
            $_POST
        );
    }

    public function testSubmittedValuesAreLeftAloneWhenTheSessionUserIsNotEnrolled()
    {
        $this->addField('participant_username', self::TAG);
        $participant = $this->createParticipant();
        $this->startRedcapSurveySession($participant['username']);
        $_POST = [ 'participant_username' => 'typed by hand' ];

        $this->tag->enforceSubmittedValues();

        $this->assertSame([ 'participant_username' => 'typed by hand' ], $_POST);
    }

    public function testSubmittedValuesAreLeftAloneWithoutASurveySession()
    {
        $this->addField('participant_username', self::TAG);
        $participant = $this->createParticipant();
        $this->enrollParticipant($participant['id'], $this->pid);
        $_SESSION['username'] = $participant['username'];
        $_POST                = [ 'participant_username' => 'typed by hand' ];

        $this->tag->enforceSubmittedValues();

        $this->assertSame([ 'participant_username' => 'typed by hand' ], $_POST);
    }
}
