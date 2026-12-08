<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * How ProjectSettings and Recaptcha turn the stored system and project settings into the
 * values the module works with: defaults, project overrides and feature switches.
 */
class ProjectSettingsTest extends RedcapProTestCase
{
    private ProjectSettings $settings;
    private int $pid;
    private array $enableDataBackup = [];
    private $apiEnabledBackup;

    public function setUp() : void
    {
        parent::setUp();
        $this->settings = new ProjectSettings($this->module);
        $this->pid      = $this->createRedcapProject();
        foreach ( [ 'projectEnabledOverrides', 'projectEnabledDefaults' ] as $property ) {
            $this->enableDataBackup[$property] = (new \ReflectionProperty(\ExternalModules\ExternalModules::class, $property))->getValue();
        }
        $this->apiEnabledBackup = $GLOBALS['api_enabled'] ?? null;
    }

    public function tearDown() : void
    {
        foreach ( $this->enableDataBackup as $property => $value ) {
            $this->setExternalModulesProperty($property, $value);
        }
        $GLOBALS['api_enabled'] = $this->apiEnabledBackup;
        parent::tearDown();
    }

    private function setSystemSettings(array $settings) : void
    {
        foreach ( $settings as $key => $value ) {
            $this->module->setSystemSetting($key, $value);
        }
    }

    private function setProjectSettings(array $settings) : void
    {
        foreach ( $settings as $key => $value ) {
            $this->module->setProjectSetting($key, $value, $this->pid);
        }
    }

    // --- Timeout ---

    /**
     * @dataProvider timeoutProvider
     */
    public function testTimeoutMinutes(array $system, array $project, bool $inProject, float $expected)
    {
        $this->setSystemSettings($system);
        $this->setProjectSettings($project);
        if ( $inProject ) {
            $this->setProjectContext($this->pid);
        }

        $this->assertEquals($expected, $this->settings->getTimeoutMinutes());
    }

    public function timeoutProvider() : array
    {
        $override = [ 'allow-project-timeout-time-override' => true ];
        return [
            'nothing set'                                      => [ [], [], true, 5 ],
            'system timeout'                                   => [ [ 'timeout-time' => '10' ], [], false, 10 ],
            'fractional system timeout'                        => [ [ 'timeout-time' => '2.5' ], [], false, 2.5 ],
            'zero system timeout falls back to 5'              => [ [ 'timeout-time' => '0' ], [], false, 5 ],
            'negative system timeout falls back to 5'          => [ [ 'timeout-time' => '-3' ], [], false, 5 ],
            'non-numeric system timeout falls back to 5'       => [ [ 'timeout-time' => 'abc' ], [], false, 5 ],
            'project timeout without override'                 => [ [ 'timeout-time' => '10', 'timeout-time-maximum' => '30' ], [ 'timeout-time' => '20' ], true, 10 ],
            'project timeout within the maximum'               => [ [ 'timeout-time' => '10', 'timeout-time-maximum' => '30' ] + $override, [ 'timeout-time' => '20' ], true, 20 ],
            'project timeout below the system timeout'         => [ [ 'timeout-time' => '10', 'timeout-time-maximum' => '30' ] + $override, [ 'timeout-time' => '2' ], true, 2 ],
            'project timeout capped at the maximum'            => [ [ 'timeout-time' => '10', 'timeout-time-maximum' => '30' ] + $override, [ 'timeout-time' => '45' ], true, 30 ],
            'project timeout equal to the maximum'             => [ [ 'timeout-time' => '10', 'timeout-time-maximum' => '30' ] + $override, [ 'timeout-time' => '30' ], true, 30 ],
            'without a maximum the system timeout is the cap'  => [ [ 'timeout-time' => '10' ] + $override, [ 'timeout-time' => '20' ], true, 10 ],
            'without system values the default 5 is the cap'   => [ $override, [ 'timeout-time' => '20' ], true, 5 ],
            'zero project timeout uses the system timeout'     => [ [ 'timeout-time' => '10', 'timeout-time-maximum' => '30' ] + $override, [ 'timeout-time' => '0' ], true, 10 ],
            'unset project timeout uses the system timeout'    => [ [ 'timeout-time' => '10', 'timeout-time-maximum' => '30' ] + $override, [], true, 10 ],
            'invalid maximum is replaced by the system value'  => [ [ 'timeout-time' => '10', 'timeout-time-maximum' => '-1' ] + $override, [ 'timeout-time' => '20' ], true, 10 ],
            'project values are ignored outside a project'     => [ [ 'timeout-time' => '10', 'timeout-time-maximum' => '30' ] + $override, [ 'timeout-time' => '20' ], false, 10 ],
        ];
    }

