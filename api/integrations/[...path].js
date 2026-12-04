// /api/integrations/*  — connect, finish sign-ins, sync, disconnect (see api/_lib/integrations.js)
import { getContext } from "../_lib/context.js";
import { handleIntegrations } from "../_lib/integrations.js";

export const GET = (request) => handleIntegrations(getContext(), request);
export const POST = (request) => handleIntegrations(getContext(), request);
