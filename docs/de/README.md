# Anleitung: Felder, eigene Felder und Aufräumen

Diese Anleitung erklärt die Tabs **Felder**, **Eigene Felder** und **Aufräumen** in den Instanz-Einstellungen des Adapters. Damit legst du fest, welche Werte der Wetterstation als Datenpunkte angelegt werden, speicherst Werte, die der Adapter noch nicht kennt, und entfernst Datenpunkte, die nicht mehr gebraucht werden.

[English version](../en/README.md)

- [Grundlagen: Woher kommen die Felder?](#grundlagen)
- [Tab „Felder“](#fields)
- [Tab „Eigene Felder“](#eigene-felder)
- [Tab „Aufräumen“](#cleanup)
- [Typische Aufgaben](#aufgaben)
- [Fragen und Probleme](#faq)

<a id="grundlagen"></a>

## Grundlagen: Woher kommen die Felder?

Ein **Feld** ist ein einzelner Wert, den die Station liefert, z. B. die Außentemperatur. Jedes Feld hat einen **Stationsschlüssel**, also den Namen, unter dem die Station es schickt, und eine **Quelle**:

| Quelle         | Wie die Daten kommen                                                                                         | Beispiele für Stationsschlüssel      |
| -------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| `wunderground` | Listener: Die Station ruft regelmäßig den Adapter auf und schickt die Werte als URL-Parameter.               | `tempf`, `humidity`, `soilmoisture2` |
| `ecowitt`      | Listener: wie oben, im Ecowitt-Format.                                                                       | `tempinf`, `soil_ec3`                |
| `scheduler`    | Scheduler: Der Adapter fragt die Station im eingestellten Intervall per TCP ab, nur die angehakten Abfragen. | `indoortemp`, `solarradiation`       |
| `gateway`      | Der Adapter fragt das Ecowitt-Gateway (WFC01-Bewässerungstimer) ab.                                          | `water_temp`, `flow_velocity`        |

Der Adapter merkt sich **jedes Feld, das je bei ihm angekommen ist**, im Datenpunkt `info.fields`: Quelle, Stationsschlüssel, zugeordneter Datenpunkt, Ziel-Datenpunkte, letzter Rohwert und wann das Feld zuerst und zuletzt empfangen wurde. Die Liste wird höchstens einmal pro Minute gespeichert, übersteht Neustarts und wird nicht automatisch bereinigt. Im Objektbaum siehst du sie über den Stift-Button von `info.fields`:

![info.fields im Objektbaum](../img/info-fields.png)

Wichtig:

- **Die Station wird nie nach ihren Feldern gefragt.** Ein Feld erscheint erst, wenn die Station es geschickt hat. Ein neuer Sensor taucht also mit dem nächsten Datenpaket auf.
- Beim Scheduler gibt es nur Felder der angehakten Abfragen. Ist z. B. „Maximalwerte abrufen“ aus, gibt es keine Max-Felder.
- Ein Scheduler-Feld kann mehrere Ziel-Datenpunkte haben: `indoortemp` aus den aktuellen Werten und aus den Max-Werten ist **ein** Feld mit den Zielen `weather.current.indoortemp` und `weather.maxvalues.absolut.indoortemp`.
- Sensoren, die angemeldet, aber nicht verbunden sind, schickt die Station mit einem Platzhalter (`-9999` bzw. `0xffff`). Solche Felder stehen in `info.fields`, werden aber nicht geschrieben.
- Zugangsdaten und Protokollangaben der Station (`ID`, `PASSWORD`, `PASSKEY`, `action`, `realtime`, `rtfreq`) stehen ohne ihren Wert in `info.fields` und tauchen nicht in der Feldtabelle auf.

<a id="fields"></a>

## Tab „Felder“

![Tab „Felder“](../img/fields-tab.png)

### Feldmodus

- **Alle bekannten Felder anlegen** (Standard): Jedes Feld, das der Adapter kennt, wird als Datenpunkt angelegt, so wie in früheren Versionen. In der Feldtabelle kannst du einzelne Felder ausschalten.
- **Nur in der Tabelle aktivierte Felder**: Es werden nur Felder geschrieben, die in der Feldtabelle stehen und eingeschaltet sind. Alles andere wird ignoriert.

### Kanalgruppen

Mit den drei Schaltern schaltest du ganze Gruppen auf einmal aus:

- **Aktuelle Werte (weather.current)**
- **Tageswerte (weather.daily)**
- **Sensor-Batterie und -Signal (weather.info)**

Eine ausgeschaltete Gruppe gewinnt immer, auch über eingeschaltete Zeilen der Feldtabelle. Max- und Min-Werte (`weather.maxvalues`, `weather.minvalues`) liefert nur der Scheduler; sie schaltest du im Tab **Scheduler-Einstellungen** über die Abfragen „Maximalwerte abrufen“, „Minimalwerte abrufen“ usw.

### Feldtabelle

Die Tabelle hat eine Zeile pro Quelle und Stationsschlüssel:

| Spalte            | Bedeutung                                                                    |
| ----------------- | ---------------------------------------------------------------------------- |
| Aktiv             | Schalter: Wird das Feld geschrieben?                                         |
| Quelle            | `wunderground`, `ecowitt`, `scheduler` oder `gateway`                        |
| Stationsschlüssel | Name, unter dem die Station das Feld schickt                                 |
| Datenpunkt        | Feld des Adapters, dem der Schlüssel zugeordnet ist (leer: unbekanntes Feld) |
| Ziel-Datenpunkte  | Datenpunkte, in die das Feld geschrieben wird                                |

Nur der Schalter „Aktiv“ lässt sich ändern. Zeilen kommen ausschließlich über den Button **Empfangene Felder übernehmen** in die Tabelle:

1. Die Instanz muss laufen und schon Daten der Station empfangen haben.
2. Klicke auf **Empfangene Felder übernehmen**. Der Adapter übernimmt alle Felder aus `info.fields` in die Tabelle. Die Station wird dabei nicht abgefragt.
    - Bestehende Zeilen behalten ihren Schalter.
    - Neue Felder kommen eingeschaltet dazu, wenn der Feldmodus „Alle bekannten Felder anlegen“ ist, und ausgeschaltet bei „Nur in der Tabelle aktivierte Felder“.
3. Schalte die gewünschten Felder ein oder aus und **speichere**. Die Instanz startet neu und verwendet die neuen Einstellungen.

Ausschalten stoppt nur die Aktualisierung. Der bisherige Datenpunkt bleibt mit seinem letzten Wert stehen, bis du ihn im Tab „Aufräumen“ löschst.

Felder ohne zugeordneten Datenpunkt (Spalte „Datenpunkt“ leer) kennt der Adapter noch nicht. Ihr Schalter hat keine Wirkung, siehe [Ein neuer Sensor wird nicht erkannt](#neuer-sensor).

<a id="eigene-felder"></a>

## Tab „Eigene Felder“

Schickt die Station ein Feld, das der Adapter noch nicht kennt (z. B. von einem neuen Sensor), kannst du es hier selbst einem Datenpunkt zuordnen. Eigene Felder landen immer im Kanal `weather.custom`, z. B. `weather.custom.pm25_ch1`. So kommen sie nie einem eingebauten Feld in die Quere.

1. Klicke auf **Unbekannte Felder laden**. Die Instanz muss laufen. Die Tabelle zeigt alle bisher empfangenen Felder ohne Felddefinition, mit einem Vorschlag. Neue Zeilen sind ausgeschaltet.
2. Prüfe je Zeile die **Art**. Der Vorschlag ergibt sich aus dem Stationsschlüssel (z. B. `…tempf` → Temperatur, `…rain…` → Regen) und dem Beispielwert:
    - **Temperatur (°F)**, **Regen (in)**, **Luftdruck (inHg)**, **Windgeschwindigkeit (mph)**, **Sonneneinstrahlung (W/m²)**: Die Station schickt diese Werte in US-Einheiten. Der Adapter rechnet sie um und zeigt sie in der Einheit aus dem Tab „Einheiten-Einstellungen“ an, genau wie eingebaute Felder.
    - **Feuchte (%)**: Wert in Prozent, ohne Umrechnung.
    - **Zahl**: Wert ohne Umrechnung. Die **Einheit** wählst du aus der Liste (dieselben Einheiten wie bei eingebauten Feldern) oder tippst sie frei ein, z. B. `µg/m³` für Feinstaub. Bei allen anderen Arten ist das Feld gesperrt.
    - **Text**: für Werte, die keine Zahl sind, z. B. Modellnamen.
3. Schalte die gewünschten Zeilen auf **Aktiv** und speichere. Die Instanz startet neu. Mit dem nächsten Datenpaket der Station legt der Adapter die Datenpunkte an.

    ![Tab „Eigene Felder“ mit zwei aktiven Feldern](../img/custom-fields-tab.png)

Gut zu wissen:

- Eigene Felder gibt es nur für den Listener (Wunderground und Ecowitt). Scheduler und Gateway liefern feste Datenstrukturen.
- Der **Beispielwert** stammt vom Laden der Tabelle. Den aktuellen Wert siehst du im Datenpunkt bzw. in `info.fields`.
- Meldet die Station `-9999` (Sensor nicht verbunden) oder bei einer Zahl-Art einen Text, wird der Wert übersprungen.
- Änderst du die Art später, passt der Adapter den Datenpunkt beim nächsten Wert an (Typ und Einheit). Bereits aufgezeichnete Historie wird nicht umgerechnet.
- Kennt eine spätere Version des Adapters das Feld, schreibt sie es in den normalen Datenpunkt. Die Zeile verschwindet beim nächsten **Unbekannte Felder laden**, der alte Datenpunkt unter `weather.custom` taucht dann im Tab „Aufräumen“ auf.
- Über den Link **Feld melden, damit es in den Adapter eingebaut wird** öffnest du ein vorbereitetes Formular auf GitHub.

<a id="cleanup"></a>

## Tab „Aufräumen“

Der Tab findet Datenpunkte, die der Adapter nicht mehr schreibt, und löscht sie nach Bestätigung.

1. Gib unter **Tage ohne Aktualisierung** an, wie lange ein Datenpunkt keinen neuen Wert bekommen haben muss (Standard 30). Das gilt für alle Gründe: Kürzlich aktualisierte Datenpunkte erscheinen nie, auch nicht als „Ausgeschaltet“. Gerade erst ausgeschaltete Datenpunkte tauchen deshalb erst nach dieser Anzahl Tage auf; stelle z. B. 1 ein und suche am nächsten Tag.
2. Klicke auf **Veraltete Datenpunkte suchen**. Die Instanz muss laufen. Die Tabelle zeigt alle Kandidaten mit Grund:
    - **Ausgeschaltet**: Die Kanalgruppe oder das Feld ist im Tab „Felder“ ausgeschaltet, oder es ist ein Max-/Min-Wert, dessen Scheduler-Abfrage (oder der ganze Scheduler) aus ist.
    - **Nicht aktualisiert**: Seit mehr als der angegebenen Anzahl Tage kein neuer Wert.
    - **Nie aktualisiert**: Der Datenpunkt hat gar keinen Wert.
    - **Keine Felddefinition**: Der Datenpunkt gehört zu einem Feld, das der Adapter nicht mehr kennt.

    ![Tab „Aufräumen“ mit Suchergebnis](../img/cleanup-tab.png)

3. Prüfe die Liste. Die Spalte **Benutzt von** zeigt andere Adapter mit Einstellungen für diesen Datenpunkt, z. B. `sql.0` oder `history.0` für eine Historie. Solche Datenpunkte sind **nicht** vorausgewählt.
4. Setze oder entferne die Haken in der Spalte **Löschen**, oder alle auf einmal mit **Alle auswählen** / **Alle abwählen** (das gilt für die ganze Liste, auch für Zeilen, die ein Tabellenfilter gerade ausblendet). Tipp: Mit dem Export-Button der Tabelle sicherst du die Liste vorher als CSV.
5. Klicke auf **Ausgewählte Datenpunkte löschen** und bestätige die Warnung.

    ![Bestätigung vor dem Löschen](../img/cleanup-confirm.png)

Was dabei passiert:

- Der Adapter sucht vor dem Löschen **erneut**. Gelöscht wird nur, was angehakt **und** weiterhin veraltet ist. Ein Datenpunkt, der inzwischen wieder Werte bekommt, bleibt erhalten.
- Die eigenen Datenpunkte des Adapters (`info.fields`, `info.last_update`, `info.last_listener_update`, `info.softwaretype`) und die Kanäle werden nie angeboten.
- Mit dem Datenpunkt verschwinden sein Wert und seine Einstellungen, z. B. die Historie-Einstellung. **Bereits aufgezeichnete Historiendaten, Skripte und Visualisierungen bleiben an die alte ID gebunden** und finden den Datenpunkt danach nicht mehr.
- Schickt die Station das Feld später wieder, legt der Adapter den Datenpunkt neu an (ohne die alten Einstellungen).

Die Suche verwendet die **gespeicherten** Einstellungen der laufenden Instanz. Wenn du im Tab „Felder“ etwas änderst, speichere zuerst und suche danach.

<a id="aufgaben"></a>

## Typische Aufgaben

### Nur bestimmte Werte anlegen

1. Tab „Felder“: **Empfangene Felder übernehmen**.
2. Feldmodus auf **Nur in der Tabelle aktivierte Felder** stellen.
3. In der Tabelle nur die gewünschten Felder einschalten, speichern.
4. Tab „Aufräumen“: **Veraltete Datenpunkte suchen**. Die nicht mehr gewünschten Datenpunkte erscheinen als „Ausgeschaltet“, sobald sie länger als die eingestellte Anzahl Tage keinen Wert mehr bekommen haben (z. B. 1 Tag), und können dann gelöscht werden.

Achtung: Im Modus „Nur in der Tabelle aktivierte Felder“ brauchen auch Scheduler-Felder wie die Firmware-Version (`softwaretype`) eine eingeschaltete Zeile.

### Einzelne Werte abschalten

Feldmodus bleibt auf **Alle bekannten Felder anlegen**. **Empfangene Felder übernehmen**, die unerwünschten Felder ausschalten, speichern. Optional danach im Tab „Aufräumen“ löschen.

Hinweis: `weather.current.windheading` (Himmelsrichtung) wird aus `winddir` berechnet. Wer `winddir` ausschaltet, bekommt auch keine Himmelsrichtung mehr.

### Batterie- und Signalwerte nicht anlegen

Im Tab „Felder“ die Kanalgruppe **Sensor-Batterie und -Signal (weather.info)** ausschalten und speichern.

### Alte Sensoren und Datenpunkte loswerden

Tab „Aufräumen“: **Veraltete Datenpunkte suchen**, Liste prüfen, **Ausgewählte Datenpunkte löschen**. Datenpunkte mit Historie sind nicht vorausgewählt; hake sie nur an, wenn du die Historie nicht mehr brauchst.

<a id="neuer-sensor"></a>

### Ein neuer Sensor wird nicht erkannt

1. Prüfe, ob die Station die Werte überhaupt schickt: In `info.fields` muss ein Eintrag mit dem Stationsschlüssel stehen. Im Log erscheint beim ersten Empfang einmalig „New unmapped field received from …“.
2. Steht dort `"datafield": null`, kennt der Adapter das Feld noch nicht. Du kannst es sofort im [Tab „Eigene Felder“](#eigene-felder) selbst einem Datenpunkt zuordnen. Damit es fest eingebaut wird, melde es bitte über das [Formular auf GitHub](https://github.com/phifogg/ioBroker.sainlogic/issues/new?template=new_field.yml) und füge den Eintrag aus `info.fields` an.
3. Steht das Feld gar nicht in `info.fields`, schickt die Station es nicht. Prüfe den Sensor in der App der Station. Beim Listener liefert das Ecowitt-Protokoll oft mehr Felder als Wunderground.

### Nach einem Wechsel des Protokolls oder der Station

`info.fields` behält die Felder der alten Quelle, und die Feldtabelle behält ihre Zeilen. Das stört nicht: Zeilen einer Quelle, die nichts mehr schickt, haben keine Wirkung. Alte Datenpunkte, die nicht mehr aktualisiert werden, findest du nach der eingestellten Anzahl Tage im Tab „Aufräumen“.

<a id="faq"></a>

## Fragen und Probleme

**Ein Feld steht nicht in der Feldtabelle.**
Die Tabelle enthält nur Felder, die schon empfangen wurden. Warte auf das nächste Datenpaket der Station (bzw. das nächste Scheduler-Intervall) und klicke erneut auf **Empfangene Felder übernehmen**.

**Der Button meldet einen Fehler.**
Die Buttons in allen drei Tabs brauchen eine laufende Instanz. Starte die Instanz und versuche es erneut.

**„Unbekannte Felder laden“ bringt eine leere Tabelle.**
Die Station hat bisher nur Felder geschickt, die der Adapter kennt. Dann gibt es nichts zuzuordnen.

**Ich habe ein Feld ausgeschaltet, der Datenpunkt ist aber noch da.**
Das ist gewollt: Ausschalten stoppt nur die Aktualisierung. Löschen geht im Tab „Aufräumen“.

**Nach einem Update zeigt der Admin noch alte oder englische Beschriftungen.**
Der Admin behält Übersetzungen, die er schon geladen hat, bis die Seite neu geladen wird. Lade die Admin-Seite im Browser neu (F5 bzw. Strg+Shift+R).
