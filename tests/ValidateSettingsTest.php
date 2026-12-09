<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * REDCapPRO::validateSettings(), which the framework calls when module settings are saved,
 * and the guard against importing this module's settings through the External Modules
 * "Import Settings" feature.
 *
 * The framework passes settings as formatted by ExternalModules::formatRawSettings(): empty
 * fields are null, and the fields of the repeatable "add-language" sub-setting are arrays.
 */
class ValidateSettingsTest extends RedcapProTestCase
{
    private const WARNING_TIME      = 'The warning time must be a positive number.';
    private const TIMEOUT_TIME      = 'The timeout time must be a positive number.';
    private const TIMEOUT_MAXIMUM   = 'The timeout time maximum must be greater than or equal to the timeout time.';
    private const PASSWORD_LENGTH   = 'The minimum password length must be a positive integer greater than or equal to 8.';
    private const LOGIN_ATTEMPTS    = 'The minimum setting for login attempts is 1.';
    private const LOCKOUT_SECONDS   = 'The minimum lockout duration is 0 seconds.';
    private const RECAPTCHA_SECRET  = 'You must enter either a Google Cloud project ID and API key (reCAPTCHA Enterprise) or a secret key (legacy) if you enter a site key.';
    private const RECAPTCHA_BOTH    = 'You must enter both a Google Cloud project ID and an API key to use reCAPTCHA Enterprise.';
    private const RECAPTCHA_SITE    = 'You must enter a site key to use reCAPTCHA.';
    private const RECAPTCHA_SCORE   = 'The reCAPTCHA score threshold must be a number between 0 and 1.';
    private const PROJECT_CONTEXT   = 'REDCapPRO project settings can only be changed on the REDCapPRO Settings and Study Staff pages.';
    private const LANGUAGE_ACTIVE   = 'Each active custom language must have a language file. Please deactivate if you wish to delete the file.';
    private const LANGUAGE_DIRECTION = 'Language direction must be specified.';
    private const LOGO_TYPE         = 'The header logo must be a JPG, PNG, GIF, SVG or WebP image.';
    private const LOGO_SIZE         = 'The header logo must not be larger than 2 MB.';
    private const LOGO_UNREADABLE   = 'The header logo file could not be read.';

    private const IMPORT_SCRIPT = '/redcap_v17.6.7/ExternalModules/manager/ajax/import-settings.php';

    private array $filesBackup = [];
    private ?string $zipPath = null;

    public function setUp() : void
    {
        parent::setUp();
        $this->filesBackup = $_FILES;
        $_FILES            = [];
    }

    public function tearDown() : void
    {
        if ( $this->zipPath !== null ) {
            @unlink($this->zipPath);
            $this->zipPath = null;
        }
        $_FILES = $this->filesBackup;
        parent::tearDown();
    }

    /**
     * System settings as the framework passes them, with no custom languages unless given.
     */
    private function systemSettings(array $settings) : array
    {
        return $settings + [
            'add-language'       => [ true ],
            'language-code'      => [ null ],
            'language-file'      => [ null ],
            'language-direction' => [ null ],
            'language-active'    => [ null ],
        ];
    }

    /**
     * @param array<int, array{0: ?string, 1: ?string, 2: ?string, 3: ?bool}> $rows code, file, direction, active
     */
    private function customLanguages(array $rows) : array
    {
        return [
            'add-language'       => array_fill(0, count($rows), true),
            'language-code'      => array_column($rows, 0),
            'language-file'      => array_column($rows, 1),
            'language-direction' => array_column($rows, 2),
            'language-active'    => array_column($rows, 3),
        ];
    }

    // --- System settings: general limits and reCAPTCHA ---

    /**
     * @dataProvider validSystemSettingsProvider
     */
    public function testValidSystemSettingsAreAccepted(array $settings)
    {
        $this->assertNull($this->module->validateSettings($this->systemSettings($settings)));
    }

