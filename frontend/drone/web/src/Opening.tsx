// The first view of Onesa Drone: one original illustration, one line, one action. The artwork
// is rendered by Onesa (no photograph, no real aircraft) and always sits on a dark ink, so the
// copy keeps its contrast in both colour schemes.
import BrandLockup from "./BrandLockup";
import { demoPath } from "./demoPage";

export const openingAlt =
  "Illustration of a simulated Onesa drone carrying a parcel above a city at dusk, its planned route leading to a lit rooftop landing pad.";

export function OpeningArt({ className = "opening-art", alt = openingAlt }: { className?: string; alt?: string }) {
  return (
    <picture className={className}>
      <source media="(max-width: 47.99rem)" srcSet="/opening/drone-portrait.webp" width={1080} height={1350} />
      <img
        src="/opening/drone-1440.webp"
        srcSet="/opening/drone-1440.webp 1440w, /opening/drone-2200.webp 2200w"
        sizes="100vw"
        alt={alt}
        width={2200}
        height={1376}
        fetchPriority="high"
        decoding="async"
      />
    </picture>
  );
}

export default function Opening({ registration }: { registration: string }) {
  return (
    <header className="opening">
      <OpeningArt />
      <div className="opening-bar">
        <BrandLockup />
        <nav aria-label="Onesa Drone account">
          <a className="opening-inside" href="#drone-features">See inside</a>
          <a className="opening-sign-in" href="/console">Sign in</a>
        </nav>
      </div>
      <div className="opening-copy">
        <h1>Where deliveries learn to fly.</h1>
        <p>Plan, rehearse and replay every delivery in a virtual sky.</p>
        <nav aria-label="Get started">
          <a className="opening-primary" href={demoPath}>Explore the demo</a>
          <a className="opening-secondary" href={registration}>Create an Onesa account</a>
        </nav>
        <small>No account needed for the demo. Simulation only. No real aircraft is controlled.</small>
      </div>
    </header>
  );
}