    public function testMaximumTimeoutDefaultsToTheSystemTimeout()
    {
        $this->assertEquals(5, $this->settings->getMaximumTimeoutMinutes());

        $this->module->setSystemSetting('timeout-time', '12');
        $this->assertEquals(12, $this->settings->getMaximumTimeoutMinutes());

        $this->module->setSystemSetting('timeout-time-maximum', '40');
        $this->assertEquals(40, $this->settings->getMaximumTimeoutMinutes());
    }

    public function testProjectTimeoutFallsBackToTheSystemTimeout()
    {
        $this->module->setSystemSetting('timeout-time', '12');
        $this->assertEquals(12, $this->settings->getProjectTimeoutMinutes($this->pid));

        $this->module->setProjectSetting('timeout-time', '25', $this->pid);
        $this->assertEquals(25, $this->settings->getProjectTimeoutMinutes($this->pid));
    }

    /**
     * @dataProvider warningProvider
     */
    public function testTimeoutWarningMinutes(array $system, $expected)
    {
        $this->setSystemSettings($system);

        $this->assertSame($expected, $this->settings->getTimeoutWarningMinutes());
    }

    public function warningProvider() : array
    {
        return [
            'default of 1 minute'                          => [ [], 1 ],
            'zero uses the default'                        => [ [ 'warning-time' => '0' ], 1 ],
            'non-numeric uses the default'                 => [ [ 'warning-time' => 'abc' ], 1 ],
            'stored value is returned as stored'           => [ [ 'warning-time' => '2' ], '2' ],
            'just below the timeout'                       => [ [ 'warning-time' => '4.9' ], '4.9' ],
            'equal to the timeout: 30 seconds before'      => [ [ 'warning-time' => '5' ], 4.5 ],
            'above the timeout: 30 seconds before'         => [ [ 'warning-time' => '10' ], 4.5 ],
            'default warning with a 1 minute timeout'      => [ [ 'timeout-time' => '1' ], 0.5 ],
            'follows a longer timeout'                     => [ [ 'warning-time' => '10', 'timeout-time' => '20' ], '10' ],
            // validateSettings() rejects negative warning times, so this only happens with settings saved some other way
            'negative value is not replaced'               => [ [ 'warning-time' => '-3' ], '-3' ],
            // A timeout under half a minute leaves no room for the warning; the result is negative
            'timeout shorter than 30 seconds'              => [ [ 'timeout-time' => '0.4' ], 0.4 - 0.5 ],
        ];
    }

    public function testTimeoutWarningUsesTheProjectTimeout()
    {
        $this->setSystemSettings([ 'timeout-time' => '5', 'timeout-time-maximum' => '30', 'allow-project-timeout-time-override' => true, 'warning-time' => '10' ]);
        $this->module->setProjectSetting('timeout-time', '20', $this->pid);
        $this->setProjectContext($this->pid);

        $this->assertSame('10', $this->settings->getTimeoutWarningMinutes());
    }

    // --- Passwords and lockouts ---

    /**
     * @dataProvider numericDefaultProvider
     */
    public function testNumericSettingsFallBackToTheirDefault(string $method, string $key, $stored, $expected)
    {
        if ( $stored !== null ) {
            $this->module->setSystemSetting($key, $stored);
        }

        $this->assertSame($expected, $this->settings->$method());
    }

