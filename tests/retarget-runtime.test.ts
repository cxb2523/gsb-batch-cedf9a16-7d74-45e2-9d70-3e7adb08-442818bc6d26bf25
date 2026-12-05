import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import type { Clip, Entity } from '../src/core/model.ts';
import { entity } from '../src/core/model.ts';
import { adoptModel, type LoadedModel, type ModelInstance } from '../src/core/resources/model-runtime.ts';
import {
    HUMAN_BONES,
    type HumanBone,
    type HumanoidRig,
    type ModelRestPose,
} from '../src/core/resources/rig-definition.ts';
import type { RetargetAnimation } from '../src/core/resources/retarget-animation.ts';
import type { HumanoidSkeleton } from '../src/core/animation/humanoid-retarget.ts';
import { humanoidJointTransform } from '../src/core/animation/humanoid-retarget.ts';
import { RetargetRuntime } from '../src/core/animation/retarget-runtime.ts';

const parents: Record<HumanBone, HumanBone | null> = {
    hips: null,
    spine: 'hips',
    chest: 'spine',
    upperChest: 'chest',
    neck: 'upperChest',
    head: 'neck',
    leftShoulder: 'upperChest',
    leftUpperArm: 'leftShoulder',
    leftLowerArm: 'leftUpperArm',
    leftHand: 'leftLowerArm',
    rightShoulder: 'upperChest',
    rightUpperArm: 'rightShoulder',
    rightLowerArm: 'rightUpperArm',
    rightHand: 'rightLowerArm',
    leftUpperLeg: 'hips',
    leftLowerLeg: 'leftUpperLeg',
    leftFoot: 'leftLowerLeg',
    leftToes: 'leftFoot',
    rightUpperLeg: 'hips',
    rightLowerLeg: 'rightUpperLeg',
    rightFoot: 'rightLowerLeg',
    rightToes: 'rightFoot',
};
const offsets: Record<HumanBone, [number, number, number]> = {
    hips: [0, 1, 0],
    spine: [0, 0.1, 0],
    chest: [0, 0.12, 0],
    upperChest: [0, 0.12, 0],
    neck: [0, 0.1, 0],
    head: [0, 0.15, 0],
    leftShoulder: [0.1, 0.1, 0],
    leftUpperArm: [0.2, 0.05, 0],
    leftLowerArm: [0.3, 0, 0],
    leftHand: [0.25, 0, 0],
    rightShoulder: [-0.1, 0.1, 0],
    rightUpperArm: [-0.2, 0.05, 0],
    rightLowerArm: [-0.3, 0, 0],
    rightHand: [-0.25, 0, 0],
    leftUpperLeg: [0.1, 0, 0],
    leftLowerLeg: [0, -0.45, 0],
    leftFoot: [0, -0.5, 0],
    leftToes: [0, -0.02, 0.12],
    rightUpperLeg: [-0.1, 0, 0],
    rightLowerLeg: [0, -0.45, 0],
    rightFoot: [0, -0.5, 0],
    rightToes: [0, -0.02, 0.12],
};
const order = (Object.keys(HUMAN_BONES) as HumanBone[])
    .filter((key) => parents[key] === null)
    .concat((Object.keys(HUMAN_BONES) as HumanBone[]).filter((key) => parents[key] !== null));

const spin = (angle: number, axis: 'x' | 'y' | 'z' = 'x') => {
    const q = new T.Quaternion().setFromAxisAngle(
        new T.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0),
        angle,
    );
    return q.toArray();
};