    public function validSystemSettingsProvider() : array
    {
        return [
            'nothing set'                                  => [ [] ],
            'every field empty'                            => [ [
                'warning-time' => null, 'timeout-time' => null, 'timeout-time-maximum' => null,
                'password-length' => null, 'login-attempts' => null, 'lockout-seconds' => null,
                'recaptcha-site-key' => null, 'recaptcha-secret-key' => null, 'recaptcha-project-id' => null,
                'recaptcha-api-key' => null, 'recaptcha-score-threshold' => null,
            ] ],
            'smallest positive warning time'               => [ [ 'warning-time' => '0.1' ] ],
            'fractional timeout'                           => [ [ 'timeout-time' => '0.5' ] ],
            'maximum equal to the default timeout'         => [ [ 'timeout-time-maximum' => '5' ] ],
            'maximum equal to the timeout'                 => [ [ 'timeout-time' => '10', 'timeout-time-maximum' => '10' ] ],
            'maximum above the timeout'                    => [ [ 'timeout-time' => '10', 'timeout-time-maximum' => '30' ] ],
            'password length of 8'                         => [ [ 'password-length' => '8' ] ],
            'one login attempt'                            => [ [ 'login-attempts' => '1' ] ],
            'lockout of 0 seconds'                         => [ [ 'lockout-seconds' => '0' ] ],
            'whole numbers with leading zeros'             => [ [ 'password-length' => '010', 'login-attempts' => '05', 'lockout-seconds' => '00' ] ],
            'typical values'                               => [ [
                'warning-time' => '2', 'timeout-time' => '15', 'timeout-time-maximum' => '60',
                'password-length' => '12', 'login-attempts' => '5', 'lockout-seconds' => '600',
            ] ],
            'legacy reCAPTCHA'                             => [ [ 'recaptcha-site-key' => 'site', 'recaptcha-secret-key' => 'secret' ] ],
            'reCAPTCHA Enterprise'                         => [ [
                'recaptcha-site-key' => 'site', 'recaptcha-project-id' => 'project', 'recaptcha-api-key' => 'key',
            ] ],
            'reCAPTCHA Enterprise and legacy secret'       => [ [
                'recaptcha-site-key' => 'site', 'recaptcha-secret-key' => 'secret',
                'recaptcha-project-id' => 'project', 'recaptcha-api-key' => 'key',
            ] ],
            'whitespace-only reCAPTCHA keys count as empty' => [ [
                'recaptcha-site-key' => '  ', 'recaptcha-secret-key' => ' ', 'recaptcha-project-id' => "\t",
            ] ],
            'score threshold 0'                            => [ [ 'recaptcha-score-threshold' => '0' ] ],
            'score threshold 1'                            => [ [ 'recaptcha-score-threshold' => '1' ] ],
            'score threshold 0.5 with spaces'              => [ [ 'recaptcha-score-threshold' => ' 0.5 ' ] ],
        ];
    }

    /**
     * @dataProvider invalidSystemSettingsProvider
     */
    public function testInvalidSystemSettingsAreRejected(array $settings, string $expectedMessage)
    {
        $this->assertSame($expectedMessage, $this->module->validateSettings($this->systemSettings($settings)));
    }

