import * as THREE from 'three';
import { MeshAnalyzer } from '../topology/MeshAnalyzer';
import { ProceduralIK } from '../ik/ProceduralIK';
import { RiggingOptions, IKTarget, SkeletonRig } from '../types';

/**
 * Raised when a rig request is superseded by a newer rig session on the same
 * AutoRigger instance. The cancelled caller never receives a SkinnedMesh.
 */
export class RigSessionCancelledError extends Error {
  public readonly code = 'AUTORIG_SESSION_CANCELLED';

  constructor(
    message = '[AutoRig] Rig request was cancelled because a newer rig session started on this instance.'
  ) {
    super(message);
    this.name = 'RigSessionCancelledError';
  }
}

/**
 * Raised when the worker-returned skinning buffers do not describe exactly the
 * vertices that originated the request. Such buffers are dropped and are never
 * attached to geometry.
 */
export class RigBufferSizeError extends Error {
  public readonly code = 'AUTORIG_BUFFER_SIZE_MISMATCH';

  constructor(
    public readonly vertexCount: number,
    public readonly indexLength: number,
    public readonly weightLength: number
  ) {
    super(
      `[AutoRig] Worker returned skinning buffers that do not match the request vertex count: ` +
        `expected ${vertexCount * 4} elements (4 per vertex for ${vertexCount} vertices), ` +
        `received ${indexLength} index and ${weightLength} weight elements.`
    );
    this.name = 'RigBufferSizeError';
  }
}

/**
 * Raised for requests that are still in flight when dispose() tears the engine
 * down, and for any use of the engine after disposal.
 */
export class RiggingDisposedError extends Error {
  public readonly code = 'AUTORIG_DISPOSED';

  constructor(message = '[AutoRig] Engine was disposed before the request completed.') {
    super(message);
    this.name = 'RiggingDisposedError';
  }
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason?: any) => void;
}

export class AutoRigger {
  private analyzer: MeshAnalyzer;
  private ikSolver: ProceduralIK;
  private worker: Worker | null = null;
  private isInitialized = false;
  private msgIdCounter = 0;
  private pendingRequests = new Map<number, PendingRequest>();
  private activeSkeleton?: THREE.Skeleton;
  /** Monotonic session id; bumped by every rig() call and by dispose(). */
  private rigGeneration = 0;
  /** msgId of the newest in-flight rig request, if any. */
  private activeRigMsgId: number | null = null;
  private disposed = false;

  constructor(private options: RiggingOptions = {}) {
    this.analyzer = new MeshAnalyzer();
    this.ikSolver = new ProceduralIK(options.ikIterations ?? 15);
  }

  async init(): Promise<void> {
    if (this.disposed) {
      throw new RiggingDisposedError('[AutoRig] Cannot initialize a disposed engine.');
    }
    if (this.isInitialized) return;

    // Fallback URL resolving for both Vite and plain build output
    const workerUrl = new URL(
      // @ts-ignore
      import.meta.env ? '../worker/rigWorker.ts' : './worker/rigWorker.js',
      import.meta.url
    );
    this.worker = new Worker(workerUrl, { type: 'module' });

    this.worker.onmessage = (e) => this.handleWorkerMessage(e);
    this.worker.onerror = (e) => {
      console.error('[AutoRig] Worker error:', e);
    };

    console.log('[AutoRig] Initializing ML Engine in Worker...');

    await this.postWorkerMessage('INIT', {
      modelPath: this.options.modelPath || '/models/joint_estimator_v1.onnx'
    });

    if (this.disposed) {
      throw new RiggingDisposedError('[AutoRig] Engine was disposed during initialization.');
    }

    this.isInitialized = true;
    console.log('[AutoRig] Ready.');
  }

  private handleWorkerMessage(e: MessageEvent) {
    const { type, payload, msgId } = e.data;
    const req = this.pendingRequests.get(msgId);

    if (type === 'ERROR') {
      if (req) {
        req.reject(new Error(payload));
      } else {
        console.error('[AutoRig] Worker error:', payload);
      }
      return;
    }

    // Requests cancelled by a newer session (or by dispose) have already been
    // rejected and removed from the pending map, so a late result is dropped
    // here instead of being applied to the active skeleton.
    if (req) {
      req.resolve(payload);
    }
  }

  private postWorkerMessage(
    type: string,
    payload: any,
    transfers: Transferable[] = []
  ): Promise<any> {
    return new Promise((resolve, reject) => {
      const msgId = ++this.msgIdCounter;

      const settle = () => {
        this.pendingRequests.delete(msgId);
        if (this.activeRigMsgId === msgId) {
          this.activeRigMsgId = null;
        }
      };

      this.pendingRequests.set(msgId, {
        resolve: (value: any) => {
          settle();
          resolve(value);
        },
        reject: (reason?: any) => {
          settle();
          reject(reason);
        }
      });

      if (type === 'RIG') {
        this.activeRigMsgId = msgId;
      }

      this.worker!.postMessage({ type, payload, msgId }, transfers);
    });
  }