    public function numericDefaultProvider() : array
    {
        $cases = [];
        foreach ( [
            'password length' => [ 'getPasswordLength', 'password-length', 8, '12' ],
            'login attempts'  => [ 'getLoginAttempts', 'login-attempts', 3, '5' ],
            'lockout seconds' => [ 'getLockoutDurationSeconds', 'lockout-seconds', 300, '60' ],
        ] as $name => [ $method, $key, $default, $example ] ) {
            $cases["{$name}: not set"]       = [ $method, $key, null, $default ];
            $cases["{$name}: blank"]         = [ $method, $key, '', $default ];
            $cases["{$name}: non-numeric"]   = [ $method, $key, 'abc', $default ];
            // The stored value comes back unchanged (a string), not converted to a number
            $cases["{$name}: set"]           = [ $method, $key, $example, $example ];
        }
        $cases['password length: 0']      = [ 'getPasswordLength', 'password-length', '0', 8 ];
        $cases['login attempts: 0']       = [ 'getLoginAttempts', 'login-attempts', '0', 3 ];
        // validateSettings() does not allow these, so they are not clamped here
        $cases['password length below 8'] = [ 'getPasswordLength', 'password-length', '5', '5' ];
        return $cases;
    }

    public function testLockoutOfZeroSecondsIsKept()
    {
        $this->markTestIncomplete(
            'Module bug: validateSettings() accepts a lockout of 0 seconds ("The minimum lockout duration is 0 seconds."), '
            . 'but getLockoutDurationSeconds() treats "0" as unset and returns the default 300 '
            . '(src/classes/ProjectSettings.php:86-94).'
        );

        $this->module->setSystemSetting('lockout-seconds', '0');

        $this->assertEquals(0, $this->settings->getLockoutDurationSeconds());
    }

    // --- E-mail and language files ---

    public function testEmailFromAddress()
    {
        $this->assertSame('noreply@REDCapPRO.com', $this->settings->getEmailFromAddress());

        $this->module->setSystemSetting('email-from-address', 'study-team@example.org');
        $this->assertSame('study-team@example.org', $this->settings->getEmailFromAddress());

        $this->module->setSystemSetting('email-from-address', '"Study" <study-team@example.org>');
        $this->assertSame('&quot;Study&quot; &lt;study-team@example.org&gt;', $this->settings->getEmailFromAddress());
    }

    public function testLanguageFilesAreTheIniFilesOfTheModule()
    {
        $files = $this->settings->getLanguageFiles();

        $this->assertSame([ 'Chinese', 'Deutsch', 'English', 'Español', 'Français' ], array_keys($files));
        foreach ( $files as $name => $path ) {
            $this->assertFileExists($path);
            $this->assertSame("{$name}.ini", basename($path));
        }
    }

    // --- Feature switches that need the system and the project setting ---

    /**
     * @dataProvider featureSwitchProvider
     */
    public function testFeatureIsOnOnlyWhenBothSettingsAreTrue(string $method, string $systemKey, string $projectKey, $system, $project, bool $expected)
    {
        if ( $system !== null ) {
            $this->module->setSystemSetting($systemKey, $system);
        }
        if ( $project !== null ) {
            $this->module->setProjectSetting($projectKey, $project, $this->pid);
        }

        $this->assertSame($expected, $this->settings->$method($this->pid));
    }

    public function featureSwitchProvider() : array
    {
        $features = [
            'MFA'                  => [ 'mfaEnabled', 'mfa-system', 'mfa' ],
            'authenticator app'    => [ 'mfaAuthenticatorAppEnabled', 'mfa-authenticator-app-system', 'mfa-authenticator-app' ],
            'self-registration'    => [ 'shouldAllowSelfRegistration', 'allow-self-registration-system', 'allow-self-registration' ],
            'auto-enroll'          => [ 'shouldEnrollUponRegistration', 'allow-auto-enroll-upon-self-registration-system', 'auto-enroll-upon-self-registration' ],
        ];
        $cases = [];
        foreach ( $features as $name => [ $method, $systemKey, $projectKey ] ) {
            foreach ( $this->switchValues() as $systemName => $system ) {
                foreach ( $this->switchValues() as $projectName => $project ) {
                    $cases["{$name}: system {$systemName}, project {$projectName}"] =
                        [ $method, $systemKey, $projectKey, $system, $project, $system === true && $project === true ];
                }
            }
        }
        return $cases;
    }

