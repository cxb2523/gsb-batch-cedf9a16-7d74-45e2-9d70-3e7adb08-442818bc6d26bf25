import * as T from 'three';
import type { Entity } from '../model.ts';
import type { LoadedModel, ModelInstance } from '../resources/model-runtime.ts';
import type { RetargetAnimation } from '../resources/retarget-animation.ts';
import { assertRigBindings } from '../resources/rig-definition.ts';
import { assertAnimationBinding } from '../resources/native-animation.ts';
import { ModelMotion } from '../resources/model-motion.ts';
import { HumanoidRetarget, type HumanoidSkeleton } from './humanoid-retarget.ts';
import { retargetClipTime } from './locomotion.ts';
import { FootGrounding, type FootGroundingState, type FootSurface } from './foot-grounding.ts';
import { transitionGroundingAt } from './transition-plan.ts';
import { footPlantPlans, footPlantSamplingEntity } from './foot-plant-plan.ts';
import {
    applyFootPlants,
    captureFootAnchor,
    measureFootPlants,
    type FootAnchor,
    type FootPlantState,
} from './foot-plant.ts';
import { builtinFootPlant } from './motion-catalog.ts';
import { measureStride } from './stride-measurement.ts';

type Source = {
    instance: ModelInstance;
    motion: ModelMotion;
    skeleton: HumanoidSkeleton;
    duration: number;
    /** Animated sample currently resident in this instance; cleared by any reference reset or calibration. */
    sampled: string;
};
type Binding = { source: Source; transfer: HumanoidRetarget };
type Target = {
    skeleton: HumanoidSkeleton;
    referenceKey: string;
    bindings: Map<string, Binding>;
    grounding?: FootGrounding;
    contact?: FootGroundingState;
    plants?: FootPlantState[];
};

/** Key-order-independent JSON, so equivalent mappings and poses always share one source. */
function stable(value: unknown): string {
    if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
    if (value && typeof value === 'object')
        return (
            '{' +
            Object.keys(value as Record<string, unknown>)
                .sort()
                .map((key) => JSON.stringify(key) + ':' + stable((value as Record<string, unknown>)[key]))
                .join(',') +
            '}'
        );
    return JSON.stringify(value) ?? 'null';
}
/** Everything that determines the sampled source pose. Timeline/feet/transition settings are excluded. */
function retargetSourceKey(data: RetargetAnimation) {
    return stable([
        data.resourceId,
        data.index,
        data.loop,
        data.unitScale,
        data.orientation,
        data.rig,
        data.referencePose ?? null,
        data.motion ?? null,
    ]);
}
const targetReferenceKey = (entity: Entity) => stable(entity.external?.defaultPose ?? null);

