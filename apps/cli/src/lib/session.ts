import { sessionEnded } from "./api.js";
import { performLogin } from "./auth-flow.js";
import { getEndedSession, isAuthenticated } from "./config.js";
import { notAuthenticated } from "./errors.js";
import { ask, canSetUp } from "./prompt.js";
import { info } from "./ui.js";
import { formatAge } from "./variables-cache.js";

/**
 * Call before the work of any command that needs an account. Someone at a
 * terminal signs in right here and the command carries on. A script gets the
 * error. `renew: false` skips the network for commands that may not need it.
 * Resolves to true when they signed in just now.
 */
export async function requireSession({ renew = true } = {}): Promise<boolean> {
  const signedOut = async () =>
    !isAuthenticated() || (renew && (await sessionEnded()));

  if (!canSetUp()) {
    if (!isAuthenticated()) throw notAuthenticated();
    return false;
  }
  if (!(await signedOut())) return false;

  info(whySignedOut());
  const { signIn } = await ask("Run `envpilot login`.")([
    { type: "confirm", name: "signIn", message: "Sign in now?", default: true },
  ]);
  if (!signIn) throw notAuthenticated();
  // Another terminal may have signed in while this one waited for an answer.
  if (await signedOut()) await performLogin();
  return true;
}

function whySignedOut(): string {
  const ended = getEndedSession();
  if (!ended) return "You are not signed in.";
  if (!ended.signedInAt) return "Your session has ended.";
  const lastUsed = ended.renewedAt ?? ended.signedInAt;
  return `Your session has ended. You signed in ${formatAge(ended.signedInAt)} and last used it ${formatAge(lastUsed)}.`;
}
