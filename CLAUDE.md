# Golden Hour Ride — wie mit Claude an diesem Repo gearbeitet wird

Indoor-Cycling-Sim im Browser: Three.js, echte Straßen aus OpenStreetMap, Vermessungshöhen, ThinkRider-Trainer
über FTMS/Web Bluetooth, Puls/Trittfrequenz per Bluetooth. Live auf Render: https://golden-hours-ride.onrender.com
(Felix deployt per Hand: „Manual Deploy“). Felix fährt auf einem Surface (Chrome, 4K) und schaut auf dem iPhone;
er ist der einzige Tester.

## Zusammenarbeit

- Mit Felix auf Deutsch, kurz und klar. Die App-Oberfläche bleibt Englisch.
- Robust vor schnell: lieber eine Sache sauber als drei halbe. Nie etwas abgeben, das nicht selbst geprüft ist.
- Während der Fahrt: keine Knöpfe, die man drücken muss, und **nie die Seite neu laden** (ein Neuladen trennt
  Trainer und Pulsgurt). Alles, was nachkommt, wird still in die laufende Szene eingesetzt.
- Größere Umbauten erst nach Felix' „los“: vorher in 3–6 Sätzen sagen, was gebaut wird, mit Grenzfall.

## Ablauf je Änderung

1. Module prüfen: `cp js/x.js /tmp/t.mjs && node --check /tmp/t.mjs`; `serve.py` mit `python3 -c "import ast; ..."`.
   Dann `node --test tests/*.test.mjs` (Rechenregeln, ohne Browser, 1 s); neue Rechenregeln bekommen dort einen Test.
2. Im echten Browser testen (Playwright mit Chrome), Server: `python3 serve.py 8791`, nach Änderungen neu starten.
   Headless braucht Durchreich-Routen für nominatim, brouter, routing.openstreetmap.de (urllib mit User-Agent).
   Öffentliche Kartenserver (Overpass) und api.hoehendaten.de sind aus Testumgebungen oft nicht erreichbar:
   dann mit simuliertem Overpass testen und offen sagen, was nicht geprüft werden konnte.
3. Alle Nutzerwege bedenken: abbrechen, Route wechseln, neu planen, löschen, neu laden, zwei Fenster,
   Fahrt verlassen, Training beenden.
4. `python3 tools/stamp.py` (setzt die Build-Nummer), dann
   `git -c user.name="Felix" -c user.email="felix@users.noreply.github.com" commit` und `git push origin HEAD:main`.
5. Felix in 2–5 Sätzen sagen, was neu ist, und an „Manual Deploy“ erinnern.

## Sicherheit

- Strava-Client-Secret, `DATABASE_URL` (Neon), Render-Deploy-Hook: nur in Render-Umgebungsvariablen bzw. als
  GitHub-Secret `RENDER_DEPLOY_HOOK` — nie im Code, nie im Chat. Gleiches gilt für künftige Zugangsdaten.
