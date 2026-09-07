/**
 * supabase.js
 * Supabase client configuration.
 *
 * Replace SUPABASE_URL and SUPABASE_ANON_KEY with the values found in your
 * Supabase project's Settings → API page.
 */

const SUPABASE_URL  = 'https://smjgdtxbtktumtfxebkb.supabase.co';
const SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNtamdkdHhidGt0dW10ZnhlYmtiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkwNDYyODEsImV4cCI6MjA5NDYyMjI4MX0.DFV3d-2CtIenOMlTVwgyl8TCWwqr-Dt5v8NP5VocopU';

// Lazy-initialised singleton so every module shares the same client.
let _client = null;

function getSupabaseClient() {
  if (_client) return _client;
  const supabaseApi = typeof globalThis !== 'undefined' ? globalThis.supabase : undefined;
  if (!supabaseApi) {
    console.warn('Supabase JS SDK not loaded. Running in demo / offline mode.');
    return null;
  }
  _client = supabaseApi.createClient(SUPABASE_URL, SUPABASE_ANON);
  return _client;
}

export { getSupabaseClient, SUPABASE_URL, SUPABASE_ANON };