  /**
   * Starts a new rig session. The previous in-flight rig request (if any) is
   * invalidated immediately: its caller is rejected with
   * RigSessionCancelledError and its eventual worker result is ignored.
   */
  private beginRigSession(): number {
    const session = ++this.rigGeneration;
    this.cancelActiveRigRequest(new RigSessionCancelledError());
    return session;
  }

  private cancelActiveRigRequest(reason: Error): void {
    const msgId = this.activeRigMsgId;
    this.activeRigMsgId = null;
    if (msgId === null) return;

    const req = this.pendingRequests.get(msgId);
    if (!req) return;

    this.pendingRequests.delete(msgId);
    req.reject(reason);
  }

  /**
   * Ensures a completed request still belongs to the newest rig session before
   * its result is allowed to touch the active skeleton or be returned.
   */
  private assertActiveSession(session: number): void {
    if (this.disposed) {
      throw new RiggingDisposedError();
    }
    if (session !== this.rigGeneration) {
      throw new RigSessionCancelledError();
    }
  }

  private assertBufferSizes(vertexCount: number, indexLength: number, weightLength: number): void {
    const expected = vertexCount * 4;
    if (indexLength !== expected || weightLength !== expected) {
      throw new RigBufferSizeError(vertexCount, indexLength, weightLength);
    }
  }

  /**
   * Resolves the skinning buffer the worker filled in. Real workers may return
   * the buffer in the payload (after transfer) or write in place (SAB). When
   * nothing usable is echoed, the original buffer is used only if it is still
   * attached; a detached (zero-length) buffer is treated as an empty result so
   * it fails size validation instead of silently binding stale data.
   */
  private resolveResultBuffer<T extends Uint16Array | Float32Array>(
    returned: unknown,
    original: ArrayBuffer | SharedArrayBuffer,
    ctor: new (buffer: ArrayBufferLike) => T
  ): T {
    const isBufferLike = (value: unknown): value is ArrayBuffer | SharedArrayBuffer =>
      value instanceof ArrayBuffer ||
      (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer);

    if (isBufferLike(returned) && returned.byteLength > 0) {
      return new ctor(returned);
    }
    if (original.byteLength > 0) {
      return new ctor(original);
    }
    return new ctor(new ArrayBuffer(0));
  }

  /**
   * Atomically publishes a newly bound skeleton. Targets registered against the
   * previous skeleton are discarded so they can never pull bones of the new one.
   */
  private setActiveSkeleton(skeleton: THREE.Skeleton): void {
    if (this.activeSkeleton && this.activeSkeleton !== skeleton) {
      this.ikSolver.clearTargets(this.activeSkeleton);
    }
    this.activeSkeleton = skeleton;
  }

  /**
   * Dual-Pipe Autonomous Auto-Rigging:
   * 1. If crossOriginIsolated & SharedArrayBuffer are available: zero-copy shared memory.
   * 2. Otherwise: zero-copy Transferable ArrayBuffers (works anywhere without COOP/COEP headers).
   *
   * Every call opens an independent session. A newer rig() on the same instance
   * invalidates the older request; cancelled requests reject and their worker
   * results are never written to the active skeleton.
   */
  async rig(mesh: THREE.Mesh): Promise<THREE.SkinnedMesh> {
    if (this.disposed) {
      throw new RiggingDisposedError();
    }
    if (!this.isInitialized || !this.worker) throw new Error('[AutoRig] Engine not initialized.');

    const session = this.beginRigSession();

    console.log('[AutoRig] Analyzing topology & detecting joints in Worker...');

    const geometry = mesh.geometry;
    const positions = geometry.attributes.position.array as Float32Array;
    const vertexCount = positions.length / 3;

    const isSABSupported =
      typeof SharedArrayBuffer !== 'undefined' &&
      (typeof crossOriginIsolated !== 'undefined' ? crossOriginIsolated : false);

    if (isSABSupported) {
      // Tier 1: SharedArrayBuffer Zero-Copy
      const posBuffer = new SharedArrayBuffer(positions.length * Float32Array.BYTES_PER_ELEMENT);
      new Float32Array(posBuffer).set(positions);

      const indicesBuffer = new SharedArrayBuffer(vertexCount * 4 * Uint16Array.BYTES_PER_ELEMENT);
      const weightsBuffer = new SharedArrayBuffer(vertexCount * 4 * Float32Array.BYTES_PER_ELEMENT);

      const payload = await this.postWorkerMessage(
        'RIG',
        {
          mode: 'SAB',
          posBuffer,
          indicesBuffer,
          weightsBuffer,
          falloff: this.options.skinningFalloff ?? 2.0
        },
        []
      );

      this.assertActiveSession(session);

      // SAB buffers are shared: the worker writes in place. Accept an echoed
      // buffer when present, otherwise read the shared buffer directly.
      const resultIndices = this.resolveResultBuffer(
        payload.indicesBuffer,
        indicesBuffer,
        Uint16Array
      );
      const resultWeights = this.resolveResultBuffer(
        payload.weightsBuffer,
        weightsBuffer,
        Float32Array
      );

      console.log('[AutoRig] Applying procedural skin weights (SAB mode)...');
      return this.applyRigResult(mesh, vertexCount, payload, resultIndices, resultWeights);
    } else {
      // Tier 2: Universal Transferable ArrayBuffer Zero-Copy (No CORS/Spectre headers required)
      const posBuffer = new Float32Array(positions).buffer;
      const indicesBuffer = new ArrayBuffer(vertexCount * 4 * Uint16Array.BYTES_PER_ELEMENT);
      const weightsBuffer = new ArrayBuffer(vertexCount * 4 * Float32Array.BYTES_PER_ELEMENT);

      const payload = await this.postWorkerMessage(
        'RIG',
        {
          mode: 'TRANSFERABLE',
          posBuffer,
          indicesBuffer,
          weightsBuffer,
          falloff: this.options.skinningFalloff ?? 2.0
        },
        [posBuffer, indicesBuffer, weightsBuffer]
      );

      this.assertActiveSession(session);

      // Real workers return the transferred buffers in the payload. Fall back to
      // the buffers we allocated only when they are still attached (byteLength
      // intact); a detached buffer is treated as absent.
      const resultIndices = this.resolveResultBuffer(
        payload.indicesBuffer,
        indicesBuffer,
        Uint16Array
      );
      const resultWeights = this.resolveResultBuffer(
        payload.weightsBuffer,
        weightsBuffer,
        Float32Array
      );

      return this.applyRigResult(mesh, vertexCount, payload, resultIndices, resultWeights);
    }
  }

