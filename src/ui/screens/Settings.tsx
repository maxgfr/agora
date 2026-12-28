import type { JSX } from "preact";
import { lazy, Suspense } from "preact/compat";
import { useState } from "preact/hooks";
import { blocks, diag, report } from "../../app/diag";
import { badAddress, DEFAULT_SETTINGS, saveSettings, settings } from "../../app/settings";
import {
  groups,
  locked,
  restartSessions,
  session,
  sessionsVersion,
  setPassphrase,
} from "../../app/state";
import { Link } from "../components/Link";
import { Wipe } from "../components/Wipe";
import { lang, setLang, t } from "../i18n";

const failed = () => (
  <p class="error" role="alert">
    {t("keepFailed")}
  </p>
);
const Backup = lazy(() =>
  import("../components/Backup").then(
    (m) => ({ default: m.Backup }),
    // The rest of the settings stays.
    () => ({ default: failed }),
  ),
);

const lines = (s: string) =>
  s
    .split(/\s+/)
    .map((x) => x.trim())
    .filter(Boolean);

function Lock(): JSX.Element {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [error, setError] = useState<"mismatch" | "saveFailed" | null>(null);
  const [busy, setBusy] = useState(false);
  const change = async (pass: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await setPassphrase(pass);
      setA("");
      setB("");
    } catch {
      setError("saveFailed");
    } finally {
      setBusy(false);
    }
  };
  const problem = error && (
    <p class="error" role="alert">
      {t(error)}
    </p>
  );
  if (locked.value) {
    return (
      <div class="stack">
        <p class="ok-line">{t("lockedOn")}</p>
        {problem}
        <button type="button" class="btn" disabled={busy} onClick={() => void change(null)}>
          {t("removeLock")}
        </button>
      </div>
    );
  }
  return (
    <form
      class="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (a !== b) setError("mismatch");
        else void change(a);
      }}
    >
      <label class="field">
        <span>{t("passphrase")}</span>
        <input
          type="password"
          autocomplete="new-password"
          minLength={8}
          value={a}
          onInput={(e) => setA(e.currentTarget.value)}
        />
      </label>
      <label class="field">
        <span>{t("passphraseRepeat")}</span>
        <input
          type="password"
          autocomplete="new-password"
          value={b}
          onInput={(e) => setB(e.currentTarget.value)}
        />
      </label>
      {problem}
      <button type="submit" class="btn" disabled={busy || a.length < 8}>
        {t("setLock")}
      </button>
    </form>
  );
}

function Diagnostics(): JSX.Element {
  void sessionsVersion.value;
  const list = blocks.value;
  const worst = list.reduce((m, b) => Math.max(m, b.ms), 0);
  const [copied, setCopied] = useState<"copied" | "copyFailed" | null>(null);
  const extra = {
    groups: groups.value.length,
    sessions: groups.value.map((g) => {
      const s = session(g.id);
      return {
        relays: s?.relays.value?.state ?? "none",
        peers: s?.peers.value ?? 0,
        verifying: s?.verifying.value ?? null,
        storageFailed: s?.storageFailed.value ?? false,
      };
    }),
  };
  return (
    <section class="card stack" data-testid="diagnostics">
      <h2>{t("diagTitle")}</h2>
      <p class="hint">{t("diagHint")}</p>
      <ul class="list-plain stack-tight small">
        <li>
          {list.length === 0 ? t("diagNoBlock") : t("diagWorst", { ms: worst, n: list.length })}
        </li>
        <li>{t("diagWorker", { n: diag.workerRestarts })}</li>
        <li>{t("diagStorage", { n: diag.storageErrors })}</li>
        <li>{t("diagReconnects", { n: diag.reconnects })}</li>
      </ul>
      <button
        type="button"
        class="btn btn-small"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(report(extra));
            setCopied("copied");
            setTimeout(() => setCopied(null), 1500);
          } catch {
            setCopied("copyFailed");
          }
        }}
      >
        {t(copied ?? "diagCopy")}
      </button>
    </section>
  );
}