    public function invalidSystemSettingsProvider() : array
    {
        return [
            'warning time 0'                            => [ [ 'warning-time' => '0' ], self::WARNING_TIME ],
            'negative warning time'                     => [ [ 'warning-time' => '-1' ], self::WARNING_TIME ],
            'timeout time 0'                            => [ [ 'timeout-time' => '0' ], self::TIMEOUT_TIME ],
            'negative timeout time'                     => [ [ 'timeout-time' => '-5' ], self::TIMEOUT_TIME ],
            'maximum below the default timeout of 5'    => [ [ 'timeout-time-maximum' => '4.9' ], self::TIMEOUT_MAXIMUM ],
            'maximum below the timeout'                 => [ [ 'timeout-time' => '10', 'timeout-time-maximum' => '9' ], self::TIMEOUT_MAXIMUM ],
            'password length 7'                         => [ [ 'password-length' => '7' ], self::PASSWORD_LENGTH ],
            'password length 0'                         => [ [ 'password-length' => '0' ], self::PASSWORD_LENGTH ],
            'login attempts 0'                          => [ [ 'login-attempts' => '0' ], self::LOGIN_ATTEMPTS ],
            'negative lockout'                          => [ [ 'lockout-seconds' => '-1' ], self::LOCKOUT_SECONDS ],
            'site key alone'                            => [ [ 'recaptcha-site-key' => 'site' ], self::RECAPTCHA_SECRET ],
            'site key and project ID without API key'   => [ [ 'recaptcha-site-key' => 'site', 'recaptcha-project-id' => 'project' ], self::RECAPTCHA_BOTH ],
            'site key and API key without project ID'   => [ [ 'recaptcha-site-key' => 'site', 'recaptcha-api-key' => 'key' ], self::RECAPTCHA_BOTH ],
            'legacy secret with half of Enterprise'     => [ [
                'recaptcha-site-key' => 'site', 'recaptcha-secret-key' => 'secret', 'recaptcha-project-id' => 'project',
            ], self::RECAPTCHA_BOTH ],
            'secret key without site key'               => [ [ 'recaptcha-secret-key' => 'secret' ], self::RECAPTCHA_SITE ],
            'Enterprise keys without site key'          => [ [ 'recaptcha-project-id' => 'project', 'recaptcha-api-key' => 'key' ], self::RECAPTCHA_SITE ],
            'whitespace-only site key with a secret'    => [ [ 'recaptcha-site-key' => ' ', 'recaptcha-secret-key' => 'secret' ], self::RECAPTCHA_SITE ],
            'non-numeric score threshold'               => [ [ 'recaptcha-score-threshold' => 'abc' ], self::RECAPTCHA_SCORE ],
            'score threshold above 1'                   => [ [ 'recaptcha-score-threshold' => '1.01' ], self::RECAPTCHA_SCORE ],
            'negative score threshold'                  => [ [ 'recaptcha-score-threshold' => '-0.1' ], self::RECAPTCHA_SCORE ],
        ];
    }

    /**
     * @dataProvider severalProblemsProvider
     */
    public function testOnlyTheLastFailingCheckIsReported(array $settings, string $expectedMessage)
    {
        // The checks run in a fixed order and each overwrites the message of the previous one
        $this->assertSame($expectedMessage, $this->module->validateSettings($this->systemSettings($settings)));
    }

    public function severalProblemsProvider() : array
    {
        return [
            'warning time and password length'  => [ [ 'warning-time' => '0', 'password-length' => '7' ], self::PASSWORD_LENGTH ],
            'timeout and lockout'               => [ [ 'timeout-time' => '0', 'lockout-seconds' => '-1' ], self::LOCKOUT_SECONDS ],
            'login attempts and reCAPTCHA'      => [ [ 'login-attempts' => '0', 'recaptcha-secret-key' => 'secret' ], self::RECAPTCHA_SITE ],
            'site key and score threshold'      => [ [ 'recaptcha-site-key' => 'site', 'recaptcha-score-threshold' => '2' ], self::RECAPTCHA_SCORE ],
            'general setting and a language'    => [
                [ 'recaptcha-score-threshold' => '2' ] + $this->customLanguages([ [ 'English', null, 'ltr', false ] ]),
                'Custom language code {English} cannot be the same as a built-in REDCap language code.',
            ],
        ];
    }

    /**
     * @dataProvider nonNumericLimitProvider
     */
    public function testNonNumericLimitsAreRejected(array $settings, string $expectedMessage)
    {
        $this->assertSame($expectedMessage, $this->module->validateSettings($this->systemSettings($settings)));
    }

