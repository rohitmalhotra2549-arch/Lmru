/**
 * Small shared helpers for the AI layer.
 *
 * Kept separate so the provider adapters do not reach into app internals in
 * different ways — one place decides how a memory's date and capture source are
 * described.
 */

export { formatMemoryDate, memoryDateOf } from '../../lib/memoryUtils';
export { sourceLabel as sourceOf } from '../../lib/categories';
