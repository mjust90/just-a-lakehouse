# Quellen

Eine Quelle ist ein Ort, von dem Daten kommen. Unter **Quellen** steht für jede eine Karte, zum Beispiel mit ihrem Stand und den Tabellen. Herausgeber und Lizenz findest du hinter dem kleinen *i*.

| Art | So nutzt du sie |
| --- | --- |
| **Datenbank** | direkt abfragen, ohne sie zu kopieren, oder einzelne Tabellen importieren |
| **Datei** | wird hochgeladen und ist danach eine Tabelle im Lakehouse |
| **API** | wird nach Zeitplan geladen und ist danach eine Tabelle im Lakehouse |

## Quellen hinzufügen (für Admins)

Unter **Quellen** stehen oben die Wege zum Hinzufügen. Neue Daten sehen zuerst nur Admins, bis du sie [freigibst](freigaben.md).

### Datei hochladen

1. Wähle eine Datei: CSV, TXT, JSON oder Excel (`.xlsx`), bis 25 MB und 500.000 Zeilen.
2. Prüf in der Vorschau Trennzeichen, Spaltennamen und Typen. Spalten kannst du weglassen.
3. Speichere und gib die Tabelle bei Bedarf über **Für andere freigeben** frei.

Schließt du das Fenster zu früh, steht der Upload als **Unvollständig** unter Quellen. Dort kannst du ihn verwerfen. Derselbe Tabellenname ersetzt einen früheren Upload,
Freigaben und Verlauf bleiben erhalten.

In der öffentlichen Demo probierst du den Ablauf mit Beispieldateien aus. Eigene Dateien nimmt sie nicht an, und die Tabelle siehst nur du, bis dein Besuch endet.

### Datenbank verbinden

Möglich sind PostgreSQL und MySQL. Leg dafür in der Datenbank ein eigenes Konto an, das nur lesen darf.

1. Trag Adresse, Benutzer und Passwort ein. Das Passwort wird schon in deinem Browser verschlüsselt und nie wieder angezeigt.
2. Warte einige Sekunden, bis die Verbindung steht.
3. Wähle die Tabellen und wer sie lesen darf.

Verbundene Datenbanken lassen sich nur lesen, nicht ändern.

### API verbinden

Möglich sind öffentliche Adressen mit `https://`, die JSON liefern, ohne Anmeldung oder mit einem festen Schlüssel.

1. Trag die Adresse ein und, falls nötig, den Schlüssel. Auch er wird verschlüsselt gespeichert.
2. Wähle in der Vorschau die Spalten und ihre Typen.
3. Leg fest, wann geladen wird: stündlich, täglich, wöchentlich oder monatlich, mit Uhrzeit.

Jeder Lauf ersetzt den Inhalt der Tabelle. Schlägt einer fehl, bleibt der letzte Stand erhalten, und der Grund steht beim [Zeitplan](#zeitplane-verwalten).

### Tabelle importieren

**Nach Iceberg importieren** kopiert eine Tabelle aus einer Datenbank ins Lakehouse, zum Beispiel um einen Stand festzuhalten. Ein weiterer Import ersetzt die Daten,
der frühere Stand bleibt im Verlauf. Lass das Fenster offen, bis der Import fertig ist.

### Tabellen nach Zeitplan importieren (für Admins)

Tabellen einer verbundenen Datenbank können sich von selbst aktualisieren, auch wenn niemand angemeldet ist.

1. Öffne die Datenbank unter **Quellen**.
2. Wähle unter **Import einrichten** die Tabellen und wann sie importiert werden.
3. Speichere. Der erste Import startet sofort.

Jeder Import ersetzt den Inhalt vollständig. Schlägt einer fehl, bleibt der letzte Stand erhalten.

### Zeitpläne verwalten

Unter **Zeitpläne** steht jede Quelle, die von selbst lädt: mit Status, nächstem und letztem Lauf und Ergebnis. Ein Klick auf die Quelle zeigt ihre Läufe, bei einem Fehler mit Grund.

Admins können dort

- den Rhythmus ändern: stündlich, täglich, wöchentlich oder monatlich, mit Uhrzeit (deutsche Zeit). Speichern startet keinen Lauf, der neue Plan gilt ab dem nächsten Termin.
- einen Zeitplan **Pausieren** und **Fortsetzen**. Die Daten bleiben abfragbar.
- mit **Jetzt ausführen** sofort laden, auch wenn der Zeitplan pausiert.

Alle anderen sehen die Zeitpläne der Quellen, die sie lesen dürfen.
