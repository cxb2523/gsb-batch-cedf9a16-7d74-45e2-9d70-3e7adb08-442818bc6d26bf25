import { Mesh, Matrix4 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { HalfEdgeMap } from './HalfEdgeMap.js';
import { areSharedArrayBuffersSupported, convertToSharedArrayBuffer, getTriCount } from './utils/geometryUtils.js';

export class Brush extends Mesh {

	constructor( ...args ) {

		super( ...args );

		this.isBrush = true;
		this._previousMatrix = new Matrix4();
		this._previousMatrix.elements.fill( 0 );
		this._halfEdges = null;
		this._boundsTree = null;
		this._groupIndices = null;
		this._hash = null;

	}

	markUpdated() {

		this._previousMatrix.copy( this.matrix );

	}

	isDirty() {

		const { matrix, _previousMatrix } = this;
		const el1 = matrix.elements;
		const el2 = _previousMatrix.elements;
		for ( let i = 0; i < 16; i ++ ) {

			if ( el1[ i ] !== el2[ i ] ) {

				return true;

			}

		}

		return false;

	}

	prepareGeometry() {

		// generate shared array buffers
		const geometry = this.geometry;
		const attributes = geometry.attributes;
		const useSharedArrayBuffer = areSharedArrayBuffersSupported();

		const index = geometry.index;
		const posAttr = geometry.attributes.position;
		const indexHash = index ? `${ index.uuid }_${ index.count }_${ index.version }` : '-1_-1_-1';
		const posHash = `${ posAttr.uuid }_${ posAttr.count }_${ posAttr.version }`;
		const hash = `${ geometry.uuid }_${ indexHash }_${ posHash }`;
		if ( this._hash === hash ) {

			// The hash is only a fast path. The cached structures can be missing
			// because disposeCacheData() was called or the geometry was rebuilt
			// in place without the hash being advanced (the attribute uuid /
			// version fields do not reliably change for every rebuild), so verify
			// the caches actually exist before reusing them.
			if ( geometry.boundsTree && geometry.halfEdges && geometry.groupIndices ) {

				return;

			}

		}

		this._hash = hash;
		if ( useSharedArrayBuffer ) {

			for ( const key in attributes ) {

				const attribute = attributes[ key ];
				if ( attribute.isInterleavedBufferAttribute ) {

					throw new Error( 'Brush: InterleavedBufferAttributes are not supported.' );

				}

				attribute.array = convertToSharedArrayBuffer( attribute.array );

			}

		}

		// generate bounds tree
		geometry.boundsTree = new MeshBVH( geometry, { targetLeafSize: 3, indirect: true, useSharedArrayBuffer } );

		// generate half edges
		if ( ! geometry.halfEdges ) {

			geometry.halfEdges = new HalfEdgeMap();

		}

		geometry.halfEdges.updateFrom( geometry );

		// save group indices for materials
		const triCount = getTriCount( geometry );
		if ( ! geometry.groupIndices || geometry.groupIndices.length !== triCount ) {

			geometry.groupIndices = new Uint16Array( triCount );

		}

		const array = geometry.groupIndices;
		const groups = geometry.groups;
		for ( let i = 0, l = groups.length; i < l; i ++ ) {

			const { start, count } = groups[ i ];
			for ( let g = start / 3, lg = ( start + count ) / 3; g < lg; g ++ ) {

				array[ g ] = i;

			}

		}

	}

	// Drops every cache derived from the current geometry (bounds tree, half
	// edge table and per-triangle group indices) together with the hash used to
	// skip preparation. Call this after the geometry has been rebuilt in place
	// (for example by Evaluator after writing a result) so the next operation
	// that uses this brush regenerates the caches from the new topology instead
	// of reusing structures classified against the old geometry.
	invalidateGeometryCache() {

		this._hash = null;
		this._boundsTree = null;
		this._halfEdges = null;
		this._groupIndices = null;

		const { geometry } = this;
		if ( geometry ) {

			geometry.boundsTree = null;
			geometry.halfEdges = null;
			geometry.groupIndices = null;

		}

	}

	disposeCacheData() {

		this.invalidateGeometryCache();

	}

}
