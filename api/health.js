// /api/health: open it in a browser to see whether BLOOM's server is set up (settings, database, scripts, daily job). It shows no secrets.
import { getContext } from "./_lib/context.js";
import { handleHealth } from "./_lib/health.js";

export const GET = () => handleHealth(getContext());
