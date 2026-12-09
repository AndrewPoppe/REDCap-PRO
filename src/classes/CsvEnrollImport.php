<?php

namespace YaleREDCap\REDCapPRO;

class CsvEnrollImport
{
    private string $csvString;
    private REDCapPRO $module;
    private $project_id;
    public $csvContents;
    public array $cleanContents;
    public array $errorMessages = [];
    public array $proposed = [];
    private $header;
    private bool $valid = true;
    private bool $rowValid = true;
    private bool $hasDags = false;
    private array $indices;

    private array $emails = [];
    private array $usernames = [];
    private array $dags;
    public function __construct(REDCapPRO $module, string $csvString)
    {
        $this->module     = $module;
        $this->csvString  = $csvString;
        $this->project_id = $this->module->framework->getProjectId();
    }

    public function parseCsvString()
    {
        $this->csvContents = CsvParser::parse($this->csvString);
    }

    public function contentsValid() : bool
    {
        $this->header = $this->csvContents[0];

        $this->indices['usernameIndex'] = array_search('username', $this->header, true);
        $this->indices['emailIndex']    = array_search('email', $this->header, true);
        $this->indices['dagIndex']      = array_search('dag', $this->header, true);

        if ( $this->indices['usernameIndex'] === false && $this->indices['emailIndex'] === false ) {
            $this->errorMessages[] = 'You must include either of these columns in the import file: username, email';
            return false;
        }

        if ( $this->indices['usernameIndex'] !== false && $this->indices['emailIndex'] !== false ) {
            $this->errorMessages[] = 'You must only include one of these columns in the import file: username, email';
            return false;
        }

        foreach ( $this->csvContents as $key => $row ) {
            $this->rowValid = true;

            if ( $key === array_key_first($this->csvContents) ) {
                continue;
            }

            $participantHelper = new ParticipantHelper($this->module);
            if ( $this->indices['usernameIndex'] !== false ) {
                $username = trim($this->module->framework->escape($row[$this->indices['usernameIndex']]));
                $this->checkUsername($username);
                $email = $participantHelper->getParticipant($username)['email'];
            } else {
                $email = trim($this->module->framework->escape($row[$this->indices['emailIndex']]));
                $this->checkEmail($email);
                $username = $participantHelper->getParticipantFromEmail($email)['rcpro_username'];
            }

            if ( empty($username) && empty($email) ) {
                $this->rowValid = true;
                continue;
            }

            if ( $this->rowValid && $this->isEnrolled($username) ) {
                // As the API (APIParticipantEnroll)
                $this->errorMessages[] = "Participant already enrolled in project: $username";
                $this->rowValid        = false;
            }

            if ( $this->indices['dagIndex'] !== false ) {
                $this->hasDags = true;
                $dag           = (int) trim($this->module->framework->escape($row[$this->indices['dagIndex']]));
                $this->checkDag($dag);
            } else {
                $dag = $this->importerDag() ?: null;
            }

            if ( !$this->rowValid ) {
                $this->valid = false;
            } else {
                $this->cleanContents[] = [
                    'username' => $username,
                    'email'    => $email,
                    'dag'      => $dag === 0 ? '[No Assignment]' : $dag
                ];
            }
        }
        if ( empty($this->cleanContents) ) {
            $this->errorMessages[] = 'There were no valid rows in the import file';
            $this->valid           = false;
        }

        $this->errorMessages = array_values(array_unique($this->errorMessages));
        return $this->valid;
    }

    private function checkEmail(string $email) : void
    {
        $participantHelper = new ParticipantHelper($this->module);
        // Stored addresses are HTML-escaped, so validate the address as typed (#177)
        if ( !filter_var(html_entity_decode($email, ENT_QUOTES), FILTER_VALIDATE_EMAIL) ) {
            $this->errorMessages[] = "Invalid email address: $email";
            $this->rowValid        = false;
        } elseif ( !$participantHelper->checkEmailExists($email) ) {
            $this->errorMessages[] = "Email address is not associated with a REDCapPRO participant: $email";
            $this->rowValid        = false;
        } elseif ( !$participantHelper->isParticipantActive($participantHelper->getParticipantIdFromEmail($email)) ) {
            $this->errorMessages[] = "Participant is not currently active in REDCapPRO: $email";
            $this->rowValid        = false;
        } elseif ( in_array($email, $this->emails, true) ) {
            $this->errorMessages[] = "Duplicate email address: $email";
            $this->rowValid        = false;
        }
        $this->emails[] = $email;
    }

    private function checkUsername(string $username) : void
    {
        $participantHelper = new ParticipantHelper($this->module);
        $participant       = $participantHelper->getParticipant($username);
        if ( $participant === null ) {
            $this->errorMessages[] = "Username is not associated with a REDCapPRO participant: $username";
            $this->rowValid        = false;
        } elseif ( !$participantHelper->isParticipantActive($participant['log_id']) ) {
            $this->errorMessages[] = "Participant is not currently active in REDCapPRO: $username";
            $this->rowValid        = false;
        } elseif ( in_array($username, $this->usernames, true) ) {
            $this->errorMessages[] = "Duplicate username: $username";
            $this->rowValid        = false;
        }
        $this->usernames[] = $username;
    }

    /**
     * Whether the participant is enrolled in this project already
     *
     * @param string $username REDCapPRO username
     *
     * @return bool
     */
    private function isEnrolled(string $username) : bool
    {
        $participantHelper    = new ParticipantHelper($this->module);
        $rcpro_participant_id = $participantHelper->getParticipantIdFromUsername($username);
        $rcpro_project_id     = (new ProjectHelper($this->module))->getProjectIdFromPID($this->project_id);
        if ( empty($rcpro_participant_id) || empty($rcpro_project_id) ) {
            return false;
        }
        return (bool) $participantHelper->enrolledInProject((int) $rcpro_participant_id, (int) $rcpro_project_id);
    }

