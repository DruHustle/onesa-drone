import MobileDownloads from "./MobileDownloads";
import SiteFooter from "./SiteFooter";
import Opening from "./Opening";
import ProductShot, { type ProductShotName } from "./ProductShot";
import { featureViews } from "./productEntry";
import { demoPath } from "./demoPage";

const features = [
  {
    id: "fleet",
    title: "Fleet",
    description: "Know which simulated aircraft is ready.",
    image: "fleet",
    alt: "Illustrative aircraft registry: two simulated multirotors marked available, with battery and payload.",
    example: "Demo aircraft D-14 is at 21% battery, below the 25% reserve. The dashboard asks for a recharge, and no delivery can be planned with it until then.",
  },
  {
    id: "route",
    title: "Route planning",
    description: "Test illustrative routes against your limits.",
    image: "route",
    alt: "A simulated delivery in flight, with its lifecycle, round-trip distance, duration and energy reserve.",
    example: "A sample delivery gets no route, because the flight there and back would leave too little simulated battery.",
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
    example: "A sample replay shows the moment the simulated link to an aircraft is lost. Every reading carries the time it was recorded.",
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
      <Opening registration={droneRegistration + "&audience=user"} />
      <div className="overview-body">
      <section aria-labelledby="drone-features">
        <div className="overview-heading">
          <h2 id="drone-features">From first plan to final landing</h2>
          <p>Real screens from the console, filled with synthetic data.</p>
        </div>
        <figure className="hero-shot">
          <ProductShot
            name="hero"
            alt="Onesa Drone dashboard on synthetic data: one virtual flight in progress above the illustrative 3D campus."
          />
        </figure>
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
              <a href={`${demoPath}?view=${feature.id}`}>Open {feature.title} in the demo</a>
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
      </div>
    </main>
  );
}
