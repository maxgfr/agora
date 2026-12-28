import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { type GroupTab, go, groups, leaveGroup, session, sessionsVersion } from "../../app/state";
import type { GroupSession } from "../../model/session";
import { Link } from "../components/Link";
import { later } from "../components/later";
import { useAction } from "../components/useAction";
import { Admission } from "../group/Admission";
import { PollDetail, Polls } from "../group/Polls";
import { t } from "../i18n";

const Actions = later(() => import("../group/Actions").then((m) => m.Actions));
const Members = later(() => import("../group/Members").then((m) => m.Members));

const TABS: [GroupTab, Parameters<typeof t>[0]][] = [
  ["polls", "tabPolls"],
  ["actions", "tabActions"],
  ["members", "tabMembers"],
];

function Status(props: { s: GroupSession }): JSX.Element {
  const relays = props.s.relays.value;
  const peers = props.s.peers.value;
  const verifying = props.s.verifying.value;
  const online = relays?.state === "online";
  return (
    <p class="status-line" data-testid="status">
      <span class={`dot ${online ? "dot-ok" : "dot-off"}`} aria-hidden="true" />
      <span>{online ? t("relaysOnline") : t("relaysOffline")}</span>
      {peers > 0 && <span>· {t("peers", { n: peers })}</span>}
      {verifying && <span>· {t("verifying", verifying)}</span>}
    </p>
  );
}

/**
 * Votes no relay took: say so, and leave the choice. Members connected to us could carry them, but
 * would know whose they are, so it never happens by itself.
 */
function Waiting(props: { s: GroupSession }): JSX.Element | null {
  const { s } = props;
  const waiting = s.waiting.value;
  const peers = s.peers.value;
  const { busy, error, run } = useAction();
  const [long, setLong] = useState(false);
  // A relay that is up answers at once: only show what it did not take.
  useEffect(() => {
    setLong(false);
    if (waiting === 0) return;
    const timer = setTimeout(() => setLong(true), 5000);
    return () => clearTimeout(timer);
  }, [waiting === 0]);
  if (waiting === 0 || !long) return null;
  return (
    <div class="notice stack-tight" role="status" data-testid="waiting-relay">
      <p>
        <strong>{t("waitingRelay", { n: waiting })}</strong>
      </p>
      <p class="small">{t("waitingRelayHint")}</p>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      {peers > 0 && (
        <button
          type="button"
          class="btn btn-small"
          disabled={busy}
          data-testid="send-to-peers"
          onClick={() => void run(async () => s.sendToPeers())}
        >
          {t("sendToPeers", { n: peers })}
        </button>
      )}
    </div>
  );
}

/** Waiting for the group's first events: say what the network is doing, and what to do. */
function Searching(props: { s: GroupSession }): JSX.Element {
  const [long, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), 8000);
    return () => clearTimeout(timer);
  }, []);
  const endpoints = props.s.relays.value?.endpoints ?? [];
  const online = endpoints.filter((e) => e.state === "online").length;
  return (
    <div class="card center stack" data-testid="searching">
      <div class="spinner" aria-hidden="true" />
      <p class="hint">{t("loadingGroup")}</p>
      <p class="small faint">
        {t("relaysAnswering", { n: online, total: endpoints.length })}
        {props.s.peers.value > 0 && ` · ${t("peers", { n: props.s.peers.value })}`}
      </p>
      {long && <p class="hint">{t("searchingLong")}</p>}
    </div>
  );
}

function Leave(props: { id: string }): JSX.Element {
  const { busy, error, run } = useAction();
  return (
    <div class="danger-zone stack">
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        class="btn btn-small btn-danger-ghost"
        disabled={busy}
        onClick={() => {
          if (!confirm(t("leaveConfirm"))) return;
          void run(async () => {
            await leaveGroup(props.id);
            go({ name: "home" }, { replace: true });
          });
        }}
      >
        {t("leave")}
      </button>
    </div>
  );
}

export function GroupScreen(props: { id: string; tab: GroupTab; item?: string }): JSX.Element {
  void sessionsVersion.value;
  const s = session(props.id);
  if (!s && groups.value.some((g) => g.id === props.id)) {
    // Restarting (back from sleep, network settings): only a moment.
    return <div class="spinner" aria-hidden="true" />;
  }
  if (!s) {
    return (
      <div class="stack narrow">
        <h1>{t("groupNotFound")}</h1>
        <p class="lead">{t("groupNotFoundHint")}</p>
        <Link to={{ name: "home" }} class="btn btn-primary">
          {t("yourGroups")}
        </Link>
      </div>
    );
  }
  const view = s.view.value;
  const genesis = view?.genesis;
  const tab = props.tab;
  return (
    <div class="stack group">
      <div class="group-head stack-tight">
        <Link to={{ name: "home" }} class="btn btn-ghost btn-small back">
          ← {t("back")}
        </Link>
        <h1 data-testid="group-name">{genesis?.name ?? "…"}</h1>
        {genesis?.about && <p class="lead prose">{genesis.about}</p>}
        <Status s={s} />
      </div>
      <Waiting s={s} />
      {s.doubt.value && (
        <p class="notice" role="status" data-testid="doubt">
          {t("moveDoubt")}
        </p>
      )}
      {view?.me && !view.writable && !(view.mayRekey && view.needsRekey) && (
        <p class="notice" role="status" data-testid="no-key">
          {t("noKeyYet")}
        </p>
      )}
      {view?.me && s.requests.value.length > 0 && tab !== "members" && (
        <Link to={{ name: "group", id: props.id, tab: "members" }} class="notice notice-link">
          {t("requestsCount", { n: s.requests.value.length })} →
        </Link>
      )}
      {!view || !genesis ? (
        <Searching s={s} />
      ) : !view.me && view.excluded.some((m) => m.key === s.me.card.key) ? (
        <div class="card stack" data-testid="excluded">
          <h2>{t("youWereExcluded")}</h2>
          <p class="hint">{t("youWereExcludedHint")}</p>
        </div>
      ) : !view.me ? (
        <Admission s={s} view={view} />
      ) : (
        <>
          <nav class="tabs" aria-label={genesis.name}>
            {TABS.map(([id, label]) => (
              <Link
                key={id}
                to={{ name: "group", id: props.id, tab: id }}
                class={`tab ${tab === id ? "tab-on" : ""}`}
                current={tab === id && !(id === "polls" && props.item)}
              >
                {t(label)}
              </Link>
            ))}
          </nav>
          {tab === "polls" &&
            (props.item ? (
              <PollDetail key={props.item} s={s} view={view} id={props.item} />
            ) : (
              <Polls s={s} view={view} />
            ))}
          {tab === "actions" && <Actions s={s} view={view} />}
          {tab === "members" && <Members s={s} view={view} />}
        </>
      )}
      <Leave id={props.id} />
    </div>
  );
}
