import { createClient } from "npm:@supabase/supabase-js@2.119.2";

const allowedOrigin = "https://user-cariv.github.io";
const accountPage = allowedOrigin + "/Donut-Studio/";
const root = Deno.env.get("SUPABASE_URL") ?? "";
const publicKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const sessionOptions = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function response(status: number, value: object | null = null) {
  return new Response(value ? JSON.stringify(value) : null, {
    status,
    headers: {
      "Access-Control-Allow-Origin": allowedOrigin,
      "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
      "X-Content-Type-Options": "nosniff",
      "Vary": "Origin",
    },
  });
}

async function readBody(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("application/json") || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let length = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    length += chunk.value.byteLength;
    if (length > 2048) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
  try { return JSON.parse(text + decoder.decode()); } catch { return null; }
}

Deno.serve(async request => {
  if (request.headers.get("origin") !== allowedOrigin) return response(403, { error: "Origin denied." });
  if (request.method === "OPTIONS") return response(204);
  if (request.method !== "POST") return response(405, { error: "Method not allowed." });
  const token = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_.-]+)$/i)?.[1];
  if (!token) return response(401, { error: "Sign in with MFA." });
  if (!root || !publicKey || !serviceKey) return response(503, { error: "Account actions are unavailable." });

  try {
    const browser = createClient(root, publicKey, {
      auth: sessionOptions, global: { headers: { Authorization: "Bearer " + token } },
    });
    const { data: identity, error: invalid } = await browser.auth.getUser(token);
    if (invalid || !identity.user) return response(401, { error: "Sign in with MFA." });
    const body = await readBody(request);
    const action = body?.action;
    const target = body?.userId;
    if (!["reset_password", "resend_verification"].includes(action) ||
        typeof target !== "string" || !uuid.test(target) ||
        typeof body?.email !== "string" || body.email.length > 254) {
      return response(400, { error: "Invalid account action." });
    }
    const allowed = await browser.rpc("donut_admin_can_manage", { p_target: target });
    if (allowed.error || allowed.data !== true) return response(403, { error: "Admin MFA is required or the account is protected." });

    const service = createClient(root, serviceKey, { auth: sessionOptions });
    const found = await service.auth.admin.getUserById(target);
    const email = found.data.user?.email;
    if (found.error || !email || email.toLowerCase() !== body.email.toLowerCase()) {
      return response(409, { error: "Refresh the directory and confirm the current address." });
    }
    if (action === "resend_verification" && found.data.user.email_confirmed_at) {
      return response(409, { error: "This email is already verified." });
    }
    const entry = await service.rpc("donut_admin_log", { p_actor: identity.user.id, p_target: target, p_action: action });
    if (entry.error) return response(entry.error.code === "PT429" ? 429 : 503, { error: "The email could not be requested. Please try again later." });

    const mailer = createClient(root, publicKey, { auth: sessionOptions });
    const delivery = action === "reset_password"
      ? await mailer.auth.resetPasswordForEmail(email, { redirectTo: accountPage })
      : await mailer.auth.resend({ type: "signup", email, options: { emailRedirectTo: accountPage } });
    await service.rpc("donut_admin_log_result", { p_id: entry.data, p_outcome: delivery.error ? "failed" : "sent" });
    if (delivery.error) return response(502, { error: "The email provider could not accept this request." });
    return response(200, { message: "Email request accepted for " + email + "." });
  } catch {
    return response(503, { error: "Account actions are unavailable. Try again later." });
  }
});
