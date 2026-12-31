// Only a living model that resumes locomotion after the same measured hit counts.
// Death, attack and gunfire animations can also move the observed head bone.
export function recoveredFromHit(models) {
  if (models.length !== 2) return false;
  return models.every((model) => {
    const r = model?.reaction;
    return model?.hp > 0 && r?.serial > 0 && r.serial === models[0].reaction.serial &&
      r.clip === models[0].reaction.clip && /^(?:norm_)?critical_hit_(?:head|torso)_0$/.test(r.clip) &&
      r.length > 0 && r.samples >= 2 && r.peak > 0.012 && ['idle', 'walk', 'run'].includes(r.phase);
  });
}
