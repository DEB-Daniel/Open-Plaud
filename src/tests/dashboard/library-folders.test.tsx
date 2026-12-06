/**
 * @vitest-environment jsdom
 *
 * Plaud folders in the library sidebar: counted and sorted from the
 * recordings, listed under Library, and selectable.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    FoldersSection,
    LibraryNavItem,
} from "@/components/dashboard/library-sidebar";
import { libraryFolders } from "@/components/dashboard/workstation";
import type { Recording } from "@/types/recording";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));

afterEach(cleanup);

function recording(id: string, folder: string | null): Recording {
    return {
        id,
        filename: id,
        duration: 1000,
        startTime: "2026-10-12T08:15:00.000Z",
        filesize: 1,
        deviceSn: "SN",
        folder,
    };
}

describe("libraryFolders", () => {
    it("counts recordings per folder, skips unsorted ones, sorts by name", () => {
        expect(
            libraryFolders([
                recording("a", "KI-Systeme"),
                recording("b", "Digitales Projekt B"),
                recording("c", null),
                recording("d", "KI-Systeme"),
                recording("e", "Analysis 10"),
                recording("f", "Analysis 2"),
            ]),
        ).toEqual([
            { name: "Analysis 2", count: 1 },
            { name: "Analysis 10", count: 1 },
            { name: "Digitales Projekt B", count: 1 },
            { name: "KI-Systeme", count: 2 },
        ]);
    });
});

describe("FoldersSection", () => {
    const folders = [
        { name: "IoT Anwendungen", count: 31 },
        { name: "KI-Systeme", count: 23 },
    ];

    it("lists folders with counts and marks the selected one", () => {
        render(
            <FoldersSection
                folders={folders}
                selectedFolder="KI-Systeme"
                onSelectFolder={() => {}}
                variant="sidebar"
            />,
        );
        expect(screen.getByRole("heading", { name: "Folders" })).not.toBeNull();
        const selected = screen.getByRole("button", { name: /KI-Systeme/ });
        expect(selected.getAttribute("aria-current")).toBe("page");
        expect(selected.textContent).toContain("23");
        expect(
            screen
                .getByRole("button", { name: /IoT Anwendungen/ })
                .getAttribute("aria-current"),
        ).toBeNull();
    });

    it("reports the clicked folder", () => {
        const onSelectFolder = vi.fn();
        render(
            <FoldersSection
                folders={folders}
                selectedFolder={null}
                onSelectFolder={onSelectFolder}
                variant="drawer"
            />,
        );
        fireEvent.click(
            screen.getByRole("button", { name: /IoT Anwendungen/ }),
        );
        expect(onSelectFolder).toHaveBeenCalledWith("IoT Anwendungen");
    });

    it("renders nothing without folders", () => {
        const { container } = render(
            <FoldersSection
                folders={[]}
                selectedFolder={null}
                onSelectFolder={() => {}}
                variant="sidebar"
            />,
        );
        expect(container.innerHTML).toBe("");
    });
});

describe("LibraryNavItem", () => {
    it("is only current while no folder is selected", () => {
        render(
            <LibraryNavItem
                recordingCount={246}
                onClick={() => {}}
                variant="sidebar"
                active={false}
            />,
        );
        expect(
            screen
                .getByRole("button", { name: /Library/ })
                .getAttribute("aria-current"),
        ).toBeNull();
    });
});
