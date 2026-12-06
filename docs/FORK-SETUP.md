# Einrichtung des Forks unter Windows

Open Plaud (dieser Fork von [Riffado](https://github.com/riffado/riffado)) holt deine Aufnahmen aus der Plaud-Cloud und legt jede Aufnahme zusätzlich als MP3 in einen Ordner auf deinem PC. Dateiname ist die Startzeit, zum Beispiel `2026-10-12_10-15.mp3`. Diese Dateien kannst du direkt in NotebookLM hochladen oder lokal mit Whisper transkribieren.

## Voraussetzungen

1. **Docker Desktop** installiert und gestartet (Symbol unten rechts in der Taskleiste ist grün).
2. **Git** installiert (`git --version` in PowerShell zeigt eine Versionsnummer).
3. Deine Aufnahmen erscheinen auf [web.plaud.ai](https://web.plaud.ai).

## Einmalig einrichten

In PowerShell:

```powershell
cd $HOME\Documents
git clone https://github.com/DEB-Daniel/Open-Plaud.git
cd Open-Plaud
powershell -ExecutionPolicy Bypass -File scripts\fork-setup.ps1
```

Wenn der Ordner `Open-Plaud` schon existiert, statt `git clone` nur `cd $HOME\Documents\Open-Plaud` und `git pull`.

Das Skript

- erzeugt beim ersten Lauf eine `.env` mit neuen Schlüsseln,
- legt den Export-Ordner `Dokumente\Plaud-Export` an,
- baut das Image und startet Open Plaud (beim ersten Mal 5 bis 10 Minuten).

Anderen Export-Ordner wählen, zum Beispiel einen Google-Drive-Ordner:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\fork-setup.ps1 -ExportDir "G:\Meine Ablage\Vorlesungen"
```

## In Open Plaud anmelden

1. <http://localhost:3000> öffnen und ein Konto anlegen. Das Konto existiert nur auf deinem PC.
2. Plaud verbinden:
   - **E-Mail-Login bei Plaud:** E-Mail-Code wählen. Die Verbindung hält 30 Tage.
   - **Google- oder Apple-Login bei Plaud:** „Sign in with Plaud“ mit dem Open Plaud Connector (Browser-Erweiterung, Ordner `DokumenteOpen-Plaud-Connector`) verwenden. Ab Connector 0.2.4 hält die Verbindung ebenfalls 30 Tage.
3. Nach 30 Tagen meldet Open Plaud, dass du Plaud neu verbinden musst. Das ist eine Vorgabe von Plaud.

Ab jetzt synchronisiert Open Plaud alle 5 Minuten im Hintergrund, auch ohne geöffneten Browser. Nach jedem Sync erscheinen neue Aufnahmen als MP3 im Export-Ordner. Beim ersten Sync werden alle vorhandenen Aufnahmen exportiert, das kann bei vielen Stunden Audio eine Weile dauern.

## Wie der Export funktioniert

- **Dateiname:** Startzeit in deutscher Zeit, `JJJJ-MM-TT_HH-MM.mp3`. Zwei Aufnahmen in derselben Minute heißen `..._2.mp3`.
- **Tags:** Titel und Datum der Aufnahme stehen als ID3-Tags in der Datei und sind im Player sichtbar.
- **Format:** Mono-MP3 mit 64 kbit/s, etwa 29 MB pro Stunde. Liefert Plaud schon MP3, wird die Datei nicht neu codiert.
- **Nur einmal:** Die Datei `.open-plaud-export.json` im Ordner merkt sich, was schon exportiert ist. Du kannst MP3s also verschieben oder löschen, sie kommen nicht wieder. Änderst du eine Aufnahme in Plaud, wird ihre Datei neu geschrieben.
- **Alles neu exportieren:** `.open-plaud-export.json` löschen.
- Im Papierkorb von Plaud liegende oder in Open Plaud gelöschte Aufnahmen werden nicht exportiert.

## Ordner aus Plaud

Liegt eine Aufnahme in der Plaud-App in einem Ordner, kommt die MP3 in einen gleichnamigen Ordner, zum Beispiel `Plaud-Export\KI-Systeme\2026-11-03_10-15.mp3`. Aufnahmen ohne Plaud-Ordner sortiert der Kalender ein, falls eingerichtet, sonst bleiben sie im Hauptordner.

Verschiebst du eine Aufnahme in Plaud in einen anderen Ordner, zieht die MP3 beim nächsten Sync mit. Das gilt nur, solange sie noch dort liegt, wo Open Plaud sie hingelegt hat. Dateien, die du selbst verschoben, umbenannt oder gelöscht hast, fasst Open Plaud nie an.

Das funktioniert mit Plaud-Konten, die auf Plaud 4.0 umgestellt sind (aktuelle App).

## Nach Kalender sortieren

Mit deinem Kalender landet jede Aufnahme, die während eines Termins entsteht, in einem Ordner mit dem Namen des Termins:

```
Plaud-Export\
├── Analysis 1\
│   ├── 2026-10-12_10-15.mp3
│   └── 2026-10-19_10-15.mp3
├── Lineare Algebra\
│   └── 2026-10-13_08-30.mp3
└── 2026-10-14_19-02.mp3      (kein Termin)
```

- **Zuordnung:** Eine Aufnahme gehört zu dem Termin, mit dem sie sich am längsten überschneidet. Die Überschneidung muss mindestens die Hälfte der Aufnahme oder die Hälfte des Termins abdecken. Wer fünf Minuten früher startet oder später einsteigt, landet also trotzdem im richtigen Ordner.
- **Kalenderarten:** Serientermine, ausgefallene und verschobene Einzeltermine werden berücksichtigt. Ganztägige Termine werden ignoriert.
- **Nachträglich:** Trägst du einen Termin erst später ein oder richtest den Kalender erst nach dem ersten Export ein, wandern die passenden MP3s beim nächsten Sync in den Fach-Ordner. Ein Plaud-Ordner hat immer Vorrang vor dem Kalender.

### iCal-Adresse aus Google Kalender holen

1. Am PC [calendar.google.com](https://calendar.google.com) öffnen.
2. Links unter „Meine Kalender“ beim gewünschten Kalender auf die drei Punkte, dann „Einstellungen und Freigabe“.
3. Ganz unten bei „Kalender integrieren“ die **Privatadresse im iCal-Format** kopieren.
4. `.env` im Ordner `Open-Plaud` mit dem Editor öffnen (`notepad .env`) und diese Zeile ergänzen:
   ```
   AUDIO_EXPORT_CALENDAR_URLS=https://calendar.google.com/calendar/ical/.../private-.../basic.ics
   ```
   Mehrere Kalender durch Komma trennen.
5. `scripts\fork-setup.ps1` erneut ausführen.

Die Privatadresse ist wie ein Passwort: Wer sie hat, kann deinen Kalender lesen. Teile sie nicht und committe die `.env` nie. Falls sie doch einmal herausgeht, setzt du sie an derselben Stelle in Google Kalender zurück.

### Termine aus dem Samsung-Konto

Für Kalender im Samsung-Konto gibt es keine iCal-Adresse. Verschiebe die Vorlesungen in einen Google-Kalender:

1. Am besten auf [calendar.google.com](https://calendar.google.com) einen eigenen Kalender „Vorlesungen“ anlegen (links bei „Weitere Kalender“ auf „+“, dann „Neuen Kalender erstellen“).
2. In der Samsung-Kalender-App einen Vorlesungstermin öffnen, „Bearbeiten“, oben den Kalender antippen und „Vorlesungen“ (Google) wählen. Bei Serien „Alle Termine“ wählen.
3. Taucht der neue Kalender in der App nicht auf: Menü (≡), Zahnrad, „Kalender verwalten“, dort das Google-Konto synchronisieren.

## Alltag

| Aufgabe | Befehl (im Ordner `Open-Plaud`) |
| --- | --- |
| Stoppen | `docker compose -f docker-compose.yml -f docker-compose.fork.yml down` |
| Starten | `docker compose -f docker-compose.yml -f docker-compose.fork.yml up -d` |
| Update auf neuen Stand | `git pull`, dann `scripts\fork-setup.ps1` erneut ausführen |
| Logs ansehen | `docker logs -f open-plaud-app` |

Export-Meldungen erscheinen in den Logs als `[audio-export] exported=... moved=... failed=...`. Kann Open Plaud einen Kalender nicht abrufen, steht dort `calendar 1 of 1 failed`. Die Aufnahmen landen dann vorerst im Hauptordner und werden später einsortiert.

`down` behält deine Daten. Lösche nie die Docker-Volumes (`down -v`), sonst sind Konto, Aufnahmen und Transkripte weg. Die MP3s im Export-Ordner bleiben in jedem Fall erhalten.

## Einstellungen in `.env`

| Variable | Bedeutung | Standard |
| --- | --- | --- |
| `AUDIO_EXPORT_HOST_DIR` | Export-Ordner auf dem PC | `Dokumente\Plaud-Export` |
| `AUDIO_EXPORT_TIMEZONE` | Zeitzone für Dateinamen | `Europe/Berlin` |
| `AUDIO_EXPORT_BITRATE_KBPS` | Bitrate beim Neucodieren (16 bis 320) | `64` |
| `AUDIO_EXPORT_CALENDAR_URLS` | Private iCal-Adressen, durch Komma getrennt | leer (keine Sortierung) |

Nach einer Änderung `scripts\fork-setup.ps1` erneut ausführen.
