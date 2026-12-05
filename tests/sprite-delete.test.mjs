/**
 * Acceptance tests for sprite deletion consistency across the physics world,
 * group membership and contact state.
 *
 * Run with: npm test
 *    (or)   node --test tests/*.test.mjs
 */

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createQ5Play, step } from './helpers/q5play-harness.mjs';

let q;

beforeEach(async () => {
	q = await createQ5Play();
});

describe('Sprite.delete() contact-state consistency', () => {
	test('collision queries return false/0 once the target is deleted and never resume counting', () => {
		const a = new q.Sprite(0, 0, 40, 40);
		const b = new q.Sprite(15, 0, 40, 40); // overlapping a

		a.collides(b);
		step(q);
		assert.equal(a.collides(b), true);
		assert.equal(a.colliding(b), 1);

		step(q);
		assert.ok(a.colliding(b) >= 2, 'overlap frame count should keep advancing while in contact');

		b.delete();

		// target deleted: every query goes straight to its falsey/zero value
		assert.equal(a.collides(b), false);
		assert.equal(a.colliding(b), 0);
		assert.equal(a.collided(b), false);

		// self deleted as well
		assert.equal(b.collides(a), false);
		assert.equal(b.colliding(a), 0);

		const framesAfterDelete = a.colliding(b);
		step(q, 3);
		assert.equal(
			a.colliding(b),
			framesAfterDelete,
			'a deleted sprite must not keep accumulating contact frame counts'
		);
		assert.equal(a.colliding(b), 0);
	});

	test('overlap queries return false/0 once the target is deleted and counters stop', () => {
		const a = q.Sprite.withSensor(100, 0, 40, 40);
		const b = q.Sprite.withSensor(100, 0, 40, 40);

		a.overlaps(b);
		step(q);
		assert.equal(a.overlaps(b), true);
		assert.equal(a.overlapping(b), 1);
		step(q);
		assert.ok(a.overlapping(b) >= 2);

		b.delete();

		assert.equal(a.overlaps(b), false);
		assert.equal(a.overlapping(b), 0);
		assert.equal(a.overlapped(b), false);
		assert.equal(b.overlaps(a), false);
		assert.equal(b.overlapping(a), 0);

		step(q, 3);
		assert.equal(a.overlapping(b), 0, 'overlap frame counts must not advance after delete');
	});

	test('the surviving sprite no longer holds a contact ledger entry for the deleted sprite', () => {
		const a = new q.Sprite(0, 0, 40, 40);
		const b = new q.Sprite(15, 0, 40, 40);
		a.collides(b);
		step(q);
		assert.ok(Object.hasOwn(a._collisions, b._uid));

		b.delete();
		assert.equal(Object.hasOwn(a._collisions, b._uid), false);
		assert.equal(Object.hasOwn(b._collisions, a._uid), false);
		assert.deepEqual(b._collisions, {});
		assert.deepEqual(b._overlappers, {});
	});

	test('a contact callback registered on a deleted sprite is not invoked again', () => {
		const a = new q.Sprite(0, 0, 40, 40);
		const b = new q.Sprite(15, 0, 40, 40);
		let hits = 0;
		a.collides(b, () => hits++);

		step(q);
		assert.equal(hits, 1);

		b.delete();
		step(q, 3);
		assert.equal(hits, 1, 'no further hit callbacks may fire for a deleted sprite');
	});

	test('the deleted sprite is eventually removed from q5play sprite registry', () => {
		const a = new q.Sprite(0, 0, 40, 40);
		const b = new q.Sprite(15, 0, 40, 40);
		a.collides(b);
		step(q);
		b.delete();
		step(q, 3);
		assert.equal(Object.hasOwn(q.q5play.sprites, b._uid), false);
	});
});

