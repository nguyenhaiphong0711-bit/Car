import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const available = spawnSync("g++", ["--version"]).status === 0;
test(
  "native firmware protocol prevents duplicate and pre-reboot command execution",
  { skip: !available },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "sepcs-cpp-"));
    try {
      const binary = join(
        dir,
        process.platform === "win32" ? "protocol.exe" : "protocol",
      );
      execFileSync("g++", [
        "-std=c++11",
        "-Wall",
        "-Wextra",
        "-Werror",
        fileURLToPath(
          new URL("../firmware/command_protocol.cpp", import.meta.url),
        ),
        "-o",
        binary,
      ]);
      assert.equal(execFileSync(binary, { encoding: "utf8" }), "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("gateway and slave wire structures stay identical and ACK frames fit ESP-NOW", async () => {
  const { readFile } = await import("node:fs/promises");
  const board = await readFile(
      new URL("../../firmware/board/board.ino", import.meta.url),
      "utf8",
    ),
    master = await readFile(
      new URL(
        "../../firmware/esp8266_display/esp8266_display.ino",
        import.meta.url,
      ),
      "utf8",
    );
  for (const name of [
    "SepcsEspNowStatus",
    "SepcsEspNowCmd",
    "SepcsSlotCompact",
  ]) {
    const extract = (s) =>
      s
        .match(
          new RegExp(
            "struct __attribute__\\(\\(packed\\)\\) " +
              name +
              " \\{([\\s\\S]*?)\\};",
          ),
        )[1]
        .replace(/\/\/[^\n]*/g, "")
        .replace(/\s+/g, "");
    assert.equal(extract(board), extract(master));
  }
  const id = "11111111-1111-4111-8111-111111111111",
    boot = "a".repeat(32),
    seq = 9007199254740991;
  for (const body of [
    {
      slotId: "A01",
      pillarState: "CHARGING",
      targetBootId: boot,
      commandSeq: seq,
      commandId: id,
    },
    { ackRequest: id, targetBootId: boot, commandSeq: seq },
    {
      protocolVersion: 3,
      commandId: id,
      deviceBootId: boot,
      commandSeq: seq,
      status: "BOOT_MISMATCH",
    },
  ])
    assert.ok(Buffer.byteLength(JSON.stringify(body)) <= 200);
});

test("Arduino sketches carry their local protocol header for standalone compilation", async () => {
  const { readFile } = await import("node:fs/promises");
  const canonical = await readFile(
    new URL("../../firmware/shared/CommandProtocol.h", import.meta.url),
    "utf8",
  );
  for (const name of ["board", "demo"])
    assert.equal(
      (
        await readFile(
          new URL(`../../firmware/${name}/CommandProtocol.h`, import.meta.url),
          "utf8",
        )
      ).replace(/\r\n/g, "\n"),
      canonical.replace(/\r\n/g, "\n"),
    );
});
