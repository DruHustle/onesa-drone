// Real console screens captured on the synthetic browser fixture (no customer data), served
// from public/overview as light and dark WebP pairs. The dark pair follows prefers-color-scheme.
const sizes = {
  hero: [1200, 750],
  fleet: [720, 450],
  route: [720, 450],
  simulation: [720, 450],
  telemetry: [720, 450],
} as const;

export type ProductShotName = keyof typeof sizes;

export default function ProductShot({
  name,
  alt,
  eager = false,
  className,
}: {
  name: ProductShotName;
  alt: string;
  eager?: boolean;
  className?: string;
}) {
  const [width, height] = sizes[name];
  return (
    <picture className={className}>
      <source srcSet={`/overview/${name}-dark.webp`} media="(prefers-color-scheme: dark)" />
      <img
        src={`/overview/${name}-light.webp`}
        alt={alt}
        width={width}
        height={height}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
      />
    </picture>
  );
}
