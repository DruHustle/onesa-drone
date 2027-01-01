import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { api, APIError, setCSRF, SessionChangedError } from "./api";
import { AccountNeededError, demoPage, demoPath } from "./demoPage";
import DemoBar from "./DemoBar";
import { aircraftActivity, fleetAlerts } from "./fleetView";
import { subscribeToOperations, type StreamStatus } from "./operationsStream";
import FlightPlanPreview from "./FlightPlanPreview";
import MobileDownloads from "./MobileDownloads";
import ProductOverview, { droneRegistration } from "./ProductOverview";
import {
  clearRequestedView,
  rememberRequestedView,
  requestedView,
  showDemoView,
  showProductOverview,
  signInHref,
} from "./productEntry";
import {
  accountNotice,
  startSharedSignIn,
  WorkspaceChooser,
  type NoticeTone,
} from "./SharedAccount";
import {
  commandFeedback,
  flightStates,
  lifecycleProgress,
  nextStep,
  terminalStates,
  type CommandFeedback,
} from "./missionFlow";
import {
  connectionLabel,
  missionReportCsv,
  trackingStatus,
} from "./consoleText";
import SiteFooter from "./SiteFooter";
import BrandLockup from "./BrandLockup";
import { openingAlt } from "./Opening";
import ProductShot from "./ProductShot";
import type {
  Aircraft,
  Mission,
  Operations,
  User,
  History,
  Preferences,
  Sample,
  DispatchPreview,
} from "./types";
import "./onesa-foundation.css";
import "./opening.css";
import "./style.css";
const DroneScene = lazy(() => import("./DroneScene"));
const groups = [
  ["OVERVIEW", "Dashboard"],
  ["FLEET", "Aircraft", "Fleet health", "Maintenance"],
  [
    "OPERATIONS",
    "Mission control",
    "Delivery management",
    "Route planning",
    "Flight plans",
    "Live telemetry",
  ],
  ["SIMULATION", "3D simulator", "Digital twins", "Scenarios"],
  ["INTELLIGENCE", "AI assistant", "Analytics"],
  ["SYSTEM", "Cybersecurity", "Infrastructure monitor", "Administration"],
];
// The demo has no real accounts, audit journal or service health to show.
const navigationGroups = demoPage
  ? groups.filter(([group]) => group !== "SYSTEM")
  : groups;
