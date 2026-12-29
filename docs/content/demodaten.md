# Demodaten: Bahn und Wetter

Wie pünktlich sind Züge, und was macht das Wetter mit ihnen? Die Demo beantwortet das mit offenen Daten der letzten zwölf Monate.
In den ersten Tagen eines Monats kommt der vorige dazu, der älteste fällt weg. Unter **Quellen → Bahn** siehst du den aktuellen Zeitraum, unter **Zeitpläne → Bahn**, wann das Lakehouse nach neuen Daten sucht und wie die letzten Läufe ausgegangen sind.
Ein neuer Monat wird geprüft, bevor er dazukommt. Ist er unvollständig, bleibt der bisherige Stand.

| | Bahn | Wetter |
| --- | --- | --- |
| Inhalt | jeder Halt mit geplanter und tatsächlicher Zeit, Verspätung und Ausfall | Temperatur, Niederschlag und Böen je Stunde |
| Umfang | 100 Bahnhöfe mit den meisten Fernzügen | 60 Wetterstationen in der Nähe |
| Herausgeber | Deutsche Bahn, archiviert von [piebro/deutsche-bahn-data](https://github.com/piebro/deutsche-bahn-data) | [Deutscher Wetterdienst](https://opendata.dwd.de/climate_environment/CDC/) |
| Lizenz | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.de) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.de) |

Quellenangabe: „Daten: Deutsche Bahn und Deutscher Wetterdienst, CC BY 4.0, bearbeitet“.

## Tabellen

| Name | Inhalt |
| --- | --- |
| `rohdaten.bahn_halte` | jeder Halt, wie geliefert |
| `rohdaten.bahn_bahnhoefe` | die 100 Bahnhöfe und ihre nächste Wetterstation |
| `rohdaten.wetter_messwerte` | stündliche Messwerte, wie geliefert |
| `auswertung.wetter_je_stunde` | Wetter in deutscher Zeit mit einer Wetterlage |
| `auswertung.bahn_halte_mit_wetter` | jeder Halt mit Bahnhof, Verspätung und Wetter |
| `auswertung.bahn_puenktlichkeit` | Anzahlen je Tag, Stunde, Bahnhof, Zugart und Wetterlage; Grundlage der Berichte |

## So ist gezählt

- **Pünktlich** ist ein Halt mit weniger als 6 Minuten Verspätung bei der Abfahrt, am letzten Halt bei der Ankunft.
- **Ausgefallene** Halte zählen weder als pünktlich noch als verspätet, sie haben eine eigene Spalte.
- **Wetterlage** ist das stärkste Merkmal der Stunde: Sturm, Schnee, Starkregen, Regen, Frost, Hitze oder trocken. „Unbekannt“ heißt, dass ein Messwert fehlt.

## Grenzen der Daten

- Es sind keine amtlichen Zahlen: Auswahl und Zählweise unterscheiden sich von der Statistik der Deutschen Bahn.
- Das Archiv hat Lücken, die größte im Juli 2026 mit etwa 102 Stunden.
- Das Wetter wird bis zu 40 km vom Bahnhof entfernt gemessen.
- Ein Zusammenhang zwischen Wetter und Verspätung ist kein Beweis für die Ursache.
