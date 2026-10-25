import { PageIntro, Photo, DevelopmentStatus, TextLink } from "../components/editorial";

export function AboutRoute() {
  return (
    <>
      <PageIntro category="About Prop Venturas" title="A clearer way to approach trading.">
        <p>
          We are building a simulated trading experience around understandable rules, visible
          progress and a disciplined approach to risk.
        </p>
      </PageIntro>
      <section className="section">
        <div className="container photo-editorial">
          <Photo name="alpine" alt="Quiet alpine landscape with a geometric modern structure" />
          <div>
            <p className="section-label">Our mission</p>
            <h2>
              Make the process
              <br />
              easier to understand.
            </h2>
            <p>
              A trading evaluation should give you a clear objective and the context to review your
              decisions. Prop Venturas brings that thinking to its platform, rules and analytical
              tools.
            </p>
            <p>
              Trading takes place in a simulated environment. Virtual balances and hypothetical
              outcomes are part of the product design.
            </p>
            <TextLink to="/risk-disclosure">Understand the simulation</TextLink>
          </div>
        </div>
      </section>
      <section className="section muted-section">
        <div className="container editorial-grid">
          <div>
            <p className="section-label">Product philosophy</p>
            <h2>
              Clarity is a<br />
              design decision.
            </h2>
          </div>
          <div className="feature-rows">
            <article>
              <h3>Published parameters</h3>
              <p>
                Objectives and risk limits should be readable before an evaluation begins. Current
                sales and historical purchases have distinct rule versions.
              </p>
            </article>
            <article>
              <h3>A focused experience</h3>
              <p>
                A workspace should make positions, account context and performance easier to review,
                with a consistent interface across devices.
              </p>
            </article>
            <article>
              <h3>Careful engineering</h3>
              <p>
                The product is built around recorded account state, server-side execution and risk
                controls, and verification of critical workflows. Public readiness is a separate
                milestone.
              </p>
            </article>
          </div>
        </div>
      </section>
      <DevelopmentStatus />
    </>
  );
}
