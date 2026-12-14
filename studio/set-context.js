// The "[set] ..." line: the studio's props and marks as the model sees them, short and with ids it can use later.
//
//   [set] floor 12x12 m, x right, z toward the viewer; you: x=0.0 z=0.0 facing 0°;
//   chair1 chair at 1.0,-0.5 facing 90° (seat, entry); table1 table at 0.0,-1.0 facing 0° (top, entry); mark1 "Centre" at 0.0,1.2
//
// Facing is in degrees: 0 faces the viewer (+z), 90 faces right (+x). Positions are metres on the floor.
import { PROP_CATALOG } from './props.js';

const MAX_ITEMS = 12;
const fmt = (n) => (Math.round(n * 10) / 10).toFixed(1);

/** @param set studio/set.js object  @param you { position: [x, z], yaw } where the character stands */
export function describeSet(set, { you = { position: [0, 0], yaw: 0 } } = {}) {
  const parts = [`floor 12x12 m, x right, z toward the viewer`, `you: x=${fmt(you.position[0])} z=${fmt(you.position[1])} facing ${Math.round(you.yaw)}°`];
  const items = [];
  for (const prop of set.props) {
    const sockets = PROP_CATALOG[prop.type].sockets.map((socket) => socket.id).join(', ');
    items.push(`${prop.id} ${prop.type} at ${fmt(prop.position[0])},${fmt(prop.position[2])} facing ${Math.round(prop.yaw)}°${sockets ? ` (${sockets})` : ''}`);
  }
  for (const mark of set.marks) items.push(`${mark.id} "${mark.name}" at ${fmt(mark.position[0])},${fmt(mark.position[2])}`);
  for (const path of set.paths) items.push(`${path.id} "${path.name}" path of ${path.points.length} points from ${fmt(path.points[0][0])},${fmt(path.points[0][1])} to ${fmt(path.points.at(-1)[0])},${fmt(path.points.at(-1)[1])}`);
  if (items.length > MAX_ITEMS) parts.push(...items.slice(0, MAX_ITEMS), `and ${items.length - MAX_ITEMS} more`); else parts.push(...items);
  if (!items.length) parts.push('nothing else on the floor');
  return `[set] ${parts.join('; ')}`;
}
