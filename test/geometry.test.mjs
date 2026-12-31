import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { move } from '../src/world.mjs';
import { createClearance } from '../src/clearance.mjs';
import { trace } from '../src/simulation.mjs';
import { loadGeometry } from '../src/geometry.mjs';

function writeFloats(buffer, offset, values) {
  for (const [index, value] of values.entries()) buffer.writeFloatLE(value, offset + 4 * index);
}

function makeGraph() {
  const nodes = [
    { x: 3, z: 4, y: 0, links: [null, null, 1, null] },
    { x: 4, z: 4, y: 0, links: [0, null, 2, null] },
    { x: 5, z: 4, y: 0, links: [1, null, null, null] },
    { x: 5, z: 4, y: 3, links: [null, null, null, null] },
  ];
  const graph = Buffer.alloc(56 + nodes.length * 23);
  graph.writeUInt32LE(10, 0);
  graph.writeUInt32LE(nodes.length, 4);
  writeFloats(graph, 8, [1, 8, -4, -2, -4, 4, 6, 4]);
  for (const [index, node] of nodes.entries()) {
    const at = 56 + 23 * index;
    let packed = 0n;
    for (const [direction, id] of node.links.entries()) packed |= BigInt(id ?? 0x7fffff) << BigInt(direction * 23);
    graph.writeBigUInt64LE(packed & 0xffffffffffffffffn, at);
    graph.writeUInt32LE(Number(packed >> 64n), at + 8);
    graph.writeUIntLE(node.x * 9 + node.z, at + 18, 3);
    graph.writeUInt16LE(Math.round((node.y + 2) / 8 * 65535), at + 21);
  }
  return graph;
}

function makeCollision(wallX = 0) {
  const quads = [
    [[wallX, 0, -2], [wallX, 2, -2], [wallX, 2, 2], [wallX, 0, 2]],
    [[-5, 0, -5], [5, 0, -5], [5, 0, 5], [-5, 0, 5]],
    [[-2.5, 0, -1], [-2.5, 0.3, -1], [-2.5, 0.3, 1], [-2.5, 0, 1]],
    [[1, 0, 2.4], [2, 0, 2.4], [2, 1.5, 4.4], [1, 1.5, 4.4]],
  ];
  const vertices = quads.flat();
  const triangles = quads.flatMap((_, index) => {
    const base = index * 4;
    return [[base, base + 1, base + 2], [base, base + 2, base + 3]];
  });
  const startTriangles = 36 + vertices.length * 12;
  const collision = Buffer.alloc(startTriangles + triangles.length * 16);
  collision.writeUInt32LE(4, 0);
  collision.writeUInt32LE(vertices.length, 4);
  collision.writeUInt32LE(triangles.length, 8);
  writeFloats(collision, 12, [-5, -4, -5, 5, 6, 5]);
  for (const [index, vertex] of vertices.entries()) writeFloats(collision, 36 + index * 12, vertex);
  for (const [index, triangle] of triangles.entries()) {
    for (const [corner, vertex] of triangle.entries()) {
      collision.writeUInt32LE(vertex, startTriangles + index * 16 + corner * 4);
    }
  }
  return collision;
}

function makeFixture(t, graph = makeGraph(), collision = makeCollision()) {
  const parent = tmpdir();
  const folder = mkdtempSync(join(parent, 'zonem-geometry-'));
  t.after(() => {
    if (dirname(folder) === parent) rmSync(folder, { recursive: true, force: true });
  });
  writeFileSync(join(folder, 'level.ai'), graph);
  writeFileSync(join(folder, 'level.cform'), collision);
  return folder;
}

const pose = (x, y = 0, z = 0) => ({ x, y, z, level: 'l01_escape' });

test('blocks a static wall from either side without trapping a pose on the face', (t) => {
  const geometry = loadGeometry(makeFixture(t));
  assert.equal(geometry.allows(pose(-1), pose(1)), false);
  assert.equal(geometry.allows(pose(1), pose(-1)), false);
  assert.equal(geometry.allows(pose(-1), pose(-0.8)), true);
  assert.equal(geometry.allows(pose(-1), pose(0)), true);
  assert.equal(geometry.allows(pose(0), pose(-1)), true);
  assert.equal(geometry.allows(pose(0), pose(0)), true);
  assert.equal(geometry.allows(pose(-1, 0, -3), pose(1, 0, -3)), true);
});

