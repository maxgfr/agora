import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { fromB64u, randomBytes, readU32 } from "../../lib/bytes";
import { cardCode, fingerprint, parseAnswer, requestCode } from "../../model/codes";
import type { GroupView } from "../../model/group";
import type { GroupSession } from "../../model/session";
import { CodeBox, CodeInput } from "../components/Codes";
import { useAction } from "../components/useAction";
import { useIntent } from "../components/useIntent";
import { t } from "../i18n";

/**
 * Ten seconds to three minutes, from the CSPRNG (the delay is what unlinks an admission from the
 * moment its ticket was signed, so it must not be guessable): enough to blur that moment.
 */
function randomDelay(): number {
  return 10_000 + (readU32(randomBytes(4)) % 170_000);
}

/** A delayed admission: a countdown (the wait is deliberate, not a frozen page), and a way out. */
function AdmitCountdown(props: { s: GroupSession; at: number }): JSX.Element {
  const [now, setNow] = useState(Date.now());
  const { busy, error, run } = useAction();
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((props.at - now) / 1000));
  if (left === 0)
    return (
      <p class="notice" data-testid="admit-scheduled">
        {t("admitPublishing")}
      </p>
    );
  const mm = Math.floor(left / 60);
  const ss = String(left % 60).padStart(2, "0");
  return (
    <div class="notice stack-tight" data-testid="admit-scheduled">
      <p>
        <strong>{t("admitCountdown", { t: `${mm}:${ss}` })}</strong>
      </p>
      <p class="small">{t("admitCountdownHint")}</p>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        class="btn btn-small"
        disabled={busy}
        onClick={() => void run(() => props.s.admitNow())}
      >
        {t("admitNow")}
      </button>
    </div>
  );
}

/** The newcomer types the name of a member who knows them; no list of members is ever shown. */
function AskMember(props: { s: GroupSession; view: GroupView }): JSX.Element {
  const { s, view } = props;
  void s.recordRev.value;
  const [name, setName] = useState("");
  const { busy, error, run } = useAction();
  const vouchedBy = new Set(s.vouches.value.map((v) => v.by));
  const done = (asked: string) =>
    view.members.some(
      (m) => m.name?.toLocaleLowerCase() === asked.toLocaleLowerCase() && vouchedBy.has(m.key),
    );
  return (
    <div class="stack">
      <h3>{t("askMember")}</h3>
      <p class="hint">{t("askMemberHint")}</p>
      <form
        class="row"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await s.requestVouch(name);
            setName("");
          });
        }}
      >
        <input
          class="grow"
          maxLength={64}
          value={name}
          autocomplete="off"
          aria-label={t("askMemberLabel")}
          placeholder={t("askMemberPh")}
          data-testid="ask-member"
          onInput={(e) => setName(e.currentTarget.value)}
        />
        <button type="submit" class="btn btn-primary" disabled={busy || !name.trim()}>
          {t("sendRequest")}
        </button>
      </form>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      {(s.record.asked ?? []).length > 0 && (
        <ul class="list-plain stack-tight" data-testid="asked">
          {(s.record.asked ?? []).map((n) => (
            <li key={n} class={done(n) ? "ok-line" : "hint"}>
              {done(n) ? t("askedDone", { name: n }) : t("askedPending", { name: n })}
            </li>
          ))}
        </ul>
      )}
      {(s.record.asked ?? []).length > 0 && (
        <p class="hint">
          {t("yourEmojis")} <span class="fingerprint-inline">{fingerprint(s.me.card)}</span>
        </p>
      )}
    </div>
  );
}

