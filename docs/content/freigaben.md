# Freigaben

Freigaben legen fest, wer welche Daten lesen oder ändern darf. Sie gelten überall gleich: im Katalog, in SQL, in Berichten und in Dashboards.

Unter **Freigaben** an einer Tabelle siehst du, wer Zugriff hat, sofern du das sehen darfst.

| Recht | Erlaubt |
| --- | --- |
| **Lesen** | Daten abfragen |
| **Lesen und schreiben** | zusätzlich Zeilen einfügen, ändern und löschen |
| **Tabellen anlegen** | neue Tabellen in einem Schema anlegen |

## Daten freigeben (für Admins)

Öffne die Tabelle oder das Schema im Katalog und wähle **Freigeben**. Mit **Entziehen** nimmst du ein Recht zurück.

- **Schema oder Tabelle:** Ein Recht am Schema gilt für alles darin, auch für spätere Tabellen.
- **Grundeinstellung:** So markierte Rechte gehören zur Einrichtung und lassen sich hier nicht entziehen.
- **Views:** Wer eine View lesen soll, braucht auch Zugriff auf die Tabellen dahinter.
- **Verbundene Datenbanken:** Wer sie lesen darf, legst du unter **Quellen** fest.
- **Dauer:** Eine Änderung wirkt nach etwa zehn Sekunden.
