<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * Languages: the built-in INI files, custom system languages (repeatable "add-language"
 * system setting with an uploaded INI file), custom project languages, which language a
 * request gets, and loading a language's strings into REDCap's $lang.
 *
 * Language captures the project ID when it is constructed, so every test sets the
 * project context (or not) before creating it. Methods that store the choice in a
 * cookie (storeLanguageChoice, handle*LanguageChangeRequest) are left to the e2e suite.
 */
class LanguageTest extends RedcapProTestCase
{
    private const BUILT_IN = [ 'Chinese', 'Deutsch', 'English', 'Español', 'Français' ];

    private array $cookieBackup = [];
    private array $langBackup = [];

    public function setUp() : void
    {
        parent::setUp();
        $this->cookieBackup = $_COOKIE;
        $_COOKIE            = [];
        $this->langBackup   = $GLOBALS['lang'];
    }

    public function tearDown() : void
    {
        $GLOBALS['lang'] = $this->langBackup;
        $_COOKIE         = $this->cookieBackup;
        parent::tearDown();
    }

    private function projectLanguage() : Language
    {
        $pid = $this->createRedcapProject();
        $this->setProjectContext($pid);
        return new Language($this->module);
    }

    /**
     * Configure custom system languages the way the system settings page stores them.
     *
     * @param array<int, array{code: string, strings?: string, direction?: string, active?: bool}> $languages
     */
    private function addCustomSystemLanguages(array $languages) : void
    {
        $files = [];
        foreach ( $languages as $language ) {
            $files[] = isset($language['strings']) ? (string) $this->createEdoc($language['strings']) : null;
        }
        $this->storeSettingInDatabase('add-language', array_fill(0, count($languages), true));
        $this->storeSettingInDatabase('language-code', array_column($languages, 'code'));
        $this->storeSettingInDatabase('language-file', $files);
        $this->storeSettingInDatabase('language-direction', array_map(fn ($l) => $l['direction'] ?? 'ltr', $languages));
        $this->storeSettingInDatabase('language-active', array_map(fn ($l) => $l['active'] ?? true, $languages));
    }

    private function storedProjectLanguages(Language $language) : array
    {
        return json_decode($this->module->getProjectSetting('languages', $language->project_id) ?? '[]', true);
    }

    /**
     * The number of log rows of this module with one of these messages, written in this test or
     * before it (rows logged without REDCap-PRO's module token, so findLogs() cannot see them)
     */
    private function countLogRows(array $messages) : int
    {
        $moduleId     = \ExternalModules\ExternalModules::getIdForPrefix($this->module->PREFIX);
        $placeholders = implode(', ', array_fill(0, count($messages), '?'));
        $result       = $this->module->query(
            "SELECT COUNT(*) AS n FROM redcap_external_modules_log WHERE external_module_id = ? AND message IN ({$placeholders})",
            array_merge([ $moduleId ], $messages)
        );
        return (int) $result->fetch_assoc()['n'];
    }

    // --- Built-in languages ---

    public function testBuiltInLanguagesAreTheIniFilesOfTheModule()
    {
        $languages = (new Language($this->module))->getBuiltInLanguages(false);

        $this->assertSame(self::BUILT_IN, array_keys($languages));
        foreach ( $languages as $code => $path ) {
            $this->assertFileExists($path);
            $this->assertSame("{$code}.ini", basename($path));
        }
    }

    public function testEveryBuiltInLanguageDefinesTheSameStringsAsEnglish()
    {
        $language    = new Language($this->module);
        $englishKeys = array_keys($language->getLanguageStrings('English'));
        sort($englishKeys);

        $this->assertContains('login_title', $englishKeys);
        foreach ( self::BUILT_IN as $code ) {
            $keys = array_keys($language->getLanguageStrings($code));
            sort($keys);
            $this->assertSame($englishKeys, $keys, "{$code}.ini should define exactly the keys of English.ini");
        }
    }

    public function testEnglishStringsAreGroupedBySection()
    {
        // The project language editor shows the English strings section by section
        $language = new Language($this->module);

        $sections = $language->getEnglishStrings();

        $this->assertSame('Login', $sections['Participant Facing - Login']['login_title']);
        $this->assertSame($language->getLanguageStrings('English'), array_merge(...array_values($sections)));
    }

