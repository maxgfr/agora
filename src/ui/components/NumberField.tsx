/**
 * A whole number typed by hand. The field keeps what is typed, even while it is empty or out of
 * range: putting a number back at once turns "delete the 2, type 3" into 13. The browser refuses to
 * send the form until the number fits.
 */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";

export function NumberField(props: {
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
  testId?: string;
}): JSX.Element {
  const [text, setText] = useState(String(props.value));
  const take = (raw: string) => {
    const n = Number(raw);
    if (raw.trim() && Number.isInteger(n) && n >= props.min && n <= props.max && n !== props.value)
      props.onChange(n);
  };
  // What is typed may fit from now on: it is what the form sends.
  useEffect(() => take(text), [props.min, props.max]);
  return (
    <input
      type="number"
      inputMode="numeric"
      required
      min={props.min}
      max={props.max}
      step={1}
      value={text}
      data-testid={props.testId}
      onInput={(e) => {
        setText(e.currentTarget.value);
        take(e.currentTarget.value);
      }}
    />
  );
}
