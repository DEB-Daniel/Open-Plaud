import { afterAll, describe, expect, it, vi } from "vitest";

const originalNextPhase = vi.hoisted(() => {
    const previous = process.env.NEXT_PHASE;
    process.env.NEXT_PHASE = "phase-production-build";
    return previous;
});

import { envSchema } from "@/lib/env";

afterAll(() => {
    if (originalNextPhase === undefined) {
        delete process.env.NEXT_PHASE;
    } else {
        process.env.NEXT_PHASE = originalNextPhase;
    }
});

describe("audio export env", () => {
    it("splits calendar URLs and turns webcal into https", () => {
        const parsed = envSchema.parse({
            AUDIO_EXPORT_CALENDAR_URLS:
                " webcal://p01.example/private.ics,\nhttps://calendar.example/a/basic.ics ",
        });
        expect(parsed.AUDIO_EXPORT_CALENDAR_URLS).toEqual([
            "https://p01.example/private.ics",
            "https://calendar.example/a/basic.ics",
        ]);
    });

    it("defaults to no calendars and rejects other schemes", () => {
        expect(envSchema.parse({}).AUDIO_EXPORT_CALENDAR_URLS).toEqual([]);
        expect(() =>
            envSchema.parse({
                AUDIO_EXPORT_CALENDAR_URLS: "file:///etc/passwd",
            }),
        ).toThrow(/AUDIO_EXPORT_CALENDAR_URLS/);
    });

    it("validates the export time zone and bitrate", () => {
        const parsed = envSchema.parse({
            AUDIO_EXPORT_TIMEZONE: "Europe/Berlin",
        });
        expect(parsed.AUDIO_EXPORT_TIMEZONE).toBe("Europe/Berlin");
        expect(parsed.AUDIO_EXPORT_BITRATE_KBPS).toBe(64);
        expect(() =>
            envSchema.parse({ AUDIO_EXPORT_TIMEZONE: "Mars/Olympus" }),
        ).toThrow(/AUDIO_EXPORT_TIMEZONE/);
        expect(() =>
            envSchema.parse({ AUDIO_EXPORT_BITRATE_KBPS: "8" }),
        ).toThrow();
    });
});
