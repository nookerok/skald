import { readFileSync } from "node:fs";
import { validateBrowserQaReport } from "../../packages/cli/src/acceptance/browser-qa-contract.ts";

try {
  const path = process.argv[2];
  if (!path || process.argv.length !== 3) throw new Error("Usage: node --import tsx scripts/browser/validate-report.mjs <draft.json>");
  const errors = validateBrowserQaReport(JSON.parse(readFileSync(path, "utf8")));
  if (errors.length) {
    for (const error of errors) console.error(error);
    process.exitCode = 1;
  } else {
    console.log("Browser QA report contract: PASS");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
