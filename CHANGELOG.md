# Changelog

## 6.0.2

### Dokumentation

- README vollständig neu aufgebaut.
- Dashboard, Gen4-Systeminformationen und Diagnose als Screenshots ergänzt.
- Installation über TGZ, GitHub und die spätere npm-Variante dokumentiert.
- Konfiguration, wichtige Datenpunkte und VIS-Einbindung beschrieben.
- Sicherheitshinweise für Zugangsdaten und Rohdaten ergänzt.
- Experimentelle AE103-Schreibsteuerung klar dokumentiert.
- Fehlerbehebung, bekannte Einschränkungen und Roadmap ergänzt.

## 6.0.1

- Ausgangsleistungssteuerung ausdrücklich als experimentell gekennzeichnet.
- Neuer Datenpunkt `control.experimental`.
- `lastResult`, `lastError`, `lastCommand`, `verified` und `pending` werden immer initialisiert.
- Fehlgeschlagene Schreibbefehle werden strukturiert in `control.lastResult` gespeichert.
- Nach jedem Schreibfehler wird `control.enabled` automatisch auf `false` gesetzt.
- Ein neuer Versuch erfordert eine erneute bewusste Freigabe.
- Keine Änderung am eigentlichen AE103-Schreibpfad; dieser bleibt bis zur Klärung experimentell.
- Alle Lese-, Diagnose- und Dashboard-Funktionen bleiben unverändert.

## 6.0.0

- Erste echte Schreibfunktion ergänzt.
- Maximale AC-Ausgangsleistung über `control.maxOutputPower` einstellbar.
- Schreibzugriffe müssen ausdrücklich über `control.enabled` freigegeben werden.
- Unterstützung basiert auf `set_power_limit(..., ac_output=...)` der Anker-Solix-API.
- Rückmeldung über `pending`, `verified`, `lastCommand`, `lastResult` und `lastError`.
- Nach jedem Schreibbefehl erfolgt eine automatische Kontrollabfrage.
- Version 6.0.0 beschränkt die Schreibfunktion auf Solarbank 4 / Generation 3+.
- Hauptdashboard und bestehende Lesefunktionen bleiben unverändert.

## 5.5.0

- Kompaktes Gen4-Systemwidget für den täglichen Gebrauch.
- Klare Trennung zwischen App-Maximum, aktueller Ausgangsleistung, Zeitplan und Hauslast-Zielwert.
- Betriebsmodus wird aus `usage_mode` übernommen.
- Backup-Reserve und Status ergänzt.
- Alle 152 Rohfelder bleiben weiterhin als JSON verfügbar.
- Hauptdashboard unverändert.
- Logo, Beschreibung und Metadaten vollständig.

## 5.4.0

- Automatische Suche nach relevanten Gen4-API-Feldern.
- Leistungs-, Akku-, Netz-, Zeitplan- und Modusfelder werden kategorisiert.
- Neue Rohdaten-Datenpunkte für Zeitplan und Feature-Schalter.
- Neue Werte für `rawMaxLoad`, `scheduleMaxLoad` und Betriebsmodus.
- Neues Gen4-Informations-Widget mit Feldname, Wert und Quelle.
- Es werden keine Bedeutungen erfunden; unbekannte Felder bleiben mit ihrem echten API-Namen sichtbar.
- Hauptdashboard unverändert.

## 5.3.1

- `null`, `undefined` und leere Prozentwerte werden korrekt als `–` dargestellt.
- Autarkie und Eigenverbrauch erscheinen nicht mehr fälschlich als `0,0 %`.
- Tagesenergiewerte und Hauptdashboard unverändert.
- Logo und Beschreibung vollständig enthalten.

## 5.3.0