    public function nonNumericLimitProvider() : array
    {
        return [
            'warning time'          => [ [ 'warning-time' => 'abc' ], self::WARNING_TIME ],
            'timeout time'          => [ [ 'timeout-time' => 'abc' ], self::TIMEOUT_TIME ],
            'password length'       => [ [ 'password-length' => 'abc' ], self::PASSWORD_LENGTH ],
            'login attempts'        => [ [ 'login-attempts' => 'abc' ], self::LOGIN_ATTEMPTS ],
            'lockout seconds'       => [ [ 'lockout-seconds' => 'abc' ], self::LOCKOUT_SECONDS ],
            'fractional password'   => [ [ 'password-length' => '8.5' ], self::PASSWORD_LENGTH ],
            'fractional attempts'   => [ [ 'login-attempts' => '2.5' ], self::LOGIN_ATTEMPTS ],
            'fractional lockout'    => [ [ 'lockout-seconds' => '1.5' ], self::LOCKOUT_SECONDS ],
            'timeout maximum'       => [ [ 'timeout-time-maximum' => 'abc' ], self::TIMEOUT_MAXIMUM ],
        ];
    }

    // --- System settings: custom languages ---

    public function testValidCustomLanguageIsAccepted()
    {
        $docId = $this->createEdoc("login_title = \"Klingon login\"\n");

        $settings = $this->customLanguages([ [ 'Klingon', (string) $docId, 'rtl', true ] ]);

        $this->assertNull($this->module->validateSettings($this->systemSettings($settings)));
    }

    public function testInactiveCustomLanguageWithoutAFileIsAccepted()
    {
        $settings = $this->customLanguages([ [ 'Klingon', null, 'ltr', false ] ]);

        $this->assertNull($this->module->validateSettings($this->systemSettings($settings)));
    }

    public function testRowsWithoutALanguageCodeAreSkipped()
    {
        // An active row without file or direction would fail every check if it were looked at
        $settings = $this->customLanguages([ [ null, null, null, true ], [ '', null, null, true ] ]);

        $this->assertNull($this->module->validateSettings($this->systemSettings($settings)));
    }

    /**
     * @dataProvider builtInLanguageCodeProvider
     */
    public function testCustomLanguageCannotReuseABuiltInCode(string $code)
    {
        $settings = $this->customLanguages([ [ $code, null, 'ltr', false ] ]);

        $this->assertSame(
            "Custom language code {{$code}} cannot be the same as a built-in REDCap language code.",
            $this->module->validateSettings($this->systemSettings($settings))
        );
    }

    public function builtInLanguageCodeProvider() : array
    {
        return [
            'English'  => [ 'English' ],
            'Deutsch'  => [ 'Deutsch' ],
            'Français' => [ 'Français' ],
        ];
    }

    public function testDuplicateCustomLanguageCodeIsRejected()
    {
        $settings = $this->customLanguages([ [ 'Klingon', null, 'ltr', false ], [ 'Klingon', null, 'rtl', false ] ]);

        $this->assertSame('Duplicate custom language code: {Klingon}.', $this->module->validateSettings($this->systemSettings($settings)));
    }

    public function testLanguageCodeIsEscapedInTheMessage()
    {
        $settings = $this->customLanguages([ [ '<b>x</b>', null, 'ltr', false ], [ '<b>x</b>', null, 'ltr', false ] ]);

        $this->assertSame(
            'Duplicate custom language code: {&lt;b&gt;x&lt;/b&gt;}.',
            $this->module->validateSettings($this->systemSettings($settings))
        );
    }

    public function testCustomLanguageCodeMayContainQuotesAndAmpersands()
    {
        // Issue #190: such codes work on the project Settings page and are escaped wherever they are shown
        $settings = $this->customLanguages([ [ "Hawai'i", null, 'ltr', false ], [ 'Tom & "Jerry"', null, 'ltr', false ] ]);

        $this->assertNull($this->module->validateSettings($this->systemSettings($settings)));
    }

    public function testActiveCustomLanguageNeedsAFile()
    {
        $settings = $this->customLanguages([ [ 'Klingon', null, 'ltr', true ] ]);

        $this->assertSame(self::LANGUAGE_ACTIVE, $this->module->validateSettings($this->systemSettings($settings)));
    }

    public function testLanguageFileThatDoesNotExistIsRejected()
    {
        $settings = $this->customLanguages([ [ 'Klingon', '2147483646', 'ltr', true ] ]);

        $this->assertSame(
            'Language file for language {Klingon} is not a valid INI file.',
            $this->module->validateSettings($this->systemSettings($settings))
        );
    }

