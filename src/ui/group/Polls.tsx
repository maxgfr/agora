import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { MAX_OPTIONS } from "../../model/events";
import type { GroupView, PollView } from "../../model/group";
import type { GroupSession } from "../../model/session";
import { Link } from "../components/Link";
import { useAction } from "../components/useAction";
import { useDraft } from "../components/useDraft";
import { CLOSE_HOURS, duration, t, when } from "../i18n";

export function memberName(view: GroupView, key: string): string {
  const m = [...view.members, ...view.excluded].find((x) => x.key === key);
  return m?.name ?? t("unnamed");
}

export function CloseSelect(props: { hours: number; onChange: (h: number) => void }): JSX.Element {
  return (
    <label class="field inline">
      <span>{t("closesIn")}</span>
      <select value={props.hours} onChange={(e) => props.onChange(Number(e.currentTarget.value))}>
        {CLOSE_HOURS.map((h) => (
          <option key={h} value={h}>
            {duration(h * 3_600_000)}
          </option>
        ))}
      </select>
    </label>
  );
}

function NewPoll(props: { s: GroupSession; onDone: () => void }): JSX.Element {
  const draft = useDraft(`poll:${props.s.record.id}`, {
    q: "",
    options: ["", ""],
    multi: false,
    hours: 72,
  });
  const { q, options, multi, hours } = draft.value;
  const edit = (patch: Partial<typeof draft.value>) => draft.set({ ...draft.value, ...patch });
  const answers = useRef<HTMLFieldSetElement>(null);
  const [focus, setFocus] = useState<number | null>(null);
  useEffect(() => {
    if (focus === null) return;
    answers.current?.querySelectorAll("input")[focus]?.focus();
    setFocus(null);
  }, [focus]);
  /** Goes to the answer after `i`, or adds one. */
  const next = (i: number) => {
    if (i + 1 === options.length) {
      if (options.length >= MAX_OPTIONS || !options[i]?.trim()) return;
      edit({ options: [...options, ""] });
    }
    setFocus(i + 1);
  };
  const { busy, error, run } = useAction();
  const valid = q.trim() && options.filter((o) => o.trim()).length >= 2;
  return (
    <form
      class="card stack"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await props.s.createPoll({
            q: q.trim(),
            options: options.map((o) => o.trim()).filter(Boolean),
            multi,
            closes: Date.now() + hours * 3_600_000,
          });
          draft.drop();
          props.onDone();
        });
      }}
    >
      <h2>{t("newPoll")}</h2>
      <label class="field">
        <span>{t("question")}</span>
        <input
          required
          maxLength={2000}
          value={q}
          data-testid="poll-q"
          onInput={(e) => edit({ q: e.currentTarget.value })}
        />
      </label>
      <fieldset class="stack-tight" ref={answers}>
        <legend>{t("options")}</legend>
        {options.map((o, i) => (
          <input
            key={i}
            maxLength={200}
            value={o}
            aria-label={t("optionN", { n: i + 1 })}
            placeholder={t("optionN", { n: i + 1 })}
            data-testid={`poll-option-${i}`}
            onInput={(e) => {
              const text = e.currentTarget.value;
              edit({ options: options.map((x, j) => (j === i ? text : x)) });
            }}
            onKeyDown={(e) => {
              // Enter here means "next answer": a poll sent by accident cannot be taken back.
              if (e.key !== "Enter" || e.isComposing) return;
              e.preventDefault();
              next(i);
            }}
          />
        ))}
        {options.length < MAX_OPTIONS && (
          <button
            type="button"
            class="btn btn-small btn-ghost"
            onClick={() => {
              edit({ options: [...options, ""] });
              setFocus(options.length);
            }}
          >
            + {t("addOption")}
          </button>
        )}
      </fieldset>
      <label class="check">
        <input
          type="checkbox"
          checked={multi}
          onChange={(e) => edit({ multi: e.currentTarget.checked })}
        />
        <span>{t("multi")}</span>
      </label>
      <CloseSelect hours={hours} onChange={(h) => edit({ hours: h })} />
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <div class="row">
        <button type="submit" class="btn btn-primary" disabled={busy || !valid}>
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

function pollTitle(view: GroupView, pv: PollView): string {
  return pv.poll.exclude
    ? t("motionAbout", { name: memberName(view, pv.poll.exclude) })
    : pv.poll.q;
}

