import { describe, it, expect, vi } from 'vitest';
import { BoxGeometry, SphereGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import {
	Brush,
	Evaluator,
	Operation,
	OperationGroup,
	ADDITION,
	SUBTRACTION,
	DIFFERENCE,
	HalfEdgeMap,
	computeMeshVolume,
} from '../src';

function boxBrush( size, position = [ 0, 0, 0 ] ) {

	const brush = new Brush( new BoxGeometry( size, size, size ) );
	brush.position.set( position[ 0 ], position[ 1 ], position[ 2 ] );
	brush.updateMatrixWorld( true );
	return brush;

}

function sphereBrush( radius, position = [ 0, 0, 0 ], widthSegments = 24, heightSegments = 16 ) {

	const brush = new Brush( new SphereGeometry( radius, widthSegments, heightSegments ) );
	brush.position.set( position[ 0 ], position[ 1 ], position[ 2 ] );
	brush.updateMatrixWorld( true );
	return brush;

}

// Captures the geometry-level facts that must stay identical between a reused
// result brush chain and a chain built from fresh intermediate brushes.
function snapshot( brush ) {

	brush.updateMatrixWorld( true );
	const geometry = brush.geometry;
	return {
		volume: computeMeshVolume( brush ),
		groupCount: geometry.groups.length,
		triCount: geometry.index ? geometry.index.count / 3 : geometry.attributes.position.count / 3,
		groupTriCounts: geometry.groups.map( group => group.count / 3 ),
	};

}

function expectSnapshotsMatch( actual, expected, volumeDigits = 6 ) {

	expect( actual.triCount ).toBe( expected.triCount );
	expect( actual.groupCount ).toBe( expected.groupCount );
	expect( actual.groupTriCounts ).toEqual( expected.groupTriCounts );
	expect( actual.volume ).toBeCloseTo( expected.volume, volumeDigits );

}

describe( 'Brush cache invalidation after geometry rebuild', () => {

	it( 'rebuilds the bounds tree, half edges and group indices after evaluate writes the target geometry', () => {

		const evaluator = new Evaluator();
		const base = boxBrush( 2 );
		const cutter = boxBrush( 1, [ 0.5, 0.5, 0.5 ] );

		const result = new Brush();
		evaluator.evaluate( base, cutter, SUBTRACTION, result );

		// Prime the caches exactly as a subsequent operation would.
		result.prepareGeometry();
		const oldHash = result._hash;
		const oldBoundsTree = result.geometry.boundsTree;
		const oldHalfEdges = result.geometry.halfEdges;
		const oldGroupIndices = result.geometry.groupIndices;

		expect( oldHash ).not.toBeNull();
		expect( oldBoundsTree ).toBeInstanceOf( MeshBVH );
		expect( oldHalfEdges ).toBeInstanceOf( HalfEdgeMap );
		expect( oldGroupIndices ).toBeInstanceOf( Uint16Array );

		// The same persistent brush is used as brushA AND as the write target,
		// so its geometry is rebuilt in place.
		const nextCutter = boxBrush( 0.8, [ - 0.5, - 0.5, - 0.5 ] );
		evaluator.evaluate( result, nextCutter, SUBTRACTION, result );

		// The stale hash and topology caches must have been invalidated by the
		// write-back rather than surviving the geometry rebuild.
		expect( result._hash ).toBeNull();
		expect( result.geometry.boundsTree ).toBeNull();
		expect( result.geometry.halfEdges ).toBeNull();
		expect( result.geometry.groupIndices ).toBeNull();

		// The next preparation must regenerate every cache from the new topology.
		result.prepareGeometry();

		expect( result._hash ).not.toBeNull();
		expect( result._hash ).not.toBe( oldHash );
		expect( result.geometry.boundsTree ).toBeInstanceOf( MeshBVH );
		expect( result.geometry.halfEdges ).toBeInstanceOf( HalfEdgeMap );
		expect( result.geometry.groupIndices ).toBeInstanceOf( Uint16Array );
		expect( result.geometry.boundsTree ).not.toBe( oldBoundsTree );
		expect( result.geometry.halfEdges ).not.toBe( oldHalfEdges );
		expect( result.geometry.groupIndices ).not.toBe( oldGroupIndices );

		const triCount = result.geometry.index.count / 3;
		expect( result.geometry.groupIndices.length ).toBe( triCount );
		for ( let i = 0; i < result.geometry.groupIndices.length; i ++ ) {

			expect( result.geometry.groupIndices[ i ] ).toBeLessThan( result.geometry.groups.length );

		}

	} );

	it( 'disposeCacheData resets the cache key so the brush can be evaluated again', () => {

		const evaluator = new Evaluator();
		const brush = boxBrush( 2 );
		const cutter = boxBrush( 1, [ 0.5, 0.5, 0.5 ] );

		brush.prepareGeometry();
		expect( brush.geometry.boundsTree ).toBeInstanceOf( MeshBVH );

		brush.disposeCacheData();
		expect( brush.geometry.boundsTree ).toBeNull();
		expect( brush.geometry.halfEdges ).toBeNull();
		expect( brush.geometry.groupIndices ).toBeNull();

		// Before the fix the old _hash made prepareGeometry() early-return with
		// a null bounds tree and the operation crashed with "bvhcast" of null.
		expect( () => evaluator.evaluate( brush, cutter, SUBTRACTION ) ).not.toThrow();

		const secondCutter = boxBrush( 1, [ - 0.5, - 0.5, - 0.5 ] );
		const output = evaluator.evaluate( brush, secondCutter, SUBTRACTION );
		expect( computeMeshVolume( output ) ).toBeGreaterThan( 0 );

	} );

	it( 'recovers when disposeCacheData is called on a brush that was written by evaluate', () => {

		const evaluator = new Evaluator();
		const base = boxBrush( 2 );
		const result = new Brush();

		evaluator.evaluate( base, boxBrush( 1, [ 0.5, 0.5, 0.5 ] ), SUBTRACTION, result );
		result.prepareGeometry();
		result.disposeCacheData();

		expect( () => {

			evaluator.evaluate(
				result,
				boxBrush( 0.8, [ - 0.5, - 0.5, - 0.5 ] ),
				SUBTRACTION,
				result,
			);

		} ).not.toThrow();

		expect( computeMeshVolume( result ) ).toBeGreaterThan( 0 );

		// The write-back invalidates the post-write caches; the next preparation
		// must rebuild them from the final geometry.
		result.prepareGeometry();
		expect( result.geometry.boundsTree ).toBeInstanceOf( MeshBVH );
		expect( result.geometry.halfEdges ).toBeInstanceOf( HalfEdgeMap );
		expect( result.geometry.groupIndices ).toBeInstanceOf( Uint16Array );

	} );

	it( 'disposeCacheData on a brush that never prepared caches does not throw', () => {

		expect( () => new Brush().disposeCacheData() ).not.toThrow();

	} );

} );

describe( 'Repeated result-brush reuse', () => {

	it( 'matches a fresh-brush chain when one result brush is reused as target and brushA twice', () => {

		const reusedEvaluator = new Evaluator();
		reusedEvaluator.useGroups = true;
		reusedEvaluator.consolidateGroups = false;
		reusedEvaluator.removeUnusedMaterials = false;

		const freshEvaluator = new Evaluator();
		freshEvaluator.useGroups = true;
		freshEvaluator.consolidateGroups = false;
		freshEvaluator.removeUnusedMaterials = false;

		// Fixed BoxGeometry layout. The first two reused results happen to share
		// their index and position counts, which collides the old hash key even
		// though the topology/grouping changed - the stale cache window the fix
		// has to close.
		const base = [ 2, [ 0, 0, 0 ]];
		const cut1 = [ 1.5, [ 0.3, 0.7, 0.5 ]];
		const cut2 = [ 0.9, [ 0.5, 0.7, 0.5 ]];
		const cut3 = [ 0.7, [ - 0.4, - 0.2, 0.3 ]];

		// Editor-style loop: a single persistent result brush is passed as the
		// target on every operation and becomes brushA from the second stage on.
		const reusedResult = new Brush();
		reusedEvaluator.evaluate( boxBrush( ...base ), boxBrush( ...cut1 ), SUBTRACTION, reusedResult );
		reusedEvaluator.evaluate( reusedResult, boxBrush( ...cut2 ), SUBTRACTION, reusedResult );
		const reusedStage2 = snapshot( reusedResult );

		// Second consecutive use as brushA, with a different operation.
		reusedEvaluator.evaluate( reusedResult, boxBrush( ...cut3 ), DIFFERENCE, reusedResult );
		const reusedStage3 = snapshot( reusedResult );

		// Reference chain: every intermediate result is a brand new brush.
		const freshStage0 = freshEvaluator.evaluate( boxBrush( ...base ), boxBrush( ...cut1 ), SUBTRACTION );
		const freshStage1 = freshEvaluator.evaluate( freshStage0, boxBrush( ...cut2 ), SUBTRACTION );
		const freshStage2 = snapshot( freshStage1 );
		const freshStage3Brush = freshEvaluator.evaluate( freshStage1, boxBrush( ...cut3 ), DIFFERENCE );
		const freshStage3 = snapshot( freshStage3Brush );

		expectSnapshotsMatch( reusedStage2, freshStage2 );
		expectSnapshotsMatch( reusedStage3, freshStage3 );

		// The collision sample reaches the same final topology as the fresh chain.
		expect( reusedStage3.triCount ).toBe( freshStage3.triCount );
		expect( reusedStage3.groupCount ).toBe( freshStage3.groupCount );
		expect( reusedStage3.volume ).toBeCloseTo( freshStage3.volume, 6 );

	} );

	it( 'keeps volume and group counts consistent with the default group options', () => {

		const reusedEvaluator = new Evaluator();
		const reusedResult = new Brush();
		reusedEvaluator.evaluate( boxBrush( 2 ), boxBrush( 1, [ 0.6, 0.6, 0.6 ] ), SUBTRACTION, reusedResult );
		reusedEvaluator.evaluate( reusedResult, boxBrush( 1, [ - 0.6, - 0.6, - 0.6 ] ), SUBTRACTION, reusedResult );
		reusedEvaluator.evaluate( reusedResult, boxBrush( 0.8, [ 0, 0.7, 0 ] ), ADDITION, reusedResult );
		const reused = snapshot( reusedResult );

		const freshEvaluator = new Evaluator();
		const fresh0 = freshEvaluator.evaluate( boxBrush( 2 ), boxBrush( 1, [ 0.6, 0.6, 0.6 ] ), SUBTRACTION );
		const fresh1 = freshEvaluator.evaluate( fresh0, boxBrush( 1, [ - 0.6, - 0.6, - 0.6 ] ), SUBTRACTION );
		const fresh2 = freshEvaluator.evaluate( fresh1, boxBrush( 0.8, [ 0, 0.7, 0 ] ), ADDITION );
		const fresh = snapshot( fresh2 );

		expectSnapshotsMatch( reused, fresh, 5 );
		expect( reused.groupCount ).toBeGreaterThan( 0 );

	} );

	it( 'works for repeated SphereGeometry result reuse', () => {

		const reusedEvaluator = new Evaluator();
		reusedEvaluator.consolidateGroups = false;
		reusedEvaluator.removeUnusedMaterials = false;

		const reusedResult = new Brush();
		reusedEvaluator.evaluate( sphereBrush( 1 ), sphereBrush( 0.5, [ 0.5, 0, 0 ] ), SUBTRACTION, reusedResult );
		reusedEvaluator.evaluate( reusedResult, sphereBrush( 0.4, [ - 0.4, 0.2, 0 ] ), SUBTRACTION, reusedResult );
		reusedEvaluator.evaluate( reusedResult, sphereBrush( 0.3, [ 0, - 0.3, 0.3 ] ), SUBTRACTION, reusedResult );
		const reused = snapshot( reusedResult );

		const freshEvaluator = new Evaluator();
		freshEvaluator.consolidateGroups = false;
		freshEvaluator.removeUnusedMaterials = false;
		const fresh0 = freshEvaluator.evaluate( sphereBrush( 1 ), sphereBrush( 0.5, [ 0.5, 0, 0 ] ), SUBTRACTION );
		const fresh1 = freshEvaluator.evaluate( fresh0, sphereBrush( 0.4, [ - 0.4, 0.2, 0 ] ), SUBTRACTION );
		const fresh2 = freshEvaluator.evaluate( fresh1, sphereBrush( 0.3, [ 0, - 0.3, 0.3 ] ), SUBTRACTION );
		const fresh = snapshot( fresh2 );

		expectSnapshotsMatch( reused, fresh, 4 );
		expect( reused.triCount ).toBe( fresh.triCount );
		expect( reused.groupCount ).toBe( fresh.groupCount );
		expect( reused.volume ).toBeCloseTo( fresh.volume, 4 );

	} );

} );

describe( 'evaluateHierarchy dirty propagation and cached intermediates', () => {

	function createHierarchy( { childX = 1, groupX = - 1 } = {} ) {

		const root = new Operation( new BoxGeometry( 4, 4, 4 ) );
		root.operation = ADDITION;

		const child = new Operation( new BoxGeometry( 2, 2, 2 ) );
		child.operation = SUBTRACTION;
		child.position.set( childX, 0, 0 );
		root.add( child );

		const group = new OperationGroup();
		group.position.set( groupX, 0, 0 );

		const groupChild = new Operation( new BoxGeometry( 1, 3, 1 ) );
		groupChild.operation = SUBTRACTION;
		group.add( groupChild );

		root.add( group );
		root.updateMatrixWorld( true );

		return { root, child, group, groupChild };

	}

	it( 'reuses the cached intermediate geometry and does not evaluate again when unchanged', () => {

		const evaluator = new Evaluator();
		evaluator.useGroups = false;
		const hierarchy = createHierarchy();
		const spy = vi.spyOn( evaluator, 'evaluate' );
		const target = new Brush();

		const firstResult = evaluator.evaluateHierarchy( hierarchy.root, target );
		const firstCallCount = spy.mock.calls.length;
		// One evaluate per leaf operation: the direct child and the group child.
		expect( firstCallCount ).toBe( 2 );
		const cachedGeometry = hierarchy.root._cachedGeometry;
		expect( target.geometry ).toBe( cachedGeometry );
		expect( computeMeshVolume( firstResult ) ).toBeCloseTo( 53, 5 );

		const secondResult = evaluator.evaluateHierarchy( hierarchy.root, target );

		expect( spy.mock.calls.length ).toBe( firstCallCount );
		expect( hierarchy.root._cachedGeometry ).toBe( cachedGeometry );
		expect( target.geometry ).toBe( cachedGeometry );
		expect( secondResult ).toBe( target );
		expect( computeMeshVolume( secondResult ) ).toBeCloseTo( 53, 5 );

	} );

	it( 'recomputes the cached geometry after a direct child transform and matches a fresh hierarchy', () => {

		const evaluator = new Evaluator();
		evaluator.useGroups = false;
		const hierarchy = createHierarchy();
		const spy = vi.spyOn( evaluator, 'evaluate' );
		const target = new Brush();

		evaluator.evaluateHierarchy( hierarchy.root, target );
		const callCount = spy.mock.calls.length;
		const cachedBefore = hierarchy.root._cachedGeometry;

		// The 2x2x2 cutter moves half outside the 4x4x4 root, removing less volume.
		hierarchy.child.position.x = 1.5;
		hierarchy.root.updateMatrixWorld( true );

		const result = evaluator.evaluateHierarchy( hierarchy.root, target );

		expect( spy.mock.calls.length ).toBe( callCount + 2 );
		expect( hierarchy.root._cachedGeometry ).not.toBe( cachedBefore );
		expect( target.geometry ).toBe( hierarchy.root._cachedGeometry );
		expect( computeMeshVolume( result ) ).toBeCloseTo( 55, 5 );

		const referenceEvaluator = new Evaluator();
		referenceEvaluator.useGroups = false;
		const referenceHierarchy = createHierarchy( { childX: 1.5, groupX: - 1 } );
		const reference = referenceEvaluator.evaluateHierarchy( referenceHierarchy.root );

		expect( computeMeshVolume( result ) ).toBeCloseTo( computeMeshVolume( reference ), 6 );
		expect( result.geometry.index.count ).toBe( reference.geometry.index.count );
		expect( result.geometry.groups.length ).toBe( reference.geometry.groups.length );

	} );

	it( 'recomputes after a nested OperationGroup transform and matches a fresh hierarchy', () => {

		const evaluator = new Evaluator();
		evaluator.useGroups = false;
		const hierarchy = createHierarchy( { childX: 1.5, groupX: - 1 } );
		const spy = vi.spyOn( evaluator, 'evaluate' );
		const target = new Brush();

		evaluator.evaluateHierarchy( hierarchy.root, target );
		const callCount = spy.mock.calls.length;
		const cachedBefore = hierarchy.root._cachedGeometry;
		expect( computeMeshVolume( target ) ).toBeCloseTo( 55, 5 );

		// Shift the group so its 1x3x1 cutter crosses the root's x = -2 face.
		hierarchy.group.position.x = - 2.2;
		hierarchy.root.updateMatrixWorld( true );

		const result = evaluator.evaluateHierarchy( hierarchy.root, target );

		expect( spy.mock.calls.length ).toBe( callCount + 2 );
		expect( hierarchy.root._cachedGeometry ).not.toBe( cachedBefore );
		expect( computeMeshVolume( result ) ).toBeCloseTo( 57.1, 3 );

		const referenceEvaluator = new Evaluator();
		referenceEvaluator.useGroups = false;
		const referenceHierarchy = createHierarchy( { childX: 1.5, groupX: - 2.2 } );
		const reference = referenceEvaluator.evaluateHierarchy( referenceHierarchy.root );

		expect( computeMeshVolume( result ) ).toBeCloseTo( computeMeshVolume( reference ), 6 );
		expect( result.geometry.index.count ).toBe( reference.geometry.index.count );

	} );

	it( 'recomputes when the hierarchy root brush itself is dirty', () => {

		const evaluator = new Evaluator();
		evaluator.useGroups = false;
		const hierarchy = createHierarchy();
		const spy = vi.spyOn( evaluator, 'evaluate' );
		const target = new Brush();

		evaluator.evaluateHierarchy( hierarchy.root, target );
		const callCount = spy.mock.calls.length;
		const cachedBefore = hierarchy.root._cachedGeometry;

		hierarchy.root.position.x = 0.35;
		hierarchy.root.updateMatrixWorld( true );
		evaluator.evaluateHierarchy( hierarchy.root, target );

		expect( spy.mock.calls.length ).toBe( callCount + 2 );
		expect( hierarchy.root._cachedGeometry ).not.toBe( cachedBefore );

	} );

	it( 'recomputes group-bearing hierarchy results after a child transform and matches a fresh hierarchy', () => {

		// Default group options (useGroups / consolidateGroups / removeUnusedMaterials).
		const evaluator = new Evaluator();
		const hierarchy = createHierarchy();
		const target = new Brush();

		const first = evaluator.evaluateHierarchy( hierarchy.root, target );
		expect( first.geometry.groups.length ).toBeGreaterThan( 0 );
		const cachedBefore = hierarchy.root._cachedGeometry;

		hierarchy.child.position.x = 1.5;
		hierarchy.root.updateMatrixWorld( true );
		const result = evaluator.evaluateHierarchy( hierarchy.root, target );

		expect( hierarchy.root._cachedGeometry ).not.toBe( cachedBefore );
		expect( target.geometry ).toBe( hierarchy.root._cachedGeometry );

		const referenceEvaluator = new Evaluator();
		const referenceHierarchy = createHierarchy( { childX: 1.5, groupX: - 1 } );
		const reference = referenceEvaluator.evaluateHierarchy( referenceHierarchy.root );

		expect( result.geometry.groups.length ).toBe( reference.geometry.groups.length );
		expect( result.geometry.index.count ).toBe( reference.geometry.index.count );
		expect( computeMeshVolume( result ) ).toBeCloseTo( computeMeshVolume( reference ), 5 );
		expect( computeMeshVolume( result ) ).toBeCloseTo( 55, 4 );

	} );

} );
