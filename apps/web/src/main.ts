import { createServer } from "node:http";
import { loadWebConfig } from "@propfirm/config/public";

const config = loadWebConfig();

const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end("<!doctype html><title>PropFirm V2</title><h1>PropFirm V2 Web</h1>");
});

server.listen(config.port);