    public function testStringsOfABuiltInLanguageAreReadFromItsFile()
    {
        $language = new Language($this->module);

        $this->assertSame('Login', $language->getLanguageStrings('English')['login_title']);
        $this->assertSame('Anmeldung', $language->getLanguageStrings('Deutsch')['login_title']);
        $this->assertSame([], $language->getLanguageStrings('Klingon'));
    }

    public function testOutsideAProjectAllLanguagesAreTheBuiltInOnes()
    {
        $language = new Language($this->module);

        $this->assertSame($language->getBuiltInLanguages(), $language->getLanguages(true));
        $this->assertSame($language->getBuiltInLanguages(), $language->getLanguages(false));
    }

    // --- System context: which language a request gets ---

    /**
     * @dataProvider systemLanguageProvider
     */
    public function testCurrentSystemLanguage(?string $systemDefault, ?string $requested, ?string $cookie, string $expected)
    {
        if ( $systemDefault !== null ) {
            $this->module->setSystemSetting('reserved-language-system', $systemDefault);
        }
        if ( $requested !== null ) {
            $_GET['language'] = $requested;
        }
        if ( $cookie !== null ) {
            $_COOKIE['REDCapPRO_language'] = $cookie;
        }
        $language = new Language($this->module);

        $this->assertSame($expected, $language->getCurrentLanguage());
        $this->assertSame($expected, $language->getCurrentLanguageSystem());
    }

    public function systemLanguageProvider() : array
    {
        return [
            'English by default'                    => [ null, null, null, 'English' ],
            'system default'                        => [ 'Deutsch', null, null, 'Deutsch' ],
            'unknown system default'                => [ 'Klingon', null, null, 'English' ],
            'cookie'                                => [ 'Deutsch', null, 'Chinese', 'Chinese' ],
            'unknown language in the cookie'        => [ 'Deutsch', null, 'Klingon', 'Deutsch' ],
            'request'                               => [ null, 'Español', null, 'Español' ],
            'url-encoded request'                   => [ null, rawurlencode('Français'), null, 'Français' ],
            'request wins over the cookie'          => [ null, 'Español', 'Chinese', 'Español' ],
            'unknown request falls back to cookie'  => [ null, 'Klingon', 'Chinese', 'Chinese' ],
            'language codes are case-sensitive'     => [ null, 'deutsch', null, 'English' ],
        ];
    }

    public function testProjectCookieIsIgnoredOutsideAProject()
    {
        $_COOKIE['REDCapPRO_language_1'] = 'Deutsch';

        $this->assertSame('English', (new Language($this->module))->getCurrentLanguage());
    }

    public function testWorkingOutTheSystemLanguageWritesNoLogRows()
    {
        // Issue #191: each lookup on a page without a project used to add a log row
        $messages = [
            'Using default system language: Deutsch',
            'Using saved system language: Chinese',
            'Using requested system language: Español',
        ];
        $before = $this->countLogRows($messages);
        $this->module->setSystemSetting('reserved-language-system', 'Deutsch');
        $language = new Language($this->module);

        $this->assertSame('Deutsch', $language->getCurrentLanguageSystem());
        $_COOKIE['REDCapPRO_language'] = 'Chinese';
        $this->assertSame('Chinese', $language->getCurrentLanguage());
        $_GET['language'] = 'Español';
        $this->assertSame('ltr', $language->getCurrentLanguageDirection());

        $this->assertSame($before, $this->countLogRows($messages));
    }

    // --- Loading strings ---

    public function testSelectingALanguageReplacesTheModulesStrings()
    {
        $language = new Language($this->module);

        $language->selectLanguage('Deutsch');
        $this->assertSame('Anmeldung', $this->module->tt('login_title'));

        $language->selectLanguage('English');
        $this->assertSame('Login', $this->module->tt('login_title'));
    }

    public function testSelectingASystemLanguageAppliesTheRequestedLanguageLast()
    {
        $this->module->setSystemSetting('reserved-language-system', 'Français');

        (new Language($this->module))->selectSystemLanguage('Deutsch');

        $this->assertSame('Anmeldung', $this->module->tt('login_title'));
    }

    public function testSelectingAnUnknownLanguageKeepsTheCurrentStrings()
    {
        $language = new Language($this->module);
        $language->selectLanguage('English');

        $language->selectLanguage('Klingon');

        $this->assertSame('Login', $this->module->tt('login_title'));
    }

