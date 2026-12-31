import { relative } from "node:path";

import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult,
} from "@playwright/test/reporter";

/**
 * One line per finished test with the run's progress first, for CI logs:
 *   [ 37/159  23%] ok      e2e/flow.spec.ts › a student checks out (2.1s)
 * A test counts once, on its last attempt: a failure that is retried prints "retry" and does
 * not move the count. In a sharded run the total is this shard's tests only.
 */
export default class ProgressReporter implements Reporter {
  private total = 0;
  private done = 0;
  private width = 1;

  onBegin(_config: FullConfig, suite: Suite): void {
    this.total = suite.allTests().length;
    this.width = String(this.total).length;
    console.log(`Running ${this.total} tests`);
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const final =
      result.status === "passed" || result.status === "skipped" || result.retry >= test.retries;
    if (final) this.done += 1;
    const label = final ? STATUS[result.status] : "retry";
    const pct = this.total ? Math.floor((this.done * 100) / this.total) : 100;
    const count = `${String(this.done).padStart(this.width)}/${this.total}`;
    const file = relative(process.cwd(), test.location.file).replace(/\\/g, "/");
    const title = test.titlePath().slice(3).join(" › ");
    const secs = (result.duration / 1000).toFixed(1);
    console.log(
      `[${count} ${String(pct).padStart(3)}%] ${label.padEnd(7)} ${file} › ${title} (${secs}s)`,
    );
    // A final failure's error goes in the log too, as the list reporter's would.
    if (final && (result.status === "failed" || result.status === "timedOut")) {
      for (const error of result.errors) console.log(indent(error.stack ?? error.message ?? ""));
    }
  }

  onEnd(result: FullResult): void {
    console.log(`Finished ${this.done}/${this.total} tests: ${result.status}`);
  }

  printsToStdio(): boolean {
    return true;
  }
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
}

const STATUS: Record<TestResult["status"], string> = {
  passed: "ok",
  failed: "FAILED",
  timedOut: "TIMEOUT",
  skipped: "skipped",
  interrupted: "stopped",
};
