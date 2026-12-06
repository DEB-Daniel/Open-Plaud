/**
 * Regression: an interrupted first sync stored only the newest recordings.
 * Later syncs saw two pages of known recordings and stopped, so the oldest
 * recordings were never synced. Paging now continues while the user has
 * fewer synced recordings than Plaud reports.
 */
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock("@/lib/env", () => ({
    env: {
        DEFAULT_STORAGE_TYPE: "local",
        ENCRYPTION_KEY:
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    },
}));

vi.mock("@/db", () => ({
    db: {
        select: vi.fn(),
        insert: vi.fn(),
        update: vi.fn(),
        transaction: vi.fn(),
    },
}));

vi.mock("@/lib/plaud/client-factory", () => ({
    createPlaudClient: vi.fn(),
}));

vi.mock("@/lib/storage/factory", () => ({
    createUserStorageProvider: vi.fn().mockResolvedValue({
        uploadFile: vi.fn().mockResolvedValue(undefined),
        downloadFile: vi.fn().mockResolvedValue(Buffer.from("audio-data")),
    }),
}));

vi.mock("@/lib/notifications/bark", () => ({
    sendNewRecordingBarkNotification: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/notifications/email", () => ({
    sendNewRecordingEmail: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/transcription/transcribe-recording", () => ({
    transcribeRecording: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock("@/lib/webhooks/emit", () => ({
    emitEvent: vi.fn().mockResolvedValue(undefined),
}));

import { db } from "@/db";
import { plaudConnections, recordings, userSettings, users } from "@/db/schema";
import { createPlaudClient } from "@/lib/plaud/client-factory";
import { resetAutoTranscribeStateForTests } from "@/lib/sync/auto-transcribe-state";
import { syncRecordingsForUser } from "@/lib/sync/sync-recordings";

const USER_ID = "user-interrupted";
const PAGE_SIZE = 50;

function plaudRecording(index: number) {
    return {
        id: `plaud-${index}`,
        filename: `Recording ${index}.mp3`,
        duration: 60000,
        start_time: 1_700_000_000_000 - index * 60_000,
        end_time: 1_700_000_060_000 - index * 60_000,
        filesize: 1024,
        file_md5: `md5-${index}`,
        serial_number: "SN123",
        version_ms: 1000,
        timezone: 0,
        zonemins: 0,
        scene: 0,
        is_trash: false,
        is_trans: false,
        is_summary: false,
    };
}

function mockDb(syncedCount: number) {
    (db.select as Mock).mockImplementation((fields?: object) => {
        if (fields && "value" in fields) {
            return {
                from: () => ({
                    where: async () => [{ value: syncedCount }],
                }),
            };
        }
        let table: unknown;
        const chain = {
            from: (next: unknown) => {
                table = next;
                return chain;
            },
            leftJoin: () => chain,
            where: () => chain,
            limit: async () => {
                if (table === plaudConnections) {
                    return [
                        { id: "conn-1", userId: USER_ID, bearerToken: "x" },
                    ];
                }
                if (table === userSettings) {
                    return [{ importPlaudContent: false }];
                }
                if (table === users) return [{ email: "test@example.com" }];
                if (table === recordings) {
                    return [
                        {
                            id: "local-existing",
                            plaudVersion: "1000",
                            deletedAt: null,
                        },
                    ];
                }
                return [];
            },
        };
        return chain;
    });
}

function mockPlaud(total: number) {
    const all = Array.from({ length: total }, (_, i) => plaudRecording(i));
    const getRecordings = vi.fn(async (skip: number, limit: number) => ({
        data_file_total: total,
        data_file_list: all.slice(skip, skip + limit),
    }));
    (createPlaudClient as Mock).mockResolvedValue({
        getRecordings,
        hydrateRecording: vi.fn(async (r: unknown) => r),
        downloadRecording: vi.fn(),
    });
    return getRecordings;
}

describe("sync after an interrupted first sync", () => {
    beforeEach(() => {
        resetAutoTranscribeStateForTests();
        vi.clearAllMocks();
        (db.update as Mock).mockReturnValue({
            set: vi.fn().mockReturnValue({
                where: vi.fn().mockResolvedValue(undefined),
            }),
        });
    });

    it("keeps paging while fewer recordings are synced than Plaud lists", async () => {
        const getRecordings = mockPlaud(PAGE_SIZE * 3 + 10);
        mockDb(PAGE_SIZE * 2);

        const result = await syncRecordingsForUser(USER_ID);

        expect(result.errors).toEqual([]);
        expect(getRecordings.mock.calls.map((c) => c[0])).toEqual([
            0,
            PAGE_SIZE,
            PAGE_SIZE * 2,
            PAGE_SIZE * 3,
        ]);
    });

    it("stops after two unchanged pages once everything is synced", async () => {
        const getRecordings = mockPlaud(PAGE_SIZE * 3 + 10);
        mockDb(PAGE_SIZE * 3 + 10);

        await syncRecordingsForUser(USER_ID);

        expect(getRecordings.mock.calls.map((c) => c[0])).toEqual([
            0,
            PAGE_SIZE,
        ]);
    });
});
