# Anleitung: Felder und Aufräumen

Diese Anleitung erklärt die Tabs **Felder** und **Aufräumen** in den Instanz-Einstellungen des Adapters. Damit legst du fest, welche Werte der Wetterstation als Datenpunkte angelegt werden, speicherst Werte, die der Adapter noch nicht kennt, als eigene Felder und entfernst Datenpunkte, die nicht mehr gebraucht werden.

Der Tab „Felder“ braucht **Admin 8 oder neuer**.

[English version](../en/README.md)

- [Grundlagen: Woher kommen die Felder?](#grundlagen)
- [Tab „Felder“](#fields)
- [Eigene Felder](#eigene-felder)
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
| `gateway`      | Der Adapter fragt das Ecowitt-Gateway (Wetterdaten, WFC01-Bewässerungstimer) ab.                                          | `water_temp`, `flow_velocity`        |

Der Adapter merkt sich **jedes Feld, das je bei ihm angekommen ist**, im Datenpunkt `info.fields`: Quelle, Stationsschlüssel, zugeordneter Datenpunkt, Ziel-Datenpunkte, letzter Rohwert und wann das Feld zuerst und zuletzt empfangen wurde. Die Liste wird höchstens einmal pro Minute gespeichert, übersteht Neustarts und wird nicht automatisch bereinigt. Im Objektbaum siehst du sie über den Stift-Button von `info.fields`:

![info.fields im Objektbaum](../img/info-fields.png)

Wichtig:

- **Die Station wird nie nach ihren Feldern gefragt.** Ein Feld erscheint erst, wenn die Station es geschickt hat. Ein neuer Sensor taucht also mit dem nächsten Datenpaket auf.
- Beim Scheduler gibt es nur Felder der angehakten Abfragen. Ist z. B. „Maximalwerte abrufen“ aus, gibt es keine Max-Felder.
- Ein Scheduler-Feld kann mehrere Ziel-Datenpunkte haben: `indoortemp` aus den aktuellen Werten und aus den Max-Werten ist **ein** Feld mit den Zielen `weather.current.indoortemp` und `weather.maxvalues.absolut.indoortemp`.
- Sensoren, die angemeldet, aber nicht verbunden sind, schickt die Station mit einem Platzhalter (`-9999` bzw. `0xffff`). Solche Felder stehen in `info.fields`, werden aber nicht geschrieben.
- Zugangsdaten und Protokollangaben der Station (`ID`, `PASSWORD`, `PASSKEY`, `action`, `realtime`, `rtfreq`) stehen ohne ihren Wert in `info.fields` und tauchen nicht in der Übersicht der Felder auf.

<a id="fields"></a>

## Tab „Felder“

![Tab „Felder“](../img/fields-tab.png)

### Feldmodus

- **Alle bekannten Felder anlegen** (Standard): Jedes Feld, das der Adapter kennt, wird als Datenpunkt angelegt, so wie in früheren Versionen. Einzelne Felder schaltest du in der Übersicht aus.
- **Nur unten eingeschaltete Felder**: Es werden nur Felder geschrieben, deren Schalter in der Übersicht eingeschaltet ist. Neu empfangene Felder bleiben aus, bis du sie einschaltest.

### Kanalgruppen

Mit den drei Schaltern schaltest du ganze Gruppen auf einmal aus:

- **Aktuelle Werte (weather.current)**
- **Tageswerte (weather.daily)**
- **Sensor-Batterie und -Signal (weather.info)**

Eine ausgeschaltete Gruppe hat immer Vorrang, auch vor eingeschalteten Feldern. Max- und Min-Werte (`weather.maxvalues`, `weather.minvalues`) liefert nur der Scheduler; sie schaltest du im Tab **Scheduler-Einstellungen** über die Abfragen „Maximalwerte abrufen“, „Minimalwerte abrufen“ usw.

### Empfangene Felder

Die Übersicht zeigt jedes Feld aus `info.fields`, gruppiert nach Kanal. Sie füllt sich von selbst, ein Button ist nicht nötig. Die Station wird dafür nicht abgefragt: Ein Feld erscheint erst, wenn die Station es geschickt hat.

| Spalte            | Bedeutung                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------- |
| An                | Schalter: Wird das Feld geschrieben?                                                                          |
| Status            | Ergebnis aller Einstellungen, siehe unten. Der Tooltip erklärt den Status.                                    |
| Stationsschlüssel | Name, unter dem die Station das Feld schickt                                                                  |
| Quelle            | `wunderground`, `ecowitt`, `scheduler` oder `gateway`. Nur zu sehen, wenn Felder aus mehreren Quellen kommen. |
| Ziel-Datenpunkt   | Name des Datenpunkts; der Kanal steht in der Gruppenzeile, die ganze ID im Tooltip                            |
| Wert              | Aktueller Wert mit Einheit, live aktualisiert. „(roh)“: noch kein Datenpunkt, Wert so wie von der Station     |
| Empfangen         | Wann das Feld zuletzt kam, oder „nicht mehr empfangen“                                                        |

Der **Status**:

- **Aktiv**: Das Feld wird geschrieben.
- **Gruppe aus**: Die Kanalgruppe ist oben ausgeschaltet. Das gilt unabhängig vom Schalter des Felds.
- **Aus**: Der Schalter des Felds ist aus.
- **Nicht eingeschaltet**: Feldmodus „Nur unten eingeschaltete Felder“, und das Feld wurde nie eingeschaltet.
- **Eigenes Feld** / **Eigenes Feld aus**: Ein Feld, das der Adapter nicht kennt, mit einem [eigenen Feld](#eigene-felder).
- **Unbekannt**: Der Adapter kennt das Feld nicht, und es gibt kein eigenes Feld dafür.

Der Status folgt den Einstellungen sofort, auch vor dem Speichern. Über **Suchen** und die Filter **Alle**, **Aktiv**, **Abgeschaltet** und **Unbekannte Schlüssel** findest du einzelne Felder. Schalte die gewünschten Felder ein oder aus und **speichere**. Die Instanz startet neu und verwendet die neuen Einstellungen.

Ausschalten stoppt nur die Aktualisierung. Der bisherige Datenpunkt bleibt mit seinem letzten Wert stehen, bis du ihn im Tab „Aufräumen“ löschst.

Felder, die einen Schalter haben, aber nicht mehr in `info.fields` stehen (z. B. von einem entfernten Sensor), zeigt die Übersicht mit „nicht mehr empfangen“. So bleibt ihr Schalter sichtbar.

<a id="eigene-felder"></a>

## Eigene Felder

Schickt die Station ein Feld, das der Adapter noch nicht kennt (z. B. von einem neuen Sensor), steht es in der Übersicht als **Unbekannt**, mit Schalter und Stift-Button. Du kannst es als eigenes Feld selbst in einen Datenpunkt schreiben lassen:

![Eigene Felder in der Übersicht](../img/custom-fields.png)

1. Klicke auf den **Stift** neben dem Ziel-Datenpunkt. Es öffnet sich der Dialog „Eigenes Feld …“.

    ![Dialog „Eigenes Feld“](../img/custom-field-dialog.png)

2. Prüfe die **Art**. Der Vorschlag ergibt sich aus dem Stationsschlüssel (z. B. `…tempf` → Temperatur, `…rain…` → Regen) und dem Beispielwert:
    - **Temperatur (°F)**, **Regen (in)**, **Luftdruck (inHg)**, **Windgeschwindigkeit (mph)**, **Sonneneinstrahlung (W/m²)**: Die Station schickt diese Werte in US-Einheiten. Der Adapter rechnet sie um und zeigt sie in der Einheit aus dem Tab „Einheiten-Einstellungen“ an, genau wie eingebaute Felder.
    - **Feuchte (%)**: Wert in Prozent, ohne Umrechnung.
    - **Zahl**: Wert ohne Umrechnung. Die **Einheit** wählst du aus der Liste (dieselben Einheiten wie bei eingebauten Feldern) oder tippst sie frei ein, z. B. `µg/m³` für Feinstaub.
    - **Text**: für Werte, die keine Zahl sind, z. B. Modellnamen.
3. Wähle den **Ziel-Datenpunkt**. Bleibt das Feld leer, schreibt der Adapter nach `weather.custom.<Schlüssel>`, z. B. `weather.custom.pm25_ch1`. Du kannst auch einen eigenen Datenpunkt innerhalb der Instanz angeben, z. B. `garten.boden.temperatur`:
    - mindestens Kanal und Name, durch Punkte getrennt, nur Buchstaben, Ziffern, `_` und `-`
    - nicht in den Kanälen der eingebauten Felder (`info`, `weather.current`, `weather.daily`, `weather.info`, `weather.maxvalues…`, `weather.minvalues…`), damit es keine Überschneidungen gibt
    - nicht derselbe Datenpunkt wie bei einem anderen eigenen Feld

    Der Dialog prüft das beim Tippen; bei einem Fehler ist **OK** gesperrt.

4. Klicke auf **OK**, schalte das Feld mit dem **Schalter** ein und **speichere**. Die Instanz startet neu. Mit dem nächsten Datenpaket der Station legt der Adapter den Datenpunkt an.

Gut zu wissen:

- Eigene Felder gibt es nur für den Listener (Wunderground und Ecowitt). Scheduler und Gateway liefern feste Datenstrukturen.
- **Ziel-Datenpunkt ändern:** ioBroker kann Datenpunkte nicht umbenennen. Der Adapter legt einen neuen Datenpunkt an, der alte bleibt mit seinen Werten stehen. Historie-Einstellungen, Skripte und Visualisierungen beziehen sich weiter auf die alte ID. Den alten Datenpunkt löschst du im Tab „Aufräumen“, er erscheint dort als „Keine Felddefinition“. Der Dialog weist darauf hin, wenn der bisherige Datenpunkt schon existiert.
- Meldet die Station `-9999` (Sensor nicht verbunden) oder bei einer Zahl-Art einen Text, wird der Wert übersprungen.
- Änderst du die Art später, passt der Adapter den Datenpunkt beim nächsten Wert an (Typ und Einheit). Bereits aufgezeichnete Historie wird nicht umgerechnet.
- Kennt eine spätere Version des Adapters das Feld, schreibt sie es in den normalen Datenpunkt; das eigene Feld hat dann keine Wirkung mehr. Den alten Datenpunkt findest du im Tab „Aufräumen“.
- Über den Link **Feld melden, damit es in den Adapter eingebaut wird** unter der Übersicht öffnest du ein vorbereitetes Formular auf GitHub.

<a id="cleanup"></a>

## Tab „Aufräumen“

Der Tab findet Datenpunkte, die der Adapter nicht mehr schreibt, und löscht sie nach Bestätigung.

1. Gib unter **Tage ohne Aktualisierung** an, wie lange ein Datenpunkt keinen neuen Wert bekommen haben muss (Standard 30). Das gilt für alle Gründe: Kürzlich aktualisierte Datenpunkte erscheinen nie, auch nicht als „Ausgeschaltet“. Gerade erst ausgeschaltete Datenpunkte tauchen deshalb erst nach dieser Anzahl Tage auf; stelle z. B. 1 ein und suche am nächsten Tag.
2. Klicke auf **Veraltete Datenpunkte suchen**. Die Instanz muss laufen. Die Tabelle zeigt alle Kandidaten mit Grund:
    - **Ausgeschaltet**: Die Kanalgruppe, das Feld oder das eigene Feld ist im Tab „Felder“ ausgeschaltet, oder es ist ein Max-/Min-Wert, dessen Scheduler-Abfrage (oder der ganze Scheduler) aus ist.
    - **Nicht aktualisiert**: Seit mehr als der angegebenen Anzahl Tage kein neuer Wert.
    - **Nie aktualisiert**: Der Datenpunkt hat gar keinen Wert.
    - **Keine Felddefinition**: Der Datenpunkt gehört zu einem Feld, das der Adapter nicht mehr kennt, z. B. der alte Datenpunkt eines eigenen Felds nach einer Änderung des Ziel-Datenpunkts.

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

1. Tab „Felder“: Feldmodus auf **Nur unten eingeschaltete Felder** stellen.
2. In der Übersicht nur die gewünschten Felder einschalten, speichern.
3. Tab „Aufräumen“: **Veraltete Datenpunkte suchen**. Die nicht mehr gewünschten Datenpunkte erscheinen als „Ausgeschaltet“, sobald sie länger als die eingestellte Anzahl Tage keinen Wert mehr bekommen haben (z. B. 1 Tag), und können dann gelöscht werden.

Achtung: Im Modus „Nur unten eingeschaltete Felder“ brauchen auch Scheduler-Felder wie die Firmware-Version (`softwaretype`) einen eingeschalteten Schalter. Neue Sensoren bleiben aus, bis du sie einschaltest.

### Einzelne Werte abschalten

Feldmodus bleibt auf **Alle bekannten Felder anlegen**. In der Übersicht die unerwünschten Felder ausschalten, speichern. Optional danach im Tab „Aufräumen“ löschen.

Hinweis: `weather.current.windheading` (Himmelsrichtung) wird aus `winddir` berechnet. Wer `winddir` ausschaltet, bekommt auch keine Himmelsrichtung mehr. Ebenso wird `weather.current.raining` aus den Regenraten `rain` und `rain_piezo` berechnet.

### Batterie- und Signalwerte nicht anlegen

Im Tab „Felder“ die Kanalgruppe **Sensor-Batterie und -Signal (weather.info)** ausschalten und speichern.

### Alte Sensoren und Datenpunkte loswerden

Tab „Aufräumen“: **Veraltete Datenpunkte suchen**, Liste prüfen, **Ausgewählte Datenpunkte löschen**. Datenpunkte mit Historie sind nicht vorausgewählt; hake sie nur an, wenn du die Historie nicht mehr brauchst.

<a id="neuer-sensor"></a>

### Ein neuer Sensor wird nicht erkannt

1. Prüfe, ob die Station die Werte überhaupt schickt: Das Feld muss in der Übersicht im Tab „Felder“ bzw. in `info.fields` stehen. Im Log erscheint beim ersten Empfang einmalig „New unmapped field received from …“.
2. Steht es dort als **Unbekannt** (in `info.fields`: `"datafield": null`), kennt der Adapter das Feld noch nicht. Du kannst es sofort als [eigenes Feld](#eigene-felder) speichern. Damit es fest eingebaut wird, melde es bitte über das [Formular auf GitHub](https://github.com/phifogg/ioBroker.sainlogic/issues/new?template=new_field.yml) und füge den Eintrag aus `info.fields` an.
3. Steht das Feld gar nicht da, schickt die Station es nicht. Prüfe den Sensor in der App der Station. Beim Listener liefert das Ecowitt-Protokoll oft mehr Felder als Wunderground.

### Nach einem Wechsel des Protokolls oder der Station

`info.fields` behält die Felder der alten Quelle, und ihre Schalter bleiben gespeichert. Das stört nicht: Einstellungen einer Quelle, die nichts mehr schickt, haben keine Wirkung. Alte Datenpunkte, die nicht mehr aktualisiert werden, findest du nach der eingestellten Anzahl Tage im Tab „Aufräumen“.

<a id="faq"></a>

## Fragen und Probleme

**Ein Feld steht nicht in der Übersicht.**
Die Übersicht enthält nur Felder, die schon empfangen wurden. Warte auf das nächste Datenpaket der Station (bzw. das nächste Scheduler-Intervall).

**Die Übersicht zeigt eine Fehlermeldung oder bleibt leer.**
Prüfe, ob Admin 8 oder neuer installiert ist. Ohne empfangene Daten zeigt die Übersicht nur den Hinweis, dass noch keine Felder empfangen wurden.

**Ein Button im Tab „Aufräumen“ meldet einen Fehler.**
Die Buttons brauchen eine laufende Instanz. Starte die Instanz und versuche es erneut.

**Ich habe ein Feld ausgeschaltet, der Datenpunkt ist aber noch da.**
Das ist gewollt: Ausschalten stoppt nur die Aktualisierung. Löschen geht im Tab „Aufräumen“.

**Nach einem Update zeigt der Admin noch die alte Übersicht oder alte Beschriftungen.**
Der Admin behält Komponenten und Übersetzungen, die er schon geladen hat, bis die Seite neu geladen wird. Lade die Admin-Seite im Browser neu (F5, notfalls Strg+Shift+R).