describe('sensor cleanup', () => {
	test('sensors made via addSensor are destroyed and unreferenced on delete', () => {
		const s = new q.Sprite(0, 0, 40, 40);
		s.addSensor(0, 0, 20, 20);
		assert.equal(s.sensors.length, 1);

		const sensor = s.sensors[0];
		const shapeId = sensor.id;
		assert.equal(q.Box2D.b2Shape_IsValid(shapeId), true);

		s.delete();
		assert.equal(s.sensors.length, 0);
		assert.equal(s._shapes.length, 0);
		assert.equal(s._hasSensors, false);
		assert.equal(q.Box2D.b2Shape_IsValid(shapeId), false, 'the sensor shape must be destroyed in the physics world');
	});

	test('the rigid body is destroyed on delete', () => {
		const s = new q.Sprite(0, 0, 40, 40);
		const bodyId = s.bdID;
		assert.equal(q.Box2D.b2Body_IsValid(bodyId), true);
		s.delete();
		assert.equal(q.Box2D.b2Body_IsValid(bodyId), false, 'the body must be removed from the physics world');
	});

	test('withSensor sprites leave no sensor behind after delete', () => {
		const s = q.Sprite.withSensor(0, 0, 40, 40);
		assert.equal(s.sensors.length, 1);
		s.delete();
		assert.equal(s.sensors.length, 0);
		assert.equal(s._hasSensors, false);
	});

	test('default sensors added for overlaps are removed on delete and stop generating events', () => {
		const a = new q.Sprite(200, 0, 40, 40);
		const b = new q.Sprite(200, 0, 40, 40);
		a.overlaps(b); // triggers addDefaultSensors on both
		assert.ok(a.sensors.length > 0);
		assert.ok(b.sensors.length > 0);

		step(q);
		assert.equal(a.overlapping(b), 1);

		b.delete();
		assert.equal(b.sensors.length, 0);
		step(q, 2);
		assert.equal(a.overlapping(b), 0);
	});

	test('addSensor/addCollider/addDefaultSensors cannot re-attach shapes after delete', () => {
		const s = new q.Sprite(0, 0, 40, 40);
		s.delete();

		s.addSensor(0, 0, 10, 10);
		s.addCollider(0, 0, 10, 10);
		s.addDefaultSensors();

		assert.equal(s.sensors.length, 0);
		assert.equal(s.colliders.length, 0);
		assert.equal(s._shapes.length, 0);
	});
});

