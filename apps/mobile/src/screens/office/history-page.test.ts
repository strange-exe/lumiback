import { firstPageKey } from "@/screens/office/history-page";

describe("firstPageKey (HistoryList keeps older pages across a refetch)", () => {
  const page = {
    items: [{ id: "a" }, { id: "b" }],
    next_before: "2026-11-20T10:00:00Z",
  };

  it("is the same for a refetched first page with the same rows", () => {
    // Coming back to the screen refetches page 1: a new object, the same content.
    const again = { items: [{ id: "a" }, { id: "b" }], next_before: "2026-11-20T10:00:00Z" };
    expect(again).not.toBe(page);
    expect(firstPageKey(again)).toBe(firstPageKey(page));
  });

  it("changes when the newest row or the cursor changes", () => {
    const newer = { items: [{ id: "z" }, { id: "a" }], next_before: "2026-11-21T10:00:00Z" };
    expect(firstPageKey(newer)).not.toBe(firstPageKey(page));
    const moved = { items: [{ id: "a" }, { id: "b" }], next_before: "2026-11-19T10:00:00Z" };
    expect(firstPageKey(moved)).not.toBe(firstPageKey(page));
    const fewer = { items: [{ id: "a" }], next_before: "2026-11-20T10:00:00Z" };
    expect(firstPageKey(fewer)).not.toBe(firstPageKey(page));
  });

  it("works for number ids and cursors, and an empty page", () => {
    expect(firstPageKey({ items: [{ id: 7 }], next_before: 3 })).toBe(
      firstPageKey({ items: [{ id: 7 }], next_before: 3 }),
    );
    expect(firstPageKey({ items: [], next_before: null })).not.toBe(
      firstPageKey({ items: [{ id: 7 }], next_before: null }),
    );
  });
});
