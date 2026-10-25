// The strict CSP (no 'unsafe-eval') reports zod 4's one-time `new Function` probe as a violation,
// even though zod catches the throw and falls back. Jitless parsing skips the probe. This must run
// before the first schema parse, so main.tsx imports it first.
import { config } from "zod";

config({ jitless: true });
