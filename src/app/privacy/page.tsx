import type { Metadata } from "next";
import { PageMain } from "@/components/container";
import { PageHeader } from "@/components/page-header";

/** The owner supplies these when they approve the text. `tests/privacy.test.tsx` fails until then. */
const controller = "[TO BE SUPPLIED: who runs this site]";
const contact = "[TO BE SUPPLIED: contact address]";
const updated = "[TO BE SUPPLIED: date approved]";

export const metadata: Metadata = { title: "Privacy" };

export default function PrivacyPage() {
  return (
    <PageMain>
      <PageHeader title="Privacy" />
      <div className="mt-6 max-w-copy space-y-7 leading-relaxed [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_p+p]:mt-2 [&_ul+p]:mt-3 [&_ul]:mt-2 [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-5">
        <section>
          <h2>Who we are</h2>
          <p>{controller} runs this site and decides how your data is used.</p>
          <p>Contact: {contact}</p>
          <p>Updated: {updated}</p>
        </section>
        <section>
          <h2>Without an account</h2>
          <p>
            You can use the maps, readings and comparisons without an account. We don’t use
            advertising or analytics tools.
          </p>
        </section>
        <section>
          <h2>With an account</h2>
          <p>Clerk runs our accounts. It holds:</p>
          <ul>
            <li>your email address and password</li>
            <li>your name, if you give it</li>
          </ul>
          <p>Our own database holds:</p>
          <ul>
            <li>the measurements you follow, and earlier versions of that list</li>
            <li>your collection requests, when you made them and the decision</li>
            <li>your saved views: their names, map positions, stations and dates</li>
          </ul>
          <p>
            It doesn’t hold your email address or name. It labels your records with a code made from
            your Clerk account ID. Anyone who has that ID can work out the code, so the records
            aren’t anonymous.
          </p>
          <p>
            When you request a collection, we ask Clerk whether your email address is verified.
            Reviewers see the station requested, not who asked.
          </p>
        </section>
        <section>
          <h2>Places you save</h2>
          <p>
            Saved places can suggest where you paddle, and saved dates can suggest when. This
            includes follows, requests, favourites and saved views. Avoid view names that identify
            you or other people.
          </p>
          <p>We don’t ask your device for its location.</p>
        </section>
        <section>
          <h2>On your device</h2>
          <p>
            Without an account, favourites and saved views are kept in your browser. They aren’t
            copied to your account when you sign in. Your My Rivers sort order is kept there too.
            Clearing this site’s data in your browser removes them.
          </p>
          <p>
            We don’t save comparisons unless you save a view. The page address holds the
            measurements, dates and map position you are looking at. Our server receives them, and
            so does anyone you send the link to. It also receives the station IDs of your favourites
            when it loads their readings.
          </p>
        </section>
        <section>
          <h2>Services that receive data</h2>
          <ul>
            <li>
              <strong>Vercel</strong> hosts the site. It handles each request, including your IP
              address, browser type and the page address.
            </li>
            <li>
              <strong>Amazon Web Services</strong> holds our database in Ireland.
            </li>
            <li>
              <strong>Clerk</strong> handles sign-up, sign-in and accounts. It also checks browsers
              to block fake sign-ups. It may receive your IP address and details of your device. It
              may process data outside the UK. See{" "}
              <a className="link" href="https://clerk.com/legal/privacy">
                Clerk’s privacy policy
              </a>
              .
            </li>
            <li>
              <strong>OpenFreeMap</strong> supplies the map. Your browser contacts it directly, so
              it receives your IP address and the area you view. See{" "}
              <a className="link" href="https://openfreemap.org/privacy/">
                OpenFreeMap’s privacy policy
              </a>
              .
            </li>
          </ul>
        </section>
        <section>
          <h2>Cookies and browser storage</h2>
          <p>
            We set no cookies of our own. Clerk sets cookies and browser storage when you open
            sign-in or have an account. They keep you signed in, show whether you are signed in and
            help to block fake sign-ups. Some last more than a year unless you clear them.
          </p>
          <p>If you browse without signing in, the site doesn’t load Clerk.</p>
        </section>
        <section>
          <h2>Server logs</h2>
          <p>
            Our own error logs don’t record your account, the page address or what you searched for.
            Logs for the account service are deleted after 14 days. Logs for the readings service
            are deleted after 30 days. Vercel keeps its own request logs.
          </p>
        </section>
        <section>
          <h2>Deleting your account</h2>
          <p>
            Sign in, open{" "}
            <a className="link" href="/account">
              My measurements
            </a>{" "}
            and choose Delete account. You may need to confirm it’s you.
          </p>
          <ul>
            <li>Your follows, saved views and Clerk account are deleted.</li>
            <li>
              Your requests stay, because other people may have joined them. They no longer link to
              you.
            </li>
            <li>Empty records labelled with your code stay.</li>
            <li>If you reviewed requests, your code stays with each decision.</li>
            <li>Our database backups can hold the deleted data for up to 35 days.</li>
          </ul>
          <p>Favourites and views on your device stay until you remove them.</p>
          <p>
            If you keep your account, your follows, requests and saved views don’t expire. When you
            unfollow a measurement, the earlier list stays on record until you delete your account.
          </p>
        </section>
      </div>
    </PageMain>
  );
}
