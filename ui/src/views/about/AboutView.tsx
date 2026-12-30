/**
 * About: what a visitor can find out here, how to use each part, and how the
 * figures are made. Counts and dates come from the API, so the page stays true
 * as the data grows.
 */

import type { ReactNode } from "react";
import { useCoverage } from "../../core/queries";
import { useStore } from "../../core/store";
import { defaultViewState, type ViewState } from "../../core/viewstate";
import { formatInt, formatMonth } from "../../ui/format";
import "./about.css";
import { Skyline } from "./Skyline";

const AI_WALLET_URL = "https://chromewebstore.google.com/detail/ai-wallet/gkmgamdkmlidbjfmheeghkcjdofdafge";

interface Dataset {
  row_count: number;
  date_from: string | null;
  date_to: string | null;
}

export interface Coverage {
  datasets?: { sale_transactions?: Dataset; rent_contracts?: Dataset };
  geo_coverage?: {
    areas_total: number;
    areas_with_boundary: number;
    projects_total: number;
    projects_with_location: number;
  };
  sources?: { code: string; is_government: boolean }[];
  last_successful_etl_run?: { finished_at: string | null } | null;
}

/** A link into the app that opens a view already set up to answer the question. */
function OpenLink({ to, children }: { to: (fresh: ViewState) => ViewState; children: ReactNode }) {
  const dispatch = useStore((s) => s.dispatch);
  return (
    <button
      type="button"
      className="about-link"
      onClick={() => dispatch({ type: "replace", state: to(defaultViewState()) })}
    >
      {children}
    </button>
  );
}

const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Asia/Dubai",
});

function years(d: Dataset | undefined): string {
  if (!d?.date_from) return "";
  return `since ${d.date_from.slice(0, 4)}`;
}

