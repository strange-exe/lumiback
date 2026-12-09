/**
 * The student ending their own session in a way the server can answer first: deleting the
 * account. Once it is gone, a location fix already on its way gets a 401 and its refresh is
 * refused, which looks exactly like the server signing the student out ("Location sharing
 * stopped. You were signed out..."). The delete can't stop sharing first, as sign-out does:
 * the server may refuse it (409, out right now) and sharing must then go on.
 *
 * So while one runs, a refusal asks how it ended: gone through, the refusal was the student's
 * own doing and nobody is told otherwise; refused or failed, it was the server's, as usual.
 */
let pending: Promise<boolean> | null = null;

/** Runs the student's own ending of the session; refusals meanwhile wait for its outcome. */
export async function endingByChoice<T>(work: () => Promise<T>): Promise<T> {
  let settle!: (wentThrough: boolean) => void;
  const outcome = new Promise<boolean>((resolve) => (settle = resolve));
  pending = outcome;
  try {
    const result = await work();
    settle(true);
    return result;
  } catch (error) {
    settle(false);
    throw error;
  } finally {
    if (pending === outcome) pending = null;
  }
}

/**
 * Whether a refusal seen now came from the student's own ending: true once that ending went
 * through, false when none was running or it failed. Call it when the refusal is seen (the
 * ending may finish while the caller is still stopping things), then await it.
 */
export function refusalWasChosen(): Promise<boolean> {
  return pending ?? Promise.resolve(false);
}
