"""Page /legal of the whole lakehouse, open to everybody: legal notice, data sources, privacy.

What the software itself does (data sources, what it stores) is described here and has to stay true: check it whenever something
else is stored, logged or loaded. Who runs an installation, where, and on which legal basis only the operator knows. That text comes from
LEGAL_FILE, an HTML file written by the operator (example: docs/dev/legal-example.html). Without it the page says that it is missing.
Whoever opens a lakehouse to others is responsible for this text; nothing here is legal advice.
"""

import html
import os
from pathlib import Path

from demo import IDLE, LONGEST, page
from usage import KEEP

CONTACT = os.environ.get("LEGAL_CONTACT", "").strip() or None
QUESTIONS = f'</p><p>Fragen oder Anregungen? Schreib an <a href="mailto:{html.escape(CONTACT)}">{html.escape(CONTACT)}</a>.' if CONTACT else ""
OPERATOR = Path(os.environ["LEGAL_FILE"]).read_text() if os.environ.get("LEGAL_FILE") else """<section id="impressum"><h2>Impressum</h2>
<p>Für diese Installation ist kein Impressum hinterlegt. Wer sie für andere öffnet, ergänzt hier die eigenen Angaben und Datenschutzhinweise.</p></section>"""
CC_BY = '<a href="https://creativecommons.org/licenses/by/4.0/deed.de" rel="noreferrer">CC BY 4.0</a>'

SOURCES = f"""<section id="datenquellen"><h2>Datenquellen</h2>
<p>Die Beispieldaten im Lakehouse und in der Demo sind offene Daten. Sie enthalten keine personenbezogenen Daten. Zeitraum: die letzten zwölf Monate, einmal im Monat aktualisiert.</p>
<h3>Zugdaten</h3><p>Herausgeber: Deutsche Bahn (Schnittstelle „Timetables“), archiviert von <a href="https://huggingface.co/datasets/piebro/deutsche-bahn-data" rel="noreferrer">piebro/deutsche-bahn-data</a>. Lizenz: {CC_BY}.<br>
Auswahl: alle Halte an den 100 Bahnhöfen mit den meisten Fernzügen, auch von Regionalzügen, S-Bahnen und anderen Bahnunternehmen.<br>
Tabellen: <code>rohdaten.bahn_halte</code>, <code>rohdaten.bahn_bahnhoefe</code></p>
<h3>Wetterdaten</h3><p>Herausgeber: <a href="https://opendata.dwd.de/climate_environment/CDC/" rel="noreferrer">Deutscher Wetterdienst</a>, Climate Data Center. Lizenz: {CC_BY}.<br>
Auswahl: stündliche Werte zu Temperatur, Luftfeuchte, Niederschlag und Windböen von 60 Wetterstationen, jeweils die nächste zum Bahnhof.<br>
Tabelle: <code>rohdaten.wetter_messwerte</code>, direkt abfragbar in der Quelle <code>wetter</code></p>
<h3>Beispieldateien der Demo</h3><p>Selbst zusammengestellt: gesetzliche Feiertage nach den Feiertagsgesetzen der Länder, Sommerferien 2026 nach den Terminen der Länder, Großveranstaltungen 2026 nach den Angaben der Veranstalter. Alle Angaben ohne Gewähr.<br>
Dateien: <code>feiertage.csv</code>, <code>sommerferien-2026.xlsx</code>, <code>grossveranstaltungen.json</code></p>
<h3>Was bearbeitet wurde</h3><p>Die Spalten haben deutsche Namen, Ersatzbusse sind in der Auswertung ausgelassen, Bahn und Wetter sind je Bahnhof und Stunde verbunden, und aus den Messwerten ist eine Wetterlage abgeleitet. Das Ergebnis liegt in <code>auswertung.bahn_halte_mit_wetter</code>, <code>auswertung.wetter_je_stunde</code> und <code>auswertung.bahn_puenktlichkeit</code>. Einzelne Stunden fehlen im Archiv. Es sind keine amtlichen Statistiken, und weder die Deutsche Bahn noch der Deutsche Wetterdienst sind an diesem Angebot beteiligt.</p></section>"""

