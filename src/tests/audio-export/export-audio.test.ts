import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    env: {
        AUDIO_EXPORT_DIR: undefined as string | undefined,
        AUDIO_EXPORT_TIMEZONE: undefined as string | undefined,
        AUDIO_EXPORT_BITRATE_KBPS: 64,
        IS_HOSTED: false,
    },
    rows: [] as Array<{
        id: string;
        filename: string;
        startTime: Date;
        timezone: number | null;
        zonemins: number | null;
        storagePath: string;
        plaudVersion: string;
    }>,
    files: new Map<string, Buffer>(),
    toExportMp3: vi.fn(
        async (
            input: Buffer,
            options: {
                copy: boolean;
                bitrateKbps: number;
                tags: Record<string, string>;
            },
        ) =>
            Buffer.from(
                `ID3|${options.copy ? "copy" : "encode"}|${options.tags.title}|${options.tags.date}|${input.toString("latin1")}`,
                "latin1",
            ),
    ),
}));

vi.mock("@/lib/env", () => ({ env: mocks.env }));

vi.mock("@/db", () => ({
    db: {
        select: () => ({
            from: () => ({
                where: () => ({
                    orderBy: async () => mocks.rows,
                }),
            }),
        }),
    },
}));

vi.mock("@/lib/storage/factory", () => ({
    createUserStorageProvider: async () => ({
        downloadFile: async (key: string) => {
            const file = mocks.files.get(key);
            if (!file) throw new Error(`missing ${key}`);
            return file;
        },
    }),
}));

vi.mock("@/lib/transcription/ffmpeg", () => ({
    toExportMp3: mocks.toExportMp3,
}));

vi.mock("@/lib/encryption/fields", () => ({
    decryptText: (value: string) => {
        if (value === "broken") throw new Error("bad ciphertext");
        return value.replace(/^enc:/, "");
    },
}));

import {
    allocateExportName,
    exportRecordingsForUser,
    formatExportBaseName,
    isAudioExportEnabled,
    scheduleAudioExport,
    waitForAudioExportIdle,
} from "@/lib/audio-export/export-audio";

const OGG = Buffer.concat([Buffer.from("OggS"), Buffer.from("OpusHead")]);
const MP3 = Buffer.from("ID3original");

describe("formatExportBaseName", () => {
    it("uses the IANA zone including daylight saving time", () => {
        expect(
            formatExportBaseName(new Date("2026-01-15T07:05:00Z"), {
                timeZone: "Europe/Berlin",
            }),
        ).toBe("2026-01-15_08-05");
        expect(
            formatExportBaseName(new Date("2026-07-15T07:05:00Z"), {
                timeZone: "Europe/Berlin",
                offsetMinutes: 0,
            }),
        ).toBe("2026-07-15_09-05");
    });

    it("applies the stored offset when no zone is configured", () => {
        expect(
            formatExportBaseName(new Date("2026-03-31T23:30:00Z"), {
                offsetMinutes: 120,
            }),
        ).toBe("2026-04-01_01-30");
    });

    it("falls back to UTC", () => {
        expect(formatExportBaseName(new Date("2026-03-01T09:04:00Z"))).toBe(
            "2026-03-01_09-04",
        );
    });
});

describe("allocateExportName", () => {
    it("adds a numeric suffix on collisions", () => {
        expect(allocateExportName("2026-03-01_09-04", new Set())).toBe(
            "2026-03-01_09-04.mp3",
        );
        expect(
            allocateExportName(
                "2026-03-01_09-04",
                new Set(["2026-03-01_09-04.MP3", "2026-03-01_09-04_2.mp3"]),
            ),
        ).toBe("2026-03-01_09-04_3.mp3");
    });
});

