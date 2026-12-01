import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const supabaseConfigured = !!(url && key && !url.includes("YOUR-PROJECT"));
// The anon key is public by design; row access is enforced by the database (RLS + membership checks), never by hiding this key.
export const supabase: SupabaseClient | null = supabaseConfigured ? createClient(url!, key!) : null;
