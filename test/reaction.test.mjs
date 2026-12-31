import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveredFromHit } from '../harness/reaction.mjs';

test('nonlethal hit requires both living models to finish the same flinch', () => {
  const pose = (change = {}, hp = 0.5) => ({ hp, reaction: {
    serial: 1, clip: 'critical_hit_torso_0', length: 334, peak: 0.50, samples: 23, phase: 'idle', ...change,
  } });
  assert.ok(recoveredFromHit([pose(), pose({ phase: 'run' })]));
  for (const other of [undefined, pose({}, 0), pose({ phase: 'hit' }), pose({ phase: 'dying' }),
    pose({ serial: 2 }), pose({ samples: 1 }), pose({ peak: 0 }), pose({clip:'critical_hit_head_0'})])
    assert.equal(recoveredFromHit([pose(), other]), false);
  for (const clip of ['death_init', 'stand_attack_0']) {
    const model = pose({ clip });
    assert.equal(recoveredFromHit([model, model]), false);
  }
  const dead = pose({ clip: 'death_init', phase: 'dead' }, 0);
  assert.equal(recoveredFromHit([dead, dead]), false);
});
