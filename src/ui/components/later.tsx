import type { ComponentType } from "preact";
import { lazy, Suspense } from "preact/compat";
import { t } from "../i18n";

/** A part of the app that is not on the first screen: loaded when it is opened. */
export const later = <P extends object>(load: () => Promise<ComponentType<P>>) => {
  const Loaded = lazy(() =>
    load().then(
      (screen) => ({ default: screen }),
      () => ({
        default: (() => <p class="error">{t("keepFailed")}</p>) as ComponentType<P>,
      }),
    ),
  );
  return (props: P) => (
    <Suspense fallback={<div class="spinner" aria-hidden="true" />}>
      <Loaded {...props} />
    </Suspense>
  );
};
