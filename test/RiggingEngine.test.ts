import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { AutoRigger, RiggingEngine } from '../src/core/AutoRigger';
import { ProceduralIK } from '../src/ik/ProceduralIK';
import { JointType, IKTarget, SkeletonRig } from '../src/types';

const RIG: SkeletonRig = {
  joints: {
    [JointType.Hips]: { type: JointType.Hips, position: { x: 0, y: 0, z: 0 }, confidence: 1 },
    [JointType.Spine]: { type: JointType.Spine, position: { x: 0, y: 1, z: 0 }, confidence: 1 },
    [JointType.Head]: { type: JointType.Head, position: { x: 0, y: 2, z: 0 }, confidence: 1 }
  },
  hierarchy: {
    [JointType.Hips]: [JointType.Spine],
    [JointType.Spine]: [JointType.Head],
    [JointType.Head]: []
  }
};

interface RespondOptions {
  /** Force the returned skinning buffers to this element count (per buffer). */
  bufferElements?: number;
  /** Whether the worker echoes its result buffers in the payload. */
  echoBuffers?: boolean;
  rig?: SkeletonRig;
}

/**
 * Worker mock with manual control over RIG replies so tests can emulate
 * out-of-order responses, delayed replies, and malformed buffers.
 */
class ControllableWorker {
  static instances: ControllableWorker[] = [];

  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  postMessageCalls: Array<{ data: any; transfers?: any[] }> = [];
  terminated = false;
  /** RIG requests received, keyed by msgId, awaiting a test-controlled reply. */
  private pendingRig: Array<{ msgId: number; data: any }> = [];

  constructor() {
    ControllableWorker.instances.push(this);
  }

  postMessage(data: any, transfers?: any[]) {
    this.postMessageCalls.push({ data, transfers });
    if (data.type === 'INIT') {
      setTimeout(() => {
        this.onmessage?.({ data: { type: 'INIT_DONE', msgId: data.msgId } } as any);
      }, 0);
    } else if (data.type === 'RIG') {
      this.pendingRig.push({ msgId: data.msgId, data });
    }
  }

  terminate() {
    this.terminated = true;
  }

  get outstandingRig(): number {
    return this.pendingRig.length;
  }

  private take(msgId: number): { msgId: number; data: any } | undefined {
    const idx = this.pendingRig.findIndex(r => r.msgId === msgId);
    if (idx === -1) return undefined;
    return this.pendingRig.splice(idx, 1)[0];
  }

  private lastRig(): { msgId: number; data: any } | undefined {
    return this.pendingRig[this.pendingRig.length - 1];
  }

  /**
   * Emits RIG_DONE for the given request. By default the buffers are sized
   * correctly for the request and echoed back in the payload.
   */
  respond(msgId: number, opts: RespondOptions = {}) {
    const req = this.take(msgId);
    if (!req) throw new Error(`No outstanding RIG request with msgId ${msgId}`);
    const { data } = req;
    const vertexCount = data.payload.posBuffer.byteLength / (Float32Array.BYTES_PER_ELEMENT * 3),
      mode = data.payload.mode,
      useSAB = mode === 'SAB',
      make = (bytes: number) =>
        useSAB ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes);

    let indicesBuffer: ArrayBuffer | SharedArrayBuffer;
    let weightsBuffer: ArrayBuffer | SharedArrayBuffer;
    if (opts.bufferElements !== undefined) {
      indicesBuffer = make(opts.bufferElements * Uint16Array.BYTES_PER_ELEMENT);
      weightsBuffer = make(opts.bufferElements * Float32Array.BYTES_PER_ELEMENT);
    } else {
      indicesBuffer = data.payload.indicesBuffer;
      weightsBuffer = data.payload.weightsBuffer;
    }

    const payload: any = { rig: opts.rig ?? RIG };
    if (opts.echoBuffers !== false) {
      payload.indicesBuffer = indicesBuffer;
      payload.weightsBuffer = weightsBuffer;
    }

    this.onmessage?.({ data: { type: 'RIG_DONE', msgId, payload } } as any);
  }

  respondLast(opts: RespondOptions = {}) {
    const last = this.lastRig();
    if (!last) throw new Error('No outstanding RIG request');
    this.respond(last.msgId, opts);
  }

  emitError(msgId: number, message: string) {
    this.take(msgId);
    this.onmessage?.({ data: { type: 'ERROR', msgId, payload: message } } as any);
  }

  static reset() {
    ControllableWorker.instances = [];
  }

  static latest(): ControllableWorker {
    return ControllableWorker.instances[ControllableWorker.instances.length - 1];
  }
}