    /**
     * Only boolean true counts as on: the framework stores checkboxes as booleans.
     */
    private function switchValues() : array
    {
        return [ 'true' => true, 'false' => false, 'unset' => null, '"1"' => '1', '1' => 1, '"true"' => 'true' ];
    }

    /**
     * @dataProvider emailLoginProvider
     */
    public function testEmailLoginsAreAllowedUnlessPreventedAtEitherLevel($system, $project, bool $expected)
    {
        if ( $system !== null ) {
            $this->module->setSystemSetting('prevent-email-login-system', $system);
        }
        if ( $project !== null ) {
            $this->module->setProjectSetting('prevent-email-login', $project, $this->pid);
        }

        $this->assertSame($expected, $this->settings->emailLoginsAllowed($this->pid));
    }

    public function emailLoginProvider() : array
    {
        $cases = [];
        foreach ( $this->switchValues() as $systemName => $system ) {
            foreach ( $this->switchValues() as $projectName => $project ) {
                $cases["system {$systemName}, project {$projectName}"] = [ $system, $project, !($system === true || $project === true) ];
            }
        }
        return $cases;
    }

    public function testFeatureSwitchesOfOneProjectDoNotAffectAnother()
    {
        $otherPid = $this->createRedcapProject();
        $this->setSystemSettings([ 'mfa-system' => true, 'allow-self-registration-system' => true, 'prevent-email-login-system' => false ]);
        $this->setProjectSettings([ 'mfa' => true, 'allow-self-registration' => true, 'prevent-email-login' => true ]);

        $this->assertTrue($this->settings->mfaEnabled($this->pid));
        $this->assertFalse($this->settings->mfaEnabled($otherPid));
        $this->assertTrue($this->settings->shouldAllowSelfRegistration($this->pid));
        $this->assertFalse($this->settings->shouldAllowSelfRegistration($otherPid));
        $this->assertFalse($this->settings->emailLoginsAllowed($this->pid));
        $this->assertTrue($this->settings->emailLoginsAllowed($otherPid));
    }

    public function testAuthenticatorAppSwitchDoesNotDependOnMfa()
    {
        // Callers check mfaEnabled() first; the authenticator app switch is independent of it
        $this->setSystemSettings([ 'mfa-authenticator-app-system' => true ]);
        $this->setProjectSettings([ 'mfa-authenticator-app' => true ]);

        $this->assertFalse($this->settings->mfaEnabled($this->pid));
        $this->assertTrue($this->settings->mfaAuthenticatorAppEnabled($this->pid));
    }

    public function testAutoEnrollNotificationEmail()
    {
        $this->assertSame('', $this->settings->getAutoEnrollNotificationEmail($this->pid));

        $this->module->setProjectSetting('auto-enroll-notification-email', 'coordinator@example.org', $this->pid);

        $this->assertSame('coordinator@example.org', $this->settings->getAutoEnrollNotificationEmail($this->pid));
        $this->assertSame('', $this->settings->getAutoEnrollNotificationEmail($this->createRedcapProject()));
    }

    // --- API ---

    /**
     * @dataProvider apiProvider
     */
    public function testApiNeedsBothSettingsTheModuleAndRedcapsApi($system, $project, bool $moduleEnabled, $redcapApi, bool $expected)
    {
        if ( $system !== null ) {
            $this->module->setSystemSetting('api-enabled-system', $system);
        }
        if ( $project !== null ) {
            $this->module->setProjectSetting('api', $project, $this->pid);
        }
        $this->setExternalModulesProperty('projectEnabledDefaults', []);
        $this->setExternalModulesProperty('projectEnabledOverrides', $moduleEnabled ? [ $this->pid => [ $this->module->PREFIX => true ] ] : []);
        $GLOBALS['api_enabled'] = $redcapApi;

        $this->assertSame($expected, $this->settings->apiEnabled($this->pid));
    }

