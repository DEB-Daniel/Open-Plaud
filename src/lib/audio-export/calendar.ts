import ICAL from "ical.js";
import { timeZoneOffsetMinutes } from "@/lib/plaud/v4";

export interface CalendarEvent {
    title: string;
    start: Date;
    end: Date;
}

interface TimeWindow {
    from: Date;
    to: Date;
}

const MAX_OCCURRENCES_PER_EVENT = 5000;
const FETCH_TIMEOUT_MS = 20_000;
const FEED_CACHE_MS = 15 * 60_000;
const feedCache = new Map<string, { fetchedAt: number; ics: string }>();

/** Forget fetched calendar feeds. For tests. */
export function clearCalendarCache(): void {
    feedCache.clear();
}
const MAX_FOLDER_NAME_LENGTH = 80;
const WINDOWS_RESERVED_NAMES =
    /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

function wallTimeToDate(time: ICAL.Time, timeZone: string | undefined): Date {
    const wallMs = Date.UTC(
        time.year,
        time.month - 1,
        time.day,
        time.hour,
        time.minute,
        time.second,
    );
    if (!timeZone) return new Date(wallMs);
    const firstOffset = timeZoneOffsetMinutes(timeZone, wallMs) ?? 0;
    const guess = wallMs - firstOffset * 60_000;
    const offset = timeZoneOffsetMinutes(timeZone, guess) ?? firstOffset;
    return new Date(wallMs - offset * 60_000);
}

function toDate(time: ICAL.Time, fallbackTimeZone: string | undefined): Date {
    const tzid = time.zone?.tzid;
    if (!tzid || tzid === "floating") {
        return wallTimeToDate(time, fallbackTimeZone);
    }
    return time.toJSDate();
}

function isCancelled(event: ICAL.Event): boolean {
    const status = event.component.getFirstPropertyValue("status");
    return typeof status === "string" && status.toUpperCase() === "CANCELLED";
}

/**
 * Timed events of an iCalendar document that overlap `window`, with recurring
 * events expanded. All-day and cancelled events are skipped. Times without a
 * known zone are read in `fallbackTimeZone` (UTC when unset).
 */
export function parseCalendarEvents(
    ics: string,
    window: TimeWindow,
    fallbackTimeZone?: string,
): CalendarEvent[] {
    const calendar = new ICAL.Component(ICAL.parse(ics));
    for (const zone of calendar.getAllSubcomponents("vtimezone")) {
        ICAL.TimezoneService.register(zone);
    }

    const events: CalendarEvent[] = [];
    const push = (title: string, start: ICAL.Time, end: ICAL.Time) => {
        if (start.isDate) return;
        const startDate = toDate(start, fallbackTimeZone);
        const endDate = toDate(end, fallbackTimeZone);
        if (endDate <= window.from || startDate >= window.to) return;
        events.push({ title, start: startDate, end: endDate });
    };

    for (const component of calendar.getAllSubcomponents("vevent")) {
        const event = new ICAL.Event(component);
        if (event.isRecurrenceException() || isCancelled(event)) continue;
        const title = (event.summary ?? "").trim();
        if (!title || event.startDate?.isDate !== false) continue;

        if (!event.isRecurring()) {
            push(title, event.startDate, event.endDate);
            continue;
        }

        const iterator = event.iterator();
        for (let i = 0; i < MAX_OCCURRENCES_PER_EVENT; i++) {
            const next = iterator.next();
            if (!next) break;
            const details = event.getOccurrenceDetails(next);
            if (toDate(details.startDate, fallbackTimeZone) >= window.to) {
                break;
            }
            if (isCancelled(details.item)) continue;
            const occurrenceTitle = (details.item.summary ?? title).trim();
            push(occurrenceTitle || title, details.startDate, details.endDate);
        }
    }
    return events;
}

/**
 * The event a recording belongs to: the one with the largest overlap, if that
 * overlap covers at least half of the recording or half of the event.
 */
export function matchCalendarEvent(
    events: CalendarEvent[],
    start: Date,
    end: Date,
): CalendarEvent | undefined {
    const recordingStart = start.getTime();
    const recordingEnd = Math.max(end.getTime(), recordingStart + 1);
    let best: { event: CalendarEvent; overlap: number } | undefined;
    for (const event of events) {
        const eventStart = event.start.getTime();
        const eventEnd = event.end.getTime();
        const overlap =
            Math.min(recordingEnd, eventEnd) -
            Math.max(recordingStart, eventStart);
        if (overlap <= 0) continue;
        const coversRecording = overlap * 2 >= recordingEnd - recordingStart;
        const coversEvent = overlap * 2 >= eventEnd - eventStart;
        if (!coversRecording && !coversEvent) continue;
        if (
            !best ||
            overlap > best.overlap ||
            (overlap === best.overlap &&
                eventStart < best.event.start.getTime())
        ) {
            best = { event, overlap };
        }
    }
    return best?.event;
}

/** A Windows-safe folder name for a title, or undefined if none remains. */
export function safeFolderName(title: string): string | undefined {
    let name = title
        .normalize("NFC")
        .replace(/[<>:"/\\|?*]/g, " ")
        .split("")
        .filter((char) => char.charCodeAt(0) >= 32)
        .join("")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_FOLDER_NAME_LENGTH)
        .replace(/[. ]+$/, "")
        .trim();
    if (WINDOWS_RESERVED_NAMES.test(name)) name = `${name}_`;
    return name && name !== "." && name !== ".." ? name : undefined;
}

/**
 * Fetch and parse every calendar feed. A feed that fails is skipped with a
 * log line that names only its position, never its secret URL; `complete`
 * is false when any feed failed.
 */
export async function loadCalendarEvents(
    urls: string[],
    window: TimeWindow,
    fallbackTimeZone?: string,
): Promise<{ events: CalendarEvent[]; complete: boolean }> {
    const events: CalendarEvent[] = [];
    let complete = true;
    for (const [index, url] of urls.entries()) {
        const label = `calendar ${index + 1} of ${urls.length}`;
        try {
            let cached = feedCache.get(url);
            if (!cached || Date.now() - cached.fetchedAt > FEED_CACHE_MS) {
                const response = await fetch(url, {
                    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
                    headers: { accept: "text/calendar" },
                });
                if (!response.ok) {
                    console.error(
                        `[audio-export] ${label} failed: HTTP ${response.status}`,
                    );
                    complete = false;
                    continue;
                }
                cached = { fetchedAt: Date.now(), ics: await response.text() };
                feedCache.set(url, cached);
            }
            events.push(
                ...parseCalendarEvents(cached.ics, window, fallbackTimeZone),
            );
        } catch (error) {
            complete = false;
            const message =
                error instanceof Error
                    ? `${error.name}: ${error.message}`
                    : "unknown error";
            console.error(
                `[audio-export] ${label} failed:`,
                message.replace(/(https?|webcal):\/\/\S+/gi, "<url>"),
            );
        }
    }
    return { events, complete };
}