function makeMesh(vertexCount = 2): THREE.Mesh {
  const positions = new Float32Array(vertexCount * 3);
  for (let i = 0; i < positions.length; i++) positions[i] = i;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
}

/** Lets queued microtasks and timers settle. */
const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function rigMsgIds(worker: ControllableWorker): number[] {
  return worker.postMessageCalls.filter(c => c.data.type === 'RIG').map(c => c.data.msgId);
}

describe('RiggingEngine session isolation', () => {
  beforeEach(() => {
    ControllableWorker.reset();
    (globalThis as any).Worker = ControllableWorker;
    // Force the Transferable path unless a test opts into SAB.
    (globalThis as any).crossOriginIsolated = false;
  });

  afterEach(() => {
    delete (globalThis as any).crossOriginIsolated;
  });

  it('should initialize and run autoRig', async () => {
    const engine = new RiggingEngine();
    await engine.init();

    const mesh = makeMesh(2);
    const pending = engine.autoRig(mesh);
    await flush();
    ControllableWorker.latest().respondLast();

    const skinnedMesh = await pending;
    expect(skinnedMesh).toBeInstanceOf(THREE.SkinnedMesh);
    expect(skinnedMesh.geometry.getAttribute('skinIndex')).toBeDefined();
    expect(skinnedMesh.geometry.getAttribute('skinWeight')).toBeDefined();
    expect(skinnedMesh.skeleton.bones.map(b => b.name)).toEqual(
      expect.arrayContaining([JointType.Hips])
    );

    engine.dispose();
  });

  it('invalidates the older rig when a newer rig starts (out-of-order replies)', async () => {
    const engine = new RiggingEngine();
    await engine.init();
    const worker = ControllableWorker.latest();

    const first = engine.rig(makeMesh(2));
    const firstOutcome = first.then(() => 'resolved' as const, (e: any) => e);
    await flush();
    const [firstMsgId] = [rigMsgIds(worker)[0]];

    const second = engine.rig(makeMesh(4));
    await flush();
    const secondId = rigMsgIds(worker)[1];

    // The older request rejects as soon as it is superseded.
    const firstResult = await firstOutcome;
    expect(firstResult).toMatchObject({ code: 'AUTORIG_SESSION_CANCELLED' });

    // Newer reply arrives first, then the stale one.
    worker.respond(secondId);
    const secondMesh = await second;
    expect(secondMesh.geometry.getAttribute('skinIndex').count).toBe(4);
    expect(secondMesh.skeleton.bones.length).toBe(3);

    // Late stale reply is dropped silently: no throw, no skeleton change.
    worker.respond(firstMsgId);
    await flush();
    expect((engine as any).activeSkeleton).toBe(secondMesh.skeleton);
    expect((engine as any).activeSkeleton.bones.length).toBe(3);

    engine.dispose();
  });

  it('rejects a cancelled request with a clear error and never returns a SkinnedMesh', async () => {
    const engine = new RiggingEngine();
    await engine.init();
    const worker = ControllableWorker.latest();

    const first = engine.rig(makeMesh(2));
    const firstOutcome = first.then(
      () => 'resolved' as const,
      (e: any) => e
    );
    await flush();
    const firstMsgId = rigMsgIds(worker)[0];
    expect(firstMsgId).toBeDefined();

    const second = engine.rig(makeMesh(2));
    await flush();

    const rejection = await firstOutcome;
    expect(rejection).toBeInstanceOf(Error);
    expect(rejection.code).toBe('AUTORIG_SESSION_CANCELLED');
    expect(rejection.message).toMatch(/cancelled/i);

    const secondId = rigMsgIds(worker)[1];
    worker.respond(secondId);
    await second;
  });

  it('rejects when worker skinning buffers do not match the request vertex count', async () => {
    const engine = new RiggingEngine();
    await engine.init();
    const worker = ControllableWorker.latest();

    const pending = engine.rig(makeMesh(3)); // expects 3 * 4 = 12 elements per buffer
    await flush();
    const msgId = rigMsgIds(worker)[0];

    worker.respond(msgId, { bufferElements: 8 }); // wrong size
    await expect(pending).rejects.toMatchObject({ code: 'AUTORIG_BUFFER_SIZE_MISMATCH' });
    // The invalid result must not become the active skeleton.
    expect((engine as any).activeSkeleton).toBeUndefined();

    engine.dispose();
  });

  it('rejects an oversized buffer too (both ends of the range)', async () => {
    const engine = new RiggingEngine();
    await engine.init();
    const worker = ControllableWorker.latest();

    const pending = engine.rig(makeMesh(3));
    await flush();
    worker.respond(rigMsgIds(worker)[0], { bufferElements: 20 }); // too many
    await expect(pending).rejects.toMatchObject({ code: 'AUTORIG_BUFFER_SIZE_MISMATCH' });
    expect((engine as any).activeSkeleton).toBeUndefined();

    engine.dispose();
  });

  it('accepts correctly sized buffers and binds them', async () => {
    const engine = new RiggingEngine();
    await engine.init();
    const worker = ControllableWorker.latest();

    const pending = engine.rig(makeMesh(3));
    await flush();
    worker.respond(rigMsgIds(worker)[0]); // default: exactly 3 * 4 elements

    const skinned = await pending;
    expect(skinned.geometry.getAttribute('skinIndex').count).toBe(3);
    expect(skinned.geometry.getAttribute('skinWeight').count).toBe(3);

    engine.dispose();
  });

  it('applies the same session + buffer rules on the SharedArrayBuffer path', async () => {
    (globalThis as any).crossOriginIsolated = true;
    const engine = new RiggingEngine();
    await engine.init();
    const worker = ControllableWorker.latest();

    const first = engine.rig(makeMesh(2));
    const firstOutcome = first.then(
      () => 'resolved' as const,
      (e: any) => e
    );
    await flush();
    const firstId = rigMsgIds(worker)[0];

    const second = engine.rig(makeMesh(2));
    await flush();
    const secondId = rigMsgIds(worker)[1];

    expect(await firstOutcome).toMatchObject({ code: 'AUTORIG_SESSION_CANCELLED' });

    // SAB: the worker writes in place, so no buffer is echoed back.
    worker.respond(secondId, { echoBuffers: false });
    const skinned = await second;
    expect(skinned.geometry.getAttribute('skinIndex').count).toBe(2);

    // Late stale SAB reply is dropped.
    worker.respond(firstId, { echoBuffers: false });
    await flush();
    expect((engine as any).activeSkeleton).toBe(skinned.skeleton);

    // Wrong-sized SAB reply rejected (worker echoes a mis-sized buffer).
    const third = engine.rig(makeMesh(2));
    const thirdOutcome = third.then(
      () => 'resolved' as const,
      (e: any) => e
    );
    await flush();
    const thirdId = rigMsgIds(worker)[2];
    worker.respond(thirdId, { bufferElements: 4 });
    expect(await thirdOutcome).toMatchObject({ code: 'AUTORIG_BUFFER_SIZE_MISMATCH' });

    engine.dispose();
  });

  it('dispose rejects all in-flight requests, terminates the worker and is idempotent', async () => {
    const engine = new RiggingEngine();
    await engine.init();
    const worker = ControllableWorker.latest();

    const pending = engine.rig(makeMesh(2));
    await flush();

    const rejection = pending.catch(e => e);
    engine.dispose();

    expect(await rejection).toMatchObject({ code: 'AUTORIG_DISPOSED' });
    expect(worker.terminated).toBe(true);
    expect((engine as any).pendingRequests.size).toBe(0);
    expect((engine as any).activeSkeleton).toBeUndefined();

    // Second dispose is a safe no-op.
    expect(() => engine.dispose()).not.toThrow();
    expect(worker.terminated).toBe(true);

    // Rigging after dispose rejects without sending a new request.
    await expect(engine.rig(makeMesh(2))).rejects.toMatchObject({ code: 'AUTORIG_DISPOSED' });
    expect(rigMsgIds(worker).length).toBe(1);
  });

  it('dispose clears IK targets', async () => {
    const engine = new RiggingEngine();
    await engine.init();
    const worker = ControllableWorker.latest();

    const pending = engine.rig(makeMesh(2));
    await flush();
    worker.respond(rigMsgIds(worker)[0]);
    const skinned = await pending;

    const target: IKTarget = { joint: JointType.Head, position: new THREE.Vector3(1, 2, 3), influence: 1 };
    engine.setIKTarget(target);
    expect((engine as any).ikSolver.targets.get(skinned.skeleton)).toBeDefined();

    engine.dispose();
    expect((engine as any).activeSkeleton).toBeUndefined();
    expect((engine as any).ikSolver.targets.get(skinned.skeleton)).toBeUndefined();
  });
});

