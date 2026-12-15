import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const core = require('./static/js/ar-core.js');
const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(fs.readFileSync(
  path.join(here, 'tests/fixtures/ar_tracking_trace.json'),
  'utf8'
));

let state = core.createTrackingState(0);
for (const event of fixture.events) {
  state = core.transitionTrackingState(state, event, event.at, fixture.config);
  assert.equal(state.name, event.expect, `state at ${event.at}ms`);
}

const strong = core.confidenceScore({
  visibility: 0.9, presence: 0.9, geometry: 0.9, maskSupport: 0.8, motion: 0.9
});
const weak = core.confidenceScore({
  visibility: 0.2, presence: 0.3, geometry: 0.4, maskSupport: 0.2, motion: 0.3
});
assert.ok(strong > weak);
assert.ok(strong <= 1 && weak >= 0);

const mapping = core.coverMapping(1920, 1080, 400, 600);
for (const mirrored of [false, true]) {
  const source = { x: 0.23, y: 0.71 };
  const display = core.normalizedToDisplay(source, mapping, 400, mirrored);
  const roundTrip = core.displayToNormalized(display, mapping, 400, mirrored);
  assert.ok(Math.abs(roundTrip.x - source.x) < 1e-9);
  assert.ok(Math.abs(roundTrip.y - source.y) < 1e-9);
}

const constantVelocity = [
  { x: 0, y: 0, t: 0 },
  { x: 10, y: 5, t: 10 },
  { x: 20, y: 10, t: 20 },
  { x: 30, y: 15, t: 30 }
];
assert.ok(core.motionResidual(constantVelocity) < 1e-9);
assert.ok(core.motionResidual([
  ...constantVelocity.slice(0, 3),
  { x: 42, y: 5, t: 30 }
]) > 5);

const previous = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 5 }];
const current = [{ x: 4, y: -2 }, { x: 15, y: -2 }, { x: 9.5, y: 3.5 }];
const transform = core.robustSimilarity(previous, current);
assert.ok(Math.abs(transform.dx - 4.5) <= 0.5);
assert.ok(Math.abs(transform.dy + 2) < 1e-9);
assert.ok(transform.scale > 1.05 && transform.scale < 1.15);

const roi = core.footRoi({ x: 10, y: 15, shoeW: 100, shoeH: 40 }, 320, 240);
assert.equal(roi.left, 0);
assert.ok(roi.right <= 320 && roi.bottom <= 240);

console.log('AR core behavioral regression tests passed.');
