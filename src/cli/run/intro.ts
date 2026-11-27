import { buildStepDisplayParamPairs, formatNamedParamsForDisplay } from "../shared/format-params.js";
import { colorize, formatJaiphRunningBannerLines } from "./display";
import { styleKeywordLabel, formatRunningBottomLine } from "./progress";
import type { jaiphModule } from "../../types";

/** Pre-launch banner for the interactive `jaiph run` tree. */
export function writeRunningBanner(fileBase: string): void {
  process.stdout.write(formatJaiphRunningBannerLines(fileBase));
}

/**
 * Write the root `def main` row (with its dimmed param suffix) and, on a TTY,
 * the initial running bottom line that the progress session then updates.
 */
export function writeWorkflowRootLabel(
  mod: jaiphModule,
  runArgs: string[],
  colorEnabled: boolean,
  isTTY: boolean,
): void {
  const rootLabel = "def main";
  const mainWf = mod.defs.find((w) => w.name === "main");
  const rootParamsSuffix =
    runArgs.length > 0
      ? colorize(
          formatNamedParamsForDisplay(
            buildStepDisplayParamPairs(runArgs, mainWf?.params, { positionalStyle: "numeric" }),
          ),
          "dim",
          colorEnabled,
        )
      : "";
  process.stdout.write(`${styleKeywordLabel(rootLabel)}${rootParamsSuffix}\n`);
  if (isTTY) {
    process.stdout.write("\n" + formatRunningBottomLine("main", 0));
  }
}
