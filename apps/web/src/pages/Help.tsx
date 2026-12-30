import { Link, Route, Routes, useLocation } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { Header, Footer } from "../components";
import { usePageMeta } from "../meta";

/// Public help pages.
///
/// Policy pages are drafted here so the product is not shipped without them,
/// and each one says plainly where it still needs the owner's decision or
/// professional review rather than inventing a commitment NOMA has not made.
const PENDING =
  "This page is a draft. It must be reviewed and approved by NOMA's owner, with professional advice where it concerns obligations under Nigerian law, before NOMA opens to the public.";

const PAGES: {
  path: string;
  title: string;
  summary: string;
  body: () => React.ReactNode;
  draft?: boolean;
}[] = [
  {
    path: "fees",
    title: "Fees and what things cost",
    summary: "What NOMA charges, and how to read the costs shown on a listing.",
    body: () => (
      <>
        <h2>What NOMA charges you</h2>
        <p>
          Nothing. Searching, saving, contacting a lister, listing a property
          and arranging an inspection are all free. Paid features for agents are
          not open, and nothing on NOMA can be bought today.
        </p>
        <p>
          When paid features do open, they will be announced in advance, and
          anything that affects where a listing appears in results will be
          labelled on the listing itself. Verification will never be something
          anyone can buy.
        </p>
        <h2>What the lister charges</h2>
        <p>
          NOMA is not a party to your agreement with a lister and does not
          handle rent, deposits or purchase money. Every amount you see on a
          listing was entered by the person who listed it.
        </p>
        <p>
          A listing shows the rent or price, and separately each fee and deposit
          the lister declared: service charge, caution deposit, agency fee,
          legal or agreement fee, and anything else. The total to move in adds
          these together. Ask for every amount in writing before you pay
          anything, and be careful of anyone who asks for money before you have
          seen a property.
        </p>
        <h2>If the cost does not match the listing</h2>
        <p>
          Report the listing from its page. Misstating the cost is one of the
          things NOMA will take a listing down for.
        </p>
      </>
    ),
  },
  {
    path: "verification",
    title: "What verification means",
    summary: "What a verified badge does and does not tell you on NOMA.",
    body: () => (
      <>
        <h2>Two different badges</h2>
        <p>
          <strong>A verified property</strong> means somebody at NOMA looked at
          evidence that the person listing it owns it or is authorised by the
          owner to advertise it.
        </p>
        <p>
          <strong>A verified agent</strong> means somebody at NOMA checked that
          agent's identity and professional details.
        </p>
        <h2>What a badge does not mean</h2>
        <p>
          It is not a guarantee of the condition of a property, that the price
          is fair, that it is still available, or that a transaction will go
          well. It cannot be bought, and it is withdrawn automatically whenever
          a listing's details are edited, so that a verified listing cannot be
          quietly changed into a different one.
        </p>
        <h2>Still your responsibility</h2>
        <p>
          Visit the property. Meet the person. Confirm ownership independently
          before you part with money. A badge narrows the risk; it does not
          remove it.
        </p>
        <h2>How it is decided</h2>
        <p>
          The exact evidence that counts, who may approve it, how an agent
          appeals a rejection, and how quickly NOMA responds are set by the
          owner and published here before launch.
        </p>
      </>
    ),
    draft: true,
  },
  {
    path: "inspections",
    title: "Inspections and meeting someone",
    summary: "How a viewing is arranged on NOMA, and what to expect.",
    body: () => (
      <>
        <h2>Arranging a viewing</h2>
        <p>
          Request an inspection from the listing, choosing a time and leaving a
          note. The lister confirms, suggests another time, or cancels, and each
          step is recorded so there is an account of what was agreed.
        </p>
        <h2>Meeting points</h2>
        <p>
          Once an inspection is confirmed, the lister sets a meeting point. It
          is visible only to the two of you, and never appears on the public
          listing.
        </p>
        <h2>Why the map pin is approximate</h2>
        <p>
          For a home that somebody lives in, the public map shows the
          neighbourhood rather than the front door, so a listing cannot be used
          to find where a person lives. The exact address comes from the lister
          with the meeting point. Land, offices and commercial spaces may show
          an exact location.
        </p>
        <h2>Sharing your location</h2>
        <p>
          For a confirmed inspection, either of you may choose to share your
          live location with the other, around the time of the appointment. It
          is off unless you turn it on, visible only to the other person
          attending, stoppable at any moment, and it expires by itself. NOMA
          keeps only your latest position while it is running, and erases it
          afterwards. There is no map of people on NOMA, and nobody else — no
          other user — can see where you are.
        </p>
        <h2>Staying safe</h2>
        <p>
          Tell somebody where you are going. Meet in daylight where you can. Do
          not pay for a property you have not seen. See{" "}
          <Link className="text-link" to="/help/safety">
            staying safe
          </Link>
          .
        </p>
      </>
    ),
  },
  {
    path: "safety",
    title: "Staying safe",
    summary:
      "How to avoid the common scams in property, and what to do about one.",
    body: () => (
      <>
        <h2>The warning signs</h2>
        <ul>
          <li>
            Pressure to pay a deposit or inspection fee before you have seen the
            property.
          </li>
          <li>A price well below everything comparable in the same area.</li>
          <li>
            A refusal to meet at the property, or to show it in person at all.
          </li>
          <li>
            A request to move the conversation and the payment somewhere with no
            record.
          </li>
          <li>
            Documents that cannot be checked, or names that do not match the
            person in front of you.
          </li>
        </ul>
        <h2>Before you pay anything</h2>
        <p>
          See the property. Confirm who owns it independently. Get every amount
          and condition in writing. Take professional advice on the agreement.
          NOMA never asks you to pay rent, a deposit or a purchase price through
          NOMA, and nobody from NOMA will ever ask you for a payment on a
          lister's behalf.
        </p>
        <h2>Before you buy</h2>
        <p>
          <strong>
            Do not pay for a property until you have been shown the original
            title papers and they have been checked.
          </strong>{" "}
          The document named on a listing is what the lister says they hold.
          NOMA has not checked it unless the listing says so.
        </p>
        <ul>
          <li>
            Use your own lawyer, not one the seller chose. Ask them to search
            the state land registry and tell you the result before you pay.
          </li>
          <li>
            Check that the registered owner is the person selling. If an agent
            or relative is selling, ask for the owner's written authority.
          </li>
          <li>
            Ask whether the land is mortgaged, in dispute, or marked for
            government use, and whether the Governor's consent is needed.
          </li>
          <li>
            Have a registered surveyor confirm that the survey plan matches the
            land you were shown.
          </li>
          <li>
            Pay by bank transfer to the owner's account, never in cash, and get
            a signed receipt.
          </li>
        </ul>
        <h2>Before you rent</h2>
        <ul>
          <li>See inside the property and meet the person letting it.</li>
          <li>
            Confirm they own it, or ask for the owner's written permission.
          </li>
          <li>
            Get a signed tenancy agreement and a receipt for every payment.
          </li>
        </ul>
        <h2>Reporting something</h2>
        <p>
          Every listing has a report link. Use it for a suspected scam, a
          duplicate, wrong information, a property that is no longer available,
          or anything else that seems wrong. Reports go to a review queue and
          are acted on, and a listing can be taken down while it is being looked
          at.
        </p>
        <p>
          If you have been harassed, impersonated, or have lost money, report it
          and contact support. Serious matters should also go to the police.
        </p>
        <h2>Response times and contacts</h2>
        <p>
          NOMA's support address, the people responsible, and how quickly each
          kind of report is answered are set by the owner and published here
          before launch.
        </p>
      </>
    ),
    draft: true,
  },
  {
    path: "privacy",
    title: "Privacy",
    summary: "What NOMA holds about you, and the choices you have.",
    body: () => (
      <>
        <h2>What NOMA holds</h2>
        <p>
          Your name, email address and any contact details you add. Your
          listings, saved properties, inquiries, inspections and reviews. If you
          applied for verification, the evidence you submitted. If you have used
          the console, a record of the administrative actions you took.
        </p>
        <h2>Locations</h2>
        <p>
          A listing's precise pin is held so a map can be drawn and so a
          misplaced pin can be corrected. For a home somebody lives in, the
          precise pin is never published: the public sees a coarse,
          neighbourhood-level point instead.
        </p>
        <p>
          A location you share for an inspection is visible only to the other
          person attending it, only while it is running, and only as your latest
          position. It expires by itself and is then erased. NOMA does not keep
          a history of where you have been.
        </p>
        <h2>Your choices</h2>
        <p>
          You can read and edit your details, download everything NOMA holds
          about you, turn activity emails off, and close your account, from your{" "}
          <Link className="text-link" to="/account">
            account page
          </Link>
          . Closing an account removes your personal details and takes your
          listings down.
        </p>
        <h2>Who else sees it</h2>
        <p>
          A lister you contact sees your name, your email address and any phone
          or WhatsApp number on your account, so they can reply. Other people
          using NOMA do not see your email address. NOMA uses outside services
          for images, email, sign-in and maps; the choice of those providers and
          what each one receives is documented before launch.
        </p>
        <h2>Still to be completed</h2>
        <p>
          Retention periods, the lawful basis for each purpose, how to make a
          request about your data, and NOMA's obligations under the Nigeria Data
          Protection Act are being settled with professional advice and will be
          stated here in full before NOMA opens to the public.
        </p>
      </>
    ),
    draft: true,
  },
  {
    path: "terms",
    title: "Terms of use",
    summary: "The rules for using NOMA, and what NOMA is responsible for.",
    body: () => (
      <>
        <h2>What NOMA is</h2>
        <p>
          A place to advertise and find property. NOMA is not an agent, not a
          party to any tenancy or sale, and does not hold anybody's money.
        </p>
        <h2>Listing rules</h2>
        <p>
          List only a real, available property you own or are authorised to
          advertise. Describe it accurately, including every fee and deposit.
          Use only photographs and videos of that property which you have the
          right to use. Keep it up to date, and take it down when it is gone. No
          duplicates.
        </p>
        <h2>Behaviour</h2>
        <p>
          No misleading listings, impersonation, harassment, or attempts to take
          payments under false pretences. Do not misuse somebody's contact
          details or shared location.
        </p>
        <h2>When NOMA acts</h2>
        <p>
          NOMA may take down a listing, withdraw a badge, or suspend an account
          where these rules are broken, where a report is upheld, or where
          people are at risk. Every such action is recorded, and we will tell
          you why.
        </p>
        <h2>Still to be completed</h2>
        <p>
          The governing law, the limits of NOMA's liability, the complaint and
          takedown procedure with its response targets, and how changes to these
          terms are notified are being settled with professional advice and will
          be stated here before NOMA opens to the public.
        </p>
      </>
    ),
    draft: true,
  },
];

