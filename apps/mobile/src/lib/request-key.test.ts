import { contentOf, idempotencyHeaders, keyFor, newRequestKey } from "./request-key";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("newRequestKey", () => {
  it("makes an id the server accepts, a new one each time", () => {
    const keys = new Set(Array.from({ length: 50 }, () => newRequestKey()));
    expect(keys.size).toBe(50);
    for (const key of keys) expect(key).toMatch(ID);
  });
});

describe("keyFor", () => {
  // The API refuses a key reused with other content: after a lost answer, turning on Recall
  // or rewriting the text must send a new request, not replay "Sent to 1" for the old one.
  it("keeps the key for a retry of the same content and makes a new one when it changed", () => {
    let n = 0;
    const make = (): string => `key-${++n}`;
    const first = keyFor(null, contentOf({ text: "Gate at 9", recall: false }), make);
    expect(first.key).toBe("key-1");
    expect(keyFor(first, contentOf({ recall: false, text: "Gate at 9" }), make)).toBe(first);
    expect(keyFor(first, contentOf({ text: "Gate at 9", recall: true }), make).key).toBe("key-2");
    expect(keyFor(first, contentOf({ text: "Gate at 8", recall: false }), make).key).toBe("key-3");
  });

  it("compares nested content whatever the key order", () => {
    const a = contentOf({ title: "Mess", hostel_ids: ["a", "b"], extra: { x: 1, y: 2 } });
    expect(contentOf({ extra: { y: 2, x: 1 }, hostel_ids: ["a", "b"], title: "Mess" })).toBe(a);
    expect(contentOf({ title: "Mess", hostel_ids: ["b", "a"], extra: { x: 1, y: 2 } })).not.toBe(a);
  });
});

describe("idempotencyHeaders", () => {
  it("sends the key as the Idempotency-Key header, or nothing", () => {
    expect(idempotencyHeaders("k")).toEqual({ "Idempotency-Key": "k" });
    expect(idempotencyHeaders(undefined)).toEqual({});
  });
});
