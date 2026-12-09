import { idempotencyHeaders, newRequestKey } from "./request-key";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("newRequestKey", () => {
  it("makes an id the server accepts, a new one each time", () => {
    const keys = new Set(Array.from({ length: 50 }, () => newRequestKey()));
    expect(keys.size).toBe(50);
    for (const key of keys) expect(key).toMatch(ID);
  });
});

describe("idempotencyHeaders", () => {
  it("sends the key as the Idempotency-Key header, or nothing", () => {
    expect(idempotencyHeaders("k")).toEqual({ "Idempotency-Key": "k" });
    expect(idempotencyHeaders(undefined)).toEqual({});
  });
});
