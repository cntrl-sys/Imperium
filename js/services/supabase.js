// Public Supabase project settings are written here after the project is ready.
// The publishable key is intended for browser use; never place a service-role key here.
export const SUPABASE_URL = "https://gpnrqkgmdqtggkbyaywo.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_zfpy-d9NLmar2g4Yx8yycQ_jEo_9T62";

// Die jsDelivr-ESM-Transformation lieferte auf den statischen GitHub-Pages
// Builds wiederholt 404. Supabase dokumentiert für Browser den CDN-UMD-Build;
// die Version bleibt fest gepinnt, damit Auth und Realtime dieselbe SDK-Version nutzen.
const SDK_URL = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js";
let clientPromise;
let sdkPromise;

export function isSupabaseConfigured() {
    return Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
}

export async function getSupabase() {
    if (!isSupabaseConfigured()) return null;
    clientPromise ||= loadSupabaseSdk().then(({ createClient }) => createClient(
            SUPABASE_URL,
            SUPABASE_PUBLISHABLE_KEY,
            {
                auth: {
                    autoRefreshToken: true,
                    persistSession: true,
                    detectSessionInUrl: true
                }
            }
        )).catch((error) => {
            clientPromise = null;
            throw error;
        });
    return clientPromise;
}

function loadSupabaseSdk() {
    if (globalThis.supabase?.createClient) return Promise.resolve(globalThis.supabase);
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = SDK_URL;
        script.async = true;
        script.crossOrigin = "anonymous";
        script.onload = () => {
            if (globalThis.supabase?.createClient) resolve(globalThis.supabase);
            else {
                script.remove();
                sdkPromise = null;
                reject(new Error("Das Supabase-SDK wurde geladen, stellt aber createClient nicht bereit."));
            }
        };
        script.onerror = () => {
            script.remove();
            sdkPromise = null;
            reject(new Error("Das Supabase-SDK konnte vom CDN nicht geladen werden."));
        };
        document.head.appendChild(script);
    });
    return sdkPromise;
}
