import { Command } from "commander";
import { success, info } from "../lib/ui.js";
import {
  revokeDeviceSession,
  revokeDeviceSessionForAccount,
} from "../lib/api.js";
import {
  clearAuth,
  forgetEndedSession,
  isAuthenticated,
  getActiveAccount,
  listAccounts,
  removeAccount,
} from "../lib/config.js";
import { handleError } from "../lib/errors.js";

export const logoutCommand = new Command("logout")
  .description("Log out from Envpilot")
  .option("--all", "Log out of every authenticated account")
  .action(async (options) => {
    try {
      if (!isAuthenticated()) {
        forgetEndedSession();
        info("You are not logged in.");
        return;
      }

      if (options.all) {
        const accounts = listAccounts();
        const revocations: Promise<void>[] = [];

        for (const account of accounts) {
          if (account.sessionId) {
            revocations.push(
              revokeDeviceSessionForAccount(account, account.sessionId)
            );
          }
        }

        await Promise.all(revocations);

        for (const account of accounts) {
          removeAccount(account.id);
        }

        clearAuth();

        success(`Logged out of all ${accounts.length} accounts.`);
        return;
      }

      const activeAccount = getActiveAccount();

      if (activeAccount?.sessionId) {
        await revokeDeviceSession(activeAccount.sessionId);
      }

      const { newActiveId } = clearAuth();

      success(
        `Logged out${activeAccount?.user.email ? ` ${activeAccount.user.email}` : ""}.`
      );

      if (newActiveId) {
        const remaining = listAccounts();
        const newActive = remaining.find((a) => a.id === newActiveId);
        info(`Now active: ${newActive?.user.email ?? newActiveId}`);
      } else {
        info("No accounts remaining.");
      }
    } catch (err) {
      await handleError(err);
    }
  });