- Neues Tagesenergie-Widget je Site.
- Es werden ausschließlich von Anker gelieferte Tagesenergiewerte verwendet.
- Lokale Leistungsintegration wird nicht mehr als offizieller Tageswert ausgegeben.
- Fehlende Tageswerte werden auf `null` gesetzt und im Widget als `–` angezeigt.
- Neue Werte für Autarkie und Eigenverbrauch, sofern die benötigten Anker-Werte vorhanden sind.
- Neuer Verfügbarkeitszähler für Tagesenergiewerte.
- Bestehendes Hauptdashboard unverändert.

## 5.2.0

- Automatische kanonische Gerätekategorisierung ergänzt.
- Unterstützte Kategorien: Solarbank, Smart Meter, Smart Plug, EV-Charger, Wechselrichter, Power Panel, Generator, Kühlbox, Balkonkraftwerk und Batterie.
- Unbekannte Typen werden dynamisch als `other_<typ>` angelegt.
- Neue Gerätezustände für Kategorie, Originaltyp und Erkennungsstatus.
- Neue Geräteübersicht unter `devices.inventoryHtml`.
- Neue Zähler für bekannte und unbekannte Geräte.
- Unbekannte Gerätetypen erzeugen Diagnosewarnungen.
- `info.deviceCount` zählt jetzt tatsächlich alle gefundenen Geräte.
- Bestehendes Dashboard unverändert.

## 5.1.0

- Strukturierte Diagnose je Site ergänzt.
- Neue Datenpunkte für Gesamtstatus, Schweregrad und Komponentenstatus.
- Warnungen als JSON und lesbarer Text.
- Konkrete Diagnoseempfehlungen.
- Neues Diagnose-Widget mit Statuskarten, Warnungen und Gerätetabelle.
- Bestehendes Dashboard unverändert.
- Logo und Beschreibung vollständig enthalten.

## 5.0.0

- Akku-Bereich strukturell als gekapseltes Zweispalten-Layout neu aufgebaut.
- Rechte Inhaltsspalte verwendet `min-width: 0`.
- Ladebalken bleibt vollständig innerhalb des Akku-Kastens.
- Akku-Karte verwendet `overflow: hidden`.
- Batteriesymbol verkleinert und sauber zentriert.
- Mehr Abstand zwischen Akku und Statuskarten.
- Übriges Dashboard und Einstellungs-Widget unverändert.
- Logo und Beschreibung vollständig enthalten.

## 4.0.8

- Akku-Kasten höher und etwas schmaler gestaltet.
- Segmentiertes Batteriesymbol vergrößert.
- Akku-Werte und Ladebalken sauber ausgerichtet.
- Mehr Abstand zur Statuszeile.
- Einstellungs-Widget unverändert.
- Logo und Beschreibung vollständig enthalten.

## 4.0.7

- Akku-Emoji im Live-Dashboard entfernt.
- Eigenes vertikales Batteriesymbol mit Metallrahmen ergänzt.
- Vier grüne Segmente reagieren auf den aktuellen Ladezustand.
- Bestehendes Dashboard-Layout aus 4.0.6 unverändert beibehalten.
- Logo und Beschreibung bleiben vollständig enthalten.

## 4.0.6

- Beide Widget-Funktionen vollständig neu aufgebaut.
- Solar-Pfeil und Wert in eigener, nicht überlappender Spalte.
- Akku-Kasten über drei Grid-Spalten verbreitert.
- Lange Beschriftungen mit festen, kontrollierten Zeilenumbrüchen.
- Kombiniertes Dashboard repariert und geprüft.

## 4.0.5

- Final freigegebenes Dashboard-Layout umgesetzt.
- Akku-Pfeil zeigt nur noch die Flussrichtung.
- Akku-Leistung erscheint ausschließlich im Akku-Kasten.
- Haus, Akku und Statusbereich kompakter angeordnet.
- Lange deutsche Beschriftungen optimiert.
- Leistung, Akku und Netz klar und farblich getrennt.
- Kombinierter Datenpunkt `dashboard.html` bleibt erhalten.
- Logo, Beschreibung, README und Metadaten aktualisiert.

## 4.0.4

