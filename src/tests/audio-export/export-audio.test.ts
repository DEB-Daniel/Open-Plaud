import {
    mkdtemp,
    readdir,
    readFile,
    rename,
    rm,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    env: {
        AUDIO_EXPORT_DIR: undefined as string | undefined,
        AUDIO_EXPORT_TIMEZONE: undefined as string | undefined,
        AUDIO_EXPORT_BITRATE_KBPS: 64,
        AUDIO_EXPORT_CALENDAR_URLS: [] as string[],
        IS_HOSTED: false,
    },
    rows: [] as Array<{
        id: string;
        plaudFileId: string;
        filename: string;
        startTime: Date;
        endTime: Date;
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

import { clearCalendarCache } from "@/lib/audio-export/calendar";
import {
    allocateExportName,
    exportRecordingsForUser,
    formatExportBaseName,
    isAudioExportEnabled,
    scheduleAudioExport,
    waitForAudioExportIdle,
} from "@/lib/audio-export/export-audio";

import { LECTURE_ICS } from "./fixtures";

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
        dir = await mkdtemp(join(tmpdir(), "open-plaud-export-test-"));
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
                plaudFileId: "p-a",
                filename: "enc:Analysis 1",
                startTime: new Date("2026-10-12T08:15:00Z"),
                endTime: new Date(
                    new Date("2026-10-12T08:15:00Z").getTime() + 90 * 60_000,
                ),
                timezone: 2,
                zonemins: 0,
                storagePath: "u/a.ogg",
                plaudVersion: "1",
            },
            {
                id: "rec-b",
                plaudFileId: "p-b",
                filename: "Lineare Algebra",
                startTime: new Date("2026-10-12T08:15:30Z"),
                endTime: new Date(
                    new Date("2026-10-12T08:15:30Z").getTime() + 90 * 60_000,
                ),
                timezone: 2,
                zonemins: 0,
                storagePath: "u/b.mp3",
                plaudVersion: "1",
            },
            {
                id: "rec-c",
                plaudFileId: "p-c",
                filename: "broken",
                startTime: new Date("2026-10-13T12:00:00Z"),
                endTime: new Date(
                    new Date("2026-10-13T12:00:00Z").getTime() + 90 * 60_000,
                ),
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

        expect(result).toEqual({ exported: 3, moved: 0, failed: 0 });
        const names = (await readdir(dir)).sort();
        expect(names).toEqual([
            ".open-plaud-export.json",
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

        expect(result).toEqual({ exported: 0, moved: 0, failed: 0 });
        expect(mocks.toExportMp3).not.toHaveBeenCalled();
    });

    it("rewrites the same file when the recording changed on Plaud", async () => {
        await exportRecordingsForUser("user-1");
        mocks.rows[1].plaudVersion = "2";
        mocks.files.set("u/b.mp3", Buffer.from("ID3edited"));

        const result = await exportRecordingsForUser("user-1");

        expect(result).toEqual({ exported: 1, moved: 0, failed: 0 });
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

        expect(result).toEqual({ exported: 2, moved: 0, failed: 1 });
        const manifest = JSON.parse(
            await readFile(join(dir, ".open-plaud-export.json"), "utf8"),
        );
        expect(Object.keys(manifest.entries).sort()).toEqual([
            "rec-b",
            "rec-c",
        ]);
    });

    it("takes over a manifest written under the old name", async () => {
        await exportRecordingsForUser("user-1");
        await rename(
            join(dir, ".open-plaud-export.json"),
            join(dir, ".riffado-export.json"),
        );

        const result = await exportRecordingsForUser("user-1");

        expect(result).toEqual({ exported: 0, moved: 0, failed: 0 });
        expect(await readdir(dir)).toContain(".open-plaud-export.json");
        expect(await readdir(dir)).not.toContain(".riffado-export.json");
    });

    it("refuses to run over a corrupt manifest", async () => {
        await writeFile(join(dir, ".open-plaud-export.json"), "{}");

        await expect(exportRecordingsForUser("user-1")).rejects.toThrow(
            /not a valid manifest/,
        );
    });

    it("is disabled on hosted and without a folder", async () => {
        mocks.env.IS_HOSTED = true;
        expect(isAudioExportEnabled()).toBe(false);
        expect(await exportRecordingsForUser("user-1")).toEqual({
            exported: 0,
            moved: 0,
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

    describe("with a calendar", () => {
        const CALENDAR_URL = "https://calendar.example/private-x/basic.ics";
        const fetchMock = vi.fn();

        beforeEach(() => {
            clearCalendarCache();
            mocks.env.AUDIO_EXPORT_CALENDAR_URLS = [CALENDAR_URL];
            fetchMock.mockReset();
            fetchMock.mockImplementation(async () => new Response(LECTURE_ICS));
            vi.stubGlobal("fetch", fetchMock);
        });

        afterEach(() => {
            mocks.env.AUDIO_EXPORT_CALENDAR_URLS = [];
            vi.unstubAllGlobals();
        });

        it("sorts recordings into one folder per event", async () => {
            const result = await exportRecordingsForUser("user-1");

            expect(result).toEqual({ exported: 3, moved: 0, failed: 0 });
            expect((await readdir(dir)).sort()).toEqual([
                ".open-plaud-export.json",
                "2026-10-13_14-00.mp3",
                "Analysis 1",
            ]);
            expect((await readdir(join(dir, "Analysis 1"))).sort()).toEqual([
                "2026-10-12_10-15.mp3",
                "2026-10-12_10-15_2.mp3",
            ]);
        });

        it("moves top-level files once a matching event exists", async () => {
            mocks.env.AUDIO_EXPORT_CALENDAR_URLS = [];
            await exportRecordingsForUser("user-1");
            mocks.env.AUDIO_EXPORT_CALENDAR_URLS = [CALENDAR_URL];
            await rm(join(dir, "2026-10-12_10-15_2.mp3"));

            const result = await exportRecordingsForUser("user-1");

            expect(result).toEqual({ exported: 0, moved: 1, failed: 0 });
            expect((await readdir(dir)).sort()).toEqual([
                ".open-plaud-export.json",
                "2026-10-13_14-00.mp3",
                "Analysis 1",
            ]);
            expect(await readdir(join(dir, "Analysis 1"))).toEqual([
                "2026-10-12_10-15.mp3",
            ]);
            const manifest = JSON.parse(
                await readFile(join(dir, ".open-plaud-export.json"), "utf8"),
            );
            expect(manifest.entries["rec-a"].file).toBe(
                "Analysis 1/2026-10-12_10-15.mp3",
            );
            expect(await exportRecordingsForUser("user-1")).toEqual({
                exported: 0,
                moved: 0,
                failed: 0,
            });
        });

        it("rewrites an edited recording inside its event folder", async () => {
            await exportRecordingsForUser("user-1");
            mocks.rows[0].plaudVersion = "2";

            expect(await exportRecordingsForUser("user-1")).toEqual({
                exported: 1,
                moved: 0,
                failed: 0,
            });
            expect(await readdir(join(dir, "Analysis 1"))).toHaveLength(2);
        });

        it("exports into the top level when the calendar is unreachable", async () => {
            vi.spyOn(console, "error").mockImplementation(() => {});
            fetchMock.mockImplementation(
                async () => new Response("down", { status: 503 }),
            );

            const result = await exportRecordingsForUser("user-1");

            expect(result).toEqual({ exported: 3, moved: 0, failed: 0 });
            expect(
                (await readdir(dir)).filter((n) => n.endsWith(".mp3")),
            ).toHaveLength(3);
        });
    });

    describe("with Plaud folders", () => {
        const folders = (entries: Record<string, string>) =>
            new Map(Object.entries(entries));
        const tree = async (): Promise<string[]> => {
            const out: string[] = [];
            for (const name of (await readdir(dir)).sort()) {
                if (name.endsWith(".json")) continue;
                if (name.endsWith(".mp3")) out.push(name);
                else {
                    for (const inner of (
                        await readdir(join(dir, name))
                    ).sort()) {
                        out.push(`${name}/${inner}`);
                    }
                }
            }
            return out;
        };

        afterEach(() => {
            mocks.env.AUDIO_EXPORT_CALENDAR_URLS = [];
            vi.unstubAllGlobals();
        });

        it("uses the Plaud folder first, then the calendar, then the top level", async () => {
            clearCalendarCache();
            mocks.env.AUDIO_EXPORT_CALENDAR_URLS = [
                "https://calendar.example/private-y/basic.ics",
            ];
            vi.stubGlobal(
                "fetch",
                vi.fn(async () => new Response(LECTURE_ICS)),
            );
            mocks.rows.push({
                ...mocks.rows[2],
                id: "rec-d",
                plaudFileId: "p-d",
                startTime: new Date("2026-10-20T20:00:00Z"),
                endTime: new Date("2026-10-20T21:00:00Z"),
            });

            const result = await exportRecordingsForUser(
                "user-1",
                folders({
                    "p-a": "KI-Systeme",
                    "p-b": "",
                    "p-c": "IoT: Anwendungen",
                    "p-d": "",
                }),
            );

            expect(result).toEqual({ exported: 4, moved: 0, failed: 0 });
            expect(await tree()).toEqual([
                "2026-10-20_22-00.mp3",
                "Analysis 1/2026-10-12_10-15.mp3",
                "IoT Anwendungen/2026-10-13_14-00.mp3",
                "KI-Systeme/2026-10-12_10-15.mp3",
            ]);
        });

        it("follows a recording to its new Plaud folder unless the user moved the file", async () => {
            await exportRecordingsForUser(
                "user-1",
                folders({ "p-a": "Alt", "p-b": "Alt", "p-c": "" }),
            );
            await rename(
                join(dir, "Alt", "2026-10-12_10-15_2.mp3"),
                join(dir, "meine-datei.mp3"),
            );

            const result = await exportRecordingsForUser(
                "user-1",
                folders({ "p-a": "Neu", "p-b": "Neu", "p-c": "Sonstiges" }),
            );

            expect(result).toEqual({ exported: 0, moved: 2, failed: 0 });
            expect(await tree()).toEqual([
                "Neu/2026-10-12_10-15.mp3",
                "Sonstiges/2026-10-13_14-00.mp3",
                "meine-datei.mp3",
            ]);
            const manifest = JSON.parse(
                await readFile(join(dir, ".open-plaud-export.json"), "utf8"),
            );
            expect(manifest.entries["rec-b"].file).toBe(
                "Alt/2026-10-12_10-15_2.mp3",
            );
        });

        it("moves nothing when the folders are unknown", async () => {
            await exportRecordingsForUser(
                "user-1",
                folders({ "p-a": "Alt", "p-b": "", "p-c": "" }),
            );

            expect(await exportRecordingsForUser("user-1", null)).toEqual({
                exported: 0,
                moved: 0,
                failed: 0,
            });
            expect(
                await exportRecordingsForUser(
                    "user-1",
                    folders({ "p-b": "Neu" }),
                ),
            ).toEqual({ exported: 0, moved: 1, failed: 0 });
            expect(await tree()).toEqual([
                "2026-10-13_14-00.mp3",
                "Alt/2026-10-12_10-15.mp3",
                "Neu/2026-10-12_10-15.mp3",
            ]);
        });

        it("passes the folders from scheduleAudioExport", async () => {
            scheduleAudioExport(
                "user-1",
                folders({ "p-a": "X", "p-b": "X", "p-c": "X" }),
            );
            await waitForAudioExportIdle();

            expect(await tree()).toEqual([
                "X/2026-10-12_10-15.mp3",
                "X/2026-10-12_10-15_2.mp3",
                "X/2026-10-13_14-00.mp3",
            ]);
        });
    });
});