    public function testSelectingAProjectLanguageOutsideAProjectIsAnError()
    {
        $this->expectException(REDCapProException::class);

        (new Language($this->module))->selectProjectLanguage('Deutsch', null);
    }

    // --- Custom system languages ---

    public function testActiveCustomSystemLanguageIsOfferedLikeABuiltInOne()
    {
        $this->addCustomSystemLanguages([
            [ 'code' => 'Klingon', 'strings' => "login_title = \"tlhIngan login\"\n", 'direction' => 'rtl' ],
            [ 'code' => 'Vulcan', 'strings' => "login_title = \"Vulcan login\"\n", 'active' => false ],
        ]);
        $language = new Language($this->module);

        $languages = $language->getBuiltInLanguages();
        $this->assertArrayHasKey('Klingon', $languages);
        $this->assertArrayNotHasKey('Vulcan', $languages);
        $this->assertArrayNotHasKey('Klingon', $language->getBuiltInLanguages(false));
        $this->assertSame([ 'login_title' => 'tlhIngan login' ], $language->getLanguageStrings('Klingon'));
        $this->assertSame([], $language->getLanguageStrings('Vulcan'));
    }

    public function testCodesOfAllCustomSystemLanguagesWhetherSwitchedOnOrNot()
    {
        $this->addCustomSystemLanguages([
            [ 'code' => 'Klingon', 'strings' => "login_title = \"x\"\n" ],
            [ 'code' => 'Vulcan', 'active' => false ],
            [ 'code' => '' ],
        ]);

        $this->assertSame([ 'Klingon', 'Vulcan' ], (new Language($this->module))->getCustomSystemLanguageCodes());
    }

    public function testCustomSystemLanguageWithoutAFileIsNotOffered()
    {
        $this->addCustomSystemLanguages([ [ 'code' => 'Klingon' ] ]);

        $this->assertArrayNotHasKey('Klingon', (new Language($this->module))->getBuiltInLanguages());
    }

    public function testCustomSystemLanguageCanBeSelected()
    {
        $this->addCustomSystemLanguages([ [ 'code' => 'Klingon', 'strings' => "login_title = \"tlhIngan login\"\n" ] ]);
        $this->module->setSystemSetting('reserved-language-system', 'Klingon');
        $language = new Language($this->module);

        $this->assertSame('Klingon', $language->getCurrentLanguage());
        $language->selectSystemLanguage('Klingon');
        $this->assertSame('tlhIngan login', $this->module->tt('login_title'));
    }

    public function testStringsMissingFromALanguageKeepTheirEarlierValue()
    {
        $this->addCustomSystemLanguages([ [ 'code' => 'Klingon', 'strings' => "login_title = \"tlhIngan login\"\nemail_inquiry_subject = \"\"\n" ] ]);
        $this->module->setSystemSetting('reserved-language-system', 'Deutsch');

        (new Language($this->module))->selectSystemLanguage('Klingon');

        $this->assertSame('tlhIngan login', $this->module->tt('login_title'));
        $german = (new Language($this->module))->getLanguageStrings('Deutsch');
        $this->assertSame($german['email_inquiry_subject'], $this->module->tt('email_inquiry_subject'), 'empty strings come from the system default');
        $this->assertSame($german['email_username_subject'], $this->module->tt('email_username_subject'), 'missing strings come from the system default');
    }

    /**
     * @dataProvider customDirectionProvider
     */
    public function testDirectionOfACustomSystemLanguage(string $stored, string $expected)
    {
        $this->addCustomSystemLanguages([ [ 'code' => 'Klingon', 'strings' => "login_title = \"x\"\n", 'direction' => $stored ] ]);
        $language = new Language($this->module);

        $this->assertSame($expected, $language->getCustomBuiltinLanguageDirection('Klingon'));
    }

    public function customDirectionProvider() : array
    {
        return [
            'right to left'   => [ 'rtl', 'rtl' ],
            'left to right'   => [ 'ltr', 'ltr' ],
            'invalid value'   => [ 'up', 'ltr' ],
        ];
    }

    public function testBuiltInLanguagesAreLeftToRight()
    {
        $language = new Language($this->module);

        $this->assertSame('ltr', $language->getCustomBuiltinLanguageDirection('English'));
        $this->assertSame('ltr', $language->getCurrentLanguageDirection());
    }

