import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverInstances, sha256Hex } from "../service/discovery.mjs";
import { buildCliEnv } from "../service/ratelimit.mjs";

test("discoverInstances supports both antigravity-acp and antigravity-cli isolated tokens and deduplicates shared ones", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-disc-"));
  try {
    const defaultHome = path.join(tmp, ".gemini");
    const t3Providers = path.join(tmp, ".t3", "userdata", "providers", "antigravity");
    const t3Settings = path.join(tmp, ".t3", "userdata", "settings.json");

    fs.mkdirSync(path.join(defaultHome, "antigravity-cli"), { recursive: true });
    fs.writeFileSync(path.join(defaultHome, "antigravity-cli", "antigravity-oauth-token"), "");
    fs.mkdirSync(t3Providers, { recursive: true });

    // Instance 1: T3 Code native layout (antigravity-acp/antigravity-oauth-token)
    const acpIsolatedDir = path.join(t3Providers, sha256Hex("antigravity_acp"));
    const acpToken = path.join(acpIsolatedDir, "antigravity-acp", "antigravity-oauth-token");
    fs.mkdirSync(path.dirname(acpToken), { recursive: true });
    fs.writeFileSync(acpToken, "");

    // Instance 2: CLI layout (antigravity-cli/antigravity-oauth-token)
    const cliIsolatedDir = path.join(t3Providers, sha256Hex("antigravity_cli"));
    const cliToken = path.join(cliIsolatedDir, "antigravity-cli", "antigravity-oauth-token");
    fs.mkdirSync(path.dirname(cliToken), { recursive: true });
    fs.writeFileSync(cliToken, "");

    // Instance 3: no own token file -> deduplicated into default.sharedWith
    const sharedDir = path.join(t3Providers, sha256Hex("antigravity"));
    fs.mkdirSync(path.join(sharedDir, "antigravity-acp"), { recursive: true });

    // Instance 4: symlink to defaultHome -> deduplicated into default.sharedWith
    const symlinkDir = path.join(t3Providers, sha256Hex("antigravity_link"));
    fs.symlinkSync(defaultHome, symlinkDir);

    // Instance 5: disabled -> ignored
    const disabledDir = path.join(t3Providers, sha256Hex("antigravity_disabled"));
    fs.mkdirSync(path.join(disabledDir, "antigravity-acp"), { recursive: true });
    fs.writeFileSync(path.join(disabledDir, "antigravity-acp", "antigravity-oauth-token"), "");

    fs.writeFileSync(
      t3Settings,
      JSON.stringify({
        providerInstances: {
          antigravity: { driver: "antigravity", displayName: "Antigravity", enabled: true },
          antigravity_acp: { driver: "antigravity", displayName: "Work ACP", enabled: true },
          antigravity_cli: { driver: "antigravity", displayName: "Work CLI", enabled: true },
          antigravity_link: { driver: "antigravity", displayName: "Linked", enabled: true },
          antigravity_disabled: { driver: "antigravity", displayName: "Disabled", enabled: false },
          codex: { driver: "codex", enabled: true },
        },
      }),
    );

    const list = discoverInstances({
      homeDir: tmp,
      defaultGeminiHome: defaultHome,
      t3SettingsPath: t3Settings,
      t3ProvidersDir: t3Providers,
    });

    assert.equal(list.length, 3);
    assert.equal(list[0].id, "default");
    assert.equal(list[0].isolated, false);
    assert.deepEqual(
      list[0].sharedWith.map((s) => s.id),
      ["t3:antigravity", "t3:antigravity_link"],
    );

    // Verify antigravity-acp isolation creates token symlink and sets AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1
    const homesRoot = path.join(tmp, "virtual-homes");
    const acpInst = list.find((i) => i.id === "t3:antigravity_acp");
    assert.equal(acpInst.tokenSourceSubdir, "antigravity-acp");
    const acpEnv = buildCliEnv(acpInst, { HOME: tmp, GEMINI_HOME: "/bad", ANTIGRAVITY_LS_ADDRESS: "x" }, homesRoot);
    assert.equal(acpEnv.GEMINI_HOME, undefined);
    assert.equal(acpEnv.ANTIGRAVITY_LS_ADDRESS, undefined);
    assert.equal(acpEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
    assert.equal(
      fs.readlinkSync(path.join(acpEnv.HOME, ".gemini", "antigravity-cli", "antigravity-oauth-token")),
      acpToken,
    );

    // Verify antigravity-cli isolation symlinks `.gemini` directly
    const cliInst = list.find((i) => i.id === "t3:antigravity_cli");
    assert.equal(cliInst.tokenSourceSubdir, "antigravity-cli");
    const cliEnv = buildCliEnv(cliInst, { HOME: tmp }, homesRoot);
    assert.equal(cliEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
    assert.equal(fs.readlinkSync(path.join(cliEnv.HOME, ".gemini")), cliIsolatedDir);

    // Verify custom/other ACP profile directory discovery
    const otherAcpDir = path.join(tmp, "other-acp-profile");
    fs.mkdirSync(path.join(otherAcpDir, "antigravity-acp"), { recursive: true });
    fs.writeFileSync(path.join(otherAcpDir, "antigravity-acp", "antigravity-oauth-token"), "");
    const listWithExtra = discoverInstances({
      homeDir: tmp,
      defaultGeminiHome: defaultHome,
      t3SettingsPath: t3Settings,
      t3ProvidersDir: t3Providers,
      extraInstances: [{ id: "zed", label: "Zed ACP", dir: otherAcpDir }],
    });
    const extraInst = listWithExtra.find((i) => i.id === "acp:zed");
    assert.ok(extraInst);
    assert.equal(extraInst.source, "acp");
    assert.equal(extraInst.isolated, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('preserves CLI refreshes until the source ACP login changes', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-session-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tokenPath = path.join(root, 'source');
  fs.writeFileSync(tokenPath, '');
  const inst = { isolated: true, id: 'test', configDir: root, tokenSourceSubdir: 'antigravity-acp', tokenPath };
  const prepare = () => buildCliEnv(inst, {}, root);
  const login = path.join(prepare().HOME, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
  const replacement = path.join(root, 'replacement');
  fs.writeFileSync(replacement, '');
  fs.renameSync(replacement, login);
  prepare();
  assert.ok(fs.lstatSync(login).isFile());
  fs.writeFileSync(replacement, '');
  fs.renameSync(replacement, tokenPath);
  prepare();
  assert.equal(fs.readlinkSync(login), tokenPath);
});