export function AboutView() {
  const coverage = useCoverage().data as Coverage | undefined;
  const sales = coverage?.datasets?.sale_transactions;
  const rents = coverage?.datasets?.rent_contracts;
  const geo = coverage?.geo_coverage;
  const updated = coverage?.last_successful_etl_run?.finished_at;

  return (
    <article className="about">
      <header className="about-head">
        <h1>What Dubai property really sells and rents for</h1>
        <p>
          Dubai Estate turns the land department's public records into prices, rents and yields for every part of the
          city. It is open to everyone, with no account.
        </p>
      </header>

      <Skyline />

      <section>
        <h2>What you can find out</h2>
        <dl className="about-list">
          <div>
            <dt>What do homes cost in an area?</dt>
            <dd>
              The map colours every area by its middle price per m².{" "}
              <OpenLink to={(s) => s}>Open the price map</OpenLink>
            </dd>
          </div>
          <div>
            <dt>Where is rent high compared with the price?</dt>
            <dd>
              Yield is a year's rent as a share of the price.{" "}
              <OpenLink to={(s) => ({ ...s, map: { ...s.map, semantics: "yield" } })}>Open the yield map</OpenLink>
            </dd>
          </div>
          <div>
            <dt>Is a place getting more expensive?</dt>
            <dd>
              Follow one area or project through the years, or put several on the same chart.{" "}
              <OpenLink to={(s) => ({ ...s, view: "dashboard" })}>Compare places</OpenLink>
            </dd>
          </div>
          <div>
            <dt>What did a similar home actually sell for?</dt>
            <dd>
              Look up single sales by area, project, building, size and price.{" "}
              <OpenLink
                to={(s) => ({
                  ...s,
                  view: "listing",
                  listing: { ...s.listing, filters: { ...s.listing.filters, txn_group: "Sales", usage: "Residential" } },
                })}
              >
                Browse home sales
              </OpenLink>
            </dd>
          </div>
        </dl>
      </section>

      <section>
        <h2>How to use it</h2>
        <dl className="about-list">
          <div>
            <dt>Map</dt>
            <dd>
              Choose Price, Rent or Yield, and the colours follow: darker is higher, grey has no records. Select a place
              for its figures, then go on to its history or its records. Drag to move, scroll to zoom, and drag with the
              right button to turn and tilt.
            </dd>
          </div>
          <div>
            <dt>Compare</dt>
            <dd>
              Add up to eight areas or projects. Point at the chart to read a month, or open the table underneath it. A
              gap in a line means nothing was registered that month.
            </dd>
          </div>
          <div>
            <dt>Records</dt>
            <dd>
              The deals and leases themselves. Filter them, choose which columns to see, and select a heading to sort the
              page.
            </dd>
          </div>
          <div>
            <dt>Ask</dt>
            <dd>
              The button in the corner opens an assistant that answers in plain words and can set up the map or a chart
              for you. It runs on an AI account of your own; the next section shows how to connect it.
            </dd>
          </div>
          <div>
            <dt>Everywhere</dt>
            <dd>
              The arrows at the top undo and redo any change, including the assistant's. The address in your browser
              always describes what you see, so copy it to share a view.
            </dd>
          </div>
        </dl>
      </section>

      <section>
        <h2>Connect your own AI assistant</h2>
        <p>
          The assistant answers with your own AI account, such as ChatGPT or Claude. AI Wallet, a free browser extension
          made by TensorPass, keeps that account in your browser and lets this site use it once you agree. We never see
          your password or your keys.
        </p>
        <p>
          <a className="btn primary about-install" href={AI_WALLET_URL} target="_blank" rel="noreferrer">
            Install AI Wallet for Chrome
          </a>
        </p>
        <ol className="about-steps">
          <li>
            <strong>Install AI Wallet</strong> from the Chrome Web Store and choose a password for it.
          </li>
          <li>
            <strong>Add your AI account</strong> in the wallet and sign in to it.
          </li>
          <li>
            <strong>Come back here and reload the page.</strong> Select the round button in the bottom right corner, then
            choose your account.
          </li>
          <li>
            <strong>Approve this site</strong> when the wallet asks. You can switch it off in the wallet at any time.
          </li>
          <li>
            <strong>Ask a question,</strong> such as "Which areas grew fastest in the last year?" If the answer changes
            the map or a chart, Undo brings your view back.
          </li>
        </ol>
        <p>
          Without the extension you can choose Continue with OpenRouter instead, if you have an account there. Either
          way, questions count towards your own AI plan, and your question and the figures used to answer it go to that
          AI provider.
        </p>
      </section>

      <section>
        <h2>Where the numbers come from</h2>
        <p>
          Every sale and lease in Dubai is registered with the Dubai Land Department, which publishes them as open data.
          We use its live feed and the archives on data.dubai.
        </p>
        <table className="data about-table">
          <tbody>
            <tr>
              <td>Sales, mortgages and gifts</td>
              <td className="num">{sales ? formatInt(sales.row_count) : "…"}</td>
              <td>{years(sales)}</td>
            </tr>
            <tr>
              <td>Rent contracts</td>
              <td className="num">{rents ? formatInt(rents.row_count) : "…"}</td>
              <td>{years(rents)}</td>
            </tr>
            <tr>
              <td>Projects</td>
              <td className="num">{geo ? formatInt(geo.projects_total) : "…"}</td>
              <td>{geo ? `${formatInt(geo.projects_with_location)} on the map` : ""}</td>
            </tr>
            <tr>
              <td>Areas</td>
              <td className="num">{geo ? formatInt(geo.areas_total) : "…"}</td>
              <td>{geo ? `${formatInt(geo.areas_with_boundary)} with a known outline` : ""}</td>
            </tr>
          </tbody>
        </table>
        {updated ? (
          <p className="muted">
            Last updated {day.format(new Date(updated))}
            {sales?.date_to ? `, with sales up to ${formatMonth(sales.date_to)}` : ""}.
          </p>
        ) : null}
      </section>

      <section>
        <h2>What happens to them every night</h2>
        <ol className="about-steps">
          <li>
            <strong>Collect.</strong> At 02:30 Dubai time we fetch the newest sales, leases and projects.
          </li>
          <li>
            <strong>Tidy.</strong> Dates, sizes and names are put into one form. What the register reported is never
            overwritten.
          </li>
          <li>
            <strong>Remove duplicates.</strong> The archive and the live feed overlap, so each deal is counted from only
            one of them.
          </li>
          <li>
            <strong>Place on the map.</strong> The records have no coordinates. We look places up in OpenStreetMap and in
            Makani, Dubai's address system, and accept a building only if it falls inside its registered area.
          </li>
          <li>
            <strong>Calculate.</strong> For each area and project, each month, we take the middle price and the middle
            rent, and note how many records they rest on.
          </li>
        </ol>
      </section>

      <section>
        <h2>Read them with care</h2>
        <ul className="about-notes">
          <li>
            <strong>The figures are medians.</strong> Half the deals were above and half below. Only sales count towards
            prices, not mortgages or gifts, and impossible prices are left out.
          </li>
          <li>
            <strong>Few records make a weak figure.</strong> The number of sales or leases is always shown beside it, and
            marked when it is below ten.
          </li>
          <li>
            <strong>Yields are before costs.</strong> Service charges, empty months, management, the 4% transfer fee and
            commission all come off them.
          </li>
          <li>
            <strong>A rising line is not always a rising price.</strong> Different homes sell each month. If more large
            villas sell, the middle price moves even when no home gained value.
          </li>
          <li>
            <strong>Areas changed in July 2026.</strong> The land department split many of them. We follow each project to
            its new area, and ask you to choose when an old area has more than one successor.
          </li>
          <li>
            <strong>Leases name a project, not a building,</strong> so single buildings have prices but no rents.
          </li>
        </ul>
        <p className="muted">This is information, not financial advice, and not a service of the Dubai Land Department.</p>
      </section>
    </article>
  );
}