    public function testCustomSystemLanguagesAreOfferedAsSystemDefault()
    {
        $this->addCustomSystemLanguages([
            [ 'code' => 'Klingon', 'strings' => "login_title = \"x\"\n" ],
            // Inactive languages are offered too, although getDefaultSystemLanguage() would ignore them
            [ 'code' => 'Vulcan', 'active' => false ],
        ]);
        $settings = [
            [ 'key' => 'other-setting', 'choices' => [] ],
            [ 'key' => 'reserved-language-system', 'choices' => [ [ 'value' => 'English', 'name' => 'English' ] ] ],
        ];

        $result = $this->module->redcap_module_configuration_settings(null, $settings);

        $this->assertSame([], $result[0]['choices']);
        $this->assertSame(
            [ 'English', 'Klingon', 'Vulcan' ],
            array_column($result[1]['choices'], 'value')
        );
    }

    public function testProjectConfigurationSettingsAreNotChanged()
    {
        $this->addCustomSystemLanguages([ [ 'code' => 'Klingon', 'strings' => "login_title = \"x\"\n" ] ]);
        $settings = [ [ 'key' => 'reserved-language-system', 'choices' => [] ] ];

        $this->assertSame($settings, $this->module->redcap_module_configuration_settings(21, $settings));
    }

    // --- Project languages ---

    public function testBuiltInLanguagesAreInactiveInANewProject()
    {
        $languages = $this->projectLanguage()->getLanguages(false);

        $this->assertSame(self::BUILT_IN, array_keys($languages));
        foreach ( $languages as $code => $entry ) {
            $this->assertSame([ 'code' => $code, 'active' => false, 'built_in' => true ], $entry);
        }
    }

    public function testDefaultLanguageIsAlwaysAmongTheActiveLanguages()
    {
        $language = $this->projectLanguage();

        $this->assertSame([ 'English' ], array_keys($language->getLanguages(true)));

        $this->module->setProjectSetting('reserved-language-project', 'Deutsch', $language->project_id);
        $this->assertSame([ 'Deutsch' ], array_keys($language->getLanguages(true)));
    }

    public function testActivatingALanguage()
    {
        $language = $this->projectLanguage();

        $language->setLanguageActiveStatus('Deutsch', true);
        $this->assertSame([ 'Deutsch', 'English' ], array_keys($language->getLanguages(true)));

        $language->setLanguageActiveStatus('Deutsch', false);
        $this->assertSame([ 'English' ], array_keys($language->getLanguages(true)));
    }

    public function testLanguagesOfOneProjectDoNotAffectAnother()
    {
        $first = $this->projectLanguage();
        $first->setLanguageActiveStatus('Deutsch', true);

        $second = $this->projectLanguage();

        $this->assertSame([ 'English' ], array_keys($second->getLanguages(true)));
        $this->assertArrayHasKey('Deutsch', $first->getLanguages(true));
    }

    public function testBuiltInLanguageWhoseFileIsGoneIsDropped()
    {
        $language = $this->projectLanguage();
        $this->module->setProjectSetting('languages', json_encode([
            'Italiano' => [ 'code' => 'Italiano', 'active' => true, 'built_in' => true ],
        ]), $language->project_id);

        $this->assertArrayNotHasKey('Italiano', $language->getLanguages(false));
    }

    public function testDeterminingTheCurrentLanguageStoresTheBuiltInLanguages()
    {
        $language = $this->projectLanguage();

        $language->getCurrentLanguage();

        $this->assertSame(self::BUILT_IN, array_keys($this->storedProjectLanguages($language)));
    }

    /**
     * @dataProvider projectLanguageProvider
     */
    public function testCurrentProjectLanguage(array $active, ?string $projectDefault, ?string $requested, ?string $cookie, string $expected)
    {
        $language = $this->projectLanguage();
        foreach ( $active as $code ) {
            $language->setLanguageActiveStatus($code, true);
        }
        if ( $projectDefault !== null ) {
            $this->module->setProjectSetting('reserved-language-project', $projectDefault, $language->project_id);
        }
        if ( $requested !== null ) {
            $_GET['language'] = $requested;
        }
        if ( $cookie !== null ) {
            $_COOKIE['REDCapPRO_language_' . $language->project_id] = $cookie;
        }

        $this->assertSame($expected, $language->getCurrentLanguage());
    }

