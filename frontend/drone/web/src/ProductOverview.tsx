import MobileDownloads from "./MobileDownloads";
import SiteFooter from "./SiteFooter";
import BrandLockup from "./BrandLockup";
import ProductShot, { type ProductShotName } from "./ProductShot";
import { featureViews } from "./productEntry";

const features = [
  {
    id: "fleet",
    title: "Fleet",
    description: "Know which simulated aircraft is ready.",
    image: "fleet",
    alt: "Illustrative aircraft registry: two simulated multirotors marked available, with battery and payload.",
    example: "Demo aircraft D-14 is waiting for a battery inspection. The fleet view shows its maintenance status before it can be assigned.",
  },
  {
    id: "route",
    title: "Route planning",
    description: "Test illustrative routes against your limits.",
    image: "route",
    alt: "A simulated delivery in flight, with its lifecycle, round-trip distance, duration and energy reserve.",
    example: "A sample route is flagged for review because it reaches the destination with too little simulated battery reserve.",
  },
  {
    id: "simulation",
    title: "3D simulator",
    description: "Watch every simulated flight unfold.",
    image: "simulation",
    alt: "3D virtual campus with an illustrative aircraft flying outbound along its planned route.",
    example: "A training mission stops before delivery and records a synthetic cancellation for the operator to review.",
  },
  {
    id: "telemetry",
    title: "Telemetry and replay",
    description: "Replay any simulated flight, moment by moment.",
    image: "telemetry",
    alt: "Simulation telemetry mid-flight: 60 m altitude, 10 m/s, 96.6% battery and payload aboard, with replay controls.",
    example: "A sample replay shows where an aircraft stopped reporting and keeps the last known reading labelled with its timestamp.",
  },
] as const satisfies ReadonlyArray<{
  id: keyof typeof featureViews;
  title: string;
  description: string;
  image: ProductShotName;
  alt: string;
  example: string;
}>;

export const droneRegistration =
  "https://account.onesa.eu/register?product=drone&platform=web";

export default function ProductOverview() {
  return (
    <main className="drone-overview">
      <header className="drone-overview-hero">
        <div className="hero-copy">
          <span className="wordmark">
            <BrandLockup />
          </span>
          <p className="eyebrow">AERIAL LOGISTICS · SIMULATION ONLY</p>
          <h1>Where deliveries learn to fly.</h1>
          <p>Plan, rehearse and replay every delivery.</p>
          <nav aria-label="Onesa Drone account">
            <a className="overview-action overview-primary" href="/console">Sign in</a>
            <a className="overview-action" href={droneRegistration + "&audience=user"}>Create an Onesa account</a>
          </nav>
        </div>
        <figure className="hero-shot">
          <ProductShot
            name="hero"
            eager
            alt="Onesa Drone dashboard on synthetic data: one virtual flight in progress above the illustrative 3D campus."
          />
          <figcaption>Flight, routes and telemetry in this product are simulated.</figcaption>
        </figure>
        <div className="login-orbit" aria-hidden="true">
          ✧
        </div>
      </header>
      <section aria-labelledby="drone-features">
        <h2 id="drone-features">From first plan to final landing</h2>
        <ul className="drone-overview-features">
          {features.map(feature => (
            <li key={feature.id}>
              <ProductShot name={feature.image} alt={feature.alt} />
              <h3>{feature.title}</h3>
              <p>{feature.description}</p>
              <details>
                <summary>Synthetic example</summary>
                <p>{feature.example}</p>
              </details>
              <a href={`/console?view=${feature.id}`}>Open {feature.title}</a>
            </li>
          ))}
        </ul>
      </section>
      <MobileDownloads />
      <p className="fine">
        Aircraft performance and environments are illustrative. This software does not
        authorize physical flight.
      </p>
      <SiteFooter />
    </main>
  );
}