  /**
   * Validates the worker's skinning buffers against the request's vertex count
   * and, only when they match exactly, binds them to a new SkinnedMesh. A
   * mismatch throws (dropping the buffers) so out-of-range influences are never
   * written into geometry. Shared by both the SAB and Transferable paths so the
   * same session/buffer rules apply to each.
   */
  private applyRigResult(
    mesh: THREE.Mesh,
    vertexCount: number,
    payload: any,
    resultIndices: Uint16Array,
    resultWeights: Float32Array
  ): THREE.SkinnedMesh {
    const rig = payload.rig as SkeletonRig;
    if (!rig) {
      throw new Error('[AutoRig] Worker result is missing skeleton rig data.');
    }

    // The worker must report (when it does) and expose exactly 4 entries per
    // requested vertex.
    const reportedIndexLength =
      typeof payload.indicesLength === 'number' ? payload.indicesLength : resultIndices.length;
    const reportedWeightLength =
      typeof payload.weightsLength === 'number' ? payload.weightsLength : resultWeights.length;

    this.assertBufferSizes(vertexCount, resultIndices.length, resultWeights.length);
    this.assertBufferSizes(vertexCount, reportedIndexLength, reportedWeightLength);

    const skinnedMesh = this.analyzer.bindSkeletonWithWeights(
      mesh,
      rig,
      resultIndices,
      resultWeights
    );
    this.setActiveSkeleton(skinnedMesh.skeleton);
    return skinnedMesh;
  }

  /**
   * Alias for rig(mesh) for backward compatibility.
   */
  async autoRig(mesh: THREE.Mesh): Promise<THREE.SkinnedMesh> {
    return this.rig(mesh);
  }

  animate(): void {
    // Safe no-op when nothing is rigged yet.
    if (!this.activeSkeleton) return;
    this.ikSolver.solve(this.activeSkeleton);
  }

  /**
   * Registers an IK target for the currently active skeleton only. When no
   * skeleton is active the target is ignored, so it can never leak onto a
   * skeleton bound later.
   */
  setIKTarget(target: IKTarget): void {
    if (!this.activeSkeleton) return;
    this.ikSolver.addTarget(this.activeSkeleton, target);
  }

  /**
   * Terminates the worker, rejects every in-flight request, discards IK targets
   * and the active skeleton reference. Safe to call repeatedly.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    // Any pending request belongs to a session that no longer exists.
    this.rigGeneration++;

    const pending = Array.from(this.pendingRequests.values());
    this.pendingRequests.clear();
    this.activeRigMsgId = null;

    for (const req of pending) {
      try {
        req.reject(new RiggingDisposedError());
      } catch {
        // Rejections of already-settled promises are harmless.
      }
    }

    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      try {
        this.worker.terminate();
      } catch {
        // A worker shim without terminate() is still detached by nulling above.
      }
      this.worker = null;
    }

    this.isInitialized = false;

    if (this.activeSkeleton) {
      this.ikSolver.clearTargets(this.activeSkeleton);
      this.activeSkeleton = undefined;
    }
  }
}

export { AutoRigger as RiggingEngine };
