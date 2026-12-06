# Einrichtung des Forks unter Windows

Riffado holt deine Aufnahmen aus der Plaud-Cloud und legt jede Aufnahme zusätzlich als MP3 in einen Ordner auf deinem PC. Dateiname ist die Startzeit, zum Beispiel `2026-10-12_10-15.mp3`. Diese Dateien kannst du direkt in NotebookLM hochladen oder lokal mit Whisper transkribieren.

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
- baut das Image und startet Riffado (beim ersten Mal 5 bis 10 Minuten).

Anderen Export-Ordner wählen, zum Beispiel einen Google-Drive-Ordner:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\fork-setup.ps1 -ExportDir "G:\Meine Ablage\Vorlesungen"
```

## In Riffado anmelden

1. <http://localhost:3000> öffnen und ein Konto anlegen. Das Konto existiert nur auf deinem PC.
2. Plaud verbinden:
   - **E-Mail-Login bei Plaud:** E-Mail-Code wählen. Die Verbindung hält 30 Tage.
   - **Google- oder Apple-Login bei Plaud:** „Sign in with Plaud“ mit dem Riffado Connector (Browser-Erweiterung) verwenden. Ab Connector 0.2.4 hält die Verbindung ebenfalls 30 Tage.
3. Nach 30 Tagen meldet Riffado, dass du Plaud neu verbinden musst. Das ist eine Vorgabe von Plaud.

Ab jetzt synchronisiert Riffado alle 5 Minuten im Hintergrund, auch ohne geöffneten Browser. Nach jedem Sync erscheinen neue Aufnahmen als MP3 im Export-Ordner. Beim ersten Sync werden alle vorhandenen Aufnahmen exportiert, das kann bei vielen Stunden Audio eine Weile dauern.

## Wie der Export funktioniert

- **Dateiname:** Startzeit in deutscher Zeit, `JJJJ-MM-TT_HH-MM.mp3`. Zwei Aufnahmen in derselben Minute heißen `..._2.mp3`.
- **Tags:** Titel und Datum der Aufnahme stehen als ID3-Tags in der Datei und sind im Player sichtbar.
- **Format:** Mono-MP3 mit 64 kbit/s, etwa 29 MB pro Stunde. Liefert Plaud schon MP3, wird die Datei nicht neu codiert.
- **Nur einmal:** Die Datei `.riffado-export.json` im Ordner merkt sich, was schon exportiert ist. Du kannst MP3s also verschieben oder löschen, sie kommen nicht wieder. Änderst du eine Aufnahme in Plaud, wird ihre Datei neu geschrieben.
- **Alles neu exportieren:** `.riffado-export.json` löschen.
- Im Papierkorb von Plaud liegende oder in Riffado gelöschte Aufnahmen werden nicht exportiert.

## Alltag

| Aufgabe | Befehl (im Ordner `Open-Plaud`) |
| --- | --- |
| Stoppen | `docker compose -f docker-compose.yml -f docker-compose.fork.yml down` |
| Starten | `docker compose -f docker-compose.yml -f docker-compose.fork.yml up -d` |
| Update auf neuen Stand | `git pull`, dann `scripts\fork-setup.ps1` erneut ausführen |
| Logs ansehen | `docker compose logs -f app` |

Export-Meldungen erscheinen in den Logs als `[audio-export] exported=... failed=...`.

`down` behält deine Daten. Lösche nie die Docker-Volumes (`down -v`), sonst sind Konto, Aufnahmen und Transkripte weg. Die MP3s im Export-Ordner bleiben in jedem Fall erhalten.

## Einstellungen in `.env`

| Variable | Bedeutung | Standard |
| --- | --- | --- |
| `AUDIO_EXPORT_HOST_DIR` | Export-Ordner auf dem PC | `Dokumente\Plaud-Export` |
| `AUDIO_EXPORT_TIMEZONE` | Zeitzone für Dateinamen | `Europe/Berlin` |
| `AUDIO_EXPORT_BITRATE_KBPS` | Bitrate beim Neucodieren (16 bis 320) | `64` |

Nach einer Änderung `scripts\fork-setup.ps1` erneut ausführen.
