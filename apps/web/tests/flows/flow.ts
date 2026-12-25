import { test as base, expect, type Page } from "@playwright/test";

import { WEB_URL } from "../stack/config";
import type { Person } from "../world";

export { expect };

type Browse = {
  /** Opens a browser signed in as this person, recorded on its own video. */
  signIn: (person: Pick<Person, "workosId" | "name">) => Promise<Page>;
  /** Opens a browser with nobody signed in. */
  signedOut: () => Promise<Page>;
};

export const test = base.extend<
  Browse & { open: (name: string) => Promise<Page> }
>({
  open: async ({ browser }, provide, testInfo) => {
    const opened: Array<{ name: string; page: Page }> = [];
    await provide(async (name) => {
      const size = { width: 1280, height: 800 };
      const context = await browser.newContext({
        baseURL: WEB_URL,
        viewport: size,
        reducedMotion: "reduce",
        recordVideo: { dir: testInfo.outputPath("videos"), size },
      });
      const page = await context.newPage();
      opened.push({ name, page });
      return page;
    });
    for (const { name, page } of opened) {
      await testInfo.attach(`last frame: ${name}`, {
        body: await page.screenshot({ type: "jpeg", quality: 70 }),
        contentType: "image/jpeg",
      });
      await page.context().close();
      const video = await page.video()?.path();
      if (video) {
        await testInfo.attach(`video: ${name}`, {
          path: video,
          contentType: "video/webm",
        });
      }
    }
  },
  signIn: async ({ open }, provide) => {
    await provide(async ({ workosId, name }) => {
      const page = await open(name);
      // The real sign-in: the app sends the browser to WorkOS, which sends
      // it back with a code the app exchanges for a session.
      await page.goto("/dashboard");
      await page.getByLabel("User id").fill(workosId);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForURL(`${WEB_URL}/dashboard`);
      return page;
    });
  },
  signedOut: async ({ open }, provide) => {
    await provide(() => open("signed out"));
  },
});

/** A variable's row in the project list. */
export function variableRow(page: Page, key: string) {
  return page.locator("div.px-6.py-4").filter({ hasText: key });
}

/** Fills and submits the Add Variable drawer; development is preselected. */
export async function addVariable(
  page: Page,
  variable: { key: string; value: string; environment?: string }
): Promise<void> {
  await page.getByRole("button", { name: "Add Variable" }).click();
  const drawer = page.getByRole("dialog");
  await drawer.locator("#key").fill(variable.key);
  await drawer.locator("#value").fill(variable.value);
  if (variable.environment) {
    await drawer
      .getByRole("button", { name: "development", exact: true })
      .click();
    await drawer
      .getByRole("button", { name: variable.environment, exact: true })
      .click();
  }
  await drawer.getByTestId("variable-submit").click();
  await expect(drawer).toBeHidden();
}