/** A source asset with a complete mapped skeleton and a deliberately time-varying cycle. */
function sourceAsset() {
    const scene = new T.Group(),
        bones = new Map<HumanBone, T.Bone>();
    for (const key of order) {
        const bone = new T.Bone();
        bone.name = key;
        bone.position.fromArray(offsets[key]);
        (parents[key] ? bones.get(parents[key]!)! : scene).add(bone);
        bones.set(key, bone);
    }
    scene.updateMatrixWorld(true);
    const animation = new T.AnimationClip('cycle', 2, [
        new T.QuaternionKeyframeTrack(
            'leftUpperLeg.quaternion',
            [0, 0.5, 1, 1.5, 2],
            [0, 0, 0, 1, ...spin(0.45), ...spin(-0.4), ...spin(0.45), 0, 0, 0, 1],
        ),
        new T.QuaternionKeyframeTrack(
            'rightUpperLeg.quaternion',
            [0, 0.5, 1, 1.5, 2],
            [...spin(-0.4), ...spin(0.45), ...spin(-0.4), ...spin(0.45), 0, 0, 0, 1],
        ),
        new T.QuaternionKeyframeTrack('spine.quaternion', [0, 1, 2], [0, 0, 0, 1, ...spin(0.2, 'y'), 0, 0, 0, 1]),
    ]);
    const other = new T.AnimationClip('other-cycle', 2, [
        new T.QuaternionKeyframeTrack('leftUpperArm.quaternion', [0, 1, 2], [0, 0, 0, 1, ...spin(-0.7), 0, 0, 0, 1]),
        new T.QuaternionKeyframeTrack('head.quaternion', [0, 1, 2], [0, 0, 0, 1, ...spin(0.3, 'z'), 0, 0, 0, 1]),
    ]);
    const model = adoptModel({ scene, scenes: [scene], cameras: [], animations: [animation, other] }, '', []);
    const rig: HumanoidRig = { version: 1, family: 'humanoid', bones: {} };
    const paths = new Map<HumanBone, string>();
    for (const bone of model.inspection.bones) {
        if (!bones.has(bone.name as HumanBone)) continue;
        rig.bones[bone.name as HumanBone] = bone.path;
        paths.set(bone.name as HumanBone, bone.path);
    }
    return { model, rig, paths, animation };
}

/** Loader wrapper exposing creation, sampling and disposal counts without touching runtime internals. */
function counted(model: LoadedModel) {
    const stats = { created: 0, sampled: 0, disposed: 0 };
    const loaded: LoadedModel = {
        get inspection() {
            return model.inspection;
        },
        instantiate() {
            stats.created++;
            const instance = model.instantiate(),
                wrapped: ModelInstance = {
                    ...instance,
                    sampleAnimation(index, time, loop) {
                        stats.sampled++;
                        instance.sampleAnimation(index, time, loop);
                    },
                    dispose() {
                        stats.disposed++;
                        instance.dispose();
                    },
                };
            return wrapped;
        },
        dispose() {
            model.dispose();
        },
    };
    return { loaded, stats };
}

/** An independent target skeleton, optionally re-reading a live default pose like the scene runtime does. */
function targetSkeleton(size = 1, pose?: () => ModelRestPose | undefined) {
    const frame = new T.Group(),
        bones: Partial<Record<HumanBone, T.Object3D>> = {},
        byName = new Map<string, HumanBone>();
    for (const key of order) {
        const node = new T.Bone();
        node.name = key;
        node.position.fromArray(offsets[key]).multiplyScalar(size);
        (parents[key] ? bones[parents[key]!]! : frame).add(node);
        bones[key] = node;
        byName.set(key, key);
    }
    const geometry = new T.BoxGeometry(0.08, 0.02, 0.16),
        material = new T.MeshBasicMaterial();
    for (const side of ['left', 'right'] as const) {
        const mesh = new T.Mesh(geometry, material);
        mesh.position.y = -0.04;
        bones[`${side}Foot`]!.add(mesh);
    }
    const rest: { node: T.Object3D; position: T.Vector3; rotation: T.Quaternion; scale: T.Vector3 }[] = [];
    frame.traverse((node) =>
        rest.push({
            node,
            position: node.position.clone(),
            rotation: node.quaternion.clone(),
            scale: node.scale.clone(),
        }),
    );
    const skeleton: HumanoidSkeleton & { dispose(): void } = {
        frame,
        bones,
        resetReference() {
            for (const entry of rest) {
                entry.node.position.copy(entry.position);
                entry.node.quaternion.copy(entry.rotation);
                entry.node.scale.copy(entry.scale);
                entry.node.updateMatrix();
            }
            for (const [path, angles] of Object.entries(pose?.() ?? {})) {
                const key = byName.get(path);
                if (!key) throw Error('默认姿态引用了目标骨架外骨骼：' + path);
                bones[key]!.quaternion.multiply(new T.Quaternion().setFromEuler(new T.Euler(...angles, 'XYZ')));
                bones[key]!.updateMatrix();
            }
            frame.updateWorldMatrix(true, true);
        },
        dispose() {
            geometry.dispose();
            material.dispose();
        },
    };
    skeleton.resetReference();
    return skeleton;
}