test('allows short steps, slopes, jumps and movement on a different height layer', (t) => {
  const geometry = loadGeometry(makeFixture(t));
  assert.equal(geometry.allows(pose(-3), pose(-2, 0.3)), true);
  assert.equal(geometry.allows(pose(1.5, 0, 2.5), pose(1.5, 0, 4.5)), true);
  assert.equal(geometry.allows(pose(-1), pose(-1, 2)), true);
  assert.equal(geometry.allows(pose(-1, 3), pose(1, 3)), true);
  assert.equal(geometry.nearestNode(pose(1, 3), { maxVertical: 0.1 }).id, 3);
  assert.equal(geometry.nearestNode(pose(1, 0), { maxVertical: 0.1 }).id, 2);
  assert.equal(geometry.nearestNode(pose(0, 3), { radius: 0.1, maxVertical: 0.1 }), null);
  assert.equal(geometry.stats.stackedColumns, 1);
  assert.equal(geometry.stats.directedLinks, 4);
});

test('rejects non-finite, out-of-world and wrong-map poses', (t) => {
  const geometry = loadGeometry(makeFixture(t));
  assert.equal(geometry.allows(pose(-1), pose(7)), false);
  assert.equal(geometry.allows(pose(-1, -6), pose(-1)), false);
  assert.equal(geometry.allows(pose(-1), pose(-1, 12)), false);
  assert.equal(geometry.allows(pose(-1), pose(-1, 0, NaN)), false);
  assert.equal(geometry.allows(pose(-1), { ...pose(-1), level: 'l02_garbage' }), false);
  assert.equal(geometry.allows(pose(-1), { x: -1, y: 0, z: 0 }), true);
});

test('keeps Cordon and Garbage movement and sight queries on their own geometry', (t) => {
  const cordon = loadGeometry(makeFixture(t));
  const garbage = loadGeometry(makeFixture(t, makeGraph(), makeCollision(2)), 'l02_garbage');
  const inGarbage = (x, y = 0, z = 0) => ({ x, y, z, level: 'l02_garbage' });
  assert.equal(cordon.allows(pose(-1), pose(1)), false);
  assert.equal(garbage.allows(inGarbage(-1), inGarbage(1)), true);
  assert.equal(garbage.allows(inGarbage(1), inGarbage(3)), false);
  assert.equal(garbage.allows(inGarbage(-1), { x: 1, y: 0, z: 0 }), true);
  assert.equal(garbage.allows(pose(-1), inGarbage(1)), false);
  assert.equal(garbage.allows(inGarbage(-1), pose(1)), false);
  assert.equal(cordon.allows(inGarbage(-1), inGarbage(-1)), false);
  assert.equal(cordon.clearShot(pose(-1, 1), pose(1, 1)), false);
  assert.equal(garbage.clearShot(inGarbage(-1, 1), inGarbage(1, 1)), true);
  assert.equal(garbage.clearShot(inGarbage(1, 1), inGarbage(3, 1)), false);
  assert.equal(garbage.clearShot(inGarbage(-1, 1), pose(1, 1)), false);
  assert.equal(garbage.nearestNode(inGarbage(1, 3), { maxVertical: 0.1 }).id, 3);
});

test('accepts other canonical zone names and rejects invalid labels before loading files', (t) => {
  const marsh = loadGeometry(makeFixture(t), 'k00_marsh');
  assert.equal(marsh.allows({ ...pose(-1), level: 'k00_marsh' }, { x: -0.9, y: 0, z: 0 }), true);
  for (const level of ['', '../l01_escape', 'l01/escape', 'l01_escape\n', 'L02_GARBAGE', null, 1]) {
    assert.throws(() => loadGeometry('files are intentionally absent', level), /Invalid geometry level name/);
  }
});

test('rejects malformed inputs instead of creating an incomplete validator', (t) => {
  const truncated = makeGraph().subarray(0, 56);
  assert.throws(() => loadGeometry(makeFixture(t, truncated)), /level.ai layout/);
  const collision = makeCollision();
  collision.writeUInt32LE(999, 36 + collision.readUInt32LE(4) * 12);
  assert.throws(() => loadGeometry(makeFixture(t, makeGraph(), collision)), /level.cform triangle index/);
});

