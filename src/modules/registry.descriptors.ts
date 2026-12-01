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
import { bandDescriptor } from './processors/band/descriptor.ts';
import { pitchDescriptor } from './processors/pitch/descriptor.ts';
import { combDescriptor } from './processors/comb/descriptor.ts';
import { vizDescriptor } from './analysis/viz/descriptor.ts';
import { channelsDescriptor } from './processors/channels/descriptor.ts';
import { agitationDescriptor } from './modulators/agitation/descriptor.ts';
import { controlDescriptor } from './modulators/control/descriptor.ts';
import { peakDescriptor } from './modulators/peak/descriptor.ts';

export const descriptorRegistry = createDescriptorRegistry([genDescriptor, playDescriptor, gainDescriptor, timeDescriptor, bandDescriptor, pitchDescriptor, combDescriptor, channelsDescriptor, vizDescriptor, agitationDescriptor, controlDescriptor, peakDescriptor, testSignalDescriptor]);
