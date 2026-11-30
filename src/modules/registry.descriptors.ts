/**
 * Descriptor registry: shared by the main thread (UI, compiler) and the engine worklet.
 * The library groups modules by descriptor.category.
 */
import { createDescriptorRegistry } from '../core/graph/registry.ts';
import { genDescriptor } from './generators/gen/descriptor.ts';
import { gainDescriptor } from './processors/gain/descriptor.ts';
import { testSignalDescriptor } from './generators/test-signal/descriptor.ts';

export const descriptorRegistry = createDescriptorRegistry([genDescriptor, gainDescriptor, testSignalDescriptor]);