function actor(rig: HumanoidRig, clips: Clip[], defaultPose?: ModelRestPose): Entity {
    const e = entity('actor', 'external-model', 'target');
    e.external = {
        resourceId: 'target-source',
        appearance: 'original',
        unitScale: 1,
        orientation: [0, 0, 0],
        rig,
        ...(defaultPose ? { defaultPose } : {}),
    };
    e.clips = clips;
    return e;
}
function retargetClip(id: string, data: RetargetAnimation, extra: Partial<Clip> = {}): Clip {
    return { id, action: 'retarget', start: 0, end: 2, speed: 1, retarget: data, ...extra };
}
function sourceData(
    rig: HumanoidRig,
    paths: Map<HumanBone, string>,
    overrides: Partial<RetargetAnimation> = {},
): RetargetAnimation {
    return {
        resourceId: 'motion',
        index: 0,
        loop: true,
        unitScale: 1,
        orientation: [0, 0, 0],
        rig,
        referencePose: { [paths.get('spine')!]: [0, 0, 0.25] },
        motion: { mode: 'inPlace', node: paths.get('hips')! },
        ...overrides,
    };
}
function poseOf(skeleton: HumanoidSkeleton) {
    return (Object.keys(HUMAN_BONES) as HumanBone[]).map((key) => {
        const joint = humanoidJointTransform(skeleton.bones[key]!, skeleton.frame);
        return { position: joint.position.toArray(), rotation: joint.rotation.toArray() as number[] };
    });
}
function assertSamePose(actual: ReturnType<typeof poseOf>, expected: ReturnType<typeof poseOf>, message: string) {
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < actual.length; i++) {
        for (const field of ['position', 'rotation'] as const) {
            const a = actual[i][field],
                b = expected[i][field];
            for (let n = 0; n < a.length; n++)
                assert.ok(Math.abs(a[n] - b[n]) < 1e-9, `${message}: bone ${i} ${field}[${n}] ${a[n]} != ${b[n]}`);
        }
    }
}

function scene(overrides: Partial<RetargetAnimation> = {}, extra: Partial<Clip> = {}) {
    const asset = sourceAsset(),
        { loaded, stats } = counted(asset.model);
    const runtime = new RetargetRuntime(() => loaded);
    const data = sourceData(asset.rig, asset.paths, overrides),
        clip = retargetClip('run', data, extra),
        target = targetSkeleton();
    const e = actor(asset.rig, [clip]);
    runtime.register('target', e, target);
    return { ...asset, runtime, stats, target, data, clip, e, loaded };
}

test('one source instance serves every target and clip with the same pose key', () => {
    const a = scene(),
        b = scene();
    a.runtime.register('other', actor(a.rig, [retargetClip('again', a.data)]), targetSkeleton());
    assert.equal(a.stats.created, 1, 'a shared source must be instantiated once for two targets');
    assert.equal(b.stats.created, 1);
    // The same semantic data with a different object key order still shares the instance.
    const reordered = sourceData(b.rig, b.paths, {
        referencePose: { [b.paths.get('spine')!]: [0, 0, 0.25] },
        motion: { node: b.paths.get('hips')!, mode: 'inPlace' },
    });
    b.runtime.register('other', actor(b.rig, [retargetClip('again', reordered)]), targetSkeleton());
    assert.equal(b.stats.created, 1, 'object key order must not split the source cache');
    // Settings that only affect playback clocks or feet must not create another source mannequin.
    a.runtime.register(
        'third',
        actor(a.rig, [
            retargetClip('footed', { ...a.data, locomotion: { mode: 'distance', cycleDistance: 1.4 }, blend: 0.3 }),
        ]),
        targetSkeleton(),
    );
    assert.equal(a.stats.created, 1);
});

