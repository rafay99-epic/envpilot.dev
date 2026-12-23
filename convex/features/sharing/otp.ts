import { v } from "convex/values";
import { action } from "../../_generated/server";
import { internal } from "../../_generated/api";

const OTP_SPACE = 1_000_000;

/** A uniform 6-digit code: values past the last full range are redrawn. */
function generateOtp(): string {
  const limit = Math.floor(2 ** 32 / OTP_SPACE) * OTP_SPACE;
  const draw = new Uint32Array(1);
  do {
    crypto.getRandomValues(draw);
  } while (draw[0] >= limit);
  return (draw[0] % OTP_SPACE).toString().padStart(6, "0");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

/**
 * Email a share recipient their one-time code (PUBLIC, no session). The code
 * is generated here and leaves only by email, so a caller can never learn or
 * choose it. The answer is always null: it never says whether the email is a
 * recipient or whether the send worked.
 */
export const requestOtp = action({
  args: { token: v.string(), email: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const email = args.email.toLowerCase().trim();
    const otp = generateOtp();
    const { emailMatched } = await ctx.runMutation(
      internal.features.sharing.mutations._storeOtp,
      { token: args.token, email, otpHash: await sha256Hex(otp) }
    );
    if (emailMatched) {
      const sent = await ctx.runAction(
        internal.features.emails.emails.sendShareOtpEmail,
        { to: email, otp }
      );
      if (!sent.success) console.error("share_otp_email_failed", sent.error);
    }
    return null;
  },
});
