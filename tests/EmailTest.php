<?php
namespace YaleREDCap\REDCapPRO;

require_once __DIR__ . '/RedcapProTestCase.php';

/**
 * E-mails the module sends to participants and staff. They are read back from REDCap's
 * outgoing e-mail log (rolled back with the test); every recipient is an @example.org address.
 *
 * Project context is only tested without a contact e-mail (pc-email): with one, the contact block
 * asks REDCap for the project title, which needs the PROJECT_ID constant.
 */
class EmailTest extends RedcapProTestCase
{
    private const DEFAULT_SENDER = 'noreply@REDCapPRO.com';

    private function onlyEmailTo(string $recipient) : array
    {
        $emails = $this->findSentEmails($recipient);
        $this->assertCount(1, $emails, "Expected exactly one e-mail to {$recipient}");
        return $emails[0];
    }

    /**
     * The href of the first link in an e-mail body that points to the given module page.
     */
    private function linkTo(string $page, string $html) : string
    {
        $this->assertSame(1, preg_match("/href='([^']*page=src%2F{$page}[^']*)'/", $html, $match), "No link to {$page}");
        return $match[1];
    }

    private function moduleUrl(string $page, ?int $pid = null) : string
    {
        return APP_URL_EXTMOD . "?prefix={$this->module->PREFIX}&page=src%2F{$page}" . ($pid ? "&pid={$pid}" : '') . '&NOAUTH';
    }

    private function setContactPerson(int $pid, string $name, string $phone) : void
    {
        $this->module->setProjectSetting('pc-name', $name, $pid);
        $this->module->setProjectSetting('pc-phone', $phone, $pid);
    }

    // ---------------------------------------------------------------- sender

    public function testEmailsComeFromTheDefaultSenderWhenNoneIsConfigured()
    {
        $participant = $this->createParticipant();

        $this->module->sendUsernameEmail($participant['email'], $participant['username']);

        $this->assertSame(self::DEFAULT_SENDER, $this->onlyEmailTo($participant['email'])['sender']);
    }

    public function testEmailsComeFromTheConfiguredSender()
    {
        $this->module->setSystemSetting('email-from-address', 'study.team@example.org');
        $participant = $this->createParticipant();

        $this->module->sendUsernameEmail($participant['email'], $participant['username']);
        $this->module->sendMfaTokenEmail($participant['email'], 123456);

        $this->assertSame([ 'study.team@example.org', 'study.team@example.org' ], array_column($this->findSentEmails($participant['email']), 'sender'));
    }

    // ---------------------------------------------------------------- new participant

