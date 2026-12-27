import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
async function pickOption(page, trigger, target) {
  await trigger.click();
  const listId = await trigger.getAttribute("aria-controls");
  const list = listId ? page.locator(`[id="${listId}"]`) : page.getByRole("listbox").last();
  await list.waitFor();
  if (typeof target === "string") {
    await list.locator(`[role="option"][data-value="${target}"]`).click();
  } else {
    await list.getByRole("option", { name: target.label }).click();
  }
}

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
      const nav = (name) => page.locator(".rail-item").filter({ hasText: name }).click();
      if (jobId === "SA-08" || jobId === "SA-09") {
        await nav("项目");
        await page.locator(".project-dir-card").filter({ hasText: "SA8泵站" }).click();
        const progress = page.getByLabel("客户决策", { exact: true });
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 830 });
          await progress.locator("summary").click();
          await progress.getByText(/计划 · 时间待核/).waitFor();
          await progress.locator("summary").click();
          assert(await progress.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        }
        const tabs = page.locator(".vault-module-tab");
        await tabs.filter({ hasText: "详细进度" }).click();
        const axis = page.locator(".project-timeline-axis");
        await axis.getByText("已确认", { exact: true }).first().waitFor();
        await axis
          .locator(".tl-axis-item")
          .filter({ hasText: "请确认查坝范围" })
          .getByText("待确认", { exact: true })
          .first()
          .waitFor();
        await tabs.filter({ hasText: "概览" }).click();
        await progress.getByRole("button", { name: /吕师傅/ }).click();
        const prep = page.getByRole("tab", { name: "沟通准备" });
        await prep.waitFor();
        if (jobId === "SA-09") {
          await prep.click();
          const box = page.locator(".contact-prep textarea");
          await box.waitFor();
          const original = await box.inputValue();
          assert.match(original, /点位|逐点/);
          const copy = page.locator(".contact-prep").getByRole("button", { name: "复制正文" });
          await copy.click();
          await page.waitForFunction(() => window.copies.length === 1);
          assert.deepEqual(await page.evaluate(() => window.copies), [original]);
          await box.fill(`${original}保证清干净`);
          await page.getByText(/包含报价、其他项目/).waitFor();
          assert(await copy.isDisabled());
          await page.setViewportSize({ width: 1280, height: 830 });
          await box.fill(`${original}谢谢！`);
          await page.getByRole("button", { name: "保存修订" }).click();
          await page.getByText(/修订记录（1）/).waitFor();
          assert.equal(await box.inputValue(), `${original}谢谢！`);
          const close = page.getByRole("button", { name: "关闭人物卡片" });
          await close.click();
          const follow = page.locator(".next-action-hero .todo-evidence-details").first();
          await follow.locator("summary").click();
          await follow.getByRole("button", { name: "沟通准备" }).click();
          await box.waitFor();
          assert.equal(await box.inputValue(), `${original}谢谢！`);
          await close.click();
          await nav("人物");
          for (const mode of ["图谱", "列表"]) {
            await page.getByRole("button", { name: mode, exact: true }).click();
            await page
              .locator(mode === "图谱" ? ".svg-person-card" : ".directory-card-click")
              .first()
              .click();
            await prep.click();
            const projects = page
              .locator(".contact-prep")
              .getByRole("combobox", { name: "选择项目" });
            await pickOption(page, projects, projectId);
            await box.waitFor();
            assert.equal(await box.inputValue(), `${original}谢谢！`);
            await pickOption(page, projects, { label: "SA2 · SA2泵站" });
            await page.waitForFunction(() =>
              document.querySelector(".contact-prep textarea")?.value.includes("6–7"),
            );
            assert.doesNotMatch(await box.inputValue(), /11–12|谢谢/);
            await close.click();
          }
        }
        console.log(jobId, "browser passed");
        return;
      }
      if (jobId === "SA-07") {
        const rows = page.locator(".todo-row");
        await page.getByText("另有 1 件逾期").click();
        await rows.nth(3).waitFor();
        assert.equal(await rows.count(), 4);
        await page.getByText("返回今日").click();
        await rows.nth(3).waitFor({ state: "detached" });
        assert.equal(await rows.count(), 3);
        const row = rows.first();
        const key = await row.getAttribute("data-action");
        await row.locator("summary").first().click();
        await row.locator('[name="note"]').fill("维修框架清单");
        await row.locator('[name="at"]').fill("2035-12-25T10:00");
        const saved = page.waitForResponse(
          (r) => r.request().method() === "PATCH" && r.url().includes("/actions/"),
        );
        await row.getByText("确认记录").click();
        assert.equal((await saved).status(), 200);
        await page
          .locator(`[data-action="${key}"]`)
          .getByText(/跟进 · 等待中/)
          .waitFor();
        await page.reload();
        await page
          .getByText(/等待中 1/)
          .first()
          .waitFor();
        await page.setViewportSize({ width: 390, height: 820 });
        await page.getByText("全部待办", { exact: true }).click();
        await page.getByRole("tab", { name: "等待中" }).click();
        await page.locator(`[data-action="${key}"]`).waitFor();
        assert.equal(await rows.count(), 1);
        assert(
          await page.locator(".sales-todos").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        );
        await rows.first().getByText("进项目").click();
        await page
          .getByText(/跟进 · 等待中/)
          .first()
          .waitFor({ state: "attached" });
        await nav("Agent");
        await page
          .getByText(/记录跟进 ·/)
          .first()
          .click();
        await page
          .getByText(/跟进 · 等待中/)
          .first()
          .waitFor();
        await page.route("**/api/today", (route) => route.abort());
        await nav("今日");
        await page.getByRole("alert").filter({ hasText: "读取失败" }).waitFor();
        await page.unroute("**/api/today");
        await page.getByRole("button", { name: "重试", exact: true }).click();
        await page.getByText("另有 1 件逾期").waitFor();
        console.log("SA-07 browser passed");
        return;
      }
      if (projectId) {
        await nav("Agent");
        const thread = page.getByRole("combobox", { name: "会话", exact: true });
        const project = page.getByRole("combobox", { name: "选择当前项目" });
        await pickOption(page, project, projectId);
        await thread.waitFor();
        const card = page.locator(`[data-job-id="${jobId}"]`);
        await card.waitFor();
        await page.locator(".agent-textarea").fill("不应串话");
        await pickOption(page, thread, "second");
        await page.getByText("会话二专用", { exact: true }).waitFor();
        assert.equal(await card.count(), 0);
        assert.equal(await page.getByRole("button", { name: "采用上限" }).count(), 0);
        assert.equal(await page.locator(".agent-textarea").inputValue(), "");
        await pickOption(page, thread, "default");
        await card.waitFor();
        await page.reload();
        await nav("Agent");
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 820 });
          await card.waitFor();
          assert.equal(await card.count(), 1);
          assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
          await card.locator("summary").first().click();
          await card.getByRole("button", { name: "回到原句" }).first().click();
          await page.locator(".fact-anchor-mark").filter({ hasText: "180" }).first().waitFor();
          if (width === 1280) await nav("Agent");
        }
        console.log("SA-05 browser passed");
        return;
      }
      await nav("项目");
      await page.locator(".project-dir-card").filter({ hasText: "SA3泵站" }).click();
      await page.locator(".vault-module-tab").filter({ hasText: "知识库" }).click();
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
