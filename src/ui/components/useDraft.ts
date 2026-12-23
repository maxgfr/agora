/** `useState` whose value outlives the screen (see ../../app/drafts.ts). */
import { useState } from "preact/hooks";
import { drafts } from "../../app/state";

export function useDraft<T>(
  key: string,
  initial: T,
  /** False: never written anywhere, only kept while the page lives. */
  written = true,
): { value: T; set: (v: T) => void; drop: () => void } {
  const [value, setValue] = useState<T>(() => drafts.get(key, initial));
  return {
    value,
    set: (v) => {
      drafts.set(key, v, written);
      setValue(() => v);
    },
    drop: () => {
      drafts.drop(key);
      setValue(() => initial);
    },
  };
}