describe('AutoRigger IK target isolation', () => {
  let engine: AutoRigger;

  beforeEach(async () => {
    ControllableWorker.reset();
    (globalThis as any).Worker = ControllableWorker;
    (globalThis as any).crossOriginIsolated = false;
    engine = new AutoRigger();
    await engine.init();
  });

  afterEach(() => {
    engine.dispose();
    delete (globalThis as any).crossOriginIsolated;
  });

  it('setIKTarget only affects the current skeleton; stale targets are cleared on switch', async () => {
    const worker = ControllableWorker.latest();

    const first = engine.rig(makeMesh(2));
    await flush();
    worker.respond(rigMsgIds(worker)[0]);
    const firstMesh = await first;

    engine.setIKTarget({ joint: JointType.Head, position: new THREE.Vector3(10, 2, 0), influence: 1 });
    // IK rotates the parent chain (Spine) so the effector (Head) points at the target.
    const firstSpine = firstMesh.skeleton.bones.find(b => b.name === JointType.Spine)!;
    const before = firstSpine.quaternion.clone();

    engine.animate();
    expect(firstSpine.quaternion.equals(before)).toBe(false); // IK pulled the joint

    // Bind a second skeleton; the old target must not apply to it.
    const second = engine.rig(makeMesh(2));
    await flush();
    worker.respond(rigMsgIds(worker)[1]);
    const secondMesh = await second;

    const secondSpine = secondMesh.skeleton.bones.find(b => b.name === JointType.Spine)!;
    const secondBefore = secondSpine.quaternion.clone();

    engine.animate();
    expect(secondSpine.quaternion.equals(secondBefore)).toBe(true);
    // The old skeleton no longer receives its stale target either.
    expect((engine as any).ikSolver.targets.get(firstMesh.skeleton)).toBeUndefined();
  });

  it('animate is a safe no-op without an active skeleton', () => {
    expect(() => engine.animate()).not.toThrow();
  });

  it('animate safely skips targets whose joint does not exist', async () => {
    const worker = ControllableWorker.latest();
    const pending = engine.rig(makeMesh(2));
    await flush();
    worker.respond(rigMsgIds(worker)[0]);
    await pending;

    engine.setIKTarget({ joint: 'UnknownJoint' as JointType, position: new THREE.Vector3(1, 1, 1), influence: 1 });
    expect(() => engine.animate()).not.toThrow();
  });

  it('ignores setIKTarget when no skeleton is active', () => {
    expect(() =>
      engine.setIKTarget({ joint: JointType.Head, position: new THREE.Vector3(1, 1, 1), influence: 1 })
    ).not.toThrow();
  });
});