- Dashboard an das zuletzt bestätigte Design angepasst.
- Akku-Leistung wird nur noch im Akku-Kasten angezeigt.
- Akku-Pfeil zeigt ausschließlich die Flussrichtung.
- Abstand zwischen Haus, Akku und Statusbereich reduziert.
- Lange Einstellungsbeschriftungen sauber umbrechbar gestaltet.
- Kachelhöhen und Innenabstände vereinheitlicht.
- Leistung, Akku und Netz bleiben farblich und strukturell getrennt.
- `dashboard.html`, `widget.html` und `settingsWidget.html` bleiben erhalten.
- Logo und Beschreibung vollständig enthalten.

## 4.0.3

- Akkuleistung am Pfeil entfernt; Anzeige nur noch im Akku-Kasten.
- Akku-Pfeil kompakter gestaltet.
- Vertikale Abstände reduziert.
- Freigegebenes Dashboard-Design beibehalten.

## 4.0.2

- Feste Mindestbreite entfernt.
- Live- und Einstellungs-Dashboard passen sich an die VIS-Widgetbreite an.
- Leistung und Akku stehen bei mittlerer Breite nebeneinander; Netz darunter über volle Breite.
- Überlappende Beschriftungen und abgeschnittene Kacheln behoben.
- Desktop-Layout ab 1150 px weiterhin dreispaltig.

## 4.0.1

- Freigegebenes breites Dashboard tatsächlich umgesetzt.
- Alte Widget-Funktion vollständig ersetzt.
- Mindestbreite 1050 px verhindert unerwünschtes Zusammenklappen in VIS.
- Kombiniertes Dashboard unter `dashboard.html`.
- Ausgangsleistung aus `appOutputPower` und Hauslast-Zielwert getrennt.

## 3.2.0

- App-Ausgangsleistung und interne Systemvorgaben sauber getrennt.
- Ausgangsleistung wird aus passenden Maximal-/Limitfeldern der Anker-API erkannt.
- Hauslastvorgabe bleibt ein eigenständiger API-Wert.
- Interne 100-/200-W-Systemwerte werden nicht mehr als App-Ausgangsleistung angezeigt.
- Neuer Datenpunkt `settings.appOutputPowerSource`.
- Neuer Diagnose-Datenpunkt `settings.powerCandidatesJson`.
- Interne Leistungsdatenpunkte bleiben für Skripte erhalten.
- Logo und Beschreibung vollständig enthalten.

## 3.1.0

- Einstellungs-Dashboard vollständig vereinfacht.
- Nur noch verständliche, App-nahe Werte sichtbar.
- Gruppierung in Leistung, Akku und Netz.
- System-Ausgangsleistung und voreingestellte Systemleistung aus dem Widget entfernt.
- Interne Datenpunkte bleiben für Skripte erhalten.
- Deutlich größere Kacheln, Schriften und Werte.
- Ausgangsleistung nutzt zuerst den direkten Anker-Ausgangsleistungswert.
- Live-Widget unverändert.
- Logo und Beschreibung vollständig enthalten.

## 3.0.0

- Live-Widget vollständig als großformatiges Dashboard neu gestaltet.
- Deutlich größere Schriften, Werte, Icons und Pfeile.
- Haus bleibt zentraler Bezugspunkt des Energieflusses.
- Akku direkt unter dem Haus mit gut sichtbarem Ladebalken.
- Statuskarten vergrößert und tabletfreundlich gestaltet.
- Einstellungs-Widget von Tabelle auf große Kacheln umgestellt.
- Einstellwerte auch aus größerer Entfernung lesbar.
- Logo, Beschreibung, README und npm/ioBroker-Metadaten aktualisiert.

## 2.8.2

- Haus wieder als zentraler Bezugspunkt des Energieflusses.
- Solar und Netz sind direkt mit dem Haus verbunden.
- Akku kompakt unmittelbar unter dem Haus angeordnet.
- Große Leerfläche gegenüber 2.8.0 deutlich reduziert.
- Dynamische Pfeile für Laden, Entladen, Netzbezug und Einspeisung beibehalten.
- Einstellungs-Widget unverändert.
- Logo und Beschreibung vollständig enthalten.

