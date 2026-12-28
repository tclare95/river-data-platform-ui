import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import PrivacyPage from "@/app/privacy/page";
import { SiteFooter } from "@/components/site-footer";

// Fails on purpose until the owner supplies the three details and approves the text. Don't skip it.
it("names who runs the site, a contact and an approval date before release", () => {
  render(<PrivacyPage />);
  expect(document.body.textContent).not.toMatch(/\[|TO BE SUPPLIED/);
});

it("is linked from the footer", () => {
  render(<SiteFooter />);
  expect(
    within(screen.getByRole("contentinfo")).getByRole("link", { name: "Privacy" }),
  ).toHaveAttribute("href", "/privacy");
});
