import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fitDecoder } from "../../src/lib/garmin/fitLimits.mjs";
import { requireR1 } from "../../src/lib/garmin/routineContracts.server";

// Fail startup before a single debit. Only the reviewed standalone layer is
// eligible. The bounded decoder thread independently checks the profile.
export async function qualifyOwnerSdk() {
  const root = new URL("../garmin-fit-local/node_modules/@garmin/fitsdk/", import.meta.url);
  const lock = JSON.parse(await readFile(new URL("../../../package-lock.json", root), "utf8"));
  const approved = lock.packages["node_modules/@garmin/fitsdk"];
  requireR1(
    lock.lockfileVersion === 3 &&
      approved.version === "21.222.0" &&
      approved.resolved === "https://registry.npmjs.org/@garmin/fitsdk/-/fitsdk-21.222.0.tgz" &&
      approved.integrity ===
        "sha512-YIo/bPfvENuBKECsAT0wWromTy66Yxw3UqRB1FuAJIs8KMoJCkVPgqnUanFxkZwcAXgIN2qXaeFeRt7rvYlB0g==",
  );
  const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  const license = await readFile(new URL("LICENSE.txt", root));
  requireR1(
    pkg.name === "@garmin/fitsdk" &&
      pkg.version === fitDecoder.profileVersion &&
      createHash("sha256").update(license).digest("hex") ===
        "6cc7ff94b5afc8c3a2b14aeb3e90da97a9fb6c8d40644304da94df5cf56428cf",
  );
  const sdk = await import(new URL("src/index.js", root).href);
  const { major, minor, patch, type } = sdk.Profile.version;
  requireR1(
    [major, minor, patch].join(".") === fitDecoder.profileVersion &&
      type === "Release" &&
      typeof sdk.Decoder === "function" &&
      typeof sdk.Stream === "function",
  );
}