function TicketPath(props: { s: GroupSession; view: GroupView }): JSX.Element {
  const { s } = props;
  void s.recordRev.value;
  const [prefill, setPrefill] = useState<string | null>(null);
  useIntent(s.record.id, "answer", (i) => setPrefill(i.text));
  const rec = s.record;
  const issuers = props.view.policy?.issuers ?? [];
  const [delay, setDelay] = useState(true);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (rec.pendingAdmit) return <AdmitCountdown s={s} at={rec.pendingAdmit.at} />;
  const delayMs = () => (delay ? randomDelay() : 0);
  return (
    <div class="stack">
      <form
        class="row"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await s.usePassword(password, delayMs());
          } catch (err) {
            const why = err instanceof Error ? err.message : "";
            setError(why === "used" ? t("passwordUsed") : t("passwordUnknown"));
          } finally {
            setBusy(false);
          }
        }}
      >
        <input
          class="grow password-input"
          value={password}
          maxLength={20}
          autocomplete="off"
          autocapitalize="characters"
          spellcheck={false}
          placeholder="XXXX-XXXX-XXXX"
          aria-label={t("entryPassword")}
          data-testid="entry-password"
          onInput={(e) => {
            setPassword(e.currentTarget.value);
            setError(null);
          }}
        />
        <button type="submit" class="btn btn-primary" disabled={busy || !password.trim()}>
          {t("enter")}
        </button>
      </form>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <label class="check">
        <input
          type="checkbox"
          checked={delay}
          data-testid="delay-admit"
          onChange={(e) => setDelay(e.currentTarget.checked)}
        />
        <span>
          {t("delayAdmit")}
          <small class="hint">{t("delayAdmitHint")}</small>
        </span>
      </label>
      <details class="other-method" open={!!rec.ticket || !!prefill}>
        <summary>{t("scannedMethodNewcomer")}</summary>
        {!rec.ticket ? (
          <button type="button" class="btn" onClick={() => s.requestTicket(issuers[0] as string)}>
            {t("requestTicket")}
          </button>
        ) : (
          <div class="stack">
            <h3>{t("yourRequest")}</h3>
            <CodeBox
              code={requestCode(s.record.id, fromB64u(rec.ticket.request))}
              label={t("yourRequest")}
              testId="ticket-request"
            />
            <CodeInput
              label={t("pasteAnswer")}
              submit={t("validateTicket")}
              testId="ticket-answer"
              prefill={prefill}
              onCode={async (text) => {
                const parsed = parseAnswer(text);
                if (!parsed) return t("invalidAnswer");
                if (parsed.groupId && parsed.groupId !== s.record.id) return t("codeWrongGroup");
                try {
                  await s.acceptTicket(parsed.value, delayMs());
                  return null;
                } catch {
                  return t("invalidAnswer");
                }
              }}
            />
          </div>
        )}
      </details>
    </div>
  );
}

export function Admission(props: { s: GroupSession; view: GroupView }): JSX.Element {
  const { s, view } = props;
  const policy = view.policy;
  const need = s.vouchesNeeded();
  const got = s.vouches.value.length;
  const card = s.me.card;
  return (
    <div class="stack">
      <div class="card stack">
        <h2>{t("notMemberYet")}</h2>
        <p class="hint">{t("notMemberHint")}</p>
      </div>
      {policy && policy.vouches > 0 && (
        <section class="card stack">
          <h2>{t("vouchPath")}</h2>
          <p class="hint">{t("vouchPathHint", { k: need })}</p>
          <AskMember s={s} view={view} />
          <h3>{t("inPerson")}</h3>
          <p class="hint">{t("inPersonHint")}</p>
          <CodeBox
            code={cardCode(card, s.record.id)}
            label={t("vouchPath")}
            testId="my-card"
            share
          />
          <p class="fingerprint">{fingerprint(card)}</p>
          <p class="hint">{t("fingerprintHint")}</p>
          <p class="progress-label" data-testid="vouch-count">
            {t("vouchesReceived", { n: got, k: need })}
          </p>
        </section>
      )}
      {policy && policy.issuers.length > 0 && (
        <section class="card stack">
          <h2>{t("ticketPath")}</h2>
          <p class="hint">{t("ticketPathHint")}</p>
          <TicketPath s={s} view={view} />
        </section>
      )}
    </div>
  );
}
