import { Controller, Get } from "@nestjs/common";
import { HealthService } from "./health.service.js";
import { Public } from "../../platform/security/route-audience.js";

@Public("Load balancer and uptime probes call the health checks without any credential.")
@Controller("health")
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get("live")
  live() {
    return this.health.live();
  }

  @Get("ready")
  ready() {
    return this.health.ready();
  }
}
