import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    type CalendarEvent,
    clearCalendarCache,
    loadCalendarEvents,
    matchCalendarEvent,
    parseCalendarEvents,
    safeFolderName,
} from "@/lib/audio-export/calendar";
import { LECTURE_ICS } from "./fixtures";

const WINDOW = {
    from: new Date("2026-10-01T00:00:00Z"),
    to: new Date("2026-12-01T00:00:00Z"),
};

function summarize(events: CalendarEvent[]) {
    return events
        .map((e) => ({
            title: e.title,
            start: e.start.toISOString(),
            end: e.end.toISOString(),
        }))
        .sort((a, b) => a.start.localeCompare(b.start));
}

describe("parseCalendarEvents", () => {
    it("expands recurring events across DST, EXDATE and moved occurrences", () => {
        const events = summarize(
            parseCalendarEvents(LECTURE_ICS, WINDOW, "Europe/Berlin"),
        );

        expect(events).toEqual([
            {
                title: "Analysis 1",
                start: "2026-10-12T08:15:00.000Z",
                end: "2026-10-12T09:45:00.000Z",
            },
            {
                title: "Lineare Algebra: Übung",
                start: "2026-10-13T06:30:00.000Z",
                end: "2026-10-13T08:00:00.000Z",
            },
            {
                title: "Sprechstunde",
                start: "2026-10-15T16:00:00.000Z",
                end: "2026-10-15T17:00:00.000Z",
            },
            {
                title: "Analysis 1",
                start: "2026-10-19T08:15:00.000Z",
                end: "2026-10-19T09:45:00.000Z",
            },
            {
                title: "Lerngruppe",
                start: "2026-10-20T12:00:00.000Z",
                end: "2026-10-20T13:00:00.000Z",
            },
            {
                title: "Analysis 1",
                start: "2026-10-26T09:15:00.000Z",
                end: "2026-10-26T10:45:00.000Z",
            },
            {
                title: "Analysis 1 (verlegt)",
                start: "2026-11-10T07:00:00.000Z",
                end: "2026-11-10T08:30:00.000Z",
            },
            {
                title: "Analysis 1",
                start: "2026-11-16T09:15:00.000Z",
                end: "2026-11-16T10:45:00.000Z",
            },
            {
                title: "Analysis 1",
                start: "2026-11-23T09:15:00.000Z",
                end: "2026-11-23T10:45:00.000Z",
            },
            {
                title: "Analysis 1",
                start: "2026-11-30T09:15:00.000Z",
                end: "2026-11-30T10:45:00.000Z",
            },
        ]);
    });

    it("only returns events inside the window", () => {
        const events = parseCalendarEvents(
            LECTURE_ICS,
            {
                from: new Date("2026-10-19T00:00:00Z"),
                to: new Date("2026-10-20T00:00:00Z"),
            },
            "Europe/Berlin",
        );
        expect(summarize(events).map((e) => e.start)).toEqual([
            "2026-10-19T08:15:00.000Z",
        ]);
    });

    it("reads floating times as UTC without a fallback zone", () => {
        const floating = parseCalendarEvents(LECTURE_ICS, WINDOW).find(
            (e) => e.title === "Lerngruppe",
        );
        expect(floating?.start.toISOString()).toBe("2026-10-20T14:00:00.000Z");
    });
});

describe("matchCalendarEvent", () => {
    const events = parseCalendarEvents(LECTURE_ICS, WINDOW, "Europe/Berlin");
    const at = (start: string, minutes: number) => {
        const from = new Date(start);
        return [from, new Date(from.getTime() + minutes * 60_000)] as const;
    };

    it("matches a recording that starts a few minutes early", () => {
        expect(
            matchCalendarEvent(events, ...at("2026-10-12T08:10:00Z", 95))
                ?.title,
        ).toBe("Analysis 1");
    });

    it("matches a recording that starts late in the lecture", () => {
        expect(
            matchCalendarEvent(events, ...at("2026-10-12T09:00:00Z", 45))
                ?.title,
        ).toBe("Analysis 1");
    });

    it("picks the event with the largest overlap in a long recording", () => {
        expect(
            matchCalendarEvent(events, ...at("2026-10-13T06:00:00Z", 240))
                ?.title,
        ).toBe("Lineare Algebra: Übung");
    });

    it("ignores a small overlap", () => {
        expect(
            matchCalendarEvent(events, ...at("2026-10-12T07:00:00Z", 80)),
        ).toBeUndefined();
    });

    it("returns nothing outside any event", () => {
        expect(
            matchCalendarEvent(events, ...at("2026-10-14T12:00:00Z", 60)),
        ).toBeUndefined();
    });
});

describe("safeFolderName", () => {
    it("keeps a normal title", () => {
        expect(safeFolderName("Analysis 1")).toBe("Analysis 1");
    });

    it("replaces characters Windows forbids", () => {
        expect(safeFolderName('Lineare Algebra: Übung "A/B" ')).toBe(
            "Lineare Algebra Übung A B",
        );
    });

    it("guards reserved names, dots and empty titles", () => {
        expect(safeFolderName("CON")).toBe("CON_");
        expect(safeFolderName("Analysis...")).toBe("Analysis");
        expect(safeFolderName("..")).toBeUndefined();
        expect(safeFolderName(" ?* ")).toBeUndefined();
    });

    it("caps the length", () => {
        expect(safeFolderName("x".repeat(200))?.length).toBe(80);
    });
});

describe("loadCalendarEvents", () => {
    const fetchMock = vi.fn();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    beforeEach(() => {
        clearCalendarCache();
        fetchMock.mockReset();
        errorSpy.mockClear();
        vi.stubGlobal("fetch", fetchMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("caches feeds and keeps secret URLs out of logs", async () => {
        fetchMock
            .mockResolvedValueOnce(new Response(LECTURE_ICS))
            .mockResolvedValueOnce(new Response("nope", { status: 404 }));
        const urls = [
            "https://calendar.example/private-secret-1/basic.ics",
            "https://calendar.example/private-secret-2/basic.ics",
        ];

        const first = await loadCalendarEvents(urls, WINDOW, "Europe/Berlin");
        fetchMock.mockRejectedValueOnce(
            new TypeError(`fetch failed for ${urls[1]}`),
        );
        const second = await loadCalendarEvents(urls, WINDOW, "Europe/Berlin");

        expect(first.events.length).toBe(10);
        expect(first.complete).toBe(false);
        expect(second.events.length).toBe(10);
        expect(second.complete).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        const logged = errorSpy.mock.calls.flat().join(" ");
        expect(logged).toContain("calendar 2 of 2 failed: HTTP 404");
        expect(logged).toContain("<url>");
        expect(logged).not.toContain("private-secret");
    });

    it("reports complete when every feed loads", async () => {
        fetchMock.mockResolvedValue(new Response(LECTURE_ICS));

        const loaded = await loadCalendarEvents(
            ["https://calendar.example/private-ok/basic.ics"],
            WINDOW,
            "Europe/Berlin",
        );

        expect(loaded.complete).toBe(true);
        expect(loaded.events.length).toBe(10);
    });
});
