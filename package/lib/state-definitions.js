'use strict';

const FIXED_STATE_DEFINITIONS = Object.freeze({
            'info.connection': ['Cloud verbunden', 'boolean', 'indicator.connected', '', false],
            'info.lastUpdate': ['Letzte Aktualisierung', 'string', 'date', '', false],
            'info.lastError': ['Letzter Fehler', 'string', 'text', '', false],
            'info.lastEnergyUpdate': ['Letzte Energieaktualisierung', 'string', 'date', '', false],
            'info.pythonReady': ['Python bereit', 'boolean', 'indicator', '', false],
            'info.dependenciesReady': ['Python-Abhängigkeiten bereit', 'boolean', 'indicator', '', false],
            'info.setupStatus': ['Einrichtungsstatus', 'string', 'text', '', false],
            'info.setupLastRun': ['Letzte Einrichtung', 'string', 'date', '', false],
            'info.runtimePath': ['Python-Laufzeitpfad', 'string', 'text', '', false],
            'info.adapterVersion': ['Adapterversion', 'string', 'text', '', false],
            'info.apiThrottleUntil': ['API-Sperre bis', 'string', 'date', '', false],
            'info.mqttConnected': ['MQTT verbunden', 'boolean', 'indicator.connected', '', false],
            'info.mqttUsed': ['MQTT-Werte verwendet', 'boolean', 'indicator', '', false],
            'info.mqttLastUpdate': ['Letzte MQTT-Aktualisierung', 'string', 'date', '', false],
            'info.mqttLastError': ['Letzter MQTT-Fehler', 'string', 'text', '', false],
            'info.health': ['Gesamtstatus', 'string', 'text', '', false],
            'info.lastSuccessfulPoll': ['Letzter erfolgreicher Abruf', 'string', 'date', '', false],
            'info.integrationPersisted': ['Tagesintegration gespeichert', 'boolean', 'indicator', '', false],
            'info.pollDurationMs': ['Dauer letzter Abruf', 'number', 'value.interval', 'ms', false],
            'info.successfulPolls': ['Erfolgreiche Abrufe', 'number', 'value', '', false],
            'info.failedPolls': ['Fehlgeschlagene Abrufe', 'number', 'value', '', false],
            'info.lastDataSource': ['Letzte Datenquelle', 'string', 'text', '', false],
            'info.siteCount': ['Gefundene Sites', 'number', 'value', '', false],
            'info.deviceCount': ['Gefundene Geräte', 'number', 'value', '', false],
            'info.onlineDeviceCount': ['Geräte online', 'number', 'value', '', false],
            'info.offlineDeviceCount': ['Geräte offline', 'number', 'value', '', false],
            'energy.source': ['Quelle Tagesenergie', 'string', 'text', '', false],
            'energy.integrationDate': ['Integrationstag', 'string', 'date', '', false],
            'site.id': ['Site-ID', 'string', 'text', '', false],
            'site.name': ['Site-Name', 'string', 'text', '', false],
            'site.rawJson': ['Anonymisierte Rohdaten', 'string', 'json', '', false],
            'power.solar': ['Solarleistung', 'number', 'value.power', 'W', false],
            'power.home': ['Hausverbrauch', 'number', 'value.power', 'W', false],
            'power.gridImport': ['Netzbezug Leistung', 'number', 'value.power', 'W', false],
            'power.gridExport': ['Einspeisung Leistung', 'number', 'value.power', 'W', false],
            'power.batteryCharge': ['Batterieladung Leistung', 'number', 'value.power', 'W', false],
            'power.batteryDischarge': ['Batterieentladung Leistung', 'number', 'value.power', 'W', false],
            'power.pv1': ['PV1 Leistung', 'number', 'value.power', 'W', false],
            'power.pv2': ['PV2 Leistung', 'number', 'value.power', 'W', false],
            'power.pv3': ['PV3 Leistung', 'number', 'value.power', 'W', false],
            'power.pv4': ['PV4 Leistung', 'number', 'value.power', 'W', false],
            'pv.channelCount': ['Aktive PV-Kanäle', 'number', 'value', '', false],
            'temperature.device': ['Gerätetemperatur', 'number', 'value.temperature', '°C', false],
            'temperature.inverter': ['Wechselrichtertemperatur', 'number', 'value.temperature', '°C', false],
            'temperature.ambient': ['Umgebungstemperatur', 'number', 'value.temperature', '°C', false],
            'battery.soc': ['Ladezustand', 'number', 'value.battery', '%', false],
            'battery.temperature': ['Anlagentemperatur', 'number', 'value.temperature', '°C', false],
            'battery.moduleCount': ['Speichermodule gesamt', 'number', 'value', '', false],
            'battery.expansionCount': ['Erweiterungsmodule', 'number', 'value', '', false],
            'energy.today.solar': ['Solarproduktion heute', 'number', 'value.energy', 'kWh', false],
            'energy.today.gridImport': ['Netzbezug heute', 'number', 'value.energy', 'kWh', false],
            'energy.today.gridExport': ['Einspeisung heute', 'number', 'value.energy', 'kWh', false],
            'energy.today.home': ['Hausverbrauch heute', 'number', 'value.energy', 'kWh', false],
            'energy.today.batteryCharge': ['Batterieladung heute', 'number', 'value.energy', 'kWh', false],
            'energy.today.batteryDischarge': ['Batterieentladung heute', 'number', 'value.energy', 'kWh', false],
            'energy.today.pv1': ['PV1 Produktion heute', 'number', 'value.energy', 'kWh', false],
            'energy.today.pv2': ['PV2 Produktion heute', 'number', 'value.energy', 'kWh', false],
            'energy.today.pv3': ['PV3 Produktion heute', 'number', 'value.energy', 'kWh', false],
            'energy.today.pv4': ['PV4 Produktion heute', 'number', 'value.energy', 'kWh', false]
});

function moduleStateDefinitions(maxModules = 8) {
    const definitions = {};
    for (let index = 1; index <= maxModules; index++) {
        definitions[`battery.modules.${index}.name`] = [`Modul ${index} Name`, 'string', 'text', ''];
        definitions[`battery.modules.${index}.soc`] = [`Modul ${index} Ladezustand`, 'number', 'value.battery', '%'];
        definitions[`battery.modules.${index}.temperature`] = [`Modul ${index} Temperatur`, 'number', 'value.temperature', '°C'];
        definitions[`battery.modules.${index}.status`] = [`Modul ${index} Status`, 'string', 'text', ''];
    }
    return definitions;
}

module.exports = { FIXED_STATE_DEFINITIONS, moduleStateDefinitions };
