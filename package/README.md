# ioBroker.solix4 2.0.0

Professioneller, selbstinstallierender Nur-Lese-Adapter für Anker-SOLIX-Systeme.

## Funktionen

- MQTT-Echtzeitwerte mit Cloud-Fallback
- automatische, persistente Python-Laufzeit unter `iobroker-data`
- PV1 bis PV4, Solar, Haus, Netz, Batterie und verfügbare Temperaturen
- lokal integrierte, neustartfeste Tagesenergie
- Batterie- und Erweiterungsmodulwerte, soweit Anker sie liefert
- API-Limit-Schutz und Diagnose-States
- kompatibel zu den bisherigen `solix4.0.*`-Datenpunkten
- modulare JavaScript-Struktur und automatischer Selbsttest

## Installation

```bash
cd /opt/iobroker
sudo -u iobroker npm install /tmp/iobroker.solix4-2.0.0.tgz
iob add solix4
```

Bei einem Update einer bestehenden Instanz:

```bash
iob stop solix4.0
cd /opt/iobroker
sudo -u iobroker npm install /tmp/iobroker.solix4-2.0.0.tgz
iob upload solix4
iob start solix4.0
```

## Erstkonfiguration

Nur E-Mail, Passwort und Land sind erforderlich. Die Site-ID ist optional.
Python und alle Python-Abhängigkeiten richtet der Adapter automatisch ein.

## Diagnose

Wichtige States:

```text
info.health
info.connection
info.mqttConnected
info.mqttUsed
info.lastError
info.pollDurationMs
info.successfulPolls
info.failedPolls
info.lastDataSource
```

## Tests

```bash
cd /opt/iobroker/node_modules/iobroker.solix4
npm test
```

## Sicherheit

Der Adapter ist weiterhin nur lesend. Schreibfunktionen für Zeitpläne,
Ladegrenzen oder Reserve werden erst nach separater Sicherheitsprüfung ergänzt.


## Veröffentlichung

Das Repository enthält CI- und Release-Workflows. Die konkreten Schritte stehen
in [`PUBLISHING.md`](PUBLISHING.md). Vor einer öffentlichen Veröffentlichung
müssen die GitHub-URLs und der Repository-Inhaber geprüft werden.


## Mehrere Standorte

Ab Version 2.1.0 werden alle Sites im Anker-Konto automatisch angelegt:

```text
solix4.0.sites.CAS.*
solix4.0.sites.Ferienhaus.*
```

Die bisherigen Datenpunkte unter `solix4.0.power`, `solix4.0.energy` und
`solix4.0.battery` bleiben für die in der Konfiguration ausgewählte Haupt-Site
erhalten.


## Stabile Site-IDs

Ab Version 2.1.1 werden keine Site-Namen mehr als Objekt-ID verwendet:

```text
solix4.0.sites.3ed983d2
solix4.0.sites.3bdecc00
```

Der vollständige Name und die vollständige Site-ID stehen weiterhin unter:

```text
sites.<id>.info.name
sites.<id>.info.id
sites.<id>.info.primary
sites.<id>.info.deviceCount
```


## Geräteübersicht und Diagnose

Ab Version 2.2.0 wird jedes erkannte Gerät innerhalb seiner Site angelegt:

```text
solix4.0.sites.<site-id>.devices.all.<device-id>.*
```

Zusätzlich stehen je Site eine kompakte Diagnose sowie Online-/Offline-Zähler bereit:

```text
solix4.0.sites.<site-id>.diagnosis.text
solix4.0.sites.<site-id>.info.onlineDeviceCount
solix4.0.sites.<site-id>.info.offlineDeviceCount
```


## Automatische Objektmigration

Ab Version 2.3.2 entfernt der Adapter veraltete Objektbäume aus Version 2.2.0
automatisch:

```text
solix4.0.sites.<site-id>.devices.all
```

Die aktuellen gruppierten Geräteobjekte bleiben bestehen:

```text
solix4.0.sites.<site-id>.devices.solarbank.<device-id>
solix4.0.sites.<site-id>.devices.smartmeter.<device-id>
```


## Zentrale Gesamtübersicht

Ab Version 2.4.0 fasst `solix4.0.overview` alle Sites zusammen:

```text
solix4.0.overview.siteCount
solix4.0.overview.deviceCount
solix4.0.overview.onlineDeviceCount
solix4.0.overview.offlineDeviceCount
solix4.0.overview.totalSolarPower
solix4.0.overview.totalHomePower
solix4.0.overview.totalGridImport
solix4.0.overview.totalGridExport
solix4.0.overview.totalBatteryCharge
solix4.0.overview.totalBatteryDischarge
solix4.0.overview.averageSoc
solix4.0.overview.html
```


## Kontoübersicht ohne Vermischung der Standorte

