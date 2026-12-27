import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
export async function run(port, projectId, jobId) {
  const { chromium } = await import(process.env.SA_PLAYWRIGHT_MODULE ?? "playwright");
  const vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    configFile: false,
    server: {
      host: "127.0.0.1",
      port: 19378,
      strictPort: true,
      proxy: { "/api": `http://127.0.0.1:${port}` },
    },
    esbuild: { jsx: "automatic" },
  });
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.SA_CHROME,
      args: ["--renderer-process-limit=1"],
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(8500);
    page.on("pageerror", (e) => console.log(e.message));
    try {
      await vite.listen();
      await page.addInitScript(
        'window.copies=[];Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>window.copies.push(text)}})',
      );
      await page.goto("http://127.0.0.1:19378");
      if (projectId) {
        const thread = page.getByLabel("会话", { exact: true });
        const project = page.getByLabel("选择当前项目");
        await project.selectOption(projectId);
        await thread.waitFor();
        const card = page.locator(`[data-job-id="${jobId}"]`);
        await card.waitFor();
        await page.locator(".agent-textarea").fill("不应串话");
        await thread.selectOption("second");
        await page.getByText("会话二专用", { exact: true }).waitFor();
        assert.equal(await card.count(), 0);
        assert.equal(await page.getByRole("button", { name: "采用上限" }).count(), 0);
        assert.equal(await page.locator(".agent-textarea").inputValue(), "");
        await thread.selectOption("default");
        await card.waitFor();
        await page.reload();
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 820 });
          await card.waitFor();
          assert.equal(await card.count(), 1);
          assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
          await card.locator("summary").first().click();
          await card.getByRole("button", { name: "回到原句" }).first().click();
          await page.locator(".fact-anchor-mark").filter({ hasText: "180" }).first().waitFor();
          if (width === 1280) await page.locator(".rail-item").nth(1).click();
        }
        console.log("SA-05 browser passed");
        return;
      }
      await page.locator(".rail-item").first().click();
      await page.locator(".project-dir-card").filter({ hasText: "SA3泵站" }).click();
      await page.locator(".vault-module-tab").filter({ hasText: "边界" }).click();
      const confirm = page.getByRole("button", { name: "确认", exact: true });
      page.once("dialog", (dialog) => dialog.accept("13米"));
      await confirm.click();
      const undo = page.getByRole("button", { name: /撤销确认「出水口水深范围」/ });
      await undo.waitFor();
      await undo.click();
      await confirm.waitFor();
      await page.locator(".vault-module-tab").filter({ hasText: "草稿" }).click();
      const text = page.locator(".draft-textarea");
      const copyButton = page.locator(".draft-footer-buttons button").first();
      const saveButton = page.locator(".draft-footer-buttons button").last();
      const locked = async () => {
        assert(await copyButton.isDisabled());
        assert(await saveButton.isDisabled());
      };
      await page.getByText("重新审核").first().waitFor();
      await locked();
      await page.locator(".draft-tab").nth(1).click();
      await page.getByText("安全复制", { exact: true }).waitFor();
      await page.route("**/vault/check-redlines", async (route) => {
        const { content } = route.request().postDataJSON();
        if (content === "超时") {
          await new Promise((r) => setTimeout(r, 6300));
          return route.abort();
        }
        if (content === "失败") return route.abort();
        if (content === "零规则")
          return route.fulfill({
            json: {
              passed: true,
              checkedRules: [],
              violations: [],
              credential: "fake",
              expiresAt: Date.now() + 10000,
            },
          });
        if (content === "旧文") {
          const response = await route.fetch();
          await new Promise((r) => setTimeout(r, 900));
          return route.fulfill({ response });
        }
        return route.continue();
      });
      for (const value of ["失败", "零规则", "超时"]) {
        await text.fill(value);
        await locked();
        await page.getByText("重新审核").first().waitFor();
        await locked();
      }
      await text.fill("旧文");
      await page.waitForTimeout(350);
      await text.fill("保证清干净");
      await page.waitForTimeout(1050);
      await locked();
      assert.deepEqual(await page.evaluate(() => window.copies), []);

      await page.route(
        "**/prepare-copy",
        async (route) => {
          const response = await route.fetch();
          await new Promise((r) => setTimeout(r, 500));
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      await text.fill("核对旧查坝稿");
      await page.getByText("安全复制", { exact: true }).waitFor();
      const preparing = page.waitForRequest((r) => r.url().endsWith("/prepare-copy"));
      await copyButton.click();
      await preparing;
      await text.fill("保证清干净");
      await page.waitForTimeout(700);
      await locked();
      assert.deepEqual(await page.evaluate(() => window.copies), []);
      await text.fill("请核对新的查坝方案。");
      await page.getByText("安全复制", { exact: true }).waitFor();
      await copyButton.click();
      await page.getByText("已安全复制", { exact: true }).first().waitFor();
      assert.deepEqual(await page.evaluate(() => window.copies), ["请核对新的查坝方案。"]);
      const response = page.waitForResponse(
        (r) => r.url().endsWith("/api/vault/note") && r.request().method() === "PATCH",
      );
      await saveButton.click();
      assert.equal((await response).status(), 200);
      await page.locator(".draft-footer-meta").getByText("未保存").waitFor({ state: "hidden" });
      assert.equal(await text.inputValue(), "请核对新的查坝方案。");

      console.log("browser passed");
    } catch (e) {
      console.log((await page.locator("body").innerText()).slice(-650));
      throw e;
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
}