export function Polls(props: { s: GroupSession; view: GroupView }): JSX.Element {
  const { s, view } = props;
  const creating = useDraft(`poll-form:${s.record.id}`, false);
  return (
    <section class="stack">
      {creating.value ? (
        <NewPoll s={s} onDone={creating.drop} />
      ) : (
        <button type="button" class="btn btn-primary" onClick={() => creating.set(true)}>
          + {t("newPoll")}
        </button>
      )}
      {view.polls.length === 0 && !creating.value && <p class="hint">{t("noPolls")}</p>}
      <ul class="tiles" data-testid="polls">
        {view.polls.map((pv) => (
          <li key={pv.id}>
            <Link to={{ name: "group", id: s.record.id, tab: "polls", item: pv.id }} class="tile">
              <span class="tile-title">
                {pv.poll.exclude && <span class="badge badge-warn">{t("motion")}</span>}{" "}
                {pollTitle(view, pv)}
              </span>
              <span class="tile-meta">
                <span>{t("voters", { n: pv.voters, m: pv.poll.ring.length })}</span>
                <span>·</span>
                <span>{pv.closed ? t("closed") : t("closesAt", { t: when(pv.poll.closes) })}</span>
                {pv.mine && <span class="badge badge-ok">✓</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Results(props: { pv: PollView }): JSX.Element {
  const { pv } = props;
  const max = Math.max(1, pv.voters);
  return (
    <ul class="results" data-testid="results">
      {pv.poll.options.map((o, i) => {
        const n = pv.counts[i] ?? 0;
        const pct = Math.round((n / max) * 100);
        const mine = pv.mine?.choice.includes(i);
        return (
          <li key={i} class={mine ? "result result-mine" : "result"}>
            <div class="result-label">
              <span>
                {o}
                {mine && <span class="faint"> · {t("you")}</span>}
              </span>
              <span class="result-count" data-testid={`count-${i}`}>
                {n}
              </span>
            </div>
            <div class="bar" aria-hidden="true">
              <span style={{ width: `${pct}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function PollDetail(props: { s: GroupSession; view: GroupView; id: string }): JSX.Element {
  const { s, view } = props;
  const pv = view.polls.find((p) => p.id === props.id);
  // Picked but not sent: kept while the group restarts (a phone waking up), never written.
  const picked = useDraft<{ choice: number[]; editing: boolean }>(
    `choice:${s.record.id}:${props.id}`,
    { choice: [], editing: false },
    false,
  );
  const { choice, editing } = picked.value;
  const [late, setLate] = useState(false);
  const { busy, error, run } = useAction();
  if (!pv) {
    return (
      <section class="stack">
        <Link
          to={{ name: "group", id: s.record.id, tab: "polls" }}
          class="btn btn-ghost btn-small back"
        >
          ← {t("tabPolls")}
        </Link>
        <p class="hint">{t("pollNotHere")}</p>
      </section>
    );
  }
  const inRing = pv.poll.ring.includes(s.me.card.key);
  // Under the second rules a yes to an exclusion counts for good: say so before, not after.
  const settled = pv.yesStays && pv.mine?.choice[0] === 0;
  // By the clock too: the view only follows once a timer fired, late on a phone that slept.
  const closed = pv.closed || Date.now() >= pv.poll.closes;
  const canVote = inRing && !closed && (!pv.mine || editing);
  const toggle = (i: number) => {
    const rest = choice.filter((c) => c !== i);
    const next = !pv.poll.multi ? [i] : choice.includes(i) ? rest : [...rest, i];
    picked.set({ choice: next, editing });
  };
  return (
    <section class="stack">
      <Link
        to={{ name: "group", id: s.record.id, tab: "polls" }}
        class="btn btn-ghost btn-small back"
      >
        ← {t("tabPolls")}
      </Link>
      <article class="card stack">
        {pv.poll.exclude && <span class="badge badge-warn">{t("motion")}</span>}
        <h2 data-testid="poll-title">{pollTitle(view, pv)}</h2>
        {pv.poll.exclude && <p class="hint">{t("motionHint")}</p>}
        {pv.needed !== undefined && !closed && (
          <p class="hint" data-testid="motion-needs">
            {t("motionNeeds", { n: pv.needed })}
            {pv.yesStays && ` ${t("yesStays")}`}
          </p>
        )}
        {!!pv.omitted && <p class="notice">{t("motionOmits", { n: pv.omitted })}</p>}
        <p class="tile-meta">
          <span data-testid="voters">{t("voters", { n: pv.voters, m: pv.poll.ring.length })}</span>
          <span>·</span>
          <span>{closed ? t("closed") : t("closesAt", { t: when(pv.poll.closes) })}</span>
          {pv.passed !== undefined && (
            <span class={pv.passed ? "badge badge-warn" : "badge"}>
              {pv.passed ? t("passed") : t("rejected")}
            </span>
          )}
        </p>
        {canVote ? (
          <form
            class="stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (Date.now() >= pv.poll.closes) {
                setLate(true);
                return;
              }
              void run(async () => {
                await s.vote(pv.id, choice);
                picked.drop();
              });
            }}
          >
            <fieldset class="choices">
              <legend class="sr-only">{pollTitle(view, pv)}</legend>
              {pv.poll.options.map((o, i) => (
                <label key={i} class="choice">
                  <input
                    type={pv.poll.multi ? "checkbox" : "radio"}
                    name={`poll-${pv.id}`}
                    checked={choice.includes(i)}
                    onChange={() => toggle(i)}
                  />
                  <span>{o}</span>
                </label>
              ))}
            </fieldset>
            <div class="row">
              <button type="submit" class="btn btn-primary" disabled={busy || choice.length === 0}>
                {t("vote")}
              </button>
              {editing && (
                <button type="button" class="btn btn-ghost" onClick={picked.drop}>
                  {t("cancel")}
                </button>
              )}
            </div>
          </form>
        ) : (
          <>
            {pv.mine && (
              <p class="ok-line" data-testid="my-vote">
                {t("yourVote", { c: pv.mine.choice.map((c) => pv.poll.options[c]).join(", ") })}
              </p>
            )}
            {pv.mine && !closed && inRing && !settled && (
              <button
                type="button"
                class="btn btn-small"
                onClick={() => picked.set({ choice: pv.mine?.choice ?? [], editing: true })}
              >
                {t("changeVote")}
              </button>
            )}
            {!inRing && <p class="hint">{t("notInRing")}</p>}
            {inRing && closed && !pv.mine && <p class="hint">{t("didNotVote")}</p>}
          </>
        )}
        {late && (
          <p class="error" role="alert">
            {t("closedMeanwhile")}
          </p>
        )}
        {error && (
          <p class="error" role="alert">
            {error}
          </p>
        )}
        <Results pv={pv} />
        <p class="hint small">{t("ringNote", { n: pv.poll.ring.length })}</p>
        {!pv.poll.exclude && pv.poll.ring.length < pv.rosterSize && (
          <p class="notice">{t("ringPartial", { n: pv.poll.ring.length, m: pv.rosterSize })}</p>
        )}
      </article>
    </section>
  );
}
