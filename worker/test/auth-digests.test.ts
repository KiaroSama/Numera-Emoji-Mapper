import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyWebhook } from "../src/auth";

afterEach(() => vi.unstubAllGlobals());

describe("webhook authentication", () => {
    it("uses the Workers comparator on two fixed-length digests even for unequal input sizes", async () => {
        const compare = vi.fn((_left: ArrayBuffer, _right: ArrayBuffer) => false);
        const stub = { digest: crypto.subtle.digest.bind(crypto.subtle), timingSafeEqual: compare };
        vi.stubGlobal("crypto", { subtle: stub });
        const request = new Request("https://worker.invalid/tg/general", {
            headers: { "X-Telegram-Bot-Api-Secret-Token": "short" },
        });
        const secret = "a-longer-expected-secret";
        expect(await verifyWebhook(request, secret)).toBe(false);
        expect(compare).toHaveBeenCalledTimes(1);
        expect(compare.mock.calls[0].map((value) => value.byteLength)).toEqual([32, 32]);
    });
});
