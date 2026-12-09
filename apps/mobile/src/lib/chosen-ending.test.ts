import { endingByChoice, refusalWasChosen } from "@/lib/chosen-ending";

describe("whether a refusal was the student's own doing", () => {
  it("is not, with no ending of theirs running", async () => {
    expect(await refusalWasChosen()).toBe(false);
  });

  it("is, when seen during an ending that went through", async () => {
    let finish!: () => void;
    const ending = endingByChoice(() => new Promise<void>((resolve) => (finish = resolve)));
    const chosen = refusalWasChosen();
    finish();
    await ending;
    expect(await chosen).toBe(true);
  });

  it("is not, when that ending failed, and the failure still reaches its caller", async () => {
    const failure = new Error("409");
    let fail!: () => void;
    const ending = endingByChoice(
      () => new Promise<void>((_, reject) => (fail = () => reject(failure))),
    );
    const chosen = refusalWasChosen();
    fail();
    await expect(ending).rejects.toBe(failure);
    expect(await chosen).toBe(false);
  });

  it("is not, for a refusal after the ending finished (the next student's session)", async () => {
    await endingByChoice(async () => "done");
    expect(await refusalWasChosen()).toBe(false);
  });
});
