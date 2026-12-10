<?php
namespace YaleREDCap\REDCapPRO;

class APIParticipantEnroll extends APIHandler
{
    public array $users = [];
    private bool $userValid = true;
    public bool $valid = true;
    public array $errorMessages = [];
    private array $emails = [];
    private array $usernames = [];
    private array $participantIds = [];
    private array $dags = [];
    public function __construct(REDCapPRO $module, array $payload)
    {
        // The payload is validated by contentsValid(), once the user is known to be allowed to use the API
        parent::__construct($module, $payload);
    }

    public function contentsValid() : bool
    {

        foreach ( $this->actionData as $key => $user ) {
            $this->userValid = true;

            $username = trim((string) ($user['username'] ?? ''));
            $this->checkUsername($username);
            $email = trim((string) ($user['email'] ?? ''));
            $this->checkEmail($email);

            if ( empty($username) && empty($email) ) {
                $this->errorMessages[] = "All users must have either a username or email address";
                $this->userValid       = false;
            }

            if ( !empty($username) && !empty($email) ) {
                $this->errorMessages[] = "Users must not have both a username or email address defined";
                $this->userValid       = false;
            }

            $participantHelper = new ParticipantHelper($this->module);
            if ( !empty($username) ) {
                $rcpro_participant_id = $participantHelper->getParticipantIdFromUsername($username);
                if ( $rcpro_participant_id === null ) {
                    $this->errorMessages[] = "Username is not associated with a REDCapPRO participant: $username";
                    $this->userValid       = false;
                    $this->valid           = false;
                    continue;
                }
                // Kept HTML-escaped as stored, like the addresses given in the payload (which
                // APIHandler escapes): the messages go back in the response as they are
                $email = (string) $participantHelper->getEmail($rcpro_participant_id);
            } else {
                $rcpro_participant_id = $participantHelper->getParticipantIdFromEmail($email);
                if ( $rcpro_participant_id === null ) {
                    $this->errorMessages[] = "Email is not associated with a REDCapPRO participant: $email";
                    $this->userValid       = false;
                    $this->valid           = false;
                    continue;
                }
                $username = $participantHelper->getUsername($rcpro_participant_id);
            }

            // The same participant, once by username and once by email
            if ( $this->userValid && in_array((int) $rcpro_participant_id, $this->participantIds, true) ) {
                $this->errorMessages[] = "Duplicate participant: $username";
                $this->userValid       = false;
            }
            $this->participantIds[] = (int) $rcpro_participant_id;

            $dag = DAG::parseDagId($user['dag'] ?? '');
            if ( $dag === null ) {
                $this->errorMessages[] = "Invalid DAG: " . (is_scalar($user['dag']) ? trim((string) $user['dag']) : gettype($user['dag']));
                $this->userValid       = false;
                $dag                   = 0;
            } else {
                $this->checkDag($dag);
            }
            $this->checkEnrollment((int) $rcpro_participant_id, $email);
            $this->checkActiveStatus((int) $rcpro_participant_id, $email);


            if ( !$this->userValid ) {
                $this->valid = false;
            } else {
                $this->users[] = [
                    'username'             => $username,
                    'email'                => $email,
                    'rcpro_participant_id' => $rcpro_participant_id,
                    'dag'                  => $dag === 0 ? '[No Assignment]' : $dag
                ];
            }
        }
        if ( empty($this->users) ) {
            $this->errorMessages[] = 'There were no valid users in the json payload';
            $this->valid           = false;
        }

        $this->errorMessages = array_values(array_unique($this->errorMessages));
        return $this->valid;
    }

    private function checkUsername(string $username) : void
    {
        if ( empty($username) ) {
            return;
        }
        $participantHelper = new ParticipantHelper($this->module);
        $participant       = $participantHelper->getParticipant($username);
        if ( $participant === null ) {
            $this->errorMessages[] = "Username is not associated with a REDCapPRO participant: $username";
            $this->userValid       = false;
        } elseif ( !$participantHelper->isParticipantActive($participant['log_id']) ) {
            $this->errorMessages[] = "Participant is not currently active in REDCapPRO: $username";
            $this->userValid       = false;
        } elseif ( in_array($username, $this->usernames, true) ) {
            $this->errorMessages[] = "Duplicate username: $username";
            $this->userValid       = false;
        }
        $this->usernames[] = $username;
    }

