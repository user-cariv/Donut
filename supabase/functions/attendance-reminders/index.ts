import { createClient } from "npm:@supabase/supabase-js@2.119.2";

const allowedOrigin = "https://user-cariv.github.io";
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const publicKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const vapidPublicKey = Deno.env.get("VAPID_PUBLIC_KEY")?.trim() ?? "";
const vapidPrivateKey = Deno.env.get("VAPID_PRIVATE_KEY")?.trim() ?? "";
const vapidSubject = Deno.env.get("VAPID_SUBJECT")?.trim() || "mailto:meetdonutsupport@gmail.com";
const cronSecret = Deno.env.get("CRON_PUSH_SECRET")?.trim() ?? "";
const sessionOptions = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };

function jsonResponse(status: number, body: object | null = null, withCors = false) {
  const headers: Record<string, string> = {
    "Cache-Control": "no-store",
    "Content-Type": "application/json",
    "X-Content-Type-Options": "nosniff",
  };
  if (withCors) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin;
    headers["Access-Control-Allow-Headers"] = "authorization, apikey, content-type, x-client-info";
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    headers["Vary"] = "Origin";
  }
  return new Response(body ? JSON.stringify(body) : null, { status, headers });
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padding = "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(normalized + padding);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}

async function encryptWebPushPayload(payloadText: string, uaPublicB64: string, authB64: string): Promise<Uint8Array> {
  const uaPublic = fromBase64Url(uaPublicB64);
  const authSecret = fromBase64Url(authB64);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04 || authSecret.length !== 16) {
    throw new Error("Invalid push subscription keys");
  }

  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, ephemeral.privateKey, 256));

  const encoder = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));

  const prkKey = await hmacSha256(authSecret, ecdhSecret);
  const keyInfo = concatBytes(encoder.encode("WebPush: info\0"), uaPublic, asPublic, new Uint8Array([0x01]));
  const ikm = await hmacSha256(prkKey, keyInfo);

  const prk = await hmacSha256(salt, ikm);
  const cekInfo = concatBytes(encoder.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([0x01]));
  const nonceInfo = concatBytes(encoder.encode("Content-Encoding: nonce\0"), new Uint8Array([0x01]));
  const cek = (await hmacSha256(prk, cekInfo)).slice(0, 16);
  const nonce = (await hmacSha256(prk, nonceInfo)).slice(0, 12);

  const cekKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const plaintext = concatBytes(encoder.encode(payloadText), new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, cekKey, plaintext));

  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concatBytes(header, ciphertext);
}

let cachedVapidSigningKey: CryptoKey | null = null;
async function getVapidSigningKey(): Promise<CryptoKey> {
  if (cachedVapidSigningKey) return cachedVapidSigningKey;
  const rawPub = fromBase64Url(vapidPublicKey.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "").trim());
  const normalizedPrivate = vapidPrivateKey.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "").trim();
  if (rawPub.length !== 65 || rawPub[0] !== 0x04) throw new Error("Invalid VAPID_PUBLIC_KEY");
  const jwk: JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    x: toBase64Url(rawPub.slice(1, 33)),
    y: toBase64Url(rawPub.slice(33, 65)),
    d: normalizedPrivate,
  };
  cachedVapidSigningKey = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return cachedVapidSigningKey;
}

async function createVapidJwt(endpoint: string): Promise<string> {
  const encoder = new TextEncoder();
  const audience = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const headerB64 = toBase64Url(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claimsB64 = toBase64Url(encoder.encode(JSON.stringify({ aud: audience, exp, sub: vapidSubject })));
  const signingInput = `${headerB64}.${claimsB64}`;
  const key = await getVapidSigningKey();
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(signingInput)));
  return `${signingInput}.${toBase64Url(sig)}`;
}

