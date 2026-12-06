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

## Gewünschte Erweiterung

MP3 automatisch in einen festen Ordner exportieren, Dateiname `JJJJ-MM-TT_HH-MM.mp3` (Startzeit der Aufnahme). Kann riffado bisher nicht.

Einstiegspunkte: `src/lib/sync/` (Sync-Worker), `src/lib/storage/local-storage.ts`, `src/lib/export/`, `src/lib/transcription/ffmpeg.ts`.

## Umgebung

- Windows 11, PowerShell 5.1, Docker Desktop.
- Befehle für Daniel in PowerShell-5.1-Syntax angeben (kein `&&`, stattdessen `;`).
- Betrieb per `docker-compose.yml`, siehe `docs/DEPLOYMENT.md` und `docs/DEVELOPMENT.md`.

## Build und Test

- `pnpm install`
- `pnpm format-and-lint:fix` und `pnpm type-check` nach Codeänderungen
- `pnpm test` (Vitest)
- `pnpm dev`, `pnpm build`, `docker compose up` und Migrationen nur auf Anweisung (siehe AGENTS.md)

## Hintergrund

Der Bluetooth-Weg über OpenPlod (Tauri/BLE) ist verworfen. Recherche: https://claude.ai/artifact/ExAVLdQCXBVfXNiS6858k8
