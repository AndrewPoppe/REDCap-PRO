<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * The logo in the header of participant pages (UI::ShowParticipantHeader), outside a project:
 * the system logo when it is switched on and usable, otherwise the default REDCapPRO logo.
 */
class ParticipantHeaderTest extends RedcapProTestCase
{
    private const DEFAULT_LOGO = 'images/RCPro_Logo_Alternate.svg';

    private array $cookieBackup = [];

    public function setUp() : void
    {
        parent::setUp();
        $this->cookieBackup = $_COOKIE;
        $_COOKIE            = [];
        $this->module->setSystemSetting('allow-custom-logo-system', false);
    }

    public function tearDown() : void
    {
        $_COOKIE = $this->cookieBackup;
        parent::tearDown();
    }

    private function useSystemLogo(?string $docId, bool $enabled = true) : void
    {
        $this->module->setSystemSetting('system-header-logo-enabled', $enabled);
        $this->module->setSystemSetting('system-header-logo-file', $docId);
    }

    /**
     * The src of the header's logo image
     */
    private function logoSrc() : string
    {
        $ui = new UI($this->module);
        ob_start();
        try {
            $ui->ShowParticipantHeader('Login');
        } finally {
            $html = ob_get_clean();
        }
        $this->assertSame(1, preg_match('/<img id="rcpro-logo"[^>]*\ssrc="([^"]*)"/', $html, $match), 'The header has no logo image');
        return $match[1];
    }

    public function testUsableSystemLogoIsShownInline()
    {
        $this->useSystemLogo((string) $this->createEdoc('png bytes', 'logo.png', 'image/png'));

        $this->assertSame('data:image/png;base64,' . base64_encode('png bytes'), $this->logoSrc());
    }

    public function testDefaultLogoIsShownWithoutASystemLogo()
    {
        $this->useSystemLogo(null);

        $this->assertStringContainsString(self::DEFAULT_LOGO, $this->logoSrc());
    }

    public function testDefaultLogoIsShownWhileTheSystemLogoIsSwitchedOff()
    {
        $this->useSystemLogo((string) $this->createEdoc('png bytes', 'logo.png', 'image/png'), false);

        $this->assertStringContainsString(self::DEFAULT_LOGO, $this->logoSrc());
    }

    /**
     * A system logo saved before its type and size were checked (issue #193)
     *
     * @dataProvider unusableSystemLogoProvider
     */
    public function testUnusableSystemLogoFallsBackToTheDefaultLogo(string $contents, string $mimeType)
    {
        $this->useSystemLogo((string) $this->createEdoc($contents, 'logo', $mimeType));

        $src = $this->logoSrc();
        $this->assertStringContainsString(self::DEFAULT_LOGO, $src);
        $this->assertStringStartsNotWith('data:', $src);
    }

    public function unusableSystemLogoProvider() : array
    {
        return [
            'not an image'   => [ '%PDF-1.4', 'application/pdf' ],
            'over 2 MB'      => [ str_repeat('x', 2 * 1024 * 1024 + 1), 'image/png' ],
            'an empty file'  => [ '', 'image/png' ],
        ];
    }

    public function testSystemLogoThatDoesNotExistFallsBackToTheDefaultLogo()
    {
        $this->useSystemLogo('2147483646');

        $this->assertStringContainsString(self::DEFAULT_LOGO, $this->logoSrc());
    }
}
