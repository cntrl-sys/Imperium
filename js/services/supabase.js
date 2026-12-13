// Public Supabase project settings are written here after the project is ready.
// The publishable key is intended for browser use; never place a service-role key here.
export const SUPABASE_URL = "https://gpnrqkgmdqtggkbyaywo.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_zfpy-d9NLmar2g4Yx8yycQ_jEo_9T62";

const SDK_URL = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";
let clientPromise;

export function isSupabaseConfigured() {
    return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
}

export async function getSupabase() {
    if (!isSupabaseConfigured()) return null;
    clientPromise ||= import(SDK_URL).then(({ createClient }) => createClient(
        SUPABASE_URL,
        SUPABASE_PUBLISHABLE_KEY,
        {
            auth: {
                autoRefreshToken: true,
                persistSession: true,
                detectSessionInUrl: true
            }
        }
    ));
    return clientPromise;
}