test('each pose-affecting field produces its own source instance', () => {
    const minimal = (rig: HumanoidRig): HumanoidRig => {
        const bones = { ...rig.bones };
        for (const key of ['chest', 'upperChest', 'neck', 'leftShoulder', 'rightShoulder', 'leftToes', 'rightToes'])
            delete bones[key as HumanBone];
        return { ...rig, bones };
    };
    const asset = sourceAsset(),
        base = sourceData(asset.rig, asset.paths),
        variants: [string, RetargetAnimation][] = [
            ['index', { ...base, index: 1 }],
            ['loop', { ...base, loop: false }],
            ['unitScale', { ...base, unitScale: 2 }],
            ['orientation', { ...base, orientation: [0, Math.PI, 0] }],
            ['resourceId', { ...base, resourceId: 'motion-2' }],
            ['motion', { ...base, motion: undefined }],
            ['rig', { ...base, rig: minimal(asset.rig) }],
            ['referencePose', { ...base, referencePose: { [asset.paths.get('spine')!]: [0, 0, 0.6] } }],
            ['motion.node', { ...base, motion: { mode: 'inPlace', node: asset.paths.get('spine')! } }],
        ];
    for (const [field, changed] of variants) {
        const { loaded, stats } = counted(asset.model),
            runtime = new RetargetRuntime(() => loaded);
        runtime.register('first', actor(asset.rig, [retargetClip('a', base)]), targetSkeleton());
        runtime.register('second', actor(asset.rig, [retargetClip('b', changed)]), targetSkeleton());
        assert.equal(stats.created, 2, `field ${field} must not reuse the same source`);
        runtime.clear();
        assert.equal(stats.disposed, 2);
    }
    asset.model.dispose();
    // Two clips of one character with different source poses also keep independent sources.
    const own = sourceAsset(),
        c = counted(own.model),
        runtime = new RetargetRuntime(() => c.loaded),
        first = sourceData(own.rig, own.paths),
        second = sourceData(own.rig, own.paths, {
            referencePose: { [own.paths.get('spine')!]: [0, 0, 0.6] },
        }),
        character = actor(own.rig, [retargetClip('a', first), retargetClip('b', second)]);
    runtime.register('character', character, targetSkeleton());
    assert.equal(c.stats.created, 2);
    runtime.clear();
    assert.equal(c.stats.disposed, 2);
    own.model.dispose();
});

test('interleaved sampling of a shared source restores each target pose deterministically', () => {
    const a = scene();
    const shared = actor(a.rig, [retargetClip('again', a.data)]),
        other = targetSkeleton();
    a.runtime.register('other', shared, other);
    a.runtime.sample('target', a.e, 0.4);
    const first = poseOf(a.target);
    a.runtime.sample('other', shared, 1.2);
    a.runtime.sample('target', a.e, 0.4);
    assertSamePose(poseOf(a.target), first, 'resampling after another target must not reuse the other pose');
    const fresh = scene();
    fresh.runtime.sample('target', fresh.e, 0.4);
    assertSamePose(first, poseOf(fresh.target), 'shared-source result must match an isolated runtime');
});