describe('group deletion', () => {
	test("Group.deleteAll() runs each member's full deletion path", () => {
		const enemies = new q.Group();
		const player = new q.Sprite(0, 0, 30, 30);
		const e1 = new enemies.Sprite(10, 0, 30, 30);
		const e2 = new enemies.Sprite(-10, 0, 30, 30);

		player.collides(enemies);
		step(q);
		assert.ok(player.colliding(enemies) > 0);

		enemies.deleteAll();

		assert.equal(enemies.length, 0);
		assert.equal(e1.deleted, true);
		assert.equal(e2.deleted, true);
		assert.equal(e1._shapes.length, 0);
		assert.equal(e2._shapes.length, 0);
		assert.equal(player.colliding(e1), 0);
		assert.equal(player.colliding(e2), 0);

		// group-level contact must decay through the normal end-of-contact path
		// rather than keep accumulating
		step(q, 3);
		assert.equal(player.colliding(enemies), 0);
		assert.deepEqual(player._collisions, {});
	});

	test('Group.delete() empties the group and marks it deleted', () => {
		const g = new q.Group();
		const s1 = new g.Sprite(0, 100, 20, 20);
		const s2 = new g.Sprite(20, 100, 20, 20);
		g.delete();

		assert.equal(g.deleted, true);
		assert.equal(g.length, 0);
		assert.equal(s1.deleted, true);
		assert.equal(s2.deleted, true);
	});

	test('deleting one member preserves active contacts of the remaining members', () => {
		const enemies = new q.Group();
		const player = new q.Sprite(0, 0, 30, 30);
		const e1 = new enemies.Sprite(10, 0, 30, 30); // touching player
		const e2 = new enemies.Sprite(10, 60, 30, 30); // out of range
		const e3 = new enemies.Sprite(-10, 0, 30, 30); // also touching player

		player.collides(enemies);
		step(q);
		assert.ok(player.colliding(e1) > 0);
		assert.ok(player.colliding(e3) > 0);
		assert.ok(player.colliding(enemies) > 0);

		e1.delete();

		assert.equal(player.colliding(e1), 0);
		assert.ok(player.colliding(e3) > 0, 'the other member must keep its contact');
		assert.ok(player.colliding(enemies) > 0, 'the group stays in contact via its remaining member');

		step(q);
		assert.ok(player.colliding(e3) > 0);
		assert.ok(player.colliding(enemies) > 0);

		e2.delete();
		e3.delete();
		step(q, 3);
		assert.equal(player.colliding(enemies), 0);
		assert.deepEqual(player._collisions, {});
	});

	test('overlap group contacts survive deleting a non-overlapping member and clear when all go', () => {
		const og = new q.Group();
		const s = q.Sprite.withSensor(500, 0, 30, 30);
		const o1 = new og.Sprite(500, 0, 30, 30);
		o1.addSensor(0, 0, 30, 30);
		const o2 = new og.Sprite(500, 80, 30, 30);
		o2.addSensor(0, 0, 30, 30);

		s.overlaps(og);
		step(q);
		assert.ok(s.overlapping(og) > 0);

		o1.delete();
		assert.equal(s.overlapping(o1), 0);
		step(q, 2);

		o2.delete();
		step(q, 2);
		assert.equal(s.overlapping(og), 0);
	});

	test('deleting a member removes it from parent and child groups', () => {
		const parent = new q.Group();
		const child = new parent.Group();
		const keep = new parent.Sprite(0, -100, 20, 20);
		const gone = new child.Sprite(50, -100, 20, 20);

		assert.equal(parent.length, 2);
		assert.equal(child.length, 1);

		gone.delete();

		assert.equal(child.length, 0);
		assert.equal(parent.length, 1);
		assert.ok(parent.includes(keep));
		assert.equal(gone.groups.length, 0);
	});

	test('queries against a deleted group return falsey values without side effects', () => {
		const g = new q.Group();
		const s = new q.Sprite(0, 0, 20, 20);
		s.collides(g);
		g.delete();

		assert.equal(g.deleted, true);
		assert.equal(s.collides(g), false);
		assert.equal(s.colliding(g), 0);
		assert.equal(g.collides(s), false);
		assert.equal(g.colliding(s), 0);
	});
});

describe('recreation after deletion', () => {
	test('a new sprite gets fresh contact state untouched by the deleted one', () => {
		const a = new q.Sprite(0, 0, 40, 40);
		const old = new q.Sprite(15, 0, 40, 40);
		a.collides(old);
		step(q);
		assert.ok(a.colliding(old) > 0);

		const oldUid = old._uid;
		old.delete();
		assert.equal(a.colliding(old), 0);

		const fresh = new q.Sprite(15, 0, 40, 40);
		assert.notEqual(fresh._uid, oldUid, 'uids are never recycled');
		assert.equal(Object.hasOwn(a._collisions, fresh._uid), false);
		assert.equal(a.colliding(fresh), 0, 'no stale contact may be inherited by the new sprite');

		step(q);
		assert.ok(a.colliding(fresh) > 0, 'the new sprite establishes its own contact normally');
		assert.equal(Object.hasOwn(a._collisions, oldUid), false);
	});

	test('new sensors overlap independently after an overlapping sensor sprite was deleted', () => {
		const a = q.Sprite.withSensor(300, 0, 40, 40);
		const old = q.Sprite.withSensor(300, 0, 40, 40);
		a.overlaps(old);
		step(q);
		assert.equal(a.overlapping(old), 1);
		old.delete();
		assert.equal(a.overlapping(old), 0);

		// create the replacement out of range, then move it into contact the
		// way a respawned enemy would actually move
		const fresh = q.Sprite.withSensor(600, 0, 40, 40);
		a.overlaps(fresh);
		step(q);
		assert.equal(a.overlapping(fresh), 0);
		fresh.x = 300;
		step(q);
		assert.equal(a.overlapping(fresh), 1, 'the new sensor establishes a fresh overlap');
		assert.equal(Object.hasOwn(a._overlappers, old._uid), false);
	});
});

