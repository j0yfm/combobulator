/**
 * Descriptor registry: shared by the main thread (UI, compiler) and the engine worklet.
 * The library groups modules by descriptor.category.
 */
import { createDescriptorRegistry } from '../core/graph/registry.ts';
import { genDescriptor } from './generators/gen/descriptor.ts';
import { gainDescriptor } from './processors/gain/descriptor.ts';
import { testSignalDescriptor } from './generators/test-signal/descriptor.ts';
import { playDescriptor } from './generators/play/descriptor.ts';
import { timeDescriptor } from './processors/time/descriptor.ts';
import { agitationDescriptor } from './modulators/agitation/descriptor.ts';
import { controlDescriptor } from './modulators/control/descriptor.ts';
import { peakDescriptor } from './modulators/peak/descriptor.ts';

export const descriptorRegistry = createDescriptorRegistry([genDescriptor, playDescriptor, gainDescriptor, timeDescriptor, agitationDescriptor, controlDescriptor, peakDescriptor, testSignalDescriptor]);
