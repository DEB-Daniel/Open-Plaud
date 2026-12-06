# CLAUDE.md

Fork von [riffado/riffado](https://github.com/riffado/riffado) (Next.js, TypeScript, Postgres, Docker). Die Regeln für Agenten aus dem Upstream gelten weiter:

@AGENTS.md

Abweichend davon gilt in diesem Fork: Upstream-Regeln zu Hosted-Betrieb, Marketing, Linear und Releases sind hier egal. Feature-Branches und PRs gegen `main` dieses Forks sind erlaubt.

## Antworten

Kurz, prägnant und auf Deutsch.

## Ziel dieses Forks

- Daniel nimmt mit dem Plaud Note Pro täglich 4 bis 6 Stunden Vorlesungen auf. Die 300 Gratisminuten pro Monat reichen nicht, ein Plaud-Abo kommt nicht in Frage.
- Aufnahmen landen per Cloud-Sync auf web.plaud.ai (EU-Server `api-euc1.plaud.ai`, siehe `src/lib/plaud/servers.ts`). Der Audio-Download kostet keine Plaud-Minuten.
- Ziel: Audio aus der Plaud-Cloud holen, dann kostenlos transkribieren (Whisper, lokal oder Whisper-kompatibler Server) und/oder in Google NotebookLM nutzen.
- Kostenlose Wege, die riffado schon hat: Browser-Transkription (Transformers.js) und jeder OpenAI-kompatible lokale Server.
- **Keine bezahlten APIs** (kein OpenAI, ElevenLabs o. Ä. mit Kosten).

## MP3-Export (umgesetzt)

Jede synchronisierte Aufnahme landet zusätzlich als MP3 in `AUDIO_EXPORT_DIR`, Dateiname `JJJJ-MM-TT_HH-MM.mp3` (Startzeit, `_2` bei Kollision), mit Titel und Datum als ID3-Tags.

- Code: `src/lib/audio-export/export-audio.ts`, ausgelöst am Ende von `runSyncRecordingsForUser` (`scheduleAudioExport`), ffmpeg-Aufruf `toExportMp3` in `src/lib/transcription/ffmpeg.ts`. Tests: `src/tests/audio-export/`.
- Env: `AUDIO_EXPORT_DIR`, `AUDIO_EXPORT_TIMEZONE`, `AUDIO_EXPORT_BITRATE_KBPS` (`src/lib/env.ts`). Inaktiv ohne Ordner und bei `IS_HOSTED=true`.
- Kein Schema-Change: `.open-plaud-export.json` im Export-Ordner merkt sich Recording-ID, Datei (relativ, `Ordner/Name.mp3`) und Plaud-Version.
- Kalender: `AUDIO_EXPORT_CALENDAR_URLS` (private iCal-Feeds, Geheimnisse, nie loggen). `src/lib/audio-export/calendar.ts` mit `ical.js` (Serien, EXDATE, verschobene Termine). Aufnahme mit Termin-Überschneidung landet in `<Termin>/`, Zielordner: Plaud-Ordner (v4 `parent_folder`, via `PlaudRecording.folder_name`, an `scheduleAudioExport` übergeben) vor Kalender vor Hauptordner. Dateien werden nur verschoben, solange sie noch am Manifest-Pfad liegen; vom Nutzer verschobene oder gelöschte Dateien nie. Ordner unbekannt (`null`, Kalender unvollständig) heißt: nichts verschieben. Daniels Termine liegen teils im Samsung-Konto (kein iCal), teils bei Google.
- Betrieb: `docker-compose.fork.yml` (baut das Image aus diesem Repo, das GHCR-Image hat den Export nicht) und `scripts/fork-setup.ps1`. Anleitung: `docs/FORK-SETUP.md`.

## Umgebung

- Windows 11, PowerShell 5.1, Docker Desktop.
- Befehle für Daniel in PowerShell-5.1-Syntax angeben (kein `&&`, stattdessen `;`).
- Betrieb per `docker compose -f docker-compose.yml -f docker-compose.fork.yml`, siehe `docs/FORK-SETUP.md`. Container `open-plaud-app` und `open-plaud-db`, Image `open-plaud:fork`.
- Name: Sichtbar heißt alles „Open Plaud“ (App-Texte, Logo, Container, Connector-Erweiterung in `Dokumente\Open-Plaud-Connector`). Intern (Code, Kommentare, E-Mails, Landingpages, Lizenzhinweis) bleibt „Riffado“, damit Upstream-Merges einfach bleiben. Neue sichtbare Texte daher mit „Open Plaud“ schreiben.

## Build und Test

- Node und pnpm sind lokal nicht installiert. Checks laufen in einem Container `node:22.20.0-bookworm-slim` mit `corepack prepare pnpm@11.7.0`. Das Repo hat CRLF-Zeilenenden im Arbeitsbaum, Biome vorher auf LF umstellen (`dos2unix`), sonst meldet es jede Datei.
- Für `pnpm type-check` vorher `pnpm exec fumadocs-mdx` ausführen und `.source` nach `src/.source` legen.
- `pnpm install`
- `pnpm format-and-lint:fix` und `pnpm type-check` nach Codeänderungen
- `pnpm test` (Vitest)
- `pnpm dev`, `pnpm build`, `docker compose up` und Migrationen nur auf Anweisung (siehe AGENTS.md)

## Hintergrund

Der Bluetooth-Weg über OpenPlod (Tauri/BLE) ist verworfen. Recherche: https://claude.ai/artifact/ExAVLdQCXBVfXNiS6858k8
