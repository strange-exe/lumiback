import { firstParam } from "./route-param";

describe("firstParam", () => {
  it("passes a single value through", () => {
    expect(firstParam("riya@geu.ac.in")).toBe("riya@geu.ac.in");
  });

  it("takes the first of a key repeated in a link (?email=a&email=b)", () => {
    expect(firstParam(["a@geu.ac.in", "b@geu.ac.in"])).toBe("a@geu.ac.in");
  });

  it("is empty when the key is missing or the list is empty", () => {
    expect(firstParam(undefined)).toBe("");
    expect(firstParam([])).toBe("");
  });
});