## 2.8.1

- Energiefluss kompakt in einer Zeile angeordnet.
- Akku steht direkt neben Solar, Haus und Netz.
- Große ungenutzte Mittelzone entfernt.
- Abstände, Schriftgrößen und Statuskarten verkleinert.
- Widgethöhe deutlich reduziert.
- Mobile Darstellung bleibt vertikal responsiv.
- Logo und Beschreibung vollständig enthalten.

## 2.8.0

- Vollständiger Energiefluss mit Solar, Haus, Netz und Akku.
- Dynamische Pfeile für Netzbezug, Einspeisung, Laden und Entladen.
- Akku-Knoten mit SOC, Leistung, Temperatur und Füllbalken.
- Anlagenbewertung mit Warnungen für MQTT, Offline-Geräte, niedrigen SOC und erhöhte Temperatur.
- Responsive Darstellung beibehalten.
- Schreibzugriffe und Mini-Charts bewusst noch nicht aktiviert.
- Logo und Beschreibung vollständig enthalten.

## 2.7.1

- Neues Einstellungs-Widget je Site unter `settingsWidget.html`.
- Zeigt Ausgangsleistungen, Hauslast-Vorgaben, SOC-Grenzen und AC-Eingangsgrenze.
- Zeigt Lade-, Einspeise- und Entlademodi.
- Widget ist ausdrücklich nur lesbar.
- Live-Widget, Diagnose und Einstellungs-Widget bleiben getrennt.
- Logo und Beschreibung vollständig enthalten.

## 2.7.0

- Neuer read-only Bereich `sites.<site-id>.settings`.
- Ausgangsleistung und System-Ausgangsleistung werden ausgelesen.
- Hauslast-Vorgabe und voreingestellte Systemleistung werden ausgelesen.
- Ladeobergrenze und Entladeuntergrenze werden ausgelesen.
- AC-Eingangsgrenze und Abschaltgrenzen werden ausgelesen.
- Individuelles Laden, Einspeisesperre, priorisierte Entladung und Netzladen werden als Status bereitgestellt.
- Es werden noch keine Einstellungen an Anker geschrieben.
- Logo und Beschreibung vollständig aktualisiert.

## 2.6.4

- Doppelte Anzeige von Akku, Solar, Netzbezug und Batterieleistung entfernt.
- Akku wird nur noch einmal mit Ladezustand, Modus, Leistung und Temperatur angezeigt.
- Netzpfeil zeigt bei Netzbezug zum Haus und bei Einspeisung zum Netz.
- Statusbereich kompakter gestaltet.
- Responsive Darstellung beibehalten.
- Logo und Beschreibung vollständig enthalten.

## 2.6.3

- Solarbank-4-Hausleistung verwendet jetzt `home_demand_total` beziehungsweise `home_demand`.
- `power.home` zeigt den gesamten Hausverbrauch und nicht nur den Solarbank-AC-Ausgang.
- PV-Leistung wird weiterhin aus PV-Eingang oder Solarbank-Ausgang plus Batterieladung ermittelt.
- Fallback-Hausverbrauch wird aus Solarbank-Ausgang plus Netzbezug minus Einspeisung berechnet.
- Logo und Beschreibung vollständig enthalten.

## 2.6.2

- Solarbank 4 wird anhand ihrer charakteristischen MQTT-Felder erkannt.
- Die Erkennung ist nicht mehr von unvollständigen Cloud-Metadaten abhängig.
- Batterieladung/-entladung wird aus den vorzeichenbehafteten MQTT-Werten gelesen.
- Fehlender PV-Gesamtwert wird aus AC-Ausgang und Batterieleistung rekonstruiert.
- Exakte MQTT-Schlüssel verhindern versehentliche rekursive Fehlzuordnungen.
- Logo und Beschreibung bleiben vollständig enthalten.

## 2.6.1

