// Plain-language console text and report formatting. Pure functions only.
import type { StreamStatus } from "./operationsStream.ts";

const connectionLabels: Record<StreamStatus, string> = {
  connecting: "Connecting…",
  receiving: "Live",
  "updates delayed": "Updates delayed",
  reconnecting: "Reconnecting…",
  "storage unavailable": "Storage unavailable",
  "account service unavailable": "Account service unavailable",
  "updates unavailable": "Updates unavailable",
};

export function connectionLabel(status: StreamStatus): string {
  return connectionLabels[status] ?? status;
}

const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? "" : String(value);
  // Neutralise spreadsheet formulas and quote every cell.
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
};

/** The same fields as the JSON report, as a spreadsheet-ready CSV. */
export function missionReportCsv(
  missions: { id: string; state: string; scenario: string; delivered: boolean }[],
): string {
  const rows = [
    ["mission_id", "state", "scenario", "delivered"],
    ...missions.map((m) => [m.id, m.state, m.scenario, m.delivered ? "yes" : "no"]),
  ];
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

const trackingLabels: Record<string, string> = {
  requested: "Request received",
  planned: "Being prepared",
  validated: "Being prepared",
  authorized: "Ready for take-off",
  taking_off: "Taking off",
  outbound: "On the way",
  delivering: "Arriving now",
  paused: "Briefly on hold",
  cancelled: "Cancelled by the sender",
  aborted: "Stopped before delivery",
};

/** Recipient-facing status for the private tracking page. */
export function trackingStatus(state: string, delivered: boolean): string {
  if (delivered) return "Delivered";
  if (state === "returning" || state === "landing" || state === "completed")
    return "Not delivered";
  return trackingLabels[state] ?? "In progress";
}