export function Help() {
  const location = useLocation();
  return (
    <>
      <Header />
      <main id="main" className="section help">
        <Routes>
          <Route index element={<Index />} />
          {PAGES.map((page) => (
            <Route
              key={page.path}
              path={page.path}
              element={<Article page={page} />}
            />
          ))}
          <Route
            path="*"
            element={
              <div className="empty">
                <h1>We could not find that page.</h1>
                <p className="muted">{location.pathname}</p>
                <Link className="button olive" to="/help">
                  Help centre
                </Link>
              </div>
            }
          />
        </Routes>
      </main>
      <Footer />
    </>
  );
}

function Index() {
  usePageMeta({
    title: "Help centre | NOMA",
    description:
      "How fees, verification, inspections, privacy and reporting work on NOMA.",
  });
  return (
    <>
      <div className="eyebrow">HELP CENTRE</div>
      <h1>How NOMA works.</h1>
      <p className="intro">
        The things worth knowing before you rent, buy or list a property here.
      </p>
      <div className="help-index">
        {PAGES.map((page) => (
          <Link key={page.path} to={`/help/${page.path}`}>
            <h2>{page.title}</h2>
            <p>{page.summary}</p>
          </Link>
        ))}
      </div>
    </>
  );
}

function Article({ page }: { page: (typeof PAGES)[number] }) {
  usePageMeta({
    title: `${page.title} | NOMA`,
    description: page.summary,
  });
  return (
    <article className="help-article">
      <Link to="/help" className="text-link">
        <ArrowLeft size={15} /> Help centre
      </Link>
      <div className="eyebrow">HELP</div>
      <h1>{page.title}</h1>
      <p className="intro">{page.summary}</p>
      {page.draft && <p className="draft-notice">{PENDING}</p>}
      {page.body()}
      <p className="fine-print">
        Something unclear or wrong on this page? Tell us, and we will fix it.
      </p>
    </article>
  );
}
