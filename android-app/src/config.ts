// Runtime config. 10.0.2.2 is the Android emulator's alias for the host machine.
export const CONFIG = {
  API_BASE_URL: 'http://localhost:4000',
  GPS_TIMEOUT_MS: 15000, // configurable accuracy timeout
  GPS_MAX_AGE_MS: 10000,
  MAX_PHOTOS: 3,
  PHOTO_MAX_DIM: 1280,
  PHOTO_QUALITY: 70,
  BATCH_SIZE: 25, // ops per /api/sync/batch request
  MAX_ATTEMPTS: 8,
  AGENT_ID: 'agent-demo-1',
  DEVICE_ID: 'device-demo-1',
};