describe('async / lifecycle boundaries', () => {
	test('a makeMesh call that resolves after delete never re-attaches colliders', async () => {
		const s = new q.Sprite(500, 0, 20, 20);
		// simulate an autoMesh group so the sprite expects a mesh replacement
		s._meshGroup = q.allSprites;
		s._meshCoverage = 0.95;
		s._autoMeshReady = true;

		const promise = s.makeMesh(0.95);
		s.delete();
		assert.equal(s.deleted, true);

		await promise;
		await q.loadAll();

		assert.equal(s.deleted, true, 'the sprite must not be revived by the mesh callback');
		assert.equal(s._shapes.length, 0);
		assert.equal(s.colliders.length, 0);
		assert.equal(s.sensors.length, 0);
	});

	test('_makeAutoMesh is a no-op on a deleted sprite', () => {
		const s = new q.Sprite(500, 0, 20, 20);
		s._meshGroup = q.allSprites;
		s._autoMeshReady = true;
		s.delete();
		s._makeAutoMesh();
		assert.equal(s._shapes.length, 0);
	});

	test('delete() is idempotent and safe to run twice', () => {
		const s = new q.Sprite(0, 0, 20, 20);
		s.delete();
		assert.doesNotThrow(() => s.delete());
		assert.equal(s.deleted, true);
	});
});

describe('unaffected default behavior', () => {
	test('normal collision begin / ongoing / end lifecycle and callbacks still work', () => {
		const a = new q.Sprite(0, 0, 40, 40);
		const b = new q.Sprite(15, 0, 40, 40);
		const fired = [];
		a.collides(b, () => fired.push('begin'));
		a.colliding(b, (x, y, v) => fired.push('ongoing:' + v));
		a.collided(b, () => fired.push('end'));

		step(q);
		assert.equal(a.collides(b), true);
		step(q);
		assert.ok(a.colliding(b) >= 2);

		a.x = 400;
		step(q, 2);
		assert.equal(a.colliding(b), 0);
		assert.equal(a.collided(b), true);
		assert.deepEqual(fired[0], 'begin');
		assert.ok(fired.some((e) => e.startsWith('ongoing:')));
		assert.ok(fired.includes('end'));
	});

	test('normal overlap begin / ongoing / end lifecycle still works', () => {
		const a = q.Sprite.withSensor(-200, 200, 40, 40);
		const b = q.Sprite.withSensor(-200, 200, 40, 40);
		const fired = [];
		a.overlaps(b, () => fired.push('begin'));
		a.overlapping(b, (x, y, v) => fired.push('ongoing:' + v));
		a.overlapped(b, () => fired.push('end'));

		step(q);
		assert.equal(a.overlaps(b), true);
		step(q);
		a.x = 400;
		step(q, 2);
		assert.equal(a.overlapping(b), 0);
		assert.ok(fired.includes('begin'));
		assert.ok(fired.some((e) => e.startsWith('ongoing:')));
		assert.ok(fired.includes('end'));
	});

	test('joints attached to a deleted sprite are destroyed on both sides', () => {
		const a = new q.Sprite(0, 0, 40, 40);
		const b = new q.Sprite(80, 0, 40, 40);
		const joint = new q.DistanceJoint(a, b);
		b.delete();
		assert.equal(joint.deleted, true);
		assert.equal(a.joints.length, 0);
		assert.doesNotThrow(() => step(q));
	});
});
