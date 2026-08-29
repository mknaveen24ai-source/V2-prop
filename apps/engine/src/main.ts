import { createServer } from "node:http";
import { loadEngineConfig } from "@propfirm/config/server";

const config = loadEngineConfig();

const server = createServer((request, response) => {
  if (request.url !== "/live" && request.url !== "/ready") {
    response.writeHead(404).end();
    return;
  }

  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ service: config.serviceName, status: "ok" }));
});

server.listen(config.port);