/** Scene-owned animation evaluation. Sources may be sampled sequentially, targets never share mutable joints. */
export class RetargetRuntime {
    private load: (resourceId: string) => LoadedModel;
    private sources = new Map<string, Source>();
    private targets = new Map<string, Target>();
    constructor(load: (resourceId: string) => LoadedModel) {
        this.load = load;
    }
    private source(data: RetargetAnimation, key: string) {
        let source = this.sources.get(key);
        if (source) return source;
        const model = this.load(data.resourceId),
            info = model.inspection;
        assertRigBindings(data.rig, data.referencePose, info.bones);
        assertAnimationBinding(data, info.animations, info.nodes);
        const instance = model.instantiate(),
            motion = new ModelMotion(instance),
            frame = new T.Group();
        frame.add(motion.root);
        try {
            instance.root.scale.setScalar(data.unitScale);
            instance.root.rotation.set(...data.orientation);
            let created: Source | undefined;
            const skeleton: HumanoidSkeleton = {
                frame,
                bones: instance.humanoidNodes(data.rig),
                resetReference() {
                    motion.reset();
                    instance.setDefaultPose(data.referencePose);
                    // A transfer constructor resets shared sources; cached animated samples are no longer valid.
                    if (created) created.sampled = '';
                },
            };
            created = {
                instance,
                motion,
                skeleton,
                duration: info.animations.find((a) => a.index === data.index)!.duration,
                sampled: '',
            };
            this.sources.set(key, created);
            return created;
        } catch (error) {
            instance.dispose();
            throw error;
        }
    }
    private binding(target: Target, data: RetargetAnimation): Binding {
        // Timeline clocks, foot correction and transition duration do not require another source mannequin.
        const key = retargetSourceKey(data),
            existing = target.bindings.get(key);
        if (existing) return existing;
        const source = this.source(data, key);
        // Construction resets the source reference pose and samples it, so any cached animated state is stale.
        source.sampled = '';
        let transfer: HumanoidRetarget | undefined;
        try {
            transfer = new HumanoidRetarget(source.skeleton, target.skeleton);
        } finally {
            source.sampled = '';
        }
        const binding = { source, transfer };
        target.bindings.set(key, binding);
        return binding;
    }
    /** A changed default pose invalidates this target's transfers and every source sample they relied on. */
    private syncReference(target: Target, entity: Entity) {
        const key = targetReferenceKey(entity);
        if (target.referenceKey === key) return;
        for (const binding of target.bindings.values()) binding.source.sampled = '';
        target.bindings.clear();
        target.referenceKey = key;
    }
    /** Replace a target in place; sources the previous registration alone referenced are reclaimed. */
    register(id: string, entity: Entity, skeleton: HumanoidSkeleton) {
        const target: Target = {
            skeleton,
            referenceKey: targetReferenceKey(entity),
            bindings: new Map(),
        };
        try {
            for (const clip of entity.clips) if (clip.retarget) this.binding(target, clip.retarget);
            if (entity.clips.some((c) => c.retarget?.grounding)) target.grounding = new FootGrounding(skeleton);
            this.targets.set(id, target);
        } finally {
            // Failed registrations may have instantiated sources that no target references yet.
            this.releaseUnused();
        }
    }
    private releaseUnused() {
        const used = new Set<string>();
        for (const target of this.targets.values()) for (const key of target.bindings.keys()) used.add(key);
        for (const [key, source] of [...this.sources])
            if (!used.has(key)) {
                this.sources.delete(key);
                source.instance.dispose();
            }
    }
    sample(id: string, entity: Entity, time: number, phase = 0) {
        const registered = this.targets.get(id);
        if (registered) {
            registered.contact = undefined;
            registered.plants = undefined;
        }
        const clip = entity.clips.find((c) => c.action === 'retarget' && c.start <= time && time < c.end);
        if (!clip) {
            // Also reset geometry-free wrist/toe anchors. Procedural poses do not own those joints.
            this.targets.get(id)?.skeleton.resetReference();
            return false;
        }
        const target = this.targets.get(id);
        if (!target) throw Error('适配动作的目标骨架尚未准备');
        this.syncReference(target, entity);
        const data = clip.retarget!,
            { source, transfer } = this.binding(target, data);
        // Fixed crowd phase only offsets looping clips; one-shot acting keeps its scheduled start and finish.
        const local = retargetClipTime(entity, clip, time, source.duration) + (data.loop ? phase : 0);
        const sampleKey = `${local}:${data.index}:${data.loop}`;
        if (source.sampled !== sampleKey) {
            source.motion.sample(data.index, local, data.loop, data.motion);
            source.sampled = sampleKey;
        }
        transfer.apply();
        return true;
    }
    ground(
        id: string,
        entity: Entity,
        time: number,
        surface: FootSurface,
        samplePose?: (entity: Entity, time: number) => void,
        phase = 0,
    ) {
        const options = transitionGroundingAt(entity, time);
        const target = this.targets.get(id);
        if (!options || !target) return;
        this.syncReference(target, entity);
        target.grounding ??= new FootGrounding(target.skeleton);
        const clip = entity.clips.find((c) => c.start <= time && time < c.end && c.retarget?.footPlant);
        const anchors: FootAnchor[] = [];
        if (clip && samplePose) {
            const { source } = this.binding(target, clip.retarget!);
            const plans = footPlantPlans(entity, clip, time, source.duration, phase);
            const samplingEntity = footPlantSamplingEntity(entity, clip);
            try {
                for (const plan of plans) {
                    samplePose(samplingEntity, plan.anchorTime);
                    anchors.push(captureFootAnchor(target.grounding, plan));
                }
            } finally {
                if (plans.length) samplePose(entity, time);
            }
        }
        const plants = applyFootPlants(
            target.skeleton,
            anchors,
            clip?.retarget?.footPlant?.maxCorrection ?? 0,
            surface,
        );
        target.contact = target.grounding.apply(options, surface);
        if (clip) target.plants = measureFootPlants(plants);
    }
    contactState(id: string) {
        return structuredClone(this.targets.get(id)?.contact ?? null);
    }
    plantState(id: string) {
        return structuredClone(this.targets.get(id)?.plants ?? null);
    }
    estimateStride(id: string, entity: Entity, clipId: string) {
        const target = this.targets.get(id),
            clip = entity.clips.find((c) => c.id === clipId);
        if (!target || !clip?.retarget) throw Error('步幅校准需要已准备的人形适配动作');
        this.syncReference(target, entity);
        const profile = clip.retarget.footPlant ?? builtinFootPlant(clip);
        if (!profile) throw Error('此素材没有落脚区间，请先校准接触相位');
        const data = {
            ...clip.retarget,
            loop: true,
            motion: clip.retarget.motion ?? { mode: 'inPlace' as const, node: clip.retarget.rig.bones.hips! },
        };
        // Binding creation can temporarily reset the target, so it belongs inside the protected sampler.
        let binding: Binding | undefined;
        const duration = this.load(data.resourceId).inspection.animations.find((a) => a.index === data.index)!.duration;
        try {
            return measureStride(target.skeleton, profile, duration, (phase) => {
                binding ??= this.binding(target, data);
                binding.source.motion.sample(data.index, phase * duration, true, data.motion);
                binding.transfer.apply();
            });
        } finally {
            // Calibration samples outside the normal cache; never let normal playback reuse that pose.
            if (binding) binding.source.sampled = '';
        }
    }
    remove(id: string) {
        this.targets.delete(id);
        this.releaseUnused();
    }
    clear() {
        this.targets.clear();
        const sources = [...this.sources.values()];
        this.sources.clear();
        for (const source of sources) source.instance.dispose();
    }
}