test('projectile rays hit the floor, roof underside and ramps while movement retains its wall policy', t=>{
  const g=loadGeometry(makeFixture(t));
  for(const [a,b] of [
    [pose(1,-1),pose(1,1)],
    [pose(1,-1),pose(3,1)],
    [pose(-3,-0.005),pose(-2,1)],
    [pose(1.5,0.75,2.2),pose(1.5,0.75,4.5)],
  ]){
    assert.equal(g.clearShot(a,b),false);
    assert.equal(g.clearShot(b,a),false);
    assert.equal(g.allows(a,b),true);
  }
  assert.equal(g.clearShot(pose(1,0),pose(1,2)),true);
  assert.equal(g.clearShot(pose(1,1),pose(3,1)),true);
  assert.equal(g.clearShot(pose(1,-1),pose(1,-1)),true);
});

test('diagonals crossing tile edges and corners hit walls from either direction', t=>{
  const g=loadGeometry(makeFixture(t));
  for (const x of [-4.5,4.5]) for (const z of [-4.5,4.5]) {
    const a=pose(x,1,z), b=pose(-x,1,-z);
    assert.equal(g.clearShot(a,b),false);
    assert.equal(g.allows(a,b),false);
    assert.equal(g.clearShot({...a,y:3},{...b,y:3}),true);
  }
});

test('the authoritative shot query discards a body behind another storey',t=>{
  const g=loadGeometry(makeFixture(t));
  const shooter={...pose(1,0,-1),yaw:0};
  const target={...pose(1,-2,1),id:'downstairs',kind:'s',hp:1};
  const ray=[1,1.5,-1,0,-Math.SQRT1_2,Math.SQRT1_2];
  assert.equal(trace(shooter,ray,[target]),target);
  assert.equal(trace(shooter,ray,[target],g),undefined);
  const sameFloor={...target,y:0};
  assert.equal(trace(shooter,[1,1.5,-1,0,0,1],[sameFloor],g),sameFloor);
});

test('stock bush surfaces allow movement in both directions without opening trunk, shot or interaction checks', t => {
  for (const id of [37,95,39,0]) {
    const collision=makeCollision();
    const surface=36+collision.readUInt32LE(4)*12;
    for (let i=0;i<2;i++) collision.writeUInt16LE(id|0xc000,surface+i*16+12);
    const geometry=loadGeometry(makeFixture(t,makeGraph(),collision),'l01_escape',{
      createPlayerMoveCheck(mesh,level,options) {
        const {sweep}=createClearance(mesh,level,options);
        return (a,b,stance)=>sweep(a,b,stance).clear;
      },
    });
    const bush=id===37||id===95;
    for(const sign of [-1,1]){
      const from=pose(-sign), to=pose(sign);
      const player={pose:from,ack:0,credit:2,movedAt:0};
      assert.equal(move(player,{...to,seq:1},100,geometry),bush?undefined:'OBSTRUCTED');
      assert.equal(player.ack,bush?1:0);
      assert.equal(geometry.allows(from,to),false);
      assert.equal(geometry.clearShot(pose(-sign,1),pose(sign,1)),false);
    }
  }
});

test('stock Rookie Village half-metre movement crossings preserve solid cover', {
  skip: !process.env.ZONEM_CORDON_GEOMETRY,
}, () => {
  const g=loadGeometry(process.env.ZONEM_CORDON_GEOMETRY);
  let blocked=0, passable=0;
  for(let x=-234;x<-212;x+=0.25) for(let z=-178;z<-145;z+=0.25) {
    const node=g.nearestNode({x,y:-20,z},{radius:0.6,maxVertical:2});
    if (!node) continue;
    const a=pose(x,node.y,z), b=pose(x+0.5,node.y,z);
    if (g.allows(a,b)) continue;
    blocked++;
    if (!g.allowsMovement(a,b)) continue;
    passable++;
    for (const [from,to] of [[a,b],[b,a]]) {
      const player={pose:from,ack:0,credit:1,movedAt:0};
      assert.equal(move(player,{...to,seq:1},100,g),undefined);
      assert.equal(g.clearShot({...from,y:from.y+0.85},{...to,y:to.y+0.85}),false);
    }
  }
  assert.deepEqual({blocked,passable},{blocked:227,passable:99});
});
