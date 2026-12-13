// Plain-language mission lifecycle, next steps and command feedback.
// Pure functions only: no network, storage or DOM access.

export const lifecycleSteps = [
  { id: "requested", label: "Requested" },
  { id: "planned", label: "Planned" },
  { id: "validated", label: "Preflight passed" },
  { id: "authorized", label: "Authorized" },
  { id: "flight", label: "In flight" },
  { id: "finished", label: "Finished" },
] as const;

export type LifecycleStep = (typeof lifecycleSteps)[number]["id"];

export const flightStates = [
  "taking_off",
  "outbound",
  "delivering",
  "returning",
  "landing",
] as const;
export const terminalStates = ["completed", "cancelled", "aborted"] as const;

export function lifecycleStep(state: string): LifecycleStep {
  if ((terminalStates as readonly string[]).includes(state)) return "finished";
  if ((flightStates as readonly string[]).includes(state) || state === "paused")
    return "flight";
  if (state === "planned" || state === "validated" || state === "authorized")
    return state;
  return "requested";
}

/** Each step's progress relative to the mission's current state. */
export function lifecycleProgress(state: string) {
  const current = lifecycleSteps.findIndex(
    (step) => step.id === lifecycleStep(state),
  );
  return lifecycleSteps.map((step, index) => ({
    ...step,
    status:
      index < current || (index === current && step.id === "finished")
        ? ("done" as const)
        : index === current
          ? ("current" as const)
          : ("upcoming" as const),
  }));
}

/** One sentence that tells the operator what happens next. */
export function nextStep(
  mission: {
    state: string;
    delivered?: boolean;
    authorized_until?: number | null;
  },
  canOperate: boolean,
  formatTime: (epochSeconds: number) => string = (value) =>
    new Date(value * 1000).toLocaleTimeString(),
): string {
  const viewer = canOperate ? "" : " An operator can take this step.";
  switch (mission.state) {
    case "requested":
      return "Next: choose a route, then plan and assign an aircraft." + viewer;
    case "planned":
      return "Next: validate preflight. It checks payload, route, geofence and battery reserve." + viewer;
    case "validated":
      return "Next: authorize the simulation. Authorization lasts five minutes." + viewer;
    case "authorized":
      return (
        (mission.authorized_until
          ? `Next: launch before ${formatTime(mission.authorized_until)}, when authorization expires.`
          : "Next: launch the simulation.") +
        " Safety checks run again at launch." +
        viewer
      );
    case "paused":
      return "The simulation is holding. Review the events, then recover to virtual home." + viewer;
    case "completed":
      return mission.delivered
        ? "Delivered and returned to virtual home. Replay the flight or open Analytics."
        : "Returned to virtual home without a delivery. Review the events below.";
    case "cancelled":
      return "Cancelled. Create a new delivery to try again.";
    case "aborted":
      return "Aborted and returned to virtual home. Review the events below.";
    default:
      if ((flightStates as readonly string[]).includes(mission.state))
        return "In simulated flight. Follow it in the 3D view and telemetry. Abort returns it to virtual home.";
      return "Review the mission details.";
  }
}

const actionLabels: Record<string, string> = {
  plan: "Plan and assign",
  validate: "Preflight validation",
  authorize: "Simulation authorization",
  launch: "Simulation launch",
  recover: "Recovery to virtual home",
  replan: "Release for replanning",
  reschedule: "Reschedule by 5 minutes",
  cancel: "Cancellation",
  abort: "Abort to virtual home",
  inspect: "Inspection record",
  charge: "Recharge",
  decommission: "Decommission",
  restore: "Restore",
};

export function actionLabel(action: string) {
  return actionLabels[action] || action.replaceAll("_", " ");
}

export type CommandTone = "pending" | "success" | "error";
export type CommandFeedback = { tone: CommandTone; text: string };

/** Operator-facing text for each stage of a simulator command. */
export function commandFeedback(
  stage: "pending" | "done" | "failed" | "timeout" | "unknown",
  action: string,
  subject: string,
  detail = "",
): CommandFeedback {
  const what = `${actionLabel(action)} · ${subject}`;
  const reason = detail ? ` ${detail.replace(/\.?$/, ".")}` : "";
  switch (stage) {
    case "pending":
      return { tone: "pending", text: `Pending: ${what}. Waiting for the simulator…` };
    case "done":
      return { tone: "success", text: `Done: ${what}. The simulator confirmed it.` };
    case "failed":
      return { tone: "error", text: `Failed: ${what}.${reason}` };
    case "timeout":
      return {
        tone: "error",
        text: `Timed out: ${what}.${reason || " Check the latest state before sending another command."}`,
      };
    default:
      return {
        tone: "error",
        text: `Acknowledgement unavailable: ${what}. Check the latest state before sending another command.`,
      };
  }
}

/** A confirmation is required only for actions that cannot be undone. */
export function needsConfirmation(action: string) {
  return action === "cancel";
}
