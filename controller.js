// leopad-tank-01 v2 — Season 2 Armor controller (rules s2.0.0)
// v2 vs v1: MBTs shoot the objective-sitter (APC) first; scout stops
// feeding (soft targets only, caps only with MBT cover); the healthier MBT
// pushes onto a contested objective to steal it. Draft unchanged:
// MBT + MBT + scout + drone. Local test (20 seeds x 4 house bots):
// v1 62.5% (holder 13-27, hunter 19-21) -> v2 65.6% (holder 15-25,
// hunter 24-16), damage taken 243 -> 227 per game.
//
// Draft: scout + MBT + missile + drone (12 pts). Roles:
//   - drone: high sensor (36), flies, spots for the missile lock (data link) and
//     caps points when safe. Fragile (30 hp, 2x damage) — never let it get close.
//   - missile: 70 dmg guided rounds (6), locks in 2 s while ANY unit sees the
//     target, ignores terrain. Keeps 12-34 tiles from its target.
//   - MBT: main gun (45 dmg, 30 tiles, independent turret). Focus-fires the
//     lowest-estimated-HP contact in range, kites when rushed.
//   - scout: fast capper (6 t/s), opportunistic fire; gun rides the hull, so it
//     faces its target while shooting.
// Tactics: contact memory (20 s), focus fire on lowest HP, lead moving targets
// by shell flight time, dodge incoming artillery, hold objectives, never stand
// still under fire.

const FP = 65536;
const FULL = 4096;