    private function checkEmail(string $email) : void
    {
        if ( empty($email) ) {
            return;
        }
        if ( !filter_var($email, FILTER_VALIDATE_EMAIL) ) {
            $this->errorMessages[] = "Invalid email address: $email";
            $this->userValid       = false;
        } elseif ( in_array(strtolower($email), $this->emails, true) ) {
            $this->errorMessages[] = "Duplicate email address: $email";
            $this->userValid       = false;
        }
        $this->emails[] = strtolower($email);
    }

    private function checkDag(int $dag) : void
    {
        $dagHelper  = new DAG($this->module);
        $this->dags       = $dagHelper->getProjectDags();
        $dagIds     = array_keys($this->dags);
        $userDag    = $dagHelper->getCurrentDag($this->user->getUsername(), $this->project->getProjectId());

        if ( !empty($dag) && !in_array($dag, $dagIds) ) {
            $this->errorMessages[] = "Invalid DAG: " . $dag;
            $this->userValid       = false;
        } elseif ( $userDag !== null && $userDag != $dag ) {
            $dagLabel              = empty($dag) ? "[No Assignment]" : ($dag . " (" . $this->dags[$dag] . ")");
            $this->errorMessages[] = "You cannot enroll a participant in a DAG you are not in: " . $dagLabel;
            $this->userValid       = false;
        }
    }

    private function checkActiveStatus(int $rcpro_participant_id, string $email)
    {
        $participantHelper    = new ParticipantHelper($this->module);
        $active               = $participantHelper->isParticipantActive($rcpro_participant_id);
        if ( !$active ) {
            $this->errorMessages[] = "Participant is not active: " . $email;
            $this->userValid       = false;
        }
    }

    private function checkEnrollment(int $rcpro_participant_id, string $email)
    {
        $participantHelper    = new ParticipantHelper($this->module);
        $projectHelper        = new ProjectHelper($this->module);
        $rcpro_project_id     = $projectHelper->ensureProject((int) $this->project->getProjectId());
        $enrolled             = $participantHelper->enrolledInProject($rcpro_participant_id, $rcpro_project_id);
        if ( $enrolled ) {
            $this->errorMessages[] = "Participant already enrolled in project: " . $email;
            $this->userValid       = false;
        }
    }

    public function takeAction() : bool
    {
        $success = true;
        try {
            foreach ( $this->users as $user ) {
                $rcpro_participant_id = $user['rcpro_participant_id'];
                $participantHelper    = new ParticipantHelper($this->module);
                $rcpro_username       = $participantHelper->getUserName($rcpro_participant_id);
                $dagId                = $user['dag'] === '[No Assignment]' ? null : (int) $user['dag'];
                $projectHelper        = new ProjectHelper($this->module);
                $result               = $projectHelper->enrollParticipant($rcpro_participant_id, $this->project->getProjectId(), $dagId, $rcpro_username);
                if ( !$result || $result === -1 ) {
                    $this->module->logEvent("Error enrolling participant", [
                        'rcpro_username'       => $rcpro_username,
                        'rcpro_participant_id' => $rcpro_participant_id,
                        'project_id'           => $this->project->getProjectId(),
                        'dag_id'               => $dagId,
                        'redcap_user'          => $this->rights['username'],
                    ]);
                    $success = false;
                }
            }
            $this->module->logEvent("Enrolled participants via API", [ 'redcap_user' => $this->module->safeGetUsername(), 'data' => json_encode($this->users, JSON_PRETTY_PRINT) ]);
        } catch ( \Throwable $e ) {
            $success = false;
            $this->module->logError("Error registering users via API", $e);
        } finally {
            return $success;
        }
    }

}