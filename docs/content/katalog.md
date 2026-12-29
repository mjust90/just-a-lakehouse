# Daten finden

Der **Katalog** zeigt alle Daten, die du lesen darfst: die Tabellen im Lakehouse und die direkt verbundenen Datenbanken.

## Aufbau

Tabellen liegen in Schemas, ähnlich wie Dateien in Ordnern:

- **`rohdaten`:** Daten so, wie sie geliefert wurden.
- **`auswertung`:** aufbereitete Daten. Für Berichte und eigene Fragen ist das meist der beste Einstieg.
- **`import_…`:** Kopien aus einer Quelle, hochgeladene Dateien und geladene APIs. Diese Bereiche sind geschützt, bis jemand die Tabelle freigibt.

## Eine Tabelle verstehen

| Reiter | Inhalt |
| --- | --- |
| **Übersicht** | Beschreibung, Spalten mit Typ, Kennzahlen |
| **Vorschau** | die ersten Zeilen |
| **Details** | technische Eigenschaften |
| **Verlauf** | jede Änderung der Tabelle; **Stand abfragen** öffnet einen früheren Stand |
| **Freigaben** | wer die Tabelle lesen darf, siehe [Freigaben](freigaben.md) |

Einen Verlauf gibt es nur für Tabellen im Lakehouse, nicht für Views und verbundene Datenbanken.

## Weiter damit

An jeder Tabelle stehen **Bericht erstellen** und **Mit SQL abfragen**. Die Abfrage wird nur vorbereitet, ausgeführt wird sie erst mit deinem Klick.
