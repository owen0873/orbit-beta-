// The providers BLOOM can connect. Each module in api/_connectors describes one: how to connect, how to sync, how to disconnect.

import barclays from "../_connectors/barclays.js";
import github from "../_connectors/github.js";
import shopify from "../_connectors/shopify.js";
import stripe from "../_connectors/stripe.js";
import youtube from "../_connectors/youtube.js";
import { HttpError } from "./errors.js";

export const PROVIDERS = { stripe, shopify, github, youtube, barclays };

export function getProvider(id) {
  const p = Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : undefined;
  if (!p) throw new HttpError(404, "unknown_provider", "BLOOM doesn't connect to that service.");
  return p;
}
