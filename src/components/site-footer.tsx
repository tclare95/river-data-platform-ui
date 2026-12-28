import { Container } from "./container";

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <Container className="flex flex-wrap gap-x-5 gap-y-2 py-4 text-sm text-ink-muted">
        <a className="link" href="/about#sources">
          Data sources
        </a>
        <a className="link" href="/about#coverage">
          Data coverage
        </a>
        <a className="link" href="/about#safety">
          Safety
        </a>
        <a className="link" href="/privacy">
          Privacy
        </a>
      </Container>
    </footer>
  );
}
