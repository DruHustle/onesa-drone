// The first view of Onesa Drone: one picture, one line, one action. The picture is AI-generated
// for Onesa: it looks like a photograph but shows no real place, flight or aircraft. It always
// sits on a dark ink, so the copy keeps its contrast in both colour schemes.
import BrandLockup from "./BrandLockup";
import { demoPath } from "./demoPage";

export const openingAlt =
  "Illustration: a simulated delivery drone carrying a white box above woods and a river at sunrise.";

export function OpeningArt({ className = "opening-art", alt = openingAlt }: { className?: string; alt?: string }) {
  return (
    <picture className={className}>
      <source media="(orientation: portrait) and (max-width: 63.99rem)" srcSet="/opening/drone-portrait-1024.webp" width={1024} height={1536} />
      <img
        src="/opening/drone-wide-1536.webp"
        srcSet="/opening/drone-wide-1024.webp 1024w, /opening/drone-wide-1536.webp 1536w"
        sizes="(min-aspect-ratio: 3/2) 100vw, 150vh"
        alt={alt}
        width={1536}
        height={1024}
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
