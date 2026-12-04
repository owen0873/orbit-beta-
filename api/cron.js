// /api/cron  — refreshes every connection that is due. Vercel Cron calls it once a day; an outside scheduler can call it more often.
import { getContext } from "./_lib/context.js";
import { handleCron } from "./_lib/integrations.js";

export const GET = (request) => handleCron(getContext(), request);