export function SettingsScreen(): JSX.Element {
  const s = settings.value;
  const [relays, setRelays] = useState(s.relays.join("\n"));
  const [trackers, setTrackers] = useState(s.trackers.join("\n"));
  const [stun, setStun] = useState(s.stun.join("\n"));
  const [torrent, setTorrent] = useState(s.torrent);
  const [relayOnly, setRelayOnly] = useState(s.relayOnly);
  const [turn, setTurn] = useState(s.turn ?? { url: "", username: "", credential: "" });
  const [saved, setSaved] = useState(false);
  const [notStored, setNotStored] = useState(false);
  const [bad, setBad] = useState<string | null>(null);

  return (
    <div class="stack narrow">
      <Link to={{ name: "home" }} class="btn btn-ghost btn-small back">
        ← {t("back")}
      </Link>
      <h1>{t("settings")}</h1>
      <section class="card stack">
        <h2>{t("language")}</h2>
        <div class="segmented" role="radiogroup" aria-label={t("language")}>
          {(["fr", "en"] as const).map((l) => (
            <label key={l} class={lang.value === l ? "seg seg-on" : "seg"}>
              <input
                type="radio"
                class="sr-only"
                name="lang"
                checked={lang.value === l}
                onChange={() => setLang(l)}
              />
              {l === "fr" ? "Français" : "English"}
            </label>
          ))}
        </div>
      </section>
      <section class="card stack">
        <h2>{t("lockTitle")}</h2>
        <p class="hint">{t("lockHint")}</p>
        <Lock />
      </section>
      <Suspense fallback={null}>
        <Backup />
      </Suspense>
      <form
        class="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          const ws = location.hostname === "localhost" ? ["wss:", "ws:"] : ["wss:"];
          const wrong =
            badAddress([...lines(relays), ...lines(trackers)], ws) ??
            badAddress(lines(stun), ["stun:", "stuns:"]) ??
            badAddress(lines(turn.url), ["turn:", "turns:"]);
          setBad(wrong);
          if (wrong) return;
          const stored = saveSettings({
            relays: lines(relays),
            trackers: lines(trackers),
            stun: lines(stun),
            torrent,
            relayOnly,
            turn: turn.url.trim() ? { ...turn, url: turn.url.trim() } : null,
          });
          void restartSessions();
          setNotStored(!stored);
          if (!stored) return;
          setSaved(true);
          setTimeout(() => setSaved(false), 1500);
        }}
      >
        <h2>{t("network")}</h2>
        <label class="field">
          <span>{t("relays")}</span>
          <textarea
            rows={4}
            spellcheck={false}
            value={relays}
            onInput={(e) => setRelays(e.currentTarget.value)}
          />
          <small class="hint">{t("relaysHint")}</small>
        </label>
        <label class="check">
          <input
            type="checkbox"
            checked={torrent}
            onChange={(e) => setTorrent(e.currentTarget.checked)}
          />
          <span>{t("useTrackers")}</span>
        </label>
        <label class="field">
          <span>{t("trackers")}</span>
          <textarea
            rows={2}
            spellcheck={false}
            value={trackers}
            onInput={(e) => setTrackers(e.currentTarget.value)}
          />
        </label>
        <label class="field">
          <span>{t("stun")}</span>
          <textarea
            rows={2}
            spellcheck={false}
            value={stun}
            onInput={(e) => setStun(e.currentTarget.value)}
          />
        </label>
        <fieldset class="stack-tight">
          <legend>{t("turn")}</legend>
          <input
            placeholder="turns:turn.example.org:443"
            value={turn.url}
            aria-label="TURN URL"
            onInput={(e) => setTurn({ ...turn, url: e.currentTarget.value })}
          />
          <input
            placeholder="username"
            value={turn.username}
            aria-label="TURN username"
            onInput={(e) => setTurn({ ...turn, username: e.currentTarget.value })}
          />
          <input
            type="password"
            placeholder="credential"
            value={turn.credential}
            aria-label="TURN credential"
            onInput={(e) => setTurn({ ...turn, credential: e.currentTarget.value })}
          />
        </fieldset>
        <label class="check">
          <input
            type="checkbox"
            checked={relayOnly}
            onChange={(e) => setRelayOnly(e.currentTarget.checked)}
          />
          <span>{t("relayOnlyLabel")}</span>
        </label>
        <div class="row">
          <button type="submit" class="btn btn-primary">
            {t("save")}
          </button>
          <button
            type="button"
            class="btn btn-ghost"
            onClick={() => {
              setRelays(DEFAULT_SETTINGS.relays.join("\n"));
              setTrackers(DEFAULT_SETTINGS.trackers.join("\n"));
              setStun(DEFAULT_SETTINGS.stun.join("\n"));
            }}
          >
            {t("defaultServers")}
          </button>
          {saved && <span class="ok-line">{t("saved")}</span>}
        </div>
        {bad && (
          <p class="error" role="alert">
            {t("badServer", { a: bad })}
          </p>
        )}
        {notStored && (
          <p class="error" role="alert">
            {t("settingsNotStored")}
          </p>
        )}
      </form>
      <Diagnostics />
      <div class="danger-zone">
        <Wipe />
      </div>
    </div>
  );
}