    public function testLanguageFileWithoutAnyStringsIsRejected()
    {
        $docId    = $this->createEdoc("; only a comment\n");
        $settings = $this->customLanguages([ [ 'Klingon', (string) $docId, 'ltr', true ] ]);

        $this->assertSame(
            'Language file for language {Klingon} is not a valid INI file.',
            $this->module->validateSettings($this->systemSettings($settings))
        );
    }

    public function testCustomLanguageNeedsADirection()
    {
        $settings = $this->customLanguages([ [ 'Klingon', null, null, false ] ]);

        $this->assertSame(self::LANGUAGE_DIRECTION, $this->module->validateSettings($this->systemSettings($settings)));
    }

    public function testFirstInvalidCustomLanguageIsReported()
    {
        $settings = $this->customLanguages([
            [ 'Klingon', null, null, false ],
            [ 'English', null, 'ltr', false ],
        ]);

        $this->assertSame(self::LANGUAGE_DIRECTION, $this->module->validateSettings($this->systemSettings($settings)));
    }

    // --- System header logo (issue #193) ---

    /**
     * @dataProvider headerLogoTypeProvider
     */
    public function testSystemHeaderLogoImageIsAccepted(string $mimeType)
    {
        $docId = $this->createEdoc('image bytes', 'logo', $mimeType);

        $this->assertNull($this->module->validateSettings($this->systemSettings([ 'system-header-logo-file' => (string) $docId ])));
    }

    public function headerLogoTypeProvider() : array
    {
        return [
            'JPG'  => [ 'image/jpeg' ],
            'PNG'  => [ 'image/png' ],
            'GIF'  => [ 'image/gif' ],
            'SVG'  => [ 'image/svg+xml' ],
            'WebP' => [ 'image/webp' ],
        ];
    }

    public function testNoSystemHeaderLogoIsAccepted()
    {
        $this->assertNull($this->module->validateSettings($this->systemSettings([ 'system-header-logo-file' => null ])));
    }

    /**
     * @dataProvider unsuitableHeaderLogoProvider
     */
    public function testUnsuitableSystemHeaderLogoIsRejected(string $contents, string $docName, string $mimeType, string $expectedMessage)
    {
        $docId = $this->createEdoc($contents, $docName, $mimeType);

        $this->assertSame(
            $expectedMessage,
            $this->module->validateSettings($this->systemSettings([ 'system-header-logo-file' => (string) $docId ]))
        );
    }

    public function unsuitableHeaderLogoProvider() : array
    {
        return [
            'a PDF'                  => [ '%PDF-1.4', 'logo.pdf', 'application/pdf', self::LOGO_TYPE ],
            'a text file'            => [ 'not an image', 'logo.txt', 'text/plain', self::LOGO_TYPE ],
            'an image over 2 MB'     => [ str_repeat('x', 2 * 1024 * 1024 + 1), 'logo.png', 'image/png', self::LOGO_SIZE ],
            'an empty file'          => [ '', 'logo.png', 'image/png', self::LOGO_UNREADABLE ],
        ];
    }

    public function testSystemHeaderLogoOfExactly2MbIsAccepted()
    {
        $docId = $this->createEdoc(str_repeat('x', REDCapPRO::HEADER_LOGO_MAX_BYTES), 'logo.png', 'image/png');

        $this->assertNull($this->module->validateSettings($this->systemSettings([ 'system-header-logo-file' => (string) $docId ])));
    }

    public function testSystemHeaderLogoThatDoesNotExistIsRejected()
    {
        // \REDCap::getFile() returns false for an unknown doc_id
        $this->assertSame(
            self::LOGO_UNREADABLE,
            $this->module->validateSettings($this->systemSettings([ 'system-header-logo-file' => '2147483646' ]))
        );
    }

    public function testSystemHeaderLogoIsNotCheckedInProjectContext()
    {
        $this->setProjectContext($this->createRedcapProject());
        $this->actAs('rcpro_unit_admin_' . bin2hex(random_bytes(4)), true);

        $this->assertNull($this->module->validateSettings([ 'system-header-logo-file' => '2147483646' ]));
    }