    public function testNewParticipantEmailCarriesUsernameAndCreatePasswordLink()
    {
        $participant = $this->createParticipant(null, 'Ada', 'Lovelace');

        $this->module->sendNewParticipantEmail($participant['username'], $participant['email'], 'Ada', 'Lovelace');

        $email = $this->onlyEmailTo($participant['email']);
        $this->assertSame('REDCapPRO - Account Management', $email['email_subject']);
        $this->assertSame(self::DEFAULT_SENDER, $email['sender']);
        $this->assertStringContainsString('Hello Ada Lovelace,', $email['message_html']);
        $this->assertStringContainsString("<strong>{$participant['username']}</strong>", $email['message_html']);
        $token = $this->getLogParameter($participant['id'], 'token');
        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $token);
        $this->assertSame($this->moduleUrl('create-password') . "&t={$token}", $this->linkTo('create-password', $email['message_html']));
    }

    public function testNewParticipantLinkIsValidForTwentyFourHours()
    {
        $participant = $this->createParticipant();

        $this->module->sendNewParticipantEmail($participant['username'], $participant['email'], 'A', 'B');

        $this->assertEqualsWithDelta(time() + 24 * 3600, (int) $this->getLogParameter($participant['id'], 'token_ts'), 5);
        $this->assertSame('1', $this->getLogParameter($participant['id'], 'token_valid'));
    }

    public function testNewParticipantLinkCarriesTheSurveyHashToReturnTo()
    {
        $participant = $this->createParticipant();

        $this->module->sendNewParticipantEmail($participant['username'], $participant['email'], 'A', 'B', 'abc123HASH');

        $link = $this->linkTo('create-password', $this->onlyEmailTo($participant['email'])['message_html']);
        $this->assertStringEndsWith('&s=abc123HASH', $link);
    }

    public function testNewParticipantEmailFromAProjectLinksToThatProjectAndNamesTheContact()
    {
        $pid = $this->createRedcapProject();
        $this->setProjectContext($pid);
        $this->setContactPerson($pid, 'Dr. Unit', '555-0100');
        $participant = $this->createParticipant();

        $this->module->sendNewParticipantEmail($participant['username'], $participant['email'], 'A', 'B');

        $html  = $this->onlyEmailTo($participant['email'])['message_html'];
        $token = $this->getLogParameter($participant['id'], 'token');
        $this->assertSame($this->moduleUrl('create-password', $pid) . "&t={$token}", $this->linkTo('create-password', $html));
        $this->assertStringContainsString('<strong>Name: </strong>Dr. Unit', $html);
        $this->assertStringContainsString('<br><strong>Phone: </strong>555-0100', $html);
    }

    public function testEmailWithoutProjectContextHasNoContactBlock()
    {
        $participant = $this->createParticipant();

        $this->module->sendNewParticipantEmail($participant['username'], $participant['email'], 'A', 'B');

        $this->assertStringNotContainsString('<strong>Name: </strong>', $this->onlyEmailTo($participant['email'])['message_html']);
    }

    // ---------------------------------------------------------------- password reset

    public function testPasswordResetEmailCarriesUsernameResetLinkAndNewLinkRequest()
    {
        $participant = $this->createParticipant();

        $this->assertTrue($this->module->sendPasswordResetEmail($participant['id']));

        $email = $this->onlyEmailTo($participant['email']);
        // Same subject as the new-participant e-mail.
        $this->assertSame('REDCapPRO - Account Management', $email['email_subject']);
        $this->assertStringContainsString("<strong>{$participant['username']}</strong>", $email['message_html']);
        $token = $this->getLogParameter($participant['id'], 'token');
        $this->assertSame($this->moduleUrl('reset-password') . "&t={$token}", $this->linkTo('reset-password', $email['message_html']));
        $this->assertSame($this->moduleUrl('forgot-password'), $this->linkTo('forgot-password', $email['message_html']));
        $this->assertEqualsWithDelta(time() + 3600, (int) $this->getLogParameter($participant['id'], 'token_ts'), 5);
    }

    public function testPasswordResetReusesALinkThatIsStillValid()
    {
        $participant = $this->createParticipant();
        $this->module->sendNewParticipantEmail($participant['username'], $participant['email'], 'A', 'B');
        $firstToken = $this->getLogParameter($participant['id'], 'token');

        $this->module->sendPasswordResetEmail($participant['id']);

        $emails = $this->findSentEmails($participant['email']);
        $this->assertCount(2, $emails);
        $this->assertStringEndsWith("&t={$firstToken}", $this->linkTo('reset-password', $emails[1]['message_html']));
        // The longer validity of the first link is kept.
        $this->assertEqualsWithDelta(time() + 24 * 3600, (int) $this->getLogParameter($participant['id'], 'token_ts'), 5);
    }

    public function testPasswordResetFromTheControlCenterIsLoggedOnceAsSystemInitiated()
    {
        $this->actAs('rcpro_unit_admin', true);
        $participant = $this->createParticipant();

        $this->module->sendPasswordResetEmail($participant['id']);

        $logs = $this->findLogs('Password Reset Email - Sent', [ 'rcpro_participant_id', 'rcpro_username', 'rcpro_email', 'redcap_user', 'initiating_project_id' ]);
        $this->assertCount(1, $logs);
        $this->assertNull($logs[0]['project_id']);
        $this->assertEquals($participant['id'], $logs[0]['rcpro_participant_id']);
        $this->assertSame($participant['username'], $logs[0]['rcpro_username']);
        $this->assertSame($participant['email'], $logs[0]['rcpro_email']);
        $this->assertSame('rcpro_unit_admin', $logs[0]['redcap_user']);
        $this->assertSame('system', $logs[0]['initiating_project_id']);
    }

    public function testPasswordResetIsLoggedInEveryProjectTheParticipantIsEnrolledIn()
    {
        $this->actAs('rcpro_unit_staff');
        $participant = $this->createParticipant();
        $firstPid    = $this->createRedcapProject();
        $secondPid   = $this->createRedcapProject();
        $this->enrollParticipant($participant['id'], $secondPid);
        $this->enrollParticipant($participant['id'], $firstPid);

        $this->module->sendPasswordResetEmail($participant['id']);

        $logs = $this->findLogs('Password Reset Email - Sent', [ 'initiating_project_id' ]);
        $this->assertEqualsCanonicalizing([ $firstPid, $secondPid ], array_map('intval', array_column($logs, 'project_id')));
        $this->assertSame([ (string) $firstPid, (string) $firstPid ], array_column($logs, 'initiating_project_id'));
        $this->assertCount(1, $this->findSentEmails($participant['email']));
    }

    public function testSelfInitiatedPasswordResetNamesNoStaffMember()
    {
        $this->actAs('rcpro_unit_staff');
        $participant = $this->createParticipant();

        $this->module->sendPasswordResetEmail($participant['id'], true);

        $logs = $this->findLogs('Password Reset Email - Sent', [ 'redcap_user' ]);
        $this->assertCount(1, $logs);
        $this->assertNull($logs[0]['redcap_user']);
    }

    // ---------------------------------------------------------------- username, MFA, authenticator app

    public function testUsernameEmailContainsOnlyTheUsername()
    {
        $participant = $this->createParticipant();

        $this->assertTrue($this->module->sendUsernameEmail($participant['email'], $participant['username']));

        $email = $this->onlyEmailTo($participant['email']);
        $this->assertSame('REDCapPRO - Username', $email['email_subject']);
        $this->assertStringContainsString("<strong> {$participant['username']}</strong>", $email['message_html']);
        $this->assertStringNotContainsString('href=', $email['message_html']);
    }

    public function testMfaEmailContainsTheSecurityCode()
    {
        $participant = $this->createParticipant();

        $this->assertTrue($this->module->sendMfaTokenEmail($participant['email'], 482913));

        $email = $this->onlyEmailTo($participant['email']);
        $this->assertSame('REDCapPRO Security Code', $email['email_subject']);
        $this->assertStringContainsString('<strong> 482913</strong>', $email['message_html']);
    }

    public function testMfaEmailFromAProjectNamesTheContact()
    {
        $pid = $this->createRedcapProject();
        $this->setProjectContext($pid);
        $this->setContactPerson($pid, 'Dr. Unit', '555-0100');
        $participant = $this->createParticipant();

        $this->module->sendMfaTokenEmail($participant['email'], 482913);

        $this->assertStringContainsString('<strong>Name: </strong>Dr. Unit', $this->onlyEmailTo($participant['email'])['message_html']);
    }

    public function testAuthenticatorAppEmailLinksToTheAppInformationPage()
    {
        $participant = $this->createParticipant();

        $this->assertTrue($this->module->sendAuthenticatorAppInfoEmail($participant['id']));

        $email = $this->onlyEmailTo($participant['email']);
        $this->assertSame('REDCapPRO - Authenticator App Information', $email['email_subject']);
        $token = $this->getLogParameter($participant['id'], 'aa_mfa_token');
        $this->assertMatchesRegularExpression('/^[0-9a-f]{64}$/', $token);
        $this->assertSame($this->moduleUrl('authenticator-app-info') . "&t={$token}", $this->linkTo('authenticator-app-info', $email['message_html']));
    }

    // ---------------------------------------------------------------- staff-facing e-mails

    public function testEmailChangeNoticeGoesToTheNewAddressWithTheOldOneInCopy()
    {
        $old = 'old.' . bin2hex(random_bytes(6)) . '@example.org';
        $new = 'new.' . bin2hex(random_bytes(6)) . '@example.org';

        $this->module->sendEmailUpdateEmail('123-45-678', $new, $old);

        $email = $this->onlyEmailTo($new);
        $this->assertSame('REDCapPRO - Email Address Changed', $email['email_subject']);
        $this->assertSame($old, $email['email_cc']);
        $this->assertStringContainsString('<strong> 123-45-678</strong>', $email['message_html']);
        $this->assertStringContainsString("<strong>Old email:</strong> {$old}", $email['message_html']);
        $this->assertStringContainsString("<strong>New email:</strong> {$new}", $email['message_html']);
    }

    public function testChangingAParticipantsEmailAddressSendsTheChangeNotice()
    {
        $participant = $this->createParticipant();
        $new         = 'changed.' . bin2hex(random_bytes(6)) . '@example.org';

        (new ParticipantHelper($this->module))->changeEmailAddress($participant['id'], $new);

        $this->assertSame($participant['email'], $this->onlyEmailTo($new)['email_cc']);
        $this->assertSame($new, $this->getLogParameter($participant['id'], 'email'));
    }

    public function testAutoEnrollNotificationNamesTheProjectAndLinksToItsManagePage()
    {
        $pid = $this->createRedcapProject('Unit Auto Enroll Study');
        // REDCap's Project object (used for the title) needs at least the record ID field.
        $this->module->query(
            "INSERT INTO redcap_metadata (project_id, field_name, form_name, field_order, element_type, element_label)
             VALUES (?, 'record_id', 'form_1', 1, 'text', 'Record ID')",
            [ $pid ]
        );
        $this->setProjectContext($pid);
        $staff = 'notify.' . bin2hex(random_bytes(6)) . '@example.org';

        $this->module->sendAutoEnrollNotificationEmail($staff, $pid);

        $email = $this->onlyEmailTo($staff);
        $this->assertSame('REDCapPRO Auto-Enrollment', $email['email_subject']);
        $this->assertStringContainsString("<strong>Project ID</strong>: {$pid}", $email['message_html']);
        $this->assertStringContainsString('<strong>Project Title</strong>: Unit Auto Enroll Study', $email['message_html']);
        // The page path carries an upper-case PID; the link works because of the pid the framework adds.
        $this->assertStringContainsString("&pid={$pid}", $this->linkTo('manage', $email['message_html']));
    }

    // ---------------------------------------------------------------- contact links

    public function testEmailLinkPrefillsTheInquirySubject()
    {
        $this->assertSame(
            "<br><strong>Email:</strong> <a href='mailto:study@example.org?subject=REDCapPRO%20Inquiry&body='>study@example.org</a>",
            $this->module->createEmailLink('study@example.org', null)
        );
    }

    public function testEmailLinkOfALoggedInParticipantMentionsTheirUsername()
    {
        $_SESSION['REDCapPRO_loggedin'] = true;
        $_SESSION['REDCapPRO_username'] = '123-45-678';

        $link = $this->module->createEmailLink('study@example.org', 'Help & support');

        $this->assertStringContainsString('?subject=Help%20%26%20support&body=REDCapPRO%20Username%3A%20123-45-678%0A', $link);
    }

    // --- Emails asked for without logging in (GHSA-54q5-pv48-6vqh) ---

    public function testOnlyALimitedNumberOfReminderEmailsAreAllowedPerParticipant()
    {
        $p     = $this->createParticipant();
        $other = $this->createParticipant();
        $params = fn ($participant) => [ 'rcpro_participant_id' => $participant['id'], 'rcpro_username' => $participant['username'] ];

        for ( $i = 0; $i < REDCapPRO::REMINDER_EMAIL_LIMIT; $i++ ) {
            $this->assertTrue($this->module->logReminderEmailIfAllowed('Password Reset Email Sent', $params($p)), "email {$i}");
        }
        $this->assertFalse($this->module->logReminderEmailIfAllowed('Password Reset Email Sent', $params($p)));

        // Every allowed email is logged, even within the same second
        $this->assertCount(REDCapPRO::REMINDER_EMAIL_LIMIT, $this->findLogs('Password Reset Email Sent'));
        $refused = $this->findLogs('Email Not Sent - Limit Reached', [ 'rcpro_participant_id', 'email_type' ]);
        $this->assertCount(1, $refused);
        $this->assertEquals($p['id'], $refused[0]['rcpro_participant_id']);
        $this->assertSame('Password Reset Email Sent', $refused[0]['email_type']);

        // Counted per participant and per kind of email
        $this->assertTrue($this->module->logReminderEmailIfAllowed('Password Reset Email Sent', $params($other)));
        $this->assertTrue($this->module->logReminderEmailIfAllowed('Username Reminder Email Sent', $params($p)));
    }

    public function testReminderEmailsOlderThanThePeriodDoNotCount()
    {
        $p      = $this->createParticipant();
        $params = [ 'rcpro_participant_id' => $p['id'], 'rcpro_username' => $p['username'] ];
        for ( $i = 0; $i < REDCapPRO::REMINDER_EMAIL_LIMIT; $i++ ) {
            $this->module->logReminderEmailIfAllowed('Username Reminder Email Sent', $params);
        }
        $this->assertFalse($this->module->logReminderEmailIfAllowed('Username Reminder Email Sent', $params));

        $old = date('Y-m-d H:i:s', time() - REDCapPRO::REMINDER_EMAIL_PERIOD_SECONDS - 60);
        foreach ( $this->findLogs('Username Reminder Email Sent') as $row ) {
            $this->module->query('UPDATE redcap_external_modules_log SET timestamp = ? WHERE log_id = ?', [ $old, $row['log_id'] ]);
        }

        $this->assertTrue($this->module->logReminderEmailIfAllowed('Username Reminder Email Sent', $params));
    }
}