async function sendWebPush(
  sub: { endpoint: string; p256dh: string; auth: string },
  payload: object,
): Promise<{ status: "sent" | "expired" | "failed"; httpStatus?: number; detail?: string }> {
  try {
    const [body, jwt] = await Promise.all([
      encryptWebPushPayload(JSON.stringify(payload), sub.p256dh, sub.auth),
      createVapidJwt(sub.endpoint),
    ]);
    const res = await fetch(sub.endpoint, {
      method: "POST",
      headers: {
        Authorization: `vapid t=${jwt}, k=${vapidPublicKey}`,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: "300",
        Urgency: "high",
      },
      body,
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404 || res.status === 410) return { status: "expired", httpStatus: res.status };
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.error("Web push rejected:", res.status, new URL(sub.endpoint).host, errText.slice(0, 200));
      return { status: "failed", httpStatus: res.status, detail: `HTTP ${res.status}` };
    }
    return { status: "sent", httpStatus: res.status };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown push failure";
    console.error("Web push exception:", message);
    return { status: "failed", detail: message };
  }
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function toMin(h: number, m: number, ap: string): number {
  let hh = h;
  if (ap === "pm" && hh < 12) hh += 12;
  if (ap === "am" && hh === 12) hh = 0;
  return hh * 60 + m;
}

function guessMin(h: number, m: number): number {
  if (h >= 13 || h === 0) return h * 60 + m;
  if (h >= 7 && h <= 11) return h * 60 + m;
  return (h === 12 ? 12 : h + 12) * 60 + m;
}

function parseStartMinute(slotStr: string): number | null {
  const firstPart = String(slotStr || "").trim().split(/\s*[-–—]\s*/)[0];
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i.exec(firstPart);
  if (!m) return null;
  const h = Number(m[1]);
  const minute = Number(m[2] || 0);
  const ap = (m[3] || "").toLowerCase();
  if (h > 23 || minute > 59 || (ap && (h < 1 || h > 12))) return null;
  const military = !ap && (h === 0 || h > 12 || m[1].startsWith("0"));
  if (military) return h * 60 + minute;
  if (ap) return toMin(h, minute, ap);
  return guessMin(h, minute);
}

const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
function localClockParts(now: Date, timeZone: string): { weekday: number; ymd: string; minuteOfDay: number } {
  let tz = "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(now);
    tz = timeZone;
  } catch {
    tz = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "";
  const weekday = weekdayMap[get("weekday")] ?? now.getUTCDay();
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  return {
    weekday,
    ymd: `${get("year")}-${get("month")}-${get("day")}`,
    minuteOfDay: hour * 60 + minute,
  };
}

function constantTimeEqual(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  if (request.method === "OPTIONS") {
    return origin === allowedOrigin ? jsonResponse(204, null, true) : jsonResponse(403, { error: "Origin denied." });
  }
  if (request.method !== "POST") return jsonResponse(405, { error: "Method not allowed." }, origin === allowedOrigin);
  if (!supabaseUrl || !publicKey || !serviceKey || !vapidPublicKey || !vapidPrivateKey) {
    return jsonResponse(503, { error: "Push reminders are unavailable." }, origin === allowedOrigin);
  }

  const incomingSecret = request.headers.get("x-cron-secret") ?? "";
  if (cronSecret && constantTimeEqual(incomingSecret, cronSecret)) {
    const service = createClient(supabaseUrl, serviceKey, { auth: sessionOptions });
    const now = new Date();

    // Purge delivery records older than 7 days to keep deduplication compact.
    const cutoff = new Date(now.getTime() - 7 * 86400 * 1000).toISOString();
    await service.rpc("purge_attendance_push_deliveries", { p_cutoff: cutoff });

    const { data: subs, error: subsErr } = await service
      .from("attendance_push_subscriptions")
      .select("id, user_id, endpoint, p256dh, auth, timezone")
      .eq("enabled", true);
    if (subsErr) {
      console.error("Failed loading attendance push subscriptions:", subsErr.message);
      return jsonResponse(500, { error: "Could not read push subscriptions." });
    }
    if (!subs?.length) return jsonResponse(200, { checked: 0, sent: 0 });

    const byUser = new Map<string, typeof subs>();
    for (const sub of subs) {
      const list = byUser.get(sub.user_id) ?? [];
      list.push(sub);
      byUser.set(sub.user_id, list);
    }

    const userIds = Array.from(byUser.keys());
    const { data: syncRows, error: syncErr } = await service
      .from("attendance_sync")
      .select("user_id, payload")
      .in("user_id", userIds);
    if (syncErr || !syncRows?.length) return jsonResponse(200, { checked: userIds.length, sent: 0 });

    let sentCount = 0;
    const expiredIds: string[] = [];

    for (const row of syncRows) {
      const userSubs = byUser.get(row.user_id);
      const subjects = row.payload?.subjects;
      if (!userSubs?.length || !subjects || typeof subjects !== "object") continue;

      const tz = userSubs[0].timezone || "UTC";
      const clock = localClockParts(now, tz);

      for (const [subjectId, subjectRaw] of Object.entries(subjects as Record<string, unknown>)) {
        const subject = subjectRaw as {
          name?: string;
          days?: number[];
          slots?: Record<string, string | string[]>;
          records?: Record<string, string>;
        };
        if (!subject || typeof subject.name !== "string" || !Array.isArray(subject.days)) continue;
        if (!subject.days.includes(clock.weekday)) continue;

        const rawSlot = subject.slots?.[String(clock.weekday)];
        const slots = Array.isArray(rawSlot) ? rawSlot : rawSlot ? [rawSlot] : [];
        for (const slot of slots) {
          const startMin = parseStartMinute(slot);
          if (startMin === null) continue;
          const delta = clock.minuteOfDay - startMin;
          if (delta < 0 || delta > 1) continue;

          const recordKey = `${clock.ymd}T${pad2(Math.floor(startMin / 60))}:${pad2(startMin % 60)}`;
          if (subject.records?.[recordKey] || subject.records?.[clock.ymd]) continue;

          const deliveryKey = `${clock.ymd}#${subjectId}#${startMin}`;
          const { data: claimed, error: claimErr } = await service.rpc("claim_attendance_push_delivery", {
            p_user_id: row.user_id,
            p_delivery_key: deliveryKey,
          });
          if (claimErr || !claimed) continue;

          const payload = {
            title: `Time for ${subject.name}`,
            body: `${slot} · Tap to mark attendance`,
            tag: `donut-class-${subjectId}-${recordKey}`,
            url: "./attendance/#today",
          };
          const results = await Promise.all(userSubs.map(async (sub) => ({ id: sub.id, res: await sendWebPush(sub, payload) })));
          for (const item of results) {
            if (item.res.status === "sent") sentCount++;
            else if (item.res.status === "expired") expiredIds.push(item.id);
          }
        }
      }
    }

    if (expiredIds.length) {
      await service.from("attendance_push_subscriptions").delete().in("id", expiredIds);
    }
    return jsonResponse(200, { checked: syncRows.length, sent: sentCount, cleaned: expiredIds.length });
  }

  if (origin !== allowedOrigin) return jsonResponse(403, { error: "Origin denied." });
  const token = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_.-]+)$/i)?.[1];
  if (!token) return jsonResponse(401, { error: "Sign in to test reminders." }, true);

  const browser = createClient(supabaseUrl, publicKey, {
    auth: sessionOptions,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: identity, error: invalid } = await browser.auth.getUser(token);
  if (invalid || !identity.user) return jsonResponse(401, { error: "Sign in to test reminders." }, true);

  let body: { action?: string; endpoint?: string } | null = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  if (body?.action !== "test") return jsonResponse(400, { error: "Invalid reminder action." }, true);

  const service = createClient(supabaseUrl, serviceKey, { auth: sessionOptions });
  let query = service
    .from("attendance_push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("user_id", identity.user.id)
    .eq("enabled", true);
  if (typeof body.endpoint === "string" && body.endpoint) {
    query = query.eq("endpoint", body.endpoint);
  }
  const { data: subs, error: subErr } = await query;
  if (subErr) {
    console.error("Failed loading test subscription:", subErr.message);
    return jsonResponse(500, { error: "Could not read reminder subscription." }, true);
  }
  if (!subs?.length) {
    return jsonResponse(404, { error: "No active reminder subscription found on this device." }, true);
  }

  let sent = 0;
  let lastDetail = "";
  for (const sub of subs) {
    const result = await sendWebPush(sub, {
      title: "Donut Attendance reminders active",
      body: "You’ll be notified at class time. Tap to open Today’s Class.",
      tag: "donut-class-test",
      url: "./attendance/#today",
    });
    if (result.status === "sent") sent++;
    else {
      lastDetail = result.detail || (result.httpStatus ? `HTTP ${result.httpStatus}` : "");
      if (result.status === "expired") {
        await service.from("attendance_push_subscriptions").delete().eq("id", sub.id);
      }
    }
  }
  return sent > 0
    ? jsonResponse(200, { ok: true, sent }, true)
    : jsonResponse(502, { error: lastDetail ? `Push service rejected the notification (${lastDetail}).` : "Push service rejected the notification." }, true);
});