    public function projectLanguageProvider() : array
    {
        return [
            'English by default'                       => [ [], null, null, null, 'English' ],
            'project default'                          => [ [ 'Deutsch' ], 'Deutsch', null, null, 'Deutsch' ],
            'inactive project default is still used'   => [ [], 'Deutsch', null, null, 'Deutsch' ],
            'unknown project default'                  => [ [], 'Klingon', null, null, 'English' ],
            'requested active language'                => [ [ 'Deutsch' ], null, 'Deutsch', null, 'Deutsch' ],
            'requested inactive language is ignored'   => [ [ 'Deutsch' ], null, 'Français', null, 'English' ],
            'cookie of the project'                    => [ [ 'Deutsch' ], null, null, 'Deutsch', 'Deutsch' ],
            'cookie with an inactive language'         => [ [ 'Deutsch' ], null, null, 'Français', 'English' ],
            'request wins over the cookie'             => [ [ 'Deutsch', 'Español' ], null, 'Español', 'Deutsch', 'Español' ],
            'cookie wins over the project default'     => [ [ 'Deutsch', 'Español' ], 'Español', null, 'Deutsch', 'Deutsch' ],
        ];
    }

    public function testCookiesOfOtherProjectsAndTheSystemAreIgnoredInAProject()
    {
        $language = $this->projectLanguage();
        $language->setLanguageActiveStatus('Deutsch', true);
        $_COOKIE['REDCapPRO_language']                                   = 'Deutsch';
        $_COOKIE['REDCapPRO_language_' . ($language->project_id + 1)] = 'Deutsch';

        $this->assertSame('English', $language->getCurrentLanguage());
    }

    public function testProjectDefaultFallsBackToTheSystemDefault()
    {
        $this->module->setSystemSetting('reserved-language-system', 'Español');
        $language = $this->projectLanguage();

        $this->assertSame('Español', $language->getDefaultProjectLanguage($language->project_id));
        $this->assertSame('Español', $language->getCurrentLanguage());
    }

    public function testSelectingAProjectLanguageLayersItOverTheDefaults()
    {
        $language = $this->projectLanguage();
        $language->setLanguageStrings('Pirate', [ 'login_title' => 'Ahoy, log in', 'email_inquiry_subject' => '' ], null);
        $language->setLanguageActiveStatus('Pirate', true);
        $this->module->setProjectSetting('reserved-language-project', 'Deutsch', $language->project_id);

        $language->selectProjectLanguage('Pirate', $language->project_id);

        $this->assertSame('Ahoy, log in', $this->module->tt('login_title'));
        $this->assertSame('REDCapPRO Anfrage', $this->module->tt('email_inquiry_subject'), 'empty strings come from the project default');
    }

    // --- Custom project languages ---

    public function testNewCustomLanguageIsHiddenUntilActivated()
    {
        $language = $this->projectLanguage();

        $language->setLanguageStrings('Pirate', [ 'login_title' => 'Ahoy, log in' ], 'rtl');

        $this->assertSame([ 'code' => 'Pirate', 'direction' => 'rtl' ], $language->getLanguages(false)['Pirate']);
        $this->assertArrayNotHasKey('Pirate', $language->getLanguages(true));
        $this->assertSame([ 'login_title' => 'Ahoy, log in' ], $language->getLanguageStrings('Pirate'));

        $language->setLanguageActiveStatus('Pirate', true);
        $this->assertArrayHasKey('Pirate', $language->getLanguages(true));
    }

    public function testActiveCustomLanguageCanBeRequested()
    {
        $language = $this->projectLanguage();
        $language->setLanguageStrings('Pirate', [ 'login_title' => 'Ahoy, log in' ], 'rtl');
        $language->setLanguageActiveStatus('Pirate', true);
        $_GET['language'] = 'Pirate';

        $this->assertSame('Pirate', $language->getCurrentLanguage());
        $this->assertSame('rtl', $language->getCurrentLanguageDirection());
    }

    // GHSA-qj7g-f94m-53hx: older versions stored any direction they were sent
    public function testStoredDirectionOtherThanLtrOrRtlIsLeftToRight()
    {
        $language = $this->projectLanguage();
        $language->setLanguageStrings('Pirate', [ 'login_title' => 'Ahoy, log in' ], 'rtl');
        $language->setLanguageActiveStatus('Pirate', true);
        $stored = json_decode($this->module->getProjectSetting('languages'), true);
        $stored['Pirate']['direction'] = "ltr';alert(1);'";
        $this->module->setProjectSetting('languages', json_encode($stored));
        $_GET['language'] = 'Pirate';

        $this->assertSame('Pirate', $language->getCurrentLanguage());
        $this->assertSame('ltr', $language->getCurrentLanguageDirection());
    }