describe("exportRecordingsForUser", () => {
    let dir: string;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), "riffado-export-test-"));
        mocks.env.AUDIO_EXPORT_DIR = dir;
        mocks.env.AUDIO_EXPORT_TIMEZONE = "Europe/Berlin";
        mocks.env.IS_HOSTED = false;
        mocks.files.clear();
        mocks.toExportMp3.mockClear();
        mocks.files.set("u/a.ogg", OGG);
        mocks.files.set("u/b.mp3", MP3);
        mocks.files.set("u/c.ogg", OGG);
        mocks.rows = [
            {
                id: "rec-a",
                filename: "enc:Analysis 1",
                startTime: new Date("2026-10-12T08:15:00Z"),
                timezone: 2,
                zonemins: 0,
                storagePath: "u/a.ogg",
                plaudVersion: "1",
            },
            {
                id: "rec-b",
                filename: "Lineare Algebra",
                startTime: new Date("2026-10-12T08:15:30Z"),
                timezone: 2,
                zonemins: 0,
                storagePath: "u/b.mp3",
                plaudVersion: "1",
            },
            {
                id: "rec-c",
                filename: "broken",
                startTime: new Date("2026-10-13T12:00:00Z"),
                timezone: null,
                zonemins: null,
                storagePath: "u/c.ogg",
                plaudVersion: "1",
            },
        ];
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    it("writes one MP3 per recording, named by local start time", async () => {
        const result = await exportRecordingsForUser("user-1");

        expect(result).toEqual({ exported: 3, failed: 0 });
        const names = (await readdir(dir)).sort();
        expect(names).toEqual([
            ".riffado-export.json",
            "2026-10-12_10-15.mp3",
            "2026-10-12_10-15_2.mp3",
            "2026-10-13_14-00.mp3",
        ]);
        const read = async (name: string) =>
            (await readFile(join(dir, name))).toString("latin1");
        expect(await read("2026-10-12_10-15.mp3")).toBe(
            `ID3|encode|Analysis 1|2026-10-12|${OGG.toString("latin1")}`,
        );
        expect(await read("2026-10-12_10-15_2.mp3")).toBe(
            `ID3|copy|Lineare Algebra|2026-10-12|${MP3.toString("latin1")}`,
        );
        expect(await read("2026-10-13_14-00.mp3")).toBe(
            `ID3|encode||2026-10-13|${OGG.toString("latin1")}`,
        );
        expect(mocks.toExportMp3).toHaveBeenCalledWith(
            OGG,
            expect.objectContaining({ copy: false, bitrateKbps: 64 }),
        );
    });

    it("skips exported recordings, even after the user removed the file", async () => {
        await exportRecordingsForUser("user-1");
        await rm(join(dir, "2026-10-13_14-00.mp3"));
        mocks.toExportMp3.mockClear();

        const result = await exportRecordingsForUser("user-1");

        expect(result).toEqual({ exported: 0, failed: 0 });
        expect(mocks.toExportMp3).not.toHaveBeenCalled();
    });

    it("rewrites the same file when the recording changed on Plaud", async () => {
        await exportRecordingsForUser("user-1");
        mocks.rows[1].plaudVersion = "2";
        mocks.files.set("u/b.mp3", Buffer.from("ID3edited"));

        const result = await exportRecordingsForUser("user-1");

        expect(result).toEqual({ exported: 1, failed: 0 });
        expect(
            (await readFile(join(dir, "2026-10-12_10-15_2.mp3"))).toString(),
        ).toBe("ID3|copy|Lineare Algebra|2026-10-12|ID3edited");
        expect((await readdir(dir)).length).toBe(4);
    });

    it("never overwrites a foreign file with the same name", async () => {
        await writeFile(join(dir, "2026-10-13_14-00.mp3"), "mine");

        await exportRecordingsForUser("user-1");

        expect(
            (await readFile(join(dir, "2026-10-13_14-00.mp3"))).toString(),
        ).toBe("mine");
        expect(await readdir(dir)).toContain("2026-10-13_14-00_2.mp3");
    });

    it("counts a failed recording and continues with the rest", async () => {
        mocks.files.delete("u/a.ogg");

        const result = await exportRecordingsForUser("user-1");

        expect(result).toEqual({ exported: 2, failed: 1 });
        const manifest = JSON.parse(
            await readFile(join(dir, ".riffado-export.json"), "utf8"),
        );
        expect(Object.keys(manifest.entries).sort()).toEqual([
            "rec-b",
            "rec-c",
        ]);
    });

    it("refuses to run over a corrupt manifest", async () => {
        await writeFile(join(dir, ".riffado-export.json"), "{}");

        await expect(exportRecordingsForUser("user-1")).rejects.toThrow(
            /not a valid manifest/,
        );
    });

    it("is disabled on hosted and without a folder", async () => {
        mocks.env.IS_HOSTED = true;
        expect(isAudioExportEnabled()).toBe(false);
        expect(await exportRecordingsForUser("user-1")).toEqual({
            exported: 0,
            failed: 0,
        });

        mocks.env.IS_HOSTED = false;
        mocks.env.AUDIO_EXPORT_DIR = undefined;
        expect(isAudioExportEnabled()).toBe(false);
    });

    it("runs scheduled exports in the background", async () => {
        scheduleAudioExport("user-1");
        scheduleAudioExport("user-1");
        await waitForAudioExportIdle();

        expect((await readdir(dir)).length).toBe(4);
    });
});