    /**
     * The DAG a participant is enrolled in when the file has no dag column: the importer's own
     * DAG, as on the Enroll form (0 if the importer is in no DAG)
     *
     * @return int
     */
    private function importerDag() : int
    {
        $dagHelper = new DAG($this->module);
        $userDag   = $dagHelper->getCurrentDag($this->module->safeGetUsername(), $this->project_id);
        if ( empty($userDag) ) {
            return 0;
        }
        // Show the DAG in the confirmation table
        $this->hasDags = true;
        return (int) $userDag;
    }

    private function checkDag(int $dag) : void
    {
        $dagHelper  = new DAG($this->module);
        $this->dags = $dagHelper->getProjectDags();
        $dagIds     = array_keys($this->dags);
        $userDag    = $dagHelper->getCurrentDag($this->module->safeGetUsername(), $this->project_id);

        if ( !empty($dag) && !in_array($dag, $dagIds) ) {
            $this->errorMessages[] = "Invalid DAG: " . $dag;
            $this->rowValid        = false;
        } elseif ( $userDag !== null && $userDag != $dag ) {
            $dagLabel              = empty($dag) ? "[No Assignment]" : ($dag . " (" . $this->dags[$dag] . ")");
            $this->errorMessages[] = "You cannot enroll a participant in a DAG you are not in: " . $dagLabel;
            $this->rowValid        = false;
        }
    }

    public function import()
    {
        $success = true;
        try {
            foreach ( $this->cleanContents as $row ) {
                $participantHelper    = new ParticipantHelper($this->module);
                // By username: an address may match more than one participant (issue #177)
                $rcpro_participant    = $participantHelper->getParticipant($row['username']);
                $rcpro_participant_id = $rcpro_participant['log_id'];
                $rcpro_username       = $rcpro_participant['rcpro_username'];

                $dagId         = empty($row['dag']) || $row['dag'] === '[No Assignment]' ? null : (int) $row['dag'];
                $projectHelper = new ProjectHelper($this->module);
                $result        = $projectHelper->enrollParticipant($rcpro_participant_id, $this->project_id, $dagId, $rcpro_username);
                if ( !$result || $result === -1 ) {
                    $this->module->logEvent('Error enrolling participant via CSV', [
                        'rcpro_username'       => $rcpro_username,
                        'rcpro_participant_id' => $rcpro_participant_id,
                        'project_id'           => $this->project_id,
                        'dag_id'               => $dagId
                    ]);
                    $success = false;
                }

            }
            $this->module->logEvent('Imported Participants from CSV', [ 'data' => json_encode($this->cleanContents) ]);
        } catch ( \Throwable $e ) {
            $success = false;
            $this->module->logError('Error importing Participants', $e);
        } finally {
            return $success;
        }
    }

    public function getUpdateTable()
    {
        if ( $this->hasDags && empty($this->dags) ) {
            $this->dags = (new DAG($this->module))->getProjectDags();
        }
        $html = '<div class="modal fade">
        <div class="modal-lg modal-dialog modal-dialog-scrollable">
            <div class="modal-content">
                <div class="modal-header">
                    <h5 class="modal-title">
                        Confirm Participants to Enroll
                    </h5>
                    <button type="button" class="btn-close align-self-center" data-bs-dismiss="modal" data-dismiss="modal" aria-label="Close"></button>
                </div>
                <div class="modal-body">
                <div class="container mb-4 w-90" style="font-size:larger;">Examine the table of proposed changes below to verify it is correct.</div>
                <table class="table table-bordered">
                    <thead class="thead-dark table-dark">
                        <tr>
                            <th class="text-center">Username</th></th>
                            <th class="text-center">First Name</th>
                            <th class="text-center">Last Name</th>
                            <th class="text-center">Email</th>';
        $html .= $this->hasDags ? '<th class="text-center">DAG ID</th>' : '';
        $html .= '</tr></thead><tbody>';
        foreach ( $this->cleanContents as $row ) {
            $participantHelper = new ParticipantHelper($this->module);
            $participant       = $participantHelper->getParticipant($row['username']);
            $html .= '<tr class="bg-light">';
            $html .= '<td class="text-center">' . \REDCap::escapeHtml($participant['rcpro_username'] ?? '') . '</td>';
            $html .= '<td class="text-center">' . \REDCap::escapeHtml($participant['fname'] ?? '') . '</td>';
            $html .= '<td class="text-center">' . \REDCap::escapeHtml($participant['lname'] ?? '') . '</td>';
            $html .= '<td class="text-center">' . \REDCap::escapeHtml($participant['email'] ?? '') . '</td>';
            $dagValue          = $row['dag'];
            if ( (int) $dagValue !== 0 ) {
                $dagValue = $dagValue . ' (' . $this->dags[$dagValue] . ')';
            }
            $html .= $this->hasDags ? '<td class="text-center">' . $dagValue . '</td>' : '';
            $html .= '</tr>';
        }

        $html .= '</tbody>
                </table>
            </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" data-dismiss="modal" data-bs-dismiss="modal">Cancel</button>
                    <button type="button" class="btn btn-primary" onclick="RCPRO.confirmImport()">Confirm</button>
                </div>
            </div>
        </div>
    </div>';
        return $html;
    }

}