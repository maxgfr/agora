import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { wipeAll } from "../../app/state";
import { t } from "../i18n";

export function Wipe(): JSX.Element {
  const [failed, setFailed] = useState(false);
  return (
    <>
      <button
        type="button"
        class="btn btn-danger"
        onClick={() => {
          if (!confirm(t("wipeConfirm"))) return;
          setFailed(false);
          wipeAll().catch(() => setFailed(true));
        }}
      >
        {t("wipe")}
      </button>
      {failed && (
        <p class="error" role="alert">
          {t("wipeFailed")}
        </p>
      )}
    </>
  );
}