- Solarbank-4-MQTT-Zuordnung korrigiert.
- PV-Eingang wird aus `input_power` beziehungsweise den vier PV-Kanälen gelesen.
- Hausleistung wird aus der tatsächlichen AC-Ausgangsleistung gelesen.
- Batterieladung/-entladung wird aus dem vorzeichenbehafteten Batterie-Leistungswert abgeleitet.
- Veraltete Cloud-Netzwerte überschreiben bei aktiven SB4-MQTT-Livewerten nicht mehr die Anzeige.
- Solarbank-2-Zuordnung bleibt separat erhalten.
- Logo und Beschreibung unverändert vollständig enthalten.

## 2.6.0

- Anlagen-Widget vollständig neu gestaltet.
- Batterieanzeige mit dynamischem Füllstand und Warnfarben.
- Energiefluss zwischen Solar, Haus und Netz.
- Icons und klarere Farbcodierung.
- Responsive Darstellung für Desktop und Tablet.
- Statusanzeige für MQTT, Solarbank und Smart Meter.
- Firmwarestände und letzte Aktualisierung sichtbar.
- Logo und Beschreibung für npm/ioBroker erneut geprüft.

## 2.5.0

- Neues Anlagen-Widget je Site unter `sites.<site-id>.widget.html`.
- Anzeige von Solarleistung, Hausverbrauch, Netzbezug und Einspeisung.
- Anzeige von Batterieladung, Batterieentladung und Ladezustand.
- Anzeige von Batterie- und Gerätetemperatur.
- Anzeige von MQTT-, Solarbank- und Smart-Meter-Status.
- Anzeige der Firmwarestände.
- Bestehende Diagnose- und Kontoübersichten bleiben erhalten.

## 2.4.1

- Standortübergreifende Leistungs- und Batterie-Summen entfernt.
- `averageSoc` entfernt.
- Kontoübersicht zeigt nur noch Sites, Geräte und Online-/Offline-Status.
- Energiewerte bleiben ausschließlich innerhalb der jeweiligen Site.
- HTML-Tabelle zeigt die Werte weiterhin getrennt je Site.
- Veraltete Overview-Datenpunkte werden automatisch gelöscht.

## 2.4.0

- Neue zentrale Kontoübersicht unter `solix4.0.overview`.
- Summierte Solar-, Haus-, Netz- und Batterieleistungen aller Sites.
- Gesamtzähler für Sites und Geräte.
- Mittlerer Ladezustand aller verfügbaren Speicher.
- HTML-Gesamtübersicht für VIS und Admin.
- Bestehende Site- und Kompatibilitätsdatenpunkte bleiben unverändert.

## 2.3.2

- Veraltete Objektbäume `sites.<site-id>.devices.all` werden automatisch erkannt.
- Die alten Bäume werden rekursiv entfernt.
- Neue gruppierte Gerätebäume bleiben unverändert erhalten.
- Die Migration wird im Adapterlog dokumentiert.

## 2.3.1

- Unvollständiges Paket 2.3.0 korrigiert.
- Gruppierte Gerätebäume werden tatsächlich erzeugt.
- HTML-Diagnose wird tatsächlich erzeugt.
- Globale Geräte-, Online- und Offline-Zähler werden tatsächlich erzeugt.

## 2.2.0

- Vollständige Geräteübersicht je Site unter `sites.<id>.devices.all`.
- Stabile Geräteschlüssel aus der Seriennummer.
- Gerätetyp, Name, Modell, Generation, Firmware, Status und Online-Zustand.
- Online- und Offline-Gerätezähler je Site.
- Kompakte Textdiagnose je Site unter `sites.<id>.diagnosis.text`.
- Persistenz der Site-Tagesintegration beim Adapterende korrigiert.

## 2.1.1

- Site-Objektpfade verwenden jetzt die ersten acht Zeichen der Site-ID.
- Keine Site-Namen oder persönlichen Ortsbezeichnungen mehr in Objekt-IDs.
- Site-Namen bleiben unter `sites.<id>.info.name` verfügbar.
- Neue Datenpunkte `info.primary` und `info.deviceCount`.
- Objektpfade bleiben stabil, wenn der Site-Name in der Anker-App geändert wird.

