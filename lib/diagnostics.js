'use strict';

function classifyHealth(result, error = '') {
    if (error) return 'Fehler';
    if (result?.mqtt?.used) return 'OK – MQTT';
    if (result) return 'OK – Cloud';
    return 'Keine Daten';
}

function elapsedMilliseconds(startedAt) {
    return Math.max(0, Date.now() - Number(startedAt || Date.now()));
}

function safeErrorMessage(error) {
    if (!error) return '';
    return String(error?.message || error).slice(0, 4000);
}

module.exports = { classifyHealth, elapsedMilliseconds, safeErrorMessage };