    public function apiProvider() : array
    {
        return [
            'everything on'                        => [ true, true, true, '1', true ],
            'system setting off'                   => [ false, true, true, '1', false ],
            'system setting unset'                 => [ null, true, true, '1', false ],
            'project setting off'                  => [ true, false, true, '1', false ],
            'project setting unset'                => [ true, null, true, '1', false ],
            'project setting "1"'                  => [ true, '1', true, '1', false ],
            'module not enabled in the project'    => [ true, true, false, '1', false ],
            'REDCap API disabled'                  => [ true, true, true, '0', false ],
            'REDCap API setting missing'           => [ true, true, true, null, false ],
            'everything off'                       => [ false, false, false, '0', false ],
        ];
    }

    // --- reCAPTCHA ---

    public function testRecaptchaIsOffWithoutASiteKey()
    {
        $this->module->setSystemSetting('recaptcha-secret-key', 'secret');
        $recaptcha = new Recaptcha($this->module);

        $this->assertFalse($recaptcha->isEnabled());
        $this->assertSame('', $recaptcha->getSiteKey());
    }

    public function testRecaptchaWhitespaceOnlySiteKeyCountsAsMissing()
    {
        $this->module->setSystemSetting('recaptcha-site-key', "  \t");

        $this->assertFalse((new Recaptcha($this->module))->isEnabled());
    }

    public function testLegacyRecaptcha()
    {
        $this->setSystemSettings([ 'recaptcha-site-key' => ' site-key ', 'recaptcha-secret-key' => 'secret' ]);
        $recaptcha = new Recaptcha($this->module);

        $this->assertTrue($recaptcha->isEnabled());
        $this->assertSame('site-key', $recaptcha->getSiteKey());
        $this->assertFalse($recaptcha->usesEnterprise());
        $this->assertSame('https://www.google.com/recaptcha/api.js', $recaptcha->getScriptUrl());
    }

    public function testRecaptchaEnterpriseNeedsProjectIdAndApiKey()
    {
        $this->setSystemSettings([ 'recaptcha-site-key' => 'site-key', 'recaptcha-project-id' => 'project' ]);
        $this->assertFalse((new Recaptcha($this->module))->usesEnterprise());

        $this->setSystemSettings([ 'recaptcha-project-id' => null, 'recaptcha-api-key' => 'key' ]);
        $this->assertFalse((new Recaptcha($this->module))->usesEnterprise());

        $this->setSystemSettings([ 'recaptcha-project-id' => 'project', 'recaptcha-api-key' => 'key', 'recaptcha-secret-key' => 'secret' ]);
        $recaptcha = new Recaptcha($this->module);
        $this->assertTrue($recaptcha->usesEnterprise());
        $this->assertSame('https://www.google.com/recaptcha/enterprise.js', $recaptcha->getScriptUrl());
    }

    /**
     * @dataProvider recaptchaThresholdProvider
     */
    public function testRecaptchaScoreThreshold($stored, float $expected)
    {
        if ( $stored !== null ) {
            $this->module->setSystemSetting('recaptcha-score-threshold', $stored);
        }
        $threshold = new \ReflectionProperty(Recaptcha::class, 'threshold');
        $threshold->setAccessible(true);

        $this->assertSame($expected, $threshold->getValue(new Recaptcha($this->module)));
    }

    public function recaptchaThresholdProvider() : array
    {
        return [
            'default'      => [ null, 0.5 ],
            'blank'        => [ '', 0.5 ],
            'non-numeric'  => [ 'abc', 0.5 ],
            'zero'         => [ '0', 0.0 ],
            'one'          => [ '1', 1.0 ],
            'fraction'     => [ '0.7', 0.7 ],
        ];
    }
}
