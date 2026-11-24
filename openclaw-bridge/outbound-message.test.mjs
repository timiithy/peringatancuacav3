import { afterEach, expect, mock, test } from "bun:test";
import { sendOutboundMessage } from "./outbound-message.mjs";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("sends the backend text directly with a stable delivery key and handles gateway rejection", async () => {
  const request = {
    gatewayUrl: "http://test-gateway", token: "test-token", target: "120363400000000000@g.us",
    text: "> Lapor ombak besar\n\n🔴 BAHAYA (EKSTREM)", idempotencyKey: "stream-entry-to-target",
  };
  globalThis.fetch = mock(async (url, options) => {
    expect(url).toBe("http://test-gateway/tools/invoke");
    expect(JSON.parse(options.body)).toEqual({
      tool: "message", action: "send", args: { channel: "whatsapp", target: request.target, message: request.text },
      idempotencyKey: request.idempotencyKey,
    });
    return Response.json({ ok: true });
  });
  await sendOutboundMessage(request);

  globalThis.fetch = mock(async () => Response.json({ ok: true, result: { isError: true } }));
  await expect(sendOutboundMessage(request)).rejects.toThrow("did not confirm");
});