- Einen GitHub-Action-Workflow nur mit Felix' ausdrücklichem OK.
  Der Deploy-Workflow lässt zuerst `tools/check.sh` laufen und bricht bei einem Fehler ab (Felix' OK, 1. Jan 2027).

## Wo was liegt

- `shell.html` (von `serve.py` unter `/` ausgeliefert) — äußere Seite, hält Trainer und Pulsgurt; `index.html` läuft darin im
  Rahmen, Wechsel ins Startfenster/neue Route trennen nicht mehr (`js/btshare.js`). Testbrowser (webdriver) bekommen `index.html`
  direkt; Test mit Hülle: `/mnt/project-files/shell/tests/shell.py`.
- `index.html` — die Fahrt (Szene, Physik, HUD); `BUILD` steht oben (~Zeile 200), geschrieben von `tools/stamp.py`.
- `js/home.js` — Startfenster (Start / Routes / Training / Rides / Settings), liefert `CHOICE` an `index.html`.
- `js/prepare.js` — bereitet die gewählte Route im Startfenster vor (Häuser um den Start, Höhen, Karte);
  Start erst, wenn fertig, „Start anyway“ nach 60 s. Eine Route baut nie zweimal gleichzeitig (Web Locks `ghr-refine-<id>`).
- `js/livehouses.js` — Häuser in 500-m-UTM-Quadraten, im Browser gespeichert (IndexedDB `tiles`, Schlüssel `h_…`).
- `js/refine-worker.js` + `js/builder.js` — baut Routen (quick → part → survey), Overpass-Abfragen.
- `js/junctions.js` — wer an jeder Kreuzung Vorfahrt hat (Karte: `priority_road`, Stop/Vorfahrt achten; sonst Straßenart, Nummer/Name, geradeaus;
  gleiche kleine Straßen: rechts vor links), beim Bauen in `osm.junc`, Straßenart der Strecke in `osm.rclass`, der Seitenstraßen in `side[4..5]`. Gezeichnet in
  `index.html`: `priorityRoads`/`OVER` (Vorfahrtsstraße liegt über der Strecke), `roadLike` (gleicher Asphalt-Shader, `aTone` = Alter nach Art), Kreisverkehr-Ring obenauf.
  Tests: `/mnt/project-files/roads/tests` (`junc.test.mjs`, `junc.py` baut, `junc_shots.py` Bilder, `junc_live.py` Einsetzen während der Fahrt; `SCEN=2`, `HILL=1`).
- `js/three-0.160.0/` — eigene Kopie von Three.js (nur die benutzten Teile; Importmap in `index.html`), nicht ändern. Ein neuer `three/addons/…`-Import
  braucht die Datei hier. Dateien tragen in `serve.py` (`_same`) eine Kennung nach Inhalt: nach einem Deploy lädt der Browser nur, was sich geändert hat.
- Töne vor dem nächsten Workout-Schritt: `countIn` in `js/sound.js`, `countDown` in `js/training.js` (Regler „Interval tones“). Test: `/mnt/project-files/bt/tests/tones.py`.
- `js/trees.js` — Bäume: Laub, Kiefer, und `growCone` für Fichte/Lärche (Arten in `KINDS`; welche wo steht, in den Alpen nach Höhe: `kindAt` in `index.html`), nah ganz, mittel einfacher, fern als Bild
  (`treeClose`/`treeNear` je Detail-Stufe in `QLS`). Risse, Flicken und ausgefranste Kante der Straße stehen im Shader von `roadMat`.
- `js/rider.js` — Fahrer + Rad (CC0-Körper aus MakeHuman, Rad aus Formen; `loadRider`/`makeRider`, tritt über `pedal`), Daten in
  `assets/rider` (`whole` / `light`, gebacken mit `tools/rider_bake.py`). `js/riderview.js` — Ansicht von hinten (Menü View, Taste V,
  Trikot-/Radfarbe, `?view=behind`), Lenkersicht ist Standard; auf Low und für Mitfahrer die leichte Fassung.
  Haltung: `LEAN` und `drops(0..1)`; in den Unterlenker geht er von selbst (`dropsRule`: ab FTP oder über 45 km/h), die Gruppe sieht es (`st.lo`).
  Lädt der Fahrer nicht, bleibt die Lenkersicht. Tests: `/mnt/project-files/grafik/tests` (`rv.py`, `sweep.py`, `live2.py`, `edge.py`).
- Aussetzer (`index.html`, `trainerWatch`/`rejoin`/`ergSoft`; Pulsgurt `lookAgain` in `js/training.js`): Trainer und Pulsgurt werden gesucht, bis sie wieder da sind.
  `st.trainerLost`/`st.noPower`: 0 W statt erfundener Watt, das Workout wartet, eine Zeile oben sagt es. Unter 50 rpm (im Kraftworkout 40) lässt ERG nach und kommt in 8 s zurück.
  Tests: `/mnt/project-files/bt/tests` (`drop.py` trainer|mute|refuse|strap, `ease.py` cad ss|cad torque|free).
- Freundes-Link (`friend_token`) und Anmeldung (`signed`) in `serve.py` haben getrennte Codes: nie den einen für das andere nehmen.
- `js/training.js` — Workouts, Aufzeichnung (1 Wert je Sekunde), Strava-Upload. `js/rideview.js` — Fahrt ansehen.
- `js/evenlegs.js` — Option „Even legs“ (Fahrt-Menü, Settings; Standard aus): kurzer Hinweis, wenn links/rechts länger außerhalb 48–52 liegt
  (`hintRule`), und der Links-Anteil je Fahrt für die Reihe der letzten Fahrten. Test: `/mnt/project-files/lr/tests/even.py` (ride|none|home).
- `js/analysis.js` — Auswertungen: Puls bei gleicher Leistung (`freshPulse`/`pulseTrend`) und Zeit je Intensität und Woche oben in History,
  Puls je Block und „The same workout before“ in der Fahrt-Ansicht. Rechnet aus den Fahrt-Zusammenfassungen (`rideSum`: `ph` Sekunden je 5 W, `hp` Watt/Puls beim Einfahren).
- `js/mywo.js` — eigene Workouts (Editor im Startfenster, `.zwo`-Import); aus den Teilen (`blocks`) werden Schritte, die mit `loadOwn` in `WORKOUTS` stehen. Über Geräte je Workout gemischt (`merge`).
  Eine Rampe besteht aus vielen Schritten mit `soft` (keine Töne, zählt als einer). Die Fahrt merkt sich die Schritte eines eigenen Workouts (`ride.workout.steps`).
- `js/suggest.js` — Zeile „SUGGESTED“ im Startfenster (feste Regeln, aus den Fahrt-Zusammenfassungen und dem Rat von brain2). `BEST POWER` in `js/analysis.js` (`pc` in `rideSum`).
- `js/climbs.js` — Anstiege einer Fahrt, Zeit und Bestzeit je Anstieg (`cl` in `rideSum`), Zeile „CLIMBS“ in der Fahrt-Ansicht.
  Beim freien Fahren oben rechts in der Leiste: Meter, Strecke und Zeit bis oben, Bestzeit (`climbTick` in `js/training.js`); im Workout nichts davon. Test: `bt/tests/climb_live.py` (W=1280|390).
  Die Fahrt-Anzeige bleibt, wie sie ist (Felix, 1. Jan 2027: viele Details, gut lesbar); nur klein ergänzen.
  Tests: `analysen/tests/own.py`, `bt/tests/own_ride.py`.
- `js/ftplog.js` — FTP mit Gültig-ab-Datum (Settings → FTP → History), auf allen Geräten gleich; `golden-hour-ride-ftp` bleibt der Wert von heute.
  FTP nie direkt in localStorage schreiben, immer `setFtp`. Test: `/mnt/project-files/analysen/tests/ftplog.py`.
- Verbindung zu Felix' brain2 (`serve.py`, `brain2_…`; nur sein Konto, nur wenn in Render `BRAIN2_URL`, `BRAIN2_KEY` und `BRAIN2_UID` (seine Nummer aus `/api/me`) stehen):
  schickt die FTP-Liste (`POST /api/ftp`) und „How did it feel?“ (`POST /api/feel`), wenn sich etwas geändert hat; nimmt brain2 nicht an, beim nächsten Öffnen wieder
  (Tabelle `brain2` merkt sich, was angekommen ist). Zeile „TODAY“ im Startfenster aus `GET /api/form` (`drawForm` in `js/home.js`, 10 min gemerkt). Tests: `analysen/tests/brain2.py`, `brain2b.py`.
- `js/feel.js` — „How did it feel?“ (1–5) nach der Fahrt: Karte „Ride finished“, Startfenster, Fahrt-Ansicht; die neuere Antwort gilt über Geräte hinweg (`feelAt`).
  Gespeicherte Fahrten nur mit `patchRide` ändern (nicht ganz überschreiben). Tests: `/mnt/project-files/analysen/tests` (`an.py`, `fin.py`).
- `js/cloud.js` + `serve.py` — Anmeldung über Strava, Neon-Datenbank (Einstellungen, Fahrten, Fahrt-Sekunden, Routen).
- `js/planner.js` — Routenplaner („Check the route“ vor dem Bauen); „From Strava…“ baut gefahrene Touren (GPS-Spur,
  `readRide` in `builder.js`) und Strava-Routen nach, Id `my-sva<id>` / `my-svr<id>`. Braucht die Strava-Freigabe
  `activity:read_all,read_all` (`/strava/activities`, `/strava/activity/<id>`, `/strava/routes`, `/strava/route/<id>` in `serve.py`).
- `js/group.js`, `js/groupride.js` + `serve.py` (`group_beat`) — gemeinsam fahren: Lobby im Startfenster („Ride together“,
  Code/Link, kein Konto), Gruppen nur im Server-Speicher (nach Neustart von den Browsern wiederhergestellt), 1 Beat/s je Fahrer,
  „Stay together“ zieht sanft zur Gruppenmitte, >150 m weg → zurückgesetzt. Auch mitten in der Fahrt:
  Fahrt-Menü „Ride together…“ (aufmachen/beitreten auf derselben Straße, Modus, verlassen; kein Neuladen). Tests: `/mnt/project-files/group/tests`.
  Andere Fahrer: leichter Fahrer aus `js/rider.js` (`makeMesh`; bis er geladen ist, die einfache Figur; tritt nach Trittfrequenz, `pedal`), Name immer lesbar; Punkte auf der
  Minikarte über `st.groupDots()`. Bild-Test: `group/tests/look.py` (Q=low|high, DIST, ZOOM=1).
- Freunde (mit Strava angemeldet): `serve.py` Tabellen `friends`/`met`, `/api/friends` (GET Übersicht, POST op link/add/accept/
  remove/decline/dismiss/invite), `/api/friendname`. Freundes-Link `?friend=<signed(uid)>` macht sofort befreundet; wer zusammen
  gefahren ist, wird vorgeschlagen. Freunde sehen deine Gruppe und treten mit einem Klick bei; Einladung → Hinweis in App/Fahrt.
  Startfenster-Karte `#s-fr` (`js/home.js`), im Fahrt-Panel „FRIENDS RIDING“/„INVITE FRIENDS“. Tests: `/mnt/project-files/friends/tests`.

## Offen

- **Stufe 2 (gebaut, Dez 2026):** Bessere Baustände kommen während der Fahrt ohne Neuladen in die Szene
  (`js/livemerge.js` mischt, `applyMerged` in `index.html` baut über viele Frames um). Geschützt ist die Strecke
  300 m hinter bis 500 m vor dem Fahrer (+250 m Übergang); der Rest folgt nach je 1,5 km. Detail-Stufe und
  „Sun: by the clock“ wirken sofort. Neu geladen wird nur noch nach dem Verlust der Grafik (Fahrt geht weiter)
  und für die Strava-Anmeldung (`keepResume`). Zusatzmodule hören auf das Ereignis `ghr-world`.
- Danach ein großer Robustheits-Check der ganzen App.
