import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import AboutPage from "@/app/about/page";
import { SiteFooter } from "@/components/site-footer";

it("keeps About destinations stable and links the footer to the relevant sections", () => {
  render(
    <>
      <AboutPage />
      <SiteFooter />
    </>,
  );
  for (const id of [
    "sources",
    "coverage",
    "readings",
    "catchments",
    "rainfall",
    "comparison",
    "offsets",
    "safety",
  ]) {
    const heading = document.getElementById(id);
    expect(heading).toHaveRole("heading");
    expect(heading?.parentElement?.querySelector("p")).toBeVisible();
  }
  const footer = within(screen.getByRole("contentinfo"));
  for (const [name, id] of [
    ["Data sources", "sources"],
    ["Data coverage", "coverage"],
    ["Safety", "safety"],
  ]) {
    expect(footer.getByRole("link", { name })).toHaveAttribute("href", "/about#" + id);
  }
  expect(screen.getByText(/Overview boundaries are unavailable/)).toBeVisible();
  expect(screen.getByText(/Similar shapes/)).toHaveTextContent("navigability");
  expect(screen.getByText(/official warnings/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Open Government Licence v3.0" })).toHaveAttribute(
    "href",
    "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
  );
});
