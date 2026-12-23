import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { ActionView, GroupView } from "../../model/group";
import type { GroupSession } from "../../model/session";
import { NumberField } from "../components/NumberField";
import { useAction } from "../components/useAction";
import { useDraft } from "../components/useDraft";
import { t, when } from "../i18n";
import { CloseSelect } from "./Polls";

function NewAction(props: { s: GroupSession; view: GroupView; onDone: () => void }): JSX.Element {
  const draft = useDraft(`action:${props.s.record.id}`, {
    title: "",
    details: "",
    threshold: Math.max(1, Math.ceil(props.view.members.length / 2)),
    hours: 168,
  });
  const { title, details, threshold, hours } = draft.value;
  const edit = (patch: Partial<typeof draft.value>) => draft.set({ ...draft.value, ...patch });
  const { busy, error, run } = useAction();
  const max = props.view.members.length;
  return (
    <form
      class="card stack"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await props.s.createAction({
            title: title.trim(),
            details: details.trim(),
            threshold,
            closes: Date.now() + hours * 3_600_000,
          });
          draft.drop();
          props.onDone();
        });
      }}
    >
      <h2>{t("newAction")}</h2>
      <label class="field">
        <span>{t("actionTitle")}</span>
        <input
          required
          maxLength={200}
          value={title}
          placeholder={t("actionTitlePh")}
          data-testid="action-title"
          onInput={(e) => edit({ title: e.currentTarget.value })}
        />
      </label>
      <label class="field">
        <span>{t("actionDetails")}</span>
        <textarea
          rows={2}
          maxLength={2000}
          value={details}
          onInput={(e) => edit({ details: e.currentTarget.value })}
        />
      </label>
      <label class="field inline">
        <span>{t("threshold")}</span>
        <NumberField
          min={1}
          max={max}
          value={threshold}
          testId="action-threshold"
          onChange={(n) => edit({ threshold: n })}
        />
        <span>{t("thresholdUnit")}</span>
      </label>
      <CloseSelect hours={hours} onChange={(h) => edit({ hours: h })} />
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="row">
        <button type="submit" class="btn btn-primary" disabled={busy || !title.trim()}>
          {t("publish")}
        </button>
        <button
          type="button"
          class="btn btn-ghost"
          onClick={() => {
            draft.drop();
            props.onDone();
          }}
        >
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}

function ActionCard(props: { s: GroupSession; av: ActionView }): JSX.Element {
  const { s, av } = props;
  const { busy, error, run } = useAction();
  const a = av.action;
  const inRing = a.ring.includes(s.me.card.key);
  const on = av.mine?.on ?? false;
  const [late, setLate] = useState(false);
  const closed = av.closed || Date.now() >= a.closes;
  const pct = Math.min(100, Math.round((av.pledged / a.threshold) * 100));
  return (
    <li class="card stack" data-testid="action">
      <div class="row-between">
        <h2>{a.title}</h2>
        <span class={av.reached ? "badge badge-ok" : "badge"}>
          {av.reached ? t("reached") : t("notReached")}
        </span>
      </div>
      {a.details && <p class="prose">{a.details}</p>}
      <div class="bar bar-large" aria-hidden="true">
        <span style={{ width: `${pct}%` }} />
      </div>
      <p class="tile-meta">
        <span data-testid="pledged">{t("pledged", { n: av.pledged, t: a.threshold })}</span>
        <span>·</span>
        <span>{closed ? t("closed") : t("closesAt", { t: when(a.closes) })}</span>
      </p>
      {on && <p class="ok-line">{t("youPledged")}</p>}
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      {late && (
        <p class="error" role="alert">
          {t("closedMeanwhile")}
        </p>
      )}
      {inRing && !closed && (
        <button
          type="button"
          class={on ? "btn" : "btn btn-primary"}
          disabled={busy}
          onClick={() => {
            if (Date.now() >= a.closes) {
              setLate(true);
              return;
            }
            void run(async () => {
              await s.pledge(av.id, !on);
            });
          }}
        >
          {on ? t("unpledge") : t("pledge")}
        </button>
      )}
      {!inRing && <p class="hint">{t("notInRing")}</p>}
    </li>
  );
}

export function Actions(props: { s: GroupSession; view: GroupView }): JSX.Element {
  const { s, view } = props;
  const creating = useDraft(`action-form:${s.record.id}`, false);
  return (
    <section class="stack">
      <p class="hint">{t("actionHint")}</p>
      {creating.value ? (
        <NewAction s={s} view={view} onDone={creating.drop} />
      ) : (
        <button type="button" class="btn btn-primary" onClick={() => creating.set(true)}>
          + {t("newAction")}
        </button>
      )}
      {view.actions.length === 0 && !creating.value && <p class="hint">{t("noActions")}</p>}
      <ul class="stack list-plain" data-testid="actions">
        {view.actions.map((av) => (
          <ActionCard key={av.id} s={s} av={av} />
        ))}
      </ul>
    </section>
  );
}