describe('ProceduralIK per-skeleton targets', () => {
  function bone(name: string, parent?: THREE.Bone, y = 0): THREE.Bone {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(0, y, 0);
    if (parent) parent.add(b);
    return b;
  }

  it('keeps targets isolated per skeleton and clears them on request', () => {
    const solver = new ProceduralIK(10);
    const root1 = bone('Hips', undefined, 0);
    const child1 = bone('Head', root1, 2);
    const sk1 = new THREE.Skeleton([root1, child1]);

    const root2 = bone('Hips', undefined, 0);
    const child2 = bone('Head', root2, 2);
    const sk2 = new THREE.Skeleton([root2, child2]);

    solver.addTarget(sk1, { joint: JointType.Head, position: new THREE.Vector3(0, 5, 1), influence: 1 });
    const before = child2.quaternion.clone();
    solver.solve(sk2);
    expect(child2.quaternion.equals(before)).toBe(true);

    solver.clearTargets(sk1);
    const before2 = child1.quaternion.clone();
    solver.solve(sk1);
    expect(child1.quaternion.equals(before2)).toBe(true);
  });

  it('skips missing joint names without throwing', () => {
    const solver = new ProceduralIK(10);
    const root = bone('Hips', undefined, 0);
    const sk = new THREE.Skeleton([root]);
    solver.addTarget(sk, { joint: JointType.LeftHand, position: new THREE.Vector3(1, 1, 1), influence: 1 });
    expect(() => solver.solve(sk)).not.toThrow();
  });
});
