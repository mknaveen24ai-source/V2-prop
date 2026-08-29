import { createServer } from "node:http";
import { loadAdminConfig } from "@propfirm/config/public";

const config = loadAdminConfig();

const server = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end("<!doctype html><title>PropFirm V2 Admin</title><h1>PropFirm V2 Admin</h1>");
});

server.listen(config.port);
