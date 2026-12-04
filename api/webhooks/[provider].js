// /api/webhooks/github  — GitHub App events (see api/_lib/integrations.js)
import { getContext } from "../_lib/context.js";
import { handleWebhook } from "../_lib/integrations.js";

export const POST = (request) => {
  const provider = new URL(request.url).pathname.split("/").filter(Boolean).pop();
  return handleWebhook(getContext(), request, provider);
};
