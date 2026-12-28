import { AccountNav } from "./community";
import Link from "next/link";
import { Container } from "./container";
import { NavLink } from "./nav-link";

export const navigation = [
  { href: "/", label: "Explore" },
  { href: "/my-rivers", label: "My Rivers" },
  { href: "/compare", label: "Compare" },
  { href: "/about", label: "About" },
] as const;

export function SiteHeader() {
  return (
    <header className="border-b border-line bg-surface">
      <a
        href="#main"
        className="sr-only rounded-md bg-surface px-3 py-2 text-sm font-medium text-accent shadow-md ring-1 ring-line focus:not-sr-only focus:fixed focus:left-4 focus:top-2 focus:z-50"
      >
        Skip to content
      </a>
      <Container className="flex min-h-16 flex-wrap items-center justify-between gap-x-4 py-2 sm:gap-x-1">
        <Link
          href="/"
          className="flex min-h-10 items-center gap-2.5 rounded-md font-semibold tracking-tight"
        >
          <RiverMark />
          <span className="text-sm whitespace-nowrap sm:text-base">River Data Platform</span>
        </Link>
        {/* On a phone, the account controls sit beside the name so that the links fit on one row. */}
        <nav aria-label="Main" className="contents">
          <ul className="order-last flex w-full flex-wrap items-center gap-1 sm:order-none sm:ml-auto sm:w-auto">
            {navigation.map((item) => (
              <li key={item.href}>
                <NavLink href={item.href}>{item.label}</NavLink>
              </li>
            ))}
          </ul>
          <AccountNav />
        </nav>
      </Container>
    </header>
  );
}

function RiverMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-6 shrink-0 text-accent"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <path d="M3 8c3-2.5 6 2.5 9 0s6 2.5 9 0" />
      <path d="M3 13c3-2.5 6 2.5 9 0s6 2.5 9 0" opacity="0.6" />
      <path d="M3 18c3-2.5 6 2.5 9 0s6 2.5 9 0" opacity="0.3" />
    </svg>
  );
}
