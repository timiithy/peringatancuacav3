export async function sendOutboundMessage({ gatewayUrl, token, target, text, idempotencyKey }) {
  const response = await fetch(`${gatewayUrl}/tools/invoke`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "x-openclaw-message-channel": "whatsapp",
      "x-openclaw-message-to": target,
    },
    body: JSON.stringify({
      tool: "message",
      action: "send",
      args: { channel: "whatsapp", target, message: text },
      idempotencyKey,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Gateway send returned HTTP ${response.status}`);
  const body = await response.json();
  if (body.ok !== true || body.result?.isError || body.result?.details?.ok === false) {
    throw new Error("Gateway did not confirm the WhatsApp send");
  }
}
