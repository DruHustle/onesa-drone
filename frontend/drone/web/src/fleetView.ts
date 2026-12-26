// What each aircraft is doing, and what needs attention, from the latest snapshot.
// Pure functions only.
import type { Aircraft, Mission } from "./types";
import { flightStates } from "./missionFlow.ts";

const defaultReserve = 25;
const warningMargin = 5;

/** Parked with too little simulated battery to plan another round trip safely. */
export function lowReserve(aircraft: Aircraft, reservePercent = defaultReserve) {
  return (
    aircraft.battery !== null &&
    !aircraft.active_mission_id &&
    aircraft.status !== "decommissioned" &&
    aircraft.battery < reservePercent + warningMargin
  );
}

/** One state and one short line for the fleet list. */
export function aircraftActivity(
  aircraft: Aircraft,
  missions: Mission[],
  reservePercent?: number,
): { state: string; text: string; mission?: Mission } {
  const mission = missions.find((item) => item.id === aircraft.active_mission_id);
  if (mission) {
    const progress = mission.last_telemetry.progress_percent;
    const flying = (flightStates as readonly string[]).includes(mission.state);
    return {
      state: flying || mission.state === "paused" ? mission.state : "reserved",
      text:
        progress === undefined ? mission.label : `${mission.label} · ${progress}%`,
      mission,
    };
  }
  if (aircraft.active_mission_id)
    return { state: "reserved", text: "Assigned to a delivery" };
  if (lowReserve(aircraft, reservePercent))
    return { state: "low reserve", text: "Recharge before the next flight" };
  return {
    state: aircraft.status,
    text:
      aircraft.category === "fixed-wing"
        ? "Fixed wing · viewer only"
        : aircraft.category === "vtol"
          ? "VTOL"
          : "Multirotor",
  };
}

export type FleetAlert = { id: string; text: string; mission?: Mission };

/** Held simulations first, then aircraft that cannot take another flight. */
export function fleetAlerts(
  aircraft: Aircraft[],
  missions: Mission[],
  reservePercent = defaultReserve,
): FleetAlert[] {
  return [
    ...missions
      .filter((mission) => mission.state === "paused")
      .map((mission) => ({
        id: mission.id,
        text: `${mission.label} is holding for an operator decision.`,
        mission,
      })),
    ...aircraft
      .filter((item) => lowReserve(item, reservePercent))
      .map((item) => ({
        id: item.id,
        text: `${item.name} is at ${Math.round(item.battery!)}%, too low for the ${reservePercent}% reserve.`,
      })),
  ];
}
