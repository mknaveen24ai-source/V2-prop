import { createServer } from "node:http";
import { loadSupportConfig } from "@propfirm/config/public";

const config = loadSupportConfig();

const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end("<!doctype html><title>PropFirm V2 Support</title><h1>PropFirm V2 Support</h1>");
});

server.listen(config.port);