## 2.1.0

- Alle Sites des Anker-Kontos werden parallel abgefragt.
- Eine gemeinsame MQTT-Sitzung aktualisiert Solarbanken und Smart Meter aller Sites.
- Neuer Objektbaum `sites.<Site-Name>` für jeden Standort.
- Eigene Leistungs-, PV-, Batterie-, Temperatur- und Tagesenergiewerte je Site.
- Persistente lokale Tagesintegration je Site.
- Geräteinformationen für Solarbank und Smart Meter je Site.
- Bestehende Haupt-Site-Datenpunkte bleiben vollständig kompatibel.

## 2.0.4

- Eigenes Adapterlogo ergänzt.
- Versions-, Titel-, Beschreibungs- und Repository-Metadaten korrigiert.
- Anzeige im npm-Installationsdialog verbessert.
- Kategorie Energie und Suchbegriffe ergänzt.

## 2.0.3

- Fehlerhaften Python-`-c`-Prüfcode aus 2.0.2 korrigiert.
- Vorhandenes `/usr/local/bin/python3.12` wird nun tatsächlich erkannt.
- Automatische Neuinstallation einer ungeeigneten Python-3.11-Laufzeit bleibt erhalten.

## 2.0.2

- Python 3.12 und 3.13 werden automatisch erkannt.
- `/usr/local/bin/python3.12` und `/usr/local/bin/python3.13` werden berücksichtigt.
- Versionsgebundene Python-Programme werden vor dem allgemeinen `python3` geprüft.
- Python 3.11 wird wegen der Anforderungen von `anker-solix-api` abgelehnt.
- Eine zuvor mit einer ungeeigneten Python-Version erstellte Laufzeit wird automatisch neu aufgebaut.
- Das manuelle Setup-Skript verwendet dieselbe automatische Python-Auswahl.
- Verständliche Fehlermeldung, wenn kein Python >=3.12 verfügbar ist.

## 2.0.1

- GitHub-CI für Node.js 20/22 und Python 3.11/3.13.
- Automatischer GitHub-/npm-Release-Workflow.
- npm-Paketinhalt explizit über `files` begrenzt.
- `prepublishOnly`, Paket-Dry-Run und Provenance aktiviert.
- Issue-Vorlagen, Sicherheits- und Beitragsdokumentation ergänzt.

# Changelog

## 2.0.0

- JavaScript-Code in Konstanten, State-Schema und Diagnosefunktionen modularisiert.
- Diagnose um Abrufdauer, Erfolgs-/Fehlerzähler und Datenquelle erweitert.
- Automatischer Selbsttest ergänzt.
- Paketmetadaten und Dokumentation professionalisiert.
- Bestehende `solix4.0.*`-Datenpunkte bleiben kompatibel.
- MQTT-, Cloud-, PV-, Temperatur- und Tagesintegrationslogik aus 1.1.0 übernommen.

## 1.1.0

- PV1 bis PV4 als separate Liveleistungen.
- PV1 bis PV4 als lokal integrierte Tagesenergie.
- Erweiterte Temperaturerkennung aus MQTT, Geräte-Details und Cloud.
- Neue Temperatur-States für Gerät, Wechselrichter und Umgebung.
- Bestehende Tagesintegration bleibt updatefest erhalten.

## 1.0.1

- `BRIDGE_VERSION` in der Python-Bridge definiert.
- Fehler `NameError: name 'BRIDGE_VERSION' is not defined` behoben.

# Changelog

## 1.0.0

- Stable MQTT live-value support for SOLIX 4 / AE103
- Persistent local daily-energy integration across restarts and updates
- Automatic persistent Python setup and dependency validation
- Cloud fallback and rate-limit diagnostics
- Battery/module and health states
- Clean installation and update documentation
