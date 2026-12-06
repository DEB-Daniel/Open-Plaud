import { randomUUID } from "node:crypto";
import {
    access,
    mkdir,
    readdir,
    readFile,
    rename,
    rm,
    writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { recordings } from "@/db/schema";
import { sniffAudio } from "@/lib/audio/sniff";
import {
    calendarFolderName,
    loadCalendarEvents,
    matchCalendarEvent,
} from "@/lib/audio-export/calendar";
import { decryptText } from "@/lib/encryption/fields";
import { env } from "@/lib/env";
import { createUserStorageProvider } from "@/lib/storage/factory";
import { toExportMp3 } from "@/lib/transcription/ffmpeg";

const MANIFEST_NAME = ".open-plaud-export.json";
const LEGACY_MANIFEST_NAME = ".riffado-export.json";
const DAY_MS = 24 * 60 * 60 * 1000;

interface ManifestEntry {
    file: string;
    plaudVersion: string;
}

interface Manifest {
    version: 1;
    entries: Record<string, ManifestEntry>;
}

export interface AudioExportResult {
    exported: number;
    /** Files moved from the top level into a calendar event folder. */
    moved: number;
    failed: number;
}

/** True when AUDIO_EXPORT_DIR is set and the instance is self-hosted. */
export function isAudioExportEnabled(): boolean {
    return Boolean(env.AUDIO_EXPORT_DIR) && !env.IS_HOSTED;
}

/**
 * `YYYY-MM-DD_HH-MM` for a recording start. An IANA `timeZone` wins; else
 * `offsetMinutes` (east of UTC) is applied; else the time is shown in UTC.
 */
export function formatExportBaseName(
    startTime: Date,
    options: { timeZone?: string; offsetMinutes?: number | null } = {},
): string {
    let parts: {
        year: number;
        month: number;
        day: number;
        hour: number;
        minute: number;
    };
    if (options.timeZone) {
        const formatted: Record<string, string> = {};
        const dtf = new Intl.DateTimeFormat("en-US", {
            timeZone: options.timeZone,
            hourCycle: "h23",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
        });
        for (const part of dtf.formatToParts(startTime)) {
            formatted[part.type] = part.value;
        }
        parts = {
            year: Number(formatted.year),
            month: Number(formatted.month),
            day: Number(formatted.day),
            hour: Number(formatted.hour),
            minute: Number(formatted.minute),
        };
    } else {
        const shifted = new Date(
            startTime.getTime() + (options.offsetMinutes ?? 0) * 60_000,
        );
        parts = {
            year: shifted.getUTCFullYear(),
            month: shifted.getUTCMonth() + 1,
            day: shifted.getUTCDate(),
            hour: shifted.getUTCHours(),
            minute: shifted.getUTCMinutes(),
        };
    }
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}_${pad(parts.hour)}-${pad(parts.minute)}`;
}

/** First free `<base>.mp3`, `<base>_2.mp3`, ... not in `taken` (case-insensitive). */
export function allocateExportName(base: string, taken: Set<string>): string {
    const lowered = new Set([...taken].map((name) => name.toLowerCase()));
    for (let i = 1; ; i++) {
        const name = i === 1 ? `${base}.mp3` : `${base}_${i}.mp3`;
        if (!lowered.has(name.toLowerCase())) return name;
    }
}

function recordingOffsetMinutes(
    timezone: number | null,
    zonemins: number | null,
): number | null {
    if (timezone === null) return null;
    return timezone * 60 + (zonemins ?? 0);
}

function recordingTitle(stored: string): string {
    try {
        return decryptText(stored);
    } catch {
        return "";
    }
}

async function readManifest(dir: string): Promise<Manifest> {
    const manifestPath = join(dir, MANIFEST_NAME);
    const legacyPath = join(dir, LEGACY_MANIFEST_NAME);
    if (!(await fileExists(manifestPath)) && (await fileExists(legacyPath))) {
        await rename(legacyPath, manifestPath);
    }
    let raw: string;
    try {
        raw = await readFile(join(dir, MANIFEST_NAME), "utf8");
    } catch (error) {
        if ((error as { code?: unknown } | null)?.code === "ENOENT") {
            return { version: 1, entries: {} };
        }
        throw error;
    }
    const parsed = JSON.parse(raw) as Partial<Manifest> | null;
    if (
        !parsed ||
        parsed.version !== 1 ||
        typeof parsed.entries !== "object" ||
        parsed.entries === null
    ) {
        throw new Error(
            `${MANIFEST_NAME} in the audio export folder is not a valid manifest; fix or delete it`,
        );
    }
    return { version: 1, entries: parsed.entries };
}

async function writeAtomic(path: string, data: Buffer | string): Promise<void> {
    const tmp = `${path}.${randomUUID()}.part`;
    try {
        await writeFile(tmp, data);
        await rename(tmp, path);
    } catch (error) {
        await rm(tmp, { force: true });
        throw error;
    }
}

function splitExportPath(file: string): { folder: string; name: string } {
    const slash = file.lastIndexOf("/");
    return slash === -1
        ? { folder: "", name: file }
        : { folder: file.slice(0, slash), name: file.slice(slash + 1) };
}

async function fileExists(path: string): Promise<boolean> {
    try {
        await access(path);
        return true;
    } catch {
        return false;
    }
}

/**
 * Write an MP3 of each of the user's recordings that is missing from the
 * export folder or changed on Plaud since it was exported. The manifest maps
 * recording ids to files, so a file the user moves away is not exported again.
 *
 * With calendar feeds configured, a recording that overlaps an event goes
 * into a subfolder named after it, and a file that was exported into the
 * top level before a matching event existed is moved there.
 */
export async function exportRecordingsForUser(
    userId: string,
): Promise<AudioExportResult> {
    const result: AudioExportResult = { exported: 0, moved: 0, failed: 0 };
    const dir = env.AUDIO_EXPORT_DIR;
    if (!dir || env.IS_HOSTED) return result;

    await mkdir(dir, { recursive: true });
    const manifest = await readManifest(dir);
    const saveManifest = () =>
        writeAtomic(
            join(dir, MANIFEST_NAME),
            `${JSON.stringify(manifest, null, 2)}\n`,
        );

    const rows = await db
        .select({
            id: recordings.id,
            filename: recordings.filename,
            startTime: recordings.startTime,
            endTime: recordings.endTime,
            timezone: recordings.timezone,
            zonemins: recordings.zonemins,
            storagePath: recordings.storagePath,
            plaudVersion: recordings.plaudVersion,
        })
        .from(recordings)
        .where(
            and(
                eq(recordings.userId, userId),
                isNull(recordings.deletedAt),
                eq(recordings.isTrash, false),
            ),
        )
        .orderBy(asc(recordings.startTime));

    const calendarUrls = env.AUDIO_EXPORT_CALENDAR_URLS;
    const pending = rows.filter(
        (row) => manifest.entries[row.id]?.plaudVersion !== row.plaudVersion,
    );
    const unsorted =
        calendarUrls.length > 0
            ? rows.filter((row) => {
                  const entry = manifest.entries[row.id];
                  return entry && !entry.file.includes("/");
              })
            : [];
    if (pending.length === 0 && unsorted.length === 0) return result;

    const toClassify = [...pending, ...unsorted];
    const events =
        calendarUrls.length > 0
            ? await loadCalendarEvents(
                  calendarUrls,
                  {
                      from: new Date(
                          Math.min(...toClassify.map((r) => +r.startTime)) -
                              DAY_MS,
                      ),
                      to: new Date(
                          Math.max(...toClassify.map((r) => +r.endTime)) +
                              DAY_MS,
                      ),
                  },
                  env.AUDIO_EXPORT_TIMEZONE,
              )
            : [];
    const folderFor = (row: (typeof rows)[number]): string => {
        const event = matchCalendarEvent(events, row.startTime, row.endTime);
        return (event && calendarFolderName(event.title)) ?? "";
    };
    const baseNameFor = (row: (typeof rows)[number]): string =>
        formatExportBaseName(row.startTime, {
            timeZone: env.AUDIO_EXPORT_TIMEZONE,
            offsetMinutes: recordingOffsetMinutes(row.timezone, row.zonemins),
        });

    const takenByFolder = new Map<string, Set<string>>();
    const takenIn = async (folder: string): Promise<Set<string>> => {
        const cached = takenByFolder.get(folder);
        if (cached) return cached;
        const names = new Set<string>();
        for (const entry of Object.values(manifest.entries)) {
            const path = splitExportPath(entry.file);
            if (path.folder === folder) names.add(path.name);
        }
        try {
            for (const name of await readdir(join(dir, folder))) {
                names.add(name);
            }
        } catch (error) {
            if ((error as { code?: unknown } | null)?.code !== "ENOENT") {
                throw error;
            }
        }
        takenByFolder.set(folder, names);
        return names;
    };

    for (const row of unsorted) {
        const folder = folderFor(row);
        const entry = manifest.entries[row.id];
        if (!folder || !entry) continue;
        try {
            const from = join(dir, entry.file);
            if (!(await fileExists(from))) continue;
            const taken = await takenIn(folder);
            const name = allocateExportName(baseNameFor(row), taken);
            await mkdir(join(dir, folder), { recursive: true });
            await rename(from, join(dir, folder, name));
            taken.add(name);
            (await takenIn("")).delete(entry.file);
            entry.file = `${folder}/${name}`;
            await saveManifest();
            result.moved++;
        } catch (error) {
            result.failed++;
            console.error(
                `[audio-export] moving recording ${row.id} failed:`,
                error instanceof Error ? error.message : error,
            );
        }
    }

    if (pending.length === 0) return result;
    const storage = await createUserStorageProvider(userId);

    for (const row of pending) {
        try {
            const baseName = baseNameFor(row);
            let file = manifest.entries[row.id]?.file;
            if (!file) {
                const folder = folderFor(row);
                const name = allocateExportName(
                    baseName,
                    await takenIn(folder),
                );
                file = folder ? `${folder}/${name}` : name;
            }
            const target = splitExportPath(file);
            if (target.folder) {
                await mkdir(join(dir, target.folder), { recursive: true });
            }
            const audio = await storage.downloadFile(row.storagePath);
            const mp3 = await toExportMp3(audio, {
                copy: sniffAudio(audio).codec === "mp3",
                bitrateKbps: env.AUDIO_EXPORT_BITRATE_KBPS,
                tags: {
                    title: recordingTitle(row.filename),
                    date: baseName.slice(0, 10),
                },
            });
            await writeAtomic(join(dir, file), mp3);
            (await takenIn(target.folder)).add(target.name);
            manifest.entries[row.id] = {
                file,
                plaudVersion: row.plaudVersion,
            };
            await saveManifest();
            result.exported++;
        } catch (error) {
            result.failed++;
            console.error(
                `[audio-export] recording ${row.id} failed:`,
                error instanceof Error ? error.message : error,
            );
        }
    }

    return result;
}

const queuedUsers = new Set<string>();
let draining: Promise<void> | null = null;

async function drainQueue(): Promise<void> {
    while (queuedUsers.size > 0) {
        const [userId] = queuedUsers;
        queuedUsers.delete(userId);
        try {
            const { exported, moved, failed } =
                await exportRecordingsForUser(userId);
            if (exported > 0 || moved > 0 || failed > 0) {
                console.log(
                    `[audio-export] exported=${exported} moved=${moved} failed=${failed}`,
                );
            }
        } catch (error) {
            console.error(
                "[audio-export] run failed:",
                error instanceof Error ? error.message : error,
            );
        }
    }
}

function startDrain(): void {
    draining = drainQueue().finally(() => {
        draining = null;
        if (queuedUsers.size > 0) startDrain();
    });
}

/**
 * Queue an export run for the user in the background. Runs are serialized
 * process-wide because all users share one manifest. No-op when disabled.
 */
export function scheduleAudioExport(userId: string): void {
    if (!isAudioExportEnabled()) return;
    queuedUsers.add(userId);
    if (!draining) startDrain();
}

/** Resolves once every queued export run has finished. For tests. */
export async function waitForAudioExportIdle(): Promise<void> {
    while (draining) await draining;
}
