/**
 * Sync stores each recording's Plaud 4.0 folder (encrypted) where it
 * changed, clears it when the recording left its folder, and leaves
 * recordings Plaud did not list untouched.
 */
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

vi.mock("@/lib/env", () => ({
    env: {
        DEFAULT_STORAGE_TYPE: "local",
        ENCRYPTION_KEY:
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        AUDIO_EXPORT_CALENDAR_URLS: [],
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
    createUserStorageProvider: vi.fn().mockResolvedValue({}),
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
import { decryptText, encryptText } from "@/lib/encryption/fields";
import { createPlaudClient } from "@/lib/plaud/client-factory";
import { resetAutoTranscribeStateForTests } from "@/lib/sync/auto-transcribe-state";
import { syncRecordingsForUser } from "@/lib/sync/sync-recordings";

const USER_ID = "user-folders";

function listed(id: string, folder: string) {
    return {
        id,
        filename: id,
        duration: 60000,
        start_time: 1_700_000_000_000,
        end_time: 1_700_000_060_000,
        filesize: 0,
        file_md5: "",
        serial_number: "",
        version_ms: 1000,
        edit_time: 1000,
        timezone: 0,
        zonemins: 0,
        scene: 0,
        is_trash: false,
        is_trans: false,
        is_summary: false,
        source: "v4" as const,
        folder_name: folder,
    };
}

const storedRows = () => [
    { id: "r1", plaudFileId: "p1", plaudFolder: encryptText("KI-Systeme") },
    { id: "r2", plaudFileId: "p2", plaudFolder: encryptText("Alt") },
    { id: "r3", plaudFileId: "p3", plaudFolder: encryptText("Sonstiges") },
    { id: "r4", plaudFileId: "p4", plaudFolder: encryptText("Behalten") },
    { id: "r5", plaudFileId: "p5", plaudFolder: null },
];

describe("sync stores Plaud folders", () => {
    let folderUpdates: Array<{ plaudFolder: string | null }>;

    beforeEach(() => {
        resetAutoTranscribeStateForTests();
        vi.clearAllMocks();
        folderUpdates = [];
        (db.update as Mock).mockImplementation((table: unknown) => ({
            set: (values: Record<string, unknown>) => ({
                where: async () => {
                    if (table === recordings && "plaudFolder" in values) {
                        folderUpdates.push(
                            values as { plaudFolder: string | null },
                        );
                    }
                },
            }),
        }));
        (db.select as Mock).mockImplementation((fields?: object) => {
            if (fields && "plaudFolder" in fields) {
                return {
                    from: () => ({ where: async () => storedRows() }),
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
                            { id: "c1", userId: USER_ID, bearerToken: "x" },
                        ];
                    }
                    if (table === userSettings) return [{}];
                    if (table === users) return [{ email: "t@example.com" }];
                    if (table === recordings) {
                        return [
                            {
                                id: "existing",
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
        const all = [
            listed("p1", "KI-Systeme"),
            listed("p2", "Neu"),
            listed("p3", ""),
            listed("p5", "IoT Anwendungen"),
        ];
        (createPlaudClient as Mock).mockResolvedValue({
            usingPlaudV4: true,
            getRecordings: vi.fn(async (skip = 0, limit = 99999) => ({
                data_file_total: all.length,
                data_file_list: all.slice(skip, skip + limit),
            })),
            hydrateRecording: vi.fn(async (r: unknown) => r),
        });
    });

    it("updates only changed folders and encrypts them", async () => {
        const result = await syncRecordingsForUser(USER_ID);

        expect(result.errors).toEqual([]);
        expect(folderUpdates).toHaveLength(3);
        const written = folderUpdates.map((u) =>
            u.plaudFolder === null ? null : decryptText(u.plaudFolder),
        );
        expect(written).toEqual(["Neu", null, "IoT Anwendungen"]);
        expect(folderUpdates[0].plaudFolder).not.toBe("Neu");
    });
});