    public function testDirectionIsStoredAsLtrOrRtlOnly()
    {
        $language = $this->projectLanguage();
        $language->setLanguageStrings('Pirate', [ 'login_title' => 'Ahoy' ], '"><b>x</b>');

        $this->assertSame('ltr', $language->getLanguages(false)['Pirate']['direction']);
    }

    public function testCustomLanguageWithoutADirectionIsLeftToRight()
    {
        $language = $this->projectLanguage();
        $language->setLanguageStrings('Pirate', [ 'login_title' => 'Ahoy, log in' ], null);
        $language->setLanguageActiveStatus('Pirate', true);
        $_GET['language'] = 'Pirate';

        $this->assertSame('ltr', $language->getCurrentLanguageDirection());
    }

    public function testUpdatingACustomLanguageKeepsItsDirectionAndStatus()
    {
        $language = $this->projectLanguage();
        $language->setLanguageStrings('Pirate', [ 'login_title' => 'Ahoy' ], 'rtl');
        $language->setLanguageActiveStatus('Pirate', true);

        $language->setLanguageStrings('Pirate', [ 'login_title' => 'Ahoy, log in', 'logout' => 'Abandon ship' ], null);

        $this->assertSame([ 'login_title' => 'Ahoy, log in', 'logout' => 'Abandon ship' ], $language->getLanguageStrings('Pirate'));
        $this->assertSame([ 'code' => 'Pirate', 'direction' => 'rtl', 'active' => true ], $language->getLanguages(false)['Pirate']);
    }

    public function testDeletingACustomLanguage()
    {
        $language = $this->projectLanguage();
        $language->setLanguageStrings('Pirate', [ 'login_title' => 'Ahoy, log in' ], 'rtl');
        $language->setLanguageActiveStatus('Pirate', true);

        $language->deleteLanguage('Pirate');

        $this->assertArrayNotHasKey('Pirate', $language->getLanguages(false));
        $this->assertArrayNotHasKey('Pirate', $this->storedProjectLanguages($language));
        $this->assertSame([], $language->getLanguageStrings('Pirate'));
        $this->assertSame(self::BUILT_IN, array_keys($language->getLanguages(false)));
    }

    public function testDeletingTheDefaultLanguageClearsTheProjectDefault()
    {
        // Issue #122: the default used to keep pointing to the deleted language
        $language = $this->projectLanguage();
        $pid      = (int) $_GET['pid'];
        $language->setLanguageStrings('Pirate', [ 'login_title' => 'Ahoy, log in' ], 'ltr');
        $language->setLanguageActiveStatus('Pirate', true);
        $this->module->setProjectSetting('reserved-language-project', 'Pirate', $pid);

        $language->deleteLanguage('Pirate');

        $this->assertNull($this->module->getProjectSetting('reserved-language-project', $pid));
        $this->assertSame('English', $language->getDefaultProjectLanguage($pid));
    }

    public function testDeletingAnotherLanguageKeepsTheProjectDefault()
    {
        $language = $this->projectLanguage();
        $pid      = (int) $_GET['pid'];
        $language->setLanguageStrings('Pirate', [ 'login_title' => 'Ahoy, log in' ], 'ltr');
        $language->setLanguageActiveStatus('Deutsch', true);
        $this->module->setProjectSetting('reserved-language-project', 'Deutsch', $pid);

        $language->deleteLanguage('Pirate');

        $this->assertSame('Deutsch', $this->module->getProjectSetting('reserved-language-project', $pid));
    }

    public function testBuiltInLanguageCannotBeDeleted()
    {
        $language = $this->projectLanguage();

        $this->expectExceptionMessage('Cannot delete built-in language: Deutsch');
        $language->deleteLanguage('Deutsch');
    }

    public function testUnknownLanguageCannotBeDeleted()
    {
        $language = $this->projectLanguage();

        $this->expectExceptionMessage('Language code not found: Pirate');
        $language->deleteLanguage('Pirate');
    }

