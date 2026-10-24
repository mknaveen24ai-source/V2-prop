// R-02: imported first by main.ts so the handlers exist before configuration or any other module
// loads. A crash is logged, reported to Sentry (when configured), flushed (bounded) and exits 1.
import { installProcessCrashHandlers } from "@propfirm/shared/observability/node";

installProcessCrashHandlers("engine");
