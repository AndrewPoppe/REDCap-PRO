<?php

namespace YaleREDCap\REDCapPRO;

/** @var REDCapPRO $module */

// This is an API endpoint that can be used to register and enroll participants
// It is NOAUTH and No CSRF, so API token is required

// Every answer is a JSON document; REDCap would otherwise send it as text/html
header('Content-Type: application/json; charset=utf-8');

try {

    $action = filter_input(INPUT_POST, 'action', FILTER_SANITIZE_FULL_SPECIAL_CHARS);
    if ( $action == "register" ) {
        $apiHandler = new APIParticipantRegister($module, $_POST);
    } elseif ( $action == "enroll" ) {
        $apiHandler = new APIParticipantEnroll($module, $_POST);
    } else {
        throw new \Error($module->tt("api_error1"));
    }

    $projectSettings = new ProjectSettings($module);
    if ( !$projectSettings->apiEnabled($apiHandler->project->getProjectId()) ) {
        throw new \Error($module->tt("api_error2"));
    }

    // Only allow Normal Users and above to use the API. This comes before the validation result,
    // which tells whether an email address or username is registered (GHSA-x338-m559-w3h2)
    if ( ((int) $apiHandler->getRole()) < 2 ) {
        echo json_encode([
            "error" => $module->tt("api_error4"),
        ], JSON_PRETTY_PRINT);
        return;
    }

    // Not before the role check: which participants the payload names takes more or less work to
    // check depending on whether they are registered
    $apiHandler->contentsValid();
    if ( !$apiHandler->valid ) {
        $validationMessages = $apiHandler->errorMessages;
        throw new \Error($module->tt("api_error3"));
    }
} catch ( \Throwable $e ) {
    $module->logError("Error using API", $e);
    // One JSON document, with the validation messages of a refused payload
    $response = [ "error" => $e->getMessage() ];
    if ( isset($validationMessages) ) {
        $response["messages"] = $validationMessages;
    }
    echo json_encode($response, JSON_PRETTY_PRINT);
    return;
}

// Try to enroll/register the participants
try {
    $result = $apiHandler->takeAction();
} catch ( \Throwable $e ) {
    $module->logError("Error using the REDCapPRO API", $e);
    echo json_encode([
        "error" => $e->getMessage(),
    ], JSON_PRETTY_PRINT);
    return;
}

echo json_encode($result, JSON_PRETTY_PRINT);