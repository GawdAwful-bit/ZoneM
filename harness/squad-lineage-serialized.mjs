import { isDeepStrictEqual } from 'node:util';

const check = (value, message = 'Invalid Monolith lineage save layout') => { if (!value) throw Error(message); };

// The stopped DX11 save stores one LZO1X stream after the 12-byte save header.
function unpack(save) {
  check(save.length >= 16 && save.readUInt32LE(0) === 0xffffffff && save.readUInt32LE(4) === 6);
  const size = save.readUInt32LE(8);
  check(size > 0 && size <= 32 * 1024 * 1024);
  const input = save.subarray(12), output = Buffer.alloc(size);
  let read = 0, written = 0, priorLiterals = 0;
  function byte() {
    check(read < input.length);
    return input[read++];
  }
  function length(value, base) {
    if (value) return value;
    let next = byte();
    while (!next) { base += 255; next = byte(); }
    return base + next;
  }
  function literals(count) {
    check(read + count <= input.length && written + count <= size);
    input.copy(output, written, read, read + count);
    read += count;
    written += count;
  }
  if (input[0] > 17) {
    const initial = byte() - 17;
    literals(initial);
    priorLiterals = Math.min(initial, 4);
  }
  for (;;) {
    const code = byte();
    let offset, count, tail = code & 3;
    if (code < 16) {
      if (!priorLiterals) {
        literals(length(code, 15) + 3);
        priorLiterals = 4;
        continue;
      }
      const afterLiteralRun = priorLiterals === 4;
      offset = 1 + (code >> 2) + (byte() << 2) + (afterLiteralRun ? 2048 : 0);
      count = afterLiteralRun ? 3 : 2;
    } else if (code >= 64) {
      offset = 1 + ((code >> 2) & 7) + (byte() << 3);
      count = (code >> 5) + 1;
    } else {
      const far = code < 32;
      count = length(code & (far ? 7 : 31), far ? 7 : 31) + 2;
      const first = byte(), second = byte();
      offset = (first >> 2) + (second << 6);
      if (far) {
        offset += (code & 8) << 11;
        if (!offset) {
          check(code === 17 && first === 0 && second === 0 && read === input.length && written === size);
          return output;
        }
        offset += 16384;
      } else offset++;
      tail = first & 3;
    }
    check(offset <= written && written + count <= size);
    for (let i = 0; i < count; i++, written++) output[written] = output[written - offset];
    literals(tail);
    priorLiterals = tail;
  }
}

function registry(data) {
  let offset = 0;
  while (offset + 8 <= data.length) {
    const id = data.readUInt32LE(offset), start = offset + 8, end = start + data.readUInt32LE(offset + 4);
    check(end <= data.length);
    if (id === 2) return data.subarray(start, end);
    offset = end;
  }
  throw Error('Missing Monolith ALife object registry');
}

/** Recover additional corpse ammo from the exact generation selected by the controller. */
export function serializedCorpseAmmo(native, { primary, deadId }) {
  const data = registry(unpack(native));
  const original = new Set(primary.members.flatMap(row => row.items.map(item => item.id)));
  check(data.length >= 4 && data.readUInt32LE(0) <= 100_000);
  const items = new Map();
  let offset = 4;
  function packet(type) {
    check(offset + 2 <= data.length);
    const end = offset + 2 + data.readUInt16LE(offset);
    check(end >= offset + 4 && end <= data.length);
    const payload = data.subarray(offset + 2, end);
    offset = end;
    check(payload.readUInt16LE(0) === type);
    return payload;
  }
  for (let i = 0; i < data.readUInt32LE(0); i++) {
    const spawn = packet(1), update = packet(0);
    const sectionEnd = spawn.indexOf(0, 2), nameEnd = spawn.indexOf(0, sectionEnd + 1);
    check(sectionEnd >= 3 && nameEnd > sectionEnd && nameEnd + 39 <= spawn.length);
    const id = spawn.readUInt16LE(nameEnd + 29), parentId = spawn.readUInt16LE(nameEnd + 31);
    if (parentId !== deadId || original.has(id)) continue;
    const section = spawn.toString('ascii', 2, sectionEnd), name = spawn.toString('ascii', sectionEnd + 1, nameEnd);
    check(/^ammo_[a-z0-9_.]+$/.test(section) && name === section + id && !items.has(id) && id > 0 && id < 65535 && items.size < 128 &&
      spawn.readUInt16LE(nameEnd + 37) === 128 && update.length >= 4, 'Unverified serialized corpse inventory');
    // CSE_ALifeItemAmmo appends a_elapsed to both STATE_Write and UPDATE_Write.
    const rounds = spawn.readUInt16LE(spawn.length - 2);
    check(rounds === update.readUInt16LE(update.length - 2), 'Serialized corpse ammo counts disagree');
    items.set(id, { id, parentId, name, section, kind: 'box', rounds });
  }
  check(offset === data.length);
  return [...items.values()].sort((a, b) => a.id - b.id);
}

export function verifySerializedCorpseAmmo(native, baseline) {
  check(isDeepStrictEqual(serializedCorpseAmmo(native, baseline), baseline.corpseAmmo),
    'Darkscape export changed serialized corpse ammo');
}
