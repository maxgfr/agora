import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { sync } from "../../app/sync-switch";
import { lang, t as shared } from "../i18n";
import { t } from "../i18n-keep";

/** The groups on a storage of the user's own: localkeep and its panel load once they are asked for. */
export function Backup(): JSX.Element {
  const [shown, setShown] = useState(sync.isSetUp());
  const [failed, setFailed] = useState(false);
  const place = useRef<HTMLDivElement>(null);
  const language = lang.value;
  useEffect(() => {
    if (!shown) return;
    let gone = false;
    let unmount = () => {};
    (async () => {
      const { getKeep, mountPanel, PANEL } = await sync.load();
      const keep = await getKeep();
      if (gone || !place.current) return;
      // The keys are in it: no file without a passphrase.
      unmount = mountPanel(place.current, keep, {
        lang: language,
        heading: 3,
        files: "sealed",
        messages: PANEL[language],
      });
    })().catch(() => {
      if (gone) return;
      setFailed(true);
      setShown(false);
    });
    return () => {
      gone = true;
      unmount();
    };
  }, [shown, language]);
  return (
    <section class="card stack" data-testid="backup">
      <h2>{t("keepTitle")}</h2>
      <p class="hint">{t("keepHint")}</p>
      {failed && (
        <p class="error" role="alert">
          {shared("keepFailed")}
        </p>
      )}
      {shown ? (
        <div class="keep" ref={place} />
      ) : (
        <button
          type="button"
          class="btn"
          onClick={() => {
            setFailed(false);
            setShown(true);
          }}
        >
          {t("keepOpen")}
        </button>
      )}
    </section>
  );
}
