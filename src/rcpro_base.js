let rcpro = {
    logo: "",
    logoutPage: "",
    sessionCheckPage: "",
    module: null,
    timeout_minutes: 0,
    warning_minutes: 0,
    warningOpen: false,
    seconds: 0,
    stop: false,
    timeout_message1: "",
    timeout_message2: "",
    timeout_button_text: ""
}
rcpro.warning_duration = rcpro.timeout_minutes - rcpro.warning_minutes;
rcpro.initTimeout = function () {
    let lastTS = Date.now();
    let timeout;
    let events = ["scroll", "click", "keyup", "wheel"];
    let startTimer = function timer() {
        if (rcpro.stop) {
            return
        }
        let newTS = Date.now();
        rcpro.seconds = Math.floor((newTS - lastTS) / 1000);
        if (rcpro.seconds >= (rcpro.timeout_minutes * 60)) {
            rcpro.logout();
        }
        if (rcpro.seconds >= (rcpro.warning_minutes * 60) && !rcpro.warningOpen) {
            rcpro.warningOpen = true;
            rcpro.logoutWarning();
        }
        timeout = setTimeout(timer, 1000);
    }
    let resetTimer = function () {
        if (rcpro.warningOpen) {
            Swal.close();
        }
        rcpro.seconds = 0;
        lastTS = Date.now();
        clearTimeout(timeout);
        startTimer();
    }
    events.forEach((evt) => {
        document.addEventListener(evt, resetTimer);
    });
    startTimer();
};

rcpro.initSessionCheck = function () {
    setInterval(async function () {
        let result = await fetch(rcpro.sessionCheckPage)
            .then(resp => resp.json());
        if (result.redcap_session_active || !result.redcappro_logged_in) {
            rcpro.logout(true);
        }
    }, 1000);
}

rcpro.logoutWarning = function () {
    let timerInterval;
    return Swal.fire({
        imageUrl: rcpro.logo,
        imageWidth: '150px',
        html: `<strong>${rcpro.timeout_message1.replace("{SECONDS}", rcpro.timeout_minutes * 60)}</strong><br>${rcpro.timeout_message2}`,
        confirmButtonText: rcpro.timeout_button_text,
        confirmButtonColor: "#900000",
        allowEnterKey: false,
        didOpen: () => {
            timerInterval = setInterval(() => {
                const content = Swal.getHtmlContainer()
                if (content) {
                    // Formatted from the number of seconds: a Date would add the local time zone's
                    // offset, which is wrong where it is not a whole number of hours (issue #157)
                    let remaining = Math.max(0, Math.floor((rcpro.timeout_minutes * 60) - rcpro.seconds));
                    let formatted = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
                    content.innerHTML = `<strong>${rcpro.timeout_message1.replace("{SECONDS}", formatted)}</strong><br>${rcpro.timeout_message2}`;
                }
            }, 100)
        },
        didClose: () => {
            rcpro.warningOpen = false;
            clearInterval(timerInterval)
        }
    });
};
rcpro.logout = function (cancelPopup) {
    rcpro.stop = true;
    $('body').html('');
    let logoutPage = cancelPopup ? rcpro.logoutPage + "&cancelPopup=true" : rcpro.logoutPage;
    location.href = logoutPage;
}

window.rcpro = rcpro;