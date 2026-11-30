/**
 * axe-core checks. The suite fails only on `serious` and `critical` violations that are not in ALLOWLIST; everything axe finds
 * (all impacts, allowlisted or not) is attached to the test as JSON so it can be triaged without re-running.
 *
 * ALLOWLIST: every entry needs a reason and ideally a pointer to where it is tracked. Remove entries as the app is fixed.
 */
import AxeBuilder from "@axe-core/playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { ARTIFACTS_DIR } from "./env.ts";

export interface Allow { rule: string; /** only for nodes matching this CSS selector (part of axe's target) */ target?: RegExp; reason: string }

export const ALLOWLIST: Allow[] = [
  { rule: "scrollable-region-focusable", target: /cm-scroller/, reason: "CodeMirror scroller has tabindex=-1; the editor content inside it is the focusable element (keyboard access works): axe false positive" },
];

export async function checkA11y(page: Page, testInfo: TestInfo, name: string, opts: { include?: string; extraAllow?: Allow[]; disableRules?: string[] } = {}) {
  let builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]);
  if (opts.include) builder = builder.include(opts.include);
  if (opts.disableRules?.length) builder = builder.disableRules(opts.disableRules);
  const results = await builder.analyze();
  const report = JSON.stringify(results.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl, nodes: v.nodes.map((n) => ({ target: n.target, html: n.html.slice(0, 200), summary: n.failureSummary })) })), null, 2);
  await testInfo.attach(`axe-${name}.json`, { body: report, contentType: "application/json" });
  mkdirSync(join(ARTIFACTS_DIR, "a11y"), { recursive: true });
  writeFileSync(join(ARTIFACTS_DIR, "a11y", `${testInfo.project.name}-${name}.json`), report);
  const allow = [...ALLOWLIST, ...(opts.extraAllow ?? [])];
  const blocking = results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({ ...v, nodes: v.nodes.filter((n) => !allow.some((a) => a.rule === v.id && (!a.target || a.target.test(n.target.join(" "))))) }))
    .filter((v) => v.nodes.length > 0);
  const summary = blocking.map((v) => `${v.id} (${v.impact}): ${v.help}\n   ${v.nodes.slice(0, 4).map((n) => `${n.target.join(" ")}  ${n.html.slice(0, 100)}`).join("\n   ")}`).join("\n");
  if (blocking.length && !process.env.E2E_A11Y_REPORT_ONLY) throw new Error(`serious/critical accessibility violations on "${name}" (full report attached as axe-${name}.json):\n${summary}`);
}