    /**
     * @dataProvider headerLogoFileProvider
     */
    public function testHeaderLogoFileProblem($file, ?string $expectedMessage)
    {
        $this->assertSame($expectedMessage, REDCapPRO::headerLogoFileProblem($file));
    }

    public function headerLogoFileProvider() : array
    {
        return [
            'a PNG'                                => [ [ 'image/png', 'logo.png', 'bytes' ], null ],
            'an SVG'                               => [ [ 'image/svg+xml', 'logo.svg', '<svg/>' ], null ],
            'not found (false)'                    => [ false, self::LOGO_UNREADABLE ],
            'nothing returned (null)'              => [ null, self::LOGO_UNREADABLE ],
            'storage could not be read (no bytes)' => [ [ 'image/png', 'logo.png', '' ], self::LOGO_UNREADABLE ],
            'no contents at all'                   => [ [ 'image/png', 'logo.png', null ], self::LOGO_UNREADABLE ],
            'not an image'                         => [ [ 'application/pdf', 'logo.pdf', '%PDF' ], self::LOGO_TYPE ],
            'no MIME type'                         => [ [ null, 'logo', 'bytes' ], self::LOGO_TYPE ],
            'exactly 2 MB'                         => [ [ 'image/png', 'logo.png', str_repeat('x', 2 * 1024 * 1024) ], null ],
            'one byte over 2 MB'                   => [ [ 'image/png', 'logo.png', str_repeat('x', 2 * 1024 * 1024 + 1) ], self::LOGO_SIZE ],
        ];
    }

    // --- Project context ---

    public function testProjectSettingsCannotBeSavedWithoutAUser()
    {
        $this->setProjectContext($this->createRedcapProject());

        $this->assertSame(self::PROJECT_CONTEXT, $this->module->validateSettings([]));
    }

    public function testProjectSettingsCannotBeSavedByANonAdmin()
    {
        $this->setProjectContext($this->createRedcapProject());
        $this->actAs('rcpro_unit_staff_' . bin2hex(random_bytes(4)));

        $this->assertSame(self::PROJECT_CONTEXT, $this->module->validateSettings([ 'mfa' => true ]));
    }

    public function testProjectSettingsCanBeSavedByAnAdminWithoutSystemChecks()
    {
        $this->setProjectContext($this->createRedcapProject());
        $this->actAs('rcpro_unit_admin_' . bin2hex(random_bytes(4)), true);

        // The limits on system settings are not checked in project context
        $this->assertNull($this->module->validateSettings([ 'mfa' => true, 'warning-time' => '0', 'password-length' => '1' ]));
    }

    // --- Logging ---

    public function testEverySaveAttemptIsLogged()
    {
        $username = 'rcpro_unit_admin_' . bin2hex(random_bytes(4));
        $this->actAs($username);
        $accepted = $this->systemSettings([ 'password-length' => '10' ]);
        $rejected = $this->systemSettings([ 'password-length' => '7' ]);

        $this->module->validateSettings($accepted);
        $this->module->validateSettings($rejected);

        $logs = $this->findLogs('Configuration Saved', [ 'parameters', 'redcap_user', 'success' ]);
        $this->assertCount(2, $logs);
        $this->assertSame([ json_encode($accepted), $username, '1' ], [ $logs[0]['parameters'], $logs[0]['redcap_user'], $logs[0]['success'] ]);
        $this->assertSame([ json_encode($rejected), $username, '0' ], [ $logs[1]['parameters'], $logs[1]['redcap_user'], $logs[1]['success'] ]);
    }

    public function testRejectionReasonIsLogged()
    {
        $this->module->validateSettings($this->systemSettings([ 'password-length' => '7' ]));

        $logId  = (int) $this->findLogs('Configuration Saved')[0]['log_id'];
        $result = $this->module->query('SELECT value FROM redcap_external_modules_log_parameters WHERE log_id = ?', [ $logId ]);
        $values = [];
        while ( $row = $result->fetch_assoc() ) {
            $values[] = $row['value'];
        }
        $this->assertContains(self::PASSWORD_LENGTH, $values);
    }