Ab Version 2.4.1 enthält `solix4.0.overview` nur noch globale Statuswerte:

```text
solix4.0.overview.siteCount
solix4.0.overview.deviceCount
solix4.0.overview.onlineDeviceCount
solix4.0.overview.offlineDeviceCount
solix4.0.overview.html
```

Leistung, Energie und Ladezustand bleiben ausschließlich unter der jeweiligen Site.


## Anlagen-Widget je Site

Ab Version 2.5.0 stellt jede Site ein fertiges HTML-Widget bereit:

```text
solix4.0.sites.<site-id>.widget.html
```

Das Widget zeigt Leistungsflüsse, Ladezustand, Temperaturen, Geräte- und MQTT-Status sowie Firmware.


## Ausgelesene Einstellungen

Ab Version 2.7.0 stellt jede Site einen read-only Einstellbereich bereit:

```text
solix4.0.sites.<site-id>.settings.*
```

Die Datenpunkte spiegeln nur Werte wider, die Anker tatsächlich liefert. Schreibzugriffe sind in dieser Version nicht aktiviert.


## Einstellungs-Widget

Ab Version 2.7.1 stellt jede Site ein separates Einstellungs-Widget bereit:

```text
solix4.0.sites.<site-id>.settingsWidget.html
```

Es zeigt die von Anker gelieferten Grenz- und Einstellwerte. Schreibzugriffe sind nicht aktiviert.


## Dashboard 3.0

Version 3.0.0 führt großformatige, tabletfreundliche HTML-Widgets ein:

```text
solix4.0.sites.<site-id>.widget.html
solix4.0.sites.<site-id>.settingsWidget.html
```

Das Live-Widget zeigt den Energiefluss mit großen Werten und Statuskarten. Das Einstellungs-Widget verwendet große Kacheln statt einer Tabelle.


## Einstellungs-Dashboard 3.1

Das Einstellungs-Widget zeigt nur noch benutzerrelevante Werte:

- Leistung: Ausgangsleistung und Hauslast
- Akku: obere Ladegrenze und untere Entladegrenze
- Netz: AC-Eingangsgrenze, Netzeinspeisung und Netzladen

Interne API-Werte bleiben als Datenpunkte erhalten, werden aber nicht mehr im Widget angezeigt.


## Dashboard 4.0.4

Das kombinierte Dashboard steht je Site bereit:

```text
solix4.0.sites.<site-id>.dashboard.html
```

Die Akku-Leistung wird ausschließlich im Akku-Kasten angezeigt. Die Einstellungsbereiche sind für lange deutsche Beschriftungen optimiert.


## Dashboard 4.0.5

Das finale kombinierte Dashboard wird je Site bereitgestellt:

```text
solix4.0.sites.<site-id>.dashboard.html
```

Die Akku-Leistung wird nur im Akku-Kasten angezeigt. Lange deutsche Beschriftungen werden innerhalb der Kacheln sauber umgebrochen.


## Diagnose 5.1

Je Site stehen unter `diagnosis` strukturierte Zustände bereit:

```text
diagnosis.overallStatus
diagnosis.severity
diagnosis.mqtt
diagnosis.solarbank
diagnosis.smartMeter
diagnosis.warningCount
diagnosis.warningsJson
diagnosis.recommendation
diagnosis.updatedAt
diagnosis.text
diagnosis.html
```


## Automatische Geräteerkennung 5.2

Je Site werden alle gelieferten Geräte dynamisch kategorisiert. Die Übersicht befindet sich unter:

```text
solix4.0.sites.<site-id>.devices.inventoryHtml
solix4.0.sites.<site-id>.info.deviceTypesJson
solix4.0.sites.<site-id>.info.knownDeviceCount
solix4.0.sites.<site-id>.info.unknownDeviceCount
```

Unbekannte Gerätetypen werden nicht verworfen, sondern unter `devices.other_<typ>` bereitgestellt und in der Diagnose gemeldet.


## Tagesenergie 5.3

Je Site stehen folgende Werte bereit:

```text
energy.today.solar
energy.today.home
energy.today.gridImport
energy.today.gridExport
energy.today.batteryCharge
energy.today.batteryDischarge
energy.today.autarky
energy.today.selfConsumption
energy.availableCount
energy.widgetHtml
```

Das Widget verwendet ausschließlich Tageswerte, die Anker liefert. Fehlende Werte werden nicht aus aktuellen Leistungen hochgerechnet.


## Kompakte Gen4-Ansicht 5.5

```text
solix4.0.sites.<site-id>.settings.gen4InfoHtml
```

Die Ansicht zeigt die wichtigsten Gen4-Werte. Vollständige Rohdaten bleiben in `settings.gen4FieldsJson`, `settings.scheduleJson` und `settings.featureSwitchJson` erhalten.
