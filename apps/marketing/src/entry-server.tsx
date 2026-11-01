import { renderToString, renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { App } from "./app";
import { RouteHead } from "./components/metadata";
import { publicPages, SITE_ORIGIN } from "./data/site";

export { v2Paths } from "./v2/routes";

export const paths = publicPages.map((page) => page.path);
export const origin = SITE_ORIGIN;

export function render(path: string) {
  return {
    head: renderToStaticMarkup(<RouteHead path={path} />),
    content: renderToString(
      <StaticRouter location={path}>
        <App />
      </StaticRouter>,
    ),
  };
}
