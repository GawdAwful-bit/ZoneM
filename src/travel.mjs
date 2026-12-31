// Stock 1.5.3 sr_teleport_sections paths, read from patrol and ALife
// on the host. Use the native arrival points from all.spawn.
const routes = [
  [
    { level: 'l01_escape', x: 27.48445, y: 16.519125, z: 681.51361, yaw: Math.PI },
    { level: 'l02_garbage', x: 30.43136, y: 0.48908, z: -326.70212, yaw: 0 },
  ],
  [
    { level: 'l01_escape', x: -162.1927, y: -2.85156, z: 329.85889, yaw: Math.PI },
    { level: 'l02_garbage', x: -152.62482, y: 2.25462, z: -297.91269, yaw: 0 },
  ],
];
const exits = [
  [
    [28.541, 16.519, 686.043],
    [31.243, 18.003, 694.07],
  ],
  [
    [-174.462, 2.993, 336.36],
    [-167.335, -7.35, 386.654],
  ],
];
export function destination(pose, level) {
  const side = pose.level === 'l01_escape' ? 0 : 1;
  for (const [i, route] of routes.entries()) {
    const from = route[side],
      to = route[1 - side];
    if (pose.level !== from.level || level !== to.level) continue;
    const near = ([x, y, z]) => Math.hypot(pose.x - x, pose.y - y, pose.z - z) <= 18;
    if (near([from.x, from.y, from.z]) || (!side && exits[i].some(near))) return { ...to };
  }
}

// The stock confirmation script moves the actor to a silent level changer.
// Keep the last accepted position until Monolith reports the destination.
export function enteringChanger(pose, next) {
  const forward = pose.level === 'l01_escape';
  const to = destination(pose, forward ? 'l02_garbage' : 'l01_escape');
  if (!to) return false;
  const index = routes.findIndex((route) =>
    route.some((point) => point.level === to.level && point.x === to.x),
  );
  const [x, y, z] = forward
    ? exits[index][1]
    : [
        [38.087, 0.456, -339.488],
        [-153.806, 2.29, -306.689],
      ][index];
  return Math.hypot(next.x - x, next.y - y, next.z - z) < 2;
}
