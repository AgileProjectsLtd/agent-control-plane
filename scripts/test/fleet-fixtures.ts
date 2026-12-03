// Shared fixtures for the fleet driver tests.
import type { FleetModelEntry } from '../fleet/documents';

export const MODEL: FleetModelEntry = {
  modelId: 'amazon.nova-micro-v1:0',
  displayName: 'Amazon Nova Micro',
  provider: 'Amazon',
  thirdParty: false,
  priceListModel: 'Nova Micro',
  developer: 'Amazon',
  originJurisdiction: 'US',
  inferenceRegion: 'ap-southeast-1',
  inferenceProfileId: null,
  inferenceProfileArn: null,
  crossRegionInference: false,
  crossRegionDestinations: [],
  notes: [],
  hostingJurisdictions: ['SG'],
  pricing: { inputMicroUsdPerMillionTokens: 47000, outputMicroUsdPerMillionTokens: 188000, sourceUrl: 'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/20261201175412/ap-southeast-1/index.json', effectiveDate: '2026-12-03' },
};
