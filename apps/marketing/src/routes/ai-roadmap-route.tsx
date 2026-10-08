import { Badge } from "@propfirm/ui/components/badge";
import { PageIntro, TextLink } from "../components/editorial";

const proposals = [
  [
    "Post-trade performance summaries",
    "Turn completed-trade analytics into a readable review of a selected period.",
  ],
  [
    "Risk explanations",
    "Explain recorded risk context and published rules in plain language, without changing the underlying decision.",
  ],
  [
    "Trading behavior insights",
    "Help traders review patterns in completed trades, with clear limits and no promise of future returns.",
  ],
  [
    "Customer-support assistance",
    "Help draft answers grounded in approved product information, with human review for account-specific matters.",
  ],
  [
    "Operational reports",
    "Assist the team with summaries of recorded operational information, subject to access controls and human review.",
  ],
] as const;

export function AiRoadmapRoute() {
  return (
    <>
      <PageIntro category="AI roadmap" title="Assistance with a considered role.">
        <Badge variant="outline">PLANNED — NOT YET LIVE</Badge>
        <p>
          Five proposed Claude API integrations. The aim is clearer explanations and better review,
          with the platform retaining authority over execution and risk.
        </p>
      </PageIntro>
      <section className="section">
        <div className="container editorial-grid">
          <div>
            <h2>
              Explanation
              <br />
              after the event.
            </h2>
            <p>
              These are proposals, with no implementation or release date promised. Claude is not
              the real-time execution or risk decision engine.
            </p>
            <p>
              There is no AI service, prompt submission or data transfer to an AI provider from this
              marketing website.
            </p>
            <p className="secondary-copy">
              Claude is an Anthropic product. No partnership, endorsement or startup-program
              acceptance is claimed.
            </p>
          </div>
          <ol className="roadmap-list">
            {proposals.map(([title, description], index) => (
              <li key={title}>
                <span className="roadmap-number">{String(index + 1).padStart(2, "0")}</span>
                <div>
                  <Badge variant="outline">Planned</Badge>
                  <h3>{title}</h3>
                  <p>{description}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>
      <section className="section muted-section">
        <div className="container editorial-grid">
          <h2>
            Thoughtful use
            <br />
            starts with boundaries.
          </h2>
          <div className="body-stack">
            <p>
              Any future integration needs a reviewed purpose, appropriate data handling, accuracy
              checks and a clear way to identify AI-generated explanations.
            </p>
            <p>
              AI summaries can contain mistakes. They cannot guarantee successful trading or replace
              the rules and records attached to an account.
            </p>
            <TextLink to="/contact">Share feedback on the roadmap</TextLink>
          </div>
        </div>
      </section>
    </>
  );
}
