import { randomUUID } from "node:crypto";
import {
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
import { decryptText } from "@/lib/encryption/fields";
import { env } from "@/lib/env";
import { createUserStorageProvider } from "@/lib/storage/factory";
import { toExportMp3 } from "@/lib/transcription/ffmpeg";

const MANIFEST_NAME = ".riffado-export.json";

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

/**
 * Write an MP3 of each of the user's recordings that is missing from the
 * export folder or changed on Plaud since it was exported. The manifest maps
 * recording ids to files, so a file the user moves away is not exported again.
 */
export async function exportRecordingsForUser(
    userId: string,
): Promise<AudioExportResult> {
    const result: AudioExportResult = { exported: 0, failed: 0 };
    const dir = env.AUDIO_EXPORT_DIR;
    if (!dir || env.IS_HOSTED) return result;

    await mkdir(dir, { recursive: true });
    const manifest = await readManifest(dir);

    const rows = await db
        .select({
            id: recordings.id,
            filename: recordings.filename,
            startTime: recordings.startTime,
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

    const pending = rows.filter(
        (row) => manifest.entries[row.id]?.plaudVersion !== row.plaudVersion,
    );
    if (pending.length === 0) return result;

    const storage = await createUserStorageProvider(userId);
    const taken = new Set<string>([
        ...Object.values(manifest.entries).map((entry) => entry.file),
        ...(await readdir(dir)),
    ]);

    for (const row of pending) {
        try {
            const baseName = formatExportBaseName(row.startTime, {
                timeZone: env.AUDIO_EXPORT_TIMEZONE,
                offsetMinutes: recordingOffsetMinutes(
                    row.timezone,
                    row.zonemins,
                ),
            });
            const file =
                manifest.entries[row.id]?.file ??
                allocateExportName(baseName, taken);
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
            taken.add(file);
            manifest.entries[row.id] = {
                file,
                plaudVersion: row.plaudVersion,
            };
            await writeAtomic(
                join(dir, MANIFEST_NAME),
                `${JSON.stringify(manifest, null, 2)}\n`,
            );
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
            const { exported, failed } = await exportRecordingsForUser(userId);
            if (exported > 0 || failed > 0) {
                console.log(
                    `[audio-export] exported=${exported} failed=${failed}`,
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
