export interface AdminGeminiHandlers {
  getUsers: (search: string, limit: number) => Promise<unknown>;
  getActivity: (days: number, product: string) => Promise<unknown>;
  getAuditLog: (limit: number) => Promise<unknown>;
  proposeEmail: (email: string, action: "reset_password" | "resend_verification") => Promise<unknown>;
}

export interface AdminAttachment {
  name: string;
  mimeType: string;
  data: string;
}

export interface ChatTurn {
  prompt: string;
  reply: string;
}

const functionDeclarations = [
  {
    name: "get_users",
    description: "List or search Donut Studio registered accounts (sorted newest first by joined timestamp), including which apps and platforms each user uses or downloaded. Use this to answer who is the newest member, which apps a user uses, account counts, verification status, last sign-in, or look up a user by name or email.",
    parameters: {
      type: "object",
      properties: {
        search: { type: "string", description: "Optional name or email filter. Leave empty to list newest accounts." },
        limit: { type: "integer", description: "Max rows to return (1 to 40, default 15)." },
      },
    },
  },
  {
    name: "get_activity",
    description: "Read Donut Studio product activity: signed-in active users (with exact names/emails/platforms including Donut Attendance), signed-in downloads, anonymous active device counts, and download clicks by product and platform.",
    parameters: {
      type: "object",
      properties: {
        days: { type: "integer", enum: [7, 30, 90], description: "Lookback window in days (7, 30, or 90)." },
        product: {
          type: "string",
          enum: ["all", "convert", "island", "boost", "ad-blocker", "attendance"],
          description: "Specific product or 'all'.",
        },
      },
    },
  },
  {
    name: "get_audit_log",
    description: "Read recent administrative account actions (password resets, verification emails, account removals) and outcomes.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "Max recent events to return (1 to 30, default 10)." },
      },
    },
  },
  {
    name: "propose_account_email",
    description: "Prepare a password reset or verification email approval button for a single non-protected Donut Studio user email when the admin explicitly asks to send one.",
    parameters: {
      type: "object",
      properties: {
        email: { type: "string", description: "Target user email address." },
        action: { type: "string", enum: ["reset_password", "resend_verification"] },
      },
      required: ["email", "action"],
    },
  },
];

export async function runAdminGemini(
  {
    prompt,
    attachment,
    history,
    apiKey,
    handlers,
  }: {
    prompt: string;
    attachment?: AdminAttachment;
    history: ChatTurn[];
    apiKey: string;
    handlers: AdminGeminiHandlers;
  },
  request = fetch,
): Promise<{ message: string; proposed?: { user: { id: string; email: string }; action: string } }> {
  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
  for (const turn of history.slice(-10)) {
    contents.push({ role: "user", parts: [{ text: turn.prompt }] });
    contents.push({ role: "model", parts: [{ text: turn.reply }] });
  }

  const currentParts: Array<Record<string, unknown>> = [];
  if (attachment) {
    currentParts.push({ inlineData: { mimeType: attachment.mimeType, data: attachment.data } });
  }
  const userText = prompt.trim() || (attachment
    ? `Analyze this attached file (${attachment.name}) and summarize its key details.`
    : "");
  currentParts.push({ text: attachment ? `[Attached file: ${attachment.name}]\n${userText}` : userText });
  contents.push({ role: "user", parts: currentParts });

  let proposed: { user: { id: string; email: string }; action: string } | undefined;

  for (let round = 0; round < 5; round++) {
    const response = await request("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent", {
      method: "POST",
      signal: AbortSignal.timeout(25000),
      redirect: "error",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{
            text: "You are Donut AI, a full-capability Gemini assistant inside the Donut Studio Admin console. You can answer ANY question on any topic (general knowledge, coding, math, writing, explanations, troubleshooting, uploaded images/PDFs, etc.) clearly and helpfully. You also have live read-only tools for Donut Studio admin data (users, newest members, product activity, audit log, and proposing account email approvals). Whenever the admin asks about Donut Studio users, newest member, activity, or audit logs, call the appropriate tool(s) first and answer accurately from the live data returned. Never invent user emails or metrics, and never claim to have sent an email directly (only prepare a review button via propose_account_email when requested).",
          }],
        },
        contents,
        tools: [{ functionDeclarations }],
        generationConfig: {
          maxOutputTokens: 1500,
          thinkingConfig: { thinkingLevel: "MINIMAL" },
        },
      }),
    });

    if (!response.ok) {
      throw new Error("Gemini could not complete this request right now.");
    }

    const result = await response.json();
    const candidateContent = result.candidates?.[0]?.content;
    const parts = Array.isArray(candidateContent?.parts) ? candidateContent.parts : [];
    const functionCalls = parts.filter((part: { functionCall?: { name: string; args?: Record<string, unknown> } }) => Boolean(part.functionCall));

    if (!functionCalls.length) {
      const replyText = parts
        .filter((part: { text?: string; thought?: boolean }) => !part.thought && typeof part.text === "string")
        .map((part: { text?: string }) => part.text)
        .join("")
        .trim();
      if (!replyText) throw new Error("Gemini returned an empty response.");
      return { message: replyText, proposed };
    }

    contents.push({ role: "model", parts });

    const responseParts: Array<Record<string, unknown>> = [];
    for (const part of functionCalls) {
      const call = part.functionCall;
      const args = call.args || {};
      let toolResult: unknown;
      try {
        if (call.name === "get_users") {
          const search = typeof args.search === "string" ? args.search : "";
          const limit = typeof args.limit === "number" ? Math.max(1, Math.min(40, Math.round(args.limit))) : 15;
          toolResult = await handlers.getUsers(search, limit);
        } else if (call.name === "get_activity") {
          const days = args.days === 7 || args.days === 90 ? args.days : 30;
          const product = typeof args.product === "string" ? args.product : "all";
          toolResult = await handlers.getActivity(days, product);
        } else if (call.name === "get_audit_log") {
          const limit = typeof args.limit === "number" ? Math.max(1, Math.min(30, Math.round(args.limit))) : 10;
          toolResult = await handlers.getAuditLog(limit);
        } else if (call.name === "propose_account_email") {
          const email = typeof args.email === "string" ? args.email.trim().toLowerCase() : "";
          const action = args.action === "resend_verification" ? "resend_verification" : "reset_password";
          const outcome = await handlers.proposeEmail(email, action) as { proposed?: { user: { id: string; email: string }; action: string } };
          if (outcome?.proposed) proposed = outcome.proposed;
          toolResult = outcome;
        } else {
          toolResult = { error: "Unknown tool" };
        }
      } catch (err) {
        toolResult = { error: err instanceof Error ? err.message : "Tool failed" };
      }
      responseParts.push({
        functionResponse: {
          name: call.name,
          response: { result: toolResult },
        },
      });
    }
    contents.push({ role: "user", parts: responseParts });
  }

  throw new Error("Gemini took too many steps to answer. Try asking more directly.");
}