test('a changed default pose rebuilds target bindings and invalidates the sampled source cache', () => {
    const asset = sourceAsset(),
        { loaded, stats } = counted(asset.model),
        runtime = new RetargetRuntime(() => loaded),
        e = actor(asset.rig, [retargetClip('run', sourceData(asset.rig, asset.paths))]),
        target = targetSkeleton(1, () => e.external!.defaultPose);
    runtime.register('target', e, target);
    runtime.sample('target', e, 0.4);
    const before = poseOf(target),
        cached = stats.sampled;
    runtime.sample('target', e, 0.4);
    assert.equal(stats.sampled, cached, 'a repeated identical sample stays cached');
    e.external!.defaultPose = { spine: [0, 0, 0.35] };
    runtime.sample('target', e, 0.4);
    assert.ok(stats.sampled > cached, 'the rebuilt transfer must force a fresh animated sample');
    assert.notDeepEqual(poseOf(target), before, 'the rebuilt binding follows the new default pose');

    // The result must equal a runtime that was built with the new pose from the start.
    const freshAsset = sourceAsset(),
        fresh = new RetargetRuntime(() => counted(freshAsset.model).loaded),
        freshTarget = targetSkeleton(),
        freshEntity = actor(freshAsset.rig, [retargetClip('run', sourceData(freshAsset.rig, freshAsset.paths))], {
            spine: [0, 0, 0.35],
        });
    fresh.register('target', freshEntity, freshTarget);
    fresh.sample('target', freshEntity, 0.4);
    assertSamePose(poseOf(target), poseOf(freshTarget), 'stale target or source pose after a default-pose edit');
});

test('removing a target reclaims only unreferenced sources; clearing releases all of them', () => {
    const shared = scene();
    shared.runtime.register('other', actor(shared.rig, [retargetClip('again', shared.data)]), targetSkeleton());
    shared.runtime.remove('target');
    assert.equal(shared.stats.disposed, 0, 'a source still bound by another target must survive');
    const remaining = actor(shared.rig, [retargetClip('again', shared.data)]);
    assert.equal(shared.runtime.sample('other', remaining, 0.6), true);
    shared.runtime.remove('other');
    assert.equal(shared.stats.disposed, 1, 'the last referencing target releases the source');
    // A later registration rebuilds the source on demand.
    shared.runtime.register('other', remaining, targetSkeleton());
    assert.equal(shared.stats.created, 2);
    shared.runtime.clear();
    assert.equal(shared.stats.disposed, 2);

    const distinct = scene();
    distinct.runtime.register(
        'other',
        actor(distinct.rig, [
            retargetClip('again', { ...distinct.data, referencePose: { [distinct.paths.get('spine')!]: [0, 0, 0.6] } }),
        ]),
        targetSkeleton(),
    );
    assert.equal(distinct.stats.created, 2);
    distinct.runtime.clear();
    assert.equal(distinct.stats.disposed, 2, 'clear must release every source instance');
    assert.throws(() => distinct.runtime.sample('target', distinct.e, 0.4), /尚未准备/);
});

test('stride calibration leaves the source sample cache invalid for normal playback', () => {
    const asset = sourceAsset(),
        { loaded, stats } = counted(asset.model),
        data = sourceData(asset.rig, asset.paths, {
            footPlant: { mode: 'stance', left: [0.1, 0.5], right: [0.55, 0.9], fade: 0.05, maxCorrection: 0.2 },
        }),
        runtime = new RetargetRuntime(() => loaded),
        e = actor(asset.rig, [retargetClip('run', data)]),
        target = targetSkeleton();
    runtime.register('target', e, target);
    runtime.sample('target', e, 0.4);
    const before = poseOf(target);
    const sampledBeforeCalibration = stats.sampled;
    runtime.estimateStride('target', e, 'run');
    assert.equal(stats.created, 1, 'calibration reuses the shared source instance');
    runtime.sample('target', e, 0.4);
    assert.ok(stats.sampled > sampledBeforeCalibration + 1, 'calibration samples must be discarded, not reused');
    assertSamePose(poseOf(target), before, 'calibration must not pollute the following normal playback pose');
    const fresh = scene();
    fresh.runtime.sample('target', fresh.e, 0.4);
    assertSamePose(poseOf(target), poseOf(fresh.target), 'post-calibration sampling must match an untouched runtime');
});