const missionPages = [
  "Mission control",
  "Delivery management",
  "Route planning",
  "Live telemetry",
  "3D simulator",
];
const reportName = demoPage ? "onesa-demo-sample-report" : "onesa-simulation-report";
const shownAlerts = 5;
const noNotice = (): ReturnType<typeof accountNotice> => ({ text: "", tone: "error" });
const terminal: readonly string[] = terminalStates;
const human = (s: string) => s.replaceAll("_", " ");
const sentence = (s: string) => {
  const text = human(s).replaceAll("-", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};
// Security boundaries arrive as setting names; say what each one is in plain words.
const boundaryNames: Record<string, string> = {
  simulation_only: "Simulation only",
  physical_adapter: "Physical aircraft link",
  authentication: "Sign-in",
  csrf: "Request forgery protection",
  tenant_isolation: "Workspace separation",
  transport: "Encrypted connection",
  audit: "Audit journal",
  ai_tools: "AI assistant",
};
const boundaryValue = (value: unknown) =>
  value === true ? "On" : value === false ? "Off" : String(value);
// One outline glyph per page, so a page is recognisable in the collapsed list.
const iconPaths: Record<string, string> = {
  Dashboard: "M4 4h6v7H4zM14 4h6v4h-6zM14 12h6v8h-6zM4 15h6v5H4z",
  Aircraft:
    "M9 9h6v6H9zM9 9 6.5 6.5M15 9l2.5-2.5M9 15l-2.5 2.5M15 15l2.5 2.5M3 6.5h7M14 6.5h7M3 17.5h7M14 17.5h7",
  "Fleet health": "M3 12h4l2-4 3 8 2-4h7",
  Maintenance:
    "M14.5 5.5a4 4 0 0 0-5 5L4 16l4 4 5.5-5.5a4 4 0 0 0 5-5l-2.5 2.5-2.5-.5-.5-2.5z",
  "Mission control":
    "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 1v4M12 19v4M1 12h4M19 12h4",
  "Delivery management": "M4 7.5 12 4l8 3.5v9L12 20l-8-3.5zM4 7.5l8 3.5 8-3.5M12 11v9",
  "Route planning":
    "M6 16a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM18 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM8 18h7a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h7",
  "Flight plans": "M6 3h9l3 3v15H6zM15 3v3h3M9 11h6M9 15h6M9 19h3",
  "Live telemetry": "M12 20v-4M8.5 13.5a5 5 0 0 1 7 0M5.5 10.5a9 9 0 0 1 13 0M12 16h.01",
  "3D simulator": "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9",
  "Digital twins": "M4 9h10v11H4zM10 9V4h10v11h-6",
  Scenarios: "M5 21V4M5 4h11l-2 4 2 4H5",
  "AI assistant": "M4 5h16v11H10l-5 4v-4H4zM9 10.5h.01M12 10.5h.01M15 10.5h.01",
  Analytics: "M4 20h16M7 20v-6M12 20V6M17 20v-9",
  Cybersecurity: "M12 3l7 3v6c0 4.4-3 7.8-7 9-4-1.2-7-4.6-7-9V6zM9 12l2 2 4-4",
  "Infrastructure monitor": "M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01",
  Administration:
    "M9 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM3 20a6 6 0 0 1 12 0M16 4.5a3 3 0 0 1 0 5.5M18 14.5c1.8.7 3 2.6 3 5.5",
};
function Icon({ name = "" }: { name?: string }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={iconPaths[name] ?? iconPaths["Infrastructure monitor"]} />
    </svg>
  );
}
function Badge({ state }: { state: string }) {
  return (
    <span
      className={`badge ${["aborted", "paused", "decommissioned", "degraded", "low reserve"].includes(state) ? "warn" : ["completed", "available", "healthy"].includes(state) ? "good" : ""}`}
    >
      <span aria-hidden="true">●</span> {sentence(state)}
    </span>
  );
}
function Empty({
  children,
  action,
}: {
  children: ReactNode;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="empty">
      <p>{children}</p>
      {action && (
        <button className="primary" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}
function App() {
  const localSimulator = ["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname);
  const [entryView] = useState(requestedView);
  const [sharedAccount, setSharedAccount] = useState<boolean | null>(null);
  const [choosingWorkspace, setChoosingWorkspace] = useState(false);
  const [signOutAccountUrl, setSignOutAccountUrl] = useState("");
  const [user, setUser] = useState<User | null>(null),
    [boot, setBoot] = useState(true),
    [page, setPage] = useState(entryView),
    [data, setData] = useState<Operations>({
      aircraft: [],
      missions: [],
      counts: {},
      mode: "simulation",
      at: 0,
      truncated: { aircraft: false, missions: false },
    }),
    [prefs, setPrefs] = useState<Preferences>({
      currency: "EUR",
      units: "metric",
      language: "en",
      region: "illustrative-campus",
    }),
    [selected, setSelected] = useState(""),
    [noticeState, setNoticeState] = useState(demoPage ? noNotice : accountNotice),
    [busy, setBusy] = useState(false),
    [commandStatus, setCommandStatus] = useState<CommandFeedback | null>(
      null,
    ),
    [confirmCancel, setConfirmCancel] = useState<Mission | null>(null),
    [workspaceName, setWorkspaceName] = useState(""),
    [connection, setConnection] = useState<StreamStatus>("connecting"),
    [mobile, setMobile] = useState(false),
    [compactNavigation, setCompactNavigation] = useState(
      () => matchMedia("(max-width: 850px)").matches,
    ),
    [modal, setModal] = useState<"aircraft" | "delivery" | null>(null),
    [edit, setEdit] = useState<Aircraft | null>(null),
    [track, setTrack] = useState(""),
    [draftScenario, setDraftScenario] = useState("nominal"),
    [accountPrompt, setAccountPrompt] = useState("");
  const [lowPower, setLowPower] = useState(
      matchMedia("(max-width: 760px)").matches,
    ),
    [night, setNight] = useState(false),
    [weather, setWeather] = useState(false),
    [view, setView] = useState(demoPage ? "follow" : "orbit"),
    [historyState, setHistory] = useState<{
      mission_id: string;
      value: History;
    } | null>(null),
    [replay, setReplay] = useState<number | null>(null),
    [playing, setPlaying] = useState(false);
  const [inspectedAircraft, setInspectedAircraft] = useState<Aircraft | null>(
    null,
  );
  const [extraState, setExtra] = useState<any>(null),
    [answer, setAnswer] = useState("");
  const [dispatchState, setDispatch] = useState<{
      user_id: string;
      value: DispatchPreview;
    } | null>(null),
    [routeIndex, setRouteIndex] = useState(0);
  const notice = noticeState.text;
  const setNotice = useCallback(
    (text: string, tone: NoticeTone = "error") => setNoticeState({ text, tone }),
    [],
  );
  const navigationDialog = useRef<HTMLDialogElement>(null);
  const desktopNavigation = useRef<HTMLElement>(null);
  const navigationToggle = useRef<HTMLButtonElement>(null);
  const navigationClose = useRef<HTMLButtonElement>(null);
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const navigationDestination = useRef(false);
  const navigationResizeFocus = useRef<"toggle" | "current" | null>(null);
  useEffect(() => {
    const query = matchMedia("(max-width: 850px)");
    const change = () => {
      const active = document.activeElement;
      if (
        active &&
        (navigationDialog.current?.contains(active) ||
          desktopNavigation.current?.contains(active) ||
          active === navigationToggle.current)
      )
        navigationResizeFocus.current = query.matches ? "toggle" : "current";
      setCompactNavigation(query.matches);
      setMobile(false);
    };
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  useLayoutEffect(() => {
    const dialog = navigationDialog.current;
    const previousOverflow = document.body.style.overflow;
    const open = compactNavigation && mobile && !!dialog;
    if (open) {
      dialog.showModal();
      navigationClose.current?.focus({ preventScroll: true });
      document.body.style.overflow = "hidden";
    } else if (navigationDestination.current) {
      navigationDestination.current = false;
      pageHeading.current?.focus({ preventScroll: true });
    }
    if (navigationResizeFocus.current) {
      const target =
        navigationResizeFocus.current === "toggle"
          ? navigationToggle.current
          : desktopNavigation.current?.querySelector<HTMLButtonElement>(
              '[aria-current="page"]',
            );
      target?.focus({ preventScroll: true });
      navigationResizeFocus.current = null;
    }
    return () => {
      dialog?.close();
      if (open) document.body.style.overflow = previousOverflow;
    };
  }, [compactNavigation, mobile, user?.id]);
  const dispatch =
    dispatchState?.user_id === user?.id ? dispatchState?.value : null;
  const extra = extraState?.page === page ? extraState.value : null;
  // The overview follows what is flying now; mission pages keep the chosen mission.
  const chosen = data.missions.find((m) => m.id === selected);
  const flight =
    (chosen && (page !== "Dashboard" || !terminal.includes(chosen.state))
      ? chosen
      : undefined) ||
    data.missions.find((m) =>
      (flightStates as readonly string[]).includes(m.state),
    ) ||
    data.missions.find((m) => !terminal.includes(m.state)) ||
    chosen ||
    data.missions[0];
  useEffect(() => {
    // Commands act on the mission on screen, so nothing but the operator may swap
    // it: a mission page keeps the one it opened with, and the overview lets go of
    // a finished one, so the next page opens on the flight shown there.
    if (missionPages.includes(page)) {
      if (!selected && flight) setSelected(flight.id);
    } else if (page === "Dashboard" && chosen && flight !== chosen)
      setSelected("");
  }, [page, selected, chosen, flight]);
  const aircraft = data.aircraft.find((a) => a.id === flight?.aircraft_id);
  const history =
    historyState?.mission_id === flight?.id ? historyState?.value : null;
  useEffect(() => {
    setRouteIndex(0);
    setReplay(null);
    setPlaying(false);
  }, [flight?.id]);
  const mounted = useRef(true);
  const currentAction = useRef(0);
  const snapshotVersion = useRef(0);
  const activeCommand = useRef<string | null>(null);
  const resetWorkspace = useCallback(() => {
    currentAction.current++;
    snapshotVersion.current++;
    activeCommand.current = null;
    setCommandStatus(null);
    setConfirmCancel(null);
    setWorkspaceName("");
    setBusy(false);
    setNotice("");
    setSignOutAccountUrl("");
    setData({
      aircraft: [],
      missions: [],
      counts: {},
      mode: "simulation",
      at: 0,
      truncated: { aircraft: false, missions: false },
    });
    setPrefs({
      currency: "EUR",
      units: "metric",
      language: "en",
      region: "illustrative-campus",
    });
    setHistory(null);
    setExtra(null);
    setSelected("");
    setAnswer("");
    setTrack("");
    setDraftScenario("nominal");
    setInspectedAircraft(null);
    setDispatch(null);
    setModal(null);
    setEdit(null);
    setReplay(null);
    setPlaying(false);
    setRouteIndex(0);
    setConnection("connecting");
    setMobile(false);
  }, []);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    const action = ++currentAction.current;
    setBusy(true);
    setNotice("");
    try {
      await fn();
    } catch (e) {
      if (e instanceof AccountNeededError) setAccountPrompt(e.message);
      else if (
        action === currentAction.current &&
        !(e instanceof SessionChangedError)
      )
        setNotice(e instanceof Error ? e.message : "Operation failed");
    } finally {
      if (action === currentAction.current) setBusy(false);
    }
  }, []);
  const refresh = useCallback(async () => {
    const version = ++snapshotVersion.current;
    const value = await api<Operations>("/operations");
    if (version === snapshotVersion.current) setData(value);
  }, []);
  useEffect(() => {
    mounted.current = true;
    let active = true;
    const current = new URL(window.location.href);
    const returnedFromRegistration = !demoPage && current.searchParams.get("registration") === "complete";
    async function openSignIn() {
      if (!active) return;
      try {
        const config = await api<{ shared_account: boolean }>("/auth/config");
        if (!active) return;
        setSharedAccount(config.shared_account);
        if (config.shared_account && returnedFromRegistration) {
          rememberRequestedView(entryView);
          await startSharedSignIn();
        }
      } catch {
        if (active) {
          setNotice(
            "Sign-in is temporarily unavailable. Reload this page to try again.",
          );
        }
      }
    }
    // Registration must confirm the central account before showing an existing
    // workspace. A local cookie may belong to a different account.
    const open = returnedFromRegistration
      ? openSignIn()
      : api<User>("/auth/me")
        .then((u) => {
          if (!active) return;
          setUser(u);
          setCSRF(u.csrf);
          setSharedAccount(!!u.identity_managed);
        })
        .catch(openSignIn);
    void open.finally(() => { if (active) setBoot(false); });
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [entryView]);
  useEffect(() => {
    if (!user?.tenant_id || demoPage) return;
    clearRequestedView();
    // Sign-in returns to "/", which is also the public first page. Move to the
    // console's own address, so a reload comes back to the open workspace.
    if (location.pathname === "/")
      window.history.replaceState(null, "", signInHref(entryView));
  }, [user?.tenant_id, entryView]);
  useEffect(() => {
    // Shared accounts can hold several workspaces: name the open one.
    if (!user?.identity_managed || !user.tenant_id) return;
    let active = true;
    void api<{ workspaces: { id: string; name: string }[] }>("/auth/workspaces")
      .then((result) => {
        const current = result.workspaces.find((w) => w.id === user.tenant_id);
        if (active && current) setWorkspaceName(current.name);
      })
      .catch(() => {
        // The generic label remains; the workspace itself is unaffected.
      });
    return () => {
      active = false;
    };
  }, [user?.identity_managed, user?.tenant_id]);
  useEffect(() => {
    if (!user?.tenant_id) return;
    let stopped = false;
    void refresh().catch((e) => {
      if (!stopped) setNotice(e.message);
    });
    void api<Preferences>("/settings")
      .then((value) => {
        if (!stopped) setPrefs(value);
      })
      .catch((e) => {
        if (!stopped) setNotice(e.message);
      });
    const unsubscribe = subscribeToOperations(
      (snapshot) => {
        snapshotVersion.current++;
        setData(snapshot);
      },
      setConnection,
      () => {
        stopped = true;
        setCSRF("");
        resetWorkspace();
        setUser(null);
      },
    );
    return () => {
      stopped = true;
      snapshotVersion.current++;
      unsubscribe();
    };
  }, [user, refresh, resetWorkspace]);
  useEffect(() => {
    setExtra(null);
    setHistory(null);
    setReplay(null);
    setPlaying(false);
    if (!user?.tenant_id) return;
    const path =
      page === "Cybersecurity"
        ? "/security"
        : page === "Infrastructure monitor"
          ? "/infrastructure"
          : page === "Scenarios"
            ? "/scenarios"
            : page === "Administration" && user.role === "admin"
              ? "/users"
              : null;
    if (path) {
      let cancelled = false;
      void api(path)
        .then((value) => {
          if (!cancelled) setExtra({ page, value });
        })
        .catch((e) => {
          if (!cancelled) setNotice(e.message);
        });
      return () => {
        cancelled = true;
      };
    }
  }, [page, user]);
  useEffect(() => {
    if (
      !flight ||
      ![
        "Mission control",
        "Live telemetry",
        "3D simulator",
        "Route planning",
      ].includes(page)
    )
      return;
    let cancelled = false;
    void api<History>(`/missions/${flight.id}/history`)
      .then((h) => {
        if (!cancelled) setHistory({ mission_id: flight.id, value: h });
      })
      .catch((e) => {
        if (!cancelled) setNotice(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [flight?.id, flight?.state, page]);
  useEffect(() => {
    if (!playing || !history) return;
    const timer = setInterval(
      () =>
        setReplay((value) => {
          const next = (value || 0) + 1;
          if (next >= history.telemetry.length - 1) {
            setPlaying(false);
            return history.telemetry.length - 1;
          }
          return next;
        }),
      180,
    );
    return () => clearInterval(timer);
  }, [playing, history]);
  const navigate = (p: string) => {
    navigationDestination.current = compactNavigation && mobile;
    setPage(p);
    setMobile(false);
    setNotice("");
    if (demoPage) showDemoView(p);
  };
  async function sendCommand(
    collection: "aircraft" | "missions",
    target: { id: string; revision: number },
    label: string,
    action: string,
    options: Record<string, unknown> = {},
  ) {
    if (activeCommand.current) return;
    const key = crypto.randomUUID();
    activeCommand.current = key;
    setConfirmCancel(null);
    setCommandStatus(commandFeedback("pending", action, label));
    await run(async () => {
      try {
        const result = await api<{ id: string; revision: number }>(
          `/${collection}/${target.id}/commands`,
          "POST",
          {
            ...options,
            action,
            revision: target.revision,
            // Use the time of the server snapshot the operator actually reviewed.
            expires_at: data.at + 25,
          },
          key,
        );
        if (result.id !== target.id || !(result.revision > target.revision))
          throw new Error("Unrecognized command acknowledgement");
        if (activeCommand.current !== key) return;
        setCommandStatus(commandFeedback("done", action, label));
      } catch (error) {
        if (
          activeCommand.current !== key ||
          error instanceof SessionChangedError
        )
          return;
        if (error instanceof APIError && error.status === 408) {
          setCommandStatus(
            commandFeedback("timeout", action, label, error.message),
          );
        } else if (error instanceof APIError && error.status < 500) {
          setCommandStatus(
            commandFeedback("failed", action, label, error.message),
          );
        } else {
          setCommandStatus(
            commandFeedback(
              error instanceof Error && error.name === "TimeoutError"
                ? "timeout"
                : "unknown",
              action,
              label,
            ),
          );
        }
      } finally {
        if (activeCommand.current === key) activeCommand.current = null;
      }
      // A read can reconcile a lost response. A disconnect never queues a write.
      await refresh();
    });
  }
  async function act(m: Mission, action: string, assignment?: string) {
    await sendCommand("missions", m, m.label, action, {
      ...(action === "plan"
        ? { route_index: assignment ? 0 : routeIndex }
        : {}),
      ...(assignment ? { aircraft_id: assignment } : {}),
      ...(action === "reschedule" ? { scheduled_at: data.at + 300 } : {}),
    });
  }
  async function aircraftAct(a: Aircraft, action: string, note = "") {
    await sendCommand("aircraft", a, a.name, action, { note });
  }
  const distance = (n: number) =>
    prefs.units === "imperial"
      ? `${(n * 3.28084).toFixed(0)} ft`
      : `${n.toFixed(0)} m`;
  function confirmSharedSignIn(view: string) {
    // The callback returns to "/", which opens the console only with a stored view.
    rememberRequestedView(view);
    return startSharedSignIn(true);
  }
  async function signOut() {
    const result = await api<{ central_signed_out?: boolean }>(
      "/auth/logout",
      "POST",
      {},
    );
    setCSRF("");
    resetWorkspace();
    setUser(null);
    if (result.central_signed_out === false) {
      setSignOutAccountUrl(user?.account_url || "");
      setNotice(
        "You are signed out of Drone. Sign-out from your other Onesa applications could not be confirmed. Open your Onesa account to finish signing out everywhere.",
      );
    }
  }
  const canOperate = !!user && user.role !== "viewer";
  const openAircraftForm = () => {
    setEdit(null);
    setModal("aircraft");
  };
  const openDeliveryForm = () => setModal("delivery");
  const inspectAircraft = (a: Aircraft) => {
    setInspectedAircraft(a);
    setReplay(null);
    setPlaying(false);
    setView("inspect");
    navigate("Digital twins");
  };
  const registerAction = canOperate
    ? { label: "Register aircraft", onClick: openAircraftForm }
    : undefined;
  const deliveryAction = canOperate
    ? { label: "New delivery", onClick: openDeliveryForm }
    : undefined;
  if (boot)
    return (
      <div className="initial">
        <BrandLockup />
        <span>Opening mission operations…</span>
      </div>
    );
  if (demoPage && !user)
    return (
      <main className="initial">
        <BrandLockup />
        <span role="alert">
          The demo could not be loaded. Reload this page to try again.
        </span>
      </main>
    );
  if (!user)
    return (
      <div className={sharedAccount ? "login login-shared" : "login"}>
        <div className="login-visual">
          <picture>
            {/* The low band on phones and tablets fits the wide picture: the drone stays clear of the words. */}
            <source
              media="(max-width: 850px)"
              srcSet="/opening/drone-wide-1024.webp 1024w, /opening/drone-wide-1536.webp 1536w"
              sizes="100vw"
              width={1536}
              height={1024}
            />
            <img
              className="login-art"
              src="/opening/drone-portrait-1024.webp"
              alt={openingAlt}
              width={1024}
              height={1536}
              decoding="async"
            />
          </picture>
          <span className="wordmark">
            <BrandLockup />
          </span>
          <h1>
            Intelligent delivery.
            <br />
            Beyond roads.
          </h1>
          <p>Chart it, rehearse it, learn from it.</p>
          <small>Under development. Simulation only.</small>
        </div>
        <main className="login-form">
          <p className="eyebrow">MISSION OPERATIONS</p>
          <h2>
            {(sharedAccount || !localSimulator)
              ? "One account. Every Onesa application."
              : "Sign in to your workspace"}
          </h2>
          <p>
            {(sharedAccount || !localSimulator)
              ? "Sign in with your Onesa account to open your approved Drone workspace."
              : "Use your individually provisioned operator account."}
          </p>
          {sharedAccount ? (
            <div className="identity-actions">
              <button
                className="primary"
                disabled={busy}
                onClick={() => void run(async () => {
                  rememberRequestedView(entryView);
                  await startSharedSignIn();
                })}
              >
                {busy ? "Opening Onesa sign-in…" : "Sign in with Onesa"}
              </button>
            </div>
          ) : localSimulator && sharedAccount === false ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void run(async () => {
                  const u = await api<User>("/auth/login", "POST", {
                    email: f.get("email"),
                    password: f.get("password"),
                  });
                  resetWorkspace();
                  setCSRF(u.csrf);
                  setUser(u);
                });
              }}
            >
              <label>
                Email
                <input
                  name="email"
                  type="email"
                  required
                  autoComplete="username"
                />
              </label>
              <label>
                Password
                <input
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  maxLength={200}
                />
              </label>
              <button className="primary" disabled={busy}>
                Sign in <span aria-hidden="true">→</span>
              </button>
            </form>
          ) : !localSimulator ? (
            <p role="status">Drone shared sign-in is temporarily unavailable. Reload this page to retry.</p>
          ) : null}
          {(sharedAccount || !localSimulator) && (
            <div className="identity-secondary">
              <p>New to Onesa?</p>
              <ul>
                <li>
                  <a href={droneRegistration + "&audience=user"} onClick={() => rememberRequestedView(entryView)}>Create an Onesa account</a>
                </li>
                <li>
                  <a href={droneRegistration + "&audience=admin"} onClick={() => rememberRequestedView(entryView)}>Request administrator access</a>
                </li>
                <li>
                  <a href={demoPath}>Explore the demo first</a>
                </li>
              </ul>
            </div>
          )}
          {notice && (
            <div
              role={noticeState.tone === "error" ? "alert" : "status"}
              className={`notice notice-${noticeState.tone} identity-notice`}
            >
              <p>{notice}</p>
              {signOutAccountUrl && (
                <a className="identity-link" href={signOutAccountUrl}>
                  Open Onesa account
                </a>
              )}
            </div>
          )}
          <MobileDownloads />
          <p className="fine">
            Aircraft performance and environments are illustrative. This
            software does not authorize physical flight.
          </p>
          <SiteFooter />
        </main>
      </div>
    );
  if (user.identity_managed && (!user.tenant_id || choosingWorkspace))
    return (
      <WorkspaceChooser
        user={user}
        busy={busy}
        notice={notice}
        noticeTone={noticeState.tone}
        onSelect={(id) =>
          void run(async () => {
            const account = await api<User>("/auth/workspace", "POST", {
              tenant_id: id,
            });
            setCSRF(account.csrf);
            resetWorkspace();
            setPage(choosingWorkspace ? "Dashboard" : entryView);
            setUser(account);
            setChoosingWorkspace(false);
          })
        }
        onBack={() => {
          setChoosingWorkspace(false);
          setNotice("");
        }}
        onConfirm={() => void run(() => confirmSharedSignIn(entryView))}
        onSignOut={() => void run(signOut)}
      />
    );
  const active = data.missions.filter((m) =>
    (flightStates as readonly string[]).includes(m.state),
  );
  const firstRun = {
    aircraft: data.aircraft.length > 0,
    delivery: data.missions.length > 0,
    launched: data.missions.some(
      (m) =>
        m.delivered ||
        (
          [...flightStates, "paused", "completed", "aborted"] as string[]
        ).includes(m.state),
    ),
  };
  const alerts = fleetAlerts(data.aircraft, data.missions, prefs.reserve_percent);
  const moreAlerts = alerts.slice(shownAlerts);
  const moreAlertsPage = moreAlerts[0]?.mission ? "Mission control" : "Fleet health";
  const firstRequest = data.missions.find((m) => m.state !== "cancelled");
  const scene = (
    <div className="visual">
      <div className="scene-controls">
        <label>
          Camera
          <select
            aria-label="Camera"
            value={view}
            onChange={(e) => setView(e.target.value)}
          >
            <option value="orbit">Orbit</option>
            <option value="inspect">Aircraft inspection</option>
            <option value="environment">NVIDIA environment models</option>
            <option value="follow">Follow aircraft</option>
            <option value="first-person">First person</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={night}
            onChange={(e) => setNight(e.target.checked)}
          />{" "}
          Night environment
        </label>
        <label>
          <input
            type="checkbox"
            checked={weather}
            onChange={(e) => setWeather(e.target.checked)}
          />{" "}
          Weather visual
        </label>
        <label>
          <input
            type="checkbox"
            checked={lowPower}
            onChange={(e) => setLowPower(e.target.checked)}
          />{" "}
          Low power
        </label>
      </div>
      <div className="scene-view">
        <Suspense
          fallback={
            <div className="scene-loading">Loading lightweight 3D campus…</div>
          }
        >
          <DroneScene
            mission={page === "Digital twins" ? undefined : flight}
            sample={page === "Digital twins" ? undefined : replay !== null ? history?.telemetry[replay] : undefined}
            lowPower={lowPower}
            night={night}
            weather={weather}
            view={view}
            category={
              page === "Digital twins"
                ? inspectedAircraft?.category
                : aircraft?.category
            }
          />
        </Suspense>
        <div className="visual-top">
          <Badge
            state={
              page === "Digital twins"
                ? inspectedAircraft?.status || "inspection"
                : replay !== null
                  ? "replay"
                  : flight?.state || "standby"
            }
          />
          <span>
            {page === "Digital twins"
              ? `AIRCRAFT / ${inspectedAircraft?.name || "REFERENCE MODEL"} · STATIC 3D MODEL · NO LIVE CAMERA OR GPS`
              : `VIRTUAL AIRSPACE / ${prefs.region.toUpperCase()}`}
          </span>
        </div>
      </div>
    </div>
  );
  const missionSelector = (
    <label className="mission-select">
      Selected mission
      <select
        value={flight?.id || ""}
        onChange={(e) => {
          setSelected(e.target.value);
          setReplay(null);
        }}
      >
        {!data.missions.length && <option value="">No missions</option>}
        {data.missions.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label} · {human(m.state)}
          </option>
        ))}
      </select>
    </label>
  );
  // A confirmation applies only to the state the operator reviewed.
  const cancelOpen =
    !!flight &&
    confirmCancel?.id === flight.id &&
    confirmCancel.state === flight.state &&
    !terminal.includes(flight.state);
  const telemetry =
    flight &&
    (replay !== null ? history?.telemetry[replay] : flight.last_telemetry);
  const workspaceLabel =
    workspaceName || (demoPage ? "Demo workspace" : "Simulation workspace");
  const navigation = (
    <>
      <div className="sidebar-heading">
        <a
          href="#dashboard"
          className="wordmark"
          onClick={() => navigate("Dashboard")}
        >
          <BrandLockup />
        </a>
        {compactNavigation && (
          <button
            ref={navigationClose}
            type="button"
            className="navigation-close"
            aria-label="Close navigation"
            onClick={() => setMobile(false)}
          >
            <span aria-hidden="true">×</span>
          </button>
        )}
      </div>
      <div className="workspace">
        <span className="workspace-symbol" aria-hidden="true">
          {workspaceLabel[0].toUpperCase()}
        </span>
        <div>
          {workspaceLabel}
          <small>
            {demoPage
              ? "Sample data"
              : user.global_admin
                ? "Onesa administrator"
                : `${user.role} access`}
          </small>
        </div>
        {demoPage ? null : user.identity_managed ? (
          <button
            className="quiet"
            aria-label="Switch workspace"
            onClick={() => {
              setChoosingWorkspace(true);
              setNotice("");
            }}
          >
            ⌄
          </button>
        ) : (
          <span aria-hidden="true">⌄</span>
        )}
      </div>
      <nav aria-label="Main navigation">
        {navigationGroups.map(([group, ...items]) => (
          <details key={group} open>
            <summary>{group}</summary>
            {items.map((item) => (
              <button
                className={page === item ? "nav-item current" : "nav-item"}
                key={item}
                onClick={() => navigate(item)}
                aria-current={page === item ? "page" : undefined}
              >
                <Icon name={item} />
                {item}
              </button>
            ))}
          </details>
        ))}
      </nav>
      <div className="sidebar-foot">
        <span className="simulation-dot" /> Simulation mode
        <small>Physical flight disabled</small>
        {user.identity_managed && (
          <div className="identity-actions">
            <a href={user.account_url}>Onesa account</a>
            {user.role === "admin" && (
              <button
                className="quiet"
                onClick={() => void run(() => confirmSharedSignIn(page))}
              >
                Confirm administrator sign-in
              </button>
            )}
          </div>
        )}
        {!demoPage && (
          <button className="quiet" onClick={() => void run(signOut)}>
            {user.identity_managed ? "Sign out of Onesa" : "Sign out"}
          </button>
        )}
      </div>
    </>
  );
  return (
    <div className={demoPage ? "app app-demo" : "app"}>
      <a className="skip-link" href="#main">
        Skip to operations
      </a>
      {demoPage && <DemoBar view={page} />}
      {compactNavigation ? (
        <dialog
          ref={navigationDialog}
          id="workspace-navigation"
          className="sidebar navigation-drawer"
          aria-label="Workspace navigation"
          aria-modal="true"
          inert={!mobile}
          onCancel={(event) => {
            event.preventDefault();
            setMobile(false);
          }}
          onClose={(event) => {
            if (!event.currentTarget.open) setMobile(false);
          }}
          onKeyDown={(event) => {
            if (
              event.key !== "Tab" ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey
            )
              return;
            const controls = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                'a[href], button:not(:disabled), summary, [tabindex]:not([tabindex="-1"])',
              ),
            ).filter(
              (node) =>
                node.tabIndex >= 0 &&
                !node.matches(":disabled") &&
                !node.closest("[hidden], [inert]") &&
                getComputedStyle(node).visibility === "visible" &&
                node.getClientRects().length > 0,
            );
            const first = controls[0];
            const last = controls.at(-1);
            if (
              (event.shiftKey && document.activeElement === first) ||
              (!event.shiftKey && document.activeElement === last)
            ) {
              event.preventDefault();
              (event.shiftKey ? last : first)?.focus();
            }
          }}
          onClick={(event) => {
            if (event.target !== event.currentTarget) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            if (
              event.clientX < bounds.left ||
              event.clientX > bounds.right ||
              event.clientY < bounds.top ||
              event.clientY > bounds.bottom
            )
              setMobile(false);
          }}
        >
          {navigation}
        </dialog>
      ) : (
        <aside
          ref={desktopNavigation}
          id="workspace-navigation"
          className="sidebar"
        >
          {navigation}
        </aside>
      )}
      <div className="main-shell">
        <header className="topbar">
          <button
            ref={navigationToggle}
            className="menu"
            aria-label="Toggle navigation"
            aria-controls="workspace-navigation"
            aria-haspopup="dialog"
            aria-expanded={compactNavigation && mobile}
            onClick={() => setMobile((value) => !value)}
          >
            ☰
          </button>
          <span>
            WORKSPACE <span className="separator">/</span> {page}
          </span>
          <div>
            <span className="connection">
              <span
                className={
                  connection === "receiving" ? "live-dot" : "pending-dot"
                }
              />
              {demoPage && connection === "receiving"
                ? "Simulated live"
                : connectionLabel(connection)}
            </span>
            {!demoPage && (
              <span className="avatar" title={user.email}>
                {user.email[0].toUpperCase()}
              </span>
            )}
          </div>
        </header>
        <main id="main">
          <div className="page-heading">
            <div>
              <p className="eyebrow">ONESA DRONE / SIMULATION OPERATIONS</p>
              <h1 ref={pageHeading} tabIndex={-1}>
                {page === "Dashboard" ? "Mission overview" : page}
              </h1>
              <p>
                {page === "Dashboard"
                  ? "Every mission and aircraft, in one view."
                  : subtitles[page]}
              </p>
            </div>
            {canOperate && (
              <div className="actions">
                <button onClick={openAircraftForm}>+ Register aircraft</button>
                <button className="primary" onClick={openDeliveryForm}>
                  + New delivery
                </button>
              </div>
            )}
          </div>
          <div className="simulation-banner">
            <span>SIMULATION ONLY</span>
            <p>
              Under development. All aircraft, telemetry and deliveries are
              virtual. No physical-flight controls.
            </p>
          </div>
          {commandStatus && (
            <div
              className={`command-feedback notice notice-${commandStatus.tone === "success" ? "success" : commandStatus.tone === "error" ? "error" : "info"}`}
              role="status"
            >
              <p>{commandStatus.text}</p>
              {commandStatus.tone !== "pending" && (
                <button className="quiet" onClick={() => setCommandStatus(null)}>
                  Dismiss
                </button>
              )}
            </div>
          )}
          {connection !== "receiving" && connection !== "connecting" && (
            <p className="error" role="status">
              {data.at > 0
                ? `Updates interrupted. Showing the last snapshot from ${new Date(data.at * 1000).toLocaleString()}.`
                : "Updates interrupted. No operations snapshot has arrived."}
            </p>
          )}
          {notice && (
            <div
              className={`notice notice-${noticeState.tone}`}
              role={noticeState.tone === "error" ? "alert" : "status"}
            >
              <p>{notice}</p>
              <button className="quiet" onClick={() => setNotice("")}>
                Dismiss
              </button>
            </div>
          )}
          {page === "Dashboard" && (
            <>
              {canOperate && data.at > 0 && !firstRun.launched && (
                <section
                  className="getting-started"
                  aria-labelledby="getting-started-title"
                >
                  <div>
                    <h2 id="getting-started-title">
                      Your first simulated delivery
                    </h2>
                    <p>
                      Three steps take a virtual parcel from request to
                      landing. Nothing physical flies.
                    </p>
                  </div>
                  <ol>
                    {[
                      {
                        done: firstRun.aircraft,
                        title: "Register an aircraft",
                        text: "Add an illustrative drone with its payload and endurance.",
                        action: firstRun.aircraft ? null : (
                          <button className="primary" onClick={openAircraftForm}>
                            Register aircraft
                          </button>
                        ),
                      },
                      {
                        done: firstRun.delivery,
                        title: "Create a delivery",
                        text: "Enter a reference, package weight and virtual destination. You get a private tracking link to share.",
                        action: firstRun.delivery ? null : (
                          <button
                            className={firstRun.aircraft ? "primary" : ""}
                            onClick={openDeliveryForm}
                          >
                            New delivery
                          </button>
                        ),
                      },
                      {
                        done: firstRun.launched,
                        title: "Plan, check and launch",
                        text: "In Mission control: plan and assign, validate preflight, authorize, then launch and follow the flight.",
                        action: firstRun.delivery ? (
                          <button
                            className="primary"
                            onClick={() => {
                              if (firstRequest) setSelected(firstRequest.id);
                              navigate("Mission control");
                            }}
                          >
                            Open Mission control
                          </button>
                        ) : null,
                      },
                    ].map((step, index) => (
                      <li
                        key={step.title}
                        className={step.done ? "step-done" : undefined}
                      >
                        <span className="step-mark" aria-hidden="true">
                          {step.done ? "✓" : index + 1}
                        </span>
                        <div>
                          <h3>
                            {step.title}
                            {step.done && (
                              <span className="step-state"> · Done</span>
                            )}
                          </h3>
                          <p>{step.text}</p>
                        </div>
                        {step.action}
                      </li>
                    ))}
                  </ol>
                </section>
              )}
              <div className="section-heading">
                <h2>Live operations</h2>
                <button
                  className="quiet"
                  onClick={() => navigate("3D simulator")}
                >
                  Open simulator ↗
                </button>
              </div>
              <div className="live-operations">
                {scene}
                <section className="fleet-panel" aria-labelledby="fleet-title">
                  <div className="section-heading">
                    <h2 id="fleet-title">Fleet readiness</h2>
                    <button
                      className="quiet"
                      onClick={() => navigate("Fleet health")}
                    >
                      Inspect fleet →
                    </button>
                  </div>
                  {!data.aircraft.length ? (
                    <Empty action={registerAction}>
                      No aircraft yet. Register an illustrative aircraft to plan
                      deliveries.
                    </Empty>
                  ) : (
                    data.aircraft.slice(0, 5).map((a) => {
                      const activity = aircraftActivity(
                        a,
                        data.missions,
                        prefs.reserve_percent,
                      );
                      return (
                        <button
                          className="fleet-row"
                          key={a.id}
                          aria-pressed={
                            activity.mission && activity.mission.id === flight?.id
                          }
                          onClick={() => {
                            if (activity.mission) setSelected(activity.mission.id);
                            else inspectAircraft(a);
                          }}
                        >
                          <span>
                            <strong>{a.name}</strong>
                            <Badge state={activity.state} />
                          </span>
                          <span>
                            <small>{activity.text}</small>
                            <span className="battery">
                              <span className="visually-hidden">Battery </span>
                              {a.battery === null
                                ? "Unavailable"
                                : `${Math.floor(a.battery)}%`}
                              {a.battery !== null && (
                                <meter
                                  min="0"
                                  max="100"
                                  value={a.battery}
                                  low={activity.state === "low reserve" ? 50 : 0}
                                  high={50}
                                  optimum={100}
                                  aria-hidden="true"
                                />
                              )}
                            </span>
                          </span>
                        </button>
                      );
                    })
                  )}
                  {(alerts.length > 0 || prefs.wind_mps !== undefined) && (
                    <ul className="conditions" aria-label="Conditions and alerts">
                      {alerts.slice(0, shownAlerts).map((alert) => (
                        <li className="condition-alert" key={alert.id}>
                          <span>{alert.text}</span>
                          <button
                            className="quiet"
                            aria-label={`Review: ${alert.text}`}
                            onClick={() => {
                              if (alert.mission) setSelected(alert.mission.id);
                              navigate(
                                alert.mission ? "Mission control" : "Fleet health",
                              );
                            }}
                          >
                            Review
                          </button>
                        </li>
                      ))}
                      {moreAlerts.length > 0 && (
                        <li className="condition-alert">
                          <span>
                            {moreAlerts.length} more{" "}
                            {moreAlerts.length === 1 ? "needs" : "need"} attention.
                          </span>
                          <button
                            className="quiet"
                            onClick={() => navigate(moreAlertsPage)}
                          >
                            Open {moreAlertsPage}
                          </button>
                        </li>
                      )}
                      {prefs.wind_mps !== undefined && (
                        <li>
                          Synthetic wind {prefs.wind_mps} m/s, planning limit 10
                          m/s
                        </li>
                      )}
                    </ul>
                  )}
                </section>
              </div>
              <div className="metrics">
                <Metric
                  label="Aircraft in fleet"
                  value={data.aircraft.length}
                  foot={`${data.aircraft.filter((a) => a.status === "available" && !a.active_mission_id).length} available for simulation`}
                />
                <Metric
                  label="Active missions"
                  value={active.length}
                  foot="Virtual flights in progress"
                />
                <Metric
                  label="Completed deliveries"
                  value={data.missions.filter((m) => m.delivered).length}
                  foot="Within the latest 100 missions"
                />
                <Metric
                  label="Fleet battery"
                  value={
                    data.aircraft.length
                      ? data.aircraft.some((a) => a.battery === null)
                        ? "Unavailable"
                        : `${Math.round(data.aircraft.reduce((s, a) => s + (a.battery ?? 0), 0) / data.aircraft.length)}%`
                      : "—"
                  }
                  foot="Illustrative energy model"
                />
              </div>
              <section>
                <div className="section-heading">
                  <h2>Mission activity</h2>
                  <button
                    className="quiet"
                    onClick={() => navigate("Mission control")}
                  >
                    View all →
                  </button>
                </div>
                <MissionList
                  onCreate={deliveryAction?.onClick}
                  missions={data.missions.slice(0, 5)}
                  selected={flight?.id}
                  select={(m) => {
                    setSelected(m.id);
                    navigate("Mission control");
                  }}
                />
              </section>
            </>
          )}
          {[
            "Aircraft",
            "Fleet health",
            "Maintenance",
            "Digital twins",
          ].includes(page) && (
            <>
              {page === "Digital twins" && scene}
              <div className="section-heading">
                <h2>Illustrative aircraft registry</h2>
                <p>{data.aircraft.length} aircraft</p>
              </div>
              {!data.aircraft.length ? (
                <Empty action={registerAction}>
                  No aircraft registered yet. Add an illustrative configuration
                  to start planning deliveries.
                </Empty>
              ) : (
                <div className="aircraft-grid">
                  {data.aircraft.map((a) => (
                    <article key={a.id} className="aircraft-item">
                      <div className="aircraft-preview" aria-hidden="true">
                        <svg viewBox="0 0 260 150">
                          <g fill="none" stroke="currentColor" strokeWidth="5">
                            <path d="m85 50 90 55m-90 0 90-55" />
                            {[85, 175].flatMap((x) =>
                              [50, 105].map((y) => (
                                <ellipse
                                  key={`${x}-${y}`}
                                  cx={x}
                                  cy={y}
                                  rx="37"
                                  ry="12"
                                  strokeWidth="2"
                                />
                              )),
                            )}
                          </g>
                          <ellipse
                            cx="130"
                            cy="78"
                            rx="23"
                            ry="30"
                            fill="currentColor"
                          />
                          <path
                            d="M116 74h28"
                            stroke="var(--onesa-surface)"
                            strokeWidth="5"
                          />
                        </svg>
                        <span>{human(a.category)}</span>
                      </div>
                      <div className="aircraft-title">
                        <h3>{a.name}</h3>
                        <Badge
                          state={a.active_mission_id ? "reserved" : a.status}
                        />
                      </div>
                      <p>
                        {a.model}
                        <small>{a.manufacturer} · illustrative</small>
                      </p>
                      <dl className="specs">
                        <div>
                          <dt>Battery</dt>
                          <dd>
                            {a.battery === null
                              ? "Unavailable"
                              : `${a.battery.toFixed(1)}%`}
                          </dd>
                        </div>
                        <div>
                          <dt>Payload</dt>
                          <dd>
                            {a.capacity === null
                              ? "Unavailable"
                              : prefs.units === "imperial"
                                ? (a.capacity * 2.20462).toFixed(1) + " lb"
                                : a.capacity + " kg"}
                          </dd>
                        </div>
                        <div>
                          <dt>Endurance</dt>
                          <dd>
                            {a.endurance === null
                              ? "Unavailable"
                              : `${a.endurance} min`}
                          </dd>
                        </div>
                        <div>
                          <dt>Firmware</dt>
                          <dd>{a.firmware}</dd>
                        </div>
                      </dl>
                      {page === "Maintenance" && (
                        <ul className="maintenance-list">
                          {a.maintenance.length ? (
                            a.maintenance.slice(-4).map((m, i) => (
                              <li key={i}>
                                {new Date(m.at * 1000).toLocaleDateString()} ·{" "}
                                {m.action}: {m.note || "Recorded inspection"}
                              </li>
                            ))
                          ) : (
                            <li>No inspections recorded.</li>
                          )}
                        </ul>
                      )}
                      {canOperate && (
                        <div className="row-actions">
                          <button onClick={() => inspectAircraft(a)}>
                            View 3D
                          </button>
                          <button
                            disabled={busy || !!a.active_mission_id}
                            onClick={() => {
                              setEdit(a);
                              setModal("aircraft");
                            }}
                          >
                            Edit
                          </button>
                          <button
                            disabled={busy || !!a.active_mission_id}
                            onClick={() =>
                              void aircraftAct(
                                a,
                                "inspect",
                                "Illustrative software inspection recorded by operator",
                              )
                            }
                          >
                            Inspect
                          </button>
                          <button
                            disabled={
                              busy ||
                              !!a.active_mission_id ||
                              a.status === "decommissioned"
                            }
                            onClick={() => void aircraftAct(a, "charge")}
                          >
                            Recharge
                          </button>
                          <button
                            disabled={busy || !!a.active_mission_id}
                            onClick={() =>
                              void aircraftAct(
                                a,
                                a.status === "decommissioned"
                                  ? "restore"
                                  : "decommission",
                              )
                            }
                          >
                            {a.status === "decommissioned"
                              ? "Restore"
                              : "Decommission"}
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </>
          )}
          {missionPages.includes(page) && (
            <>
              {missionSelector}
              {["3D simulator", "Route planning", "Mission control"].includes(
                page,
              ) && scene}
              {["Route planning", "Delivery management"].includes(page) && (
                <section
                  className="dispatch-preview"
                  aria-label="Dispatch planning"
                >
                  <div className="section-heading">
                    <h2>Suggested dispatch order</h2>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          setDispatch({
                            user_id: user.id,
                            value:
                              await api<DispatchPreview>("/dispatch/preview"),
                          });
                        })
                      }
                    >
                      Build dispatch preview
                    </button>
                  </div>
                  <p className="fine">
                    Sequence independent round trips with estimated battery,
                    scheduled start times and a 60-second turnaround. No
                    automatic recharge or transfer between depots.
                  </p>
                  {dispatch && (
                    <>
                      <p className="fine">
                        {dispatch.notice} Generated{" "}
                        {new Date(dispatch.at * 1000).toLocaleTimeString()}.
                      </p>
                      <ol className="dispatch-order">
                        {dispatch.entries.map((entry) => {
                          const mission = data.missions.find(
                            (m) => m.id === entry.mission_id,
                          );
                          const candidate = data.aircraft.find(
                            (a) => a.id === entry.aircraft_id,
                          );
                          const ready =
                            mission?.state === "requested" &&
                            mission.revision === entry.mission_revision &&
                            candidate?.status === "available" &&
                            !candidate.active_mission_id;
                          return (
                            <li key={entry.mission_id}>
                              <div>
                                <strong>{entry.label}</strong>
                                <p className="fine">
                                  {entry.aircraft_name} ·{" "}
                                  {new Date(
                                    entry.estimated_start * 1000,
                                  ).toLocaleTimeString()}
                                  –
                                  {new Date(
                                    entry.estimated_end * 1000,
                                  ).toLocaleTimeString()}{" "}
                                  · estimated battery after return{" "}
                                  {entry.estimated_battery_after}%
                                </p>
                                {entry.predecessor_id && (
                                  <p className="fine">
                                    Follows the preceding round trip on this
                                    aircraft; rebuild the preview after it
                                    returns.
                                  </p>
                                )}
                              </div>
                              {canOperate && (
                                <button
                                  disabled={
                                    busy || !ready || !!entry.predecessor_id
                                  }
                                  onClick={() => {
                                    if (mission) {
                                      setSelected(mission.id);
                                      void act(
                                        mission,
                                        "plan",
                                        entry.aircraft_id,
                                      );
                                    }
                                  }}
                                >
                                  Plan this delivery
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                      {!dispatch.entries.length && (
                        <p>No feasible assignments in this preview.</p>
                      )}
                      {dispatch.unassigned.map((entry) => (
                        <p className="fine" key={entry.mission_id}>
                          <strong>{entry.label}:</strong> {entry.reason}
                        </p>
                      ))}
                      {(dispatch.truncated.missions ||
                        dispatch.truncated.aircraft) && (
                        <p className="fine">
                          Preview considers up to 25 requests and 50 available
                          aircraft; additional records remain outside this
                          batch.
                        </p>
                      )}
                    </>
                  )}
                </section>
              )}
              <div className="operations-grid">
                <section>
                  <h2>
                    {page === "Delivery management"
                      ? "Delivery queue"
                      : "Missions"}
                  </h2>
                  <MissionList
                    onCreate={deliveryAction?.onClick}
                    missions={data.missions}
                    selected={flight?.id}
                    select={(m) => setSelected(m.id)}
                  />
                  {data.truncated.missions && (
                    <p>
                      Showing the latest 100 missions. Counts include all
                      records.
                    </p>
                  )}
                </section>
                <section className="mission-detail">
                  {flight ? (
                    <>
                      <div className="section-heading">
                        <h2>{flight.label}</h2>
                        <Badge state={flight.state} />
                      </div>
                      <ol
                        className="lifecycle"
                        aria-label="Mission progress"
                      >
                        {lifecycleProgress(flight.state).map((step) => (
                          <li
                            key={step.id}
                            className={`lifecycle-${step.status}`}
                            aria-current={
                              step.status === "current" ? "step" : undefined
                            }
                          >
                            <span className="lifecycle-mark" aria-hidden="true">
                              {step.status === "done" ? "✓" : ""}
                            </span>
                            <span>
                              {step.label}
                              <span className="visually-hidden">
                                {step.status === "done"
                                  ? " (done)"
                                  : step.status === "current"
                                    ? " (current step)"
                                    : ""}
                              </span>
                            </span>
                          </li>
                        ))}
                      </ol>
                      <p className="next-step">{nextStep(flight, canOperate)}</p>
                      <p>
                        {flight.package_weight} kg · {flight.package_kind}{" "}
                        package · {human(flight.scenario)}
                      </p>
                      <dl className="detail-list">
                        <div>
                          <dt>Aircraft</dt>
                          <dd>{aircraft?.name || "Awaiting assignment"}</dd>
                        </div>
                        <div>
                          <dt>Round-trip distance</dt>
                          <dd>
                            {flight.plan.distance_m
                              ? distance(flight.plan.distance_m)
                              : "Unplanned"}
                          </dd>
                        </div>
                        <div>
                          <dt>Estimated duration</dt>
                          <dd>
                            {flight.plan.duration_min
                              ? `${flight.plan.duration_min} min`
                              : "Unplanned"}
                          </dd>
                        </div>
                        <div>
                          <dt>Estimated energy</dt>
                          <dd>
                            {flight.plan.energy_percent !== undefined
                              ? `${flight.plan.energy_percent}% + ${flight.plan.reserve_percent}% reserve`
                              : "Unplanned"}
                          </dd>
                        </div>
                        <div>
                          <dt>Scheduled</dt>
                          <dd>
                            {flight.scheduled_at
                              ? new Date(
                                  flight.scheduled_at * 1000,
                                ).toLocaleString()
                              : "On demand"}
                          </dd>
                        </div>
                        <div>
                          <dt>Delivered</dt>
                          <dd>
                            {flight.delivered
                              ? "Simulated confirmation recorded"
                              : "Pending"}
                          </dd>
                        </div>
                      </dl>
                      {canOperate && flight.state === "requested" && (
                        <label>
                          Route preference
                          <select
                            value={routeIndex}
                            onChange={(e) =>
                              setRouteIndex(Number(e.target.value))
                            }
                          >
                            <option value={0}>Shortest feasible route</option>
                            <option value={1}>Alternative route 1</option>
                            <option value={2}>Alternative route 2</option>
                          </select>
                          <span className="fine">
                            Alternatives are checked against the same virtual
                            restrictions and energy reserve. An unavailable
                            choice is rejected.
                          </span>
                        </label>
                      )}
                      {!!flight.plan.alternatives?.length && (
                        <div className="route-options">
                          <h3>Feasible route options</h3>
                          {flight.plan.alternatives.map((option) => (
                            <p className="fine" key={option.route_index}>
                              <strong>
                                {option.route_index === 0
                                  ? "Shortest route"
                                  : `Alternative ${option.route_index}`}
                                {option.route_index === flight.plan.route_index
                                  ? " · Selected"
                                  : ""}
                              </strong>
                              : {distance(option.distance_m)} ·{" "}
                              {option.duration_min} min ·{" "}
                              {option.energy_percent}% estimated energy
                            </p>
                          ))}
                          <p className="fine">
                            Release and replan to change routes. Preflight and
                            authorization must run again.
                          </p>
                        </div>
                      )}
                      {canOperate && (
                        <div className="actions mission-actions">
                          {(
                            {
                              requested: ["plan"],
                              planned: ["validate", "replan"],
                              validated: ["authorize", "replan"],
                              authorized: ["launch", "replan"],
                              paused: ["recover"],
                            }[flight.state] || []
                          ).map((action) => (
                            <button
                              className="primary"
                              disabled={busy}
                              key={action}
                              onClick={() => void act(flight, action)}
                            >
                              {
                                (
                                  {
                                    plan: "Plan & assign",
                                    validate: "Validate preflight",
                                    authorize: "Authorize simulation",
                                    launch: "Launch simulation",
                                    recover: "Recover to virtual home",
                                    replan: "Release & replan",
                                  } as Record<string, string>
                                )[action]
                              }
                            </button>
                          ))}
                          {!terminal.includes(flight.state) && (
                            <button
                              disabled={busy || cancelOpen}
                              aria-expanded={cancelOpen}
                              aria-controls={
                                cancelOpen ? "cancel-confirmation" : undefined
                              }
                              onClick={() => setConfirmCancel(flight)}
                            >
                              Cancel mission
                            </button>
                          )}
                          {[
                            "taking_off",
                            "outbound",
                            "delivering",
                            "returning",
                            "landing",
                          ].includes(flight.state) && (
                            <button
                              disabled={busy}
                              onClick={() => void act(flight, "abort")}
                            >
                              Abort to virtual home
                            </button>
                          )}
                          {["planned", "validated", "authorized"].includes(
                            flight.state,
                          ) && (
                            <button
                              disabled={busy}
                              onClick={() => void act(flight, "reschedule")}
                            >
                              Reschedule +5 min
                            </button>
                          )}
                        </div>
                      )}
                      {canOperate && cancelOpen && confirmCancel && (
                          <div
                            id="cancel-confirmation"
                            className="confirmation"
                            role="group"
                            aria-labelledby="cancel-confirmation-title"
                          >
                            <p id="cancel-confirmation-title">
                              <strong>Cancel “{confirmCancel.label}”?</strong>{" "}
                              {(flightStates as readonly string[]).includes(
                                flight.state,
                              )
                                ? "The aircraft returns to virtual home without delivering, and the mission ends."
                                : "The delivery request ends and can't be reopened. You can create a new delivery later."}
                            </p>
                            <div className="actions">
                              <button
                                className="danger"
                                disabled={busy}
                                onClick={() => void act(confirmCancel, "cancel")}
                              >
                                Yes, cancel mission
                              </button>
                              <button
                                disabled={busy}
                                onClick={() => setConfirmCancel(null)}
                              >
                                Keep mission
                              </button>
                            </div>
                          </div>
                        )}
                      {flight.state === "authorized" && (
                        <p className="fine">
                          Simulation authorization expires at{" "}
                          {new Date(
                            (flight.authorized_until || 0) * 1000,
                          ).toLocaleTimeString()}
                          . All safety checks run again at launch.
                        </p>
                      )}
                      {flight.plan.advisories?.map((a) => (
                        <p className="fine" key={a}>
                          {a}
                        </p>
                      ))}
                      {history && (
                        <>
                          <h3>Mission events</h3>
                          {history.events_truncated && (
                            <p className="fine">
                              Showing the latest {history.events.length} mission
                              events. Earlier events are outside this view.
                            </p>
                          )}
                          <ol
                            className="timeline"
                            tabIndex={0}
                            aria-label="Mission events"
                          >
                            {history.events.map((e) => (
                              <li key={e.id}>
                                <div>
                                  <strong>{human(e.state)}</strong>
                                  <time>
                                    {new Date(e.at * 1000).toLocaleTimeString()}
                                  </time>
                                </div>
                                <p>{e.detail.reason}</p>
                                <small>
                                  Correlation {e.correlation_id.slice(0, 16)}
                                </small>
                              </li>
                            ))}
                          </ol>
                        </>
                      )}
                    </>
                  ) : (
                    <Empty>
                      Mission details and progress appear here once you create a
                      delivery.
                    </Empty>
                  )}
                </section>
              </div>
              {telemetry && Object.keys(telemetry).length > 0 && (
                <>
                  <div className="section-heading">
                    <h2>
                      {replay !== null
                        ? "Historical replay"
                        : "Simulation telemetry"}
                    </h2>
                    <span>
                      Sequence {telemetry.seq} · {telemetry.simulation_seconds}{" "}
                      simulated seconds
                      {telemetry.recorded_at
                        ? ` · Recorded ${new Date(telemetry.recorded_at * 1000).toLocaleTimeString()}`
                        : " · Sample time unavailable"}
                    </span>
                  </div>
                  {telemetry.connectivity === "simulated-link-lost" && (
                    <p role="status" className="error">
                      Simulated aircraft link lost. Positions shown here come
                      from the simulator.
                    </p>
                  )}
                  {replay === null &&
                    active.includes(flight) &&
                    telemetry.recorded_at !== undefined &&
                    data.at - telemetry.recorded_at > 12 && (
                      <p role="status" className="error">
                        Stale mission telemetry. The simulator has not recorded
                        a new sample for{" "}
                        {Math.floor(data.at - telemetry.recorded_at)} seconds.
                      </p>
                    )}
                  <div className="metrics">
                    <Metric
                      label="Altitude"
                      value={
                        telemetry.altitude_m === undefined
                          ? "Unavailable"
                          : distance(telemetry.altitude_m)
                      }
                      foot="Virtual AGL"
                    />
                    <Metric
                      label="Ground speed"
                      value={
                        telemetry.ground_speed_mps === undefined
                          ? "Unavailable"
                          : `${telemetry.ground_speed_mps} m/s`
                      }
                      foot={
                        telemetry.heading === undefined
                          ? "Heading unavailable"
                          : `Heading ${telemetry.heading}°`
                      }
                    />
                    <Metric
                      label="Battery"
                      value={
                        telemetry.battery_quality === "unavailable" ||
                        telemetry.battery_percent === undefined
                          ? "Unavailable"
                          : `${telemetry.battery_percent.toFixed(1)}%`
                      }
                      foot={
                        telemetry.battery_quality === "unavailable"
                          ? "Simulation paused; check observation"
                          : telemetry.endurance_quality === "unavailable" ||
                              telemetry.remaining_endurance_min === undefined
                            ? "Endurance unavailable; simulation paused"
                            : `${telemetry.remaining_endurance_min || 0} min estimated`
                      }
                    />
                    <Metric
                      label="Payload"
                      value={telemetry.payload_state || "Unavailable"}
                      foot={telemetry.flight_mode || ""}
                    />
                  </div>
                  <TelemetryChart
                    samples={history?.telemetry || []}
                    title="Battery history"
                  />
                </>
              )}
              {history && history.telemetry.length > 0 && (
                <section className="replay">
                  <h3>Mission replay</h3>
                  <label>
                    Recorded sample
                    <input
                      type="range"
                      min="0"
                      max={history.telemetry.length - 1}
                      value={replay ?? history.telemetry.length - 1}
                      onChange={(e) => {
                        setReplay(+e.target.value);
                        setPlaying(false);
                      }}
                    />
                  </label>
                  <div className="actions">
                    <button
                      onClick={() => {
                        setReplay(0);
                        setPlaying(true);
                      }}
                    >
                      Play recorded telemetry
                    </button>
                    <button onClick={() => setPlaying(false)}>
                      Pause replay
                    </button>
                    <button
                      onClick={() => {
                        setReplay(null);
                        setPlaying(false);
                      }}
                    >
                      Return to current state
                    </button>
                  </div>
                  <p className="fine">
                    Retains up to {history.retention_samples} samples per
                    mission. Replay issues no mission commands.
                  </p>
                </section>
              )}
            </>
          )}
          {page === "Scenarios" && (
            <div className="scenario-list">
              {extra?.map((s: any, i: number) => (
                <article key={s.id}>
                  <span className="index">0{i + 1}</span>
                  <div>
                    <h2>{s.name}</h2>
                    <p>{s.description}</p>
                  </div>
                  {canOperate && (
                    <button
                      onClick={() => {
                        setDraftScenario(s.id);
                        setModal("delivery");
                      }}
                      aria-label={`Try the ${s.name} scenario`}
                    >
                      Try this scenario
                    </button>
                  )}
                </article>
              ))}
            </div>
          )}
          {page === "AI assistant" && (
            <section className="assistant">
              <div className="assistant-symbol">✧</div>
              <h2>Your operations, explained.</h2>
              <p>
                Ask about mission plans, fleet condition or failed simulations.
                The assistant has read-only, tenant-filtered context.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  void run(async () => {
                    const r = await api<{
                      answer: string;
                      source: string;
                      provider_status: string;
                      provenance?: { provider: string; model: string };
                    }>("/assistant", "POST", { question: f.get("question") });
                    setAnswer(r.answer);
                    setExtra({ page, value: r });
                  });
                }}
              >
                <label>
                  Your question
                  <textarea
                    name="question"
                    maxLength={2000}
                    minLength={2}
                    required
                    placeholder="Explain the current mission and any safety concerns…"
                  />
                </label>
                <button className="primary" disabled={busy}>
                  {busy ? "Reviewing context…" : "Ask assistant"}
                </button>
              </form>
              {answer && (
                <article className="assistant-answer">
                  <Badge state="advisory only" />
                  <p>{answer}</p>
                  <small>
                    Source: {extra?.source} · Provider: {extra?.provider_status}
                    {extra?.provenance && (
                      <> · Model: {extra.provenance.model}</>
                    )}
                  </small>
                </article>
              )}
              <p className="fine">
                The local operational summary works without an AI provider. An
                administrator must configure an approved AI connection.
                Recommendations cannot authorize a mission.
              </p>
            </section>
          )}
          {page === "Analytics" && (
            <>
              <div className="metrics">
                <Metric
                  label="Total missions"
                  value={Object.values(data.counts).reduce((a, b) => a + b, 0)}
                  foot={demoPage ? "All sample missions" : "All persisted mission records"}
                />
                <Metric
                  label="Completed"
                  value={data.counts.completed || 0}
                  foot="Returned to virtual home"
                />
                <Metric
                  label="Aborted"
                  value={data.counts.aborted || 0}
                  foot="Safety or recovery outcomes"
                />
                <Metric
                  label="Cancelled"
                  value={data.counts.cancelled || 0}
                  foot="Operator cancellation"
                />
              </div>
              <section>
                <h2>Mission state distribution</h2>
                {Object.entries(data.counts).length ? (
                  Object.entries(data.counts).map(([state, count]) => (
                    <div className="distribution" key={state}>
                      <span>{human(state)}</span>
                      <meter
                        max={Math.max(...Object.values(data.counts), 1)}
                        value={count}
                        aria-label={human(state)}
                      />
                      <strong>{count}</strong>
                    </div>
                  ))
                ) : (
                  <Empty
                    action={{
                      label: "Open Mission control",
                      onClick: () => navigate("Mission control"),
                    }}
                  >
                    Complete a simulated delivery to build operational evidence.
                  </Empty>
                )}
              </section>
              <section className="report">
                <h2>Operational report</h2>
                <p>
                  Export the latest 100 mission outcomes as CSV for a
                  spreadsheet, or the full report with aggregate counts as JSON.
                  Both contain synthetic operational identifiers only. No
                  customer address or tracking capability is exported.
                </p>
                <div className="actions">
                  <button
                    onClick={() =>
                      saveFile(
                        `${reportName}.csv`,
                        "text/csv",
                        missionReportCsv(data.missions),
                      )
                    }
                  >
                    Download CSV
                  </button>
                  <button
                    onClick={() =>
                      saveFile(
                        `${reportName}.json`,
                        "application/json",
                        JSON.stringify(
                          {
                            mode: "simulation",
                            generated_at: new Date().toISOString(),
                            counts: data.counts,
                            missions: data.missions.map((m) => ({
                              id: m.id,
                              state: m.state,
                              scenario: m.scenario,
                              delivered: m.delivered,
                            })),
                          },
                          null,
                          2,
                        ),
                      )
                    }
                  >
                    Download report
                  </button>
                </div>
              </section>
            </>
          )}
          {page === "Cybersecurity" && extra && (
            <>
              <h2>Enforced boundaries</h2>
              <dl className="control-list">
                {Object.entries(extra.controls).map(([name, value]) => (
                  <div key={name}>
                    <dt>{boundaryNames[name] ?? human(name)}</dt>
                    <dd>{boundaryValue(value)}</dd>
                  </div>
                ))}
              </dl>
              <div className="two-col">
                <section>
                  <h2>Incident reporting</h2>
                  {canOperate && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const form = e.currentTarget;
                        const f = new FormData(form);
                        void run(async () => {
                          await api("/incidents", "POST", {
                            title: f.get("title"),
                            detail: f.get("detail"),
                          });
                          setExtra({ page, value: await api("/security") });
                          form.reset();
                        });
                      }}
                    >
                      <label>
                        Title
                        <input
                          name="title"
                          minLength={3}
                          maxLength={100}
                          required
                        />
                      </label>
                      <label>
                        Details
                        <textarea
                          name="detail"
                          minLength={3}
                          maxLength={1000}
                          required
                        />
                      </label>
                      <button disabled={busy}>Record incident</button>
                    </form>
                  )}
                  {extra.incidents.map((i: any) => (
                    <article className="incident" key={i.id}>
                      <h3>{i.title}</h3>
                      <p>{i.detail}</p>
                      <Badge state={i.state} />
                      {canOperate && i.state !== "resolved" && (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await api(`/incidents/${i.id}`, "PUT", {
                                state: "resolved",
                              });
                              setExtra({ page, value: await api("/security") });
                            })
                          }
                        >
                          Resolve
                        </button>
                      )}
                    </article>
                  ))}
                </section>
                <section>
                  <h2>Durable audit journal</h2>
                  <ol
                    className="timeline"
                    tabIndex={0}
                    aria-label="Audit journal"
                  >
                    {extra.audit.map((a: any) => (
                      <li key={a.id}>
                        <strong>{human(a.action)}</strong>
                        <p>{new Date(a.at * 1000).toLocaleString()}</p>
                        <small>
                          Correlation {a.correlation_id.slice(0, 20)} · SHA256{" "}
                          {a.digest.slice(0, 12)}…
                        </small>
                      </li>
                    ))}
                  </ol>
                </section>
              </div>
            </>
          )}
          {page === "Flight plans" && (
            <FlightPlanPreview
              key={`${user.id}:${user.tenant_id}`}
              onAccountNeeded={setAccountPrompt}
            />
          )}
          {page === "Infrastructure monitor" && extra && (
            <>
              <div className="service-list">
                {extra.services.map((s: any) => (
                  <div key={s.name}>
                    <Icon name={s.name} />
                    <div>
                      <h2>{s.name}</h2>
                      <p>{s.detail}</p>
                    </div>
                    <Badge state={s.status} />
                  </div>
                ))}
              </div>
              <div className="metrics">
                <Metric
                  label="API requests"
                  value={extra.metrics.requests}
                  foot="Current process"
                />
                <Metric
                  label="Uptime"
                  value={`${extra.metrics.uptime_seconds}s`}
                  foot="Current backend process"
                />
                <Metric
                  label="Worker failures"
                  value={extra.metrics.worker_failures}
                  foot="Consecutive storage failures"
                />
                <Metric
                  label="Telemetry retention"
                  value={extra.policy.retention_samples_per_mission}
                  foot="Samples per mission"
                />
                <Metric
                  label="Peak backend memory"
                  value={`${(extra.metrics.peak_rss_bytes / 1048576).toFixed(1)} MiB`}
                  foot="Process peak resident memory"
                />
                <Metric
                  label="Backend CPU"
                  value={`${extra.metrics.cpu_seconds}s`}
                  foot="Process user + system CPU time"
                />
              </div>
              <button
                disabled={busy}
                onClick={() =>
                  void run(async () =>
                    setExtra({ page, value: await api("/infrastructure") }),
                  )
                }
              >
                Refresh observations
              </button>
              <p className="fine">
                Hosted provider health and frontend deployment are not inferred
                from this page. No internal hostnames, credentials or database
                connection details are exposed.
              </p>
            </>
          )}
          {page === "Administration" &&
            (user.role === "admin" ? (
              <div className="two-col">
                <section>
                  {user.identity_managed && user.role === "admin" && user.account_url && <p><a href={new URL("/admin?product=drone", user.account_url).toString()}>Manage Onesa administrators</a></p>}
                  <h2>Operating preferences</h2>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const f = new FormData(e.currentTarget);
                      void run(async () => {
                        const p = await api<Preferences>(
                          "/settings",
                          "PUT",
                          Object.fromEntries(f),
                        );
                        setPrefs(p);
                        setNotice("Operating preferences saved.", "success");
                      });
                    }}
                  >
                    <label>
                      Currency
                      <select name="currency" defaultValue={prefs.currency}>
                        {["EUR", "USD", "ZAR", "NAD", "BWP", "ZMW", "GBP"].map(
                          (x) => (
                            <option key={x}>{x}</option>
                          ),
                        )}
                      </select>
                    </label>
                    <label>
                      Measurements
                      <select name="units" defaultValue={prefs.units}>
                        <option value="metric">Metric</option>
                        <option value="imperial">Imperial</option>
                      </select>
                    </label>
                    <label>
                      Report language
                      <select name="language" defaultValue={prefs.language}>
                        <option value="en">English</option>
                        <option value="de">Deutsch</option>
                      </select>
                    </label>
                    <label>
                      Operating region
                      <input
                        name="region"
                        defaultValue={prefs.region}
                        maxLength={80}
                        minLength={2}
                        required
                      />
                    </label>
                    <div className="form-grid">
                      <label>
                        Virtual radius (m)
                        <input
                          name="virtual_radius_m"
                          type="number"
                          min="100"
                          max="3000"
                          defaultValue={prefs.virtual_radius_m || 3000}
                          required
                        />
                      </label>
                      <label>
                        Synthetic wind (m/s)
                        <input
                          name="wind_mps"
                          type="number"
                          min="0"
                          max="30"
                          defaultValue={prefs.wind_mps ?? 5}
                          required
                        />
                      </label>
                      <label>
                        Battery reserve (%)
                        <input
                          name="reserve_percent"
                          type="number"
                          min="25"
                          max="80"
                          defaultValue={prefs.reserve_percent || 25}
                          required
                        />
                      </label>
                      <label>
                        Virtual altitude (m)
                        <input
                          name="altitude_m"
                          type="number"
                          min="10"
                          max="100"
                          defaultValue={prefs.altitude_m || 60}
                          required
                        />
                      </label>
                    </div>
                    <button className="primary" disabled={busy}>
                      Save preferences
                    </button>
                  </form>
                  <p className="fine">
                    Region preferences are labels; they do not load aviation
                    rules. Console translation and validated regional rule packs
                    remain in development.
                  </p>
                </section>
                <section>
                  <h2>
                    {user.identity_managed
                      ? "Shared account access"
                      : "Tenant access"}
                  </h2>
                  {user.identity_managed ? (
                    <div className="identity-actions">
                      <p>
                        Manage users and workspace memberships once in Onesa
                        administration. Onesa administrators can administer
                        every application.
                      </p>
                      <a
                        className="primary identity-link"
                        href={user.access_url || user.account_url}
                      >
                        Manage Onesa accounts
                      </a>
                      <p className="fine">
                        Drone workspace permissions apply to simulation.
                        Physical flight remains disabled.
                      </p>
                    </div>
                  ) : (
                    <>
                      {extra?.map((u: any) => (
                        <div className="user-row" key={u.id}>
                          <span>
                            {u.email}
                            <small>
                              {u.role} · {u.active ? "active" : "disabled"}
                            </small>
                          </span>
                          {u.id !== user.id && u.active && (
                            <button
                              onClick={() =>
                                void run(async () => {
                                  await api(
                                    `/users/${u.id}/disable`,
                                    "POST",
                                    {},
                                  );
                                  setExtra({
                                    page,
                                    value: await api("/users"),
                                  });
                                })
                              }
                            >
                              Disable
                            </button>
                          )}
                        </div>
                      ))}
                      <h3>Provision an individual account</h3>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const form = e.currentTarget;
                          const f = new FormData(form);
                          void run(async () => {
                            await api("/users", "POST", Object.fromEntries(f));
                            setExtra({ page, value: await api("/users") });
                            form.reset();
                          });
                        }}
                      >
                        <label>
                          Email
                          <input
                            name="email"
                            type="email"
                            required
                            maxLength={160}
                          />
                        </label>
                        <label>
                          Initial password
                          <input
                            name="password"
                            type="password"
                            required
                            minLength={14}
                            maxLength={200}
                            autoComplete="new-password"
                          />
                        </label>
                        <label>
                          Role
                          <select name="role">
                            <option value="viewer">Viewer</option>
                            <option value="operator">Operator</option>
                            <option value="admin">Administrator</option>
                          </select>
                        </label>
                        <button disabled={busy}>Create account</button>
                      </form>
                    </>
                  )}
                </section>
              </div>
            ) : (
              <Empty>
                Administrator access is required to manage users and operating
                preferences.
              </Empty>
            ))}
          <MobileDownloads hideWhenUnavailable />
          <footer className="console-footer">
            <SiteFooter />
            <span>
              Onesa Drone · development release 0.1 · simulated data, no flight
              certification
            </span>
          </footer>
        </main>
      </div>
      {modal && (
        <Modal
          title={
            modal === "aircraft"
              ? edit
                ? "Edit illustrative aircraft"
                : "Register simulated aircraft"
              : "New simulated delivery"
          }
          close={() => {
            setModal(null);
            setEdit(null);
          }}
        >
          {modal === "aircraft" ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                const body = {
                  name: f.get("name"),
                  model: f.get("model"),
                  manufacturer: f.get("manufacturer"),
                  category: f.get("category"),
                  capacity: Number(f.get("capacity")),
                  endurance: Number(f.get("endurance")),
                };
                void run(async () => {
                  await api(
                    edit
                      ? `/aircraft/${edit.id}?revision=${edit.revision}`
                      : "/aircraft",
                    edit ? "PUT" : "POST",
                    body,
                    crypto.randomUUID(),
                  );
                  await refresh();
                  setModal(null);
                  setEdit(null);
                });
              }}
            >
              <p>
                Configurations are illustrative. Enter no certified performance
                claims.
              </p>
              <label>
                Aircraft identifier
                <input
                  name="name"
                  required
                  minLength={2}
                  maxLength={40}
                  defaultValue={
                    edit?.name ||
                    `SIM-${String(data.aircraft.length + 1).padStart(3, "0")}`
                  }
                />
              </label>
              <label>
                Model
                <input
                  name="model"
                  required
                  maxLength={80}
                  defaultValue={edit?.model || "Campus delivery reference"}
                />
              </label>
              <label>
                Manufacturer / reference origin
                <input
                  name="manufacturer"
                  required
                  maxLength={80}
                  defaultValue={
                    edit?.manufacturer || "Onesa simulation reference"
                  }
                />
              </label>
              <div className="form-grid">
                <label>
                  Category
                  <select
                    name="category"
                    defaultValue={edit?.category || "multirotor"}
                  >
                    <option value="multirotor">Multirotor</option>
                    <option value="vtol">VTOL</option>
                    <option value="fixed-wing">Fixed-wing (viewer only)</option>
                  </select>
                </label>
                <label>
                  Payload capacity (kg)
                  <input
                    name="capacity"
                    type="number"
                    min="0.1"
                    max="100"
                    step="0.1"
                    required
                    defaultValue={edit?.capacity || 4}
                  />
                </label>
                <label>
                  Endurance (min)
                  <input
                    name="endurance"
                    type="number"
                    min="5"
                    max="240"
                    required
                    defaultValue={edit?.endurance || 35}
                  />
                </label>
              </div>
              <button className="primary" disabled={busy}>
                Save aircraft
              </button>
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void run(async () => {
                  const r = await api<{
                    mission: Mission;
                    tracking_token: string;
                  }>(
                    "/missions",
                    "POST",
                    {
                      label: f.get("label"),
                      package_weight: Number(f.get("weight")),
                      package_kind: f.get("kind"),
                      origin: {
                        lat: Number(f.get("origin_lat")),
                        lon: Number(f.get("origin_lon")),
                      },
                      destination: {
                        lat: Number(f.get("lat")),
                        lon: Number(f.get("lon")),
                      },
                      scenario: f.get("scenario"),
                      scheduled_at: f.get("schedule")
                        ? new Date(String(f.get("schedule"))).getTime() / 1000
                        : null,
                    },
                    crypto.randomUUID(),
                  );
                  setSelected(r.mission.id);
                  if (r.tracking_token)
                    setTrack(`${location.origin}/track/${r.tracking_token}`);
                  await refresh();
                  setModal(null);
                  navigate("Mission control");
                  if (demoPage)
                    setNotice(
                      "Delivery added to this demo. With an account you also get a private tracking link to share.",
                      "info",
                    );
                  setDraftScenario("nominal");
                });
              }}
            >
              <label>
                Delivery reference
                <input
                  name="label"
                  minLength={2}
                  maxLength={100}
                  required
                  placeholder="Campus medical supplies"
                />
              </label>
              <div className="form-grid">
                <label>
                  Weight (kg)
                  <input
                    name="weight"
                    type="number"
                    min="0.1"
                    max="100"
                    step="0.1"
                    defaultValue="1.2"
                    required
                  />
                </label>
                <label>
                  Package
                  <select name="kind">
                    <option value="standard">Standard</option>
                    <option value="medical">Medical (illustrative)</option>
                    <option value="fragile">Fragile (illustrative)</option>
                  </select>
                </label>
              </div>
              <p className="fine">
                Coordinates define an arbitrary virtual campus. The synthetic
                restriction is relative to home, independent of geography.
              </p>
              <div className="form-grid">
                <label>
                  Home latitude
                  <input
                    type="number"
                    step="any"
                    min="-85"
                    max="85"
                    name="origin_lat"
                    defaultValue="52.52"
                    required
                  />
                </label>
                <label>
                  Home longitude
                  <input
                    type="number"
                    step="any"
                    min="-180"
                    max="180"
                    name="origin_lon"
                    defaultValue="13.405"
                    required
                  />
                </label>
                <label>
                  Destination latitude
                  <input
                    type="number"
                    step="any"
                    min="-85"
                    max="85"
                    name="lat"
                    defaultValue="52.523"
                    required
                  />
                </label>
                <label>
                  Destination longitude
                  <input
                    type="number"
                    step="any"
                    min="-180"
                    max="180"
                    name="lon"
                    defaultValue="13.411"
                    required
                  />
                </label>
              </div>
              <label>
                Scenario
                <select
                  name="scenario"
                  defaultValue={draftScenario}
                >
                  {[
                    "nominal",
                    "low_battery",
                    "communication_loss",
                    "gps_degradation",
                    "weather",
                    "obstruction",
                    "aircraft_fault",
                  ].map((s) => (
                    <option key={s} value={s}>
                      {human(s)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Earliest launch (optional)
                <input name="schedule" type="datetime-local" />
              </label>
              <button className="primary" disabled={busy}>
                Register delivery
              </button>
            </form>
          )}
          {notice && (
            <div
              className={`notice notice-${noticeState.tone}`}
              role={noticeState.tone === "error" ? "alert" : "status"}
            >
              <p>{notice}</p>
            </div>
          )}
        </Modal>
      )}
      {accountPrompt && (
        <Modal title="Continue with an account" close={() => setAccountPrompt("")}>
          <p>{accountPrompt}</p>
          <div className="actions">
            <a className="primary button-link" href={signInHref(page)}>
              Sign in
            </a>
            <a className="button-link" href={droneRegistration + "&audience=user"}>
              Create an Onesa account
            </a>
            <button className="quiet" onClick={() => setAccountPrompt("")}>
              Stay in the demo
            </button>
          </div>
        </Modal>
      )}
      {track && (
        <Modal title="Delivery tracking link" close={() => setTrack("")}>
          <p>
            This private read-only link expires in seven days. Share only with
            the intended recipient. It exposes simulation progress without a
            route, customer address or aircraft identity.
          </p>
          <label>
            Private tracking link
            <input readOnly value={track} onFocus={(e) => e.target.select()} />
          </label>
          <div className="actions">
            <button
              onClick={() =>
                void navigator.clipboard
                  .writeText(track)
                  .then(() => setNotice("Tracking link copied.", "success"))
                  .catch(() =>
                    setNotice("Select and copy the link manually.", "info"),
                  )
              }
            >
              Copy link
            </button>
            <button className="primary" onClick={() => setTrack("")}>
              Continue to mission
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
function saveFile(name: string, type: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function Metric({
  label,
  value,
  foot,
}: {
  label: string;
  value: string | number;
  foot: string;
}) {
  return (
    <div className="metric">
      <p>{label}</p>
      <strong>{value}</strong>
      <small>{foot}</small>
    </div>
  );
}
function MissionList({
  missions,
  selected,
  select,
  onCreate,
}: {
  missions: Mission[];
  selected?: string;
  select: (m: Mission) => void;
  onCreate?: () => void;
}) {
  return missions.length ? (
    <div className="mission-list">
      {missions.map((m) => (
        <button
          className={selected === m.id ? "mission-row selected" : "mission-row"}
          key={m.id}
          onClick={() => select(m)}
        >
          <span className="route-symbol" aria-hidden="true">
            ↗
          </span>
          <span>
            <strong>{m.label}</strong>
            <small>
              {m.package_weight} kg · {m.package_kind} · {m.id.slice(0, 8)}
            </small>
          </span>
          <Badge state={m.state} />
        </button>
      ))}
    </div>
  ) : (
    <Empty
      action={onCreate ? { label: "New delivery", onClick: onCreate } : undefined}
    >
      No missions yet. Register a delivery to plan your first virtual flight.
    </Empty>
  );
}
function TelemetryChart({
  samples,
  title,
}: {
  samples: Sample[];
  title: string;
}) {
  if (!samples.length) return null;
  const points = samples
    .map((s, i) =>
      s.battery_quality === "unavailable"
        ? ""
        : `${i === 0 || samples[i - 1].battery_quality === "unavailable" ? "M" : "L"}${(i / Math.max(samples.length - 1, 1)) * 900},${160 - s.battery_percent * 1.4}`,
    )
    .join(" ");
  return (
    <figure className="chart">
      <figcaption>{title} · simulation samples</figcaption>
      <svg
        role="img"
        aria-label={`${title}: ${samples.length} samples, last battery ${samples.at(-1)?.battery_quality === "unavailable" ? "unavailable" : `${samples.at(-1)?.battery_percent}%`}`}
        viewBox="0 0 900 180"
        preserveAspectRatio="none"
      >
        <path
          d="M0 20h900M0 90h900M0 160h900"
          stroke="var(--onesa-divider)"
          fill="none"
        />
        <path
          d={points}
          fill="none"
          stroke="var(--onesa-accent)"
          strokeWidth="3"
        />
      </svg>
    </figure>
  );
}
function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    const previous = document.activeElement as HTMLElement | null;
    node?.showModal();
    return () => {
      node?.close();
      previous?.focus();
    };
  }, []);
  return (
    <dialog ref={dialog} onCancel={close} aria-labelledby="modal-title">
      <div className="modal-heading">
        <h2 id="modal-title">{title}</h2>
        <button className="quiet" aria-label="Close dialog" onClick={close}>
          ✕
        </button>
      </div>
      {children}
    </dialog>
  );
}
function Tracking({ token }: { token: string }) {
  const [data, setData] = useState<{
      state: string;
      delivered: boolean;
      progress_percent: number;
      expires?: number;
    } | null>(null),
    [error, setError] = useState<"expired" | "unavailable" | "">(""),
    [updated, setUpdated] = useState<Date | null>(null);
  useEffect(() => {
    document.title = "Delivery tracking · Onesa Drone";
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = () =>
      api<{
        state: string;
        delivered: boolean;
        progress_percent: number;
        expires?: number;
      }>("/tracking/" + encodeURIComponent(token))
        .then((d) => {
          if (stopped) return;
          setData(d);
          setError("");
          setUpdated(new Date());
        })
        .catch((e) => {
          if (stopped) return;
          // A missing link stays missing; anything else may recover.
          setError(e instanceof APIError && e.status === 404 ? "expired" : "unavailable");
        })
        .finally(() => {
          if (!stopped) timer = setTimeout(read, 10000);
        });
    void read();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [token]);
  const status = data ? trackingStatus(data.state, data.delivered) : "";
  return (
    <main className="tracking">
      <span className="wordmark">
        <BrandLockup />
      </span>
      <p className="eyebrow">PRIVATE DELIVERY TRACKING / SIMULATION</p>
      {error === "expired" ? (
        <>
          <h1>This tracking link isn't working.</h1>
          <div className="notice notice-info" role="status">
            <p>
              Tracking links last seven days. This one has expired or was
              copied incompletely. Ask the person who sent it for a new link.
            </p>
          </div>
        </>
      ) : (
        <>
          <h1>
            Follow your parcel's
            <br />
            virtual journey.
          </h1>
          {error === "unavailable" && (
            <div className="notice notice-error" role="alert">
              <p>
                We couldn't load the latest status. We'll try again in 10
                seconds.
              </p>
            </div>
          )}
          {data ? (
            <section className="tracking-status" aria-live="polite">
              <p className="tracking-state">{status}</p>
              <label>
                Delivery progress: {data.progress_percent}%
                <progress max="100" value={data.progress_percent} />
              </label>
              <p>
                {data.delivered
                  ? "The simulated delivery is confirmed."
                  : terminal.includes(data.state)
                    ? "This simulated delivery has ended."
                    : "Your simulated package is in the delivery workflow."}
              </p>
              <p className="fine">
                {updated &&
                  `Updated ${updated.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. This page refreshes every 10 seconds.`}
                {data.expires &&
                  ` The link works until ${new Date(data.expires * 1000).toLocaleDateString([], { day: "numeric", month: "long" })}.`}
              </p>
            </section>
          ) : (
            !error && <p role="status">Loading delivery status…</p>
          )}
        </>
      )}
      <p className="fine">
        Development simulation. This page does not track a physical aircraft or
        an operational delivery service.
      </p>
      <SiteFooter />
    </main>
  );
}
const subtitles: Record<string, string> = {
  Aircraft: "Build your illustrative fleet. See what's free.",
  "Fleet health": "Simulated batteries and readiness, checked before launch.",
  Maintenance: "Log every inspection. Keep the evidence close.",
  "Mission control": "Plan, authorize and follow each virtual delivery.",
  "Delivery management":
    "From package request to simulated drop-off.",
  "Route planning":
    "A clear line through the virtual sky.",
  "Flight plans": "Read plan files. Nothing here sends commands.",
  "Live telemetry":
    "Watch simulated flights unfold, then look back.",
  "3D simulator":
    "Replay any virtual flight in a 3D campus.",
  "Digital twins":
    "Each illustrative aircraft, mirrored in simulation.",
  Scenarios: "Rehearse what can go wrong.",
  "AI assistant": "Ask in plain words. It reads, never acts.",
  Analytics: "What your simulated missions add up to.",
  Cybersecurity: "Every boundary, audit record and incident, in plain sight.",
  "Infrastructure monitor":
    "Real service health, with its evidence limits.",
  Administration:
    "Decide who does what. Set units and language.",
};
createRoot(document.getElementById("root")!).render(
  location.pathname.startsWith("/track/") ? (
    <Tracking token={location.pathname.split("/")[2]} />
  ) : showProductOverview() ? (
    <ProductOverview />
  ) : (
    <App />
  ),
);