    // --- Settings import guard ---

    /**
     * @dataProvider settingsImportZipProvider
     */
    public function testSettingsImportOfThisModuleIsRecognised(array $entries, bool $expected)
    {
        $_SERVER['SCRIPT_NAME'] = self::IMPORT_SCRIPT;
        $_FILES['file']         = [ 'tmp_name' => $this->createZip($entries) ];

        $this->assertSame($expected, $this->isSettingsImportForThisModule());
    }

    public function settingsImportZipProvider() : array
    {
        return [
            'framework export of this module'   => [ [ 'modules/redcap_pro/settings.json' ], true ],
            'among other modules and edocs'     => [ [ 'modules/other_module/settings.json', 'edocs/12/logo.png', 'modules/redcap_pro/settings.json' ], true ],
            'leading ./'                        => [ [ './modules/redcap_pro/settings.json' ], true ],
            'leading /'                         => [ [ '/modules/redcap_pro/settings.json' ], true ],
            'Windows path separators'           => [ [ 'modules\\redcap_pro\\settings.json' ], true ],
            'upper case'                        => [ [ 'MODULES/REDCAP_PRO/settings.json' ], true ],
            'another module only'               => [ [ 'modules/other_module/settings.json' ], false ],
            'module whose prefix starts alike'  => [ [ 'modules/redcap_pro_extra/settings.json' ], false ],
            'not under modules/'                => [ [ 'redcap_pro/settings.json' ], false ],
            // GHSA-3jmf-2fcm-qgj6: names that only become modules/redcap_pro/ when the zip is extracted
            'double slash'                      => [ [ 'modules//redcap_pro/settings.json' ], true ],
            'dot segment'                       => [ [ 'modules/./redcap_pro/settings.json' ], true ],
            'dot-dot segment'                   => [ [ 'modules/x/../redcap_pro/settings.json' ], true ],
            'dot-dot after another module'      => [ [ 'modules/other_module/../redcap_pro/settings.json' ], true ],
            'several slashes and dots'          => [ [ './/modules/.//redcap_pro//settings.json' ], true ],
            'other module with odd path'        => [ [ 'modules//other_module/settings.json' ], false ],
        ];
    }

    public function testFileThatIsNotAZipIsNotASettingsImport()
    {
        $this->zipPath = tempnam(sys_get_temp_dir(), 'rcpro_unit_');
        file_put_contents($this->zipPath, 'modules/redcap_pro/settings.json');
        $_SERVER['SCRIPT_NAME'] = self::IMPORT_SCRIPT;
        $_FILES['file']         = [ 'tmp_name' => $this->zipPath ];

        $this->assertFalse($this->isSettingsImportForThisModule());
    }

    public function testUploadToAnotherScriptIsNotASettingsImport()
    {
        $_SERVER['SCRIPT_NAME'] = '/redcap_v17.6.7/ExternalModules/manager/ajax/save-settings.php';
        $_FILES['file']         = [ 'tmp_name' => $this->createZip([ 'modules/redcap_pro/settings.json' ]) ];

        $this->assertFalse($this->isSettingsImportForThisModule());
    }

    public function testImportRequestWithoutAFileIsNotASettingsImport()
    {
        $_SERVER['SCRIPT_NAME'] = self::IMPORT_SCRIPT;

        $this->assertFalse($this->isSettingsImportForThisModule());
    }

    private function isSettingsImportForThisModule() : bool
    {
        $method = new \ReflectionMethod(REDCapPRO::class, 'isSettingsImportForThisModule');
        $method->setAccessible(true);
        return $method->invoke($this->module);
    }

    /**
     * @param string[] $entries names of the files in the zip
     */
    private function createZip(array $entries) : string
    {
        $this->zipPath = tempnam(sys_get_temp_dir(), 'rcpro_unit_');
        $zip           = new \ZipArchive();
        $this->assertTrue($zip->open($this->zipPath, \ZipArchive::OVERWRITE));
        foreach ( $entries as $entry ) {
            $zip->addFromString($entry, '{}');
        }
        $zip->close();
        return $this->zipPath;
    }
}
