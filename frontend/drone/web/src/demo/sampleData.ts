// Invented sample data for the public demo. No customer, person, address or real
// aircraft is behind any of it. Times are offsets from the moment the page opens.
import type { Aircraft, Point } from "../types";

const minute = 60;
export const home: Point = { lat: 52.52, lon: 13.405 };

const reference = {
  manufacturer: "Onesa simulation reference",
  firmware: "sim-1.0",
  connectivity: "simulated",
  status: "available",
  active_mission_id: null,
  revision: 1,
} as const;

/** `inspected` is how many hours ago the last sample inspection was recorded. */
export const fleet: (Omit<Aircraft, "maintenance"> & { inspected?: number })[] = [
  { ...reference, id: "demo-sim-01", name: "SIM-01 Kestrel", model: "Campus delivery reference", category: "multirotor", battery: 100, capacity: 4, endurance: 35, inspected: 20 },
  { ...reference, id: "demo-sim-02", name: "SIM-02 Swift", model: "Campus delivery reference", category: "multirotor", battery: 93, capacity: 4, endurance: 35, inspected: 26 },
  { ...reference, id: "demo-sim-03", name: "SIM-03 Heron", model: "Heavy lift reference", category: "vtol", battery: 82, capacity: 8, endurance: 55, inspected: 52 },
  { ...reference, id: "demo-sim-04", name: "SIM-04 Tern", model: "Long range reference", category: "fixed-wing", battery: 100, capacity: 5, endurance: 60 },
];

export type SampleDelivery = {
  label: string;
  weight: number;
  kind: string;
  /** Metres east and north of virtual home. */
  to: [number, number];
  aircraft?: string;
  scenario?: string;
};
type SampleRequest = SampleDelivery & {
  minutesAgo: number;
  /** Seconds from now until the earliest launch, for a scheduled delivery. */
  startsIn?: number;
};

/** Flown through the simulator before the page shows, so every replay is complete. */
export const finished: SampleRequest[] = [
  { minutesAgo: 164, label: "Prototype casing to Test Hall", weight: 5.4, kind: "fragile", to: [-430, 310], aircraft: "demo-sim-03" },
  { minutesAgo: 97, label: "Library returns to Annex B", weight: 2.1, kind: "standard", to: [390, -340], aircraft: "demo-sim-01" },
  { minutesAgo: 46, label: "Sensor pack to Boathouse", weight: 3.2, kind: "fragile", to: [-520, -380], aircraft: "demo-sim-03", scenario: "low_battery" },
  { minutesAgo: 18, label: "Calibration kit to North Lab", weight: 1.6, kind: "standard", to: [160, 590], aircraft: "demo-sim-02" },
];

/** Waiting for the visitor: plan, check, authorize and launch any of these. */
export const waiting: SampleRequest[] = [
  { minutesAgo: 14, label: "Spare rotors to Workshop 4", weight: 6.2, kind: "standard", to: [-360, 420] },
  { minutesAgo: 9, label: "Post run to Gatehouse", weight: 0.8, kind: "standard", to: [470, -210], startsIn: 45 * minute },
  { minutesAgo: 5, label: "First-aid restock to Sports Hall", weight: 1.4, kind: "medical", to: [406, 334] },
];

/** One of these is always in the air; the next starts shortly after a landing. */
export const rota: (SampleDelivery & { aircraft: string })[] = [
  { label: "Lab samples to Rooftop 7", weight: 1.2, kind: "medical", to: [430, 360], aircraft: "demo-sim-01" },
  { label: "Replacement filters to Greenhouse", weight: 2.4, kind: "standard", to: [-450, 280], aircraft: "demo-sim-02" },
  { label: "Exhibition model to Gallery", weight: 1.9, kind: "fragile", to: [340, -430], aircraft: "demo-sim-01" },
  { label: "Tool pouch to Harbour Depot", weight: 3.1, kind: "standard", to: [-380, -400], aircraft: "demo-sim-02" },
];

/** The first sample flight was launched this long before the page opened. */
export const airborneSeconds = 34;
export const pauseBetweenFlights = 8;

export const scenarios = [
  { id: "nominal", name: "Campus delivery", description: "A normal flight: take-off, delivery and return to virtual home." },
  { id: "low_battery", name: "Low battery", description: "The safety supervisor orders a return partway through the flight before the reserve is reached." },
  { id: "communication_loss", name: "Communication loss", description: "The link drops and the failsafe returns the aircraft without delivering." },
  { id: "gps_degradation", name: "GPS degradation", description: "The aircraft holds in place until an operator authorizes recovery." },
  { id: "weather", name: "Weather front", description: "An illustrative wind advisory triggers a return to virtual home." },
  { id: "obstruction", name: "Route obstruction", description: "The aircraft holds so the operator can inspect the route before recovery." },
  { id: "aircraft_fault", name: "Aircraft fault", description: "The aircraft holds and records inspection evidence for maintenance." },
];