    // --- Project and system languages with the same code (issue #189) ---

    public function testProjectLanguageWinsOverACustomSystemLanguageAddedLater()
    {
        $language = $this->projectLanguage();
        $language->setLanguageStrings('Klingon', [ 'login_title' => 'Project Klingon login' ], 'rtl');
        $language->setLanguageActiveStatus('Klingon', true);
        $this->addCustomSystemLanguages([ [ 'code' => 'Klingon', 'strings' => "login_title = \"System Klingon login\"\n", 'direction' => 'ltr' ] ]);
        $_GET['language'] = 'Klingon';

        $this->assertTrue($language->isProjectCustomLanguage('Klingon'));
        // The Settings page offers Edit and Delete for entries that are not built in
        $this->assertArrayNotHasKey('built_in', $language->getLanguages(false)['Klingon']);
        $this->assertSame([ 'login_title' => 'Project Klingon login' ], $language->getLanguageStrings('Klingon'));
        $this->assertSame('Klingon', $language->getCurrentLanguage());
        $this->assertSame('rtl', $language->getCurrentLanguageDirection());

        $language->selectProjectLanguage('Klingon', $language->project_id);
        $this->assertSame('Project Klingon login', $this->module->tt('login_title'));
    }

    public function testDeletingAProjectLanguageBringsBackTheSystemLanguageWithItsCode()
    {
        $language = $this->projectLanguage();
        $language->setLanguageStrings('Klingon', [ 'login_title' => 'Project Klingon login' ], 'rtl');
        $this->addCustomSystemLanguages([ [ 'code' => 'Klingon', 'strings' => "login_title = \"System Klingon login\"\n" ] ]);

        $language->deleteLanguage('Klingon');

        $this->assertFalse($language->isProjectCustomLanguage('Klingon'));
        $this->assertTrue($language->getLanguages(false)['Klingon']['built_in']);
        $this->assertSame([ 'login_title' => 'System Klingon login' ], $language->getLanguageStrings('Klingon'));
    }

    public function testSystemLanguageSwitchedOnInAProjectIsNotAProjectLanguage()
    {
        $this->addCustomSystemLanguages([ [ 'code' => 'Klingon', 'strings' => "login_title = \"System Klingon login\"\n" ] ]);
        $language = $this->projectLanguage();

        $language->setLanguageActiveStatus('Klingon', true);

        $this->assertTrue($this->storedProjectLanguages($language)['Klingon']['built_in']);
        $this->assertFalse($language->isProjectCustomLanguage('Klingon'));
        $this->assertSame([ 'login_title' => 'System Klingon login' ], $language->getLanguageStrings('Klingon'));
    }

    public function testLanguageFilesOfTheModuleWinOverAProjectEntryWithTheSameCode()
    {
        $language = $this->projectLanguage();
        $this->module->setProjectSetting('languages', json_encode([
            'Deutsch' => [ 'code' => 'Deutsch', 'active' => true ],
        ]), $language->project_id);
        $this->module->setProjectSetting(Language::LANGUAGE_PREFIX . 'Deutsch', json_encode([ 'login_title' => 'Not German' ]), $language->project_id);

        $this->assertFalse($language->isProjectCustomLanguage('Deutsch'));
        // The Settings page then offers neither Edit nor Delete for it
        $this->assertTrue($language->getLanguages(false)['Deutsch']['built_in']);
        $this->assertSame('Anmeldung', $language->getLanguageStrings('Deutsch')['login_title']);
    }

    public function testNoProjectLanguagesOutsideAProject()
    {
        $this->addCustomSystemLanguages([ [ 'code' => 'Klingon', 'strings' => "login_title = \"System Klingon login\"\n" ] ]);

        $this->assertFalse((new Language($this->module))->isProjectCustomLanguage('Klingon'));
    }

    public function testProjectLanguagesCannotBeChangedOutsideAProject()
    {
        $language = new Language($this->module);

        $language->setLanguageStrings('Pirate', [ 'login_title' => 'Ahoy' ], 'ltr');
        $language->setLanguageActiveStatus('Pirate', true);

        $this->assertNull($this->module->getSystemSetting('languages'));
        $this->assertNull($this->module->getSystemSetting(Language::LANGUAGE_PREFIX . 'Pirate'));
        $this->assertArrayNotHasKey('Pirate', $language->getLanguages(false));
    }
}
