/**
 * The app as it was published before the second membership rules (commit 6d9b247): its real code,
 * for tests where some devices are not updated. Never edit ./session.js; it was made with
 *
 *   git archive 6d9b247 src | tar -x -C old && cd old && \
 *     bun build src/model/session.ts --target=bun --packages=external --minify-whitespace --minify-syntax
 */
import type { GroupSession as Current } from "../../src/model/session";

export { foundGroup, joinRecord } from "../../src/model/session";
/** Same constructor and same methods, as far as the tests use them. */
export const GroupSession: typeof Current;
export type GroupSession = Current;
