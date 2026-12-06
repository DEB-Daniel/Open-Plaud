import { describe, expect, it } from "vitest";
import { mapPlaudV4Item } from "@/lib/plaud/v4";

const base = {
    node_id: "n_1",
    file_id: "file-1",
    name: "Vorlesung",
    duration_ms: 60_000,
    created_at_show_ms: 1_700_000_000_000,
};

describe("mapPlaudV4Item folder", () => {
    it("takes the user folder name", () => {
        expect(
            mapPlaudV4Item({
                ...base,
                parent_folder: {
                    folder_id: "on_fd_1",
                    name: " KI-Systeme ",
                },
            }).folder_name,
        ).toBe("KI-Systeme");
    });

    it("treats Plaud's own folders and no folder as none", () => {
        expect(
            mapPlaudV4Item({
                ...base,
                parent_folder: {
                    folder_id: "n_system_mem_x_1",
                    name: "Recordings",
                    system_folder_type: 1,
                },
            }).folder_name,
        ).toBe("");
        expect(
            mapPlaudV4Item({ ...base, parent_folder: null }).folder_name,
        ).toBe("");
    });

    it("leaves the folder unknown when Plaud does not send it", () => {
        expect("folder_name" in mapPlaudV4Item(base)).toBe(false);
    });
});
