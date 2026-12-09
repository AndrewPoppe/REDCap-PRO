<?php

namespace YaleREDCap\REDCapPRO;

class Instrument
{
    public REDCapPRO $module;
    public $instrument_name;
    public $rcpro_dag;
    public $dd;
    public $username;
    public $email;
    public $fname;
    public $lname;

    function __construct($module, $instrument_name, $rcpro_dag)
    {
        $this->module          = $module;
        $this->instrument_name = $instrument_name;
        $this->rcpro_dag       = $rcpro_dag;
        $this->dd              = $this->getDD();
        $this->username        = $this->getUsernameField();
        if ( isset($this->username) ) {
            $this->email = $this->getEmailField();
            $this->fname = $this->getFirstNameField();
            $this->lname = $this->getLastNameField();
        }
    }

    function getDD()
    {
        $json = \REDCap::getDataDictionary("json", false, null, [ $this->instrument_name ], false);
        return json_decode($json, true);
    }

    function getUsernameField()
    {
        foreach ( $this->dd as $field ) {
            if (
                strpos($field["field_annotation"], "@RCPRO-USERNAME") !== FALSE
                && $field["field_type"] === "text"
            ) {
                return $field["field_name"];
            }
        }
    }

    function getEmailField()
    {
        foreach ( $this->dd as $field ) {
            if (
                strpos($field["field_annotation"], "@RCPRO-EMAIL") !== FALSE
                && $field["field_type"] === "text"
                && $field["text_validation_type_or_show_slider_number"] === "email"
            ) {
                return $field["field_name"];
            }
        }
    }

    function getFirstNameField()
    {
        foreach ( $this->dd as $field ) {
            if (
                strpos($field["field_annotation"], "@RCPRO-FNAME") !== FALSE
                && $field["field_type"] === "text"
            ) {
                return $field["field_name"];
            }
        }
    }

    function getLastNameField()
    {
        foreach ( $this->dd as $field ) {
            if (
                strpos($field["field_annotation"], "@RCPRO-LNAME") !== FALSE
                && $field["field_type"] === "text"
            ) {
                return $field["field_name"];
            }
        }
    }

    function update_form()
    {
        if ( isset($this->username) ) {
            $projectHelper     = new ProjectHelper($this->module);
            $rcpro_project_id  = $projectHelper->ensureProject((int) $this->module->framework->getProjectId());
            $participantHelper = new ParticipantHelper($this->module);
            $participants      = $participantHelper->getProjectParticipants($rcpro_project_id, $this->rcpro_dag);
            // Names and emails are stored HTML-escaped: the fields get them as text (issue #128).
            // The values only reach the page as JSON and are set as option text and input values,
            // never as HTML or inside a JavaScript string literal, which a backslash in a name could
            // turn into markup
            $as_text           = function ($value) : string {
                return html_entity_decode((string) ($value ?? ""), ENT_QUOTES);
            };
            $participant_list  = [];
            foreach ( $participants as $participant ) {
                $participant_list[] = [
                    "rcpro_username" => (string) ($participant["rcpro_username"] ?? ""),
                    "email"          => $as_text($participant["email"] ?? ""),
                    "fname"          => $as_text($participant["fname"] ?? ""),
                    "lname"          => $as_text($participant["lname"] ?? ""),
                ];
            }
            $json_flags = JSON_HEX_TAG | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_HEX_AMP;
            $this->module->initializeJavascriptModuleObject();
            ?>
            <script>
                (function ($, window, document) {
                    let participants = <?= json_encode($participant_list, $json_flags) ?>;
                    let empty_participant = {
                        email: "",
                        fname: "",
                        lname: ""
                    };

                    let username_input = $("input[name='<?= $this->username ?>']");
                    username_input.hide();
                    let username_select = document.createElement("select");
                    username_select.id = "username_selector";
                    username_select.add(new Option("", ""));
                    participants.forEach((p) => {
                        username_select.add(new Option(`${p.rcpro_username} - ${p.fname} ${p.lname} - ${p.email}`, p.rcpro_username));
                    });
                    username_input.after(username_select);
                    $('#username_selector').select2({
                        placeholder: 'Select a participant',
                        allowClear: true
                    }).val(username_input.val()).trigger('change')
                        .on("change", (evt) => {
                            let val = evt.target.value;
                            let participant = empty_participant;
                            if (val !== "") {
                                participant = participants.filter((p) => p.rcpro_username === val)[0];
                            }
                            username_input.val(participant.rcpro_username);
                            let logParameters = {
                                rcpro_username: participant.rcpro_username,
                                redcap_user: <?= json_encode((string) $this->module->safeGetUsername(), $json_flags) ?>
                            };

                            // If there is an email field, update it
                            <?php if ( isset($this->email) ) { ?>
                                let email_input = $('input[name="<?= $this->email ?>"]');
                                if (email_input) {
                                    email_input.val(participant.email);
                                }
                            <?php } ?>

                            // If there is a fname field, update it
                            <?php if ( isset($this->fname) ) { ?>
                                let fname_input = $('input[name="<?= $this->fname ?>"]');
                                if (fname_input) {
                                    fname_input.val(participant.fname);
                                }
                            <?php } ?>

                            // If there is a lname field, update it
                            <?php if ( isset($this->lname) ) { ?>
                                let lname_input = $('input[name="<?= $this->lname ?>"]');
                                if (lname_input) {
                                    lname_input.val(participant.lname);
                                }
                            <?php } ?>
                        });

                })(window.jQuery, window, document);
            </script>
            <?php
        }
    }
}