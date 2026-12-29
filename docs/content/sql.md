# Mit SQL abfragen

Der **SQL-Editor** beantwortet Fragen, für die es noch keinen Bericht gibt.

1. Schreib eine Abfrage oder öffne sie über **Mit SQL abfragen** an einer Tabelle.
2. Klick auf **Ausführen** oder drück ⌘ + Enter beziehungsweise Strg + Enter. Ist ein Teil markiert, läuft nur dieser.
3. Lade das Ergebnis als CSV herunter, zeig es mit **Auf Startseite** als Einblick oder speichere die Abfrage als View.

Ein Beispiel mit den [Demodaten](demodaten.md): Wie pünktlich ist welche Zugart?

```sql
SELECT zugart,
       round(100e0 * sum(puenktlich) / sum(puenktlich + verspaetet), 1) AS prozent
FROM auswertung.bahn_puenktlichkeit
GROUP BY zugart
ORDER BY prozent DESC
```

## Gut zu wissen

- **Vorschläge:** Während du tippst, schlägt der Editor Tabellen, Spalten und Befehle vor. Tab übernimmt einen Vorschlag.
- **Eine Abfrage pro Ausführung:** Mehrere Abfragen legst du in eigene Tabs. Ein Doppelklick auf den Tab benennt ihn um.
- **Anzeige:** Der Editor zeigt höchstens 1.000 Zeilen. Bei großen Tabellen hilft `LIMIT`.
- **Verlauf:** Deine letzten 100 Abfragen findest du unter **Verlauf**. Tabs und Verlauf bleiben in diesem Browser.
- **Rechte:** Eine Abfrage läuft immer mit deinen Rechten. Ändern kannst du Daten nur, wenn du das darfst.
- **In der Demo** gibt es nur lesende Abfragen, und sie werden nach 60 Sekunden beendet.