DEMO = f"""<h3>Wenn du die Demo nutzt</h3>
<p>Du brauchst kein Konto und musst nichts über dich angeben. Bitte gib keine persönlichen oder vertraulichen Daten ein, auch nicht in Abfragen oder Berichtstiteln.</p>
<p>Alle Besucher nutzen denselben technischen Demo-Nutzer. Damit deine Sitzung von anderen getrennt bleibt, setzt die Demo ein Cookie mit einer zufälligen Kennung (<code>sid</code>). Offene Abfragen, Verlauf und Ansicht liegen im Speicher deines Browser-Tabs. Beides verschwindet mit der Sitzung, spätestens beim Schließen des Tabs oder Browsers.</p>
<p>Berichte, die du speicherst, liegen nur im Arbeitsspeicher des Servers. Sie werden beim Abmelden gelöscht, nach {IDLE // 60} Minuten ohne Anfrage oder spätestens nach {LONGEST // 3600} Stunden.</p>
<h3 id="nutzungszahlen">Anonyme Nutzungszahlen der Demo</h3>
<p>Der Server zählt je Tag, wie viele Besuche es gab und in wie vielen davon die Führung, eine Abfrage, ein Bericht, eine Beispieldatei oder der Kontakt genutzt wurde. Gespeichert werden nur diese anonymen Summen, ohne Kennung, IP-Adresse oder Uhrzeit. Sie lassen sich keinem Besuch zuordnen und werden nach {KEEP} Tagen gelöscht.</p>"""

ACCOUNT = """<h3>Wenn du dich mit einem Konto anmeldest</h3>
<p>Konten legen nur Administratoren an. Gespeichert werden dein Benutzername, deine Gruppen und Rechte sowie, falls angegeben, Name und E-Mail-Adresse. Einzelne Bestandteile wie Superset führen davon eine eigene Kopie. Während einer Anmeldung merkt sich der Anmeldedienst auch deine IP-Adresse.</p>
<p>Dein Passwort wird nur als nicht umkehrbarer Prüfwert gespeichert. Nutzt du einen zweiten Faktor, speichert der Anmeldedienst den Schlüssel, mit dem er die Codes deiner Authenticator-App prüft, und den Gerätenamen, falls du einen angibst.</p>
<p>Berichte, die du speicherst, liegen mit deinem Benutzernamen auf dem Server. Geteilte Berichte sehen auch andere angemeldete Nutzer. Nutzt du Superset, speichert es dort deine Diagramme, deine Abfragen und ein Protokoll deiner Aktionen. Offene Abfragen, Verlauf und Ansicht bleiben im lokalen Speicher deines Browsers, bis du sie dort löschst.</p>"""


def legal_page(with_demo):
    return page("Impressum und Datenschutz", f"""<p class="legal-links"><a href="#impressum">Impressum</a><a href="#datenquellen">Datenquellen</a><a href="#datenschutz">Datenschutz</a></p>
{OPERATOR}{SOURCES}
<section id="datenschutz"><h2>Was das Lakehouse speichert</h2>
{DEMO if with_demo else ""}
{ACCOUNT}
<h3>Cookies und Speicher im Browser</h3><p>Es gibt nur Cookies für Anmeldung und Sitzung und den beschriebenen Speicher für deine Arbeit.</p>
<h3>Abfragen und technische Protokolle</h3><p>Der Text deiner SQL-Abfragen bleibt nach der Ausführung noch im Arbeitsspeicher der Abfrage-Engine, bis neuere Abfragen ihn verdrängen. Administratoren können ihn dort zusammen mit dem Benutzernamen sehen{", in der Demo mit einer zufälligen Kennung deiner Sitzung" if with_demo else ""}. Die Server protokollieren Zeitpunkt und aufgerufene Adresse jeder Anfrage und welches Konto auf welche Daten zugreifen wollte.</p>
<h3>Kein Tracking</h3><p>{"Außer den beschriebenen Tagessummen der Demo gibt es" if with_demo else "Es gibt"} im Workspace keine Reichweitenmessung, keine Werbung und keine eingebetteten Inhalte anderer Anbieter. Auch die Schriften kommen von diesem Server.</p></section>
<p><a class="button" href="/">Zum Lakehouse</a>{' <a class="button" href="/demo">Zur Demo</a>' if with_demo else ""}</p>""", wide=True)
