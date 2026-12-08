const allowedWords = new Set(
  "show get list count check report activity active usage installs devices downloads clicks product products all donut converts convert island boosts boost adblocker ad blocker attendance macos windows android web last days days week month audit log events recent find user account lookup send resend verify verification email password reset to for on in the 7 30 90 email_ref".split(" "),
);
const products = ["all", "convert", "island", "boost", "ad-blocker", "attendance"];
const actions = ["activity", "audit", "find", "reset_password", "resend_verification", "unsupported"];

export async function interpretAdminRequest(prompt: string, apiKey: string, request = fetch) {
  const emails = [...new Set(prompt.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)?.map(email => email.toLowerCase()) || [])];
  if (emails.length > 1) return { action: "unsupported", email: null, days: 30, product: "all" };
  const normalized = prompt.toLowerCase();
  const redacted = emails.length ? normalized.replaceAll(emails[0], " email_ref ") : normalized;
  const words = redacted.match(/[a-z0-9_]+/g)?.filter(word => allowedWords.has(word)) || [];
  if (!words.length) return { action: "unsupported", email: null, days: 30, product: "all" };
  const response = await request("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent", {
    method: "POST",
    signal: AbortSignal.timeout(12000),
    redirect: "error",
    headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: "Classify one Donut Studio admin task using only the provided vocabulary. Use activity for product metrics, audit for audit summary, find for an account lookup, reset_password or resend_verification only for an explicit request for that email action. Account actions require email_ref. Use unsupported when unclear. Default to all products and 30 days." }] },
      contents: [{ role: "user", parts: [{ text: words.join(" ") }] }],
      generationConfig: {
        responseMimeType: "application/json",
        maxOutputTokens: 384,
        thinkingConfig: { thinkingLevel: "MINIMAL" },
        responseJsonSchema: { type: "object", properties: {
          action: { type: "string", enum: actions },
          product: { type: "string", enum: products },
          days: { type: "integer", enum: [7, 30, 90] },
        }, required: ["action", "product", "days"] },
      },
    }),
  });
  if (!response.ok) throw new Error("Provider unavailable");
  const result = await response.json();
  const text = result.candidates?.[0]?.content?.parts?.filter((part: { text?: string; thought?: boolean }) => !part.thought).map((part: { text?: string }) => part.text).join("");
  const plan = JSON.parse(text || "{}");
  if (!actions.includes(plan.action) || !products.includes(plan.product) || ![7, 30, 90].includes(plan.days)) {
    throw new Error("Invalid provider response");
  }
  const tokens = new Set(words);
  if ((plan.action === "reset_password" && !(tokens.has("reset") && tokens.has("password"))) ||
      (plan.action === "resend_verification" && !(tokens.has("verification") || tokens.has("verify"))) ||
      (["find", "reset_password", "resend_verification"].includes(plan.action) && !emails.length)) {
    return { action: "unsupported", email: null, days: 30, product: "all" };
  }
  return { action: plan.action, email: emails[0] || null, days: plan.days, product: plan.product };
}
