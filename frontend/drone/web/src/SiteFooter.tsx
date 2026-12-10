// Help and legal links shared by every Drone page. Onesa's public site hosts them.
export const siteLinks = [
  { label: "Help & contact", href: "https://onesa.eu/en/contact" },
  { label: "Privacy", href: "https://onesa.eu/en/privacy" },
  { label: "Imprint", href: "https://onesa.eu/en/impressum" },
  { label: "Accessibility", href: "https://onesa.eu/en/accessibility" },
] as const;

export default function SiteFooter({ className = "" }: { className?: string }) {
  return (
    <nav className={`site-links ${className}`.trim()} aria-label="Help and legal">
      <ul>
        {siteLinks.map((link) => (
          <li key={link.href}>
            <a href={link.href}>{link.label}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