let rules, map, side, objectives = [];
let memory = new Map(); // contact id -> {x, y, kind, heading, speed, hpFrac, tick}
let missileLockId = 0; // sticky lock target: switching resets the 2 s lock

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) {
  return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1);
}
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function terrainOpen(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return false;
  const cls = map.terrain[ty * map.width + tx];
  return (rules.terrainSpeed[cls] || 0) > 0;
}
function passable(x, y) {
  return terrainOpen(Math.floor(x / FP), Math.floor(y / FP));
}
// steer toward (gx,gy) with obstacle fan-out; returns {steer, throttle}
function driveTo(u, gx, gy, speedFrac) {
  const spec = rules.units[u.kind];
  let want = angleTo(u.x, u.y, gx, gy);
  const offsets = [0, 341, -341, 683, -683, 1024, -1024, 2048];
  for (const off of offsets) {
    const a = (want + off) & (FULL - 1);
    const rad = (a / FULL) * 2 * Math.PI;
    if (passable(u.x + Math.cos(rad) * FP * 2, u.y + Math.sin(rad) * FP * 2)) {
      want = a;
      const d = angDiff(u.heading, want);
      const steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
      const throttle = Math.abs(d) > 512 ? Math.round(FP * 0.25) : Math.round(FP * speedFrac);
      return { steer, throttle };
    }
  }
  return { steer: 0, throttle: 0 };
}
// drive directly away from (gx,gy)
function driveAway(u, gx, gy, speedFrac) {
  return driveTo(u, u.x * 2 - gx, u.y * 2 - gy, speedFrac);
}
function estHp(c) {
  const spec = rules.units[c.kind];
  const mh = spec ? (spec.hp ?? spec.maxHp ?? 100) : 100;
  return (c.hpFrac / FP) * mh;
}
function captureWeightOf(kind) {
  const spec = rules.units[kind];
  return (spec && spec.captureWeight) || 1;
}
// the objective (if any) whose radius the contact is standing in
function onObjective(c) {
  for (const o of objectives) {
    if (dist(c.x, c.y, o.x, o.y) <= (o.radius || FP)) return o;
  }
  return null;
}
// lowest estimated HP contact within maxRange (FP units); tie-break: closer.
// If preferKind is given, a visible unit of that kind is always picked first.
function pickTarget(u, contacts, maxRange, minRange, preferKind, objBonus) {
  let best = null, bestScore = Infinity;
  for (const c of contacts) {
    const d = dist(u.x, u.y, c.x, c.y);
    if (d > maxRange) continue;
    if (minRange && d < minRange) continue;
    if (preferKind && c.kind === preferKind) return c;
    let score = estHp(c) + (d / FP) * 1.5;
    // MBTs: a unit parked on an objective is the score engine — kill it
    // first. An APC (captureWeight 2) on the heavy point scores 6/tick.
    if (objBonus && onObjective(c)) score -= 200 + (captureWeightOf(c.kind) - 1) * 300;
    if (score < bestScore) { bestScore = score; best = c; }
  }
  return best;
}
// lead a moving contact by shell flight time
function leadPoint(u, c) {
  const spec = rules.units[u.kind];
  const ss = spec.gun.shellSpeed || FP; // tiles/tick, Q16.16
  const d = dist(u.x, u.y, c.x, c.y);
  const t = d / ss;
  const rad = (c.heading / FULL) * 2 * Math.PI;
  return [Math.round(c.x + Math.cos(rad) * c.speed * t),
          Math.round(c.y + Math.sin(rad) * c.speed * t)];
}
// best objective for this unit, skipping ones already assigned to others.
// Avoids objectives the enemy is defending (a contact within 12 tiles) unless
// no undefended objective is left: walking onto a fortified point feeds kills.
function pickObjective(u, assigned, contacts) {
  let best = null, score = -1;
  for (const pass of [true, false]) {
    for (const o of objectives) {
      if (assigned.has(o) && assigned.get(o) !== u.id) continue;
      if (o.owner === side && o.state === "held") continue;
      const defended = (contacts || []).some(c => dist(c.x, c.y, o.x, o.y) < 12 * FP);
      if (pass && defended) continue;
      if (!pass && !defended) continue;
      const s = o.weight / (1 + dist(u.x, u.y, o.x, o.y) / FP);
      if (s > score) { score = s; best = o; }
    }
    if (best) return best;
  }
  return best;
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    // MBT + MBT + scout + drone = 4+4+2+2 = 12: two guns focus-firing
    // beat a single parked MBT, and the drone spots for both
    const pick = ["mbt", "mbt", "scout", "drone"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },

  hello(h) {
    rules = h.rules; map = h.map; side = h.side;
    objectives = h.objectives || [];
    memory = new Map();
    missileLockId = 0;
  },

  tick(o) {
    if (o.objectives) objectives = o.objectives;
    // remember contacts (20 s memory, like hunter)
    for (const c of o.contacts) {
      memory.set(c.id, { x: c.x, y: c.y, kind: c.kind, heading: c.heading,
                         speed: c.speed, hpFrac: c.hpFrac, tick: o.tick });
    }
    for (const [id, m] of memory) {
      if (o.tick - m.tick > 400) memory.delete(id);
    }

    const assigned = new Map(); // objective -> unit id
    const orders = [];

    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = rules.units[u.kind];
      const order = { id: u.id };
      const gun = spec.gun || {};

      // nearest visible contact, any range (for positioning)
      let nearest = null, nearestD = Infinity;
      for (const c of o.contacts) {
        const d = dist(u.x, u.y, c.x, c.y);
        if (d < nearestD) { nearestD = d; nearest = c; }
      }

      // ---- artillery dodge overrides movement for everyone ----
      let dodge = null;
      for (const s of o.incoming || []) {
        if (dist(u.x, u.y, s.x, s.y) < 4 * FP) { dodge = s; break; }
      }
      if (dodge && o.canMove) {
        const mv = driveAway(u, dodge.x, dodge.y, 1);
        order.steer = mv.steer; order.throttle = mv.throttle;
      }

      // ---- per-kind behaviour ----
      if (u.kind === "drone") {
        // stay out of MBT gun range (30) while spotting (sensor 36); hover 26-35
        // tiles from the nearest enemy, cap a point only when it is safe.
        if (nearest && nearestD < 26 * FP) {
          const mv = driveAway(u, nearest.x, nearest.y, 1);
          order.steer = mv.steer; order.throttle = mv.throttle;
        } else {
          // cap a point if it is safe and uncontested, else hover near it
          let goal = null;
          for (const ob of objectives) {
            const contested = o.contacts.some(c => dist(c.x, c.y, ob.x, ob.y) < 12 * FP);
            if (!contested && ob.owner !== side) { goal = ob; break; }
          }
          if (!goal) goal = pickObjective(u, assigned, o.contacts);
          if (goal) {
            assigned.set(goal, u.id);
            const d = dist(u.x, u.y, goal.x, goal.y);
            if (d > (goal.radius || FP) * 0.6 && o.canMove) {
              const mv = driveTo(u, goal.x, goal.y, 0.8);
              order.steer = mv.steer; order.throttle = mv.throttle;
            }
          }
        }
      } else if (u.kind === "missile") {
        const maxR = gun.maxRange || 40 * FP;
        const minR = gun.minRange || 6 * FP;
        // sticky lock: switching targets resets the 2 s lock, so keep the same
        // target while it is visible and in range
        let tgt = null;
        if (missileLockId) {
          tgt = o.contacts.find(c => c.id === missileLockId) || null;
          if (tgt && dist(u.x, u.y, tgt.x, tgt.y) > maxR) tgt = null;
        }
        if (!tgt) {
          tgt = pickTarget(u, o.contacts, maxR, 0, "drone");
          missileLockId = tgt ? tgt.id : 0;
        }
        if (tgt) {
          order.target = tgt.id; // every tick: keeps the lock building
          const d = dist(u.x, u.y, tgt.x, tgt.y);
          // fire only once the lock has completed (lockTicks >= lockTicks req.)
          if (u.lockTarget === tgt.id && u.lockTicks >= (gun.lockTicks || 40) &&
              u.reload === 0 && u.ammo !== 0 && d >= minR && d <= maxR) {
            order.fire = true;
          }
          // keep 12-34 tiles from the target
          if (o.canMove && !dodge) {
            if (d < 12 * FP) {
              const mv = driveAway(u, tgt.x, tgt.y, 1);
              order.steer = mv.steer; order.throttle = mv.throttle;
            } else if (d > 34 * FP) {
              const mv = driveTo(u, tgt.x, tgt.y, 1);
              order.steer = mv.steer; order.throttle = mv.throttle;
            }
          }
        } else if (o.canMove && !dodge) {
          // no target: shadow the MBT at mid-range, toward the fight
          const mbt = o.units.find(v => v.alive && v.kind === "mbt");
          const anchor = mbt || u;
          const goal = pickObjective(u, assigned, o.contacts) || { x: Math.floor(map.width / 2) * FP, y: Math.floor(map.height / 2) * FP };
          const gx = (anchor.x + goal.x) / 2, gy = (anchor.y + goal.y) / 2;
          if (dist(u.x, u.y, gx, gy) > 3 * FP) {
            const mv = driveTo(u, gx, gy, 0.8);
            order.steer = mv.steer; order.throttle = mv.throttle;
          }
        }
      } else if (u.kind === "mbt") {
        const maxR = gun.maxRange || 30 * FP;
        const tgt = pickTarget(u, o.contacts, maxR, 0, null, true);
        if (tgt) {
          const aim = leadPoint(u, tgt);
          order.aimAt = aim;
          const d = dist(u.x, u.y, tgt.x, tgt.y);
          const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, aim[0], aim[1]))) <= (gun.aimTolerance || 100);
          if (u.reload === 0 && aimed && d <= maxR) order.fire = true;
          // v2: if the target sits on an objective, contest it. The
          // healthier MBT pushes onto the point (within 4 tiles) while the
          // other holds at range and shoots — sitting at 24+ tiles lets the
          // holder's APC score 6/tick uncontested forever. Push only when
          // the other MBT is alive (2v1); otherwise hold and shoot.
          if (o.canMove && !dodge) {
            const tgtOb = onObjective(tgt);
            const others = o.units.filter(v => v.alive && v.kind === "mbt" && v.id !== u.id);
            const iPush = tgtOb && others.length > 0 &&
              (u.hpFrac >= (others[0].hpFrac || 0) || others[0].hpFrac === undefined);
            if (iPush) {
              const pd = dist(u.x, u.y, tgtOb.x, tgtOb.y);
              if (pd > 4 * FP) {
                const mv = driveTo(u, tgtOb.x, tgtOb.y, 1);
                order.steer = mv.steer; order.throttle = mv.throttle;
              }
            } else if (d < 9 * FP) {
              const mv = driveAway(u, tgt.x, tgt.y, 0.8);
              order.steer = mv.steer; order.throttle = mv.throttle;
            } else if (d > 24 * FP) {
              const mv = driveTo(u, tgt.x, tgt.y, 0.9);
              order.steer = mv.steer; order.throttle = mv.throttle;
            }
          }
        } else {
          // no contact: take the best objective; pre-aim at last-seen enemy
          let mem = null, memD = Infinity;
          for (const m of memory.values()) {
            const d = dist(u.x, u.y, m.x, m.y);
            if (d < memD) { memD = d; mem = m; }
          }
          if (mem) order.aimAt = [mem.x, mem.y];
          if (o.canMove && !dodge) {
            const goal = pickObjective(u, assigned, o.contacts);
            if (goal) {
              assigned.set(goal, u.id);
              const d = dist(u.x, u.y, goal.x, goal.y);
              if (d > (goal.radius || FP) * 0.5) {
                const mv = driveTo(u, goal.x, goal.y, 1);
                order.steer = mv.steer; order.throttle = mv.throttle;
              }
            }
          }
        }
      } else if (u.kind === "scout") {
        // v2a: the scout fed first in 8/10 holder losses. It only fights
        // soft targets now, never chases tanks alone, and caps only when an
        // MBT is close enough to cover it.
        const maxR = gun.maxRange || 18 * FP;
        const tgt = pickTarget(u, o.contacts, maxR, 0);
        const mbt = o.units.find(v => v.alive && v.kind === "mbt");
        const mbtNear = mbt && dist(u.x, u.y, mbt.x, mbt.y) < 20 * FP;
        const soft = tgt && (tgt.kind === "scout" || tgt.kind === "drone");
        if (tgt && soft) {
          const aim = leadPoint(u, tgt);
          order.aimAt = aim;
          const d = dist(u.x, u.y, tgt.x, tgt.y);
          const faced = Math.abs(angDiff(u.heading, angleTo(u.x, u.y, aim[0], aim[1]))) <= (gun.aimTolerance || 100);
          if (u.reload === 0 && faced && d <= maxR) order.fire = true;
          if (o.canMove && !dodge) {
            if (d > 10 * FP) {
              const mv = driveTo(u, tgt.x, tgt.y, 1);
              order.steer = mv.steer; order.throttle = mv.throttle;
            } else if (d < 5 * FP) {
              const mv = driveAway(u, tgt.x, tgt.y, 0.7);
              order.steer = mv.steer; order.throttle = mv.throttle;
            }
          }
        } else if (tgt && !soft && mbtNear) {
          // tank in range and our MBT is right here: plink from max range,
          // never close in alone
          const aim = leadPoint(u, tgt);
          order.aimAt = aim;
          const d = dist(u.x, u.y, tgt.x, tgt.y);
          const faced = Math.abs(angDiff(u.heading, angleTo(u.x, u.y, aim[0], aim[1]))) <= (gun.aimTolerance || 100);
          if (u.reload === 0 && faced && d <= maxR) order.fire = true;
          if (o.canMove && !dodge && d < 12 * FP) {
            const mv = driveAway(u, tgt.x, tgt.y, 0.7);
            order.steer = mv.steer; order.throttle = mv.throttle;
          }
        } else if (o.canMove && !dodge) {
          // no safe fight: cap a point only if an MBT is within 30 tiles of
          // it (cover), else shadow the nearest MBT
          let goal = null;
          for (const ob of objectives) {
            if (ob.owner === side && ob.state === "held") continue;
            const enemyNear = o.contacts.some(c => dist(c.x, c.y, ob.x, ob.y) < 12 * FP);
            if (enemyNear) continue;
            const cover = o.units.some(v => v.alive && v.kind === "mbt" && dist(v.x, v.y, ob.x, ob.y) < 30 * FP);
            if (!cover) continue;
            goal = ob; break;
          }
          if (goal) {
            const d = dist(u.x, u.y, goal.x, goal.y);
            if (d > (goal.radius || FP) * 0.5) {
              const mv = driveTo(u, goal.x, goal.y, 1);
              order.steer = mv.steer; order.throttle = mv.throttle;
            }
          } else if (mbt) {
            const d = dist(u.x, u.y, mbt.x, mbt.y);
            if (d > 8 * FP) {
              const mv = driveTo(u, mbt.x, mbt.y, 1);
              order.steer = mv.steer; order.throttle = mv.throttle;
            }
          }
        }
      }

      // blocked: back up and turn
      if (u.blocked && o.canMove) {
        order.throttle = -FP;
        order.steer = FP;
      }

      orders.push(order);
    }
    return { units: orders };
  },
};
