import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { spawn } from "./spawn.mjs";

function uint32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

function chunk(id, data) {
  return Buffer.concat([uint32(id), uint32(data.length), data]);
}

function records(entries) {
  return Buffer.concat([
    chunk(0, uint32(entries.length)),
    chunk(1, Buffer.concat(entries.map((entry, index) => chunk(index, entry)))),
  ]);
}

function waypoint(x, levelVertex, gameVertex) {
  const packet = Buffer.alloc(23); // Empty name followed by the packed patrol point.
  packet.writeFloatLE(x, 1);
  packet.writeUInt32LE(levelVertex, 17);
  packet.writeUInt16LE(gameVertex, 21);
  return chunk(1, packet);
}

function fixture() {
  const graphHeader = Buffer.alloc(28);
  graphHeader[0] = 10;
  graphHeader.writeUInt16LE(2, 1);
  graphHeader[27] = 2;
  const graphLevels = ["test_map_1", "test_map_2"].map((name, index) => {
    const fields = Buffer.alloc(30);
    fields[12] = index + 1; // Offset vector, ID, empty section, GUID.
    return Buffer.concat([Buffer.from(name + "\0"), fields]);
  });
  const vertices = Buffer.alloc(2 * 42);
  vertices[24] = 1;
  vertices[42 + 24] = 2;

  const path = Buffer.concat([
    chunk(0, Buffer.from("terrain_job_walk\0")),
    chunk(1, records([
      waypoint(1, 0, 0), waypoint(2, 0xffffffff, 0),
      waypoint(3, 0, 1), waypoint(4, 1, 0), waypoint(5, 0, 5),
    ])),
  ]);
  const names = Buffer.from("smart_terrain\0terrain\0");
  const packet = Buffer.alloc(4 + names.length + 50);
  packet.writeUInt16LE(packet.length - 2, 0);
  packet.writeUInt16LE(1, 2);
  names.copy(packet, 4);
  const start = 4 + names.length;
  packet.writeFloatLE(42, start + 2);
  packet.writeUInt16LE(0x20, start + 34);
  packet.writeUInt16LE(128, start + 36);
  packet.writeUInt16LE(4, start + 46);
  packet.writeUInt16LE(1, start + 48);
  return Buffer.concat([
    chunk(0, uint32(10)),
    chunk(1, records([chunk(1, chunk(0, packet))])),
    chunk(3, records([path])),
    chunk(4, Buffer.concat([graphHeader, ...graphLevels, vertices])),
  ]);
}

test("keeps every waypoint while mapping valid graph references separately", t => {
  const temp = mkdtempSync(join(tmpdir(), "zonem-spawn-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const file = join(temp, "all.spawn");
  const data = fixture();
  writeFileSync(file, data);
  assert.deepEqual(spawn(file), {
    maps: ["test_map_1", "test_map_2"],
    objects: [{ name: "terrain", section: "smart_terrain", map: "test_map_2", pos: [42, 0, 0] }],
    paths: [
      { name: "terrain_job_walk", map: "test_map_1", points: [[1, 0, 0], [4, 0, 0]] },
      { name: "terrain_job_walk", map: "unknown", points: [[2, 0, 0], [5, 0, 0]] },
      { name: "terrain_job_walk", map: "test_map_2", points: [[3, 0, 0]] },
    ],
  });

  writeFileSync(file, data.subarray(0, -1));
  assert.throws(() => spawn(file), /truncated all.spawn chunk 4/);
});
